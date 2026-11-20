/**
 * Étape 9 — VALIDATION : preuve des invariants de `SolveReport.invariants` — ARCHITECTURE.md §3.3.
 *
 *   no_overlap          aucune paire d'emprises ne se chevauche (contrôle exhaustif sur une grille
 *                       propre, indépendant de l'index d'occupation qui a servi à poser), et
 *                       aucune emprise posée hors POI ne touche une chaussée ou l'eau ;
 *   instances_on_ground chaque instance posée à son pivot est sur le terrain FINAL
 *                       (y = sol(x, z) − enfoncement, au flottant 32 bits près) ; chaque bâtiment
 *                       repose sur une plateforme qui ne laisse jamais flotter son plancher ;
 *   roads_connected     tous les lieux sont des nœuds du réseau et le réseau est connexe ;
 *   road_grade          aucune pente en long au-delà de `roads.maxGradePercent` ;
 *   spawn_reachable     remplissage par diffusion sur la carte de franchissabilité (pente
 *                       selon `gameplay.traversal`, eau, bâtiments ; les chaussées et les ponts
 *                       sont toujours franchissables) depuis le point d'apparition : tous les
 *                       lieux et objectifs sont atteints ;
 *   budget              instances ≤ `world.maxInstances`.
 *
 * Chaque échec désigne l'étape à rejouer (`blame`) : le solveur la relance avec une sous-graine
 * dérivée. PUR et DÉTERMINISTE.
 */
import { sampleTerrainHeight, type MapBlueprint, type RoadNetwork, type Vec2, type Vec3 } from "@terraloom/contracts";
import { pointInPolygon, shapesIntersect, type Shape2D } from "../core/geometry";
import { OCCUPANCY_LAYERS, type OccupancyEntry, type OccupancyIndex } from "../core/occupancy";
import { footprintSamples } from "../urban/parcels";
import { WATER_LAND } from "./hydrology";
import { checkRoadGrade, checkRoadsConnected } from "./roads";
import { clamp } from "./terrain";

/** Étapes que la validation peut faire rejouer, dans l'ordre du pipeline. */
export type ReplayStage = "sites" | "urban" | "scatter";
export const REPLAY_ORDER: readonly ReplayStage[] = ["sites", "urban", "scatter"];

export interface InvariantResult {
  id: string;
  passed: boolean;
  detail: string | null;
  /** Étape à rejouer en cas d'échec. */
  blame: ReplayStage | null;
}

/** Tolérance (m) de l'invariant `instances_on_ground` pour une instance posée à son pivot. */
export const GROUND_TOLERANCE_M = 0.01;
/** Tolérance (m) de flottement d'un plancher au-dessus du terrain. */
export const FLOAT_TOLERANCE_M = 0.05;
/** Pente franchissable hors route selon le mode de déplacement (°). */
export const TRAVERSABLE_SLOPE_DEG: Readonly<Record<MapBlueprint["gameplay"]["traversal"], number>> = {
  on_foot: 35,
  mounted: 25,
  vehicle: 15,
  flying: 90,
};
/** Côté maximal de la grille de franchissabilité (sommets). */
const REACH_GRID_MAX = 257;

function fmt(v: number, digits = 1): string {
  const k = 10 ** digits;
  return (Math.round(v * k) / k).toString().replace(".", ",");
}

// =====================================================================================
// no_overlap
// =====================================================================================

export interface OverlapReport {
  passed: boolean;
  tested: number;
  /** Paires d'identifiants d'emprises qui se chevauchent (les 16 premières). */
  pairs: [number, number][];
  overlaps: number;
  /** Emprises (hors exemptées) qui touchent une chaussée ou l'eau. */
  maskHits: number[];
}

/**
 * Contrôle exhaustif : chaque emprise est testée contre toutes celles dont la boîte croise la
 * sienne (grille propre de pas `cellM`), avec le même prédicat exact que la pose. Les masques
 * de chaussée et d'eau sont testés pour les emprises dont `exempt(entry)` est faux.
 */
export function checkNoOverlap(occupancy: OccupancyIndex, exempt: (e: OccupancyEntry) => boolean = () => false, cellM = 16): OverlapReport {
  const foot = occupancy.list(OCCUPANCY_LAYERS.footprint);
  const masks = occupancy.list(OCCUPANCY_LAYERS.road | OCCUPANCY_LAYERS.water);
  const half = occupancy.sizeM / 2;
  const cells = Math.max(1, Math.ceil(occupancy.sizeM / cellM));
  const cs = occupancy.sizeM / cells;
  const cellRange = (s: Shape2D): [number, number, number, number] => [
    clamp(Math.floor((s.bounds.minX + half) / cs), 0, cells - 1),
    clamp(Math.floor((s.bounds.minZ + half) / cs), 0, cells - 1),
    clamp(Math.floor((s.bounds.maxX + half) / cs), 0, cells - 1),
    clamp(Math.floor((s.bounds.maxZ + half) / cs), 0, cells - 1),
  ];
  const build = (list: OccupancyEntry[]): number[][] => {
    const grid: number[][] = Array.from({ length: cells * cells }, () => []);
    list.forEach((e, k) => {
      const [c0, r0, c1, r1] = cellRange(e.shape);
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) (grid[r * cells + c] as number[]).push(k);
    });
    return grid;
  };
  const fgrid = build(foot);
  const mgrid = build(masks);
  const seen = new Int32Array(Math.max(foot.length, masks.length)).fill(-1);
  const pairs: [number, number][] = [];
  let overlaps = 0;
  const maskHits: number[] = [];
  foot.forEach((a, i) => {
    const [c0, r0, c1, r1] = cellRange(a.shape);
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++)
        for (const j of fgrid[r * cells + c] as number[]) {
          if (j <= i || seen[j] === i) continue;
          seen[j] = i;
          const b = foot[j] as OccupancyEntry;
          if (shapesIntersect(a.shape, b.shape, 0)) {
            overlaps++;
            if (pairs.length < 16) pairs.push([a.id, b.id]);
          }
        }
  });
  seen.fill(-1);
  foot.forEach((a, i) => {
    if (exempt(a)) return;
    const [c0, r0, c1, r1] = cellRange(a.shape);
    let hit = false;
    for (let r = r0; r <= r1 && !hit; r++)
      for (let c = c0; c <= c1 && !hit; c++)
        for (const j of mgrid[r * cells + c] as number[]) {
          if (seen[j] === i) continue;
          seen[j] = i;
          if (shapesIntersect(a.shape, (masks[j] as OccupancyEntry).shape, 0)) {
            hit = true;
            break;
          }
        }
    if (hit) maskHits.push(a.id);
  });
  return { passed: overlaps === 0 && maskHits.length === 0, tested: foot.length, pairs, overlaps, maskHits };
}

// =====================================================================================
// instances_on_ground
// =====================================================================================

export type GroundCheck =
  /** Instance posée à son pivot : y = sol(x, z) − enfoncement. */
  | { kind: "pivot"; x: number; y: number; z: number; sinkM: number; stage: ReplayStage }
  /** Bâtiment sur plateforme : le plancher à `levelM` ne flotte jamais, l'enfouissement reste borné. */
  | { kind: "pad"; corners: Vec2[]; levelM: number; maxBurialM: number; stage: ReplayStage };

export interface GroundReport {
  passed: boolean;
  checked: number;
  /** Plus grand écart pivot–sol (m). */
  maxPivotErrorM: number;
  /** Plus grand flottement d'un plancher (m). */
  maxFloatM: number;
  /** Plus grand enfouissement d'un plancher (m). */
  maxBurialM: number;
  failures: { index: number; stage: ReplayStage; errorM: number }[];
}

export function checkInstancesOnGround(terrain: { sizeM: number; resolution: number; heights: Float32Array<ArrayBuffer> }, checks: readonly GroundCheck[]): GroundReport {
  let maxPivot = 0;
  let maxFloat = 0;
  let maxBurial = 0;
  const failures: GroundReport["failures"] = [];
  checks.forEach((c, index) => {
    if (c.kind === "pivot") {
      const ground = sampleTerrainHeight(terrain, c.x, c.z);
      // tolérance : arrondi de la position en flottant 32 bits (ulp relatif 2⁻²⁴) + marge
      const tol = GROUND_TOLERANCE_M + Math.abs(c.y) * 1.2e-7;
      const err = Math.abs(c.y + c.sinkM - ground);
      if (err > maxPivot) maxPivot = err;
      if (!(err <= tol)) failures.push({ index, stage: c.stage, errorM: err });
      return;
    }
    let floatM = 0;
    let burial = 0;
    for (const [x, z] of footprintSamples(c.corners)) {
      const g = sampleTerrainHeight(terrain, x, z);
      floatM = Math.max(floatM, c.levelM - g);
      burial = Math.max(burial, g - c.levelM);
    }
    if (floatM > maxFloat) maxFloat = floatM;
    if (burial > maxBurial) maxBurial = burial;
    if (!(floatM <= FLOAT_TOLERANCE_M) || !(burial <= c.maxBurialM + FLOAT_TOLERANCE_M)) failures.push({ index, stage: c.stage, errorM: Math.max(floatM, burial) });
  });
  return { passed: failures.length === 0, checked: checks.length, maxPivotErrorM: maxPivot, maxFloatM: maxFloat, maxBurialM: maxBurial, failures };
}

// =====================================================================================
// spawn_reachable
// =====================================================================================

export interface ReachTarget {
  id: string;
  position: Vec3;
  /** Rayon (m) dans lequel un sommet atteint suffit. */
  radiusM: number;
}

export interface ReachInput {
  terrain: { sizeM: number; resolution: number; heights: Float32Array<ArrayBuffer> };
  waterMask: Uint8Array;
  network: RoadNetwork;
  /** Demi-largeur de chaussée de chaque tronçon (même ordre que `network.segments`). */
  halfWidths: readonly number[];
  /** Emprises au sol des bâtiments (obstacles). */
  obstacles: readonly Vec2[][];
  traversal: MapBlueprint["gameplay"]["traversal"];
  spawn: Vec3 | null;
  targets: readonly ReachTarget[];
}

export interface ReachReport {
  passed: boolean;
  detail: string;
  reached: string[];
  missed: string[];
  /** Côté de la grille de franchissabilité (sommets) et son pas (m). */
  gridSize: number;
  cellM: number;
}

/**
 * Remplissage par diffusion (8 voisins) sur une grille ≤ 257² : un sommet est franchissable hors
 * de l'eau et des bâtiments ; une arête l'est si sa pente reste sous la limite du mode de
 * déplacement, ou si ses deux sommets sont sur une chaussée (ponts compris).
 */
export function checkSpawnReachable(input: ReachInput): ReachReport {
  const { terrain, traversal } = input;
  const res = terrain.resolution;
  const step = Math.max(1, Math.ceil((res - 1) / (REACH_GRID_MAX - 1)));
  const n = Math.floor((res - 1) / step) + 1;
  const S = terrain.sizeM;
  const half = S / 2;
  const cell = (S / (res - 1)) * step;
  const N = n * n;
  const empty = (detail: string, ok: boolean): ReachReport => ({
    passed: ok,
    detail,
    reached: ok ? input.targets.map((t) => t.id) : [],
    missed: ok ? [] : input.targets.map((t) => t.id),
    gridSize: n,
    cellM: cell,
  });
  if (traversal === "flying") return empty("déplacement en vol : tout point est atteignable", true);
  if (!input.spawn) return input.targets.length === 0 ? empty("aucun point d'apparition ni lieu à atteindre", true) : empty("aucun point d'apparition", false);

  // ---- hauteurs et eau sur la grille grossière
  const h = new Float64Array(N);
  const blocked = new Uint8Array(N);
  const road = new Uint8Array(N);
  const r2 = step >> 1;
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      const fr = Math.min(res - 1, r * step);
      const fc = Math.min(res - 1, c * step);
      h[r * n + c] = terrain.heights[fr * res + fc] as number;
      // eau : un sommet fin du bloc suffit (une rivière d'un sommet ne passe pas entre les mailles)
      let wet = false;
      for (let dr = -r2; dr <= r2 && !wet; dr++)
        for (let dc = -r2; dc <= r2 && !wet; dc++) {
          const rr = fr + dr;
          const cc = fc + dc;
          if (rr < 0 || cc < 0 || rr >= res || cc >= res) continue;
          if (input.waterMask[rr * res + cc] !== WATER_LAND) wet = true;
        }
      if (wet) blocked[r * n + c] = 1;
    }
  const toCol = (x: number) => (x + half) / cell;
  // ---- chaussées (dilatées de 3/4 de maille pour ne jamais laisser de trou)
  input.network.segments.forEach((s, k) => {
    const hw = (input.halfWidths[k] ?? 2) + 0.75 * cell;
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1] as Vec3;
      const b = s.points[i] as Vec3;
      const c0 = clamp(Math.floor(toCol(Math.min(a[0], b[0]) - hw)), 0, n - 1);
      const c1 = clamp(Math.ceil(toCol(Math.max(a[0], b[0]) + hw)), 0, n - 1);
      const r0 = clamp(Math.floor(toCol(Math.min(a[2], b[2]) - hw)), 0, n - 1);
      const r1 = clamp(Math.ceil(toCol(Math.max(a[2], b[2]) + hw)), 0, n - 1);
      const dx = b[0] - a[0];
      const dz = b[2] - a[2];
      const L2 = dx * dx + dz * dz;
      for (let r = r0; r <= r1; r++)
        for (let c = c0; c <= c1; c++) {
          const x = -half + c * cell;
          const z = -half + r * cell;
          const t = L2 > 0 ? clamp(((x - a[0]) * dx + (z - a[2]) * dz) / L2, 0, 1) : 0;
          const ex = x - (a[0] + t * dx);
          const ez = z - (a[2] + t * dz);
          if (ex * ex + ez * ez <= hw * hw) road[r * n + c] = 1;
        }
    }
  });
  // ---- bâtiments
  for (const poly of input.obstacles) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, z] of poly) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    for (let r = clamp(Math.ceil(toCol(minZ)), 0, n - 1); r <= clamp(Math.floor(toCol(maxZ)), 0, n - 1); r++)
      for (let c = clamp(Math.ceil(toCol(minX)), 0, n - 1); c <= clamp(Math.floor(toCol(maxX)), 0, n - 1); c++)
        if (pointInPolygon(poly, -half + c * cell, -half + r * cell)) blocked[r * n + c] = 2;
  }
  // une chaussée est toujours franchissable (pont sur l'eau), sauf sous un bâtiment
  for (let v = 0; v < N; v++) if (road[v] && blocked[v] === 1) blocked[v] = 0;

  // ---- départ : sommet franchissable le plus proche du point d'apparition (≤ 3 mailles)
  const sc = toCol(input.spawn[0]);
  const sr = toCol(input.spawn[2]);
  let start = -1;
  let best = Infinity;
  for (let r = clamp(Math.floor(sr) - 3, 0, n - 1); r <= clamp(Math.ceil(sr) + 3, 0, n - 1); r++)
    for (let c = clamp(Math.floor(sc) - 3, 0, n - 1); c <= clamp(Math.ceil(sc) + 3, 0, n - 1); c++) {
      const v = r * n + c;
      if (blocked[v]) continue;
      const d = (c - sc) ** 2 + (r - sr) ** 2;
      if (d < best) {
        best = d;
        start = v;
      }
    }
  if (start < 0) return empty("point d'apparition enclavé (eau ou bâtiment)", input.targets.length === 0);

  // ---- diffusion
  const tanMax = Math.tan((TRAVERSABLE_SLOPE_DEG[traversal] * Math.PI) / 180);
  const seen = new Uint8Array(N);
  const queue = new Int32Array(N);
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  seen[start] = 1;
  const DIRS: readonly [number, number, number][] = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, 1],
    [1, 1, Math.SQRT2],
    [1, -1, Math.SQRT2],
    [-1, 1, Math.SQRT2],
    [-1, -1, Math.SQRT2],
  ];
  while (head < tail) {
    const v = queue[head++] as number;
    const c = v % n;
    const r = (v - c) / n;
    for (const [dc, dr, len] of DIRS) {
      const cc = c + dc;
      const rr = r + dr;
      if (cc < 0 || rr < 0 || cc >= n || rr >= n) continue;
      const u = rr * n + cc;
      if (seen[u] || blocked[u]) continue;
      const both = road[u] && road[v];
      if (!both && Math.abs((h[u] as number) - (h[v] as number)) > tanMax * len * cell) continue;
      seen[u] = 1;
      queue[tail++] = u;
    }
  }

  // ---- lieux atteints
  const reached: string[] = [];
  const missed: string[] = [];
  for (const t of input.targets) {
    const rad = Math.max(2 * cell, t.radiusM);
    const tc = toCol(t.position[0]);
    const tr = toCol(t.position[2]);
    const k = Math.ceil(rad / cell);
    let ok = false;
    for (let r = clamp(Math.floor(tr) - k, 0, n - 1); r <= clamp(Math.ceil(tr) + k, 0, n - 1) && !ok; r++)
      for (let c = clamp(Math.floor(tc) - k, 0, n - 1); c <= clamp(Math.ceil(tc) + k, 0, n - 1) && !ok; c++)
        if (seen[r * n + c] && ((c - tc) * cell) ** 2 + ((r - tr) * cell) ** 2 <= rad * rad) ok = true;
    (ok ? reached : missed).push(t.id);
  }
  const passed = missed.length === 0;
  const detail = `${reached.length}/${input.targets.length} lieux atteints (grille ${n}² de ${fmt(cell)} m, ${traversal}, pente ≤ ${TRAVERSABLE_SLOPE_DEG[traversal]}°)${missed.length > 0 ? ` ; hors d'atteinte : ${missed.join(", ")}` : ""}`;
  return { passed, detail, reached, missed, gridSize: n, cellM: cell };
}

// =====================================================================================
// agrégat
// =====================================================================================

export interface ValidationInput {
  blueprint: MapBlueprint;
  terrain: { sizeM: number; resolution: number; heights: Float32Array<ArrayBuffer> };
  occupancy: OccupancyIndex;
  /** Emprises posées par la dispersion (identifiants de l'index). */
  scatterIds: ReadonlySet<number>;
  /** Emprises exemptées du test des masques (POIs, raccordés à leur accès). */
  maskExempt: ReadonlySet<number>;
  ground: readonly GroundCheck[];
  network: RoadNetwork;
  requiredPlaces: readonly string[];
  reach: Omit<ReachInput, "terrain" | "network" | "traversal">;
  totalInstances: number;
}

export interface ValidationResult {
  invariants: InvariantResult[];
  overlap: OverlapReport;
  ground: GroundReport;
  reach: ReachReport;
  /** Étape la plus en amont à rejouer, ou null si tout passe. */
  replay: ReplayStage | null;
}

export function validateWorld(input: ValidationInput): ValidationResult {
  const bp = input.blueprint;
  const out: InvariantResult[] = [];

  const overlap = checkNoOverlap(input.occupancy, (e) => input.maskExempt.has(e.id));
  const blameOf = (ids: number[]): ReplayStage => (ids.length > 0 && ids.every((id) => input.scatterIds.has(id)) ? "scatter" : "urban");
  out.push({
    id: "no_overlap",
    passed: overlap.passed,
    detail: overlap.passed
      ? `${overlap.tested} emprises testées, 0 intersection`
      : `${overlap.tested} emprises testées, ${overlap.overlaps} intersection(s), ${overlap.maskHits.length} emprise(s) sur une chaussée ou l'eau`,
    blame: overlap.passed ? null : blameOf([...overlap.pairs.flat(), ...overlap.maskHits]),
  });

  const ground = checkInstancesOnGround(input.terrain, input.ground);
  out.push({
    id: "instances_on_ground",
    passed: ground.passed,
    detail: `${ground.checked} poses vérifiées, écart pivot–sol max ${fmt(ground.maxPivotErrorM * 1000, 2)} mm, plancher flottant max ${fmt(ground.maxFloatM * 100, 1)} cm${ground.passed ? "" : `, ${ground.failures.length} échec(s)`}`,
    blame: ground.passed ? null : ground.failures.some((f) => f.stage === "urban") ? "urban" : "scatter",
  });

  const connected = checkRoadsConnected(input.network, input.requiredPlaces);
  out.push({ id: "roads_connected", passed: connected.passed, detail: connected.detail, blame: connected.passed ? null : "sites" });

  const grade = checkRoadGrade(input.network, bp.roads.maxGradePercent);
  out.push({ id: "road_grade", passed: grade.passed, detail: grade.detail, blame: grade.passed ? null : "sites" });

  const reach = checkSpawnReachable({ ...input.reach, terrain: input.terrain, network: input.network, traversal: bp.gameplay.traversal });
  out.push({ id: "spawn_reachable", passed: reach.passed, detail: reach.detail, blame: reach.passed ? null : "sites" });

  const budgetOk = input.totalInstances <= bp.world.maxInstances;
  out.push({
    id: "budget",
    passed: budgetOk,
    detail: `${input.totalInstances} instances (plafond ${bp.world.maxInstances})`,
    blame: budgetOk ? null : "scatter",
  });

  let replay: ReplayStage | null = null;
  for (const r of out) {
    if (r.passed || !r.blame) continue;
    if (replay === null || REPLAY_ORDER.indexOf(r.blame) < REPLAY_ORDER.indexOf(replay)) replay = r.blame;
  }
  return { invariants: out, overlap, ground, reach, replay };
}
