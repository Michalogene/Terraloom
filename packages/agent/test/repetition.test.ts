/**
 * Lot R2 — calage du seuil de répétition du sol sur des photos réelles (D-025).
 */
import { describe, expect, it } from "vitest";
import { createRng } from "@terraloom/contracts";
import { loadRepetitionReference } from "../scripts/bench";
import { calibrateRepetition, cropReduce, luminance, photoWindows, type GrayImage } from "../scripts/bench/repetition";

/** Bruit blanc lissé (motif naturel sans période) ou carrelage d'un motif de `tile` px. */
function image(size: number, seed: number, tile = 0): GrayImage {
  const rng = createRng(seed);
  const base = new Float64Array(size * size);
  for (let i = 0; i < base.length; i++) base[i] = rng();
  const data = new Float64Array(size * size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const sx = tile ? x % tile : x;
      const sy = tile ? y % tile : y;
      let s = 0;
      for (let d = 0; d < 4; d++) s += base[((sy + d) % size) * size + ((sx + d) % size)] as number;
      data[y * size + x] = s / 4;
    }
  return { width: size, height: size, data };
}

describe("seuil de répétition (lot R2)", () => {
  it("fenêtres disjointes : quatre quarts pour une grande photo, un carré central sinon", () => {
    expect(photoWindows(2048, 2048, 512)).toEqual([
      [0, 0, 1024],
      [1024, 0, 1024],
      [0, 1024, 1024],
      [1024, 1024, 1024],
    ]);
    expect(photoWindows(1600, 1200, 512)).toEqual([[288, 88, 1024]]);
    expect(() => photoWindows(300, 300, 512)).toThrow();
  });

  it("réduction par blocs et luminance linéaire", () => {
    const img: GrayImage = { width: 4, height: 4, data: Float64Array.from({ length: 16 }, (_, i) => i) };
    expect([...cropReduce(img, 0, 0, 4, 2)]).toEqual([2.5, 4.5, 10.5, 12.5]);
    const l = luminance(1, 1, 3, [255, 255, 255]);
    expect(l.data[0]).toBeCloseTo(1, 9);
  });

  it("une photo sans période reste sous un carrelage ; le seuil est le plus grand pic mesuré", () => {
    const natural = calibrateRepetition([{ source: "bruit", image: image(1024, 7) }]);
    const tiled = calibrateRepetition([{ source: "carrelage", image: image(1024, 7, 96) }]);
    expect(natural.threshold).toBeLessThan(0.2);
    expect(tiled.threshold).toBeGreaterThan(0.8);
    const both = calibrateRepetition([
      { source: "bruit", image: image(1024, 7) },
      { source: "carrelage", image: image(1024, 7, 96) },
    ]);
    expect(both.threshold).toBe(Math.max(...both.samples.map((s) => s.peak)));
  });

  it("référence du banc : seuil = plus grand pic de ses fenêtres, photos désignées par leur SHA-256", () => {
    const ref = loadRepetitionReference();
    expect(ref.threshold).toBeCloseTo(Math.max(...ref.samples.map((s) => s.peak)), 4);
    expect(new Set(ref.samples.map((s) => s.source.split(" ")[0])).size).toBeGreaterThanOrEqual(3);
    expect(ref.threshold).toBeGreaterThan(0.05);
    expect(ref.threshold).toBeLessThan(0.5);
  });
});
