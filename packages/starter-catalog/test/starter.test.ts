import { describe, expect, it } from "vitest";
import { ASSET_STANDARD, CatalogSnapshotSchema, WorldSolutionSchema, validateBlueprintReferences } from "@terraloom/contracts";
import type { AssetManifest, CatalogSnapshot, MapBlueprint } from "@terraloom/contracts";
import { MOCK_BLUEPRINT, MOCK_CATALOG } from "@terraloom/contracts/mocks";
import { createWorldSolver, hashCanonical } from "@terraloom/world-solver";
import { biomeIssues, lightingIssues, styleKitIssues } from "../../contributor-cli/src/executors/rules";
import { materialIssues } from "../../contributor-cli/src/executors/material";
import { STARTER_CATALOG, STARTER_VERSION, isStarterOnly, mergeWithStarter, parseCatalogVersion } from "../src/index";

const EMPTY: CatalogSnapshot = { ...STARTER_CATALOG, version: "0123abcd", baseUrl: "https://cdn.example/", assets: [], materials: [], biomes: [], styleKits: [], lightingPresets: [], generators: [] };

describe("catalogue de départ", () => {
  it("est un CatalogSnapshot valide, aux identifiants uniques", () => {
    expect(() => CatalogSnapshotSchema.parse(STARTER_CATALOG)).not.toThrow();
    for (const list of [STARTER_CATALOG.assets, STARTER_CATALOG.materials, STARTER_CATALOG.biomes, STARTER_CATALOG.styleKits, STARTER_CATALOG.lightingPresets]) {
      expect(new Set(list.map((e) => e.id)).size).toBe(list.length);
    }
  });

  it("suit les règles imposées à la communauté (matériaux, biomes, kit, ambiances)", () => {
    const assets = new Map(STARTER_CATALOG.assets.map((a) => [a.id, a]));
    const refs = { materialIds: new Set(STARTER_CATALOG.materials.map((m) => m.id)), assetIds: new Set(assets.keys()), assetTags: new Set(STARTER_CATALOG.assets.flatMap((a) => a.tags)) };
    for (const m of STARTER_CATALOG.materials) expect(materialIssues(m), m.id).toEqual([]);
    for (const b of STARTER_CATALOG.biomes) expect(biomeIssues(b, refs), b.id).toEqual([]);
    for (const k of STARTER_CATALOG.styleKits) expect(styleKitIssues(k, assets), k.id).toEqual([]);
    for (const l of STARTER_CATALOG.lightingPresets) expect(lightingIssues(l), l.id).toEqual([]);
  });

  it("assets : base à Y = 0, formes dans la boîte et dans l'emprise, emplacements résolus, biomes connus", () => {
    const materials = new Map(STARTER_CATALOG.materials.map((m) => [m.id, m]));
    const biomes = new Set(STARTER_CATALOG.biomes.map((b) => b.id));
    for (const a of STARTER_CATALOG.assets) {
      expect(a.bounds.min[1], a.id).toBe(0);
      expect(a.lods, a.id).toEqual([]);
      expect(a.materialSlots.length, a.id).toBeLessThanOrEqual(ASSET_STANDARD.maxMaterialSlots);
      for (const s of a.materialSlots) expect(materials.get(s.defaultMaterialId as string)?.pbrClass, `${a.id}/${s.slot}`).toBe(s.pbrClass);
      for (const b of a.biomes) expect(biomes.has(b), `${a.id} : ${b}`).toBe(true);
      for (const p of a.proxy) {
        for (const axis of [0, 2] as const) {
          expect(p.offset[axis] - p.size[axis] / 2, a.id).toBeGreaterThanOrEqual(a.bounds.min[axis] - 1e-3);
          expect(p.offset[axis] + p.size[axis] / 2, a.id).toBeLessThanOrEqual(a.bounds.max[axis] + 1e-3);
        }
      }
      for (const s of a.sockets) {
        expect(s.position[0], `${a.id}/${s.id}`).toBeGreaterThanOrEqual(a.bounds.min[0] - 0.01);
        expect(s.position[1], `${a.id}/${s.id}`).toBeLessThanOrEqual(a.bounds.max[1] + 0.01);
      }
      // Un bâtiment ne déborde jamais de l'emprise que le solveur réserve.
      if (a.category === "building" && a.placement.footprint.shape === "rect") {
        const [x, z] = a.placement.footprint.halfExtentsM;
        expect(Math.max(-a.bounds.min[0], a.bounds.max[0]), a.id).toBeLessThanOrEqual(x + 1e-6);
        expect(Math.max(-a.bounds.min[2], a.bounds.max[2]), a.id).toBeLessThanOrEqual(z + 1e-6);
      }
    }
  });

  it("chaque couche de dispersion trouve au moins un asset plausible dans son biome", () => {
    for (const b of STARTER_CATALOG.biomes) {
      for (const l of b.scatterLayers) {
        const found = STARTER_CATALOG.assets.filter((a) => l.assetTags.every((t) => a.tags.includes(t)) && (a.biomes.length === 0 || a.biomes.includes(b.id)));
        expect(found.length, `${b.id}/${l.id}`).toBeGreaterThan(0);
      }
    }
  });

  it("empreinte : tout changement de contenu doit incrémenter STARTER_VERSION", () => {
    const { version, ...content } = STARTER_CATALOG;
    expect({ version, hash: hashCanonical(content) }).toMatchInlineSnapshot(`
      {
        "hash": "6823afbfe226d30a4068a4355655d12fa393b2601e305ffc68aaea00257c2448",
        "version": "starter-1",
      }
    `);
  });
});

describe("à froid : le WorldSolver sans réseau ni contribution", () => {
  const solver = createWorldSolver();
  const only = (biomeId: string): MapBlueprint => ({ ...MOCK_BLUEPRINT, climate: { ...MOCK_BLUEPRINT.climate, biomes: [{ biomeId, weight: 1, anchor: null }] } });

  it("le blueprint de démonstration n'y cite aucun identifiant inconnu", () => {
    expect(validateBlueprintReferences(MOCK_BLUEPRINT, STARTER_CATALOG)).toEqual([]);
  });

  it("monde de démonstration complet : invariants prouvés, village bâti, aucun asset manquant", async () => {
    const world = await solver.solve(MOCK_BLUEPRINT, STARTER_CATALOG, { terrainResolution: 257 });
    expect(() => WorldSolutionSchema.parse(world)).not.toThrow();
    expect(world.report.invariants.filter((i) => !i.passed)).toEqual([]);
    expect(world.catalogVersion).toBe(STARTER_VERSION);
    expect(world.report.warnings.filter((w) => /no-asset|missing|palette-incomplete/.test(w.code))).toEqual([]);
    const ids = new Set(world.instances.map((i) => i.assetId));
    expect([...ids].some((id) => id.startsWith("starter.bld."))).toBe(true);
    expect(ids.has("starter.lmk.watchtower")).toBe(true);
  }, 60_000);

  it.each(STARTER_CATALOG.biomes.map((b) => b.id))("biome %s seul : monde valide et végétation posée", async (id) => {
    const world = await solver.solve(only(id), STARTER_CATALOG, { terrainResolution: 129 });
    expect(world.report.invariants.filter((i) => !i.passed)).toEqual([]);
    expect(world.terrain.biomeIds).toContain(id);
    expect(world.report.totalInstances).toBeGreaterThan(200);
    // Le viewer mélange quatre couches de sol : un biome du socle n'en demande jamais davantage.
    expect(world.terrain.layers.length).toBeLessThanOrEqual(4);
  }, 60_000);
});

describe("fusion avec le catalogue publié", () => {
  const published = (o: Partial<CatalogSnapshot>): CatalogSnapshot => ({ ...EMPTY, ...o });
  const glb: AssetManifest["lods"] = [{ level: 0, uri: "assets/x/v1/lod0.glb", triangles: 100, minScreenHeight: 0.1, bytes: null, sha256: null }];

  it("catalogue publié vide (premier passage du Publisher) : le socle complet, utilisable", async () => {
    const merged = mergeWithStarter(EMPTY);
    expect(merged.version).toBe(`0123abcd+${STARTER_VERSION}`);
    expect(merged.baseUrl).toBe("https://cdn.example/");
    expect(merged.assets).toHaveLength(STARTER_CATALOG.assets.length);
    expect(() => CatalogSnapshotSchema.parse(merged)).not.toThrow();
    expect((await createWorldSolver().solve(MOCK_BLUEPRINT, merged, { terrainResolution: 129 })).report.invariants.every((i) => i.passed)).toBe(true);
  }, 60_000);

  it("une entrée publiée du même identifiant l'emporte ; le résultat ne dépend pas de l'ordre", () => {
    const mine = { ...STARTER_CATALOG.biomes[0]!, title: "Forêt publiée" };
    const merged = mergeWithStarter(published({ biomes: [mine], assets: MOCK_CATALOG.assets }));
    expect(merged.biomes.find((b) => b.id === mine.id)?.title).toBe("Forêt publiée");
    expect(mergeWithStarter(published({ biomes: [mine], assets: [...MOCK_CATALOG.assets].reverse() }))).toEqual(merged);
  });

  it("un asset publié avec maillage remplace l'équivalent du socle, pas un asset sans maillage", () => {
    const oak = STARTER_CATALOG.assets.find((a) => a.id === "starter.tree.oak")!;
    const real: AssetManifest = { ...oak, id: "veg.tree.oak_real", biomes: [], lods: glb };
    expect(mergeWithStarter(published({ assets: [real] })).assets.map((a) => a.id)).not.toContain(oak.id);
    expect(mergeWithStarter(published({ assets: [{ ...real, lods: [] }] })).assets.map((a) => a.id)).toContain(oak.id);
    expect(mergeWithStarter(published({ assets: [{ ...real, biomes: ["temperate_forest"] }] })).assets.map((a) => a.id)).toContain(oak.id);
  });

  it("un asset du socle nommé par le kit reste, même couvert", () => {
    const crate = STARTER_CATALOG.assets.find((a) => a.id === "starter.prop.crate")!;
    expect(mergeWithStarter(published({ assets: [{ ...crate, id: "prop.crate.real", lods: glb }] })).assets.map((a) => a.id)).toContain(crate.id);
  });

  it("versions : socle seul, publiée, combinée", () => {
    expect(isStarterOnly(STARTER_VERSION)).toBe(true);
    expect(parseCatalogVersion(STARTER_VERSION)).toEqual({ published: null, starter: STARTER_VERSION });
    expect(parseCatalogVersion("abc+starter-1")).toEqual({ published: "abc", starter: "starter-1" });
    expect(parseCatalogVersion("mock-2026.11.16")).toEqual({ published: "mock-2026.11.16", starter: null });
  });
});
