/**
 * Mesures du banc de référence (ARCHITECTURE.md §0.1, lot P1) : fonctions pures, testées, sans E/S.
 *
 *  - temps GPU : moyenne et 99e centile (rang le plus proche) d'une série d'images ;
 *  - répétition du sol : pic d'autocorrélation normalisée de l'albédo, hors lobe central ;
 *  - densité de texels : pixels de texture par mètre de sol.
 */

export interface FrameStats {
  frames: number;
  meanMs: number;
  p99Ms: number;
  maxMs: number;
}

/** Centile au rang le plus proche (p dans ]0, 100]) : la valeur que dépassent au plus (100 − p) % des images. */
export function percentile(samples: readonly number[], p: number): number {
  if (samples.length === 0) throw new Error("série vide");
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1] as number;
}

export function frameStats(samples: readonly number[]): FrameStats {
  const mean = samples.reduce((s, v) => s + v, 0) / samples.length;
  return { frames: samples.length, meanMs: mean, p99Ms: percentile(samples, 99), maxMs: Math.max(...samples) };
}

// ---------- FFT ----------

/** FFT complexe en place, radix 2 itérative (n puissance de 2) ; `inverse` sans la division par n. */
export function fft1d(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  if (n & (n - 1)) throw new Error("taille de FFT : puissance de 2 attendue");
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] as number, re[i] as number];
      [im[i], im[j]] = [im[j] as number, im[i] as number];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = (re[b] as number) * cr - (im[b] as number) * ci;
        const xi = (re[b] as number) * ci + (im[b] as number) * cr;
        re[b] = (re[a] as number) - xr;
        im[b] = (im[a] as number) - xi;
        re[a] = (re[a] as number) + xr;
        im[a] = (im[a] as number) + xi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

/** FFT 2D en place d'une grille n × n rangée par lignes. */
export function fft2d(re: Float64Array, im: Float64Array, n: number, inverse = false): void {
  const rr = new Float64Array(n);
  const ri = new Float64Array(n);
  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) {
        const idx = pass === 0 ? a * n + b : b * n + a;
        rr[b] = re[idx] as number;
        ri[b] = im[idx] as number;
      }
      fft1d(rr, ri, inverse);
      for (let b = 0; b < n; b++) {
        const idx = pass === 0 ? a * n + b : b * n + a;
        re[idx] = rr[b] as number;
        im[idx] = ri[b] as number;
      }
    }
  }
}

/** Autocorrélation circulaire (théorème de Wiener-Khintchine) d'une grille m × m déjà centrée et bordée de zéros. */
function autocorrelate(values: Float64Array, m: number): Float64Array {
  const re = Float64Array.from(values);
  const im = new Float64Array(m * m);
  fft2d(re, im, m);
  for (let i = 0; i < m * m; i++) {
    re[i] = (re[i] as number) ** 2 + (im[i] as number) ** 2;
    im[i] = 0;
  }
  fft2d(re, im, m, true);
  return re;
}

// ---------- répétition ----------

export interface RepetitionResult {
  /** Pic de corrélation normalisée hors lobe central, dans [−1, 1] : 1 = motif répété à l'identique. */
  peak: number;
  /** Décalage du pic, en pixels (dx vers l'est, dy vers le sud de l'image) et en mètres de sol. */
  lagPx: [number, number];
  lagM: number;
  /** Rayon du lobe central exclu (px) : longueur de corrélation du motif naturel. */
  lobePx: number;
}

/**
 * Pic d'autocorrélation de l'albédo d'une vue du sol orthographique (`gray` : n × n, n puissance de 2).
 *
 * L'image est centrée et pondérée par une fenêtre de Hann, bordée de zéros (2n), puis autocorrélée ; la
 * corrélation est normalisée par celle de la fenêtre (estimateur sans biais de recouvrement). Le lobe
 * central (le grain du motif naturel lui-même) est exclu jusqu'à 1,5 fois le premier rayon où la moyenne
 * radiale passe sous 0,1 (3 px au moins) ; le pic est cherché jusqu'à n / 4 de décalage.
 */
export function repetitionPeak(gray: ArrayLike<number>, n: number, metersPerPx: number): RepetitionResult {
  if (gray.length !== n * n) throw new Error(`image ${n} × ${n} attendue`);
  const m = 2 * n;
  const img = new Float64Array(m * m);
  const win = new Float64Array(m * m);
  let mean = 0;
  for (let i = 0; i < n * n; i++) mean += gray[i] as number;
  mean /= n * n;
  const hann = (i: number) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const w = hann(x) * hann(y);
      img[y * m + x] = ((gray[y * n + x] as number) - mean) * w;
      win[y * m + x] = w;
    }
  const a = autocorrelate(img, m);
  const w = autocorrelate(win, m);
  const a0 = (a[0] as number) / (w[0] as number);
  if (!(a0 > 1e-12)) return { peak: 0, lagPx: [0, 0], lagM: 0, lobePx: 0 };
  const rho = (dx: number, dy: number): number => {
    const idx = ((dy + m) % m) * m + ((dx + m) % m);
    return (a[idx] as number) / (w[idx] as number) / a0;
  };
  const maxLag = Math.floor(n / 4);
  // moyenne radiale, par anneaux d'un pixel
  const sum = new Float64Array(maxLag + 1);
  const cnt = new Float64Array(maxLag + 1);
  for (let dy = -maxLag; dy <= maxLag; dy++)
    for (let dx = -maxLag; dx <= maxLag; dx++) {
      const r = Math.round(Math.hypot(dx, dy));
      if (r > maxLag) continue;
      sum[r] = (sum[r] as number) + rho(dx, dy);
      cnt[r] = (cnt[r] as number) + 1;
    }
  let first = maxLag;
  for (let r = 1; r <= maxLag; r++)
    if ((sum[r] as number) / (cnt[r] as number) < 0.1) {
      first = r;
      break;
    }
  const lobe = Math.max(3, 1.5 * first);
  let best = -Infinity;
  let lag: [number, number] = [0, 0];
  for (let dy = -maxLag; dy <= maxLag; dy++)
    for (let dx = -maxLag; dx <= maxLag; dx++) {
      const r = Math.hypot(dx, dy);
      if (r < lobe || r > maxLag) continue;
      const v = rho(dx, dy);
      if (v > best) {
        best = v;
        lag = [dx, dy];
      }
    }
  return { peak: best === -Infinity ? 0 : best, lagPx: lag, lagM: Math.hypot(lag[0], lag[1]) * metersPerPx, lobePx: lobe };
}

// ---------- densité de texels ----------

/** Pixels de texture par mètre de sol : côté de la texture / répétition (m). */
export const texelsPerMeter = (texturePx: number, tilingM: number): number => texturePx / tilingM;
