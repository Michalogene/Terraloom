/**
 * Lot 3B — couvert de sol 3D et litière de canopée (étape `cover`, comptée dans « scatter »).
 * Oracles indépendants du code testé : ombre recalculée depuis les arbres publiés, chaussées et
 * eau relues dans la solution, poids des couches de sol relus dans le splat.
 */
import { describe, expect, it } from "vitest";
import {
  COVER_CHANNELS,
  WorldSolutionSchema,
  readInstance,
  type AssetManifest,
  type BiomeRule,
  type CatalogSnapshot,
  type CoverLayer,
  type WorldSolution,
} from "@terraloom/contracts";
import { MOCK_BLUEPRINT, MOCK_CATALOG } from "@terraloom/contracts/mocks";
import { quatFromYawDeg } from "@terraloom/contracts";
import { canopyShade, createWorldSolver, debrisFootprint, DEBRIS_CLEARANCE_M, type PlacedInstance } from "../src/index";

/** 512 m à 257 sommets : texels de 2 m, à l'échelle d'un houppier (le monde simulé de 1 km à 129 sommets les dilue). */
const RES = 257;
const SIZE_M = 512;

/** Catalogue simulé + couvert : deux assets de sol, quatre canaux, litière en rôle `canopy`. */
function coverCatalog(mutate?: (forest: BiomeRule) => void): CatalogSnapshot {
  const catalog = structuredClone(MOCK_CATALOG);
  const tree = catalog.assets.find((a) => a.category === "vegetation_tree") as AssetManifest;
  const groundAsset = (id: string): AssetManifest => ({
    ...structuredClone(tree),
    id,
    category: "vegetation_ground",
    tags: ["groundcover"],
    bounds: { min: [-0.3, 0, -0.3], max: [0.3, 0.4, 0.3] },
    lods: [],
    imposter: null,
    proxy: [{ primitive: "sphere", size: [0.6, 0.4, 0.6], offset: [0, 0.2, 0], color: [0.2, 0.3, 0.1] }],
    castShadows: false,
  });
  catalog.assets.push(groundAsset("test.cover.grass"), groundAsset("test.cover.fern"));
  const forest = catalog.biomes.find((b) => b.id === "temperate_forest") as BiomeRule;
  forest.terrainLayers = forest.terrainLayers.map((r) => (r.materialId === "ground.forest.litter" ? { ...r, role: "canopy", weight: 1 } : r));
  const layer = (channel: CoverLayer["channel"], assetIds: string[], densityPerM2: number, groundRoles: CoverLayer["groundRoles"], canopy: [number, number]): CoverLayer => ({
    channel,
    assetIds,
    densityPerM2,
    groundRoles,
    slopeDeg: [0, 35],
    moisture: null,
    canopy,
    avoid: { roadsM: 0.5, waterM: 0.6 },
  });
  forest.coverLayers = [
    layer("grass", ["test.cover.grass"], 6, ["base"], [0, 0.45]),
    layer("fern", ["test.cover.fern"], 1, ["base", "canopy"], [0.3, 1]),
    layer("debris", ["test.cover.fern"], 0.4, ["canopy"], [0.4, 1]),
    layer("moss", ["test.cover.grass"], 1.2, ["canopy", "slope"], [0.35, 1]),
  ];
  mutate?.(forest);
  return catalog;
}

const solve = (catalog: CatalogSnapshot, seed = MOCK_BLUEPRINT.seed) =>
  createWorldSolver().solve({ ...MOCK_BLUEPRINT, seed, world: { ...MOCK_BLUEPRINT.world, sizeM: SIZE_M } }, catalog, { terrainResolution: RES });

/** Arbres et buissons publiés, relus dans les lots. */
function placedVegetation(w: WorldSolution): PlacedInstance[] {
  const out: PlacedInstance[] = [];
  for (const b of w.instances) {
    const a = w.palette.assets[b.assetId];
    if (!a || (a.category !== "vegetation_tree" && a.category !== "vegetation_bush")) continue;
    for (let i = 0; i < b.count; i++) {
      const t = readInstance(b, i);
      out.push({ assetId: b.assetId, layer: b.layer, position: t.position, rotation: t.rotation, scale: t.scale[0], tint: null });
    }
  }
  return out;
}

const mean = (xs: number[]) => (xs.length === 0 ? 0 : xs.reduce((s, x) => s + x, 0) / xs.length);

describe("couvert de sol 3D (lot 3B)", () => {
  it("ombre de canopée : 1 sous le houppier, 0 au loin, décroissante ; un buisson ombre moins", () => {
    const tree = MOCK_CATALOG.assets.find((a) => a.category === "vegetation_tree") as AssetManifest;
    const bush: AssetManifest = { ...tree, id: "bush", category: "vegetation_bush" };
    const assets = new Map([
      [tree.id, tree],
      [bush.id, bush],
    ]);
    const n = 64;
    const size = 64;
    const at = (shade: Float32Array, x: number, z: number) => shade[Math.floor((z + size / 2) / (size / n)) * n + Math.floor((x + size / 2) / (size / n))] as number;
    const one = (id: string) => canopyShade([{ assetId: id, layer: "vegetation", position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 1, tint: null }], assets, size, n);
    const s = one(tree.id);
    expect(at(s, 0.5, 0.5)).toBeGreaterThan(0.9);
    expect(at(s, 25, 25)).toBe(0);
    for (let x = 1; x < 20; x++) expect(at(s, x + 0.5, 0.5)).toBeLessThanOrEqual(at(s, x - 0.5, 0.5) + 1e-6);
    expect(at(one(bush.id), 0.5, 0.5)).toBeLessThan(0.6);
  });

  it("solution valide, déterministe au bit près, couvert dans l'ordre des canaux, assets dans la palette", async () => {
    const catalog = coverCatalog();
    const a = await solve(catalog);
    const b = await solve(catalog);
    expect(() => WorldSolutionSchema.parse(a)).not.toThrow();
    const cover = a.terrain.cover!;
    expect(cover.resolution).toBe(a.terrain.splatResolution);
    expect(cover.layers.map((l) => l.channel)).toEqual([...COVER_CHANNELS]);
    expect(Buffer.from(cover.density).equals(Buffer.from(b.terrain.cover!.density))).toBe(true);
    expect(Buffer.from(a.terrain.splat).equals(Buffer.from(b.terrain.splat))).toBe(true);
    for (const l of cover.layers) for (const id of l.assetIds) expect(a.palette.assets[id], id).toBeDefined();
    const other = await solve(catalog, MOCK_BLUEPRINT.seed + 1);
    expect(Buffer.from(other.terrain.cover!.density).equals(Buffer.from(cover.density))).toBe(false);
  });

  it("litière de canopée : sous les houppiers, splat toujours à 255, chemins et roche préservés", async () => {
    const plain = await solve(coverCatalog((f) => (f.coverLayers = undefined)));
    const w = await solve(coverCatalog());
    const t = w.terrain;
    const L = t.layers.length;
    const n = t.splatResolution;
    const litter = t.layers.findIndex((l) => l.materialId === "ground.forest.litter");
    const path = t.layers.findIndex((l) => l.materialId === "ground.dirt.packed");
    const shade = canopyShade(placedVegetation(w), new Map(Object.entries(w.palette.assets)), t.sizeM, n);
    const under: number[] = [];
    const open: number[] = [];
    for (let i = 0; i < n * n; i++) {
      let sum = 0;
      for (let k = 0; k < L; k++) sum += t.splat[i * L + k] as number;
      expect(sum).toBe(255);
      if ((shade[i] as number) > 0.7) under.push((t.splat[i * L + litter] as number) / 255);
      if ((shade[i] as number) < 0.05) open.push((t.splat[i * L + litter] as number) / 255);
    }
    expect(under.length).toBeGreaterThan(50);
    expect(mean(under)).toBeGreaterThan(0.5);
    expect(mean(open)).toBeLessThan(0.05);
    // le chemin n'est jamais repeint : ses poids sont ceux du monde sans couvert, à la quantification près
    if (path >= 0) for (let i = 0; i < n * n; i++) if ((plain.terrain.splat[i * L + path] as number) > 0) expect(Math.abs((t.splat[i * L + path] as number) - (plain.terrain.splat[i * L + path] as number))).toBeLessThanOrEqual(1);
    // sans couvert ni rôle canopy, la couche de litière disparaît (rôle canopy jamais peint par les biomes)
    expect(plain.terrain.cover).toBeUndefined();
  });

  it("densités : herbe au soleil, fougère à l'ombre, rien sur l'eau ni sur les chaussées, rien hors des sols demandés", async () => {
    const w = await solve(coverCatalog());
    const t = w.terrain;
    const c = t.cover!;
    const n = c.resolution;
    const L = t.layers.length;
    const texel = t.sizeM / n;
    const shade = canopyShade(placedVegetation(w), new Map(Object.entries(w.palette.assets)), t.sizeM, n);
    const grassSun: number[] = [];
    const grassShade: number[] = [];
    const fernSun: number[] = [];
    const fernShade: number[] = [];
    const base = t.layers.findIndex((l) => l.materialId === "ground.grass.meadow");
    for (let i = 0; i < n * n; i++) {
      const g = c.density[i * 4] as number;
      const f = c.density[i * 4 + 1] as number;
      if ((shade[i] as number) < 0.05) {
        grassSun.push(g);
        fernSun.push(f);
      } else if ((shade[i] as number) > 0.7) {
        grassShade.push(g);
        fernShade.push(f);
      }
      // l'herbe ne pousse que sur la couche de base
      if ((t.splat[i * L + base] as number) === 0) expect(g).toBe(0);
    }
    expect(mean(grassSun)).toBeGreaterThan(4 * mean(grassShade) + 1);
    expect(mean(fernShade)).toBeGreaterThan(2 * mean(fernSun) + 1);
    const cell = (x: number, z: number) => Math.floor((z + t.sizeM / 2) / texel) * n + Math.floor((x + t.sizeM / 2) / texel);
    // chaussées : aucun individu sur l'axe des tronçons
    for (const seg of w.roads.segments)
      for (const p of seg.points) {
        if (Math.abs(p[0]) >= t.sizeM / 2 - texel || Math.abs(p[2]) >= t.sizeM / 2 - texel) continue; // sorties au bord de la carte
        const i = cell(p[0], p[2]);
        for (let k = 0; k < 4; k++) expect(c.density[i * 4 + k], `${seg.id} canal ${k}`).toBe(0);
      }
    // eau : aucun individu au centre des lacs
    for (const lake of w.water.lakes) {
      const cx = mean(lake.polygon.map((p) => p[0]));
      const cz = mean(lake.polygon.map((p) => p[1]));
      const i = cell(cx, cz);
      for (let k = 0; k < 4; k++) expect(c.density[i * 4 + k], `${lake.id} canal ${k}`).toBe(0);
    }
  });

  it("assets de couvert inconnus ou d'une autre catégorie : signalés et écartés ; aucun couvert sans couche", async () => {
    const w = await solve(
      coverCatalog((f) => {
        f.coverLayers = [
          { ...f.coverLayers![0]!, assetIds: ["absent.asset"] },
          { ...f.coverLayers![1]!, assetIds: [MOCK_CATALOG.assets.find((a) => a.category === "vegetation_tree")!.id] },
        ];
      }),
    );
    const codes = w.report.warnings.map((x) => x.code);
    expect(codes).toContain("cover-unknown-asset");
    expect(codes).toContain("cover-bad-asset");
    expect(w.terrain.cover).toBeUndefined();
  });
  it("emprise des débris [S1] : tronc couché tourné, couvert retiré dessous et dans la marge, intact au-delà", () => {
    const log = { ...structuredClone(MOCK_CATALOG.assets[0]!), id: "test.log", category: "prop", bounds: { min: [-3, 0, -0.3], max: [3, 0.6, 0.3] } } as AssetManifest;
    const tree = MOCK_CATALOG.assets.find((a) => a.category === "vegetation_tree")!;
    const assets = new Map<string, AssetManifest>([[log.id, log], [tree.id, tree]]);
    const yaw = 30;
    const inst = (id: string, x: number, z: number): PlacedInstance => ({ assetId: id, layer: "prop", position: [x, 0, z], rotation: quatFromYawDeg(yaw), scale: 1, tint: null });
    const n = 128;
    const size = 64; // texels de 0,5 m
    const cov = debrisFootprint([inst(log.id, 0.25, 0.25), inst(tree.id, 20, 20)], assets, size, n);
    const at = (x: number, z: number) => cov[Math.floor((z + size / 2) / (size / n)) * n + Math.floor((x + size / 2) / (size / n))] as number;
    // oracle : axe long du tronc = X local tourné du lacet (convention quatFromYawDeg : x = lx·cos, z = −lx·sin)
    const c = Math.cos((yaw * Math.PI) / 180);
    const s = Math.sin((yaw * Math.PI) / 180);
    const along = (d: number): [number, number] => [0.25 + d * c, 0.25 - d * s];
    const across = (d: number): [number, number] => [0.25 + d * s, 0.25 + d * c];
    expect(at(...along(0))).toBe(1);
    expect(at(...along(2.4))).toBeGreaterThan(0.9);
    expect(at(...along(-2.4))).toBeGreaterThan(0.9);
    expect(at(...along(4.5))).toBe(0);
    expect(at(...across(0.3 + DEBRIS_CLEARANCE_M + 1))).toBe(0);
    // un arbre n'a pas d'emprise de débris
    expect(at(20, 20)).toBe(0);
    let sum = 0;
    for (const v of cov) sum += v;
    const area = sum * (size / n) ** 2;
    const expected = (6 + 2 * DEBRIS_CLEARANCE_M) * (0.6 + 2 * DEBRIS_CLEARANCE_M);
    expect(Math.abs(area - expected) / expected).toBeLessThan(0.05);
  });
});
