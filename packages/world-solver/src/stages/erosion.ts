/**
 * Érosion du relief (lot R1) : puissance du courant, diffusion de versant et érosion thermique.
 *
 *   1. `streamPowerErosion` — loi de puissance du courant dh/dt = −K·A^½·S, résolue implicitement le long de
 *      l'arbre de drainage (Braun et Willett, 2013), alternée avec une diffusion linéaire de versant et le
 *      comblement progressif des cuvettes (alluvionnement). Elle tourne
 *      sur une grille grossière (257 sommets de côté au plus) : c'est elle qui dessine le réseau de vallées
 *      (talwegs ramifiés, profils concaves, crêtes affûtées). La correction est ensuite ramenée à la pleine
 *      résolution par interpolation de Catmull-Rom (C¹, sans pli de maille) et AJOUTÉE au champ fin : le détail
 *      fin est conservé. Les directions d'écoulement sont tirées comme un D8 « à pente perturbée » (à la Rho8,
 *      Fairfield et Leymarie, 1991) pour que les talwegs ne suivent pas les huit directions de la grille.
 *   2. `thermalErosion` — chute de pierres puis glissement. Les parois (roche en place : là où le relief
 *      dessiné dépasse 45 à 58°) reculent un peu et leurs débris descendent jusqu'au pied ; puis la matière
 *      glisse au-delà d'un angle de talus variable : 33 à 37° pour un sol ou des débris (bruit), jusqu'à 68° pour
 *      la roche nue. Les débris forment des cônes au pied des parois : ce sont les éboulis (`deposit`).
 *
 * PUR et DÉTERMINISTE : aucun aléa hors des graines, hachage entier pour la perturbation des pentes, parcours dans
 * l'ordre des indices, et seulement + − × / sqrt dans le chemin chaud (aucune fonction transcendante).
 */
import { Field2D } from "../core/field";
import { createFbm } from "../core/noise";
import { flowReceivers, priorityFlood, topologicalOrder } from "./hydrology";

const SQRT2 = 1.4142135623730951;
const NDX = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const NDZ = [0, 1, 1, 1, 0, -1, -1, -1] as const;
const NDIST = [1, SQRT2, 1, SQRT2, 1, SQRT2, 1, SQRT2] as const;

/** tan(33°), tan(37°), tan(80°) : talus d'un sol (bornes du bruit) et de la roche nue. */
const TAN_33 = 0.6494075931975106;
const TAN_37 = 0.7535540501027942;
const TAN_80 = 5.671281819617709;
/** tan(40°), tan(45°), tan(58°), tan(75°) : pied d'éboulis, début et fin de la roche en place, paroi verticale. */
const TAN_40 = 0.8390996311772799;
const TAN_45 = 1;
const TAN_58 = 1.6003345290410507;
const TAN_75 = 3.7320508075688776;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Hachage entier 32 bits -> [0, 1) (Murmur3, finaliseur). */
function hash01(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// =====================================================================================
// rééchantillonnage
// =====================================================================================

/** Grille grossière : moyenne pondérée en tente (largeur 2·factor), adjointe de l'interpolation linéaire. */
export function downsampleTent(fine: ArrayLike<number>, fineRes: number, factor: number): Float64Array {
  const res = (fineRes - 1) / factor + 1;
  const out = new Float64Array(res * res);
  const tmp = new Float64Array(res * fineRes);
  const w = (d: number) => factor - Math.abs(d);
  // lignes fines -> colonnes grossières
  for (let r = 0; r < fineRes; r++)
    for (let c = 0; c < res; c++) {
      let s = 0;
      let ws = 0;
      for (let d = -factor + 1; d < factor; d++) {
        const x = c * factor + d;
        if (x < 0 || x >= fineRes) continue;
        s += w(d) * (fine[r * fineRes + x] as number);
        ws += w(d);
      }
      tmp[r * res + c] = s / ws;
    }
  for (let c = 0; c < res; c++)
    for (let r = 0; r < res; r++) {
      let s = 0;
      let ws = 0;
      for (let d = -factor + 1; d < factor; d++) {
        const y = r * factor + d;
        if (y < 0 || y >= fineRes) continue;
        s += w(d) * (tmp[y * res + c] as number);
        ws += w(d);
      }
      out[r * res + c] = s / ws;
    }
  return out;
}

/** Poids de Catmull-Rom pour les quatre échantillons autour de t ∈ [0, 1). */
function catmullRom(t: number, out: Float64Array): void {
  const t2 = t * t;
  const t3 = t2 * t;
  out[0] = 0.5 * (-t3 + 2 * t2 - t);
  out[1] = 0.5 * (3 * t3 - 5 * t2 + 2);
  out[2] = 0.5 * (-3 * t3 + 4 * t2 + t);
  out[3] = 0.5 * (t3 - t2);
}

/** Interpolation de Catmull-Rom séparable d'une grille grossière vers la grille fine (bords répliqués). */
export function upsampleCubic(coarse: ArrayLike<number>, res: number, factor: number): Float64Array {
  if (factor === 1) return Float64Array.from(coarse as ArrayLike<number>);
  const fineRes = (res - 1) * factor + 1;
  const weights: Float64Array[] = [];
  for (let k = 0; k < factor; k++) {
    const w = new Float64Array(4);
    catmullRom(k / factor, w);
    weights.push(w);
  }
  const at = (i: number) => (i < 0 ? 0 : i >= res ? res - 1 : i);
  const tmp = new Float64Array(res * fineRes);
  for (let r = 0; r < res; r++)
    for (let x = 0; x < fineRes; x++) {
      const c = Math.floor(x / factor);
      const k = x - c * factor;
      if (k === 0) {
        tmp[r * fineRes + x] = coarse[r * res + at(c)] as number;
        continue;
      }
      const w = weights[k] as Float64Array;
      let s = 0;
      for (let j = 0; j < 4; j++) s += (w[j] as number) * (coarse[r * res + at(c - 1 + j)] as number);
      tmp[r * fineRes + x] = s;
    }
  const out = new Float64Array(fineRes * fineRes);
  for (let y = 0; y < fineRes; y++) {
    const r = Math.floor(y / factor);
    const k = y - r * factor;
    for (let x = 0; x < fineRes; x++) {
      if (k === 0) {
        out[y * fineRes + x] = tmp[at(r) * fineRes + x] as number;
        continue;
      }
      const w = weights[k] as Float64Array;
      let s = 0;
      for (let j = 0; j < 4; j++) s += (w[j] as number) * (tmp[at(r - 1 + j) * fineRes + x] as number);
      out[y * fineRes + x] = s;
    }
  }
  return out;
}

// =====================================================================================
// puissance du courant
// =====================================================================================

export interface StreamPowerParams {
  /** Itérations (pas de temps implicites). */
  iterations: number;
  /** K·dt (m^0) : relaxation d'un sommet vers son aval, F = K·dt·√A / L. */
  kdt: number;
  /** Diffusion de versant par itération, sans dimension (≤ 0,2 pour la stabilité). */
  diffusion: number;
  /** Perturbation relative des pentes pour le choix de l'aval (0 = D8 strict). */
  jitter: number;
  /** Côté de la grille de calcul (sommets) au plus. */
  maxResolution: number;
  /** Part de la profondeur d'une cuvette comblée à chaque itération (alluvionnement), 0..1. */
  infill: number;
  /** L'arbre de drainage (comblement, avals, ordre, aires) est recalculé toutes les `treeEvery` itérations. */
  treeEvery: number;
}

export function defaultStreamPowerParams(erosion: number): StreamPowerParams {
  const e = clamp(erosion, 0, 1);
  return { iterations: e > 0 ? 32 : 0, kdt: 0.018 * e, diffusion: 0.06, jitter: 1.0, maxResolution: 257, infill: 0.22, treeEvery: 2 };
}

/** Aval de chaque sommet sur la surface comblée, par plus grande pente perturbée ; −1 pour un exutoire. */
function jitteredReceivers(routing: Float64Array, W: number, H: number, isSeed: Uint8Array, jitter: number, salt: number): Int32Array {
  if (jitter <= 0) return flowReceivers(routing, W, H, isSeed);
  const N = W * H;
  const rec = new Int32Array(N).fill(-1);
  for (let i = 0; i < N; i++) {
    if (isSeed[i]) continue;
    const ic = i % W;
    const ir = (i - ic) / W;
    const zi = routing[i] as number;
    let best = -1;
    let bestScore = 0;
    for (let k = 0; k < 8; k++) {
      const nc = ic + NDX[k];
      const nr = ir + NDZ[k];
      if (nc < 0 || nr < 0 || nc >= W || nr >= H) continue;
      const n = nr * W + nc;
      const slope = (zi - (routing[n] as number)) / NDIST[k];
      if (slope <= 0) continue;
      const score = slope * (1 + jitter * (hash01(i * 8 + k, salt) - 0.5));
      if (score > bestScore) {
        bestScore = score;
        best = n;
      }
    }
    rec[i] = best;
  }
  return rec;
}

export interface StreamPowerResult {
  /** Itérations effectuées et grille de calcul. */
  iterations: number;
  resolution: number;
  /** Abaissement maximal d'un sommet (m). */
  maxIncisionM: number;
}

/**
 * Érosion par puissance du courant et diffusion de versant, en place sur `heights` (champ fin carré 2^n + 1).
 * Les bords de la carte sont les exutoires (niveau de base fixe) ; aucun sommet ne descend sous `floorM`.
 */
export function streamPowerErosion(heights: Field2D, params: StreamPowerParams, seed: number, floorM: number, baseLevelM: number | null = null): StreamPowerResult {
  const fineRes = heights.cols;
  if (params.iterations <= 0 || params.kdt <= 0) return { iterations: 0, resolution: fineRes, maxIncisionM: 0 };
  let factor = 1;
  while ((fineRes - 1) / factor > params.maxResolution - 1 && ((fineRes - 1) / factor) % 2 === 0) factor *= 2;
  const res = (fineRes - 1) / factor + 1;
  const spacing = heights.spacingX * factor;
  const cellArea = spacing * spacing;
  const N = res * res;
  const before = downsampleTent(heights.data, fineRes, factor);
  const h = Float64Array.from(before);
  const isSeed = new Uint8Array(N);
  for (let k = 0; k < res; k++) {
    isSeed[k] = 1;
    isSeed[(res - 1) * res + k] = 1;
    isSeed[k * res] = 1;
    isSeed[k * res + res - 1] = 1;
  }
  // mer : niveau de base, comme les bords
  if (baseLevelM !== null) for (let i = 0; i < N; i++) if ((h[i] as number) <= baseLevelM) isSeed[i] = 1;
  const h32 = new Float32Array(N);
  const area = new Float64Array(N);
  const lap = new Float64Array(N);
  let rec: Int32Array = new Int32Array(0);
  let order: Int32Array = new Int32Array(0);
  let level: Float64Array = new Float64Array(0);
  for (let it = 0; it < params.iterations; it++) {
    if (it % Math.max(1, params.treeEvery) === 0) {
      for (let i = 0; i < N; i++) h32[i] = h[i] as number;
      const flood = priorityFlood(h32, res, res, isSeed, false);
      level = flood.level;
      rec = jitteredReceivers(flood.routing, res, res, isSeed, params.jitter, seed + it * 7919);
      order = topologicalOrder(rec);
      // aire drainée, de l'amont vers l'aval
      area.fill(cellArea);
      for (let k = 0; k < N; k++) {
        const i = order[k] as number;
        const r = rec[i] as number;
        if (r >= 0) area[r] = (area[r] as number) + (area[i] as number);
      }
    }
    // alluvionnement : les cuvettes se comblent peu à peu vers leur niveau de débordement
    if (params.infill > 0)
      for (let i = 0; i < N; i++) {
        const l = level[i] as number;
        const hi = h[i] as number;
        if (l > hi) h[i] = hi + params.infill * (l - hi);
      }
    // incision implicite, de l'aval vers l'amont : h_i <- (h_i + F h_r) / (1 + F)
    for (let k = N - 1; k >= 0; k--) {
      const i = order[k] as number;
      const r = rec[i] as number;
      if (r < 0) continue;
      const hr = h[r] as number;
      const hi = h[i] as number;
      if (hi <= hr) continue; // cuvette : pas d'incision (le comblement est l'affaire de l'hydrologie)
      const dc = (r % res) - (i % res);
      const L = dc !== 0 && r - i !== dc ? SQRT2 * spacing : spacing;
      const F = (params.kdt * Math.sqrt(area[i] as number)) / L;
      let v = (hi + F * hr) / (1 + F);
      if (v < floorM) v = floorM;
      h[i] = v;
    }
    // diffusion de versant (Jacobi, bords fixes)
    if (params.diffusion > 0) {
      for (let r = 1; r < res - 1; r++)
        for (let c = 1; c < res - 1; c++) {
          const i = r * res + c;
          lap[i] = (h[i - 1] as number) + (h[i + 1] as number) + (h[i - res] as number) + (h[i + res] as number) - 4 * (h[i] as number);
        }
      for (let r = 1; r < res - 1; r++)
        for (let c = 1; c < res - 1; c++) {
          const i = r * res + c;
          h[i] = (h[i] as number) + params.diffusion * (lap[i] as number);
        }
    }
  }
  const delta = new Float64Array(N);
  let maxIncision = 0;
  for (let i = 0; i < N; i++) {
    const d = (h[i] as number) - (before[i] as number);
    delta[i] = d;
    if (-d > maxIncision) maxIncision = -d;
  }
  // Une passe binomiale [1 2 1]/4 retire de la correction la fréquence de la maille grossière (une incision d'un
  // seul sommet le long d'une direction D8), qui deviendrait un sillon rectiligne une fois interpolée.
  const smoothDelta = factor > 1 ? binomial(delta, res) : delta;
  // bords : niveau de base fixe, même après lissage
  for (let k = 0; k < res; k++) {
    smoothDelta[k] = 0;
    smoothDelta[(res - 1) * res + k] = 0;
    smoothDelta[k * res] = 0;
    smoothDelta[k * res + res - 1] = 0;
  }
  const fine = upsampleCubic(smoothDelta, res, factor);
  const data = heights.data;
  for (let i = 0; i < data.length; i++) {
    const v = (data[i] as number) + (fine[i] as number);
    data[i] = v < floorM ? floorM : v;
  }
  return { iterations: params.iterations, resolution: res, maxIncisionM: maxIncision };
}

/** Filtre binomial séparable [1 2 1]/4, bords répliqués. */
export function binomial(src: Float64Array, res: number): Float64Array {
  const at = (i: number) => (i < 0 ? 0 : i >= res ? res - 1 : i);
  const tmp = new Float64Array(src.length);
  for (let r = 0; r < res; r++)
    for (let c = 0; c < res; c++)
      tmp[r * res + c] = 0.25 * (src[r * res + at(c - 1)] as number) + 0.5 * (src[r * res + c] as number) + 0.25 * (src[r * res + at(c + 1)] as number);
  const out = new Float64Array(src.length);
  for (let r = 0; r < res; r++)
    for (let c = 0; c < res; c++)
      out[r * res + c] = 0.25 * (tmp[at(r - 1) * res + c] as number) + 0.5 * (tmp[r * res + c] as number) + 0.25 * (tmp[at(r + 1) * res + c] as number);
  return out;
}

// =====================================================================================
// érosion thermique
// =====================================================================================

export interface ThermalParams {
  iterations: number;
  /** Part de l'excès déplacée à chaque itération (0..1). */
  rate: number;
  /** Recul maximal d'une paroi verticale par chute de pierres (m) ; 0 ou absent : pas de chute. */
  rockfallM?: number;
}

export function defaultThermalParams(erosion: number): ThermalParams {
  const e = clamp(erosion, 0, 1);
  return { iterations: Math.ceil(32 * e), rate: 0.5, rockfallM: 2 * e };
}

export interface ThermalResult {
  /** Épaisseur nette déposée par le glissement (m) : les éboulis. */
  deposit: Float32Array;
  /** Roche en place, 0..1 : là où le relief, avant glissement, est plus raide que le talus d'un sol. */
  rock: Float32Array;
  /** Itérations effectuées (le glissement s'arrête plus tôt s'il n'y a plus rien à déplacer). */
  iterations: number;
}

/**
 * Érosion thermique, en place : à chaque itération, un sommet plus raide que son talus vers ses voisins plus bas
 * leur cède une part de l'excès (répartie selon l'excès), en deux temps (calcul puis application) pour que le
 * résultat ne dépende pas de l'ordre de parcours.
 */
export function thermalErosion(heights: Field2D, params: ThermalParams, seed: number): ThermalResult {
  const W = heights.cols;
  const H = heights.rows;
  const N = W * H;
  const d = heights.spacingX;
  const h = heights.data;
  const deposit = new Float32Array(N);
  // Roche en place : pente lissée (≈ 7 m) du relief avant glissement, de 45° à 58°.
  const smooth = heights.blur(Math.max(1, Math.round(3 / d)), 2);
  const rock = new Float32Array(N);
  const g: [number, number] = [0, 0];
  for (let r = 0; r < H; r++)
    for (let c = 0; c < W; c++) {
      smooth.gradientAt(c, r, g);
      const s = Math.sqrt(g[0] * g[0] + g[1] * g[1]);
      const t = clamp((s - TAN_45) / (TAN_58 - TAN_45), 0, 1);
      rock[r * W + c] = t * t * (3 - 2 * t);
    }
  if (params.iterations <= 0) return { deposit, rock, iterations: 0 };
  // Chute de pierres : chaque sommet de paroi recule (jusqu'à `rockfallM` pour une paroi verticale) et ses
  // débris descendent la ligne de plus grande pente jusqu'au premier sommet plus doux que 40° : le pied.
  const rf = params.rockfallM ?? 0;
  if (rf > 0) {
    const descent = (i: number): [number, number] => {
      const c = i % W;
      const r = (i - c) / W;
      let best = -1;
      let bs = 0;
      for (let k = 0; k < 8; k++) {
        const nc = c + NDX[k];
        const nr = r + NDZ[k];
        if (nc < 0 || nr < 0 || nc >= W || nr >= H) continue;
        const j = nr * W + nc;
        const sl = ((h[i] as number) - (h[j] as number)) / ((NDIST[k] as number) * d);
        if (sl > bs) {
          bs = sl;
          best = j;
        }
      }
      return [best, bs];
    };
    // pied de la ligne de plus grande pente depuis un sommet, mémoïsé (les chemins se rejoignent)
    const footOf = new Int32Array(N).fill(-1);
    const path: number[] = [];
    const foot = (start: number): number => {
      path.length = 0;
      let j = start;
      for (let guard = 0; guard < 4 * (W + H); guard++) {
        const known = footOf[j] as number;
        if (known >= 0) {
          j = known;
          break;
        }
        path.push(j);
        const [next, s2] = descent(j);
        if (next < 0 || s2 <= TAN_40) break;
        j = next;
      }
      for (const p of path) footOf[p] = j;
      return j;
    };
    const moves: number[] = [];
    for (let i = 0; i < N; i++) {
      const rk = rock[i] as number;
      if (rk <= 0) continue;
      const [j0, sl] = descent(i);
      if (j0 < 0 || sl <= TAN_45) continue;
      const amount = rf * rk * clamp((sl - TAN_45) / (TAN_75 - TAN_45), 0, 1);
      if (amount <= 0) continue;
      moves.push(i, foot(j0), amount);
    }
    // Appliqué après le parcours (les chemins ne dépendent pas de l'ordre des parois). Les débris sont étalés
    // (flou d'environ 2 m) avant d'être posés : sinon tout le recul d'une paroi tomberait sur un seul sommet.
    const debris = heights.like();
    for (let k = 0; k < moves.length; k += 3) {
      const i = moves[k] as number;
      const j = moves[k + 1] as number;
      const a = moves[k + 2] as number;
      h[i] = (h[i] as number) - a;
      debris.data[j] = (debris.data[j] as number) + a;
    }
    const spread = debris.blur(Math.max(1, Math.round(2 / d)), 2).data;
    for (let i = 0; i < N; i++) {
      const a = spread[i] as number;
      if (a === 0) continue;
      h[i] = (h[i] as number) + a;
      deposit[i] = (deposit[i] as number) + a;
    }
  }
  // Talus : sol de 33° à 37° (bruit d'environ 12 m), roche nue 80° (une paroi recule par chutes, elle ne se
  // couche pas) ; dès 30 cm de débris (tombés ou glissés), un sommet se comporte en sol.
  const noise = createFbm(seed, { octaves: 3, frequency: 1 });
  const soilTalus = new Float64Array(N).fill(Number.NaN);
  const out = thermalErosionWith(heights, params, (i, c, r, slid) => {
    let soil = soilTalus[i] as number;
    if (soil !== soil) {
      const n = clamp(0.5 + 0.7 * noise((c * d) / 12, (r * d) / 12), 0, 1);
      soil = TAN_33 + (TAN_37 - TAN_33) * n;
      soilTalus[i] = soil;
    }
    const bare = (rock[i] as number) * (1 - clamp(((deposit[i] as number) + slid) / 0.3, 0, 1));
    return soil + (TAN_80 - soil) * bare;
  });
  for (let i = 0; i < N; i++) {
    const v = (deposit[i] as number) + (out.deposit[i] as number);
    deposit[i] = v > 0 ? v : 0;
  }
  return { deposit, rock, iterations: out.iterations };
}

/**
 * Cœur du glissement thermique, talus (tan) fourni par sommet, au plus tôt tan 33° (pré-test) ; `slid` est
 * l'épaisseur nette déjà glissée sur ce sommet. En place ; rend l'épaisseur nette déposée et le nombre
 * d'itérations effectuées.
 */
export function thermalErosionWith(
  heights: Field2D,
  params: ThermalParams,
  talusOf: (i: number, col: number, row: number, slid: number) => number,
): { deposit: Float32Array; iterations: number } {
  const W = heights.cols;
  const H = heights.rows;
  const N = W * H;
  const d = heights.spacingX;
  const h = heights.data;
  const deposit = new Float32Array(N);
  if (params.iterations <= 0) return { deposit, iterations: 0 };
  const talusAt = (i: number, c: number, r: number): number => Math.max(TAN_33, talusOf(i, c, r, deposit[i] as number));
  // Ensemble actif : seul un sommet dont un voisin (ou lui-même) a changé peut dépasser son talus ; le
  // résultat est identique, au bit près, à un balayage complet (mêmes sources, dans l'ordre des indices).
  const delta = new Float64Array(N);
  const ex = new Float64Array(8);
  const dh = new Float64Array(8);
  const nb = new Int32Array(8);
  // voisins : décalage d'indice, distance (m) et seuil du plus petit talus possible (tan 33° × distance)
  const OFF = new Int32Array(8);
  const DIST = new Float64Array(8);
  const MIN_DROP = new Float64Array(8);
  for (let k = 0; k < 8; k++) {
    OFF[k] = NDZ[k] * W + NDX[k];
    DIST[k] = (NDIST[k] as number) * d;
    MIN_DROP[k] = TAN_33 * (DIST[k] as number);
  }
  let active = new Int32Array(N);
  let spare = new Int32Array(N);
  for (let i = 0; i < N; i++) active[i] = i;
  let activeCount = N;
  const changed = new Int32Array(N);
  const listed = new Uint8Array(N);
  const mark = new Uint8Array(N);
  let done = 0;
  for (let it = 0; it < params.iterations && activeCount > 0; it++) {
    let changedCount = 0;
    for (let a = 0; a < activeCount; a++) {
      const i = active[a] as number;
      const c = i % W;
      const r = (i - c) / W;
      const hi = h[i] as number;
      const interior = c > 0 && r > 0 && c < W - 1 && r < H - 1;
      // une seule lecture des voisins ; pré-test : aucune chute n'atteint le plus petit talus possible
      let any = false;
      for (let k = 0; k < 8; k++) {
        let j = -1;
        if (interior) j = i + (OFF[k] as number);
        else {
          const nc = c + NDX[k];
          const nr = r + NDZ[k];
          if (nc >= 0 && nr >= 0 && nc < W && nr < H) j = nr * W + nc;
        }
        nb[k] = j;
        if (j < 0) continue;
        const v = hi - (h[j] as number);
        dh[k] = v;
        if (v > (MIN_DROP[k] as number)) any = true;
      }
      if (!any) continue;
      const t = talusAt(i, c, r);
      let sum = 0;
      let max = 0;
      for (let k = 0; k < 8; k++) {
        ex[k] = 0;
        if ((nb[k] as number) < 0) continue;
        const e = (dh[k] as number) - t * (DIST[k] as number);
        if (e > 0) {
          ex[k] = e;
          sum += e;
          if (e > max) max = e;
        }
      }
      if (max <= 0) continue;
      const amount = 0.5 * params.rate * max;
      if (!listed[i]) {
        listed[i] = 1;
        changed[changedCount++] = i;
      }
      delta[i] = (delta[i] as number) - amount;
      for (let k = 0; k < 8; k++) {
        const e = ex[k] as number;
        if (e <= 0) continue;
        const j = nb[k] as number;
        if (!listed[j]) {
          listed[j] = 1;
          changed[changedCount++] = j;
        }
        delta[j] = (delta[j] as number) + (amount * e) / sum;
      }
    }
    if (changedCount === 0) break;
    done++;
    for (let q = 0; q < changedCount; q++) {
      const i = changed[q] as number;
      const v = delta[i] as number;
      delta[i] = 0;
      listed[i] = 0;
      if (v === 0) continue;
      h[i] = (h[i] as number) + v;
      deposit[i] = (deposit[i] as number) + v;
      const c = i % W;
      const r = (i - c) / W;
      for (let dr = -1; dr <= 1; dr++)
        for (let dc = -1; dc <= 1; dc++) {
          const nc = c + dc;
          const nr = r + dr;
          if (nc >= 0 && nr >= 0 && nc < W && nr < H) mark[nr * W + nc] = 1;
        }
    }
    const next = spare;
    let n = 0;
    for (let i = 0; i < N; i++)
      if (mark[i]) {
        mark[i] = 0;
        next[n++] = i;
      }
    spare = active;
    active = next;
    activeCount = n;
  }
  for (let i = 0; i < N; i++) if ((deposit[i] as number) < 0) deposit[i] = 0;
  return { deposit, iterations: done };
}
