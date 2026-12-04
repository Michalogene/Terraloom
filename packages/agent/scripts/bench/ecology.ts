/**
 * Mesures d'écologie du banc (ARCHITECTURE.md §0.1, lot E1), sans Godot, sur le monde résolu seulement :
 * positions des instances, masques du relief exportés dans le `.tlw` (humidité topographique, pente, rive),
 * hauteurs. Le milieu est donc mesuré INDÉPENDAMMENT des champs internes du solveur.
 *
 * Par espèce (asset de végétation) :
 *  - indice de Clark-Evans R (correction de bord de Donnelly) : 1 au hasard, < 1 agrégé, > 1 régulier,
 *    2,15 pour un réseau hexagonal ;
 *  - fonction K de Ripley (correction de translation) et corrélation de paires g(r) ; écart à l'hypothèse
 *    d'un semis au hasard (CSR) en z, variance de Ripley au premier ordre, Var K(r) ≈ 2πr²A / n² ;
 *  - orientation des plus proches voisins : longueur du vecteur moyen des harmoniques 4θ et 6θ (une grille
 *    carrée ou hexagonale les concentre, un semis naturel non) ;
 *  - corrélation espèce ↔ milieu : test de Mann-Whitney entre le milieu aux pieds de l'espèce et le milieu
 *    disponible (grille de fond sur les terres où l'espèce tient la pente), sur quatre axes : humidité (indice
 *    topographique d'humidité), pente, altitude relative, lumière (ouverture du couvert × exposition).
 * Pour la canopée entière : trouées (cellules à plus de `GAP_DISTANCE_M` de tout tronc) et clairières (trouées
 * connexes d'au moins `CLEARING_MIN_M2`).
 */
import { TERRAIN_MASK_CHANNELS, decodeTerrainMask, readInstance, sampleTerrainHeight, type AssetManifest, type Vec3, type WorldSolution } from "@terraloom/contracts";

/** Pas de la grille d'analyse (m). */
export const ECO_CELL_M = 2;
/** Une cellule de trouée est à plus de cette distance de tout tronc de la canopée (houppier ≈ 3–4 m : ciel ouvert). */
export const GAP_DISTANCE_M = 10;
/** Surface minimale d'une clairière (m²). */
export const CLEARING_MIN_M2 = 400;
/** Pente au-delà de laquelle le sol n'est plus boisable (°) : la plus grande tolérance des arbres du socle. */
export const FORESTABLE_SLOPE_DEG = 34;
/** Rayons d'analyse de K et g (m). */
export const PAIR_RADII_M: readonly number[] = [2, 4, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60];
/** Effectif minimal pour mesurer une espèce. */
export const MIN_SPECIES_N = 30;
/** Rayon de la mesure d'ouverture du couvert (m). */
const LIGHT_RADIUS_M = 10;
/** Pas de la grille de fond du test espèce ↔ milieu (m). */
const BACKGROUND_STEP_M = 8;
/** Soleil moyen de la saison de végétation pour l'exposition : hauteur au midi solaire − 12°… pondéré. */
const SEASON_DECLINATION_DEG = 12;

export const ECO_AXES = ["moisture", "slopeDeg", "altitude", "light"] as const;
export type EcoAxis = (typeof ECO_AXES)[number];

export interface Plant {
  x: number;
  z: number;
  assetId: string;
  tree: boolean;
  crownM: number;
}

export interface AxisTest {
  /** Médianes : aux pieds de l'espèce, sur le fond. */
  median: number;
  backgroundMedian: number;
  /** Aire sous la courbe U / (n₁ n₂) : 0,5 sans lien, > 0,5 espèce aux valeurs hautes. */
  auc: number;
  z: number;
}

export interface SpeciesStats {
  assetId: string;
  stratum: "tree" | "shrub";
  n: number;
  densityPerHa: number;
  meanNnM: number;
  clarkEvansR: number;
  /** g(r) par anneau [r_{k−1}, r_k] de `PAIR_RADII_M` (premier anneau depuis 0). */
  pairCorrelation: number[];
  /** z de K(r) − πr² sous CSR, par rayon de `PAIR_RADII_M`. */
  kZ: number[];
  orientation4: number;
  orientation6: number;
  axes: Record<EcoAxis, AxisTest>;
}

export interface CanopyStats {
  n: number;
  clarkEvansR: number;
  pairCorrelation: number[];
  /** Part des terres analysées en trouée. */
  gapShare: number;
  clearings: number;
  /** Surfaces des clairières (m²), décroissantes. */
  clearingAreasM2: number[];
}

export interface EcologyStats {
  areaHa: number;
  canopy: CanopyStats;
  species: SpeciesStats[];
}

// ---------- outils ----------

function halfWidth(a: AssetManifest): number {
  const b = a.bounds;
  return Math.max(Math.abs(b.min[0]), Math.abs(b.max[0]), Math.abs(b.min[2]), Math.abs(b.max[2]));
}

/** Plantes (arbres et buissons) du monde. */
export function plantsOf(world: WorldSolution): Plant[] {
  const out: Plant[] = [];
  const batches = [...world.instances].sort((a, b) => (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : a.chunk[1] - b.chunk[1] || a.chunk[0] - b.chunk[0]));
  for (const b of batches) {
    const a = world.palette.assets[b.assetId];
    if (!a || (a.category !== "vegetation_tree" && a.category !== "vegetation_bush")) continue;
    const hw = halfWidth(a);
    for (let i = 0; i < b.count; i++) {
      const inst = readInstance(b, i);
      out.push({ x: inst.position[0], z: inst.position[2], assetId: b.assetId, tree: a.category === "vegetation_tree", crownM: hw * inst.scale[0] * 0.95 });
    }
  }
  return out;
}

/** Index de points par cellules (requêtes de voisinage). */
class Buckets {
  private readonly cells: Map<number, number[]> = new Map();
  private readonly n: number;
  constructor(
    private readonly xs: Float64Array,
    private readonly zs: Float64Array,
    private readonly cell: number,
    private readonly half: number,
  ) {
    this.n = Math.ceil((2 * half) / cell) + 1;
    for (let i = 0; i < xs.length; i++) {
      const k = this.key(xs[i] as number, zs[i] as number);
      const l = this.cells.get(k);
      if (l) l.push(i);
      else this.cells.set(k, [i]);
    }
  }
  private ci(v: number): number {
    return Math.max(0, Math.min(this.n - 1, Math.floor((v + this.half) / this.cell)));
  }
  private key(x: number, z: number): number {
    return this.ci(z) * this.n + this.ci(x);
  }
  visit(x: number, z: number, r: number, f: (j: number) => void): void {
    const c0 = this.ci(x - r);
    const c1 = this.ci(x + r);
    const r0 = this.ci(z - r);
    const r1 = this.ci(z + r);
    for (let rr = r0; rr <= r1; rr++)
      for (let cc = c0; cc <= c1; cc++) {
        const l = this.cells.get(rr * this.n + cc);
        if (l) for (const j of l) f(j);
      }
  }
  /** Plus proche voisin (autre que i) : distance et direction, ou null au-delà de `max`. */
  nearest(i: number, max: number): { d: number; dx: number; dz: number } | null {
    const x = this.xs[i] as number;
    const z = this.zs[i] as number;
    for (let r = this.cell; ; r *= 2) {
      let best = Infinity;
      let bx = 0;
      let bz = 0;
      this.visit(x, z, r, (j) => {
        if (j === i) return;
        const dx = (this.xs[j] as number) - x;
        const dz = (this.zs[j] as number) - z;
        const d = Math.sqrt(dx * dx + dz * dz);
        if (d < best) {
          best = d;
          bx = dx;
          bz = dz;
        }
      });
      if (best <= r) return { d: best, dx: bx, dz: bz };
      if (r >= max) return best < Infinity ? { d: best, dx: bx, dz: bz } : null;
    }
  }
}

/** Rangs moyens (ex aequo) et test de Mann-Whitney, approximation normale. */
export function mannWhitney(a: readonly number[], b: readonly number[]): { auc: number; z: number } {
  const n1 = a.length;
  const n2 = b.length;
  if (n1 === 0 || n2 === 0) return { auc: 0.5, z: 0 };
  const all = a.map((v) => ({ v, g: 0 })).concat(b.map((v) => ({ v, g: 1 })));
  all.sort((p, q) => p.v - q.v);
  let r1 = 0;
  let tie = 0;
  for (let i = 0; i < all.length; ) {
    let j = i;
    while (j + 1 < all.length && (all[j + 1] as { v: number }).v === (all[i] as { v: number }).v) j++;
    const rank = (i + j) / 2 + 1;
    const t = j - i + 1;
    tie += t * t * t - t;
    for (let k = i; k <= j; k++) if ((all[k] as { g: number }).g === 0) r1 += rank;
    i = j + 1;
  }
  const u = r1 - (n1 * (n1 + 1)) / 2;
  const N = n1 + n2;
  const sd = Math.sqrt(((n1 * n2) / 12) * (N + 1 - tie / (N * (N - 1))));
  return { auc: u / (n1 * n2), z: sd > 0 ? (u - (n1 * n2) / 2) / sd : 0 };
}

function median(v: readonly number[]): number {
  if (v.length === 0) return NaN;
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

// ---------- milieu ----------

/** Champs du milieu sur la grille d'analyse, mesurés sur le monde exporté. */
export class Milieu {
  readonly n: number;
  readonly half: number;
  /** 1 : terre analysée (ni eau ni rive, ni hameau, ni chaussée, hors bord). */
  readonly land: Uint8Array;
  readonly landCells: number;
  /** Terre boisable : pente au plus `FORESTABLE_SLOPE_DEG` et roche à nu sous ½ (une paroi n'est pas une clairière). */
  readonly forestable: Uint8Array;
  readonly forestableCells: number;
  readonly moisture: Float32Array;
  readonly slope: Float32Array;
  readonly altitude: Float32Array;
  readonly exposure: Float32Array;
  /** Nombre de houppiers d'arbres couvrant chaque cellule. */
  readonly crowns: Uint16Array;
  constructor(
    readonly world: WorldSolution,
    plants: readonly Plant[],
  ) {
    const t = world.terrain;
    const S = t.sizeM;
    this.half = S / 2;
    const n = Math.round(S / ECO_CELL_M);
    this.n = n;
    const N = n * n;
    this.land = new Uint8Array(N);
    this.forestable = new Uint8Array(N);
    this.moisture = new Float32Array(N);
    this.slope = new Float32Array(N);
    this.altitude = new Float32Array(N);
    this.exposure = new Float32Array(N);
    this.crowns = new Uint16Array(N);
    const masks = t.masks ?? null;
    if (!masks) throw new Error("écologie : le monde n'a pas de masques du relief");
    const C = TERRAIN_MASK_CHANNELS.length;
    const kw = TERRAIN_MASK_CHANNELS.indexOf("wetness");
    const ks = TERRAIN_MASK_CHANNELS.indexOf("slope");
    const kb = TERRAIN_MASK_CHANNELS.indexOf("bank");
    const kr = TERRAIN_MASK_CHANNELS.indexOf("rock");
    const res = t.resolution;
    const span = t.maxHeightM - t.minHeightM || 1;
    const lat = latitudeOf(world);
    const elev = ((90 - Math.abs(lat) + SEASON_DECLINATION_DEG) * Math.PI) / 180;
    const sy = Math.sin(elev);
    const sh = Math.cos(elev) * (lat >= 0 ? 1 : -1); // vers le Sud (+Z) dans l'hémisphère Nord
    const excluded = new Uint8Array(N);
    const mark = (x: number, z: number, r: number) => {
      const c0 = Math.max(0, Math.floor((x - r + this.half) / ECO_CELL_M));
      const c1 = Math.min(n - 1, Math.floor((x + r + this.half) / ECO_CELL_M));
      const r0 = Math.max(0, Math.floor((z - r + this.half) / ECO_CELL_M));
      const r1 = Math.min(n - 1, Math.floor((z + r + this.half) / ECO_CELL_M));
      for (let rr = r0; rr <= r1; rr++)
        for (let cc = c0; cc <= c1; cc++) {
          const cx = -this.half + (cc + 0.5) * ECO_CELL_M - x;
          const cz = -this.half + (rr + 0.5) * ECO_CELL_M - z;
          if (cx * cx + cz * cz <= r * r) excluded[rr * n + cc] = 1;
        }
    };
    const markLine = (pts: readonly Vec3[], r: number) => {
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i] as Vec3;
        const b = pts[i + 1] as Vec3;
        const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
        const steps = Math.max(1, Math.ceil(len / ECO_CELL_M));
        for (let s = 0; s <= steps; s++) mark(a[0] + ((b[0] - a[0]) * s) / steps, a[2] + ((b[2] - a[2]) * s) / steps, r);
      }
    };
    for (const s of world.roads.segments) markLine(s.points, s.widthM / 2 + 3);
    for (const s of world.settlements) mark(s.center[0], s.center[2], s.radiusM + 10);
    for (let r = 0; r < n; r++) {
      const z = -this.half + (r + 0.5) * ECO_CELL_M;
      for (let c = 0; c < n; c++) {
        const x = -this.half + (c + 0.5) * ECO_CELL_M;
        const i = r * n + c;
        const vc = Math.min(res - 1, Math.max(0, Math.round(((x + this.half) / S) * (res - 1))));
        const vr = Math.min(res - 1, Math.max(0, Math.round(((z + this.half) / S) * (res - 1))));
        const o = (vr * res + vc) * C;
        const bank = decodeTerrainMask("bank", masks.data[o + kb] as number);
        const inside = Math.abs(x) < this.half - 10 && Math.abs(z) < this.half - 10;
        this.land[i] = inside && bank < 0.99 && !excluded[i] ? 1 : 0;
        this.moisture[i] = decodeTerrainMask("wetness", masks.data[o + kw] as number);
        this.slope[i] = decodeTerrainMask("slope", masks.data[o + ks] as number);
        this.forestable[i] = this.land[i] && (this.slope[i] as number) <= FORESTABLE_SLOPE_DEG && decodeTerrainMask("rock", masks.data[o + kr] as number) < 0.5 ? 1 : 0;
        const h = sampleTerrainHeight(t, x, z);
        this.altitude[i] = (h - t.minHeightM) / span;
        const gx = (sampleTerrainHeight(t, x + 1, z) - sampleTerrainHeight(t, x - 1, z)) / 2;
        const gz = (sampleTerrainHeight(t, x, z + 1) - sampleTerrainHeight(t, x, z - 1)) / 2;
        const nl = Math.sqrt(1 + gx * gx + gz * gz);
        // normale (−gx, 1, −gz)/nl ; soleil (0, sy, sh)
        const cos = Math.max(0, (sy - gz * sh) / nl);
        this.exposure[i] = Math.min(1, 0.35 + 0.65 * (cos / sy));
      }
    }
    let lc = 0;
    let fc = 0;
    for (let i = 0; i < N; i++) {
      lc += this.land[i] as number;
      fc += this.forestable[i] as number;
    }
    this.landCells = lc;
    this.forestableCells = fc;
    for (const p of plants) {
      if (!p.tree) continue;
      this.forDisk(p.x, p.z, p.crownM, (i) => {
        this.crowns[i] = (this.crowns[i] as number) + 1;
      });
    }
  }
  cellOf(x: number, z: number): number {
    const c = Math.min(this.n - 1, Math.max(0, Math.floor((x + this.half) / ECO_CELL_M)));
    const r = Math.min(this.n - 1, Math.max(0, Math.floor((z + this.half) / ECO_CELL_M)));
    return r * this.n + c;
  }
  forDisk(x: number, z: number, rad: number, f: (i: number) => void): void {
    const n = this.n;
    const c0 = Math.max(0, Math.floor((x - rad + this.half) / ECO_CELL_M));
    const c1 = Math.min(n - 1, Math.floor((x + rad + this.half) / ECO_CELL_M));
    const r0 = Math.max(0, Math.floor((z - rad + this.half) / ECO_CELL_M));
    const r1 = Math.min(n - 1, Math.floor((z + rad + this.half) / ECO_CELL_M));
    for (let rr = r0; rr <= r1; rr++)
      for (let cc = c0; cc <= c1; cc++) {
        const cx = -this.half + (cc + 0.5) * ECO_CELL_M - x;
        const cz = -this.half + (rr + 0.5) * ECO_CELL_M - z;
        if (cx * cx + cz * cz <= rad * rad) f(rr * n + cc);
      }
  }
  /** Lumière au point : part du disque de `LIGHT_RADIUS_M` hors de tout houppier (le sien exclu) × exposition. */
  light(x: number, z: number, self: Plant | null): number {
    let open = 0;
    let all = 0;
    this.forDisk(x, z, LIGHT_RADIUS_M, (i) => {
      let k = this.crowns[i] as number;
      if (self && self.tree && k > 0) {
        const cx = -this.half + ((i % this.n) + 0.5) * ECO_CELL_M - self.x;
        const cz = -this.half + (Math.floor(i / this.n) + 0.5) * ECO_CELL_M - self.z;
        if (cx * cx + cz * cz <= self.crownM * self.crownM) k--;
      }
      all++;
      if (k === 0) open++;
    });
    return (all > 0 ? open / all : 1) * (this.exposure[this.cellOf(x, z)] as number);
  }
  value(axis: EcoAxis, x: number, z: number, self: Plant | null): number {
    const i = this.cellOf(x, z);
    switch (axis) {
      case "moisture":
        return this.moisture[i] as number;
      case "slopeDeg":
        return this.slope[i] as number;
      case "altitude":
        return this.altitude[i] as number;
      case "light":
        return this.light(x, z, self);
    }
  }
}

function latitudeOf(world: WorldSolution): number {
  return world.lighting.time.latitudeDeg;
}

// ---------- structure spatiale ----------

interface Pattern {
  clarkEvansR: number;
  meanNnM: number;
  pairCorrelation: number[];
  kZ: number[];
  orientation4: number;
  orientation6: number;
}

/** Statistiques de structure d'un semis sur la carte (aire analysée A, carré de côté S pour les bords). */
export function patternStats(xs: Float64Array, zs: Float64Array, areaM2: number, sizeM: number): Pattern {
  const n = xs.length;
  const half = sizeM / 2;
  const rMax = PAIR_RADII_M[PAIR_RADII_M.length - 1] as number;
  const idx = new Buckets(xs, zs, 10, half);
  let sumNn = 0;
  let c4 = 0;
  let s4 = 0;
  let c6 = 0;
  let s6 = 0;
  let nn = 0;
  for (let i = 0; i < n; i++) {
    const q = idx.nearest(i, sizeM);
    if (!q) continue;
    sumNn += q.d;
    nn++;
    const a = Math.atan2(q.dz, q.dx);
    c4 += Math.cos(4 * a);
    s4 += Math.sin(4 * a);
    c6 += Math.cos(6 * a);
    s6 += Math.sin(6 * a);
  }
  const lambda = n / areaM2;
  const meanNn = nn > 0 ? sumNn / nn : NaN;
  // Donnelly (1978) : E[d] = 0,5 √(A/n) + (0,0514 + 0,041/√n) P / n
  const expected = 0.5 * Math.sqrt(areaM2 / n) + ((0.0514 + 0.041 / Math.sqrt(n)) * 4 * sizeM) / n;
  // K et g par translation
  const K = new Float64Array(PAIR_RADII_M.length);
  for (let i = 0; i < n; i++) {
    const x = xs[i] as number;
    const z = zs[i] as number;
    idx.visit(x, z, rMax, (j) => {
      if (j === i) return;
      const dx = (xs[j] as number) - x;
      const dz = (zs[j] as number) - z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d > rMax) return;
      const w = (sizeM * sizeM) / ((sizeM - Math.abs(dx)) * (sizeM - Math.abs(dz)));
      for (let k = 0; k < PAIR_RADII_M.length; k++) if (d <= (PAIR_RADII_M[k] as number)) K[k] = (K[k] as number) + w;
    });
  }
  const kHat: number[] = [];
  const kZ: number[] = [];
  for (let k = 0; k < PAIR_RADII_M.length; k++) {
    const r = PAIR_RADII_M[k] as number;
    const v = (K[k] as number) / (lambda * lambda * areaM2);
    kHat.push(v);
    kZ.push((v - Math.PI * r * r) / ((r * Math.sqrt(2 * Math.PI * areaM2)) / n));
  }
  const g: number[] = [];
  for (let k = 0; k < PAIR_RADII_M.length; k++) {
    const r1 = PAIR_RADII_M[k] as number;
    const r0 = k === 0 ? 0 : (PAIR_RADII_M[k - 1] as number);
    const k0 = k === 0 ? 0 : (kHat[k - 1] as number);
    g.push(((kHat[k] as number) - k0) / (Math.PI * (r1 * r1 - r0 * r0)));
  }
  return {
    clarkEvansR: meanNn / expected,
    meanNnM: meanNn,
    pairCorrelation: g,
    kZ,
    orientation4: nn > 0 ? Math.hypot(c4, s4) / nn : 0,
    orientation6: nn > 0 ? Math.hypot(c6, s6) / nn : 0,
  };
}

// ---------- trouées ----------

function gapsOf(m: Milieu, trees: readonly Plant[]): { gapShare: number; clearingAreasM2: number[] } {
  const n = m.n;
  const N = n * n;
  // distance au tronc le plus proche, bornée : marquage des disques de rayon GAP_DISTANCE_M
  const near = new Uint8Array(N);
  for (const p of trees) m.forDisk(p.x, p.z, GAP_DISTANCE_M, (i) => (near[i] = 1));
  const gap = new Uint8Array(N);
  let gapCells = 0;
  for (let i = 0; i < N; i++)
    if (m.forestable[i] && !near[i]) {
      gap[i] = 1;
      gapCells++;
    }
  const seen = new Uint8Array(N);
  const areas: number[] = [];
  const stack: number[] = [];
  for (let s = 0; s < N; s++) {
    if (!gap[s] || seen[s]) continue;
    let count = 0;
    stack.push(s);
    seen[s] = 1;
    while (stack.length) {
      const i = stack.pop() as number;
      count++;
      const c = i % n;
      const r = (i - c) / n;
      const next = [c > 0 ? i - 1 : -1, c < n - 1 ? i + 1 : -1, r > 0 ? i - n : -1, r < n - 1 ? i + n : -1];
      for (const j of next)
        if (j >= 0 && gap[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
    }
    const a = count * ECO_CELL_M * ECO_CELL_M;
    if (a >= CLEARING_MIN_M2) areas.push(a);
  }
  areas.sort((a, b) => b - a);
  return { gapShare: m.forestableCells > 0 ? gapCells / m.forestableCells : 0, clearingAreasM2: areas };
}

// ---------- tout ----------

export function ecologyStats(world: WorldSolution): EcologyStats {
  const plants = plantsOf(world);
  const m = new Milieu(world, plants);
  const S = world.terrain.sizeM;
  const areaM2 = m.landCells * ECO_CELL_M * ECO_CELL_M;
  const inLand = (p: Plant) => m.land[m.cellOf(p.x, p.z)] === 1;
  const trees = plants.filter((p) => p.tree);
  const xy = (list: readonly Plant[]) => ({ xs: Float64Array.from(list, (p) => p.x), zs: Float64Array.from(list, (p) => p.z) });

  const treesIn = trees.filter(inLand);
  const cp = treesIn.length >= MIN_SPECIES_N ? patternStats(xy(treesIn).xs, xy(treesIn).zs, areaM2, S) : null;
  const gaps = gapsOf(m, trees);

  const ids = [...new Set(plants.map((p) => p.assetId))].sort();
  const species: SpeciesStats[] = [];
  for (const id of ids) {
    const list = plants.filter((p) => p.assetId === id && inLand(p));
    if (list.length < MIN_SPECIES_N) continue;
    const asset = world.palette.assets[id] as AssetManifest;
    const { xs, zs } = xy(list);
    const pat = patternStats(xs, zs, areaM2, S);
    const maxSlope = asset.placement.maxSlopeDeg;
    const bg: Array<{ x: number; z: number }> = [];
    for (let z = -S / 2 + BACKGROUND_STEP_M / 2; z < S / 2; z += BACKGROUND_STEP_M)
      for (let x = -S / 2 + BACKGROUND_STEP_M / 2; x < S / 2; x += BACKGROUND_STEP_M) {
        const i = m.cellOf(x, z);
        if (m.land[i] && (m.slope[i] as number) <= maxSlope) bg.push({ x, z });
      }
    const axes = {} as Record<EcoAxis, AxisTest>;
    for (const axis of ECO_AXES) {
      const a = list.map((p) => m.value(axis, p.x, p.z, p));
      const b = bg.map((q) => m.value(axis, q.x, q.z, null));
      const t = mannWhitney(a, b);
      axes[axis] = { median: median(a), backgroundMedian: median(b), auc: t.auc, z: t.z };
    }
    species.push({
      assetId: id,
      stratum: list[0]?.tree ? "tree" : "shrub",
      n: list.length,
      densityPerHa: (list.length / areaM2) * 10_000,
      ...pat,
      axes,
    });
  }
  return {
    areaHa: areaM2 / 10_000,
    canopy: {
      n: treesIn.length,
      clarkEvansR: cp ? cp.clarkEvansR : NaN,
      pairCorrelation: cp ? cp.pairCorrelation : [],
      gapShare: gaps.gapShare,
      clearings: gaps.clearingAreasM2.length,
      clearingAreasM2: gaps.clearingAreasM2,
    },
    species,
  };
}
