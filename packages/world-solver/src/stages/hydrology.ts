/**
 * Étape 2 — HYDROLOGIE : champ de hauteur -> mer, lacs, rivières (`Water`) et lit creusé.
 *
 *   1. Mer : sommets sous `seaLevelM` reliés au bord de la carte.
 *   2. Comblement des dépressions par *Priority-Flood + ε* (Barnes, Lehman & Mulla, 2014),
 *      graines = bord de carte + mer. Deux surfaces sortent du même parcours :
 *        - `level` : comblement à plat (niveau de débordement), qui révèle les cuvettes ;
 *        - `routing` : comblement strictement croissant (pas ε ≥ 1 mm), où chaque sommet
 *          hors graine a au moins un voisin strictement plus bas.
 *   3. Les cuvettes des lacs demandés sont réservées ; les autres sont percées le long de
 *      leur chemin D8 (brèche hybride à la Lindsay, 2016), sur une profondeur bornée, avec
 *      des berges en pente. Une seconde inondation donne la surface définitive : les
 *      reliquats profonds deviennent des lacs naturels (nombre selon `climate.humidity`),
 *      les autres sont comblés à plat. Le terrain reste partout sous la surface d'écoulement.
 *   4. Direction d'écoulement D8 (plus grande pente sur `routing`) et accumulation par tri
 *      topologique (Kahn). La pluie suit `climate.humidity` ; une rivière demandée dans le
 *      blueprint reçoit à sa source l'apport d'un bassin versant extérieur à la carte.
 *   5. Lacs : contour = isoligne du niveau (marching squares), anti-horaire vu du dessus.
 *   6. Rivières : sommets drainant plus que le seuil, chaînés de la source à l'embouchure
 *      (lac, mer, bord ou confluence). Le profil de l'eau est lu sur `routing` : il descend
 *      STRICTEMENT d'un point au suivant, d'au moins 0,7 mm.
 *   7. Lit creusé sous la surface de l'eau, berges en pente douce, jamais sous `elevationRangeM[0]`.
 *
 * PUR et DÉTERMINISTE : files de priorité départagées par l'indice du sommet, parcours dans
 * l'ordre des indices, aucune itération sur un Map/Set, aucune fonction transcendante.
 */
import type { MapBlueprint, Qualitative, Vec2, Vec3, Water } from "@terraloom/contracts";
import type { Field2D } from "../core/field";
import { pointInPolygon, signedArea } from "../core/geometry";
import { RIVER_HEAD, clamp, type SolverWarning, type TerrainStageResult } from "./terrain";

// =====================================================================================
// constantes et petites fonctions
// =====================================================================================

/** Valeurs de `HydrologyResult.waterMask`. */
export const WATER_LAND = 0;
export const WATER_RIVER = 1;
export const WATER_LAKE = 2;
export const WATER_SEA = 3;

/** Pluie relative selon l'humidité du climat. */
export const RAINFALL: Readonly<Record<Qualitative, number>> = {
  very_low: 0.35,
  low: 0.6,
  medium: 1,
  high: 1.4,
  very_high: 1.9,
};

/** Bassin versant (m² × pluie) à partir duquel un écoulement devient une rivière, en part de la carte. */
export const RIVER_THRESHOLD_FRACTION = 0.04;

const SQRT2 = 1.4142135623730951;
/** Voisinage D8 : E, SE, S, SO, O, NO, N, NE. */
const NDX = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const NDZ = [0, 1, 1, 1, 0, -1, -1, -1] as const;
const NDIST = [1, SQRT2, 1, SQRT2, 1, SQRT2, 1, SQRT2] as const;

/** Pas ε du comblement : ≥ 1 mm et assez grand pour survivre à un passage en Float32. */
export function floodEpsilon(z: number): number {
  return 1e-3 + 4e-7 * Math.abs(z);
}

/** Largeur d'une rivière (m) selon son bassin versant (m² × pluie). */
export function riverWidthM(flowM2: number): number {
  return clamp(1.5 + 0.012 * Math.sqrt(flowM2), 1.5, 60);
}

/** Profondeur du lit (m) sous la surface de l'eau, selon la largeur. */
export function riverDepthM(widthM: number): number {
  return clamp(0.3 + 0.08 * widthM, 0.4, 3.5);
}

/** Pente des berges creusées (m/m). */
const BANK_SLOPE = 0.7;

// =====================================================================================
// file de priorité (tas binaire min, départagé par l'indice)
// =====================================================================================

class MinHeap {
  private readonly keys: Float64Array;
  private readonly ids: Int32Array;
  size = 0;

  constructor(capacity: number) {
    this.keys = new Float64Array(capacity);
    this.ids = new Int32Array(capacity);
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

  pop(): number {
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
}

// =====================================================================================
// sorties
// =====================================================================================

export interface HydrologyResult {
  water: Water;
  /** Le champ de `TerrainStageResult.heights`, lit des rivières creusé (modifié en place). */
  heights: Field2D;
  /** Écoulement accumulé par sommet (m² de bassin versant × pluie relative). */
  flow: Float32Array;
  /** Sommet aval D8 de chaque sommet ; −1 pour un exutoire (bord de carte, mer). */
  receivers: Int32Array;
  /** Surface d'écoulement comblée (m), strictement décroissante le long de `receivers`. */
  routing: Float64Array;
  /** Niveau de l'eau libre par sommet (lac, mer), NaN ailleurs. */
  waterLevel: Float32Array;
  /** WATER_LAND, WATER_RIVER, WATER_LAKE ou WATER_SEA par sommet. */
  waterMask: Uint8Array;
  /** Seuil de bassin versant (m² × pluie) au-delà duquel un sommet porte une rivière. */
  riverThreshold: number;
  /** Chemin de sommets de chaque rivière (même ordre que `water.rivers`), amont -> aval. */
  riverCells: Int32Array[];
  warnings: SolverWarning[];
}

// =====================================================================================
// étape
// =====================================================================================

interface LakeComponent {
  cells: number[];
  level: number;
  maxDepth: number;
  c0: number;
  c1: number;
  r0: number;
  r1: number;
  sumX: number;
  sumZ: number;
}

/** Lacs naturels (hors lacs demandés) autorisés selon l'humidité du climat. */
export const NATURAL_LAKES: Readonly<Record<Qualitative, number>> = {
  very_low: 0,
  low: 1,
  medium: 2,
  high: 3,
  very_high: 5,
};

/**
 * Priority-Flood classique (Barnes et al., 2014, algorithme 1) : niveau de débordement exact
 * de chaque sommet, c'est-à-dire le minimum, sur les chemins vers une graine, de la plus haute
 * cote rencontrée. Une cuvette remplie a ainsi un niveau rigoureusement uniforme.
 */
export function spillLevels(h: Float32Array, W: number, H: number, isSeed: Uint8Array): Float64Array {
  const N = W * H;
  const level = new Float64Array(N);
  const closed = new Uint8Array(N);
  const heap = new MinHeap(N);
  for (let i = 0; i < N; i++) {
    if (!isSeed[i]) continue;
    closed[i] = 1;
    level[i] = h[i] as number;
    heap.push(i, h[i] as number);
  }
  while (heap.size > 0) {
    const c = heap.pop();
    const lc = level[c] as number;
    const cc = c % W;
    const cr = (c - cc) / W;
    for (let k = 0; k < 8; k++) {
      const nc = cc + NDX[k];
      const nr = cr + NDZ[k];
      if (nc < 0 || nr < 0 || nc >= W || nr >= H) continue;
      const n = nr * W + nc;
      if (closed[n]) continue;
      closed[n] = 1;
      const hn = h[n] as number;
      const ln = hn > lc ? hn : lc;
      level[n] = ln;
      heap.push(n, ln);
    }
  }
  return level;
}

/**
 * Priority-Flood + ε (Barnes et al., 2014, algorithme 3) : surface comblée où chaque sommet
 * hors graine dépasse d'au moins ε le sommet qui l'a atteint. `level` est le niveau de
 * débordement : exact (`spillLevels`) si `exact`, sinon propagé le long du même parcours, juste
 * à quelques ε près (assez pour repérer les cuvettes, pas pour tracer une rive).
 * Départage déterministe : clé, puis indice ; file des cuvettes en FIFO.
 */
export function priorityFlood(h: Float32Array, W: number, H: number, isSeed: Uint8Array, exact = true): { routing: Float64Array; level: Float64Array } {
  const N = W * H;
  const routing = new Float64Array(N);
  const approx = exact ? null : new Float64Array(N);
  const closed = new Uint8Array(N);
  const heap = new MinHeap(N);
  const pit = new Int32Array(N);
  let pitHead = 0;
  let pitTail = 0;
  for (let i = 0; i < N; i++) {
    if (!isSeed[i]) continue;
    closed[i] = 1;
    routing[i] = h[i] as number;
    if (approx) approx[i] = h[i] as number;
    heap.push(i, h[i] as number);
  }
  while (pitHead < pitTail || heap.size > 0) {
    const c = pitHead < pitTail ? (pit[pitHead++] as number) : heap.pop();
    const zc = routing[c] as number;
    const lc = approx ? (approx[c] as number) : 0;
    const next = zc + floodEpsilon(zc);
    const cc = c % W;
    const cr = (c - cc) / W;
    for (let k = 0; k < 8; k++) {
      const nc = cc + NDX[k];
      const nr = cr + NDZ[k];
      if (nc < 0 || nr < 0 || nc >= W || nr >= H) continue;
      const n = nr * W + nc;
      if (closed[n]) continue;
      closed[n] = 1;
      const hn = h[n] as number;
      if (approx) approx[n] = hn > lc ? hn : lc;
      if (hn <= next) {
        routing[n] = next;
        pit[pitTail++] = n;
      } else {
        routing[n] = hn;
        heap.push(n, hn);
      }
    }
  }
  return { routing, level: approx ?? spillLevels(h, W, H, isSeed) };
}

/** D8 : voisin de plus grande pente sur `routing` ; −1 pour les graines (exutoires). */
export function flowReceivers(routing: Float64Array, W: number, H: number, isSeed: Uint8Array): Int32Array {
  const N = W * H;
  const receivers = new Int32Array(N).fill(-1);
  for (let i = 0; i < N; i++) {
    if (isSeed[i]) continue;
    const ic = i % W;
    const ir = (i - ic) / W;
    const zi = routing[i] as number;
    let best = -1;
    let bestSlope = 0;
    for (let k = 0; k < 8; k++) {
      const nc = ic + NDX[k];
      const nr = ir + NDZ[k];
      if (nc < 0 || nr < 0 || nc >= W || nr >= H) continue;
      const n = nr * W + nc;
      const slope = (zi - (routing[n] as number)) / NDIST[k];
      if (slope > bestSlope) {
        bestSlope = slope;
        best = n;
      }
    }
    receivers[i] = best;
  }
  return receivers;
}

/** Ordre topologique amont -> aval du graphe D8 (Kahn, sources prises dans l'ordre des indices). */
export function topologicalOrder(receivers: Int32Array): Int32Array {
  const N = receivers.length;
  const donors = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const r = receivers[i] as number;
    if (r >= 0) donors[r] = (donors[r] as number) + 1;
  }
  const order = new Int32Array(N);
  let qt = 0;
  for (let i = 0; i < N; i++) if (donors[i] === 0) order[qt++] = i;
  for (let qh = 0; qh < qt; qh++) {
    const r = receivers[order[qh] as number] as number;
    if (r < 0) continue;
    donors[r] = (donors[r] as number) - 1;
    if (donors[r] === 0) order[qt++] = r;
  }
  return order;
}

/** Composantes 8-connexes des sommets immergés (niveau > hauteur), hors mer, dans l'ordre des indices. */
function submergedComponents(f: Field2D, level: Float64Array, mask: Uint8Array): LakeComponent[] {
  const W = f.cols;
  const H = f.rows;
  const N = W * H;
  const h = f.data;
  const comps: LakeComponent[] = [];
  const seen = new Uint8Array(N);
  const stack: number[] = [];
  const submerged = (i: number) => mask[i] !== WATER_SEA && (level[i] as number) - (h[i] as number) > 1e-3;
  for (let s = 0; s < N; s++) {
    if (seen[s] || !submerged(s)) continue;
    const comp: LakeComponent = { cells: [], level: -Infinity, maxDepth: 0, c0: W, c1: 0, r0: H, r1: 0, sumX: 0, sumZ: 0 };
    seen[s] = 1;
    stack.push(s);
    while (stack.length > 0) {
      const c = stack.pop() as number;
      comp.cells.push(c);
      const cc = c % W;
      const cr = (c - cc) / W;
      const lv = level[c] as number;
      if (lv > comp.level) comp.level = lv;
      const depth = lv - (h[c] as number);
      if (depth > comp.maxDepth) comp.maxDepth = depth;
      if (cc < comp.c0) comp.c0 = cc;
      if (cc > comp.c1) comp.c1 = cc;
      if (cr < comp.r0) comp.r0 = cr;
      if (cr > comp.r1) comp.r1 = cr;
      comp.sumX += f.worldX(cc);
      comp.sumZ += f.worldZ(cr);
      for (let k = 0; k < 8; k++) {
        const nc = cc + NDX[k];
        const nr = cr + NDZ[k];
        if (nc < 0 || nr < 0 || nc >= W || nr >= H) continue;
        const n = nr * W + nc;
        if (seen[n] || !submerged(n)) continue;
        seen[n] = 1;
        stack.push(n);
      }
    }
    comps.push(comp);
  }
  return comps;
}

/**
 * Calcule mer, lacs et rivières, puis creuse le lit des rivières dans `terrain.heights`.
 * Lit `climate.humidity` et les ids du blueprint (pour nommer sans collision).
 *
 * Les dépressions du bruit qui ne deviennent pas des lacs sont traitées en hybride
 * comblement/brèche (Lindsay, 2016) : comblées jusqu'à `breachDepth` sous leur niveau de
 * débordement, puis percées le long de leur chemin D8 vers l'exutoire. Le terrain reste
 * ainsi sous la surface de l'eau partout où une rivière passe.
 */
export function solveHydrology(terrain: TerrainStageResult, blueprint: MapBlueprint): HydrologyResult {
  const f = terrain.heights;
  const W = f.cols;
  const H = f.rows;
  const N = W * H;
  const h = f.data;
  const spacing = f.spacingX;
  const cellArea = spacing * f.spacingZ;
  const mapArea = terrain.sizeM * terrain.sizeM;
  const [floorM, ceilM] = terrain.elevationRangeM;
  const sea = terrain.seaLevelM;
  const rain = RAINFALL[blueprint.climate.humidity];
  const warnings: SolverWarning[] = [];
  const mask = new Uint8Array(N);
  const isSeed = new Uint8Array(N);
  for (let r = 0; r < H; r++) {
    isSeed[r * W] = 1;
    isSeed[r * W + W - 1] = 1;
  }
  for (let c = 0; c < W; c++) {
    isSeed[c] = 1;
    isSeed[(H - 1) * W + c] = 1;
  }

  // ---- 1. mer reliée au bord
  if (sea !== null) {
    const queue = new Int32Array(N);
    let qt = 0;
    for (let i = 0; i < N; i++)
      if (isSeed[i] && (h[i] as number) < sea) {
        mask[i] = WATER_SEA;
        queue[qt++] = i;
      }
    for (let qh = 0; qh < qt; qh++) {
      const c = queue[qh] as number;
      const cc = c % W;
      const cr = (c - cc) / W;
      for (let k = 0; k < 8; k++) {
        const nc = cc + NDX[k];
        const nr = cr + NDZ[k];
        if (nc < 0 || nr < 0 || nc >= W || nr >= H) continue;
        const n = nr * W + nc;
        if (mask[n] === WATER_SEA || (h[n] as number) >= sea) continue;
        mask[n] = WATER_SEA;
        queue[qt++] = n;
      }
    }
    for (let i = 0; i < N; i++) if (mask[i] === WATER_SEA) isSeed[i] = 1;
  }

  // ---- 2. première inondation : les lacs demandés par le blueprint sont réservés
  const first = priorityFlood(h, W, H, isSeed, false);
  const comps1 = submergedComponents(f, first.level, mask);
  const compOf = new Int32Array(N).fill(-1);
  comps1.forEach((c, ci) => {
    for (const cell of c.cells) compOf[cell] = ci;
  });
  const keep = new Uint8Array(comps1.length);
  for (const feat of terrain.features) {
    if (feat.kind !== "lake") continue;
    const cc = clamp(Math.round(f.gridX(feat.center[0])), 0, W - 1);
    const cr = clamp(Math.round(f.gridZ(feat.center[1])), 0, H - 1);
    let ci = compOf[cr * W + cc] as number;
    if (ci < 0) {
      let bestD = 2 * feat.radiusM;
      comps1.forEach((c, k) => {
        const dx = c.sumX / c.cells.length - feat.center[0];
        const dz = c.sumZ / c.cells.length - feat.center[1];
        const d = Math.sqrt(dx * dx + dz * dz);
        if (c.maxDepth >= 0.3 && d < bestD) {
          bestD = d;
          ci = k;
        }
      });
    }
    if (ci >= 0) keep[ci] = 1;
  }
  const kept = new Uint8Array(N);
  comps1.forEach((c, ci) => {
    if (keep[ci]) for (const cell of c.cells) kept[cell] = 1;
  });

  // ---- 3. brèche des autres dépressions, profondeur limitée à `breachDepth`
  // Parcours amont -> aval : chaque sommet aval est abaissé sous son donneur, sans descendre
  // sous (niveau de débordement − breachDepth) de la dépression d'où vient l'eau.
  const breachDepth = clamp(0.06 * (ceilM - floorM), 1, 12);
  {
    const breachFloor = new Float64Array(N).fill(-Infinity);
    comps1.forEach((c, ci) => {
      if (keep[ci]) return;
      for (const cell of c.cells) breachFloor[cell] = c.level - breachDepth;
    });
    const before = h.slice();
    const rcv = flowReceivers(first.routing, W, H, isSeed);
    const order = topologicalOrder(rcv);
    for (let k = 0; k < N; k++) {
      const c = order[k] as number;
      const r = rcv[c] as number;
      if (r < 0 || kept[c] || kept[r] || mask[r] === WATER_SEA) continue;
      const lim = (h[c] as number) - 1e-4;
      if ((h[r] as number) <= lim) continue;
      let target = lim > (breachFloor[c] as number) ? lim : (breachFloor[c] as number);
      if (target < floorM) target = floorM;
      if (target < (h[r] as number)) {
        h[r] = target;
        if ((breachFloor[c] as number) > (breachFloor[r] as number)) breachFloor[r] = breachFloor[c] as number;
      }
    }
    // Élargissement : berges en pente de part et d'autre des tranchées de brèche.
    // Les tranchées sont figées avant l'élargissement : une berge abaissée n'en crée pas d'autre.
    const reach = 2;
    const breached = h.slice();
    for (let i = 0; i < N; i++) {
      const cut = (before[i] as number) - (breached[i] as number);
      if (cut <= 0.25) continue;
      const ic = i % W;
      const ir = (i - ic) / W;
      for (let dz = -reach; dz <= reach; dz++)
        for (let dx = -reach; dx <= reach; dx++) {
          const nc = ic + dx;
          const nr = ir + dz;
          if ((dx === 0 && dz === 0) || nc < 0 || nr < 0 || nc >= W || nr >= H) continue;
          const n = nr * W + nc;
          if (kept[n] || mask[n] === WATER_SEA) continue;
          // Jamais plus bas que la tranchée elle-même n'a été creusée : la berge suit le terrain.
          const hn = h[n] as number;
          let target = (breached[i] as number) + Math.sqrt(dx * dx + dz * dz) * spacing * BANK_SLOPE;
          if (target < hn - cut) target = hn - cut;
          if (target < hn) h[n] = target;
        }
    }
  }

  // ---- 4. seconde inondation : lacs demandés, reliquats profonds -> lacs naturels, le reste comblé
  const { routing, level } = priorityFlood(h, W, H, isSeed);
  const comps2 = submergedComponents(f, level, mask);
  const minNaturalArea = Math.max(400, mapArea * 0.0015);
  const corridor = riverCorridor(f, terrain);
  const natural = new Set<number>(
    comps2
      .map((c, i) => ({ c, i }))
      .filter(
        ({ c }) =>
          !c.cells.some((cell) => kept[cell] === 1 || corridor[cell] === 1) && c.maxDepth >= 1 && c.cells.length * cellArea >= minNaturalArea,
      )
      .sort((x, y) => y.c.cells.length - x.c.cells.length || x.i - y.i)
      .slice(0, NATURAL_LAKES[blueprint.climate.humidity])
      .map(({ i }) => i),
  );
  const lakeComps: LakeComponent[] = [];
  comps2.forEach((c, i) => {
    if (natural.has(i) || c.cells.some((cell) => kept[cell] === 1)) lakeComps.push(c);
    else for (const cell of c.cells) h[cell] = level[cell] as number;
  });
  const lakeOf = new Int32Array(N).fill(-1);
  const waterLevel = new Float32Array(N).fill(Number.NaN);
  lakeComps.forEach((c, li) => {
    for (const cell of c.cells) {
      lakeOf[cell] = li;
      mask[cell] = WATER_LAKE;
      waterLevel[cell] = c.level;
    }
  });
  if (sea !== null) for (let i = 0; i < N; i++) if (mask[i] === WATER_SEA) waterLevel[i] = sea;
  const lakePolygons = lakeComps.map((c, li) => lakeContour(f, c, li, lakeOf));

  // ---- 5. écoulement : D8, apports extérieurs, accumulation
  const receivers = flowReceivers(routing, W, H, isSeed);
  const riverThreshold = mapArea * RIVER_THRESHOLD_FRACTION;
  const flow = new Float64Array(N).fill(cellArea * rain);
  const riverSources: { id: string; cell: number }[] = [];
  for (const feat of terrain.features) {
    if (feat.kind !== "river" || !feat.path) continue;
    // Source juste après le mur de tête de la vallée, à quatre pas au moins du bord.
    const margin = 4 * spacing;
    const half = terrain.sizeM / 2;
    const first = Math.ceil(RIVER_HEAD * (feat.path.length - 1));
    const p = feat.path.find((q, k) => k >= first && half - Math.max(Math.abs(q[0]), Math.abs(q[1])) >= margin) ?? feat.path[Math.floor(feat.path.length / 2)];
    if (!p) continue;
    const cell = clamp(Math.round(f.gridZ(p[1])), 1, H - 2) * W + clamp(Math.round(f.gridX(p[0])), 1, W - 2);
    flow[cell] = (flow[cell] as number) + riverThreshold * (1.5 + 3 * feat.magnitude);
    riverSources.push({ id: feat.id, cell });
  }
  const order = topologicalOrder(receivers);
  for (let k = 0; k < N; k++) {
    const c = order[k] as number;
    const r = receivers[c] as number;
    if (r >= 0) flow[r] = (flow[r] as number) + (flow[c] as number);
  }

  // ---- 6. rivières
  const isRiver = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (mask[i] === WATER_LAND && (flow[i] as number) >= riverThreshold) isRiver[i] = 1;
  // Le cours d'une rivière demandée reste le cours principal à chaque confluence.
  const priority = new Uint8Array(N);
  for (const src of riverSources)
    for (let c = src.cell; c >= 0 && !priority[c]; c = receivers[c] as number) priority[c] = 1;
  const better = (i: number, cur: number) =>
    cur < 0 || (priority[i] as number) > (priority[cur] as number) || (priority[i] === priority[cur] && (flow[i] as number) > (flow[cur] as number));
  const riverMainDonor = new Int32Array(N).fill(-1);
  const mainDonor = new Int32Array(N).fill(-1);
  for (let i = 0; i < N; i++) {
    const r = receivers[i] as number;
    if (r < 0) continue;
    if (better(i, mainDonor[r] as number)) mainDonor[r] = i;
    if (isRiver[i] && isRiver[r] && better(i, riverMainDonor[r] as number)) riverMainDonor[r] = i;
  }
  const paths: number[][] = [];
  for (let head = 0; head < N; head++) {
    if (!isRiver[head] || riverMainDonor[head] !== -1) continue;
    const path: number[] = [];
    const up = mainDonor[head] as number;
    if (up >= 0 && mask[up] === WATER_LAKE) path.push(up); // départ au déversoir du lac
    path.push(head);
    let c = head;
    for (;;) {
      const r = receivers[c] as number;
      if (r < 0) break;
      path.push(r);
      if (!isRiver[r]) break; // lac ou mer : embouchure
      if (riverMainDonor[r] !== c) break; // confluence : l'affluent s'arrête sur le cours principal
      c = r;
    }
    if (path.length >= 5) paths.push(path);
  }
  const MAX_RIVERS = 48;
  let ranked = paths
    .map((p, i) => ({ p, i, out: flow[p[p.length - 1] as number] as number }))
    .sort((a, b) => b.out - a.out || a.i - b.i);
  if (ranked.length > MAX_RIVERS) {
    warnings.push({ stage: "hydrology", code: "too-many-rivers", message: `${ranked.length} rivières détectées, seules les ${MAX_RIVERS} plus grosses sont gardées` });
    ranked = ranked.slice(0, MAX_RIVERS);
  }

  // ---- 7. nommage : reliefs du blueprint d'abord, puis river-1, lake-1…
  const reserved = new Set<string>([
    ...blueprint.settlements.map((s) => s.id),
    ...blueprint.pois.map((p) => p.id),
    ...blueprint.terrain.features.map((t) => t.id),
  ]);
  const riverNames: (string | null)[] = ranked.map(() => null);
  const riverOf = new Int32Array(N).fill(-1);
  ranked.forEach(({ p }, ri) => {
    for (const cell of p) if (riverOf[cell] === -1 && mask[cell] === WATER_LAND) riverOf[cell] = ri;
  });
  for (const src of riverSources) {
    let c = src.cell;
    let guard = 0;
    while (c >= 0 && riverOf[c] === -1 && guard++ < N) c = receivers[c] as number;
    const ri = c >= 0 ? (riverOf[c] as number) : -1;
    if (ri >= 0 && riverNames[ri] === null) riverNames[ri] = src.id;
    else warnings.push({ stage: "hydrology", code: "river-not-formed", message: `la rivière "${src.id}" n'a pas pu être tracée` });
  }
  const lakeNames: (string | null)[] = lakeComps.map(() => null);
  for (const feat of terrain.features) {
    if (feat.kind !== "lake") continue;
    let best = -1;
    let bestD = Infinity;
    lakeComps.forEach((c, li) => {
      if (lakeNames[li] !== null) return;
      const poly = lakePolygons[li] as Vec2[];
      const dx = c.sumX / c.cells.length - feat.center[0];
      const dz = c.sumZ / c.cells.length - feat.center[1];
      const d = pointInPolygon(poly, feat.center[0], feat.center[1]) ? -1 : Math.sqrt(dx * dx + dz * dz);
      if (d < bestD) {
        bestD = d;
        best = li;
      }
    });
    if (best >= 0 && bestD <= 2 * feat.radiusM) lakeNames[best] = feat.id;
    else warnings.push({ stage: "hydrology", code: "lake-not-formed", message: `le lac "${feat.id}" n'a pas pu se former` });
  }
  const nameGen = (prefix: string) => {
    let k = 0;
    return () => {
      let id: string;
      do id = `${prefix}-${++k}`;
      while (reserved.has(id));
      return id;
    };
  };
  const nextRiver = nameGen("river");
  const nextLake = nameGen("lake");

  // ---- 8. géométrie des rivières (points sur la surface de l'eau)
  const stride = Math.max(1, Math.round(4 / spacing));
  const rivers: Water["rivers"] = [];
  const riverCells: Int32Array[] = [];
  ranked.forEach(({ p }, ri) => {
    let widthSum = 0;
    let widthCount = 0;
    for (const cell of p)
      if (mask[cell] === WATER_LAND) {
        widthSum += riverWidthM(flow[cell] as number);
        widthCount++;
      }
    const points: Vec3[] = [];
    for (let k = 0; k < p.length; k++) {
      if (k % stride !== 0 && k !== p.length - 1) continue;
      const cell = p[k] as number;
      const cc = cell % W;
      const cr = (cell - cc) / W;
      points.push([f.worldX(cc), routing[cell] as number, f.worldZ(cr)]);
    }
    rivers.push({
      id: riverNames[ri] ?? nextRiver(),
      widthM: Math.round((widthCount > 0 ? widthSum / widthCount : 1.5) * 100) / 100,
      points,
    });
    riverCells.push(Int32Array.from(p));
  });

  const lakesOut: Water["lakes"] = lakeComps.map((c, li) => ({
    id: lakeNames[li] ?? nextLake(),
    surfaceLevelM: c.level,
    polygon: lakePolygons[li] as Vec2[],
  }));

  // ---- 9. lit creusé
  for (const p of riverCells) carveRiver(f, p, routing, flow, mask, floorM);

  return {
    water: { seaLevelM: sea, rivers, lakes: lakesOut },
    heights: f,
    flow: Float32Array.from(flow),
    receivers,
    routing,
    waterLevel,
    waterMask: mask,
    riverThreshold,
    riverCells,
    warnings,
  };
}

/** Sommets proches du tracé des rivières demandées (un tiers de la demi-largeur de leur vallée). */
function riverCorridor(f: Field2D, terrain: TerrainStageResult): Uint8Array {
  const out = new Uint8Array(f.data.length);
  for (const feat of terrain.features) {
    if (feat.kind !== "river" || !feat.path) continue;
    const r = feat.radiusM / 3;
    for (let k = 1; k < feat.path.length; k++) {
      const [ax, az] = feat.path[k - 1] as Vec2;
      const [bx, bz] = feat.path[k] as Vec2;
      const c0 = Math.max(0, Math.floor(f.gridX(Math.min(ax, bx) - r)));
      const c1 = Math.min(f.cols - 1, Math.ceil(f.gridX(Math.max(ax, bx) + r)));
      const r0 = Math.max(0, Math.floor(f.gridZ(Math.min(az, bz) - r)));
      const r1 = Math.min(f.rows - 1, Math.ceil(f.gridZ(Math.max(az, bz) + r)));
      const dx = bx - ax;
      const dz = bz - az;
      const len2 = dx * dx + dz * dz;
      for (let row = r0; row <= r1; row++) {
        const z = f.worldZ(row);
        for (let col = c0; col <= c1; col++) {
          const x = f.worldX(col);
          const t = len2 > 0 ? clamp(((x - ax) * dx + (z - az) * dz) / len2, 0, 1) : 0;
          const ex = x - (ax + t * dx);
          const ez = z - (az + t * dz);
          if (ex * ex + ez * ez <= r * r) out[row * f.cols + col] = 1;
        }
      }
    }
  }
  return out;
}

// =====================================================================================
// creusement du lit
// =====================================================================================

function carveRiver(f: Field2D, path: Int32Array, routing: Float64Array, flow: Float64Array, mask: Uint8Array, floorM: number): void {
  const W = f.cols;
  const d = f.data;
  const spacing = f.spacingX;
  for (let k = 0; k + 1 < path.length; k++) {
    const a = path[k] as number;
    const b = path[k + 1] as number;
    if (mask[a] === WATER_LAKE || mask[a] === WATER_SEA) continue;
    const ac = a % W;
    const ar = (a - ac) / W;
    const bc = b % W;
    const br = (b - bc) / W;
    const ax = f.worldX(ac);
    const az = f.worldZ(ar);
    const bx = f.worldX(bc);
    const bz = f.worldZ(br);
    const sa = routing[a] as number;
    const sb = routing[b] as number;
    const width = riverWidthM(flow[a] as number);
    const depth = riverDepthM(width);
    const half = width / 2;
    const reach = half + (depth + 2) / BANK_SLOPE;
    const markR = Math.max(half, 0.5 * spacing);
    const c0 = Math.max(0, Math.floor(f.gridX(Math.min(ax, bx) - reach)));
    const c1 = Math.min(W - 1, Math.ceil(f.gridX(Math.max(ax, bx) + reach)));
    const r0 = Math.max(0, Math.floor(f.gridZ(Math.min(az, bz) - reach)));
    const r1 = Math.min(f.rows - 1, Math.ceil(f.gridZ(Math.max(az, bz) + reach)));
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz;
    for (let r = r0; r <= r1; r++) {
      const z = f.worldZ(r);
      for (let c = c0; c <= c1; c++) {
        const i = r * W + c;
        if (mask[i] === WATER_LAKE || mask[i] === WATER_SEA) continue;
        const x = f.worldX(c);
        const t = len2 > 0 ? clamp(((x - ax) * dx + (z - az) * dz) / len2, 0, 1) : 0;
        const ex = x - (ax + t * dx);
        const ez = z - (az + t * dz);
        const dist = Math.sqrt(ex * ex + ez * ez);
        if (dist > reach) continue;
        const surface = sa + (sb - sa) * t;
        let target: number;
        if (dist < half) {
          const q = dist / half;
          target = surface - depth * (1 - q * q);
        } else target = surface + (dist - half) * BANK_SLOPE;
        if (target < floorM) target = floorM;
        if (target < (d[i] as number)) d[i] = target;
        if (dist <= markR && mask[i] === WATER_LAND) mask[i] = WATER_RIVER;
      }
    }
  }
}

// =====================================================================================
// contour des lacs (marching squares sur niveau − hauteur)
// =====================================================================================

function lakeContour(f: Field2D, comp: LakeComponent, lakeIndex: number, lakeOf: Int32Array): Vec2[] {
  const W = f.cols;
  const h = f.data;
  const c0 = Math.max(0, comp.c0 - 1);
  const c1 = Math.min(W - 1, comp.c1 + 1);
  const r0 = Math.max(0, comp.r0 - 1);
  const r1 = Math.min(f.rows - 1, comp.r1 + 1);
  const bw = c1 - c0 + 1;
  const bh = r1 - r0 + 1;
  const L = comp.level;
  const val = new Float64Array(bw * bh);
  for (let r = 0; r < bh; r++)
    for (let c = 0; c < bw; c++) {
      const i = (r + r0) * W + c + c0;
      const dpt = L - (h[i] as number);
      val[r * bw + c] = lakeOf[i] === lakeIndex ? Math.max(dpt, 1e-6) : Math.min(dpt, -1e-4);
    }
  const hCount = (bw - 1) * bh;
  const edgeCount = hCount + bw * (bh - 1);
  const hid = (c: number, r: number) => r * (bw - 1) + c;
  const vid = (c: number, r: number) => hCount + r * bw + c;
  const p1 = new Int32Array(edgeCount).fill(-1);
  const p2 = new Int32Array(edgeCount).fill(-1);
  const link = (a: number, b: number) => {
    if (p1[a] === -1) p1[a] = b;
    else p2[a] = b;
    if (p1[b] === -1) p1[b] = a;
    else p2[b] = a;
  };
  for (let r = 0; r < bh - 1; r++)
    for (let c = 0; c < bw - 1; c++) {
      const tl = val[r * bw + c] as number;
      const tr = val[r * bw + c + 1] as number;
      const br = val[(r + 1) * bw + c + 1] as number;
      const bl = val[(r + 1) * bw + c] as number;
      const code = (tl > 0 ? 8 : 0) | (tr > 0 ? 4 : 0) | (br > 0 ? 2 : 0) | (bl > 0 ? 1 : 0);
      if (code === 0 || code === 15) continue;
      const T = hid(c, r);
      const B = hid(c, r + 1);
      const Le = vid(c, r);
      const Ri = vid(c + 1, r);
      const centerIn = tl + tr + br + bl > 0;
      switch (code) {
        case 1:
        case 14:
          link(Le, B);
          break;
        case 2:
        case 13:
          link(B, Ri);
          break;
        case 3:
        case 12:
          link(Le, Ri);
          break;
        case 4:
        case 11:
          link(T, Ri);
          break;
        case 6:
        case 9:
          link(T, B);
          break;
        case 7:
        case 8:
          link(T, Le);
          break;
        case 5: // tr et bl dans l'eau
          if (centerIn) {
            link(T, Le);
            link(B, Ri);
          } else {
            link(T, Ri);
            link(Le, B);
          }
          break;
        case 10: // tl et br dans l'eau
          if (centerIn) {
            link(T, Ri);
            link(Le, B);
          } else {
            link(T, Le);
            link(B, Ri);
          }
          break;
      }
    }
  const point = (e: number): Vec2 => {
    let ia: number;
    let ib: number;
    let ca: number;
    let ra: number;
    let horizontal: boolean;
    if (e < hCount) {
      ra = Math.floor(e / (bw - 1));
      ca = e - ra * (bw - 1);
      ia = ra * bw + ca;
      ib = ia + 1;
      horizontal = true;
    } else {
      const k = e - hCount;
      ra = Math.floor(k / bw);
      ca = k - ra * bw;
      ia = ra * bw + ca;
      ib = ia + bw;
      horizontal = false;
    }
    const va = val[ia] as number;
    const vb = val[ib] as number;
    const t = va / (va - vb);
    const gc = c0 + ca + (horizontal ? t : 0);
    const gr = r0 + ra + (horizontal ? 0 : t);
    return [f.originX + (gc / (f.cols - 1)) * f.extentX, f.originZ + (gr / (f.rows - 1)) * f.extentZ];
  };
  const visited = new Uint8Array(edgeCount);
  let best: Vec2[] = [];
  let bestArea = 0;
  for (let e = 0; e < edgeCount; e++) {
    if (p1[e] === -1 || visited[e]) continue;
    const loop: Vec2[] = [];
    let prev = -1;
    let cur = e;
    for (;;) {
      visited[cur] = 1;
      loop.push(point(cur));
      const a = p1[cur] as number;
      const b = p2[cur] as number;
      const nxt = prev === -1 ? a : a === prev ? b : a;
      prev = cur;
      cur = nxt;
      if (cur === -1 || cur === e || visited[cur]) break;
    }
    const area = Math.abs(signedArea(loop));
    if (loop.length >= 3 && area > bestArea) {
      bestArea = area;
      best = loop;
    }
  }
  let poly = simplifyClosed(best, 0.3 * f.spacingX);
  if (poly.length < 3) poly = best;
  // Anti-horaire vu du dessus (Nord = −Z en haut) <=> aire signée négative dans le repère (x, z).
  if (signedArea(poly) > 0) poly.reverse();
  return poly;
}

/** Douglas–Peucker sur un anneau fermé (coupé entre le premier sommet et le plus éloigné). */
function simplifyClosed(ring: Vec2[], tolerance: number): Vec2[] {
  const n = ring.length;
  if (n <= 4) return ring.slice();
  const p0 = ring[0] as Vec2;
  let far = 0;
  let farD = -1;
  for (let i = 1; i < n; i++) {
    const p = ring[i] as Vec2;
    const d = (p[0] - p0[0]) * (p[0] - p0[0]) + (p[1] - p0[1]) * (p[1] - p0[1]);
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[far] = 1;
  const tol2 = tolerance * tolerance;
  const stack: [number, number][] = [
    [0, far],
    [far, n],
  ];
  while (stack.length > 0) {
    const [a, b] = stack.pop() as [number, number];
    const pa = ring[a % n] as Vec2;
    const pb = ring[b % n] as Vec2;
    const dx = pb[0] - pa[0];
    const dz = pb[1] - pa[1];
    const len2 = dx * dx + dz * dz;
    let worst = -1;
    let worstD = tol2;
    for (let i = a + 1; i < b; i++) {
      const p = ring[i] as Vec2;
      let t = len2 > 0 ? ((p[0] - pa[0]) * dx + (p[1] - pa[1]) * dz) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = p[0] - (pa[0] + t * dx);
      const ez = p[1] - (pa[1] + t * dz);
      const d = ex * ex + ez * ez;
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(ring[i] as Vec2);
  return out;
}
