import * as THREE from "three";
import {
  INSTANCE_STRIDE,
  type InstanceBatch,
  type WorldSolution,
} from "@terraloom/contracts";
import type { InstancedAssetsBundle } from "./InstancedAssets";

export interface ChunkBoundsOptions {
  /** Marge horizontale (m) autour du chunk pour englober les houppiers et toitures débordants. */
  paddingXZ?: number;
  /** Marge verticale (m) au-dessus et au-dessous des bornes Y pour les grands bâtiments/arbres. */
  paddingY?: number;
}

export interface ChunkDescriptor {
  key: string;
  chunk: [number, number];
  box: THREE.Box3;
  center: THREE.Vector3;
  batchIndices: number[];
  instanceCount: number;
}

export interface ChunkCullingOptions {
  /** Active ou désactive l'élimination frustum/distance par chunk (`true` par défaut). */
  enabled?: boolean;
  /** Distance maximale d'affichage des chunks en mètres (`Infinity` par défaut). */
  maxDistanceM?: number;
  /** Nombre de triangles statiques hors instances (terrain, routes, eau). */
  baseTriangles?: number;
}

export interface ChunkCullingStats {
  totalChunks: number;
  visibleChunks: number;
  culledChunks: number;
  totalBatches: number;
  visibleBatches: number;
  totalInstances: number;
  visibleInstances: number;
  totalTriangles: number;
  visibleTriangles: number;
  chunkVisibility: Map<string, boolean>;
}

export interface ViewerPerformanceStats {
  fps: number;
  frameTimeMs: number;
  totalChunks: number;
  visibleChunks: number;
  culledChunks: number;
  totalBatches: number;
  visibleBatches: number;
  totalInstances: number;
  visibleInstances: number;
  totalTriangles: number;
  visibleTriangles: number;
}

const DEFAULT_PADDING_XZ = 10;
const DEFAULT_PADDING_Y = 25;

/**
 * Clé textuelle canonique d'un chunk `[cx, cz]`.
 */
export function getChunkKey(chunk: readonly [number, number]): string {
  return `${chunk[0]}_${chunk[1]}`;
}

/**
 * Calcule la boîte englobante 3D (`THREE.Box3`) en espace monde d'un chunk `[cx, cz]`.
 */
export function computeChunkWorldBounds(
  chunk: readonly [number, number],
  bounds: WorldSolution["bounds"],
  options: ChunkBoundsOptions = {},
): THREE.Box3 {
  const paddingXZ = options.paddingXZ ?? DEFAULT_PADDING_XZ;
  const paddingY = options.paddingY ?? DEFAULT_PADDING_Y;
  const halfSize = bounds.sizeM / 2;

  const minX = -halfSize + chunk[0] * bounds.chunkSizeM - paddingXZ;
  const maxX =
    Math.min(halfSize, -halfSize + (chunk[0] + 1) * bounds.chunkSizeM) +
    paddingXZ;

  const minZ = -halfSize + chunk[1] * bounds.chunkSizeM - paddingXZ;
  const maxZ =
    Math.min(halfSize, -halfSize + (chunk[1] + 1) * bounds.chunkSizeM) +
    paddingXZ;

  const minY = bounds.minY - paddingY;
  const maxY = bounds.maxY + paddingY;

  return new THREE.Box3(
    new THREE.Vector3(minX, minY, minZ),
    new THREE.Vector3(maxX, maxY, maxZ),
  );
}

/**
 * Regroupe les `InstanceBatch` par chunk `[cx, cz]` et précalcule une unique boîte
 * englobante `THREE.Box3` par chunk occupé (étendue aux positions réelles des instances).
 */
export function buildChunkIndex(
  batches: readonly InstanceBatch[],
  bounds: WorldSolution["bounds"],
  options: ChunkBoundsOptions = {},
): Map<string, ChunkDescriptor> {
  const paddingXZ = options.paddingXZ ?? DEFAULT_PADDING_XZ;
  const paddingY = options.paddingY ?? DEFAULT_PADDING_Y;
  const map = new Map<string, ChunkDescriptor>();

  for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
    const batch = batches[batchIndex]!;
    const key = getChunkKey(batch.chunk);
    let desc = map.get(key);
    if (!desc) {
      const box = computeChunkWorldBounds(batch.chunk, bounds, options);
      const center = new THREE.Vector3();
      box.getCenter(center);
      desc = {
        key,
        chunk: [batch.chunk[0], batch.chunk[1]],
        box,
        center,
        batchIndices: [],
        instanceCount: 0,
      };
      map.set(key, desc);
    }

    desc.batchIndices.push(batchIndex);
    desc.instanceCount += batch.count;

    // Garantit que toute instance posée près du bord du chunk est incluse dans la boîte
    const transforms = batch.transforms;
    for (let i = 0; i < batch.count; i++) {
      const offset = i * INSTANCE_STRIDE;
      const px = transforms[offset]!;
      const py = transforms[offset + 1]!;
      const pz = transforms[offset + 2]!;
      if (px - paddingXZ < desc.box.min.x) desc.box.min.x = px - paddingXZ;
      if (px + paddingXZ > desc.box.max.x) desc.box.max.x = px + paddingXZ;
      if (py - paddingY < desc.box.min.y) desc.box.min.y = py - paddingY;
      if (py + paddingY > desc.box.max.y) desc.box.max.y = py + paddingY;
      if (pz - paddingXZ < desc.box.min.z) desc.box.min.z = pz - paddingXZ;
      if (pz + paddingXZ > desc.box.max.z) desc.box.max.z = pz + paddingXZ;
    }
    desc.box.getCenter(desc.center);
  }

  return map;
}

/**
 * Extrait le frustum de vue (`THREE.Frustum`) d'une caméra Three.js à partir de
 * `projectionMatrix × matrixWorldInverse`.
 */
export function extractCameraFrustum(
  camera: THREE.Camera,
  targetFrustum = new THREE.Frustum(),
  scratchProjScreenMatrix = new THREE.Matrix4(),
): THREE.Frustum {
  camera.updateMatrixWorld();
  if (
    "updateProjectionMatrix" in camera &&
    typeof (camera as THREE.PerspectiveCamera).updateProjectionMatrix ===
      "function"
  ) {
    (camera as THREE.PerspectiveCamera).updateProjectionMatrix();
  }
  scratchProjScreenMatrix.multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse,
  );
  targetFrustum.setFromProjectionMatrix(scratchProjScreenMatrix);
  return targetFrustum;
}

/**
 * Teste si la boîte d'un chunk est visible dans le frustum de la caméra et en deçà de `maxDistanceM`.
 */
export function isChunkBoxVisible(
  box: THREE.Box3,
  frustum: THREE.Frustum,
  cameraPosition?: THREE.Vector3,
  maxDistanceM = Infinity,
): boolean {
  if (
    cameraPosition &&
    Number.isFinite(maxDistanceM) &&
    maxDistanceM > 0 &&
    box.distanceToPoint(cameraPosition) > maxDistanceM
  ) {
    return false;
  }
  return frustum.intersectsBox(box);
}

/**
 * Compte le nombre de triangles d'une `THREE.BufferGeometry`.
 */
export function countGeometryTriangles(geometry: THREE.BufferGeometry): number {
  const index = geometry.getIndex();
  if (index) {
    return Math.floor(index.count / 3);
  }
  const position = geometry.getAttribute("position");
  if (position) {
    return Math.floor(position.count / 3);
  }
  return 0;
}

/**
 * Estime le nombre de triangles statiques du terrain (`(resolution - 1)² × 2`).
 */
export function estimateTerrainTriangles(
  terrain: Pick<WorldSolution["terrain"], "resolution">,
): number {
  const quadsPerSide = Math.max(0, terrain.resolution - 1);
  return quadsPerSide * quadsPerSide * 2;
}

/**
 * Évalue la visibilité de chaque chunk occupé pour une caméra donnée.
 */
export function evaluateChunkVisibility(
  chunks: ReadonlyMap<string, ChunkDescriptor>,
  camera: THREE.Camera,
  options: ChunkCullingOptions = {},
  scratchFrustum = new THREE.Frustum(),
  scratchMatrix = new THREE.Matrix4(),
): Map<string, boolean> {
  const enabled = options.enabled ?? true;
  const maxDistanceM = options.maxDistanceM ?? Infinity;
  const visibility = new Map<string, boolean>();

  if (!enabled) {
    for (const key of chunks.keys()) {
      visibility.set(key, true);
    }
    return visibility;
  }

  const frustum = extractCameraFrustum(camera, scratchFrustum, scratchMatrix);
  const camPos = camera.position;

  for (const [key, desc] of chunks.entries()) {
    const visible = isChunkBoxVisible(
      desc.box,
      frustum,
      camPos,
      maxDistanceM,
    );
    visibility.set(key, visible);
  }

  return visibility;
}

/**
 * Applique l'élimination par chunk sur les `THREE.InstancedMesh` d'un `InstancedAssetsBundle`
 * et renvoie les compteurs de lots, d'instances et de triangles visibles.
 */
export function applyChunkCullingToBundle(
  bundle: Pick<InstancedAssetsBundle, "meshes">,
  batches: readonly InstanceBatch[],
  chunks: ReadonlyMap<string, ChunkDescriptor>,
  camera: THREE.Camera,
  options: ChunkCullingOptions = {},
  scratchFrustum = new THREE.Frustum(),
  scratchMatrix = new THREE.Matrix4(),
): ChunkCullingStats {
  const baseTriangles = Math.max(0, Math.floor(options.baseTriangles ?? 0));
  const chunkVisibility = evaluateChunkVisibility(
    chunks,
    camera,
    options,
    scratchFrustum,
    scratchMatrix,
  );

  let visibleChunks = 0;
  for (const isVisible of chunkVisibility.values()) {
    if (isVisible) visibleChunks++;
  }

  let totalBatches = batches.length;
  let visibleBatches = 0;
  let totalInstances = 0;
  let visibleInstances = 0;
  let totalTriangles = baseTriangles;
  let visibleTriangles = baseTriangles;

  const meshCount = Math.min(bundle.meshes.length, batches.length);
  totalBatches = meshCount;

  for (let i = 0; i < meshCount; i++) {
    const batch = batches[i]!;
    const mesh = bundle.meshes[i]!;
    const key = getChunkKey(batch.chunk);
    const isVisible = chunkVisibility.get(key) ?? true;

    mesh.visible = isVisible;

    const trisPerInstance = countGeometryTriangles(mesh.geometry);
    const batchTriangles = batch.count * trisPerInstance;

    totalInstances += batch.count;
    totalTriangles += batchTriangles;

    if (isVisible) {
      visibleBatches++;
      visibleInstances += batch.count;
      visibleTriangles += batchTriangles;
    }
  }

  const totalChunks = chunks.size;
  const culledChunks = Math.max(0, totalChunks - visibleChunks);

  return {
    totalChunks,
    visibleChunks,
    culledChunks,
    totalBatches,
    visibleBatches,
    totalInstances,
    visibleInstances,
    totalTriangles,
    visibleTriangles,
    chunkVisibility,
  };
}

/**
 * Compteur d'images par seconde (FPS) par fenêtre glissante sans allocations.
 */
export class FpsTracker {
  private readonly samples: Float64Array;
  private cursor = 0;
  private count = 0;
  private sumSeconds = 0;

  constructor(windowSize = 30) {
    const safeSize = Math.max(1, Math.floor(windowSize));
    this.samples = new Float64Array(safeSize);
  }

  recordFrame(deltaSeconds: number): { fps: number; frameTimeMs: number } {
    const clampedDelta = Math.min(1, Math.max(1e-4, deltaSeconds));

    if (this.count === this.samples.length) {
      this.sumSeconds -= this.samples[this.cursor]!;
    } else {
      this.count++;
    }

    this.samples[this.cursor] = clampedDelta;
    this.sumSeconds += clampedDelta;
    this.cursor = (this.cursor + 1) % this.samples.length;

    const avgSeconds = this.sumSeconds / this.count;
    const fps = avgSeconds > 0 ? Math.round(1 / avgSeconds) : 60;
    const frameTimeMs = Math.round(avgSeconds * 1000 * 10) / 10;

    return { fps, frameTimeMs };
  }

  reset(): void {
    this.cursor = 0;
    this.count = 0;
    this.sumSeconds = 0;
  }
}
