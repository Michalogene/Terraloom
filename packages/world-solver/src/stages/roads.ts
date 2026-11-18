/**
 * Étape 5 — ROUTES : lieux placés -> `RoadNetwork`, terrain terrassé, chemin peint dans les sols.
 *
 *   1. Grille de tracé : terrain sous-échantillonné à ≤ 257 sommets de côté, hauteurs
 *      légèrement lissées ; sur l'eau des rivières, la cote utile est celle du tablier.
 *   2. Nœuds : centre de chaque settlement, seuil d'accès de chaque POI (hors de son emprise,
 *      côté le plus favorable), accès aux reliefs cités par une relation `road`, une sortie
 *      par direction de `roads.externalConnections` sur le bord de la carte.
 *   3. Graphe voulu : relations `road` (classe imposée), arbre couvrant minimal (Kruskal) entre
 *      lieux sur un coût estimé, raccord de chaque sortie au lieu le plus proche, puis
 *      quelques bouclages là où le détour par le réseau dépasse 1,8 fois le trajet direct.
 *   4. Chaque arête = plus court chemin ANISOTROPE (A*, 32 directions) : coût = longueur ×
 *      (1 + k·(pente/pente max)²) × (1 + k'·dévers²) + surcoût de pont ; la pente en long est
 *      une contrainte DURE (90 % de la limite, contrôlée aussi le long du pas) : les lacets
 *      naissent seuls. Le réseau existant est réutilisable à prix réduit ; on ne le croise
 *      qu'en s'y raccordant à un sommet (carrefour) ; un raccord redondant est abandonné.
 *      Paliers de repli, chacun signalé : pente dure à 97 %, puis rampes d'accès souples aux
 *      extrémités, puis pente souple partout, puis franchissement de lac ou de mer. Une pente
 *      souple n'est jamais rendue telle quelle : le profil en long (étape 5) la tient par
 *      terrassement ; seul un dénivelé infranchissable sur la longueur du tracé la dépasse.
 *   5. Géométrie : lissage de Chaikin, rééchantillonnage, profil en long au plus près du
 *      terrain sous la pente limite (extrémités fixées aux nœuds, tablier ≥ eau + 2 m sur les
 *      ponts), découpe en tronçons terre / pont (`isBridge`).
 *   6. Terrassement : chaque sommet du terrain proche d'une chaussée prend la cote du profil,
 *      raccordée par un talus dont la largeur suit la hauteur de déblai ou de remblai.
 *   7. Sols : la couche de chemin est peinte sous les chaussées (couverture exacte du texel),
 *      somme toujours EXACTEMENT 255.
 *
 * Invariants exposés pour l'étape `validate` : `checkRoadsConnected`, `checkRoadGrade`.
 *
 * PUR et DÉTERMINISTE : parcours dans l'ordre des indices, tas départagés par indice, Map en
 * accès direct seulement (jamais itérées), aucune fonction transcendante.
 */
import type {
  CatalogSnapshot,
  Compass,
  MapBlueprint,
  RoadClass,
  RoadNetwork,
  RoadNode,
  RoadSegment,
  Terrain,
  Vec2,
  Vec3,
} from "@terraloom/contracts";
import { Field2D } from "../core/field";
import { capsule, type Shape2D } from "../core/geometry";
import {
  BEARING16,
  aStar,
  chaikin,
  fitGradeProfile,
  gridMoves,
  latticeSegmentsCross,
  MinHeap,
  movingAverage,
  resamplePolyline,
  yawTowardBearing,
  type GridMove,
} from "../core/pathfinding";
import { quantizeTo255, type BiomeStageResult } from "./biomes";
import { WATER_LAKE, WATER_LAND, WATER_RIVER, WATER_SEA, type HydrologyResult } from "./hydrology";
import type { PlacedSite, ResolvedFeature, SitesResult } from "./sites";
import { clamp, compassDirection, smoothstep, type SolverWarning, type TerrainStageResult } from "./terrain";

// =====================================================================================
// constantes
// =====================================================================================

/** Largeur de chaussée (m) par classe. */
export const ROAD_WIDTH_M: Readonly<Record<RoadClass, number>> = {
  highway: 9,
  road: 6,
  track: 3,
  path: 1.8,
};

export const ROAD_CLASS_RANK: Readonly<Record<RoadClass, number>> = { path: 0, track: 1, road: 2, highway: 3 };
const RANK_CLASS: readonly RoadClass[] = ["path", "track", "road", "highway"];

/** La recherche vise 90 % de la pente limite : marge pour le lissage du tracé. */
export const SEARCH_GRADE_FACTOR = 0.9;
/** Second palier de recherche, encore dur, à 97 % de la limite. */
const TIGHT_GRADE_FACTOR = 0.97;
/** Rayon (m) des rampes d'accès autour des extrémités où le palier 2 tolère une pente souple. */
const APPROACH_M = 48;
/** Le profil en long vise 99,5 % de la limite (marge d'arrondi). */
const PROFILE_GRADE_FACTOR = 0.995;
/** Coût relatif de la pente en long : × (1 + K·(pente/limite)²). */
const K_GRADE = 2.5;
/** Coût relatif du dévers (pente en travers, en tan²). */
const K_SIDE = 3;
/** Coût relatif d'un tronçon déjà construit. */
export const REUSE_FACTOR = 0.35;
/** Surcoût d'un sommet qui longe une route sans s'y raccorder. */
const NEAR_ROAD_FACTOR = 1.6;
/** Pont sur rivière : surcoût par mètre d'eau et forfait d'entrée (m équivalents). */
const BRIDGE_COST_PER_M = 6;
const BRIDGE_ENTRY_M = 80;
/** Franchissement de lac ou de mer (repli) : surcoût par mètre et forfait. */
const OPEN_WATER_COST_PER_M = 30;
const OPEN_WATER_ENTRY_M = 400;
/** Tirant d'air sous un tablier (m). */
export const BRIDGE_CLEARANCE_M = 2;
/** Bouclage ajouté si le détour par le réseau dépasse ce rapport. */
const LOOP_DETOUR_RATIO = 1.8;
/** Raccord abandonné si le réseau relie déjà ses extrémités en moins de ce rapport. */
const SHORTCUT_KEEP_RATIO = 1.5;
/** Voisinage de recherche (32 directions). */
const NEIGHBORHOOD = 3;

const DIAG = 1.42;

// =====================================================================================
// sorties
// =====================================================================================

export interface RoadSegmentInfo {
  halfWidthM: number;
  /** Indice de la route du graphe dont le tronçon est issu. */
  route: number;
}

export interface PoiAccess {
  poiId: string;
  nodeId: string;
  /** Lacet (°) qui tourne l'avant de l'asset (−Z local) vers son accès. */
  yawDeg: number;
}

export interface RoadStageOptions {
  /** Rayon du voisinage de recherche (défaut 3 : 32 directions). */
  neighborhood?: number;
}

export interface RoadStageResult {
  network: RoadNetwork;
  /** Même ordre que `network.segments`. */
  segmentInfo: RoadSegmentInfo[];
  /** Capsules couvrant chaque chaussée (pour `OccupancyIndex.addMask("road", …)`). */
  masks: { segment: number; shape: Shape2D }[];
  poiAccess: PoiAccess[];
  exits: { compass: Compass; nodeId: string }[];
  /** État des relations `road` du blueprint : leurs extrémités sont-elles reliées ? */
  roadRelations: { index: number; from: string; to: string; connected: boolean }[];
  /** Couches de sol et carte de mélange (une couche de chaussée a pu être ajoutée). */
  layers: Terrain["layers"];
  splat: Uint8Array;
  /** Couche peinte sous les chaussées, ou −1. */
  roadLayer: number;
  /** Plus forte pente en long mesurée sur les tronçons (%). */
  maxGradePercent: number;
  stats: { plannedEdges: number; routedEdges: number; failedEdges: number; droppedRuns: number; junctions: number; bridges: number };
  warnings: SolverWarning[];
}

// =====================================================================================
// invariants
// =====================================================================================

function fmt1(v: number): string {
  return (Math.round(v * 10) / 10).toString().replace(".", ",");
}

/**
 * `roads_connected` : tous les lieux exigés figurent parmi les nœuds et le graphe des routes ne
 * forme qu'une composante connexe.
 */
export function checkRoadsConnected(network: RoadNetwork, requiredIds: readonly string[]): { passed: boolean; detail: string; components: number } {
  const index = new Map<string, number>();
  network.nodes.forEach((n, i) => index.set(n.id, i));
  const missing = requiredIds.filter((id) => !index.has(id));
  const parent = network.nodes.map((_n, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i] as number] as number;
      i = parent[i] as number;
    }
    return i;
  };
  let dangling = 0;
  for (const s of network.segments) {
    const a = index.get(s.from);
    const b = index.get(s.to);
    if (a === undefined || b === undefined) {
      dangling++;
      continue;
    }
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
  let components = 0;
  for (let i = 0; i < network.nodes.length; i++) if (find(i) === i) components++;
  const exits = network.nodes.filter((n) => n.kind === "map_edge").length;
  const passed = missing.length === 0 && dangling === 0 && components <= 1;
  const parts = [`${components} composante${components > 1 ? "s" : ""} connexe${components > 1 ? "s" : ""}`, `${exits} sortie${exits > 1 ? "s" : ""} de carte`];
  if (missing.length > 0) parts.push(`lieux absents : ${missing.join(", ")}`);
  if (dangling > 0) parts.push(`${dangling} tronçon(s) vers un nœud inconnu`);
  return { passed, detail: parts.join(", "), components };
}

/** Plus forte pente en long (%) d'un réseau, entre points consécutifs. */
export function maxRoadGradePercent(network: RoadNetwork): number {
  let worst = 0;
  for (const s of network.segments)
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1] as Vec3;
      const b = s.points[i] as Vec3;
      const dx = b[0] - a[0];
      const dz = b[2] - a[2];
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d < 1e-6) continue;
      const g = (Math.abs(b[1] - a[1]) / d) * 100;
      if (g > worst) worst = g;
    }
  return worst;
}

/** `road_grade` : aucune pente en long au-delà de la limite du blueprint (tolérance 10⁻⁶ %). */
export function checkRoadGrade(network: RoadNetwork, maxGradePercent: number): { passed: boolean; detail: string; maxGradePercent: number } {
  const worst = maxRoadGradePercent(network);
  return { passed: worst <= maxGradePercent + 1e-6, detail: `pente max ${fmt1(worst)} % (limite ${fmt1(maxGradePercent)} %)`, maxGradePercent: worst };
}

// =====================================================================================
// grille de tracé
// =====================================================================================

class PathGrid {
  readonly cols: number;
  readonly N: number;
  readonly factor: number;
  readonly spacing: number;
  readonly half: number;
  /** Hauteurs lissées aux sommets. */
  readonly h: Field2D;
  /** Cote utile (tablier sur l'eau). */
  readonly hEff: Float64Array;
  readonly water: Uint8Array;
  readonly gx: Float32Array;
  readonly gz: Float32Array;

  constructor(terrain: TerrainStageResult, hydro: HydrologyResult) {
    const full = hydro.heights;
    let f = 1;
    while ((full.cols - 1) / f > 256 && ((full.cols - 1) / f) % 2 === 0) f *= 2;
    this.factor = f;
    const n = (full.cols - 1) / f + 1;
    this.cols = n;
    this.N = n * n;
    this.half = terrain.sizeM / 2;
    const raw = new Field2D(n, n, full.placement());
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) raw.data[r * n + c] = full.get(c * f, r * f);
    this.h = raw.blur(1, 1);
    this.spacing = this.h.spacingX;
    const W = full.cols;
    const hf = f >> 1;
    this.water = new Uint8Array(this.N);
    const surface = new Float64Array(this.N).fill(-Infinity);
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) {
        let k = WATER_LAND;
        let s = -Infinity;
        for (let rr = r * f - hf; rr <= r * f + hf; rr++)
          for (let cc = c * f - hf; cc <= c * f + hf; cc++) {
            if (rr < 0 || cc < 0 || rr >= W || cc >= W) continue;
            const i = rr * W + cc;
            const m = hydro.waterMask[i] as number;
            if (m === WATER_LAND) continue;
            if (m === WATER_SEA || (m === WATER_LAKE && k !== WATER_SEA) || (m === WATER_RIVER && k === WATER_LAND)) k = m;
            const lvl = m === WATER_RIVER ? (hydro.routing[i] as number) : (hydro.waterLevel[i] as number);
            if (Number.isFinite(lvl) && lvl > s) s = lvl;
          }
        this.water[r * n + c] = k;
        surface[r * n + c] = s;
      }
    this.hEff = new Float64Array(this.N);
    for (let i = 0; i < this.N; i++) {
      const h = this.h.data[i] as number;
      const s = surface[i] as number;
      this.hEff[i] = this.water[i] !== WATER_LAND && Number.isFinite(s) ? Math.max(h, s + BRIDGE_CLEARANCE_M) : h;
    }
    this.gx = new Float32Array(this.N);
    this.gz = new Float32Array(this.N);
    const g: [number, number] = [0, 0];
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) {
        this.h.gradientAt(c, r, g);
        this.gx[r * n + c] = g[0];
        this.gz[r * n + c] = g[1];
      }
  }

  x(cell: number): number {
    return -this.half + (cell % this.cols) * this.spacing;
  }

  z(cell: number): number {
    return -this.half + Math.floor(cell / this.cols) * this.spacing;
  }

  /** Sommet le plus proche du point monde. */
  cellAt(x: number, z: number): number {
    const n = this.cols;
    const c = clamp(Math.round((x + this.half) / this.spacing), 0, n - 1);
    const r = clamp(Math.round((z + this.half) / this.spacing), 0, n - 1);
    return r * n + c;
  }

  dist(a: number, b: number): number {
    const n = this.cols;
    const dc = (a % n) - (b % n);
    const dr = Math.floor(a / n) - Math.floor(b / n);
    return Math.sqrt(dc * dc + dr * dr) * this.spacing;
  }

  /** Cote utile interpolée (bilinéaire) aux coordonnées de grille fractionnaires (fc, fr). */
  lineHeight(fc: number, fr: number): number {
    const n = this.cols;
    const c0 = Math.min(n - 2, Math.max(0, Math.floor(fc)));
    const r0 = Math.min(n - 2, Math.max(0, Math.floor(fr)));
    const tx = fc - c0;
    const tz = fr - r0;
    const i = r0 * n + c0;
    const h = this.hEff;
    return ((h[i] as number) * (1 - tx) + (h[i + 1] as number) * tx) * (1 - tz) + ((h[i + n] as number) * (1 - tx) + (h[i + n + 1] as number) * tx) * tz;
  }

  isOpenWater(cell: number): boolean {
    const w = this.water[cell] as number;
    return w === WATER_LAKE || w === WATER_SEA;
  }
}

// =====================================================================================
// graphe en construction
// =====================================================================================

type NodeKind = RoadNode["kind"];

interface GraphNode {
  id: string;
  kind: NodeKind;
  cell: number;
  degree: number;
}

interface GraphRoute {
  a: number;
  b: number;
  cells: number[];
  rank: number;
}

class RoadGraph {
  readonly grid: PathGrid;
  readonly nodes: GraphNode[] = [];
  readonly routes: GraphRoute[] = [];
  readonly nodeAtCell: Int32Array;
  /** Route qui passe par ce sommet intérieur (−1 sinon). */
  readonly routeAt: Int32Array;
  /** Sommets voisins par une route existante. */
  readonly adj: (number[] | undefined)[];
  /** Arête de route (clé min·N + max) -> route. */
  private readonly edgeRoute = new Map<number, number>();
  private readonly segA: number[] = [];
  private readonly segB: number[] = [];
  private readonly buckets: (number[] | undefined)[];
  private stamps: Uint32Array = new Uint32Array(256);
  private stamp = 0;
  readonly nearRoad: Uint8Array;
  private readonly usedIds: Set<string>;
  private junctionCount = 0;

  constructor(grid: PathGrid, reservedIds: Set<string>) {
    this.grid = grid;
    this.nodeAtCell = new Int32Array(grid.N).fill(-1);
    this.routeAt = new Int32Array(grid.N).fill(-1);
    this.adj = new Array<number[] | undefined>(grid.N);
    this.buckets = new Array<number[] | undefined>(grid.N);
    this.nearRoad = new Uint8Array(grid.N);
    this.usedIds = reservedIds;
  }

  get junctions(): number {
    return this.junctionCount;
  }

  /** Identifiant libre : `base` s'il est libre (sauf `numbered`), sinon `base-2`, `base-3`… */
  uniqueId(base: string, numbered = true): string {
    let k = 1;
    let id = numbered ? `${base}-${k}` : base;
    while (this.usedIds.has(id)) id = `${base}-${++k}`;
    this.usedIds.add(id);
    return id;
  }

  addNode(id: string, kind: NodeKind, cell: number): number {
    if (cell >= 0 && (this.nodeAtCell[cell] as number) >= 0) throw new Error(`addNode : sommet ${cell} déjà occupé`);
    const k = this.nodes.length;
    this.nodes.push({ id, kind, cell, degree: 0 });
    if (cell >= 0) this.nodeAtCell[cell] = k;
    this.usedIds.add(id);
    return k;
  }

  isRoadVertex(cell: number): boolean {
    return (this.routeAt[cell] as number) >= 0 || (this.nodeAtCell[cell] as number) >= 0;
  }

  inNetwork(cell: number): boolean {
    if ((this.routeAt[cell] as number) >= 0) return true;
    const k = this.nodeAtCell[cell] as number;
    return k >= 0 && (this.nodes[k] as GraphNode).degree > 0;
  }

  get hasRoutes(): boolean {
    return this.routes.length > 0;
  }

  private key(a: number, b: number): number {
    return a < b ? a * this.grid.N + b : b * this.grid.N + a;
  }

  isRoadEdge(a: number, b: number): boolean {
    const l = this.adj[a];
    return !!l && l.includes(b);
  }

  /** Le pas a -> b croise-t-il un tronçon existant ailleurs qu'en une extrémité commune ? */
  crosses(a: number, b: number): boolean {
    if (this.segA.length === 0) return false;
    const n = this.grid.cols;
    const ac = a % n;
    const ar = (a - ac) / n;
    const bc = b % n;
    const br = (b - bc) / n;
    this.stamp = (this.stamp + 1) >>> 0;
    if (this.stamp === 0) {
      this.stamps.fill(0);
      this.stamp = 1;
    }
    for (let r = Math.min(ar, br); r <= Math.max(ar, br); r++)
      for (let c = Math.min(ac, bc); c <= Math.max(ac, bc); c++) {
        const bucket = this.buckets[r * n + c];
        if (!bucket) continue;
        for (const s of bucket) {
          if (this.stamps[s] === this.stamp) continue;
          this.stamps[s] = this.stamp;
          const p = this.segA[s] as number;
          const q = this.segB[s] as number;
          const pc = p % n;
          const qc = q % n;
          if (latticeSegmentsCross(ac, ar, bc, br, pc, (p - pc) / n, qc, (q - qc) / n)) return true;
        }
      }
    return false;
  }

  private registerSegment(a: number, b: number): void {
    const n = this.grid.cols;
    const s = this.segA.length;
    this.segA.push(a);
    this.segB.push(b);
    if (s >= this.stamps.length) {
      const grown = new Uint32Array(this.stamps.length * 2);
      grown.set(this.stamps);
      this.stamps = grown;
    }
    const ac = a % n;
    const ar = (a - ac) / n;
    const bc = b % n;
    const br = (b - bc) / n;
    for (let r = Math.min(ar, br); r <= Math.max(ar, br); r++)
      for (let c = Math.min(ac, bc); c <= Math.max(ac, bc); c++) {
        const k = r * n + c;
        const bucket = this.buckets[k];
        if (bucket) bucket.push(s);
        else this.buckets[k] = [s];
      }
    // sommets qui longent le tronçon (≤ 1,5 pas)
    for (let r = Math.max(0, Math.min(ar, br) - 2); r <= Math.min(n - 1, Math.max(ar, br) + 2); r++)
      for (let c = Math.max(0, Math.min(ac, bc) - 2); c <= Math.min(n - 1, Math.max(ac, bc) + 2); c++) {
        const dx = bc - ac;
        const dz = br - ar;
        const len2 = dx * dx + dz * dz;
        const t = len2 > 0 ? clamp(((c - ac) * dx + (r - ar) * dz) / len2, 0, 1) : 0;
        const ex = c - (ac + t * dx);
        const ez = r - (ar + t * dz);
        if (ex * ex + ez * ez <= 2.25) this.nearRoad[r * n + c] = 1;
      }
  }

  private link(a: number, b: number, route: number): void {
    const la = this.adj[a];
    if (la) la.push(b);
    else this.adj[a] = [b];
    const lb = this.adj[b];
    if (lb) lb.push(a);
    else this.adj[b] = [a];
    this.edgeRoute.set(this.key(a, b), route);
    this.registerSegment(a, b);
  }

  /** Ajoute une route entre deux nœuds existants le long des sommets `cells`. */
  addRoute(a: number, b: number, cells: number[], rank: number): number {
    const id = this.routes.length;
    this.routes.push({ a, b, cells, rank });
    for (let i = 1; i < cells.length - 1; i++) this.routeAt[cells[i] as number] = id;
    for (let i = 1; i < cells.length; i++) this.link(cells[i - 1] as number, cells[i] as number, id);
    (this.nodes[a] as GraphNode).degree++;
    (this.nodes[b] as GraphNode).degree++;
    return id;
  }

  /** Nœud au sommet `cell` : existant, ou carrefour créé en coupant la route qui y passe. */
  nodeFor(cell: number): number {
    const existing = this.nodeAtCell[cell] as number;
    if (existing >= 0) return existing;
    const rid = this.routeAt[cell] as number;
    if (rid < 0) throw new Error(`nodeFor : le sommet ${cell} n'est ni un nœud ni sur une route`);
    const route = this.routes[rid] as GraphRoute;
    const k = route.cells.indexOf(cell);
    this.junctionCount++;
    const j = this.addNode(this.uniqueId("junction"), "junction", cell);
    const tail = route.cells.slice(k);
    const nid = this.routes.length;
    this.routes.push({ a: j, b: route.b, cells: tail, rank: route.rank });
    route.cells = route.cells.slice(0, k + 1);
    route.b = j;
    this.routeAt[cell] = -1;
    for (let i = 1; i < tail.length - 1; i++) this.routeAt[tail[i] as number] = nid;
    for (let i = 1; i < tail.length; i++) this.edgeRoute.set(this.key(tail[i - 1] as number, tail[i] as number), nid);
    (this.nodes[j] as GraphNode).degree += 2;
    return j;
  }

  upgradeEdge(a: number, b: number, rank: number): void {
    const rid = this.edgeRoute.get(this.key(a, b));
    if (rid === undefined) return;
    const r = this.routes[rid] as GraphRoute;
    if (rank > r.rank) r.rank = rank;
  }

  /** Distance (m) par le réseau entre deux sommets, bornée : Infinity au-delà de `bound`. */
  networkDistance(from: number, to: number, bound: number): number {
    if (from === to) return 0;
    const dist = new Map<number, number>();
    const heap = new MinHeap(64);
    dist.set(from, 0);
    heap.push(from, 0);
    while (heap.size > 0) {
      const d = heap.peekKey();
      const v = heap.pop();
      if (d > (dist.get(v) as number)) continue;
      if (v === to) return d;
      if (d > bound) return Infinity;
      for (const u of this.adj[v] ?? []) {
        const nd = d + this.grid.dist(v, u);
        const old = dist.get(u);
        if (old === undefined || nd < old) {
          dist.set(u, nd);
          heap.push(u, nd);
        }
      }
    }
    return Infinity;
  }
}

// =====================================================================================
// lieux et arêtes voulues
// =====================================================================================

interface Place {
  id: string;
  kind: NodeKind;
  site: PlacedSite | null;
  feature: ResolvedFeature | null;
  compass: Compass | null;
  importance: number;
  center: Vec2;
  node: number;
}

interface PlannedEdge {
  a: number;
  b: number;
  rank: number;
  explicit: boolean;
  estimate: number;
}

/** Classe d'une liaison entre deux lieux selon leur importance (POI : sentier). */
function classFor(a: Place, b: Place): number {
  const imp = (p: Place) => (p.kind === "settlement" ? p.importance : p.kind === "map_edge" ? 4 : -1);
  const m = Math.min(imp(a), imp(b));
  if (m < 0) return ROAD_CLASS_RANK.path;
  if (m >= 4) return Math.max(imp(a), imp(b)) >= 4 && a.kind === "settlement" && b.kind === "settlement" ? ROAD_CLASS_RANK.highway : ROAD_CLASS_RANK.road;
  if (m >= 2) return ROAD_CLASS_RANK.road;
  return ROAD_CLASS_RANK.track;
}

// =====================================================================================
// étape
// =====================================================================================

interface Piece {
  route: number;
  from: number;
  to: number;
  points: Vec3[];
  bridge: boolean;
  rank: number;
}

/**
 * Trace le réseau routier, terrasse le terrain (`hydro.heights`, en place) et peint la couche de
 * chemin. Lit `blueprint.roads`, `blueprint.relations` (type `road`) et `gameplay.traversal`.
 */
export function solveRoads(
  blueprint: MapBlueprint,
  catalog: CatalogSnapshot,
  terrain: TerrainStageResult,
  hydro: HydrologyResult,
  biomes: BiomeStageResult,
  sites: SitesResult,
  options: RoadStageOptions = {},
): RoadStageResult {
  const warnings: SolverWarning[] = [];
  const S = terrain.sizeM;
  const g = blueprint.roads.maxGradePercent / 100;
  const gSearch = g * SEARCH_GRADE_FACTOR;
  const gProfile = g * PROFILE_GRADE_FACTOR;
  const grid = new PathGrid(terrain, hydro);
  const n = grid.cols;
  const sp = grid.spacing;
  const moves = gridMoves(options.neighborhood ?? NEIGHBORHOOD);
  const traversal = blueprint.gameplay.traversal;
  const minRank = traversal === "mounted" || traversal === "vehicle" ? ROAD_CLASS_RANK.track : ROAD_CLASS_RANK.path;

  const reserved = new Set<string>();
  for (const s of blueprint.settlements) reserved.add(s.id);
  for (const p of blueprint.pois) reserved.add(p.id);
  for (const f of blueprint.terrain.features) reserved.add(f.id);
  const graph = new RoadGraph(grid, reserved);

  // ---- lieux
  const places: Place[] = [];
  for (const s of sites.sites)
    places.push({ id: s.id, kind: s.entity === "settlement" ? "settlement" : "poi", site: s, feature: null, compass: null, importance: s.importance, center: s.center, node: -1 });
  const placeIndex = new Map<string, number>();
  places.forEach((p, i) => placeIndex.set(p.id, i));
  const roadRels: { index: number; from: string; to: string; a: number; b: number; rank: number }[] = [];
  blueprint.relations.forEach((rel, index) => {
    if (rel.type !== "road") return;
    const ends: number[] = [];
    for (const id of [rel.from, rel.to]) {
      let k = placeIndex.get(id);
      if (k === undefined) {
        const f = sites.features.find((x) => x.id === id);
        if (f) {
          k = places.length;
          places.push({ id, kind: "junction", site: null, feature: f, compass: null, importance: -1, center: f.center, node: -1 });
          placeIndex.set(id, k);
        }
      }
      if (k === undefined) {
        warnings.push({ stage: "roads", code: "road-endpoint-missing", message: `relation ${index} : "${id}" n'est ni un lieu placé ni un relief` });
        return;
      }
      ends.push(k);
    }
    if (ends[0] === ends[1]) return;
    roadRels.push({ index, from: rel.from, to: rel.to, a: ends[0] as number, b: ends[1] as number, rank: Math.max(minRank, ROAD_CLASS_RANK[rel.roadClass]) });
  });

  // ---- zones interdites autour des emprises de POI : aucune chaussée, quelle que soit sa
  // classe, ne peut les toucher (demi-largeur maximale + marge du pas de grille, car un pas
  // n'est contrôlé qu'en ses sommets intermédiaires, à moins de 0,75 pas de sa ligne).
  const blocked = new Uint8Array(grid.N);
  const poiZones: { place: Place; radius: number }[] = [];
  for (const p of places) {
    if (p.kind !== "poi" || !p.site) continue;
    const radius = p.site.radiusM + ROAD_WIDTH_M.highway / 2 + 0.25 + 0.75 * sp;
    poiZones.push({ place: p, radius });
    const r = Math.ceil(radius / sp) + 1;
    const c0 = grid.cellAt(p.center[0], p.center[1]);
    const cc = c0 % n;
    const cr = (c0 - cc) / n;
    for (let rr = Math.max(0, cr - r); rr <= Math.min(n - 1, cr + r); rr++)
      for (let c = Math.max(0, cc - r); c <= Math.min(n - 1, cc + r); c++) {
        const dx = grid.x(rr * n + c) - p.center[0];
        const dz = grid.z(rr * n + c) - p.center[1];
        if (dx * dx + dz * dz < radius * radius) blocked[rr * n + c] = 1;
      }
  }
  const free = (cell: number) => !blocked[cell] && grid.water[cell] === WATER_LAND && (graph.nodeAtCell[cell] as number) < 0;

  /** Sommet libre le plus proche d'un point, dans un rayon donné. */
  const nearestFree = (x: number, z: number, maxR: number): number => {
    const c0 = grid.cellAt(x, z);
    const cc = c0 % n;
    const cr = (c0 - cc) / n;
    const R = Math.ceil(maxR / sp);
    let best = -1;
    let bestD = Infinity;
    for (let rr = Math.max(0, cr - R); rr <= Math.min(n - 1, cr + R); rr++)
      for (let c = Math.max(0, cc - R); c <= Math.min(n - 1, cc + R); c++) {
        const v = rr * n + c;
        if (!free(v)) continue;
        const dx = grid.x(v) - x;
        const dz = grid.z(v) - z;
        const d = dx * dx + dz * dz;
        if (d < bestD) {
          bestD = d;
          best = v;
        }
      }
    return best;
  };

  // ---- nœuds des settlements et des reliefs
  for (const p of places) {
    if (p.kind === "settlement") {
      const v = nearestFree(p.center[0], p.center[1], Math.max(2 * sp, (p.site as PlacedSite).radiusM));
      if (v < 0) {
        warnings.push({ stage: "roads", code: "node-unplaceable", message: `aucun sommet praticable près de "${p.id}"` });
        continue;
      }
      p.node = graph.addNode(p.id, "settlement", v);
    } else if (p.kind === "junction" && p.feature) {
      const f = p.feature;
      // accès au bord du relief : sommet libre le plus proche de son centre
      const v = nearestFree(f.center[0], f.center[1], S / 4);
      if (v < 0) {
        warnings.push({ stage: "roads", code: "node-unplaceable", message: `aucun accès praticable au relief "${p.id}"` });
        continue;
      }
      p.node = graph.addNode(p.id, "junction", v);
    }
  }

  // ---- accès des POIs : 16 caps, le plus favorable (vers les autres lieux, à plat)
  const poiAccessOut: PoiAccess[] = [];
  for (const z of poiZones) {
    const p = z.place;
    const site = p.site as PlacedSite;
    let toward: Vec2 = [-p.center[0], -p.center[1]];
    let bestD = Infinity;
    for (const q of places) {
      if (q === p || !q.site) continue;
      const dx = q.center[0] - p.center[0];
      const dz = q.center[1] - p.center[1];
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        toward = [dx, dz];
      }
    }
    const tl = Math.sqrt(toward[0] * toward[0] + toward[1] * toward[1]) || 1;
    let best = -1;
    let bestK = 0;
    let bestCost = Infinity;
    for (let k = 0; k < 16; k++) {
      const d = BEARING16[k] as Vec2;
      const want = z.radius + 0.75 * sp;
      const v = nearestFree(p.center[0] + d[0] * want, p.center[1] + d[1] * want, 1.5 * sp);
      if (v < 0) continue;
      const align = (d[0] * toward[0] + d[1] * toward[1]) / tl;
      const cost = (1 - align) + Math.abs((grid.h.data[v] as number) - site.elevationM) * 0.5 + grid.dist(v, grid.cellAt(p.center[0], p.center[1])) / (10 * sp);
      if (cost < bestCost) {
        bestCost = cost;
        best = v;
        bestK = k;
      }
    }
    if (best < 0) {
      warnings.push({ stage: "roads", code: "node-unplaceable", message: `aucun accès praticable au POI "${p.id}"` });
      continue;
    }
    p.node = graph.addNode(p.id, "poi", best);
    poiAccessOut.push({ poiId: p.id, nodeId: p.id, yawDeg: yawTowardBearing(bestK) });
  }

  // ---- sorties de carte
  const exitsOut: { compass: Compass; nodeId: string }[] = [];
  const seenCompass = new Set<Compass>();
  const nonExit = places.filter((p) => p.node >= 0);
  for (const c of blueprint.roads.externalConnections) {
    if (seenCompass.has(c)) continue;
    seenCompass.add(c);
    if (c === "center") {
      warnings.push({ stage: "roads", code: "exit-invalid", message: "une sortie de carte « center » n'a pas de sens : ignorée" });
      continue;
    }
    const [dx, dz] = compassDirection(c);
    const ideals: Vec2[] = [];
    if (dx !== 0 && dz !== 0) {
      ideals.push([Math.sign(dx) * 0.3 * S, Math.sign(dz) * 0.5 * S], [Math.sign(dx) * 0.5 * S, Math.sign(dz) * 0.3 * S]);
    } else ideals.push([dx * 0.5 * S, dz * 0.5 * S]);
    let best = -1;
    let bestCost = Infinity;
    for (let i = 0; i < n; i++) {
      for (const side of [0, 1, 2, 3]) {
        const v = side === 0 ? i : side === 1 ? (n - 1) * n + i : side === 2 ? i * n : i * n + n - 1;
        if (!free(v)) continue;
        const x = grid.x(v);
        const z = grid.z(v);
        // côté du bord compatible avec la direction
        if (side === 0 && dz >= 0) continue;
        if (side === 1 && dz <= 0) continue;
        if (side === 2 && dx >= 0) continue;
        if (side === 3 && dx <= 0) continue;
        let off = Infinity;
        for (const q of ideals) off = Math.min(off, Math.sqrt((x - q[0]) * (x - q[0]) + (z - q[1]) * (z - q[1])));
        if (off > 0.32 * S) continue;
        const gxv = grid.gx[v] as number;
        const gzv = grid.gz[v] as number;
        let near = 0;
        if (nonExit.length > 0) {
          near = Infinity;
          for (const q of nonExit) near = Math.min(near, Math.sqrt((x - q.center[0]) * (x - q.center[0]) + (z - q.center[1]) * (z - q.center[1])));
        }
        const cost = 4 * Math.sqrt(gxv * gxv + gzv * gzv) + off / S + (0.5 * near) / S;
        if (cost < bestCost) {
          bestCost = cost;
          best = v;
        }
      }
    }
    if (best < 0) {
      warnings.push({ stage: "roads", code: "exit-unavailable", message: `aucun point de terre praticable sur le bord ${c} : sortie ignorée` });
      continue;
    }
    const id = graph.uniqueId(`edge-${c}`.replace(/_/g, "-"), false);
    const node = graph.addNode(id, "map_edge", best);
    places.push({ id, kind: "map_edge", site: null, feature: null, compass: c, importance: 4, center: [grid.x(best), grid.z(best)], node });
    exitsOut.push({ compass: c, nodeId: id });
  }

  // ---- coût estimé entre deux sommets (ligne droite)
  const estimate = (a: number, b: number): number => {
    const ax = grid.x(a);
    const az = grid.z(a);
    const bx = grid.x(b);
    const bz = grid.z(b);
    const d = grid.dist(a, b);
    const steps = Math.max(1, Math.ceil(d / sp));
    let cost = 0;
    let prevH = grid.hEff[a] as number;
    let prevWater = false;
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const v = grid.cellAt(ax + (bx - ax) * t, az + (bz - az) * t);
      const hv = grid.hEff[v] as number;
      const l = d / steps;
      const gr = Math.min(3 * g, Math.abs(hv - prevH) / l);
      cost += l * (1 + K_GRADE * (gr / g) * (gr / g));
      const w = grid.water[v] as number;
      if (w !== WATER_LAND) {
        const open = w !== WATER_RIVER;
        cost += l * (open ? OPEN_WATER_COST_PER_M : BRIDGE_COST_PER_M) + (prevWater ? 0 : open ? OPEN_WATER_ENTRY_M : BRIDGE_ENTRY_M);
      }
      prevWater = w !== WATER_LAND;
      prevH = hv;
    }
    const dh = Math.abs((grid.hEff[b] as number) - (grid.hEff[a] as number));
    cost += 1.2 * Math.max(0, dh / gSearch - d);
    return cost;
  };

  // ---- arêtes voulues
  const planned: PlannedEdge[] = [];
  const linked = places.map((_p, i) => i);
  const find = (i: number): number => {
    while (linked[i] !== i) {
      linked[i] = linked[linked[i] as number] as number;
      i = linked[i] as number;
    }
    return i;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) linked[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  for (const r of roadRels) {
    const pa = places[r.a] as Place;
    const pb = places[r.b] as Place;
    if (pa.node < 0 || pb.node < 0) continue;
    planned.push({ a: r.a, b: r.b, rank: r.rank, explicit: true, estimate: estimate(pa.node, pb.node) });
    union(r.a, r.b);
  }
  const core = places.map((p, i) => ({ p, i })).filter(({ p }) => p.node >= 0 && p.kind !== "map_edge");
  const exits = places.map((p, i) => ({ p, i })).filter(({ p }) => p.node >= 0 && p.kind === "map_edge");
  const est = new Map<number, number>();
  const estOf = (i: number, j: number): number => {
    const key = i < j ? i * places.length + j : j * places.length + i;
    let v = est.get(key);
    if (v === undefined) {
      v = estimate((places[i] as Place).node, (places[j] as Place).node);
      est.set(key, v);
    }
    return v;
  };
  const pairs: { i: number; j: number; w: number }[] = [];
  for (let x = 0; x < core.length; x++)
    for (let y = x + 1; y < core.length; y++) {
      const i = (core[x] as { i: number }).i;
      const j = (core[y] as { i: number }).i;
      pairs.push({ i, j, w: estOf(i, j) });
    }
  pairs.sort((a, b) => a.w - b.w || a.i - b.i || a.j - b.j);
  for (const e of pairs) {
    if (find(e.i) === find(e.j)) continue;
    union(e.i, e.j);
    const pa = places[e.i] as Place;
    const pb = places[e.j] as Place;
    planned.push({ a: e.i, b: e.j, rank: Math.max(minRank, classFor(pa, pb)), explicit: false, estimate: e.w });
  }
  // sorties : vers le lieu le plus proche (ou entre elles s'il n'y a aucun lieu)
  const maxImportance = core.reduce((m, { p }) => (p.kind === "settlement" ? Math.max(m, p.importance) : m), -1);
  const exitRank = Math.max(minRank, maxImportance >= 4 ? ROAD_CLASS_RANK.highway : maxImportance >= 2 ? ROAD_CLASS_RANK.road : ROAD_CLASS_RANK.track);
  if (core.length > 0) {
    const towns = core.filter(({ p }) => p.kind === "settlement");
    const targets = towns.length > 0 ? towns : core;
    for (const { i } of exits) {
      let best = -1;
      let bestW = Infinity;
      for (const { i: j } of targets) {
        const w = estOf(i, j);
        if (w < bestW) {
          bestW = w;
          best = j;
        }
      }
      planned.push({ a: i, b: best, rank: exitRank, explicit: false, estimate: bestW });
    }
  } else {
    for (let x = 1; x < exits.length; x++) {
      const i = (exits[0] as { i: number }).i;
      const j = (exits[x] as { i: number }).i;
      planned.push({ a: i, b: j, rank: exitRank, explicit: false, estimate: estOf(i, j) });
    }
  }
  // bouclages : là où le détour par le graphe voulu est trop long
  if (core.length >= 4) {
    const m = core.length;
    const idx = core.map(({ i }) => i);
    const D = new Float64Array(m * m).fill(Infinity);
    for (let x = 0; x < m; x++) D[x * m + x] = 0;
    const local = (i: number) => idx.indexOf(i);
    const addEdge = (i: number, j: number, w: number) => {
      const x = local(i);
      const y = local(j);
      if (x < 0 || y < 0) return;
      if (w < (D[x * m + y] as number)) {
        D[x * m + y] = w;
        D[y * m + x] = w;
      }
    };
    for (const e of planned) addEdge(e.a, e.b, e.estimate);
    const closure = () => {
      for (let k = 0; k < m; k++)
        for (let x = 0; x < m; x++)
          for (let y = 0; y < m; y++) {
            const v = (D[x * m + k] as number) + (D[k * m + y] as number);
            if (v < (D[x * m + y] as number)) D[x * m + y] = v;
          }
    };
    closure();
    const maxLoops = Math.floor(m / 3);
    for (let added = 0; added < maxLoops; added++) {
      let best: { i: number; j: number; ratio: number; w: number } | null = null;
      for (const e of pairs) {
        const x = local(e.i);
        const y = local(e.j);
        const pa = places[e.i] as Place;
        const pb = places[e.j] as Place;
        const dx = pa.center[0] - pb.center[0];
        const dz = pa.center[1] - pb.center[1];
        if (dx * dx + dz * dz > 0.45 * S * (0.45 * S)) continue;
        const ratio = (D[x * m + y] as number) / e.w;
        if (ratio >= LOOP_DETOUR_RATIO && (!best || ratio > best.ratio)) best = { i: e.i, j: e.j, ratio, w: e.w };
      }
      if (!best) break;
      planned.push({ a: best.i, b: best.j, rank: Math.max(minRank, classFor(places[best.i] as Place, places[best.j] as Place)), explicit: false, estimate: best.w });
      addEdge(best.i, best.j, best.w);
      closure();
    }
  }

  // ---- tracé de chaque arête
  planned.sort((a, b) => b.rank - a.rank || Number(b.explicit) - Number(a.explicit) || a.estimate - b.estimate || a.a - b.a || a.b - b.b);
  const stats = { plannedEdges: planned.length, routedEdges: 0, failedEdges: 0, droppedRuns: 0, junctions: 0, bridges: 0 };

  // Paliers de recherche : 0 = pente dure à 90 % de la limite ; 1 = pente dure à 97 % ;
  // 2 = idem, sauf sur les rampes d'accès (≤ APPROACH_M des extrémités) où la pente est
  // souple ; 3 = pente souple partout ; 4 = idem, lacs et mer franchissables. Une pente
  // souple est rattrapée par le profil en long (déblais et remblais).
  const MODES = 5;
  const search = (start: number, goal: number, mode: number) => {
    const gHard = mode === 0 ? gSearch : g * TIGHT_GRADE_FACTOR;
    const openWaterOk = mode === 4;
    const gc = goal % n;
    const gr = (goal - gc) / n;
    const sc = start % n;
    const sr = (start - sc) / n;
    const ramp = (APPROACH_M / sp) * (APPROACH_M / sp);
    const hardAt = (c: number, r: number): boolean => {
      if (mode <= 1) return true;
      if (mode >= 3) return false;
      return (c - sc) * (c - sc) + (r - sr) * (r - sr) > ramp && (c - gc) * (c - gc) + (r - gr) * (r - gr) > ramp;
    };
    const hScale = graph.hasRoutes ? REUSE_FACTOR * sp : sp;
    return aStar({
      size: grid.N,
      start,
      goal,
      heuristic: (v) => {
        const dc = (v % n) - gc;
        const dr = Math.floor(v / n) - gr;
        return Math.sqrt(dc * dc + dr * dr) * hScale;
      },
      neighbors: (v, emit) => {
        const vc = v % n;
        const vr = (v - vc) / n;
        const hv = grid.hEff[v] as number;
        const vWater = grid.water[v] !== WATER_LAND;
        const vHard = hardAt(vc, vr);
        for (const m of moves as GridMove[]) {
          const wc = vc + m.dc;
          const wr = vr + m.dr;
          if (wc < 0 || wr < 0 || wc >= n || wr >= n) continue;
          const hard = vHard && hardAt(wc, wr);
          const w = wr * n + wc;
          if (blocked[w] || (!openWaterOk && grid.isOpenWater(w))) continue;
          const len = m.length * sp;
          const hw = grid.hEff[w] as number;
          if (hard && Math.abs(hw - hv) > gHard * len + 1e-9) continue;
          let ok = true;
          let wet = grid.water[w] !== WATER_LAND ? 1 : 0;
          let open = grid.isOpenWater(w) ? 1 : 0;
          const inter = m.inter;
          for (let k = 0; k < inter.length; k += 2) {
            const u = (vr + (inter[k + 1] as number)) * n + vc + (inter[k] as number);
            if (blocked[u] || (!openWaterOk && grid.isOpenWater(u))) {
              ok = false;
              break;
            }
            if (hard) {
              // cote SUR la ligne du pas (et non au sommet voisin, décalé d'un demi-pas : sur un
              // versant raide, ce décalage confondrait le dévers avec la pente en long)
              const t = m.interT[k >> 1] as number;
              const hu = grid.lineHeight(vc + t * m.dc, vr + t * m.dr);
              if (Math.abs(hu - hv) > gHard * t * len + 1e-9 || Math.abs(hw - hu) > gHard * (1 - t) * len + 1e-9) {
                ok = false;
                break;
              }
            }
            if (grid.water[u] !== WATER_LAND) wet++;
            if (grid.isOpenWater(u)) open++;
          }
          if (!ok || graph.crosses(v, w)) continue;
          const samples = 1 + (inter.length >> 1);
          const grade = Math.abs(hw - hv) / len;
          let cost = len * (1 + K_GRADE * (grade / g) * (grade / g));
          if (!hard && grade > gSearch) {
            const over = (grade - gSearch) / gSearch;
            cost += len * 60 * over * over;
          }
          const side = Math.abs(-((grid.gx[v] as number) + (grid.gx[w] as number)) * m.dr + ((grid.gz[v] as number) + (grid.gz[w] as number)) * m.dc) / (2 * m.length);
          cost *= 1 + K_SIDE * side * side;
          if (graph.nearRoad[w] && !graph.isRoadVertex(w)) cost *= NEAR_ROAD_FACTOR;
          if (wet > 0) {
            const wetLen = (len * wet) / samples;
            if (open > 0) cost += wetLen * OPEN_WATER_COST_PER_M + (vWater ? 0 : OPEN_WATER_ENTRY_M);
            else cost += wetLen * BRIDGE_COST_PER_M + (vWater ? 0 : BRIDGE_ENTRY_M);
          }
          emit(w, cost);
        }
        const roads = graph.adj[v];
        if (roads) for (const u of roads) emit(u, grid.dist(v, u) * REUSE_FACTOR);
      },
    });
  };

  const integrate = (path: number[], rank: number, explicit: boolean) => {
    const m = path.length - 1;
    const breaks: number[] = [0];
    for (let i = 1; i < m; i++) if (graph.isRoadVertex(path[i] as number)) breaks.push(i);
    breaks.push(m);
    for (let k = 0; k + 1 < breaks.length; k++) {
      const s = breaks[k] as number;
      const e = breaks[k + 1] as number;
      const cs = path[s] as number;
      const ce = path[e] as number;
      if (e - s === 1 && graph.isRoadEdge(cs, ce)) {
        graph.upgradeEdge(cs, ce, rank);
        continue;
      }
      const cells = path.slice(s, e + 1);
      if (!explicit && graph.inNetwork(cs) && graph.inNetwork(ce)) {
        let runLen = 0;
        for (let i = 1; i < cells.length; i++) runLen += grid.dist(cells[i - 1] as number, cells[i] as number);
        if (graph.networkDistance(cs, ce, SHORTCUT_KEEP_RATIO * runLen) <= SHORTCUT_KEEP_RATIO * runLen) {
          stats.droppedRuns++;
          continue;
        }
      }
      const na = graph.nodeFor(cs);
      const nb = graph.nodeFor(ce);
      graph.addRoute(na, nb, cells, rank);
    }
  };

  for (const e of planned) {
    const pa = places[e.a] as Place;
    const pb = places[e.b] as Place;
    let path: number[] | null = null;
    for (let mode = 0; mode < MODES && !path; mode++) {
      const res = search((graph.nodes[pa.node] as GraphNode).cell, (graph.nodes[pb.node] as GraphNode).cell, mode);
      if (res) {
        path = res.path;
        if (mode === 2)
          warnings.push({ stage: "roads", code: "approach-earthwork", message: `"${pa.id}" – "${pb.id}" : abords trop raides ; rampe d'accès terrassée à ${fmt1(blueprint.roads.maxGradePercent)} %` });
        if (mode >= 3)
          warnings.push({ stage: "roads", code: "grade-earthwork", message: `"${pa.id}" – "${pb.id}" : relief trop raide pour la grille à ${fmt1(blueprint.roads.maxGradePercent)} % ; la pente est tenue par terrassement` });
        if (mode === 4) warnings.push({ stage: "roads", code: "open-water-crossing", message: `"${pa.id}" – "${pb.id}" : franchissement de lac ou de mer nécessaire` });
      }
    }
    if (!path) {
      stats.failedEdges++;
      warnings.push({ stage: "roads", code: "road-unroutable", message: `aucun tracé possible entre "${pa.id}" et "${pb.id}"` });
      continue;
    }
    stats.routedEdges++;
    integrate(path, e.rank, e.explicit);
  }
  stats.junctions = graph.junctions;

  // ---- géométrie : lissage, profil, ponts
  const full = hydro.heights;
  const W = full.cols;
  const step = clamp(sp / 2, 1, 4);
  const smoothR = Math.max(1, Math.round(6 / step));
  const rivers = hydro.water.rivers.map((r) => ({ half: r.widthM / 2, pts: r.points.map((q): Vec2 => [q[0], q[2]]) }));
  // Cote d'un nœud : cote utile du sommet (celle du tablier si un carrefour tombe sur l'eau).
  const nodeY = (k: number): number => grid.hEff[(graph.nodes[k] as GraphNode).cell] as number;
  const waterSurfaceAt = (x: number, z: number): number => {
    const gx = clamp(full.gridX(x), 0, W - 1);
    const gz = clamp(full.gridZ(z), 0, W - 1);
    const c0 = Math.min(W - 2, Math.floor(gx));
    const r0 = Math.min(W - 2, Math.floor(gz));
    let s = -Infinity;
    for (const [c, r] of [
      [c0, r0],
      [c0 + 1, r0],
      [c0, r0 + 1],
      [c0 + 1, r0 + 1],
    ] as const) {
      const i = r * W + c;
      const m = hydro.waterMask[i] as number;
      if (m === WATER_LAND) continue;
      const lvl = m === WATER_RIVER ? (hydro.routing[i] as number) : (hydro.waterLevel[i] as number);
      if (Number.isFinite(lvl) && lvl > s) s = lvl;
    }
    return s;
  };
  // Indicatrice d'eau interpolée : > ½ au-dessus d'une rivière franchie, ≤ ½ le long d'une rive.
  const wetField = new Field2D(W, W, full.placement());
  for (let i = 0; i < W * W; i++) wetField.data[i] = hydro.waterMask[i] !== WATER_LAND ? 1 : 0;
  const isWet = (x: number, z: number): boolean => {
    if (wetField.sample(x, z) > 0.5) return true;
    for (const rv of rivers) {
      for (let i = 1; i < rv.pts.length; i++) {
        const a = rv.pts[i - 1] as Vec2;
        const b = rv.pts[i] as Vec2;
        if (x < Math.min(a[0], b[0]) - rv.half || x > Math.max(a[0], b[0]) + rv.half) continue;
        if (z < Math.min(a[1], b[1]) - rv.half || z > Math.max(a[1], b[1]) + rv.half) continue;
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const len2 = dx * dx + dz * dz;
        const t = len2 > 0 ? clamp(((x - a[0]) * dx + (z - a[1]) * dz) / len2, 0, 1) : 0;
        const ex = x - (a[0] + t * dx);
        const ez = z - (a[1] + t * dz);
        if (ex * ex + ez * ez <= rv.half * rv.half) return true;
      }
    }
    return false;
  };

  const pieces: Piece[] = [];
  const bridgeNodes: RoadNode[] = [];
  graph.routes.forEach((route, ri) => {
    const A = nodeY(route.a);
    const B = nodeY(route.b);
    const raw: Vec2[] = route.cells.map((c) => [grid.x(c), grid.z(c)]);
    // Abscisse = cordes cumulées entre points consécutifs : c'est sur elles que `road_grade`
    // mesure la pente (une épingle de lacet a une corde plus courte que son arc).
    let pts: Vec2[] = [];
    let chord = new Float64Array(0);
    for (const level of [2, 1, 0]) {
      pts = resamplePolyline(chaikin(raw, level), step).points;
      chord = new Float64Array(pts.length);
      for (let i = 1; i < pts.length; i++) {
        const dx = (pts[i] as Vec2)[0] - (pts[i - 1] as Vec2)[0];
        const dz = (pts[i] as Vec2)[1] - (pts[i - 1] as Vec2)[1];
        chord[i] = (chord[i - 1] as number) + Math.sqrt(dx * dx + dz * dz);
      }
      if (Math.abs(B - A) <= gProfile * (chord[pts.length - 1] as number) * 0.999) break;
    }
    const line = { s: chord };
    const cnt = pts.length;
    const target = movingAverage(
      pts.map((p) => full.sample(p[0], p[1])),
      smoothR,
    );
    const wet = pts.map((p, i) => i > 0 && i < cnt - 1 && isWet(p[0], p[1]));
    // portées de pont : séquences mouillées fusionnées (écart ≤ 2 points), culées comprises
    const spans: [number, number][] = [];
    for (let i = 0; i < cnt; i++) {
      if (!wet[i]) continue;
      let j = i;
      while (j + 1 < cnt && wet[j + 1]) j++;
      const last = spans[spans.length - 1];
      if (last && i - 1 - last[1] <= 3) last[1] = Math.min(cnt - 1, j + 1);
      else spans.push([Math.max(0, i - 1), Math.min(cnt - 1, j + 1)]);
      i = j;
    }
    const lower = new Float64Array(cnt).fill(-Infinity);
    const fit = (clearance: number | null) => {
      if (clearance === null) return fitGradeProfile(line.s, target, gProfile, A, B, null);
      lower.fill(-Infinity);
      for (const [s0, s1] of spans)
        for (let i = s0; i <= s1; i++) {
          if (!wet[i]) continue;
          const p = pts[i] as Vec2;
          const surf = waterSurfaceAt(p[0], p[1]);
          if (Number.isFinite(surf)) lower[i] = surf + clearance;
        }
      return fitGradeProfile(line.s, target, gProfile, A, B, lower);
    };
    let y = spans.length > 0 ? (fit(BRIDGE_CLEARANCE_M) ?? fit(0.5)) : null;
    if (spans.length > 0 && !y) warnings.push({ stage: "roads", code: "bridge-low", message: `un pont de la route ${ri} n'a pas de tirant d'air suffisant` });
    y ??= fit(null);
    if (!y) {
      warnings.push({ stage: "roads", code: "road-too-steep", message: `la route ${ri} dépasse la pente limite (${fmt1(blueprint.roads.maxGradePercent)} %)` });
      y = new Float64Array(cnt);
      const L = line.s[cnt - 1] as number;
      for (let i = 0; i < cnt; i++) y[i] = A + ((B - A) * (line.s[i] as number)) / (L || 1);
    }
    const yy = y;
    const P = (i: number): Vec3 => [(pts[i] as Vec2)[0], yy[i] as number, (pts[i] as Vec2)[1]];
    // découpe terre / pont
    let fromNode = route.a;
    let cursor = 0;
    const cut = (to: number, toNode: number, bridge: boolean) => {
      if (to <= cursor) return;
      const points: Vec3[] = [];
      for (let i = cursor; i <= to; i++) points.push(P(i));
      pieces.push({ route: ri, from: fromNode, to: toNode, points, bridge, rank: route.rank });
      cursor = to;
      fromNode = toNode;
    };
    const bridgeHead = (i: number): number => {
      const id = graph.uniqueId("bridgehead");
      const k = graph.addNode(id, "junction", -1);
      bridgeNodes.push({ id, kind: "junction", position: P(i) });
      return k;
    };
    for (const [s0, s1] of spans) {
      stats.bridges++;
      if (s0 > cursor) cut(s0, bridgeHead(s0), false);
      const end = s1 >= cnt - 1 ? route.b : bridgeHead(s1);
      cut(s1 >= cnt - 1 ? cnt - 1 : s1, end, true);
    }
    cut(cnt - 1, route.b, false);
  });

  // ---- nœuds et tronçons du contrat
  const nodePos = new Map<number, Vec3>();
  graph.nodes.forEach((nd, k) => {
    if (nd.cell >= 0) nodePos.set(k, [grid.x(nd.cell), nodeY(k), grid.z(nd.cell)]);
  });
  let bridgeCursor = 0;
  const nodesOut: RoadNode[] = graph.nodes.map((nd, k) => {
    if (nd.cell >= 0) return { id: nd.id, kind: nd.kind, position: nodePos.get(k) as Vec3 };
    return bridgeNodes[bridgeCursor++] as RoadNode;
  });
  const material = roadMaterial(blueprint, catalog, biomes, warnings);
  const segments: RoadSegment[] = [];
  const segmentInfo: RoadSegmentInfo[] = [];
  const counters: Record<RoadClass, number> = { highway: 0, road: 0, track: 0, path: 0 };
  const segIds = new Set<string>(nodesOut.map((x) => x.id));
  for (const pc of pieces) {
    const cls = RANK_CLASS[pc.rank] as RoadClass;
    let id: string;
    do id = `${pc.bridge ? "bridge" : cls}-${++counters[cls]}`;
    while (segIds.has(id));
    segIds.add(id);
    segments.push({
      id,
      from: (graph.nodes[pc.from] as GraphNode).id,
      to: (graph.nodes[pc.to] as GraphNode).id,
      roadClass: cls,
      widthM: ROAD_WIDTH_M[cls],
      points: pc.points,
      materialId: material.id,
      isBridge: pc.bridge,
    });
    segmentInfo.push({ halfWidthM: ROAD_WIDTH_M[cls] / 2, route: pc.route });
  }
  const network: RoadNetwork = { nodes: nodesOut, segments };

  // ---- terrassement
  const protectedDiscs = poiZones.map((z) => ({ c: z.place.center, r: (z.place.site as PlacedSite).radiusM + 1 }));
  terrace(full, hydro.waterMask, segments, segmentInfo, protectedDiscs, terrain.elevationRangeM);

  // ---- sols : couche de chaussée
  const painted = paintRoads(biomes, S, segments, segmentInfo, material, warnings);

  // ---- masques d'occupation
  const masks: { segment: number; shape: Shape2D }[] = [];
  segments.forEach((s, k) => {
    const hw = (segmentInfo[k] as RoadSegmentInfo).halfWidthM;
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1] as Vec3;
      const b = s.points[i] as Vec3;
      masks.push({ segment: k, shape: capsule(a[0], a[2], b[0], b[2], hw) });
    }
  });

  // ---- relations `road`
  const parent = network.nodes.map((_x, i) => i);
  const nodeIdx = new Map<string, number>();
  network.nodes.forEach((x, i) => nodeIdx.set(x.id, i));
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i] as number] as number;
    return i;
  };
  for (const s of segments) {
    const a = root(nodeIdx.get(s.from) as number);
    const b = root(nodeIdx.get(s.to) as number);
    if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
  }
  const roadRelations = roadRels.map((r) => {
    const a = nodeIdx.get(r.from);
    const b = nodeIdx.get(r.to);
    return { index: r.index, from: r.from, to: r.to, connected: a !== undefined && b !== undefined && root(a) === root(b) };
  });
  for (const r of roadRelations)
    if (!r.connected) warnings.push({ stage: "roads", code: "road-relation-unsatisfied", message: `relation ${r.index} : "${r.from}" et "${r.to}" ne sont pas reliés` });

  return {
    network,
    segmentInfo,
    masks,
    poiAccess: poiAccessOut,
    exits: exitsOut,
    roadRelations,
    layers: painted.layers,
    splat: painted.splat,
    roadLayer: painted.layer,
    maxGradePercent: maxRoadGradePercent(network),
    stats,
    warnings,
  };
}

// =====================================================================================
// matériau, terrassement, peinture
// =====================================================================================

function roadMaterial(blueprint: MapBlueprint, catalog: CatalogSnapshot, biomes: BiomeStageResult, warnings: SolverWarning[]): { id: string; tilingM: number } {
  const byId = (id: string) => catalog.materials.find((m) => m.id === id);
  const wanted = blueprint.roads.surfaceMaterialId;
  if (wanted) {
    const m = byId(wanted);
    if (m) return { id: m.id, tilingM: m.tilingM };
    warnings.push({ stage: "roads", code: "unknown-material", message: `matériau de chaussée absent du catalogue : "${wanted}"` });
  }
  for (const b of biomes.biomes)
    if (b.pathLayer >= 0) {
      const l = biomes.layers[b.pathLayer] as Terrain["layers"][number];
      return { id: l.materialId, tilingM: l.tilingM };
    }
  const dirt = catalog.materials.find((m) => /dirt|gravel|road|path/.test(m.pbrClass));
  if (dirt) return { id: dirt.id, tilingM: dirt.tilingM };
  const l = biomes.layers[0] as Terrain["layers"][number];
  return { id: l.materialId, tilingM: l.tilingM };
}

/**
 * Terrassement : chaque sommet de terre ferme proche d'un tronçon (hors ponts) prend la cote du
 * profil au point le plus proche — pleinement jusqu'à demi-largeur + 1,42 pas (les quatre
 * sommets de toute maille touchée par la chaussée), puis par un talus dont la largeur vaut
 * 1,5 fois la hauteur de déblai ou de remblai (bornée). Le tronçon le plus proche l'emporte.
 */
function terrace(
  heights: Field2D,
  waterMask: Uint8Array,
  segments: readonly RoadSegment[],
  info: readonly RoadSegmentInfo[],
  protectedDiscs: readonly { c: Vec2; r: number }[],
  range: [number, number],
): void {
  const N = heights.cols * heights.rows;
  const spT = heights.spacingX;
  const fallMax = 4 * spT + 8;
  const bestE = new Float64Array(N).fill(Infinity);
  const bestY = new Float64Array(N);
  const touched: number[] = [];
  segments.forEach((s, k) => {
    if (s.isBridge) return;
    const hw = (info[k] as RoadSegmentInfo).halfWidthM;
    const rFull = hw + DIAG * spT;
    const reach = rFull + fallMax;
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1] as Vec3;
      const b = s.points[i] as Vec3;
      const c0 = Math.max(0, Math.floor(heights.gridX(Math.min(a[0], b[0]) - reach)));
      const c1 = Math.min(heights.cols - 1, Math.ceil(heights.gridX(Math.max(a[0], b[0]) + reach)));
      const r0 = Math.max(0, Math.floor(heights.gridZ(Math.min(a[2], b[2]) - reach)));
      const r1 = Math.min(heights.rows - 1, Math.ceil(heights.gridZ(Math.max(a[2], b[2]) + reach)));
      const dx = b[0] - a[0];
      const dz = b[2] - a[2];
      const len2 = dx * dx + dz * dz;
      for (let r = r0; r <= r1; r++) {
        const z = heights.worldZ(r);
        for (let c = c0; c <= c1; c++) {
          const x = heights.worldX(c);
          const t = len2 > 0 ? clamp(((x - a[0]) * dx + (z - a[2]) * dz) / len2, 0, 1) : 0;
          const ex = x - (a[0] + t * dx);
          const ez = z - (a[2] + t * dz);
          const e = Math.sqrt(ex * ex + ez * ez) - rFull;
          if (e >= fallMax) continue;
          const v = r * heights.cols + c;
          if (e < (bestE[v] as number)) {
            if ((bestE[v] as number) === Infinity) touched.push(v);
            bestE[v] = e;
            bestY[v] = a[1] + (b[1] - a[1]) * t;
          }
        }
      }
    }
  });
  touched.sort((p, q) => p - q);
  for (const v of touched) {
    if (waterMask[v] !== WATER_LAND) continue;
    const c = v % heights.cols;
    const r = (v - c) / heights.cols;
    const x = heights.worldX(c);
    const z = heights.worldZ(r);
    let shielded = false;
    for (const d of protectedDiscs) {
      const dx = x - d.c[0];
      const dz = z - d.c[1];
      if (dx * dx + dz * dz < d.r * d.r) shielded = true;
    }
    if (shielded) continue;
    const h = heights.data[v] as number;
    const delta = (bestY[v] as number) - h;
    const e = bestE[v] as number;
    const fall = clamp(1.5 * Math.abs(delta), 1.5 * spT, fallMax);
    const w = e <= 0 ? 1 : 1 - smoothstep(0, fall, e);
    heights.data[v] = clamp(h + delta * w, range[0], range[1]);
  }
}

/** Peint la couche de chaussée (couverture 1D exacte du texel par la bande de chaussée). */
function paintRoads(
  biomes: BiomeStageResult,
  sizeM: number,
  segments: readonly RoadSegment[],
  info: readonly RoadSegmentInfo[],
  material: { id: string; tilingM: number },
  warnings: SolverWarning[],
): { layers: Terrain["layers"]; splat: Uint8Array; layer: number } {
  let layers = biomes.layers.map((l) => ({ ...l }));
  let splat = biomes.splat;
  const n = biomes.splatResolution;
  let layer = layers.findIndex((l) => l.materialId === material.id);
  if (layer < 0) {
    if (layers.length < 8) {
      const L = layers.length;
      const grown = new Uint8Array(n * n * (L + 1));
      for (let t = 0; t < n * n; t++) for (let k = 0; k < L; k++) grown[t * (L + 1) + k] = splat[t * L + k] as number;
      layers = [...layers, { materialId: material.id, tilingM: material.tilingM }];
      splat = grown;
      layer = L;
    } else {
      layer = biomes.biomes.find((b) => b.pathLayer >= 0)?.pathLayer ?? -1;
      splat = splat.slice();
      warnings.push({ stage: "roads", code: "road-layer-substituted", message: `plus de place pour la couche « ${material.id} » : ${layer >= 0 ? "couche de chemin d'un biome utilisée" : "chaussées non peintes"}` });
    }
  } else splat = splat.slice();
  if (segments.length === 0 || layer < 0) return { layers, splat, layer };
  const L = layers.length;
  const ts = sizeM / n;
  const e = ts / 2;
  const half = sizeM / 2;
  const cover = new Float32Array(n * n);
  segments.forEach((s, k) => {
    if (s.isBridge) return;
    const hw = (info[k] as RoadSegmentInfo).halfWidthM;
    const reach = hw + e;
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1] as Vec3;
      const b = s.points[i] as Vec3;
      const c0 = clamp(Math.floor((Math.min(a[0], b[0]) - reach + half) / ts), 0, n - 1);
      const c1 = clamp(Math.floor((Math.max(a[0], b[0]) + reach + half) / ts), 0, n - 1);
      const r0 = clamp(Math.floor((Math.min(a[2], b[2]) - reach + half) / ts), 0, n - 1);
      const r1 = clamp(Math.floor((Math.max(a[2], b[2]) + reach + half) / ts), 0, n - 1);
      const dx = b[0] - a[0];
      const dz = b[2] - a[2];
      const len2 = dx * dx + dz * dz;
      for (let r = r0; r <= r1; r++) {
        const z = -half + (r + 0.5) * ts;
        for (let c = c0; c <= c1; c++) {
          const x = -half + (c + 0.5) * ts;
          const t = len2 > 0 ? clamp(((x - a[0]) * dx + (z - a[2]) * dz) / len2, 0, 1) : 0;
          const ex = x - (a[0] + t * dx);
          const ez = z - (a[2] + t * dz);
          const d = Math.sqrt(ex * ex + ez * ez);
          const cov = Math.max(0, Math.min(d + hw, e) - Math.max(d - hw, -e)) / (2 * e);
          const ti = r * n + c;
          if (cov > (cover[ti] as number)) cover[ti] = cov;
        }
      }
    }
  });
  const work = new Float64Array(L);
  for (let t = 0; t < n * n; t++) {
    const c = cover[t] as number;
    if (c <= 0) continue;
    for (let k = 0; k < L; k++) work[k] = (splat[t * L + k] as number) * (1 - c);
    work[layer] = (work[layer] as number) + 255 * c;
    quantizeTo255(work, splat, t * L);
  }
  return { layers, splat, layer };
}
