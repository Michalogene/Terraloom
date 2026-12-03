/**
 * Étape 7 bis — COUVERT DE SOL : arbres posés -> ombre de canopée -> litière sous les houppiers
 * (rôle de sol `canopy`) et densités du couvert 3D (graminées, fougères, débris, mousse), sur la
 * grille du splat. ARCHITECTURE.md §10, lot 3B. Le temps passé est compté dans l'étape « scatter ».
 *
 *   1. Ombre de canopée σ ∈ [0, 1] : chaque arbre (et, plus faiblement, chaque buisson) projette un
 *      disque à bord doux de la taille de son houppier (demi-largeur de sa boîte × échelle) ; les
 *      disques se cumulent comme des probabilités, 1 − Π(1 − sᵢ), puis un léger flou.
 *   2. Rôle `canopy` : dans le biome dominant du texel, la couche `canopy` repeint les couches
 *      « molles » (base, humide) avec une opacité smoothstep(0,15 ; 0,6 ; σ) × poids ; les couches
 *      de pente, de sommet, de rivage et de chemin sont préservées. Somme toujours égale à 255.
 *   3. Densité de chaque canal, en individus par m² :
 *        Σ_biomes poids doux du biome × densityPerM2 × part des sols de `groundRoles`
 *        × bandes de pente, d'humidité et d'ombre × évitements (routes, eau) × taches (fBm)
 *        × (1 − part du texel sous un rocher ou un débris posé, marge comprise) [lot S1]
 *      puis rapportée à la densité maximale du canal (255). Aucune position : le moteur pose les
 *      individus autour de la caméra.
 *
 * PUR et DÉTERMINISTE : bruit des contrats (`deriveSeed`), boucles dans l'ordre des indices, aucune
 * fonction transcendante (smoothstep, racines carrées).
 */
import {
  COVER_CHANNELS,
  deriveSeed,
  type AssetManifest,
  type CatalogSnapshot,
  type CoverChannel,
  type CoverLayer,
  type MapBlueprint,
  type RoadNetwork,
  type TerrainCover,
  type TerrainLayerRole,
} from "@terraloom/contracts";
import { Field2D } from "../core/field";
import { createFbm } from "../core/noise";
import { chamferDistance, quantizeTo255, type BiomeStageResult } from "./biomes";
import type { PlacedInstance } from "./scatter";
import { clamp, smoothstep, type SolverWarning } from "./terrain";

/** Rôles de sol jamais repeints par la litière de canopée. */
const PROTECTED_ROLES: ReadonlySet<TerrainLayerRole> = new Set(["slope", "peak", "shore", "path", "scree", "bed"]);
/** Ombre portée relative d'un buisson (houppier bas et clairsemé). */
const BUSH_SHADE = 0.55;
/** Rayon du houppier rapporté à la demi-largeur de la boîte de l'asset. */
const CROWN_FACTOR = 0.95;
/** Longueur d'onde des taches de couvert (m) et amplitude de la modulation. */
const PATCH_WAVELENGTH_M = 14;
const PATCH_AMPLITUDE = 0.35;
/** Rampes de l'opacité de la litière de canopée selon l'ombre. */
const CANOPY_LITTER_RAMP: readonly [number, number] = [0.15, 0.6];
/** Marge (m) autour de l'emprise d'un rocher ou d'un débris où le couvert ne pousse pas [lot S1, D-037]. */
export const DEBRIS_CLEARANCE_M = 0.25;
/** Sous-échantillons par côté de texel pour la part couverte par les emprises. */
const FOOTPRINT_SUBSAMPLES = 4;

export interface CoverStageInput {
  blueprint: MapBlueprint;
  catalog: CatalogSnapshot;
  sizeM: number;
  /** Hauteurs finales (après urbanisme). */
  heights: Field2D;
  biomes: BiomeStageResult;
  /** Splat après urbanisme (chemins compris) : il n'est pas modifié. */
  splat: Uint8Array;
  layerCount: number;
  /** Instances posées par la dispersion (arbres, buissons…). */
  instances: readonly PlacedInstance[];
  network: RoadNetwork;
  roadHalfWidthsM: readonly number[];
}

export interface CoverStageResult {
  /** Splat final : copie du splat d'entrée, litière de canopée peinte. */
  splat: Uint8Array;
  /** Ombre de canopée par texel du splat, 0..1. */
  shade: Float32Array;
  cover: TerrainCover | null;
  warnings: SolverWarning[];
}

/** Bande douce : 1 dans [lo, hi], 0 au-delà de `soft` hors de l'intervalle ; bords désactivables. */
function band(v: number, lo: number, hi: number, soft: number, lowEdge: boolean, highEdge: boolean): number {
  let f = 1;
  if (lowEdge) f *= smoothstep(lo - soft, lo + soft, v);
  if (highEdge) f *= smoothstep(hi + soft, hi - soft, v);
  return f;
}

/** Demi-largeur horizontale d'un asset (m, échelle 1). */
function halfWidth(a: AssetManifest): number {
  const b = a.bounds;
  return Math.max(Math.abs(b.min[0]), Math.abs(b.max[0]), Math.abs(b.min[2]), Math.abs(b.max[2]));
}

/** Ombre de canopée sur la grille n × n du splat (centres de cellule). */
export function canopyShade(instances: readonly PlacedInstance[], assets: ReadonlyMap<string, AssetManifest>, sizeM: number, n: number): Float32Array {
  const texel = sizeM / n;
  const half = sizeM / 2;
  const open = new Float64Array(n * n).fill(1); // Π(1 − sᵢ)
  for (const inst of instances) {
    const a = assets.get(inst.assetId);
    if (!a) continue;
    const k = a.category === "vegetation_tree" ? 1 : a.category === "vegetation_bush" ? BUSH_SHADE : 0;
    if (k === 0) continue;
    const R = halfWidth(a) * inst.scale * CROWN_FACTOR;
    if (!(R > 0)) continue;
    const reach = 1.25 * R;
    const [x, , z] = inst.position;
    const c0 = Math.max(0, Math.floor((x - reach + half) / texel));
    const c1 = Math.min(n - 1, Math.floor((x + reach + half) / texel));
    const r0 = Math.max(0, Math.floor((z - reach + half) / texel));
    const r1 = Math.min(n - 1, Math.floor((z + reach + half) / texel));
    for (let r = r0; r <= r1; r++) {
      const tz = -half + (r + 0.5) * texel - z;
      for (let c = c0; c <= c1; c++) {
        const tx = -half + (c + 0.5) * texel - x;
        const t = Math.sqrt(tx * tx + tz * tz) / R;
        if (t >= 1.25) continue;
        const s = k * (1 - smoothstep(0.75, 1.25, t));
        const i = r * n + c;
        open[i] = (open[i] as number) * (1 - s);
      }
    }
  }
  const field = new Field2D(n, n, { originX: -half + texel / 2, originZ: -half + texel / 2, extentX: (n - 1) * texel, extentZ: (n - 1) * texel });
  for (let i = 0; i < n * n; i++) field.data[i] = 1 - (open[i] as number);
  const radius = Math.max(1, Math.round(1 / texel));
  const blurred = field.blur(radius, 2);
  const out = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) out[i] = clamp(blurred.data[i] as number, 0, 1);
  return out;
}

/**
 * Part de chaque texel du splat couverte par l'emprise au sol des rochers et du bois mort posés [lot S1, D-037] :
 * parallélogramme des axes X et Z locaux de la boîte de l'asset projetés à l'horizontale (l'inclinaison des débris
 * est faible), élargi de `DEBRIS_CLEARANCE_M`, échantillonné en 4 × 4 points par texel. Le couvert est multiplié par
 * (1 − part) : les fougères ne traversent plus les troncs couchés ni les blocs.
 */
export function debrisFootprint(instances: readonly PlacedInstance[], assets: ReadonlyMap<string, AssetManifest>, sizeM: number, n: number): Float32Array {
  const texel = sizeM / n;
  const half = sizeM / 2;
  const S = FOOTPRINT_SUBSAMPLES;
  const out = new Float32Array(n * n);
  for (const inst of instances) {
    const a = assets.get(inst.assetId);
    if (!a || (a.category !== "rock" && a.category !== "prop")) continue;
    const [qx, qy, qz, qw] = inst.rotation;
    const sc = inst.scale;
    // axes X et Z locaux tournés (colonnes de la matrice du quaternion), composantes horizontales
    const xx = 1 - 2 * (qy * qy + qz * qz);
    const xz = 2 * (qx * qz - qw * qy);
    const zx = 2 * (qx * qz + qw * qy);
    const zz = 1 - 2 * (qx * qx + qy * qy);
    const b = a.bounds;
    const cxl = ((b.min[0] + b.max[0]) / 2) * sc;
    const czl = ((b.min[2] + b.max[2]) / 2) * sc;
    const hx = ((b.max[0] - b.min[0]) / 2) * sc + DEBRIS_CLEARANCE_M;
    const hz = ((b.max[2] - b.min[2]) / 2) * sc + DEBRIS_CLEARANCE_M;
    if (!(hx > 0 && hz > 0)) continue;
    const cx = inst.position[0] + xx * cxl + zx * czl;
    const cz = inst.position[2] + xz * cxl + zz * czl;
    const det = xx * zz - zx * xz;
    if (Math.abs(det) < 1e-6) continue;
    const reach = Math.sqrt(hx * hx + hz * hz);
    const c0 = Math.max(0, Math.floor((cx - reach + half) / texel));
    const c1 = Math.min(n - 1, Math.floor((cx + reach + half) / texel));
    const r0 = Math.max(0, Math.floor((cz - reach + half) / texel));
    const r1 = Math.min(n - 1, Math.floor((cz + reach + half) / texel));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        let hits = 0;
        for (let sr = 0; sr < S; sr++) {
          const dz = -half + (r + (sr + 0.5) / S) * texel - cz;
          for (let sc2 = 0; sc2 < S; sc2++) {
            const dx = -half + (c + (sc2 + 0.5) / S) * texel - cx;
            // coordonnées (u, v) le long des axes projetés : dx = u·xx + v·zx, dz = u·xz + v·zz
            const u = (dx * zz - dz * zx) / det;
            const v = (dz * xx - dx * xz) / det;
            if (Math.abs(u) <= hx && Math.abs(v) <= hz) hits++;
          }
        }
        if (hits === 0) continue;
        const i = r * n + c;
        out[i] = Math.min(1, (out[i] as number) + hits / (S * S));
      }
    }
  }
  return out;
}

/** Distance (m) de chaque texel à la chaussée la plus proche (0 sur la chaussée). */
export function roadDistance(network: RoadNetwork, halfWidths: readonly number[], sizeM: number, n: number): Float32Array {
  const texel = sizeM / n;
  const half = sizeM / 2;
  const source = new Uint8Array(n * n);
  let any = false;
  network.segments.forEach((seg, k) => {
    const hw = halfWidths[k] ?? 2;
    for (let p = 1; p < seg.points.length; p++) {
      const a = seg.points[p - 1]!;
      const b = seg.points[p]!;
      const ax = a[0];
      const az = a[2];
      const dx = b[0] - ax;
      const dz = b[2] - az;
      const len2 = dx * dx + dz * dz;
      const c0 = Math.max(0, Math.floor((Math.min(ax, b[0]) - hw + half) / texel));
      const c1 = Math.min(n - 1, Math.floor((Math.max(ax, b[0]) + hw + half) / texel));
      const r0 = Math.max(0, Math.floor((Math.min(az, b[2]) - hw + half) / texel));
      const r1 = Math.min(n - 1, Math.floor((Math.max(az, b[2]) + hw + half) / texel));
      for (let r = r0; r <= r1; r++) {
        const pz = -half + (r + 0.5) * texel;
        for (let c = c0; c <= c1; c++) {
          const px = -half + (c + 0.5) * texel;
          const u = len2 > 0 ? clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1) : 0;
          const qx = ax + u * dx - px;
          const qz = az + u * dz - pz;
          if (qx * qx + qz * qz <= hw * hw) {
            source[r * n + c] = 1;
            any = true;
          }
        }
      }
    }
  });
  if (!any) return new Float32Array(n * n).fill(Infinity);
  return chamferDistance(source, n, n, texel);
}

interface ChannelPlan {
  channel: CoverChannel;
  assetIds: string[];
  maxDensity: number;
}

/** Assets de couvert valides d'une couche (connus, `vegetation_ground`). */
function coverAssets(layer: CoverLayer, assets: ReadonlyMap<string, AssetManifest>, biomeId: string, warnings: SolverWarning[]): string[] {
  const out: string[] = [];
  for (const id of layer.assetIds) {
    const a = assets.get(id);
    if (!a) warnings.push({ stage: "scatter", code: "cover-unknown-asset", message: `couvert "${biomeId}/${layer.channel}" : asset absent du catalogue "${id}"` });
    else if (a.category !== "vegetation_ground")
      warnings.push({ stage: "scatter", code: "cover-bad-asset", message: `couvert "${biomeId}/${layer.channel}" : "${id}" n'est pas de catégorie vegetation_ground` });
    else out.push(id);
  }
  return out;
}

export function solveCover(input: CoverStageInput): CoverStageResult {
  const { catalog, sizeM, heights, biomes, layerCount: L, instances } = input;
  const warnings: SolverWarning[] = [];
  const n = biomes.splatResolution;
  const T = n * n;
  const B = biomes.biomes.length;
  const texel = sizeM / n;
  const half = sizeM / 2;
  const assets = new Map<string, AssetManifest>();
  for (const a of catalog.assets) assets.set(a.id, a);

  const shade = canopyShade(instances, assets, sizeM, n);

  // ---- 2. litière de canopée (biome dominant du texel)
  const splat = input.splat.slice();
  const hasCanopy = biomes.biomes.some((b) => b.rules.some((r) => r.rule.role === "canopy"));
  const slope = heights.slopeField();
  const last = heights.cols - 1;
  const gridOf = (i: number) => ((i + 0.5) / n) * last;
  if (hasCanopy) {
    const w = new Float64Array(L);
    const protectedLayer = new Uint8Array(L);
    for (let t = 0; t < T; t++) {
      const pb = biomes.biomes[biomes.biomeMap[t] as number];
      if (!pb) continue;
      const canopyRules = pb.rules.filter((r) => r.rule.role === "canopy");
      if (canopyRules.length === 0) continue;
      const s = shade[t] as number;
      if (s <= CANOPY_LITTER_RAMP[0]) continue;
      protectedLayer.fill(0);
      for (const r of pb.rules) if (PROTECTED_ROLES.has(r.rule.role)) protectedLayer[r.layer] = 1;
      let P = 0;
      for (let k = 0; k < L; k++) {
        w[k] = (splat[t * L + k] as number) / 255;
        if (protectedLayer[k]) P += w[k] as number;
      }
      const row = Math.floor(t / n);
      const col = t - row * n;
      const slopeDeg = slope.sampleGrid(gridOf(col), gridOf(row));
      for (const r of canopyRules) {
        let fit = smoothstep(CANOPY_LITTER_RAMP[0], CANOPY_LITTER_RAMP[1], s);
        if (r.rule.slopeDeg) fit *= band(slopeDeg, r.rule.slopeDeg[0], r.rule.slopeDeg[1], 4, true, true);
        const alpha = clamp(fit * r.rule.weight, 0, 1);
        if (alpha <= 0) continue;
        let soft = 0;
        for (let k = 0; k < L; k++) {
          if (protectedLayer[k]) continue;
          w[k] = (w[k] as number) * (1 - alpha);
          soft += w[k] as number;
        }
        w[r.layer] = (w[r.layer] as number) + Math.max(0, 1 - P - soft);
      }
      quantizeTo255(w, splat, t * L);
    }
  }

  // ---- 3. densités du couvert
  const plans: ChannelPlan[] = [];
  const perBiome: Array<Array<{ layer: CoverLayer; channelIndex: number; groundLayers: number[] }>> = [];
  for (const pb of biomes.biomes) {
    const list: Array<{ layer: CoverLayer; channelIndex: number; groundLayers: number[] }> = [];
    for (const layer of pb.rule.coverLayers ?? []) {
      const ids = coverAssets(layer, assets, pb.rule.id, warnings);
      if (ids.length === 0) continue;
      let plan = plans.find((p) => p.channel === layer.channel);
      if (!plan) {
        plan = { channel: layer.channel, assetIds: [], maxDensity: 0 };
        plans.push(plan);
      }
      for (const id of ids) {
        if (plan.assetIds.includes(id)) continue;
        if (plan.assetIds.length >= 4) {
          warnings.push({ stage: "scatter", code: "cover-too-many-assets", message: `couvert "${layer.channel}" : plus de 4 assets, "${id}" est écarté` });
          continue;
        }
        plan.assetIds.push(id);
      }
      plan.maxDensity = Math.max(plan.maxDensity, layer.densityPerM2);
      const roles = new Set(layer.groundRoles);
      const groundLayers = [...new Set(pb.rules.filter((r) => roles.has(r.rule.role)).map((r) => r.layer))].sort((a, b) => a - b);
      list.push({ layer, channelIndex: COVER_CHANNELS.indexOf(layer.channel), groundLayers });
    }
    perBiome.push(list);
  }
  if (plans.length === 0) return { splat, shade, cover: null, warnings };
  plans.sort((a, b) => COVER_CHANNELS.indexOf(a.channel) - COVER_CHANNELS.indexOf(b.channel));
  const maxOf = new Float64Array(COVER_CHANNELS.length);
  for (const p of plans) maxOf[COVER_CHANNELS.indexOf(p.channel)] = p.maxDensity;

  const roadDist = roadDistance(input.network, input.roadHalfWidthsM, sizeM, n);
  const covered = debrisFootprint(instances, assets, sizeM, n);
  const patches = COVER_CHANNELS.map((ch) => createFbm(deriveSeed(input.blueprint.seed, `cover/${ch}`), { frequency: 1 / PATCH_WAVELENGTH_M, octaves: 3, gain: 0.5 }));
  const density = new Uint8Array(T * 4);
  const acc = new Float64Array(4);
  for (let row = 0; row < n; row++) {
    const gz = gridOf(row);
    const z = -half + (row + 0.5) * texel;
    for (let col = 0; col < n; col++) {
      const t = row * n + col;
      const gx = gridOf(col);
      const x = -half + (col + 0.5) * texel;
      acc.fill(0);
      const slopeDeg = slope.sampleGrid(gx, gz);
      const moisture = biomes.moisture.sampleGrid(gx, gz);
      const water = biomes.waterDistance.sampleGrid(gx, gz);
      const road = roadDist[t] as number;
      const s = shade[t] as number;
      for (let b = 0; b < B; b++) {
        const wb = biomes.biomeWeights[t * B + b] as number;
        if (wb < 1e-4) continue;
        for (const e of perBiome[b]!) {
          const l = e.layer;
          let ground = 0;
          for (const k of e.groundLayers) ground += splat[t * L + k] as number;
          ground /= 255;
          if (ground <= 0) continue;
          let f = ground;
          f *= band(slopeDeg, l.slopeDeg[0], l.slopeDeg[1], 4, l.slopeDeg[0] > 0, l.slopeDeg[1] < 90);
          if (l.moisture) f *= band(moisture, l.moisture[0], l.moisture[1], 0.05, l.moisture[0] > 0, l.moisture[1] < 1);
          f *= band(s, l.canopy[0], l.canopy[1], 0.08, l.canopy[0] > 0, l.canopy[1] < 1);
          f *= smoothstep(l.avoid.roadsM, l.avoid.roadsM + 1.5, road);
          f *= smoothstep(l.avoid.waterM, l.avoid.waterM + 1.5, water);
          if (f <= 0) continue;
          acc[e.channelIndex] = (acc[e.channelIndex] as number) + wb * l.densityPerM2 * f;
        }
      }
      const free = 1 - (covered[t] as number);
      if (free <= 0) continue;
      for (let k = 0; k < 4; k++) {
        const max = maxOf[k] as number;
        if (!(max > 0) || (acc[k] as number) <= 0) continue;
        const patch = clamp(1 + PATCH_AMPLITUDE * patches[k]!(x, z), 0.3, 1.6);
        density[t * 4 + k] = Math.round(255 * clamp(((acc[k] as number) * patch * free) / max, 0, 1));
      }
    }
  }
  const cover: TerrainCover = {
    resolution: n,
    layers: plans.map((p) => ({ channel: p.channel, assetIds: p.assetIds, densityPerM2: p.maxDensity })),
    density,
  };
  return { splat, shade, cover, warnings };
}
