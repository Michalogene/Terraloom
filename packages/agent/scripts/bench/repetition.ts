/**
 * Calage du seuil de répétition du sol (ARCHITECTURE.md §0.1, lot R2, D-025) : fonctions pures, sans E/S.
 *
 * Le critère compare le pic d'autocorrélation de l'albédo du sol rendu (vues orthographiques des prises 4 et
 * 8, `repetitionPeak`) à celui de PHOTOS RÉELLES de sol mesurées de la même façon. Une photo n'a aucune
 * répétition : son pic hors lobe central ne vient que de la structure naturelle (pierres, touffes, feuilles).
 * Le seuil est le plus grand pic des photos de référence (« pas plus répétitif que la plus répétitive des
 * vraies », comme les critères de relief, D-010).
 *
 * Chaque photo est ramenée en niveaux de gris (luminance linéaire), puis découpée en fenêtres carrées
 * disjointes (le plus grand carré central, ou ses quatre quarts pour une photo de plus de 2 × `windowPx`),
 * réduites à `windowPx` par moyenne de blocs. Un scan « sans raccord » (Poly Haven) n'est mesuré qu'à
 * l'intérieur d'un échantillon : aucune fenêtre ne franchit son bord, donc sa répétition n'est jamais vue.
 */
import { z } from "@terraloom/contracts";
import { repetitionPeak } from "./metrics";

export interface GrayImage {
  width: number;
  height: number;
  /** Luminance 0..1, rangée par lignes. */
  data: Float64Array;
}

export interface RepetitionSample {
  source: string;
  /** Fenêtre dans l'image source : x, y, côté (px). */
  window: [number, number, number];
  peak: number;
  lagPx: [number, number];
}

export interface RepetitionCalibration {
  windowPx: number;
  samples: RepetitionSample[];
  /** Plus grand pic des fenêtres : seuil du critère. */
  threshold: number;
}

const srgbToLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** Luminance linéaire (Rec. 709) d'une image RGB(A) 8 bits sRGB. */
export function luminance(width: number, height: number, channels: number, bytes: ArrayLike<number>): GrayImage {
  const data = new Float64Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const o = i * channels;
    if (channels < 3) data[i] = srgbToLinear((bytes[o] as number) / 255);
    else data[i] = 0.2126 * srgbToLinear((bytes[o] as number) / 255) + 0.7152 * srgbToLinear((bytes[o + 1] as number) / 255) + 0.0722 * srgbToLinear((bytes[o + 2] as number) / 255);
  }
  return { width, height, data };
}

/** Fenêtre carrée (x, y, côté) réduite à n × n par moyenne de blocs (côté multiple de n). */
export function cropReduce(img: GrayImage, x: number, y: number, side: number, n: number): Float64Array {
  const f = side / n;
  if (!Number.isInteger(f) || f < 1) throw new Error(`fenêtre de ${side} px : multiple de ${n} attendu`);
  const out = new Float64Array(n * n);
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      let s = 0;
      for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) s += img.data[(y + r * f + dy) * img.width + x + c * f + dx] as number;
      out[r * n + c] = s / (f * f);
    }
  return out;
}

/** Fenêtres disjointes d'une photo : le plus grand carré central (multiple de n), ou ses quatre quarts. */
export function photoWindows(width: number, height: number, n: number): Array<[number, number, number]> {
  const side = Math.min(width, height);
  const quarter = Math.floor(side / 2 / n) * n;
  if (quarter >= n && side >= 2 * n * 2) {
    const x0 = Math.floor((width - 2 * quarter) / 2);
    const y0 = Math.floor((height - 2 * quarter) / 2);
    return [
      [x0, y0, quarter],
      [x0 + quarter, y0, quarter],
      [x0, y0 + quarter, quarter],
      [x0 + quarter, y0 + quarter, quarter],
    ];
  }
  const full = Math.floor(side / n) * n;
  if (full < n) throw new Error(`photo de ${width} × ${height} px : ${n} px de côté au moins`);
  return [[Math.floor((width - full) / 2), Math.floor((height - full) / 2), full]];
}

export function calibrateRepetition(photos: ReadonlyArray<{ source: string; image: GrayImage }>, windowPx = 512): RepetitionCalibration {
  if (photos.length === 0) throw new Error("aucune photo de référence");
  const samples: RepetitionSample[] = [];
  for (const { source, image } of photos)
    for (const w of photoWindows(image.width, image.height, windowPx)) {
      const r = repetitionPeak(cropReduce(image, w[0], w[1], w[2], windowPx), windowPx, 1);
      // Fenêtre trop lisse : son lobe central couvre toute la plage de décalages, rien n'est mesurable.
      if (r.lobePx >= Math.floor(windowPx / 4)) continue;
      samples.push({ source, window: w, peak: r.peak, lagPx: r.lagPx });
    }
  if (samples.length === 0) throw new Error("aucune fenêtre mesurable");
  return { windowPx, samples, threshold: Math.max(...samples.map((s) => s.peak)) };
}

/** `test/bench/repetition-reference.json` : seuil calé, fenêtres mesurées, photos désignées par leur SHA-256. */
export const RepetitionReferenceSchema = z.strictObject({
  version: z.literal(1),
  source: z.string().min(1),
  photos: z.array(z.strictObject({ source: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/), width: z.number().int().positive(), height: z.number().int().positive() })).min(1),
  windowPx: z.number().int().positive(),
  samples: z.array(z.strictObject({ source: z.string(), window: z.tuple([z.number().int(), z.number().int(), z.number().int().positive()]), peak: z.number(), lagPx: z.tuple([z.number().int(), z.number().int()]) })).min(1),
  threshold: z.number().gt(0).lt(1),
});
export type RepetitionReference = z.infer<typeof RepetitionReferenceSchema>;
