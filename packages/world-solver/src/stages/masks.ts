/**
 * Masques du relief (lot R1, contrats 2.3.0) : huit canaux 8 bits par sommet, calculés sur le relief final et
 * codés selon `TERRAIN_MASK_ENCODING` (décodage : `decodeTerrainMask`). Ils portent dans le `.tlw` ce que
 * l'érosion et l'hydrologie savent du terrain, pour que tout moteur puisse y mélanger sols, humidité et
 * éboulis sans rien recalculer (ARCHITECTURE.md §1, portabilité).
 *
 *   flow       aire drainée par écoulement multidirectionnel (poids ∝ pente², Freeman 1991 avec p = 2) sur la
 *              surface d'écoulement comblée de l'hydrologie : pas de lignes D8 ;
 *   wetness    indice topographique d'humidité TWI = ln(a / tan β), a = aire drainée par mètre de contour ;
 *   sediment   alluvions : dépôts des gouttes et comblements de l'hydrologie ;
 *   scree      éboulis : dépôts du glissement thermique ;
 *   slope      pente du relief final ;
 *   curvature  laplacien du relief final lissé (≈ 2 m) ;
 *   rock       roche à nu : roche en place ou paroi raide, que ni éboulis ni alluvions ne couvrent ;
 *   bank       proximité de l'eau libre (rivières, lacs, mer), par transformée de distance.
 *
 * PUR et DÉTERMINISTE : logarithme calculé par l'exposant IEEE 754 et une série (aucune fonction
 * transcendante), tri départagé par l'indice.
 */
import { TERRAIN_MASK_CHANNELS, TERRAIN_MASK_ENCODING, type TerrainMasks } from "@terraloom/contracts";
import type { Field2D } from "../core/field";
import { WATER_LAND } from "./hydrology";

const SQRT2 = 1.4142135623730951;
const LN2 = 0.6931471805599453;
const NDX = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const NDZ = [0, 1, 1, 1, 0, -1, -1, -1] as const;
const NDIST = [1, SQRT2, 1, SQRT2, 1, SQRT2, 1, SQRT2] as const;

const scratch = new DataView(new ArrayBuffer(8));

/**
 * log₂ déterministe (x > 0, fini) : exposant lu dans les bits IEEE 754, mantisse m ∈ [1, 2) par la série
 * log m = 2·(t + t³/3 + … + t¹³/13), t = (m − 1)/(m + 1) ≤ 1/3 (erreur < 2·10⁻⁸).
 */
export function log2Det(x: number): number {
  if (!(x > 0) || !Number.isFinite(x)) return x === 0 ? -Infinity : Number.NaN;
  let e = 0;
  // sous-normaux : on les ramène dans les normaux
  if (x < 2.2250738585072014e-308) {
    x *= 18014398509481984; // 2^54
    e = -54;
  }
  scratch.setFloat64(0, x);
  const hi = scratch.getUint32(0);
  e += ((hi >>> 20) & 0x7ff) - 1023;
  scratch.setUint32(0, (hi & 0x800fffff) | 0x3ff00000);
  const m = scratch.getFloat64(0);
  const t = (m - 1) / (m + 1);
  const t2 = t * t;
  const series = t * (1 + t2 * (1 / 3 + t2 * (1 / 5 + t2 * (1 / 7 + t2 * (1 / 9 + t2 * (1 / 11 + t2 / 13))))));
  return e + (2 * series) / LN2;
}

const byte = (v: number) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

export function encodeFlow(areaM2: number): number {
  return areaM2 <= 1 ? 0 : byte(TERRAIN_MASK_ENCODING.flowStepsPerOctave * log2Det(areaM2));
}
export function encodeWetness(twi: number): number {
  const { twiMin, twiMax } = TERRAIN_MASK_ENCODING;
  return byte((255 * (twi - twiMin)) / (twiMax - twiMin));
}
export function encodeDeposit(m: number): number {
  return m <= 0 ? 0 : byte(255 * Math.sqrt(m / TERRAIN_MASK_ENCODING.depositScaleM));
}
/** Pente codée par tan(θ/2) = g / (1 + √(1 + g²)), g = |∇h|. */
export function encodeSlope(gradient: number): number {
  return byte(255 * (gradient / (1 + Math.sqrt(1 + gradient * gradient))));
}
export function encodeCurvature(k: number): number {
  const c = TERRAIN_MASK_ENCODING.curvatureScale;
  return byte(127.5 + (127.5 * k) / (Math.abs(k) + c));
}
export function encodeUnit(v: number): number {
  return byte(255 * v);
}

export interface TerrainMaskInput {
  /** Relief final. */
  heights: Field2D;
  /** Surface d'écoulement comblée de l'hydrologie (m). */
  routing: Float64Array;
  /** Masque de l'eau de l'hydrologie (WATER_LAND, WATER_RIVER, WATER_LAKE, WATER_SEA). */
  waterMask: Uint8Array;
  /** Alluvions (m), éboulis (m), roche en place (0..1), même grille. */
  sediment: Float32Array;
  scree: Float32Array;
  rock: Float32Array;
  /** Aire drainée déjà calculée sur `routing` (étape des biomes), sinon recalculée. */
  area?: Float64Array | null;
}

/**
 * Indices triés par valeur DÉCROISSANTE, ex æquo par indice croissant (même ordre que
 * `sort((a, b) => v[b] − v[a] || a − b)`), par tri par base stable sur les 64 bits IEEE 754 (8 passes de
 * 8 bits) : linéaire et déterministe. Clé : bits du flottant rendus monotones (positif : bit de signe
 * levé ; négatif : tous les bits inversés), puis complémentés pour l'ordre décroissant. −0 compte comme +0.
 */
export function descendingOrder(values: Float64Array): Int32Array {
  const N = values.length;
  const hi = new Uint32Array(N);
  const lo = new Uint32Array(N);
  const view = new DataView(new ArrayBuffer(8));
  for (let i = 0; i < N; i++) {
    const v = values[i] as number;
    view.setFloat64(0, v === 0 ? 0 : v);
    let h = view.getUint32(0);
    let l = view.getUint32(4);
    if (h & 0x80000000) {
      h = ~h >>> 0;
      l = ~l >>> 0;
    } else h = (h | 0x80000000) >>> 0;
    hi[i] = ~h >>> 0;
    lo[i] = ~l >>> 0;
  }
  let order = new Int32Array(N);
  for (let i = 0; i < N; i++) order[i] = i;
  let next = new Int32Array(N);
  const count = new Int32Array(256);
  for (let pass = 0; pass < 8; pass++) {
    const key = pass < 4 ? lo : hi;
    const shift = (pass & 3) * 8;
    count.fill(0);
    for (let i = 0; i < N; i++) count[((key[order[i] as number] as number) >>> shift) & 0xff]++;
    let sum = 0;
    for (let b = 0; b < 256; b++) {
      const c = count[b] as number;
      count[b] = sum;
      sum += c;
    }
    for (let i = 0; i < N; i++) {
      const idx = order[i] as number;
      const b = ((key[idx] as number) >>> shift) & 0xff;
      next[count[b] as number] = idx;
      count[b]++;
    }
    const t = order;
    order = next;
    next = t;
  }
  return order;
}

/** Aire drainée (m²) par écoulement multidirectionnel sur `routing`, sommets traités du plus haut au plus bas. */
export function multiFlowArea(routing: Float64Array, W: number, H: number, spacing: number): Float64Array {
  const N = W * H;
  const order = descendingOrder(routing);
  const area = new Float64Array(N).fill(spacing * spacing);
  const w = new Float64Array(8);
  for (let k = 0; k < N; k++) {
    const i = order[k] as number;
    const c = i % W;
    const r = (i - c) / W;
    const zi = routing[i] as number;
    let sum = 0;
    for (let d = 0; d < 8; d++) {
      w[d] = 0;
      const nc = c + NDX[d];
      const nr = r + NDZ[d];
      if (nc < 0 || nr < 0 || nc >= W || nr >= H) continue;
      const s = (zi - (routing[nr * W + nc] as number)) / (NDIST[d] as number);
      if (s > 0) {
        w[d] = s * s;
        sum += s * s;
      }
    }
    if (sum <= 0) continue;
    const a = area[i] as number;
    for (let d = 0; d < 8; d++) {
      const wd = w[d] as number;
      if (wd <= 0) continue;
      const j = (r + NDZ[d]) * W + c + NDX[d];
      area[j] = (area[j] as number) + (a * wd) / sum;
    }
  }
  return area;
}

/** Distance (m) de chaque sommet au sommet d'eau libre le plus proche (chanfrein 1 / √2, deux passes). */
export function waterDistance(waterMask: Uint8Array, W: number, H: number, spacing: number): Float64Array {
  const N = W * H;
  const d = new Float64Array(N).fill(Infinity);
  for (let i = 0; i < N; i++) if (waterMask[i] !== WATER_LAND) d[i] = 0;
  const diag = SQRT2 * spacing;
  for (let r = 0; r < H; r++)
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      let v = d[i] as number;
      if (c > 0) v = Math.min(v, (d[i - 1] as number) + spacing);
      if (r > 0) {
        v = Math.min(v, (d[i - W] as number) + spacing);
        if (c > 0) v = Math.min(v, (d[i - W - 1] as number) + diag);
        if (c < W - 1) v = Math.min(v, (d[i - W + 1] as number) + diag);
      }
      d[i] = v;
    }
  for (let r = H - 1; r >= 0; r--)
    for (let c = W - 1; c >= 0; c--) {
      const i = r * W + c;
      let v = d[i] as number;
      if (c < W - 1) v = Math.min(v, (d[i + 1] as number) + spacing);
      if (r < H - 1) {
        v = Math.min(v, (d[i + W] as number) + spacing);
        if (c < W - 1) v = Math.min(v, (d[i + W + 1] as number) + diag);
        if (c > 0) v = Math.min(v, (d[i + W - 1] as number) + diag);
      }
      d[i] = v;
    }
  return d;
}

/** tan(40°) et tan(55°) : une paroi plus raide que 55° est à nu, quelle que soit la roche en place. */
const TAN_40 = 0.8390996311772799;
const TAN_55 = 1.4281480067421144;

/**
 * Roche à nu (0..1) d'un sommet : roche en place ou paroi raide (40 à 55°), que ni éboulis ni alluvions
 * ne couvrent (0,25 m de dépôt suffit à la masquer). `gradient` = |∇h|. Partagé par les masques et le
 * mélange des sols (lot R2).
 */
export function rockExposure(gradient: number, rockInPlace: number, sedimentM: number, screeM: number): number {
  const t = gradient <= TAN_40 ? 0 : gradient >= TAN_55 ? 1 : (gradient - TAN_40) / (TAN_55 - TAN_40);
  const steep = t * t * (3 - 2 * t);
  const bare = Math.max(rockInPlace, steep);
  const cover = Math.min(1, sedimentM / 0.25) + Math.min(1, screeM / 0.25);
  return bare * (cover >= 1 ? 0 : 1 - cover);
}

/** Indice topographique d'humidité TWI = ln(a / tan β) d'un sommet, a = aire drainée par mètre de contour. */
export function topographicWetness(areaM2: number, gradient: number, spacing: number): number {
  const tanB = gradient > 1e-3 ? gradient : 1e-3;
  return LN2 * log2Det(areaM2 / spacing / tanB);
}

export function buildTerrainMasks(input: TerrainMaskInput): TerrainMasks {
  const f = input.heights;
  const W = f.cols;
  const H = f.rows;
  const N = W * H;
  const spacing = f.spacingX;
  const C = TERRAIN_MASK_CHANNELS.length;
  const data = new Uint8Array(N * C);
  const area = input.area ?? multiFlowArea(input.routing, W, H, spacing);
  const dist = waterDistance(input.waterMask, W, H, spacing);
  const smooth = f.blur(Math.max(1, Math.round(1 / spacing)), 2);
  const g: [number, number] = [0, 0];
  const at = (c: number, r: number) => smooth.data[(r < 0 ? 0 : r >= H ? H - 1 : r) * W + (c < 0 ? 0 : c >= W ? W - 1 : c)] as number;
  const { bankFadeM } = TERRAIN_MASK_ENCODING;
  for (let r = 0; r < H; r++)
    for (let c = 0; c < W; c++) {
      const i = r * W + c;
      f.gradientAt(c, r, g);
      const grad = Math.sqrt(g[0] * g[0] + g[1] * g[1]);
      const a = area[i] as number;
      const twi = topographicWetness(a, grad, spacing);
      const lap = (at(c - 1, r) + at(c + 1, r) + at(c, r - 1) + at(c, r + 1) - 4 * at(c, r)) / (spacing * spacing);
      const sed = input.sediment[i] as number;
      const scr = input.scree[i] as number;
      const rock = rockExposure(grad, input.rock[i] as number, sed, scr);
      const dw = dist[i] as number;
      const bank = dw >= bankFadeM ? 0 : 1 - dw / bankFadeM;
      const o = i * C;
      data[o] = encodeFlow(a);
      data[o + 1] = encodeWetness(twi);
      data[o + 2] = encodeDeposit(sed);
      data[o + 3] = encodeDeposit(scr);
      data[o + 4] = encodeSlope(grad);
      data[o + 5] = encodeCurvature(lap);
      data[o + 6] = encodeUnit(rock);
      data[o + 7] = encodeUnit(bank);
    }
  return { resolution: W, data };
}
