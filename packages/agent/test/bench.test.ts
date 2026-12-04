/**
 * Banc de référence (ARCHITECTURE.md §0.1, lot P1) : mesures pures, monde verrouillé, prises de vue fidèles
 * à ce qu'elles promettent, et un monde qui ne dépend pas de l'heure des prises de vue.
 */
import { describe, expect, it } from "vitest";
import { CONTRACTS_VERSION, createRng, validateBlueprintReferences } from "@terraloom/contracts";
import { STARTER_CATALOG } from "@terraloom/starter-catalog";
import { createWorldSolver } from "@terraloom/world-solver";
import { atTime, loadBenchBlueprint, loadBenchShots, markdown, type BenchReport } from "../scripts/bench";
import { fft2d, frameStats, percentile, repetitionPeak, texelsPerMeter } from "../scripts/bench/metrics";
import { SHOT_PLAN, checkShots, resolveShots, worldFingerprint } from "../scripts/bench/shots";
import { RELIEF_REFERENCE, checkRelief } from "../scripts/bench/relief-criteria";
import { reliefStats } from "../scripts/bench/relief";
import { ecologyStats } from "../scripts/bench/ecology";
import { checkEcology } from "../scripts/bench/ecology-criteria";
import { terrainGrid } from "../scripts/relief";

describe("banc — mesures", () => {
  it("centile au rang le plus proche, moyenne et pire image", () => {
    const xs = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(xs, 99)).toBe(99);
    expect(percentile(xs, 100)).toBe(100);
    expect(percentile([5], 99)).toBe(5);
    expect(frameStats([1, 2, 3, 10])).toEqual({ frames: 4, meanMs: 4, p99Ms: 10, maxMs: 10 });
    expect(() => percentile([], 50)).toThrow();
  });

  it("FFT 2D : aller-retour exact à n près", () => {
    const n = 8;
    const rng = createRng(3);
    const src = Float64Array.from({ length: n * n }, () => rng());
    const re = Float64Array.from(src);
    const im = new Float64Array(n * n);
    fft2d(re, im, n);
    fft2d(re, im, n, true);
    for (let i = 0; i < n * n; i++) expect((re[i] as number) / (n * n)).toBeCloseTo(src[i] as number, 10);
  });

  const noise = (n: number, seed: number) => {
    const rng = createRng(seed);
    return Uint8Array.from({ length: n * n }, () => Math.floor(rng() * 256));
  };

  it("répétition : un motif répété tous les 32 px donne un pic proche de 1 au bon décalage", () => {
    const n = 128;
    const tile = noise(32, 11);
    const img = new Uint8Array(n * n);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) img[y * n + x] = tile[(y % 32) * 32 + (x % 32)] as number;
    const r = repetitionPeak(img, n, 0.25);
    expect(r.peak).toBeGreaterThan(0.95);
    expect(Math.hypot(...r.lagPx)).toBe(32);
    expect(r.lagM).toBeCloseTo(8, 6);
  });

  it("répétition : un bruit sans motif répété reste bas ; une image uniforme vaut 0", () => {
    const n = 128;
    expect(repetitionPeak(noise(n, 5), n, 1).peak).toBeLessThan(0.2);
    expect(repetitionPeak(new Uint8Array(n * n).fill(90), n, 1).peak).toBe(0);
    expect(() => repetitionPeak(new Uint8Array(10), n, 1)).toThrow();
  });

  it("densité de texels", () => {
    expect(texelsPerMeter(2048, 2)).toBe(1024);
    expect(texelsPerMeter(512, 2)).toBe(256);
  });

  it("rapport lisible", () => {
    const stats = { frames: 1, meanMs: 9.5, p99Ms: 12, maxMs: 12 };
    const r = {
      blueprintId: "banc",
      worldFingerprint: "abcdef0123456789",
      solver: "1",
      catalog: "c",
      machine: { godot: "4.7.2", adapter: "GPU", api: "Vulkan", viewport: [1920, 1080], videoMemMB: 1 },
      frames: { warmup: 1, measured: 1 },
      godotErrors: [],
      texelDensity: [{ layer: 0, materialId: "ground.grass.meadow", tilingM: 2, baseColorPx: 2048, normalPx: 2048, ormPx: 2048, pxPerM: 1024 }],
      shots: [{ index: 1, id: "x", title: "Clairière à midi", gpu: stats, cpu: stats, drawCalls: 3, primitives: 4, capture: "1.jpg", repetition: null }],
      summary: { worstMeanGpuMs: 9.5, worstP99GpuMs: 12, minTexelDensityPxPerM: 1024, repetitionNear: null, repetitionAerial: null, repetitionThreshold: 0.159, repetitionSource: "essai" },
    } as unknown as BenchReport;
    expect(markdown(r)).toContain("| 1 | Clairière à midi | 9,50 | 12,00 |");
  });
});

describe("banc — monde et prises de vue verrouillés", () => {
  const bp = loadBenchBlueprint();
  const shots = loadBenchShots();

  it("blueprint valide, cohérent avec le catalogue de départ, et huit prises de vue dans l'ordre du §0.1", () => {
    expect(validateBlueprintReferences(bp, STARTER_CATALOG)).toEqual([]);
    // l'agent refuse un blueprint d'une autre version des contrats : le banc ne se construirait pas
    expect(bp.contractsVersion).toBe(CONTRACTS_VERSION);
    expect(bp.climate.biomes.map((b) => b.biomeId)).toEqual(["temperate_forest"]);
    expect(shots.blueprintId).toBe(bp.id);
    expect(shots.shots.map((s) => [s.index, s.id, s.timeOfDay])).toEqual(SHOT_PLAN.map((s) => [s.index, s.id, s.timeOfDay]));
    expect(shots.shots.filter((s) => s.repetition).map((s) => s.id)).toEqual(["sol-rasant-1m", "aerienne-300m"]);
  });

  it("chaque prise de vue montre ce qu'elle promet, et l'heure ne change que l'éclairage", { timeout: 240_000 }, async () => {
    const solver = createWorldSolver();
    const world = await solver.solve(bp, STARTER_CATALOG);
    expect(checkShots(world, shots)).toEqual([]);
    for (const s of resolveShots(world, shots)) {
      expect(s.eyeM[1], s.id).toBeGreaterThan(world.terrain.minHeightM);
      expect(Number.isFinite(s.targetM[1])).toBe(true);
    }
    // critères de relief (§0.1, lot R1) : au seuil calé sur les MNT réels
    const relief = checkRelief(reliefStats(terrainGrid(world)), RELIEF_REFERENCE);
    expect(relief.passed, JSON.stringify({ w1: relief.slopeW1Deg, th: relief.thresholds.slopeW1MaxDeg })).toEqual({ slope: true, drainage: true, nyquist: true, axis: true });
    // critères d'écologie (§0.1, lot E1) : structure spatiale par espèce, clairières, espèce ↔ milieu
    const eco = checkEcology(ecologyStats(world), STARTER_CATALOG);
    expect(eco.passed, JSON.stringify({ species: eco.species, canopy: eco.canopy, order: eco.orderViolations })).toBe(true);
    const morning = await solver.solve(atTime(bp, 8), STARTER_CATALOG);
    expect(worldFingerprint(morning)).toBe(worldFingerprint(world));
    expect(morning.lighting.sun.elevationDeg).toBeLessThan(world.lighting.sun.elevationDeg);
  });
});
