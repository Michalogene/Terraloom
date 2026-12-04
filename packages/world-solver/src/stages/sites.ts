/**
 * Étape 4 — SITES : où poser chaque lieu (settlements, POIs) — ARCHITECTURE.md §3.1.
 *
 *   1. Champs d'aptitude sur une grille de sites (terrain sous-échantillonné à ≤ 129 sommets
 *      de côté) : pente moyenne à l'échelle du lieu, position topographique (TPI), altitude
 *      relative, distances aux rivières, lacs et mer (chanfrein), lisière de forêt (densité
 *      d'arbres des biomes), carrefour (couloirs entre sorties de carte), isolement.
 *      Chaque `SiteHint` devient une fonction 0..1 de ces champs.
 *   2. Aptitude d'un lieu en un point = constructibilité (terre ferme, pente, marge au bord,
 *      même masse continentale) × attrait de l'ancre × moyenne de ses indices de site.
 *   3. Candidats espacés : un semis de Poisson (Bridson, 2007) couvre la carte ; chaque lieu
 *      garde ses meilleurs points, espacés entre eux, plus des points proches des reliefs
 *      auxquels une relation `near` le rattache.
 *   4. Recuit simulé déterministe sur l'affectation lieu -> candidat. Énergie = perte
 *      d'aptitude + chevauchements + violation des relations (`near`, `far`, `visible`,
 *      `higher_than`, `separated_by`, `road`) + isolement demandé. Acceptation de Boltzmann
 *      approchée par 1/(1 + x + x²/2 + x³/6), x = ΔE/T (aucune exponentielle), température
 *      à décroissance polynomiale. Le meilleur état visité est gardé, puis affiné par une
 *      recherche locale continue (16 caps, pas décroissants).
 *   5. Sorties : `ResolvedSettlement` (enveloppe suivant le terrain constructible),
 *      `ResolvedPoi` (asset choisi par tags), état de chaque relation, plateformes aplanies
 *      sous les POIs dont l'asset le demande (`placement.flattenTerrain`).
 *
 * PUR et DÉTERMINISTE : `createRng` / `deriveSeed` seuls, parcours dans l'ordre des indices,
 * départage par indice, Map utilisées en accès direct seulement (jamais itérées), aucune
 * fonction transcendante dans les calculs.
 */
import {
  createRng,
  deriveSeed,
  type AssetManifest,
  type CatalogSnapshot,
  type Compass,
  type MapBlueprint,
  type PoiIntent,
  type Qualitative,
  type Relation,
  type ResolvedPoi,
  type ResolvedSettlement,
  type SettlementIntent,
  type SettlementKind,
  type SiteHint,
  type TerrainFeature,
  type Vec2,
} from "@terraloom/contracts";
import { Field2D } from "../core/field";
import { BEARING16 } from "../core/pathfinding";
import { chamferDistance, type BiomeStageResult } from "./biomes";
import { WATER_LAKE, WATER_LAND, WATER_RIVER, WATER_SEA, type HydrologyResult } from "./hydrology";
import { anchorPoint, clamp, compassDirection, smoothstep, type SolverWarning, type TerrainStageResult } from "./terrain";

// =====================================================================================
// vocabulaire du blueprint -> nombres
// =====================================================================================

/** Rayon de base (m) d'un lieu selon sa nature, avant l'échelle de taille. */
export const SETTLEMENT_BASE_RADIUS_M: Readonly<Record<SettlementKind, number>> = {
  camp: 18,
  farmstead: 32,
  hamlet: 55,
  village: 105,
  town: 190,
  outpost: 28,
  castle: 65,
  harbor: 110,
  ruins: 45,
};

export const SETTLEMENT_SIZE_SCALE: Readonly<Record<SettlementIntent["size"], number>> = {
  tiny: 0.6,
  small: 0.85,
  medium: 1.1,
  large: 1.45,
};

/** Importance 0..4 d'un lieu (sert au choix de la classe des routes qui le desservent). */
const KIND_IMPORTANCE: Readonly<Record<SettlementKind, number>> = {
  camp: 0,
  farmstead: 0,
  ruins: 0,
  outpost: 1,
  hamlet: 1,
  village: 2,
  castle: 2,
  harbor: 3,
  town: 3,
};

/** Indices de site implicites selon la nature du lieu (poids 0,5). */
const KIND_HINTS: Readonly<Record<SettlementKind, readonly SiteHint[]>> = {
  camp: [],
  farmstead: ["flat"],
  hamlet: ["flat"],
  village: ["flat"],
  town: ["flat"],
  outpost: ["defensible"],
  castle: ["defensible", "hilltop"],
  harbor: ["coastal"],
  ruins: [],
};

/** Écart (m, bord à bord) en deçà duquel deux entités sont « proches », pour une carte de 1024 m. */
export const NEAR_GAP_M: Readonly<Record<Qualitative, number>> = {
  very_low: 20,
  low: 50,
  medium: 110,
  high: 200,
  very_high: 320,
};

/** `far` : distance entre centres ≥ cette fraction du côté de la carte. */
export const FAR_FRACTION = 0.4;

/** Marge (m) de dénivelé visée par le recuit pour `higher_than` (le critère de réussite est > 0). */
const HIGHER_MARGIN_M = 2;
/** Marge relative visée par le recuit pour `near` et `far`. */
const RELATION_SLACK = 0.15;
/** Dégagement (m) visé par le recuit pour `visible` (le critère de réussite est ≤ 0). */
const VISIBLE_MARGIN_M = 1;

export function settlementRadiusM(kind: SettlementKind, size: SettlementIntent["size"], sizeM: number): number {
  return clamp(SETTLEMENT_BASE_RADIUS_M[kind] * SETTLEMENT_SIZE_SCALE[size], 12, 0.2 * sizeM);
}

export function settlementImportance(s: Pick<SettlementIntent, "kind" | "size">): number {
  const bonus = s.size === "large" ? 1 : s.size === "tiny" ? -1 : 0;
  return clamp(KIND_IMPORTANCE[s.kind] + bonus, 0, 4);
}

/** Facteur d'échelle des distances qualitatives selon la taille de la carte. */
export function distanceScale(sizeM: number): number {
  return clamp(sizeM / 1024, 0.5, 4);
}

export function nearGapM(q: Qualitative, sizeM: number): number {
  return NEAR_GAP_M[q] * distanceScale(sizeM);
}

/** Rayon (m) du disque englobant l'emprise d'un asset. */
export function footprintRadiusM(asset: AssetManifest): number {
  const f = asset.placement.footprint;
  if (f.shape === "circle") return f.radiusM;
  return Math.sqrt(f.halfExtentsM[0] * f.halfExtentsM[0] + f.halfExtentsM[1] * f.halfExtentsM[1]);
}

/**
 * Asset d'un POI : celui qui porte le plus de tags demandés (tous de préférence) ; à égalité,
 * la catégorie `landmark` puis un tirage déterministe propre au POI. null si aucun tag ne correspond.
 */
export function selectPoiAsset(poi: Pick<PoiIntent, "id" | "assetTags">, catalog: CatalogSnapshot, seed: number): AssetManifest | null {
  let best: AssetManifest[] = [];
  let bestKey = 0;
  for (const a of catalog.assets) {
    let hits = 0;
    for (const t of poi.assetTags) if (a.tags.includes(t)) hits++;
    if (hits === 0) continue;
    const key = hits * 4 + (hits === poi.assetTags.length ? 2 : 0) + (a.category === "landmark" ? 1 : 0);
    if (key > bestKey) {
      bestKey = key;
      best = [a];
    } else if (key === bestKey) best.push(a);
  }
  if (best.length === 0) return null;
  best.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const rng = createRng(deriveSeed(seed, `sites/poi-asset/${poi.id}`));
  return best[Math.floor(rng() * best.length) % best.length] as AssetManifest;
}

// =====================================================================================
// sorties
// =====================================================================================

export type SiteEntityKind = "settlement" | "poi";

export interface PlacedSite {
  id: string;
  title: string;
  entity: SiteEntityKind;
  /** Indice dans `blueprint.settlements` ou `blueprint.pois`. */
  index: number;
  /** Centre monde (x, z). */
  center: Vec2;
  /** Cote du sol au centre (m) ; plateforme comprise pour un POI aplani. */
  elevationM: number;
  /** Rayon du lieu (agglomération) ou du disque englobant l'emprise (POI). */
  radiusM: number;
  /** Importance 0..4 (POI : 0). */
  importance: number;
  anchor: Compass | null;
  hints: SiteHint[];
  /** Aptitude 0..1 au point retenu. */
  aptitude: number;
  /** POI : asset retenu ; settlement : null. */
  asset: AssetManifest | null;
  /** Hauteur des yeux (m au-dessus du sol) pour la relation `visible`. */
  eyeHeightM: number;
}

export type FeatureGeometry =
  | { type: "disc"; center: Vec2; radiusM: number }
  | { type: "polygon"; points: Vec2[] }
  | { type: "polyline"; points: Vec2[] };

/** Relief du blueprint tel que les relations le voient (position fixe). */
export interface ResolvedFeature {
  id: string;
  kind: TerrainFeature["kind"];
  center: Vec2;
  geometry: FeatureGeometry;
  /** Cote de référence : surface du lac, sommet du relief, eau de la rivière… */
  elevationM: number;
}

export interface RelationStatus {
  /** Indice dans `blueprint.relations`. */
  index: number;
  type: Relation["type"];
  /** null : relation vérifiée par une autre étape (`road` -> routes) ou entité introuvable. */
  satisfied: boolean | null;
  /** Grandeur mesurée (m) : écart bord à bord (near), distance (far), dénivelé (higher_than), obstruction (visible), etc. */
  measure: number;
  detail: string;
}

export interface SitesResult {
  /** Settlements puis POIs, dans l'ordre du blueprint (lieux non placés omis). */
  sites: PlacedSite[];
  settlements: ResolvedSettlement[];
  pois: ResolvedPoi[];
  features: ResolvedFeature[];
  relations: RelationStatus[];
  /** Énergie finale du recuit (diagnostic). */
  energy: number;
  warnings: SolverWarning[];
}

// =====================================================================================
// champs
// =====================================================================================

const TAN_2 = 0.03492076949174773;
const TAN_12 = 0.2125565616700221;
/** Pente moyenne (tan) au-delà de laquelle un lieu n'est plus constructible. */
const MAX_SETTLEMENT_SLOPE = 0.5;
const MAX_POI_SLOPE = 0.7;
/** Pente locale (tan) qui borne l'enveloppe d'un settlement. */
const BOUNDARY_SLOPE = 0.6;
/** Perte d'aptitude maximale d'un lieu dont les abords sont bien trop raides pour une route. */
const ACCESS_PENALTY = 0.75;
/** Densité d'arbres (/ha) qui fait une forêt pleine. */
const FULL_FOREST_PER_HA = 120;

/** Sous-échantillonne un champ carré d'un facteur entier (sommets alignés). */
function subsample(field: Field2D, factor: number): Field2D {
  if (factor === 1) return field.clone();
  const n = (field.cols - 1) / factor + 1;
  const out = new Field2D(n, n, field.placement());
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) out.data[r * n + c] = field.get(c * factor, r * factor);
  return out;
}

function distPointSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let t = 0;
  if (len2 > 0) t = clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1);
  const ex = px - (ax + t * dx);
  const ez = pz - (az + t * dz);
  return Math.sqrt(ex * ex + ez * ez);
}

function distPointPolyline(points: readonly Vec2[], px: number, pz: number): number {
  if (points.length === 1) {
    const p = points[0] as Vec2;
    const dx = px - p[0];
    const dz = pz - p[1];
    return Math.sqrt(dx * dx + dz * dz);
  }
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Vec2;
    const b = points[i] as Vec2;
    const d = distPointSegment(px, pz, a[0], a[1], b[0], b[1]);
    if (d < best) best = d;
  }
  return best;
}

function insidePolygon(points: readonly Vec2[], px: number, pz: number): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i] as Vec2;
    const b = points[j] as Vec2;
    if (a[1] > pz !== b[1] > pz && px < ((b[0] - a[0]) * (pz - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Distance (m) d'un point à une géométrie de relief (0 à l'intérieur d'un disque ou d'un polygone). */
export function distanceToGeometry(g: FeatureGeometry, px: number, pz: number): number {
  switch (g.type) {
    case "disc": {
      const dx = px - g.center[0];
      const dz = pz - g.center[1];
      return Math.max(0, Math.sqrt(dx * dx + dz * dz) - g.radiusM);
    }
    case "polygon": {
      if (insidePolygon(g.points, px, pz)) return 0;
      return distPointPolyline([...g.points, g.points[0] as Vec2], px, pz);
    }
    case "polyline":
      return distPointPolyline(g.points, px, pz);
  }
}

/** Point de bord de carte dans une direction cardinale (coin pour une diagonale). */
export function borderPoint(compass: Compass, sizeM: number): Vec2 {
  const [dx, dz] = compassDirection(compass);
  const m = Math.max(Math.abs(dx), Math.abs(dz));
  if (m === 0) return [0, 0];
  const k = sizeM / 2 / m;
  return [dx * k, dz * k];
}

/** Champs d'aptitude partagés par tous les lieux (grille de sites + terrain plein). */
class SiteFields {
  readonly sizeM: number;
  readonly half: number;
  /** Hauteurs, grille de sites. */
  readonly h: Field2D;
  readonly spacing: number;
  /** Pente (tan) aux sommets. */
  readonly slope: Field2D;
  /** 1 sur la terre ferme (ni rivière, ni lac, ni mer). */
  readonly land: Field2D;
  readonly distRiver: Field2D;
  readonly distLake: Field2D;
  readonly distSea: Field2D;
  readonly distWater: Field2D;
  /** Position topographique : h − moyenne locale (m). */
  readonly tpi: Field2D;
  /** Couvert forestier 0..1. */
  readonly forest: Field2D;
  readonly forestEdge: Field2D;
  readonly crossroads: Field2D;
  readonly remote: Field2D;
  /** Composante de terre (rivières franchissables) ; −1 sous l'eau libre. */
  readonly component: Int32Array;
  readonly mainComponent: number;
  readonly minH: number;
  readonly span: number;
  readonly has: { river: boolean; lake: boolean; sea: boolean };
  /** Terrain pleine résolution (hauteurs exactes, lignes de vue). */
  readonly terrain: Field2D;
  readonly hydro: HydrologyResult;
  readonly exits: Vec2[];
  private readonly slopeCache = new Map<number, Field2D>();
  private readonly landCache = new Map<number, Field2D>();

  constructor(blueprint: MapBlueprint, catalog: CatalogSnapshot, terrain: TerrainStageResult, hydro: HydrologyResult, biomes: BiomeStageResult) {
    const S = terrain.sizeM;
    this.sizeM = S;
    this.half = S / 2;
    this.terrain = hydro.heights;
    this.hydro = hydro;
    const full = hydro.heights;
    let factor = 1;
    while ((full.cols - 1) / factor > 128 && ((full.cols - 1) / factor) % 2 === 0) factor *= 2;
    this.h = subsample(full, factor);
    const n = this.h.cols;
    const N = n * n;
    this.spacing = this.h.spacingX;
    this.slope = this.h.like();
    const g: [number, number] = [0, 0];
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) {
        this.h.gradientAt(c, r, g);
        this.slope.data[r * n + c] = Math.sqrt(g[0] * g[0] + g[1] * g[1]);
      }
    // eau, mise en commun sur le bloc de sommets pleins que couvre chaque sommet de site
    const W = full.cols;
    const half = factor >> 1;
    const cls = new Uint8Array(N);
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) {
        let k = WATER_LAND;
        for (let rr = r * factor - half; rr <= r * factor + half; rr++)
          for (let cc = c * factor - half; cc <= c * factor + half; cc++) {
            if (rr < 0 || cc < 0 || rr >= W || cc >= W) continue;
            const m = hydro.waterMask[rr * W + cc] as number;
            if (m === WATER_SEA || (m === WATER_LAKE && k !== WATER_SEA) || (m === WATER_RIVER && k === WATER_LAND)) k = m;
          }
        cls[r * n + c] = k;
      }
    const src = (want: number) => {
      const a = new Uint8Array(N);
      for (let i = 0; i < N; i++) a[i] = cls[i] === want ? 1 : 0;
      return a;
    };
    const asField = (d: Float32Array) => new Field2D(n, n, this.h.placement(), d);
    const far = 4 * S;
    const finite = (d: Float32Array) => d.map((v) => (v === Infinity ? far : v));
    this.distRiver = asField(finite(chamferDistance(src(WATER_RIVER), n, n, this.spacing)));
    this.distLake = asField(finite(chamferDistance(src(WATER_LAKE), n, n, this.spacing)));
    this.distSea = asField(finite(chamferDistance(src(WATER_SEA), n, n, this.spacing)));
    this.has = { river: cls.includes(WATER_RIVER), lake: cls.includes(WATER_LAKE), sea: cls.includes(WATER_SEA) };
    this.distWater = this.h.like();
    for (let i = 0; i < N; i++)
      this.distWater.data[i] = Math.min(this.distRiver.data[i] as number, this.distLake.data[i] as number, this.distSea.data[i] as number);
    this.land = this.h.like();
    for (let i = 0; i < N; i++) this.land.data[i] = cls[i] === WATER_LAND ? 1 : 0;

    // altitude
    const [minH, maxH] = this.h.minMax();
    this.minH = minH;
    this.span = Math.max(1, maxH - minH);
    const R = Math.max(1, Math.round((0.06 * S) / this.spacing));
    const mean = this.h.blur(R, 2);
    this.tpi = this.h.like();
    for (let i = 0; i < N; i++) this.tpi.data[i] = (this.h.data[i] as number) - (mean.data[i] as number);

    // forêt : densité d'arbres des biomes, pondérée par leurs poids doux
    const treeAssets = new Set(catalog.assets.filter((a) => a.category === "vegetation_tree").map((a) => a.id));
    const B = biomes.biomeIds.length;
    const forestOf = biomes.biomes.map((pb) => {
      let density = 0;
      for (const layer of pb.rule.scatterLayers)
        if (layer.assetTags.includes("tree") || layer.assetIds.some((id) => treeAssets.has(id))) density += layer.densityPerHa;
      return clamp(density / FULL_FOREST_PER_HA, 0, 1);
    });
    const sn = biomes.splatResolution;
    const forest = this.h.like();
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) {
        const tc = clamp(Math.floor(((this.h.worldX(c) + this.half) / S) * sn), 0, sn - 1);
        const tr = clamp(Math.floor(((this.h.worldZ(r) + this.half) / S) * sn), 0, sn - 1);
        const t = tr * sn + tc;
        let f = 0;
        for (let b = 0; b < B; b++) f += (biomes.biomeWeights[t * B + b] as number) * (forestOf[b] as number);
        forest.data[r * n + c] = cls[r * n + c] === WATER_LAND ? f : 0;
      }
    this.forest = forest;
    const fb = forest.blur(2, 1);
    this.forestEdge = fb.apply((v) => clamp(1 - Math.abs(2 * v - 1), 0, 1));

    // sorties de carte (estimation) -> carrefours et isolement
    const exits: Vec2[] = [];
    for (const c of blueprint.roads.externalConnections) if (c !== "center") exits.push(borderPoint(c, S));
    this.exits = exits;
    const corridors: [Vec2, Vec2][] = [];
    if (exits.length >= 2) {
      for (let i = 0; i < exits.length; i++) for (let j = i + 1; j < exits.length; j++) corridors.push([exits[i] as Vec2, exits[j] as Vec2]);
    } else if (exits.length === 1) corridors.push([exits[0] as Vec2, [0, 0]]);
    else corridors.push([[0, 0], [0, 0]]);
    this.crossroads = this.h.like().fill((_c, _r, x, z) => {
      let d = Infinity;
      for (const [a, b] of corridors) d = Math.min(d, distPointSegment(x, z, a[0], a[1], b[0], b[1]));
      return 1 - smoothstep(0, 0.3 * S, d);
    });
    this.remote = this.h.like().fill((_c, _r, x, z) => {
      let dExit = Infinity;
      for (const e of exits) {
        const dx = x - e[0];
        const dz = z - e[1];
        dExit = Math.min(dExit, Math.sqrt(dx * dx + dz * dz));
      }
      const dCenter = Math.sqrt(x * x + z * z);
      if (dExit === Infinity) dExit = S - dCenter;
      return 0.5 * smoothstep(0.15 * S, 0.6 * S, dExit) + 0.5 * smoothstep(0.1 * S, 0.45 * S, dCenter);
    });

    // masses de terre (8-connexité, rivières franchissables)
    const comp = new Int32Array(N).fill(-1);
    const sizes: number[] = [];
    const queue = new Int32Array(N);
    for (let s0 = 0; s0 < N; s0++) {
      if (comp[s0] !== -1 || cls[s0] === WATER_LAKE || cls[s0] === WATER_SEA) continue;
      const id = sizes.length;
      let qt = 0;
      queue[qt++] = s0;
      comp[s0] = id;
      for (let qh = 0; qh < qt; qh++) {
        const v = queue[qh] as number;
        const vc = v % n;
        const vr = (v - vc) / n;
        for (let dr = -1; dr <= 1; dr++)
          for (let dc = -1; dc <= 1; dc++) {
            const c = vc + dc;
            const r = vr + dr;
            if (c < 0 || r < 0 || c >= n || r >= n) continue;
            const u = r * n + c;
            if (comp[u] !== -1 || cls[u] === WATER_LAKE || cls[u] === WATER_SEA) continue;
            comp[u] = id;
            queue[qt++] = u;
          }
      }
      sizes.push(qt);
    }
    let main = -1;
    for (let i = 0; i < sizes.length; i++) if (main < 0 || (sizes[i] as number) > (sizes[main] as number)) main = i;
    this.component = comp;
    this.mainComponent = main;
  }

  /** Pente moyenne (tan) dans un rayon ≈ radiusM. */
  slopeAround(radiusM: number): Field2D {
    const k = Math.max(0, Math.round(radiusM / this.spacing));
    let f = this.slopeCache.get(k);
    if (!f) {
      f = this.slope.blur(k, 2);
      this.slopeCache.set(k, f);
    }
    return f;
  }

  /** Part de terre ferme dans un rayon ≈ radiusM. */
  landAround(radiusM: number): Field2D {
    const k = Math.max(0, Math.round(radiusM / this.spacing));
    let f = this.landCache.get(k);
    if (!f) {
      f = this.land.blur(k, 2);
      this.landCache.set(k, f);
    }
    return f;
  }

  /** Composante de terre du sommet de site le plus proche. */
  componentAt(x: number, z: number): number {
    const n = this.h.cols;
    const c = clamp(Math.round(this.h.gridX(x)), 0, n - 1);
    const r = clamp(Math.round(this.h.gridZ(z)), 0, n - 1);
    return this.component[r * n + c] as number;
  }

  /** Masque d'eau du sommet de terrain plein le plus proche. */
  waterAt(x: number, z: number): number {
    const f = this.terrain;
    const c = clamp(Math.round(f.gridX(x)), 0, f.cols - 1);
    const r = clamp(Math.round(f.gridZ(z)), 0, f.rows - 1);
    return this.hydro.waterMask[r * f.cols + c] as number;
  }

  heightAt(x: number, z: number): number {
    return this.terrain.sample(x, z);
  }
}

// =====================================================================================
// entités et énergie
// =====================================================================================

interface WeightedHint {
  hint: SiteHint;
  weight: number;
}

interface Entity {
  id: string;
  title: string;
  entity: SiteEntityKind;
  index: number;
  radius: number;
  importance: number;
  anchor: Compass | null;
  hints: SiteHint[];
  weighted: WeightedHint[];
  asset: AssetManifest | null;
  eyeHeight: number;
  harbor: boolean;
  flatten: boolean;
  candidates: Vec2[];
  bestScore: number;
}

type EndpointRef = { kind: "entity"; e: number } | { kind: "feature"; f: number };

interface PreparedRelation {
  index: number;
  rel: Relation;
  a: EndpointRef;
  b: EndpointRef;
}

const W_APTITUDE = 1;
const W_OVERLAP = 25;
const W_REMOTE = 1;
const W_RELATION: Readonly<Record<Relation["type"], number>> = {
  near: 4,
  far: 3,
  higher_than: 5,
  visible: 2,
  separated_by: 3,
  road: 0.5,
};

/** Contexte de calcul partagé par le recuit et l'évaluation finale. */
class SiteProblem {
  readonly F: SiteFields;
  readonly S: number;
  readonly entities: Entity[];
  readonly features: ResolvedFeature[];
  readonly relations: PreparedRelation[];
  readonly relationsOf: number[][];
  readonly maxGrade: number;
  readonly warnings: SolverWarning[];
  readonly unsatisfiable = new Set<SiteHint>();
  private readonly memo = new Map<number, number>();

  constructor(
    F: SiteFields,
    entities: Entity[],
    features: ResolvedFeature[],
    relations: PreparedRelation[],
    maxGradePercent: number,
    warnings: SolverWarning[],
  ) {
    this.F = F;
    this.S = F.sizeM;
    this.entities = entities;
    this.features = features;
    this.relations = relations;
    this.maxGrade = maxGradePercent / 100;
    this.warnings = warnings;
    this.relationsOf = entities.map(() => []);
    relations.forEach((r, k) => {
      if (r.a.kind === "entity") (this.relationsOf[r.a.e] as number[]).push(k);
      if (r.b.kind === "entity" && !(r.a.kind === "entity" && r.a.e === r.b.e)) (this.relationsOf[r.b.e] as number[]).push(k);
    });
  }

  // ------------------------------------------------------------------ aptitude

  hintValue(h: SiteHint, e: Entity, x: number, z: number): number {
    const F = this.F;
    const S = this.S;
    const prox = (d: number) => 1 - smoothstep(10, 10 + 0.15 * S, Math.max(0, d - e.radius));
    switch (h) {
      case "flat":
        return 1 - smoothstep(TAN_2, TAN_12, F.slopeAround(e.radius).sample(x, z));
      case "hilltop": {
        const tpi = F.tpi.sample(x, z);
        const rel = (F.h.sample(x, z) - F.minH) / F.span;
        // altitude relative en rampe (0,25 -> 0,85) : sur un relief disséqué, une bosse locale à mi-pente n'est
        // pas une colline [lot R1]
        return 0.45 * smoothstep(-0.01 * F.span, 0.08 * F.span, tpi) + 0.55 * smoothstep(0.25, 0.85, rel);
      }
      case "valley_floor": {
        const tpi = F.tpi.sample(x, z);
        const rel = (F.h.sample(x, z) - F.minH) / F.span;
        return 0.45 * smoothstep(0.01 * F.span, -0.08 * F.span, tpi) + 0.55 * smoothstep(0.75, 0.15, rel);
      }
      case "near_river":
        return prox(F.distRiver.sample(x, z));
      case "near_lake":
        return prox(F.distLake.sample(x, z));
      case "coastal":
        return prox(F.distSea.sample(x, z));
      case "forest_edge":
        return F.forestEdge.sample(x, z);
      case "crossroads":
        return F.crossroads.sample(x, z);
      case "defensible": {
        const tpi = F.tpi.sample(x, z);
        const rel = (F.h.sample(x, z) - F.minH) / F.span;
        const steep = smoothstep(0.08, 0.45, F.slopeAround(2 * e.radius + 2 * F.spacing).sample(x, z));
        const water = prox(F.distWater.sample(x, z));
        return 0.4 * smoothstep(-0.01 * F.span, 0.08 * F.span, tpi) + 0.25 * clamp(rel, 0, 1) + 0.2 * steep + 0.15 * water;
      }
      case "remote":
        return F.remote.sample(x, z);
    }
  }

  /** Aptitude 0..1 de l'entité au point (0 = interdit). */
  score(e: Entity, x: number, z: number): number {
    const F = this.F;
    const S = this.S;
    const margin = e.radius + 0.02 * S;
    if (x < -S / 2 + margin || x > S / 2 - margin || z < -S / 2 + margin || z > S / 2 - margin) return 0;
    let base: number;
    if (e.entity === "settlement") {
      const land = F.landAround(0.7 * e.radius).sample(x, z);
      const landOk = e.harbor ? smoothstep(0.45, 0.75, land) : smoothstep(0.85, 1, land);
      if (landOk <= 0 || F.land.sample(x, z) < 0.5) return 0;
      const slope = F.slopeAround(e.radius).sample(x, z);
      if (slope > MAX_SETTLEMENT_SLOPE) return 0;
      base = landOk * (0.3 + 0.7 * (1 - smoothstep(0.03, 0.3, slope)));
    } else {
      if (F.waterAt(x, z) !== WATER_LAND) return 0;
      const land = F.landAround(e.radius + 3).sample(x, z);
      if (land < 0.97) return 0;
      const slope = F.slopeAround(e.radius + 3).sample(x, z);
      if (slope > MAX_POI_SLOPE) return 0;
      base = 0.5 + 0.5 * (1 - smoothstep(0.05, 0.5, slope));
    }
    // accessibilité : une couronne bien plus raide que la pente routière limite impose
    // lacets serrés et terrassements ; on la défavorise sans l'interdire (éperon défensif).
    const ring = F.slopeAround(e.radius + 24).sample(x, z);
    base *= 1 - ACCESS_PENALTY * smoothstep(1.5 * this.maxGrade, 4 * this.maxGrade, ring);
    const comp = F.componentAt(x, z);
    if (comp < 0) return 0;
    if (comp !== F.mainComponent) base *= 0.05;
    let anchorF = 1;
    if (e.anchor !== null) {
      const a = anchorPoint(e.anchor, S);
      const dx = x - a[0];
      const dz = z - a[1];
      const t2 = (dx * dx + dz * dz) / (0.15 * S * (0.15 * S));
      anchorF = 0.05 + 0.95 / (1 + t2);
    }
    let H = 0.5;
    let wsum = 0;
    let acc = 0;
    for (const wh of e.weighted) {
      if (this.unsatisfiable.has(wh.hint)) continue;
      acc += wh.weight * this.hintValue(wh.hint, e, x, z);
      wsum += wh.weight;
    }
    if (wsum > 0) H = acc / wsum;
    return base * anchorF * (0.15 + 0.85 * H);
  }

  // ------------------------------------------------------------------ géométrie des extrémités

  elevation(ref: EndpointRef, pos: readonly Vec2[]): number {
    if (ref.kind === "feature") return (this.features[ref.f] as ResolvedFeature).elevationM;
    const p = pos[ref.e] as Vec2;
    return this.F.heightAt(p[0], p[1]);
  }

  point(ref: EndpointRef, pos: readonly Vec2[]): Vec2 {
    return ref.kind === "feature" ? (this.features[ref.f] as ResolvedFeature).center : (pos[ref.e] as Vec2);
  }

  /** Écart bord à bord (m) entre deux extrémités. */
  gap(a: EndpointRef, b: EndpointRef, pos: readonly Vec2[]): number {
    if (a.kind === "entity" && b.kind === "entity") {
      const pa = pos[a.e] as Vec2;
      const pb = pos[b.e] as Vec2;
      const dx = pa[0] - pb[0];
      const dz = pa[1] - pb[1];
      return Math.max(0, Math.sqrt(dx * dx + dz * dz) - (this.entities[a.e] as Entity).radius - (this.entities[b.e] as Entity).radius);
    }
    if (a.kind === "feature" && b.kind === "feature") {
      const fa = this.features[a.f] as ResolvedFeature;
      return distanceToGeometry((this.features[b.f] as ResolvedFeature).geometry, fa.center[0], fa.center[1]);
    }
    const e = (a.kind === "entity" ? a.e : (b as { e: number }).e) as number;
    const f = (a.kind === "feature" ? a.f : (b as { f: number }).f) as number;
    const p = pos[e] as Vec2;
    return Math.max(0, distanceToGeometry((this.features[f] as ResolvedFeature).geometry, p[0], p[1]) - (this.entities[e] as Entity).radius);
  }

  private radiusOf(ref: EndpointRef): number {
    return ref.kind === "entity" ? (this.entities[ref.e] as Entity).radius : 0;
  }

  private eyeOf(ref: EndpointRef): number {
    if (ref.kind === "entity") return (this.entities[ref.e] as Entity).eyeHeight;
    const k = (this.features[ref.f] as ResolvedFeature).kind;
    return k === "peak" || k === "ridge" || k === "mesa" || k === "cliff" ? 2 : 1;
  }

  /** Plus forte obstruction (m) de la ligne de vue entre deux extrémités (≤ 0 : visible). */
  obstruction(a: EndpointRef, b: EndpointRef, pos: readonly Vec2[]): number {
    const pa = this.point(a, pos);
    const pb = this.point(b, pos);
    const dx = pb[0] - pa[0];
    const dz = pb[1] - pa[1];
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d < 1) return -Infinity;
    const ya = this.elevation(a, pos) + this.eyeOf(a);
    const yb = this.elevation(b, pos) + this.eyeOf(b);
    const t0 = Math.min(0.45, (0.5 * this.radiusOf(a)) / d);
    const t1 = Math.max(0.55, 1 - (0.5 * this.radiusOf(b)) / d);
    const steps = clamp(Math.ceil((d * (t1 - t0)) / this.F.terrain.spacingX), 8, 256);
    let worst = -Infinity;
    for (let k = 0; k <= steps; k++) {
      const t = t0 + ((t1 - t0) * k) / steps;
      const ground = this.F.heightAt(pa[0] + dx * t, pa[1] + dz * t);
      const line = ya + (yb - ya) * t;
      if (ground - line > worst) worst = ground - line;
    }
    return worst;
  }

  /** Mesure de séparation : 0 si séparées, sinon un écart positif (m) à combler. */
  separation(a: EndpointRef, b: EndpointRef, by: "river" | "ridge" | "forest" | "water", pos: readonly Vec2[]): number {
    const F = this.F;
    const pa = this.point(a, pos);
    const pb = this.point(b, pos);
    const dx = pb[0] - pa[0];
    const dz = pb[1] - pa[1];
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d < 1) return this.S;
    const steps = clamp(Math.ceil(d / (0.5 * F.spacing)), 8, 512);
    if (by === "river" || by === "water") {
      const field = by === "river" ? F.distRiver : F.distWater;
      const hit = 0.5 * F.spacing;
      let best = Infinity;
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const x = pa[0] + dx * t;
        const z = pa[1] + dz * t;
        const w = F.waterAt(x, z);
        if (w === WATER_RIVER || (by === "water" && w !== WATER_LAND)) return 0;
        const v = field.sample(x, z);
        if (v < best) best = v;
      }
      return best <= hit ? 0 : best;
    }
    if (by === "ridge") {
      const need = Math.max(8, 0.06 * F.span);
      const t0 = Math.min(0.45, this.radiusOf(a) / d);
      const t1 = Math.max(0.55, 1 - this.radiusOf(b) / d);
      let top = -Infinity;
      for (let k = 0; k <= steps; k++) {
        const t = t0 + ((t1 - t0) * k) / steps;
        top = Math.max(top, F.heightAt(pa[0] + dx * t, pa[1] + dz * t));
      }
      const rise = top - Math.max(this.elevation(a, pos), this.elevation(b, pos));
      return Math.max(0, need - rise);
    }
    // forêt : plus longue traversée continue sous couvert ≥ 0,5
    const need = 40 * distanceScale(this.S);
    let run = 0;
    let longest = 0;
    const stepLen = d / steps;
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      if (F.forest.sample(pa[0] + dx * t, pa[1] + dz * t) >= 0.5) {
        run += stepLen;
        if (run > longest) longest = run;
      } else run = 0;
    }
    return Math.max(0, need - longest);
  }

  /**
   * Violation 0..∞ d'une relation pour les positions données. Le recuit vise avec une marge
   * (`RELATION_SLACK`) pour ne pas s'arrêter sur la frontière ; le critère de réussite
   * (`status`) reste, lui, exactement celui de la relation.
   */
  violation(pr: PreparedRelation, pos: readonly Vec2[]): number {
    const r = pr.rel;
    const S = this.S;
    switch (r.type) {
      case "near": {
        const target = nearGapM(r.distance, S);
        return Math.max(0, this.gap(pr.a, pr.b, pos) - (1 - RELATION_SLACK) * target) / target;
      }
      case "far": {
        const pa = this.point(pr.a, pos);
        const pb = this.point(pr.b, pos);
        const dx = pa[0] - pb[0];
        const dz = pa[1] - pb[1];
        const target = FAR_FRACTION * S;
        return Math.max(0, (1 + RELATION_SLACK) * target - Math.sqrt(dx * dx + dz * dz)) / target;
      }
      case "higher_than": {
        const dh = this.elevation(pr.a, pos) - this.elevation(pr.b, pos);
        return Math.max(0, HIGHER_MARGIN_M - dh) / (0.1 * this.F.span + 1);
      }
      case "visible":
        return Math.max(0, this.obstruction(pr.a, pr.b, pos) + VISIBLE_MARGIN_M) / 10;
      case "separated_by":
        return this.separation(pr.a, pr.b, r.by, pos) / (0.1 * S);
      case "road": {
        const pa = this.point(pr.a, pos);
        const pb = this.point(pr.b, pos);
        const dx = pa[0] - pb[0];
        const dz = pa[1] - pb[1];
        const d = Math.sqrt(dx * dx + dz * dz) + 1;
        const dh = Math.abs(this.elevation(pr.a, pos) - this.elevation(pr.b, pos));
        return Math.max(0, dh / (0.6 * this.maxGrade * d) - 1);
      }
    }
  }

  /** Énergie d'une relation, mémoïsée pour les relations coûteuses entre candidats discrets. */
  relationEnergy(k: number, pos: readonly Vec2[], cand: Int32Array | null): number {
    const pr = this.relations[k] as PreparedRelation;
    const costly = pr.rel.type === "visible" || pr.rel.type === "separated_by";
    let key = -1;
    if (costly && cand) {
      const ca = pr.a.kind === "entity" ? (cand[pr.a.e] as number) : 0;
      const cb = pr.b.kind === "entity" ? (cand[pr.b.e] as number) : 0;
      if (ca >= 0 && cb >= 0) {
        key = (k * 4096 + ca) * 4096 + cb;
        const hit = this.memo.get(key);
        if (hit !== undefined) return hit;
      }
    }
    const v = this.violation(pr, pos);
    const energy = W_RELATION[pr.rel.type] * (v + v * v);
    if (key >= 0) this.memo.set(key, energy);
    return energy;
  }

  /** Pénalité de chevauchement de deux entités. */
  pairEnergy(i: number, j: number, pos: readonly Vec2[]): number {
    const a = this.entities[i] as Entity;
    const b = this.entities[j] as Entity;
    const pa = pos[i] as Vec2;
    const pb = pos[j] as Vec2;
    const dx = pa[0] - pb[0];
    const dz = pa[1] - pb[1];
    const d = Math.sqrt(dx * dx + dz * dz);
    const gapM = a.entity === "settlement" && b.entity === "settlement" ? 30 : a.entity === "poi" && b.entity === "poi" ? 10 : 15;
    const need = a.radius + b.radius + gapM;
    let e = 0;
    if (d < need) {
      const v = (need - d) / need;
      e += W_OVERLAP * (v + v * v);
    }
    const remoteRange = 0.3 * this.S;
    if ((a.hints.includes("remote") || b.hints.includes("remote")) && d < remoteRange) {
      const v = 1 - d / remoteRange;
      e += W_REMOTE * v * v;
    }
    return e;
  }

  aptitudeEnergy(i: number, x: number, z: number): number {
    const e = this.entities[i] as Entity;
    const s = this.score(e, x, z);
    if (s <= 0) return 1e6;
    return W_APTITUDE * (1 - s / Math.max(e.bestScore, s));
  }

  /** Énergie de tous les termes qui dépendent de l'entité i (les entités non posées sont ignorées). */
  localEnergy(i: number, pos: readonly Vec2[], placed: Uint8Array, cand: Int32Array | null): number {
    const p = pos[i] as Vec2;
    let e = this.aptitudeEnergy(i, p[0], p[1]);
    for (let j = 0; j < this.entities.length; j++) if (j !== i && placed[j]) e += this.pairEnergy(i, j, pos);
    for (const k of this.relationsOf[i] as number[]) {
      const pr = this.relations[k] as PreparedRelation;
      if ((pr.a.kind === "entity" && !placed[pr.a.e]) || (pr.b.kind === "entity" && !placed[pr.b.e])) continue;
      e += this.relationEnergy(k, pos, cand);
    }
    return e;
  }

  totalEnergy(pos: readonly Vec2[], cand: Int32Array | null): number {
    let e = 0;
    const n = this.entities.length;
    for (let i = 0; i < n; i++) {
      const p = pos[i] as Vec2;
      e += this.aptitudeEnergy(i, p[0], p[1]);
      for (let j = i + 1; j < n; j++) e += this.pairEnergy(i, j, pos);
    }
    for (let k = 0; k < this.relations.length; k++) e += this.relationEnergy(k, pos, cand);
    return e;
  }

  /** État lisible de chaque relation (toutes, y compris celles entre reliefs fixes). */
  status(pr: PreparedRelation, pos: readonly Vec2[]): RelationStatus {
    const r = pr.rel;
    const fmt = (v: number) => (Math.round(v * 10) / 10).toString().replace(".", ",");
    switch (r.type) {
      case "near": {
        const gap = this.gap(pr.a, pr.b, pos);
        const target = nearGapM(r.distance, this.S);
        return { index: pr.index, type: r.type, satisfied: gap <= target, measure: gap, detail: `écart ${fmt(gap)} m (limite ${fmt(target)} m)` };
      }
      case "far": {
        const pa = this.point(pr.a, pos);
        const pb = this.point(pr.b, pos);
        const dx = pa[0] - pb[0];
        const dz = pa[1] - pb[1];
        const d = Math.sqrt(dx * dx + dz * dz);
        const target = FAR_FRACTION * this.S;
        return { index: pr.index, type: r.type, satisfied: d >= target, measure: d, detail: `distance ${fmt(d)} m (minimum ${fmt(target)} m)` };
      }
      case "higher_than": {
        const dh = this.elevation(pr.a, pos) - this.elevation(pr.b, pos);
        return { index: pr.index, type: r.type, satisfied: dh > 0, measure: dh, detail: `dénivelé ${fmt(dh)} m` };
      }
      case "visible": {
        const o = this.obstruction(pr.a, pr.b, pos);
        return { index: pr.index, type: r.type, satisfied: o <= 0, measure: o, detail: o <= 0 ? "ligne de vue dégagée" : `relief masquant de ${fmt(o)} m` };
      }
      case "separated_by": {
        const s = this.separation(pr.a, pr.b, r.by, pos);
        return { index: pr.index, type: r.type, satisfied: s === 0, measure: s, detail: s === 0 ? `séparées (${r.by})` : `non séparées (${r.by}, écart ${fmt(s)})` };
      }
      case "road":
        return { index: pr.index, type: r.type, satisfied: null, measure: 0, detail: "vérifiée par l'étape des routes" };
    }
  }
}

// =====================================================================================
// candidats
// =====================================================================================

/** Semis de Poisson (Bridson, 2007) déterministe dans le carré [−h, h]², h = sizeM/2 − marge. */
export function poissonDisk(sizeM: number, spacing: number, marginM: number, rng: () => number, attempts = 24): Vec2[] {
  const h = sizeM / 2 - marginM;
  if (!(h > 0) || !(spacing > 0)) return [];
  const cell = spacing / Math.SQRT2;
  const n = Math.max(1, Math.ceil((2 * h) / cell));
  const grid = new Int32Array(n * n).fill(-1);
  const pts: Vec2[] = [];
  const active: number[] = [];
  const cellOf = (x: number, z: number) => clamp(Math.floor((x + h) / cell), 0, n - 1) + clamp(Math.floor((z + h) / cell), 0, n - 1) * n;
  const fits = (x: number, z: number): boolean => {
    if (x < -h || x > h || z < -h || z > h) return false;
    const cx = clamp(Math.floor((x + h) / cell), 0, n - 1);
    const cz = clamp(Math.floor((z + h) / cell), 0, n - 1);
    for (let rz = Math.max(0, cz - 2); rz <= Math.min(n - 1, cz + 2); rz++)
      for (let rx = Math.max(0, cx - 2); rx <= Math.min(n - 1, cx + 2); rx++) {
        const k = grid[rz * n + rx] as number;
        if (k < 0) continue;
        const p = pts[k] as Vec2;
        const dx = p[0] - x;
        const dz = p[1] - z;
        if (dx * dx + dz * dz < spacing * spacing) return false;
      }
    return true;
  };
  const add = (x: number, z: number) => {
    grid[cellOf(x, z)] = pts.length;
    active.push(pts.length);
    pts.push([x, z]);
  };
  add((rng() * 2 - 1) * h, (rng() * 2 - 1) * h);
  while (active.length > 0) {
    const ai = Math.floor(rng() * active.length) % active.length;
    const p = pts[active[ai] as number] as Vec2;
    let placed = false;
    for (let t = 0; t < attempts; t++) {
      // direction uniforme sans trigonométrie : rejet dans le disque unité
      let ux = 0;
      let uz = 0;
      let u2 = 0;
      do {
        ux = rng() * 2 - 1;
        uz = rng() * 2 - 1;
        u2 = ux * ux + uz * uz;
      } while (u2 > 1 || u2 < 1e-6);
      const inv = 1 / Math.sqrt(u2);
      const r = spacing * (1 + rng());
      const x = p[0] + ux * inv * r;
      const z = p[1] + uz * inv * r;
      if (fits(x, z)) {
        add(x, z);
        placed = true;
        break;
      }
    }
    if (!placed) {
      active[ai] = active[active.length - 1] as number;
      active.pop();
    }
  }
  return pts;
}

// =====================================================================================
// étape
// =====================================================================================

function resolveFeatures(terrain: TerrainStageResult, hydro: HydrologyResult): ResolvedFeature[] {
  const f = hydro.heights;
  return terrain.features.map((p): ResolvedFeature => {
    let geometry: FeatureGeometry;
    let elevationM: number;
    const lake = p.kind === "lake" ? hydro.water.lakes.find((l) => l.id === p.id) : undefined;
    const river = p.kind === "river" ? hydro.water.rivers.find((r) => r.id === p.id) : undefined;
    if (lake) {
      geometry = { type: "polygon", points: lake.polygon.map((q): Vec2 => [q[0], q[1]]) };
      elevationM = lake.surfaceLevelM;
    } else if (river) {
      geometry = { type: "polyline", points: river.points.map((q): Vec2 => [q[0], q[2]]) };
      let acc = 0;
      for (const q of river.points) acc += q[1];
      elevationM = acc / river.points.length;
    } else if (p.kind === "river" && p.path) {
      geometry = { type: "polyline", points: p.path };
      elevationM = f.sample(p.center[0], p.center[1]);
    } else if (p.kind === "ridge" || p.kind === "cliff") {
      const hl = 0.8 * p.radiusM;
      const a: Vec2 = [p.center[0] - p.axis[0] * hl, p.center[1] - p.axis[1] * hl];
      const b: Vec2 = [p.center[0] + p.axis[0] * hl, p.center[1] + p.axis[1] * hl];
      geometry = { type: "polyline", points: [a, b] };
      elevationM = -Infinity;
      for (let k = 0; k <= 32; k++) elevationM = Math.max(elevationM, f.sample(a[0] + ((b[0] - a[0]) * k) / 32, a[1] + ((b[1] - a[1]) * k) / 32));
    } else {
      const rad = (p.kind === "lake" ? 0.6 : 0.4) * p.radiusM;
      geometry = { type: "disc", center: [p.center[0], p.center[1]], radiusM: rad };
      elevationM = f.sample(p.center[0], p.center[1]);
      if (p.kind === "peak" || p.kind === "mesa") {
        for (let k = 0; k < 16; k++) {
          const d = BEARING16[k] as Vec2;
          for (const t of [0.25, 0.5, 1]) elevationM = Math.max(elevationM, f.sample(p.center[0] + d[0] * rad * t, p.center[1] + d[1] * rad * t));
        }
      }
    }
    return { id: p.id, kind: p.kind, center: [p.center[0], p.center[1]], geometry, elevationM };
  });
}

/** Acceptation de Boltzmann approchée : 1 / (1 + x + x²/2 + x³/6), x ≥ 0 (aucune exponentielle). */
export function acceptance(deltaE: number, temperature: number): number {
  if (deltaE <= 0) return 1;
  if (!(temperature > 0)) return 0;
  const x = deltaE / temperature;
  return 1 / (1 + x * (1 + x * (0.5 + x / 6)));
}

/**
 * Place settlements et POIs. Aplanit, dans `hydro.heights`, la plateforme des POIs dont l'asset
 * le demande. Lit `blueprint.settlements`, `pois`, `relations`, `roads.maxGradePercent`.
 */
export function solveSites(
  blueprint: MapBlueprint,
  catalog: CatalogSnapshot,
  terrain: TerrainStageResult,
  hydro: HydrologyResult,
  biomes: BiomeStageResult,
): SitesResult {
  const warnings: SolverWarning[] = [];
  const seed = deriveSeed(blueprint.seed, "sites");
  const S = terrain.sizeM;
  const F = new SiteFields(blueprint, catalog, terrain, hydro, biomes);

  // ---- entités
  const entities: Entity[] = [];
  blueprint.settlements.forEach((s, index) => {
    const explicit = s.siteHints;
    const weighted: WeightedHint[] = explicit.map((h) => ({ hint: h, weight: 1 }));
    let implicit = KIND_HINTS[s.kind];
    if (s.kind === "harbor" && !F.has.sea) implicit = F.has.lake ? ["near_lake"] : ["near_river"];
    for (const h of implicit) if (!explicit.includes(h)) weighted.push({ hint: h, weight: 0.5 });
    entities.push({
      id: s.id,
      title: s.title,
      entity: "settlement",
      index,
      radius: settlementRadiusM(s.kind, s.size, S),
      importance: settlementImportance(s),
      anchor: s.anchor,
      hints: [...explicit],
      weighted,
      asset: null,
      eyeHeight: 8,
      harbor: s.kind === "harbor",
      flatten: false,
      candidates: [],
      bestScore: 0,
    });
  });
  blueprint.pois.forEach((p, index) => {
    const asset = selectPoiAsset(p, catalog, blueprint.seed);
    if (!asset) {
      warnings.push({ stage: "sites", code: "poi-asset-missing", message: `aucun asset du catalogue ne porte les tags de "${p.id}" (${p.assetTags.join(", ")}) : POI ignoré` });
      return;
    }
    const height = asset.bounds.max[1] - asset.bounds.min[1];
    entities.push({
      id: p.id,
      title: p.title,
      entity: "poi",
      index,
      radius: footprintRadiusM(asset),
      importance: 0,
      anchor: p.anchor,
      hints: [...p.siteHints],
      weighted: p.siteHints.map((h) => ({ hint: h, weight: 1 })),
      asset,
      eyeHeight: Math.max(1.7, 0.85 * height),
      harbor: false,
      flatten: asset.placement.flattenTerrain,
      candidates: [],
      bestScore: 0,
    });
  });

  const features = resolveFeatures(terrain, hydro);

  // ---- relations
  const entityIndex = new Map<string, number>();
  entities.forEach((e, i) => entityIndex.set(e.id, i));
  const featureIndex = new Map<string, number>();
  features.forEach((f, i) => featureIndex.set(f.id, i));
  const ref = (id: string): EndpointRef | null => {
    const e = entityIndex.get(id);
    if (e !== undefined) return { kind: "entity", e };
    const f = featureIndex.get(id);
    if (f !== undefined) return { kind: "feature", f };
    return null;
  };
  const prepared: PreparedRelation[] = [];
  const unresolved: RelationStatus[] = [];
  blueprint.relations.forEach((rel, index) => {
    const [ia, ib] = rel.type === "road" || rel.type === "visible" ? [rel.from, rel.to] : [rel.a, rel.b];
    const a = ref(ia);
    const b = ref(ib);
    if (!a || !b) {
      const missing = !a ? ia : ib;
      warnings.push({ stage: "sites", code: "relation-unresolved", message: `relation ${index} (${rel.type}) : entité "${missing}" introuvable ou non placée` });
      unresolved.push({ index, type: rel.type, satisfied: null, measure: 0, detail: `entité "${missing}" introuvable` });
      return;
    }
    prepared.push({ index, rel, a, b });
  });

  const problem = new SiteProblem(F, entities, features, prepared, blueprint.roads.maxGradePercent, warnings);

  // ---- indices impossibles sur cette carte
  const want = new Set<SiteHint>();
  for (const e of entities) for (const w of e.weighted) want.add(w.hint);
  const absent: [SiteHint, boolean][] = [
    ["near_river", F.has.river],
    ["near_lake", F.has.lake],
    ["coastal", F.has.sea],
  ];
  for (const [hint, present] of absent)
    if (!present && want.has(hint)) {
      problem.unsatisfiable.add(hint);
      warnings.push({ stage: "sites", code: "hint-unsatisfiable", message: `indice de site "${hint}" sans objet sur cette carte : ignoré` });
    }

  // ---- candidats
  const rng = createRng(seed);
  const pool = poissonDisk(S, S / 48, 0.02 * S, rng);
  const candSpacing = S / 22;
  const K = 36;
  entities.forEach((e) => {
    const scores = pool.map((p) => problem.score(e, p[0], p[1]));
    const order = pool.map((_p, i) => i).filter((i) => (scores[i] as number) > 0);
    order.sort((a, b) => (scores[b] as number) - (scores[a] as number) || a - b);
    const chosen: Vec2[] = [];
    const spaced = (p: Vec2, list: Vec2[], min: number) => list.every((q) => (q[0] - p[0]) * (q[0] - p[0]) + (q[1] - p[1]) * (q[1] - p[1]) >= min * min);
    for (const i of order) {
      if (chosen.length >= K) break;
      const p = pool[i] as Vec2;
      if (spaced(p, chosen, candSpacing)) chosen.push(p);
    }
    // points proches des reliefs liés par `near`
    for (const pr of prepared) {
      if (pr.rel.type !== "near") continue;
      const other = pr.a.kind === "entity" && entities[pr.a.e] === e ? pr.b : pr.b.kind === "entity" && entities[pr.b.e] === e ? pr.a : null;
      if (!other || other.kind !== "feature") continue;
      const target = 0.9 * nearGapM(pr.rel.distance, S);
      const geo = (features[other.f] as ResolvedFeature).geometry;
      let extra = 0;
      for (const i of order) {
        if (extra >= 12) break;
        const p = pool[i] as Vec2;
        if (distanceToGeometry(geo, p[0], p[1]) - e.radius > target) continue;
        if (!spaced(p, chosen, 0.5 * candSpacing)) continue;
        chosen.push(p);
        extra++;
      }
    }
    if (chosen.length === 0) {
      // aucun point constructible : le moins mauvais point de terre, sinon l'ancre
      warnings.push({ stage: "sites", code: "site-infeasible", message: `aucun emplacement constructible pour "${e.id}" : contraintes relâchées` });
      let best = -1;
      let bestV = -Infinity;
      pool.forEach((p, i) => {
        const v = F.land.sample(p[0], p[1]) - F.slope.sample(p[0], p[1]);
        if (v > bestV) {
          bestV = v;
          best = i;
        }
      });
      chosen.push(best >= 0 ? (pool[best] as Vec2) : e.anchor ? anchorPoint(e.anchor, S) : [0, 0]);
    }
    e.candidates = chosen;
    e.bestScore = Math.max(1e-6, ...chosen.map((p) => problem.score(e, p[0], p[1])));
  });

  const n = entities.length;
  const pos: Vec2[] = entities.map((e) => [...(e.candidates[0] as Vec2)] as Vec2);
  const cand = new Int32Array(n);
  let energy = 0;

  if (n > 0) {
    // ---- état initial glouton (grands lieux d'abord)
    const order = entities.map((_e, i) => i).sort((a, b) => {
      const ea = entities[a] as Entity;
      const eb = entities[b] as Entity;
      return (ea.entity === eb.entity ? 0 : ea.entity === "settlement" ? -1 : 1) || eb.radius - ea.radius || a - b;
    });
    const placed = new Uint8Array(n);
    for (const i of order) {
      const e = entities[i] as Entity;
      let best = 0;
      let bestE = Infinity;
      e.candidates.forEach((p, k) => {
        pos[i] = p;
        cand[i] = k;
        const v = problem.localEnergy(i, pos, placed, cand);
        if (v < bestE) {
          bestE = v;
          best = k;
        }
      });
      pos[i] = e.candidates[best] as Vec2;
      cand[i] = best;
      placed[i] = 1;
    }

    // ---- recuit simulé
    energy = problem.totalEnergy(pos, cand);
    let bestEnergy = energy;
    const bestCand = cand.slice();
    const iterations = clamp(2500 * n, 2000, 40000);
    const T0 = 0.6;
    const T1 = 0.002;
    for (let it = 0; it < iterations; it++) {
      const u = 1 - it / iterations;
      const T = T1 + (T0 - T1) * u * u * u;
      const i = Math.floor(rng() * n) % n;
      const e = entities[i] as Entity;
      if (e.candidates.length < 2) continue;
      const k = Math.floor(rng() * e.candidates.length) % e.candidates.length;
      if (k === cand[i]) continue;
      const oldK = cand[i] as number;
      const oldE = problem.localEnergy(i, pos, placed, cand);
      pos[i] = e.candidates[k] as Vec2;
      cand[i] = k;
      const newE = problem.localEnergy(i, pos, placed, cand);
      const dE = newE - oldE;
      if (rng() < acceptance(dE, T)) {
        energy += dE;
        if (energy < bestEnergy - 1e-12) {
          bestEnergy = energy;
          bestCand.set(cand);
        }
      } else {
        pos[i] = e.candidates[oldK] as Vec2;
        cand[i] = oldK;
      }
    }
    for (let i = 0; i < n; i++) {
      cand[i] = bestCand[i] as number;
      pos[i] = (entities[i] as Entity).candidates[cand[i] as number] as Vec2;
    }

    // ---- affinage continu
    const steps = [S / 64, S / 128, S / 256, S / 512];
    for (const step of steps) {
      for (let round = 0; round < 6; round++) {
        let improved = false;
        for (let i = 0; i < n; i++) {
          const e = entities[i] as Entity;
          const cur = pos[i] as Vec2;
          let bestP = cur;
          let bestE = problem.localEnergy(i, pos, placed, null);
          for (const d of BEARING16) {
            const p: Vec2 = [cur[0] + d[0] * step, cur[1] + d[1] * step];
            if (problem.score(e, p[0], p[1]) <= 0) continue;
            pos[i] = p;
            const v = problem.localEnergy(i, pos, placed, null);
            if (v < bestE - 1e-9) {
              bestE = v;
              bestP = p;
            }
          }
          pos[i] = bestP;
          if (bestP !== cur) improved = true;
        }
        if (!improved) break;
      }
    }
    energy = problem.totalEnergy(pos, null);
  }

  // ---- plateformes des POIs (avant de lire les cotes)
  const heights = hydro.heights;
  const elevations = entities.map((_e, i) => {
    const p = pos[i] as Vec2;
    return heights.sample(p[0], p[1]);
  });
  entities.forEach((e, i) => {
    if (e.entity !== "poi" || !e.flatten) return;
    flattenPad(heights, hydro.waterMask, pos[i] as Vec2, e.radius, elevations[i] as number, terrain.elevationRangeM);
  });

  // ---- sorties
  const sites: PlacedSite[] = entities.map((e, i) => ({
    id: e.id,
    title: e.title,
    entity: e.entity,
    index: e.index,
    center: [(pos[i] as Vec2)[0], (pos[i] as Vec2)[1]],
    elevationM: elevations[i] as number,
    radiusM: e.radius,
    importance: e.importance,
    anchor: e.anchor,
    hints: e.hints,
    aptitude: problem.score(e, (pos[i] as Vec2)[0], (pos[i] as Vec2)[1]),
    asset: e.asset,
    eyeHeightM: e.eyeHeight,
  }));
  for (const s of sites)
    if (s.aptitude <= 0)
      warnings.push({ stage: "sites", code: "site-infeasible", message: `"${s.id}" est posé hors de toute zone constructible` });

  const settlements: ResolvedSettlement[] = [];
  const pois: ResolvedPoi[] = [];
  for (const s of sites) {
    if (s.entity === "settlement") {
      const intent = blueprint.settlements[s.index] as SettlementIntent;
      settlements.push({
        id: s.id,
        title: s.title,
        kind: intent.kind,
        styleKitId: intent.styleKitId,
        center: [s.center[0], s.elevationM, s.center[1]],
        radiusM: s.radiusM,
        boundary: settlementBoundary(F, s.center, s.radiusM),
        buildingCount: 0,
      });
    } else {
      pois.push({ id: s.id, title: s.title, assetId: (s.asset as AssetManifest).id, position: [s.center[0], s.elevationM, s.center[1]] });
    }
  }

  const relations: RelationStatus[] = [...unresolved, ...prepared.map((pr) => problem.status(pr, pos))].sort((a, b) => a.index - b.index);
  for (const r of relations)
    if (r.satisfied === false) warnings.push({ stage: "sites", code: "relation-unsatisfied", message: `relation ${r.index} (${r.type}) non satisfaite : ${r.detail}` });

  return { sites, settlements, pois, features, relations, energy, warnings };
}

/**
 * Aplanit une plateforme circulaire à la cote `level` : plein jusqu'à r + 1,5 m, raccord en
 * douceur au-delà. Les sommets d'eau ne sont jamais touchés.
 */
function flattenPad(heights: Field2D, waterMask: Uint8Array, center: Vec2, radius: number, level: number, range: [number, number]): void {
  const inner = radius + 1.5;
  const outer = inner + Math.max(2 * heights.spacingX, 6);
  const c0 = Math.max(0, Math.floor(heights.gridX(center[0] - outer)));
  const c1 = Math.min(heights.cols - 1, Math.ceil(heights.gridX(center[0] + outer)));
  const r0 = Math.max(0, Math.floor(heights.gridZ(center[1] - outer)));
  const r1 = Math.min(heights.rows - 1, Math.ceil(heights.gridZ(center[1] + outer)));
  for (let r = r0; r <= r1; r++)
    for (let c = c0; c <= c1; c++) {
      const i = r * heights.cols + c;
      if (waterMask[i] !== WATER_LAND) continue;
      const dx = heights.worldX(c) - center[0];
      const dz = heights.worldZ(r) - center[1];
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d >= outer) continue;
      const w = 1 - smoothstep(inner, outer, d);
      const h = heights.data[i] as number;
      heights.data[i] = clamp(h + (level - h) * w, range[0], range[1]);
    }
}

/**
 * Enveloppe d'un settlement : 16 rayons depuis le centre, chacun arrêté par l'eau, une pente
 * trop forte ou le bord de la carte (au moins 40 % du rayon). Anti-horaire vu du dessus
 * (aire signée négative dans le repère (x, z), comme les lacs).
 */
function settlementBoundary(F: SiteFields, center: Vec2, radius: number): Vec2[] {
  const S = F.sizeM;
  const step = Math.max(1, 0.5 * F.terrain.spacingX);
  const slope = F.slope;
  const lim = S / 2 - 1;
  const pts: Vec2[] = [];
  for (const d of BEARING16) {
    let reach = 0;
    for (let t = step; t <= radius + 1e-9; t += step) {
      const x = center[0] + d[0] * t;
      const z = center[1] + d[1] * t;
      if (x < -lim || x > lim || z < -lim || z > lim) break;
      if (F.waterAt(x, z) !== WATER_LAND || slope.sample(x, z) > BOUNDARY_SLOPE) break;
      reach = t;
    }
    const r = Math.max(0.4 * radius, Math.min(radius, reach));
    pts.push([center[0] + d[0] * r, center[1] + d[1] * r]);
  }
  // Les caps tournent dans le sens horaire vu du dessus : on inverse pour l'anti-horaire.
  return pts.reverse();
}
