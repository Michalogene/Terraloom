/**
 * S1 — Minéral et bois mort : éboulis triés par la chute, blocs au pied des parois, chaos de blocs, chablis des
 * trouées dans le sens de la tempête, mortalité sous la futaie fermée, pose au repos et état de surface.
 * Oracles indépendants du tirage : champs du relief et du peuplement aux pieds des individus, géométrie de la pose,
 * statistiques circulaires des directions, déterminisme à l'octet.
 */
import { describe, expect, it } from "vitest";
import { createRng, type AssetManifest, type CatalogSnapshot, type MapBlueprint, type Quat, type ScatterDebris, type ScatterLayer } from "@terraloom/contracts";
import { MOCK_BLUEPRINT, MOCK_CATALOG } from "@terraloom/contracts/mocks";
import { buildInstanceBatches, solveScatter, type ScatterInstance } from "../src/stages/scatter";
import { burialShare, elongation, fallDirection, isLying, quatFromBasis, restLog, rotateDir, sizeQuantile, stormDirection, surfaceOf, tiltQuat } from "../src/stages/debris";
import { rotateByQuat } from "../src/urban/building-grammar";
import { solveBiomes } from "../src/stages/biomes";
import { solveHydrology } from "../src/stages/hydrology";
import { solveRoads } from "../src/stages/roads";
import { solveSites } from "../src/stages/sites";
import { solveTerrain } from "../src/stages/terrain";
import { solveUrban } from "../src/stages/urban";

const LOG_ID = "test.deadwood.log";
const PLATE_ID = "test.deadwood.rootplate";
const STUMP_ID = "test.deadwood.stump";

/** Assets de bois mort de test : un tronc couché (3 × 0,3 × 0,3 m), une galette de racines, une souche. */
function deadwoodAssets(): AssetManifest[] {
  const base = MOCK_CATALOG.assets.find((a) => a.id === "prop.crate.wood_a") as AssetManifest;
  const mk = (id: string, tags: string[], min: [number, number, number], max: [number, number, number], footprint: AssetManifest["placement"]["footprint"], align: number): AssetManifest => ({
    ...structuredClone(base),
    id,
    tags,
    category: "prop",
    biomes: [],
    bounds: { min, max },
    placement: { ...base.placement, footprint, alignToSlope: align, maxSlopeDeg: 40, sinkDepthM: 0, scaleRange: [0.8, 1.2], randomYaw: true },
  });
  return [
    mk(LOG_ID, ["deadwood", "log"], [-1.5, 0, -0.15], [1.5, 0.3, 0.15], { shape: "rect", halfExtentsM: [1.5, 0.15] }, 1),
    mk(PLATE_ID, ["deadwood", "rootplate"], [-1.2, 0, -0.3], [1.2, 1.8, 0.3], { shape: "circle", radiusM: 1 }, 0.3),
    mk(STUMP_ID, ["deadwood", "stump"], [-0.4, 0, -0.4], [0.4, 0.5, 0.4], { shape: "circle", radiusM: 0.4 }, 0.6),
  ];
}

function debrisLayer(id: string, debris: ScatterDebris, o: Partial<ScatterLayer> = {}): ScatterLayer {
  return {
    id,
    assetTags: [],
    assetIds: ["rock.granite.small_a"],
    densityPerHa: 300,
    minSpacingM: 1.5,
    priority: 80,
    clustering: 0,
    slopeDeg: [0, 60],
    altitudeM: null,
    moisture: null,
    avoid: { roadsM: 2, buildingsM: 4, waterM: 0 },
    debris,
    ...o,
  };
}

const TREES: ScatterLayer = {
  id: "oak",
  assetTags: [],
  assetIds: ["veg.tree.oak_a"],
  densityPerHa: 150,
  minSpacingM: 5,
  priority: 100,
  clustering: 0,
  slopeDeg: [0, 40],
  altitudeM: null,
  moisture: null,
  avoid: { roadsM: 4, buildingsM: 6, waterM: 3 },
  ecology: { stratum: "canopy", niche: { moisture: null, slopeDeg: null, light: null, altitude: null }, shadeTolerance: 0.5, dispersal: { meanM: 14, longShare: 0.04 } },
};

function forest(layers: ScatterLayer[], stand?: { gapShare: number; gapRadiusM: [number, number] }): CatalogSnapshot {
  const c = structuredClone(MOCK_CATALOG);
  c.assets = [...c.assets.map((a) => ({ ...a, placement: { ...a.placement, maxSlopeDeg: 60 } })), ...deadwoodAssets()];
  const b = c.biomes.find((x) => x.id === "temperate_forest")!;
  b.scatterLayers = layers;
  if (stand) b.stand = stand;
  return c;
}

function blueprint(edit: (bp: MapBlueprint) => void = () => {}): MapBlueprint {
  const bp = structuredClone(MOCK_BLUEPRINT);
  bp.climate.biomes = [{ biomeId: "temperate_forest", weight: 1, anchor: null }];
  bp.world.maxInstances = 2_000_000;
  edit(bp);
  return bp;
}

const mountains = (bp: MapBlueprint) => {
  bp.terrain.archetype = "mountains";
  bp.terrain.erosion = 0.9;
  bp.terrain.elevationRangeM = [0, 420];
};

function run(cat: CatalogSnapshot, bp = blueprint(), resolution = 257) {
  const terrain = solveTerrain(bp, { resolution });
  const hydro = solveHydrology(terrain, bp);
  const biomes = solveBiomes(bp, cat, terrain, hydro);
  const sites = solveSites(bp, cat, terrain, hydro, biomes);
  const roads = solveRoads(bp, cat, terrain, hydro, biomes, sites);
  const urban = solveUrban(bp, cat, terrain, hydro, biomes, sites, roads);
  const scatter = solveScatter(bp, cat, hydro, biomes, urban);
  return { terrain, hydro, biomes, urban, scatter, env: scatter.ecology! };
}

const of = (list: readonly ScatterInstance[], id: string) => list.filter((i) => i.assetId === id);
const mean = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
const at = (i: ScatterInstance): [number, number] => [i.position[0], i.position[2]];

/** Corrélation de Spearman (rangs moyens). */
function spearman(a: readonly number[], b: readonly number[]): number {
  const rank = (v: readonly number[]) => {
    const idx = v.map((x, i) => [x, i] as const).sort((p, q) => p[0] - q[0]);
    const r = new Array<number>(v.length);
    for (let k = 0; k < idx.length; ) {
      let j = k;
      while (j + 1 < idx.length && (idx[j + 1] as readonly [number, number])[0] === (idx[k] as readonly [number, number])[0]) j++;
      for (let m = k; m <= j; m++) r[(idx[m] as readonly [number, number])[1]] = (k + j) / 2;
      k = j + 1;
    }
    return r;
  };
  const ra = rank(a);
  const rb = rank(b);
  const ma = mean(ra);
  const mb = mean(rb);
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += ((ra[i] as number) - ma) * ((rb[i] as number) - mb);
    da += ((ra[i] as number) - ma) ** 2;
    db += ((rb[i] as number) - mb) ** 2;
  }
  return num / Math.sqrt(da * db);
}

/** Axe monde d'un tronc couché (X local) d'après sa rotation. */
const axisOf = (q: Quat) => rotateByQuat(q, [1, 0, 0]);

describe("débris : outils (lot S1)", () => {
  it("base orthonormée -> quaternion : les axes locaux arrivent sur la base", () => {
    const rng = createRng(3);
    for (let k = 0; k < 50; k++) {
      const [dx, dz] = rotateDir(1, 0, (rng() * 2 - 1) * Math.PI);
      const p = (rng() - 0.5) * 0.8;
      const l = Math.sqrt(1 + p * p);
      const A: [number, number, number] = [dx / l, p / l, dz / l];
      let U: [number, number, number] = [-A[0] * A[1], 1 - A[1] * A[1], -A[2] * A[1]];
      const ul = Math.hypot(...U);
      U = [U[0] / ul, U[1] / ul, U[2] / ul];
      const Z: [number, number, number] = [A[1] * U[2] - A[2] * U[1], A[2] * U[0] - A[0] * U[2], A[0] * U[1] - A[1] * U[0]];
      const q = quatFromBasis(A, U, Z);
      const x = rotateByQuat(q, [1, 0, 0]);
      const y = rotateByQuat(q, [0, 1, 0]);
      for (let c = 0; c < 3; c++) {
        expect(x[c]).toBeCloseTo(A[c] as number, 9);
        expect(y[c]).toBeCloseTo(U[c] as number, 9);
      }
    }
  });

  it("tronc au repos : jamais sous le sol, appuyé sur deux points au moins, axe le long de la chute", () => {
    const rng = createRng(11);
    const ground = (x: number, z: number) => 0.4 * Math.sin(x * 1.3) + 0.25 * Math.cos(z * 0.9) + 0.08 * x;
    for (let k = 0; k < 40; k++) {
      const [dx, dz] = rotateDir(1, 0, (rng() * 2 - 1) * Math.PI);
      const x = (rng() - 0.5) * 20;
      const z = (rng() - 0.5) * 20;
      const L = 2 + 4 * rng();
      const rest = restLog(ground, x, z, dx, dz, L, 0, 0, 0, 0);
      const a = axisOf(rest.rotation);
      expect((a[0] * dx + a[2] * dz) / Math.hypot(a[0], a[2])).toBeGreaterThan(0.999);
      expect(a[1] / Math.hypot(a[0], a[2])).toBeCloseTo(rest.pitch, 9);
      let touching = 0;
      for (let j = 0; j <= 40; j++) {
        const t = -L / 2 + (L * j) / 40;
        const line = rest.y + rest.pitch * t;
        const g = ground(x + dx * t, z + dz * t);
        // les neuf échantillons portent ; entre eux, le sol peut dépasser de quelques centimètres
        expect(line).toBeGreaterThan(g - 0.12);
      }
      for (let j = 0; j < 9; j++) {
        const t = -L / 2 + (L * j) / 8;
        const d = rest.y + rest.pitch * t - ground(x + dx * t, z + dz * t);
        expect(d).toBeGreaterThan(-1e-6);
        if (d < 1e-6) touching++;
      }
      expect(touching).toBeGreaterThanOrEqual(2);
    }
  });

  it("taille triée par la chute ; enfouissement croissant avec l'âge ; direction ramenée vers l'aval", () => {
    const d: ScatterDebris = { origin: "scree", sorting: 1, burial: [0.1, 0.4], decay: [0, 1] };
    expect(sizeQuantile(d, 40, 0.5, 0.5)).toBeLessThan(0.1);
    expect(sizeQuantile(d, 18, 0.5, 0.5)).toBeGreaterThan(0.9);
    expect(burialShare(d, 0.9, 0.5)).toBeGreaterThan(burialShare(d, 0.1, 0.5));
    // pente forte vers +X (le sol monte vers +X) : la chute part vers −X
    const [fx] = fallDirection(0, 1, 0.6, 0, 31);
    expect(fx).toBeLessThan(-0.5);
    const [gx, gz] = fallDirection(0, 1, 0.6, 0, 2);
    expect(gx).toBeCloseTo(0, 9);
    expect(gz).toBeCloseTo(1, 9);
    const t = tiltQuat(1, 0, 0.2);
    expect(Math.hypot(...t)).toBeCloseTo(1, 12);
  });

  it("mousse : humide et ombragé >> sec et ensoleillé ; l'éboulis mobile en porte moins", () => {
    const shade = surfaceOf("blockfield", 0.85, 0.15, 0.8);
    const sun = surfaceOf("blockfield", 0.12, 0.95, 0.8);
    expect(shade[0]).toBeGreaterThan(150);
    expect(sun[0]).toBeLessThan(20);
    expect(surfaceOf("scree", 0.85, 0.15, 0.8)[0]).toBeLessThan(shade[0]);
    const freshLog = surfaceOf("windthrow", 0.85, 0.2, 0.05);
    const oldLog = surfaceOf("windthrow", 0.85, 0.2, 0.9);
    expect(oldLog[0]).toBeGreaterThan(freshLog[0] + 100);
    expect(oldLog[1]).toBe(Math.round(0.9 * 255));
  });

  it("assets couchés reconnus par leurs bornes", () => {
    const [log, plate, stump] = deadwoodAssets() as [AssetManifest, AssetManifest, AssetManifest];
    expect(isLying(log)).toBe(true);
    expect(isLying(plate)).toBe(false);
    expect(isLying(stump)).toBe(false);
    expect(elongation(log)).toEqual({ axis: 0, length: 3, diameter: 0.3, width: 0.3 });
  });
});

describe("débris dans le monde (lot S1)", { timeout: 180_000 }, () => {
  it("éboulis : blocs sur les dépôts du glissement, plus gros au pied du talus ; déterministe à l'octet", () => {
    const cat = forest([debrisLayer("scree", { origin: "scree", sorting: 1, burial: [0.05, 0.2], decay: [0, 0.3] }, { densityPerHa: 900, minSpacingM: 1.2 })]);
    const a = run(cat, blueprint(mountains));
    const rocks = of(a.scatter.instances, "rock.granite.small_a");
    expect(rocks.length).toBeGreaterThan(60);
    for (const r of rocks) expect(a.biomes.scree.sample(...at(r))).toBeGreaterThan(0.03);
    const slope = a.hydro.heights.slopeField();
    const rho = spearman(
      rocks.map((r) => r.scale),
      rocks.map((r) => slope.sample(...at(r))),
    );
    expect(rho).toBeLessThan(-0.4);
    const b = run(cat, blueprint(mountains));
    const key = (l: readonly ScatterInstance[]) => l.map((i) => [i.assetId, ...i.position, ...i.rotation, i.scale, ...(i.surface ?? [])]);
    expect(key(b.scatter.instances)).toEqual(key(a.scatter.instances));
  });

  it("chutes de pierres : au pied des parois, jamais sur la roche nue", () => {
    const cat = forest([debrisLayer("rockfall", { origin: "rockfall", sorting: 0.6, burial: [0.1, 0.3], decay: [0, 0.5] }, { densityPerHa: 400, minSpacingM: 2 })]);
    const r = run(cat, blueprint(mountains));
    const rocks = of(r.scatter.instances, "rock.granite.small_a");
    expect(rocks.length).toBeGreaterThan(20);
    const reach = r.biomes.rock.blur(4, 2);
    for (const k of rocks) {
      expect(r.biomes.rock.sample(...at(k))).toBeLessThan(0.6);
      expect(reach.sample(...at(k))).toBeGreaterThan(0.01);
    }
  });

  it("chablis : troncs dans les trouées, couchés dans le sens de la tempête, galette ou souche au pied", () => {
    const cat = forest(
      [TREES, debrisLayer("windthrow", { origin: "windthrow", sorting: 0, burial: [0.05, 0.25], decay: [0, 0.8] }, { assetIds: [], assetTags: ["deadwood"], densityPerHa: 60, minSpacingM: 2 })],
      { gapShare: 0.2, gapRadiusM: [12, 28] },
    );
    const bp = blueprint((b) => {
      b.terrain.archetype = "plains";
      b.terrain.elevationRangeM = [0, 12];
    });
    const r = run(cat, bp);
    const logs = of(r.scatter.instances, LOG_ID);
    expect(logs.length).toBeGreaterThan(30);
    // dans les trouées (pied à moins de 0,75 r du centre, centre du tronc à moins de r + L)
    for (const l of logs) {
      const near = r.env.gaps.some((g) => Math.hypot(l.position[0] - g.x, l.position[2] - g.z) < g.r + 2.5);
      expect(near).toBe(true);
    }
    // statistiques circulaires : longueur résultante de l'axe orienté le long de la tempête
    const [sx, sz] = stormDirection(bp.seed);
    let cx = 0;
    let cz = 0;
    for (const l of logs) {
      const a = axisOf(l.rotation);
      const n = Math.hypot(a[0], a[2]);
      cx += a[0] / n;
      cz += a[2] / n;
    }
    const R = Math.hypot(cx, cz) / logs.length;
    expect(R).toBeGreaterThan(0.6);
    expect((cx * sx + cz * sz) / Math.hypot(cx, cz)).toBeGreaterThan(0.8);
    // pieds : galettes et souches cassées
    const plates = of(r.scatter.instances, PLATE_ID);
    const stumps = of(r.scatter.instances, STUMP_ID);
    expect(plates.length + stumps.length).toBeGreaterThan(logs.length * 0.3);
    for (const p of plates) {
      const near = logs.some((l) => {
        const a = axisOf(l.rotation);
        const half = (1.5 * l.scale) / Math.hypot(a[0], a[2]);
        return Math.hypot(l.position[0] - a[0] * half - p.position[0], l.position[2] - a[2] * half - p.position[2]) < 0.6;
      });
      expect(near).toBe(true);
    }
    // aucune surface sans mousse calculée ; lots avec un état de surface
    for (const l of logs) expect(l.surface).toBeTruthy();
    const assets = new Map(cat.assets.map((a) => [a.id, a]));
    const batches = buildInstanceBatches(logs, assets, 1024, 256);
    for (const b of batches) expect(b.surface?.length).toBe(b.count * 4);
  });

  it("mortalité : bois mort sous la futaie fermée, rare en lisière et dans les trouées", () => {
    const cat = forest(
      [TREES, debrisLayer("mortality", { origin: "mortality", sorting: 0, burial: [0.05, 0.3], decay: [0, 1] }, { assetIds: [LOG_ID, STUMP_ID], densityPerHa: 40, minSpacingM: 3 })],
      { gapShare: 0.2, gapRadiusM: [12, 28] },
    );
    const r = run(cat);
    const dead = [...of(r.scatter.instances, LOG_ID), ...of(r.scatter.instances, STUMP_ID)];
    expect(dead.length).toBeGreaterThan(30);
    const stand = r.env.stand;
    const meanStand = mean(dead.map((d) => stand.sample(...at(d))));
    // moyenne du peuplement sur la carte entière (grille régulière)
    const all: number[] = [];
    for (let i = 0; i < 64; i++) for (let j = 0; j < 64; j++) all.push(stand.sample(-480 + i * 15, -480 + j * 15));
    expect(meanStand).toBeGreaterThan(mean(all) + 0.1);
  });

  it("chaos de blocs : sur les bosses et la roche peu couverte, plus moussus à l'ombre humide qu'au soleil", () => {
    const cat = forest([TREES, debrisLayer("blocks", { origin: "blockfield", sorting: 0, burial: [0.2, 0.5], decay: [0.5, 1] }, { densityPerHa: 250, minSpacingM: 2, clustering: 0.6 })], {
      gapShare: 0.15,
      gapRadiusM: [12, 26],
    });
    const r = run(cat, blueprint((b) => (b.terrain.erosion = 0.7)));
    const blocks = of(r.scatter.instances, "rock.granite.small_a");
    expect(blocks.length).toBeGreaterThan(40);
    const mean0 = r.hydro.heights.blur(3, 2);
    const tpi = (x: number, z: number) => r.hydro.heights.sample(x, z) - mean0.sample(x, z);
    expect(mean(blocks.map((b) => tpi(...at(b))))).toBeGreaterThan(0);
    // état de surface : celui du milieu au pied de chaque bloc (humidité, lumière, âge)
    for (const b of blocks) {
      const s = b.surface as [number, number, number, number];
      const want = surfaceOf("blockfield", r.env.moisture.sample(...at(b)), r.env.canopyLight.sample(...at(b)), s[1] / 255);
      expect(Math.abs(s[0] - want[0])).toBeLessThanOrEqual(2);
      expect(s[2]).toBe(want[2]);
    }
    expect(Math.max(...blocks.map((b) => (b.surface as number[])[0] as number))).toBeGreaterThan(60);
    // enfouis d'au moins 20 % de leur hauteur
    const rock = cat.assets.find((x) => x.id === "rock.granite.small_a") as AssetManifest;
    const h = rock.bounds.max[1] - rock.bounds.min[1];
    for (const b of blocks) expect(r.hydro.heights.sample(...at(b)) - b.position[1]).toBeGreaterThan(0.2 * h * b.scale - 1e-6);
  });

});
