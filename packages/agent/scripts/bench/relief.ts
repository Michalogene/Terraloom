/**
 * Critères de relief du banc (ARCHITECTURE.md §0.1, lot R1) : fonctions pures, testées, sans E/S.
 *
 *  - histogramme des pentes (méthode de Horn, classes de 1°) et distance de Wasserstein entre deux histogrammes ;
 *  - densité de drainage : longueur des chenaux D8 (aire drainée ≥ seuil, sur le MNT comblé) par unité de surface ;
 *  - artefacts de grille : spectre du laplacien discret. `nyquistRatio` compare la densité d'énergie de la
 *    dernière bande de fréquences (0,375 à 0,5 cycle par maille, en norme max pour garder les coins où vit le
 *    damier) à celle de la bande voisine (0,25 à 0,375) :
 *    une remontée à la fréquence de la maille trahit damier, picots et creux d'un seul sommet. `axisExcess`
 *    compare la densité d'énergie dans l'axe des quatre directions de la grille (0°, 45°, 90°, 135°, à ± 4°)
 *    à celle des autres directions, au-delà de 0,125 cycle par maille : un réseau D8 ou un bruit aligné sur la
 *    grille donne plus de 1.
 *
 * Les grilles sont comparées au même pas : `downsample` ramène un MNT plus fin au pas de la référence.
 */
import { fft2d } from "./metrics";

export interface ReliefGrid {
  cols: number;
  rows: number;
  spacingM: number;
  /** Altitudes (m), ligne par ligne ; NaN = absent. */
  data: ArrayLike<number>;
}

export const SLOPE_BINS = 90;

/** Moyenne par blocs `factor` × `factor` (les blocs incomplets du bord sont abandonnés). */
export function downsample(g: ReliefGrid, factor: number): ReliefGrid {
  if (!Number.isInteger(factor) || factor < 1) throw new Error("facteur entier ≥ 1 attendu");
  if (factor === 1) return g;
  const cols = Math.floor(g.cols / factor);
  const rows = Math.floor(g.rows / factor);
  const data = new Float64Array(cols * rows);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      let s = 0;
      for (let dr = 0; dr < factor; dr++) for (let dc = 0; dc < factor; dc++) s += g.data[(r * factor + dr) * g.cols + c * factor + dc] as number;
      data[r * cols + c] = s / (factor * factor);
    }
  return { cols, rows, spacingM: g.spacingM * factor, data };
}

/** Fenêtre centrale `cols` × `rows` (sans rééchantillonnage). */
export function crop(g: ReliefGrid, cols: number, rows: number): ReliefGrid {
  const c0 = Math.floor((g.cols - cols) / 2);
  const r0 = Math.floor((g.rows - rows) / 2);
  if (c0 < 0 || r0 < 0) throw new Error("fenêtre plus grande que la grille");
  const data = new Float64Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) data[r * cols + c] = g.data[(r + r0) * g.cols + c + c0] as number;
  return { cols, rows, spacingM: g.spacingM, data };
}

// ---------- pentes ----------

/** Pente (°) de chaque sommet intérieur par la méthode de Horn (3 × 3) ; NaN au bord ou près d'une valeur absente. */
export function slopeDegrees(g: ReliefGrid): Float64Array {
  const { cols, rows, spacingM: d, data: h } = g;
  const out = new Float64Array(cols * rows).fill(Number.NaN);
  const at = (c: number, r: number) => h[r * cols + c] as number;
  for (let r = 1; r < rows - 1; r++)
    for (let c = 1; c < cols - 1; c++) {
      const a = at(c - 1, r - 1);
      const b = at(c, r - 1);
      const cc = at(c + 1, r - 1);
      const dd = at(c - 1, r);
      const f = at(c + 1, r);
      const gg = at(c - 1, r + 1);
      const hh = at(c, r + 1);
      const ii = at(c + 1, r + 1);
      const gx = (cc + 2 * f + ii - (a + 2 * dd + gg)) / (8 * d);
      const gz = (gg + 2 * hh + ii - (a + 2 * b + cc)) / (8 * d);
      const s = Math.atan(Math.hypot(gx, gz)) * (180 / Math.PI);
      out[r * cols + c] = s;
    }
  return out;
}

export interface SlopeStats {
  /** Fréquences relatives par classe de 1° (0 à 89 ; la dernière inclut 90°). Somme = 1. */
  histogram: number[];
  meanDeg: number;
  p10Deg: number;
  p50Deg: number;
  p90Deg: number;
  /** Part des pentes sous 5° (replats) et au-dessus de 35° (éboulis, rochers). */
  flatShare: number;
  steepShare: number;
}

export function slopeStats(g: ReliefGrid): SlopeStats {
  const s = slopeDegrees(g);
  const hist = new Float64Array(SLOPE_BINS);
  const vals: number[] = [];
  let sum = 0;
  for (const v of s) {
    if (!Number.isFinite(v)) continue;
    vals.push(v);
    sum += v;
    hist[Math.min(SLOPE_BINS - 1, Math.floor(v))] += 1;
  }
  if (vals.length === 0) throw new Error("aucune pente mesurable");
  vals.sort((a, b) => a - b);
  const q = (p: number) => vals[Math.min(vals.length - 1, Math.floor(p * (vals.length - 1)))] as number;
  const n = vals.length;
  return {
    histogram: Array.from(hist, (v) => v / n),
    meanDeg: sum / n,
    p10Deg: q(0.1),
    p50Deg: q(0.5),
    p90Deg: q(0.9),
    flatShare: vals.filter((v) => v < 5).length / n,
    steepShare: vals.filter((v) => v > 35).length / n,
  };
}

/** Distance de Wasserstein-1 (°) entre deux histogrammes de pente à classes de 1° : aire entre les deux fonctions de répartition. */
export function slopeWasserstein(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) throw new Error("histogrammes de tailles différentes");
  let ca = 0;
  let cb = 0;
  let w = 0;
  for (let i = 0; i < a.length; i++) {
    ca += a[i] as number;
    cb += b[i] as number;
    w += Math.abs(ca - cb);
  }
  return w;
}

/** Histogramme médian (classe par classe) d'une série d'histogrammes, renormalisé. */
export function medianHistogram(hs: readonly (readonly number[])[]): number[] {
  if (hs.length === 0) throw new Error("aucun histogramme");
  const out: number[] = [];
  for (let i = 0; i < SLOPE_BINS; i++) {
    const v = hs.map((h) => h[i] as number).sort((x, y) => x - y);
    const m = v.length % 2 ? (v[(v.length - 1) / 2] as number) : ((v[v.length / 2 - 1] as number) + (v[v.length / 2] as number)) / 2;
    out.push(m);
  }
  const s = out.reduce((x, y) => x + y, 0);
  return out.map((v) => v / s);
}

// ---------- drainage ----------

const SQRT2 = Math.SQRT2;
const NDX = [1, 1, 0, -1, -1, -1, 0, 1];
const NDZ = [0, 1, 1, 1, 0, -1, -1, -1];
const NDIST = [1, SQRT2, 1, SQRT2, 1, SQRT2, 1, SQRT2];

/** Tas binaire min (clé, puis indice) : comblement déterministe. */
class Heap {
  private k = new Float64Array(16);
  private v = new Int32Array(16);
  size = 0;
  push(key: number, id: number): void {
    if (this.size === this.k.length) {
      const k = new Float64Array(this.size * 2);
      k.set(this.k);
      this.k = k;
      const v = new Int32Array(this.size * 2);
      v.set(this.v);
      this.v = v;
    }
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      const pk = this.k[p] as number;
      if (pk < key || (pk === key && (this.v[p] as number) < id)) break;
      this.k[i] = pk;
      this.v[i] = this.v[p] as number;
      i = p;
    }
    this.k[i] = key;
    this.v[i] = id;
  }
  pop(): number {
    const top = this.v[0] as number;
    const key = this.k[--this.size] as number;
    const id = this.v[this.size] as number;
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.size) break;
      const r = c + 1;
      if (r < this.size && ((this.k[r] as number) < (this.k[c] as number) || ((this.k[r] as number) === (this.k[c] as number) && (this.v[r] as number) < (this.v[c] as number)))) c = r;
      const ck = this.k[c] as number;
      if (key < ck || (key === ck && id < (this.v[c] as number))) break;
      this.k[i] = ck;
      this.v[i] = this.v[c] as number;
      i = c;
    }
    this.k[i] = key;
    this.v[i] = id;
    return top;
  }
}

export interface DrainageStats {
  /** Seuil d'aire drainée d'un chenal (m²). */
  thresholdM2: number;
  /** Densité de drainage (km de chenaux par km²). */
  densityPerKm: number;
  /** Part des sommets en chenal. */
  channelShare: number;
}

/**
 * Densité de drainage : comblement des dépressions par Priority-Flood + ε (graines = bord), direction D8 de
 * plus grande pente, accumulation de l'aire drainée par altitude décroissante, puis longueur des tronçons D8
 * dont l'aire dépasse `thresholdM2`, rapportée à la surface valide.
 */
export function drainageStats(g: ReliefGrid, thresholdM2: number): DrainageStats {
  const { cols, rows, spacingM: d } = g;
  const n = cols * rows;
  const z = new Float64Array(n);
  const valid = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = g.data[i] as number;
    valid[i] = Number.isFinite(v) ? 1 : 0;
    z[i] = v;
  }
  const done = new Uint8Array(n);
  const heap = new Heap();
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (!valid[i]) continue;
      let edge = r === 0 || c === 0 || r === rows - 1 || c === cols - 1;
      if (!edge)
        for (let k = 0; k < 8; k++)
          if (!valid[(r + (NDZ[k] as number)) * cols + c + (NDX[k] as number)]) {
            edge = true;
            break;
          }
      if (edge) {
        done[i] = 1;
        heap.push(z[i] as number, i);
      }
    }
  const rec = new Int32Array(n).fill(-1);
  const order: number[] = [];
  while (heap.size > 0) {
    const i = heap.pop();
    order.push(i);
    const c = i % cols;
    const r = (i - c) / cols;
    for (let k = 0; k < 8; k++) {
      const cc = c + (NDX[k] as number);
      const rr = r + (NDZ[k] as number);
      if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
      const j = rr * cols + cc;
      if (done[j] || !valid[j]) continue;
      done[j] = 1;
      const zi = z[i] as number;
      const floor = zi + 1e-4 + 1e-9 * Math.abs(zi);
      if ((z[j] as number) < floor) z[j] = floor;
      heap.push(z[j] as number, j);
    }
  }
  // D8 sur la surface comblée : plus grande pente vers un voisin strictement plus bas
  for (let i = 0; i < n; i++) {
    if (!valid[i]) continue;
    const c = i % cols;
    const r = (i - c) / cols;
    let best = 0;
    for (let k = 0; k < 8; k++) {
      const cc = c + (NDX[k] as number);
      const rr = r + (NDZ[k] as number);
      if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
      const j = rr * cols + cc;
      if (!valid[j]) continue;
      const s = ((z[i] as number) - (z[j] as number)) / (NDIST[k] as number);
      if (s > best) {
        best = s;
        rec[i] = j;
      }
    }
  }
  const area = new Float64Array(n);
  const cell = d * d;
  for (let o = order.length - 1; o >= 0; o--) {
    const i = order[o] as number;
    area[i] = (area[i] as number) + cell;
    const j = rec[i] as number;
    if (j >= 0) area[j] = (area[j] as number) + (area[i] as number);
  }
  let length = 0;
  let channels = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (!valid[i]) continue;
    count++;
    if ((area[i] as number) < thresholdM2) continue;
    channels++;
    const j = rec[i] as number;
    if (j < 0) continue;
    const dc = (j % cols) - (i % cols);
    length += dc !== 0 && Math.floor(j / cols) !== Math.floor(i / cols) ? SQRT2 * d : d;
  }
  const areaKm2 = (count * cell) / 1e6;
  return { thresholdM2, densityPerKm: length / 1000 / areaKm2, channelShare: channels / count };
}

// ---------- artefacts de grille ----------

export interface GridArtifactStats {
  /** Côté de la fenêtre analysée (sommets). */
  windowPx: number;
  nyquistRatio: number;
  axisExcess: number;
}

/**
 * Spectre du laplacien discret (5 points) sur la plus grande fenêtre centrale de côté 2^k, centrée et pondérée
 * par une fenêtre de Hann. Voir l'en-tête du module pour les deux rapports.
 */
export function gridArtifacts(g: ReliefGrid): GridArtifactStats {
  let n = 1;
  while (n * 2 <= Math.min(g.cols, g.rows) - 2) n *= 2;
  if (n < 32) throw new Error("grille trop petite pour l'analyse spectrale");
  const c0 = Math.floor((g.cols - n) / 2);
  const r0 = Math.floor((g.rows - n) / 2);
  const h = (c: number, r: number) => g.data[(r0 + r) * g.cols + c0 + c] as number;
  const lap = new Float64Array(n * n);
  let mean = 0;
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      // r0 ≥ 1 et c0 ≥ 1 : les voisins existent
      const v = h(c - 1, r) + h(c + 1, r) + h(c, r - 1) + h(c, r + 1) - 4 * h(c, r);
      if (!Number.isFinite(v)) throw new Error("valeur absente dans la fenêtre spectrale");
      lap[r * n + c] = v;
      mean += v;
    }
  mean /= n * n;
  const hann = (i: number) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n);
  const re = new Float64Array(n * n);
  const im = new Float64Array(n * n);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) re[r * n + c] = ((lap[r * n + c] as number) - mean) * hann(c) * hann(r);
  fft2d(re, im, n);
  let hiSum = 0;
  let hiCnt = 0;
  let midSum = 0;
  let midCnt = 0;
  let axSum = 0;
  let axCnt = 0;
  let offSum = 0;
  let offCnt = 0;
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      const fx = (c < n / 2 ? c : c - n) / n;
      const fz = (r < n / 2 ? r : r - n) / n;
      const p = (re[r * n + c] as number) ** 2 + (im[r * n + c] as number) ** 2;
      // bandes carrées (norme max) : le damier (0,5 ; 0,5) est dans la dernière bande
      const fm = Math.max(Math.abs(fx), Math.abs(fz));
      if (fm >= 0.375) {
        hiSum += p;
        hiCnt++;
      } else if (fm >= 0.25) {
        midSum += p;
        midCnt++;
      }
      const f = Math.hypot(fx, fz);
      if (f >= 0.125 && f <= 0.5) {
        let a = (Math.atan2(fz, fx) * 180) / Math.PI;
        a = ((a % 45) + 45) % 45;
        const off = Math.min(a, 45 - a);
        if (off <= 4) {
          axSum += p;
          axCnt++;
        } else {
          offSum += p;
          offCnt++;
        }
      }
    }
  const dens = (s: number, k: number) => (k > 0 ? s / k : 0);
  const mid = dens(midSum, midCnt);
  const off = dens(offSum, offCnt);
  return { windowPx: n, nyquistRatio: mid > 0 ? dens(hiSum, hiCnt) / mid : 0, axisExcess: off > 0 ? dens(axSum, axCnt) / off : 0 };
}

// ---------- synthèse ----------

export interface ReliefStats {
  spacingM: number;
  cols: number;
  rows: number;
  reliefM: number;
  slope: SlopeStats;
  drainage: DrainageStats;
  grid: GridArtifactStats;
}

/** Seuil d'aire drainée des chenaux pour la densité de drainage (D-010). */
export const CHANNEL_THRESHOLD_M2 = 10_000;
/** Pas commun de comparaison des pentes et du drainage (m) : celui des MNT de calage (D-010). */
export const ANALYSIS_SPACING_M = 2;

/**
 * Mesures de relief d'une grille : pentes et drainage au pas d'analyse (moyenne par blocs si la grille est
 * plus fine), artefacts de grille au pas natif (ce sont ceux de la maille du moteur).
 */
export function reliefStats(native: ReliefGrid, analysisSpacingM = ANALYSIS_SPACING_M): ReliefStats {
  const factor = Math.max(1, Math.round(analysisSpacingM / native.spacingM));
  if (Math.abs(factor * native.spacingM - analysisSpacingM) > 1e-6 && factor > 1) throw new Error(`pas ${native.spacingM} m : pas un diviseur du pas d'analyse ${analysisSpacingM} m`);
  const g = downsample(native, factor);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < g.cols * g.rows; i++) {
    const v = g.data[i] as number;
    if (!Number.isFinite(v)) continue;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return {
    spacingM: g.spacingM,
    cols: g.cols,
    rows: g.rows,
    reliefM: hi - lo,
    slope: slopeStats(g),
    drainage: drainageStats(g, CHANNEL_THRESHOLD_M2),
    grid: gridArtifacts(native),
  };
}
