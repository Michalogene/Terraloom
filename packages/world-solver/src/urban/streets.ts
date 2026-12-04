/**
 * Rues d'un settlement — ARCHITECTURE.md §3.1, étape 6 : « rues secondaires selon le plan
 * (`organic`, `grid`, `radial`, `linear`), îlots ».
 *
 *   1. Candidats selon le plan, dans le repère de la route principale au centre :
 *        linear  — l'épine est la route qui traverse le centre (prolongée tout droit si elle
 *                  s'y arrête) ; rues transversales perpendiculaires à sa tangente locale et,
 *                  si la place le permet, ruelles arrière qui la suivent à deux profondeurs ;
 *        grid    — quadrillage (îlots de 2 profondeurs de parcelle × 3 à 4 fronts) ;
 *        radial  — place centrale annulaire, anneaux concentriques, rayons alignés sur la route ;
 *        organic — croissance depuis les routes : cap bruité qui suit les courbes de niveau,
 *                  raccord à une rue proche (boucles), ramifications.
 *   2. Filtrage échantillon par échantillon (pas de 2 m) : enveloppe du settlement (une rue la
 *      rejoint pour border un îlot), eau, emprises des POIs, ponts, pente forte, bord de carte,
 *      et rue PARALLÈLE (< 20°) à moins d'une profondeur de parcelle d'une autre ; un croisement
 *      franc reste permis, un croisement rasant (< 37°) est refusé. Restent des tronçons de
 *      longueur utile.
 *   3. Planarisation exacte (intersections, sommets fusionnés à 0,1 mm près) des rues, des
 *      routes dans l'enveloppe et de l'enveloppe elle-même ; suppression des rues isolées du
 *      réseau et des moignons.
 *   4. Altimétrie : les extrémités posées sur une route en prennent la cote ; les autres
 *      reçoivent la cote du terrain ramenée dans l'enveloppe lipschitzienne (pente limite ×
 *      distance par les rues) des cotes déjà fixées ; une rue incompatible est retirée. Chaque
 *      rue reçoit ensuite son profil en long (`fitGradeProfile`) : la pente limite du blueprint
 *      est tenue sur tout le réseau.
 *   5. Îlots = faces bornées du 2-cœur du graphe planaire (rues, routes, enveloppe) ; la place
 *      d'un plan radial (îlot central dans l'anneau) n'est pas lotie.
 *   6. Raccord au `RoadNetwork` : les routes sont coupées aux carrefours (nœud `junction`,
 *      cote interpolée : la pente ne peut que diminuer), les rues deviennent des tronçons.
 *
 * Terrassement et peinture des sols sous les rues : `terraceStreets`, `paintStreets`.
 *
 * PUR et DÉTERMINISTE : parcours dans l'ordre des indices, Map en accès direct seulement,
 * aucune fonction transcendante.
 */
import type { RoadClass, RoadNode, RoadSegment, SettlementIntent, Terrain, Vec2, Vec3 } from "@terraloom/contracts";
import { pointInPolygon, pointSegmentDistance, signedArea } from "../core/geometry";
import type { Field2D } from "../core/field";
import { BEARING16, MinHeap, fitGradeProfile, resamplePolyline } from "../core/pathfinding";
import { quantizeTo255 } from "../stages/biomes";
import { WATER_LAND } from "../stages/hydrology";
import { ROAD_CLASS_RANK, ROAD_WIDTH_M, type RoadSegmentInfo } from "../stages/roads";
import { clamp, smoothstep } from "../stages/terrain";
import type { ParcelTarget } from "./parcels";

// =====================================================================================
// constantes
// =====================================================================================

export const RANK_CLASS: readonly RoadClass[] = ["path", "track", "road", "highway"];

/** Pas d'échantillonnage des candidats (m). */
const SAMPLE_M = 2;
/** Une rue qui arrive à moins de cette distance (m) de l'enveloppe y est prolongée : elle borne alors un îlot. */
const BOUNDARY_SNAP_M = 4;
/** Longueur minimale (m) d'une rue gardée. */
export const MIN_STREET_M = 12;
/** Moignon (m) en deçà duquel une impasse issue d'un carrefour est supprimée. */
const STUB_M = 8;
/** Cosinus de l'angle sous lequel deux voies voisines sont jugées parallèles (≈ 20°). */
const PARALLEL_COS = 0.94;
/** Cosinus de l'angle de croisement rasant refusé (≈ 37°) : un carrefour doit être franc. */
const SHALLOW_COS = 0.8;
/** Pente locale (tan) au-delà de laquelle aucune rue n'est tracée. */
const MAX_STREET_SLOPE = 0.45;
/** Terrassement maximal (m) toléré le long d'une rue. */
const MAX_EARTHWORK_M = 4;
/** Distance (m) sous laquelle une extrémité de rue rejoint un nœud ou un sommet de route existant. */
const SNAP_M = 0.5;
/** Fusion des sommets du graphe planaire (m). */
const MERGE_M = 1e-4;
const DIAG = 1.42;

// =====================================================================================
// petites briques
// =====================================================================================

function norm(x: number, z: number): Vec2 {
  const l = Math.sqrt(x * x + z * z);
  return l > 0 ? [x / l, z / l] : [1, 0];
}

/** Rotation complexe de a par l'angle de b (b unitaire), dans le repère (x, z). */
function rot(a: Vec2, b: Vec2): Vec2 {
  return [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
}

function len(points: readonly Vec2[]): number {
  let l = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Vec2;
    const b = points[i] as Vec2;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    l += Math.sqrt(dx * dx + dz * dz);
  }
  return l;
}

/** Retire les sommets intermédiaires alignés (même direction) d'une polyligne. */
export function simplifyCollinear(points: readonly Vec2[]): Vec2[] {
  if (points.length <= 2) return points.map((p) => [p[0], p[1]] as Vec2);
  const out: Vec2[] = [[(points[0] as Vec2)[0], (points[0] as Vec2)[1]]];
  for (let i = 1; i < points.length - 1; i++) {
    const a = out[out.length - 1] as Vec2;
    const b = points[i] as Vec2;
    const c = points[i + 1] as Vec2;
    const abx = b[0] - a[0];
    const abz = b[1] - a[1];
    const bcx = c[0] - b[0];
    const bcz = c[1] - b[1];
    const lab = Math.sqrt(abx * abx + abz * abz);
    const lbc = Math.sqrt(bcx * bcx + bcz * bcz);
    if (lab < 1e-9) continue;
    const crossN = Math.abs(abx * bcz - abz * bcx) / (lab * lbc || 1);
    const dot = abx * bcx + abz * bcz;
    if (crossN < 1e-9 && dot > 0) continue;
    out.push([b[0], b[1]]);
  }
  const last = points[points.length - 1] as Vec2;
  out.push([last[0], last[1]]);
  return out;
}

/** Pseudo-angle monotone de la direction (x, z), dans [0, 4). */
function pseudoAngle(x: number, z: number): number {
  if (z >= 0) return x >= 0 ? z / (x + z || 1) : 1 - x / (-x + z);
  return x < 0 ? 2 - z / (-x - z) : 3 + x / (x - z);
}

// =====================================================================================
// index de lignes (conflits de parallélisme)
// =====================================================================================

interface IndexedLine {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  ux: number;
  uz: number;
  hw: number;
  owner: number;
  /** Obstacle absolu (pont) : toute approche à moins de la distance de garde est refusée. */
  hard: boolean;
}

/** Grille de hachage de segments pour les tests de voisinage des rues. */
export class LineIndex {
  readonly lines: IndexedLine[] = [];
  private readonly cell: number;
  private readonly half: number;
  private readonly n: number;
  private readonly grid: (number[] | undefined)[];
  private stamps = new Uint32Array(64);
  private stamp = 0;

  constructor(sizeM: number, cellM = 24) {
    this.half = sizeM / 2;
    this.n = Math.max(1, Math.ceil(sizeM / cellM));
    this.cell = sizeM / this.n;
    this.grid = new Array<number[] | undefined>(this.n * this.n);
  }

  private ci(v: number): number {
    return clamp(Math.floor((v + this.half) / this.cell), 0, this.n - 1);
  }

  add(ax: number, az: number, bx: number, bz: number, hw: number, owner: number, hard = false): void {
    const [ux, uz] = norm(bx - ax, bz - az);
    const id = this.lines.length;
    this.lines.push({ ax, az, bx, bz, ux, uz, hw, owner, hard });
    if (id >= this.stamps.length) {
      const g = new Uint32Array(this.stamps.length * 2);
      g.set(this.stamps);
      this.stamps = g;
    }
    for (let r = this.ci(Math.min(az, bz)); r <= this.ci(Math.max(az, bz)); r++)
      for (let c = this.ci(Math.min(ax, bx)); c <= this.ci(Math.max(ax, bx)); c++) {
        const k = r * this.n + c;
        const b = this.grid[k];
        if (b) b.push(id);
        else this.grid[k] = [id];
      }
  }

  /** Parcourt les segments dont la boîte peut être à moins de `reach` du point. */
  visit(x: number, z: number, reach: number, fn: (l: IndexedLine) => boolean): boolean {
    this.stamp = (this.stamp + 1) >>> 0;
    if (this.stamp === 0) {
      this.stamps.fill(0);
      this.stamp = 1;
    }
    for (let r = this.ci(z - reach); r <= this.ci(z + reach); r++)
      for (let c = this.ci(x - reach); c <= this.ci(x + reach); c++) {
        const b = this.grid[r * this.n + c];
        if (!b) continue;
        for (const id of b) {
          if (this.stamps[id] === this.stamp) continue;
          this.stamps[id] = this.stamp;
          if (fn(this.lines[id] as IndexedLine)) return true;
        }
      }
    return false;
  }

  /** Plus courte distance du point à un segment d'un autre propriétaire (Infinity si aucun à portée). */
  nearest(x: number, z: number, reach: number, exclude: number): { d: number; line: IndexedLine | null; px: number; pz: number } {
    let best = Infinity;
    let line: IndexedLine | null = null;
    let px = 0;
    let pz = 0;
    this.visit(x, z, reach, (l) => {
      if (l.owner === exclude || l.hard) return false;
      const dx = l.bx - l.ax;
      const dz = l.bz - l.az;
      const L2 = dx * dx + dz * dz;
      const t = L2 > 0 ? clamp(((x - l.ax) * dx + (z - l.az) * dz) / L2, 0, 1) : 0;
      const qx = l.ax + t * dx;
      const qz = l.az + t * dz;
      const d = Math.sqrt((x - qx) * (x - qx) + (z - qz) * (z - qz));
      if (d < best) {
        best = d;
        line = l;
        px = qx;
        pz = qz;
      }
      return false;
    });
    return { d: best, line, px, pz };
  }
}

// =====================================================================================
// contexte
// =====================================================================================

export interface StreetSettlement {
  id: string;
  kind: SettlementIntent["kind"];
  size: SettlementIntent["size"];
  layout: SettlementIntent["layout"];
  /** Centre = position du nœud du settlement dans le réseau. */
  center: Vec2;
  radiusM: number;
  /** Enveloppe (x, z), orientation quelconque. */
  boundary: Vec2[];
  /** Rangs des rues principales et secondaires (0 path … 3 highway). */
  primaryRank: number;
  secondaryRank: number;
  target: ParcelTarget;
}

export interface StreetEnv {
  sizeM: number;
  heights: Field2D;
  waterDistance: Field2D;
  /** Pente maximale (fraction) visée par les profils des rues. */
  grade: number;
  /** Disques interdits (emprises de POIs). */
  avoid: { x: number; z: number; r: number }[];
}

/** Réseau en cours de modification (tableaux partagés avec l'orchestrateur). */
export interface MutableNetwork {
  nodes: RoadNode[];
  segments: RoadSegment[];
  info: RoadSegmentInfo[];
  /** Le tronçon est-il une rue créée par l'étape urbaine ? */
  street: boolean[];
  /** Identifiants déjà pris (nœuds, tronçons, entités du blueprint). */
  usedIds: Set<string>;
  materialId: string;
}

export interface Block {
  /** Contour (aire signée > 0 dans le repère (x, z)). */
  polygon: Vec2[];
  /** Direction unitaire dominante des voies qui le bordent. */
  dir: Vec2;
  /** Place centrale (aucune parcelle). */
  plaza: boolean;
  /** Longueur de façade sur voie (m). */
  frontageM: number;
}

export interface StreetPlan {
  blocks: Block[];
  /** Contours de trous (îlots enclavés) : une parcelle dont le centre y tombe est écartée. */
  holes: Vec2[][];
  /** Indices des tronçons de rue ajoutés au réseau. */
  segments: number[];
  stats: {
    candidates: number;
    /** Longueur (m) de candidats écartée par le filtre (enveloppe, eau, pente, parallélisme…). */
    filteredM: number;
    kept: number;
    /** Arêtes retirées : isolées ou moignons. */
    pruned: number;
    /** Arêtes retirées pour l'altimétrie (pente limite, terrassement). */
    graded: number;
    junctions: number;
    lengthM: number;
  };
}

function uniqueId(net: MutableNetwork, base: string): string {
  let k = 1;
  let id = `${base}-${k}`;
  while (net.usedIds.has(id)) id = `${base}-${++k}`;
  net.usedIds.add(id);
  return id;
}

// =====================================================================================
// candidats par plan
// =====================================================================================

interface Candidate {
  points: Vec2[];
  rank: number;
  /** L'extrémité de départ est un ancrage (centre, route) : pas de recul à cet endroit. */
  anchoredStart: boolean;
}

/** Directions (unitaires) des routes qui partent du nœud du settlement. */
function roadDirections(st: StreetSettlement, net: MutableNetwork): { dir: Vec2; length: number }[] {
  const out: { dir: Vec2; length: number }[] = [];
  net.segments.forEach((s) => {
    const forward = s.from === st.id;
    const backward = s.to === st.id;
    if (!forward && !backward) return;
    const pts = forward ? s.points : s.points.slice().reverse();
    const c = pts[0] as Vec3;
    let far = pts[pts.length - 1] as Vec3;
    let acc = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1] as Vec3;
      const b = pts[i] as Vec3;
      acc += Math.sqrt((b[0] - a[0]) * (b[0] - a[0]) + (b[2] - a[2]) * (b[2] - a[2]));
      if (acc >= 18) {
        far = b;
        break;
      }
    }
    const dx = far[0] - c[0];
    const dz = far[2] - c[2];
    if (dx * dx + dz * dz < 1e-6) return;
    out.push({ dir: norm(dx, dz), length: len(s.points.map((p) => [p[0], p[2]] as Vec2)) });
  });
  return out;
}

/** Direction de moindre pente autour du centre (8 caps). */
function flattestDirection(st: StreetSettlement, env: StreetEnv): Vec2 {
  let best: Vec2 = [1, 0];
  let bestG = Infinity;
  const r = st.radiusM * 0.6;
  for (let k = 0; k < 8; k++) {
    const d = BEARING16[k * 2] as Vec2;
    const h0 = env.heights.sample(st.center[0] - d[0] * r, st.center[1] - d[1] * r);
    const h1 = env.heights.sample(st.center[0] + d[0] * r, st.center[1] + d[1] * r);
    const g = Math.abs(h1 - h0);
    if (g < bestG - 1e-9) {
      bestG = g;
      best = d;
    }
  }
  return best;
}

function line(c: Vec2, dir: Vec2, offset: Vec2, half: number): Vec2[] {
  return [
    [c[0] + offset[0] - dir[0] * half, c[1] + offset[1] - dir[1] * half],
    [c[0] + offset[0] + dir[0] * half, c[1] + offset[1] + dir[1] * half],
  ];
}

/** Point d'abscisse s (bornée) d'une polyligne d'abscisses cumulées `cum`. */
function pointOnLine(pts: readonly Vec2[], cum: Float64Array, s: number): Vec2 {
  const L = cum[cum.length - 1] as number;
  const t = clamp(s, 0, L);
  let i = 1;
  while (i < pts.length - 1 && (cum[i] as number) < t) i++;
  const a = pts[i - 1] as Vec2;
  const b = pts[i] as Vec2;
  const s0 = cum[i - 1] as number;
  const s1 = cum[i] as number;
  const u = s1 > s0 ? (t - s0) / (s1 - s0) : 0;
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
}

/** Tangente par la corde [s − h, s + h] : insensible au crénelage du tracé. */
function chordTangent(pts: readonly Vec2[], cum: Float64Array, s: number, h: number): Vec2 {
  const a = pointOnLine(pts, cum, s - h);
  const b = pointOnLine(pts, cum, s + h);
  return norm(b[0] - a[0], b[1] - a[1]);
}

function cumulative(pts: readonly Vec2[]): Float64Array {
  const cum = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as Vec2;
    const b = pts[i] as Vec2;
    cum[i] = (cum[i - 1] as number) + Math.sqrt((b[0] - a[0]) * (b[0] - a[0]) + (b[1] - a[1]) * (b[1] - a[1]));
  }
  return cum;
}

/** Décalage latéral (m, à gauche si > 0) d'une polyligne, normales lissées sur ± 8 m, pas de 4 m. */
function offsetPolyline(pts: readonly Vec2[], cum: Float64Array, offset: number): Vec2[] {
  const L = cum[cum.length - 1] as number;
  const out: Vec2[] = [];
  const n = Math.max(1, Math.ceil(L / 4));
  for (let k = 0; k <= n; k++) {
    const s = (k / n) * L;
    const p = pointOnLine(pts, cum, s);
    const t = chordTangent(pts, cum, s, 8);
    out.push([p[0] - t[1] * offset, p[1] + t[0] * offset]);
  }
  return out;
}

/**
 * Épine d'un village-rue : polyligne passant par le centre, formée des deux routes les plus
 * opposées qui en partent (ou de la seule route, prolongée tout droit, ou d'une droite selon
 * `axis`), bornée à `reach` m de part et d'autre. `s0` = abscisse du centre.
 */
function spinePolyline(st: StreetSettlement, net: MutableNetwork, axis: Vec2, reach: number): { points: Vec2[]; cum: Float64Array; s0: number; length: number } {
  const c = st.center;
  const arms: Vec2[][] = [];
  net.segments.forEach((s) => {
    if (s.from !== st.id && s.to !== st.id) return;
    const raw = (s.from === st.id ? s.points : s.points.slice().reverse()).map((p) => [p[0], p[2]] as Vec2);
    const arm: Vec2[] = [[c[0], c[1]]];
    let acc = 0;
    for (let i = 1; i < raw.length && acc < reach; i++) {
      const a = raw[i - 1] as Vec2;
      const b = raw[i] as Vec2;
      const l = Math.sqrt((b[0] - a[0]) * (b[0] - a[0]) + (b[1] - a[1]) * (b[1] - a[1]));
      if (acc + l > reach && l > 0) {
        const u = (reach - acc) / l;
        arm.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
        acc = reach;
        break;
      }
      arm.push([b[0], b[1]]);
      acc += l;
    }
    if (arm.length >= 2) arms.push(arm);
  });
  const dirOf = (arm: Vec2[]) => {
    const cum = cumulative(arm);
    return chordTangent(arm, cum, Math.min(18, cum[cum.length - 1] as number), 0.01);
  };
  let A: Vec2[] | null = null;
  let B: Vec2[] | null = null;
  let best = 2;
  for (let i = 0; i < arms.length; i++)
    for (let j = i + 1; j < arms.length; j++) {
      const di = dirOf(arms[i] as Vec2[]);
      const dj = dirOf(arms[j] as Vec2[]);
      const dot = di[0] * dj[0] + di[1] * dj[1];
      if (dot < best) {
        best = dot;
        A = arms[i] as Vec2[];
        B = arms[j] as Vec2[];
      }
    }
  if (!A || best > -0.5) {
    // une seule route (ou aucune paire opposée) : la plus longue, prolongée tout droit
    let longest: Vec2[] | null = null;
    for (const a of arms) if (!longest || len(a) > len(longest)) longest = a;
    const d: Vec2 = longest ? dirOf(longest) : axis;
    A = longest ?? [
      [c[0], c[1]],
      [c[0] + d[0] * reach, c[1] + d[1] * reach],
    ];
    B = [
      [c[0], c[1]],
      [c[0] - d[0] * reach, c[1] - d[1] * reach],
    ];
  }
  const points: Vec2[] = [...(A as Vec2[]).slice().reverse(), ...(B as Vec2[]).slice(1)];
  const cum = cumulative(points);
  const s0 = cum[(A as Vec2[]).length - 1] as number;
  return { points, cum, s0, length: cum[cum.length - 1] as number };
}

/** Rayon (m) de la place annulaire d'un plan radial. */
export function plazaRadius(R: number): number {
  return clamp(0.18 * R, 12, 24);
}

function layoutCandidates(st: StreetSettlement, net: MutableNetwork, env: StreetEnv): { list: Candidate[]; axis: Vec2 } {
  const roads = roadDirections(st, net);
  let axis: Vec2;
  if (roads.length > 0) {
    let k = 0;
    roads.forEach((r, i) => {
      if (r.length > (roads[k] as (typeof roads)[number]).length) k = i;
    });
    axis = (roads[k] as (typeof roads)[number]).dir;
  } else axis = flattestDirection(st, env);
  const perp: Vec2 = [-axis[1], axis[0]];
  const R = st.radiusM;
  const c = st.center;
  const f = st.target.frontageM;
  const d = st.target.depthM;
  const out: Candidate[] = [];
  const P = st.primaryRank;
  const S = st.secondaryRank;
  const through = roads.some((r) => r.dir[0] * axis[0] + r.dir[1] * axis[1] < -0.7) && roads.length >= 2;

  switch (st.layout) {
    case "linear": {
      // l'épine : la route qui traverse le centre (prolongée en ligne droite si elle s'y arrête)
      const spine = spinePolyline(st, net, axis, R * 1.3);
      if (!through) {
        const back: Vec2 = [-axis[0], -axis[1]];
        out.push({ points: [c, [c[0] + back[0] * R * 1.3, c[1] + back[1] * R * 1.3]], rank: P, anchoredStart: true });
        if (roads.length === 0) out.push({ points: [c, [c[0] + axis[0] * R * 1.3, c[1] + axis[1] * R * 1.3]], rank: P, anchoredStart: true });
      }
      // rues transversales, perpendiculaires à la tangente locale de l'épine
      const cs = 3 * f;
      for (let k = 1; k * cs < 0.85 * R; k++)
        for (const sgn of [1, -1]) {
          const at = spine.s0 + sgn * k * cs;
          if (at < 0 || at > spine.length) continue;
          const p = pointOnLine(spine.points, spine.cum, at);
          const t = chordTangent(spine.points, spine.cum, at, 7);
          out.push({ points: line(p, [-t[1], t[0]], [0, 0], R * 1.3), rank: S, anchoredStart: false });
        }
      // ruelles arrière : décalages de l'épine à deux profondeurs de parcelle
      if (R >= 2.6 * d)
        for (const sgn of [1, -1]) {
          const lane = offsetPolyline(spine.points, spine.cum, sgn * 2 * d);
          if (lane.length >= 2) out.push({ points: lane, rank: S, anchoredStart: false });
        }
      break;
    }
    case "grid": {
      const bu = Math.max(3 * f, 24);
      const bv = Math.max(2 * d, 20);
      // rues transversales (perpendiculaires à l'axe), dont une par le centre
      for (let k = 0; k * bu < R; k++)
        for (const sgn of k === 0 ? [1] : [1, -1])
          out.push({ points: line(c, perp, [axis[0] * k * bu * sgn, axis[1] * k * bu * sgn], R * 1.3), rank: k === 0 ? P : S, anchoredStart: false });
      // rues parallèles à l'axe (l'axe lui-même s'il n'y a pas de route traversante)
      for (let k = roads.length > 0 ? 1 : 0; k * bv < R; k++)
        for (const sgn of k === 0 ? [1] : [1, -1])
          out.push({ points: line(c, axis, [perp[0] * k * bv * sgn, perp[1] * k * bv * sgn], R * 1.3), rank: k === 0 ? P : S, anchoredStart: false });
      break;
    }
    case "radial": {
      const r0 = plazaRadius(R);
      const rings = [r0];
      for (let r = r0 + 2 * d; r < 0.85 * R; r += 2 * d) rings.push(r);
      const ring = (r: number): Vec2[] => {
        const pts: Vec2[] = [];
        for (let k = 0; k <= 16; k++) {
          const b = rot(BEARING16[k % 16] as Vec2, axis);
          pts.push([c[0] + b[0] * r, c[1] + b[1] * r]);
        }
        return pts;
      };
      rings.forEach((r, i) => out.push({ points: ring(r), rank: i === 0 ? P : S, anchoredStart: false }));
      const spokes = R >= 80 ? 8 : 4;
      const step = 16 / spokes;
      for (let k = 0; k < spokes; k++) {
        const dir = rot(BEARING16[(k * step) % 16] as Vec2, [axis[1], -axis[0]]);
        // un rayon déjà servi par une route est inutile
        if (roads.some((r) => r.dir[0] * dir[0] + r.dir[1] * dir[1] > 0.92)) continue;
        out.push({ points: [[c[0] + dir[0] * r0, c[1] + dir[1] * r0], [c[0] + dir[0] * R * 1.3, c[1] + dir[1] * R * 1.3]], rank: P, anchoredStart: false });
      }
      break;
    }
    case "organic":
      // tracés par croissance : voir growOrganic
      break;
  }
  return { list: out, axis };
}

// =====================================================================================
// découpe des polylignes par l'enveloppe
// =====================================================================================

interface ClipInterval {
  sub: number;
  t0: number;
  t1: number;
}

/** Intervalles de chaque sous-segment de la polyligne situés dans le polygone. */
function clipToPolygon(points: readonly Vec2[], poly: readonly Vec2[]): ClipInterval[] {
  const out: ClipInterval[] = [];
  const n = poly.length;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i] as Vec2;
    const b = points[i + 1] as Vec2;
    const rx = b[0] - a[0];
    const rz = b[1] - a[1];
    const ts = [0, 1];
    for (let k = 0; k < n; k++) {
      const p = poly[k] as Vec2;
      const q = poly[(k + 1) % n] as Vec2;
      const sx = q[0] - p[0];
      const sz = q[1] - p[1];
      const den = rx * sz - rz * sx;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((p[0] - a[0]) * sz - (p[1] - a[1]) * sx) / den;
      const u = ((p[0] - a[0]) * rz - (p[1] - a[1]) * rx) / den;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
    }
    ts.sort((x, y) => x - y);
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k] as number;
      const t1 = ts[k + 1] as number;
      if (t1 - t0 < 1e-12) continue;
      const tm = (t0 + t1) / 2;
      if (pointInPolygon(poly, a[0] + rx * tm, a[1] + rz * tm)) out.push({ sub: i, t0, t1 });
    }
  }
  return out;
}

/** Morceaux continus d'une polyligne dans le polygone ; `clippedStart/End` : extrémité créée par la découpe. */
function clipPolyline(points: readonly Vec2[], poly: readonly Vec2[]): { points: Vec2[]; clippedStart: boolean; clippedEnd: boolean }[] {
  const iv = clipToPolygon(points, poly);
  const out: { points: Vec2[]; clippedStart: boolean; clippedEnd: boolean }[] = [];
  const at = (sub: number, t: number): Vec2 => {
    const a = points[sub] as Vec2;
    const b = points[sub + 1] as Vec2;
    if (t === 0) return [a[0], a[1]];
    if (t === 1) return [b[0], b[1]];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  let cur: { points: Vec2[]; clippedStart: boolean; clippedEnd: boolean } | null = null;
  let prev: ClipInterval | null = null;
  for (const it of iv) {
    const contiguous = prev !== null && ((prev.sub === it.sub && prev.t1 === it.t0) || (prev.sub + 1 === it.sub && prev.t1 === 1 && it.t0 === 0));
    if (!cur || !contiguous) {
      if (cur) {
        cur.clippedEnd = !(prev !== null && prev.sub === points.length - 2 && prev.t1 === 1);
        out.push(cur);
      }
      cur = { points: [at(it.sub, it.t0)], clippedStart: !(it.sub === 0 && it.t0 === 0), clippedEnd: false };
    }
    cur.points.push(at(it.sub, it.t1));
    prev = it;
  }
  if (cur) {
    cur.clippedEnd = !(prev !== null && prev.sub === points.length - 2 && prev.t1 === 1);
    out.push(cur);
  }
  return out;
}

// =====================================================================================
// filtrage des candidats
// =====================================================================================

interface Filter {
  st: StreetSettlement;
  env: StreetEnv;
  index: LineIndex;
  boundary: Vec2[];
  gap: (hwA: number, hwB: number) => number;
}

/** L'échantillon p (direction unitaire t) d'une rue de demi-largeur hw est-il acceptable ? */
function sampleOk(F: Filter, x: number, z: number, tx: number, tz: number, hw: number, owner: number): boolean {
  const { env } = F;
  const lim = env.sizeM / 2 - hw - 2;
  if (x < -lim || x > lim || z < -lim || z > lim) return false;
  if (env.waterDistance.sample(x, z) < hw + 2) return false;
  for (const a of env.avoid) {
    const dx = x - a.x;
    const dz = z - a.z;
    if (dx * dx + dz * dz < (a.r + hw + 2) * (a.r + hw + 2)) return false;
  }
  const g = env.heights.gradient(x, z);
  if (g[0] * g[0] + g[1] * g[1] > MAX_STREET_SLOPE * MAX_STREET_SLOPE) return false;
  const reach = hw + 6 + F.gap(hw, 4.5);
  return !F.index.visit(x, z, reach, (l) => {
    if (l.owner === owner) return false;
    const d = pointSegmentDistance(x, z, l.ax, l.az, l.bx, l.bz);
    if (l.hard) return d < hw + l.hw + 3;
    if (d >= F.gap(hw, l.hw)) return false;
    // proximité LATÉRALE seulement : un prolongement bout à bout n'est pas un parallélisme
    const dx = l.bx - l.ax;
    const dz = l.bz - l.az;
    const L2 = dx * dx + dz * dz;
    const t = L2 > 0 ? ((x - l.ax) * dx + (z - l.az) * dz) / L2 : 0;
    if (t < -0.02 || t > 1.02) return false;
    const cos = Math.abs(tx * l.ux + tz * l.uz);
    // longer une voie à moins d'une profondeur de parcelle, ou la croiser en biais
    return cos > PARALLEL_COS || (cos > SHALLOW_COS && d < hw + l.hw + 2);
  });
}

/** Découpe un candidat en tronçons acceptables (déjà échantillonnés à 2 m, recul aux bords). */
function filterCandidate(F: Filter, cand: Candidate, owner: number): Vec2[][] {
  const hw = ROAD_WIDTH_M[RANK_CLASS[cand.rank] as RoadClass] / 2;
  const pieces = clipPolyline(cand.points, F.boundary);
  const out: Vec2[][] = [];
  for (const piece of pieces) {
    if (len(piece.points) < MIN_STREET_M) continue;
    const rs = resamplePolyline(piece.points, SAMPLE_M);
    const pts = rs.points;
    const ok = new Uint8Array(pts.length);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)] as Vec2;
      const b = pts[Math.min(pts.length - 1, i + 1)] as Vec2;
      const [tx, tz] = norm(b[0] - a[0], b[1] - a[1]);
      const p = pts[i] as Vec2;
      // un ancrage (centre, route) ne se teste pas contre la voie qui l'accueille
      if (i === 0 && cand.anchoredStart && !piece.clippedStart) {
        ok[i] = 1;
        continue;
      }
      ok[i] = sampleOk(F, p[0], p[1], tx, tz, hw, owner) ? 1 : 0;
    }
    let start = -1;
    for (let i = 0; i <= pts.length; i++) {
      if (i < pts.length && ok[i]) {
        if (start < 0) start = i;
        continue;
      }
      if (start >= 0) {
        const run = pts.slice(start, i);
        // Une rue coupée à l'approche d'une route s'y raccorde (T) au lieu de s'arrêter à quelques mètres :
        // sinon un arc pris entre deux routes reste isolé et disparaît à l'élagage [lot R1, D-016].
        if (start > 0) {
          const head = roadJoin(F, run[0] as Vec2, hw);
          if (head) run.unshift(head);
        }
        if (i < pts.length) {
          const tail = roadJoin(F, run[run.length - 1] as Vec2, hw);
          if (tail) run.push(tail);
        }
        if (run.length >= 2 && len(run) >= MIN_STREET_M) out.push(simplifyCollinear(run));
        start = -1;
      }
    }
  }
  return out;
}

/** Point de raccord sur l'axe de la route la plus proche d'un bout de rue (à moins de sa garde + 4 m), ou null. */
function roadJoin(F: Filter, p: Vec2, hw: number): Vec2 | null {
  let best: Vec2 | null = null;
  let bd = Infinity;
  F.index.visit(p[0], p[1], hw + 16, (l) => {
    if (l.owner >= 0 || l.hard) return false; // routes seulement (propriétaire < 0), jamais un pont
    const dx = l.bx - l.ax;
    const dz = l.bz - l.az;
    const L2 = dx * dx + dz * dz;
    const t = L2 > 0 ? clamp(((p[0] - l.ax) * dx + (p[1] - l.az) * dz) / L2, 0, 1) : 0;
    const qx = l.ax + t * dx;
    const qz = l.az + t * dz;
    const d = Math.sqrt((p[0] - qx) * (p[0] - qx) + (p[1] - qz) * (p[1] - qz));
    if (d < bd && d <= hw + l.hw + 4) {
      bd = d;
      best = [qx, qz];
    }
    return false;
  });
  return best;
}

function indexStreet(F: Filter, pts: readonly Vec2[], hw: number, owner: number): void {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as Vec2;
    const b = pts[i] as Vec2;
    F.index.add(a[0], a[1], b[0], b[1], hw, owner);
  }
}

/**
 * Croissance organique : depuis des germes posés le long des routes (et des rues déjà
 * tracées), une rue avance par pas de 6 m ; son cap tourne un peu au hasard et s'infléchit
 * vers les courbes de niveau ; elle s'arrête à l'enveloppe, devant un obstacle, ou se raccorde
 * à une voie proche (ce qui ferme une boucle).
 */
function growOrganic(F: Filter, st: StreetSettlement, net: MutableNetwork, rng: () => number, firstOwner: number): { points: Vec2[]; rank: number }[] {
  const out: { points: Vec2[]; rank: number }[] = [];
  const f = st.target.frontageM;
  const d = st.target.depthM;
  const R = st.radiusM;
  const budget = (2.4 * R * R) / Math.max(10, d);
  const STEP = 6;
  const snap = 0.9 * d;
  let total = 0;
  let owner = firstOwner;
  interface Seed {
    p: Vec2;
    h: Vec2;
    rank: number;
    depth: number;
  }
  const seeds: Seed[] = [];
  // germes le long des voies dans l'enveloppe
  const along = (pts: readonly Vec2[], spacing: number, rank: number, depth: number) => {
    const L = len(pts);
    if (L < spacing) return;
    const rs = resamplePolyline(pts, 1);
    let next = spacing * (0.5 + 0.5 * rng());
    let side = rng() < 0.5 ? 1 : -1;
    for (let i = 1; i < rs.points.length; i++) {
      const s = rs.s[i] as number;
      if (s < next) continue;
      next += spacing * (0.8 + 0.4 * rng());
      const a = rs.points[i - 1] as Vec2;
      const p = rs.points[i] as Vec2;
      if (!pointInPolygon(F.boundary, p[0], p[1])) continue;
      const t = norm(p[0] - a[0], p[1] - a[1]);
      seeds.push({ p, h: [-t[1] * side, t[0] * side], rank, depth });
      side = -side;
    }
  };
  net.segments.forEach((s) => {
    if (s.isBridge) return;
    const pts = s.points.map((q) => [q[0], q[2]] as Vec2);
    let near = false;
    for (const q of pts) {
      const dx = q[0] - st.center[0];
      const dz = q[1] - st.center[1];
      if (dx * dx + dz * dz < R * R) near = true;
    }
    if (near) along(pts, 2.2 * f, st.primaryRank, 0);
  });
  if (seeds.length === 0) {
    // aucun accès routier : quatre départs depuis le centre
    for (let k = 0; k < 4; k++) seeds.push({ p: [st.center[0], st.center[1]], h: BEARING16[k * 4 + 2] as Vec2, rank: st.primaryRank, depth: 0 });
  }
  let cursor = 0;
  while (cursor < seeds.length && total < budget && out.length < 64) {
    const sd = seeds[cursor++] as Seed;
    const rank = sd.depth === 0 ? st.primaryRank : st.secondaryRank;
    const hw = ROAD_WIDTH_M[RANK_CLASS[rank] as RoadClass] / 2;
    const pts: Vec2[] = [[sd.p[0], sd.p[1]]];
    let h = norm(sd.h[0], sd.h[1]);
    const maxLen = (sd.depth === 0 ? 0.95 : 0.6) * R;
    let length = 0;
    let joined = false;
    const me = owner++;
    for (let k = 0; k < 200 && length < maxLen; k++) {
      const p = pts[pts.length - 1] as Vec2;
      // cap : bruit + inflexion vers les courbes de niveau
      const g = F.env.heights.gradient(p[0], p[1]);
      const gl = Math.sqrt(g[0] * g[0] + g[1] * g[1]);
      let hx = h[0];
      let hz = h[1];
      if (gl > 1e-6) {
        const ux = g[0] / gl;
        const uz = g[1] / gl;
        const along = hx * ux + hz * uz;
        const w = clamp(gl / Math.max(1e-3, F.env.grade), 0, 0.85);
        hx -= w * along * ux;
        hz -= w * along * uz;
      }
      const j = (rng() - 0.5) * 0.5;
      [hx, hz] = norm(hx - j * hz, hz + j * hx);
      h = [hx, hz];
      const q: Vec2 = [p[0] + hx * STEP, p[1] + hz * STEP];
      // l'enveloppe est-elle atteinte dans ce pas (ou juste après) ? la rue s'y termine
      const B = F.boundary;
      let hit = Infinity;
      const rx = hx * (STEP + BOUNDARY_SNAP_M);
      const rz = hz * (STEP + BOUNDARY_SNAP_M);
      for (let i = 0; i < B.length; i++) {
        const a = B[i] as Vec2;
        const b = B[(i + 1) % B.length] as Vec2;
        const sx = b[0] - a[0];
        const sz = b[1] - a[1];
        const den = rx * sz - rz * sx;
        if (Math.abs(den) < 1e-12) continue;
        const t = ((a[0] - p[0]) * sz - (a[1] - p[1]) * sx) / den;
        const u = ((a[0] - p[0]) * rz - (a[1] - p[1]) * rx) / den;
        if (t > 0 && t <= 1 && u >= 0 && u <= 1 && t < hit) hit = t;
      }
      if (hit < Infinity) {
        const e: Vec2 = [p[0] + rx * hit, p[1] + rz * hit];
        const el = hit * (STEP + BOUNDARY_SNAP_M);
        if (el > 0.5 && sampleOk(F, (p[0] + e[0]) / 2, (p[1] + e[1]) / 2, hx, hz, hw, me)) {
          pts.push(e);
          length += el;
          joined = true;
        }
        break;
      }
      // raccord à une voie proche, devant soi (jamais en revenant sur la voie de départ)
      if (k >= 2) {
        const near = F.index.nearest(q[0], q[1], snap, me);
        if (near.line && near.d < snap) {
          const ax = near.px - p[0];
          const az = near.pz - p[1];
          const al = Math.sqrt(ax * ax + az * az);
          const ahead = al > 0 ? (ax * hx + az * hz) / al : -1;
          const cosA = al > 0 ? Math.abs((ax * near.line.ux + az * near.line.uz) / al) : 1;
          if (
            al > 1 &&
            ahead > 0.5 &&
            cosA < SHALLOW_COS &&
            pointInPolygon(F.boundary, near.px, near.pz) &&
            sampleOk(F, (p[0] + near.px) / 2, (p[1] + near.pz) / 2, ax / al, az / al, hw, me)
          ) {
            pts.push([near.px, near.pz]);
            length += al;
            joined = true;
            break;
          }
        }
      }
      const mid: Vec2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      if (!sampleOk(F, mid[0], mid[1], hx, hz, hw, me) || !sampleOk(F, q[0], q[1], hx, hz, hw, me)) break;
      pts.push(q);
      length += STEP;
    }
    if (length < MIN_STREET_M || pts.length < 2) continue;
    if (!joined && length < 2 * f) continue;
    const simple = simplifyCollinear(pts);
    out.push({ points: simple, rank });
    indexStreet(F, simple, hw, me);
    total += length;
    if (sd.depth < 2) {
      // ramifications le long de la nouvelle rue
      const rs = resamplePolyline(simple, 1);
      let next = 1.8 * f * (0.7 + 0.6 * rng());
      let side = rng() < 0.5 ? 1 : -1;
      for (let i = 1; i < rs.points.length - 1; i++) {
        if ((rs.s[i] as number) < next) continue;
        next += 1.8 * f * (0.8 + 0.5 * rng());
        if (rng() < 0.45) continue;
        const a = rs.points[i - 1] as Vec2;
        const p = rs.points[i] as Vec2;
        const t = norm(p[0] - a[0], p[1] - a[1]);
        seeds.push({ p: [p[0], p[1]], h: [-t[1] * side, t[0] * side], rank: st.secondaryRank, depth: sd.depth + 1 });
        side = -side;
      }
    }
  }
  return out;
}

// =====================================================================================
// graphe planaire
// =====================================================================================

const KIND_STREET = 0;
const KIND_ROAD = 1;
const KIND_BOUNDARY = 2;

interface PSeg {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  kind: number;
  /** Rue : indice de la rue gardée ; route : indice du tronçon du réseau. */
  owner: number;
  /** Route : sous-segment de la polyligne et paramètres de début/fin sur celui-ci. */
  sub: number;
  ta: number;
  tb: number;
}

interface PEdge {
  a: number;
  b: number;
  kind: number;
  owner: number;
  sub: number;
  /** Paramètres (sur le sous-segment de route) en a et en b. */
  ta: number;
  tb: number;
  alive: boolean;
}

interface Planar {
  vx: number[];
  vz: number[];
  edges: PEdge[];
}

function planarize(segs: readonly PSeg[], sizeM: number): Planar {
  const vx: number[] = [];
  const vz: number[] = [];
  const keyOf = new Map<string, number>();
  const cellM = 1e-3;
  const vertexAt = (x: number, z: number): number => {
    const ix = Math.floor(x / cellM);
    const iz = Math.floor(z / cellM);
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        const k = keyOf.get(`${ix + dx},${iz + dz}`);
        if (k === undefined) continue;
        const ex = (vx[k] as number) - x;
        const ez = (vz[k] as number) - z;
        if (ex * ex + ez * ez <= MERGE_M * MERGE_M) return k;
      }
    const id = vx.length;
    vx.push(x);
    vz.push(z);
    const key = `${ix},${iz}`;
    if (!keyOf.has(key)) keyOf.set(key, id);
    return id;
  };
  // splits par segment
  const splits: { t: number; x: number; z: number }[][] = segs.map((s) => [
    { t: 0, x: s.ax, z: s.az },
    { t: 1, x: s.bx, z: s.bz },
  ]);
  // grille d'accélération
  const half = sizeM / 2;
  const cell = 16;
  const n = Math.max(1, Math.ceil(sizeM / cell));
  const grid = new Array<number[] | undefined>(n * n);
  const ci = (v: number) => clamp(Math.floor((v + half) / cell), 0, n - 1);
  segs.forEach((s, i) => {
    for (let r = ci(Math.min(s.az, s.bz)); r <= ci(Math.max(s.az, s.bz)); r++)
      for (let c = ci(Math.min(s.ax, s.bx)); c <= ci(Math.max(s.ax, s.bx)); c++) {
        const k = r * n + c;
        const b = grid[k];
        if (b) b.push(i);
        else grid[k] = [i];
      }
  });
  const seen = new Int32Array(segs.length).fill(-1);
  segs.forEach((s, i) => {
    const rx = s.bx - s.ax;
    const rz = s.bz - s.az;
    const lr = Math.sqrt(rx * rx + rz * rz);
    for (let r = ci(Math.min(s.az, s.bz)); r <= ci(Math.max(s.az, s.bz)); r++)
      for (let c = ci(Math.min(s.ax, s.bx)); c <= ci(Math.max(s.ax, s.bx)); c++) {
        for (const j of grid[r * n + c] ?? []) {
          if (j <= i || seen[j] === i) continue;
          seen[j] = i;
          const o = segs[j] as PSeg;
          const sx = o.bx - o.ax;
          const sz = o.bz - o.az;
          const ls = Math.sqrt(sx * sx + sz * sz);
          const den = rx * sz - rz * sx;
          if (Math.abs(den) <= 1e-12 * lr * ls || lr === 0 || ls === 0) continue;
          const qx = o.ax - s.ax;
          const qz = o.az - s.az;
          let t = (qx * sz - qz * sx) / den;
          let u = (qx * rz - qz * rx) / den;
          const et = 1e-6 / lr;
          const eu = 1e-6 / ls;
          if (t < -et || t > 1 + et || u < -eu || u > 1 + eu) continue;
          t = clamp(t, 0, 1);
          u = clamp(u, 0, 1);
          // le point exact : extrémité si l'un des paramètres est en bout, sinon intersection
          let x: number;
          let z: number;
          if (u === 0 || u === 1) {
            x = u === 0 ? o.ax : o.bx;
            z = u === 0 ? o.az : o.bz;
          } else if (t === 0 || t === 1) {
            x = t === 0 ? s.ax : s.bx;
            z = t === 0 ? s.az : s.bz;
          } else {
            x = s.ax + rx * t;
            z = s.az + rz * t;
          }
          (splits[i] as { t: number; x: number; z: number }[]).push({ t, x, z });
          (splits[j] as { t: number; x: number; z: number }[]).push({ t: u, x, z });
        }
      }
  });
  const edges: PEdge[] = [];
  const edgeKey = new Map<number, number>();
  const pending: { a: number; b: number; s: PSeg; t0: number; t1: number }[] = [];
  segs.forEach((s, i) => {
    const sp = (splits[i] as { t: number; x: number; z: number }[]).slice().sort((p, q) => p.t - q.t);
    let prevV = -1;
    let prevT = 0;
    for (const p of sp) {
      const v = vertexAt(p.x, p.z);
      if (prevV >= 0 && v !== prevV) pending.push({ a: prevV, b: v, s, t0: prevT, t1: p.t });
      if (v !== prevV) {
        prevV = v;
        prevT = p.t;
      }
    }
  });
  const V = vx.length;
  for (const p of pending) {
    const lo = Math.min(p.a, p.b);
    const hi = Math.max(p.a, p.b);
    const key = lo * V + hi;
    const s = p.s;
    const ta = s.ta + (s.tb - s.ta) * p.t0;
    const tb = s.ta + (s.tb - s.ta) * p.t1;
    const e: PEdge = { a: p.a, b: p.b, kind: s.kind, owner: s.owner, sub: s.sub, ta, tb, alive: true };
    const existing = edgeKey.get(key);
    if (existing === undefined) {
      edgeKey.set(key, edges.length);
      edges.push(e);
    } else {
      // priorité : route > rue > enveloppe
      const old = edges[existing] as PEdge;
      const prio = (k: number) => (k === KIND_ROAD ? 0 : k === KIND_STREET ? 1 : 2);
      if (prio(e.kind) < prio(old.kind)) edges[existing] = e;
    }
  }
  return { vx, vz, edges };
}

function adjacency(P: Planar, keep: (e: PEdge) => boolean): number[][] {
  const adj: number[][] = P.vx.map(() => []);
  P.edges.forEach((e, k) => {
    if (!e.alive || !keep(e)) return;
    (adj[e.a] as number[]).push(k);
    (adj[e.b] as number[]).push(k);
  });
  return adj;
}

function edgeLength(P: Planar, e: PEdge): number {
  const dx = (P.vx[e.b] as number) - (P.vx[e.a] as number);
  const dz = (P.vz[e.b] as number) - (P.vz[e.a] as number);
  return Math.sqrt(dx * dx + dz * dz);
}

/** Supprime les rues sans lien avec une route (ou un nœud fixe) et les moignons d'impasse. */
function pruneStreets(P: Planar, anchored: (v: number) => boolean): number {
  let removed = 0;
  for (let pass = 0; pass < 64; pass++) {
    let changed = false;
    // composantes (rues + routes) ; une composante sans route ni ancrage disparaît
    const adj = adjacency(P, (e) => e.kind !== KIND_BOUNDARY);
    const comp = new Int32Array(P.vx.length).fill(-1);
    const good: boolean[] = [];
    for (let v0 = 0; v0 < P.vx.length; v0++) {
      if (comp[v0] !== -1 || (adj[v0] as number[]).length === 0) continue;
      const id = good.length;
      let ok = false;
      const stack = [v0];
      comp[v0] = id;
      while (stack.length > 0) {
        const v = stack.pop() as number;
        if (anchored(v)) ok = true;
        for (const k of adj[v] as number[]) {
          const e = P.edges[k] as PEdge;
          if (e.kind === KIND_ROAD) ok = true;
          const u = e.a === v ? e.b : e.a;
          if (comp[u] === -1) {
            comp[u] = id;
            stack.push(u);
          }
        }
      }
      good.push(ok);
    }
    P.edges.forEach((e) => {
      if (e.alive && e.kind === KIND_STREET && !good[comp[e.a] as number]) {
        e.alive = false;
        removed++;
        changed = true;
      }
    });
    // moignons : impasse plus courte que STUB_M depuis un sommet de degré ≥ 3 ou une route
    const sAdj = adjacency(P, (e) => e.kind !== KIND_BOUNDARY);
    for (let v = 0; v < P.vx.length; v++) {
      const inc = sAdj[v] as number[];
      if (inc.length !== 1) continue;
      const e0 = P.edges[inc[0] as number] as PEdge;
      if (e0.kind !== KIND_STREET || anchored(v)) continue;
      // remonte la chaîne
      const chain: number[] = [inc[0] as number];
      let cur = e0.a === v ? e0.b : e0.a;
      let total = edgeLength(P, e0);
      while ((sAdj[cur] as number[]).length === 2 && !anchored(cur) && total < STUB_M) {
        const nextK = (sAdj[cur] as number[]).find((k) => k !== chain[chain.length - 1]) as number;
        const ne = P.edges[nextK] as PEdge;
        if (ne.kind !== KIND_STREET) break;
        chain.push(nextK);
        total += edgeLength(P, ne);
        cur = ne.a === cur ? ne.b : ne.a;
      }
      const endDeg = (sAdj[cur] as number[]).length;
      if (total < STUB_M && (endDeg >= 3 || anchored(cur) || (sAdj[cur] as number[]).some((k) => (P.edges[k] as PEdge).kind === KIND_ROAD))) {
        for (const k of chain) {
          (P.edges[k] as PEdge).alive = false;
          removed++;
        }
        changed = true;
      }
    }
    if (!changed) break;
  }
  return removed;
}

/** Faces bornées du 2-cœur (rues, routes, enveloppe) : îlots ; cycles négatifs internes : trous. */
function extractFaces(P: Planar): { faces: { verts: number[]; edges: number[] }[]; holes: number[][] } {
  const alive = P.edges.map((e) => e.alive);
  // 2-cœur
  const deg = new Int32Array(P.vx.length);
  P.edges.forEach((e, k) => {
    if (!alive[k]) return;
    deg[e.a] = (deg[e.a] as number) + 1;
    deg[e.b] = (deg[e.b] as number) + 1;
  });
  for (let changed = true; changed; ) {
    changed = false;
    P.edges.forEach((e, k) => {
      if (!alive[k]) return;
      if ((deg[e.a] as number) <= 1 || (deg[e.b] as number) <= 1) {
        alive[k] = false;
        deg[e.a] = (deg[e.a] as number) - 1;
        deg[e.b] = (deg[e.b] as number) - 1;
        changed = true;
      }
    });
  }
  // demi-arêtes : 2k = a->b, 2k+1 = b->a ; rotation trigonométrique par sommet
  const out: number[][] = P.vx.map(() => []);
  P.edges.forEach((e, k) => {
    if (!alive[k]) return;
    (out[e.a] as number[]).push(2 * k);
    (out[e.b] as number[]).push(2 * k + 1);
  });
  const head = (h: number) => {
    const e = P.edges[h >> 1] as PEdge;
    return h & 1 ? e.a : e.b;
  };
  const tail = (h: number) => {
    const e = P.edges[h >> 1] as PEdge;
    return h & 1 ? e.b : e.a;
  };
  const angle = new Float64Array(P.edges.length * 2);
  const pos = new Int32Array(P.edges.length * 2);
  out.forEach((list, v) => {
    for (const h of list) angle[h] = pseudoAngle((P.vx[head(h)] as number) - (P.vx[v] as number), (P.vz[head(h)] as number) - (P.vz[v] as number));
    list.sort((p, q) => (angle[p] as number) - (angle[q] as number) || p - q);
    list.forEach((h, i) => (pos[h] = i));
  });
  const visited = new Uint8Array(P.edges.length * 2);
  const faces: { verts: number[]; edges: number[] }[] = [];
  const holes: number[][] = [];
  const cycles: { verts: number[]; edges: number[]; area: number }[] = [];
  for (let h0 = 0; h0 < P.edges.length * 2; h0++) {
    if (!alive[h0 >> 1] || visited[h0]) continue;
    const verts: number[] = [];
    const edges: number[] = [];
    let h = h0;
    let guard = 0;
    while (!visited[h] && guard++ < P.edges.length * 2 + 2) {
      visited[h] = 1;
      verts.push(tail(h));
      edges.push(h >> 1);
      const v = head(h);
      const twin = h ^ 1;
      const list = out[v] as number[];
      const i = pos[twin] as number;
      h = list[(i - 1 + list.length) % list.length] as number;
    }
    let area = 0;
    for (let i = 0; i < verts.length; i++) {
      const p = verts[i] as number;
      const q = verts[(i + 1) % verts.length] as number;
      area += (P.vx[p] as number) * (P.vz[q] as number) - (P.vx[q] as number) * (P.vz[p] as number);
    }
    cycles.push({ verts, edges, area: area / 2 });
  }
  let outer = -1;
  cycles.forEach((c, i) => {
    if (c.area < 0 && (outer < 0 || c.area < (cycles[outer] as (typeof cycles)[number]).area)) outer = i;
  });
  cycles.forEach((c, i) => {
    if (c.area > 0) faces.push({ verts: c.verts, edges: c.edges });
    else if (i !== outer && c.area < 0) holes.push(c.verts);
  });
  return { faces, holes };
}

// =====================================================================================
// planification complète d'un settlement
// =====================================================================================

interface Attach {
  kind: "node" | "road" | "free";
  node: number;
  segment: number;
  sub: number;
  t: number;
  x: number;
  y: number;
  z: number;
}

function roadPointY(s: RoadSegment, sub: number, t: number): number {
  const a = s.points[sub] as Vec3;
  const b = s.points[Math.min(s.points.length - 1, sub + 1)] as Vec3;
  return a[1] + (b[1] - a[1]) * t;
}

/**
 * Trace les rues d'un settlement, les raccorde au réseau (`net` est modifié) et renvoie les
 * îlots. `rng` : tirage propre au settlement.
 */
export function planStreets(st: StreetSettlement, net: MutableNetwork, env: StreetEnv, rng: () => number): StreetPlan {
  const S = env.sizeM;
  const R = st.radiusM;
  const c = st.center;
  const boundary = st.boundary.map((p) => [p[0], p[1]] as Vec2);
  const stats = { candidates: 0, filteredM: 0, kept: 0, pruned: 0, graded: 0, junctions: 0, lengthM: 0 };

  // ---- index des voies existantes (proches du settlement)
  const index = new LineIndex(S);
  const reach2 = (R + 80) * (R + 80);
  net.segments.forEach((s, k) => {
    const hw = (net.info[k] as RoadSegmentInfo).halfWidthM;
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1] as Vec3;
      const b = s.points[i] as Vec3;
      const mx = (a[0] + b[0]) / 2 - c[0];
      const mz = (a[2] + b[2]) / 2 - c[1];
      if (mx * mx + mz * mz > reach2) continue;
      index.add(a[0], a[2], b[0], b[2], hw, -1 - k, s.isBridge);
    }
  });
  const gapM = 0.9 * st.target.depthM;
  const F: Filter = { st, env, index, boundary, gap: (a, b) => a + b + gapM };

  // ---- candidats
  const accepted: { points: Vec2[]; rank: number }[] = [];
  const { list } = layoutCandidates(st, net, env);
  list.forEach((cand, i) => {
    stats.candidates++;
    const hw = ROAD_WIDTH_M[RANK_CLASS[cand.rank] as RoadClass] / 2;
    let keptM = 0;
    for (const run of filterCandidate(F, cand, 1000 + i)) {
      accepted.push({ points: run, rank: cand.rank });
      indexStreet(F, run, hw, 1000 + i);
      keptM += len(run);
    }
    for (const piece of clipPolyline(cand.points, boundary)) stats.filteredM += len(piece.points);
    stats.filteredM -= keptM;
  });
  if (st.layout === "organic") {
    // la croissance contrôle elle-même chaque pas (milieu et extrémité) avec le même filtre
    const grown = growOrganic(F, st, net, rng, 100000);
    stats.candidates += grown.length;
    for (const g of grown) accepted.push({ points: g.points, rank: g.rank });
  }

  // ---- graphe planaire : rues, routes dans l'enveloppe, enveloppe
  const segs: PSeg[] = [];
  accepted.forEach((a, k) => {
    for (let i = 1; i < a.points.length; i++) {
      const p = a.points[i - 1] as Vec2;
      const q = a.points[i] as Vec2;
      segs.push({ ax: p[0], az: p[1], bx: q[0], bz: q[1], kind: KIND_STREET, owner: k, sub: i - 1, ta: 0, tb: 1 });
    }
  });
  net.segments.forEach((s, k) => {
    const pts = s.points.map((p) => [p[0], p[2]] as Vec2);
    for (const iv of clipToPolygon(pts, boundary)) {
      const a = pts[iv.sub] as Vec2;
      const b = pts[iv.sub + 1] as Vec2;
      const at = (t: number): Vec2 => (t === 0 ? [a[0], a[1]] : t === 1 ? [b[0], b[1]] : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      const p = at(iv.t0);
      const q = at(iv.t1);
      segs.push({ ax: p[0], az: p[1], bx: q[0], bz: q[1], kind: KIND_ROAD, owner: k, sub: iv.sub, ta: iv.t0, tb: iv.t1 });
    }
  });
  for (let i = 0; i < boundary.length; i++) {
    const p = boundary[i] as Vec2;
    const q = boundary[(i + 1) % boundary.length] as Vec2;
    segs.push({ ax: p[0], az: p[1], bx: q[0], bz: q[1], kind: KIND_BOUNDARY, owner: -1, sub: i, ta: 0, tb: 1 });
  }
  const P = planarize(segs, S);

  // ---- ancrages : nœuds existants proches, sommets sur une route
  const nodeNear = (x: number, z: number): number => {
    let best = -1;
    let bd = SNAP_M * SNAP_M;
    net.nodes.forEach((nd, k) => {
      const dx = nd.position[0] - x;
      const dz = nd.position[2] - z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= bd) {
        bd = d2;
        best = k;
      }
    });
    return best;
  };
  const onRoad = new Int32Array(P.vx.length).fill(-1);
  P.edges.forEach((e, k) => {
    if (e.kind !== KIND_ROAD) return;
    if ((onRoad[e.a] as number) < 0) onRoad[e.a] = k;
    if ((onRoad[e.b] as number) < 0) onRoad[e.b] = k;
  });
  const nodeAt = P.vx.map((x, v) => nodeNear(x, P.vz[v] as number));
  const anchored = (v: number) => (nodeAt[v] as number) >= 0 || (onRoad[v] as number) >= 0;
  stats.pruned += pruneStreets(P, anchored);

  // ---- chaînes de rues (entre sommets d'extrémité)
  const buildChains = () => {
    const adj = adjacency(P, (e) => e.kind === KIND_STREET);
    const isEnd = (v: number) => (adj[v] as number[]).length !== 2 || anchored(v);
    const used = new Uint8Array(P.edges.length);
    const chains: { verts: number[]; edges: number[]; rank: number }[] = [];
    const walk = (v0: number, k0: number) => {
      const verts = [v0];
      const edges: number[] = [];
      let v = v0;
      let k = k0;
      let rank = 0;
      for (;;) {
        used[k] = 1;
        edges.push(k);
        const e = P.edges[k] as PEdge;
        rank = Math.max(rank, accepted[e.owner]?.rank ?? 0);
        v = e.a === v ? e.b : e.a;
        verts.push(v);
        if (isEnd(v) || v === v0) break;
        const nk = (adj[v] as number[]).find((x) => !used[x]);
        if (nk === undefined) break;
        k = nk;
      }
      chains.push({ verts, edges, rank });
    };
    for (let v = 0; v < P.vx.length; v++) {
      if (!isEnd(v)) continue;
      for (const k of adj[v] as number[]) if (!used[k]) walk(v, k);
    }
    // boucles isolées sans extrémité (impossibles après élagage, gardées par sûreté)
    P.edges.forEach((e, k) => {
      if (e.alive && e.kind === KIND_STREET && !used[k]) walk(e.a, k);
    });
    return chains;
  };

  // ---- résolution des ancrages (accrochage aux sommets de route à moins de SNAP_M)
  const attachOf = (v: number): Attach => {
    const x = P.vx[v] as number;
    const z = P.vz[v] as number;
    const nk = nodeAt[v] as number;
    if (nk >= 0) {
      const nd = net.nodes[nk] as RoadNode;
      return { kind: "node", node: nk, segment: -1, sub: -1, t: 0, x: nd.position[0], y: nd.position[1], z: nd.position[2] };
    }
    const ek = onRoad[v] as number;
    if (ek >= 0) {
      const e = P.edges[ek] as PEdge;
      const seg = net.segments[e.owner] as RoadSegment;
      let sub = e.sub;
      let t = e.a === v ? e.ta : e.tb;
      const a = seg.points[sub] as Vec3;
      const b = seg.points[sub + 1] as Vec3;
      const L = Math.sqrt((b[0] - a[0]) * (b[0] - a[0]) + (b[2] - a[2]) * (b[2] - a[2]));
      if (t * L <= SNAP_M) t = 0;
      else if ((1 - t) * L <= SNAP_M) t = 1;
      if (t === 1 && sub + 1 < seg.points.length - 1) {
        sub += 1;
        t = 0;
      }
      const last = seg.points.length - 1;
      if ((sub === 0 && t === 0) || (sub >= last - 1 && t === 1)) {
        const id = sub === 0 && t === 0 ? seg.from : seg.to;
        const k = net.nodes.findIndex((n) => n.id === id);
        if (k >= 0) {
          const nd = net.nodes[k] as RoadNode;
          return { kind: "node", node: k, segment: -1, sub: -1, t: 0, x: nd.position[0], y: nd.position[1], z: nd.position[2] };
        }
      }
      const p0 = seg.points[sub] as Vec3;
      const p1 = seg.points[Math.min(last, sub + 1)] as Vec3;
      return {
        kind: "road",
        node: -1,
        segment: e.owner,
        sub,
        t,
        x: t === 0 ? p0[0] : p0[0] + (p1[0] - p0[0]) * t,
        y: roadPointY(seg, sub, t),
        z: t === 0 ? p0[2] : p0[2] + (p1[2] - p0[2]) * t,
      };
    }
    return { kind: "free", node: -1, segment: -1, sub: -1, t: 0, x, y: env.heights.sample(x, z), z };
  };

  // ---- altimétrie (retrait des rues incompatibles avec la pente limite)
  const g = env.grade;
  interface ChainGeo {
    verts: number[];
    edges: number[];
    rank: number;
    pts: Vec2[];
    s: Float64Array;
    L: number;
  }
  let chains: ChainGeo[] = [];
  let attach: Attach[] = [];
  let chainEnds: [number, number][] = [];
  let y = new Float64Array(0);
  let profiles: Float64Array[] = [];
  let settled = false;
  for (let iter = 0; iter < 200; iter++) {
    const raw = buildChains();
    attach = [];
    const attachIdx = new Int32Array(P.vx.length).fill(-1);
    const endOf = (v: number): number => {
      if ((attachIdx[v] as number) < 0) {
        attachIdx[v] = attach.length;
        attach.push(attachOf(v));
      }
      return attachIdx[v] as number;
    };
    chains = raw.map((ch) => {
      const a0 = endOf(ch.verts[0] as number);
      const a1 = endOf(ch.verts[ch.verts.length - 1] as number);
      const pts: Vec2[] = ch.verts.map((v) => [P.vx[v] as number, P.vz[v] as number] as Vec2);
      const A = attach[a0] as Attach;
      const B = attach[a1] as Attach;
      pts[0] = [A.x, A.z];
      pts[pts.length - 1] = [B.x, B.z];
      const rs = resamplePolyline(simplifyCollinear(pts), Math.min(4, env.heights.spacingX));
      // abscisses par cordes cumulées : c'est ce que mesure l'invariant de pente
      const s = new Float64Array(rs.points.length);
      for (let i = 1; i < rs.points.length; i++) {
        const p = rs.points[i - 1] as Vec2;
        const q = rs.points[i] as Vec2;
        s[i] = (s[i - 1] as number) + Math.sqrt((q[0] - p[0]) * (q[0] - p[0]) + (q[1] - p[1]) * (q[1] - p[1]));
      }
      return { verts: ch.verts, edges: ch.edges, rank: ch.rank, pts: rs.points, s, L: s[s.length - 1] as number };
    });
    const cEnds: [number, number][] = chains.map((ch) => [attachIdx[ch.verts[0] as number] as number, attachIdx[ch.verts[ch.verts.length - 1] as number] as number]);
    chainEnds = cEnds;
    const nA = attach.length;
    const fixed = new Uint8Array(nA);
    y = new Float64Array(nA);
    attach.forEach((a, i) => {
      y[i] = a.y;
      if (a.kind !== "free") fixed[i] = 1;
    });
    const adjC: number[][] = attach.map(() => []);
    chains.forEach((_ch, k) => {
      const [p, q] = cEnds[k] as [number, number];
      (adjC[p] as number[]).push(k);
      if (q !== p) (adjC[q] as number[]).push(k);
    });
    const envelope = (sign: number): Float64Array => {
      // sign = +1 : borne haute min(y + g·d) ; sign = −1 : −borne basse
      const dist = new Float64Array(nA).fill(Infinity);
      const heap = new MinHeap(Math.max(8, nA));
      for (let i = 0; i < nA; i++)
        if (fixed[i]) {
          dist[i] = sign * (y[i] as number);
          heap.push(i, dist[i] as number);
        }
      while (heap.size > 0) {
        const dk = heap.peekKey();
        const v = heap.pop();
        if (dk > (dist[v] as number)) continue;
        for (const k of adjC[v] as number[]) {
          const [p, q] = cEnds[k] as [number, number];
          const u = p === v ? q : p;
          const nd = dk + g * (chains[k] as ChainGeo).L;
          if (nd < (dist[u] as number) - 1e-12) {
            dist[u] = nd;
            heap.push(u, nd);
          }
        }
      }
      return dist;
    };
    let bad = -1;
    let worstGap = 1e-6;
    let up = envelope(1);
    let lo = envelope(-1);
    for (let i = 0; i < nA; i++) {
      const gap = -(lo[i] as number) - (up[i] as number);
      if (gap > worstGap) {
        worstGap = gap;
        bad = i;
      }
    }
    let drop = -1;
    if (bad >= 0) {
      let steep = -1;
      for (const k of adjC[bad] as number[]) {
        const [p, q] = cEnds[k] as [number, number];
        const ch = chains[k] as ChainGeo;
        const v = Math.abs((y[p] as number) - (y[q] as number)) / Math.max(1e-6, ch.L);
        if (v > steep) {
          steep = v;
          drop = k;
        }
      }
    } else {
      // cotes des extrémités libres, une à une, dans l'enveloppe des cotes fixées
      const order: number[] = [];
      for (let i = 0; i < nA; i++) if (!fixed[i]) order.push(i);
      for (const i of order) {
        const hi = up[i] as number;
        const lw = -(lo[i] as number);
        y[i] = hi < Infinity ? clamp(y[i] as number, lw, hi) : (y[i] as number);
        fixed[i] = 1;
        up = envelope(1);
        lo = envelope(-1);
      }
      // profils et terrassement
      profiles = [];
      let worst = -1;
      let worstCut = MAX_EARTHWORK_M;
      chains.forEach((ch, k) => {
        const [p, q] = cEnds[k] as [number, number];
        const target = new Float64Array(ch.pts.length);
        ch.pts.forEach((pt, i) => (target[i] = env.heights.sample(pt[0], pt[1])));
        let prof = fitGradeProfile(ch.s, target, g, y[p] as number, y[q] as number);
        if (!prof) {
          prof = new Float64Array(ch.pts.length);
          for (let i = 0; i < ch.pts.length; i++) prof[i] = (y[p] as number) + (((y[q] as number) - (y[p] as number)) * (ch.s[i] as number)) / Math.max(1e-9, ch.L);
        }
        let cut = 0;
        for (let i = 0; i < ch.pts.length; i++) cut = Math.max(cut, Math.abs((prof[i] as number) - (target[i] as number)));
        if (cut > worstCut) {
          worstCut = cut;
          worst = k;
        }
        profiles.push(prof);
      });
      if (worst < 0) {
        settled = true;
        break;
      }
      drop = worst;
    }
    if (drop < 0) break;
    for (const k of (chains[drop] as ChainGeo).edges) {
      (P.edges[k] as PEdge).alive = false;
      stats.graded++;
    }
    stats.pruned += pruneStreets(P, anchored);
    chains = [];
    profiles = [];
  }
  if (!settled) {
    // altimétrie irréductible : aucune rue n'est gardée
    P.edges.forEach((e) => {
      if (e.alive && e.kind === KIND_STREET) {
        e.alive = false;
        stats.graded++;
      }
    });
    chains = [];
    profiles = [];
    chainEnds = [];
  }

  // ---- îlots
  const { faces, holes } = extractFaces(P);
  const blocks: Block[] = [];
  for (const fc of faces) {
    const polygon: Vec2[] = fc.verts.map((v) => [P.vx[v] as number, P.vz[v] as number] as Vec2);
    const area = signedArea(polygon);
    if (area < 30) continue;
    // direction dominante (moyenne des directions doublées pondérées par la longueur)
    let A = 0;
    let Bq = 0;
    let frontage = 0;
    for (const k of fc.edges) {
      const e = P.edges[k] as PEdge;
      if (e.kind === KIND_BOUNDARY) continue;
      const dx = (P.vx[e.b] as number) - (P.vx[e.a] as number);
      const dz = (P.vz[e.b] as number) - (P.vz[e.a] as number);
      const l = Math.sqrt(dx * dx + dz * dz);
      if (l <= 0) continue;
      A += (dx * dx - dz * dz) / l;
      Bq += (2 * dx * dz) / l;
      frontage += l;
    }
    if (A === 0 && Bq === 0) {
      for (const k of fc.edges) {
        const e = P.edges[k] as PEdge;
        const dx = (P.vx[e.b] as number) - (P.vx[e.a] as number);
        const dz = (P.vz[e.b] as number) - (P.vz[e.a] as number);
        const l = Math.sqrt(dx * dx + dz * dz);
        if (l <= 0) continue;
        A += (dx * dx - dz * dz) / l;
        Bq += (2 * dx * dz) / l;
      }
    }
    const m = Math.sqrt(A * A + Bq * Bq) || 1;
    const c2 = A / m;
    const s2 = Bq / m;
    const ch = Math.sqrt(Math.max(0, (1 + c2) / 2));
    const sh = (s2 < 0 ? -1 : 1) * Math.sqrt(Math.max(0, (1 - c2) / 2));
    const dir = norm(ch, sh);
    // place : îlot central du plan radial, tout entier dans l'anneau de la place (marge 30 %)
    let reach = 0;
    for (const p of polygon) reach = Math.max(reach, Math.sqrt((p[0] - c[0]) * (p[0] - c[0]) + (p[1] - c[1]) * (p[1] - c[1])));
    // Le centre est souvent un nœud où convergent les routes : les quartiers de place qu'elles découpent
    // l'ont pour sommet au lieu de le contenir [lot R1, D-016].
    let touch = Infinity;
    for (const p of polygon) touch = Math.min(touch, Math.sqrt((p[0] - c[0]) * (p[0] - c[0]) + (p[1] - c[1]) * (p[1] - c[1])));
    const plaza = st.layout === "radial" && (pointInPolygon(polygon, c[0], c[1]) || touch < 0.5) && reach <= 1.3 * plazaRadius(R);
    blocks.push({ polygon, dir, plaza, frontageM: frontage });
  }
  const holePolys = holes.map((h) => h.map((v) => [P.vx[v] as number, P.vz[v] as number] as Vec2));

  // ---- raccord au réseau : coupe des routes, nœuds, tronçons de rue
  // une boucle courte qui revient à son point de départ n'apporte rien (et ne relie rien)
  const keepChain = chains.map((ch, k) => {
    const [ia, ib] = chainEnds[k] as [number, number];
    return !(ia === ib && ch.L < 2 * MIN_STREET_M);
  });
  const usedAttach = new Uint8Array(attach.length);
  chains.forEach((_ch, k) => {
    if (!keepChain[k]) return;
    const [ia, ib] = chainEnds[k] as [number, number];
    usedAttach[ia] = 1;
    usedAttach[ib] = 1;
  });
  const nodeOfAttach: string[] = attach.map(() => "");
  // nœuds libres
  attach.forEach((a, i) => {
    if (!usedAttach[i]) return;
    if (a.kind === "node") nodeOfAttach[i] = (net.nodes[a.node] as RoadNode).id;
    else if (a.kind === "free") {
      const id = uniqueId(net, `${st.id}-junction`);
      net.nodes.push({ id, kind: "junction", position: [a.x, y[i] as number, a.z] });
      nodeOfAttach[i] = id;
      stats.junctions++;
    }
  });
  // coupes des routes, tronçon par tronçon (par position croissante sur la polyligne)
  const bySegment = new Map<number, number[]>();
  const roadAttach: number[] = [];
  attach.forEach((a, i) => {
    if (a.kind !== "road" || !usedAttach[i]) return;
    const l = bySegment.get(a.segment);
    if (l) l.push(i);
    else {
      bySegment.set(a.segment, [i]);
      roadAttach.push(a.segment);
    }
  });
  roadAttach.sort((p, q) => p - q);
  for (const segIdx of roadAttach) {
    const list = (bySegment.get(segIdx) as number[]).slice().sort((p, q) => {
      const A = attach[p] as Attach;
      const B = attach[q] as Attach;
      return A.sub - B.sub || A.t - B.t || p - q;
    });
    const seg = net.segments[segIdx] as RoadSegment;
    const info = net.info[segIdx] as RoadSegmentInfo;
    // points de coupe (fusion des coupes confondues)
    const cuts: { sub: number; t: number; id: string; pos: Vec3 }[] = [];
    for (const i of list) {
      const a = attach[i] as Attach;
      const prev = cuts[cuts.length - 1];
      if (prev && prev.sub === a.sub && Math.abs(prev.t - a.t) < 1e-12) {
        nodeOfAttach[i] = prev.id;
        continue;
      }
      const id = uniqueId(net, `${st.id}-junction`);
      const pos: Vec3 = [a.x, a.y, a.z];
      net.nodes.push({ id, kind: "junction", position: pos });
      nodeOfAttach[i] = id;
      cuts.push({ sub: a.sub, t: a.t, id, pos });
      stats.junctions++;
    }
    // découpe de la polyligne
    const pieces: { from: string; to: string; points: Vec3[] }[] = [];
    let from = seg.from;
    let current: Vec3[] = [seg.points[0] as Vec3];
    let cutK = 0;
    for (let i = 0; i < seg.points.length - 1; i++) {
      while (cutK < cuts.length && (cuts[cutK] as (typeof cuts)[number]).sub === i) {
        const cu = cuts[cutK] as (typeof cuts)[number];
        if (cu.t > 0) current.push(cu.pos);
        pieces.push({ from, to: cu.id, points: current });
        from = cu.id;
        current = [cu.pos];
        cutK++;
      }
      current.push(seg.points[i + 1] as Vec3);
    }
    pieces.push({ from, to: seg.to, points: current });
    // une coupe à t = 0 sur le sous-segment i laisse le point i en double : on l'ôte
    for (const pc of pieces) {
      const clean: Vec3[] = [];
      for (const p of pc.points) {
        const l = clean[clean.length - 1];
        if (l && l[0] === p[0] && l[2] === p[2]) continue;
        clean.push(p);
      }
      pc.points = clean.length >= 2 ? clean : [clean[0] as Vec3, clean[0] as Vec3];
    }
    pieces.forEach((pc, k) => {
      if (k === 0) {
        net.segments[segIdx] = { ...seg, from: pc.from, to: pc.to, points: pc.points };
        return;
      }
      const id = uniqueId(net, seg.id);
      net.segments.push({ ...seg, id, from: pc.from, to: pc.to, points: pc.points });
      net.info.push({ halfWidthM: info.halfWidthM, route: info.route });
      net.street.push(net.street[segIdx] as boolean);
    });
  }
  // tronçons de rue
  const added: number[] = [];
  chains.forEach((ch, k) => {
    const prof = profiles[k] as Float64Array;
    const [ia, ib] = chainEnds[k] as [number, number];
    if (!keepChain[k]) return;
    const cls = RANK_CLASS[ch.rank] as RoadClass;
    const pts: Vec3[] = ch.pts.map((p, i) => [p[0], prof[i] as number, p[1]] as Vec3);
    const A = attach[ia] as Attach;
    const B = attach[ib] as Attach;
    pts[0] = [A.x, y[ia] as number, A.z];
    pts[pts.length - 1] = [B.x, y[ib] as number, B.z];
    const id = uniqueId(net, `${st.id}-street`);
    net.segments.push({
      id,
      from: nodeOfAttach[ia] as string,
      to: nodeOfAttach[ib] as string,
      roadClass: cls,
      widthM: ROAD_WIDTH_M[cls],
      points: pts,
      materialId: net.materialId,
      isBridge: false,
    });
    net.info.push({ halfWidthM: ROAD_WIDTH_M[cls] / 2, route: -1 });
    net.street.push(true);
    added.push(net.segments.length - 1);
    stats.kept++;
    stats.lengthM += ch.L;
  });
  return { blocks, holes: holePolys, segments: added, stats };
}

// =====================================================================================
// terrassement et peinture
// =====================================================================================

/**
 * Terrassement sous les rues : même règle que les routes (plein jusqu'à demi-largeur + 1,42
 * pas, talus au-delà), sans jamais toucher un sommet de l'emprise d'une route principale ni
 * l'eau. La rue la plus proche l'emporte.
 */
export function terraceStreets(heights: Field2D, waterMask: Uint8Array, segments: readonly RoadSegment[], info: readonly RoadSegmentInfo[], street: readonly boolean[], range: [number, number]): void {
  const N = heights.cols * heights.rows;
  const sp = heights.spacingX;
  const fallMax = 4 * sp + 8;
  const protectedV = new Uint8Array(N);
  const bestE = new Float64Array(N).fill(Infinity);
  const bestY = new Float64Array(N);
  const touched: number[] = [];
  const visit = (k: number, reach: number, fn: (v: number, e: number, yy: number) => void) => {
    const s = segments[k] as RoadSegment;
    const hw = (info[k] as RoadSegmentInfo).halfWidthM;
    const rFull = hw + DIAG * sp;
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1] as Vec3;
      const b = s.points[i] as Vec3;
      const c0 = Math.max(0, Math.floor(heights.gridX(Math.min(a[0], b[0]) - rFull - reach)));
      const c1 = Math.min(heights.cols - 1, Math.ceil(heights.gridX(Math.max(a[0], b[0]) + rFull + reach)));
      const r0 = Math.max(0, Math.floor(heights.gridZ(Math.min(a[2], b[2]) - rFull - reach)));
      const r1 = Math.min(heights.rows - 1, Math.ceil(heights.gridZ(Math.max(a[2], b[2]) + rFull + reach)));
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
          if (e >= reach) continue;
          fn(r * heights.cols + c, e, a[1] + (b[1] - a[1]) * t);
        }
      }
    }
  };
  segments.forEach((s, k) => {
    if (street[k] || s.isBridge) return;
    visit(k, 1e-9, (v, e) => {
      if (e <= 0) protectedV[v] = 1;
    });
  });
  segments.forEach((s, k) => {
    if (!street[k] || s.isBridge) return;
    visit(k, fallMax, (v, e, yy) => {
      if (e < (bestE[v] as number)) {
        if ((bestE[v] as number) === Infinity) touched.push(v);
        bestE[v] = e;
        bestY[v] = yy;
      }
    });
  });
  touched.sort((p, q) => p - q);
  for (const v of touched) {
    if (waterMask[v] !== WATER_LAND || protectedV[v]) continue;
    const h = heights.data[v] as number;
    const delta = (bestY[v] as number) - h;
    const e = bestE[v] as number;
    const fall = clamp(1.5 * Math.abs(delta), 1.5 * sp, fallMax);
    const w = e <= 0 ? 1 : 1 - smoothstep(0, fall, e);
    heights.data[v] = clamp(h + delta * w, range[0], range[1]);
  }
}

/** Sommets dans l'emprise pleine (demi-largeur + 1,42 pas) d'un tronçon hors pont. */
export function roadFootprintVertices(heights: Field2D, segments: readonly RoadSegment[], info: readonly RoadSegmentInfo[]): Uint8Array {
  const N = heights.cols * heights.rows;
  const out = new Uint8Array(N);
  const sp = heights.spacingX;
  segments.forEach((s, k) => {
    if (s.isBridge) return;
    const rFull = (info[k] as RoadSegmentInfo).halfWidthM + DIAG * sp;
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1] as Vec3;
      const b = s.points[i] as Vec3;
      const c0 = Math.max(0, Math.floor(heights.gridX(Math.min(a[0], b[0]) - rFull)));
      const c1 = Math.min(heights.cols - 1, Math.ceil(heights.gridX(Math.max(a[0], b[0]) + rFull)));
      const r0 = Math.max(0, Math.floor(heights.gridZ(Math.min(a[2], b[2]) - rFull)));
      const r1 = Math.min(heights.rows - 1, Math.ceil(heights.gridZ(Math.max(a[2], b[2]) + rFull)));
      for (let r = r0; r <= r1; r++)
        for (let c = c0; c <= c1; c++) {
          const v = r * heights.cols + c;
          if (out[v]) continue;
          if (pointSegmentDistance(heights.worldX(c), heights.worldZ(r), a[0], a[2], b[0], b[2]) <= rFull) out[v] = 1;
        }
    }
  });
  return out;
}

/** Peint la couche de chaussée sous les rues (couverture 1D exacte du texel), somme 255. */
export function paintStreets(splat: Uint8Array, layers: Terrain["layers"], splatResolution: number, sizeM: number, segments: readonly RoadSegment[], info: readonly RoadSegmentInfo[], street: readonly boolean[], layer: number): void {
  if (layer < 0) return;
  const n = splatResolution;
  const L = layers.length;
  const ts = sizeM / n;
  const e = ts / 2;
  const half = sizeM / 2;
  const cover = new Float32Array(n * n);
  let any = false;
  segments.forEach((s, k) => {
    if (!street[k] || s.isBridge) return;
    any = true;
    const hw = (info[k] as RoadSegmentInfo).halfWidthM;
    const reach = hw + e;
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1] as Vec3;
      const b = s.points[i] as Vec3;
      const c0 = clamp(Math.floor((Math.min(a[0], b[0]) - reach + half) / ts), 0, n - 1);
      const c1 = clamp(Math.floor((Math.max(a[0], b[0]) + reach + half) / ts), 0, n - 1);
      const r0 = clamp(Math.floor((Math.min(a[2], b[2]) - reach + half) / ts), 0, n - 1);
      const r1 = clamp(Math.floor((Math.max(a[2], b[2]) + reach + half) / ts), 0, n - 1);
      for (let r = r0; r <= r1; r++) {
        const z = -half + (r + 0.5) * ts;
        for (let c = c0; c <= c1; c++) {
          const x = -half + (c + 0.5) * ts;
          const d = pointSegmentDistance(x, z, a[0], a[2], b[0], b[2]);
          const cov = Math.max(0, Math.min(d + hw, e) - Math.max(d - hw, -e)) / (2 * e);
          const ti = r * n + c;
          if (cov > (cover[ti] as number)) cover[ti] = cov;
        }
      }
    }
  });
  if (!any) return;
  const work = new Float64Array(L);
  for (let t = 0; t < n * n; t++) {
    const cv = cover[t] as number;
    if (cv <= 0) continue;
    for (let k = 0; k < L; k++) work[k] = (splat[t * L + k] as number) * (1 - cv);
    work[layer] = (work[layer] as number) + 255 * cv;
    quantizeTo255(work, splat, t * L);
  }
}

/** Rang de rue (0 path … 3 highway) d'un settlement, plancher compris. */
export function streetRanks(importance: number, minRank: number): { primary: number; secondary: number } {
  const primary = Math.max(minRank, importance >= 3 ? ROAD_CLASS_RANK.road : importance >= 1 ? ROAD_CLASS_RANK.track : ROAD_CLASS_RANK.path);
  const secondary = Math.max(minRank, importance >= 3 ? ROAD_CLASS_RANK.track : importance >= 2 ? ROAD_CLASS_RANK.track : ROAD_CLASS_RANK.path);
  return { primary, secondary };
}
