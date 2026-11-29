/**
 * C3 — Biomes et sols.
 * Critères du jalon : la somme des poids vaut 255 ± 1 par texel (ici exactement 255) ; chaque
 * biome demandé couvre une surface non nulle. S'y ajoutent : parts proportionnelles aux poids,
 * ancres respectées, champs climatiques cohérents, règles de sol appliquées, sortie conforme
 * à `TerrainSchema`, déterminisme.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TerrainArchetypeSchema,
  TerrainSchema,
  createRng,
  type BiomeRule,
  type CatalogSnapshot,
  type MapBlueprint,
  type MaterialDef,
  type TerrainArchetype,
} from "@terraloom/contracts";
import { MOCK_BLUEPRINT, MOCK_CATALOG } from "@terraloom/contracts/mocks";
import { WATER_SEA, solveHydrology, type HydrologyResult } from "../src/stages/hydrology";
import { MAX_BIOMES, chamferDistance, nicheFit, quantizeTo255, solveBiomes, type BiomeStageResult } from "../src/stages/biomes";
import { isMaritimeArchetype, solveTerrain, type TerrainStageResult } from "../src/stages/terrain";
import { cpuTimer } from "./cpu-time";

const ARCHETYPES = TerrainArchetypeSchema.options;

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

function material(id: string, tilingM = 3): MaterialDef {
  return { ...structuredClone(MOCK_CATALOG.materials[0]!), id, title: id, tilingM };
}

function biome(id: string, climate: BiomeRule["climate"], terrainLayers: BiomeRule["terrainLayers"]): BiomeRule {
  return { id, title: id, description: "", climate, terrainLayers, scatterLayers: [], ambience: { fogDensityScale: 1, tint: null } };
}

interface Solved {
  terrain: TerrainStageResult;
  hydro: HydrologyResult;
  biomes: BiomeStageResult;
}

function solveAll(bp: MapBlueprint, cat: CatalogSnapshot = MOCK_CATALOG, resolution = 129, splatResolution?: number): Solved {
  const terrain = solveTerrain(bp, { resolution });
  const hydro = solveHydrology(terrain, bp);
  const biomes = solveBiomes(bp, cat, terrain, hydro, splatResolution === undefined ? {} : { splatResolution });
  return { terrain, hydro, biomes };
}

/** Somme des poids de chaque texel : [min, max]. */
function splatSums(b: BiomeStageResult): [number, number] {
  const L = b.layers.length;
  let lo = Infinity;
  let hi = -Infinity;
  for (let t = 0; t < b.splatResolution * b.splatResolution; t++) {
    let s = 0;
    for (let k = 0; k < L; k++) s += b.splat[t * L + k]!;
    if (s < lo) lo = s;
    if (s > hi) hi = s;
  }
  return [lo, hi];
}

/** Part des texels (hors mer) où chaque biome domine. */
function dominantShare(s: Solved): number[] {
  const { biomes: b, hydro } = s;
  const n = b.splatResolution;
  const last = hydro.heights.cols - 1;
  const counts = new Array(b.biomeIds.length).fill(0);
  let land = 0;
  for (let row = 0; row < n; row++)
    for (let col = 0; col < n; col++) {
      const vi = Math.round(((row + 0.5) / n) * last) * hydro.heights.cols + Math.round(((col + 0.5) / n) * last);
      if (hydro.waterMask[vi] === WATER_SEA) continue;
      counts[b.biomeMap[row * n + col]!]++;
      land++;
    }
  return counts.map((c) => c / land);
}

/** Pente (°) au centre de chaque texel, comme l'étape la lit. */
function texelSlopes(s: Solved): Float32Array {
  const n = s.biomes.splatResolution;
  const last = s.hydro.heights.cols - 1;
  const field = s.hydro.heights.slopeField();
  const out = new Float32Array(n * n);
  for (let row = 0; row < n; row++)
    for (let col = 0; col < n; col++) out[row * n + col] = field.sampleGrid(((col + 0.5) / n) * last, ((row + 0.5) / n) * last);
  return out;
}

afterEach(() => {
  vi.restoreAllMocks();
});

// =====================================================================================
// briques
// =====================================================================================

describe("briques", () => {
  it("quantizeTo255 donne exactement 255, chaque poids à moins de 1 de sa part idéale", () => {
    const rng = createRng(7);
    const dst = new Uint8Array(8);
    for (let trial = 0; trial < 5000; trial++) {
      const n = 1 + Math.floor(rng() * 8);
      const w = Array.from({ length: n }, () => (rng() < 0.3 ? 0 : rng() * rng()));
      quantizeTo255(w, dst, 0);
      const total = w.reduce((a, b) => a + b, 0);
      let sum = 0;
      for (let k = 0; k < n; k++) {
        sum += dst[k]!;
        if (total > 0) expect(Math.abs(dst[k]! - (w[k]! / total) * 255)).toBeLessThan(1);
      }
      expect(sum).toBe(255);
    }
    quantizeTo255([0, 0, 0], dst, 0);
    expect(Array.from(dst.subarray(0, 3))).toEqual([255, 0, 0]);
  });

  it("nicheFit vaut 1 dans la niche et reste strictement positif au-dehors", () => {
    expect(nicheFit(5, 0, 10, 1)).toBe(1);
    expect(nicheFit(0, 0, 10, 1)).toBe(1);
    expect(nicheFit(11, 0, 10, 1)).toBeCloseTo(0.5, 12);
    expect(nicheFit(-1000, 0, 10, 1)).toBeGreaterThan(0);
    expect(nicheFit(12, 0, 10, 1)).toBeLessThan(nicheFit(11, 0, 10, 1));
  });

  it("la distance de chanfrein 5 × 5 approche la distance euclidienne à moins de 3 %", () => {
    const W = 101;
    const src = new Uint8Array(W * W);
    src[50 * W + 50] = 1;
    const d = chamferDistance(src, W, W, 2);
    for (let r = 0; r < W; r += 7)
      for (let c = 0; c < W; c += 7) {
        const e = 2 * Math.hypot(c - 50, r - 50);
        if (e === 0) expect(d[r * W + c]).toBe(0);
        else expect(Math.abs(d[r * W + c]! - e) / e).toBeLessThan(0.03);
      }
    expect(chamferDistance(new Uint8Array(9), 3, 3, 1)[4]).toBe(Infinity);
  });
});

// =====================================================================================
// critères du jalon
// =====================================================================================

describe("carte de mélange : 255 par texel", () => {
  for (const archetype of ARCHETYPES) {
    it(`${archetype} : chaque texel somme exactement 255`, () => {
      for (const seed of [3, 4096]) {
        const bp = blueprint((b) => {
          b.seed = seed;
          b.terrain.archetype = archetype as TerrainArchetype;
          if (isMaritimeArchetype(archetype)) {
            b.terrain.elevationRangeM = [-40, 180];
            b.terrain.seaLevelM = 0;
          }
        });
        const { biomes } = solveAll(bp);
        expect(biomes.splat.length).toBe(biomes.splatResolution * biomes.splatResolution * biomes.layers.length);
        expect(splatSums(biomes)).toEqual([255, 255]);
      }
    });
  }

  it("à toute résolution de mélange, y compris non puissance de 2", () => {
    for (const n of [2, 64, 100, 128, 256]) {
      const { biomes } = solveAll(MOCK_BLUEPRINT, MOCK_CATALOG, 129, n);
      expect(biomes.splatResolution).toBe(n);
      expect(splatSums(biomes)).toEqual([255, 255]);
    }
    expect(() => solveAll(MOCK_BLUEPRINT, MOCK_CATALOG, 65, 1)).toThrow(RangeError);
  });
});

describe("couverture des biomes demandés", () => {
  it("le blueprint simulé : les deux biomes couvrent une surface, dans les proportions visées", () => {
    const s = solveAll(MOCK_BLUEPRINT, MOCK_CATALOG, 257);
    expect(s.biomes.biomeIds).toEqual(["temperate_forest", "alpine_meadow"]);
    const shares = dominantShare(s);
    s.biomes.biomes.forEach((b, i) => {
      expect(shares[i]!).toBeGreaterThan(0);
      expect(b.coverage).toBeCloseTo(shares[i]!, 6);
      expect(Math.abs(b.coverage - b.targetShare)).toBeLessThan(0.02);
    });
    // la forêt (poids 3) domine la prairie (poids 1)
    expect(shares[0]!).toBeGreaterThan(2 * shares[1]!);
  });

  const hostile = biome(
    "hot_desert",
    { temperatureC: [28, 45], moisture: [0, 0.12], altitudeM: [-100, 400] },
    [{ materialId: "ground.dirt.packed", role: "base", slopeDeg: null, altitudeM: null, weight: 1 }],
  );

  it("même un biome hors de sa niche, au poids infime, garde une surface non nulle", () => {
    const cat = catalog((c) => c.biomes.push(hostile));
    for (const seed of [1, 2, 3]) {
      const bp = blueprint((b) => {
        b.seed = seed;
        b.climate.temperature = "very_low";
        b.climate.humidity = "very_high";
        b.climate.biomes = [
          { biomeId: "temperate_forest", weight: 100, anchor: null },
          { biomeId: "hot_desert", weight: 0.01, anchor: null },
          { biomeId: "alpine_meadow", weight: 1, anchor: "south_west" },
        ];
      });
      const s = solveAll(bp, cat);
      for (const share of dominantShare(s)) expect(share).toBeGreaterThan(0);
    }
  });

  it("beaucoup de biomes : chacun est présent, aucun n'est perdu", () => {
    const extra = ["steppe", "marsh", "taiga", "scrub"].map((id, i) =>
      biome(
        id,
        { temperatureC: [-10 + 8 * i, 5 + 8 * i], moisture: [0.1 * i, 0.4 + 0.15 * i], altitudeM: [0, 3000] },
        [{ materialId: MOCK_CATALOG.materials[i]!.id, role: "base", slopeDeg: null, altitudeM: null, weight: 1 }],
      ),
    );
    const cat = catalog((c) => c.biomes.push(...extra));
    const bp = blueprint((b) => {
      b.climate.biomes = [
        { biomeId: "temperate_forest", weight: 2, anchor: null },
        { biomeId: "alpine_meadow", weight: 1, anchor: "north" },
        ...extra.map((e, i) => ({ biomeId: e.id, weight: 1 + i, anchor: null })),
      ];
    });
    const s = solveAll(bp, cat);
    expect(s.biomes.biomeIds).toHaveLength(6);
    for (const share of dominantShare(s)) expect(share).toBeGreaterThan(0);
    expect(splatSums(s.biomes)).toEqual([255, 255]);
  });

  it("l'ancre d'un biome l'attire dans sa portion de carte", () => {
    for (const anchor of ["north", "south", "east", "west"] as const) {
      const bp = blueprint((b) => {
        b.climate.biomes = [
          { biomeId: "temperate_forest", weight: 3, anchor: null },
          { biomeId: "alpine_meadow", weight: 1, anchor },
        ];
      });
      const { biomes } = solveAll(bp);
      const n = biomes.splatResolution;
      let inside = 0;
      let total = 0;
      for (let row = 0; row < n; row++)
        for (let col = 0; col < n; col++) {
          if (biomes.biomeMap[row * n + col] !== 1) continue;
          total++;
          const x = col / n - 0.5;
          const z = row / n - 0.5;
          const side = anchor === "north" ? -z : anchor === "south" ? z : anchor === "east" ? x : -x;
          if (side > 0) inside++;
        }
      expect(total).toBeGreaterThan(0);
      expect(inside / total, anchor).toBeGreaterThan(0.75);
    }
  });

  it("fusionne les doublons et ignore les biomes inconnus en le signalant", () => {
    const bp = blueprint((b) => {
      b.climate.biomes = [
        { biomeId: "temperate_forest", weight: 1, anchor: null },
        { biomeId: "nowhere", weight: 5, anchor: null },
        { biomeId: "temperate_forest", weight: 2, anchor: "east" },
      ];
    });
    const { biomes } = solveAll(bp);
    expect(biomes.biomeIds).toEqual(["temperate_forest"]);
    expect(biomes.biomes[0]!.weight).toBe(3);
    expect(biomes.biomes[0]!.anchor).toBe("east");
    expect(biomes.warnings.map((w) => w.code)).toContain("unknown-biome");
    expect(Array.from(new Set(biomes.biomeMap))).toEqual([0]);

    const none = solveAll(blueprint((b) => (b.climate.biomes = [{ biomeId: "nowhere", weight: 1, anchor: null }])));
    expect(none.biomes.biomeIds).toEqual(MOCK_CATALOG.biomes.map((r) => r.id));
    expect(none.biomes.warnings.map((w) => w.code)).toContain("fallback-biomes");
    expect(() => solveAll(MOCK_BLUEPRINT, catalog((c) => (c.biomes = [])))).toThrow(/aucun biome/);
  });

  it(`au-delà de ${MAX_BIOMES} biomes, les plus légers sont écartés et signalés`, () => {
    const many = Array.from({ length: MAX_BIOMES + 3 }, (_, i) =>
      biome(`b-${i}`, { temperatureC: [-50, 50], moisture: [0, 1], altitudeM: [-1000, 9000] }, [
        { materialId: "ground.grass.meadow", role: "base", slopeDeg: null, altitudeM: null, weight: 1 },
      ]),
    );
    const cat = catalog((c) => (c.biomes = many));
    const bp = blueprint((b) => (b.climate.biomes = many.map((m, i) => ({ biomeId: m.id, weight: 1 + i, anchor: null }))));
    const { biomes } = solveAll(bp, cat, 65);
    expect(biomes.biomeIds).toHaveLength(MAX_BIOMES);
    expect(biomes.biomeIds).not.toContain("b-0");
    expect(biomes.warnings.filter((w) => w.code === "too-many-biomes")).toHaveLength(3);
  });
});

// =====================================================================================
// transitions, couches, champs
// =====================================================================================

describe("transitions et carte des biomes", () => {
  it("biomeMap désigne le biome de poids doux maximal ; les poids doux somment 1", () => {
    const { biomes } = solveAll(MOCK_BLUEPRINT);
    const B = biomes.biomeIds.length;
    for (let t = 0; t < biomes.biomeMap.length; t++) {
      let sum = 0;
      let best = 0;
      for (let b = 0; b < B; b++) {
        const w = biomes.biomeWeights[t * B + b]!;
        sum += w;
        if (w > biomes.biomeWeights[t * B + best]!) best = b;
      }
      expect(Math.abs(sum - 1)).toBeLessThan(1e-5);
      expect(biomes.biomeMap[t]).toBe(best);
    }
  });

  it("les frontières sont adoucies : des texels mélangés, sans saut brutal entre voisins", () => {
    const { biomes } = solveAll(MOCK_BLUEPRINT, MOCK_CATALOG, 257);
    const n = biomes.splatResolution;
    const B = biomes.biomeIds.length;
    let mixed = 0;
    let maxJump = 0;
    for (let row = 0; row < n; row++)
      for (let col = 0; col < n; col++) {
        const t = row * n + col;
        const w = biomes.biomeWeights[t * B + 1]!;
        if (w > 0.1 && w < 0.9) mixed++;
        if (col + 1 < n) maxJump = Math.max(maxJump, Math.abs(w - biomes.biomeWeights[(t + 1) * B + 1]!));
        if (row + 1 < n) maxJump = Math.max(maxJump, Math.abs(w - biomes.biomeWeights[(t + n) * B + 1]!));
      }
    expect(mixed / (n * n)).toBeGreaterThan(0.005);
    expect(maxJump).toBeLessThan(0.6);
  });
});

describe("couches de sol", () => {
  it("une couche par matériau, tuilage du catalogue, 8 au plus", () => {
    const { biomes } = solveAll(MOCK_BLUEPRINT);
    const ids = biomes.layers.map((l) => l.materialId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(["ground.grass.meadow", "ground.forest.litter", "ground.rock.granite", "ground.dirt.packed"]);
    for (const l of biomes.layers) expect(l.tilingM).toBe(MOCK_CATALOG.materials.find((m) => m.id === l.materialId)!.tilingM);
  });

  it("au-delà de 8 matériaux, les suivants sont remplacés par la base et signalés", () => {
    const mats = Array.from({ length: 10 }, (_, i) => material(`ground.test.m${i}`));
    const rules = (from: number): BiomeRule["terrainLayers"] =>
      [0, 1, 2, 3].map((k) => ({
        materialId: mats[from + k]!.id,
        role: (["base", "slope", "wet", "peak"] as const)[k]!,
        slopeDeg: null,
        altitudeM: null,
        weight: 1,
      }));
    const climate = { temperatureC: [-50, 50] as [number, number], moisture: [0, 1] as [number, number], altitudeM: [-1000, 9000] as [number, number] };
    const cat = catalog((c) => {
      c.materials.push(...mats);
      c.biomes = [biome("a", climate, rules(0)), biome("b", climate, rules(4)), biome("c", climate, rules(6))];
    });
    const bp = blueprint((b) => (b.climate.biomes = ["a", "b", "c"].map((id) => ({ biomeId: id, weight: 1, anchor: null }))));
    const { biomes } = solveAll(bp, cat, 65);
    expect(biomes.layers).toHaveLength(8);
    expect(biomes.warnings.map((w) => w.code)).toContain("too-many-layers");
    expect(splatSums(biomes)).toEqual([255, 255]);
  });

  it("un matériau absent du catalogue est ignoré et signalé", () => {
    const cat = catalog((c) => {
      c.biomes[0]!.terrainLayers.push({ materialId: "ground.missing", role: "wet", slopeDeg: null, altitudeM: null, weight: 1 });
    });
    const { biomes } = solveAll(MOCK_BLUEPRINT, cat, 65);
    expect(biomes.layers.map((l) => l.materialId)).not.toContain("ground.missing");
    expect(biomes.warnings.map((w) => w.code)).toContain("unknown-material");
  });

  it("la roche couvre les pentes raides, l'herbe les replats ; le chemin est réservé aux routes", () => {
    const bp = blueprint((b) => {
      b.terrain.archetype = "mountains";
      b.terrain.elevationRangeM = [0, 600];
      b.climate.biomes = [{ biomeId: "temperate_forest", weight: 1, anchor: null }];
    });
    const s = solveAll(bp, MOCK_CATALOG, 129);
    const L = s.biomes.layers.length;
    const rock = s.biomes.layers.findIndex((l) => l.materialId === "ground.rock.granite");
    const path = s.biomes.layers.findIndex((l) => l.materialId === "ground.dirt.packed");
    expect(s.biomes.biomes[0]!.pathLayer).toBe(path);
    const slopes = texelSlopes(s);
    let steep = 0;
    let steepRock = 0;
    let flat = 0;
    let flatRock = 0;
    let pathWeight = 0;
    for (let t = 0; t < s.biomes.biomeMap.length; t++) {
      pathWeight += s.biomes.splat[t * L + path]!;
      const slope = slopes[t]!;
      if (slope > 34) {
        steep++;
        steepRock += s.biomes.splat[t * L + rock]!;
      } else if (slope < 8) {
        flat++;
        flatRock += s.biomes.splat[t * L + rock]!;
      }
    }
    expect(pathWeight).toBe(0);
    expect(steep).toBeGreaterThan(50);
    expect(flat).toBeGreaterThan(50);
    expect(steepRock / steep).toBeGreaterThan(200);
    expect(flatRock / flat).toBeLessThan(20);
  });

  it("le rôle « shore » borde l'eau", () => {
    const sand = material("ground.sand.beach", 4);
    const cat = catalog((c) => {
      c.materials.push(sand);
      c.biomes[0]!.terrainLayers = [
        { materialId: "ground.grass.meadow", role: "base", slopeDeg: null, altitudeM: null, weight: 1 },
        { materialId: sand.id, role: "shore", slopeDeg: null, altitudeM: null, weight: 1 },
      ];
    });
    const bp = blueprint((b) => {
      b.terrain.archetype = "island";
      b.terrain.elevationRangeM = [-30, 120];
      b.terrain.seaLevelM = 0;
      b.climate.biomes = [{ biomeId: "temperate_forest", weight: 1, anchor: null }];
    });
    const s = solveAll(bp, cat, 129);
    const L = s.biomes.layers.length;
    const k = s.biomes.layers.findIndex((l) => l.materialId === sand.id);
    const n = s.biomes.splatResolution;
    const wd = s.biomes.waterDistance;
    const last = wd.cols - 1;
    let near = 0;
    let nearSand = 0;
    let far = 0;
    let farSand = 0;
    for (let row = 0; row < n; row++)
      for (let col = 0; col < n; col++) {
        const d = wd.sampleGrid(((col + 0.5) / n) * last, ((row + 0.5) / n) * last);
        const w = s.biomes.splat[(row * n + col) * L + k]!;
        if (d > 0 && d < 3) {
          near++;
          nearSand += w;
        } else if (d > 40) {
          far++;
          farSand += w;
        }
      }
    expect(nearSand / near).toBeGreaterThan(150);
    expect(farSand / Math.max(1, far)).toBe(0);
  });

  // ---- lot R2 : sols pilotés par le relief
  describe("lot R2 : roche, éboulis et lit d'après le relief", () => {
    const screeMat = material("ground.rock.scree", 3);
    const bedMat = material("ground.river.pebbles", 2.9);
    const cat = catalog((c) => {
      c.materials.push(screeMat, bedMat);
      c.biomes[0]!.terrainLayers = [
        { materialId: "ground.grass.meadow", role: "base", slopeDeg: null, altitudeM: null, weight: 1 },
        { materialId: "ground.rock.granite", role: "slope", slopeDeg: [30, 90], altitudeM: null, weight: 1 },
        { materialId: screeMat.id, role: "scree", slopeDeg: null, altitudeM: null, weight: 1 },
        { materialId: bedMat.id, role: "bed", slopeDeg: null, altitudeM: null, weight: 1 },
      ];
    });
    const bp = blueprint((b) => {
      b.terrain.archetype = "mountains";
      b.terrain.elevationRangeM = [0, 500];
      b.terrain.erosion = 0.8;
      b.climate.biomes = [{ biomeId: "temperate_forest", weight: 1, anchor: null }];
    });
    const s = solveAll(bp, cat, 129);
    const L = s.biomes.layers.length;
    const k = (id: string) => s.biomes.layers.findIndex((l) => l.materialId === id);
    const n = s.biomes.splatResolution;
    const last = s.hydro.heights.cols - 1;
    /** Valeur d'un champ aux sommets, au plus proche du centre du texel. */
    const at = (field: ArrayLike<number>, t: number) => {
      const row = Math.floor(t / n);
      const col = t - row * n;
      return field[Math.round(((row + 0.5) / n) * last) * (last + 1) + Math.round(((col + 0.5) / n) * last)] as number;
    };
    /** Plus grande valeur d'un champ sur les sommets voisins du texel (ceux de son interpolation bilinéaire). */
    const around = (field: ArrayLike<number>, t: number) => {
      const row = Math.floor(t / n);
      const col = t - row * n;
      const gz = ((row + 0.5) / n) * last;
      const gx = ((col + 0.5) / n) * last;
      let m = 0;
      for (const r of [Math.floor(gz), Math.ceil(gz)]) for (const c of [Math.floor(gx), Math.ceil(gx)]) m = Math.max(m, field[r * (last + 1) + c] as number);
      return m;
    };

    it("les éboulis suivent les dépôts du glissement thermique, et seulement eux", () => {
      const scree = k(screeMat.id);
      let thick = 0;
      let thickW = 0;
      let none = 0;
      let noneW = 0;
      for (let t = 0; t < n * n; t++) {
        const d = at(s.terrain.scree, t);
        const w = s.biomes.splat[t * L + scree]!;
        if (d > 0.5) {
          thick++;
          thickW += w;
        } else if (around(s.terrain.scree, t) === 0) {
          none++;
          noneW += w;
        }
      }
      expect(thick).toBeGreaterThan(20);
      expect(thickW / thick).toBeGreaterThan(150);
      expect(none).toBeGreaterThan(100);
      expect(noneW).toBe(0);
    });

    it("la roche à nu de l'érosion est peinte en roche ; une pente couverte d'éboulis ne l'est pas", () => {
      const rock = k("ground.rock.granite");
      const scree = k(screeMat.id);
      let bare = 0;
      let bareW = 0;
      let buried = 0;
      let buriedRock = 0;
      let buriedScree = 0;
      for (let t = 0; t < n * n; t++) {
        const r = at(s.terrain.rock, t);
        const d = at(s.terrain.scree, t);
        if (r > 0.9 && d === 0) {
          bare++;
          bareW += s.biomes.splat[t * L + rock]!;
        } else if (d > 0.5) {
          buried++;
          buriedRock += s.biomes.splat[t * L + rock]!;
          buriedScree += s.biomes.splat[t * L + scree]!;
        }
      }
      expect(bare).toBeGreaterThan(10);
      expect(bareW / bare).toBeGreaterThan(150);
      expect(buriedScree / buried).toBeGreaterThan(4 * (buriedRock / buried));
    });

    it("le lit garnit l'eau libre et s'arrête à quelques mètres", () => {
      const bed = k(bedMat.id);
      const wd = s.biomes.waterDistance;
      let wet = 0;
      let wetW = 0;
      let dry = 0;
      let dryW = 0;
      for (let t = 0; t < n * n; t++) {
        const row = Math.floor(t / n);
        const col = t - row * n;
        const d = wd.sampleGrid(((col + 0.5) / n) * last, ((row + 0.5) / n) * last);
        const w = s.biomes.splat[t * L + bed]!;
        if (d < 0.3) {
          wet++;
          wetW += w;
        } else if (d > 8) {
          dry++;
          dryW += w;
        }
      }
      expect(wet).toBeGreaterThan(5);
      expect(wetW / wet).toBeGreaterThan(150);
      // au plus une unité d'arrondi çà et là (quantification à 255)
      expect(dryW / dry).toBeLessThan(0.05);
    });

    it("déterministe, et sans effet sur un biome qui ne demande ni éboulis ni lit", () => {
      expect(solveAll(bp, cat, 129).biomes.splat).toEqual(s.biomes.splat);
      const plain = solveAll(bp, MOCK_CATALOG, 129);
      expect(plain.biomes.layers.map((l) => l.materialId)).not.toContain(screeMat.id);
    });
  });
});

describe("champs climatiques", () => {
  it("la température baisse avec l'altitude ; les versants au soleil sont plus chauds", () => {
    const bp = blueprint((b) => {
      b.terrain.archetype = "mountains";
      b.terrain.elevationRangeM = [0, 1500];
    });
    const s = solveAll(bp, MOCK_CATALOG, 129);
    const h = s.hydro.heights.data;
    const T = s.biomes.temperature.data;
    const idx = Array.from(h.keys()).sort((a, b) => h[a]! - h[b]! || a - b);
    const tenth = Math.floor(idx.length / 10);
    const mean = (ids: number[]) => ids.reduce((a, i) => a + T[i]!, 0) / ids.length;
    const meanH = (ids: number[]) => ids.reduce((a, i) => a + h[i]!, 0) / ids.length;
    // gradient mesuré entre le dixième le plus bas et le plus haut : ≈ 6,5 °C/km, l'exposition en plus ou en moins
    const lapse = (mean(idx.slice(0, tenth)) - mean(idx.slice(-tenth))) / ((meanH(idx.slice(-tenth)) - meanH(idx.slice(0, tenth))) / 1000);
    expect(lapse).toBeGreaterThan(5);
    expect(lapse).toBeLessThan(8);

    const exposure = (lat: number) => {
      const r = solveAll(blueprint((b) => {
        b.terrain.archetype = "mountains";
        b.terrain.elevationRangeM = [0, 600];
        b.lighting.latitudeDeg = lat;
      }), MOCK_CATALOG, 129);
      const f = r.hydro.heights;
      const g: [number, number] = [0, 0];
      let south = 0;
      let ns = 0;
      let north = 0;
      let nn = 0;
      for (let row = 1; row < f.rows - 1; row++)
        for (let col = 1; col < f.cols - 1; col++) {
          f.gradientAt(col, row, g);
          const i = row * f.cols + col;
          const corrected = r.biomes.temperature.data[i]! + 0.0065 * f.data[i]!;
          if (g[1] < -0.3) {
            south += corrected; // pente qui descend vers +Z : versant exposé au Sud
            ns++;
          } else if (g[1] > 0.3) {
            north += corrected;
            nn++;
          }
        }
      return south / ns - north / nn;
    };
    expect(exposure(45)).toBeGreaterThan(1);
    expect(exposure(-45)).toBeLessThan(-1);
  });

  it("l'humidité est plus forte près de l'eau ; la distance à l'eau est nulle sur l'eau", () => {
    const s = solveAll(MOCK_BLUEPRINT, MOCK_CATALOG, 257);
    const M = s.biomes.moisture.data;
    const D = s.biomes.waterDistance.data;
    let near = 0;
    let nn = 0;
    let far = 0;
    let nf = 0;
    for (let i = 0; i < M.length; i++) {
      expect(M[i]).toBeGreaterThanOrEqual(0);
      expect(M[i]).toBeLessThanOrEqual(1);
      if (s.hydro.waterMask[i] !== 0) expect(D[i]).toBe(0);
      if (D[i]! > 0 && D[i]! < 20) {
        near += M[i]!;
        nn++;
      } else if (D[i]! > 200) {
        far += M[i]!;
        nf++;
      }
    }
    expect(near / nn).toBeGreaterThan(far / nf + 0.1);
  });

  it("le niveau qualitatif déplace les champs", () => {
    const mean = (f: Float32Array) => f.reduce((a, b) => a + b, 0) / f.length;
    const cold = solveAll(blueprint((b) => (b.climate.temperature = "very_low")), MOCK_CATALOG, 65).biomes;
    const hot = solveAll(blueprint((b) => (b.climate.temperature = "very_high")), MOCK_CATALOG, 65).biomes;
    expect(mean(hot.temperature.data) - mean(cold.temperature.data)).toBeGreaterThan(25);
    const dry = solveAll(blueprint((b) => (b.climate.humidity = "very_low")), MOCK_CATALOG, 65).biomes;
    const wet = solveAll(blueprint((b) => (b.climate.humidity = "very_high")), MOCK_CATALOG, 65).biomes;
    expect(mean(wet.moisture.data)).toBeGreaterThan(mean(dry.moisture.data) + 0.3);
  });
});

// =====================================================================================
// conformité et déterminisme
// =====================================================================================

describe("sortie conforme et déterministe", () => {
  it("forme un `Terrain` valide pour TerrainSchema", () => {
    const { terrain, hydro, biomes } = solveAll(MOCK_BLUEPRINT, MOCK_CATALOG, 257);
    const [minH, maxH] = hydro.heights.minMax();
    const parsed = TerrainSchema.safeParse({
      sizeM: terrain.sizeM,
      resolution: terrain.resolution,
      heights: hydro.heights.data,
      minHeightM: minH,
      maxHeightM: maxH,
      seaLevelM: terrain.seaLevelM,
      layers: biomes.layers,
      splatResolution: biomes.splatResolution,
      splat: biomes.splat,
      biomeIds: biomes.biomeIds,
      biomeMap: biomes.biomeMap,
    });
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    for (const v of biomes.biomeMap) expect(v).toBeLessThan(biomes.biomeIds.length);
  });

  it("deux exécutions donnent les mêmes octets ; ni Math.random ni l'horloge", () => {
    const random = vi.spyOn(Math, "random");
    const now = vi.spyOn(Date, "now");
    const a = solveAll(MOCK_BLUEPRINT, MOCK_CATALOG, 257).biomes;
    const b = solveAll(MOCK_BLUEPRINT, MOCK_CATALOG, 257).biomes;
    expect(random).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
    expect(Buffer.from(a.splat).equals(Buffer.from(b.splat))).toBe(true);
    expect(Buffer.from(a.biomeMap).equals(Buffer.from(b.biomeMap))).toBe(true);
    expect(Buffer.from(a.biomeWeights.buffer).equals(Buffer.from(b.biomeWeights.buffer))).toBe(true);
    expect(Buffer.from(a.temperature.data.buffer).equals(Buffer.from(b.temperature.data.buffer))).toBe(true);
    expect(JSON.stringify(a.biomes.map((x) => [x.rule.id, x.coverage, x.targetShare]))).toBe(JSON.stringify(b.biomes.map((x) => [x.rule.id, x.coverage, x.targetShare])));
  });

  // Budget en temps CPU du fil, multiplié par ≈ 3 sous la charge de la suite parallèle (D-019) : ≈ 0,42 s seul
  // depuis R2 (aire drainée et TWI, D-020 ; l'aire est reprise par les masques, le solveur n'y perd rien).
  it("513² : biomes et sols en moins d'une seconde et demie", () => {
    const terrain = solveTerrain(MOCK_BLUEPRINT, { resolution: 513 });
    const hydro = solveHydrology(terrain, MOCK_BLUEPRINT);
    const elapsed = cpuTimer();
    const biomes = solveBiomes(MOCK_BLUEPRINT, MOCK_CATALOG, terrain, hydro);
    const ms = elapsed();
    expect(biomes.splatResolution).toBe(512);
    expect(ms).toBeLessThan(1500);
  });
});
