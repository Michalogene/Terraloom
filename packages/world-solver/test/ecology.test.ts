/**
 * E1 — Écologie des espèces : niche, strates, dispersion des graines, compétition, trouées et clairières.
 * Oracles indépendants du tirage : moyennes du milieu aux pieds des espèces, voisinage des individus,
 * distances aux clairières, déterminisme à l'octet.
 */
import { describe, expect, it } from "vitest";
import { createRng, type CatalogSnapshot, type MapBlueprint, type ScatterEcology, type ScatterLayer } from "@terraloom/contracts";
import { MOCK_BLUEPRINT, MOCK_CATALOG } from "@terraloom/contracts/mocks";
import { gauss, nicheBell, shrubLight, suitability } from "../src/stages/ecology";
import { canopyShade } from "../src/stages/cover";
import { solveBiomes } from "../src/stages/biomes";
import { solveHydrology } from "../src/stages/hydrology";
import { solveRoads } from "../src/stages/roads";
import { solveScatter, type ScatterInstance } from "../src/stages/scatter";
import { solveSites } from "../src/stages/sites";
import { solveTerrain } from "../src/stages/terrain";
import { solveUrban } from "../src/stages/urban";

const ECO = (o: Partial<Omit<ScatterEcology, "niche">> & { niche?: Partial<ScatterEcology["niche"]> } = {}): ScatterEcology => ({
  stratum: "canopy",
  shadeTolerance: 0.5,
  dispersal: { meanM: 12, longShare: 0.05 },
  ...o,
  niche: { moisture: null, slopeDeg: null, light: null, altitude: null, ...o.niche },
});

function speciesLayer(id: string, assetId: string, ecology: ScatterEcology, o: Partial<ScatterLayer> = {}): ScatterLayer {
  return {
    id,
    assetTags: [],
    assetIds: [assetId],
    densityPerHa: 120,
    minSpacingM: ecology.stratum === "canopy" ? 5 : 2.2,
    priority: ecology.stratum === "canopy" ? 100 : 50,
    clustering: 0,
    slopeDeg: [0, 40],
    altitudeM: null,
    moisture: null,
    avoid: { roadsM: 4, buildingsM: 6, waterM: 3 },
    ecology,
    ...o,
  };
}

/** Catalogue simulé dont la forêt tempérée n'a que les couches données. */
function forest(layers: ScatterLayer[], stand?: { gapShare: number; gapRadiusM: [number, number] }): CatalogSnapshot {
  const c = structuredClone(MOCK_CATALOG);
  const b = c.biomes.find((x) => x.id === "temperate_forest")!;
  b.scatterLayers = layers;
  if (stand) b.stand = stand;
  c.assets = c.assets.map((a) => ({ ...a, placement: { ...a.placement, maxSlopeDeg: 60 } }));
  return c;
}

function blueprint(edit: (bp: MapBlueprint) => void = () => {}): MapBlueprint {
  const bp = structuredClone(MOCK_BLUEPRINT);
  bp.climate.biomes = [{ biomeId: "temperate_forest", weight: 1, anchor: null }];
  bp.world.maxInstances = 2_000_000;
  edit(bp);
  return bp;
}

function run(cat: CatalogSnapshot, bp = blueprint(), clearings: { center: [number, number]; radiusM: number }[] = []) {
  const terrain = solveTerrain(bp, { resolution: 129 });
  const hydro = solveHydrology(terrain, bp);
  const biomes = solveBiomes(bp, cat, terrain, hydro);
  const sites = solveSites(bp, cat, terrain, hydro, biomes);
  const roads = solveRoads(bp, cat, terrain, hydro, biomes, sites);
  const urban = solveUrban(bp, cat, terrain, hydro, biomes, sites, roads);
  const scatter = solveScatter(bp, cat, hydro, biomes, urban, { clearings });
  const env = scatter.ecology!;
  return { terrain, hydro, biomes, urban, scatter, env };
}

const of = (list: readonly ScatterInstance[], id: string) => list.filter((i) => i.assetId === id);
const mean = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);

describe("niche et outils", () => {
  it("cloche de niche : 1 à l'optimum, symétrique, décroissante, nulle à la tolérance", () => {
    const axis = { optimum: 0.5, tolerance: 0.3 };
    expect(nicheBell(0.5, axis)).toBe(1);
    expect(nicheBell(0.4, axis)).toBeCloseTo(nicheBell(0.6, axis), 12);
    expect(nicheBell(0.6, axis)).toBeGreaterThan(nicheBell(0.7, axis));
    expect(nicheBell(0.8, axis)).toBe(0);
    expect(nicheBell(0.2, axis)).toBe(0);
    expect(nicheBell(-5, axis)).toBe(0);
  });

  it("gaussienne d'Irwin-Hall : moyenne 0, variance 1, bornée à ± 2√3", () => {
    const rng = createRng(42);
    const v = Array.from({ length: 20000 }, () => gauss(rng));
    const m = mean(v);
    const s2 = mean(v.map((x) => (x - m) ** 2));
    expect(Math.abs(m)).toBeLessThan(0.03);
    expect(Math.abs(s2 - 1)).toBeLessThan(0.05);
    expect(Math.max(...v.map(Math.abs))).toBeLessThanOrEqual(2 * Math.sqrt(3) + 1e-9);
  });
});

describe("écologie des espèces (lot E1)", { timeout: 120_000 }, () => {
  it("chaque espèce suit sa niche d'humidité ; déterministe à l'octet", () => {
    const cat = forest([
      speciesLayer("wet", "veg.tree.oak_a", ECO({ niche: { moisture: { optimum: 0.85, tolerance: 0.5 } } })),
      speciesLayer("dry", "veg.tree.pine_a", ECO({ niche: { moisture: { optimum: 0.2, tolerance: 0.5 } } }), { priority: 99 }),
    ]);
    const a = run(cat);
    const wet = of(a.scatter.instances, "veg.tree.oak_a");
    const dry = of(a.scatter.instances, "veg.tree.pine_a");
    expect(wet.length).toBeGreaterThan(100);
    expect(dry.length).toBeGreaterThan(100);
    const mw = mean(wet.map((i) => a.env.moisture.sample(i.position[0], i.position[2])));
    const md = mean(dry.map((i) => a.env.moisture.sample(i.position[0], i.position[2])));
    expect(mw).toBeGreaterThan(md + 0.05);
    // déterminisme
    const b = run(cat);
    expect(b.scatter.instances.map((i) => [i.assetId, ...i.position, i.scale])).toEqual(a.scatter.instances.map((i) => [i.assetId, ...i.position, i.scale]));
  });

  it("lumière : la pionnière occupe les lisières et les trouées, la sciaphile le couvert fermé", () => {
    const cat = forest(
      [
        speciesLayer("pioneer", "veg.tree.pine_a", ECO({ shadeTolerance: 0.1, niche: { light: { optimum: 0.7, tolerance: 0.55 } }, dispersal: { meanM: 30, longShare: 0.15 } })),
        speciesLayer("climax", "veg.tree.oak_a", ECO({ shadeTolerance: 0.8, niche: { light: { optimum: 0.25, tolerance: 0.6 } } })),
      ],
      { gapShare: 0.15, gapRadiusM: [10, 25] },
    );
    const r = run(cat);
    const light = (list: readonly ScatterInstance[]) => mean(list.map((i) => r.env.canopyLight.sample(i.position[0], i.position[2])));
    const pioneer = of(r.scatter.instances, "veg.tree.pine_a");
    const climax = of(r.scatter.instances, "veg.tree.oak_a");
    expect(pioneer.length).toBeGreaterThan(30);
    expect(light(pioneer)).toBeGreaterThan(light(climax) + 0.05);
  });

  it("trouées et clairières : la canopée s'en écarte, la densité baisse", () => {
    const layer = speciesLayer("oak", "veg.tree.oak_a", ECO({}));
    const open = run(forest([layer]));
    const gaps = run(forest([layer], { gapShare: 0.3, gapRadiusM: [12, 30] }), blueprint(), [{ center: [100, -150], radiusM: 60 }]);
    const n0 = open.scatter.instances.length;
    const n1 = gaps.scatter.instances.length;
    expect(n1).toBeLessThan(0.85 * n0);
    // presque aucun arbre là où le peuplement est fermé à moins de moitié
    const inGap = gaps.scatter.instances.filter((i) => gaps.env.stand.sample(i.position[0], i.position[2]) < 0.25).length;
    expect(inGap / n1).toBeLessThan(0.03);
    // la clairière du blueprint reste ouverte en son cœur
    for (const i of gaps.scatter.instances) expect(Math.hypot(i.position[0] - 100, i.position[2] + 150)).toBeGreaterThan(0.6 * 60);
  });

  it("dispersion : des graines tombées près du semencier donnent des agrégats plus serrés", () => {
    const near = run(forest([speciesLayer("oak", "veg.tree.oak_a", ECO({ dispersal: { meanM: 6, longShare: 0 } }), { densityPerHa: 60 })]));
    const far = run(forest([speciesLayer("oak", "veg.tree.oak_a", ECO({ dispersal: { meanM: 200, longShare: 1 } }), { densityPerHa: 60 })]));
    // voisins à moins de 15 m par individu, rapportés à la densité moyenne (g intégré)
    const crowd = (list: readonly ScatterInstance[]) => {
      let pairs = 0;
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i]!.position;
          const b = list[j]!.position;
          if ((a[0] - b[0]) ** 2 + (a[2] - b[2]) ** 2 < 15 * 15) pairs++;
        }
      return (2 * pairs) / list.length / (list.length / (1024 * 1024));
    };
    expect(crowd(near.scatter.instances)).toBeGreaterThan(1.15 * crowd(far.scatter.instances));
  });

  it("strate arbustive : l'espèce d'ombre pousse sous les houppiers, l'espèce de lumière en lisière", () => {
    const cat = forest(
      [
        speciesLayer("oak", "veg.tree.oak_a", ECO({})),
        speciesLayer("shade", "veg.bush.hazel_a", ECO({ stratum: "shrub", shadeTolerance: 0.9, niche: { light: { optimum: 0.15, tolerance: 0.45 } } })),
        speciesLayer("sun", "rock.granite.small_a", ECO({ stratum: "shrub", shadeTolerance: 0.1, niche: { light: { optimum: 0.8, tolerance: 0.5 } } }), { priority: 49 }),
      ],
      { gapShare: 0.2, gapRadiusM: [10, 25] },
    );
    const r = run(cat);
    const trees = of(r.scatter.instances, "veg.tree.oak_a");
    const assets = new Map(cat.assets.map((a) => [a.id, a]));
    const light = shrubLight(r.env, canopyShade(trees, assets, r.env.sizeM, r.env.n));
    const at = (id: string) => mean(of(r.scatter.instances, id).map((i) => light.sample(i.position[0], i.position[2])));
    expect(of(r.scatter.instances, "veg.bush.hazel_a").length).toBeGreaterThan(50);
    expect(of(r.scatter.instances, "rock.granite.small_a").length).toBeGreaterThan(50);
    expect(at("rock.granite.small_a")).toBeGreaterThan(at("veg.bush.hazel_a") + 0.1);
  });

  it("aptitude : produit des axes déclarés, indifférente aux axes nuls", () => {
    const r = run(forest([speciesLayer("oak", "veg.tree.oak_a", ECO({}))]));
    const e = ECO({ niche: { moisture: { optimum: 0.5, tolerance: 10 } } });
    expect(suitability(ECO({}), r.env, r.env.canopyLight, 0, 0)).toBe(1);
    expect(suitability(e, r.env, r.env.canopyLight, 0, 0)).toBeGreaterThan(0.99);
  });
});
