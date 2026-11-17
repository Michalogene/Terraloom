import * as THREE from "three";
import type { Terrain } from "@terraloom/contracts";

export type TerrainHeightField = Pick<Terrain, "sizeM" | "resolution" | "heights">;

export interface TerrainVertexPoint {
  index: number;
  row: number;
  col: number;
  x: number;
  y: number;
  z: number;
  u: number;
  v: number;
}

/**
 * Calcule l'indice et les coordonnées monde (x, y, z) + UV (u, v) d'un sommet de la grille
 * selon la convention des contrats :
 *  - `index = row * resolution + col`
 *  - `col -> +X` (Ouest -> Est, de `-sizeM/2` à `+sizeM/2`)
 *  - `row -> +Z` (Nord -> Sud, de `-sizeM/2` à `+sizeM/2`)
 *  - `y = heights[index]` (mètres, +Y vers le haut)
 */
export function getTerrainVertexPoint(
  terrain: TerrainHeightField,
  row: number,
  col: number,
): TerrainVertexPoint {
  const { sizeM, resolution, heights } = terrain;
  const span = resolution - 1;
  const index = row * resolution + col;
  const u = col / span;
  const v = row / span;
  const x = -sizeM / 2 + u * sizeM;
  const z = -sizeM / 2 + v * sizeM;
  const y = heights[index] ?? 0;

  return { index, row, col, x, y, z, u, v };
}

/**
 * Construit la `THREE.BufferGeometry` du terrain à partir de `terrain.heights`.
 *
 * Conventions garanties :
 *  - Sommet `index = row * resolution + col` placé en `(x, h, z)`.
 *  - Deux triangles par cellule `(i00, i01, i10)` et `(i10, i01, i11)` orientés vers `+Y`
 *    (sens trigonométrique vu depuis `+Y` dans le repère main droite de Three.js).
 *  - Normales par sommet calculées via `computeVertexNormals()`.
 */
export function buildTerrainGeometry(terrain: TerrainHeightField): THREE.BufferGeometry {
  const { sizeM, resolution, heights } = terrain;

  if (resolution < 2) {
    throw new Error(`terrain.resolution doit être >= 2 (reçu : ${resolution})`);
  }
  const vertexCount = resolution * resolution;
  if (heights.length !== vertexCount) {
    throw new Error(
      `terrain.heights.length (${heights.length}) doit valoir resolution² (${vertexCount})`,
    );
  }

  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const halfSize = sizeM / 2;
  const span = resolution - 1;
  const step = sizeM / span;

  for (let row = 0; row < resolution; row++) {
    const z = -halfSize + row * step;
    const v = row / span;
    const rowOffset = row * resolution;

    for (let col = 0; col < resolution; col++) {
      const index = rowOffset + col;
      const x = -halfSize + col * step;
      const y = heights[index] as number;
      const u = col / span;

      const posOffset = index * 3;
      positions[posOffset] = x;
      positions[posOffset + 1] = y;
      positions[posOffset + 2] = z;

      const uvOffset = index * 2;
      uvs[uvOffset] = u;
      uvs[uvOffset + 1] = v;
    }
  }

  const cellsPerSide = resolution - 1;
  const indexCount = cellsPerSide * cellsPerSide * 6;
  const indices = new Uint32Array(indexCount);

  let ptr = 0;
  for (let row = 0; row < cellsPerSide; row++) {
    const rowStart = row * resolution;
    const nextRowStart = (row + 1) * resolution;

    for (let col = 0; col < cellsPerSide; col++) {
      const i00 = rowStart + col;
      const i10 = i00 + 1;
      const i01 = nextRowStart + col;
      const i11 = i01 + 1;

      // Triangle Nord-Ouest : (B - A) × (C - A) = (0, *, dz) × (dx, *, 0) -> normale +Y
      indices[ptr++] = i00;
      indices[ptr++] = i01;
      indices[ptr++] = i10;

      // Triangle Sud-Est : (B - A) × (C - A) = (-dx, *, dz) × (0, *, dz) -> normale +Y
      indices[ptr++] = i10;
      indices[ptr++] = i01;
      indices[ptr++] = i11;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));

  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  return geometry;
}
