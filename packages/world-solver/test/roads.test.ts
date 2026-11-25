/**
 * C4 — Sites et réseau routier.
 * Critères du jalon : invariants `roads_connected` et `road_grade` tenus sur 50 graines ; les
 * relations `higher_than` et `near` du blueprint simulé sont satisfaites (ici sur les mêmes
 * 50 graines). S'y ajoutent : briques de plus court chemin et de profil en long, champs
 * d'aptitude (ancres, indices), recuit, ponts, terrassement, peinture des sols, masques
 * d'occupation, sorties de carte, schémas Zod des contrats, déterminisme et robustesse sur les
 * neuf archétypes.
 */
import { describe, expect, it } from "vitest";
import {
  ResolvedPoiSchema,
  ResolvedSettlementSchema,
  RoadNetworkSchema,
  TerrainArchetypeSchema,
  TerrainSchema,
  createRng,
  sampleTerrainHeight,
  type CatalogSnapshot,
  type MapBlueprint,
  type RoadNetwork,
  type Vec2,
  type Vec3,
} from "@terraloom/contracts";
import { MOCK_BLUEPRINT, MOCK_CATALOG } from "@terraloom/contracts/mocks";
import { footprintShape, rotateYaw, segmentsIntersect, shapesIntersect, signedArea } from "../src/core/geometry";
import {
  BEARING16,
  MinHeap,
  aStar,
  chaikin,
  fitGradeProfile,
  gcd,
  gridMoves,
  latticeSegmentsCross,
  lineLength,
  movingAverage,
  resamplePolyline,
  yawTowardBearing,
} from "../src/core/pathfinding";
import { solveBiomes, type BiomeStageResult } from "../src/stages/biomes";
import { WATER_LAND, solveHydrology, type HydrologyResult } from "../src/stages/hydrology";
import {
  ROAD_CLASS_RANK,
  ROAD_WIDTH_M,
  checkRoadGrade,
  checkRoadsConnected,
  maxRoadGradePercent,
  solveRoads,
  type RoadStageResult,
} from "../src/stages/roads";
import {
  FAR_FRACTION,
  acceptance,
  distanceScale,
  distanceToGeometry,
  footprintRadiusM,
  nearGapM,
  poissonDisk,
  selectPoiAsset,
  settlementImportance,
  settlementRadiusM,
  solveSites,
  type SitesResult,
} from "../src/stages/sites";
import { anchorPoint, isMaritimeArchetype, solveTerrain, type TerrainStageResult } from "../src/stages/terrain";
import { cpuTimer } from "./cpu-time";

// =====================================================================================
// outils
// =====================================================================================

function blueprint(edit: (bp: MapBlueprint) => void = () => {}): MapBlueprint {
  const bp = structuredClone(MOCK_BLUEPRINT);
  edit(bp);
  return bp;
}

interface Solved {
  bp: MapBlueprint;
  terrain: TerrainStageResult;
  hydro: HydrologyResult;
  biomes: BiomeStageResult;
  sites: SitesResult;
  /** Hauteurs avant terrassement (après plateformes des POIs). */
  before: Float32Array;
  roads: RoadStageResult;
}

function solveAll(bp: MapBlueprint, resolution = 129, cat: CatalogSnapshot = MOCK_CATALOG): Solved {
  const terrain = solveTerrain(bp, { resolution });
  const hydro = solveHydrology(terrain, bp);
  const biomes = solveBiomes(bp, cat, terrain, hydro);
  const sites = solveSites(bp, cat, terrain, hydro, biomes);
  const before = hydro.heights.data.slice();
  const roads = solveRoads(bp, cat, terrain, hydro, biomes, sites);
  return { bp, terrain, hydro, biomes, sites, before, roads };
}

function requiredIds(s: SitesResult): string[] {
  return [...s.settlements.map((x) => x.id), ...s.pois.map((x) => x.id)];
}

function relationStatus(s: Solved, type: string): boolean[] {
  return s.sites.relations.filter((r) => r.type === type).map((r) => r.satisfied === true);
}

/** Composantes connexes du graphe des routes à partir d'un nœud. */
function reachable(network: RoadNetwork, from: string): Set<string> {
  const seen = new Set<string>([from]);
  const stack = [from];
  while (stack.length > 0) {
    const v = stack.pop() as string;
    for (const s of network.segments) {
      const u = s.from === v ? s.to : s.to === v ? s.from : null;
      if (u !== null && !seen.has(u)) {
        seen.add(u);
        stack.push(u);
      }
    }
  }
  return seen;
}

const SEEDS_50 = Array.from({ length: 50 }, (_v, k) => MOCK_BLUEPRINT.seed + k * 7919);

// =====================================================================================
// plus court chemin et tracés
// =====================================================================================

describe("pathfinding — briques", () => {
  it("MinHeap rend les clés dans l'ordre, ex aequo départagés par l'identifiant, et s'agrandit", () => {
    const heap = new MinHeap(4);
    const rng = createRng(3);
    const entries: [number, number][] = [];
    for (let i = 0; i < 500; i++) {
      const key = Math.floor(rng() * 20);
      entries.push([i, key]);
      heap.push(i, key);
    }
    entries.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const out: number[] = [];
    while (heap.size > 0) out.push(heap.pop());
    expect(out).toEqual(entries.map((e) => e[0]));
    expect(() => heap.pop()).toThrow(RangeError);
  });

  it("gridMoves : vecteurs primitifs, symétriques, 8/16/32/48 directions, sommets intermédiaires proches du pas", () => {
    expect([1, 2, 3, 4].map((k) => gridMoves(k).length)).toEqual([8, 16, 32, 48]);
    for (const m of gridMoves(4)) {
      expect(gcd(m.dc, m.dr)).toBe(1);
      expect(m.length).toBeCloseTo(Math.hypot(m.dc, m.dr), 12);
      expect(gridMoves(4).some((o) => o.dc === -m.dc && o.dr === -m.dr)).toBe(true);
      let lastT = 0;
      for (let k = 0; k < m.inter.length; k += 2) {
        const c = m.inter[k]!;
        const r = m.inter[k + 1]!;
        const t = m.interT[k >> 1]!;
        expect(t).toBeGreaterThanOrEqual(lastT); // deux sommets latéraux peuvent partager le même t
        expect(t).toBeGreaterThan(0);
        expect(t).toBeLessThan(1);
        lastT = t;
        // distance du sommet à la droite du pas : < 0,75 pas
        expect(Math.abs(c * m.dr - r * m.dc) / m.length).toBeLessThan(0.75);
      }
    }
    // pas axiaux : aucun sommet frôlé ; diagonales : leurs deux sommets latéraux (arrondi symétrique)
    for (const m of gridMoves(1)) {
      if (m.dc === 0 || m.dr === 0) expect(m.inter.length).toBe(0);
      else expect(Array.from(m.inter).sort()).toEqual([0, 0, m.dc, m.dr].sort());
    }
    // un pas et son opposé contrôlent les mêmes sommets (à translation près)
    const all = gridMoves(3);
    for (const m of all) {
      const o = all.find((x) => x.dc === -m.dc && x.dr === -m.dr)!;
      const mine = [];
      for (let k = 0; k < m.inter.length; k += 2) mine.push(`${m.inter[k]},${m.inter[k + 1]}`);
      const theirs = [];
      for (let k = 0; k < o.inter.length; k += 2) theirs.push(`${o.inter[k]! + m.dc},${o.inter[k + 1]! + m.dr}`);
      expect(theirs.sort()).toEqual(mine.sort());
    }
    expect(() => gridMoves(0)).toThrow(RangeError);
  });

  it("aStar : distance octile sur grille uniforme, null si le but est emmuré, chemins identiques d'un appel à l'autre", () => {
    const n = 30;
    const moves = gridMoves(1);
    const wall = new Uint8Array(n * n);
    const problem = (start: number, goal: number) => ({
      size: n * n,
      start,
      goal,
      heuristic: (v: number) => {
        const dc = Math.abs((v % n) - (goal % n));
        const dr = Math.abs(Math.floor(v / n) - Math.floor(goal / n));
        return Math.max(dc, dr) + (Math.SQRT2 - 1) * Math.min(dc, dr);
      },
      neighbors: (v: number, emit: (to: number, cost: number) => void) => {
        const c = v % n;
        const r = Math.floor(v / n);
        for (const m of moves) {
          const cc = c + m.dc;
          const rr = r + m.dr;
          if (cc < 0 || rr < 0 || cc >= n || rr >= n || wall[rr * n + cc]) continue;
          emit(rr * n + cc, m.length);
        }
      },
    });
    const res = aStar(problem(0, 7 * n + 19));
    expect(res).not.toBeNull();
    expect(res!.cost).toBeCloseTo(12 + 7 * Math.SQRT2, 9);
    expect(res!.path[0]).toBe(0);
    expect(res!.path[res!.path.length - 1]).toBe(7 * n + 19);
    expect(aStar(problem(0, 7 * n + 19))!.path).toEqual(res!.path);
    // but emmuré
    const goal = 15 * n + 15;
    for (let r = 14; r <= 16; r++) for (let c = 14; c <= 16; c++) if (r * n + c !== goal) wall[r * n + c] = 1;
    expect(aStar(problem(0, goal))).toBeNull();
    expect(() => aStar(problem(-1, 3))).toThrow(RangeError);
  });

  it("latticeSegmentsCross : croisements exacts, contacts aux extrémités communes exclus", () => {
    expect(latticeSegmentsCross(0, 0, 2, 2, 0, 2, 2, 0)).toBe(true); // X
    expect(latticeSegmentsCross(0, 0, 1, 1, 1, 0, 0, 1)).toBe(true); // diagonales d'une maille
    expect(latticeSegmentsCross(0, 0, 3, 1, 3, 1, 4, 5)).toBe(false); // extrémité commune
    expect(latticeSegmentsCross(0, 0, 4, 0, 2, 0, 2, 3)).toBe(true); // T : extrémité sur l'autre
    expect(latticeSegmentsCross(0, 0, 1, 0, 2, 0, 3, 0)).toBe(false); // colinéaires disjoints
    expect(latticeSegmentsCross(0, 0, 3, 1, 0, 1, 3, 2)).toBe(false); // parallèles
    // propriété : accord avec un test flottant indépendant (hors extrémités communes)
    const rng = createRng(11);
    const ri = () => Math.floor(rng() * 7) - 3;
    for (let t = 0; t < 20000; t++) {
      const s = [ri(), ri(), ri(), ri(), ri(), ri(), ri(), ri()] as const;
      const [ax, az, bx, bz, cx, cz, dx, dz] = s;
      const shared = (ax === cx && az === cz) || (ax === dx && az === dz) || (bx === cx && bz === cz) || (bx === dx && bz === dz);
      const expected = shared ? false : segmentsIntersect(ax, az, bx, bz, cx, cz, dx, dz);
      expect(latticeSegmentsCross(...s)).toBe(expected);
    }
  });

  it("chaikin garde les extrémités et raccourcit ; resamplePolyline donne un pas constant ≤ step", () => {
    const zig: Vec2[] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [20, 10],
      [25, -5],
    ];
    for (const it of [0, 1, 2, 3]) {
      const c = chaikin(zig, it);
      expect(c[0]).toEqual(zig[0]);
      expect(c[c.length - 1]).toEqual(zig[zig.length - 1]);
      expect(lineLength(c)).toBeLessThanOrEqual(lineLength(zig) + 1e-9);
    }
    const r = resamplePolyline(zig, 3);
    expect(r.points[0]).toEqual(zig[0]);
    expect(r.points[r.points.length - 1]).toEqual(zig[zig.length - 1]);
    expect(r.s[r.s.length - 1]).toBeCloseTo(lineLength(zig), 9);
    const ds = r.s[1]!;
    expect(ds).toBeLessThanOrEqual(3);
    for (let i = 1; i < r.s.length; i++) expect(r.s[i]! - r.s[i - 1]!).toBeCloseTo(ds, 9);
    expect(() => resamplePolyline([[0, 0]], 1)).toThrow(RangeError);
    const avg = movingAverage([5, 0, 0, 0, 9], 1);
    expect([avg[0], avg[4]]).toEqual([5, 9]);
    expect(avg[1]).toBeCloseTo(5 / 3, 12);
  });

  it("fitGradeProfile : pente bornée, extrémités exactes, cotes minimales tenues, null si impossible", () => {
    const rng = createRng(29);
    for (let trial = 0; trial < 400; trial++) {
      const n = 3 + Math.floor(rng() * 60);
      const s = new Float64Array(n);
      for (let i = 1; i < n; i++) s[i] = s[i - 1]! + 0.5 + rng() * 4;
      const L = s[n - 1]!;
      const g = 0.02 + rng() * 0.2;
      const target = Array.from({ length: n }, () => (rng() - 0.5) * 30);
      const A = (rng() - 0.5) * 10;
      const B = A + (rng() * 2 - 1) * g * L * 0.95;
      const lower = new Float64Array(n).fill(-Infinity);
      if (rng() < 0.5) {
        const i0 = 1 + Math.floor(rng() * (n - 2));
        lower[i0] = Math.max(A, B) + rng() * 2;
      }
      const y = fitGradeProfile(s, target, g, A, B, lower);
      // admissible ? (borne inférieure atteignable depuis les deux extrémités)
      let feasible = true;
      for (let i = 0; i < n; i++)
        if (lower[i]! > Math.min(A + g * s[i]!, B + g * (L - s[i]!)) + 1e-9) feasible = false;
      if (!feasible) {
        expect(y).toBeNull();
        continue;
      }
      expect(y).not.toBeNull();
      expect(y![0]).toBe(A);
      expect(y![n - 1]).toBe(B);
      for (let i = 1; i < n; i++) expect(Math.abs(y![i]! - y![i - 1]!)).toBeLessThanOrEqual(g * (s[i]! - s[i - 1]!) + 1e-9);
      for (let i = 0; i < n; i++) expect(y![i]!).toBeGreaterThanOrEqual(lower[i]! - 1e-9);
    }
    // une cible déjà admissible est rendue telle quelle
    const s = [0, 10, 20, 30];
    expect(Array.from(fitGradeProfile(s, [0, 0.5, 1, 1.2], 0.1, 0, 1.2)!)).toEqual([0, 0.5, 1, 1.2]);
    // dénivelé impossible
    expect(fitGradeProfile(s, [0, 0, 0, 0], 0.1, 0, 3.5)).toBeNull();
  });

  it("BEARING16 et yawTowardBearing : 16 caps unitaires, l'avant de l'asset tourné vers le cap", () => {
    BEARING16.forEach((d, k) => {
      expect(Math.hypot(d[0], d[1])).toBeCloseTo(1, 14);
      const yaw = yawTowardBearing(k);
      expect(yaw).toBeGreaterThanOrEqual(0);
      expect(yaw).toBeLessThan(360);
      const front = rotateYaw(0, -1, yaw);
      expect(front[0]).toBeCloseTo(d[0], 12);
      expect(front[1]).toBeCloseTo(d[1], 12);
    });
    expect(BEARING16[0]).toEqual([0, -1]); // Nord = −Z
    expect(BEARING16[4]).toEqual([1, 0]); // Est = +X
  });
});

// =====================================================================================
// sites
// =====================================================================================

describe("sites — vocabulaire et briques", () => {
  it("rayons, importance et distances qualitatives", () => {
    expect(settlementRadiusM("village", "small", 1024)).toBeCloseTo(105 * 0.85, 9);
    expect(settlementRadiusM("town", "large", 256)).toBeCloseTo(0.2 * 256, 9); // borné par la carte
    expect(settlementRadiusM("camp", "tiny", 4096)).toBeGreaterThanOrEqual(12);
    expect(settlementImportance({ kind: "town", size: "large" })).toBe(4);
    expect(settlementImportance({ kind: "camp", size: "tiny" })).toBe(0);
    expect(nearGapM("medium", 1024)).toBe(110);
    expect(nearGapM("medium", 2048)).toBe(220);
    expect(distanceScale(128)).toBe(0.5);
    expect(nearGapM("very_low", 1024)).toBeLessThan(nearGapM("very_high", 1024));
  });

  it("selectPoiAsset : tags demandés, landmark préféré, null sans correspondance, déterministe", () => {
    const tower = selectPoiAsset({ id: "t", assetTags: ["landmark", "watchtower"] }, MOCK_CATALOG, 1);
    expect(tower?.id).toBe("lmk.watchtower.stone_a");
    expect(selectPoiAsset({ id: "w", assetTags: ["well"] }, MOCK_CATALOG, 1)?.id).toBe("prop.well.stone_a");
    expect(selectPoiAsset({ id: "x", assetTags: ["spaceship"] }, MOCK_CATALOG, 1)).toBeNull();
    const a = selectPoiAsset({ id: "r", assetTags: ["rock"] }, MOCK_CATALOG, 5)?.id;
    expect(selectPoiAsset({ id: "r", assetTags: ["rock"] }, MOCK_CATALOG, 5)?.id).toBe(a);
    expect(footprintRadiusM(tower!)).toBeCloseTo(Math.hypot(2.75, 2.75), 12);
  });

  it("acceptance : 1 si l'énergie baisse, décroît avec ΔE, croît avec T", () => {
    expect(acceptance(-1, 0.1)).toBe(1);
    expect(acceptance(0, 0.1)).toBe(1);
    expect(acceptance(1, 0)).toBe(0);
    let prev = 1;
    for (const d of [0.01, 0.1, 0.5, 1, 3]) {
      const p = acceptance(d, 0.5);
      expect(p).toBeLessThan(prev);
      expect(p).toBeGreaterThan(0);
      prev = p;
    }
    expect(acceptance(1, 2)).toBeGreaterThan(acceptance(1, 0.5));
  });

  it("poissonDisk : espacement minimal, dans les bornes, déterministe", () => {
    const pts = poissonDisk(1024, 25, 20, createRng(4));
    expect(pts.length).toBeGreaterThan(600);
    for (const p of pts) expect(Math.max(Math.abs(p[0]), Math.abs(p[1]))).toBeLessThanOrEqual(512 - 20);
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++) expect(Math.hypot(pts[i]![0] - pts[j]![0], pts[i]![1] - pts[j]![1])).toBeGreaterThanOrEqual(25 - 1e-9);
    expect(poissonDisk(1024, 25, 20, createRng(4))).toEqual(pts);
    // ≈ 250 000 assertions : 3 s seul, davantage quand les autres fichiers tournent en parallèle
  }, 30_000);

  it("distanceToGeometry : disque, polygone (0 dedans), polyligne", () => {
    expect(distanceToGeometry({ type: "disc", center: [0, 0], radiusM: 5 }, 8, 0)).toBeCloseTo(3, 12);
    expect(distanceToGeometry({ type: "disc", center: [0, 0], radiusM: 5 }, 1, 1)).toBe(0);
    const square: Vec2[] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    expect(distanceToGeometry({ type: "polygon", points: square }, 5, 5)).toBe(0);
    expect(distanceToGeometry({ type: "polygon", points: square }, 13, 5)).toBeCloseTo(3, 12);
    expect(distanceToGeometry({ type: "polyline", points: [[0, 0], [10, 0]] }, 5, -4)).toBeCloseTo(4, 12);
  });
});

describe("sites — placement", () => {
  it("blueprint simulé : sorties conformes aux schémas, enveloppe anti-horaire, plateforme de la tour aplanie", () => {
    const s = solveAll(blueprint());
    const { sites, hydro } = s;
    expect(sites.settlements).toHaveLength(1);
    expect(sites.pois).toHaveLength(1);
    for (const r of sites.settlements) ResolvedSettlementSchema.parse(r);
    for (const p of sites.pois) ResolvedPoiSchema.parse(p);
    const village = sites.settlements[0]!;
    expect(village.radiusM).toBeCloseTo(settlementRadiusM("village", "small", 1024), 9);
    expect(signedArea(village.boundary)).toBeLessThan(0);
    for (const q of village.boundary) {
      const d = Math.hypot(q[0] - village.center[0], q[1] - village.center[2]);
      expect(d).toBeLessThanOrEqual(village.radiusM + 1e-9);
      expect(d).toBeGreaterThanOrEqual(0.4 * village.radiusM - 1e-9);
    }
    expect(village.center[1]).toBeCloseTo(sampleTerrainHeight({ sizeM: 1024, resolution: 129, heights: Float32Array.from(s.before) }, village.center[0], village.center[2]), 3);
    const tower = sites.pois[0]!;
    expect(tower.assetId).toBe("lmk.watchtower.stone_a");
    // plateforme : tout sommet de terre à moins de r + 1 m du centre est à la cote du POI
    const f = hydro.heights;
    const site = sites.sites.find((x) => x.id === tower.id)!;
    let inside = 0;
    for (let r = 0; r < f.rows; r++)
      for (let c = 0; c < f.cols; c++) {
        if (Math.hypot(f.worldX(c) - tower.position[0], f.worldZ(r) - tower.position[2]) > site.radiusM + 1) continue;
        if (hydro.waterMask[r * f.cols + c] !== WATER_LAND) continue;
        inside++;
        expect(f.get(c, r)).toBeCloseTo(tower.position[1], 3);
      }
    expect(inside).toBeGreaterThan(0);
    for (const site2 of sites.sites) expect(site2.aptitude).toBeGreaterThan(0);
  });

  it("ancres respectées en l'absence de relation contraire", () => {
    for (const seed of [3, 4, 5, 6]) {
      const s = solveAll(
        blueprint((bp) => {
          bp.seed = seed;
          bp.relations = [];
        }),
      );
      const tower = s.sites.sites.find((x) => x.entity === "poi")!;
      const village = s.sites.sites.find((x) => x.entity === "settlement")!;
      expect(tower.center[0]).toBeGreaterThan(0); // Est
      expect(tower.center[1]).toBeLessThan(0); // Nord (−Z)
      const ne = anchorPoint("north_east", 1024);
      expect(Math.hypot(tower.center[0] - ne[0], tower.center[1] - ne[1])).toBeLessThan(0.25 * 1024);
      expect(Math.hypot(village.center[0], village.center[1])).toBeLessThan(0.25 * 1024);
    }
  });

  it("indices de site : hilltop plus haut que valley_floor ; lieux disjoints ; relations far et separated_by", () => {
    for (const seed of [21, 22, 23]) {
      const s = solveAll(
        blueprint((bp) => {
          bp.seed = seed;
          bp.terrain.features = [{ id: "grand-fleuve", kind: "river", anchor: "north", magnitude: "high" }];
          bp.settlements = [
            { id: "haut-bourg", title: "Haut-Bourg", kind: "hamlet", size: "small", styleKitId: "medieval_timber", layout: "organic", anchor: null, siteHints: ["hilltop"] },
            { id: "bas-bourg", title: "Bas-Bourg", kind: "hamlet", size: "small", styleKitId: "medieval_timber", layout: "organic", anchor: null, siteHints: ["valley_floor"] },
            { id: "ouest", title: "Ouest", kind: "village", size: "small", styleKitId: "medieval_timber", layout: "grid", anchor: "west", siteHints: ["flat"] },
            { id: "est", title: "Est", kind: "village", size: "small", styleKitId: "medieval_timber", layout: "grid", anchor: "east", siteHints: ["flat"] },
          ];
          bp.pois = [];
          bp.relations = [
            { type: "far", a: "haut-bourg", b: "bas-bourg" },
            { type: "separated_by", a: "ouest", b: "est", by: "river" },
          ];
        }),
      );
      const by = (id: string) => s.sites.sites.find((x) => x.id === id)!;
      expect(by("haut-bourg").elevationM).toBeGreaterThan(by("bas-bourg").elevationM);
      const list = s.sites.sites;
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i]!;
          const b = list[j]!;
          expect(Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1])).toBeGreaterThan(a.radiusM + b.radiusM);
        }
      const far = s.sites.relations.find((r) => r.type === "far")!;
      expect(far.satisfied).toBe(true);
      expect(far.measure).toBeGreaterThanOrEqual(FAR_FRACTION * 1024);
      expect(s.sites.relations.find((r) => r.type === "separated_by")!.satisfied).toBe(true);
    }
  });

  it("entités introuvables signalées sans exception ; POI sans asset ignoré", () => {
    const s = solveAll(
      blueprint((bp) => {
        bp.pois.push({ id: "vaisseau", title: "Vaisseau", assetTags: ["spaceship"], anchor: null, siteHints: [] });
        bp.relations.push({ type: "near", a: "oakvale", b: "fantome", distance: "low" });
      }),
    );
    expect(s.sites.pois.map((p) => p.id)).toEqual(["old-watchtower"]);
    expect(s.sites.warnings.some((w) => w.code === "poi-asset-missing")).toBe(true);
    const ghost = s.sites.relations.find((r) => r.index === s.bp.relations.length - 1)!;
    expect(ghost.satisfied).toBeNull();
    expect(s.sites.warnings.some((w) => w.code === "relation-unresolved")).toBe(true);
    expect(checkRoadsConnected(s.roads.network, requiredIds(s.sites)).passed).toBe(true);
  });
});

// =====================================================================================
// routes
// =====================================================================================

describe("routes — critères du jalon sur 50 graines", () => {
  it(
    "roads_connected et road_grade tenus ; higher_than, near et la relation road satisfaites",
    () => {
      for (const seed of SEEDS_50) {
        const s = solveAll(blueprint((bp) => (bp.seed = seed)));
        const { roads, sites, bp } = s;
        RoadNetworkSchema.parse(roads.network);
        const conn = checkRoadsConnected(roads.network, requiredIds(sites));
        expect(conn.passed, `graine ${seed} : ${conn.detail}`).toBe(true);
        expect(conn.components).toBe(1);
        const grade = checkRoadGrade(roads.network, bp.roads.maxGradePercent);
        expect(grade.passed, `graine ${seed} : ${grade.detail}`).toBe(true);
        expect(roads.maxGradePercent).toBeLessThanOrEqual(bp.roads.maxGradePercent + 1e-6);
        expect(relationStatus(s, "higher_than"), `graine ${seed}`).toEqual([true]);
        expect(relationStatus(s, "near"), `graine ${seed}`).toEqual([true]);
        expect(roads.roadRelations).toEqual([{ index: 0, from: "oakvale", to: "old-watchtower", connected: true }]);
        expect(roads.exits.map((e) => e.compass)).toEqual(["west", "east"]);
        expect(roads.stats.failedEdges).toBe(0);
      }
    },
    240_000,
  );
});

describe("routes — structure du réseau", () => {
  const s = solveAll(blueprint());
  const { roads, sites, bp } = s;
  const net = roads.network;
  const nodeById = new Map(net.nodes.map((n) => [n.id, n]));

  it("identifiants uniques, extrémités des tronçons posées sur leurs nœuds, largeur et matériau par classe", () => {
    expect(new Set(net.nodes.map((n) => n.id)).size).toBe(net.nodes.length);
    expect(new Set(net.segments.map((x) => x.id)).size).toBe(net.segments.length);
    for (const seg of net.segments) {
      const a = nodeById.get(seg.from)!;
      const b = nodeById.get(seg.to)!;
      expect(a && b).toBeTruthy();
      expect(seg.points[0]).toEqual(a.position);
      expect(seg.points[seg.points.length - 1]).toEqual(b.position);
      expect(seg.widthM).toBe(ROAD_WIDTH_M[seg.roadClass]);
      expect(seg.materialId).toBe(bp.roads.surfaceMaterialId);
    }
    expect(roads.segmentInfo).toHaveLength(net.segments.length);
  });

  it("degrés : carrefours ≥ 3, têtes de pont = 2, chaque lieu desservi", () => {
    const degree = new Map<string, number>();
    for (const seg of net.segments) for (const id of [seg.from, seg.to]) degree.set(id, (degree.get(id) ?? 0) + 1);
    for (const n of net.nodes) {
      const d = degree.get(n.id) ?? 0;
      if (n.id.startsWith("junction")) expect(d).toBeGreaterThanOrEqual(3);
      else if (n.id.startsWith("bridgehead")) expect(d).toBe(2);
      else expect(d).toBeGreaterThanOrEqual(1);
    }
  });

  it("sorties de carte sur les bons bords ; la relation road est un chemin de classe track", () => {
    const west = nodeById.get("edge-west")!;
    const east = nodeById.get("edge-east")!;
    expect(west.kind).toBe("map_edge");
    expect(west.position[0]).toBe(-512);
    expect(east.position[0]).toBe(512);
    for (const seg of net.segments) if (seg.from === "old-watchtower" || seg.to === "old-watchtower") expect(seg.roadClass).toBe("track");
    expect(net.segments.some((x) => ROAD_CLASS_RANK[x.roadClass] >= ROAD_CLASS_RANK.road)).toBe(true);
    expect(reachable(net, "edge-west").has("edge-east")).toBe(true);
  });

  it("aucun croisement de chaussées hors des nœuds partagés", () => {
    const segs = net.segments;
    for (let i = 0; i < segs.length; i++)
      for (let j = i + 1; j < segs.length; j++) {
        const A = segs[i]!;
        const B = segs[j]!;
        const shared = A.from === B.from || A.from === B.to || A.to === B.from || A.to === B.to;
        for (let a = 1; a < A.points.length; a++)
          for (let b = 1; b < B.points.length; b++) {
            const p = A.points[a - 1]!;
            const q = A.points[a]!;
            const u = B.points[b - 1]!;
            const v = B.points[b]!;
            if (!segmentsIntersect(p[0], p[2], q[0], q[2], u[0], u[2], v[0], v[2])) continue;
            const atEnds = (a === 1 || a === A.points.length - 1) && (b === 1 || b === B.points.length - 1);
            expect(shared && atEnds, `${A.id}[${a}] × ${B.id}[${b}]`).toBe(true);
          }
      }
  });

  it("terrassement : la chaussée épouse le terrain (loin de l'eau), déblais et remblais modestes", () => {
    const f = s.hydro.heights;
    const W = f.cols;
    const errs: number[] = [];
    let earthwork = 0;
    const before = { sizeM: 1024, resolution: 129, heights: Float32Array.from(s.before) };
    for (const seg of net.segments) {
      if (seg.isBridge) continue;
      for (const p of seg.points) {
        earthwork = Math.max(earthwork, Math.abs(p[1] - sampleTerrainHeight(before, p[0], p[2])));
        const c = f.gridX(p[0]);
        const r = f.gridZ(p[2]);
        let dry = true;
        for (let rr = Math.floor(r) - 2; rr <= Math.ceil(r) + 2; rr++)
          for (let cc = Math.floor(c) - 2; cc <= Math.ceil(c) + 2; cc++)
            if (rr >= 0 && cc >= 0 && rr < W && cc < W && s.hydro.waterMask[rr * W + cc] !== WATER_LAND) dry = false;
        if (dry) errs.push(Math.abs(p[1] - f.sample(p[0], p[2])));
      }
    }
    errs.sort((a, b) => a - b);
    expect(errs.length).toBeGreaterThan(100);
    expect(errs[Math.floor(errs.length / 2)]!).toBeLessThan(0.05);
    expect(errs[Math.floor(errs.length * 0.95)]!).toBeLessThan(0.25);
    expect(errs[errs.length - 1]!).toBeLessThan(1);
    expect(earthwork).toBeLessThan(4);
    // le terrain reste dans sa plage
    const [lo, hi] = bp.terrain.elevationRangeM;
    for (const h of f.data) {
      expect(h).toBeGreaterThanOrEqual(lo);
      expect(h).toBeLessThanOrEqual(hi);
    }
  });

  it("sols : couche de chaussée peinte, somme exactement 255, Terrain conforme au schéma", () => {
    const { layers, splat, roadLayer } = roads;
    expect(roadLayer).toBeGreaterThanOrEqual(0);
    expect(layers[roadLayer]!.materialId).toBe("ground.dirt.packed");
    const n = s.biomes.splatResolution;
    const L = layers.length;
    for (let t = 0; t < n * n; t++) {
      let sum = 0;
      for (let k = 0; k < L; k++) sum += splat[t * L + k]!;
      expect(sum).toBe(255);
    }
    // sous l'axe d'une route (classe road, 6 m sur des texels de 8 m) : couche majoritaire
    const road = net.segments.find((x) => x.roadClass === "road" && !x.isBridge)!;
    const mid = road.points[Math.floor(road.points.length / 2)]!;
    const ts = 1024 / n;
    const t = Math.floor((mid[2] + 512) / ts) * n + Math.floor((mid[0] + 512) / ts);
    expect(splat[t * L + roadLayer]!).toBeGreaterThan(100);
    // la carte des biomes d'origine n'est pas modifiée
    expect(s.biomes.splat).not.toBe(splat);
    TerrainSchema.parse({
      sizeM: 1024,
      resolution: 129,
      heights: s.hydro.heights.data,
      minHeightM: 0,
      maxHeightM: 1,
      seaLevelM: null,
      layers,
      splatResolution: n,
      splat,
      biomeIds: s.biomes.biomeIds,
      biomeMap: s.biomes.biomeMap,
    });
  });

  it("masques d'occupation : une capsule par pas de tronçon, aucune ne touche l'emprise d'un POI", () => {
    const steps = net.segments.reduce((acc, x) => acc + x.points.length - 1, 0);
    expect(roads.masks).toHaveLength(steps);
    expect(roads.poiAccess).toHaveLength(1);
    for (const acc of roads.poiAccess) {
      expect(acc.yawDeg % 22.5).toBe(0);
      const poi = sites.pois.find((p) => p.id === acc.poiId)!;
      const asset = MOCK_CATALOG.assets.find((a) => a.id === poi.assetId)!;
      const fp = footprintShape(asset.placement.footprint, poi.position[0], poi.position[2], acc.yawDeg);
      for (const m of roads.masks) expect(shapesIntersect(fp, m.shape)).toBe(false);
      // l'accès est devant la porte : l'avant de l'asset regarde le nœud d'accès
      const node = nodeById.get(acc.nodeId)!;
      const front = rotateYaw(0, -1, acc.yawDeg);
      const dx = node.position[0] - poi.position[0];
      const dz = node.position[2] - poi.position[2];
      expect((front[0] * dx + front[1] * dz) / Math.hypot(dx, dz)).toBeGreaterThan(0.85);
    }
  });

  it("déterminisme : deux résolutions donnent le même réseau, le même terrain et les mêmes sols", () => {
    const again = solveAll(blueprint());
    expect(again.roads.network).toEqual(net);
    expect(again.sites.sites).toEqual(sites.sites);
    expect(again.hydro.heights.data).toEqual(s.hydro.heights.data);
    expect(again.roads.splat).toEqual(roads.splat);
  });
});

describe("routes — ponts et cas limites", () => {
  it(
    "un fleuve entre deux villages reliés : pont au-dessus de l'eau, pente tenue",
    () => {
      let withBridge = 0;
      for (const seed of [11, 12, 13, 14, 15]) {
        const s = solveAll(
          blueprint((bp) => {
            bp.seed = seed;
            bp.terrain.archetype = "plains";
            bp.terrain.features = [{ id: "grand-fleuve", kind: "river", anchor: "north", magnitude: "high" }];
            bp.settlements = [
              { id: "rive-ouest", title: "Rive ouest", kind: "village", size: "small", styleKitId: "medieval_timber", layout: "organic", anchor: "west", siteHints: ["near_river"] },
              { id: "rive-est", title: "Rive est", kind: "village", size: "small", styleKitId: "medieval_timber", layout: "organic", anchor: "east", siteHints: ["near_river"] },
            ];
            bp.pois = [];
            bp.relations = [
              { type: "separated_by", a: "rive-ouest", b: "rive-est", by: "river" },
              { type: "road", from: "rive-ouest", to: "rive-est", roadClass: "road" },
            ];
            bp.roads.externalConnections = [];
          }),
        );
        const { roads, hydro } = s;
        expect(checkRoadsConnected(roads.network, requiredIds(s.sites)).passed).toBe(true);
        expect(checkRoadGrade(roads.network, 12).passed).toBe(true);
        expect(roads.roadRelations[0]!.connected).toBe(true);
        const bridges = roads.network.segments.filter((x) => x.isBridge);
        if (bridges.length > 0) withBridge++;
        const riverPts = hydro.water.rivers.flatMap((r) => r.points);
        for (const b of bridges) {
          expect(b.from.startsWith("bridgehead") || b.to.startsWith("bridgehead")).toBe(true);
          // tablier : au-dessus de la surface de l'eau la plus proche
          for (const p of b.points) {
            let best: Vec3 | null = null;
            let bestD = Infinity;
            for (const q of riverPts) {
              const d = Math.hypot(q[0] - p[0], q[2] - p[2]);
              if (d < bestD) {
                bestD = d;
                best = q;
              }
            }
            if (best && bestD < 6) expect(p[1]).toBeGreaterThan(best[1] + 0.4);
          }
        }
      }
      expect(withBridge).toBeGreaterThanOrEqual(3);
    },
    60_000,
  );

  it("aucun lieu : les sorties sont reliées entre elles ; rien du tout : réseau vide mais connexe", () => {
    const exitsOnly = solveAll(
      blueprint((bp) => {
        bp.settlements = [];
        bp.pois = [];
        bp.relations = [];
        bp.gameplay.spawnAt = null;
        bp.gameplay.objectives = [];
        bp.roads.externalConnections = ["north", "south", "center", "north"];
      }),
    );
    const r1 = exitsOnly.roads;
    expect(r1.exits.map((e) => e.compass)).toEqual(["north", "south"]);
    expect(r1.warnings.some((w) => w.code === "exit-invalid")).toBe(true);
    expect(reachable(r1.network, "edge-north").has("edge-south")).toBe(true);
    expect(r1.network.nodes.find((n) => n.id === "edge-north")!.position[2]).toBe(-512);
    expect(checkRoadGrade(r1.network, 12).passed).toBe(true);
    const nothing = solveAll(
      blueprint((bp) => {
        bp.settlements = [];
        bp.pois = [];
        bp.relations = [];
        bp.gameplay.spawnAt = null;
        bp.gameplay.objectives = [];
        bp.roads.externalConnections = [];
      }),
    );
    expect(nothing.roads.network).toEqual({ nodes: [], segments: [] });
    expect(checkRoadsConnected(nothing.roads.network, []).passed).toBe(true);
    expect(nothing.roads.splat).toEqual(nothing.biomes.splat);
  });

  it("invariants : réseau coupé, lieu absent et pente excessive détectés", () => {
    const p = (x: number, y: number, z: number): Vec3 => [x, y, z];
    const net: RoadNetwork = {
      nodes: [
        { id: "a", kind: "settlement", position: p(0, 0, 0) },
        { id: "b", kind: "settlement", position: p(100, 5, 0) },
        { id: "c", kind: "poi", position: p(0, 0, 100) },
        { id: "d", kind: "map_edge", position: p(-512, 0, 100) },
      ],
      segments: [
        { id: "s1", from: "a", to: "b", roadClass: "road", widthM: 6, points: [p(0, 0, 0), p(50, 2, 0), p(100, 5, 0)], materialId: "m.x", isBridge: false },
        { id: "s2", from: "c", to: "d", roadClass: "path", widthM: 1.8, points: [p(0, 0, 100), p(-512, 0, 100)], materialId: "m.x", isBridge: false },
      ],
    };
    const cut = checkRoadsConnected(net, ["a", "b", "c"]);
    expect(cut.passed).toBe(false);
    expect(cut.components).toBe(2);
    expect(cut.detail).toContain("2 composantes connexes");
    expect(cut.detail).toContain("1 sortie de carte");
    expect(checkRoadsConnected({ nodes: net.nodes, segments: [...net.segments, { ...net.segments[0]!, id: "s3", from: "b", to: "c" }] }, ["a", "zz"]).detail).toContain("zz");
    expect(maxRoadGradePercent(net)).toBeCloseTo(6, 9);
    expect(checkRoadGrade(net, 6).passed).toBe(true);
    const steep = checkRoadGrade(net, 5);
    expect(steep.passed).toBe(false);
    expect(steep.detail).toBe("pente max 6 % (limite 5 %)");
  });
});

describe("robustesse — neuf archétypes", () => {
  it(
    "réseau connexe et pente tenue avec quatre lieux, deux POIs, un fleuve et trois sorties",
    () => {
      for (const arch of TerrainArchetypeSchema.options) {
        const s = solveAll(
          blueprint((bp) => {
            bp.seed = 4242;
            bp.terrain.archetype = arch;
            bp.terrain.features = [{ id: "grand-fleuve", kind: "river", anchor: "north", magnitude: "high" }];
            if (isMaritimeArchetype(arch)) {
              bp.terrain.elevationRangeM = [-40, 180];
              bp.terrain.seaLevelM = 0;
            }
            bp.settlements = [
              { id: "alpha", title: "Alpha", kind: "town", size: "medium", styleKitId: "medieval_timber", layout: "grid", anchor: "west", siteHints: ["near_river", "flat"] },
              { id: "beta", title: "Beta", kind: "hamlet", size: "small", styleKitId: "medieval_timber", layout: "organic", anchor: "east", siteHints: ["forest_edge"] },
              { id: "gamma", title: "Gamma", kind: "harbor", size: "small", styleKitId: "medieval_timber", layout: "linear", anchor: "south", siteHints: [] },
              { id: "delta", title: "Delta", kind: "farmstead", size: "tiny", styleKitId: "medieval_timber", layout: "organic", anchor: null, siteHints: ["remote"] },
            ];
            bp.pois = [
              { id: "tower", title: "Tour", assetTags: ["watchtower"], anchor: "north_east", siteHints: ["hilltop"] },
              { id: "well", title: "Puits", assetTags: ["well"], anchor: null, siteHints: ["valley_floor"] },
            ];
            bp.relations = [
              { type: "road", from: "alpha", to: "tower", roadClass: "track" },
              { type: "higher_than", a: "tower", b: "alpha" },
              { type: "near", a: "beta", b: "well", distance: "low" },
            ];
            bp.roads.externalConnections = ["west", "east", "north"];
            bp.gameplay.spawnAt = "alpha";
            bp.gameplay.objectives = [];
          }),
        );
        RoadNetworkSchema.parse(s.roads.network);
        for (const r of s.sites.settlements) ResolvedSettlementSchema.parse(r);
        for (const p of s.sites.pois) ResolvedPoiSchema.parse(p);
        const conn = checkRoadsConnected(s.roads.network, requiredIds(s.sites));
        expect(conn.passed, `${arch} : ${conn.detail}`).toBe(true);
        const grade = checkRoadGrade(s.roads.network, 12);
        expect(grade.passed, `${arch} : ${grade.detail}`).toBe(true);
        expect(s.roads.roadRelations[0]!.connected).toBe(true);
        expect(s.sites.sites).toHaveLength(6);
      }
    },
    120_000,
  );

  it("513² : sites et routes du blueprint simulé en moins de 3 s", () => {
    const bp = blueprint();
    const terrain = solveTerrain(bp, { resolution: 513 });
    const hydro = solveHydrology(terrain, bp);
    const biomes = solveBiomes(bp, MOCK_CATALOG, terrain, hydro);
    const elapsed = cpuTimer();
    const sites = solveSites(bp, MOCK_CATALOG, terrain, hydro, biomes);
    const roads = solveRoads(bp, MOCK_CATALOG, terrain, hydro, biomes, sites);
    const ms = elapsed();
    expect(checkRoadsConnected(roads.network, requiredIds(sites)).passed).toBe(true);
    expect(checkRoadGrade(roads.network, 12).passed).toBe(true);
    expect(ms).toBeLessThan(3000);
  }, 60_000);
});
