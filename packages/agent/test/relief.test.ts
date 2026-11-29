/**
 * Critères de relief du banc (ARCHITECTURE.md §0.1, lot R1) : lecteur de MNT, pentes, drainage, spectre du
 * laplacien, et seuils calés sur la référence réelle.
 */
import { describe, expect, it } from "vitest";
import { createRng } from "@terraloom/contracts";
import { lzwDecode, readGeoTiff } from "../scripts/bench/dem";
import { RELIEF_REFERENCE, checkRelief, reliefThresholds } from "../scripts/bench/relief-criteria";
import { downsample, drainageStats, gridArtifacts, slopeStats, slopeWasserstein, type ReliefGrid } from "../scripts/bench/relief";

/** Encodeur LZW de TIFF (même convention que le décodeur : 9 à 12 bits, « early change »). */
function lzwEncode(input: Uint8Array): Uint8Array {
  const bits: number[] = [];
  const put = (code: number, width: number) => {
    for (let k = width - 1; k >= 0; k--) bits.push((code >> k) & 1);
  };
  let dict = new Map<string, number>();
  const reset = () => {
    dict = new Map();
    for (let i = 0; i < 256; i++) dict.set(String.fromCharCode(i), i);
  };
  reset();
  let next = 258;
  let width = 9;
  put(256, width);
  let w = "";
  for (const b of input) {
    const c = String.fromCharCode(b);
    if (dict.has(w + c)) {
      w += c;
      continue;
    }
    put(dict.get(w) as number, width);
    dict.set(w + c, next++);
    if (next >= 1 << width && width < 12) width++;
    if (next >= 4094) {
      put(256, width);
      reset();
      next = 258;
      width = 9;
    }
    w = c;
  }
  if (w) put(dict.get(w) as number, width);
  put(257, width);
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((bit, i) => {
    out[i >> 3] = (out[i >> 3] as number) | (bit << (7 - (i & 7)));
  });
  return out;
}

/** Petit GeoTIFF float32 en une bande et en bandes horizontales, non compressé ou LZW. */
function tiff(cols: number, rows: number, values: Float32Array, spacing: number, lzw: boolean, nodata?: number): Uint8Array {
  const pixels = new Uint8Array(values.buffer.slice(0));
  const strip = lzw ? lzwEncode(pixels) : pixels;
  const nodataText = nodata === undefined ? null : `${nodata}\0`;
  const entries: Array<[number, number, number, number | number[]]> = [
    [256, 3, 1, cols],
    [257, 3, 1, rows],
    [258, 3, 1, 32],
    [259, 3, 1, lzw ? 5 : 1],
    [273, 4, 1, 0],
    [277, 3, 1, 1],
    [278, 3, 1, rows],
    [279, 4, 1, strip.length],
    [339, 3, 1, 3],
    [33550, 12, 3, [spacing, spacing, 0]],
  ];
  if (nodataText) entries.push([42113, 2, nodataText.length, Array.from(nodataText, (c) => c.charCodeAt(0))]);
  const ifdSize = 2 + entries.length * 12 + 4;
  const extraStart = 8 + ifdSize;
  const extra: number[] = [];
  const buf = new ArrayBuffer(extraStart + 64 + strip.length);
  const dv = new DataView(buf);
  const bytes = new Uint8Array(buf);
  bytes.set([0x49, 0x49]);
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);
  dv.setUint16(8, entries.length, true);
  let extraAt = extraStart;
  const stripAt = extraStart + 64;
  entries.forEach(([tag, type, count, value], i) => {
    const p = 10 + i * 12;
    dv.setUint16(p, tag, true);
    dv.setUint16(p + 2, type, true);
    dv.setUint32(p + 4, count, true);
    if (tag === 273) dv.setUint32(p + 8, stripAt, true);
    else if (Array.isArray(value)) {
      dv.setUint32(p + 8, extraAt, true);
      for (const v of value) {
        if (type === 12) {
          dv.setFloat64(extraAt, v, true);
          extraAt += 8;
        } else bytes[extraAt++] = v;
      }
    } else if (type === 3) dv.setUint16(p + 8, value, true);
    else dv.setUint32(p + 8, value, true);
  });
  void extra;
  bytes.set(strip, stripAt);
  return bytes;
}

const grid = (n: number, spacing: number, f: (x: number, z: number) => number): ReliefGrid => {
  const data = new Float64Array(n * n);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) data[r * n + c] = f(c * spacing, r * spacing);
  return { cols: n, rows: n, spacingM: spacing, data };
};

/** Champ lisse et isotrope : somme de sinusoïdes d'orientations et de phases aléatoires, spectre en 1/f². */
function isotropic(n: number, seed: number): ReliefGrid {
  const rng = createRng(seed);
  const waves = Array.from({ length: 200 }, () => {
    const a = rng() * Math.PI;
    const f = 0.004 + rng() * 0.3;
    return { kx: Math.cos(a) * f * 2 * Math.PI, kz: Math.sin(a) * f * 2 * Math.PI, ph: rng() * 2 * Math.PI, amp: 1 / (f * f) };
  });
  return grid(n, 1, (x, z) => waves.reduce((s, w) => s + w.amp * 1e-3 * Math.sin(w.kx * x + w.kz * z + w.ph), 0));
}

describe("relief — lecteur de MNT", () => {
  it("LZW : aller-retour d'octets aléatoires et répétitifs", () => {
    const rng = createRng(4);
    for (const src of [Uint8Array.from({ length: 20_000 }, () => Math.floor(rng() * 7)), Uint8Array.from({ length: 5000 }, () => Math.floor(rng() * 256))]) {
      expect(lzwDecode(lzwEncode(src), src.length)).toEqual(src);
    }
  });

  it("GeoTIFF float32 non compressé et LZW, pas de grille et valeur absente", () => {
    const cols = 37;
    const rows = 23;
    const values = Float32Array.from({ length: cols * rows }, (_, i) => 400 + (i % cols) * 0.5 - Math.floor(i / cols));
    values[5] = -9999;
    for (const lzw of [false, true]) {
      const dem = readGeoTiff(tiff(cols, rows, values, 2, lzw, -9999));
      expect([dem.cols, dem.rows, dem.spacingM]).toEqual([cols, rows, 2]);
      expect(Number.isNaN(dem.data[5])).toBe(true);
      expect(dem.data[cols * 3 + 4]).toBeCloseTo(400 + 2 - 3, 5);
    }
    expect(() => readGeoTiff(new Uint8Array(16))).toThrow(/en-tête/);
  });
});

describe("relief — mesures", () => {
  it("pente d'un plan : toutes les pentes dans la classe attendue", () => {
    const s = slopeStats(grid(64, 2, (x) => x * Math.tan((30.5 * Math.PI) / 180)));
    expect(s.meanDeg).toBeCloseTo(30.5, 6);
    expect(s.histogram[30]).toBeCloseTo(1, 9);
    expect(s.steepShare).toBe(0);
    expect(slopeWasserstein(s.histogram, s.histogram)).toBe(0);
    const flat = slopeStats(grid(64, 2, () => 100));
    expect(slopeWasserstein(flat.histogram, s.histogram)).toBeCloseTo(30, 9);
  });

  it("moyenne par blocs", () => {
    const g = downsample(grid(4, 1, (x, z) => x + 10 * z), 2);
    expect([g.cols, g.rows, g.spacingM]).toEqual([2, 2, 2]);
    expect(Array.from(g.data)).toEqual([5.5, 7.5, 25.5, 27.5]);
  });

  it("drainage : une vallée en V a un seul chenal, un plan incliné aucun", () => {
    const n = 101;
    const v = drainageStats(grid(n, 2, (x, z) => Math.abs(x - 100) * 0.3 + (200 - z) * 0.05), 10_000);
    // un chenal axial d'environ 200 m − la tête (aire < 1 ha) sur 4 ha
    expect(v.densityPerKm).toBeGreaterThan(3);
    expect(v.densityPerKm).toBeLessThan(5.5);
    const plane = drainageStats(grid(n, 2, (x) => x * 0.1), 10_000);
    expect(plane.densityPerKm).toBe(0);
  });

  it("spectre du laplacien : un champ isotrope est sain, un damier et des sillons dans l'axe sont détectés", () => {
    const n = 258;
    const iso = isotropic(n, 9);
    const clean = gridArtifacts(iso);
    expect(clean.windowPx).toBe(256);
    expect(clean.axisExcess).toBeGreaterThan(0.7);
    expect(clean.axisExcess).toBeLessThan(1.4);
    const checker = gridArtifacts({ ...iso, data: Float64Array.from(iso.data as Float64Array, (v, i) => v + (((i % n) + Math.floor(i / n)) % 2 ? 0.05 : -0.05)) });
    expect(checker.nyquistRatio).toBeGreaterThan(clean.nyquistRatio * 10);
    // sillons rectilignes nord-sud et diagonaux, comme des tranchées D8
    const trenches = Float64Array.from(iso.data as Float64Array, (v, i) => {
      const c = i % n;
      const r = Math.floor(i / n);
      return v - (c % 23 === 0 ? 1 : 0) - ((c + r) % 31 === 0 ? 1 : 0);
    });
    expect(gridArtifacts({ ...iso, data: trenches }).axisExcess).toBeGreaterThan(2);
  });
});

describe("relief — référence réelle", () => {
  it("quatorze tuiles mesurées, sept dans la classe du banc, seuils cohérents", () => {
    expect(RELIEF_REFERENCE.tiles).toHaveLength(14);
    for (const t of RELIEF_REFERENCE.tiles) {
      expect(t.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(t.stats.spacingM).toBe(2);
      expect(t.stats.slope.histogram.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 4);
    }
    const th = reliefThresholds(RELIEF_REFERENCE);
    expect(th.classTiles).toHaveLength(7);
    expect(th.slopeW1MaxDeg).toBeGreaterThan(2);
    expect(th.drainageRangePerKm[0]).toBeLessThan(th.drainageRangePerKm[1]);
    // chaque tuile réelle passe ses propres seuils de grille
    for (const t of RELIEF_REFERENCE.tiles) {
      const c = checkRelief(t.stats, RELIEF_REFERENCE);
      expect(c.passed.nyquist && c.passed.axis, t.name).toBe(true);
    }
  });
});
