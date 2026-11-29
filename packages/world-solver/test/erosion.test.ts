/**
 * Lot R1 — érosion (puissance du courant, glissement thermique) et masques du relief.
 */
import { describe, expect, it } from "vitest";
import { TERRAIN_MASK_CHANNELS, TerrainSchema, createRng, decodeTerrainMask } from "@terraloom/contracts";
import { MOCK_BLUEPRINT, MOCK_CATALOG } from "@terraloom/contracts/mocks";
import { Field2D } from "../src/core/field";
import {
  binomial,
  defaultStreamPowerParams,
  downsampleTent,
  streamPowerErosion,
  thermalErosion,
  thermalErosionWith,
  upsampleCubic,
} from "../src/stages/erosion";
import { WATER_LAND, WATER_RIVER } from "../src/stages/hydrology";
import { descendingOrder, encodeCurvature, encodeDeposit, encodeFlow, encodeSlope, encodeWetness, log2Det, multiFlowArea, waterDistance } from "../src/stages/masks";
import { createWorldSolver } from "../src/solver";

/** Collines lisses + bruit : un relief où l'eau doit creuser. */
function hills(res: number, sizeM: number, seed: number): Field2D {
  const rng = createRng(seed);
  const waves = Array.from({ length: 12 }, () => ({ kx: (rng() - 0.5) * 0.04, kz: (rng() - 0.5) * 0.04, ph: rng() * 6.28, a: 4 + rng() * 6 }));
  return Field2D.square(res, sizeM).fill((_c, _r, x, z) => 60 + 0.04 * (z + sizeM / 2) + waves.reduce((s, w) => s + w.a * Math.sin(w.kx * x + w.kz * z + w.ph), 0));
}

describe("érosion — rééchantillonnage", () => {
  it("Catmull-Rom et moyenne en tente gardent un plan ; le filtre binomial aussi", () => {
    const res = 17;
    const plane = new Float64Array(res * res);
    for (let r = 0; r < res; r++) for (let c = 0; c < res; c++) plane[r * res + c] = 3 * c - 2 * r + 7;
    const up = upsampleCubic(plane, res, 4);
    const fine = (res - 1) * 4 + 1;
    // loin des bords (répliqués), l'interpolation reproduit exactement un plan
    for (let y = 8; y < fine - 8; y++) for (let x = 8; x < fine - 8; x++) expect(up[y * fine + x]).toBeCloseTo((3 * x) / 4 - (2 * y) / 4 + 7, 9);
    const down = downsampleTent(up, fine, 4);
    for (let r = 2; r < res - 2; r++) for (let c = 2; c < res - 2; c++) expect(down[r * res + c]).toBeCloseTo(plane[r * res + c]!, 9);
    const b = binomial(plane, res);
    expect(b[8 * res + 8]).toBeCloseTo(plane[8 * res + 8]!, 12);
  });
});

describe("érosion — puissance du courant", () => {
  it("creuse des talwegs, garde les bords (niveau de base) et le plancher, déterministe au bit près", () => {
    const run = () => {
      const f = hills(129, 512, 5);
      const before = f.data.slice();
      const out = streamPowerErosion(f, defaultStreamPowerParams(0.6), 42, -1000);
      return { f, before, out };
    };
    const a = run();
    const b = run();
    expect(new Uint8Array(a.f.data.buffer)).toEqual(new Uint8Array(b.f.data.buffer));
    expect(a.out.iterations).toBe(32);
    expect(a.out.maxIncisionM).toBeGreaterThan(1);
    let lowered = 0;
    const top = Math.max(...a.before);
    const W = a.f.cols;
    for (let i = 0; i < a.f.data.length; i++) {
      const d = a.f.data[i]! - a.before[i]!;
      if (d < -0.5) lowered++;
      expect(a.f.data[i]!).toBeLessThanOrEqual(top);
      const c = i % W;
      const r = (i - c) / W;
      if (c === 0 || r === 0 || c === W - 1 || r === W - 1) expect(Math.abs(d)).toBeLessThan(1e-9);
    }
    expect(lowered).toBeGreaterThan(100);
    // plancher : aucun sommet ne descend sous `floorM`
    const g = hills(129, 512, 5);
    const floor = 70;
    streamPowerErosion(g, defaultStreamPowerParams(0.6), 42, floor);
    for (const v of g.data) expect(v).toBeGreaterThanOrEqual(Math.fround(floor) - 1e-6);
    // sans érosion demandée : rien ne bouge
    const f = hills(65, 256, 5);
    const copy = f.data.slice();
    expect(streamPowerErosion(f, defaultStreamPowerParams(0), 1, 0).iterations).toBe(0);
    expect(f.data).toEqual(copy);
  });
});

/** Glissement thermique de référence : balayage complet à chaque itération, sans ensemble actif. */
function naiveThermal(f: Field2D, talus: (i: number) => number, iterations: number, rate: number): void {
  const W = f.cols;
  const H = f.rows;
  const d = f.spacingX;
  const h = f.data;
  const NDX = [1, 1, 0, -1, -1, -1, 0, 1];
  const NDZ = [0, 1, 1, 1, 0, -1, -1, -1];
  const ND = [1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2];
  for (let it = 0; it < iterations; it++) {
    const delta = new Float64Array(W * H);
    for (let r = 0; r < H; r++)
      for (let c = 0; c < W; c++) {
        const i = r * W + c;
        const ex = new Float64Array(8);
        let sum = 0;
        let max = 0;
        for (let k = 0; k < 8; k++) {
          const nc = c + NDX[k]!;
          const nr = r + NDZ[k]!;
          if (nc < 0 || nr < 0 || nc >= W || nr >= H) continue;
          const e = h[i]! - h[nr * W + nc]! - talus(i) * ND[k]! * d;
          if (e > 0) {
            ex[k] = e;
            sum += e;
            max = Math.max(max, e);
          }
        }
        if (max <= 0) continue;
        const amount = 0.5 * rate * max;
        delta[i] = delta[i]! - amount;
        for (let k = 0; k < 8; k++) if (ex[k]! > 0) delta[(r + NDZ[k]!) * W + c + NDX[k]!] += (amount * ex[k]!) / sum;
      }
    for (let i = 0; i < W * H; i++) if (delta[i] !== 0) h[i] = h[i]! + delta[i]!;
  }
}

describe("érosion — glissement thermique", () => {
  /** Talus de sol (10 m de haut, pente 1:1, sous le seuil de la roche) au pied duquel s'étend une plaine. */
  const bank = () => Field2D.square(65, 64).fill((c) => (c < 20 ? 10 : c < 30 ? 10 - (c - 20) : 0));

  it("ramène un talus de sol vers son angle de repos, conserve la matière, dépose des éboulis au pied", () => {
    const f = bank();
    const sum0 = f.data.reduce((a, v) => a + v, 0);
    const out = thermalErosion(f, { iterations: 200, rate: 0.5 }, 7);
    const sum1 = f.data.reduce((a, v) => a + v, 0);
    expect(Math.abs(sum1 - sum0) / sum0).toBeLessThan(1e-5);
    let maxSlope = 0;
    for (let c = 10; c < 50; c++) maxSlope = Math.max(maxSlope, f.data[32 * 65 + c]! - f.data[32 * 65 + c + 1]!);
    expect(maxSlope).toBeLessThan(0.8); // tan 38,7° : talus de 33 à 37° plus le reliquat
    let foot = 0;
    for (let c = 30; c < 45; c++) foot += out.deposit[32 * 65 + c]!;
    expect(foot).toBeGreaterThan(1);
    expect(out.iterations).toBeGreaterThan(10);
  });

  it("la paroi (roche en place) tient à plus de 60°, recule un peu et nourrit un cône d'éboulis à son pied", () => {
    // falaise de 60 m à 72° (3:1) au-dessus d'une plaine, paramètres du banc (15 itérations, recul ≤ 1 m)
    const f = Field2D.square(65, 64).fill((c) => (c < 20 ? 60 : c < 40 ? 60 - 3 * (c - 20) : 0));
    const before = f.data.slice();
    const sum0 = f.data.reduce((a, v) => a + v, 0);
    const out = thermalErosion(f, { iterations: 15, rate: 0.5, rockfallM: 1 }, 3);
    const row = 32 * 65;
    expect(Math.abs(f.data.reduce((a, v) => a + v, 0) - sum0) / sum0).toBeLessThan(1e-5);
    expect(out.rock[row + 30]).toBeGreaterThan(0.9);
    // la paroi garde son angle et recule de moins d'un mètre
    expect(f.data[row + 25]! - f.data[row + 27]!).toBeCloseTo(6, 6);
    for (let c = 21; c < 35; c++) expect(before[row + c]! - f.data[row + c]!).toBeLessThan(1);
    let cone = 0;
    for (let c = 36; c < 50; c++) cone += out.deposit[row + c]!;
    expect(cone).toBeGreaterThan(5);
    // le cône au pied est un éboulis : 35 à 45° (tan 0,7 à 1)
    for (let c = 40; c < 44; c++) {
      const s = f.data[row + c]! - f.data[row + c + 1]!;
      expect(s).toBeGreaterThan(0.5);
      expect(s).toBeLessThan(1);
    }
  });

  it("l'ensemble actif donne au bit près le balayage complet", () => {
    const make = () => Field2D.square(33, 32).fill((c, r) => ((c * 7 + r * 3) % 11) * 1.3 + (c > 16 ? 12 : 0));
    const talus = (i: number) => 0.7 + (i % 5) * 0.05;
    for (const iterations of [1, 5, 12]) {
      const a = make();
      const b = make();
      const out = thermalErosionWith(a, { iterations, rate: 0.5 }, talus);
      naiveThermal(b, talus, out.iterations, 0.5);
      expect(Array.from(a.data)).toEqual(Array.from(b.data));
    }
  });
});

describe("masques du relief", () => {
  it("log₂ déterministe à 2·10⁻⁸ près, sur toute la plage", () => {
    for (const x of [1e-300, 3e-10, 0.5, 1, 1.5, 2, 3, 1000, 123456.789, 1e12, 1e300]) expect(Math.abs(log2Det(x) - Math.log2(x))).toBeLessThan(2e-8 * Math.max(1, Math.abs(Math.log2(x))));
    expect(log2Det(0)).toBe(-Infinity);
    expect(Number.isNaN(log2Det(-1))).toBe(true);
    expect(log2Det(5e-324)).toBeCloseTo(-1074, 6);
  });

  it("codage et décodage des canaux : aller-retour à un pas de quantification près", () => {
    for (const a of [4, 100, 5000, 1e6]) expect(Math.abs(Math.log2(decodeTerrainMask("flow", encodeFlow(a))) - Math.log2(a))).toBeLessThanOrEqual(1 / 24 + 1e-9);
    for (const t of [6, 9.3, 14]) expect(Math.abs(decodeTerrainMask("wetness", encodeWetness(t)) - t)).toBeLessThanOrEqual(10 / 255 / 2 + 1e-9);
    for (const m of [0.1, 0.8, 3]) expect(Math.abs(decodeTerrainMask("sediment", encodeDeposit(m)) - m)).toBeLessThan(0.05);
    for (const deg of [1, 10, 33, 60]) expect(Math.abs(decodeTerrainMask("slope", encodeSlope(Math.tan((deg * Math.PI) / 180))) - deg)).toBeLessThan(0.3);
    for (const k of [-0.2, -0.01, 0.003, 0.08]) expect(Math.abs(decodeTerrainMask("curvature", encodeCurvature(k)) - k)).toBeLessThan(0.03 * Math.max(0.05, Math.abs(k)) + 0.0004);
  });

  it("écoulement multidirectionnel : l'aire se conserve et croît vers l'aval ; distance à l'eau en chanfrein", () => {
    const W = 33;
    const routing = new Float64Array(W * W);
    for (let r = 0; r < W; r++) for (let c = 0; c < W; c++) routing[r * W + c] = 100 - r + 0.001 * Math.abs(c - 16);
    const area = multiFlowArea(routing, W, W, 2);
    // le point le plus bas (dernière ligne, colonne centrale) reçoit toute la pluie de la carte
    expect(area[(W - 1) * W + 16]).toBeCloseTo(W * W * 4, 6);
    expect(area[30 * W + 16]!).toBeGreaterThan(area[2 * W + 16]!);
    const mask = new Uint8Array(W * W).fill(WATER_LAND);
    mask[16 * W + 16] = WATER_RIVER;
    const d = waterDistance(mask, W, W, 2);
    expect(d[16 * W + 16]).toBe(0);
    expect(d[16 * W + 20]).toBe(8);
    expect(d[20 * W + 20]).toBeCloseTo(8 * Math.SQRT2, 9);
  });

  it("le solveur rend les huit masques à la grille du terrain ; rive à 1 sur l'eau, pente cohérente", async () => {
    const world = await createWorldSolver({ clock: () => 0 }).solve(MOCK_BLUEPRINT, MOCK_CATALOG, { terrainResolution: 129 });
    const t = world.terrain;
    expect(TerrainSchema.safeParse(t).success).toBe(true);
    const m = t.masks!;
    expect(m.resolution).toBe(t.resolution);
    const C = TERRAIN_MASK_CHANNELS.length;
    expect(m.data.length).toBe(t.resolution * t.resolution * C);
    const field = Field2D.square(t.resolution, t.sizeM, t.heights);
    let checked = 0;
    for (let r = 10; r < t.resolution - 10; r += 17)
      for (let c = 10; c < t.resolution - 10; c += 13) {
        const deg = field.slopeDegAt(c, r);
        expect(Math.abs(decodeTerrainMask("slope", m.data[(r * t.resolution + c) * C + 4]!) - deg)).toBeLessThan(0.5);
        checked++;
      }
    expect(checked).toBeGreaterThan(20);
    // sur la ligne centrale de chaque rivière, la rive vaut 1
    for (const river of world.water.rivers)
      for (const [x, , z] of river.points) {
        const i = Math.round(field.gridZ(z)) * t.resolution + Math.round(field.gridX(x));
        expect(m.data[i * C + 7]).toBe(255);
      }
  });
});

describe("tri décroissant par base (lot R2)", () => {
  it("même ordre qu'un tri par comparaison : négatifs, ex æquo par indice, zéros signés", () => {
    const v = Float64Array.from([3, -1, 0, -0, 3, 1e-300, -2.5, 1e300, -1e-300, 3, 2.25, -1]);
    const ref = Int32Array.from({ length: v.length }, (_, i) => i).sort((a, b) => (v[b] as number) - (v[a] as number) || a - b);
    expect([...descendingOrder(v)]).toEqual([...ref]);
    const rng = createRng(11);
    const big = Float64Array.from({ length: 5000 }, () => Math.round((rng() - 0.4) * 200) / 8);
    const refBig = Int32Array.from({ length: big.length }, (_, i) => i).sort((a, b) => (big[b] as number) - (big[a] as number) || a - b);
    expect(descendingOrder(big)).toEqual(refBig);
  });
});
