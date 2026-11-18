/**
 * Îlots -> parcelles -> plateformes — ARCHITECTURE.md §3.1, étape 6.
 *
 *  - `clipHalfPlane` : découpe d'un polygone simple (concave admis) par un demi-plan
 *    (Sutherland–Hodgman). Un morceau concave peut contenir des « ponts » d'aire nulle le long
 *    de la droite de coupe : l'aire reste exacte et les tests d'inclusion (`rectInPolygon`)
 *    restent justes, ce qui suffit aux parcelles.
 *  - `subdivideBlock` : découpe récursive par boîtes orientées (Vanegas et al., 2012) dans le
 *    repère de la rue dominante de l'îlot, jusqu'à la taille de parcelle visée par le kit.
 *  - `PadGrid` : aplanissement du terrain sous les emprises, avec verrous (routes, rues,
 *    plateformes déjà posées) : un sommet verrouillé n'est jamais déplacé, une plateforme
 *    s'appuie sur eux ou est refusée.
 *
 * PUR et DÉTERMINISTE : aucune E/S, aucun aléa hors du `rng` fourni, aucune fonction
 * transcendante (`tanDeg` est une série rationnelle).
 */
import type { Vec2 } from "@terraloom/contracts";
import { convexPolygon, cross, segmentsIntersect, signedArea, type Shape2D } from "../core/geometry";
import type { Field2D } from "../core/field";
import { WATER_LAND } from "../stages/hydrology";
import { clamp, smoothstep } from "../stages/terrain";
import { applyYaw, type Yaw } from "./building-grammar";

// =====================================================================================
// trigonométrie sans fonction transcendante
// =====================================================================================

const PI = 3.141592653589793;

/** sin et cos (x en radians, |x| ≤ π/2) par séries de Taylor tronquées (erreur < 1e-15). */
function sinCosSeries(x: number): [number, number] {
  const x2 = x * x;
  let s = x;
  let c = 1;
  let ts = x;
  let tc = 1;
  for (let k = 1; k <= 12; k++) {
    ts *= -x2 / ((2 * k) * (2 * k + 1));
    tc *= -x2 / ((2 * k - 1) * (2 * k));
    s += ts;
    c += tc;
  }
  return [s, c];
}

/** tan(deg) pour deg ∈ [0, 89,9], sans Math.tan (série déterministe). */
export function tanDeg(deg: number): number {
  const d = clamp(deg, 0, 89.9);
  const [s, c] = sinCosSeries((d * PI) / 180);
  return s / c;
}

// =====================================================================================
// polygones
// =====================================================================================

/** Centre de gravité d'un polygone (aire non nulle), sinon moyenne des sommets. */
export function polygonCentroid(points: readonly Vec2[]): Vec2 {
  let a = 0;
  let cx = 0;
  let cz = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const p = points[i] as Vec2;
    const q = points[(i + 1) % n] as Vec2;
    const w = p[0] * q[1] - q[0] * p[1];
    a += w;
    cx += (p[0] + q[0]) * w;
    cz += (p[1] + q[1]) * w;
  }
  if (Math.abs(a) < 1e-12) {
    let sx = 0;
    let sz = 0;
    for (const p of points) {
      sx += p[0];
      sz += p[1];
    }
    return [sx / Math.max(1, n), sz / Math.max(1, n)];
  }
  return [cx / (3 * a), cz / (3 * a)];
}

/**
 * Garde la partie du polygone où nx·x + nz·z ≤ d (Sutherland–Hodgman). Renvoie [] si
 * le résultat est vide ou d'aire négligeable.
 */
export function clipHalfPlane(points: readonly Vec2[], nx: number, nz: number, d: number): Vec2[] {
  const out: Vec2[] = [];
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const p = points[i] as Vec2;
    const q = points[(i + 1) % n] as Vec2;
    const fp = nx * p[0] + nz * p[1] - d;
    const fq = nx * q[0] + nz * q[1] - d;
    if (fp <= 0) out.push([p[0], p[1]]);
    if ((fp < 0 && fq > 0) || (fp > 0 && fq < 0)) {
      const t = fp / (fp - fq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  // sommets consécutifs confondus
  const clean: Vec2[] = [];
  for (const p of out) {
    const last = clean[clean.length - 1];
    if (!last || Math.abs(last[0] - p[0]) > 1e-9 || Math.abs(last[1] - p[1]) > 1e-9) clean.push(p);
  }
  if (clean.length > 1) {
    const f = clean[0] as Vec2;
    const l = clean[clean.length - 1] as Vec2;
    if (Math.abs(f[0] - l[0]) <= 1e-9 && Math.abs(f[1] - l[1]) <= 1e-9) clean.pop();
  }
  if (clean.length < 3 || Math.abs(signedArea(clean)) < 1e-6) return [];
  return clean;
}

/** Étendue [min, max] du polygone projeté sur l'axe unitaire (ux, uz). */
export function projectExtent(points: readonly Vec2[], ux: number, uz: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of points) {
    const v = p[0] * ux + p[1] * uz;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

/** Point dans un polygone (pair-impair). */
function inside(points: readonly Vec2[], x: number, z: number): boolean {
  let c = false;
  const n = points.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = points[i] as Vec2;
    const b = points[j] as Vec2;
    if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/**
 * Le quadrilatère convexe `corners` est-il dans le polygone ? Tous ses sommets dedans et
 * aucun bord du polygone ne coupe ses côtés (contact compris : test conservateur).
 */
export function rectInPolygon(corners: readonly Vec2[], poly: readonly Vec2[]): boolean {
  for (const c of corners) if (!inside(poly, c[0], c[1])) return false;
  const n = poly.length;
  const m = corners.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i] as Vec2;
    const b = poly[(i + 1) % n] as Vec2;
    if (a[0] === b[0] && a[1] === b[1]) continue;
    for (let k = 0; k < m; k++) {
      const c = corners[k] as Vec2;
      const d = corners[(k + 1) % m] as Vec2;
      if (segmentsIntersect(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1])) return false;
    }
  }
  // un sommet du polygone strictement dans le rectangle (encoche) l'invalide aussi
  for (const p of poly) {
    let inRect = true;
    for (let k = 0; k < m; k++) {
      const c = corners[k] as Vec2;
      const d = corners[(k + 1) % m] as Vec2;
      if (cross(c[0], c[1], d[0], d[1], p[0], p[1]) <= 0) {
        inRect = false;
        break;
      }
    }
    if (inRect) return false;
  }
  return true;
}

/** Sommets (aire positive dans le repère (x, z)) d'un rectangle local [x0, x1] × [z0, z1] posé en (cx, cz) avec le lacet `yaw`. */
export function frameRectCorners(cx: number, cz: number, yaw: Yaw, x0: number, x1: number, z0: number, z1: number): Vec2[] {
  const pts: Vec2[] = [
    [x0, z0],
    [x1, z0],
    [x1, z1],
    [x0, z1],
  ];
  return pts.map(([lx, lz]) => {
    const [x, z] = applyYaw(yaw, lx, lz);
    return [cx + x, cz + z] as Vec2;
  });
}

/** Emprise (forme d'occupation) d'un rectangle local orienté par `yaw`. */
export function frameRectShape(cx: number, cz: number, yaw: Yaw, x0: number, x1: number, z0: number, z1: number): Shape2D {
  return convexPolygon(frameRectCorners(cx, cz, yaw, x0, x1, z0, z1));
}

// =====================================================================================
// découpe récursive
// =====================================================================================

export interface ParcelTarget {
  /** Front visé (m) le long de la rue. */
  frontageM: number;
  /** Profondeur visée (m), depuis l'axe de la rue. */
  depthM: number;
  /** Aire minimale (m²) d'une parcelle utile. */
  minAreaM2: number;
}

/**
 * Découpe récursive d'un îlot en parcelles. Chaque morceau est découpé dans le repère de la
 * voie qui le dessert (`dirOf` : direction unitaire de sa rue la plus proche, lissée) : on
 * coupe perpendiculairement à la plus longue des deux étendues (rapportées au front et à la
 * profondeur visés), à un multiple de la cote visée (± 6 % de bruit), jusqu'à ce que les deux
 * rapports soient ≤ 1,6. Les parcelles naissent ainsi en lanières perpendiculaires à leur rue.
 * Les morceaux trop petits sont écartés.
 */
export function subdivideBlock(block: readonly Vec2[], dirOf: (poly: readonly Vec2[]) => Vec2, target: ParcelTarget, rng: () => number, maxParcels = 400): Vec2[][] {
  const out: Vec2[][] = [];
  const stack: Vec2[][] = [block.map((p) => [p[0], p[1]] as Vec2)];
  let guard = 0;
  while (stack.length > 0 && guard++ < 4 * maxParcels) {
    const poly = stack.pop() as Vec2[];
    const area = Math.abs(signedArea(poly));
    if (area < target.minAreaM2) continue;
    const [ux, uz] = dirOf(poly);
    const vx = -uz;
    const vz = ux;
    const [u0, u1] = projectExtent(poly, ux, uz);
    const [v0, v1] = projectExtent(poly, vx, vz);
    const ru = (u1 - u0) / target.frontageM;
    const rv = (v1 - v0) / target.depthM;
    if ((ru <= 1.6 && rv <= 1.6) || out.length + stack.length >= maxParcels) {
      out.push(poly);
      continue;
    }
    const alongU = ru >= rv;
    const [nx, nz, lo, hi] = alongU ? [ux, uz, u0, u1] : [vx, vz, v0, v1];
    // coupe calée sur un multiple de la cote visée (front ou profondeur), légèrement bruitée
    const unit = alongU ? target.frontageM : target.depthM;
    const parts = Math.max(2, Math.round((hi - lo) / unit));
    const k = Math.floor(parts / 2);
    const cut = lo + ((hi - lo) * k) / parts + (rng() - 0.5) * 0.12 * unit;
    const a = clipHalfPlane(poly, nx, nz, cut);
    const b = clipHalfPlane(poly, -nx, -nz, -cut);
    // les morceaux sont empilés dans un ordre fixe : le résultat ne dépend que du rng
    if (b.length > 0) stack.push(b);
    if (a.length > 0) stack.push(a);
  }
  return out;
}

// =====================================================================================
// plateformes
// =====================================================================================

/** Verrous des sommets du terrain. */
export const LOCK_NONE = 0;
export const LOCK_ROAD = 1;
export const LOCK_PAD = 2;

export interface PadPlan {
  level: number;
  /** Sommets à poser à `level` (non verrouillés). */
  free: number[];
  /** Écart entre la plus haute et la plus basse cote verrouillée de la zone (m). */
  lockedSpan: number;
}

/** Points de contrôle d'une emprise quadrilatère : sommets, milieux, quarts et centre. */
export function footprintSamples(corners: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  const n = corners.length;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    const a = corners[i] as Vec2;
    const b = corners[(i + 1) % n] as Vec2;
    cx += a[0] / n;
    cz += a[1] / n;
    for (const t of [0, 0.25, 0.5, 0.75]) out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  out.push([cx, cz]);
  for (const p of corners) out.push([(p[0] + cx) / 2, (p[1] + cz) / 2]);
  return out;
}

/**
 * Grille d'aplanissement adossée au champ de hauteur (modifié en place). Une plateforme
 * couvre tous les sommets des mailles touchées par l'emprise dilatée : le terrain sous
 * l'emprise est alors exactement plan, sauf sur des sommets verrouillés (routes, plateformes
 * antérieures), dont l'écart est borné par l'appelant.
 */
export class PadGrid {
  readonly heights: Field2D;
  readonly water: Uint8Array;
  readonly lock: Uint8Array;
  readonly range: [number, number];
  private readonly stamps: Uint32Array;
  private stamp = 0;

  constructor(heights: Field2D, water: Uint8Array, range: [number, number]) {
    this.heights = heights;
    this.water = water;
    this.lock = new Uint8Array(heights.cols * heights.rows);
    this.stamps = new Uint32Array(heights.cols * heights.rows);
    this.range = range;
  }

  /** Sommets des mailles qui touchent la boîte (x, z) donnée. */
  zone(minX: number, maxX: number, minZ: number, maxZ: number): number[] {
    const H = this.heights;
    const c0 = clamp(Math.floor(H.gridX(minX)), 0, H.cols - 1);
    const c1 = clamp(Math.ceil(H.gridX(maxX)), 0, H.cols - 1);
    const r0 = clamp(Math.floor(H.gridZ(minZ)), 0, H.rows - 1);
    const r1 = clamp(Math.ceil(H.gridZ(maxZ)), 0, H.rows - 1);
    const out: number[] = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push(r * H.cols + c);
    return out;
  }

  /** Sommets des mailles qui touchent le polygone convexe (aire > 0) dilaté de `margin`. */
  zoneOf(corners: readonly Vec2[], margin: number): number[] {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of corners) {
      minX = Math.min(minX, p[0]);
      maxX = Math.max(maxX, p[0]);
      minZ = Math.min(minZ, p[1]);
      maxZ = Math.max(maxZ, p[1]);
    }
    const H = this.heights;
    const sp = H.spacingX;
    const cand = this.zone(minX - margin, maxX + margin, minZ - margin, maxZ + margin);
    // une maille est gardée si elle touche le polygone dilaté : distance de son centre ≤ demi-diagonale + marge
    const reach = margin + 0.7072 * sp;
    const out: number[] = [];
    const keepCell = (c: number, r: number): boolean => {
      const x = H.worldX(c) + sp / 2;
      const z = H.worldZ(r) + sp / 2;
      return polygonDistance(corners, x, z) <= reach;
    };
    const mark = new Set<number>();
    for (const v of cand) {
      const c = v % H.cols;
      const r = (v - c) / H.cols;
      if (c >= H.cols - 1 || r >= H.rows - 1) continue;
      if (!keepCell(c, r)) continue;
      for (const w of [v, v + 1, v + H.cols, v + H.cols + 1]) {
        if (mark.has(w)) continue;
        mark.add(w);
        out.push(w);
      }
    }
    return out.sort((a, b) => a - b);
  }

  /**
   * Prépare une plateforme sur la zone `zone`, contrôlée aux points `samples` de l'emprise.
   * Après la pose, le terrain en un point s vaut A_s + B_s·L (A_s : part bilinéaire des sommets
   * verrouillés, B_s : poids des sommets libres, posés à la cote L). La cote retenue est la
   * plus haute qui ne laisse le plancher flotter nulle part :
   *   L = min_s A_s / (1 − B_s)   (points où un sommet verrouillé intervient),
   * le bâtiment s'enfonçant ailleurs ; sans aucun verrou, L = moyenne du terrain aux points.
   * null si la zone est vide ou touche l'eau.
   */
  plan(zone: readonly number[], samples: readonly Vec2[]): PadPlan | null {
    const H = this.heights;
    const d = H.data;
    let lockedMin = Infinity;
    let lockedMax = -Infinity;
    const free: number[] = [];
    if (zone.length === 0) return null;
    for (const v of zone) {
      if (this.water[v] !== WATER_LAND) return null;
      const h = d[v] as number;
      if (this.lock[v] !== LOCK_NONE) {
        lockedMin = Math.min(lockedMin, h);
        lockedMax = Math.max(lockedMax, h);
      } else free.push(v);
    }
    this.mark(free);
    let level = Infinity;
    let sum = 0;
    for (const [x, z] of samples) {
      const { a, b, h } = this.split(x, z);
      sum += h;
      if (b < 1 - 1e-9) level = Math.min(level, a / (1 - b));
    }
    if (level === Infinity) level = sum / Math.max(1, samples.length);
    return { level, free, lockedSpan: lockedMin < Infinity ? lockedMax - lockedMin : 0 };
  }

  private mark(free: readonly number[]): void {
    this.stamp = (this.stamp + 1) >>> 0;
    if (this.stamp === 0) {
      this.stamps.fill(0);
      this.stamp = 1;
    }
    for (const v of free) this.stamps[v] = this.stamp;
  }

  /** Décomposition bilinéaire en (x, z) : part verrouillée a, poids libre b, hauteur actuelle h. */
  private split(x: number, z: number): { a: number; b: number; h: number } {
    const H = this.heights;
    const gx = clamp(H.gridX(x), 0, H.cols - 1);
    const gz = clamp(H.gridZ(z), 0, H.rows - 1);
    const c0 = Math.min(H.cols - 2, Math.floor(gx));
    const r0 = Math.min(H.rows - 2, Math.floor(gz));
    const tx = gx - c0;
    const tz = gz - r0;
    let a = 0;
    let b = 0;
    let h = 0;
    const corners: [number, number][] = [
      [r0 * H.cols + c0, (1 - tx) * (1 - tz)],
      [r0 * H.cols + c0 + 1, tx * (1 - tz)],
      [(r0 + 1) * H.cols + c0, (1 - tx) * tz],
      [(r0 + 1) * H.cols + c0 + 1, tx * tz],
    ];
    for (const [v, w] of corners) {
      const hv = H.data[v] as number;
      h += w * hv;
      if (this.stamps[v] === this.stamp) b += w;
      else a += w * hv;
    }
    return { a, b, h };
  }

  /** Plus grand déblai ou remblai (m) entre le terrain actuel aux points donnés et la cote de `plan`. */
  earthwork(plan: PadPlan, points: readonly Vec2[]): number {
    let worst = 0;
    for (const [x, z] of points) worst = Math.max(worst, Math.abs(this.heights.sample(x, z) - plan.level));
    return worst;
  }

  /**
   * Enfouissement maximal (m) du plancher sous le terrain tel qu'il serait après la pose de
   * `plan` (sommets libres à `level`), mesuré par interpolation bilinéaire aux points donnés.
   * Négatif si le terrain passe sous le plancher (bâtiment flottant).
   */
  burial(plan: PadPlan, points: readonly Vec2[]): { max: number; min: number } {
    const H = this.heights;
    this.stamp = (this.stamp + 1) >>> 0;
    if (this.stamp === 0) {
      this.stamps.fill(0);
      this.stamp = 1;
    }
    for (const v of plan.free) this.stamps[v] = this.stamp;
    const at = (c: number, r: number): number => {
      const v = r * H.cols + c;
      return this.stamps[v] === this.stamp ? plan.level : (H.data[v] as number);
    };
    let max = -Infinity;
    let min = Infinity;
    for (const [x, z] of points) {
      const gx = clamp(H.gridX(x), 0, H.cols - 1);
      const gz = clamp(H.gridZ(z), 0, H.rows - 1);
      const c0 = Math.min(H.cols - 2, Math.floor(gx));
      const r0 = Math.min(H.rows - 2, Math.floor(gz));
      const tx = gx - c0;
      const tz = gz - r0;
      const h = (at(c0, r0) * (1 - tx) + at(c0 + 1, r0) * tx) * (1 - tz) + (at(c0, r0 + 1) * (1 - tx) + at(c0 + 1, r0 + 1) * tx) * tz;
      const d = h - plan.level;
      if (d > max) max = d;
      if (d < min) min = d;
    }
    return { max, min };
  }

  /**
   * Pose la plateforme : sommets libres de la zone à `level` puis verrouillés ; raccord en
   * douceur (largeur `blendM`) sur les sommets libres voisins, jamais sur l'eau ni un verrou.
   */
  apply(plan: PadPlan, zone: readonly number[], blendM: number): void {
    const H = this.heights;
    const d = H.data;
    const level = clamp(plan.level, this.range[0], this.range[1]);
    for (const v of plan.free) {
      d[v] = level;
      this.lock[v] = LOCK_PAD;
    }
    if (blendM <= 0 || zone.length === 0) return;
    let minC = Infinity;
    let maxC = -Infinity;
    let minR = Infinity;
    let maxR = -Infinity;
    for (const v of zone) {
      const c = v % H.cols;
      const r = (v - c) / H.cols;
      minC = Math.min(minC, c);
      maxC = Math.max(maxC, c);
      minR = Math.min(minR, r);
      maxR = Math.max(maxR, r);
    }
    const k = Math.ceil(blendM / H.spacingX);
    const x0 = H.worldX(minC);
    const x1 = H.worldX(maxC);
    const z0 = H.worldZ(minR);
    const z1 = H.worldZ(maxR);
    for (let r = Math.max(0, minR - k); r <= Math.min(H.rows - 1, maxR + k); r++)
      for (let c = Math.max(0, minC - k); c <= Math.min(H.cols - 1, maxC + k); c++) {
        const v = r * H.cols + c;
        if (this.lock[v] !== LOCK_NONE || this.water[v] !== WATER_LAND) continue;
        const x = H.worldX(c);
        const z = H.worldZ(r);
        const dx = x < x0 ? x0 - x : x > x1 ? x - x1 : 0;
        const dz = z < z0 ? z0 - z : z > z1 ? z - z1 : 0;
        const e = Math.sqrt(dx * dx + dz * dz);
        if (e <= 0 || e >= blendM) continue;
        const w = 1 - smoothstep(0, blendM, e);
        const h = d[v] as number;
        d[v] = clamp(h + (level - h) * w, this.range[0], this.range[1]);
      }
  }
}

/** Distance d'un point à un polygone convexe (0 dedans). */
export function polygonDistance(poly: readonly Vec2[], x: number, z: number): number {
  const n = poly.length;
  let inPoly = true;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const a = poly[i] as Vec2;
    const b = poly[(i + 1) % n] as Vec2;
    if (cross(a[0], a[1], b[0], b[1], x, z) < 0) inPoly = false;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? clamp(((x - a[0]) * dx + (z - a[1]) * dz) / len2, 0, 1) : 0;
    const ex = x - (a[0] + t * dx);
    const ez = z - (a[1] + t * dz);
    best = Math.min(best, Math.sqrt(ex * ex + ez * ez));
  }
  return inPoly ? 0 : best;
}
