/**
 * Plus court chemin sur grille et géométrie des tracés (routes, sentiers) — ARCHITECTURE.md §3.1, étape 5.
 *
 *  - `MinHeap` : tas binaire min extensible, départagé par l'identifiant (ordre total : le
 *    parcours est le même dans tout moteur JavaScript).
 *  - `gridMoves(k)` : voisinage étendu formé des vecteurs primitifs (pgcd 1) de norme infinie
 *    ≤ k. k = 3 donne 32 directions : une route peut tenir une pente limite en coupant les
 *    courbes de niveau en biais, ce qui fait naître les lacets sans les programmer.
 *  - `aStar` : A* générique sur un graphe implicite (voisins et coûts fournis par l'appelant).
 *  - `latticeSegmentsCross` : test exact, en entiers, du croisement de deux pas de grille.
 *  - `chaikin`, `resamplePolyline`, `movingAverage` : lissage et rééchantillonnage d'un tracé.
 *  - `fitGradeProfile` : profil en long le plus proche du terrain sous contrainte de pente
 *    maximale, extrémités imposées et cotes minimales (tablier de pont).
 *
 * PUR et DÉTERMINISTE : aucune E/S, aucun aléa, uniquement + − × / et sqrt (correctement
 * arrondie par IEEE 754) ; aucune fonction transcendante.
 */
import type { Vec2 } from "@terraloom/contracts";

// =====================================================================================
// directions
// =====================================================================================

const S225 = 0.3826834323650898;
const C225 = 0.9238795325112867;
const S45 = 0.7071067811865476;

/**
 * Seize caps tous les 22,5°, dans le sens horaire depuis le Nord, en vecteurs unitaires (x, z)
 * de l'espace monde (Nord = −Z, Est = +X). Littéraux exacts : aucun appel à Math.cos.
 */
export const BEARING16: readonly Vec2[] = [
  [0, -1],
  [S225, -C225],
  [S45, -S45],
  [C225, -S225],
  [1, 0],
  [C225, S225],
  [S45, S45],
  [S225, C225],
  [0, 1],
  [-S225, C225],
  [-S45, S45],
  [-C225, S225],
  [-1, 0],
  [-C225, -S225],
  [-S45, -S45],
  [-S225, -C225],
];

/**
 * Lacet (°) qui tourne l'avant d'un asset (−Z local, convention de `quatFromYawDeg`) vers le
 * cap `BEARING16[k]` : rotateYaw(0, −1, lacet) = BEARING16[k]. Toujours dans [0, 360).
 */
export function yawTowardBearing(k: number): number {
  const i = ((k % 16) + 16) % 16;
  return i === 0 ? 0 : 360 - 22.5 * i;
}

// =====================================================================================
// file de priorité
// =====================================================================================

/** Tas binaire min (clé flottante), départagé par l'identifiant ; capacité extensible. */
export class MinHeap {
  private keys: Float64Array;
  private ids: Int32Array;
  size = 0;

  constructor(capacity = 64) {
    const n = Math.max(4, capacity | 0);
    this.keys = new Float64Array(n);
    this.ids = new Int32Array(n);
  }

  private less(a: number, b: number): boolean {
    const ka = this.keys[a] as number;
    const kb = this.keys[b] as number;
    return ka < kb || (ka === kb && (this.ids[a] as number) < (this.ids[b] as number));
  }

  private swap(a: number, b: number): void {
    const k = this.keys[a] as number;
    this.keys[a] = this.keys[b] as number;
    this.keys[b] = k;
    const id = this.ids[a] as number;
    this.ids[a] = this.ids[b] as number;
    this.ids[b] = id;
  }

  push(id: number, key: number): void {
    if (this.size === this.keys.length) {
      const keys = new Float64Array(this.keys.length * 2);
      keys.set(this.keys);
      const ids = new Int32Array(this.ids.length * 2);
      ids.set(this.ids);
      this.keys = keys;
      this.ids = ids;
    }
    let i = this.size++;
    this.keys[i] = key;
    this.ids[i] = id;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p);
      i = p;
    }
  }

  /** Clé du sommet du tas (Infinity si vide). */
  peekKey(): number {
    return this.size > 0 ? (this.keys[0] as number) : Infinity;
  }

  /** Retire et renvoie l'identifiant de plus petite clé. Le tas ne doit pas être vide. */
  pop(): number {
    if (this.size === 0) throw new RangeError("MinHeap.pop : tas vide");
    const top = this.ids[0] as number;
    const last = --this.size;
    if (last > 0) {
      this.keys[0] = this.keys[last] as number;
      this.ids[0] = this.ids[last] as number;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < last && this.less(l, m)) m = l;
        if (r < last && this.less(r, m)) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }

  clear(): void {
    this.size = 0;
  }
}

// =====================================================================================
// voisinage étendu
// =====================================================================================

export function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

/** Un pas de grille de (0, 0) vers (dc, dr). */
export interface GridMove {
  dc: number;
  dr: number;
  /** Longueur en pas de grille (√(dc² + dr²)). */
  length: number;
  /** Sommets intermédiaires frôlés par le pas (dc, dr alternés), dans l'ordre du parcours. */
  inter: Int32Array;
  /** Paramètre t ∈ ]0, 1[ de la projection de chaque sommet intermédiaire sur le pas. */
  interT: Float64Array;
}

/**
 * Pas primitifs (pgcd(dc, dr) = 1) de norme infinie ≤ `radius` : 8 directions pour 1, 16 pour 2,
 * 32 pour 3, 48 pour 4. Un pas primitif ne contient aucun sommet de grille entre ses extrémités.
 * Les sommets intermédiaires sont ceux qu'on obtient en arrondissant des points denses du pas.
 * Ordre déterministe : longueur croissante, puis dr, puis dc.
 */
export function gridMoves(radius: number): GridMove[] {
  if (!Number.isInteger(radius) || radius < 1 || radius > 8) throw new RangeError(`gridMoves : rayon invalide (${radius})`);
  const out: GridMove[] = [];
  for (let dr = -radius; dr <= radius; dr++) {
    for (let dc = -radius; dc <= radius; dc++) {
      if ((dc === 0 && dr === 0) || gcd(dc, dr) !== 1) continue;
      const len2 = dc * dc + dr * dr;
      const steps = 16 * Math.max(Math.abs(dc), Math.abs(dr));
      const found: { c: number; r: number; t: number }[] = [];
      // Arrondi symétrique : à égale distance de deux sommets (fraction ½), on garde les deux,
      // pour qu'un pas et son opposé contrôlent les mêmes sommets.
      const nearest = (v: number): number[] => (v - Math.floor(v) === 0.5 ? [Math.floor(v), Math.ceil(v)] : [Math.round(v)]);
      for (let k = 1; k < steps; k++) {
        const t = k / steps;
        for (const c of nearest(t * dc))
          for (const r of nearest(t * dr)) {
            if ((c === 0 && r === 0) || (c === dc && r === dr)) continue;
            if (found.some((f) => f.c === c && f.r === r)) continue;
            found.push({ c, r, t: Math.min(1 - 1e-9, Math.max(1e-9, (c * dc + r * dr) / len2)) });
          }
      }
      found.sort((a, b) => a.t - b.t || a.r - b.r || a.c - b.c);
      const cells: number[] = [];
      for (const f of found) cells.push(f.c, f.r);
      out.push({ dc, dr, length: Math.sqrt(len2), inter: Int32Array.from(cells), interT: Float64Array.from(found.map((f) => f.t)) });
    }
  }
  out.sort((a, b) => a.dc * a.dc + a.dr * a.dr - (b.dc * b.dc + b.dr * b.dr) || a.dr - b.dr || a.dc - b.dc);
  return out;
}

// =====================================================================================
// A*
// =====================================================================================

export interface SearchProblem {
  /** Nombre de sommets (identifiants 0..size−1). */
  size: number;
  start: number;
  goal: number;
  /** Émet chaque voisin praticable de `v` avec le coût (fini, ≥ 0) de l'arête. */
  neighbors(v: number, emit: (to: number, cost: number) => void): void;
  /** Minorant cohérent du coût restant jusqu'au but. */
  heuristic(v: number): number;
  /** Arrêt après ce nombre d'expansions (défaut : 4 × size). */
  maxExpansions?: number;
}

export interface SearchResult {
  /** Sommets du départ au but inclus. */
  path: number[];
  cost: number;
  expanded: number;
}

/**
 * A* (Hart, Nilsson & Raphael, 1968) avec ensemble fermé : optimal si l'heuristique est
 * cohérente. Ex aequo départagés par l'identifiant du sommet. null si le but est inaccessible.
 */
export function aStar(problem: SearchProblem): SearchResult | null {
  const { size, start, goal } = problem;
  if (start < 0 || start >= size || goal < 0 || goal >= size) throw new RangeError("aStar : départ ou but hors du graphe");
  const g = new Float64Array(size).fill(Infinity);
  const parent = new Int32Array(size).fill(-1);
  const closed = new Uint8Array(size);
  const heap = new MinHeap(1024);
  const limit = problem.maxExpansions ?? 4 * size;
  g[start] = 0;
  heap.push(start, problem.heuristic(start));
  let expanded = 0;
  let current = -1;
  const emit = (to: number, cost: number): void => {
    if (closed[to] || !(cost >= 0) || cost === Infinity) return;
    const ng = (g[current] as number) + cost;
    if (ng < (g[to] as number)) {
      g[to] = ng;
      parent[to] = current;
      heap.push(to, ng + problem.heuristic(to));
    }
  };
  while (heap.size > 0) {
    const v = heap.pop();
    if (closed[v]) continue;
    closed[v] = 1;
    if (v === goal) {
      const path: number[] = [];
      for (let u = goal; u !== -1; u = parent[u] as number) path.push(u);
      path.reverse();
      return { path, cost: g[goal] as number, expanded };
    }
    if (++expanded > limit) return null;
    current = v;
    problem.neighbors(v, emit);
  }
  return null;
}

// =====================================================================================
// croisement exact de pas de grille
// =====================================================================================

function orient(ax: number, az: number, bx: number, bz: number, cx: number, cz: number): number {
  const v = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  return v > 0 ? 1 : v < 0 ? -1 : 0;
}

function within(ax: number, az: number, bx: number, bz: number, px: number, pz: number): boolean {
  return Math.min(ax, bx) <= px && px <= Math.max(ax, bx) && Math.min(az, bz) <= pz && pz <= Math.max(az, bz);
}

/**
 * Les segments [a, b] et [c, d] (coordonnées entières de grille) se croisent-ils ailleurs qu'en
 * une extrémité commune ? Deux segments qui partagent une extrémité se « touchent » (carrefour)
 * sans se croiser. Calcul exact en entiers.
 */
export function latticeSegmentsCross(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): boolean {
  if ((ax === cx && az === cz) || (ax === dx && az === dz) || (bx === cx && bz === cz) || (bx === dx && bz === dz)) return false;
  const o1 = orient(ax, az, bx, bz, cx, cz);
  const o2 = orient(ax, az, bx, bz, dx, dz);
  const o3 = orient(cx, cz, dx, dz, ax, az);
  const o4 = orient(cx, cz, dx, dz, bx, bz);
  if (o1 * o2 < 0 && o3 * o4 < 0) return true;
  if (o1 === 0 && within(ax, az, bx, bz, cx, cz)) return true;
  if (o2 === 0 && within(ax, az, bx, bz, dx, dz)) return true;
  if (o3 === 0 && within(cx, cz, dx, dz, ax, az)) return true;
  if (o4 === 0 && within(cx, cz, dx, dz, bx, bz)) return true;
  return false;
}

// =====================================================================================
// tracés
// =====================================================================================

/** Longueur d'une ligne (x, z), par sqrt seule. */
export function lineLength(points: readonly Vec2[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Vec2;
    const b = points[i] as Vec2;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    len += Math.sqrt(dx * dx + dz * dz);
  }
  return len;
}

/**
 * Lissage de Chaikin (1974) d'une ligne ouverte : chaque itération coupe les angles au quart.
 * Les extrémités sont conservées exactement.
 */
export function chaikin(points: readonly Vec2[], iterations: number): Vec2[] {
  let pts: Vec2[] = points.map((p) => [p[0], p[1]]);
  for (let it = 0; it < iterations; it++) {
    const n = pts.length;
    if (n < 3) break;
    const out: Vec2[] = [pts[0] as Vec2];
    for (let i = 0; i < n - 1; i++) {
      const a = pts[i] as Vec2;
      const b = pts[i + 1] as Vec2;
      if (i > 0) out.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
      if (i < n - 2) out.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    out.push(pts[n - 1] as Vec2);
    pts = out;
  }
  return pts;
}

export interface ResampledLine {
  points: Vec2[];
  /** Abscisse curviligne de chaque point (m), de 0 à la longueur totale. */
  s: Float64Array;
}

/**
 * Rééchantillonne une ligne à pas constant (≤ `step`) en abscisse curviligne. Les extrémités
 * sont conservées exactement ; une ligne de longueur nulle donne ses deux extrémités.
 */
export function resamplePolyline(points: readonly Vec2[], step: number): ResampledLine {
  if (points.length < 2) throw new RangeError("resamplePolyline : au moins deux points");
  if (!(step > 0)) throw new RangeError(`resamplePolyline : pas invalide (${step})`);
  const cum = new Float64Array(points.length);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Vec2;
    const b = points[i] as Vec2;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    cum[i] = (cum[i - 1] as number) + Math.sqrt(dx * dx + dz * dz);
  }
  const total = cum[points.length - 1] as number;
  const n = Math.max(1, Math.ceil(total / step - 1e-9));
  const out: Vec2[] = [];
  const s = new Float64Array(n + 1);
  let seg = 1;
  for (let k = 0; k <= n; k++) {
    if (k === 0) {
      out.push([(points[0] as Vec2)[0], (points[0] as Vec2)[1]]);
      continue;
    }
    if (k === n) {
      const p = points[points.length - 1] as Vec2;
      out.push([p[0], p[1]]);
      s[k] = total;
      continue;
    }
    const target = (k / n) * total;
    while (seg < points.length - 1 && (cum[seg] as number) < target) seg++;
    const a = points[seg - 1] as Vec2;
    const b = points[seg] as Vec2;
    const s0 = cum[seg - 1] as number;
    const s1 = cum[seg] as number;
    const t = s1 > s0 ? (target - s0) / (s1 - s0) : 0;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    s[k] = target;
  }
  return { points: out, s };
}

/** Moyenne glissante de demi-fenêtre `radius` (bords tronqués) ; les extrémités sont gardées. */
export function movingAverage(values: ArrayLike<number>, radius: number): Float64Array {
  const n = values.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (i === 0 || i === n - 1 || radius < 1) {
      out[i] = values[i] as number;
      continue;
    }
    const r = Math.min(radius, i, n - 1 - i);
    let acc = 0;
    for (let k = i - r; k <= i + r; k++) acc += values[k] as number;
    out[i] = acc / (2 * r + 1);
  }
  return out;
}

/**
 * Profil en long sous contrainte de pente : renvoie y tel que
 *   - y[0] = startY, y[n−1] = endY ;
 *   - |y[i+1] − y[i]| ≤ maxGrade · (s[i+1] − s[i]) pour tout i ;
 *   - y[i] ≥ lower[i] (cotes minimales, ex. tablier au-dessus de l'eau) ;
 * et proche de `target` (le terrain) : la cible est d'abord ramenée dans l'enveloppe des
 * profils admissibles (bornes issues des extrémités et clôture lipschitzienne des cotes
 * minimales), puis deux balayages (avant, arrière) l'écrêtent ; leur moyenne respecte encore
 * toutes les contraintes, qui sont convexes. null si aucun profil n'est admissible.
 */
export function fitGradeProfile(
  s: ArrayLike<number>,
  target: ArrayLike<number>,
  maxGrade: number,
  startY: number,
  endY: number,
  lower: ArrayLike<number> | null = null,
): Float64Array | null {
  const n = s.length;
  if (n < 2 || target.length !== n || (lower && lower.length !== n)) throw new RangeError("fitGradeProfile : tableaux incohérents");
  if (!(maxGrade > 0)) throw new RangeError(`fitGradeProfile : pente invalide (${maxGrade})`);
  const g = maxGrade;
  const L = (s[n - 1] as number) - (s[0] as number);
  // clôture lipschitzienne des cotes minimales
  const lb = new Float64Array(n).fill(-Infinity);
  if (lower) {
    for (let i = 0; i < n; i++) lb[i] = lower[i] as number;
    for (let i = 1; i < n; i++) {
      const v = (lb[i - 1] as number) - g * ((s[i] as number) - (s[i - 1] as number));
      if (v > (lb[i] as number)) lb[i] = v;
    }
    for (let i = n - 2; i >= 0; i--) {
      const v = (lb[i + 1] as number) - g * ((s[i + 1] as number) - (s[i] as number));
      if (v > (lb[i] as number)) lb[i] = v;
    }
  }
  const tol = 1e-9 * (1 + Math.abs(startY) + Math.abs(endY));
  if (Math.abs(endY - startY) > g * L + tol) return null;
  if ((lb[0] as number) > startY + tol || (lb[n - 1] as number) > endY + tol) return null;
  // enveloppe et cible écrêtée
  const t = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const si = (s[i] as number) - (s[0] as number);
    const lo = Math.max(startY - g * si, endY - g * (L - si), lb[i] as number);
    const hi = Math.min(startY + g * si, endY + g * (L - si));
    if (lo > hi + tol) return null;
    const v = target[i] as number;
    t[i] = v < lo ? lo : v > hi ? hi : v;
  }
  t[0] = startY;
  t[n - 1] = endY;
  const f = new Float64Array(n);
  const b = new Float64Array(n);
  f[0] = startY;
  for (let i = 1; i < n; i++) {
    const d = g * ((s[i] as number) - (s[i - 1] as number));
    const p = f[i - 1] as number;
    const v = t[i] as number;
    f[i] = v < p - d ? p - d : v > p + d ? p + d : v;
  }
  b[n - 1] = endY;
  for (let i = n - 2; i >= 0; i--) {
    const d = g * ((s[i + 1] as number) - (s[i] as number));
    const p = b[i + 1] as number;
    const v = t[i] as number;
    b[i] = v < p - d ? p - d : v > p + d ? p + d : v;
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) y[i] = ((f[i] as number) + (b[i] as number)) / 2;
  y[0] = startY;
  y[n - 1] = endY;
  return y;
}
