/**
 * C5 — Urbanisme et grammaire de bâtiments.
 * Critères du jalon : aucun bâtiment sur une route ; toute porte est à moins de 12 m d'une rue ;
 * les modules assemblés ont leurs sockets appariés. Chacun est vérifié par un oracle
 * indépendant du code testé (intersections exactes emprise–chaussée recalculées depuis le
 * réseau, distances porte–axe recalculées, appariement des sockets recalculé en espace monde
 * par produit de quaternions), sur les quatre plans (`linear`, `grid`, `radial`, `organic`),
 * plusieurs graines, le kit simulé (préfabriqués) et un kit modulaire d'essai.
 * S'y ajoutent : briques (lacets, quaternions, partitions, emprises, découpe de polygones,
 * plateformes), structure du réseau complété (pente, connexité, aucun croisement hors nœud),
 * îlots qui pavent l'enveloppe, façades tournées vers la rue, terrain aplani sous l'emprise,
 * mobilier (lanternes, pièce centrale, clôtures chaînées), budget d'instances, schémas Zod,
 * déterminisme, robustesse sur les neuf archétypes et temps de calcul.
 */
import { describe, expect, it } from "vitest";
import {
  ResolvedSettlementSchema,
  RoadNetworkSchema,
  SlugSchema,
  TerrainArchetypeSchema,
  TerrainSchema,
  createRng,
  quatFromYawDeg,
  type AssetManifest,
  type CatalogSnapshot,
  type MapBlueprint,
  type Quat,
  type Socket,
  type StyleKit,
  type Vec2,
  type Vec3,
} from "@terraloom/contracts";
import { MOCK_BLUEPRINT, MOCK_CATALOG } from "@terraloom/contracts/mocks";
import { capsule, convexPolygon, pointInPolygon, rotateYaw, segmentsIntersect, shapesIntersect, signedArea } from "../src/core/geometry";
import { OCCUPANCY_LAYERS } from "../src/core/occupancy";
import { Field2D } from "../src/core/field";
import { solveBiomes, type BiomeStageResult } from "../src/stages/biomes";
import { WATER_LAND, solveHydrology, type HydrologyResult } from "../src/stages/hydrology";
import { checkRoadGrade, checkRoadsConnected, solveRoads, type RoadStageResult } from "../src/stages/roads";
import { solveSites, type SitesResult } from "../src/stages/sites";
import { isMaritimeArchetype, solveTerrain, type TerrainStageResult } from "../src/stages/terrain";
import { DOOR_STREET_MAX_M, PAD_STEP_MAX_M, parcelTarget, solveUrban, type UrbanStageResult } from "../src/stages/urban";
import {
  MARKER_SOCKET_TYPES,
  YAW90,
  analyzeKit,
  applyYaw,
  assembleBuilding,
  composeYaw,
  findUnpairedSockets,
  footprintPolygon,
  partitionLength,
  pickFootprint,
  quatFromYaw,
  rolesCompatible,
  yawFacing,
  type Assembly,
  type FootprintShape,
  type Yaw,
} from "../src/urban/building-grammar";
import { LOCK_ROAD, PadGrid, clipHalfPlane, footprintSamples, rectInPolygon, subdivideBlock, tanDeg } from "../src/urban/parcels";
import { cpuTimer } from "./cpu-time";

// =====================================================================================
// kit modulaire d'essai (sockets conformes à la grammaire documentée)
// =====================================================================================

const S2 = 0.7071067811865476;
/** Rotations de socket : normale sortante (+Z du socket) vers ±X, ±Y, ±Z. */
const ROT: Record<"px" | "nx" | "py" | "ny" | "pz" | "nz", Quat> = {
  px: [0, S2, 0, S2],
  nx: [0, -S2, 0, S2],
  py: [-S2, 0, 0, S2],
  ny: [S2, 0, 0, S2],
  pz: [0, 0, 0, 1],
  nz: [0, 1, 0, 0],
};

function sock(id: string, type: string, role: Socket["role"], position: Vec3, rot: keyof typeof ROT): Socket {
  return { id, type, role, position, rotation: ROT[rot], payload: null };
}

function moduleAsset(id: string, tags: string[], w: number, h: number, d: number, sockets: Socket[]): AssetManifest {
  return {
    id,
    version: 1,
    title: id,
    description: "module d'essai",
    category: "building_module",
    tags,
    biomes: [],
    styleIds: ["test_modular"],
    bounds: { min: [-w / 2, 0, -d / 2], max: [w / 2, h, d / 2] },
    lods: [],
    imposter: null,
    collision: { type: "box", uri: null },
    sockets,
    materialSlots: [],
    placement: {
      footprint: { shape: "rect", halfExtentsM: [w / 2, d / 2] },
      alignToSlope: 0,
      maxSlopeDeg: 10,
      sinkDepthM: 0,
      scaleRange: [1, 1],
      randomYaw: false,
      yawSnapDeg: 90,
      flattenTerrain: true,
    },
    proxy: [{ primitive: "box", size: [w, h, d], offset: [0, h / 2, 0], color: [0.7, 0.6, 0.5] }],
    thumbnails: [],
    castShadows: true,
    recipe: null,
    license: "CC0-1.0",
    author: "test",
  };
}

/** Sockets d'un module de façade de `units` pas : bords ±X, empilement haut/bas par pas. */
function facadeSockets(units: number, edgeType = "wall.edge"): Socket[] {
  const w = 3 * units;
  const s = [sock("edge-l", edgeType, "neutral", [-w / 2, 0, 0], "nx"), sock("edge-r", edgeType, "neutral", [w / 2, 0, 0], "px")];
  for (let k = 0; k < units; k++) {
    const x = -w / 2 + 1.5 + 3 * k;
    s.push(sock(`top-${k}`, "stack.3m", "plug", [x, 3, 0], "py"), sock(`bottom-${k}`, "stack.3m", "receptacle", [x, 0, 0], "ny"));
  }
  return s;
}

function stackSockets(units: number, y: number, top: boolean): Socket[] {
  const out: Socket[] = [];
  for (let k = 0; k < units; k++) {
    const x = -1.5 * units + 1.5 + 3 * k;
    out.push(top ? sock(`top-${k}`, "stack.3m", "plug", [x, y, 0], "py") : sock(`bottom-${k}`, "stack.3m", "receptacle", [x, 0, 0], "ny"));
  }
  return out;
}

const DOOR_MARKER: Socket = { id: "door", type: "door.entry", role: "neutral", position: [0, 0, -0.15], rotation: ROT.nz, payload: null };

const TEST_MODULES: AssetManifest[] = [
  moduleAsset("mod.wall.3m", ["wall"], 3, 3, 0.3, facadeSockets(1)),
  moduleAsset("mod.wall.6m", ["wall"], 6, 3, 0.3, facadeSockets(2)),
  moduleAsset("mod.window.3m", ["window"], 3, 3, 0.3, facadeSockets(1)),
  moduleAsset("mod.door.3m", ["door"], 3, 3, 0.3, [...facadeSockets(1), DOOR_MARKER]),
  moduleAsset("mod.corner.outer", ["corner"], 0.4, 3, 0.4, [sock("a", "wall.edge", "neutral", [0, 0, 0], "px"), sock("b", "wall.edge", "neutral", [0, 0, 0], "pz")]),
  moduleAsset("mod.corner.inner", ["corner"], 0.4, 3, 0.4, [sock("a", "wall.edge", "neutral", [0, 0, 0], "px"), sock("b", "wall.edge", "neutral", [0, 0, 0], "nz")]),
  moduleAsset("mod.roof.3m", ["roof"], 3, 1.5, 3, stackSockets(1, 0, false)),
  moduleAsset("mod.roof.6m", ["roof"], 6, 1.5, 3, stackSockets(2, 0, false)),
  moduleAsset("mod.foundation.3m", ["foundation"], 3, 0.5, 0.4, stackSockets(1, 0.5, true)),
  moduleAsset("mod.foundation.6m", ["foundation"], 6, 0.5, 0.4, stackSockets(2, 0.5, true)),
  // variantes défectueuses (kits négatifs)
  moduleAsset("mod.door.odd", ["door"], 3, 3, 0.3, [...facadeSockets(1, "door.edge"), DOOR_MARKER]),
  moduleAsset("mod.wall.bare", ["wall"], 3, 3, 0.3, []),
  moduleAsset("mod.door.bare", ["door"], 3, 3, 0.3, [DOOR_MARKER]),
  moduleAsset("mod.wall.oblique", ["wall"], 3, 3, 0.3, [sock("edge-l", "wall.edge", "neutral", [-1.5, 0, 0], "nx"), { id: "skew", type: "wall.edge", role: "neutral", position: [1.5, 0, 0], rotation: [0, 0.3826834, 0, 0.9238795], payload: null }]),
  moduleAsset("mod.wall.2_5m", ["wall"], 2.5, 3, 0.3, []),
];

const TEST_KIT: StyleKit = {
  id: "test_modular",
  title: "Kit modulaire d'essai",
  description: "Murs, portes et fenêtres à sockets, coins extérieur et intérieur, toits et fondations.",
  moduleWidthM: 3,
  floorHeightM: 3,
  floors: [1, 2],
  footprints: [
    { shape: "rect", widthModules: [2, 4], depthModules: [2, 3], weight: 3 },
    { shape: "l_shape", widthModules: [3, 4], depthModules: [3, 4], weight: 1 },
    { shape: "u_shape", widthModules: [4, 5], depthModules: [3, 4], weight: 1 },
  ],
  roof: { type: "flat", pitchDeg: 0 },
  modules: {
    wall: ["mod.wall.3m", "mod.wall.6m"],
    door: ["mod.door.3m"],
    window: ["mod.window.3m"],
    corner: ["mod.corner.outer", "mod.corner.inner"],
    roof: ["mod.roof.3m", "mod.roof.6m"],
    foundation: ["mod.foundation.3m", "mod.foundation.6m"],
  },
  prefabs: [],
  props: MOCK_CATALOG.styleKits[0]!.props,
  biomes: [],
};

function kitVariant(id: string, edit: (k: StyleKit) => void): StyleKit {
  const k = structuredClone(TEST_KIT);
  k.id = id;
  edit(k);
  return k;
}

const MODULAR_CATALOG: CatalogSnapshot = {
  ...MOCK_CATALOG,
  version: "test-modular",
  assets: [...MOCK_CATALOG.assets, ...TEST_MODULES],
  styleKits: [
    ...MOCK_CATALOG.styleKits,
    TEST_KIT,
    // préfabriqués et modules mélangés
    kitVariant("test_mixed", (k) => {
      k.prefabs = MOCK_CATALOG.styleKits[0]!.prefabs.slice();
    }),
  ],
};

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
  cat: CatalogSnapshot;
  terrain: TerrainStageResult;
  hydro: HydrologyResult;
  biomes: BiomeStageResult;
  sites: SitesResult;
  roads: RoadStageResult;
  /** Hauteurs avant l'étape urbaine. */
  before: Float32Array;
  urban: UrbanStageResult;
}

function solveAll(bp: MapBlueprint, cat: CatalogSnapshot = MOCK_CATALOG, resolution = 129): Solved {
  const terrain = solveTerrain(bp, { resolution });
  const hydro = solveHydrology(terrain, bp);
  const biomes = solveBiomes(bp, cat, terrain, hydro);
  const sites = solveSites(bp, cat, terrain, hydro, biomes);
  const roads = solveRoads(bp, cat, terrain, hydro, biomes, sites);
  const before = hydro.heights.data.slice();
  const urban = solveUrban(bp, cat, terrain, hydro, biomes, sites, roads);
  return { bp, cat, terrain, hydro, biomes, sites, roads, before, urban };
}

/** Village en plaine (bourg) : terrain doux, toutes les rues du plan peuvent naître. */
function flatTown(layout: MapBlueprint["settlements"][number]["layout"], edit: (bp: MapBlueprint) => void = () => {}): MapBlueprint {
  return blueprint((bp) => {
    bp.terrain.archetype = "plains";
    bp.terrain.elevationRangeM = [20, 40];
    bp.terrain.features = bp.terrain.features.filter((f) => f.kind !== "ridge");
    bp.settlements[0]!.kind = "town";
    bp.settlements[0]!.size = "medium";
    bp.settlements[0]!.layout = layout;
    edit(bp);
  });
}

const LAYOUTS = ["linear", "grid", "radial", "organic"] as const;

/** Point intérieur d'un polygone simple : milieu du plus long segment intérieur sur la ligne de balayage médiane. */
function interiorPoint(poly: readonly Vec2[]): Vec2 {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of poly) {
    lo = Math.min(lo, p[1]);
    hi = Math.max(hi, p[1]);
  }
  const z = lo + (hi - lo) * 0.5137; // évite de passer exactement par un sommet
  const xs: number[] = [];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j]!;
    const b = poly[i]!;
    if ((a[1] > z) !== (b[1] > z)) xs.push(a[0] + ((z - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
  }
  xs.sort((p, q) => p - q);
  let best: Vec2 = [(xs[0]! + xs[1]!) / 2, z];
  let width = -1;
  for (let k = 0; k + 1 < xs.length; k += 2)
    if (xs[k + 1]! - xs[k]! > width) {
      width = xs[k + 1]! - xs[k]!;
      best = [(xs[k]! + xs[k + 1]!) / 2, z];
    }
  return best;
}

function requiredIds(s: Solved): string[] {
  return [...s.urban.settlements.map((x) => x.id), ...s.sites.pois.map((x) => x.id)];
}

// ---- quaternions (oracle indépendant du code testé)

function qmul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}

function qrot(q: Quat, v: Vec3): Vec3 {
  const p = qmul(qmul(q, [v[0], v[1], v[2], 0]), [-q[0], -q[1], -q[2], q[3]]);
  return [p[0], p[1], p[2]];
}

interface WorldSocket {
  instance: number;
  type: string;
  role: Socket["role"];
  p: Vec3;
  n: Vec3;
}

/** Sockets structurels d'instances posées, en espace monde. */
function worldSockets(u: UrbanStageResult, cat: CatalogSnapshot, instances: number[]): WorldSocket[] {
  const byId = new Map(cat.assets.map((a) => [a.id, a]));
  const out: WorldSocket[] = [];
  for (const k of instances) {
    const inst = u.instances[k]!;
    const asset = byId.get(inst.assetId)!;
    for (const s of asset.sockets) {
      if (MARKER_SOCKET_TYPES.includes(s.type)) continue;
      const r = qrot(inst.rotation, s.position);
      out.push({ instance: k, type: s.type, role: s.role, p: [inst.position[0] + r[0], inst.position[1] + r[1], inst.position[2] + r[2]], n: qrot(qmul(inst.rotation, s.rotation), [0, 0, 1]) });
    }
  }
  return out;
}

/** Nombre de partenaires de chaque socket (même type, rôles compatibles, coïncidents à 1 cm, normales opposées). */
function partnerCounts(socks: WorldSocket[]): number[] {
  // hachage par cellules de 5 cm (les 27 voisines couvrent la tolérance de 1 cm)
  const cell = 0.05;
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const grid = new Map<string, number[]>();
  socks.forEach((s, i) => {
    const k = key(Math.floor(s.p[0] / cell), Math.floor(s.p[1] / cell), Math.floor(s.p[2] / cell));
    grid.set(k, [...(grid.get(k) ?? []), i]);
  });
  return socks.map((a, i) => {
    let n = 0;
    const cx = Math.floor(a.p[0] / cell);
    const cy = Math.floor(a.p[1] / cell);
    const cz = Math.floor(a.p[2] / cell);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (const j of grid.get(key(cx + dx, cy + dy, cz + dz)) ?? []) {
            const b = socks[j]!;
            if (i === j || a.instance === b.instance || a.type !== b.type || !rolesCompatible(a.role, b.role)) continue;
            const d = Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]);
            const dot = a.n[0] * b.n[0] + a.n[1] * b.n[1] + a.n[2] * b.n[2];
            if (d <= 0.0101 && dot < -0.999) n++;
          }
    return n;
  });
}

function distToSegment(px: number, pz: number, a: Vec3, b: Vec3): number {
  const dx = b[0] - a[0];
  const dz = b[2] - a[2];
  const L2 = dx * dx + dz * dz;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[2]) * dz) / L2)) : 0;
  return Math.hypot(px - (a[0] + t * dx), pz - (a[2] + t * dz));
}

/** Distance (m) d'un point à l'axe de la voie (hors pont) la plus proche. */
function streetDistance(u: UrbanStageResult, x: number, z: number): { d: number; q: Vec2 } {
  let best = Infinity;
  let q: Vec2 = [x, z];
  for (const s of u.network.segments) {
    if (s.isBridge) continue;
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1]!;
      const b = s.points[i]!;
      const d = distToSegment(x, z, a, b);
      if (d < best) {
        best = d;
        const dx = b[0] - a[0];
        const dz = b[2] - a[2];
        const L2 = dx * dx + dz * dz;
        const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / L2)) : 0;
        q = [a[0] + t * dx, a[2] + t * dz];
      }
    }
  }
  return { d: best, q };
}

/** Les trois critères du jalon, plus façade, sol et chevauchements, recalculés indépendamment. */
function checkCriteria(s: Solved, label: string): void {
  const u = s.urban;
  // capsules de toutes les chaussées, recalculées depuis le réseau publié
  const capsules = u.network.segments.flatMap((seg) => seg.points.slice(1).map((b, i) => capsule(seg.points[i]![0], seg.points[i]![2], b[0], b[2], seg.widthM / 2)));
  for (const [bi, b] of u.buildings.entries()) {
    const shape = convexPolygon(b.corners);
    // 1. aucun bâtiment sur une route (dégagement compris)
    for (const c of capsules) expect(shapesIntersect(shape, c), `${label} : bâtiment ${bi} sur une chaussée`).toBe(false);
    // 2. porte à moins de 12 m de l'axe d'une rue, du côté de la façade
    const dn = streetDistance(u, b.door[0], b.door[2]);
    expect(dn.d, `${label} : porte du bâtiment ${bi}`).toBeLessThan(12);
    expect(Math.abs(dn.d - b.doorStreetM)).toBeLessThan(1e-9);
    const [fx, fz] = applyYaw(b.yaw, 0, -1);
    expect((dn.q[0] - b.door[0]) * fx + (dn.q[1] - b.door[2]) * fz, `${label} : façade ${bi} tournée vers la rue`).toBeGreaterThan(0);
    // sol : jamais sous le plancher, enfoui d'au plus PAD_STEP_MAX_M
    for (const [x, z] of footprintSamples(b.corners)) {
      // Field2D.sample est bit à bit identique à sampleTerrainHeight des contrats (jalon C1)
      const h = s.hydro.heights.sample(x, z);
      expect(h - b.groundM, `${label} : sol du bâtiment ${bi}`).toBeGreaterThan(-1e-4);
      expect(h - b.groundM).toBeLessThan(PAD_STEP_MAX_M + 1e-4);
    }
    // instances du bâtiment : dans l'emprise, au sol
    for (let k = b.firstInstance; k < b.firstInstance + b.instanceCount; k++) {
      const inst = u.instances[k]!;
      expect(inst.building).toBe(bi);
      const [lx, lz] = applyYaw({ c: b.yaw.c, s: -b.yaw.s }, inst.position[0] - b.center[0], inst.position[2] - b.center[1]);
      expect(lx).toBeGreaterThanOrEqual(b.minX - 1e-6);
      expect(lx).toBeLessThanOrEqual(b.maxX + 1e-6);
      expect(lz).toBeGreaterThanOrEqual(b.minZ - 1e-6);
      expect(lz).toBeLessThanOrEqual(b.maxZ + 1e-6);
      expect(inst.position[1]).toBeGreaterThanOrEqual(b.groundM - 1e-6 - (b.kind === "prefab" ? s.cat.assets.find((a) => a.id === inst.assetId)!.placement.sinkDepthM : 0));
    }
    // 3. modules assemblés : chaque socket structurel a exactement un partenaire
    if (b.kind === "modular") {
      const ids = Array.from({ length: b.instanceCount }, (_v, k) => b.firstInstance + k);
      const socks = worldSockets(u, s.cat, ids);
      expect(socks.length).toBe(2 * b.socketPairs);
      expect(partnerCounts(socks).every((n) => n === 1), `${label} : sockets du bâtiment ${bi}`).toBe(true);
      expect(ids.filter((k) => u.instances[k]!.assetId.startsWith("mod.door")).length).toBe(1);
    }
  }
  // aucune emprise de l'index n'en chevauche une autre
  const fps = u.occupancy.list(OCCUPANCY_LAYERS.footprint);
  for (let i = 0; i < fps.length; i++)
    for (let j = i + 1; j < fps.length; j++) expect(shapesIntersect(fps[i]!.shape, fps[j]!.shape), `${label} : emprises ${i} et ${j}`).toBe(false);
  // le réseau complété garde ses invariants
  RoadNetworkSchema.parse(u.network);
  const conn = checkRoadsConnected(u.network, requiredIds(s));
  expect(conn.passed, `${label} : ${conn.detail}`).toBe(true);
  const grade = checkRoadGrade(u.network, s.bp.roads.maxGradePercent);
  expect(grade.passed, `${label} : ${grade.detail}`).toBe(true);
  for (const r of u.settlements) {
    ResolvedSettlementSchema.parse(r);
    expect(r.buildingCount).toBe(u.buildings.filter((b) => b.settlementId === r.id).length);
  }
}

const SEEDS = Array.from({ length: 6 }, (_v, k) => MOCK_BLUEPRINT.seed + k * 104729);

// =====================================================================================
// briques
// =====================================================================================

describe("grammaire — lacets, quaternions, sockets", () => {
  it("quatFromYaw et yawFacing concordent avec quatFromYawDeg et rotateYaw des contrats", () => {
    for (let k = 0; k < 16; k++) {
      const deg = k * 22.5;
      const c = Math.cos((deg * Math.PI) / 180);
      const s = Math.sin((deg * Math.PI) / 180);
      const q = quatFromYaw({ c, s });
      const ref = quatFromYawDeg(deg);
      const sameSign = q[1] * ref[1] + q[3] * ref[3] >= 0 ? 1 : -1;
      for (let i = 0; i < 4; i++) expect(q[i]! * sameSign).toBeCloseTo(ref[i]!, 12);
      // yawFacing : l'avant (−Z local) regarde la direction voulue
      const f: Vec2 = [Math.sin(k), Math.cos(k * 1.7)];
      const n = Math.hypot(f[0], f[1]);
      const y = yawFacing(f[0] / n, f[1] / n);
      const front = applyYaw(y, 0, -1);
      expect(front[0]).toBeCloseTo(f[0] / n, 12);
      expect(front[1]).toBeCloseTo(f[1] / n, 12);
    }
    // composition = somme des angles ; lacets à 90° exacts en entiers
    const a: Yaw = { c: Math.cos(0.3), s: Math.sin(0.3) };
    const b: Yaw = { c: Math.cos(1.1), s: Math.sin(1.1) };
    const ab = composeYaw(a, b);
    expect(ab.c).toBeCloseTo(Math.cos(1.4), 14);
    expect(ab.s).toBeCloseTo(Math.sin(1.4), 14);
    for (const y of YAW90) for (const v of [y.c, y.s]) expect(Number.isInteger(v)).toBe(true);
    // applyYaw = rotateYaw des contrats
    for (const y of YAW90) {
      const deg = (Math.atan2(y.s, y.c) * 180) / Math.PI;
      const p = applyYaw(y, 2, -3);
      const r = rotateYaw(2, -3, deg);
      expect(p[0]).toBeCloseTo(r[0], 12);
      expect(p[1]).toBeCloseTo(r[1], 12);
    }
  });

  it("analyse des sockets : normales axiales, marqueurs ignorés, oblique refusé, largeur hors grille refusée", () => {
    const a = analyzeKit(
      kitVariant("t", (k) => {
        k.modules.wall = ["mod.wall.3m", "mod.wall.oblique", "mod.wall.2_5m", "absent.module"];
      }),
      MODULAR_CATALOG,
    );
    expect(a.modules.wall.map((m) => m.asset.id)).toEqual(["mod.wall.3m"]);
    expect(a.issues.some((i) => i.includes("mod.wall.oblique") && i.includes("oblique"))).toBe(true);
    expect(a.issues.some((i) => i.includes("mod.wall.2_5m") && i.includes("grille"))).toBe(true);
    expect(a.issues.some((i) => i.includes("absent.module"))).toBe(true);
    const door = a.modules.door[0]!;
    expect(door.doorMarker).toEqual([0, 0, -0.15]);
    expect(door.sockets.map((s) => s.normal)).toEqual([
      [-1, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
    ]);
    expect(a.foundationHeightM).toBe(0.5);
    expect(a.assemblable).toBe(true);
    // marqueurs : jamais structurels ; rôles
    expect(rolesCompatible("plug", "receptacle")).toBe(true);
    expect(rolesCompatible("neutral", "neutral")).toBe(true);
    expect(rolesCompatible("plug", "plug")).toBe(false);
    expect(rolesCompatible("neutral", "plug")).toBe(false);
  });

  it("partitionLength : somme exacte, largeurs permises seulement, null si impossible", () => {
    const rng = createRng(11);
    for (let n = 1; n <= 30; n++) {
      const p = partitionLength(n, [2, 3], rng);
      if (n === 1) expect(p).toBeNull();
      else {
        expect(p!.reduce((x, y) => x + y, 0)).toBe(n);
        expect(p!.every((w) => w === 2 || w === 3)).toBe(true);
      }
    }
    expect(partitionLength(7, [2, 4], rng)).toBeNull();
  });

  it("emprises : aires de L et U exactes, orientation positive, façade avant = arête 0 vers +X ; tirage dans les bornes du kit", () => {
    const shapes: [FootprintShape, number, number, number, number, number][] = [
      ["rect", 3, 2, 0, 0, 6],
      ["l_shape", 4, 3, 2, 1, 10],
      ["l_shape", 4, 3, 9, 9, 6], // entaille bornée à (W − 1) × (D − 1)
      ["u_shape", 5, 4, 1, 2, 18],
      ["u_shape", 2, 2, 1, 1, 4], // trop petit pour un U : rectangle
    ];
    for (const [shape, W, D, a, b, area] of shapes) {
      for (const mirror of [false, true]) {
        const fp = footprintPolygon(shape, W, D, mirror, a, b);
        expect(signedArea(fp.polygon)).toBeCloseTo(area, 12);
        const [p0, p1] = [fp.polygon[0]!, fp.polygon[1]!];
        expect(p0).toEqual([-W / 2, -D / 2]);
        expect(p1).toEqual([W / 2, -D / 2]);
        for (let i = 0; i < fp.polygon.length; i++) {
          const p = fp.polygon[i]!;
          const q = fp.polygon[(i + 1) % fp.polygon.length]!;
          expect(p[0] === q[0] || p[1] === q[1]).toBe(true); // rectiligne
        }
      }
    }
    const rng = createRng(5);
    for (let k = 0; k < 200; k++) {
      const fp = pickFootprint(TEST_KIT, rng, 4, 3)!;
      expect(fp.widthUnits).toBeLessThanOrEqual(4);
      expect(fp.depthUnits).toBeLessThanOrEqual(3);
      const spec = TEST_KIT.footprints.find((f) => f.shape === fp.shape)!;
      expect(fp.widthUnits).toBeGreaterThanOrEqual(spec.widthModules[0]);
    }
    expect(pickFootprint(TEST_KIT, rng, 1, 1)).toBeNull();
  });
});

describe("grammaire — assemblage par sockets", () => {
  const kit = analyzeKit(TEST_KIT, MODULAR_CATALOG);

  /** Oracle : sockets en espace local du bâtiment, recalculés par quaternions. */
  function localPartners(asm: Assembly): number[] {
    const socks: WorldSocket[] = [];
    asm.placements.forEach((p, k) => {
      const q = quatFromYaw(p.yaw);
      for (const s of p.module.asset.sockets) {
        if (MARKER_SOCKET_TYPES.includes(s.type)) continue;
        const r = qrot(q, s.position);
        socks.push({ instance: k, type: s.type, role: s.role, p: [p.position[0] + r[0], p.position[1] + r[1], p.position[2] + r[2]], n: qrot(qmul(q, s.rotation), [0, 0, 1]) });
      }
    });
    return partnerCounts(socks);
  }

  it("rectangles, L et U de 1 à 2 étages : tous les sockets appariés, une seule porte en façade avant, façades complètes", () => {
    const cases: [FootprintShape, number, number][] = [
      ["rect", 1, 1],
      ["rect", 2, 2],
      ["rect", 4, 3],
      ["rect", 5, 2],
      ["l_shape", 3, 3],
      ["l_shape", 4, 4],
      ["u_shape", 4, 3],
      ["u_shape", 5, 4],
    ];
    let checked = 0;
    for (const [shape, W, D] of cases)
      for (const floors of [1, 2])
        for (const seed of [1, 2, 3]) {
          const fp = footprintPolygon(shape, W, D, seed === 2, 1 + (seed % 2), 1);
          const asm = assembleBuilding(kit, fp, floors, createRng(seed))!;
          expect(asm, `${shape} ${W}×${D} ${floors}`).not.toBeNull();
          expect(findUnpairedSockets(asm.placements)).toEqual([]);
          const partners = localPartners(asm);
          expect(partners.every((n) => n === 1)).toBe(true);
          expect(partners.length).toBe(2 * asm.pairs);
          // une porte, au rez-de-chaussée, sur la façade avant (−Z)
          const doors = asm.placements.filter((p) => p.module.role === "door");
          expect(doors).toHaveLength(1);
          expect(doors[0]!.level).toBe(0);
          expect(doors[0]!.position[2]).toBe((-D / 2) * 3);
          expect(asm.door[2]).toBeLessThan((-D / 2) * 3);
          // chaque niveau de façade couvre exactement le périmètre ; lacets à 90°
          let perimeter = 0;
          for (let i = 0; i < fp.polygon.length; i++) {
            const p = fp.polygon[i]!;
            const q = fp.polygon[(i + 1) % fp.polygon.length]!;
            perimeter += Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]);
          }
          for (let level = -1; level <= floors; level++) {
            const units = asm.placements.filter((p) => p.level === level && p.module.role !== "corner").reduce((n, p) => n + p.module.units, 0);
            expect(units, `${shape} niveau ${level}`).toBe(perimeter);
          }
          const corners = asm.placements.filter((p) => p.module.role === "corner");
          expect(corners).toHaveLength(fp.polygon.length * floors);
          for (const p of asm.placements) {
            expect([p.yaw.c, p.yaw.s].every((v) => v === 0 || v === 1 || v === -1)).toBe(true);
            expect(p.position[1]).toBe(p.level < 0 ? 0 : 0.5 + 3 * p.level);
          }
          expect(asm.heightM).toBeCloseTo(0.5 + 3 * floors + 1.5, 12);
          checked++;
        }
    expect(checked).toBe(48);
  });

  it("sockets incompatibles, rôles manquants : aucun assemblage, repli signalé ; modules sans sockets : assemblage libre", () => {
    const odd = analyzeKit(
      kitVariant("odd", (k) => {
        k.modules.door = ["mod.door.odd"];
      }),
      MODULAR_CATALOG,
    );
    expect(odd.assemblable).toBe(false);
    expect(odd.issues.some((i) => i.includes("aucun assemblage"))).toBe(true);
    const noCorner = analyzeKit(
      kitVariant("nocorner", (k) => {
        k.modules.corner = [];
      }),
      MODULAR_CATALOG,
    );
    expect(noCorner.assemblable).toBe(false);
    const noRoof = analyzeKit(
      kitVariant("noroof", (k) => {
        k.modules.roof = [];
      }),
      MODULAR_CATALOG,
    );
    expect(noRoof.assemblable).toBe(false); // le haut des murs resterait orphelin
    const bare = analyzeKit(
      kitVariant("bare", (k) => {
        k.modules = { wall: ["mod.wall.bare"], door: ["mod.door.bare"], window: [], corner: [], roof: [], foundation: [] };
      }),
      MODULAR_CATALOG,
    );
    expect(bare.assemblable).toBe(true);
    const asm = assembleBuilding(bare, footprintPolygon("rect", 3, 2, false, 0, 0), 2, createRng(1))!;
    expect(asm.placements).toHaveLength(20);
    expect(asm.pairs).toBe(0);
    const mock = analyzeKit(MOCK_CATALOG.styleKits[0]!, MOCK_CATALOG);
    expect(mock.assemblable).toBe(false);
    expect(mock.prefabs.map((p) => p.asset.id)).toEqual(["bld.house.timber_a", "bld.house.timber_b", "bld.barn.plank_a"]);
    expect(mock.prefabs[0]!.door).toEqual([0, 0, -4]);
    expect(mock.prefabs[2]!.door).toEqual([0, 0, -4.25]); // grange sans socket de porte : milieu de la façade
    expect(mock.props.length).toBe(5);
  });

  it("l'oracle détecte un socket orphelin ou ambigu", () => {
    const asm = assembleBuilding(kit, footprintPolygon("rect", 2, 2, false, 0, 0), 1, createRng(9))!;
    const broken = asm.placements.slice(0, -1).map((p) => ({ module: p.module, position: p.position, yaw: p.yaw }));
    expect(findUnpairedSockets(broken).length).toBeGreaterThan(0);
    const doubled = [...asm.placements, asm.placements[0]!].map((p) => ({ module: p.module, position: p.position, yaw: p.yaw }));
    expect(findUnpairedSockets(doubled).some((u) => u.reason === "ambiguous")).toBe(true);
  });
});

describe("parcelles et plateformes — briques", () => {
  it("tanDeg sans Math.tan : écart < 1e-12 sur [0°, 85°]", () => {
    for (let d = 0; d <= 85; d += 0.5) expect(Math.abs(tanDeg(d) - Math.tan((d * Math.PI) / 180))).toBeLessThan(1e-12 * Math.max(1, Math.tan((d * Math.PI) / 180)));
  });

  it("clipHalfPlane conserve l'aire (polygones convexes et concaves, 500 coupes)", () => {
    const rng = createRng(3);
    for (let k = 0; k < 500; k++) {
      // étoile irrégulière (concave)
      const n = 5 + Math.floor(rng() * 12);
      const poly: Vec2[] = [];
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const r = 10 + rng() * 30 * (i % 2 === 0 ? 1 : 0.4);
        poly.push([Math.cos(a) * r, Math.sin(a) * r]);
      }
      const t = rng() * Math.PI * 2;
      const nx = Math.cos(t);
      const nz = Math.sin(t);
      const d = (rng() - 0.5) * 30;
      const A = clipHalfPlane(poly, nx, nz, d);
      const B = clipHalfPlane(poly, -nx, -nz, -d);
      const area = signedArea(poly);
      expect((A.length ? signedArea(A) : 0) + (B.length ? signedArea(B) : 0)).toBeCloseTo(area, 6);
      for (const p of A) expect(nx * p[0] + nz * p[1]).toBeLessThanOrEqual(d + 1e-9);
    }
  });

  it("subdivideBlock pave l'îlot (aire conservée) en parcelles proches de la cible", () => {
    const block: Vec2[] = [
      [0, 0],
      [120, 0],
      [120, 40],
      [60, 70],
      [0, 40],
    ];
    const target = { frontageM: 12, depthM: 18, minAreaM2: 0 };
    const parcels = subdivideBlock(block, () => [1, 0], target, createRng(8));
    const total = parcels.reduce((a, p) => a + signedArea(p), 0);
    expect(total).toBeCloseTo(signedArea(block), 6);
    expect(parcels.length).toBeGreaterThan(15);
    for (const p of parcels) {
      const xs = p.map((q) => q[0]);
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(1.6 * 12 + 1e-9);
    }
    // aire minimale : les miettes sont écartées
    const kept = subdivideBlock(block, () => [1, 0], { ...target, minAreaM2: 150 }, createRng(8));
    for (const p of kept) expect(signedArea(p)).toBeGreaterThanOrEqual(150);
  });

  it("rectInPolygon : dedans, débordement, encoche d'un U", () => {
    const u: Vec2[] = [
      [0, 0],
      [30, 0],
      [30, 20],
      [20, 20],
      [20, 8],
      [10, 8],
      [10, 20],
      [0, 20],
    ];
    const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [
      [x0, z0],
      [x1, z0],
      [x1, z1],
      [x0, z1],
    ];
    expect(rectInPolygon(rect(1, 1, 9, 7), u)).toBe(true);
    expect(rectInPolygon(rect(1, 1, 9, 19), u)).toBe(true);
    expect(rectInPolygon(rect(5, 10, 25, 15), u)).toBe(false); // enjambe l'encoche
    expect(rectInPolygon(rect(25, 1, 35, 7), u)).toBe(false);
    expect(rectInPolygon(rect(12, 1, 18, 12), u)).toBe(false); // l'encoche entre dans le rectangle
  });

  it("PadGrid : la plateforme ne flotte jamais, s'appuie sur les sommets verrouillés, laisse l'eau intacte", () => {
    const H = Field2D.square(33, 64);
    H.fill((_c, _r, x, z) => 10 + 0.05 * x + 0.02 * z);
    const water = new Uint8Array(33 * 33);
    const pads = new PadGrid(H, water, [0, 100]);
    // une « route » verrouillée le long de z = 0
    for (let c = 0; c < 33; c++) pads.lock[16 * 33 + c] = LOCK_ROAD;
    const corners: Vec2[] = [
      [-3, 0.5],
      [3, 0.5],
      [3, 6],
      [-3, 6],
    ];
    const samples = footprintSamples(corners);
    const zone = pads.zoneOf(corners, 0.5);
    const plan = pads.plan(zone, samples)!;
    const bur = pads.burial(plan, samples);
    expect(bur.min).toBeGreaterThan(-1e-9);
    const before = H.data.slice();
    pads.apply(plan, zone, 4);
    for (let c = 0; c < 33; c++) expect(H.data[16 * 33 + c]).toBe(before[16 * 33 + c]);
    for (const [x, z] of samples) expect(H.sample(x, z) - plan.level).toBeGreaterThan(-1e-9);
    // eau dans la zone : refus
    water[zone[zone.length - 1]!] = 2;
    expect(pads.plan(zone, samples)).toBeNull();
  });

  it("parcelTarget : gabarits du kit, bornes", () => {
    const t = parcelTarget(analyzeKit(MOCK_CATALOG.styleKits[0]!, MOCK_CATALOG), 1);
    expect(t.frontageM).toBeCloseTo((7 + 9 + 12) / 3 + 3, 9);
    expect(t.depthM).toBeCloseTo(1.5 + 2.5 + (8 + 7 + 8.5) / 3 + 5, 9);
    const d = parcelTarget(null, 0);
    expect(d.frontageM).toBe(12);
    expect(d.minAreaM2).toBeCloseTo(0.35 * d.frontageM * d.depthM, 12);
  });
});

// =====================================================================================
// critères du jalon
// =====================================================================================

describe("urbanisme — critères du jalon (kit simulé, quatre plans, six graines)", () => {
  it(
    "aucun bâtiment sur une route, portes à moins de 12 m d'une rue, réseau connexe et pente tenue",
    () => {
      let buildings = 0;
      for (const layout of LAYOUTS)
        for (const seed of SEEDS) {
          const s = solveAll(
            blueprint((bp) => {
              bp.seed = seed;
              bp.settlements[0]!.layout = layout;
            }),
          );
          checkCriteria(s, `${layout}/${seed}`);
          expect(s.urban.buildings.length, `${layout}/${seed}`).toBeGreaterThanOrEqual(6);
          expect(s.urban.buildings.every((b) => b.kind === "prefab")).toBe(true);
          expect(s.urban.warnings.some((w) => w.code === "prefab-fallback")).toBe(true);
          buildings += s.urban.buildings.length;
        }
      expect(buildings).toBeGreaterThan(24 * 10);
    },
    240_000,
  );
});

describe("urbanisme — critères du jalon (kit modulaire)", () => {
  it(
    "modules assemblés sur le terrain : sockets tous appariés (oracle par quaternions), porte face à la rue",
    () => {
      let modular = 0;
      for (const layout of LAYOUTS)
        for (const seed of SEEDS.slice(0, 3)) {
          const s = solveAll(
            flatTown(layout, (bp) => {
              bp.seed = seed;
              bp.settlements[0]!.kind = "village";
              bp.settlements[0]!.styleKitId = "test_modular";
            }),
            MODULAR_CATALOG,
          );
          checkCriteria(s, `modulaire ${layout}/${seed}`);
          expect(s.urban.buildings.every((b) => b.kind === "modular")).toBe(true);
          modular += s.urban.buildings.length;
          // aucun module d'un bâtiment n'est apparié à un module d'un autre bâtiment
          const ids = s.urban.instances.map((_i, k) => k).filter((k) => s.urban.instances[k]!.building >= 0);
          const socks = worldSockets(s.urban, s.cat, ids);
          const all = partnerCounts(socks);
          expect(all.every((n) => n === 1)).toBe(true);
        }
      expect(modular).toBeGreaterThan(60);
    },
    240_000,
  );

  it("kit mixte : préfabriqués et bâtiments assemblés cohabitent", () => {
    const s = solveAll(flatTown("grid", (bp) => (bp.settlements[0]!.styleKitId = "test_mixed")), MODULAR_CATALOG);
    checkCriteria(s, "mixte");
    expect(s.urban.stats.modularBuildings).toBeGreaterThan(0);
    expect(s.urban.stats.prefabBuildings).toBeGreaterThan(0);
    expect(s.urban.warnings.some((w) => w.code === "prefab-fallback")).toBe(false);
  });
});

// =====================================================================================
// rues et îlots
// =====================================================================================

describe("rues et îlots — quatre plans en plaine", () => {
  const solved = LAYOUTS.map((layout) => ({ layout, s: solveAll(flatTown(layout), MOCK_CATALOG, 257) }));

  it("chaque plan trace ses rues, raccordées au réseau, et produit des îlots qui pavent l'enveloppe", () => {
    for (const { layout, s } of solved) {
      const u = s.urban;
      const streets = u.network.segments.filter((_x, k) => u.streets[k]);
      expect(streets.length, layout).toBeGreaterThanOrEqual(layout === "radial" ? 8 : 12);
      expect(u.stats.streetLengthM, layout).toBeGreaterThan(1200);
      expect(u.blocks.length, layout).toBeGreaterThanOrEqual(10);
      // les îlots ne se chevauchent pas et couvrent (presque) toute l'enveloppe
      const env = s.urban.settlements[0]!.boundary;
      const total = u.blocks.reduce((a, b) => a + signedArea(b.polygon), 0);
      expect(total, layout).toBeLessThanOrEqual(Math.abs(signedArea(env)) * (1 + 1e-9));
      expect(total, layout).toBeGreaterThan(Math.abs(signedArea(env)) * 0.97);
      for (const b of u.blocks) expect(signedArea(b.polygon)).toBeGreaterThan(0);
      // la place centrale du plan radial est réservée (éventuellement coupée par la route traversante)
      if (layout === "radial") {
        const plazas = u.blocks.filter((b) => b.plaza);
        expect(plazas.length).toBeGreaterThanOrEqual(1);
        const c = u.settlements[0]!.center;
        for (const b of plazas) for (const p of b.polygon) expect(Math.hypot(p[0] - c[0], p[1] - c[2])).toBeLessThan(0.3 * u.settlements[0]!.radiusM);
        for (const p of u.parcels) {
          // point intérieur garanti (la moyenne des sommets d'une parcelle concave peut tomber dehors)
          const g = interiorPoint(p.polygon);
          expect(pointInPolygon(p.polygon, g[0], g[1])).toBe(true);
          expect(plazas.some((b) => pointInPolygon(b.polygon, g[0], g[1]))).toBe(false);
        }
      } else expect(u.blocks.some((b) => b.plaza)).toBe(false);
      checkCriteria(s, `plaine ${layout}`);
      expect(u.buildings.length, layout).toBeGreaterThan(80);
    }
  }, 60_000);

  it("topologie : identifiants uniques, extrémités posées sur leurs nœuds, aucun croisement hors nœud partagé", () => {
    for (const { layout, s } of solved) {
      const net = s.urban.network;
      const ids = [...net.nodes.map((n) => n.id), ...net.segments.map((x) => x.id)];
      expect(new Set(ids).size, layout).toBe(ids.length);
      for (const id of ids) SlugSchema.parse(id);
      const nodes = new Map(net.nodes.map((n) => [n.id, n]));
      for (const seg of net.segments) {
        const a = nodes.get(seg.from)!;
        const b = nodes.get(seg.to)!;
        expect(seg.points[0]![0]).toBeCloseTo(a.position[0], 9);
        expect(seg.points[0]![2]).toBeCloseTo(a.position[2], 9);
        expect(seg.points[0]![1]).toBeCloseTo(a.position[1], 9);
        expect(seg.points.at(-1)![0]).toBeCloseTo(b.position[0], 9);
        expect(seg.points.at(-1)![2]).toBeCloseTo(b.position[2], 9);
        expect(seg.points.at(-1)![1]).toBeCloseTo(b.position[1], 9);
      }
      const segs = net.segments;
      for (let i = 0; i < segs.length; i++)
        for (let j = i + 1; j < segs.length; j++) {
          const A = segs[i]!;
          const B = segs[j]!;
          const shared = [A.from, A.to].filter((x) => x === B.from || x === B.to);
          for (let a = 1; a < A.points.length; a++)
            for (let b = 1; b < B.points.length; b++) {
              const p = A.points[a - 1]!;
              const q = A.points[a]!;
              const r = B.points[b - 1]!;
              const t = B.points[b]!;
              if (!segmentsIntersect(p[0], p[2], q[0], q[2], r[0], r[2], t[0], t[2])) continue;
              // seul contact admis : un nœud commun, en bout de polyligne
              const touchesShared = shared.some((id) => {
                const n = nodes.get(id)!.position;
                return (
                  (Math.hypot(p[0] - n[0], p[2] - n[2]) < 1e-6 || Math.hypot(q[0] - n[0], q[2] - n[2]) < 1e-6) &&
                  (Math.hypot(r[0] - n[0], r[2] - n[2]) < 1e-6 || Math.hypot(t[0] - n[0], t[2] - n[2]) < 1e-6)
                );
              });
              expect(touchesShared, `${layout} : ${A.id}[${a}] × ${B.id}[${b}]`).toBe(true);
            }
        }
    }
  }, 60_000);

  it("les routes coupées gardent leur tracé ; les rues évitent l'eau et les ponts ; la chaussée épouse le terrain", () => {
    for (const { layout, s } of solved) {
      const u = s.urban;
      const length = (pts: readonly Vec3[]) => pts.slice(1).reduce((a, p, i) => a + Math.hypot(p[0] - pts[i]![0], p[2] - pts[i]![2]), 0);
      const before = s.roads.network.segments.reduce((a, x) => a + length(x.points), 0);
      const after = u.network.segments.filter((_x, k) => !u.streets[k]).reduce((a, x) => a + length(x.points), 0);
      expect(after, layout).toBeCloseTo(before, 6);
      const W = s.terrain.resolution;
      let worst = 0;
      u.network.segments.forEach((seg, k) => {
        if (!u.streets[k]) return;
        expect(seg.isBridge).toBe(false);
        expect(seg.materialId).toBe(s.roads.network.segments[0]!.materialId);
        for (const p of seg.points) {
          const c = Math.round(((p[0] + s.terrain.sizeM / 2) / s.terrain.sizeM) * (W - 1));
          const r = Math.round(((p[2] + s.terrain.sizeM / 2) / s.terrain.sizeM) * (W - 1));
          expect(s.hydro.waterMask[r * W + c], `${layout} : rue dans l'eau`).toBe(WATER_LAND);
          worst = Math.max(worst, Math.abs(s.hydro.heights.sample(p[0], p[2]) - p[1]));
        }
      });
      expect(worst, layout).toBeLessThan(0.75);
    }
  }, 60_000);

  it("sols : chaussée des rues peinte, somme exactement 255 ; Terrain conforme au schéma", () => {
    for (const { layout, s } of solved) {
      const u = s.urban;
      const n = s.biomes.splatResolution;
      const L = u.layers.length;
      for (let t = 0; t < n * n; t++) {
        let sum = 0;
        for (let k = 0; k < L; k++) sum += u.splat[t * L + k]!;
        expect(sum).toBe(255);
      }
      const roadLayer = s.roads.roadLayer;
      // au milieu d'une rue, la chaussée domine
      const street = u.network.segments.find((_x, k) => u.streets[k])!;
      const mid = street.points[Math.floor(street.points.length / 2)]!;
      const c = Math.floor(((mid[0] + s.terrain.sizeM / 2) / s.terrain.sizeM) * n);
      const r = Math.floor(((mid[2] + s.terrain.sizeM / 2) / s.terrain.sizeM) * n);
      expect(u.splat[(r * n + c) * L + roadLayer], layout).toBeGreaterThan(60);
      TerrainSchema.parse({
        sizeM: s.terrain.sizeM,
        resolution: s.terrain.resolution,
        heights: s.hydro.heights.data,
        minHeightM: s.terrain.minHeightM,
        maxHeightM: s.terrain.maxHeightM,
        seaLevelM: s.terrain.seaLevelM,
        layers: u.layers,
        splatResolution: n,
        splat: u.splat,
        biomeIds: s.biomes.biomeIds,
        biomeMap: s.biomes.biomeMap,
      });
    }
  }, 60_000);

  it("mobilier : lanternes au bord des voies, pièce centrale près du centre, clôtures chaînées par leurs sockets", () => {
    for (const { layout, s } of solved) {
      const u = s.urban;
      const st = u.settlements[0]!;
      const props = u.instances.filter((i) => i.building < 0 && i.settlementId === st.id);
      const lamps = props.filter((i) => i.assetId === "prop.lamp.post_a");
      expect(lamps.length, layout).toBeGreaterThan(5);
      for (const l of lamps) {
        const d = streetDistance(u, l.position[0], l.position[2]).d;
        expect(d).toBeGreaterThan(0.9);
        expect(d).toBeLessThan(6);
      }
      const well = props.filter((i) => i.assetId === "prop.well.stone_a");
      expect(well, layout).toHaveLength(1);
      expect(Math.hypot(well[0]!.position[0] - st.center[0], well[0]!.position[2] - st.center[2])).toBeLessThanOrEqual(31);
      // clôtures : par emprise de chaîne, les sockets successifs coïncident (plan XZ)
      const fence = s.cat.assets.find((a) => a.id === "prop.fence.wood_a")!;
      const chains = new Map<number, number[]>();
      u.instances.forEach((i, k) => {
        if (i.assetId !== fence.id) return;
        chains.set(i.occupancy, [...(chains.get(i.occupancy) ?? []), k]);
      });
      expect(chains.size, layout).toBeGreaterThan(2);
      for (const ks of chains.values()) {
        expect(ks.length).toBeGreaterThanOrEqual(2);
        for (let j = 1; j < ks.length; j++) {
          const A = u.instances[ks[j - 1]!]!;
          const B = u.instances[ks[j]!]!;
          const endB = qrot(A.rotation, fence.sockets[1]!.position);
          const endA = qrot(B.rotation, fence.sockets[0]!.position);
          expect(Math.hypot(A.position[0] + endB[0] - (B.position[0] + endA[0]), A.position[2] + endB[2] - (B.position[2] + endA[2]))).toBeLessThan(1e-9);
        }
      }
      // accessoires : tous dans l'index, aucun sur une chaussée
      for (const p of props) expect(p.occupancy).toBeGreaterThanOrEqual(0);
      expect(u.stats.props).toBe(props.length);
    }
  }, 60_000);
});

// =====================================================================================
// sorties, cas limites, déterminisme
// =====================================================================================

describe("urbanisme — sorties et cas limites", () => {
  it("POI posé tourné vers son accès ; index : eau, chaussées, emprises ; plafond d'instances respecté", () => {
    const s = solveAll(blueprint());
    const u = s.urban;
    const tower = u.instances.find((i) => i.assetId === "lmk.watchtower.stone_a")!;
    expect(tower.settlementId).toBeNull();
    expect(tower.occupancy).toBeGreaterThanOrEqual(0);
    const access = s.roads.poiAccess[0]!;
    const q = quatFromYawDeg(access.yawDeg);
    const sameSign = q[1] * tower.rotation[1] + q[3] * tower.rotation[3] >= 0 ? 1 : -1;
    for (let i = 0; i < 4; i++) expect(tower.rotation[i]! * sameSign).toBeCloseTo(q[i]!, 12);
    expect(u.occupancy.list(OCCUPANCY_LAYERS.road).length).toBe(u.masks.length);
    expect(u.occupancy.list(OCCUPANCY_LAYERS.water).length).toBeGreaterThan(0);
    // budget : 40 % du plafond
    const small = solveAll(blueprint((bp) => (bp.world.maxInstances = 100)));
    expect(small.urban.instances.length).toBeLessThanOrEqual(40);
    expect(small.urban.warnings.some((w) => w.code === "budget-reached")).toBe(true);
    checkCriteria(small, "budget");
  });

  it("kit inconnu : aucune maison, avertissements ; aucun settlement : rien à faire", () => {
    const s = solveAll(blueprint((bp) => (bp.settlements[0]!.styleKitId = "kit.absent")));
    expect(s.urban.buildings).toHaveLength(0);
    expect(s.urban.settlements[0]!.buildingCount).toBe(0);
    expect(s.urban.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(["kit-unknown", "no-buildings"]));
    checkCriteria(s, "kit inconnu");
    const none = solveAll(
      blueprint((bp) => {
        bp.settlements = [];
        bp.relations = bp.relations.filter((r) => r.type !== "near" && r.type !== "road" && r.type !== "visible" && r.type !== "higher_than");
        bp.gameplay.spawnAt = null;
      }),
    );
    expect(none.urban.buildings).toHaveLength(0);
    expect(none.urban.stats.streets).toBe(0);
    expect(none.urban.network.segments.length).toBe(none.roads.network.segments.length);
  });

  it("déterminisme : deux résolutions donnent le même réseau, les mêmes instances et le même terrain", () => {
    const a = solveAll(blueprint((bp) => (bp.settlements[0]!.layout = "organic")));
    const b = solveAll(blueprint((bp) => (bp.settlements[0]!.layout = "organic")));
    expect(b.urban.network).toEqual(a.urban.network);
    expect(b.urban.instances).toEqual(a.urban.instances);
    expect(b.urban.buildings).toEqual(a.urban.buildings);
    expect(b.urban.parcels).toEqual(a.urban.parcels);
    expect(Buffer.from(b.hydro.heights.data.buffer).equals(Buffer.from(a.hydro.heights.data.buffer))).toBe(true);
    expect(Buffer.from(b.urban.splat).equals(Buffer.from(a.urban.splat))).toBe(true);
    // et la graine change le résultat
    const c = solveAll(blueprint((bp) => ((bp.settlements[0]!.layout = "organic"), (bp.seed += 1))));
    expect(c.urban.instances).not.toEqual(a.urban.instances);
  });

  it("le terrain n'est modifié que près des rues et sous les plateformes", () => {
    const s = solveAll(blueprint((bp) => (bp.settlements[0]!.layout = "grid")));
    const H = s.hydro.heights;
    const st = s.urban.settlements[0]!;
    let changed = 0;
    for (let v = 0; v < H.data.length; v++) {
      if (H.data[v] === s.before[v]) continue;
      changed++;
      const c = v % H.cols;
      const r = (v - c) / H.cols;
      const d = Math.hypot(H.worldX(c) - st.center[0], H.worldZ(r) - st.center[2]);
      expect(d).toBeLessThan(st.radiusM + 60);
    }
    expect(changed).toBeGreaterThan(0);
  });
});

describe("robustesse — neuf archétypes, natures et tailles variées", () => {
  it(
    "critères tenus partout, sans exception",
    () => {
      const kinds = ["town", "hamlet", "harbor", "farmstead", "castle", "village", "camp", "outpost", "ruins"] as const;
      TerrainArchetypeSchema.options.forEach((arch, i) => {
        const s = solveAll(
          blueprint((bp) => {
            bp.seed = 777 + i;
            bp.terrain.archetype = arch;
            if (isMaritimeArchetype(arch)) {
              bp.terrain.elevationRangeM = [-40, 160];
              bp.terrain.seaLevelM = 0;
            }
            bp.settlements = [
              { id: "alpha", title: "Alpha", kind: kinds[i]!, size: (["small", "medium", "large", "tiny"] as const)[i % 4]!, styleKitId: i % 2 ? "test_mixed" : "medieval_timber", layout: LAYOUTS[i % 4]!, anchor: "west", siteHints: ["flat"] },
              { id: "beta", title: "Beta", kind: "hamlet", size: "small", styleKitId: "test_modular", layout: LAYOUTS[(i + 1) % 4]!, anchor: "east", siteHints: [] },
            ];
            bp.relations = [{ type: "road", from: "alpha", to: "old-watchtower", roadClass: "track" }];
            bp.gameplay.spawnAt = "alpha";
            bp.gameplay.objectives = [];
          }),
          MODULAR_CATALOG,
        );
        checkCriteria(s, arch);
      });
    },
    240_000,
  );

  it("513² : étape urbaine du blueprint simulé en moins de 2 s", () => {
    const bp = blueprint();
    const terrain = solveTerrain(bp, { resolution: 513 });
    const hydro = solveHydrology(terrain, bp);
    const biomes = solveBiomes(bp, MOCK_CATALOG, terrain, hydro);
    const sites = solveSites(bp, MOCK_CATALOG, terrain, hydro, biomes);
    const roads = solveRoads(bp, MOCK_CATALOG, terrain, hydro, biomes, sites);
    const elapsed = cpuTimer();
    const urban = solveUrban(bp, MOCK_CATALOG, terrain, hydro, biomes, sites, roads);
    const ms = elapsed();
    expect(urban.buildings.length).toBeGreaterThan(5);
    expect(ms).toBeLessThan(2000);
  }, 60_000);
});
