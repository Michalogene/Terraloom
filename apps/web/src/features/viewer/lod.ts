import * as THREE from "three";
import {
  ASSET_STANDARD,
  INSTANCE_STRIDE,
  type AssetManifest,
  type InstanceBatch,
  type LodLevel,
} from "@terraloom/contracts";

export type LodSelection =
  | {
      kind: "lod";
      level: number;
      lod: LodLevel;
    }
  | {
      kind: "proxy";
      level: null;
      lod: null;
    };

export interface SelectLodOptions {
  /**
   * Lorsque `screenHeight` passe sous le `minScreenHeight` du dernier LOD,
   * basculer sur la géométrie proxy (`true` par défaut, conformément à `ASSET_STANDARD`).
   * Si `false`, conserve le LOD le plus grossier disponible.
   */
  fallbackToProxy?: boolean;
}

/**
 * Trie les niveaux de LOD du plus détaillé (`level` le plus bas, `minScreenHeight` le plus grand)
 * au plus léger.
 */
export function sortLodLevels(lods: readonly LodLevel[]): LodLevel[] {
  return [...lods].sort((a, b) => {
    if (a.level !== b.level) {
      return a.level - b.level;
    }
    return b.minScreenHeight - a.minScreenHeight;
  });
}

/**
 * Calcule la hauteur projetée relative à l'écran (`0..1+`) d'un objet de hauteur `objectHeightM`
 * situé à la distance `distanceM` d'une caméra perspective d'ouverture verticale `verticalFovDeg`.
 */
export function computeProjectedScreenHeight(
  objectHeightM: number,
  distanceM: number,
  verticalFovDeg = 50,
): number {
  if (objectHeightM <= 0) {
    return 0;
  }
  if (distanceM <= 1e-4) {
    return 1;
  }
  const halfFovRad = (verticalFovDeg * Math.PI) / 360;
  const tanHalfFov = Math.tan(halfFovRad);
  if (tanHalfFov <= 0) {
    return 1;
  }
  const frustumHeightM = 2 * distanceM * tanHalfFov;
  return objectHeightM / frustumHeightM;
}

/**
 * Hauteur locale en mètres d'un `AssetManifest` d'après sa boîte englobante `bounds`.
 */
export function getAssetLocalHeightM(
  asset: Pick<AssetManifest, "bounds">,
): number {
  return Math.max(0.1, asset.bounds.max[1] - asset.bounds.min[1]);
}

/**
 * Sélectionne le niveau de LOD approprié pour une hauteur d'écran relative `screenHeight` :
 *  - Si `lods` est vide (`[]`), renvoie toujours `{ kind: "proxy" }`.
 *  - Parcourt les LOD par ordre croissant de `level` et retient le premier dont
 *    `screenHeight >= lod.minScreenHeight`.
 *  - Sous le `minScreenHeight` du dernier LOD, retombe sur `proxy` (dernier recours)
 *    sauf si `fallbackToProxy === false`.
 */
export function selectLodForScreenHeight(
  lods: readonly LodLevel[],
  screenHeight: number,
  options: SelectLodOptions = {},
): LodSelection {
  if (lods.length === 0) {
    return { kind: "proxy", level: null, lod: null };
  }

  const sorted = sortLodLevels(lods);
  for (const lod of sorted) {
    if (screenHeight >= lod.minScreenHeight) {
      return {
        kind: "lod",
        level: lod.level,
        lod,
      };
    }
  }

  if (options.fallbackToProxy === false) {
    const coarsest = sorted[sorted.length - 1]!;
    return {
      kind: "lod",
      level: coarsest.level,
      lod: coarsest,
    };
  }

  return { kind: "proxy", level: null, lod: null };
}

/**
 * Résout le LOD effectivement affichable compte tenu des niveaux déjà chargés en mémoire :
 *  - tant qu'aucun GLB n'est chargé, renvoie `{ kind: "proxy" }` (placeholder sans blocage)
 *  - si le LOD cible est chargé, renvoie ce LOD
 *  - sinon, renvoie le LOD déjà chargé dont le niveau est le plus proche de la cible.
 */
export function resolveAvailableLod(
  lods: readonly LodLevel[],
  screenHeight: number,
  loadedLevels: ReadonlySet<number>,
  options: SelectLodOptions = {},
): LodSelection {
  const desired = selectLodForScreenHeight(lods, screenHeight, options);
  if (desired.kind === "proxy") {
    return desired;
  }

  if (loadedLevels.has(desired.level)) {
    return desired;
  }

  const sorted = sortLodLevels(lods).filter((l) => loadedLevels.has(l.level));
  if (sorted.length === 0) {
    return { kind: "proxy", level: null, lod: null };
  }

  let best = sorted[0]!;
  let bestDelta = Math.abs(best.level - desired.level);
  for (let i = 1; i < sorted.length; i++) {
    const candidate = sorted[i]!;
    const delta = Math.abs(candidate.level - desired.level);
    if (delta < bestDelta) {
      best = candidate;
      bestDelta = delta;
    }
  }

  return {
    kind: "lod",
    level: best.level,
    lod: best,
  };
}

/**
 * Calcule la hauteur d'écran maximale parmi les instances d'un `InstanceBatch`
 * vues depuis `cameraPosition`, sans aucune allocation mémoire.
 */
export function computeBatchMaxScreenHeight(
  batch: Pick<InstanceBatch, "count" | "transforms">,
  asset: Pick<AssetManifest, "bounds">,
  cameraPosition: THREE.Vector3 | readonly [number, number, number],
  verticalFovDeg = 50,
): number {
  const cx =
    cameraPosition instanceof THREE.Vector3
      ? cameraPosition.x
      : cameraPosition[0];
  const cy =
    cameraPosition instanceof THREE.Vector3
      ? cameraPosition.y
      : cameraPosition[1];
  const cz =
    cameraPosition instanceof THREE.Vector3
      ? cameraPosition.z
      : cameraPosition[2];

  const baseHeightM = getAssetLocalHeightM(asset);
  const { transforms, count } = batch;
  let maxScreenHeight = 0;

  for (let i = 0; i < count; i++) {
    const offset = i * INSTANCE_STRIDE;
    const px = transforms[offset]!;
    const py = transforms[offset + 1]!;
    const pz = transforms[offset + 2]!;
    const sy = Math.abs(transforms[offset + 8]!);

    const dx = px - cx;
    const dy = py + baseHeightM * sy * 0.5 - cy;
    const dz = pz - cz;
    const distanceM = Math.hypot(dx, dy, dz);

    const sh = computeProjectedScreenHeight(
      baseHeightM * sy,
      distanceM,
      verticalFovDeg,
    );
    if (sh > maxScreenHeight) {
      maxScreenHeight = sh;
    }
  }

  return maxScreenHeight;
}

/**
 * Seuil standard `minScreenHeight` défini dans `ASSET_STANDARD.lodScreenHeights` pour un niveau `0..3`.
 */
export function getStandardMinScreenHeight(level: number): number {
  const thresholds = ASSET_STANDARD.lodScreenHeights;
  const clamped = Math.max(0, Math.min(thresholds.length - 1, Math.floor(level)));
  return thresholds[clamped]!;
}
