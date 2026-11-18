/**
 * Étape 6 — URBANISME : rues, îlots, parcelles, bâtiments, mobilier — ARCHITECTURE.md §3.1.
 *
 *   1. Index d'occupation (ARCHITECTURE.md §3.2) : eau (rivières, lacs, sommets d'eau autour
 *      des lieux), emprises des POIs (posées ici, tournées vers leur accès).
 *   2. Rues de chaque settlement selon son `layout` (voir urban/streets.ts), raccordées au
 *      réseau routier : les routes sont coupées aux carrefours, la pente limite tenue partout.
 *      Terrassement sous les rues, couche de chaussée peinte, masques de route dans l'index.
 *   3. Îlots -> parcelles par découpe récursive (urban/parcels.ts), dans le repère de la rue
 *      dominante, à la taille visée par le kit.
 *   4. Bâtiments : pour chaque parcelle (du centre vers la périphérie), façade tournée vers la
 *      voie la plus proche (tangente lissée sur ± 7 m), front à 1,5–3,5 m du bord de chaussée ;
 *      préfabriqué du kit ou assemblage de modules par sockets (urban/building-grammar.ts).
 *      Une pose n'est acceptée que si l'emprise tient dans la parcelle, ne touche ni route ni
 *      eau ni autre emprise (`OccupancyIndex`, dégagement 1,2 m), si la porte est à moins de
 *      12 m de l'axe d'une voie, côté façade, et si le terrain s'aplanit sans toucher une
 *      chaussée ni une plateforme voisine : cote la plus haute qui ne laisse jamais flotter le
 *      plancher (forme close, voir `PadGrid.plan`), enfouissement ≤ 1 m sous un sol verrouillé,
 *      déblai ou remblai ≤ max(2 m ; tan(pente max de l'asset) × diagonale).
 *   5. Mobilier du kit : lanternes le long des voies, pièce centrale (puits…), accessoires près
 *      des maisons, clôtures chaînées par leurs sockets au fond des parcelles.
 *
 * Sorties : réseau complété, index d'occupation (repris par la dispersion), instances posées
 * (bâtiments, modules, accessoires, POIs), bâtiments et parcelles (diagnostic, validation).
 *
 * PUR et DÉTERMINISTE : `createRng` / `deriveSeed` seuls, ordres fixes, Map en accès direct,
 * aucune fonction transcendante (lacets en (cos, sin), quaternions par demi-angle).
 */
import {
  createRng,
  deriveSeed,
  type AssetManifest,
  type CatalogSnapshot,
  type InstanceLayer,
  type MapBlueprint,
  type Quat,
  type ResolvedSettlement,
  type RoadNetwork,
  type SettlementIntent,
  type SettlementKind,
  type Terrain,
  type Vec2,
  type Vec3,
} from "@terraloom/contracts";
import { capsule, convexPolygon, disk, triangulate, type Shape2D } from "../core/geometry";
import { DEFAULT_AVOID, OccupancyIndex } from "../core/occupancy";
import { BEARING16 } from "../core/pathfinding";
import {
  YAW_IDENTITY,
  analyzeKit,
  applyYaw,
  assembleBuilding,
  axisNormal,
  footprintPolygon,
  composeYaw,
  isMarkerSocket,
  pickFootprint,
  quatFromYaw,
  yawFacing,
  type Assembly,
  type FootprintPlan,
  type FootprintShape,
  type KitAnalysis,
  type PrefabInfo,
  type Yaw,
} from "../urban/building-grammar";
import {
  LOCK_PAD,
  LOCK_ROAD,
  PadGrid,
  footprintSamples,
  frameRectCorners,
  frameRectShape,
  polygonCentroid,
  projectExtent,
  rectInPolygon,
  subdivideBlock,
  tanDeg,
  type ParcelTarget,
} from "../urban/parcels";
import {
  RANK_CLASS,
  paintStreets,
  planStreets,
  roadFootprintVertices,
  streetRanks,
  terraceStreets,
  type MutableNetwork,
  type StreetSettlement,
} from "../urban/streets";
import type { BiomeStageResult } from "./biomes";
import { WATER_LAND, type HydrologyResult } from "./hydrology";
import { ROAD_CLASS_RANK, ROAD_WIDTH_M, type RoadSegmentInfo, type RoadStageResult } from "./roads";
import { settlementImportance, type PlacedSite, type SitesResult } from "./sites";
import { clamp, type SolverWarning, type TerrainStageResult } from "./terrain";

// =====================================================================================
// constantes
// =====================================================================================

/** Distance maximale (m) entre une porte et l'axe d'une voie (critère du jalon : < 12 m). */
export const DOOR_STREET_MAX_M = 12;
/** Dégagement (m) entre un bâtiment et toute autre emprise ou chaussée. */
export const BUILDING_CLEARANCE_M = 1.2;
/** Reculs (m) essayés entre le bord de chaussée et la façade. */
const SETBACKS_M = [1.5, 2.5, 3.5];
/** Enfouissement maximal (m) du plancher sous un sol verrouillé (chaussée, plateforme voisine) : le bâtiment ne flotte jamais. */
export const PAD_STEP_MAX_M = 1;
/** Terrassement minimal (m) toujours admis sous un bâtiment (déblai ou remblai). */
export const PAD_EARTHWORK_MIN_M = 2;
/** Part du plafond d'instances réservée à l'urbanisme. */
const URBAN_INSTANCE_SHARE = 0.4;
/** Part des bâtiments assemblés quand le kit sait aussi poser des préfabriqués. */
const MODULAR_SHARE = 0.6;
/** Pente (°) tolérée sous un bâtiment modulaire. */
const MODULAR_MAX_SLOPE_DEG = 12;
/** Espacement (m) des lanternes le long des voies. */
const LAMP_SPACING_M = 22;

/** Nombre de bâtiments visé par nature de lieu (taille moyenne). */
const BUILDINGS_BASE: Readonly<Record<SettlementKind, number>> = {
  camp: 3,
  farmstead: 4,
  hamlet: 10,
  village: 30,
  town: 140,
  outpost: 6,
  castle: 16,
  harbor: 70,
  ruins: 10,
};
const BUILDINGS_SIZE: Readonly<Record<SettlementIntent["size"], number>> = { tiny: 0.5, small: 0.75, medium: 1, large: 1.5 };

/** Tags d'une pièce centrale (puits, fontaine…). */
const CENTER_TAGS: readonly string[] = ["village-center", "well", "fountain", "monument", "market", "statue"];

// =====================================================================================
// sorties
// =====================================================================================

export interface UrbanInstance {
  assetId: string;
  layer: InstanceLayer;
  /** Position monde du pivot (base de l'asset). */
  position: Vec3;
  rotation: Quat;
  scale: number;
  yaw: Yaw;
  /** Settlement d'appartenance (null : POI). */
  settlementId: string | null;
  /** Indice dans `buildings` (−1 : accessoire, POI). */
  building: number;
  /** Identifiant de l'emprise dans l'index d'occupation (−1 : module couvert par l'emprise de son bâtiment). */
  occupancy: number;
  /** Cote du sol sous le pivot (m), avant enfoncement. */
  groundM: number;
}

export interface UrbanBuilding {
  settlementId: string;
  kind: "prefab" | "modular";
  /** Préfabriqué : son asset ; modulaire : null. */
  assetId: string | null;
  center: Vec2;
  yaw: Yaw;
  /** Boîte locale de l'emprise (m). */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Coins de l'emprise au sol (aire > 0 dans le repère (x, z)). */
  corners: Vec2[];
  groundM: number;
  heightM: number;
  door: Vec3;
  /** Distance (m) de la porte à l'axe de la voie la plus proche. */
  doorStreetM: number;
  /** Tronçon qui dessert la façade. */
  frontSegment: string;
  floors: number;
  shape: FootprintShape | null;
  firstInstance: number;
  instanceCount: number;
  /** Modulaire : paires de sockets appariées. */
  socketPairs: number;
  occupancy: number;
}

export interface UrbanParcel {
  settlementId: string;
  polygon: Vec2[];
  /** Indice du bâtiment posé (−1 : parcelle libre). */
  building: number;
  /** Bâtie, ou motif du refus le plus avancé (`skipped` : quota du lieu ou budget atteint). */
  status: "built" | "skipped" | RejectReason;
}

export interface UrbanBlock {
  settlementId: string;
  polygon: Vec2[];
  plaza: boolean;
}

export interface UrbanStageResult {
  network: RoadNetwork;
  /** Même ordre que `network.segments`. */
  segmentInfo: RoadSegmentInfo[];
  /** Le tronçon est-il une rue tracée par l'étape urbaine ? */
  streets: boolean[];
  /** Capsules de toutes les chaussées (déjà inscrites dans `occupancy`). */
  masks: { segment: number; shape: Shape2D }[];
  /** Index d'occupation : eau, chaussées, POIs, bâtiments, mobilier. La dispersion le complète. */
  occupancy: OccupancyIndex;
  settlements: ResolvedSettlement[];
  instances: UrbanInstance[];
  buildings: UrbanBuilding[];
  blocks: UrbanBlock[];
  parcels: UrbanParcel[];
  layers: Terrain["layers"];
  splat: Uint8Array;
  stats: {
    streets: number;
    streetLengthM: number;
    junctions: number;
    blocks: number;
    parcels: number;
    prefabBuildings: number;
    modularBuildings: number;
    modules: number;
    props: number;
    /** Essais de pose refusés, par motif (diagnostic). */
    rejects: Record<RejectReason, number>;
  };
  warnings: SolverWarning[];
}

export type RejectReason = "far" | "bounds" | "parcel" | "occupied" | "door" | "water" | "locked" | "slope";
const REJECT_ORDER: readonly RejectReason[] = ["far", "bounds", "parcel", "occupied", "door", "water", "locked", "slope"];

export interface UrbanStageOptions {
  /** Part du plafond d'instances réservée à l'urbanisme (défaut 0,4). */
  instanceShare?: number;
}

// =====================================================================================
// outils
// =====================================================================================

function layerOf(asset: AssetManifest): InstanceLayer {
  switch (asset.category) {
    case "building":
    case "building_module":
    case "landmark":
      return "building";
    case "vegetation_tree":
    case "vegetation_bush":
    case "vegetation_ground":
      return "vegetation";
    case "rock":
      return "rock";
    case "infrastructure":
      return "infrastructure";
    default:
      return "prop";
  }
}

/** Sous-segment d'axe de voie (hors pont), avec son abscisse curviligne. */
interface FrontLine {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  hw: number;
  segment: string;
  /** Polyligne d'origine (indice dans `FrontPolyline[]`) et abscisse de `a`. */
  poly: number;
  s0: number;
  len: number;
}

interface FrontPolyline {
  pts: Vec2[];
  cum: Float64Array;
}

interface FrontHit {
  d: number;
  line: FrontLine | null;
  qx: number;
  qz: number;
  /** Abscisse du point le plus proche sur sa polyligne. */
  s: number;
}

function nearestFront(lines: readonly FrontLine[], x: number, z: number): FrontHit {
  let best = Infinity;
  let line: FrontLine | null = null;
  let qx = 0;
  let qz = 0;
  let s = 0;
  for (const l of lines) {
    const dx = l.bx - l.ax;
    const dz = l.bz - l.az;
    const L2 = dx * dx + dz * dz;
    const t = L2 > 0 ? clamp(((x - l.ax) * dx + (z - l.az) * dz) / L2, 0, 1) : 0;
    const px = l.ax + t * dx;
    const pz = l.az + t * dz;
    const d = Math.sqrt((x - px) * (x - px) + (z - pz) * (z - pz));
    if (d < best) {
      best = d;
      line = l;
      qx = px;
      qz = pz;
      s = l.s0 + t * l.len;
    }
  }
  return { d: best, line, qx, qz, s };
}

/** Point d'abscisse s (bornée) sur une polyligne. */
function pointAt(p: FrontPolyline, s: number): Vec2 {
  const L = p.cum[p.cum.length - 1] as number;
  const t = clamp(s, 0, L);
  let i = 1;
  while (i < p.pts.length - 1 && (p.cum[i] as number) < t) i++;
  const a = p.pts[i - 1] as Vec2;
  const b = p.pts[i] as Vec2;
  const s0 = p.cum[i - 1] as number;
  const s1 = p.cum[i] as number;
  const u = s1 > s0 ? (t - s0) / (s1 - s0) : 0;
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
}

/** Tangente lissée (corde sur ± `half` m) d'une voie en son abscisse s : gomme le crénelage du tracé. */
function smoothTangent(polys: readonly FrontPolyline[], hit: FrontHit, half = 7): Vec2 {
  const l = hit.line as FrontLine;
  const p = polys[l.poly] as FrontPolyline;
  const a = pointAt(p, hit.s - half);
  const b = pointAt(p, hit.s + half);
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const n = Math.sqrt(dx * dx + dz * dz);
  if (n > 1e-9) return [dx / n, dz / n];
  return norm2(l.bx - l.ax, l.bz - l.az);
}

function weightedPick<T>(items: readonly T[], weights: readonly number[], rng: () => number): number {
  let total = 0;
  for (const w of weights) total += w;
  if (!(total > 0)) return Math.floor(rng() * items.length) % Math.max(1, items.length);
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i] as number;
    if (r < 0) return i;
  }
  return items.length - 1;
}

/** Forme d'emprise d'un accessoire posé (cercle ou rectangle orienté). */
function propShape(asset: AssetManifest, x: number, z: number, yaw: Yaw): Shape2D {
  const f = asset.placement.footprint;
  if (f.shape === "circle") return disk(x, z, f.radiusM);
  return frameRectShape(x, z, yaw, -f.halfExtentsM[0], f.halfExtentsM[0], -f.halfExtentsM[1], f.halfExtentsM[1]);
}

/** Accessoire chaînable : deux sockets de même type, normales ±X, alignés sur l'axe X local. */
function chainSpec(asset: AssetManifest): { xa: number; xb: number } | null {
  for (const a of asset.sockets) {
    if (isMarkerSocket(a.type)) continue;
    const na = axisNormal(a.rotation);
    if (!na || na[0] !== -1) continue;
    for (const b of asset.sockets) {
      if (b === a || b.type !== a.type) continue;
      const nb = axisNormal(b.rotation);
      if (!nb || nb[0] !== 1) continue;
      if (Math.abs(a.position[2] - b.position[2]) > 1e-6 || b.position[0] - a.position[0] < 0.2) continue;
      return { xa: a.position[0], xb: b.position[0] };
    }
  }
  return null;
}

// =====================================================================================
// étape
// =====================================================================================

interface SettlementWork {
  site: PlacedSite;
  intent: SettlementIntent;
  resolved: ResolvedSettlement;
  kit: KitAnalysis | null;
  street: StreetSettlement;
  blocks: { polygon: Vec2[]; dir: Vec2; plaza: boolean }[];
  holes: Vec2[][];
}

/**
 * Trace les rues, découpe les parcelles, pose bâtiments, modules et mobilier. Modifie en place
 * `hydro.heights` (terrassement des rues, plateformes). Lit `roads` sans le modifier : le
 * réseau complété est rendu dans le résultat.
 */
export function solveUrban(
  blueprint: MapBlueprint,
  catalog: CatalogSnapshot,
  terrain: TerrainStageResult,
  hydro: HydrologyResult,
  biomes: BiomeStageResult,
  sites: SitesResult,
  roads: RoadStageResult,
  options: UrbanStageOptions = {},
): UrbanStageResult {
  const warnings: SolverWarning[] = [];
  const S = terrain.sizeM;
  const heights = hydro.heights;
  const sp = heights.spacingX;
  const grade = (blueprint.roads.maxGradePercent / 100) * 0.995;
  const traversal = blueprint.gameplay.traversal;
  const minRank = traversal === "mounted" || traversal === "vehicle" ? ROAD_CLASS_RANK.track : ROAD_CLASS_RANK.path;
  const budget = Math.floor(blueprint.world.maxInstances * (options.instanceShare ?? URBAN_INSTANCE_SHARE));
  const assets = new Map<string, AssetManifest>();
  for (const a of catalog.assets) assets.set(a.id, a);

  // ---- réseau modifiable
  const net: MutableNetwork = {
    nodes: roads.network.nodes.slice(),
    segments: roads.network.segments.slice(),
    info: roads.segmentInfo.map((x) => ({ ...x })),
    street: roads.network.segments.map(() => false),
    usedIds: new Set<string>(),
    materialId:
      roads.network.segments[0]?.materialId ??
      (roads.roadLayer >= 0 ? (roads.layers[roads.roadLayer] as Terrain["layers"][number]).materialId : (roads.layers[0] as Terrain["layers"][number]).materialId),
  };
  for (const n of net.nodes) net.usedIds.add(n.id);
  for (const s of net.segments) net.usedIds.add(s.id);
  for (const s of blueprint.settlements) net.usedIds.add(s.id);
  for (const p of blueprint.pois) net.usedIds.add(p.id);
  for (const f of blueprint.terrain.features) net.usedIds.add(f.id);

  // ---- index d'occupation : eau
  const occupancy = new OccupancyIndex({ sizeM: S });
  for (const r of hydro.water.rivers)
    for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1] as Vec3;
      const b = r.points[i] as Vec3;
      occupancy.addMask("water", capsule(a[0], a[2], b[0], b[2], r.widthM / 2 + 1));
    }
  for (const l of hydro.water.lakes)
    for (const tri of triangulate(l.polygon)) {
      try {
        occupancy.addMask("water", convexPolygon(tri));
      } catch {
        // triangle dégénéré : couvert par les sommets d'eau ci-dessous
      }
    }
  const zones: { x: number; z: number; r: number }[] = sites.sites.filter((s) => s.entity === "settlement").map((s) => ({ x: s.center[0], z: s.center[1], r: s.radiusM + 40 }));
  {
    const W = heights.cols;
    for (let r = 0; r < heights.rows; r++)
      for (let c = 0; c < W; c++) {
        const v = r * W + c;
        if (hydro.waterMask[v] === WATER_LAND) continue;
        const x = heights.worldX(c);
        const z = heights.worldZ(r);
        let near = false;
        for (const zn of zones) if ((x - zn.x) * (x - zn.x) + (z - zn.z) * (z - zn.z) < zn.r * zn.r) near = true;
        if (near) occupancy.addMask("water", disk(x, z, 0.75 * sp));
      }
  }

  // ---- POIs : emprise tournée vers l'accès, instance posée
  const instances: UrbanInstance[] = [];
  const avoid: { x: number; z: number; r: number }[] = [];
  for (const site of sites.sites) {
    if (site.entity !== "poi" || !site.asset) continue;
    const asset = site.asset;
    const access = roads.poiAccess.find((a) => a.poiId === site.id);
    let yaw: Yaw = YAW_IDENTITY;
    if (access) {
      const k = Math.round((360 - access.yawDeg) / 22.5) % 16;
      const f = BEARING16[(k + 16) % 16] as Vec2;
      // rotateYaw(0, −1, yawTowardBearing(k)) = BEARING16[k] : même avant, sans trigonométrie
      yaw = yawFacing(f[0], f[1]);
    }
    const shape = propShape(asset, site.center[0], site.center[1], yaw);
    const id = occupancy.tryInsert(shape, { avoid: 0 });
    if (id === null) warnings.push({ stage: "urban", code: "poi-overlap", message: `emprise du POI "${site.id}" en conflit` });
    avoid.push({ x: site.center[0], z: site.center[1], r: site.radiusM });
    instances.push({
      assetId: asset.id,
      layer: layerOf(asset),
      position: [site.center[0], site.elevationM - asset.placement.sinkDepthM, site.center[1]],
      rotation: quatFromYaw(yaw),
      scale: 1,
      yaw,
      settlementId: null,
      building: -1,
      occupancy: id ?? -1,
      groundM: site.elevationM,
    });
  }

  // ---- kits
  const kitCache = new Map<string, KitAnalysis | null>();
  const kitFor = (id: string): KitAnalysis | null => {
    if (kitCache.has(id)) return kitCache.get(id) as KitAnalysis | null;
    const kit = catalog.styleKits.find((k) => k.id === id);
    let a: KitAnalysis | null = null;
    if (!kit) warnings.push({ stage: "urban", code: "kit-unknown", message: `kit absent du catalogue : "${id}"` });
    else {
      a = analyzeKit(kit, catalog);
      for (const issue of a.issues) warnings.push({ stage: "urban", code: "kit-issue", message: `kit « ${id} » : ${issue}` });
      if (!a.assemblable && a.prefabs.length > 0) warnings.push({ stage: "urban", code: "prefab-fallback", message: `Kit « ${id} » sans modules assemblables : bâtiments monoblocs utilisés.` });
      if (!a.assemblable && a.prefabs.length === 0) warnings.push({ stage: "urban", code: "kit-empty", message: `kit « ${id} » : ni modules assemblables ni préfabriqués` });
    }
    kitCache.set(id, a);
    return a;
  };

  // ---- rues de chaque settlement
  const work: SettlementWork[] = [];
  const intents = new Map<string, SettlementIntent>();
  for (const s of blueprint.settlements) intents.set(s.id, s);
  let streetCount = 0;
  let streetLength = 0;
  let junctions = 0;
  for (const resolved of sites.settlements) {
    const intent = intents.get(resolved.id) as SettlementIntent;
    const site = sites.sites.find((s) => s.id === resolved.id) as PlacedSite;
    const kit = kitFor(intent.styleKitId);
    const node = net.nodes.find((n) => n.id === resolved.id);
    const center: Vec2 = node ? [node.position[0], node.position[2]] : [site.center[0], site.center[1]];
    const ranks = streetRanks(settlementImportance(intent), minRank);
    const target = parcelTarget(kit, ranks.primary);
    const street: StreetSettlement = {
      id: resolved.id,
      kind: intent.kind,
      size: intent.size,
      layout: intent.layout,
      center,
      radiusM: resolved.radiusM,
      boundary: resolved.boundary.map((p) => [p[0], p[1]] as Vec2),
      primaryRank: ranks.primary,
      secondaryRank: ranks.secondary,
      target,
    };
    const plan = planStreets(
      street,
      net,
      { sizeM: S, heights, waterDistance: biomes.waterDistance, grade, avoid },
      createRng(deriveSeed(blueprint.seed, `urban/${resolved.id}/streets`)),
    );
    streetCount += plan.segments.length;
    streetLength += plan.stats.lengthM;
    junctions += plan.stats.junctions;
    work.push({ site, intent, resolved, kit, street, blocks: plan.blocks, holes: plan.holes });
  }

  // ---- terrassement, verrous, masques, peinture
  terraceStreets(heights, hydro.waterMask, net.segments, net.info, net.street, terrain.elevationRangeM);
  const pads = new PadGrid(heights, hydro.waterMask, terrain.elevationRangeM);
  const roadLock = roadFootprintVertices(heights, net.segments, net.info);
  for (let v = 0; v < roadLock.length; v++) if (roadLock[v]) pads.lock[v] = LOCK_ROAD;
  for (const site of sites.sites) {
    if (site.entity !== "poi" || !site.asset?.placement.flattenTerrain) continue;
    for (const v of pads.zone(site.center[0] - site.radiusM - 1.5, site.center[0] + site.radiusM + 1.5, site.center[1] - site.radiusM - 1.5, site.center[1] + site.radiusM + 1.5)) {
      const c = v % heights.cols;
      const r = (v - c) / heights.cols;
      const dx = heights.worldX(c) - site.center[0];
      const dz = heights.worldZ(r) - site.center[1];
      if (dx * dx + dz * dz <= (site.radiusM + 1.5) * (site.radiusM + 1.5) && pads.lock[v] === 0) pads.lock[v] = LOCK_PAD;
    }
  }
  const masks: { segment: number; shape: Shape2D }[] = [];
  net.segments.forEach((s, k) => {
    const hw = (net.info[k] as RoadSegmentInfo).halfWidthM;
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1] as Vec3;
      const b = s.points[i] as Vec3;
      const shape = capsule(a[0], a[2], b[0], b[2], hw);
      masks.push({ segment: k, shape });
      occupancy.addMask("road", shape, k);
    }
  });
  const layers = roads.layers.map((l) => ({ ...l }));
  const splat = roads.splat.slice();
  paintStreets(splat, layers, biomes.splatResolution, S, net.segments, net.info, net.street, roads.roadLayer);

  // ---- voies de desserte (axes hors ponts)
  const allFront: FrontLine[] = [];
  const frontPolys: FrontPolyline[] = [];
  net.segments.forEach((s, k) => {
    if (s.isBridge) return;
    const hw = (net.info[k] as RoadSegmentInfo).halfWidthM;
    const pts = s.points.map((p) => [p[0], p[2]] as Vec2);
    const cum = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1] as Vec2;
      const b = pts[i] as Vec2;
      cum[i] = (cum[i - 1] as number) + Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2);
    }
    const poly = frontPolys.length;
    frontPolys.push({ pts, cum });
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1] as Vec2;
      const b = pts[i] as Vec2;
      allFront.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1], hw, segment: s.id, poly, s0: cum[i - 1] as number, len: (cum[i] as number) - (cum[i - 1] as number) });
    }
  });

  // ---- bâtiments
  const buildings: UrbanBuilding[] = [];
  const blocksOut: UrbanBlock[] = [];
  const parcelsOut: UrbanParcel[] = [];
  const settlementsOut: ResolvedSettlement[] = [];
  let used = instances.length;
  let budgetWarned = false;
  let prefabCount = 0;
  let modularCount = 0;
  let moduleCount = 0;
  let propCount = 0;
  const rejects: Record<RejectReason, number> = { far: 0, bounds: 0, parcel: 0, occupied: 0, door: 0, water: 0, locked: 0, slope: 0 };

  for (const w of work) {
    const sid = w.resolved.id;
    const st = w.street;
    const rng = createRng(deriveSeed(blueprint.seed, `urban/${sid}/buildings`));
    const R = st.radiusM;
    const front = allFront.filter((l) => {
      const mx = (l.ax + l.bx) / 2 - st.center[0];
      const mz = (l.az + l.bz) / 2 - st.center[1];
      return mx * mx + mz * mz < (R + 60) * (R + 60);
    });
    const maxBuildings = Math.max(1, Math.round(BUILDINGS_BASE[w.intent.kind] * BUILDINGS_SIZE[w.intent.size]));
    const kit = w.kit;
    const firstBuilding = buildings.length;

    // parcelles
    const parcels: Vec2[][] = [];
    for (const b of w.blocks) {
      blocksOut.push({ settlementId: sid, polygon: b.polygon, plaza: b.plaza });
      if (b.plaza) continue;
      const dirOf = (poly: readonly Vec2[]): Vec2 => {
        const g = polygonCentroid(poly);
        const hit = nearestFront(front, g[0], g[1]);
        return hit.line ? smoothTangent(frontPolys, hit) : b.dir;
      };
      for (const p of subdivideBlock(b.polygon, dirOf, st.target, rng)) {
        const g = polygonCentroid(p);
        if (w.holes.some((h) => pointInPoly(h, g[0], g[1]))) continue;
        parcels.push(p);
      }
    }
    const order = parcels.map((p, i) => {
      const g = polygonCentroid(p);
      const dx = g[0] - st.center[0];
      const dz = g[1] - st.center[1];
      return { i, d: dx * dx + dz * dz };
    });
    order.sort((a, b) => a.d - b.d || a.i - b.i);
    const parcelBuilding = parcels.map(() => -1);
    const parcelStatus: UrbanParcel["status"][] = parcels.map(() => "skipped");

    if (kit && (kit.assemblable || kit.prefabs.length > 0)) {
      for (const { i } of order) {
        if (buildings.length - firstBuilding >= maxBuildings) break;
        if (used >= budget) {
          if (!budgetWarned) warnings.push({ stage: "urban", code: "budget-reached", message: `plafond d'instances urbaines atteint (${budget})` });
          budgetWarned = true;
          break;
        }
        const parcel = parcels[i] as Vec2[];
        const g = polygonCentroid(parcel);
        const near = nearestFront(front, g[0], g[1]);
        if (!near.line || near.d > near.line.hw + 1.5 * st.target.depthM || near.d < 1e-6) {
          rejects.far++;
          parcelStatus[i] = "far";
          continue;
        }
        const L = near.line;
        const [tx, tz] = smoothTangent(frontPolys, near);
        let nx = -tz;
        let nz = tx;
        if ((g[0] - near.qx) * nx + (g[1] - near.qz) * nz < 0) {
          nx = -nx;
          nz = -nz;
        }
        const yaw = yawFacing(-nx, -nz);
        const [e0, e1] = projectExtent(parcel, tx, tz);
        const [n0, n1] = projectExtent(parcel, nx, nz);
        const qn = near.qx * nx + near.qz * nz;
        const availW = e1 - e0 - 2;
        const availD = n1 - Math.max(n0, qn + L.hw) - 1.5;
        const radial = Math.sqrt((g[0] - st.center[0]) ** 2 + (g[1] - st.center[1]) ** 2) / Math.max(1, R);
        const options = buildingOptions(kit, rng, availW, availD, w.intent, radial);
        let placed = false;
        let furthest = 0;
        const reject = (r: RejectReason) => {
          rejects[r]++;
          furthest = Math.max(furthest, REJECT_ORDER.indexOf(r));
        };
        for (const opt of options) {
          if (placed) break;
          if (used + opt.instanceCount > budget) continue;
          const slides = [0, -0.2, 0.2, -0.4, 0.4].map((k) => k * st.target.frontageM);
          for (const setback of SETBACKS_M) {
            if (placed) break;
            for (const slide of slides) {
              const off = L.hw + setback - opt.minZ;
              const cx = near.qx + tx * slide + nx * off;
              const cz = near.qz + tz * slide + nz * off;
              const corners = frameRectCorners(cx, cz, yaw, opt.minX, opt.maxX, opt.minZ, opt.maxZ);
              const lim = S / 2 - 2;
              if (corners.some((p) => Math.abs(p[0]) > lim || Math.abs(p[1]) > lim)) {
                reject("bounds");
                continue;
              }
              if (!rectInPolygon(corners, parcel)) {
                reject("parcel");
                continue;
              }
              const shape = convexPolygon(corners);
              if (!occupancy.canInsert(shape, { avoid: DEFAULT_AVOID, clearanceM: BUILDING_CLEARANCE_M })) {
                reject("occupied");
                continue;
              }
              const [dlx, dlz] = applyYaw(yaw, opt.door[0], opt.door[2]);
              const doorX = cx + dlx;
              const doorZ = cz + dlz;
              const dn = nearestFront(allFront, doorX, doorZ);
              // la voie la plus proche de la porte doit être devant la façade
              if (!dn.line || !(dn.d < DOOR_STREET_MAX_M) || (dn.qx - doorX) * -nx + (dn.qz - doorZ) * -nz <= 0) {
                reject("door");
                continue;
              }
              const samples = footprintSamples(corners);
              const zone = pads.zoneOf(corners, 0.5);
              const plan = pads.plan(zone, samples);
              if (!plan) {
                reject("water");
                continue;
              }
              const burial = pads.burial(plan, samples);
              if (burial.max > PAD_STEP_MAX_M || burial.min < -1e-6) {
                reject("locked");
                continue;
              }
              // terrassement sous l'emprise : déblai ou remblai borné par la tolérance de pente de l'asset
              const diag = Math.sqrt((opt.maxX - opt.minX) ** 2 + (opt.maxZ - opt.minZ) ** 2);
              if (pads.earthwork(plan, samples) > Math.max(PAD_EARTHWORK_MIN_M, tanDeg(opt.maxSlopeDeg) * diag)) {
                reject("slope");
                continue;
              }
              // pose
              const occ = occupancy.tryInsert(shape, { avoid: DEFAULT_AVOID, clearanceM: BUILDING_CLEARANCE_M }) as number;
              pads.apply(plan, zone, Math.max(2 * sp, 4));
              const level = clamp(plan.level, terrain.elevationRangeM[0], terrain.elevationRangeM[1]);
              const bIndex = buildings.length;
              const first = instances.length;
              if (opt.assembly) {
                for (const p of opt.assembly.placements) {
                  const [px, pz] = applyYaw(yaw, p.position[0], p.position[2]);
                  const my = composeYaw(yaw, p.yaw);
                  instances.push({
                    assetId: p.module.asset.id,
                    layer: layerOf(p.module.asset),
                    position: [cx + px, level + p.position[1], cz + pz],
                    rotation: quatFromYaw(my),
                    scale: 1,
                    yaw: my,
                    settlementId: sid,
                    building: bIndex,
                    occupancy: -1,
                    groundM: level,
                  });
                }
                moduleCount += opt.assembly.placements.length;
                modularCount++;
              } else {
                const a = (opt.prefab as PrefabInfo).asset;
                instances.push({
                  assetId: a.id,
                  layer: layerOf(a),
                  position: [cx, level - a.placement.sinkDepthM, cz],
                  rotation: quatFromYaw(yaw),
                  scale: 1,
                  yaw,
                  settlementId: sid,
                  building: bIndex,
                  occupancy: occ,
                  groundM: level,
                });
                prefabCount++;
              }
              used += instances.length - first;
              buildings.push({
                settlementId: sid,
                kind: opt.assembly ? "modular" : "prefab",
                assetId: opt.prefab ? opt.prefab.asset.id : null,
                center: [cx, cz],
                yaw,
                minX: opt.minX,
                maxX: opt.maxX,
                minZ: opt.minZ,
                maxZ: opt.maxZ,
                corners,
                groundM: level,
                heightM: opt.heightM,
                door: [doorX, level + opt.door[1], doorZ],
                doorStreetM: dn.d,
                frontSegment: dn.line.segment,
                floors: opt.floors,
                shape: opt.assembly ? opt.assembly.footprint.shape : null,
                firstInstance: first,
                instanceCount: instances.length - first,
                socketPairs: opt.assembly ? opt.assembly.pairs : 0,
                occupancy: occ,
              });
              parcelBuilding[i] = bIndex;
              parcelStatus[i] = "built";
              placed = true;
              break;
            }
          }
        }
        if (!placed) parcelStatus[i] = REJECT_ORDER[furthest] as RejectReason;
      }
    }
    parcels.forEach((p, i) => parcelsOut.push({ settlementId: sid, polygon: p, building: parcelBuilding[i] as number, status: parcelStatus[i] as UrbanParcel["status"] }));
    const count = buildings.length - firstBuilding;
    if (count === 0) warnings.push({ stage: "urban", code: "no-buildings", message: `"${sid}" : aucun bâtiment n'a pu être posé` });

    // ---- mobilier
    if (kit && kit.props.length > 0) {
      const prng = createRng(deriveSeed(blueprint.seed, `urban/${sid}/props`));
      const lights = kit.props.filter((a) => a.category === "light_fixture" || a.sockets.some((s) => s.type.startsWith("light.")));
      const centers = kit.props.filter((a) => !lights.includes(a) && a.tags.some((t) => CENTER_TAGS.includes(t)));
      const chains = kit.props.filter((a) => !lights.includes(a) && !centers.includes(a) && chainSpec(a) !== null);
      const clutter = kit.props.filter((a) => !lights.includes(a) && !centers.includes(a) && !chains.includes(a));
      const place = (asset: AssetManifest, x: number, z: number, yaw: Yaw, clearance: number): boolean => {
        if (used >= budget) {
          if (!budgetWarned) warnings.push({ stage: "urban", code: "budget-reached", message: `plafond d'instances urbaines atteint (${budget})` });
          budgetWarned = true;
          return false;
        }
        const lim = S / 2 - 2;
        if (Math.abs(x) > lim || Math.abs(z) > lim) return false;
        if (heights.slopeDeg(x, z) > asset.placement.maxSlopeDeg) return false;
        const shape = propShape(asset, x, z, yaw);
        const occ = occupancy.tryInsert(shape, { avoid: DEFAULT_AVOID, clearanceM: clearance });
        if (occ === null) return false;
        const ground = heights.sample(x, z);
        instances.push({
          assetId: asset.id,
          layer: layerOf(asset),
          position: [x, ground - asset.placement.sinkDepthM, z],
          rotation: quatFromYaw(yaw),
          scale: 1,
          yaw,
          settlementId: sid,
          building: -1,
          occupancy: occ,
          groundM: ground,
        });
        used++;
        propCount++;
        return true;
      };
      const boundary = st.boundary;
      // pièce centrale
      if (centers.length > 0 && count > 0) {
        const asset = centers[Math.floor(prng() * centers.length) % centers.length] as AssetManifest;
        let done = false;
        for (const r of [6, 9, 12, 16, 20, 25, 30]) {
          if (done) break;
          for (let k = 0; k < 16 && !done; k++) {
            const b = BEARING16[k] as Vec2;
            const x = st.center[0] + b[0] * r;
            const z = st.center[1] + b[1] * r;
            if (!pointInPoly(boundary, x, z)) continue;
            const dn = nearestFront(front, x, z);
            const yaw = dn.line ? yawFacing(...norm2(dn.qx - x, dn.qz - z)) : YAW_IDENTITY;
            done = place(asset, x, z, yaw, 0.8);
          }
        }
      }
      // lanternes le long des voies
      if (lights.length > 0 && count > 0) {
        const asset = lights[0] as AssetManifest;
        const r = asset.placement.footprint.shape === "circle" ? asset.placement.footprint.radiusM : Math.max(...asset.placement.footprint.halfExtentsM);
        const maxLamps = Math.round(count * 0.8) + 4;
        let lamps = 0;
        net.segments.forEach((s, k) => {
          if (s.isBridge || lamps >= maxLamps) return;
          const hw = (net.info[k] as RoadSegmentInfo).halfWidthM;
          let next = LAMP_SPACING_M * (0.3 + 0.5 * prng());
          let acc = 0;
          let side = prng() < 0.5 ? 1 : -1;
          for (let i = 1; i < s.points.length && lamps < maxLamps; i++) {
            const a = s.points[i - 1] as Vec3;
            const b = s.points[i] as Vec3;
            const dx = b[0] - a[0];
            const dz = b[2] - a[2];
            const l = Math.sqrt(dx * dx + dz * dz);
            if (l <= 0) continue;
            while (acc + l >= next && lamps < maxLamps) {
              const t = (next - acc) / l;
              next += LAMP_SPACING_M;
              const px = a[0] + dx * t;
              const pz = a[2] + dz * t;
              if (!pointInPoly(boundary, px, pz)) continue;
              const ox = (-dz / l) * side;
              const oz = (dx / l) * side;
              side = -side;
              const off = hw + 0.8 + r;
              const x = px + ox * off;
              const z = pz + oz * off;
              if (place(asset, x, z, yawFacing(-ox, -oz), 0.2)) lamps++;
            }
            acc += l;
          }
        });
      }
      // accessoires près des bâtiments
      if (clutter.length > 0) {
        for (let bi = firstBuilding; bi < buildings.length; bi++) {
          if (prng() > 0.55) continue;
          const b = buildings[bi] as UrbanBuilding;
          const asset = clutter[Math.floor(prng() * clutter.length) % clutter.length] as AssetManifest;
          const f = asset.placement.footprint;
          const rr = f.shape === "circle" ? f.radiusM : Math.sqrt(f.halfExtentsM[0] ** 2 + f.halfExtentsM[1] ** 2);
          for (let attempt = 0; attempt < 4; attempt++) {
            const sideK = Math.floor(prng() * 3);
            const gap = BUILDING_CLEARANCE_M + 0.3 + rr;
            let lx: number;
            let lz: number;
            if (sideK === 0) {
              lx = b.maxX + gap;
              lz = b.minZ + rr + prng() * Math.max(0, b.maxZ - b.minZ - 2 * rr);
            } else if (sideK === 1) {
              lx = b.minX - gap;
              lz = b.minZ + rr + prng() * Math.max(0, b.maxZ - b.minZ - 2 * rr);
            } else {
              lx = b.minX + rr + prng() * Math.max(0, b.maxX - b.minX - 2 * rr);
              lz = b.maxZ + gap;
            }
            const [x, z] = applyYaw(b.yaw, lx, lz);
            const turn = BEARING16[Math.floor(prng() * 16) % 16] as Vec2;
            const nyaw = normYaw(asset.placement.randomYaw ? composeYaw(b.yaw, { c: turn[0], s: turn[1] }) : b.yaw);
            if (place(asset, b.center[0] + x, b.center[1] + z, nyaw, 0.3)) break;
          }
        }
      }
      // clôtures chaînées au fond des parcelles bâties
      if (chains.length > 0) {
        const asset = chains[0] as AssetManifest;
        const spec = chainSpec(asset) as { xa: number; xb: number };
        const Lc = spec.xb - spec.xa;
        const f = asset.placement.footprint;
        const halfT = f.shape === "rect" ? f.halfExtentsM[1] : f.radiusM;
        parcels.forEach((p, i) => {
          const bi = parcelBuilding[i] as number;
          if (bi < 0 || prng() > 0.45 || used >= budget) return;
          const b = buildings[bi] as UrbanBuilding;
          // arête du fond : la plus alignée avec l'arrière du bâtiment (+Z local)
          const [bx, bz] = applyYaw(b.yaw, 0, 1);
          let best = -1;
          let bestScore = 0.7;
          for (let k = 0; k < p.length; k++) {
            const a = p[k] as Vec2;
            const c = p[(k + 1) % p.length] as Vec2;
            const ex = c[0] - a[0];
            const ez = c[1] - a[1];
            const el = Math.sqrt(ex * ex + ez * ez);
            if (el < 2 * Lc + 1) continue;
            const mx = (a[0] + c[0]) / 2 - b.center[0];
            const mz = (a[1] + c[1]) / 2 - b.center[1];
            const ml = Math.sqrt(mx * mx + mz * mz) || 1;
            const score = (mx * bx + mz * bz) / ml;
            if (score > bestScore) {
              bestScore = score;
              best = k;
            }
          }
          if (best < 0) return;
          const a = p[best] as Vec2;
          const c = p[(best + 1) % p.length] as Vec2;
          const [ex, ez] = norm2(c[0] - a[0], c[1] - a[1]);
          const el = Math.sqrt((c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2);
          const k = Math.floor((el - 1) / Lc);
          if (k < 2 || used + k > budget) return;
          // vers l'intérieur de la parcelle (côté du bâtiment)
          let ix = -ez;
          let iz = ex;
          if ((b.center[0] - a[0]) * ix + (b.center[1] - a[1]) * iz < 0) {
            ix = -ix;
            iz = -iz;
          }
          const inset = 0.6 + halfT;
          const total = k * Lc;
          const sx = (a[0] + c[0]) / 2 - ex * (total / 2) + ix * inset;
          const sz = (a[1] + c[1]) / 2 - ez * (total / 2) + iz * inset;
          const yaw = normYaw({ c: ex, s: -ez });
          const chainShape = frameRectShape(sx + ex * (total / 2), sz + ez * (total / 2), yaw, -total / 2, total / 2, -halfT, halfT);
          const occ = occupancy.tryInsert(chainShape, { avoid: DEFAULT_AVOID, clearanceM: 0.3 });
          if (occ === null) return;
          for (let j = 0; j < k; j++) {
            const x = sx + ex * (j * Lc - spec.xa);
            const z = sz + ez * (j * Lc - spec.xa);
            const ground = heights.sample(x, z);
            instances.push({
              assetId: asset.id,
              layer: layerOf(asset),
              position: [x, ground - asset.placement.sinkDepthM, z],
              rotation: quatFromYaw(yaw),
              scale: 1,
              yaw,
              settlementId: sid,
              building: -1,
              occupancy: occ,
              groundM: ground,
            });
            used++;
            propCount++;
          }
        });
      }
    }
    settlementsOut.push({ ...w.resolved, buildingCount: count });
  }

  return {
    network: { nodes: net.nodes, segments: net.segments },
    segmentInfo: net.info,
    streets: net.street,
    masks,
    occupancy,
    settlements: settlementsOut,
    instances,
    buildings,
    blocks: blocksOut,
    parcels: parcelsOut,
    layers,
    splat,
    stats: {
      streets: streetCount,
      streetLengthM: streetLength,
      junctions,
      blocks: blocksOut.length,
      parcels: parcelsOut.length,
      prefabBuildings: prefabCount,
      modularBuildings: modularCount,
      modules: moduleCount,
      props: propCount,
      rejects,
    },
    warnings,
  };
}

// =====================================================================================
// options de bâtiment
// =====================================================================================

interface BuildingOption {
  prefab: PrefabInfo | null;
  assembly: Assembly | null;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  door: Vec3;
  heightM: number;
  floors: number;
  maxSlopeDeg: number;
  instanceCount: number;
}

/** Cible de parcelle tirée des gabarits du kit (préfabriqués et emprises modulaires). */
export function parcelTarget(kit: KitAnalysis | null, primaryRank: number): ParcelTarget {
  const ws: number[] = [];
  const ds: number[] = [];
  if (kit) {
    for (const p of kit.prefabs) {
      ws.push(2 * p.halfX);
      ds.push(2 * p.halfZ);
    }
    if (kit.assemblable)
      for (const f of kit.kit.footprints) {
        ws.push(((f.widthModules[0] + f.widthModules[1]) / 2) * kit.moduleWidthM);
        ds.push(((f.depthModules[0] + f.depthModules[1]) / 2) * kit.moduleWidthM);
      }
  }
  const mean = (v: number[], d: number) => (v.length > 0 ? v.reduce((a, b) => a + b, 0) / v.length : d);
  const W = mean(ws, 9);
  const D = mean(ds, 8);
  const hw = ROAD_WIDTH_M[RANK_CLASS[primaryRank] as keyof typeof ROAD_WIDTH_M] / 2;
  const frontageM = clamp(W + 3, 8, 40);
  const depthM = clamp(hw + 2.5 + D + 5, 12, 50);
  return { frontageM, depthM, minAreaM2: 0.35 * frontageM * depthM };
}

/** Options de bâtiment pour une parcelle, par ordre de préférence. */
function buildingOptions(kit: KitAnalysis, rng: () => number, availW: number, availD: number, intent: SettlementIntent, radial: number): BuildingOption[] {
  const out: BuildingOption[] = [];
  const M = kit.moduleWidthM;
  const assembleOption = (fp: FootprintPlan): BuildingOption | null => {
    const f0 = Math.max(1, Math.ceil(kit.kit.floors[0] - 1e-9));
    const f1 = Math.max(f0, Math.floor(kit.kit.floors[1] + 1e-9));
    const floors = f0 + Math.min(f1 - f0, Math.floor(rng() * (f1 - f0 + 1)));
    const asm = assembleBuilding(kit, fp, floors, rng);
    if (!asm) return null;
    return {
      prefab: null,
      assembly: asm,
      minX: asm.minX,
      maxX: asm.maxX,
      minZ: asm.minZ,
      maxZ: asm.maxZ,
      door: asm.door,
      heightM: asm.heightM,
      floors,
      maxSlopeDeg: MODULAR_MAX_SLOPE_DEG,
      instanceCount: asm.placements.length,
    };
  };
  /** Emprise tirée dans la place disponible, puis la plus petite emprise du kit en repli. */
  const modular = (): BuildingOption[] => {
    if (!kit.assemblable) return [];
    const maxW = Math.floor(availW / M);
    const maxD = Math.floor(availD / M);
    const res: BuildingOption[] = [];
    const fp = pickFootprint(kit.kit, rng, maxW, maxD);
    const first = fp ? assembleOption(fp) : null;
    if (first) res.push(first);
    let small: { shape: FootprintShape; w: number; d: number } | null = null;
    for (const f of kit.kit.footprints) {
      const w = Math.max(1, Math.ceil(f.widthModules[0] - 1e-9));
      const d = Math.max(1, Math.ceil(f.depthModules[0] - 1e-9));
      if (w > maxW || d > maxD) continue;
      const better = !small || (f.shape === "rect" && small.shape !== "rect") || (f.shape === small.shape && w * d < small.w * small.d);
      if (better) small = { shape: f.shape, w, d };
    }
    if (small && !(fp && fp.shape === small.shape && fp.widthUnits === small.w && fp.depthUnits === small.d)) {
      const fallback = assembleOption(footprintPolygon(small.shape, small.w, small.d, rng() < 0.5, 1, 1));
      if (fallback) res.push(fallback);
    }
    return res;
  };
  const prefabOptions = (): BuildingOption[] => {
    const list = kit.prefabs.filter((p) => 2 * p.halfX <= availW + 1e-9 && 2 * p.halfZ <= availD + 1e-9);
    const weights = list.map((p) => {
      const farm = p.asset.tags.includes("barn") || p.asset.tags.includes("farm");
      if (!farm) return 1;
      if (intent.kind === "farmstead") return 3;
      return radial > 0.6 ? 2 : radial < 0.35 ? 0.25 : 0.8;
    });
    const res: BuildingOption[] = [];
    const pool = list.slice();
    const wts = weights.slice();
    while (pool.length > 0 && res.length < 3) {
      const k = weightedPick(pool, wts, rng);
      const p = pool[k] as PrefabInfo;
      pool.splice(k, 1);
      wts.splice(k, 1);
      res.push({
        prefab: p,
        assembly: null,
        minX: -p.halfX,
        maxX: p.halfX,
        minZ: -p.halfZ,
        maxZ: p.halfZ,
        door: p.door,
        heightM: p.asset.bounds.max[1],
        floors: 1,
        maxSlopeDeg: p.maxSlopeDeg,
        instanceCount: 1,
      });
    }
    return res;
  };
  const preferModular = kit.assemblable && (kit.prefabs.length === 0 || rng() < MODULAR_SHARE);
  if (preferModular) {
    out.push(...modular());
    out.push(...prefabOptions());
  } else {
    out.push(...prefabOptions());
    out.push(...modular());
  }
  return out;
}

// =====================================================================================
// petites briques
// =====================================================================================

function norm2(x: number, z: number): [number, number] {
  const l = Math.sqrt(x * x + z * z);
  return l > 0 ? [x / l, z / l] : [1, 0];
}

function normYaw(y: Yaw): Yaw {
  const l = Math.sqrt(y.c * y.c + y.s * y.s) || 1;
  return { c: y.c / l, s: y.s / l };
}

function pointInPoly(points: readonly Vec2[], x: number, z: number): boolean {
  let c = false;
  const n = points.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = points[i] as Vec2;
    const b = points[j] as Vec2;
    if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
