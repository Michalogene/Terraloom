/**
 * Étape 3 — BIOMES ET SOLS : climat + relief + eau -> carte de biomes et carte de mélange des sols.
 *
 *   1. Champs climatiques aux sommets du terrain :
 *        - température (°C) : niveau qualitatif du blueprint, latitude, gradient adiabatique
 *          (6,5 °C/km au-dessus du point le plus bas), exposition au soleil, bruit doux ;
 *        - humidité (0..1) : niveau qualitatif, proximité de l'eau (distance de chanfrein aux
 *          rivières, lacs et mer), écoulement accumulé, pente, bruit doux.
 *   2. Attribution : chaque biome demandé a une aptitude = adéquation de sa niche climatique
 *      (`BiomeRule.climate` : température, humidité, altitude) ; pour un biome ancré, l'ancre
 *      (intention spatiale explicite) prime et la niche ne fait que moduler. Un
 *      multiplicateur par biome est ajusté itérativement jusqu'à ce que les surfaces suivent
 *      les poids de `climate.biomes` (corrigés par la plausibilité de chaque niche sur la carte),
 *      avec une part plancher : chaque biome demandé couvre une surface non nulle.
 *   3. Transitions : poids de biome doux (aptitude relative^4 normalisée) ; `biomeMap` = biome dominant.
 *   4. Sols : pour chaque biome, ses `terrainLayers` sont peints en couches — base(s), puis
 *      humide, rive, roche, éboulis, lit, sommet (et chemin, laissé à zéro pour l'étape des routes ;
 *      litière de canopée, peinte après la dispersion) — avec des bords doux sur `slopeDeg` /
 *      `altitudeM` ; les biomes sont mélangés selon leurs poids ; quantification à la plus grande
 *      partie fractionnaire : somme EXACTEMENT 255 par texel.
 *   5. Sols pilotés par le relief [lot R2] : la roche suit la roche à nu de l'érosion (roche en place
 *      ou paroi raide, que les dépôts ne couvrent pas, comme le masque `rock`), les éboulis suivent les
 *      dépôts du glissement thermique (masque `scree`), le sol humide l'indice topographique
 *      d'humidité (masque `wetness`) ou l'humidité du climat, la rive et le lit la distance à l'eau
 *      libre. Un bruit fractal de ≈ 12 m rompt les bords : ce ne sont jamais des courbes de niveau.
 *
 * `climate.season` n'intervient pas : un biome décrit un climat moyen, pas l'aspect saisonnier.
 *
 * Convention des texels (identique au monde simulé des contrats) : le texel (col, row) couvre
 * la cellule centrée en x = −sizeM/2 + (col + ½)·sizeM/n, z = −sizeM/2 + (row + ½)·sizeM/n.
 *
 * PUR et DÉTERMINISTE : bruits des contrats, sommes et argmax dans l'ordre des indices,
 * départage par indice, aucune fonction transcendante (puissances entières par multiplications).
 */
import {
  deriveSeed,
  type BiomeRule,
  type CatalogSnapshot,
  type Compass,
  type MapBlueprint,
  type Qualitative,
  type Terrain,
  type TerrainLayerRule,
} from "@terraloom/contracts";
import { Field2D } from "../core/field";
import { createFbm } from "../core/noise";
import { WATER_LAKE, WATER_RIVER, WATER_SEA, type HydrologyResult } from "./hydrology";
import { multiFlowArea, rockExposure, topographicWetness } from "./masks";
import { anchorPoint, clamp, smoothstep, type SolverWarning, type TerrainStageResult } from "./terrain";

// =====================================================================================
// constantes
// =====================================================================================

/** Température moyenne (°C) au point le plus bas de la carte selon `climate.temperature`. */
export const BASE_TEMPERATURE_C: Readonly<Record<Qualitative, number>> = {
  very_low: -6,
  low: 3,
  medium: 11,
  high: 19,
  very_high: 27,
};

/** Humidité de fond (0..1) selon `climate.humidity`. */
export const BASE_MOISTURE: Readonly<Record<Qualitative, number>> = {
  very_low: 0.12,
  low: 0.28,
  medium: 0.45,
  high: 0.6,
  very_high: 0.75,
};

/** Gradient adiabatique standard (°C/m). */
export const LAPSE_RATE_C_PER_M = 0.0065;

/** Ordre de peinture des rôles de sol (la base d'abord, le chemin en dernier). */
const ROLE_ORDER: Readonly<Record<TerrainLayerRule["role"], number>> = {
  base: 0,
  canopy: 1,
  wet: 2,
  shore: 3,
  slope: 4,
  scree: 5,
  bed: 6,
  peak: 7,
  path: 8,
};

/**
 * Seuils des sols pilotés par le relief [lot R2, D-020]. Épaisseurs en mètres, TWI sans unité.
 *  - roche : roche à nu de 0,15 (traces) à 0,55 (paroi) ;
 *  - éboulis : dépôt de 4 cm (pierres éparses) à 30 cm (cône continu) ;
 *  - sol humide : TWI de 10 à 13 (fonds de vallon, replats drainés) ;
 *  - une couverture de 25 cm d'alluvions ou d'éboulis cache la pente rocheuse.
 */
export const SOIL_THRESHOLDS = {
  rock: [0.15, 0.55],
  screeM: [0.04, 0.3],
  twi: [10, 13],
  coverM: 0.25,
  /** Longueur d'onde (m) du bruit qui rompt les bords des sols. */
  edgeWavelengthM: 12,
} as const;

/** Part de surface minimale garantie à chaque biome demandé. */
const MIN_BIOME_SHARE = 0.03;
/** Netteté des transitions : exposant entier appliqué aux aptitudes relatives (4 = fondu large). */
const TRANSITION_SHARPNESS = 4;
/** Attrait résiduel d'une ancre loin d'elle, et poids minimal de la niche pour un biome ancré. */
const ANCHOR_FLOOR = 0.02;
const NICHE_FLOOR = 0.2;
/** Nombre maximal de couches de sol (contrat `Terrain.layers`). */
const MAX_LAYERS = 8;
/** Nombre maximal de biomes simultanés (au-delà, les plus légers sont écartés). */
export const MAX_BIOMES = 16;

// =====================================================================================
// sorties
// =====================================================================================

export interface BiomeStageOptions {
  /** Texels par côté des cartes de biomes et de mélange. Défaut : résolution du terrain − 1. */
  splatResolution?: number;
}

/** Biome retenu, dans l'ordre de `biomeIds`. */
export interface PlacedBiome {
  rule: BiomeRule;
  /** Poids demandé (somme des doublons). */
  weight: number;
  anchor: Compass | null;
  /** Part de surface visée (terres émergées). */
  targetShare: number;
  /** Part de surface obtenue (texels terrestres où il domine). */
  coverage: number;
  /** Indice de sa couche « path » dans `layers`, ou −1. */
  pathLayer: number;
  /** Règles de sol retenues, dans l'ordre de peinture, avec l'indice de leur couche dans `layers`. */
  rules: readonly PreparedRule[];
}

export interface BiomeStageResult {
  splatResolution: number;
  layers: Terrain["layers"];
  /** (row · n + col) · layers.length + k -> poids 0..255 ; somme exactement 255 par texel. */
  splat: Uint8Array;
  biomeIds: string[];
  biomeMap: Uint8Array;
  /** (row · n + col) · biomeIds.length + b -> poids doux du biome b (somme 1 par texel). */
  biomeWeights: Float32Array;
  biomes: PlacedBiome[];
  /** Champs aux sommets du terrain. */
  temperature: Field2D;
  moisture: Field2D;
  /** Distance (m) à l'eau libre la plus proche (rivière, lac, mer). */
  waterDistance: Field2D;
  /** Aire drainée sur `hydro.routing` (null si aucun sol humide) : reprise par les masques du relief. */
  drainageArea: Float64Array | null;
  /** Indice topographique d'humidité aux sommets (null sans aire drainée) [lot E1]. */
  twi: Field2D | null;
  /** Roche à nu 0..1 aux sommets, comme le masque `rock` [lot E1]. */
  rock: Field2D;
  /** Épaisseur des éboulis (m) aux sommets, comme le masque `scree` [lot S1]. */
  scree: Field2D;
  warnings: SolverWarning[];
}

// =====================================================================================
// champs
// =====================================================================================

/**
 * Transformée de distance par chanfrein 5 × 5 (deux passes ; coûts 1, √2 et √5 pas de grille,
 * erreur relative ≤ 3 % face à la distance euclidienne) depuis les sommets où `source` vaut 1.
 * Infinity s'il n'y a aucune source.
 */
export function chamferDistance(source: Uint8Array, cols: number, rows: number, spacing: number): Float32Array {
  const d = new Float32Array(cols * rows).fill(Infinity);
  for (let i = 0; i < d.length; i++) if (source[i]) d[i] = 0;
  // Demi-masque « avant » (lignes précédentes et colonne de gauche) ; la passe arrière le retourne.
  const DC = [-1, -1, 0, 1, -2, -1, 1, 2];
  const DR = [0, -1, -1, -1, -1, -2, -2, -1];
  const COST = DC.map((dc, k) => Math.sqrt(dc * dc + (DR[k] as number) * (DR[k] as number)) * spacing);
  const pass = (forward: boolean) => {
    const s = forward ? 1 : -1;
    for (let rr = 0; rr < rows; rr++) {
      const r = forward ? rr : rows - 1 - rr;
      for (let cc = 0; cc < cols; cc++) {
        const c = forward ? cc : cols - 1 - cc;
        const i = r * cols + c;
        let v = d[i] as number;
        for (let k = 0; k < 8; k++) {
          const nc = c + s * (DC[k] as number);
          const nr = r + s * (DR[k] as number);
          if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
          const cand = (d[nr * cols + nc] as number) + (COST[k] as number);
          if (cand < v) v = cand;
        }
        d[i] = v;
      }
    }
  };
  pass(true);
  pass(false);
  return d;
}

/** Adéquation d'une valeur à un intervalle : 1 dedans, décroissance rationnelle (> 0) dehors. */
export function nicheFit(v: number, lo: number, hi: number, sigma: number): number {
  const d = v < lo ? lo - v : v > hi ? v - hi : 0;
  if (d === 0) return 1;
  const t = d / sigma;
  return 1 / (1 + t * t);
}

/** Rampe douce : ≈1 dans [lo, hi], 0 au-delà de `soft` des bornes. */
function rangeRamp(v: number, lo: number, hi: number, soft: number): number {
  return smoothstep(lo - soft, lo + soft, v) * (1 - smoothstep(hi - soft, hi + soft, v));
}

/** x^k (k entier ≥ 1) par multiplications successives : exact et identique partout. */
function powInt(x: number, k: number): number {
  let r = x;
  for (let i = 1; i < k; i++) r *= x;
  return r;
}

interface ClimateFields {
  temperature: Field2D;
  moisture: Field2D;
  waterDistance: Field2D;
  slope: Field2D;
  /** Sols pilotés par le relief [lot R2] : roche à nu, éboulis (m), part non couverte, TWI. */
  rock: Field2D;
  scree: Field2D;
  uncovered: Field2D;
  twi: Field2D;
  /** Aire drainée multidirectionnelle (m²) sur la surface d'écoulement, si calculée (sol humide demandé). */
  area: Float64Array | null;
}

function climateFields(blueprint: MapBlueprint, terrain: TerrainStageResult, hydro: HydrologyResult, seed: number, needTwi: boolean): ClimateFields {
  const h = hydro.heights;
  const W = h.cols;
  const H = h.rows;
  const N = W * H;
  const sizeM = terrain.sizeM;
  const [lo] = terrain.elevationRangeM;
  const lat = blueprint.lighting.latitudeDeg;
  const t0 = BASE_TEMPERATURE_C[blueprint.climate.temperature] + clamp((40 - Math.abs(lat)) * 0.12, -4, 4);
  const sunSide = lat >= 0 ? 1 : -1; // hémisphère Nord : versants exposés au Sud (+Z) plus chauds
  const m0 = BASE_MOISTURE[blueprint.climate.humidity];

  const isWater = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const m = hydro.waterMask[i];
    if (m === WATER_RIVER || m === WATER_LAKE || m === WATER_SEA) isWater[i] = 1;
  }
  const waterDistance = h.like();
  waterDistance.data.set(chamferDistance(isWater, W, H, h.spacingX));
  const slope = h.slopeField();

  const noiseFreq = 3 / sizeM;
  const tNoise = createFbm(deriveSeed(seed, "temperature"), { octaves: 3, frequency: noiseFreq });
  const mNoise = createFbm(deriveSeed(seed, "moisture"), { octaves: 3, frequency: noiseFreq });
  const wetReach = clamp(0.08 * sizeM, 40, 400);
  const g: [number, number] = [0, 0];
  const temperature = h.like();
  const moisture = h.like();
  // champs du relief, calculés comme les masques du `.tlw` (même roche à nu, même TWI)
  // aire drainée (TWI) : seulement si un biome a un sol humide
  const area = needTwi ? multiFlowArea(hydro.routing, W, H, h.spacingX) : null;
  const rock = h.like();
  const scree = h.like();
  const uncovered = h.like();
  const twi = h.like();
  for (let r = 0; r < H; r++) {
    const z = h.worldZ(r);
    for (let c = 0; c < W; c++) {
      const x = h.worldX(c);
      const i = r * W + c;
      h.gradientAt(c, r, g);
      const exposure = (-g[1] / Math.sqrt(1 + g[0] * g[0] + g[1] * g[1])) * sunSide;
      temperature.data[i] = t0 - LAPSE_RATE_C_PER_M * ((h.data[i] as number) - lo) + 2 * exposure + 1.2 * tNoise(x, z);

      const grad = Math.sqrt(g[0] * g[0] + g[1] * g[1]);
      const sed = terrain.sediment[i] as number;
      const scr = terrain.scree[i] as number;
      rock.data[i] = rockExposure(grad, terrain.rock[i] as number, sed, scr);
      scree.data[i] = scr;
      uncovered.data[i] = 1 - Math.min(1, (sed + scr) / SOIL_THRESHOLDS.coverM);
      twi.data[i] = area ? topographicWetness(area[i] as number, grad, h.spacingX) : 0;

      const near = 1 - smoothstep(0, wetReach, waterDistance.data[i] as number);
      const wet = smoothstep(0, 1, Math.sqrt((hydro.flow[i] as number) / hydro.riverThreshold));
      const steep = smoothstep(10, 40, slope.data[i] as number);
      moisture.data[i] = clamp(m0 + 0.3 * near + 0.15 * wet - 0.15 * steep + 0.07 * mNoise(x, z), 0, 1);
    }
  }
  return { temperature, moisture, waterDistance, slope, rock, scree, uncovered, twi, area };
}

// =====================================================================================
// sols : peinture des couches d'un biome
// =====================================================================================

export interface PreparedRule {
  rule: TerrainLayerRule;
  layer: number;
}

interface TexelState {
  height: number;
  slopeDeg: number;
  moisture: number;
  waterDistance: number;
  /** Roche à nu (0..1), éboulis (m), part non couverte par les dépôts (0..1), TWI. [lot R2] */
  rock: number;
  screeM: number;
  uncovered: number;
  twi: number;
  /** Bruits de bord, ≈ −1..1. */
  edge: number;
  edge2: number;
}

/**
 * Poids des couches d'UN biome au texel (somme 1), ajoutés à `out` multipliés par `scale`.
 * Les bases se partagent le sol au prorata de leur `weight` ; chaque autre règle repeint
 * par-dessus avec une opacité = adéquation × `weight` (bornée à 1).
 */
function paintBiome(
  rules: readonly PreparedRule[],
  s: TexelState,
  ctx: { lo: number; hi: number; shoreM: number; bedM: number },
  work: Float64Array,
  out: Float64Array,
  scale: number,
): void {
  work.fill(0);
  let baseSum = 0;
  for (const p of rules) if (p.rule.role === "base") baseSum += p.rule.weight;
  if (baseSum > 0) {
    for (const p of rules) if (p.rule.role === "base") work[p.layer] = (work[p.layer] as number) + p.rule.weight / baseSum;
  } else work[(rules[0] as PreparedRule).layer] = 1;
  const span = ctx.hi - ctx.lo;
  const altSoft = Math.max(2, 0.03 * span);
  // Des dépôts ne cachent la roche que si le biome a un sol d'éboulis pour les dessiner.
  let hasScree = false;
  for (const p of rules) if (p.rule.role === "scree") hasScree = true;
  const uncovered = hasScree ? s.uncovered : 1;
  for (const p of rules) {
    const { rule } = p;
    // `canopy` : peint après la dispersion, d'après l'ombre des arbres posés (étape `cover`).
    if (rule.role === "base" || rule.role === "path" || rule.role === "canopy") continue;
    let fit: number;
    let banded = false;
    const T = SOIL_THRESHOLDS;
    switch (rule.role) {
      case "slope": {
        // pente raide que les dépôts ne couvrent pas, ou roche à nu laissée par l'érosion
        const ramp = rule.slopeDeg ? rangeRamp(s.slopeDeg, rule.slopeDeg[0], rule.slopeDeg[1], 4) : rangeRamp(s.slopeDeg, 28, 90, 4);
        fit = Math.max(ramp * uncovered, smoothstep(T.rock[0], T.rock[1], s.rock + 0.15 * s.edge));
        banded = true;
        break;
      }
      case "scree":
        fit = smoothstep(T.screeM[0], T.screeM[1], s.screeM * (1 + 0.35 * s.edge));
        break;
      case "peak":
        fit = rule.altitudeM ? 1 : smoothstep(ctx.lo + 0.75 * span, ctx.lo + 0.9 * span, s.height);
        break;
      case "shore":
        fit = 1 - smoothstep(0.5 * ctx.shoreM, ctx.shoreM, s.waterDistance + 0.25 * ctx.shoreM * s.edge2);
        break;
      case "bed":
        fit = 1 - smoothstep(0.4 * ctx.bedM, ctx.bedM, s.waterDistance + 0.2 * ctx.bedM * s.edge2);
        break;
      case "wet":
        fit = Math.max(smoothstep(0.55, 0.8, s.moisture), smoothstep(T.twi[0], T.twi[1], s.twi + s.edge));
        break;
    }
    if (rule.slopeDeg && !banded) fit *= rangeRamp(s.slopeDeg, rule.slopeDeg[0], rule.slopeDeg[1], 4);
    if (rule.altitudeM) fit *= rangeRamp(s.height, rule.altitudeM[0], rule.altitudeM[1], altSoft);
    const alpha = clamp(fit * rule.weight, 0, 1);
    if (alpha <= 0) continue;
    for (let k = 0; k < work.length; k++) work[k] = (work[k] as number) * (1 - alpha);
    work[p.layer] = (work[p.layer] as number) + alpha;
  }
  for (let k = 0; k < work.length; k++) out[k] = (out[k] as number) + scale * (work[k] as number);
}

/**
 * Quantifie des poids positifs en octets dont la somme vaut EXACTEMENT 255 (méthode de la plus
 * grande partie fractionnaire, départage par indice). Écrit dans `dst` à partir de `offset`.
 */
export function quantizeTo255(weights: ArrayLike<number>, dst: Uint8Array, offset: number): void {
  const n = weights.length;
  let total = 0;
  for (let k = 0; k < n; k++) total += Math.max(0, weights[k] as number);
  if (!(total > 0)) {
    dst[offset] = 255;
    for (let k = 1; k < n; k++) dst[offset + k] = 0;
    return;
  }
  let assigned = 0;
  const frac = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const v = (Math.max(0, weights[k] as number) / total) * 255;
    const f = Math.floor(v);
    dst[offset + k] = f;
    frac[k] = v - f;
    assigned += f;
  }
  for (let left = 255 - assigned; left > 0; left--) {
    let best = 0;
    for (let k = 1; k < n; k++) if ((frac[k] as number) > (frac[best] as number)) best = k;
    dst[offset + best] = (dst[offset + best] as number) + 1;
    frac[best] = -1;
  }
}

// =====================================================================================
// étape
// =====================================================================================

export function solveBiomes(
  blueprint: MapBlueprint,
  catalog: CatalogSnapshot,
  terrain: TerrainStageResult,
  hydro: HydrologyResult,
  options: BiomeStageOptions = {},
): BiomeStageResult {
  const warnings: SolverWarning[] = [];
  const seed = deriveSeed(blueprint.seed, "biomes");
  const sizeM = terrain.sizeM;
  const [lo, hi] = terrain.elevationRangeM;
  const n = options.splatResolution ?? terrain.resolution - 1;
  if (!Number.isInteger(n) || n < 2) throw new RangeError(`splatResolution invalide (${n})`);

  // ---- biomes demandés (doublons fusionnés, inconnus signalés)
  const requested: { rule: BiomeRule; weight: number; anchor: Compass | null }[] = [];
  for (const b of blueprint.climate.biomes) {
    const rule = catalog.biomes.find((r) => r.id === b.biomeId);
    if (!rule) {
      warnings.push({ stage: "biomes", code: "unknown-biome", message: `biome absent du catalogue : "${b.biomeId}"` });
      continue;
    }
    const prev = requested.find((e) => e.rule.id === rule.id);
    if (prev) {
      prev.weight += b.weight;
      prev.anchor ??= b.anchor;
    } else requested.push({ rule, weight: b.weight, anchor: b.anchor });
  }
  if (requested.length === 0) {
    if (catalog.biomes.length === 0) throw new Error("solveBiomes : le catalogue ne contient aucun biome");
    warnings.push({ stage: "biomes", code: "fallback-biomes", message: "aucun biome demandé n'existe : tous les biomes du catalogue sont candidats" });
    for (const rule of catalog.biomes) requested.push({ rule, weight: 1, anchor: null });
  }
  if (requested.length > MAX_BIOMES) {
    const dropped = requested
      .map((e, i) => ({ e, i }))
      .sort((a, b) => b.e.weight - a.e.weight || a.i - b.i)
      .slice(MAX_BIOMES)
      .map(({ i }) => i);
    for (const i of dropped.sort((a, b) => b - a)) {
      warnings.push({ stage: "biomes", code: "too-many-biomes", message: `plus de ${MAX_BIOMES} biomes : "${requested[i]!.rule.id}" est écarté` });
      requested.splice(i, 1);
    }
  }
  const B = requested.length;

  // ---- couches de sol : matériaux connus, ordre d'apparition, 8 au plus
  const materials = new Map(catalog.materials.map((m) => [m.id, m] as const));
  const layers: Terrain["layers"] = [];
  const layerOf = new Map<string, number>();
  const prepared: PreparedRule[][] = requested.map(({ rule }) => {
    const ordered = rule.terrainLayers
      .map((r, i) => ({ r, i }))
      .sort((a, b) => ROLE_ORDER[a.r.role] - ROLE_ORDER[b.r.role] || a.i - b.i)
      .map((e) => e.r);
    const out: PreparedRule[] = [];
    for (const r of ordered) {
      const mat = materials.get(r.materialId);
      if (!mat) {
        warnings.push({ stage: "biomes", code: "unknown-material", message: `matériau absent du catalogue : "${r.materialId}" (biome "${rule.id}")` });
        continue;
      }
      let layer = layerOf.get(r.materialId);
      if (layer === undefined) {
        if (layers.length >= MAX_LAYERS) {
          warnings.push({ stage: "biomes", code: "too-many-layers", message: `plus de ${MAX_LAYERS} matériaux de sol : "${r.materialId}" est remplacé par la base` });
          continue;
        }
        layer = layers.length;
        layers.push({ materialId: r.materialId, tilingM: mat.tilingM });
        layerOf.set(r.materialId, layer);
      }
      out.push({ rule: r, layer });
    }
    return out;
  });
  if (layers.length === 0) throw new Error("solveBiomes : aucun matériau de sol des biomes n'existe dans le catalogue");
  prepared.forEach((rules, b) => {
    if (rules.length === 0) {
      warnings.push({ stage: "biomes", code: "biome-without-ground", message: `le biome "${requested[b]!.rule.id}" n'a aucun sol utilisable : couche 0 par défaut` });
      rules.push({ rule: { materialId: layers[0]!.materialId, role: "base", slopeDeg: null, altitudeM: null, weight: 1 }, layer: 0 });
    }
  });
  const L = layers.length;

  // ---- champs climatiques aux sommets
  const roleUsed = (roles: readonly TerrainLayerRule["role"][]) => prepared.some((rules) => rules.some((p) => roles.includes(p.rule.role)));
  // TWI aussi pour la niche d'humidité des espèces [lot E1]
  const ecologyMoisture = requested.some((e) => e.rule.scatterLayers.some((l) => l.ecology?.niche.moisture));
  const fields = climateFields(blueprint, terrain, hydro, seed, roleUsed(["wet"]) || ecologyMoisture);
  const needEdge = roleUsed(["slope", "scree", "shore", "bed", "wet"]);
  const heights = hydro.heights;

  // ---- état de chaque texel (échantillonnage bilinéaire des champs aux centres de cellule)
  const T = n * n;
  const tex = {
    height: new Float32Array(T),
    slope: new Float32Array(T),
    temp: new Float32Array(T),
    moist: new Float32Array(T),
    water: new Float32Array(T),
    rock: new Float32Array(T),
    scree: new Float32Array(T),
    uncovered: new Float32Array(T),
    twi: new Float32Array(T),
    land: new Uint8Array(T),
  };
  const last = heights.cols - 1;
  for (let row = 0; row < n; row++) {
    const gz = ((row + 0.5) / n) * last;
    for (let col = 0; col < n; col++) {
      const gx = ((col + 0.5) / n) * last;
      const t = row * n + col;
      tex.height[t] = heights.sampleGrid(gx, gz);
      tex.slope[t] = fields.slope.sampleGrid(gx, gz);
      tex.temp[t] = fields.temperature.sampleGrid(gx, gz);
      tex.moist[t] = fields.moisture.sampleGrid(gx, gz);
      tex.water[t] = fields.waterDistance.sampleGrid(gx, gz);
      tex.rock[t] = fields.rock.sampleGrid(gx, gz);
      tex.scree[t] = fields.scree.sampleGrid(gx, gz);
      tex.uncovered[t] = fields.uncovered.sampleGrid(gx, gz);
      tex.twi[t] = fields.twi.sampleGrid(gx, gz);
      const vi = Math.round(gz) * heights.cols + Math.round(gx);
      tex.land[t] = hydro.waterMask[vi] === WATER_SEA ? 0 : 1;
    }
  }
  let landCount = 0;
  for (let t = 0; t < T; t++) landCount += tex.land[t] as number;
  const countsLand = landCount >= 0.01 * T;

  // ---- aptitude brute de chaque biome à chaque texel
  const span = Math.max(1, hi - lo);
  const sigmaT = 2.5;
  const sigmaM = 0.1;
  const sigmaA = Math.max(15, 0.1 * span);
  const fit = new Float32Array(T * B);
  const anchors = requested.map((e) => (e.anchor ? anchorPoint(e.anchor, sizeM) : null));
  const plausibility = new Float64Array(B);
  for (let row = 0; row < n; row++) {
    const z = -sizeM / 2 + ((row + 0.5) * sizeM) / n;
    for (let col = 0; col < n; col++) {
      const x = -sizeM / 2 + ((col + 0.5) * sizeM) / n;
      const t = row * n + col;
      for (let b = 0; b < B; b++) {
        const cl = requested[b]!.rule.climate;
        const f =
          nicheFit(tex.temp[t] as number, cl.temperatureC[0], cl.temperatureC[1], sigmaT) *
          nicheFit(tex.moist[t] as number, cl.moisture[0], cl.moisture[1], sigmaM) *
          nicheFit(tex.height[t] as number, cl.altitudeM[0], cl.altitudeM[1], sigmaA);
        if (!countsLand || tex.land[t]) plausibility[b] = (plausibility[b] as number) + f;
        // Biome ancré : l'ancre (intention explicite) prime, la niche ne fait que moduler.
        const a = anchors[b];
        if (a) {
          const dx = x - a[0];
          const dz = z - a[1];
          const near = 1 - smoothstep(0, 0.75 * sizeM, Math.sqrt(dx * dx + dz * dz));
          fit[t * B + b] = (ANCHOR_FLOOR + (1 - ANCHOR_FLOOR) * near * near) * (NICHE_FLOOR + (1 - NICHE_FLOOR) * f);
        } else fit[t * B + b] = f;
      }
    }
  }
  const counted = countsLand ? landCount : T;
  for (let b = 0; b < B; b++) plausibility[b] = (plausibility[b] as number) / counted;

  // ---- parts visées : poids × plausibilité de la niche, plancher MIN_BIOME_SHARE
  const target = new Float64Array(B);
  {
    let sum = 0;
    for (let b = 0; b < B; b++) {
      target[b] = requested[b]!.weight * (0.25 + 0.75 * (plausibility[b] as number));
      sum += target[b] as number;
    }
    const floor = Math.min(MIN_BIOME_SHARE, 1 / B);
    let free = 1;
    let rest = 0;
    for (let b = 0; b < B; b++) {
      target[b] = (target[b] as number) / sum;
      if ((target[b] as number) < floor) {
        target[b] = -1;
        free -= floor;
      } else rest += target[b] as number;
    }
    for (let b = 0; b < B; b++) target[b] = (target[b] as number) < 0 ? floor : ((target[b] as number) / rest) * free;
  }

  // ---- multiplicateurs ajustés jusqu'à atteindre les parts visées
  const mult = new Float64Array(B).fill(1);
  const share = new Float64Array(B);
  const dominantShares = () => {
    share.fill(0);
    for (let t = 0; t < T; t++) {
      if (countsLand && !tex.land[t]) continue;
      let best = 0;
      let bestV = -1;
      for (let b = 0; b < B; b++) {
        const v = (fit[t * B + b] as number) * (mult[b] as number);
        if (v > bestV) {
          bestV = v;
          best = b;
        }
      }
      share[best] = (share[best] as number) + 1;
    }
    for (let b = 0; b < B; b++) share[b] = (share[b] as number) / counted;
  };
  if (B > 1) {
    // Pas multiplicatif propre à chaque biome, réduit à chaque changement de signe de l'écart
    // (à la Rprop) : la part d'un biome est une fonction en escalier de son multiplicateur,
    // un pas fixe oscillerait. On garde le meilleur jeu rencontré.
    const step = new Float64Array(B).fill(2);
    const lastSign = new Int8Array(B);
    const bestMult = mult.slice();
    let bestErr = Infinity;
    for (let it = 0; it < 120; it++) {
      dominantShares();
      let worst = 0;
      for (let b = 0; b < B; b++) worst = Math.max(worst, Math.abs((share[b] as number) - (target[b] as number)));
      if (worst < bestErr) {
        bestErr = worst;
        bestMult.set(mult);
      }
      if (worst < 0.002) break;
      for (let b = 0; b < B; b++) {
        const gap = (target[b] as number) - (share[b] as number);
        const sign = gap > 0.0005 ? 1 : gap < -0.0005 ? -1 : 0;
        if (sign !== 0 && lastSign[b] !== 0 && sign !== lastSign[b]) step[b] = Math.max(1.0001, Math.sqrt(step[b] as number));
        if (sign > 0) mult[b] = (mult[b] as number) * (step[b] as number);
        else if (sign < 0) mult[b] = (mult[b] as number) / (step[b] as number);
        if (sign !== 0) lastSign[b] = sign;
      }
      // renormalisation : les multiplicateurs n'ont de sens que relativement
      let m = 0;
      for (let b = 0; b < B; b++) m = Math.max(m, mult[b] as number);
      for (let b = 0; b < B; b++) mult[b] = (mult[b] as number) / m;
    }
    mult.set(bestMult);
  }
  dominantShares();
  // Filet de sécurité : un biome encore absent prend les texels où il est relativement le plus apte.
  for (let b = 0; b < B; b++) {
    if ((share[b] as number) > 0) continue;
    let bestT = -1;
    let bestR = -1;
    for (let t = 0; t < T; t++) {
      if (countsLand && !tex.land[t]) continue;
      let other = 0;
      for (let o = 0; o < B; o++) if (o !== b) other = Math.max(other, (fit[t * B + o] as number) * (mult[o] as number));
      const r = (fit[t * B + b] as number) / (other || 1e-30);
      if (r > bestR) {
        bestR = r;
        bestT = t;
      }
    }
    if (bestT >= 0) {
      let other = 0;
      for (let o = 0; o < B; o++) if (o !== b) other = Math.max(other, (fit[bestT * B + o] as number) * (mult[o] as number));
      mult[b] = (1.0001 * other) / (fit[bestT * B + b] as number);
      warnings.push({ stage: "biomes", code: "biome-forced", message: `le biome "${requested[b]!.rule.id}" a dû être forcé hors de sa niche` });
    }
    dominantShares();
  }

  // ---- poids doux, carte des biomes, mélange des sols
  const biomeMap = new Uint8Array(T);
  const biomeWeights = new Float32Array(T * B);
  const splat = new Uint8Array(T * L);
  const work = new Float64Array(L);
  const mix = new Float64Array(L);
  const soft = new Float64Array(B);
  const shoreM = Math.max(3, 2 * heights.spacingX);
  const bedM = Math.max(1.5, 1.25 * heights.spacingX);
  const paintCtx = { lo, hi, shoreM, bedM };
  const state: TexelState = { height: 0, slopeDeg: 0, moisture: 0, waterDistance: 0, rock: 0, screeM: 0, uncovered: 1, twi: 0, edge: 0, edge2: 0 };
  const edgeFreq = 1 / SOIL_THRESHOLDS.edgeWavelengthM;
  const edgeNoise = createFbm(deriveSeed(seed, "soils/edge"), { octaves: 2, frequency: edgeFreq });
  const edgeNoise2 = createFbm(deriveSeed(seed, "soils/edge2"), { octaves: 2, frequency: edgeFreq });
  for (let t = 0; t < T; t++) {
    let best = 0;
    let bestV = -1;
    for (let b = 0; b < B; b++) {
      const v = (fit[t * B + b] as number) * (mult[b] as number);
      soft[b] = v;
      if (v > bestV) {
        bestV = v;
        best = b;
      }
    }
    biomeMap[t] = best;
    let sum = 0;
    for (let b = 0; b < B; b++) {
      const v = bestV > 0 ? powInt((soft[b] as number) / bestV, TRANSITION_SHARPNESS) : b === best ? 1 : 0;
      soft[b] = v;
      sum += v;
    }
    state.height = tex.height[t] as number;
    state.slopeDeg = tex.slope[t] as number;
    state.moisture = tex.moist[t] as number;
    state.waterDistance = tex.water[t] as number;
    state.rock = tex.rock[t] as number;
    state.screeM = tex.scree[t] as number;
    state.uncovered = tex.uncovered[t] as number;
    state.twi = tex.twi[t] as number;
    // Le bruit de bord (|b| ≤ 1) ne peut changer un poids que près d'un seuil : ailleurs, il n'est pas évalué
    // (même résultat, à l'octet).
    state.edge = 0;
    state.edge2 = 0;
    if (
      needEdge &&
      (state.rock > 0 ||
        state.screeM > 0 ||
        state.waterDistance < 1.5 * shoreM ||
        state.twi > SOIL_THRESHOLDS.twi[0] - 1.5)
    ) {
      const row = (t / n) | 0;
      const x = -sizeM / 2 + ((t - row * n + 0.5) * sizeM) / n;
      const z = -sizeM / 2 + ((row + 0.5) * sizeM) / n;
      state.edge = edgeNoise(x, z);
      state.edge2 = edgeNoise2(x, z);
    }
    mix.fill(0);
    for (let b = 0; b < B; b++) {
      const w = (soft[b] as number) / sum;
      biomeWeights[t * B + b] = w;
      if (w < 1e-4) continue;
      paintBiome(prepared[b]!, state, paintCtx, work, mix, w);
    }
    quantizeTo255(mix, splat, t * L);
  }

  const biomes: PlacedBiome[] = requested.map((e, b) => ({
    rule: e.rule,
    weight: e.weight,
    anchor: e.anchor,
    targetShare: target[b] as number,
    coverage: share[b] as number,
    pathLayer: prepared[b]!.find((p) => p.rule.role === "path")?.layer ?? -1,
    rules: prepared[b]!,
  }));

  return {
    splatResolution: n,
    layers,
    splat,
    biomeIds: requested.map((e) => e.rule.id),
    biomeMap,
    biomeWeights,
    biomes,
    temperature: fields.temperature,
    moisture: fields.moisture,
    waterDistance: fields.waterDistance,
    drainageArea: fields.area,
    twi: fields.area ? fields.twi : null,
    rock: fields.rock,
    scree: fields.scree,
    warnings,
  };
}
