import * as THREE from "three";
import {
  sampleTerrainHeight,
  type RoadSegment,
  type Terrain,
  type Vec3,
} from "@terraloom/contracts";

/** Décalage vertical par défaut (m) au-dessus du terrain pour éviter le Z-fighting. */
export const DEFAULT_ROAD_ELEVATION_OFFSET_M = 0.06;

export type TerrainHeightInput = Pick<Terrain, "sizeM" | "resolution" | "heights">;

export interface RoadRibbonOptions {
  /** Terrain de référence sur lequel plaquer les sommets du ruban (ignoré si `isBridge` vaut `true`). */
  terrain?: TerrainHeightInput;
  /** Décalage vertical (m) au-dessus de la hauteur échantillonnée du terrain (défaut : 0.06 m). */
  elevationOffsetM?: number;
  /** Pas maximal (m) entre deux coupes transversales successives (défaut : 8 m si terrain fourni). */
  subdivideMaxStepM?: number;
  /** Longueur de répétition UV en mètres le long du ruban (défaut : 4 m). */
  tilingM?: number;
}

export interface RoadCrossSection {
  left: Vec3;
  center: Vec3;
  right: Vec3;
  distanceM: number;
}

/**
 * Rééchantillonne la ligne centrale d'un tronçon de route pour qu'aucun segment
 * horizontal ne dépasse `maxStepM` mètres, afin que le ruban épouse fidèlement le relief.
 */
export function resampleRoadCenterline(
  points: readonly Vec3[],
  maxStepM?: number,
): Vec3[] {
  if (points.length < 2) {
    throw new Error(
      `RoadSegment.points doit contenir au moins 2 points (reçu : ${points.length})`,
    );
  }

  if (!maxStepM || maxStepM <= 0) {
    return points.map((p) => [p[0], p[1], p[2]] as Vec3);
  }

  const out: Vec3[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const distXZ = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(distXZ / maxStepM));

    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      out.push([a[0] + dx * t, a[1] + dy * t, a[2] + dz * t]);
    }
  }

  const last = points[points.length - 1]!;
  out.push([last[0], last[1], last[2]]);
  return out;
}

/**
 * Calcule la tangente horizontale unitaire `(tx, tz)` en chaque point de la polyligne.
 */
function computeHorizontalTangents(points: readonly Vec3[]): Array<[number, number]> {
  const count = points.length;
  const segTangents: Array<[number, number]> = [];

  for (let i = 0; i < count - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const dx = b[0] - a[0];
    const dz = b[2] - a[2];
    const len = Math.hypot(dx, dz);
    if (len > 1e-6) {
      segTangents.push([dx / len, dz / len]);
    } else {
      segTangents.push(segTangents[segTangents.length - 1] ?? [1, 0]);
    }
  }

  const vertexTangents: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) {
    if (i === 0) {
      vertexTangents.push(segTangents[0]!);
    } else if (i === count - 1) {
      vertexTangents.push(segTangents[count - 2]!);
    } else {
      const prev = segTangents[i - 1]!;
      const next = segTangents[i]!;
      const bx = prev[0] + next[0];
      const bz = prev[1] + next[1];
      const bLen = Math.hypot(bx, bz);
      if (bLen > 1e-6) {
        vertexTangents.push([bx / bLen, bz / bLen]);
      } else {
        vertexTangents.push(next);
      }
    }
  }

  return vertexTangents;
}

/**
 * Évalue la hauteur Y d'un sommet de route en `(x, z)` :
 *  - si `terrain` est fourni et que le tronçon n'est pas un pont (`!isBridge`),
 *    plaque le sommet sur `sampleTerrainHeight(terrain, x, z) + elevationOffsetM` ;
 *  - sinon, utilise la hauteur `fallbackY` de la ligne centrale (avec `elevationOffsetM` si pont/sans terrain).
 */
export function sampleRoadSurfaceY(
  x: number,
  z: number,
  fallbackY: number,
  terrain?: TerrainHeightInput,
  isBridge = false,
  elevationOffsetM = DEFAULT_ROAD_ELEVATION_OFFSET_M,
): number {
  if (terrain && !isBridge) {
    return sampleTerrainHeight(terrain, x, z) + elevationOffsetM;
  }
  if (terrain && isBridge) {
    return Math.max(
      fallbackY,
      sampleTerrainHeight(terrain, x, z) + elevationOffsetM,
    );
  }
  return fallbackY;
}

/**
 * Calcule les coupes transversales (`left`, `center`, `right`) d'un tronçon de route
 * plaqué sur le terrain dans le repère canonique Three.js (+Y haut, mètres, Nord = -Z).
 */
export function computeRoadCrossSections(
  segment: Pick<RoadSegment, "points" | "widthM" | "isBridge">,
  options: RoadRibbonOptions = {},
): RoadCrossSection[] {
  if (segment.widthM <= 0) {
    throw new Error(
      `RoadSegment.widthM doit être strictement positif (reçu : ${segment.widthM})`,
    );
  }

  const elevationOffsetM =
    options.elevationOffsetM ?? DEFAULT_ROAD_ELEVATION_OFFSET_M;
  const maxStepM =
    options.subdivideMaxStepM ?? (options.terrain ? 8 : undefined);
  const centerline = resampleRoadCenterline(segment.points, maxStepM);
  const tangents = computeHorizontalTangents(centerline);
  const halfWidth = segment.widthM * 0.5;

  const sections: RoadCrossSection[] = [];
  let distanceM = 0;

  for (let i = 0; i < centerline.length; i++) {
    const p = centerline[i]!;
    if (i > 0) {
      const prev = centerline[i - 1]!;
      distanceM += Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]);
    }

    const [tx, tz] = tangents[i]!;
    // Dans le repère main droite (+X Est, +Y Haut, +Z Sud) :
    // droite = T × (+Y) = (tx, 0, tz) × (0, 1, 0) = (-tz, 0, tx)
    const rx = -tz;
    const rz = tx;

    const lx = p[0] - rx * halfWidth;
    const lz = p[2] - rz * halfWidth;
    const cx = p[0];
    const cz = p[2];
    const rpx = p[0] + rx * halfWidth;
    const rpz = p[2] + rz * halfWidth;

    const ly = sampleRoadSurfaceY(
      lx,
      lz,
      p[1],
      options.terrain,
      segment.isBridge,
      elevationOffsetM,
    );
    const cy = sampleRoadSurfaceY(
      cx,
      cz,
      p[1],
      options.terrain,
      segment.isBridge,
      elevationOffsetM,
    );
    const ry = sampleRoadSurfaceY(
      rpx,
      rpz,
      p[1],
      options.terrain,
      segment.isBridge,
      elevationOffsetM,
    );

    sections.push({
      left: [lx, ly, lz],
      center: [cx, cy, cz],
      right: [rpx, ry, rpz],
      distanceM,
    });
  }

  return sections;
}

/**
 * Construit la `THREE.BufferGeometry` d'un ruban de route plaqué sur le terrain.
 *
 * Chaque coupe comporte 3 sommets (`left`, `center`, `right`) afin que l'axe central
 * comme les bords gauche/droit épousent la surface du terrain, avec tous les triangles
 * orientés vers `+Y`.
 */
export function buildRoadRibbonGeometry(
  segment: Pick<RoadSegment, "id" | "points" | "widthM" | "isBridge">,
  options: RoadRibbonOptions = {},
): THREE.BufferGeometry {
  const sections = computeRoadCrossSections(segment, options);
  const rowCount = sections.length;
  const cols = 3; // left (0), center (1), right (2)
  const vertexCount = rowCount * cols;
  const tilingM =
    options.tilingM && options.tilingM > 0 ? options.tilingM : 4;

  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);

  for (let row = 0; row < rowCount; row++) {
    const sec = sections[row]!;
    const v = sec.distanceM / tilingM;
    const rowVertices: [Vec3, Vec3, Vec3] = [sec.left, sec.center, sec.right];

    for (let col = 0; col < cols; col++) {
      const idx = row * cols + col;
      const pt = rowVertices[col]!;

      const posOffset = idx * 3;
      positions[posOffset] = pt[0];
      positions[posOffset + 1] = pt[1];
      positions[posOffset + 2] = pt[2];

      const uvOffset = idx * 2;
      uvs[uvOffset] = col / (cols - 1);
      uvs[uvOffset + 1] = v;
    }
  }

  // 2 bandes (left->center et center->right) × 2 triangles par travée = 4 triangles (12 indices) par travée
  const spanCount = rowCount - 1;
  const indices = new Uint32Array(spanCount * (cols - 1) * 6);
  let ptr = 0;

  for (let row = 0; row < spanCount; row++) {
    const rowStart = row * cols;
    const nextRowStart = (row + 1) * cols;

    for (let col = 0; col < cols - 1; col++) {
      const i00 = rowStart + col; // arrière-gauche
      const i10 = i00 + 1; // arrière-droite (+N_right)
      const i01 = nextRowStart + col; // avant-gauche (+T)
      const i11 = i01 + 1; // avant-droite (+N_right + T)

      // (i10 - i00) × (i01 - i00) = N_right × T = +Y
      indices[ptr++] = i00;
      indices[ptr++] = i10;
      indices[ptr++] = i01;

      indices[ptr++] = i10;
      indices[ptr++] = i11;
      indices[ptr++] = i01;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.name = `road:${segment.id}`;
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  return geometry;
}
