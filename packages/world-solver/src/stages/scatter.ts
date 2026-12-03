/**
 * Étape 7 — DISPERSION : couches écologiques des biomes -> instances (arbres, buissons, rochers…)
 * — ARCHITECTURE.md §3.1, puis découpage de TOUTES les instances en lots par chunk.
 *
 * Modèle : pour chaque couche (biome × `ScatterLayer`), une densité cible ρ(x) en individus/m²
 *
 *     ρ(x) = densityPerHa / 10⁴ × poids doux du biome × bande de pente × bande d'altitude
 *            × bande d'humidité × agglomération × regroupement × échelle de budget
 *
 * puis un tirage « disque de Poisson à rayon variable » :
 *   - rayon d'exclusion propre à chaque individu r = clamp(√(κ/ρ), minSpacingM × échelle relative,
 *     3 × minSpacingM) : bruit bleu à toute densité (les individus clairsemés restent espacés
 *     régulièrement au lieu de s'agglutiner), jamais plus serrés que `minSpacingM` ;
 *   - candidats tirés par tuile avec une intensité majorante, éclaircis à l'intensité locale
 *     λ = −ln(1 − ρa)/a (a = πr², inverse de la loi de Matérn II) : le noyau dur retire des
 *     candidats, l'intensité compensée rend la densité obtenue proche de ρ ;
 *   - couches traitées par priorité décroissante (puis espacement décroissant) : les grands
 *     arbres occupent le sol d'abord ; chaque pose passe par `OccupancyIndex.tryInsert`, donc
 *     aucune emprise ne chevauche une autre (bâtiments, mobilier, autres couches).
 * Évitements exacts (`avoid`) : distance aux chaussées, à l'eau (rivières, lacs, rivage de la
 * mer) et aux bâtiments ; les places des agglomérations restent nues.
 * Regroupement (`clustering`) : la densité est modulée par un bruit de bosquets de moyenne 1,
 * de sorte que le nombre total d'individus ne dépend pas de `clustering`.
 * Budget : le nombre attendu est estimé sur une grille ; au-delà du budget restant, toutes les
 * densités sont réduites du même facteur (les proportions sont conservées). Plafond dur ensuite.
 *
 * PUR et DÉTERMINISTE : `createRng` / `deriveSeed` seuls, tuiles et couches dans un ordre fixe,
 * aucune itération sur un Map, aucune fonction transcendante dans la boucle de tirage (lacets
 * par vecteur unitaire, quaternions par demi-angle, logarithme par série, pentes comparées en
 * tangente) — sauf un `yawSnapDeg` qui n'est pas un multiple de 90°.
 */
import {
  INSTANCE_STRIDE,
  createRng,
  deriveSeed,
  worldToChunk,
  type AssetManifest,
  type CatalogSnapshot,
  type InstanceBatch,
  type InstanceLayer,
  type MapBlueprint,
  type Quat,
  type ScatterDebris,
  type ScatterEcology,
  type ScatterLayer,
  type Season,
  type Vec2,
  type Vec3,
} from "@terraloom/contracts";
import { Field2D } from "../core/field";
import { capsule, convexPolygon, cosSinDeg, disk, pointInPolygon, triangulate, type Shape2D } from "../core/geometry";
import { createFbm, type Noise2D } from "../core/noise";
import { OCCUPANCY_LAYERS, OccupancyIndex } from "../core/occupancy";
import { quatFromYaw, type Yaw } from "../urban/building-grammar";
import { frameRectShape, tanDeg } from "../urban/parcels";
import type { BiomeStageResult } from "./biomes";
import { canopyShade, roadDistance } from "./cover";
import {
  ROOTPLATE_SHARE,
  SNAPPED_STUMP_SHARE,
  STORM_GAP_SPREAD,
  STORM_TREE_SPREAD,
  TILT_SETTLED,
  TILT_TUMBLED,
  angleJitter,
  buildDebrisFields,
  burialShare,
  debrisFactor,
  drawDecay,
  drawDirection,
  elongation,
  fallDirection,
  isLying,
  isWoodOrigin,
  restLog,
  rotateDir,
  sizeQuantile,
  stormDirection,
  surfaceOf,
  tiltQuat,
  yawAlong,
  type DebrisFields,
} from "./debris";
import { buildEcologyEnvironment, envResolution, gauss, shrubLight, standFactor, suitability, type EcologyEnvironment } from "./ecology";
import { WATER_LAND, type HydrologyResult } from "./hydrology";
import { clamp, smoothstep, type SolverWarning } from "./terrain";
import type { UrbanStageResult } from "./urban";

// =====================================================================================
// constantes
// =====================================================================================

/** Constante du bruit bleu : r = √(κ/ρ), soit ρ·πr² = πκ ≈ 0,63 (loin de la saturation). */
export const BLUE_NOISE_KAPPA = 0.2;
/** Couverture ρ·πr² maximale demandée au noyau dur (au-delà : densité plafonnée par l'espacement). */
export const MAX_COVERAGE = 0.95;
/**
 * Densité de saturation mesurée du tirage, en ρ·r² (r = espacement de l'individu moyen) : atteinte
 * quand la demande dépasse ce que l'espacement permet. Sert à estimer les effectifs.
 */
export const SATURATION_RHO_R2 = 0.35;
/** Rayon d'exclusion maximal, en multiples de `minSpacingM`. */
export const RADIUS_CAP_FACTOR = 3;
/** Facteur de densité dans l'enveloppe d'une agglomération (jardins, haies). */
export const SETTLEMENT_DENSITY = 0.2;
/** Part du budget restant visée par l'estimation (marge pour l'écart estimation/tirage). */
export const BUDGET_FILL = 0.92;
/** Tolérance d'altitude au-dessus de la mer pour poser un objet sur le rivage (m). */
const SHORE_MARGIN_M = 0.1;
/** Résolution de la grille d'estimation des effectifs. */
const ESTIMATE_RES = 128;

/** Recrutement écologique [lot E1] : candidats (semis) par individu attendu, semis par semencier. */
export const RECRUIT_OVERSUPPLY = 3;
export const SEEDS_PER_PARENT = 6;
/** Rapprochement permis à un individu tolérant à l'ombre (part du rayon d'exclusion, × shadeTolerance). */
export const SHADE_APPROACH = 0.3;
/** Lisière le long des chaussées : peuplement nul à la première distance, plein à la seconde (m). */
const ROAD_EDGE_M: readonly [number, number] = [3, 12];
/** Gain de croissance par unité de lumière au-dessus de ½, pour une espèce intolérante à l'ombre. */
export const LIGHT_GROWTH = 1.5;
/** Part de l'aptitude dans la taille d'un individu (le reste : hasard). */
const SIZE_FROM_SUITABILITY = 0.25;

/** Lithologie des débris [lot S1] : longueur d'onde du champ (m) et part des individus de la famille dominante. */
const LITHOLOGY_WAVELENGTH_M = 180;
const LITHOLOGY_SHARE = 0.85;
/** Jeu (m) entre l'emprise d'un tronc tombé et celle de sa galette ou de sa souche. */
const ATTACH_CLEARANCE_M = 0.2;

/** Regroupement : demi-largeur de la transition du bruit de bosquets. */
const GROVE_EDGE = 0.22;

/** Teinte de saison (multiplicative) appliquée à la végétation caduque. */
const SEASON_TINT: Readonly<Record<Season, readonly [number, number, number]>> = {
  spring: [0.94, 1, 0.86],
  summer: [1, 1, 1],
  autumn: [1, 0.74, 0.46],
  winter: [0.82, 0.78, 0.72],
};
/** Tags qui désignent un feuillage persistant (pas de teinte d'automne). */
const EVERGREEN_TAGS: readonly string[] = ["conifer", "pine", "spruce", "fir", "evergreen", "palm", "cactus"];

// =====================================================================================
// sorties
// =====================================================================================

/** Instance posée, prête à être rangée dans un lot. Commun à l'urbanisme et à la dispersion. */
export interface PlacedInstance {
  assetId: string;
  layer: InstanceLayer;
  /** Position monde du pivot (base de l'asset), enfoncement compris. */
  position: Vec3;
  rotation: Quat;
  scale: number;
  /** Teinte RGBA 0..255, ou null. */
  tint: [number, number, number, number] | null;
  /** État de surface (`INSTANCE_SURFACE_LAYOUT` : mousse, altération, humidité, 0), ou null [lot S1]. */
  surface?: [number, number, number, number] | null;
}

export interface ScatterInstance extends PlacedInstance {
  /** Indice de la couche dans `ScatterStageResult.layers`. */
  scatterLayer: number;
  /** Identifiant de l'emprise dans l'index d'occupation. */
  occupancy: number;
  /** Cote du terrain sous le pivot (m), avant enfoncement. */
  groundM: number;
  /**
   * Enfoncement réel du pivot sous le sol (m) : `sinkDepthM` × échelle, ou, pour un débris [lot S1], la part enfouie
   * (négatif : un tronc couché qui enjambe un creux repose plus haut que le sol sous son centre).
   */
  sinkM: number;
}

export interface ScatterRejects {
  /** Candidat écarté par l'éclaircie (densité locale). */
  density: number;
  /** Trop proche d'un individu de la même couche. */
  spacing: number;
  /** Aucun asset de la couche ne tolère la pente. */
  slope: number;
  /** Chaussée, eau, bâtiment, place ou bord de carte. */
  mask: number;
  /** Emprise en conflit dans l'index d'occupation. */
  occupied: number;
  /** Budget épuisé. */
  budget: number;
}

export interface ScatterLayerReport {
  biomeId: string;
  layerId: string;
  priority: number;
  minSpacingM: number;
  assetIds: string[];
  /** Effectif attendu à pleine densité (estimation sur grille, sans masques). */
  expected: number;
  /** Effectif attendu après l'échelle de budget. */
  target: number;
  placed: number;
  candidates: number;
  rejects: ScatterRejects;
}

export interface ScatterStageResult {
  instances: ScatterInstance[];
  layers: ScatterLayerReport[];
  /** Instances disponibles pour la dispersion. */
  budget: number;
  /** Facteur appliqué à toutes les densités (1 = densité du catalogue). */
  budgetScale: number;
  /** Emprises inscrites dans l'index d'occupation (pour rejouer l'étape). */
  occupancyIds: number[];
  /** Milieu des couches écologiques [lot E1], ou null s'il n'y en a pas. */
  ecology: EcologyEnvironment | null;
  warnings: SolverWarning[];
}

export interface ScatterStageOptions {
  /** Instances disponibles (défaut : `maxInstances` − instances urbaines). */
  budget?: number;
  /** Côté des tuiles de tirage (m). Défaut : max(32, sizeM / 256). */
  tileSizeM?: number;
  /** Clairières du blueprint (centre monde, rayon m) : la canopée des couches écologiques s'en écarte [lot E1]. */
  clearings?: readonly { center: Vec2; radiusM: number }[];
}

// =====================================================================================
// petites fonctions
// =====================================================================================

/**
 * −ln(1 − y) pour y ∈ [0, 1), opérations élémentaires et racines carrées seulement :
 * réduction d'argument −ln(1 − y) = 2·(−ln √(1 − y)) jusqu'à y ≤ ½, puis série de l'arctangente
 * hyperbolique −ln(1 − y) = 2·atanh(t), t = y / (2 − y) ≤ ⅓ (une vingtaine de termes).
 */
export function negLog1m(y: number): number {
  if (!(y > 0)) return 0;
  if (y >= 1) return Infinity;
  let m = 1;
  while (y > 0.5) {
    y = 1 - Math.sqrt(1 - y);
    m *= 2;
  }
  const t = y / (2 - y);
  const t2 = t * t;
  let term = t;
  let sum = 0;
  for (let k = 1; k < 80; k += 2) {
    const add = term / k;
    sum += add;
    if (add < 1e-17 * sum) break;
    term *= t2;
  }
  return 2 * m * sum;
}

/** Intensité de candidats qui donne la densité ρ après un noyau dur de rayon r (inverse de Matérn II). */
export function candidateIntensity(rho: number, radius: number): number {
  if (!(rho > 0)) return 0;
  const a = Math.PI * radius * radius;
  if (!(a > 0)) return rho;
  const y = Math.min(rho * a, MAX_COVERAGE);
  return negLog1m(y) / a;
}

/** Rapport maximal λ/ρ (atteint à la couverture maximale). */
const INTENSITY_GAIN_MAX = negLog1m(MAX_COVERAGE) / MAX_COVERAGE;

/** Bande douce : 1 dans [lo, hi], 0 au-delà de `soft` hors de l'intervalle ; bords désactivables. */
function band(v: number, lo: number, hi: number, soft: number, lowEdge = true, highEdge = true): number {
  let f = 1;
  if (lowEdge) f *= smoothstep(lo - soft, lo + soft, v);
  if (highEdge) f *= smoothstep(hi + soft, hi - soft, v);
  return f;
}

/** Produit de quaternions a ⊗ b (applique b puis a). */
function qmul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}

/** Quaternion qui amène +Y sur le vecteur unitaire u (racines carrées seulement). */
export function quatFromUp(ux: number, uy: number, uz: number): Quat {
  // q = normalise(1 + Y·u, Y × u) ; Y × u = (u_z, 0, −u_x)
  const w = 1 + uy;
  if (w < 1e-12) return [1, 0, 0, 0];
  const n = Math.sqrt(uz * uz + ux * ux + w * w);
  return [uz / n, 0, -ux / n, w / n];
}

/** Catégorie d'asset -> couche d'instances (même partition que l'urbanisme). */
export function instanceLayerOf(asset: AssetManifest): InstanceLayer {
  switch (asset.category) {
    case "building":
    case "building_module":
    case "landmark":
      return "building";
    case "vegetation_tree":
    case "vegetation_bush":
    case "vegetation_ground":
      return "vegetation";
    case "rock":
      return "rock";
    case "infrastructure":
      return "infrastructure";
    default:
      return "prop";
  }
}

/** Assets d'une couche : `assetIds` imposés, puis sélection par tags (ET logique) plausibles dans le biome. */
export function selectLayerAssets(layer: ScatterLayer, biomeId: string, catalog: CatalogSnapshot): { assets: AssetManifest[]; missing: string[] } {
  const out: AssetManifest[] = [];
  const missing: string[] = [];
  for (const id of layer.assetIds) {
    const a = catalog.assets.find((x) => x.id === id);
    if (!a) missing.push(id);
    else if (!out.includes(a)) out.push(a);
  }
  if (layer.assetTags.length > 0) {
    for (const a of catalog.assets) {
      if (out.includes(a) || a.category === "building_module") continue;
      if (!layer.assetTags.every((t) => a.tags.includes(t))) continue;
      if (a.biomes.length > 0 && !a.biomes.includes(biomeId)) continue;
      out.push(a);
    }
  }
  return { assets: out, missing };
}

// =====================================================================================
// couches préparées
// =====================================================================================

interface LayerAsset {
  asset: AssetManifest;
  /** Échelle moyenne (milieu de `scaleRange`). */
  midScale: number;
  tintable: boolean;
  evergreen: boolean;
  /** Plus grand rayon d'emprise (m) à l'échelle 1. */
  radius: number;
  /** tan(maxSlopeDeg) : tolérance de pente comparée au gradient, sans arctangente. */
  tanMaxSlope: number;
  /** Famille de lithologie [lot S1] : indice du matériau du premier emplacement parmi ceux de la couche. */
  family: number;
}

interface PreparedLayer {
  biome: number;
  biomeId: string;
  spec: ScatterLayer;
  /** Écologie de l'espèce [lot E1], ou null (tirage par bosquets). */
  eco: ScatterEcology | null;
  /** Débris naturels [lot S1], ou null. Jamais avec `eco`. */
  debris: ScatterDebris | null;
  assets: LayerAsset[];
  /** Densité à pleine aptitude (individus/m²). */
  rho0: number;
  weight: Field2D;
  cluster: Noise2D | null;
  /** Familles de lithologie (matériaux distincts) des assets de la couche [lot S1]. */
  families: number;
  /** Normalisation du bruit de bosquets (moyenne 1). */
  clusterGain: number;
  /** Multiplicateur de regroupement maximal. */
  clusterMax: number;
  /** Rayons d'exclusion extrêmes (m) : plus petit individu, plafond du bruit bleu. */
  rMin: number;
  rCap: number;
  report: ScatterLayerReport;
}

/** Multiplicateur de regroupement en (x, z) : (1 − c) + c·K·smoothstep(n), de moyenne ≈ 1. */
function clusterFactor(L: PreparedLayer, x: number, z: number): number {
  if (!L.cluster) return 1;
  const c = L.spec.clustering;
  const n = L.cluster(x, z);
  return 1 - c + c * L.clusterGain * smoothstep(-GROVE_EDGE, GROVE_EDGE, n);
}

// =====================================================================================
// étape
// =====================================================================================

/**
 * Disperse la végétation et les rochers des biomes. Complète `urban.occupancy` (emprises) ;
 * ne modifie pas le terrain. Les hauteurs viennent de `hydro.heights` (terrain final).
 */
export function solveScatter(
  blueprint: MapBlueprint,
  catalog: CatalogSnapshot,
  hydro: HydrologyResult,
  biomes: BiomeStageResult,
  urban: UrbanStageResult,
  options: ScatterStageOptions = {},
): ScatterStageResult {
  const warnings: SolverWarning[] = [];
  const heights = hydro.heights;
  const S = heights.extentX;
  const half = S / 2;
  const seed = deriveSeed(blueprint.seed, "scatter");
  const sea = hydro.water.seaLevelM;
  const budget = Math.max(0, Math.floor(options.budget ?? blueprint.world.maxInstances - urban.instances.length));
  const tileM = options.tileSizeM ?? Math.max(32, S / 256);
  const slope = heights.slopeField();
  const moisture = biomes.moisture;
  const season = blueprint.climate.season;

  // ---- poids doux de chaque biome, en champs centrés sur les texels
  const n = biomes.splatResolution;
  const B = biomes.biomeIds.length;
  const texel = S / n;
  const weightFields: Field2D[] = [];
  for (let b = 0; b < B; b++) {
    const data = new Float32Array(n * n);
    for (let t = 0; t < n * n; t++) data[t] = biomes.biomeWeights[t * B + b] as number;
    weightFields.push(new Field2D(n, n, { originX: -half + texel / 2, originZ: -half + texel / 2, extentX: S - texel, extentZ: S - texel }, data));
  }

  // ---- couches
  const prepared: PreparedLayer[] = [];
  biomes.biomes.forEach((pb, b) => {
    pb.rule.scatterLayers.forEach((spec, li) => {
      const { assets, missing } = selectLayerAssets(spec, pb.rule.id, catalog);
      for (const id of missing) warnings.push({ stage: "scatter", code: "unknown-asset", message: `couche "${pb.rule.id}/${spec.id}" : asset absent du catalogue "${id}"` });
      const report: ScatterLayerReport = {
        biomeId: pb.rule.id,
        layerId: spec.id,
        priority: spec.priority,
        minSpacingM: spec.minSpacingM,
        assetIds: assets.map((a) => a.id),
        expected: 0,
        target: 0,
        placed: 0,
        candidates: 0,
        rejects: { density: 0, spacing: 0, slope: 0, mask: 0, occupied: 0, budget: 0 },
      };
      if (spec.ecology && spec.debris)
        warnings.push({ stage: "scatter", code: "debris-ignored", message: `couche "${pb.rule.id}/${spec.id}" : écologique et de débris à la fois, débris ignorés` });
      if (assets.length === 0) {
        warnings.push({ stage: "scatter", code: "scatter-no-asset", message: `couche "${pb.rule.id}/${spec.id}" : aucun asset ne correspond (tags ${spec.assetTags.join(", ") || "—"})` });
      }
      const materials: string[] = [];
      for (const a of assets) {
        const m = a.materialSlots[0]?.defaultMaterialId ?? "";
        if (!materials.includes(m)) materials.push(m);
      }
      const layerAssets: LayerAsset[] = assets.map((asset) => {
        const f = asset.placement.footprint;
        return {
          family: materials.indexOf(asset.materialSlots[0]?.defaultMaterialId ?? ""),
          asset,
          midScale: (asset.placement.scaleRange[0] + asset.placement.scaleRange[1]) / 2,
          tintable: asset.materialSlots.some((s) => s.tintable),
          evergreen: asset.tags.some((t) => EVERGREEN_TAGS.includes(t)),
          radius: f.shape === "circle" ? f.radiusM : Math.sqrt(f.halfExtentsM[0] ** 2 + f.halfExtentsM[1] ** 2),
          tanMaxSlope: tanDeg(asset.placement.maxSlopeDeg),
        };
      });
      const lseed = deriveSeed(seed, `${pb.rule.id}/${spec.id}/${li}`);
      let cluster: Noise2D | null = null;
      let clusterGain = 1;
      if (spec.clustering > 0) {
        const wavelength = clamp(spec.minSpacingM * 12, 24, 160);
        cluster = createFbm(deriveSeed(lseed, "groves"), { frequency: 1 / wavelength, octaves: 3, gain: 0.5 });
        // moyenne du profil de bosquets sur une grande fenêtre (déterministe) -> gain de moyenne 1
        let mean = 0;
        const m = 48;
        for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) mean += smoothstep(-GROVE_EDGE, GROVE_EDGE, cluster((i + 0.37) * wavelength * 0.61, (j + 0.71) * wavelength * 0.61));
        mean /= m * m;
        clusterGain = mean > 0.05 ? 1 / mean : 1;
      }
      let scaleRelMax = 1;
      let scaleRelMin = 1;
      for (const la of layerAssets) {
        scaleRelMax = Math.max(scaleRelMax, la.asset.placement.scaleRange[1] / la.midScale);
        scaleRelMin = Math.min(scaleRelMin, la.asset.placement.scaleRange[0] / la.midScale);
      }
      prepared.push({
        biome: b,
        biomeId: pb.rule.id,
        spec,
        eco: spec.ecology ?? null,
        debris: spec.ecology ? null : (spec.debris ?? null),
        assets: layerAssets,
        rho0: spec.densityPerHa / 10000,
        weight: weightFields[b] as Field2D,
        cluster,
        clusterGain,
        families: materials.length,
        clusterMax: 1 - spec.clustering + spec.clustering * clusterGain,
        rMin: spec.minSpacingM * scaleRelMin,
        rCap: spec.minSpacingM * RADIUS_CAP_FACTOR * scaleRelMax,
        report,
      });
    });
  });
  // priorité décroissante, puis espacement décroissant (les grands d'abord), puis ordre du catalogue
  const order = prepared.map((L, i) => ({ L, i }));
  order.sort((a, b) => b.L.spec.priority - a.L.spec.priority || b.L.spec.minSpacingM - a.L.spec.minSpacingM || a.i - b.i);

  // ---- agglomérations et places
  const towns = urban.settlements.map((s) => {
    let r2 = 0;
    for (const p of s.boundary) r2 = Math.max(r2, (p[0] - s.center[0]) ** 2 + (p[1] - s.center[2]) ** 2);
    return { cx: s.center[0], cz: s.center[2], r2, boundary: s.boundary };
  });
  const townFactor = (x: number, z: number): number => {
    for (const t of towns) {
      const dx = x - t.cx;
      const dz = z - t.cz;
      if (dx * dx + dz * dz <= t.r2 && pointInPolygon(t.boundary, x, z)) return SETTLEMENT_DENSITY;
    }
    return 1;
  };

  // ---- densité sans regroupement ni budget (individus/m²)
  const baseDensity = (L: PreparedLayer, x: number, z: number): number => {
    const w = L.weight.sample(x, z);
    if (!(w > 1e-4)) return 0;
    let f = L.rho0 * w;
    const sp = L.spec;
    const s = slope.sample(x, z);
    f *= band(s, sp.slopeDeg[0], sp.slopeDeg[1], 2, sp.slopeDeg[0] > 0, sp.slopeDeg[1] < 90);
    if (f <= 0) return 0;
    if (sp.altitudeM) {
      const h = heights.sample(x, z);
      f *= band(h, sp.altitudeM[0], sp.altitudeM[1], Math.max(2, 0.03 * (sp.altitudeM[1] - sp.altitudeM[0])));
      if (f <= 0) return 0;
    }
    if (sp.moisture) {
      f *= band(moisture.sample(x, z), sp.moisture[0], sp.moisture[1], 0.05, sp.moisture[0] > 0, sp.moisture[1] < 1);
      if (f <= 0) return 0;
    }
    return f * townFactor(x, z);
  };

  // ---- milieu et densité des couches écologiques [lot E1]
  /** Lisières humaines : le peuplement s'ouvre le long des chaussées et autour des agglomérations. */
  function humanOpenings(): Float32Array {
    const en = envResolution(S);
    const cell = S / en;
    const roads = roadDistance(urban.network, urban.segmentInfo.map((s) => s.halfWidthM), S, en);
    const out = new Float32Array(en * en);
    for (let r = 0; r < en; r++) {
      const z = -half + (r + 0.5) * cell;
      for (let c = 0; c < en; c++) {
        const x = -half + (c + 0.5) * cell;
        const i = r * en + c;
        out[i] = smoothstep(ROAD_EDGE_M[0], ROAD_EDGE_M[1], roads[i] as number) * (townFactor(x, z) < 1 ? SETTLEMENT_DENSITY : 1);
      }
    }
    return out;
  }
  const env: EcologyEnvironment | null = prepared.some((L) => L.eco || L.debris)
    ? buildEcologyEnvironment({ blueprint, heights, biomes, clearings: options.clearings ?? [], openings: humanOpenings(), seed: deriveSeed(seed, "ecology") })
    : null;
  /** Densité d'une espèce (individus/m²) : couche × peuplement × aptitude de niche sous la lumière donnée. */
  const ecoDensity = (L: PreparedLayer, x: number, z: number, light: Field2D): number => {
    const e = L.eco as ScatterEcology;
    const ev = env as EcologyEnvironment;
    const b = baseDensity(L, x, z);
    if (!(b > 0)) return 0;
    const st = standFactor(e, ev, x, z);
    if (!(st > 0)) return 0;
    return b * st * suitability(e, ev, light, x, z);
  };

  // ---- débris naturels [lot S1] : champs des origines (une fois), facteur d'origine de la densité
  const debrisFields: DebrisFields | null = prepared.some((L) => L.debris) ? buildDebrisFields(heights, biomes) : null;
  /** Facteur d'origine en (x, z) ; pour l'estimation, la mortalité suit le peuplement (arbres pas encore posés). */
  const originFactor = (L: PreparedLayer, x: number, z: number, estimate: boolean): number => {
    const d = L.debris as ScatterDebris;
    const ev = env as EcologyEnvironment;
    if (estimate && d.origin === "mortality") return smoothstep(0.35, 0.85, clamp(ev.stand.sample(x, z), 0, 1));
    return debrisFactor(d.origin, debrisFields as DebrisFields, biomes, ev, slope.sample(x, z), x, z);
  };

  /** Arbres tombés attendus d'une couche de chablis : `densityPerHa` par hectare de trouée du biome. */
  function windthrowExpected(L: PreparedLayer): number {
    const ev = env as EcologyEnvironment;
    let sum = 0;
    for (const g of ev.gaps) if (g.biome === L.biome) sum += L.rho0 * Math.PI * g.r * g.r * L.weight.sample(g.x, g.z);
    return sum;
  }

  // ---- estimation des effectifs et échelle de budget
  {
    const step = S / ESTIMATE_RES;
    const W = heights.cols;
    for (const L of prepared) {
      if (L.assets.length === 0) continue;
      const rhoSat = SATURATION_RHO_R2 / (L.spec.minSpacingM * L.spec.minSpacingM);
      let sum = 0;
      for (let j = 0; j < ESTIMATE_RES; j++) {
        const z = -half + (j + 0.5) * step;
        for (let i = 0; i < ESTIMATE_RES; i++) {
          const x = -half + (i + 0.5) * step;
          const vi = Math.round(heights.gridZ(z)) * W + Math.round(heights.gridX(x));
          if (hydro.waterMask[vi] !== WATER_LAND) continue;
          if (sea !== null && heights.sample(x, z) < sea + SHORE_MARGIN_M) continue;
          if (L.debris?.origin === "windthrow") continue;
          let rho = L.eco ? ecoDensity(L, x, z, (env as EcologyEnvironment).canopyLight) : baseDensity(L, x, z) * clusterFactor(L, x, z);
          if (L.debris && rho > 0) rho *= originFactor(L, x, z, true);
          sum += Math.min(rho, rhoSat);
        }
      }
      L.report.expected = sum * step * step;
      if (L.debris?.origin === "windthrow") L.report.expected = windthrowExpected(L);
    }
  }
  let totalExpected = 0;
  for (const L of prepared) totalExpected += L.report.expected;
  const budgetScale = totalExpected > 0 ? Math.min(1, (BUDGET_FILL * budget) / totalExpected) : 1;
  for (const L of prepared) L.report.target = L.report.expected * budgetScale;
  if (budgetScale < 1)
    warnings.push({
      stage: "scatter",
      code: "density-scaled",
      message: `densités réduites à ${Math.round(budgetScale * 1000) / 10} % pour tenir le budget (${budget} instances pour ${Math.round(totalExpected)} attendues)`,
    });

  // ---- masques d'évitement (exacts)
  const masks = new OccupancyIndex({ sizeM: S });
  for (const m of urban.masks) masks.addMask("road", m.shape);
  for (const r of hydro.water.rivers)
    for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1] as Vec3;
      const b = r.points[i] as Vec3;
      masks.addMask("water", capsule(a[0], a[2], b[0], b[2], r.widthM / 2));
    }
  for (const l of hydro.water.lakes)
    for (const tri of triangulate(l.polygon)) {
      try {
        masks.addMask("water", convexPolygon(tri));
      } catch {
        // triangle dégénéré : d'aire nulle, rien à couvrir
      }
    }
  for (const bld of urban.buildings) {
    const e = urban.occupancy.get(bld.occupancy);
    masks.addMask("reserved", e ? e.shape : convexPolygon(bld.corners));
  }
  for (const inst of urban.instances) {
    // POIs (ni bâtiment ni agglomération) : réservés comme des bâtiments
    if (inst.settlementId !== null || inst.building >= 0 || inst.occupancy < 0) continue;
    const e = urban.occupancy.get(inst.occupancy);
    if (e) masks.addMask("reserved", e.shape);
  }
  for (const blk of urban.blocks) {
    if (!blk.plaza) continue;
    for (const tri of triangulate(blk.polygon)) {
      try {
        masks.addMask("parcel", convexPolygon(tri));
      } catch {
        // triangle dégénéré
      }
    }
  }

  // ---- tuiles et poids maximal du biome par tuile (borne exacte de l'interpolation bilinéaire)
  const tiles = Math.max(1, Math.ceil(S / tileM));
  const tileSize = S / tiles;
  const tileMax: Float32Array[] = [];
  for (let b = 0; b < B; b++) {
    const tm = new Float32Array(tiles * tiles);
    const wf = weightFields[b] as Field2D;
    for (let r = 0; r < n; r++) {
      const cz = -half + (r + 0.5) * texel;
      const t0 = clamp(Math.floor((cz - texel + half) / tileSize), 0, tiles - 1);
      const t1 = clamp(Math.floor((cz + texel + half) / tileSize), 0, tiles - 1);
      for (let c = 0; c < n; c++) {
        const w = wf.data[r * n + c] as number;
        if (!(w > 0)) continue;
        const cx = -half + (c + 0.5) * texel;
        const s0 = clamp(Math.floor((cx - texel + half) / tileSize), 0, tiles - 1);
        const s1 = clamp(Math.floor((cx + texel + half) / tileSize), 0, tiles - 1);
        for (let tr = t0; tr <= t1; tr++)
          for (let tc = s0; tc <= s1; tc++) {
            const k = tr * tiles + tc;
            if (w > (tm[k] as number)) tm[k] = w;
          }
      }
    }
    tileMax.push(tm);
  }

  // ---- tirage
  const instances: ScatterInstance[] = [];
  const occupancyIds: number[] = [];
  const occupancy = urban.occupancy;
  let budgetWarned = false;
  const ring = [
    [1, 0],
    [0.7071067811865476, 0.7071067811865476],
    [0, 1],
    [-0.7071067811865476, 0.7071067811865476],
    [-1, 0],
    [-0.7071067811865476, -0.7071067811865476],
    [0, -1],
    [0.7071067811865476, -0.7071067811865476],
  ] as const;

  /**
   * Pose d'un individu retenu : lacet, bord de carte, évitements, budget, index d'occupation, orientation et
   * teinte. `rng` sert au lacet puis à la teinte (même ordre de tirage qu'avant le lot E1).
   */
  /** Emprise d'un asset à l'échelle `scale` orienté par `yaw` ; `trimBase` (m) raccourcit l'emprise côté pied. */
  const footprintShape = (la: LayerAsset, x: number, z: number, yaw: Yaw, scale: number, trimBase = 0): Shape2D => {
    const f = la.asset.placement.footprint;
    if (f.shape === "circle") return disk(x, z, f.radiusM * scale);
    const hx = f.halfExtentsM[0] * scale;
    const hz = f.halfExtentsM[1] * scale;
    // trimBase > 0 : côté du minimum local raccourci ; < 0 : côté du maximum
    const t = Math.abs(trimBase);
    if (hx >= hz) {
      if (trimBase > 0) return frameRectShape(x, z, yaw, Math.min(hx * 0.6, -hx + t), hx, -hz, hz);
      if (trimBase < 0) return frameRectShape(x, z, yaw, -hx, Math.max(-hx * 0.6, hx - t), -hz, hz);
    } else {
      if (trimBase > 0) return frameRectShape(x, z, yaw, -hx, hx, Math.min(hz * 0.6, -hz + t), hz);
      if (trimBase < 0) return frameRectShape(x, z, yaw, -hx, hx, -hz, Math.max(-hz * 0.6, hz - t));
    }
    return frameRectShape(x, z, yaw, -hx, hx, -hz, hz);
  };

  /**
   * Contrôles d'une pose (bord de carte, évitements, budget, index d'occupation) puis inscription. `finish` donne la
   * pose une fois l'emprise acquise (elle peut tirer au hasard : même ordre de tirage qu'avant le lot S1).
   */
  const place = (
    L: PreparedLayer,
    li: number,
    la: LayerAsset,
    x: number,
    z: number,
    reach: number,
    shape: Shape2D,
    ground: number,
    finish: () => { position: Vec3; rotation: Quat; tint: [number, number, number, number] | null; surface: [number, number, number, number] | null },
    scale: number,
  ): boolean => {
    const rep = L.report;
    const sp = L.spec;
    if (Math.abs(x) > half - reach - 0.5 || Math.abs(z) > half - reach - 0.5) {
      rep.rejects.mask++;
      return false;
    }
    if (!clearOfMasks(masks, shape, sp, x, z, reach, sea, heights, ground, ring)) {
      rep.rejects.mask++;
      return false;
    }
    if (instances.length >= budget) {
      rep.rejects.budget++;
      if (!budgetWarned) warnings.push({ stage: "scatter", code: "budget-reached", message: `budget de dispersion épuisé (${budget} instances) pendant la couche "${L.biomeId}/${sp.id}"` });
      budgetWarned = true;
      return false;
    }
    const occ = occupancy.tryInsert(shape, { avoid: OCCUPANCY_LAYERS.road | OCCUPANCY_LAYERS.water | OCCUPANCY_LAYERS.reserved });
    if (occ === null) {
      rep.rejects.occupied++;
      return false;
    }
    const pose = finish();
    const inst: ScatterInstance = {
      assetId: la.asset.id,
      layer: instanceLayerOf(la.asset),
      position: pose.position,
      rotation: pose.rotation,
      scale,
      tint: pose.tint,
      scatterLayer: li,
      occupancy: occ,
      groundM: ground,
      sinkM: ground - pose.position[1],
    };
    if (pose.surface) inst.surface = pose.surface;
    instances.push(inst);
    occupancyIds.push(occ);
    rep.placed++;
    return true;
  };

  const commit = (L: PreparedLayer, li: number, rng: () => number, la: LayerAsset, x: number, z: number, scale: number, gx: number, gz: number): boolean => {
    const yaw = drawYaw(la.asset, rng);
    const reach = la.radius * scale;
    if (Math.abs(x) > half - reach - 0.5 || Math.abs(z) > half - reach - 0.5) {
      L.report.rejects.mask++;
      return false;
    }
    const shape = footprintShape(la, x, z, yaw, scale);
    const ground = heights.sample(x, z);
    return place(L, li, la, x, z, reach, shape, ground, () => uprightPose(la, rng, yaw, x, z, ground, scale, gx, gz), scale);
  };

  /** Pose debout (arbres, buissons, rochers sans débris) : lacet, alignement sur la pente, teinte. */
  const uprightPose = (la: LayerAsset, rng: () => number, yaw: Yaw, x: number, z: number, ground: number, scale: number, gx: number, gz: number) => {
    // pose
    const qYaw = quatFromYaw(yaw);
    let rotation = qYaw;
    const align = la.asset.placement.alignToSlope;
    if (align > 0) {
      const nl = Math.sqrt(gx * gx + 1 + gz * gz);
      let ux = (-gx / nl) * align;
      let uy = 1 - align + (1 / nl) * align;
      let uz = (-gz / nl) * align;
      const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
      ux /= ul;
      uy /= ul;
      uz /= ul;
      rotation = qmul(quatFromUp(ux, uy, uz), qYaw);
    }
    const tint = la.tintable ? drawTint(rng, la, season) : null;
    return { position: [x, ground - la.asset.placement.sinkDepthM * scale, z] as Vec3, rotation, tint, surface: null };
  };

  // ---- débris naturels [lot S1]
  const surfaceAt = (d: ScatterDebris, x: number, z: number, decay: number): [number, number, number, number] => {
    const ev = env as EcologyEnvironment;
    return surfaceOf(d.origin, clamp(ev.moisture.sample(x, z), 0, 1), clamp(ev.canopyLight.sample(x, z), 0, 1), decay);
  };

  /**
   * Tronc ou branche couché selon (dx, dz) au centre (x, z), pied côté (x − dx L/2, z − dz L/2) (côté +axe local si
   * l'asset porte le tag `base-max`) ; `trim` (m) libère l'emprise au pied pour une galette de racines ou une souche.
   */
  const placeLog = (L: PreparedLayer, li: number, la: LayerAsset, x: number, z: number, scale: number, dx: number, dz: number, bur: number, tint: [number, number, number, number] | null, surface: [number, number, number, number], trim: number): boolean => {
    const e = elongation(la.asset);
    const length = e.length * scale;
    const baseMax = la.asset.tags.includes("base-max");
    const ax = baseMax ? -dx : dx;
    const az = baseMax ? -dz : dz;
    const yaw: Yaw = e.axis === 0 ? yawAlong(ax, az) : { c: az, s: ax };
    const shape = footprintShape(la, x, z, yaw, scale, baseMax ? -trim : trim);
    const ground = heights.sample(x, z);
    const finish = () => {
      const [gx, gz] = heights.gradient(x, z);
      const lateral = -az * gx + ax * gz;
      const rest = restLog((px, pz) => heights.sample(px, pz), x, z, ax, az, length, e.axis, bur * e.diameter * scale, lateral, la.asset.placement.alignToSlope);
      return { position: [x, rest.y, z] as Vec3, rotation: rest.rotation, tint, surface };
    };
    return place(L, li, la, x, z, la.radius * scale, shape, ground, finish, scale);
  };

  /** Bloc ou souche posé : lacet, inclinaison aléatoire, alignement sur la pente, enfouissement. */
  const placeBlock = (L: PreparedLayer, li: number, la: LayerAsset, x: number, z: number, scale: number, yaw: Yaw, tilt: Quat, bur: number, tint: [number, number, number, number] | null, surface: [number, number, number, number]): boolean => {
    const shape = footprintShape(la, x, z, yaw, scale);
    const ground = heights.sample(x, z);
    const finish = () => {
      const [gx, gz] = heights.gradient(x, z);
      let rotation = qmul(tilt, quatFromYaw(yaw));
      const align = la.asset.placement.alignToSlope;
      if (align > 0) {
        const [ux, uy, uz] = alignedUp(gx, gz, align);
        rotation = qmul(quatFromUp(ux, uy, uz), rotation);
      }
      const height = (la.asset.bounds.max[1] - la.asset.bounds.min[1]) * scale;
      return { position: [x, ground - bur * height, z] as Vec3, rotation, tint, surface };
    };
    return place(L, li, la, x, z, la.radius * scale, shape, ground, finish, scale);
  };

  /** Un individu d'une couche de débris tiré en (x, z) (éboulis, chutes, chaos, mortalité). */
  const commitDebris = (L: PreparedLayer, li: number, rng: () => number, la: LayerAsset, x: number, z: number, scale: number, gx: number, gz: number, slopeDeg: number): boolean => {
    const d = L.debris as ScatterDebris;
    const wood = isWoodOrigin(d.origin);
    const decay = drawDecay(d, rng());
    const bur = burialShare(d, decay, rng());
    const tint = debrisTint(rng, wood);
    const surface = surfaceAt(d, x, z, decay);
    if (isLying(la.asset)) {
      const [rx, rz] = drawDirection(rng);
      const [fx, fz] = fallDirection(rx, rz, gx, gz, slopeDeg);
      return placeLog(L, li, la, x, z, scale, fx, fz, bur, tint, surface, 0);
    }
    const yaw = drawYaw(la.asset, rng);
    const [tx, tz] = drawDirection(rng);
    const tumbled = d.origin === "scree" || d.origin === "rockfall";
    const tilt = tiltQuat(tz, -tx, angleJitter(rng, wood ? 0.05 : tumbled ? TILT_TUMBLED : TILT_SETTLED));
    return placeBlock(L, li, la, x, z, scale, yaw, tilt, bur, tint, surface);
  };

  /** Chablis d'une couche : arbres tombés trouée par trouée, galette de racines ou souche cassée au pied. */
  const runWindthrow = (L: PreparedLayer, li: number): void => {
    const d = L.debris as ScatterDebris;
    const ev = env as EcologyEnvironment;
    const rng = createRng(deriveSeed(seed, `windthrow/${L.biomeId}/${L.spec.id}/${li}`));
    const [sx, sz] = stormDirection(blueprint.seed);
    const lying = L.assets.filter((a) => isLying(a.asset));
    const tagged = lying.filter((a) => a.asset.tags.includes("log"));
    const logs = tagged.length > 0 ? tagged : lying;
    const plates = L.assets.filter((a) => a.asset.tags.includes("rootplate"));
    const stumps = L.assets.filter((a) => a.asset.tags.includes("stump") && !a.asset.tags.includes("rootplate"));
    if (logs.length === 0) {
      warnings.push({ stage: "scatter", code: "windthrow-no-log", message: `couche "${L.biomeId}/${L.spec.id}" : aucun tronc couché (asset allongé) pour les chablis` });
      return;
    }
    const rep = L.report;
    for (const g of ev.gaps) {
      if (g.biome !== L.biome) continue;
      const w = L.weight.sample(g.x, g.z);
      const count = Math.floor(L.rho0 * budgetScale * Math.PI * g.r * g.r * w + rng());
      const [gdx, gdz] = rotateDir(sx, sz, angleJitter(rng, STORM_GAP_SPREAD));
      for (let k = 0; k < count; k++) {
        rep.candidates++;
        const [ux, uz] = drawDirection(rng);
        const rad = 0.75 * g.r * Math.sqrt(rng());
        const rx = g.x + ux * rad;
        const rz = g.z + uz * rad;
        const [tdx, tdz] = rotateDir(gdx, gdz, angleJitter(rng, STORM_TREE_SPREAD));
        const la = logs[Math.min(logs.length - 1, Math.floor(rng() * logs.length))] as LayerAsset;
        const [s0, s1] = la.asset.placement.scaleRange;
        const scale = s0 + (s1 - s0) * rng();
        const decay = drawDecay(d, rng());
        const bur = burialShare(d, decay, rng());
        const tint = debrisTint(rng, true);
        const ua = rng();
        const ub = rng();
        const yawStump = rng();
        if (Math.abs(rx) >= half || Math.abs(rz) >= half) {
          rep.rejects.mask++;
          continue;
        }
        const [rgx, rgz] = heights.gradient(rx, rz);
        const [fx, fz] = fallDirection(tdx, tdz, rgx, rgz, slope.sample(rx, rz));
        const length = elongation(la.asset).length * scale;
        const cx = rx + (fx * length) / 2;
        const cz = rz + (fz * length) / 2;
        if (Math.abs(cx) >= half || Math.abs(cz) >= half) {
          rep.rejects.mask++;
          continue;
        }
        const [gx, gz] = heights.gradient(cx, cz);
        if (gx * gx + gz * gz > la.tanMaxSlope * la.tanMaxSlope) {
          rep.rejects.slope++;
          continue;
        }
        let att: LayerAsset | null = null;
        if (plates.length > 0 && ua < ROOTPLATE_SHARE) att = plates[Math.min(plates.length - 1, Math.floor(ub * plates.length))] as LayerAsset;
        else if (stumps.length > 0 && ua < ROOTPLATE_SHARE + (1 - ROOTPLATE_SHARE) * SNAPPED_STUMP_SHARE) att = stumps[Math.min(stumps.length - 1, Math.floor(ub * stumps.length))] as LayerAsset;
        const attScale = att ? att.midScale * clamp(scale / la.midScale, 0.8, 1.25) : 1;
        const trim = att ? att.radius * attScale + ATTACH_CLEARANCE_M : 0;
        if (!placeLog(L, li, la, cx, cz, scale, fx, fz, bur, tint, surfaceAt(d, cx, cz, decay), trim)) continue;
        if (att) {
          // galette : large face tournée vers la chute ; souche cassée : lacet au hasard
          const plate = att.asset.tags.includes("rootplate");
          const yaw: Yaw = plate ? yawAlong(-fz, fx) : yawFromUnit(yawStump);
          placeBlock(L, li, att, rx, rz, attScale, yaw, [0, 0, 0, 1], plate ? 0.08 : bur * 0.5, tint, surfaceAt(d, rx, rz, decay));
        }
      }
    }
  };

  /** Asset tiré parmi ceux qui tolèrent la pente (gradient g), ou null. */
  /**
   * Rocher d'une couche de débris [lot S1] : un éboulis ou un chaos de blocs est fait d'une seule roche ; la famille
   * (matériau du scan) dominante d'un lieu suit un champ lent (≈ 180 m) et l'emporte dans `LITHOLOGY_SHARE` des cas.
   */
  const lithology = createFbm(deriveSeed(seed, "lithology"), { frequency: 1 / LITHOLOGY_WAVELENGTH_M, octaves: 2, gain: 0.5 });
  const pickRock = (L: PreparedLayer, g: number, ua: number, x: number, z: number): LayerAsset | null => {
    if (L.families <= 1 || isWoodOrigin((L.debris as ScatterDebris).origin)) return pickAsset(L, g, ua);
    const v = clamp(0.5 + 0.9 * lithology(x, z), 0, 0.999999);
    const family = Math.floor(v * L.families);
    if (ua < LITHOLOGY_SHARE) {
      const u = ua / LITHOLOGY_SHARE;
      let eligible = 0;
      for (const a of L.assets) if (a.family === family && g <= a.tanMaxSlope) eligible++;
      if (eligible > 0) {
        let pick = Math.min(eligible - 1, Math.floor(u * eligible));
        for (const a of L.assets) {
          if (a.family !== family || g > a.tanMaxSlope) continue;
          if (pick-- === 0) return a;
        }
      }
      return pickAsset(L, g, u);
    }
    return pickAsset(L, g, (ua - LITHOLOGY_SHARE) / (1 - LITHOLOGY_SHARE));
  };

  const pickAsset = (L: PreparedLayer, g: number, ua: number): LayerAsset | null => {
    let eligible = 0;
    for (const a of L.assets) if (g <= a.tanMaxSlope) eligible++;
    if (eligible === 0) return null;
    let pick = Math.min(eligible - 1, Math.floor(ua * eligible));
    for (const a of L.assets) {
      if (g > a.tanMaxSlope) continue;
      if (pick-- === 0) return a;
    }
    return L.assets[0] as LayerAsset;
  };

  /** Noyau dur par grille de hachage (recherche 3 × 3) : rayon de chaque individu, rapprochement facultatif. */
  const hardCore = (cell: number) => {
    const gcells = Math.max(1, Math.ceil(S / cell));
    const grid: (number[] | undefined)[] = new Array(gcells * gcells);
    const px: number[] = [];
    const pz: number[] = [];
    const pr: number[] = [];
    const cellOf = (v: number) => clamp(Math.floor((v + half) / cell), 0, gcells - 1);
    return {
      tooClose(x: number, z: number, r: number, approach = 1): boolean {
        const c0 = cellOf(x - cell);
        const c1 = cellOf(x + cell);
        const r0 = cellOf(z - cell);
        const r1 = cellOf(z + cell);
        for (let gr = r0; gr <= r1; gr++)
          for (let gc = c0; gc <= c1; gc++) {
            const bucket = grid[gr * gcells + gc];
            if (!bucket) continue;
            for (const k of bucket) {
              const dx = (px[k] as number) - x;
              const dz = (pz[k] as number) - z;
              const rr = Math.max(r, pr[k] as number) * approach;
              if (dx * dx + dz * dz < rr * rr) return true;
            }
          }
        return false;
      },
      add(x: number, z: number, r: number): void {
        const idx = px.length;
        px.push(x);
        pz.push(z);
        pr.push(r);
        const key = cellOf(z) * gcells + cellOf(x);
        const bucket = grid[key];
        if (bucket) bucket.push(idx);
        else grid[key] = [idx];
      },
    };
  };

  // ---- strates écologiques : toutes les espèces d'une strate d'un biome ensemble [lot E1]
  const assetById = new Map<string, AssetManifest>();
  for (const a of catalog.assets) assetById.set(a.id, a);
  const doneGroups = new Set<string>();
  interface Seedling {
    m: number;
    x: number;
    z: number;
    vigor: number;
    suit: number;
    ua: number;
    us: number;
  }
  const runEcologyGroup = (members: { L: PreparedLayer; i: number }[]): void => {
    const ev = env as EcologyEnvironment;
    const first = members[0] as { L: PreparedLayer; i: number };
    const stratum = (first.L.eco as ScatterEcology).stratum;
    // lumière : ouverture du peuplement pour la canopée, ombre des arbres posés pour la strate arbustive
    const light =
      stratum === "canopy"
        ? ev.canopyLight
        : shrubLight(
            ev,
            canopyShade(
              instances.filter((t) => assetById.get(t.assetId)?.category === "vegetation_tree"),
              assetById,
              S,
              ev.n,
            ),
          );
    const live = members.filter((m) => m.L.assets.length > 0 && m.L.report.expected > 0);
    if (live.length === 0) return;
    // recrutement : semenciers proportionnels à la densité, semis dispersés autour (gaussienne de distance
    // moyenne `dispersal.meanM`), établis selon le milieu d'arrivée ; une part dispersée au loin
    const seedlings: Seedling[] = [];
    const step = S / ESTIMATE_RES;
    live.forEach(({ L, i: li }, m) => {
      const e = L.eco as ScatterEcology;
      const rng = createRng(deriveSeed(seed, `recruit/${L.biomeId}/${L.spec.id}/${li}`));
      const sigma = e.dispersal.meanM / 1.2533141373155003; // moyenne de Rayleigh σ√(π/2)
      const share = e.dispersal.longShare;
      const push = (x: number, z: number) => {
        const suit = suitability(e, ev, light, x, z);
        // croissance : en pleine lumière, les espèces intolérantes à l'ombre (pionnières) poussent plus vite
        const growth = 1 + (1 - e.shadeTolerance) * (light.sample(x, z) - 0.5) * LIGHT_GROWTH;
        seedlings.push({ m, x, z, suit, vigor: suit * growth * (0.6 + 0.4 * rng()), ua: rng(), us: rng() });
      };
      for (let j = 0; j < ESTIMATE_RES; j++) {
        const z0 = -half + j * step;
        for (let i = 0; i < ESTIMATE_RES; i++) {
          const x0 = -half + i * step;
          const rho = ecoDensity(L, x0 + step / 2, z0 + step / 2, light) * budgetScale;
          if (!(rho > 0)) continue;
          const mu = RECRUIT_OVERSUPPLY * rho * step * step;
          const parents = Math.floor((mu * (1 - share)) / SEEDS_PER_PARENT + rng());
          for (let p = 0; p < parents; p++) {
            const px = x0 + rng() * step;
            const pz = z0 + rng() * step;
            for (let o = 0; o < SEEDS_PER_PARENT; o++) {
              const x = px + sigma * gauss(rng);
              const z = pz + sigma * gauss(rng);
              const u = rng();
              if (Math.abs(x) >= half || Math.abs(z) >= half) continue;
              const ro = ecoDensity(L, x, z, light) * budgetScale;
              // établissement : probabilité min(1, ρ(arrivée) / ρ(semencier))
              if (!(ro > 0) || u * rho >= ro) {
                L.report.rejects.density++;
                continue;
              }
              push(x, z);
            }
          }
          const far = Math.floor(mu * share + rng());
          for (let q = 0; q < far; q++) push(x0 + rng() * step, z0 + rng() * step);
        }
      }
    });
    // compétition asymétrique : les plus vigoureux s'installent d'abord (Matérn III ordonné par vigueur) ;
    // tri stable, donc ordre d'origine à vigueur égale
    seedlings.sort((a, b) => b.vigor - a.vigor);
    let cell = 0;
    for (const { L } of live) cell = Math.max(cell, L.rCap);
    const core = hardCore(cell);
    const rngPose = createRng(deriveSeed(seed, `pose/${first.L.biomeId}/${stratum}`));
    for (const sd of seedlings) {
      const { L, i: li } = live[sd.m] as { L: PreparedLayer; i: number };
      const e = L.eco as ScatterEcology;
      const rep = L.report;
      rep.candidates++;
      let rhoTot = 0;
      for (const o of live) rhoTot += ecoDensity(o.L, sd.x, sd.z, light) * budgetScale;
      if (!(rhoTot > 0)) {
        rep.rejects.density++;
        continue;
      }
      const [gx, gz] = heights.gradient(sd.x, sd.z);
      const la = pickAsset(L, Math.sqrt(gx * gx + gz * gz), sd.ua);
      if (!la) {
        rep.rejects.slope++;
        continue;
      }
      const [s0, s1] = la.asset.placement.scaleRange;
      const scale = s0 + (s1 - s0) * clamp((1 - SIZE_FROM_SUITABILITY) * sd.us + SIZE_FROM_SUITABILITY * sd.suit, 0, 1);
      const rIndividual = (L.spec.minSpacingM * scale) / la.midScale;
      const r = clamp(Math.sqrt(BLUE_NOISE_KAPPA / rhoTot), rIndividual, Math.max(rIndividual, L.rCap));
      if (core.tooClose(sd.x, sd.z, r, 1 - SHADE_APPROACH * e.shadeTolerance)) {
        rep.rejects.spacing++;
        continue;
      }
      if (commit(L, li, rngPose, la, sd.x, sd.z, scale, gx, gz)) core.add(sd.x, sd.z, r);
    }
    for (const { L } of live)
      if (L.report.placed === 0 && L.report.target >= 1)
        warnings.push({ stage: "scatter", code: "layer-empty", message: `couche "${L.biomeId}/${L.spec.id}" : aucun individu posé (${Math.round(L.report.target)} attendus)` });
  };

  for (const { L, i: li } of order) {
    if (L.eco) {
      const stratum = L.eco.stratum;
      const key = `${L.biome}/${stratum}`;
      if (doneGroups.has(key)) continue;
      doneGroups.add(key);
      runEcologyGroup(order.filter((o) => o.L.eco !== null && o.L.biome === L.biome && o.L.eco.stratum === stratum));
      continue;
    }
    if (L.assets.length === 0 || L.report.expected <= 0) continue;
    if (L.debris?.origin === "windthrow") {
      runWindthrow(L, li);
      continue;
    }
    if (L.debris?.origin === "mortality" && debrisFields && !debrisFields.shade) {
      // fermeture du couvert d'après les arbres posés : la mortalité suit la futaie réelle
      const ev = env as EcologyEnvironment;
      const trees = instances.filter((t) => assetById.get(t.assetId)?.category === "vegetation_tree");
      const field = new Field2D(ev.n, ev.n, { originX: -half + ev.cell / 2, originZ: -half + ev.cell / 2, extentX: S - ev.cell, extentZ: S - ev.cell });
      field.data.set(canopyShade(trees, assetById, S, ev.n));
      debrisFields.shade = field;
    }
    const rep = L.report;
    const rng = createRng(deriveSeed(seed, `draw/${L.biomeId}/${L.spec.id}/${li}`));
    const sp = L.spec;
    const rho0s = L.rho0 * budgetScale;
    const tm = tileMax[L.biome] as Float32Array;
    const lambdaSat = negLog1m(MAX_COVERAGE) / (Math.PI * L.rMin * L.rMin);
    // noyau dur de la couche : grille de hachage de pas rCap (recherche 3 × 3)
    const core = hardCore(L.rCap);

    for (let tr = 0; tr < tiles; tr++) {
      for (let tc = 0; tc < tiles; tc++) {
        const wmax = tm[tr * tiles + tc] as number;
        if (!(wmax > 0)) continue;
        // intensité majorante de la tuile : λ ≤ ρmax · gain maximal (−ln(1−y)/y croît avec y),
        // et λ ≤ −ln(1 − couverture max)/(π rMin²) quelle que soit la demande (régime saturé)
        const lambdaMax = Math.min(rho0s * wmax * L.clusterMax * INTENSITY_GAIN_MAX, lambdaSat);
        const mu = lambdaMax * tileSize * tileSize;
        const count = Math.floor(mu + rng());
        const x0 = -half + tc * tileSize;
        const z0 = -half + tr * tileSize;
        for (let k = 0; k < count; k++) {
          rep.candidates++;
          const x = x0 + rng() * tileSize;
          const z = z0 + rng() * tileSize;
          const u = rng();
          let base = baseDensity(L, x, z);
          if (L.debris && base > 0) base *= originFactor(L, x, z, false);
          // rejet anticipé : borne supérieure de λ(x) sans évaluer le bruit de bosquets
          if (!(base > 0) || u * lambdaMax >= Math.min(base * budgetScale * L.clusterMax * INTENSITY_GAIN_MAX, lambdaSat)) {
            rep.rejects.density++;
            continue;
          }
          const rho = base * budgetScale * clusterFactor(L, x, z);
          // asset et échelle avant le rayon : le rayon d'exclusion suit la taille de l'individu.
          // Tolérance de l'asset jugée sur la pente exacte au point (différences centrées, comme
          // `sampleTerrainSlopeDeg`), comparée en tangente.
          const [gx, gz] = heights.gradient(x, z);
          const ua = rng();
          const us = rng();
          const la = L.debris ? pickRock(L, Math.sqrt(gx * gx + gz * gz), ua, x, z) : pickAsset(L, Math.sqrt(gx * gx + gz * gz), ua);
          if (!la) {
            rep.rejects.slope++;
            continue;
          }
          const [s0, s1] = la.asset.placement.scaleRange;
          const sd = L.debris ? slope.sample(x, z) : 0;
          const scale = s0 + (s1 - s0) * (L.debris ? sizeQuantile(L.debris, sd, us, rng()) : us);
          const rIndividual = (sp.minSpacingM * scale) / la.midScale;
          const r = clamp(Math.sqrt(BLUE_NOISE_KAPPA / rho), rIndividual, Math.max(rIndividual, L.rCap));
          if (u * lambdaMax >= candidateIntensity(rho, r)) {
            rep.rejects.density++;
            continue;
          }
          if (core.tooClose(x, z, r)) {
            rep.rejects.spacing++;
            continue;
          }
          const ok = L.debris ? commitDebris(L, li, rng, la, x, z, scale, gx, gz, sd) : commit(L, li, rng, la, x, z, scale, gx, gz);
          if (ok) core.add(x, z, r);
        }
      }
    }
    if (rep.placed === 0 && rep.target >= 1)
      warnings.push({ stage: "scatter", code: "layer-empty", message: `couche "${L.biomeId}/${sp.id}" : aucun individu posé (${Math.round(rep.target)} attendus)` });
  }

  return { instances, layers: prepared.map((L) => L.report), budget, budgetScale, occupancyIds, ecology: env, warnings };
}

/** Lacet d'un individu : tiré uniformément (vecteur unitaire par rejet), aligné sur `yawSnapDeg`, ou nul. */
export function drawYaw(asset: AssetManifest, rng: () => number): Yaw {
  if (!asset.placement.randomYaw) return { c: 1, s: 0 };
  const snap = asset.placement.yawSnapDeg;
  if (snap !== null) {
    // multiple de `yawSnapDeg` : exact pour les multiples de 90° (cosSinDeg), trigonométrie sinon
    const steps = Math.max(1, Math.round(360 / snap));
    const k = Math.floor(rng() * steps) % steps;
    const [c, s] = cosSinDeg(k * snap);
    return { c, s };
  }
  // direction uniforme : point uniforme du disque unité (rejet), normalisé
  for (let tries = 0; tries < 64; tries++) {
    const u = rng() * 2 - 1;
    const v = rng() * 2 - 1;
    const d = u * u + v * v;
    if (d > 1 || d < 1e-6) continue;
    const l = Math.sqrt(d);
    return { c: u / l, s: v / l };
  }
  return { c: 1, s: 0 };
}

/** Teinte par individu : variation ±8 %, teinte de saison sur le feuillage caduc. */
function drawTint(rng: () => number, la: LayerAsset, season: Season): [number, number, number, number] {
  const st = la.evergreen || la.asset.category === "rock" ? SEASON_TINT.summer : SEASON_TINT[season];
  const k = 0.55 + 0.45 * rng();
  const j = [0.92 + 0.08 * rng(), 0.92 + 0.08 * rng(), 0.92 + 0.08 * rng()];
  const out: [number, number, number, number] = [255, 255, 255, 255];
  for (let c = 0; c < 3; c++) {
    const m = (1 - k + k * (st[c] as number)) * (j[c] as number);
    out[c] = clamp(Math.round(m * 255), 0, 255);
  }
  return out;
}

/** Vecteur haut d'un asset aligné de `align` sur la normale du terrain (gradient gx, gz). */
function alignedUp(gx: number, gz: number, align: number): [number, number, number] {
  const nl = Math.sqrt(gx * gx + 1 + gz * gz);
  let ux = (-gx / nl) * align;
  let uy = 1 - align + (1 / nl) * align;
  let uz = (-gz / nl) * align;
  const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
  ux /= ul;
  uy /= ul;
  uz /= ul;
  return [ux, uy, uz];
}

/** Teinte d'un débris : luminance ± 9 à 12 %, nuance ± 3 % ; le bois mort un peu plus varié. */
function debrisTint(rng: () => number, wood: boolean): [number, number, number, number] {
  const k = (wood ? 0.82 : 0.88) + (wood ? 0.24 : 0.18) * rng();
  const out: [number, number, number, number] = [255, 255, 255, 255];
  for (let c = 0; c < 3; c++) out[c] = clamp(Math.round(k * (0.97 + 0.06 * rng()) * 255), 0, 255);
  return out;
}

/** Lacet {c, s} tiré d'un réel 0..1 (vecteur unitaire par séries). */
function yawFromUnit(u: number): Yaw {
  const [c, s] = rotateDir(1, 0, (u * 2 - 1) * Math.PI);
  return { c, s };
}

/** Évitements exacts d'une couche : chaussées, eau, bâtiments, places, rivage de la mer. */
function clearOfMasks(
  masks: OccupancyIndex,
  shape: Shape2D,
  sp: ScatterLayer,
  x: number,
  z: number,
  reach: number,
  sea: number | null,
  heights: Field2D,
  ground: number,
  ring: readonly (readonly [number, number])[],
): boolean {
  if (!masks.canInsert(shape, { avoid: OCCUPANCY_LAYERS.road, clearanceM: sp.avoid.roadsM })) return false;
  if (!masks.canInsert(shape, { avoid: OCCUPANCY_LAYERS.water, clearanceM: sp.avoid.waterM })) return false;
  if (!masks.canInsert(shape, { avoid: OCCUPANCY_LAYERS.reserved, clearanceM: sp.avoid.buildingsM })) return false;
  if (!masks.canInsert(shape, { avoid: OCCUPANCY_LAYERS.parcel })) return false;
  if (sea !== null) {
    if (ground < sea + SHORE_MARGIN_M) return false;
    const d = reach + sp.avoid.waterM;
    for (const [dx, dz] of ring) if (heights.sample(x + dx * d, z + dz * d) < sea + SHORE_MARGIN_M) return false;
  }
  return true;
}

// =====================================================================================
// lots par chunk
// =====================================================================================

/** Côté des chunks d'instances (m) : 256 m, ou un seizième de la carte au-delà de 4 km. */
export function chunkSizeFor(sizeM: number): number {
  return Math.max(256, sizeM / 16);
}

/**
 * Range les instances en lots (un asset dans un chunk = un draw call instancié). Lots triés
 * par asset (ordre des codes UTF-16), puis chunk (cz, cx) ; instances dans leur ordre de pose.
 * Teintes : un lot a des teintes si l'une de ses instances en porte (blanc pour les autres).
 */
export function buildInstanceBatches(instances: readonly PlacedInstance[], assets: ReadonlyMap<string, AssetManifest>, sizeM: number, chunkSizeM: number): InstanceBatch[] {
  const n = Math.max(1, Math.ceil(sizeM / chunkSizeM));
  const groups = new Map<string, { assetId: string; cx: number; cz: number; items: number[] }>();
  const keys: { assetId: string; cx: number; cz: number; key: string }[] = [];
  instances.forEach((inst, i) => {
    const [cx, cz] = worldToChunk(inst.position[0], inst.position[2], sizeM, chunkSizeM);
    const key = `${inst.assetId}|${cz * n + cx}`;
    const g = groups.get(key);
    if (g) g.items.push(i);
    else {
      groups.set(key, { assetId: inst.assetId, cx, cz, items: [i] });
      keys.push({ assetId: inst.assetId, cx, cz, key });
    }
  });
  keys.sort((a, b) => (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : a.cz - b.cz || a.cx - b.cx));
  const out: InstanceBatch[] = [];
  for (const k of keys) {
    const g = groups.get(k.key) as { assetId: string; cx: number; cz: number; items: number[] };
    const asset = assets.get(g.assetId);
    const transforms = new Float32Array(g.items.length * INSTANCE_STRIDE);
    const tinted = g.items.some((i) => (instances[i] as PlacedInstance).tint !== null);
    const tints = tinted ? new Uint8Array(g.items.length * 4) : null;
    const surfaced = g.items.some((i) => (instances[i] as PlacedInstance).surface);
    const surface = surfaced ? new Uint8Array(g.items.length * 4) : null;
    g.items.forEach((i, j) => {
      const inst = instances[i] as PlacedInstance;
      const o = j * INSTANCE_STRIDE;
      transforms[o] = inst.position[0];
      transforms[o + 1] = inst.position[1];
      transforms[o + 2] = inst.position[2];
      transforms[o + 3] = inst.rotation[0];
      transforms[o + 4] = inst.rotation[1];
      transforms[o + 5] = inst.rotation[2];
      transforms[o + 6] = inst.rotation[3];
      transforms[o + 7] = inst.scale;
      transforms[o + 8] = inst.scale;
      transforms[o + 9] = inst.scale;
      if (tints) {
        const t = inst.tint ?? [255, 255, 255, 255];
        tints.set(t, j * 4);
      }
      if (surface && inst.surface) surface.set(inst.surface, j * 4);
    });
    const first = instances[g.items[0] as number] as PlacedInstance;
    out.push({
      assetId: g.assetId,
      chunk: [g.cx, g.cz],
      layer: first.layer,
      count: g.items.length,
      transforms,
      tints,
      ...(surface ? { surface } : {}),
      castShadows: asset ? asset.castShadows : true,
      collision: asset ? asset.collision.type !== "none" : false,
    });
  }
  return out;
}

/** Couverture du sol (diagnostic) : nombre d'instances par couche d'instances. */
export function countByLayer(instances: readonly PlacedInstance[]): Record<InstanceLayer, number> {
  const out: Record<InstanceLayer, number> = { building: 0, vegetation: 0, rock: 0, prop: 0, infrastructure: 0 };
  for (const i of instances) out[i.layer]++;
  return out;
}

/** Position (x, z) d'une instance. */
export function instanceXZ(i: PlacedInstance): Vec2 {
  return [i.position[0], i.position[2]];
}
