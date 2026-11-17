"use client";

import "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { Color, Water as WaterData } from "@terraloom/contracts";
import { buildRoadRibbonGeometry } from "./road-ribbon";

const DEFAULT_WATER_COLOR: Color = [0.06, 0.24, 0.36];
const DEFAULT_WATER_ROUGHNESS = 0.14;
const DEFAULT_WATER_METALLIC = 0.08;
const DEFAULT_WATER_OPACITY = 0.84;

export type LakeDefinition = WaterData["lakes"][number];
export type RiverDefinition = WaterData["rivers"][number];

export interface WaterOptions {
  sizeM?: number;
  wireframe?: boolean;
  receiveShadow?: boolean;
}

export interface WaterBundle {
  group: THREE.Group;
  lakeMeshes: THREE.Mesh[];
  riverMeshes: THREE.Mesh[];
  seaMesh: THREE.Mesh | null;
  material: THREE.MeshStandardMaterial;
}

export interface WaterProps {
  water: WaterData;
  sizeM?: number;
  wireframe?: boolean;
  receiveShadow?: boolean;
}

/**
 * Construit la `THREE.BufferGeometry` du plan d'eau horizontal d'un lac (`y = lake.surfaceLevelM`)
 * à partir de son contour `lake.polygon` (`Vec2[]` en `(x, z)`), avec toutes les normales
 * et tous les triangles orientés vers `+Y`.
 */
export function buildLakeGeometry(lake: LakeDefinition): THREE.BufferGeometry {
  const { id, surfaceLevelM, polygon } = lake;
  if (polygon.length < 3) {
    throw new Error(
      `Lake "${id}" : polygon doit contenir au moins 3 sommets (reçu : ${polygon.length})`,
    );
  }

  const vertexCount = polygon.length;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const contour2D: THREE.Vector2[] = [];
  for (let i = 0; i < vertexCount; i++) {
    const [x, z] = polygon[i]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    contour2D.push(new THREE.Vector2(x, z));
  }

  const spanX = Math.max(1e-3, maxX - minX);
  const spanZ = Math.max(1e-3, maxZ - minZ);

  for (let i = 0; i < vertexCount; i++) {
    const [x, z] = polygon[i]!;
    const posOffset = i * 3;
    positions[posOffset] = x;
    positions[posOffset + 1] = surfaceLevelM;
    positions[posOffset + 2] = z;

    normals[posOffset] = 0;
    normals[posOffset + 1] = 1;
    normals[posOffset + 2] = 0;

    const uvOffset = i * 2;
    uvs[uvOffset] = (x - minX) / spanX;
    uvs[uvOffset + 1] = (z - minZ) / spanZ;
  }

  const faces = THREE.ShapeUtils.triangulateShape(contour2D, []);
  const indices = new Uint32Array(faces.length * 3);

  let ptr = 0;
  for (const face of faces) {
    const ia = face[0]!;
    let ib = face[1]!;
    let ic = face[2]!;

    const ax = positions[ia * 3]!;
    const az = positions[ia * 3 + 2]!;
    const bx = positions[ib * 3]!;
    const bz = positions[ib * 3 + 2]!;
    const cx = positions[ic * 3]!;
    const cz = positions[ic * 3 + 2]!;

    // Composante Y de (B - A) × (C - A) dans le plan horizontal : dz_AB * dx_AC - dx_AB * dz_AC
    const crossY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (crossY < 0) {
      const tmp = ib;
      ib = ic;
      ic = tmp;
    }

    indices[ptr++] = ia;
    indices[ptr++] = ib;
    indices[ptr++] = ic;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.name = `lake:${id}`;
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  return geometry;
}

/**
 * Construit un plan d'eau de mer horizontal à `y = seaLevelM` couvrant `[-sizeM/2, +sizeM/2]`.
 */
export function buildSeaGeometry(
  seaLevelM: number,
  sizeM: number,
): THREE.BufferGeometry {
  const half = sizeM * 0.5;
  return buildLakeGeometry({
    id: "sea",
    surfaceLevelM: seaLevelM,
    polygon: [
      [-half, -half],
      [-half, half],
      [half, half],
      [half, -half],
    ],
  });
}

/**
 * Crée le matériau standard semi-transparent des plans d'eau (lacs, rivières, mer).
 */
export function createWaterSurfaceMaterial(
  options: { wireframe?: boolean } = {},
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color().fromArray(DEFAULT_WATER_COLOR),
    roughness: DEFAULT_WATER_ROUGHNESS,
    metalness: DEFAULT_WATER_METALLIC,
    transparent: true,
    opacity: DEFAULT_WATER_OPACITY,
    wireframe: options.wireframe ?? false,
  });
}

/**
 * Construit le groupe Three.js contenant les plans d'eau des lacs, les rivières et le niveau marin.
 */
export function buildWaterGroup(
  water: WaterData,
  options: WaterOptions = {},
): WaterBundle {
  const group = new THREE.Group();
  group.name = "terraloom-water";

  const material = createWaterSurfaceMaterial({ wireframe: options.wireframe });
  const receiveShadow = options.receiveShadow ?? true;
  const lakeMeshes: THREE.Mesh[] = [];
  const riverMeshes: THREE.Mesh[] = [];
  let seaMesh: THREE.Mesh | null = null;

  for (const lake of water.lakes) {
    const geometry = buildLakeGeometry(lake);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `lake-mesh:${lake.id}`;
    mesh.receiveShadow = receiveShadow;
    mesh.castShadow = false;
    mesh.userData = {
      kind: "lake",
      lakeId: lake.id,
      surfaceLevelM: lake.surfaceLevelM,
    };
    lakeMeshes.push(mesh);
    group.add(mesh);
  }

  for (const river of water.rivers) {
    const geometry = buildRoadRibbonGeometry(
      {
        id: river.id,
        points: river.points,
        widthM: river.widthM,
        isBridge: true,
      },
      {
        elevationOffsetM: 0,
      },
    );
    geometry.name = `river:${river.id}`;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `river-mesh:${river.id}`;
    mesh.receiveShadow = receiveShadow;
    mesh.castShadow = false;
    mesh.userData = {
      kind: "river",
      riverId: river.id,
      widthM: river.widthM,
    };
    riverMeshes.push(mesh);
    group.add(mesh);
  }

  if (water.seaLevelM !== null) {
    const sizeM = options.sizeM ?? 1024;
    const geometry = buildSeaGeometry(water.seaLevelM, sizeM);
    seaMesh = new THREE.Mesh(geometry, material);
    seaMesh.name = "sea-mesh";
    seaMesh.receiveShadow = receiveShadow;
    seaMesh.castShadow = false;
    seaMesh.userData = {
      kind: "sea",
      surfaceLevelM: water.seaLevelM,
    };
    group.add(seaMesh);
  }

  return {
    group,
    lakeMeshes,
    riverMeshes,
    seaMesh,
    material,
  };
}

/**
 * Libère les géométries et le matériau d'un `WaterBundle`.
 */
export function disposeWaterGroup(bundle: WaterBundle): void {
  for (const mesh of bundle.lakeMeshes) {
    mesh.geometry.dispose();
  }
  for (const mesh of bundle.riverMeshes) {
    mesh.geometry.dispose();
  }
  bundle.seaMesh?.geometry.dispose();
  bundle.material.dispose();
  bundle.group.clear();
}

/**
 * Composant React Three Fiber affichant les plans d'eau (lacs, rivières, mer) de `world.water`.
 */
export function Water({
  water,
  sizeM = 1024,
  wireframe = false,
  receiveShadow = true,
}: WaterProps) {
  const bundle = useMemo(
    () =>
      buildWaterGroup(water, {
        sizeM,
        wireframe,
        receiveShadow,
      }),
    [water, sizeM, wireframe, receiveShadow],
  );

  useEffect(() => {
    return () => {
      disposeWaterGroup(bundle);
    };
  }, [bundle]);

  return <primitive object={bundle.group} />;
}
