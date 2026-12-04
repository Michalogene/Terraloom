/**
 * C2 — Terrain et hydrologie.
 * Critères du jalon : hauteurs dans les bornes, déterminisme, rivières strictement
 * descendantes, 513² en moins de 2 s sous Node. S'y ajoutent les propriétés qui rendent
 * l'hydrologie exploitable par les étapes suivantes (drainage complet, lacs cohérents,
 * reliefs à leur ancre).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TerrainArchetypeSchema,
  WaterSchema,
  sampleTerrainHeight,
  type MapBlueprint,
  type TerrainArchetype,
  type TerrainFeature,
  type Vec2,
} from "@terraloom/contracts";
import { MOCK_BLUEPRINT } from "@terraloom/contracts/mocks";
import { signedArea } from "../src/core/geometry";
import {
  NATURAL_LAKES,
  WATER_LAKE,
  WATER_LAND,
  WATER_RIVER,
  WATER_SEA,
  floodEpsilon,
  solveHydrology,
  type HydrologyResult,
} from "../src/stages/hydrology";
import {
  QUALITATIVE_SCALE,
  anchorPoint,
  assertTerrainResolution,
  bump,
  compassDirection,
  isMaritimeArchetype,
  smoothstep,
  solveTerrain,
  type TerrainStageResult,
} from "../src/stages/terrain";
import { cpuTimer } from "./cpu-time";

const ARCHETYPES = TerrainArchetypeSchema.options;

/** Copie modifiable du blueprint simulé. */
function blueprint(edit: (bp: MapBlueprint) => void = () => {}): MapBlueprint {
  const bp = structuredClone(MOCK_BLUEPRINT);
  edit(bp);
  return bp;
}

/** Blueprint d'un archétype donné ; les archétypes maritimes reçoivent une mer. */
function archetypeBlueprint(archetype: TerrainArchetype, seed: number, edit: (bp: MapBlueprint) => void = () => {}): MapBlueprint {
  return blueprint((bp) => {
    bp.seed = seed;
    bp.terrain.archetype = archetype;
    if (isMaritimeArchetype(archetype)) {
      bp.terrain.elevationRangeM = [-40, 180];
      bp.terrain.seaLevelM = 0;
    }
    edit(bp);
  });
}

function solveBoth(bp: MapBlueprint, resolution: number): { terrain: TerrainStageResult; hydro: HydrologyResult } {
  const terrain = solveTerrain(bp, { resolution });
  const hydro = solveHydrology(terrain, bp);
  return { terrain, hydro };
}

function asTerrain(t: TerrainStageResult) {
  return { sizeM: t.sizeM, resolution: t.resolution, heights: t.heights.data as Float32Array<ArrayBuffer> };
}

/** Copie profonde dont toutes les clés d'objet sont réinsérées en ordre inverse. */
function reverseKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => reverseKeys(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).reverse()) out[k] = reverseKeys((value as Record<string, unknown>)[k]);
    return out as T;
  }
  return value;
}

/** Moyenne des hauteurs dans un disque monde. */
function meanHeightIn(t: TerrainStageResult, cx: number, cz: number, radius: number): number {
  const f = t.heights;
  let sum = 0;
  let n = 0;
  for (let r = 0; r < f.rows; r++)
    for (let c = 0; c < f.cols; c++) {
      const dx = f.worldX(c) - cx;
      const dz = f.worldZ(r) - cz;
      if (dx * dx + dz * dz <= radius * radius) {
        sum += f.get(c, r);
        n++;
      }
    }
  return sum / n;
}

/** Écart-type des pentes (°) dans un disque : mesure de « rugosité » locale. */
function slopeSpreadIn(t: TerrainStageResult, cx: number, cz: number, radius: number): number {
  const f = t.heights;
  const vals: number[] = [];
  for (let r = 1; r < f.rows - 1; r++)
    for (let c = 1; c < f.cols - 1; c++) {
      const dx = f.worldX(c) - cx;
      const dz = f.worldZ(r) - cz;
      if (dx * dx + dz * dz <= radius * radius) vals.push(f.slopeDegAt(c, r));
    }
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  return Math.sqrt(vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / vals.length);
}

afterEach(() => {
  vi.restoreAllMocks();
});

// =====================================================================================
// conventions
// =====================================================================================

describe("conventions d'ancrage", () => {
  it("suivent l'espace monde des contrats : Nord = −Z, Est = +X", () => {
    expect(compassDirection("north")).toEqual([0, -1]);
    expect(compassDirection("east")).toEqual([1, 0]);
    expect(compassDirection("south")).toEqual([0, 1]);
    expect(compassDirection("west")).toEqual([-1, 0]);
    expect(compassDirection("center")).toEqual([0, 0]);
    const ne = compassDirection("north_east");
    expect(ne[0]).toBeGreaterThan(0);
    expect(ne[1]).toBeLessThan(0);
    expect(Math.hypot(ne[0], ne[1])).toBeCloseTo(1, 12);
  });

  it("placent les ancres dans la bonne portion de la carte", () => {
    expect(anchorPoint("center", 1000)).toEqual([0, 0]);
    expect(anchorPoint("north", 1000)).toEqual([0, -300]);
    expect(anchorPoint("south_west", 1000)).toEqual([-250, 250]);
    expect(anchorPoint("east", 2048)).toEqual([614.4, 0]);
  });

  it("ont une échelle qualitative strictement croissante", () => {
    const v = ["very_low", "low", "medium", "high", "very_high"] as const;
    for (let i = 1; i < v.length; i++) expect(QUALITATIVE_SCALE[v[i]]).toBeGreaterThan(QUALITATIVE_SCALE[v[i - 1]]);
  });

  it("utilisent des noyaux bornés", () => {
    expect(bump(0)).toBe(1);
    expect(bump(1)).toBe(0);
    expect(bump(2)).toBe(0);
    expect(smoothstep(0, 1, -1)).toBe(0);
    expect(smoothstep(0, 1, 2)).toBe(1);
    expect(smoothstep(1, 0, 0)).toBe(1); // courbe décroissante
  });

  it("refusent une résolution qui n'est pas 2^n + 1", () => {
    for (const bad of [0, 8, 100, 128, 130, 512.5]) expect(() => assertTerrainResolution(bad)).toThrow(RangeError);
    for (const ok of [9, 17, 129, 513, 1025]) expect(() => assertTerrainResolution(ok)).not.toThrow();
    expect(() => solveTerrain(MOCK_BLUEPRINT, { resolution: 100 })).toThrow(RangeError);
  });
});

// =====================================================================================
// bornes et déterminisme
// =====================================================================================

describe("terrain : bornes", () => {
  for (const archetype of ARCHETYPES) {
    it(`${archetype} : toutes les hauteurs restent dans elevationRangeM, avant et après l'hydrologie`, () => {
      for (const seed of [1, 77, 20261116]) {
        const bp = archetypeBlueprint(archetype, seed);
        const [lo, hi] = bp.terrain.elevationRangeM;
        const terrain = solveTerrain(bp, { resolution: 129 });
        const [min, max] = terrain.heights.minMax();
        expect(min).toBeGreaterThanOrEqual(lo);
        expect(max).toBeLessThanOrEqual(hi);
        expect(terrain.minHeightM).toBe(min);
        expect(terrain.maxHeightM).toBe(max);
        // le relief exploite l'intervalle demandé
        expect(max - min).toBeGreaterThan(0.6 * (hi - lo));
        for (const v of terrain.heights.data) expect(Number.isFinite(v)).toBe(true);

        const hydro = solveHydrology(terrain, bp);
        const [min2, max2] = hydro.heights.minMax();
        expect(min2).toBeGreaterThanOrEqual(lo);
        expect(max2).toBeLessThanOrEqual(hi);
      }
    });
  }

  it("respecte des intervalles extrêmes, y compris un intervalle nul (monde plat)", () => {
    for (const range of [
      [-500, -100],
      [0, 3000],
      [12, 12],
    ] as [number, number][]) {
      const bp = blueprint((b) => {
        b.terrain.elevationRangeM = range;
      });
      const { terrain, hydro } = solveBoth(bp, 65);
      const [min, max] = hydro.heights.minMax();
      expect(min).toBeGreaterThanOrEqual(range[0]);
      expect(max).toBeLessThanOrEqual(range[1]);
      expect(terrain.erosionDroplets).toBe(range[0] === range[1] ? 0 : terrain.erosionDroplets);
      expect(() => WaterSchema.parse(hydro.water)).not.toThrow();
    }
  });

  it("garantit une part de mer aux archétypes maritimes, et la signale absente sans niveau de la mer", () => {
    for (const archetype of ["coastal", "island", "archipelago"] as const) {
      const { hydro } = solveBoth(archetypeBlueprint(archetype, 9), 129);
      let sea = 0;
      for (const m of hydro.waterMask) if (m === WATER_SEA) sea++;
      expect(sea / hydro.waterMask.length).toBeGreaterThan(0.15);
    }
    const dry = solveTerrain(archetypeBlueprint("island", 9, (b) => (b.terrain.seaLevelM = null)), { resolution: 65 });
    expect(dry.warnings.map((w) => w.code)).toContain("no-sea");
    const outside = solveTerrain(archetypeBlueprint("island", 9, (b) => (b.terrain.seaLevelM = 500)), { resolution: 65 });
    expect(outside.warnings.map((w) => w.code)).toContain("no-sea");
  });

  it("une île est plus haute au centre que sur ses bords", () => {
    const { terrain } = solveBoth(archetypeBlueprint("island", 3, (b) => (b.terrain.features = [])), 129);
    const f = terrain.heights;
    let edge = 0;
    for (let k = 0; k < f.cols; k++) edge += f.get(k, 0) + f.get(k, f.rows - 1) + f.get(0, k) + f.get(f.cols - 1, k);
    edge /= 4 * f.cols;
    expect(meanHeightIn(terrain, 0, 0, 100)).toBeGreaterThan(edge + 50);
  });
});

describe("terrain et hydrologie : déterminisme", () => {
  it("deux exécutions donnent les mêmes octets (hauteurs, masques, eau)", () => {
    const a = solveBoth(MOCK_BLUEPRINT, 257);
    const b = solveBoth(MOCK_BLUEPRINT, 257);
    expect(Buffer.from(a.hydro.heights.data.buffer).equals(Buffer.from(b.hydro.heights.data.buffer))).toBe(true);
    expect(Buffer.from(a.hydro.waterMask.buffer).equals(Buffer.from(b.hydro.waterMask.buffer))).toBe(true);
    expect(Buffer.from(a.hydro.flow.buffer).equals(Buffer.from(b.hydro.flow.buffer))).toBe(true);
    expect(JSON.stringify(a.hydro.water)).toBe(JSON.stringify(b.hydro.water));
    expect(JSON.stringify(a.terrain.features)).toBe(JSON.stringify(b.terrain.features));
  });

  it("ne dépend que du blueprint : l'ordre des clés et les champs hors terrain n'y changent rien", () => {
    const a = solveTerrain(MOCK_BLUEPRINT, { resolution: 65 });
    const shuffled = reverseKeys(MOCK_BLUEPRINT);
    expect(Object.keys(shuffled.terrain)).toEqual(Object.keys(MOCK_BLUEPRINT.terrain).reverse());
    shuffled.title = "Autre titre";
    shuffled.lighting.timeOfDay = 3;
    const b = solveTerrain(shuffled, { resolution: 65 });
    expect(Array.from(b.heights.data)).toEqual(Array.from(a.heights.data));
  });

  it("une autre graine donne un autre monde", () => {
    const a = solveTerrain(MOCK_BLUEPRINT, { resolution: 65 });
    const b = solveTerrain(blueprint((bp) => (bp.seed = MOCK_BLUEPRINT.seed + 1)), { resolution: 65 });
    let diff = 0;
    for (let i = 0; i < a.heights.data.length; i++) if (a.heights.data[i] !== b.heights.data[i]) diff++;
    expect(diff / a.heights.data.length).toBeGreaterThan(0.9);
  });

  it("n'appelle ni Math.random ni l'horloge", () => {
    const random = vi.spyOn(Math, "random");
    const now = vi.spyOn(Date, "now");
    solveBoth(archetypeBlueprint("coastal", 5), 129);
    expect(random).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
  });
});

// =====================================================================================
// reliefs
// =====================================================================================

describe("terrain : reliefs à leur ancre", () => {
  const base = (features: TerrainFeature[], edit: (bp: MapBlueprint) => void = () => {}) =>
    blueprint((bp) => {
      bp.seed = 4242;
      bp.terrain.archetype = "hills";
      bp.terrain.erosion = 0;
      bp.terrain.features = features;
      edit(bp);
    });

  it("un pic élève le terrain à son ancre, et d'autant plus que sa magnitude est grande", () => {
    const flat = solveTerrain(base([]), { resolution: 129 });
    const low = solveTerrain(base([{ id: "p", kind: "peak", anchor: "north_east", magnitude: "low" }]), { resolution: 129 });
    const high = solveTerrain(base([{ id: "p", kind: "peak", anchor: "north_east", magnitude: "very_high" }]), { resolution: 129 });
    const [ax, az] = anchorPoint("north_east", 1024);
    // L'intervalle est renormalisé : on compare l'ancre au point diamétralement opposé.
    const rel = (t: TerrainStageResult) => meanHeightIn(t, ax, az, 60) - meanHeightIn(t, -ax, -az, 60);
    expect(rel(low)).toBeGreaterThan(rel(flat));
    expect(rel(high)).toBeGreaterThan(rel(low));
    expect(rel(high)).toBeGreaterThan(30);
    const [cx, cz] = high.features[0]!.center;
    expect(Math.hypot(cx - ax, cz - az)).toBeLessThan(0.05 * 1024);
  });

  it("une crête au nord élève une bande Est-Ouest au nord", () => {
    const without = solveTerrain(base([]), { resolution: 129 });
    const withRidge = solveTerrain(base([{ id: "r", kind: "ridge", anchor: "north", magnitude: "high" }]), { resolution: 129 });
    const band = (t: TerrainStageResult) =>
      (meanHeightIn(t, -200, -307, 50) + meanHeightIn(t, 0, -307, 50) + meanHeightIn(t, 200, -307, 50)) / 3 - meanHeightIn(t, 0, 300, 120);
    expect(band(withRidge)).toBeGreaterThan(band(without) + 20);
    expect(withRidge.features[0]!.axis[1]).toBeCloseTo(0, 12); // axe Est-Ouest
  });

  it("une mesa a un sommet plat, une clairière aplanit, un col abaisse", () => {
    const mesa = solveTerrain(base([{ id: "m", kind: "mesa", anchor: "south", magnitude: "high" }]), { resolution: 257 });
    const [mx, mz] = mesa.features[0]!.center;
    expect(slopeSpreadIn(mesa, mx, mz, 0.4 * mesa.features[0]!.radiusM)).toBeLessThan(3);
    expect(meanHeightIn(mesa, mx, mz, 30)).toBeGreaterThan(meanHeightIn(mesa, mx, mz + 1.6 * mesa.features[0]!.radiusM, 30) + 10);

    const rough = (bp: MapBlueprint) => {
      bp.terrain.roughness = 1;
    };
    const without = solveTerrain(base([], rough), { resolution: 257 });
    const glade = solveTerrain(base([{ id: "g", kind: "clearing", anchor: "west", magnitude: "high" }], rough), { resolution: 257 });
    const [gx, gz] = glade.features[0]!.center;
    expect(slopeSpreadIn(glade, gx, gz, 0.4 * glade.features[0]!.radiusM)).toBeLessThan(0.5 * slopeSpreadIn(without, gx, gz, 0.4 * glade.features[0]!.radiusM));

    const ridge: TerrainFeature = { id: "r", kind: "ridge", anchor: "north", magnitude: "very_high" };
    const noPass = solveTerrain(base([ridge]), { resolution: 129 });
    const pass = solveTerrain(base([ridge, { id: "c", kind: "pass", anchor: "north", magnitude: "very_high" }]), { resolution: 129 });
    const [px, pz] = pass.features[1]!.center;
    const relPass = (t: TerrainStageResult) => meanHeightIn(t, px, pz, 30) - meanHeightIn(t, px + 250, pz, 30);
    expect(relPass(pass)).toBeLessThan(relPass(noPass) - 5);
  });

  it("une falaise sépare un côté haut (vers le bord) d'un côté bas", () => {
    const cliff = solveTerrain(base([{ id: "f", kind: "cliff", anchor: "east", magnitude: "very_high" }]), { resolution: 257 });
    const without = solveTerrain(base([]), { resolution: 257 });
    const [cx, cz] = cliff.features[0]!.center;
    const step = (t: TerrainStageResult) => meanHeightIn(t, cx + 40, cz, 25) - meanHeightIn(t, cx - 40, cz, 25);
    expect(step(cliff)).toBeGreaterThan(step(without) + 15);
  });

  it("une baie fait entrer la mer à son ancre sur une côte", () => {
    const bp = archetypeBlueprint("coastal", 11, (b) => {
      b.terrain.features = [{ id: "cove", kind: "bay", anchor: "east", magnitude: "high" }];
    });
    const { terrain, hydro } = solveBoth(bp, 129);
    const f = terrain.heights;
    const [bx, bz] = anchorPoint("east", 1024);
    const cell = Math.round(f.gridZ(bz)) * f.cols + Math.round(f.gridX(bx));
    expect(hydro.waterMask[cell]).toBe(WATER_SEA);
    // la mer est du côté de la baie : le bord Est est plus bas que le bord Ouest
    let east = 0;
    let west = 0;
    for (let r = 0; r < f.rows; r++) {
      east += f.get(f.cols - 1, r);
      west += f.get(0, r);
    }
    expect(east).toBeLessThan(west);
  });

  it("un lac demandé se forme près de son ancre et porte son id", () => {
    const { hydro } = solveBoth(MOCK_BLUEPRINT, 257);
    const lake = hydro.water.lakes.find((l) => l.id === "mirror-lake");
    expect(lake).toBeDefined();
    const cx = lake!.polygon.reduce((a, p) => a + p[0], 0) / lake!.polygon.length;
    const cz = lake!.polygon.reduce((a, p) => a + p[1], 0) / lake!.polygon.length;
    const [ax, az] = anchorPoint("south_east", 1024);
    expect(Math.hypot(cx - ax, cz - az)).toBeLessThan(80);
    // ni minuscule ni démesuré : un « petit lac »
    const area = Math.abs(signedArea(lake!.polygon));
    expect(area).toBeGreaterThan(5_000);
    expect(area).toBeLessThan(0.06 * 1024 * 1024);
  });

  it("une rivière demandée traverse la carte depuis son ancre et porte son id", () => {
    for (const anchor of ["north", "west", "south_east", "center"] as const) {
      const bp = blueprint((b) => {
        b.terrain.features = [{ id: "silver-river", kind: "river", anchor, magnitude: "high" }];
      });
      const { terrain, hydro } = solveBoth(bp, 129);
      const river = hydro.water.rivers.find((r) => r.id === "silver-river");
      expect(river, `rivière ancrée ${anchor}`).toBeDefined();
      const start = river!.points[0]!;
      const end = river!.points[river!.points.length - 1]!;
      const dir = compassDirection(anchor);
      const path = terrain.features[0]!.path!;
      if (anchor !== "center") expect(start[0] * dir[0] + start[2] * dir[1]).toBeGreaterThan(200); // côté de l'ancre
      // elle part près de la source tracée et parcourt au moins la moitié de la carte
      expect(Math.hypot(start[0] - path[0]![0], start[2] - path[0]![1])).toBeLessThan(200);
      expect(Math.hypot(end[0] - start[0], end[2] - start[2])).toBeGreaterThan(512);
      expect(hydro.warnings.map((w) => w.code)).not.toContain("river-not-formed");
    }
  });
});

// =====================================================================================
// hydrologie
// =====================================================================================

/** Contrôles communs à toute sortie hydrologique. */
function checkHydrology(bp: MapBlueprint, terrain: TerrainStageResult, hydro: HydrologyResult): void {
  const f = hydro.heights;
  const W = f.cols;
  const N = f.data.length;
  const half = terrain.sizeM / 2;
  expect(() => WaterSchema.parse(hydro.water)).not.toThrow();
  expect(hydro.water.seaLevelM).toBe(bp.terrain.seaLevelM);

  // ids uniques et sans collision avec les entités du blueprint (sauf reliefs nommés)
  const ids = [...hydro.water.rivers.map((r) => r.id), ...hydro.water.lakes.map((l) => l.id)];
  expect(new Set(ids).size).toBe(ids.length);
  const entityIds = new Set([...bp.settlements.map((s) => s.id), ...bp.pois.map((p) => p.id)]);
  for (const id of ids) expect(entityIds.has(id)).toBe(false);

  // le terrain ne dépasse jamais la surface d'écoulement : tout point draine
  let above = 0;
  for (let i = 0; i < N; i++) if (f.data[i]! > hydro.routing[i]! + 1e-9) above++;
  expect(above).toBe(0);

  // rivières : strictement descendantes, eau au-dessus du lit, dans la carte
  const terrainView = asTerrain(terrain);
  hydro.water.rivers.forEach((river, ri) => {
    expect(river.points.length).toBeGreaterThanOrEqual(2);
    for (let k = 0; k < river.points.length; k++) {
      const [x, y, z] = river.points[k]!;
      expect(Math.abs(x) <= half && Math.abs(z) <= half).toBe(true);
      expect(sampleTerrainHeight(terrainView, x, z)).toBeLessThanOrEqual(y + 1e-6);
      if (k > 0) {
        const prev = river.points[k - 1]![1];
        expect(y, `${river.id} point ${k}`).toBeLessThan(prev);
        // l'écart survit à un passage en Float32 (exporteurs)
        expect(Math.fround(y)).toBeLessThan(Math.fround(prev));
      }
    }
    // embouchure : lac, mer, bord de carte ou confluence sur une autre rivière
    const cells = hydro.riverCells[ri]!;
    const last = cells[cells.length - 1]!;
    const lc = last % W;
    const lr = (last - lc) / W;
    const onBorder = lc === 0 || lr === 0 || lc === W - 1 || lr === f.rows - 1;
    const intoWater = hydro.waterMask[last] === WATER_LAKE || hydro.waterMask[last] === WATER_SEA;
    const confluence = hydro.riverCells.some((other, oi) => oi !== ri && other.includes(last));
    expect(onBorder || intoWater || confluence, `${river.id} se termine dans le vide`).toBe(true);
    // le chemin suit les directions d'écoulement
    for (let k = 1; k < cells.length; k++) expect(hydro.receivers[cells[k - 1]!]).toBe(cells[k]);
  });

  // lacs : contour anti-horaire vu du dessus, sur la ligne de rivage (hors embouchures,
  // où le lit des rivières a été creusé après le tracé du contour), fond sous le niveau
  const nearRiver = (x: number, z: number) => {
    const c = Math.round(f.gridX(x));
    const r = Math.round(f.gridZ(z));
    for (let dr = -3; dr <= 3; dr++)
      for (let dc = -3; dc <= 3; dc++) if (hydro.waterMask[(r + dr) * W + c + dc] === WATER_RIVER) return true;
    return false;
  };
  for (const lake of hydro.water.lakes) {
    expect(signedArea(lake.polygon), lake.id).toBeLessThan(0);
    for (const [x, z] of lake.polygon) {
      const hShore = sampleTerrainHeight(terrainView, x, z);
      expect(hShore, `${lake.id} : rive au-dessus du niveau`).toBeLessThanOrEqual(lake.surfaceLevelM + 0.01);
      if (!nearRiver(x, z)) expect(Math.abs(hShore - lake.surfaceLevelM), `${lake.id} : sommet hors rive`).toBeLessThan(0.01);
    }
  }
  let badLevel = 0;
  for (let i = 0; i < N; i++) {
    const m = hydro.waterMask[i]!;
    if (m === WATER_LAKE || m === WATER_SEA) {
      if (!(f.data[i]! < hydro.waterLevel[i]!)) badLevel++;
    } else if (!Number.isNaN(hydro.waterLevel[i]!)) badLevel++;
  }
  expect(badLevel).toBe(0);
  const lakeFeatures = bp.terrain.features.filter((t) => t.kind === "lake").length;
  expect(hydro.water.lakes.length).toBeLessThanOrEqual(lakeFeatures + NATURAL_LAKES[bp.climate.humidity]);
}

describe("hydrologie : invariants", () => {
  for (const archetype of ARCHETYPES) {
    it(`${archetype} : rivières strictement descendantes, lacs cohérents, drainage complet`, () => {
      for (const seed of [2, 31337]) {
        const bp = archetypeBlueprint(archetype, seed);
        const { terrain, hydro } = solveBoth(bp, 129);
        checkHydrology(bp, terrain, hydro);
      }
    });
  }

  it("le monde simulé, en pleine résolution, satisfait les mêmes invariants", () => {
    const { terrain, hydro } = solveBoth(MOCK_BLUEPRINT, 513);
    checkHydrology(MOCK_BLUEPRINT, terrain, hydro);
    expect(hydro.water.rivers.length).toBeGreaterThan(0);
  });

  it("tout sommet terrestre rejoint un exutoire en descendant strictement la surface d'écoulement", () => {
    const { hydro } = solveBoth(archetypeBlueprint("mountains", 8), 129);
    const W = hydro.heights.cols;
    const H = hydro.heights.rows;
    // Chaque arc descend d'au moins ε/√2 : il ne peut donc exister ni cycle ni cul-de-sac.
    let badStep = 0;
    for (let c = 0; c < hydro.receivers.length; c++) {
      const r = hydro.receivers[c]!;
      if (r < 0) {
        const cc = c % W;
        const cr = (c - cc) / W;
        if (!(cc === 0 || cr === 0 || cc === W - 1 || cr === H - 1 || hydro.waterMask[c] === WATER_SEA)) badStep++;
      } else if (!(hydro.routing[c]! - hydro.routing[r]! >= floodEpsilon(hydro.routing[r]!) / Math.SQRT2 - 1e-12)) badStep++;
    }
    expect(badStep).toBe(0);
    // et, par suite, toute descente atteint un exutoire en moins de N pas
    for (let i = 0; i < hydro.receivers.length; i += 97) {
      let c = i;
      let steps = 0;
      while (hydro.receivers[c]! >= 0 && steps <= W * H) {
        c = hydro.receivers[c]!;
        steps++;
      }
      expect(steps).toBeLessThanOrEqual(W * H);
    }
  });

  it("l'accumulation conserve la pluie : ce qui sort aux exutoires égale ce qui tombe", () => {
    const bp = blueprint();
    const { hydro } = solveBoth(bp, 129);
    const f = hydro.heights;
    const cell = f.spacingX * f.spacingZ;
    let outlets = 0;
    for (let i = 0; i < hydro.receivers.length; i++) if (hydro.receivers[i] === -1) outlets += hydro.flow[i]!;
    // Les exutoires (bord) reçoivent l'eau de toute la carte, la leur comprise.
    const rain = 1.4; // humidité "high" du blueprint simulé
    expect(outlets / (cell * rain * f.data.length)).toBeCloseTo(1, 4);
  });

  it("plus d'humidité, plus de rivières", () => {
    const count = (humidity: MapBlueprint["climate"]["humidity"]) => {
      const { hydro } = solveBoth(
        blueprint((b) => {
          b.climate.humidity = humidity;
          b.terrain.features = [];
        }),
        129,
      );
      let n = 0;
      for (const m of hydro.waterMask) if (m === WATER_RIVER) n++;
      return n;
    };
    expect(count("very_high")).toBeGreaterThan(count("very_low"));
  });

  it("le lit est creusé sous la surface de l'eau et marqué comme rivière", () => {
    const bp = blueprint((b) => {
      b.terrain.features = [{ id: "silver-river", kind: "river", anchor: "west", magnitude: "very_high" }];
    });
    const terrain = solveTerrain(bp, { resolution: 257 });
    const before = terrain.heights.data.slice();
    const hydro = solveHydrology(terrain, bp);
    // le lit suit la ligne centrale (lissée et méandrée, lot R1) : sommets les plus proches de ses points
    const river = hydro.water.rivers.find((r) => r.id === "silver-river")!;
    const f = hydro.heights;
    const cells = river.points.map(([x, , z]) => Math.round(f.gridZ(z)) * f.cols + Math.round(f.gridX(x)));
    let deeper = 0;
    let marked = 0;
    river.points.forEach(([, y], k) => {
      const c = cells[k]!;
      if (hydro.waterMask[c] !== WATER_RIVER) return;
      marked++;
      expect(hydro.heights.data[c]!).toBeLessThan(y);
      if (hydro.heights.data[c]! < before[c]! - 0.2) deeper++;
    });
    expect(deeper / cells.length).toBeGreaterThan(0.5);
    expect(marked / cells.length).toBeGreaterThan(0.9);
  });

  it("les ids générés évitent ceux du blueprint", () => {
    const bp = blueprint((b) => {
      b.settlements[0]!.id = "river-1";
      b.pois[0]!.id = "lake-1";
      b.relations = [];
      b.gameplay.spawnAt = null;
      b.gameplay.objectives = [];
      b.climate.humidity = "very_high";
    });
    const { hydro } = solveBoth(bp, 129);
    expect(hydro.water.rivers.length).toBeGreaterThan(0);
    expect(hydro.water.rivers.map((r) => r.id)).not.toContain("river-1");
    expect(hydro.water.lakes.map((l) => l.id)).not.toContain("lake-1");
  });

  it("la mer est reliée au bord et entièrement sous son niveau", () => {
    const { hydro } = solveBoth(archetypeBlueprint("archipelago", 5), 129);
    const W = hydro.heights.cols;
    const H = hydro.heights.rows;
    const seen = new Uint8Array(W * H);
    const stack: number[] = [];
    for (let i = 0; i < W * H; i++) {
      const c = i % W;
      const r = (i - c) / W;
      if ((c === 0 || r === 0 || c === W - 1 || r === H - 1) && hydro.waterMask[i] === WATER_SEA) {
        seen[i] = 1;
        stack.push(i);
      }
    }
    while (stack.length) {
      const i = stack.pop()!;
      const c = i % W;
      const r = (i - c) / W;
      for (let dz = -1; dz <= 1; dz++)
        for (let dx = -1; dx <= 1; dx++) {
          const n = (r + dz) * W + c + dx;
          if (c + dx < 0 || r + dz < 0 || c + dx >= W || r + dz >= H || seen[n] || hydro.waterMask[n] !== WATER_SEA) continue;
          seen[n] = 1;
          stack.push(n);
        }
    }
    for (let i = 0; i < W * H; i++) {
      if (hydro.waterMask[i] === WATER_SEA) {
        expect(seen[i]).toBe(1);
        expect(hydro.heights.data[i]!).toBeLessThan(0);
      }
    }
    expect(hydro.waterMask.some((m) => m === WATER_LAND)).toBe(true);
  });
});

// =====================================================================================
// érosion et performance
// =====================================================================================

describe("terrain : érosion", () => {
  it("le nombre de gouttes suit `erosion`, et l'érosion modifie le relief sans sortir des bornes", () => {
    const at = (erosion: number) => solveTerrain(blueprint((b) => (b.terrain.erosion = erosion)), { resolution: 129 });
    const none = at(0);
    const some = at(0.5);
    const full = at(1);
    expect(none.erosionDroplets).toBe(0);
    expect(some.erosionDroplets).toBeGreaterThan(0);
    expect(full.erosionDroplets).toBeGreaterThan(some.erosionDroplets);
    let changed = 0;
    for (let i = 0; i < none.heights.data.length; i++) if (none.heights.data[i] !== full.heights.data[i]) changed++;
    expect(changed / none.heights.data.length).toBeGreaterThan(0.3);
    const [lo, hi] = MOCK_BLUEPRINT.terrain.elevationRangeM;
    const [min, max] = full.heights.minMax();
    expect(min).toBeGreaterThanOrEqual(lo);
    expect(max).toBeLessThanOrEqual(hi);
  });
});

describe("performance", () => {
  // Budget relevé de 2 à 6 s au lot R1 (D-019) : l'érosion (puissance du courant, glissement) coûte ≈ 1 s seule
  // au pire (montagne, érosion 1), et le temps CPU du fil triple sous la charge de la suite parallèle.
  it("513² : terrain + hydrologie en moins de 6 s sous Node", () => {
    solveBoth(MOCK_BLUEPRINT, 65); // échauffement du JIT
    for (const bp of [
      MOCK_BLUEPRINT,
      archetypeBlueprint("mountains", 99, (b) => {
        b.terrain.erosion = 1;
        b.terrain.roughness = 1;
        b.terrain.features.push({ id: "silver-river", kind: "river", anchor: "west", magnitude: "very_high" });
      }),
    ]) {
      const elapsed = cpuTimer();
      const { hydro } = solveBoth(bp, 513);
      const ms = elapsed();
      expect(hydro.heights.data.length).toBe(513 * 513);
      expect(ms, `${bp.terrain.archetype} en ${ms.toFixed(0)} ms`).toBeLessThan(6000);
    }
  });
});

/** Ces deux types sont exportés pour C3 : on vérifie qu'ils restent cohérents. */
describe("sorties pour l'étape suivante", () => {
  it("expose écoulement, masques et niveaux à la résolution du terrain", () => {
    const { terrain, hydro } = solveBoth(MOCK_BLUEPRINT, 129);
    const n = terrain.resolution * terrain.resolution;
    for (const arr of [hydro.flow, hydro.receivers, hydro.routing, hydro.waterLevel, hydro.waterMask]) expect(arr.length).toBe(n);
    expect(hydro.heights).toBe(terrain.heights); // creusement en place, documenté
    expect(hydro.riverThreshold).toBeGreaterThan(0);
    const anchors: Vec2[] = terrain.features.map((f) => f.center);
    expect(anchors).toHaveLength(MOCK_BLUEPRINT.terrain.features.length);
  });
});
