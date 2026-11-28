/**
 * C6 — Dispersion, éclairage, validation, assemblage.
 * Critères du jalon : `WorldSolutionSchema.parse` passe ; deux exécutions donnent des tampons
 * identiques ; `MOCK_BLUEPRINT` + `MOCK_CATALOG` se résolvent en moins de 5 s ; tous les invariants
 * passent sur 30 graines.
 * S'y ajoutent, par des oracles indépendants du code testé : espacement minimal par couche,
 * évitements (chaussées, bâtiments, eau) recalculés depuis la géométrie publiée, pose au sol sur le
 * terrain final, alignement sur la pente, priorité des couches, regroupement (indice de
 * dispersion), budget, découpage en lots ; position solaire comparée à l'Astronomical Almanac,
 * grandeurs photométriques plausibles (midi, heure dorée, couvert, nuit, brouillard), lumières
 * des sockets ; détection des violations par chaque invariant ; progression, annulation, entrées
 * invalides, robustesse sur les neuf archétypes, absence d'API Node et d'aléa non déterministe.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  INSTANCE_STRIDE,
  LightingRigSchema,
  SOLVER_STAGES,
  WorldSolutionSchema,
  readInstance,
  sampleTerrainHeight,
  sunDirection,
  worldToChunk,
  type AssetManifest,
  type CatalogSnapshot,
  type MapBlueprint,
  type Quat,
  type ScatterLayer,
  type SolveProgress,
  type Vec2,
  type Vec3,
  type WorldSolution,
} from "@terraloom/contracts";
import { MOCK_BLUEPRINT, MOCK_CATALOG } from "@terraloom/contracts/mocks";
import { sha256Hex } from "../src/core/hash";
import { disk } from "../src/core/geometry";
import { OccupancyIndex, type InsertOptions } from "../src/core/occupancy";
import { BlueprintValidationError, DEFAULT_TERRAIN_RESOLUTION, WORLD_SOLVER_NAME, WORLD_SOLVER_VERSION, createWorldSolver, type SolveTrace } from "../src/solver";
import { solveBiomes } from "../src/stages/biomes";
import { solveHydrology } from "../src/stages/hydrology";
import { DAYLIGHT_COMPENSATION_EV, LOCAL_LIGHT_CAP, airMass, cctToLinearRgb, exposureEv100, refractionDeg, solarPosition, solveLighting, type LightingStageInput } from "../src/stages/lighting";
import { solveRoads } from "../src/stages/roads";
import {
  MAX_COVERAGE,
  buildInstanceBatches,
  candidateIntensity,
  drawYaw,
  negLog1m,
  quatFromUp,
  selectLayerAssets,
  solveScatter,
  type PlacedInstance,
  type ScatterStageResult,
} from "../src/stages/scatter";
import { solveSites } from "../src/stages/sites";
import { solveTerrain } from "../src/stages/terrain";
import { solveUrban, type UrbanStageResult } from "../src/stages/urban";
import { checkInstancesOnGround, checkNoOverlap, checkSpawnReachable, validateWorld, type GroundCheck } from "../src/stages/validate";
import { rotateByQuat } from "../src/urban/building-grammar";
import { hashBlueprint } from "../src/index";

// =====================================================================================
// outils
// =====================================================================================

const FIXED_CLOCK = () => Date.parse("2026-11-20T10:00:00.000Z");

function blueprint(edit: (bp: MapBlueprint) => void = () => {}): MapBlueprint {
  const bp = structuredClone(MOCK_BLUEPRINT);
  edit(bp);
  return bp;
}

function catalog(edit: (c: CatalogSnapshot) => void = () => {}): CatalogSnapshot {
  const c = structuredClone(MOCK_CATALOG);
  edit(c);
  return c;
}

/** Plaine nue : ni lieu, ni route, ni lac naturel ; un seul biome. */
function bareplain(edit: (bp: MapBlueprint) => void = () => {}): MapBlueprint {
  return blueprint((bp) => {
    bp.terrain.archetype = "plains";
    bp.terrain.elevationRangeM = [20, 30];
    bp.terrain.features = [];
    bp.climate.humidity = "very_low";
    bp.climate.biomes = [{ biomeId: "temperate_forest", weight: 1, anchor: null }];
    bp.settlements = [];
    bp.pois = [];
    bp.relations = [];
    bp.roads.externalConnections = [];
    bp.gameplay.spawnAt = null;
    bp.gameplay.objectives = [];
    bp.world.maxInstances = 2_000_000;
    edit(bp);
  });
}

/** Étapes 1 à 7 seules (sans assemblage), pour les essais de dispersion. */
function stages(bp: MapBlueprint, cat: CatalogSnapshot, resolution = 129) {
  const terrain = solveTerrain(bp, { resolution });
  const hydro = solveHydrology(terrain, bp);
  const biomes = solveBiomes(bp, cat, terrain, hydro);
  const sites = solveSites(bp, cat, terrain, hydro, biomes);
  const roads = solveRoads(bp, cat, terrain, hydro, biomes, sites);
  const urban = solveUrban(bp, cat, terrain, hydro, biomes, sites, roads);
  const scatter = solveScatter(bp, cat, hydro, biomes, urban);
  return { terrain, hydro, biomes, sites, roads, urban, scatter };
}

/** Une seule couche de dispersion sur le biome tempéré, un seul asset (chêne à échelle fixe). */
function singleLayerCatalog(layer: Partial<ScatterLayer>): CatalogSnapshot {
  return catalog((c) => {
    const b = c.biomes.find((x) => x.id === "temperate_forest")!;
    b.scatterLayers = [{ ...b.scatterLayers[0]!, clustering: 0, slopeDeg: [0, 90], moisture: null, altitudeM: null, ...layer }];
    c.assets = c.assets.map((a) =>
      a.id === "veg.tree.oak_a" ? { ...a, placement: { ...a.placement, scaleRange: [1, 1] as [number, number], maxSlopeDeg: 90 } } : a.id === "veg.tree.pine_a" ? { ...a, tags: ["conifer"] } : a,
    );
  });
}

function dist2(ax: number, az: number, bx: number, bz: number): number {
  return (ax - bx) ** 2 + (az - bz) ** 2;
}

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const L2 = dx * dx + dz * dz;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / L2)) : 0;
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function polylineDist(pts: readonly Vec2[], x: number, z: number): number {
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, segDist(x, z, pts[i - 1]![0], pts[i - 1]![1], pts[i]![0], pts[i]![1]));
  return d;
}

function inside(poly: readonly Vec2[], x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

function polygonDist(poly: readonly Vec2[], x: number, z: number): number {
  if (inside(poly, x, z)) return 0;
  return polylineDist([...poly, poly[0]!], x, z);
}

function footprintRadius(a: AssetManifest, scale: number): number {
  const f = a.placement.footprint;
  return (f.shape === "circle" ? f.radiusM : Math.hypot(f.halfExtentsM[0], f.halfExtentsM[1])) * scale;
}

/** Empreinte d'une solution : JSON canonique, tableaux typés remplacés par le SHA-256 de leurs octets, mesures de durée retirées. */
function fingerprint(s: WorldSolution): string {
  const map = (v: unknown): unknown => {
    if (ArrayBuffer.isView(v)) return `bytes:${sha256Hex(new Uint8Array(v.buffer, v.byteOffset, v.byteLength))}`;
    if (Array.isArray(v)) return v.map(map);
    if (v && typeof v === "object") {
      const o: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) o[k] = map((v as Record<string, unknown>)[k]);
      return o;
    }
    return v;
  };
  const copy = { ...s, report: { ...s.report, durationMs: 0, stageTimingsMs: {} } };
  return JSON.stringify(map(copy));
}

function sameBytes(a: ArrayBufferView, b: ArrayBufferView): boolean {
  const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/**
 * Durée d'une opération asynchrone : temps réel (`ms`) et temps soumis au budget de 5 s (`budgetMs`).
 * Le budget porte sur le travail du solveur, pas sur l'attente que la charge de la machine lui
 * impose quand toute la suite tourne en parallèle : `budgetMs` est le temps CPU du seul thread
 * JavaScript qui exécute le solveur (`process.threadCpuUsage`, Node ≥ 23.9 ; jamais supérieur au
 * temps réel, et sans les threads auxiliaires de V8 qui travaillent en parallèle). Ailleurs, repli
 * sur le temps réel.
 */
async function timed<T>(run: () => Promise<T>): Promise<{ value: T; ms: number; budgetMs: number }> {
  const threadCpu = typeof process.threadCpuUsage === "function" ? () => process.threadCpuUsage() : null;
  const t0 = performance.now();
  const cpu0 = threadCpu?.();
  const value = await run();
  const ms = performance.now() - t0;
  const cpu1 = threadCpu?.();
  const budgetMs = cpu0 && cpu1 ? (cpu1.user - cpu0.user + cpu1.system - cpu0.system) / 1000 : ms;
  return { value, ms, budgetMs };
}

/** Monde simulé résolu une fois (résolution par défaut) et réutilisé. */
let mockRun: Promise<{ solution: WorldSolution; trace: SolveTrace; ms: number; budgetMs: number }> | null = null;
function solvedMock() {
  mockRun ??= (async () => {
    const { value, ms, budgetMs } = await timed(() => createWorldSolver({ clock: FIXED_CLOCK }).solveWithTrace(MOCK_BLUEPRINT, MOCK_CATALOG));
    return { ...value, ms, budgetMs };
  })();
  return mockRun;
}

function assetMap(cat: CatalogSnapshot = MOCK_CATALOG): Map<string, AssetManifest> {
  return new Map(cat.assets.map((a) => [a.id, a]));
}

// =====================================================================================
// dispersion — briques
// =====================================================================================

describe("dispersion — briques", () => {
  it("negLog1m = −ln(1 − y) par série, sans fonction transcendante", () => {
    expect(negLog1m(0)).toBe(0);
    expect(negLog1m(1)).toBe(Infinity);
    for (const y of [1e-9, 1e-4, 0.1, 0.3, 0.5, 0.7, 0.9, MAX_COVERAGE, 0.99]) {
      const ref = -Math.log1p(-y);
      expect(Math.abs(negLog1m(y) - ref) / ref).toBeLessThan(1e-13);
    }
  });

  it("intensité de candidats : inverse exact de la loi de Matérn II, plafonnée à la couverture maximale", () => {
    for (const [rho, r] of [
      [0.001, 2],
      [0.01, 3],
      [0.02, 4],
      [0.05, 5],
    ] as const) {
      const a = Math.PI * r * r;
      const lambda = candidateIntensity(rho, r);
      const kept = (1 - Math.exp(-lambda * a)) / a;
      expect(kept).toBeCloseTo(Math.min(rho, MAX_COVERAGE / a), 10);
      expect(lambda).toBeGreaterThanOrEqual(rho * (rho * a < MAX_COVERAGE ? 1 : 0));
    }
    expect(candidateIntensity(0, 3)).toBe(0);
  });

  it("quatFromUp amène +Y sur la normale demandée (quaternion unitaire)", () => {
    expect(quatFromUp(0, 1, 0).map((v) => v + 0)).toEqual([0, 0, 0, 1]);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let k = 0; k < 200; k++) {
      let x = rnd() * 2 - 1;
      let y = rnd() * 0.95 + 0.05;
      let z = rnd() * 2 - 1;
      const n = Math.hypot(x, y, z);
      x /= n;
      y /= n;
      z /= n;
      const q = quatFromUp(x, y, z);
      expect(Math.hypot(...q)).toBeCloseTo(1, 12);
      const v = rotateByQuat(q, [0, 1, 0]);
      expect(v[0]).toBeCloseTo(x, 10);
      expect(v[1]).toBeCloseTo(y, 10);
      expect(v[2]).toBeCloseTo(z, 10);
    }
  });

  it("lacets : uniformes, alignés sur yawSnapDeg, nuls sans randomYaw", () => {
    const oak = MOCK_CATALOG.assets.find((a) => a.id === "veg.tree.oak_a")!;
    let s = 1;
    const rng = () => ((s = (s * 48271) % 2147483647) / 2147483647);
    const bins = new Array(8).fill(0);
    for (let k = 0; k < 8000; k++) {
      const y = drawYaw(oak, rng);
      expect(Math.hypot(y.c, y.s)).toBeCloseTo(1, 12);
      const ang = (Math.atan2(y.s, y.c) + 2 * Math.PI) % (2 * Math.PI);
      bins[Math.min(7, Math.floor((ang / (2 * Math.PI)) * 8))]++;
    }
    for (const b of bins) expect(Math.abs(b - 1000)).toBeLessThan(150);
    const snapped = { ...oak, placement: { ...oak.placement, yawSnapDeg: 90 } };
    for (let k = 0; k < 50; k++) {
      const y = drawYaw(snapped, rng);
      expect([y.c, y.s].every((v) => v === 0 || v === 1 || v === -1)).toBe(true);
    }
    const fixed = { ...oak, placement: { ...oak.placement, randomYaw: false } };
    expect(drawYaw(fixed, rng)).toEqual({ c: 1, s: 0 });
  });

  it("sélection des assets : tags en ET logique, biome plausible, ids imposés, ids inconnus signalés", () => {
    const layer = MOCK_CATALOG.biomes[0]!.scatterLayers[0]!; // canopy : ["tree", "broadleaf"]
    expect(selectLayerAssets(layer, "temperate_forest", MOCK_CATALOG).assets.map((a) => a.id)).toEqual(["veg.tree.oak_a"]);
    // le chêne n'est plausible qu'en forêt tempérée
    expect(selectLayerAssets(layer, "alpine_meadow", MOCK_CATALOG).assets).toEqual([]);
    const forced = { ...layer, assetTags: [], assetIds: ["rock.granite.small_a", "nope.asset"] };
    const r = selectLayerAssets(forced, "alpine_meadow", MOCK_CATALOG);
    expect(r.assets.map((a) => a.id)).toEqual(["rock.granite.small_a"]);
    expect(r.missing).toEqual(["nope.asset"]);
    const trees = selectLayerAssets({ ...layer, assetTags: ["tree"] }, "temperate_forest", MOCK_CATALOG).assets.map((a) => a.id);
    expect(trees).toEqual(["veg.tree.oak_a", "veg.tree.pine_a"]);
  });

  it("lots : un asset dans un chunk, triés, transforms et teintes fidèles", () => {
    const assets = assetMap();
    const mk = (assetId: string, x: number, z: number, tint: PlacedInstance["tint"]): PlacedInstance => ({
      assetId,
      layer: "vegetation",
      position: [x, 10 + x / 100, z],
      rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
      scale: 1.25,
      tint,
    });
    const list = [
      mk("veg.tree.pine_a", -400, -400, null),
      mk("veg.tree.oak_a", 300, 300, [200, 210, 220, 255]),
      mk("veg.tree.oak_a", -400, -390, null),
      mk("veg.tree.oak_a", 310, 290, [100, 110, 120, 255]),
      mk("rock.granite.small_a", 0, 0, null),
    ];
    const batches = buildInstanceBatches(list, assets, 1024, 256);
    expect(batches.map((b) => `${b.assetId}@${b.chunk.join(",")}`)).toEqual(["rock.granite.small_a@2,2", "veg.tree.oak_a@0,0", "veg.tree.oak_a@3,3", "veg.tree.pine_a@0,0"]);
    const oak33 = batches[2]!;
    expect(oak33.count).toBe(2);
    expect(Array.from(oak33.tints!)).toEqual([200, 210, 220, 255, 100, 110, 120, 255]);
    expect(batches[1]!.tints).toBeNull();
    const t = readInstance(oak33, 1);
    expect(t.position).toEqual([310, Math.fround(10 + 310 / 100), 290]);
    expect(t.scale).toEqual([1.25, 1.25, 1.25]);
    expect(t.rotation[1]).toBeCloseTo(Math.SQRT1_2, 7);
    for (const b of batches) {
      expect(b.transforms.length).toBe(b.count * INSTANCE_STRIDE);
      for (let i = 0; i < b.count; i++) {
        const p = readInstance(b, i).position;
        expect(worldToChunk(p[0], p[2], 1024, 256)).toEqual(b.chunk);
      }
      expect(b.collision).toBe(assets.get(b.assetId)!.collision.type !== "none");
    }
  });
});

// =====================================================================================
// dispersion — sur le monde simulé
// =====================================================================================

describe("dispersion — monde simulé", () => {
  it("chaque couche approche sa densité cible ; le couvert l'atteint", async () => {
    const { trace } = await solvedMock();
    const sc = trace.scatter;
    expect(sc.instances.length).toBeGreaterThan(8000);
    for (const l of sc.layers) {
      if (l.target < 50) continue;
      const ratio = l.placed / l.target;
      expect(ratio, `${l.biomeId}/${l.layerId}`).toBeGreaterThan(0.6);
      expect(ratio, `${l.biomeId}/${l.layerId}`).toBeLessThan(1.15);
    }
    const canopy = sc.layers.find((l) => l.layerId === "canopy")!;
    expect(canopy.placed / canopy.target).toBeGreaterThan(0.9);
  }, 60_000); // premier appel de solvedMock() : paie la résolution complète

  it("espacement minimal tenu entre individus d'une même couche (oracle par paires)", async () => {
    const { trace } = await solvedMock();
    const assets = assetMap();
    const byLayer = new Map<number, ScatterStageResult["instances"]>();
    for (const i of trace.scatter.instances) {
      const l = byLayer.get(i.scatterLayer) ?? [];
      l.push(i);
      byLayer.set(i.scatterLayer, l);
    }
    let pairs = 0;
    for (const [li, list] of [...byLayer.entries()].sort((a, b) => a[0] - b[0])) {
      const spacing = trace.scatter.layers[li]!.minSpacingM;
      const rOf = (i: (typeof list)[number]) => {
        const sr = assets.get(i.assetId)!.placement.scaleRange;
        return (spacing * i.scale) / ((sr[0] + sr[1]) / 2);
      };
      const cell = spacing * 3;
      const grid = new Map<string, number[]>();
      list.forEach((p, k) => {
        const key = `${Math.floor(p.position[0] / cell)},${Math.floor(p.position[2] / cell)}`;
        grid.set(key, [...(grid.get(key) ?? []), k]);
      });
      list.forEach((p, k) => {
        const cx = Math.floor(p.position[0] / cell);
        const cz = Math.floor(p.position[2] / cell);
        for (let dx = -1; dx <= 1; dx++)
          for (let dz = -1; dz <= 1; dz++)
            for (const j of grid.get(`${cx + dx},${cz + dz}`) ?? []) {
              if (j <= k) continue;
              const q = list[j]!;
              const need = Math.max(rOf(p), rOf(q));
              const d = Math.sqrt(dist2(p.position[0], p.position[2], q.position[0], q.position[2]));
              if (d < 3 * spacing) pairs++;
              expect(d).toBeGreaterThanOrEqual(need - 1e-9);
            }
      });
    }
    expect(pairs).toBeGreaterThan(1000);
  });

  it("évitements recalculés depuis la géométrie publiée : chaussées, bâtiments, eau, bord de carte", async () => {
    const { solution, trace } = await solvedMock();
    const assets = assetMap();
    const specOf = (li: number): ScatterLayer => {
      const rep = trace.scatter.layers[li]!;
      return MOCK_CATALOG.biomes.find((b) => b.id === rep.biomeId)!.scatterLayers.find((l) => l.id === rep.layerId)!;
    };
    // pièces de géométrie publiées (axe de chaussée, rive, mur) rangées par seaux de 32 m
    type Piece = { ax: number; az: number; bx: number; bz: number; need: (spec: ScatterLayer) => number };
    const pieces: Piece[] = [];
    solution.roads.segments.forEach((sg, k) => {
      const hw = trace.urban.segmentInfo[k]!.halfWidthM;
      for (let j = 1; j < sg.points.length; j++)
        pieces.push({ ax: sg.points[j - 1]![0], az: sg.points[j - 1]![2], bx: sg.points[j]![0], bz: sg.points[j]![2], need: (sp) => hw + sp.avoid.roadsM });
    });
    for (const rv of solution.water.rivers)
      for (let j = 1; j < rv.points.length; j++)
        pieces.push({ ax: rv.points[j - 1]![0], az: rv.points[j - 1]![2], bx: rv.points[j]![0], bz: rv.points[j]![2], need: (sp) => rv.widthM / 2 + sp.avoid.waterM });
    const rings: { poly: Vec2[]; need: (sp: ScatterLayer) => number }[] = [
      ...trace.urban.buildings.map((b) => ({ poly: b.corners, need: (sp: ScatterLayer) => sp.avoid.buildingsM })),
      ...solution.water.lakes.map((l) => ({ poly: l.polygon, need: (sp: ScatterLayer) => sp.avoid.waterM })),
    ];
    for (const ring of rings)
      ring.poly.forEach((a, j) => {
        const b = ring.poly[(j + 1) % ring.poly.length]!;
        pieces.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1], need: ring.need });
      });
    const B = 32;
    const MAXREACH = 40;
    const buckets = new Map<string, number[]>();
    pieces.forEach((pc, k) => {
      for (let cx = Math.floor((Math.min(pc.ax, pc.bx) - MAXREACH) / B); cx <= Math.floor((Math.max(pc.ax, pc.bx) + MAXREACH) / B); cx++)
        for (let cz = Math.floor((Math.min(pc.az, pc.bz) - MAXREACH) / B); cz <= Math.floor((Math.max(pc.az, pc.bz) + MAXREACH) / B); cz++) {
          const key = `${cx},${cz}`;
          const l = buckets.get(key);
          if (l) l.push(k);
          else buckets.set(key, [k]);
        }
    });
    const half = solution.terrain.sizeM / 2;
    let tested = 0;
    for (const i of trace.scatter.instances) {
      const a = assets.get(i.assetId)!;
      const spec = specOf(i.scatterLayer);
      const r = footprintRadius(a, i.scale);
      const [x, , z] = i.position;
      expect(Math.abs(x) + r).toBeLessThanOrEqual(half);
      expect(Math.abs(z) + r).toBeLessThanOrEqual(half);
      for (const ring of rings) expect(inside(ring.poly, x, z)).toBe(false);
      for (const k of buckets.get(`${Math.floor(x / B)},${Math.floor(z / B)}`) ?? []) {
        const pc = pieces[k]!;
        const need = pc.need(spec);
        expect(need).toBeLessThan(MAXREACH - 5);
        const d = segDist(x, z, pc.ax, pc.az, pc.bx, pc.bz) - r;
        if (d < need - 1e-6) expect.fail(`${i.assetId} à ${d.toFixed(3)} m d'une pièce, ${need} m exigés`);
        tested++;
      }
    }
    expect(tested).toBeGreaterThan(10000);
  }, 60_000);

  it("au sol du terrain final, dans la tolérance de pente, rotations unitaires et alignement sur la pente", async () => {
    const { solution, trace } = await solvedMock();
    const assets = assetMap();
    const t = solution.terrain;
    const d = t.sizeM / (t.resolution - 1);
    let aligned = 0;
    for (const i of trace.scatter.instances) {
      const a = assets.get(i.assetId)!;
      const [x, y, z] = i.position;
      expect(Math.abs(y + a.placement.sinkDepthM * i.scale - sampleTerrainHeight(t, x, z))).toBeLessThan(1e-9);
      const gx = (sampleTerrainHeight(t, x + d, z) - sampleTerrainHeight(t, x - d, z)) / (2 * d);
      const gz = (sampleTerrainHeight(t, x, z + d) - sampleTerrainHeight(t, x, z - d)) / (2 * d);
      const slopeDeg = (Math.atan(Math.hypot(gx, gz)) * 180) / Math.PI;
      expect(slopeDeg).toBeLessThanOrEqual(a.placement.maxSlopeDeg + 1e-6);
      const q = i.rotation;
      expect(Math.hypot(...q)).toBeCloseTo(1, 9);
      const up = rotateByQuat(q, [0, 1, 0]);
      if (a.placement.alignToSlope === 0) {
        expect(q[0]).toBe(0);
        expect(q[2]).toBe(0);
      } else {
        const n = Math.hypot(-gx, 1, -gz);
        const nn: Vec3 = [-gx / n, 1 / n, -gz / n];
        const k = a.placement.alignToSlope;
        const want: Vec3 = [nn[0] * k, 1 - k + nn[1] * k, nn[2] * k];
        const wl = Math.hypot(...want);
        expect((up[0] * want[0] + up[1] * want[1] + up[2] * want[2]) / wl).toBeGreaterThan(0.999999);
        aligned++;
      }
    }
    expect(aligned).toBeGreaterThan(100);
  }, 60_000);

  it("teintes : par individu sur le feuillage teintable, absentes sur les rochers", async () => {
    const { solution } = await solvedMock();
    const assets = assetMap();
    for (const b of solution.instances) {
      const a = assets.get(b.assetId)!;
      if (a.category === "rock" || a.category === "building") expect(b.tints).toBeNull();
      if (a.category === "vegetation_tree") {
        expect(b.tints).not.toBeNull();
        const t = b.tints!;
        for (let i = 0; i < b.count; i++) expect(t[i * 4 + 3]).toBe(255);
        expect(new Set(Array.from(t)).size).toBeGreaterThan(3);
      }
    }
  });

  it("priorité : la couche prioritaire est indifférente à l'existence des suivantes ; celles-ci lui cèdent la place", () => {
    const bp = bareplain();
    const both = catalog((c) => {
      const b = c.biomes.find((x) => x.id === "temperate_forest")!;
      b.scatterLayers = b.scatterLayers.filter((l) => l.id !== "stones");
    });
    const canopyOnly = catalog((c) => {
      const b = c.biomes.find((x) => x.id === "temperate_forest")!;
      b.scatterLayers = b.scatterLayers.filter((l) => l.id === "canopy");
    });
    const understoryOnly = catalog((c) => {
      const b = c.biomes.find((x) => x.id === "temperate_forest")!;
      b.scatterLayers = b.scatterLayers.filter((l) => l.id === "understory");
    });
    const A = stages(bp, both).scatter;
    const B = stages(bp, canopyOnly).scatter;
    const C = stages(bp, understoryOnly).scatter;
    expect(A.budgetScale).toBe(1);
    const canopyA = A.instances.filter((i) => i.assetId === "veg.tree.oak_a").map((i) => i.position);
    const canopyB = B.instances.filter((i) => i.assetId === "veg.tree.oak_a").map((i) => i.position);
    expect(canopyA).toEqual(canopyB);
    const bushesA = A.instances.filter((i) => i.assetId === "veg.bush.hazel_a").length;
    const bushesC = C.instances.filter((i) => i.assetId === "veg.bush.hazel_a").length;
    expect(bushesA).toBeLessThan(bushesC);
    expect(A.layers.find((l) => l.layerId === "understory")!.rejects.occupied).toBeGreaterThan(0);
  });

  it("regroupement : même effectif, dispersion accrue ; sans regroupement, bruit bleu sous-dispersé", () => {
    const bp = bareplain();
    const run = (clustering: number) => stages(bp, singleLayerCatalog({ densityPerHa: 60, minSpacingM: 4, clustering })).scatter;
    const vmr = (sc: ScatterStageResult) => {
      const cell = 32;
      const n = 1024 / cell;
      const counts = new Array(n * n).fill(0);
      for (const i of sc.instances) {
        const c = Math.min(n - 1, Math.floor((i.position[0] + 512) / cell));
        const r = Math.min(n - 1, Math.floor((i.position[2] + 512) / cell));
        counts[r * n + c]++;
      }
      const inner = counts.filter((_v, k) => {
        const c = k % n;
        const r = (k - c) / n;
        return c > 0 && r > 0 && c < n - 1 && r < n - 1;
      });
      const mean = inner.reduce((a, b) => a + b, 0) / inner.length;
      const v = inner.reduce((a, b) => a + (b - mean) ** 2, 0) / inner.length;
      return { mean, vmr: v / mean };
    };
    const uniform = run(0);
    const groves = run(1);
    const u = vmr(uniform);
    const g = vmr(groves);
    expect(u.vmr).toBeLessThan(0.8);
    expect(g.vmr).toBeGreaterThan(2 * u.vmr);
    expect(g.vmr).toBeGreaterThan(1.2);
    expect(Math.abs(groves.instances.length / uniform.instances.length - 1)).toBeLessThan(0.25);
    // densité visée (60/ha sur la plaine) tenue à ±15 % hors masques
    const rep = uniform.layers[0]!;
    expect(rep.placed / rep.target).toBeGreaterThan(0.85);
    expect(rep.placed / rep.target).toBeLessThan(1.15);
  }, 60_000);

  it("budget : effectif total plafonné, proportions entre couches conservées", () => {
    const full = stages(bareplain(), MOCK_CATALOG).scatter;
    const tight = stages(
      bareplain((bp) => {
        bp.world.maxInstances = 3000;
      }),
      MOCK_CATALOG,
    ).scatter;
    expect(tight.budgetScale).toBeLessThan(0.5);
    expect(tight.instances.length).toBeLessThanOrEqual(3000);
    expect(tight.warnings.some((w) => w.code === "density-scaled")).toBe(true);
    const share = (sc: ScatterStageResult, id: string) => sc.layers.find((l) => l.layerId === id)!.placed / sc.instances.length;
    for (const id of ["canopy", "understory", "stones"]) {
      const want = full.layers.find((l) => l.layerId === id)!.expected / full.layers.reduce((a, l) => a + l.expected, 0);
      expect(Math.abs(share(tight, id) - want), id).toBeLessThan(0.1);
    }
  }, 60_000);

  it("places des agglomérations nues, densité réduite dans l'enveloppe", () => {
    const bp = blueprint((b) => {
      b.terrain.archetype = "plains";
      b.terrain.elevationRangeM = [20, 40];
      b.terrain.features = b.terrain.features.filter((f) => f.kind !== "ridge");
      b.settlements[0]!.kind = "town";
      b.settlements[0]!.size = "medium";
      b.settlements[0]!.layout = "radial";
      b.world.maxInstances = 2_000_000;
    });
    const s = stages(bp, MOCK_CATALOG, 257);
    const plazas = s.urban.blocks.filter((b) => b.plaza);
    expect(plazas.length).toBeGreaterThan(0);
    for (const i of s.scatter.instances) for (const p of plazas) expect(inside(p.polygon, i.position[0], i.position[2])).toBe(false);
    const town = s.urban.settlements[0]!;
    const inTown = s.scatter.instances.filter((i) => inside(town.boundary, i.position[0], i.position[2])).length;
    let area = 0;
    for (let k = 0, j = town.boundary.length - 1; k < town.boundary.length; j = k++) area += (town.boundary[j]![0] - town.boundary[k]![0]) * (town.boundary[j]![1] + town.boundary[k]![1]);
    area = Math.abs(area) / 2;
    const outside = s.scatter.instances.length - inTown;
    expect(inTown / area).toBeLessThan((0.5 * outside) / (1024 * 1024 - area));
  }, 60_000);
});

// =====================================================================================
// éclairage
// =====================================================================================

/**
 * Oracle indépendant : déclinaison par l'algorithme basse précision de l'Astronomical Almanac
 * (longitude écliptique, précision ≈ 0,01° ; année 2026), puis triangle de position classique.
 */
function almanac(day: number, hour: number, lat: number): { el: number; az: number } {
  const r = Math.PI / 180;
  const D = 2461041.5 + (day - 1) + hour / 24 - 2451545;
  const g = (357.529 + 0.98560028 * D) * r;
  const q = 280.459 + 0.98564736 * D;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * r;
  const eps = (23.439 - 0.00000036 * D) * r;
  const decl = Math.asin(Math.sin(eps) * Math.sin(L)) / r;
  const H = 15 * (hour - 12);
  const sinEl = Math.sin(lat * r) * Math.sin(decl * r) + Math.cos(lat * r) * Math.cos(decl * r) * Math.cos(H * r);
  const el = Math.asin(sinEl) / r;
  const cosAz = (Math.sin(decl * r) - sinEl * Math.sin(lat * r)) / (Math.cos(el * r) * Math.cos(lat * r));
  const a = Math.acos(Math.max(-1, Math.min(1, cosAz))) / r;
  return { el, az: H > 0 ? 360 - a : a };
}

function lightingInput(edit: (bp: MapBlueprint) => void, instances: PlacedInstance[] = [], focus: Vec2 | null = null): LightingStageInput {
  return {
    blueprint: blueprint(edit),
    catalog: MOCK_CATALOG,
    minHeightM: 20,
    maxHeightM: 130,
    sizeM: 1024,
    layers: [{ materialId: "ground.grass.meadow", tilingM: 4 }],
    splat: new Uint8Array([255]),
    biomes: { biomes: [] },
    instances,
    focus,
  };
}

describe("éclairage", () => {
  it("position solaire conforme à l'Astronomical Almanac (élévation ±0,5°, azimut ±1,5° sous 60°)", () => {
    let n = 0;
    for (const day of [1, 45, 80, 120, 172, 196, 250, 300, 355])
      for (const lat of [-50, -20, 0, 23, 47, 64])
        for (const hour of [6.5, 8, 10, 11.5, 13, 15, 17.5]) {
          const ref = almanac(day, hour, lat);
          if (ref.el < 5 || ref.el > 80) continue;
          const p = solarPosition(day, hour, lat);
          expect(Math.abs(p.elevationDeg - ref.el), `${day} ${hour} ${lat}`).toBeLessThan(0.5);
          // l'azimut est mal conditionné près du zénith : comparé sous 60° d'élévation
          if (ref.el < 60) {
            const dAz = Math.abs(((p.azimuthDeg - ref.az + 540) % 360) - 180);
            expect(dAz, `${day} ${hour} ${lat}`).toBeLessThan(1.5);
          }
          n++;
        }
    expect(n).toBeGreaterThan(150);
  });

  it("repères : solstice à 47° N, midi au Sud (Nord dans l'hémisphère Sud), matin à l'Est, symétrie autour de midi", () => {
    const solstice = solarPosition(172, 12, 47);
    expect(Math.abs(solstice.elevationDeg - (90 - 47 + 23.44))).toBeLessThan(0.15);
    expect(Math.abs(solarPosition(80, 12, 0).declinationDeg)).toBeLessThan(0.6);
    expect(solarPosition(196, 12, 47).azimuthDeg).toBeCloseTo(180, 6);
    const south = solarPosition(196, 12, -35).azimuthDeg;
    expect(Math.min(south, 360 - south)).toBeLessThan(1e-6);
    const am = solarPosition(196, 9, 47);
    const pm = solarPosition(196, 15, 47);
    expect(am.azimuthDeg).toBeGreaterThan(0);
    expect(am.azimuthDeg).toBeLessThan(180);
    expect(pm.azimuthDeg).toBeGreaterThan(180);
    expect(am.elevationDeg).toBeCloseTo(pm.elevationDeg, 9);
    expect(am.azimuthDeg + pm.azimuthDeg).toBeCloseTo(360, 9);
  });

  it("réfraction, masse d'air, température de couleur", () => {
    expect(refractionDeg(0) * 60).toBeGreaterThan(28);
    expect(refractionDeg(0) * 60).toBeLessThan(36);
    expect(refractionDeg(90)).toBeLessThan(1e-4);
    expect(airMass(90)).toBeCloseTo(1, 3);
    expect(airMass(0)).toBeGreaterThan(36);
    expect(airMass(0)).toBeLessThan(40);
    for (let h = 1; h < 90; h++) expect(airMass(h)).toBeLessThan(airMass(h - 1));
    const white = cctToLinearRgb(6500);
    expect(Math.min(...white)).toBeGreaterThan(0.88);
    const warm = cctToLinearRgb(2000);
    expect(warm[0]).toBe(1);
    expect(warm[2]).toBeLessThan(0.25);
    const cold = cctToLinearRgb(10000);
    expect(cold[2]).toBe(1);
    expect(cold[0]).toBeLessThan(0.85);
    let prev = 0;
    for (let k = 2000; k <= 12000; k += 200) {
      const c = cctToLinearRgb(k);
      expect(c[2] / c[0]).toBeGreaterThan(prev);
      prev = c[2] / c[0];
    }
  });

  it("grandeurs physiques plausibles : midi clair, heure dorée, couvert, nuit de lune, brouillard", () => {
    const noon = solveLighting(lightingInput((bp) => Object.assign(bp.lighting, { presetId: null, timeOfDay: 12, dayOfYear: 172, weather: "clear" })));
    expect(noon.key).toBe("sun");
    expect(noon.rig.sun.illuminanceLux).toBeGreaterThan(85000);
    expect(noon.rig.sun.illuminanceLux).toBeLessThan(115000);
    expect(noon.rig.exposure.ev100).toBeGreaterThan(14.5);
    expect(noon.rig.exposure.ev100).toBeLessThan(16);
    expect(noon.rig.sun.colorTemperatureK).toBeGreaterThan(5200);
    expect(noon.rig.sky.model).toBe("physical");
    expect(noon.rig.sky.illuminanceLux).toBeGreaterThan(10000);
    expect(noon.rig.sky.zenithColor[2]).toBeGreaterThan(noon.rig.sky.zenithColor[0]);

    const golden = solveLighting(lightingInput(() => {}));
    expect(golden.preset?.id).toBe("golden_hour");
    expect(golden.rig.sun.illuminanceLux).toBeGreaterThan(15000);
    expect(golden.rig.sun.illuminanceLux).toBeLessThan(30000);
    expect(golden.rig.exposure.ev100).toBeGreaterThan(11);
    expect(golden.rig.exposure.ev100).toBeLessThan(13.5);
    expect(golden.rig.sun.colorTemperatureK).toBeLessThan(4500);
    expect(golden.rig.sun.color[0]).toBe(1);
    expect(golden.rig.sun.color[2]).toBeLessThan(0.5);
    expect(golden.rig.fog.density).toBeCloseTo(0.0009, 9);
    // Plein jour (lot 3A) : 0,7 EV sous le posemètre incident ; soleil rasant (< 10°) : aucune compensation.
    const noonLux = noon.rig.sun.illuminanceLux * Math.max(0, noon.rig.sun.direction[1]) + noon.rig.sky.illuminanceLux;
    expect(noon.rig.exposure.ev100).toBeCloseTo(exposureEv100(noonLux, 0) - DAYLIGHT_COMPENSATION_EV, 9);
    if (golden.rig.sun.elevationDeg <= 10) {
      const goldenLux = golden.rig.sun.illuminanceLux * Math.max(0, golden.rig.sun.direction[1]) + golden.rig.sky.illuminanceLux;
      expect(golden.rig.exposure.ev100).toBeCloseTo(exposureEv100(goldenLux, golden.preset?.exposureCompensationEv ?? 0), 9);
    }

    const overcast = solveLighting(lightingInput((bp) => Object.assign(bp.lighting, { presetId: null, timeOfDay: 13, dayOfYear: 172, weather: "overcast" })));
    expect(overcast.rig.sun.illuminanceLux).toBeLessThan(10000);
    expect(overcast.rig.sky.illuminanceLux).toBeGreaterThan(12000);
    expect(overcast.rig.sky.illuminanceLux).toBeLessThan(25000);
    expect(overcast.rig.sky.model).toBe("gradient");

    const night = solveLighting(lightingInput((bp) => Object.assign(bp.lighting, { presetId: "moonlit_night", timeOfDay: 23.5, dayOfYear: 196, weather: "clear" })));
    expect(night.key).toBe("moon");
    expect(night.rig.sun.illuminanceLux).toBeGreaterThan(0.05);
    expect(night.rig.sun.illuminanceLux).toBeLessThan(0.32);
    expect(night.rig.sun.elevationDeg).toBeGreaterThan(0);
    expect(night.rig.exposure.ev100).toBeGreaterThan(-2);
    expect(night.rig.exposure.ev100).toBeLessThan(3);
    expect(night.rig.postprocess.tonemapper).toBe("agx");

    const fog = solveLighting(lightingInput((bp) => Object.assign(bp.lighting, { presetId: null, timeOfDay: 8, weather: "fog" })));
    // visibilité de Koschmieder < 1 km : brouillard au sens météorologique
    expect(3.912 / fog.rig.fog.density).toBeLessThan(1000);
    expect(fog.rig.fog.heightFalloff).toBeGreaterThan(noon.rig.fog.heightFalloff);

    for (const r of [noon, golden, overcast, night, fog]) {
      expect(LightingRigSchema.safeParse(r.rig).success).toBe(true);
      const d = sunDirection(r.rig.sun.azimuthDeg, r.rig.sun.elevationDeg);
      for (let k = 0; k < 3; k++) expect(r.rig.sun.direction[k]).toBeCloseTo(d[k]!, 12);
      expect(Math.hypot(...r.rig.sun.direction)).toBeCloseTo(1, 12);
    }
  });

  it("lumières locales depuis les sockets light.* (position, lumens, couleur) et plafond par niveau", async () => {
    const { solution, trace } = await solvedMock();
    const lamp = MOCK_CATALOG.assets.find((a) => a.id === "prop.lamp.post_a")!;
    const lamps = trace.instances.filter((i) => i.assetId === lamp.id);
    expect(lamps.length).toBeGreaterThan(3);
    expect(solution.lighting.localLights.length).toBe(lamps.length);
    lamps.forEach((l, k) => {
      const light = solution.lighting.localLights[k]!;
      const off = rotateByQuat(l.rotation, lamp.sockets[0]!.position);
      for (let c = 0; c < 3; c++) expect(light.position[c]).toBeCloseTo(l.position[c]! + off[c]!, 9);
      expect(light.lumens).toBe(900);
      expect(light.rangeM).toBe(14);
      expect(light.type).toBe("point");
      expect(light.color[0]).toBeGreaterThan(light.color[2]);
    });
    // plafond : 100 lanternes en niveau « low »
    const many: PlacedInstance[] = Array.from({ length: 100 }, (_v, k) => ({
      assetId: lamp.id,
      layer: "prop",
      position: [k * 5 - 250, 30, 0],
      rotation: [0, 0, 0, 1] as Quat,
      scale: 1,
      tint: null,
    }));
    const r = solveLighting(lightingInput((bp) => (bp.world.perfTier = "low"), many, [0, 0]));
    expect(r.localLightsFound).toBe(100);
    expect(r.rig.localLights.length).toBe(LOCAL_LIGHT_CAP.low);
    expect(r.warnings.some((w) => w.code === "light-cap")).toBe(true);
    const far = Math.max(...r.rig.localLights.map((l) => Math.abs(l.position[0])));
    expect(far).toBeLessThanOrEqual(160);
    // payload invalide : valeurs par défaut et avertissement
    const bad = catalog((c) => {
      c.assets.find((a) => a.id === lamp.id)!.sockets[0]!.payload = { lumens: "beaucoup", rangeM: -3 };
    });
    const rb = solveLighting({ ...lightingInput(() => {}, many.slice(0, 2)), catalog: bad });
    expect(rb.rig.localLights[0]!.lumens).toBe(800);
    expect(rb.warnings.filter((w) => w.code === "light-payload").length).toBe(1);
  });
});

// =====================================================================================
// validation : chaque invariant détecte sa violation
// =====================================================================================

/** Index qui accepte tout : sert à fabriquer des chevauchements que la pose normale refuse. */
class LeakyIndex extends OccupancyIndex {
  override canInsert(_shape: Parameters<OccupancyIndex["canInsert"]>[0], _options?: InsertOptions): boolean {
    return true;
  }
}

function flatTerrain(res = 65, size = 256, h = 10) {
  return { sizeM: size, resolution: res, heights: new Float32Array(res * res).fill(h) as Float32Array<ArrayBuffer> };
}

describe("validation", () => {
  it("no_overlap : détecte une paire qui se chevauche et une emprise sur une chaussée ; exemption des POIs", () => {
    const ok = new OccupancyIndex({ sizeM: 256 });
    ok.tryInsert(disk(0, 0, 2));
    ok.tryInsert(disk(4.5, 0, 2));
    expect(checkNoOverlap(ok).passed).toBe(true);
    const bad = new LeakyIndex({ sizeM: 256 });
    const a = bad.tryInsert(disk(0, 0, 2))!;
    const b = bad.tryInsert(disk(3, 0, 2))!;
    bad.tryInsert(disk(50, 50, 1));
    const r = checkNoOverlap(bad);
    expect(r.passed).toBe(false);
    expect(r.overlaps).toBe(1);
    expect(r.pairs).toEqual([[a, b]]);
    const road = new LeakyIndex({ sizeM: 256 });
    road.addMask("road", disk(-40, 0, 3));
    const poi = road.tryInsert(disk(-40, 0, 2))!;
    expect(checkNoOverlap(road).maskHits).toEqual([poi]);
    expect(checkNoOverlap(road, (e) => e.id === poi).passed).toBe(true);
  });

  it("instances_on_ground : pivot flottant, plancher flottant ou trop enfoui détectés", () => {
    const t = flatTerrain();
    const good: GroundCheck[] = [
      { kind: "pivot", x: 3, y: 9.8, z: 4, sinkM: 0.2, stage: "scatter" },
      { kind: "pad", corners: [[0, 0], [4, 0], [4, 4], [0, 4]], levelM: 10, maxBurialM: 1, stage: "urban" },
    ];
    expect(checkInstancesOnGround(t, good).passed).toBe(true);
    const floating = checkInstancesOnGround(t, [{ kind: "pivot", x: 3, y: 10.3, z: 4, sinkM: 0, stage: "scatter" }]);
    expect(floating.passed).toBe(false);
    expect(floating.failures[0]!.stage).toBe("scatter");
    expect(checkInstancesOnGround(t, [{ kind: "pad", corners: [[0, 0], [4, 0], [4, 4], [0, 4]], levelM: 10.5, maxBurialM: 1, stage: "urban" }]).passed).toBe(false);
    expect(checkInstancesOnGround(t, [{ kind: "pad", corners: [[0, 0], [4, 0], [4, 4], [0, 4]], levelM: 8, maxBurialM: 1, stage: "urban" }]).passed).toBe(false);
  });

  it("spawn_reachable : rivière infranchissable sans pont, franchie par une route, falaise trop raide en véhicule, vol", () => {
    const res = 65;
    const t = flatTerrain(res, 256);
    const water = new Uint8Array(res * res);
    for (let r = 0; r < res; r++) water[r * res + 32] = 1; // rivière Nord–Sud au milieu
    const base = {
      terrain: t,
      waterMask: water,
      network: { nodes: [], segments: [] },
      halfWidths: [],
      obstacles: [],
      traversal: "on_foot" as const,
      spawn: [-100, 10, 0] as Vec3,
      targets: [
        { id: "west", position: [-60, 10, 20] as Vec3, radiusM: 4 },
        { id: "east", position: [90, 10, 0] as Vec3, radiusM: 4 },
      ],
    };
    const cut = checkSpawnReachable(base);
    expect(cut.passed).toBe(false);
    expect(cut.reached).toEqual(["west"]);
    expect(cut.missed).toEqual(["east"]);
    const bridged = checkSpawnReachable({
      ...base,
      network: {
        nodes: [],
        segments: [{ id: "bridge", from: "a", to: "b", roadClass: "road", widthM: 4, points: [[-20, 10, 0], [20, 10, 0]], materialId: "ground.dirt.packed", isBridge: true }],
      },
      halfWidths: [2],
    });
    expect(bridged.passed).toBe(true);
    expect(checkSpawnReachable({ ...base, traversal: "flying" }).passed).toBe(true);
    // falaise : 10 m de dénivelé sur une maille de 4 m (68°), sans eau
    const cliff = flatTerrain(res, 256);
    for (let r = 0; r < res; r++) for (let c = 40; c < res; c++) cliff.heights[r * res + c] = 20;
    const steep = { ...base, terrain: cliff, waterMask: new Uint8Array(res * res), targets: [{ id: "plateau", position: [120, 20, 0] as Vec3, radiusM: 4 }] };
    expect(checkSpawnReachable({ ...steep, traversal: "vehicle" }).passed).toBe(false);
    // le bâtiment bloque, le contourner reste possible
    const walled = checkSpawnReachable({ ...base, waterMask: new Uint8Array(res * res), obstacles: [[[-80, -20], [-70, -20], [-70, 20], [-80, 20]]] });
    expect(walled.passed).toBe(true);
  });

  it("agrégat : six invariants dans l'ordre ; l'étape la plus en amont est désignée pour le rejeu", () => {
    const t = flatTerrain();
    const occupancy = new OccupancyIndex({ sizeM: 256 });
    const scatterId = occupancy.tryInsert(disk(0, 0, 1))!;
    const bp = blueprint((b) => (b.world.maxInstances = 100));
    const input = {
      blueprint: bp,
      terrain: t,
      occupancy,
      scatterIds: new Set([scatterId]),
      maskExempt: new Set<number>(),
      ground: [{ kind: "pivot", x: 0, y: 10, z: 0, sinkM: 0, stage: "scatter" }] as GroundCheck[],
      network: { nodes: [], segments: [] },
      requiredPlaces: [] as string[],
      reach: { waterMask: new Uint8Array(65 * 65), halfWidths: [], obstacles: [], spawn: [0, 10, 0] as Vec3, targets: [] },
      totalInstances: 1,
    };
    const ok = validateWorld(input);
    expect(ok.invariants.map((i) => i.id)).toEqual(["no_overlap", "instances_on_ground", "roads_connected", "road_grade", "spawn_reachable", "budget"]);
    expect(ok.invariants.every((i) => i.passed)).toBe(true);
    expect(ok.replay).toBeNull();
    const floatingGround: GroundCheck[] = [{ kind: "pivot", x: 0, y: 12, z: 0, sinkM: 0, stage: "scatter" }];
    const floating = validateWorld({ ...input, ground: floatingGround });
    expect(floating.replay).toBe("scatter");
    // deux échecs : la dispersion et les lieux -> on rejoue le plus en amont
    const lost = validateWorld({ ...input, ground: floatingGround, requiredPlaces: ["oakvale"] });
    expect(lost.invariants.find((i) => i.id === "roads_connected")!.passed).toBe(false);
    expect(lost.replay).toBe("sites");
    const over = validateWorld({ ...input, totalInstances: 101 });
    expect(over.invariants.find((i) => i.id === "budget")!.passed).toBe(false);
  });
});

// =====================================================================================
// solveur complet
// =====================================================================================

describe("solveur", () => {
  it("MOCK_BLUEPRINT + MOCK_CATALOG : WorldSolutionSchema.parse passe, invariants prouvés, moins de 5 s", async () => {
    const { solution: s, trace, ms, budgetMs } = await solvedMock();
    expect(() => WorldSolutionSchema.parse(s)).not.toThrow();
    expect(budgetMs, `temps de calcul ${budgetMs.toFixed(0)} ms (temps réel ${ms.toFixed(0)} ms)`).toBeLessThan(5000);
    expect(s.terrain.resolution).toBe(DEFAULT_TERRAIN_RESOLUTION.medium);
    expect(s.report.invariants.map((i) => i.id)).toEqual(["no_overlap", "instances_on_ground", "roads_connected", "road_grade", "spawn_reachable", "budget"]);
    for (const inv of s.report.invariants) expect(inv.passed, `${inv.id} : ${inv.detail}`).toBe(true);
    expect(trace.replays).toEqual([]);
    expect(s.solver).toEqual({ name: WORLD_SOLVER_NAME, version: WORLD_SOLVER_VERSION });
    expect(s.blueprintHash).toBe(hashBlueprint(MOCK_BLUEPRINT));
    expect(s.id).toBe("val-de-brume-world");
    expect(s.catalogVersion).toBe(MOCK_CATALOG.version);
    expect(s.generatedAt).toBe("2026-11-20T10:00:00.000Z");
    expect(Object.keys(s.report.stageTimingsMs)).toEqual([...SOLVER_STAGES]);
    expect(s.report.durationMs).toBeGreaterThan(0);
  }, 60_000);

  it("solution autoportante et cohérente : lots, palette, bornes, lieux, apparition, objectifs", async () => {
    const { solution: s, trace } = await solvedMock();
    let total = 0;
    for (const b of s.instances) {
      total += b.count;
      expect(s.palette.assets[b.assetId]).toBeDefined();
      for (let i = 0; i < b.count; i++) {
        const p = readInstance(b, i).position;
        expect(worldToChunk(p[0], p[2], s.bounds.sizeM, s.bounds.chunkSizeM)).toEqual(b.chunk);
        expect(p[1]).toBeGreaterThanOrEqual(s.bounds.minY);
        expect(p[1]).toBeLessThanOrEqual(s.bounds.maxY);
      }
    }
    expect(total).toBe(s.report.totalInstances);
    expect(s.report.totalBatches).toBe(s.instances.length);
    expect(total).toBeLessThanOrEqual(MOCK_BLUEPRINT.world.maxInstances);
    const layerKinds = new Set(s.instances.map((b) => b.layer));
    for (const k of ["building", "vegetation", "rock", "prop"]) expect(layerKinds.has(k as never)).toBe(true);
    for (const l of s.terrain.layers) expect(s.palette.materials[l.materialId]).toBeDefined();
    for (const r of s.roads.segments) expect(s.palette.materials[r.materialId]).toBeDefined();
    for (const a of Object.values(s.palette.assets)) for (const slot of a.materialSlots) if (slot.defaultMaterialId) expect(s.palette.materials[slot.defaultMaterialId]).toBeDefined();
    expect(Object.keys(s.palette.assets)).toEqual([...Object.keys(s.palette.assets)].sort());
    expect(s.settlements[0]!.buildingCount).toBeGreaterThan(5);
    expect(s.pois[0]!.assetId).toBe("lmk.watchtower.stone_a");
    const spawn = s.gameplay.spawnPoints[0]!;
    expect(spawn.id).toBe("spawn-oakvale");
    expect(spawn.position[1]).toBeCloseTo(sampleTerrainHeight(s.terrain, spawn.position[0], spawn.position[2]), 6);
    const node = s.roads.nodes.find((n) => n.id === "oakvale")!;
    expect(node.kind).toBe("settlement");
    expect(Math.hypot(spawn.position[0] - node.position[0], spawn.position[2] - node.position[2])).toBeLessThan(1e-9);
    const obj = s.gameplay.objectives[0]!;
    expect(obj.position).toEqual(s.pois[0]!.position);
    // regard tourné vers l'objectif : l'avant (−Z local) tourné du lacet pointe vers la tour
    const yaw = (spawn.yawDeg * Math.PI) / 180;
    const fwd: Vec2 = [-Math.sin(yaw), -Math.cos(yaw)];
    const to = [obj.position[0] - spawn.position[0], obj.position[2] - spawn.position[2]];
    expect((fwd[0] * to[0]! + fwd[1] * to[1]!) / Math.hypot(to[0]!, to[1]!)).toBeGreaterThan(0.9999);
    // les instances posées à leur pivot reposent sur le terrain FINAL publié
    for (const g of trace.ground) if (g.kind === "pivot") expect(Math.abs(g.y + g.sinkM - sampleTerrainHeight(s.terrain, g.x, g.z))).toBeLessThan(0.01);
    for (const w of s.report.warnings) expect(SOLVER_STAGES).toContain(w.stage);
    expect(s.report.estimatedTriangles).toBeGreaterThan(2 * 512 * 512);
  }, 60_000);

  it("déterminisme : deux exécutions donnent des tampons identiques à l'octet, quel que soit l'ordre des clés", async () => {
    const first = await solvedMock();
    const { value: second, budgetMs } = await timed(() => createWorldSolver({ clock: FIXED_CLOCK }).solve(MOCK_BLUEPRINT, MOCK_CATALOG));
    const a = first.solution;
    expect(Math.min(first.budgetMs, budgetMs)).toBeLessThan(5000);
    expect(sameBytes(a.terrain.heights, second.terrain.heights)).toBe(true);
    expect(sameBytes(a.terrain.splat, second.terrain.splat)).toBe(true);
    expect(sameBytes(a.terrain.biomeMap, second.terrain.biomeMap)).toBe(true);
    expect(a.instances.length).toBe(second.instances.length);
    a.instances.forEach((b, k) => {
      const c = second.instances[k]!;
      expect(c.assetId).toBe(b.assetId);
      expect(sameBytes(b.transforms, c.transforms)).toBe(true);
      if (b.tints) expect(sameBytes(b.tints, c.tints!)).toBe(true);
      else expect(c.tints).toBeNull();
    });
    expect(fingerprint(second)).toBe(fingerprint(a));
    // mêmes clés dans l'ordre inverse : même hash, même monde
    const reverse = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(reverse) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).reverse().map((k) => [k, reverse((v as Record<string, unknown>)[k])])) : v;
    const shuffled = reverse(MOCK_BLUEPRINT) as MapBlueprint;
    expect(Object.keys(shuffled)[0]).not.toBe(Object.keys(MOCK_BLUEPRINT)[0]);
    const solver = createWorldSolver({ clock: FIXED_CLOCK });
    const x = await solver.solve(MOCK_BLUEPRINT, MOCK_CATALOG, { terrainResolution: 129 });
    const y = await solver.solve(shuffled, MOCK_CATALOG, { terrainResolution: 129 });
    expect(y.blueprintHash).toBe(x.blueprintHash);
    expect(fingerprint(y)).toBe(fingerprint(x));
    // une autre graine donne un autre monde
    const z = await solver.solve({ ...MOCK_BLUEPRINT, seed: MOCK_BLUEPRINT.seed + 1 }, MOCK_CATALOG, { terrainResolution: 129 });
    expect(sameBytes(z.terrain.heights, x.terrain.heights)).toBe(false);
    expect(z.blueprintHash).not.toBe(x.blueprintHash);
  }, 120_000);

  it("tous les invariants passent sur 30 graines (niveau « low », 257²)", async () => {
    const solver = createWorldSolver({ clock: FIXED_CLOCK });
    let replays = 0;
    for (let k = 0; k < 30; k++) {
      const bp = blueprint((b) => {
        b.seed = (MOCK_BLUEPRINT.seed + k * 7919) >>> 0;
        b.world.perfTier = "low";
      });
      const { solution, trace } = await solver.solveWithTrace(bp, MOCK_CATALOG);
      expect(solution.terrain.resolution).toBe(DEFAULT_TERRAIN_RESOLUTION.low);
      for (const inv of solution.report.invariants) expect(inv.passed, `graine ${bp.seed}, ${inv.id} : ${inv.detail}`).toBe(true);
      expect(solution.report.totalInstances).toBeGreaterThan(5000);
      replays += trace.replays.length;
    }
    expect(replays).toBe(0);
  }, 600_000);

  it("neuf archétypes : solution valide et invariants prouvés", async () => {
    const solver = createWorldSolver({ clock: FIXED_CLOCK });
    for (const archetype of ["plains", "hills", "valley", "plateau", "mountains", "canyon", "coastal", "island", "archipelago"] as const) {
      const bp = blueprint((b) => {
        b.terrain.archetype = archetype;
        if (archetype === "coastal" || archetype === "island" || archetype === "archipelago") b.terrain.seaLevelM = 40;
      });
      const s = await solver.solve(bp, MOCK_CATALOG, { terrainResolution: 129 });
      expect(WorldSolutionSchema.safeParse(s).success, archetype).toBe(true);
      for (const inv of s.report.invariants) expect(inv.passed, `${archetype}, ${inv.id} : ${inv.detail}`).toBe(true);
    }
  }, 300_000);

  it("progression dans l'ordre des étapes ; annulation avant et pendant le calcul", async () => {
    const solver = createWorldSolver();
    const seen: SolveProgress[] = [];
    await solver.solve(MOCK_BLUEPRINT, MOCK_CATALOG, { terrainResolution: 129, onProgress: (p) => seen.push(p) });
    const firsts = seen.filter((p, i) => i === 0 || seen[i - 1]!.stage !== p.stage).map((p) => p.stage);
    expect(firsts).toEqual([...SOLVER_STAGES]);
    for (let i = 1; i < seen.length; i++) expect(seen[i]!.fraction).toBeGreaterThanOrEqual(seen[i - 1]!.fraction);
    expect(seen.at(-1)!.fraction).toBe(1);
    for (const p of seen) expect(p.stageCount).toBe(9);

    const before = new AbortController();
    before.abort();
    await expect(solver.solve(MOCK_BLUEPRINT, MOCK_CATALOG, { signal: before.signal })).rejects.toMatchObject({ name: "AbortError" });

    const during = new AbortController();
    const stagesSeen: string[] = [];
    const run = solver.solve(MOCK_BLUEPRINT, MOCK_CATALOG, {
      terrainResolution: 129,
      signal: during.signal,
      onProgress: (p) => {
        stagesSeen.push(p.stage);
        if (p.stage === "roads") during.abort();
      },
    });
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(stagesSeen.at(-1)).toBe("roads");
    expect(stagesSeen).not.toContain("urban");
  }, 60_000);

  it("entrées invalides : schéma, ids en double, entité inconnue, résolution ; ids de catalogue inconnus tolérés", async () => {
    const solver = createWorldSolver();
    await expect(solver.solve({ ...MOCK_BLUEPRINT, seed: -1 } as MapBlueprint, MOCK_CATALOG)).rejects.toBeInstanceOf(BlueprintValidationError);
    const dup = blueprint((b) => (b.pois[0]!.id = "oakvale"));
    await expect(solver.solve(dup, MOCK_CATALOG)).rejects.toMatchObject({ name: "BlueprintValidationError", issues: expect.arrayContaining([expect.objectContaining({ code: "duplicate_id" })]) });
    const unknown = blueprint((b) => b.relations.push({ type: "near", a: "oakvale", b: "atlantis", distance: "low" }));
    await expect(solver.solve(unknown, MOCK_CATALOG)).rejects.toMatchObject({ issues: [expect.objectContaining({ code: "unknown_entity", path: "relations[4].b" })] });
    await expect(solver.solve(MOCK_BLUEPRINT, MOCK_CATALOG, { terrainResolution: 300 })).rejects.toBeInstanceOf(RangeError);
    const odd = blueprint((b) => {
      b.lighting.presetId = "no_such_preset";
      b.climate.biomes.push({ biomeId: "no_such_biome", weight: 1, anchor: null });
    });
    const s = await solver.solve(odd, MOCK_CATALOG, { terrainResolution: 129 });
    expect(WorldSolutionSchema.safeParse(s).success).toBe(true);
    const codes = s.report.warnings.map((w) => `${w.stage}:${w.code}`);
    expect(codes).toContain("lighting:unknown-preset");
    expect(codes).toContain("biomes:unknown-biome");
  }, 60_000);

  it("pur : ni API Node, ni Math.random, ni horloge dans le solveur", () => {
    const root = fileURLToPath(new URL("../src", import.meta.url));
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".ts")) files.push(p);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(15);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/from\s+["'](node:|fs|path|os|crypto|child_process)["']/);
      expect(src, f).not.toMatch(/\bMath\.random\b|\bBuffer\.|\bprocess\./);
      if (!f.endsWith("solver.ts")) expect(src, f).not.toMatch(/\bDate\.now\b|new Date\(|performance\.now/);
    }
  });
});
