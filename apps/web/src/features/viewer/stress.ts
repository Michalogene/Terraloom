import {
  INSTANCE_STRIDE,
  createRng,
  deriveSeed,
  quatFromYawDeg,
  sampleTerrainHeight,
  worldToChunk,
  type InstanceBatch,
  type WorldSolution,
} from "@terraloom/contracts";
import { getDataSource } from "@/lib/data";

/** Nombre cible d'instances par défaut pour le test de charge G7. */
export const STRESS_TARGET_INSTANCES = 50_000;

export interface StressWorldOptions {
  /** Nombre total d'instances à produire (`50 000` par défaut). */
  targetInstances?: number;
  /** Graine déterministe utilisée pour disperser les lots dupliqués. */
  seed?: number;
}

interface MutableBatchAccumulator {
  assetId: string;
  chunk: [number, number];
  layer: InstanceBatch["layer"];
  castShadows: boolean;
  collision: boolean;
  hasTints: boolean;
  count: number;
  transforms: InstanceBatch["transforms"];
  tints: InstanceBatch["tints"];
  cursor: number;
}

/**
 * Fabrique localement un monde synthétique de test de charge (par défaut 50 000 instances)
 * en dupliquant les lots simulés de `baseWorld` à travers la grille de chunks tout en
 * posant chaque instance sur le terrain (`sampleTerrainHeight`).
 */
export function createStressWorldSolution(
  baseWorld: WorldSolution,
  options: StressWorldOptions = {},
): WorldSolution {
  const targetInstances = Math.max(
    1,
    Math.floor(options.targetInstances ?? STRESS_TARGET_INSTANCES),
  );
  const seed = options.seed ?? deriveSeed(baseWorld.seed, "stress-50k");
  const rng = createRng(seed);

  const { terrain, bounds, palette } = baseWorld;
  const sizeM = bounds.sizeM;
  const chunkSizeM = bounds.chunkSizeM;
  const halfSize = sizeM / 2;
  const chunksPerSide = Math.max(1, Math.ceil(sizeM / chunkSizeM));
  const marginM = 2;

  const sourceBatches = baseWorld.instances;
  if (sourceBatches.length === 0) {
    throw new Error("createStressWorldSolution requiert au moins un lot source dans baseWorld.instances");
  }

  // Extrait un pool plat d'instances modèles depuis les lots simulés existants
  interface SourceInstanceTemplate {
    batch: InstanceBatch;
    relX: number;
    relZ: number;
    qx: number;
    qy: number;
    qz: number;
    qw: number;
    sx: number;
    sy: number;
    sz: number;
    tintR: number;
    tintG: number;
    tintB: number;
    tintA: number;
    sinkDepthM: number;
    randomYaw: boolean;
  }

  const templates: SourceInstanceTemplate[] = [];
  for (const batch of sourceBatches) {
    const asset = palette.assets[batch.assetId];
    const sinkDepthM = asset?.placement.sinkDepthM ?? 0;
    const randomYaw = asset?.placement.randomYaw ?? true;
    const chunkMinX = -halfSize + batch.chunk[0] * chunkSizeM;
    const chunkMinZ = -halfSize + batch.chunk[1] * chunkSizeM;

    for (let i = 0; i < batch.count; i++) {
      const tOffset = i * INSTANCE_STRIDE;
      const px = batch.transforms[tOffset]!;
      const pz = batch.transforms[tOffset + 2]!;
      const relX = Math.min(
        chunkSizeM - marginM,
        Math.max(marginM, px - chunkMinX),
      );
      const relZ = Math.min(
        chunkSizeM - marginM,
        Math.max(marginM, pz - chunkMinZ),
      );

      const cOffset = i * 4;
      templates.push({
        batch,
        relX,
        relZ,
        qx: batch.transforms[tOffset + 3]!,
        qy: batch.transforms[tOffset + 4]!,
        qz: batch.transforms[tOffset + 5]!,
        qw: batch.transforms[tOffset + 6]!,
        sx: batch.transforms[tOffset + 7]!,
        sy: batch.transforms[tOffset + 8]!,
        sz: batch.transforms[tOffset + 9]!,
        tintR: batch.tints ? batch.tints[cOffset]! : 255,
        tintG: batch.tints ? batch.tints[cOffset + 1]! : 255,
        tintB: batch.tints ? batch.tints[cOffset + 2]! : 255,
        tintA: batch.tints ? batch.tints[cOffset + 3]! : 255,
        sinkDepthM,
        randomYaw,
      });
    }
  }

  const templateCount = templates.length;

  // Première passe : détermine à quel lot (assetId + chunk) appartient chaque instance dupliquée
  // afin d'allouer les Float32Array et Uint8Array une seule fois à la taille exacte.
  const plannedAssignment = new Int32Array(targetInstances);
  const accumulators: MutableBatchAccumulator[] = [];
  const accumulatorIndexByKey = new Map<string, number>();

  for (let k = 0; k < targetInstances; k++) {
    const tpl = templates[k % templateCount]!;
    const replicaRound = Math.floor(k / templateCount);

    let cx: number;
    let cz: number;
    if (replicaRound === 0) {
      // Conserve les instances d'origine dans leur chunk initial au premier tour
      cx = tpl.batch.chunk[0];
      cz = tpl.batch.chunk[1];
    } else {
      // Répartit les duplications sur l'ensemble des chunks de la carte
      const chunkShift = (replicaRound * 7 + (k % chunksPerSide)) % (chunksPerSide * chunksPerSide);
      const shiftX = chunkShift % chunksPerSide;
      const shiftZ = Math.floor(chunkShift / chunksPerSide);
      cx = (tpl.batch.chunk[0] + shiftX) % chunksPerSide;
      cz = (tpl.batch.chunk[1] + shiftZ) % chunksPerSide;
    }

    const key = `${tpl.batch.assetId}@${cx}_${cz}`;
    let accIdx = accumulatorIndexByKey.get(key);
    if (accIdx === undefined) {
      accIdx = accumulators.length;
      accumulatorIndexByKey.set(key, accIdx);
      accumulators.push({
        assetId: tpl.batch.assetId,
        chunk: [cx, cz],
        layer: tpl.batch.layer,
        castShadows: tpl.batch.castShadows,
        collision: tpl.batch.collision,
        hasTints: tpl.batch.tints !== null,
        count: 0,
        transforms: new Float32Array(0),
        tints: null,
        cursor: 0,
      });
    }

    accumulators[accIdx]!.count++;
    plannedAssignment[k] = accIdx;
  }

  for (const acc of accumulators) {
    acc.transforms = new Float32Array(acc.count * INSTANCE_STRIDE);
    acc.tints = acc.hasTints ? new Uint8Array(acc.count * 4) : null;
  }

  // Deuxième passe : remplit les tampons transforms et tints sans allocations supplémentaires
  for (let k = 0; k < targetInstances; k++) {
    const tpl = templates[k % templateCount]!;
    const replicaRound = Math.floor(k / templateCount);
    const acc = accumulators[plannedAssignment[k]!]!;
    const idx = acc.cursor++;

    const chunkMinX = -halfSize + acc.chunk[0] * chunkSizeM;
    const chunkMinZ = -halfSize + acc.chunk[1] * chunkSizeM;

    let x: number;
    let z: number;
    let qx = tpl.qx;
    let qy = tpl.qy;
    let qz = tpl.qz;
    let qw = tpl.qw;
    let sx = tpl.sx;
    let sy = tpl.sy;
    let sz = tpl.sz;

    if (replicaRound === 0) {
      // Conserve exactement les coordonnées des instances de base au tour 0
      const srcIndex = k;
      let running = 0;
      let foundX = chunkMinX + tpl.relX;
      let foundZ = chunkMinZ + tpl.relZ;
      for (const b of sourceBatches) {
        if (srcIndex < running + b.count) {
          const localIdx = srcIndex - running;
          foundX = b.transforms[localIdx * INSTANCE_STRIDE]!;
          foundZ = b.transforms[localIdx * INSTANCE_STRIDE + 2]!;
          break;
        }
        running += b.count;
      }
      x = foundX;
      z = foundZ;
    } else {
      const jitterX = (rng() - 0.5) * (chunkSizeM - 2 * marginM);
      const jitterZ = (rng() - 0.5) * (chunkSizeM - 2 * marginM);
      const rawX = chunkMinX + chunkSizeM * 0.5 + jitterX;
      const rawZ = chunkMinZ + chunkSizeM * 0.5 + jitterZ;
      x = Math.min(
        chunkMinX + chunkSizeM - marginM,
        Math.max(chunkMinX + marginM, rawX),
      );
      z = Math.min(
        chunkMinZ + chunkSizeM - marginM,
        Math.max(chunkMinZ + marginM, rawZ),
      );

      // Assure que worldToChunk correspond au chunk du lot
      const [checkCx, checkCz] = worldToChunk(x, z, sizeM, chunkSizeM);
      if (checkCx !== acc.chunk[0]) {
        x = chunkMinX + chunkSizeM * 0.5;
      }
      if (checkCz !== acc.chunk[1]) {
        z = chunkMinZ + chunkSizeM * 0.5;
      }

      if (tpl.randomYaw) {
        const yawQuat = quatFromYawDeg(rng() * 360);
        qx = yawQuat[0];
        qy = yawQuat[1];
        qz = yawQuat[2];
        qw = yawQuat[3];
      }

      const scaleFactor = 0.9 + rng() * 0.2;
      sx = tpl.sx * scaleFactor;
      sy = tpl.sy * scaleFactor;
      sz = tpl.sz * scaleFactor;
    }

    const groundY = sampleTerrainHeight(terrain, x, z) - tpl.sinkDepthM * sy;

    const tOffset = idx * INSTANCE_STRIDE;
    acc.transforms[tOffset] = x;
    acc.transforms[tOffset + 1] = groundY;
    acc.transforms[tOffset + 2] = z;
    acc.transforms[tOffset + 3] = qx;
    acc.transforms[tOffset + 4] = qy;
    acc.transforms[tOffset + 5] = qz;
    acc.transforms[tOffset + 6] = qw;
    acc.transforms[tOffset + 7] = sx;
    acc.transforms[tOffset + 8] = sy;
    acc.transforms[tOffset + 9] = sz;

    if (acc.tints) {
      const cOffset = idx * 4;
      const tintJitter = replicaRound === 0 ? 0 : Math.round((rng() - 0.5) * 18);
      acc.tints[cOffset] = Math.min(255, Math.max(0, tpl.tintR + tintJitter));
      acc.tints[cOffset + 1] = Math.min(
        255,
        Math.max(0, tpl.tintG + tintJitter),
      );
      acc.tints[cOffset + 2] = Math.min(
        255,
        Math.max(0, tpl.tintB + tintJitter),
      );
      acc.tints[cOffset + 3] = tpl.tintA;
    }
  }

  const duplicatedBatches: InstanceBatch[] = accumulators.map((acc) => ({
    assetId: acc.assetId,
    chunk: acc.chunk,
    layer: acc.layer,
    count: acc.count,
    transforms: acc.transforms,
    tints: acc.tints,
    castShadows: acc.castShadows,
    collision: acc.collision,
  }));

  const scaleRatio =
    baseWorld.report.totalInstances > 0
      ? targetInstances / baseWorld.report.totalInstances
      : 100;
  const estimatedTriangles = Math.round(
    baseWorld.report.estimatedTriangles * scaleRatio,
  );

  return {
    ...baseWorld,
    id: `${baseWorld.id}-stress-${targetInstances}`,
    title: `${baseWorld.title} (Stress ${targetInstances.toLocaleString("fr-FR")} instances)`,
    instances: duplicatedBatches,
    report: {
      ...baseWorld.report,
      totalInstances: targetInstances,
      totalBatches: duplicatedBatches.length,
      estimatedTriangles,
    },
  };
}

/**
 * Charge le monde de démonstration via `getDataSource()` et fabrique le monde
 * synthétique de 50 000 instances.
 */
export async function loadStressWorldSolution(
  options: StressWorldOptions = {},
): Promise<WorldSolution> {
  const { world } = await getDataSource().getDemoWorld();
  return createStressWorldSolution(world, options);
}
