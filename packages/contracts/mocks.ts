/**
 * MOCKS — données simulées complètes et réalistes.
 *   import { MOCK_WORLD_SOLUTION, MOCK_BLUEPRINT, MOCK_TASKS, createMockEngine } from "@terraloom/contracts/mocks";
 *
 * But : permettre de coder tout le site, le Studio et le viewer 3D dès la minute 1, avant
 * que les vrais moteurs existent. Tout ici est DÉTERMINISTE et VALIDE contre les schémas Zod
 * (vérifié par packages/contracts/test/contracts.test.ts).
 *
 * Le monde simulé : « Val de Brume », 1024 m de côté, un village au centre, une route
 * Ouest-Est, un sentier vers une tour de guet, un lac au Sud-Est, des reliefs au Nord,
 * exactement 500 objets instanciés sans chevauchement, éclairage d'heure dorée.
 *
 * Les assets n'ont AUCUN fichier GLB (`lods: []`) : le viewer doit les afficher via `proxy`.
 * Fichier GELÉ (voir ARCHITECTURE.md §9).
 */
import {
  CONTRACTS_VERSION,
  INSTANCE_STRIDE,
  MapBlueprintSchema,
  SOLVER_STAGES,
  createRng,
  deriveSeed,
  quatFromYawDeg,
  sampleTerrainHeight,
  sampleTerrainSlopeDeg,
  sunDirection,
  validateBlueprintReferences,
  worldToChunk,
  writeInstance,
  type AssetCategory,
  type AssetManifest,
  type BiomeRule,
  type BlueprintAuthoringKit,
  type BlueprintRequest,
  type CatalogCoverageRow,
  type CatalogItemRow,
  type CatalogSnapshot,
  type Color,
  type EngineBundle,
  type ExportTarget,
  type Footprint,
  type GeneratorSpec,
  type InstanceBatch,
  type InstanceLayer,
  type LeaderboardRow,
  type LightingPreset,
  type LightingRig,
  type LocalLight,
  type MapBlueprint,
  type MapRow,
  type MaterialDef,
  type MaterialSlot,
  type ProfileRow,
  type ProxyShape,
  type QueueStatsRow,
  type ReviewRow,
  type Socket,
  type StyleKit,
  type SubmissionRow,
  type TaskRow,
  type TaskTypeRow,
  type Vec2,
  type Vec3,
  type WorldExporter,
  type WorldSolution,
  type WorldSolverEngine,
} from "./index";

// =====================================================================================
// CATALOGUE SIMULÉ
// =====================================================================================

/** Le feuillage est fait de cartes à découpe alpha, vues des deux côtés et éclairées par l'arrière. */
const isFoliage = (pbrClass: string) => pbrClass.startsWith("foliage.");

function material(id: string, title: string, pbrClass: string, color: Color, roughness: number, metallic: number, tilingM: number): MaterialDef {
  const foliage = isFoliage(pbrClass);
  return {
    id,
    title,
    pbrClass,
    maps: { baseColor: null, normal: null, orm: null, height: null, emissive: null },
    tilingM,
    alphaMode: foliage ? "mask" : "opaque",
    alphaCutoff: 0.5,
    doubleSided: foliage,
    translucency: foliage ? 0.35 : 0,
    fallback: { baseColor: color, roughness, metallic },
    resolutionPx: 2048,
    source: { provider: "procedural", url: null, license: "CC0-1.0" },
  };
}

export const MOCK_MATERIALS: MaterialDef[] = [
  material("ground.grass.meadow", "Herbe de prairie", "ground.grass", [0.16, 0.3, 0.07], 0.95, 0, 4),
  material("ground.forest.litter", "Litière forestière", "ground.forest", [0.12, 0.1, 0.05], 0.98, 0, 3),
  material("ground.rock.granite", "Granite affleurant", "ground.rock", [0.32, 0.31, 0.3], 0.85, 0, 6),
  material("ground.dirt.packed", "Terre battue", "ground.dirt", [0.3, 0.21, 0.13], 0.9, 0, 3),
  material("wood.planks.aged", "Planches vieillies", "wood.planks", [0.33, 0.21, 0.12], 0.8, 0, 2),
  material("stone.masonry.rough", "Maçonnerie brute", "stone.masonry", [0.45, 0.43, 0.4], 0.88, 0, 2.5),
  material("roof.thatch.straw", "Chaume", "roof.thatch", [0.55, 0.43, 0.2], 0.97, 0, 2),
  material("plaster.lime.white", "Enduit à la chaux", "plaster.lime", [0.78, 0.74, 0.66], 0.9, 0, 3),
  material("bark.oak.rough", "Écorce de chêne", "bark.rough", [0.17, 0.12, 0.08], 0.95, 0, 1),
  material("foliage.broadleaf.green", "Feuillage caduc", "foliage.broadleaf", [0.1, 0.24, 0.05], 0.7, 0, 1),
  material("foliage.conifer.dark", "Aiguilles de conifère", "foliage.conifer", [0.04, 0.13, 0.06], 0.75, 0, 1),
  material("metal.iron.wrought", "Fer forgé", "metal.iron", [0.08, 0.08, 0.09], 0.55, 1, 1),
];

const IDENTITY_QUAT: [number, number, number, number] = [0, 0, 0, 1];

function slot(name: string, pbrClass: string, defaultMaterialId: string, tintable = false): MaterialSlot {
  return { slot: name, pbrClass, uvMode: isFoliage(pbrClass) ? "atlas" : "metric", defaultMaterialId, tintable };
}

interface AssetSpec {
  id: string;
  title: string;
  description: string;
  category: AssetCategory;
  tags: string[];
  biomes?: string[];
  styleIds?: string[];
  /** Dimensions englobantes (x, y, z) en mètres. */
  size: Vec3;
  footprint: Footprint;
  proxy: ProxyShape[];
  slots: MaterialSlot[];
  sockets?: Socket[];
  alignToSlope?: number;
  maxSlopeDeg: number;
  sinkDepthM?: number;
  scaleRange?: [number, number];
  randomYaw?: boolean;
  flattenTerrain?: boolean;
  collision?: "none" | "box" | "capsule" | "convex";
}

function asset(s: AssetSpec): AssetManifest {
  return {
    id: s.id,
    version: 1,
    title: s.title,
    description: s.description,
    category: s.category,
    tags: s.tags,
    biomes: s.biomes ?? [],
    styleIds: s.styleIds ?? [],
    bounds: { min: [-s.size[0] / 2, 0, -s.size[2] / 2], max: [s.size[0] / 2, s.size[1], s.size[2] / 2] },
    lods: [],
    imposter: null,
    collision: { type: s.collision ?? "convex", uri: null },
    sockets: s.sockets ?? [],
    materialSlots: s.slots,
    placement: {
      footprint: s.footprint,
      alignToSlope: s.alignToSlope ?? 0,
      maxSlopeDeg: s.maxSlopeDeg,
      sinkDepthM: s.sinkDepthM ?? 0,
      scaleRange: s.scaleRange ?? [1, 1],
      randomYaw: s.randomYaw ?? true,
      yawSnapDeg: null,
      flattenTerrain: s.flattenTerrain ?? false,
    },
    proxy: s.proxy,
    thumbnails: [],
    castShadows: true,
    recipe: null,
    license: "CC0-1.0",
    author: "terraloom-mock",
  };
}

const C = {
  plaster: [0.78, 0.74, 0.66] as Color,
  timber: [0.33, 0.21, 0.12] as Color,
  thatch: [0.55, 0.43, 0.2] as Color,
  stone: [0.45, 0.43, 0.4] as Color,
  bark: [0.17, 0.12, 0.08] as Color,
  leaf: [0.1, 0.24, 0.05] as Color,
  pine: [0.04, 0.13, 0.06] as Color,
  bush: [0.13, 0.27, 0.08] as Color,
  iron: [0.08, 0.08, 0.09] as Color,
  glow: [1, 0.72, 0.36] as Color,
};

export const MOCK_ASSETS: AssetManifest[] = [
  asset({
    id: "bld.house.timber_a",
    title: "Maison à colombages A",
    description: "Petite maison villageoise à un étage, toit de chaume à deux pans. Porte en façade (-Z).",
    category: "building",
    tags: ["house", "residential", "medieval"],
    styleIds: ["medieval_timber"],
    size: [7, 7.6, 8],
    footprint: { shape: "rect", halfExtentsM: [3.5, 4] },
    proxy: [
      { primitive: "box", size: [7, 4.2, 8], offset: [0, 2.1, 0], color: C.plaster },
      { primitive: "prism", size: [7.6, 3.4, 8.6], offset: [0, 5.9, 0], color: C.thatch },
      { primitive: "box", size: [1.1, 2.1, 0.2], offset: [0, 1.05, -4.05], color: C.timber },
    ],
    slots: [slot("walls", "plaster.lime", "plaster.lime.white"), slot("frame", "wood.planks", "wood.planks.aged"), slot("roof", "roof.thatch", "roof.thatch.straw")],
    sockets: [{ id: "door-front", type: "door.entry", role: "neutral", position: [0, 0, -4], rotation: [0, 1, 0, 0], payload: null }],
    maxSlopeDeg: 8,
    randomYaw: false,
    flattenTerrain: true,
    collision: "box",
  }),
  asset({
    id: "bld.house.timber_b",
    title: "Maison à colombages B",
    description: "Maison longue à étage, pignon sur rue.",
    category: "building",
    tags: ["house", "residential", "medieval"],
    styleIds: ["medieval_timber"],
    size: [9, 8.8, 7],
    footprint: { shape: "rect", halfExtentsM: [4.5, 3.5] },
    proxy: [
      { primitive: "box", size: [9, 5.4, 7], offset: [0, 2.7, 0], color: C.plaster },
      { primitive: "prism", size: [9.6, 3.4, 7.6], offset: [0, 7.1, 0], color: C.thatch },
      { primitive: "box", size: [9.1, 0.3, 7.1], offset: [0, 2.8, 0], color: C.timber },
    ],
    slots: [slot("walls", "plaster.lime", "plaster.lime.white"), slot("frame", "wood.planks", "wood.planks.aged"), slot("roof", "roof.thatch", "roof.thatch.straw")],
    sockets: [{ id: "door-front", type: "door.entry", role: "neutral", position: [0, 0, -3.5], rotation: [0, 1, 0, 0], payload: null }],
    maxSlopeDeg: 8,
    randomYaw: false,
    flattenTerrain: true,
    collision: "box",
  }),
  asset({
    id: "bld.barn.plank_a",
    title: "Grange en planches",
    description: "Grande grange agricole à double porte.",
    category: "building",
    tags: ["barn", "farm", "medieval"],
    styleIds: ["medieval_timber"],
    size: [12, 9.5, 8.5],
    footprint: { shape: "rect", halfExtentsM: [6, 4.25] },
    proxy: [
      { primitive: "box", size: [12, 5, 8.5], offset: [0, 2.5, 0], color: C.timber },
      { primitive: "prism", size: [12.6, 4.5, 9.1], offset: [0, 7.25, 0], color: C.thatch },
    ],
    slots: [slot("walls", "wood.planks", "wood.planks.aged"), slot("roof", "roof.thatch", "roof.thatch.straw")],
    maxSlopeDeg: 6,
    randomYaw: false,
    flattenTerrain: true,
    collision: "box",
  }),
  asset({
    id: "lmk.watchtower.stone_a",
    title: "Tour de guet en pierre",
    description: "Tour carrée en maçonnerie avec plateforme couverte.",
    category: "landmark",
    tags: ["landmark", "watchtower", "defensive", "medieval"],
    size: [5.5, 15, 5.5],
    footprint: { shape: "rect", halfExtentsM: [2.75, 2.75] },
    proxy: [
      { primitive: "box", size: [4.6, 11, 4.6], offset: [0, 5.5, 0], color: C.stone },
      { primitive: "box", size: [5.5, 1.2, 5.5], offset: [0, 11.6, 0], color: C.timber },
      { primitive: "cone", size: [6.4, 2.8, 6.4], offset: [0, 13.6, 0], color: C.thatch },
    ],
    slots: [slot("walls", "stone.masonry", "stone.masonry.rough"), slot("wood", "wood.planks", "wood.planks.aged"), slot("roof", "roof.thatch", "roof.thatch.straw")],
    maxSlopeDeg: 12,
    randomYaw: false,
    flattenTerrain: true,
    collision: "box",
  }),
  asset({
    id: "veg.tree.oak_a",
    title: "Chêne pédonculé",
    description: "Chêne adulte à houppier large.",
    category: "vegetation_tree",
    tags: ["tree", "broadleaf", "oak"],
    biomes: ["temperate_forest"],
    size: [9, 12, 9],
    footprint: { shape: "circle", radiusM: 1.4 },
    proxy: [
      { primitive: "cylinder", size: [0.8, 4.6, 0.8], offset: [0, 2.3, 0], color: C.bark },
      { primitive: "sphere", size: [9, 7.6, 9], offset: [0, 8.2, 0], color: C.leaf },
    ],
    slots: [slot("bark", "bark.rough", "bark.oak.rough"), slot("leaves", "foliage.broadleaf", "foliage.broadleaf.green", true)],
    maxSlopeDeg: 32,
    sinkDepthM: 0.15,
    scaleRange: [0.75, 1.35],
    collision: "capsule",
  }),
  asset({
    id: "veg.tree.pine_a",
    title: "Pin sylvestre",
    description: "Conifère élancé d'altitude.",
    category: "vegetation_tree",
    tags: ["tree", "conifer", "pine"],
    biomes: ["alpine_meadow", "temperate_forest"],
    size: [5, 15, 5],
    footprint: { shape: "circle", radiusM: 1.1 },
    proxy: [
      { primitive: "cylinder", size: [0.55, 5, 0.55], offset: [0, 2.5, 0], color: C.bark },
      { primitive: "cone", size: [5, 7, 5], offset: [0, 7.5, 0], color: C.pine },
      { primitive: "cone", size: [3.4, 5.5, 3.4], offset: [0, 12.2, 0], color: C.pine },
    ],
    slots: [slot("bark", "bark.rough", "bark.oak.rough"), slot("leaves", "foliage.conifer", "foliage.conifer.dark", true)],
    maxSlopeDeg: 40,
    sinkDepthM: 0.15,
    scaleRange: [0.7, 1.3],
    collision: "capsule",
  }),
  asset({
    id: "veg.bush.hazel_a",
    title: "Noisetier buissonnant",
    description: "Buisson dense de sous-bois.",
    category: "vegetation_bush",
    tags: ["bush", "understory"],
    biomes: ["temperate_forest"],
    size: [2.4, 1.8, 2.4],
    footprint: { shape: "circle", radiusM: 0.9 },
    proxy: [{ primitive: "sphere", size: [2.4, 1.8, 2.4], offset: [0, 0.85, 0], color: C.bush }],
    slots: [slot("leaves", "foliage.broadleaf", "foliage.broadleaf.green", true)],
    alignToSlope: 0.3,
    maxSlopeDeg: 35,
    sinkDepthM: 0.1,
    scaleRange: [0.7, 1.25],
    collision: "none",
  }),
  asset({
    id: "rock.granite.small_a",
    title: "Rocher de granite",
    description: "Bloc de granite érodé.",
    category: "rock",
    tags: ["rock", "granite"],
    size: [1.8, 1.1, 1.5],
    footprint: { shape: "circle", radiusM: 0.9 },
    proxy: [{ primitive: "sphere", size: [1.8, 1.3, 1.5], offset: [0, 0.45, 0], color: C.stone }],
    slots: [slot("rock", "ground.rock", "ground.rock.granite")],
    alignToSlope: 1,
    maxSlopeDeg: 50,
    sinkDepthM: 0.2,
    scaleRange: [0.6, 1.6],
  }),
  asset({
    id: "rock.granite.boulder_a",
    title: "Gros bloc erratique",
    description: "Bloc erratique massif, bon couvert de gameplay.",
    category: "rock",
    tags: ["rock", "granite", "boulder", "cover"],
    size: [3.8, 2.6, 3.2],
    footprint: { shape: "circle", radiusM: 1.9 },
    proxy: [
      { primitive: "sphere", size: [3.8, 2.9, 3.2], offset: [0, 1.1, 0], color: C.stone },
      { primitive: "sphere", size: [1.9, 1.4, 1.7], offset: [1.3, 0.5, 0.7], color: [0.4, 0.39, 0.37] },
    ],
    slots: [slot("rock", "ground.rock", "ground.rock.granite")],
    alignToSlope: 0.8,
    maxSlopeDeg: 45,
    sinkDepthM: 0.35,
    scaleRange: [0.8, 1.4],
  }),
  asset({
    id: "prop.lamp.post_a",
    title: "Lanterne sur poteau",
    description: "Poteau en bois portant une lanterne en fer forgé.",
    category: "light_fixture",
    tags: ["lamp", "street", "medieval"],
    styleIds: ["medieval_timber"],
    size: [0.5, 4.3, 0.5],
    footprint: { shape: "circle", radiusM: 0.25 },
    proxy: [
      { primitive: "cylinder", size: [0.16, 4, 0.16], offset: [0, 2, 0], color: C.timber },
      { primitive: "box", size: [0.34, 0.42, 0.34], offset: [0, 4.05, 0], color: C.glow },
    ],
    slots: [slot("post", "wood.planks", "wood.planks.aged"), slot("lantern", "metal.iron", "metal.iron.wrought")],
    sockets: [
      {
        id: "light",
        type: "light.point",
        role: "neutral",
        position: [0, 4.05, 0],
        rotation: IDENTITY_QUAT,
        payload: { lumens: 900, colorTemperatureK: 2200, rangeM: 14 },
      },
    ],
    maxSlopeDeg: 15,
    randomYaw: false,
    collision: "capsule",
  }),
  asset({
    id: "prop.well.stone_a",
    title: "Puits de village",
    description: "Puits maçonné avec treuil et petit toit.",
    category: "prop",
    tags: ["well", "village-center", "medieval"],
    styleIds: ["medieval_timber"],
    size: [2.6, 3.2, 2.6],
    footprint: { shape: "circle", radiusM: 1.4 },
    proxy: [
      { primitive: "cylinder", size: [2.2, 1, 2.2], offset: [0, 0.5, 0], color: C.stone },
      { primitive: "prism", size: [2.6, 0.9, 2.2], offset: [0, 2.75, 0], color: C.thatch },
      { primitive: "box", size: [0.14, 2.3, 0.14], offset: [1, 1.15, 0], color: C.timber },
      { primitive: "box", size: [0.14, 2.3, 0.14], offset: [-1, 1.15, 0], color: C.timber },
    ],
    slots: [slot("stone", "stone.masonry", "stone.masonry.rough"), slot("wood", "wood.planks", "wood.planks.aged")],
    maxSlopeDeg: 6,
  }),
  asset({
    id: "prop.crate.wood_a",
    title: "Caisse en bois",
    description: "Caisse de marchandises.",
    category: "prop",
    tags: ["crate", "clutter"],
    size: [0.9, 0.8, 0.9],
    footprint: { shape: "circle", radiusM: 0.65 },
    proxy: [{ primitive: "box", size: [0.9, 0.8, 0.9], offset: [0, 0.4, 0], color: C.timber }],
    slots: [slot("wood", "wood.planks", "wood.planks.aged")],
    maxSlopeDeg: 12,
    collision: "box",
  }),
  asset({
    id: "prop.cart.wood_a",
    title: "Charrette à bras",
    description: "Charrette à deux roues.",
    category: "prop",
    tags: ["cart", "clutter", "medieval"],
    size: [1.6, 1.3, 3],
    footprint: { shape: "rect", halfExtentsM: [0.8, 1.5] },
    proxy: [
      { primitive: "box", size: [1.5, 0.5, 2.2], offset: [0, 0.95, 0], color: C.timber },
      { primitive: "cylinder", size: [1.1, 0.12, 1.1], offset: [0.82, 0.55, 0], color: C.iron },
      { primitive: "cylinder", size: [1.1, 0.12, 1.1], offset: [-0.82, 0.55, 0], color: C.iron },
    ],
    slots: [slot("wood", "wood.planks", "wood.planks.aged"), slot("metal", "metal.iron", "metal.iron.wrought")],
    maxSlopeDeg: 10,
  }),
  asset({
    id: "prop.fence.wood_a",
    title: "Tronçon de clôture",
    description: "Clôture en bois de 3 m, connectable bout à bout.",
    category: "prop",
    tags: ["fence", "boundary"],
    size: [3, 1.1, 0.16],
    footprint: { shape: "rect", halfExtentsM: [1.5, 0.08] },
    proxy: [
      { primitive: "box", size: [3, 0.1, 0.06], offset: [0, 0.95, 0], color: C.timber },
      { primitive: "box", size: [3, 0.1, 0.06], offset: [0, 0.5, 0], color: C.timber },
      { primitive: "box", size: [0.12, 1.1, 0.12], offset: [-1.44, 0.55, 0], color: C.timber },
      { primitive: "box", size: [0.12, 1.1, 0.12], offset: [1.44, 0.55, 0], color: C.timber },
    ],
    slots: [slot("wood", "wood.planks", "wood.planks.aged")],
    sockets: [
      { id: "end-a", type: "fence.end.3m", role: "neutral", position: [-1.5, 0, 0], rotation: [0, -0.7071068, 0, 0.7071068], payload: null },
      { id: "end-b", type: "fence.end.3m", role: "neutral", position: [1.5, 0, 0], rotation: [0, 0.7071068, 0, 0.7071068], payload: null },
    ],
    alignToSlope: 0.5,
    maxSlopeDeg: 20,
    randomYaw: false,
    collision: "box",
  }),
];

export const MOCK_BIOMES: BiomeRule[] = [
  {
    id: "temperate_forest",
    title: "Forêt tempérée",
    description: "Chênaie claire de plaine et de collines, sous-bois de noisetiers.",
    climate: { temperatureC: [4, 20], moisture: [0.35, 0.85], altitudeM: [0, 900] },
    terrainLayers: [
      { materialId: "ground.grass.meadow", role: "base", slopeDeg: null, altitudeM: null, weight: 1 },
      { materialId: "ground.forest.litter", role: "wet", slopeDeg: null, altitudeM: null, weight: 0.8 },
      { materialId: "ground.rock.granite", role: "slope", slopeDeg: [24, 90], altitudeM: null, weight: 1 },
      { materialId: "ground.dirt.packed", role: "path", slopeDeg: null, altitudeM: null, weight: 1 },
    ],
    scatterLayers: [
      {
        id: "canopy",
        assetTags: ["tree", "broadleaf"],
        assetIds: [],
        densityPerHa: 180,
        minSpacingM: 5,
        priority: 100,
        clustering: 0.55,
        slopeDeg: [0, 32],
        altitudeM: null,
        moisture: [0.3, 1],
        avoid: { roadsM: 4, buildingsM: 6, waterM: 3 },
      },
      {
        id: "understory",
        assetTags: ["bush"],
        assetIds: [],
        densityPerHa: 90,
        minSpacingM: 2.2,
        priority: 50,
        clustering: 0.7,
        slopeDeg: [0, 35],
        altitudeM: null,
        moisture: null,
        avoid: { roadsM: 2, buildingsM: 3, waterM: 1 },
      },
      {
        id: "stones",
        assetTags: ["rock"],
        assetIds: [],
        densityPerHa: 25,
        minSpacingM: 3,
        priority: 80,
        clustering: 0.4,
        slopeDeg: [8, 50],
        altitudeM: null,
        moisture: null,
        avoid: { roadsM: 2, buildingsM: 4, waterM: 0 },
      },
    ],
    ambience: { fogDensityScale: 1.2, tint: null },
  },
  {
    id: "alpine_meadow",
    title: "Prairie d'altitude",
    description: "Pelouses rases, pins épars et pierriers au-dessus de la forêt.",
    climate: { temperatureC: [-4, 10], moisture: [0.2, 0.7], altitudeM: [85, 2400] },
    terrainLayers: [
      { materialId: "ground.grass.meadow", role: "base", slopeDeg: null, altitudeM: null, weight: 1 },
      { materialId: "ground.rock.granite", role: "slope", slopeDeg: [18, 90], altitudeM: null, weight: 1.4 },
      { materialId: "ground.rock.granite", role: "peak", slopeDeg: null, altitudeM: [110, 9000], weight: 1 },
    ],
    scatterLayers: [
      {
        id: "sparse-pines",
        assetTags: ["tree", "conifer"],
        assetIds: [],
        densityPerHa: 60,
        minSpacingM: 6,
        priority: 100,
        clustering: 0.6,
        slopeDeg: [0, 40],
        altitudeM: null,
        moisture: null,
        avoid: { roadsM: 4, buildingsM: 6, waterM: 3 },
      },
      {
        id: "scree",
        assetTags: ["rock"],
        assetIds: [],
        densityPerHa: 70,
        minSpacingM: 2.5,
        priority: 80,
        clustering: 0.65,
        slopeDeg: [10, 50],
        altitudeM: null,
        moisture: null,
        avoid: { roadsM: 2, buildingsM: 4, waterM: 0 },
      },
    ],
    ambience: { fogDensityScale: 0.7, tint: [0.92, 0.96, 1] },
  },
];

export const MOCK_STYLE_KITS: StyleKit[] = [
  {
    id: "medieval_timber",
    title: "Colombages médiévaux",
    description: "Village d'Europe du Nord : colombages, enduit à la chaux, toits de chaume.",
    moduleWidthM: 3,
    floorHeightM: 2.8,
    floors: [1, 2],
    footprints: [
      { shape: "rect", widthModules: [2, 3], depthModules: [2, 3], weight: 3 },
      { shape: "l_shape", widthModules: [3, 4], depthModules: [3, 4], weight: 1 },
    ],
    roof: { type: "gable", pitchDeg: 48 },
    modules: { wall: [], door: [], window: [], corner: [], roof: [], foundation: [] },
    prefabs: ["bld.house.timber_a", "bld.house.timber_b", "bld.barn.plank_a"],
    props: ["prop.lamp.post_a", "prop.well.stone_a", "prop.crate.wood_a", "prop.cart.wood_a", "prop.fence.wood_a"],
    biomes: ["temperate_forest", "alpine_meadow"],
  },
];

export const MOCK_LIGHTING_PRESETS: LightingPreset[] = [
  { id: "golden_hour", title: "Heure dorée", description: "Soleil rasant chaud, longues ombres, légère brume.", timeOfDay: 18.6, weather: "clear", turbidity: 3.2, fogDensity: 0.0009, exposureCompensationEv: 0, tint: [1, 0.93, 0.82] },
  { id: "clear_noon", title: "Midi clair", description: "Plein soleil, ciel bleu profond, ombres courtes.", timeOfDay: 12.5, weather: "clear", turbidity: 2.2, fogDensity: 0.0002, exposureCompensationEv: 0, tint: null },
  { id: "overcast_soft", title: "Couvert doux", description: "Ciel uniformément gris, lumière diffuse sans ombres dures.", timeOfDay: 14, weather: "overcast", turbidity: 8, fogDensity: 0.0015, exposureCompensationEv: 0.3, tint: [0.92, 0.95, 1] },
  { id: "misty_dawn", title: "Aube brumeuse", description: "Brouillard de vallée, soleil bas et pâle.", timeOfDay: 6.4, weather: "fog", turbidity: 9, fogDensity: 0.006, exposureCompensationEv: 0.5, tint: [1, 0.95, 0.92] },
  { id: "moonlit_night", title: "Nuit de pleine lune", description: "Nuit claire bleutée, lanternes allumées.", timeOfDay: 23.5, weather: "clear", turbidity: 2.5, fogDensity: 0.0006, exposureCompensationEv: 1, tint: [0.7, 0.8, 1] },
];

export const MOCK_GENERATORS: GeneratorSpec[] = [
  {
    id: "core.shape_program",
    version: 1,
    title: "Programme de formes",
    description: "Arbre d'opérations sûres (primitives, extrusion, biseau, réseau, booléen, bruit) interprété par le blender-sdk.",
    category: "prop",
    paramsSchema: { type: "object", required: ["ops"], properties: { ops: { type: "array", maxItems: 64 } } },
    entrypoint: "generators.shape_program",
    determinism: "metric",
  },
  {
    id: "veg.tree_broadleaf",
    version: 1,
    title: "Arbre feuillu paramétrique",
    description: "Tronc et branches par colonisation de l'espace, houppier en cartes de feuilles.",
    category: "vegetation_tree",
    paramsSchema: {
      type: "object",
      properties: {
        heightM: { type: "number", minimum: 3, maximum: 30 },
        crownRadiusM: { type: "number", minimum: 1, maximum: 12 },
        trunkRadiusM: { type: "number", minimum: 0.1, maximum: 1.5 },
        branchLevels: { type: "integer", minimum: 1, maximum: 4 },
        leafDensity: { type: "number", minimum: 0, maximum: 1 },
      },
    },
    entrypoint: "generators.tree_broadleaf",
    determinism: "metric",
  },
];


// =====================================================================================
// BLUEPRINT SIMULÉ
// =====================================================================================

export const MOCK_BLUEPRINT: MapBlueprint = {
  contractsVersion: CONTRACTS_VERSION,
  id: "val-de-brume",
  title: "Val de Brume",
  prompt:
    "Un village médiéval paisible au creux de collines boisées, traversé par une route marchande. Au nord, des hauteurs rocheuses avec une vieille tour de guet qui surveille la vallée. Un petit lac au sud-est. Lumière de fin de journée.",
  seed: 20261116,
  world: { sizeM: 1024, perfTier: "medium", maxInstances: 20000 },
  terrain: {
    archetype: "hills",
    elevationRangeM: [20, 130],
    seaLevelM: null,
    roughness: 0.45,
    erosion: 0.3,
    features: [
      { id: "north-heights", kind: "ridge", anchor: "north", magnitude: "high" },
      { id: "mirror-lake", kind: "lake", anchor: "south_east", magnitude: "medium" },
    ],
  },
  climate: {
    temperature: "medium",
    humidity: "high",
    season: "summer",
    biomes: [
      { biomeId: "temperate_forest", weight: 3, anchor: null },
      { biomeId: "alpine_meadow", weight: 1, anchor: "north" },
    ],
  },
  settlements: [
    {
      id: "oakvale",
      title: "Chênaie-le-Val",
      kind: "village",
      size: "small",
      styleKitId: "medieval_timber",
      layout: "linear",
      anchor: "center",
      siteHints: ["flat", "crossroads", "valley_floor"],
    },
  ],
  pois: [{ id: "old-watchtower", title: "Vieille tour de guet", assetTags: ["landmark", "watchtower"], anchor: "north_east", siteHints: ["hilltop", "defensible"] }],
  relations: [
    { type: "road", from: "oakvale", to: "old-watchtower", roadClass: "track" },
    { type: "visible", from: "old-watchtower", to: "oakvale" },
    { type: "higher_than", a: "old-watchtower", b: "oakvale" },
    { type: "near", a: "oakvale", b: "mirror-lake", distance: "medium" },
  ],
  roads: { externalConnections: ["west", "east"], maxGradePercent: 12, surfaceMaterialId: "ground.dirt.packed" },
  lighting: { presetId: "golden_hour", timeOfDay: 18.6, dayOfYear: 196, latitudeDeg: 47, weather: "clear" },
  gameplay: {
    genre: "exploration / RPG",
    traversal: "on_foot",
    spawnAt: "oakvale",
    objectives: [{ id: "reach-tower", title: "Atteindre la vieille tour de guet", at: "old-watchtower" }],
  },
};

// =====================================================================================
// INSTANTANÉ DE CATALOGUE SIMULÉ (après le blueprint, qu'il publie comme référence)
// =====================================================================================

export const MOCK_CATALOG: CatalogSnapshot = {
  version: "mock-2026.11.16",
  generatedAt: "2026-11-16T08:00:00.000Z",
  baseUrl: "",
  assets: MOCK_ASSETS,
  materials: MOCK_MATERIALS,
  biomes: MOCK_BIOMES,
  styleKits: MOCK_STYLE_KITS,
  lightingPresets: MOCK_LIGHTING_PRESETS,
  generators: MOCK_GENERATORS,
  blueprints: [
    {
      id: "ref.oakvale",
      title: "Oakvale, village de vallée",
      description: "Village de colombages au fond d'une vallée boisée, lac à l'est, tour de guet au nord.",
      tags: ["village", "valley", "forest"],
      blueprint: MOCK_BLUEPRINT,
      license: "CC0-1.0",
      author: "terraloom-mock",
    },
  ],
};

// =====================================================================================
// MONDE SIMULÉ (fausse sortie du WorldSolver)
// =====================================================================================

const SIZE = 1024;
const HALF = SIZE / 2;
const CHUNK = 256;
const VILLAGE: Vec2 = [0, 60];
const LAKE: Vec2 = [300, 300];
const LAKE_SHORE_RADIUS = 104.4;
const TOWER: Vec2 = [190, -230];
const ROAD_WIDTH = 6;
const TRACK_WIDTH = 3;

const smoothstep = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function rawHeight(x: number, z: number): number {
  const hills = 14 * Math.sin(x * 0.0061 + 1.3) * Math.cos(z * 0.0052 - 0.7) + 7 * Math.sin(x * 0.013 + z * 0.009 + 2.1) + 3 * Math.sin(z * 0.027 - x * 0.021);
  const north = 70 * smoothstep(120, 500, -z);
  const detail = 1.2 * Math.sin(x * 0.071) * Math.sin(z * 0.067);
  return 42 + hills + north + detail;
}

const VILLAGE_LEVEL = rawHeight(VILLAGE[0], VILLAGE[1]);
const LAKE_RIM_LEVEL = rawHeight(LAKE[0], LAKE[1]);
const LAKE_SURFACE_LEVEL = LAKE_RIM_LEVEL - 5;
const TOWER_LEVEL = rawHeight(TOWER[0], TOWER[1]);

function terrainHeight(x: number, z: number): number {
  let h = rawHeight(x, z);
  // terrassement du village
  h = lerp(h, VILLAGE_LEVEL, 1 - smoothstep(120, 210, Math.hypot(x - VILLAGE[0], z - VILLAGE[1])));
  // plateforme de la tour
  h = lerp(h, TOWER_LEVEL, 1 - smoothstep(9, 26, Math.hypot(x - TOWER[0], z - TOWER[1])));
  // cuvette du lac
  const dl = Math.hypot(x - LAKE[0], z - LAKE[1]);
  h = lerp(h, LAKE_RIM_LEVEL, 1 - smoothstep(150, 230, dl));
  h -= 12 * (1 - smoothstep(60, 140, dl));
  return h;
}

function forestMask(x: number, z: number): number {
  const n = Math.sin(x * 0.011 + 0.5) * Math.cos(z * 0.013 - 1.1) + 0.5 * Math.sin((x + z) * 0.02);
  return smoothstep(-0.15, 0.45, n);
}

/** Spline de Catmull-Rom échantillonnée (2D). */
function spline(control: Vec2[], samplesPerSpan: number): Vec2[] {
  const out: Vec2[] = [];
  const at = (i: number) => control[Math.min(control.length - 1, Math.max(0, i))] as Vec2;
  for (let i = 0; i < control.length - 1; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    for (let s = 0; s < samplesPerSpan; s++) {
      const t = s / samplesPerSpan;
      const t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(at(control.length - 1));
  return out;
}

function distToPolyline(x: number, z: number, pts: Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i] as Vec2, b = pts[i + 1] as Vec2;
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len2 = dx * dx + dz * dz;
    const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[1]) * dz) / len2));
    const d = Math.hypot(x - (a[0] + dx * t), z - (a[1] + dz * t));
    if (d < best) best = d;
  }
  return best;
}

const ROAD_WEST = spline([[-HALF, 150], [-300, 112], [-130, 74], [VILLAGE[0], VILLAGE[1]]], 14);
const ROAD_EAST = spline([[VILLAGE[0], VILLAGE[1]], [140, 34], [330, 28], [HALF, 4]], 14);
const TRACK_TOWER = spline([[VILLAGE[0], VILLAGE[1]], [34, -10], [70, -90], [140, -160], [TOWER[0] - 8, TOWER[1] + 12]], 12);

/** Rayon du disque englobant l'emprise au sol (utilisé pour garantir zéro chevauchement). */
export function mockFootprintRadius(asset: AssetManifest): number {
  const f = asset.placement.footprint;
  return f.shape === "circle" ? f.radiusM : Math.hypot(f.halfExtentsM[0], f.halfExtentsM[1]);
}

export interface MockWorldOptions {
  seed?: number;
  title?: string;
  /** Sommets par côté du terrain (défaut 129). */
  terrainResolution?: number;
}

interface Placed {
  assetId: string;
  x: number;
  z: number;
  r: number;
  yawDeg: number;
  scale: number;
  layer: InstanceLayer;
}

/** Fabrique un monde simulé complet. 500 instances exactement, quel que soit `seed`. */
export function createMockWorldSolution(options: MockWorldOptions = {}): WorldSolution {
  const seed = (options.seed ?? MOCK_BLUEPRINT.seed) >>> 0;
  const resolution = options.terrainResolution ?? 129;
  const assets = new Map(MOCK_ASSETS.map((a) => [a.id, a]));
  const getAsset = (id: string) => assets.get(id) as AssetManifest;

  // ---------- terrain ----------
  const heights = new Float32Array(resolution * resolution);
  let minH = Infinity, maxH = -Infinity;
  for (let row = 0; row < resolution; row++) {
    for (let col = 0; col < resolution; col++) {
      const h = terrainHeight(-HALF + (col * SIZE) / (resolution - 1), -HALF + (row * SIZE) / (resolution - 1));
      heights[row * resolution + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
  }
  const field = { sizeM: SIZE, resolution, heights };
  const groundY = (x: number, z: number) => sampleTerrainHeight(field, x, z);
  const roadDist = (x: number, z: number) => Math.min(distToPolyline(x, z, ROAD_WEST), distToPolyline(x, z, ROAD_EAST)) - ROAD_WIDTH / 2;
  const trackDist = (x: number, z: number) => distToPolyline(x, z, TRACK_TOWER) - TRACK_WIDTH / 2;
  const anyRoadDist = (x: number, z: number) => Math.min(roadDist(x, z), trackDist(x, z));

  // ---------- couches de sol ----------
  const layers = [
    { materialId: "ground.grass.meadow", tilingM: 4 },
    { materialId: "ground.forest.litter", tilingM: 3 },
    { materialId: "ground.rock.granite", tilingM: 6 },
    { materialId: "ground.dirt.packed", tilingM: 3 },
  ];
  const splatResolution = 128;
  const splat = new Uint8Array(splatResolution * splatResolution * layers.length);
  const biomeMap = new Uint8Array(splatResolution * splatResolution);
  for (let row = 0; row < splatResolution; row++) {
    for (let col = 0; col < splatResolution; col++) {
      const x = -HALF + ((col + 0.5) * SIZE) / splatResolution;
      const z = -HALF + ((row + 0.5) * SIZE) / splatResolution;
      const h = groundY(x, z);
      const slope = sampleTerrainSlopeDeg(field, x, z);
      const rd = anyRoadDist(x, z);
      const dirt = Math.max(1 - smoothstep(0, 3.5, rd), 0.55 * (1 - smoothstep(20, 60, Math.hypot(x - VILLAGE[0], z - VILLAGE[1]))));
      const rock = (1 - dirt) * Math.min(1, smoothstep(20, 36, slope) + 0.7 * smoothstep(96, 118, h));
      const forest = (1 - dirt - rock) * forestMask(x, z) * 0.85;
      const grass = Math.max(0, 1 - dirt - rock - forest);
      const o = (row * splatResolution + col) * layers.length;
      splat[o] = Math.round(grass * 255);
      splat[o + 1] = Math.round(forest * 255);
      splat[o + 2] = Math.round(rock * 255);
      splat[o + 3] = Math.round(dirt * 255);
      biomeMap[row * splatResolution + col] = h > 88 ? 1 : 0;
    }
  }

  // ---------- placement (échantillonnage par rejet, zéro chevauchement) ----------
  const placed: Placed[] = [];
  const isFree = (x: number, z: number, r: number) => {
    for (const p of placed) if (Math.hypot(p.x - x, p.z - z) < p.r + r) return false;
    return true;
  };
  const tryPlace = (assetId: string, x: number, z: number, yawDeg: number, scale: number, layer: InstanceLayer, roadClearM: number): boolean => {
    const a = getAsset(assetId);
    const r = mockFootprintRadius(a) * scale;
    if (Math.abs(x) > HALF - 12 || Math.abs(z) > HALF - 12) return false;
    if (Math.hypot(x - LAKE[0], z - LAKE[1]) < LAKE_SHORE_RADIUS + 4 + r) return false;
    if (anyRoadDist(x, z) < r + roadClearM) return false;
    if (sampleTerrainSlopeDeg(field, x, z) > a.placement.maxSlopeDeg) return false;
    if (!isFree(x, z, r)) return false;
    placed.push({ assetId, x, z, r, yawDeg, scale, layer });
    return true;
  };
  const countOf = (id: string) => placed.reduce((n, p) => n + (p.assetId === id ? 1 : 0), 0);
  /** Lacet qui oriente la façade (-Z local) vers la direction (dx, dz). */
  const yawToward = (dx: number, dz: number) => (Math.atan2(-dx, -dz) * 180) / Math.PI;
  const fill = (assetId: string, target: number, label: string, layer: InstanceLayer, roadClearM: number, propose: (rng: () => number) => { x: number; z: number; yawDeg?: number; scale?: number } | null) => {
    const rng = createRng(deriveSeed(seed, label));
    const a = getAsset(assetId);
    let guard = 0;
    while (countOf(assetId) < target && guard++ < 60000) {
      const c = propose(rng);
      if (!c) continue;
      const [s0, s1] = a.placement.scaleRange;
      tryPlace(assetId, c.x, c.z, c.yawDeg ?? rng() * 360, c.scale ?? lerp(s0, s1, rng()), layer, roadClearM);
    }
  };

  // tour de guet (POI)
  tryPlace("lmk.watchtower.stone_a", TOWER[0], TOWER[1], yawToward(VILLAGE[0] - TOWER[0], VILLAGE[1] - TOWER[1]), 1, "building", 0);

  // bâtiments : le long de la route principale, façade tournée vers la route
  const mainRoad = [...ROAD_WEST, ...ROAD_EAST.slice(1)];
  const buildingPlan: Array<[string, number]> = [["bld.house.timber_a", 12], ["bld.house.timber_b", 8], ["bld.barn.plank_a", 3]];
  for (const [assetId, target] of buildingPlan) {
    const r = mockFootprintRadius(getAsset(assetId));
    fill(assetId, target, `building:${assetId}`, "building", 1.5, (rng) => {
      const i = 1 + Math.floor(rng() * (mainRoad.length - 2));
      const p = mainRoad[i] as Vec2, q = mainRoad[i + 1] as Vec2;
      if (Math.hypot(p[0] - VILLAGE[0], p[1] - VILLAGE[1]) > 150) return null;
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const nx = -(q[1] - p[1]) / len, nz = (q[0] - p[0]) / len;
      const side = rng() < 0.5 ? 1 : -1;
      const off = ROAD_WIDTH / 2 + r + 2 + rng() * (assetId.includes("barn") ? 26 : 9);
      return { x: p[0] + nx * side * off, z: p[1] + nz * side * off, yawDeg: yawToward(-nx * side, -nz * side), scale: 1 };
    });
  }
  const buildings = placed.filter((p) => p.layer === "building" && p.assetId !== "lmk.watchtower.stone_a");

  // mobilier
  fill("prop.well.stone_a", 1, "well", "prop", 1, (rng) => ({ x: VILLAGE[0] + (rng() - 0.5) * 40, z: VILLAGE[1] + (rng() - 0.5) * 40, scale: 1 }));
  fill("prop.lamp.post_a", 12, "lamps", "prop", 0.6, (rng) => {
    const i = 1 + Math.floor(rng() * (mainRoad.length - 2));
    const p = mainRoad[i] as Vec2, q = mainRoad[i + 1] as Vec2;
    if (Math.hypot(p[0] - VILLAGE[0], p[1] - VILLAGE[1]) > 140) return null;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const side = rng() < 0.5 ? 1 : -1;
    const x = p[0] + (-(q[1] - p[1]) / len) * side * 4.1, z = p[1] + ((q[0] - p[0]) / len) * side * 4.1;
    // espacement minimal entre lanternes
    for (const o of placed) if (o.assetId === "prop.lamp.post_a" && Math.hypot(o.x - x, o.z - z) < 12) return null;
    return { x, z, yawDeg: 0, scale: 1 };
  });
  const nearBuilding = (rng: () => number, extra: number) => {
    const b = buildings[Math.floor(rng() * buildings.length)] as Placed;
    const ang = rng() * Math.PI * 2;
    const d = b.r + extra + rng() * 2.5;
    return { x: b.x + Math.cos(ang) * d, z: b.z + Math.sin(ang) * d, ang };
  };
  fill("prop.cart.wood_a", 3, "carts", "prop", 0.8, (rng) => nearBuilding(rng, 2));
  fill("prop.crate.wood_a", 10, "crates", "prop", 0.8, (rng) => ({ ...nearBuilding(rng, 0.9), scale: 1 }));
  fill("prop.fence.wood_a", 10, "fences", "prop", 1, (rng) => {
    const c = nearBuilding(rng, 2.2);
    return { x: c.x, z: c.z, yawDeg: (c.ang * 180) / Math.PI, scale: 1 };
  });

  // végétation et rochers
  const anywhere = (rng: () => number) => ({ x: (rng() * 2 - 1) * (HALF - 14), z: (rng() * 2 - 1) * (HALF - 14) });
  const villageDist = (x: number, z: number) => Math.hypot(x - VILLAGE[0], z - VILLAGE[1]);
  fill("veg.tree.oak_a", 170, "oaks", "vegetation", 2.5, (rng) => {
    const c = anywhere(rng);
    if (villageDist(c.x, c.z) < 95 || groundY(c.x, c.z) > 92 || rng() > 0.15 + 0.85 * forestMask(c.x, c.z)) return null;
    return c;
  });
  fill("veg.tree.pine_a", 130, "pines", "vegetation", 2.5, (rng) => {
    const c = anywhere(rng);
    if (villageDist(c.x, c.z) < 110 || groundY(c.x, c.z) < 68 || rng() > 0.3 + 0.7 * forestMask(c.x + 300, c.z)) return null;
    return c;
  });
  fill("veg.bush.hazel_a", 60, "bushes", "vegetation", 1.2, (rng) => {
    const c = anywhere(rng);
    const m = forestMask(c.x, c.z);
    if (villageDist(c.x, c.z) < 70 || groundY(c.x, c.z) > 95 || rng() > 0.2 + 0.8 * (1 - Math.abs(m - 0.5) * 2)) return null;
    return c;
  });
  fill("rock.granite.small_a", 50, "rocks", "rock", 1, (rng) => {
    const c = anywhere(rng);
    if (villageDist(c.x, c.z) < 80) return null;
    const pref = Math.max(smoothstep(8, 22, sampleTerrainSlopeDeg(field, c.x, c.z)), smoothstep(80, 105, groundY(c.x, c.z)));
    return rng() < 0.08 + pref ? c : null;
  });
  fill("rock.granite.boulder_a", 30, "boulders", "rock", 1.5, (rng) => {
    const c = anywhere(rng);
    if (villageDist(c.x, c.z) < 100) return null;
    return rng() < 0.1 + smoothstep(75, 105, groundY(c.x, c.z)) ? c : null;
  });

  // ---------- lots d'instances (un lot = un asset dans un chunk) ----------
  const groups = new Map<string, Placed[]>();
  for (const p of placed) {
    const [cx, cz] = worldToChunk(p.x, p.z, SIZE, CHUNK);
    const key = `${p.assetId}|${cx}|${cz}`;
    const g = groups.get(key);
    if (g) g.push(p);
    else groups.set(key, [p]);
  }
  const tintRng = createRng(deriveSeed(seed, "tints"));
  const instances: InstanceBatch[] = [];
  for (const [key, group] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const [assetId, cx, cz] = key.split("|") as [string, string, string];
    const a = getAsset(assetId);
    const first = group[0] as Placed;
    const transforms = new Float32Array(group.length * INSTANCE_STRIDE);
    const tinted = first.layer === "vegetation";
    const tints = tinted ? new Uint8Array(group.length * 4) : null;
    group.forEach((p, i) => {
      writeInstance(transforms, i, {
        position: [p.x, groundY(p.x, p.z) - a.placement.sinkDepthM * p.scale, p.z],
        rotation: quatFromYawDeg(p.yawDeg),
        scale: [p.scale, p.scale, p.scale],
      });
      if (tints) {
        tints[i * 4] = 205 + Math.floor(tintRng() * 50);
        tints[i * 4 + 1] = 215 + Math.floor(tintRng() * 40);
        tints[i * 4 + 2] = 190 + Math.floor(tintRng() * 65);
        tints[i * 4 + 3] = 255;
      }
    });
    instances.push({
      assetId,
      chunk: [Number(cx), Number(cz)],
      layer: first.layer,
      count: group.length,
      transforms,
      tints,
      castShadows: a.castShadows,
      collision: a.collision.type !== "none",
    });
  }

  // ---------- routes ----------
  const lift = (pts: Vec2[]): Vec3[] => pts.map(([x, z]) => [x, groundY(x, z) + 0.06, z]);
  const node = (x: number, z: number): Vec3 => [x, groundY(x, z), z];
  const westEnd = ROAD_WEST[0] as Vec2;
  const eastEnd = ROAD_EAST[ROAD_EAST.length - 1] as Vec2;
  const towerEnd = TRACK_TOWER[TRACK_TOWER.length - 1] as Vec2;

  // ---------- éclairage : heure dorée ----------
  const sunAzimuth = 284;
  const sunElevation = 12;
  const lampSocket = getAsset("prop.lamp.post_a").sockets[0] as Socket;
  const localLights: LocalLight[] = placed
    .filter((p) => p.assetId === "prop.lamp.post_a")
    .map((p) => ({
      type: "point" as const,
      position: [p.x, groundY(p.x, p.z) + lampSocket.position[1], p.z] as Vec3,
      direction: null,
      color: [1, 0.62, 0.28] as Color,
      lumens: 900,
      rangeM: 14,
      spotAngleDeg: null,
      castShadows: false,
    }));
  const lighting: LightingRig = {
    time: { timeOfDay: 18.6, dayOfYear: 196, latitudeDeg: 47, weather: "clear" },
    sun: {
      direction: sunDirection(sunAzimuth, sunElevation),
      azimuthDeg: sunAzimuth,
      elevationDeg: sunElevation,
      illuminanceLux: 24000,
      colorTemperatureK: 3600,
      color: [1, 0.68, 0.4],
      angularDiameterDeg: 0.53,
      castShadows: true,
    },
    sky: {
      model: "physical",
      turbidity: 3.2,
      groundAlbedo: [0.14, 0.17, 0.08],
      zenithColor: [0.12, 0.25, 0.52],
      horizonColor: [0.95, 0.62, 0.36],
      illuminanceLux: 6500,
    },
    fog: { enabled: true, color: [0.86, 0.66, 0.48], density: 0.0009, heightFalloff: 0.012 },
    exposure: { ev100: 12.8 },
    postprocess: { tonemapper: "aces", bloomIntensity: 0.25 },
    shadows: { maxDistanceM: 350, cascades: 4 },
    localLights,
  };

  // ---------- assemblage ----------
  const lakePolygon: Vec2[] = Array.from({ length: 32 }, (_, i) => {
    const a = (i / 32) * Math.PI * 2;
    return [LAKE[0] + Math.cos(a) * LAKE_SHORE_RADIUS, LAKE[1] - Math.sin(a) * LAKE_SHORE_RADIUS] as Vec2;
  });
  const usedAssets = new Set(placed.map((p) => p.assetId));
  const paletteAssets: Record<string, AssetManifest> = {};
  for (const a of MOCK_ASSETS) if (usedAssets.has(a.id)) paletteAssets[a.id] = a;
  const paletteMaterials: Record<string, MaterialDef> = {};
  for (const m of MOCK_MATERIALS) paletteMaterials[m.id] = m;
  const totalInstances = placed.length;
  const spawn: Vec3 = [VILLAGE[0] - 9, groundY(VILLAGE[0] - 9, VILLAGE[1] + 2), VILLAGE[1] + 2];

  return {
    contractsVersion: CONTRACTS_VERSION,
    id: "val-de-brume-world",
    title: options.title ?? MOCK_BLUEPRINT.title,
    blueprintId: MOCK_BLUEPRINT.id,
    blueprintHash: "9b2d6c1e4f7a80359b2d6c1e4f7a80359b2d6c1e4f7a80359b2d6c1e4f7a8035",
    seed,
    catalogVersion: MOCK_CATALOG.version,
    solver: { name: "mock-solver", version: "0.0.0" },
    generatedAt: "2026-11-16T09:00:00.000Z",
    bounds: { sizeM: SIZE, chunkSizeM: CHUNK, minY: minH, maxY: maxH + 16 },
    terrain: {
      sizeM: SIZE,
      resolution,
      heights,
      minHeightM: minH,
      maxHeightM: maxH,
      seaLevelM: null,
      layers,
      splatResolution,
      splat,
      biomeIds: ["temperate_forest", "alpine_meadow"],
      biomeMap,
    },
    water: {
      seaLevelM: null,
      rivers: [],
      lakes: [{ id: "mirror-lake", surfaceLevelM: LAKE_SURFACE_LEVEL, polygon: lakePolygon }],
    },
    roads: {
      nodes: [
        { id: "edge-west", kind: "map_edge", position: node(westEnd[0], westEnd[1]) },
        { id: "oakvale", kind: "settlement", position: node(VILLAGE[0], VILLAGE[1]) },
        { id: "edge-east", kind: "map_edge", position: node(eastEnd[0], eastEnd[1]) },
        { id: "old-watchtower", kind: "poi", position: node(towerEnd[0], towerEnd[1]) },
      ],
      segments: [
        { id: "road-west", from: "edge-west", to: "oakvale", roadClass: "road", widthM: ROAD_WIDTH, points: lift(ROAD_WEST), materialId: "ground.dirt.packed", isBridge: false },
        { id: "road-east", from: "oakvale", to: "edge-east", roadClass: "road", widthM: ROAD_WIDTH, points: lift(ROAD_EAST), materialId: "ground.dirt.packed", isBridge: false },
        { id: "track-tower", from: "oakvale", to: "old-watchtower", roadClass: "track", widthM: TRACK_WIDTH, points: lift(TRACK_TOWER), materialId: "ground.dirt.packed", isBridge: false },
      ],
    },
    settlements: [
      {
        id: "oakvale",
        title: "Chênaie-le-Val",
        kind: "village",
        styleKitId: "medieval_timber",
        center: node(VILLAGE[0], VILLAGE[1]),
        radiusM: 165,
        boundary: Array.from({ length: 16 }, (_, i) => {
          const a = (i / 16) * Math.PI * 2;
          return [VILLAGE[0] + Math.cos(a) * 165, VILLAGE[1] - Math.sin(a) * 120] as Vec2;
        }),
        buildingCount: buildings.length,
      },
    ],
    pois: [{ id: "old-watchtower", title: "Vieille tour de guet", assetId: "lmk.watchtower.stone_a", position: node(TOWER[0], TOWER[1]) }],
    instances,
    palette: { baseUrl: "", assets: paletteAssets, materials: paletteMaterials },
    lighting,
    gameplay: {
      spawnPoints: [{ id: "spawn-oakvale", position: spawn, yawDeg: 90 }],
      objectives: [{ id: "reach-tower", title: "Atteindre la vieille tour de guet", position: node(TOWER[0], TOWER[1]) }],
    },
    report: {
      totalInstances,
      totalBatches: instances.length,
      estimatedTriangles: totalInstances * 2400 + (resolution - 1) * (resolution - 1) * 2,
      durationMs: 1840,
      stageTimingsMs: { terrain: 310, hydrology: 120, biomes: 95, sites: 60, roads: 410, urban: 280, scatter: 430, lighting: 15, validate: 120 },
      invariants: [
        { id: "no_overlap", passed: true, detail: `${totalInstances} emprises testées, 0 intersection` },
        { id: "instances_on_ground", passed: true, detail: null },
        { id: "roads_connected", passed: true, detail: "1 composante connexe, 2 sorties de carte" },
        { id: "road_grade", passed: true, detail: "pente max 9,4 % (limite 12 %)" },
        { id: "spawn_reachable", passed: true, detail: null },
      ],
      warnings: [{ stage: "urban", code: "prefab-fallback", message: "Kit « medieval_timber » sans modules : bâtiments monoblocs utilisés." }],
    },
  };
}

/** La fausse sortie du WorldSolver, prête à afficher. */
export const MOCK_WORLD_SOLUTION: WorldSolution = createMockWorldSolution();

// =====================================================================================
// MICRO-TÂCHES, SOUMISSIONS, PROFILS SIMULÉS
// =====================================================================================

/** UUID déterministe lisible : mockUuid(7) -> "00000000-0000-4000-8000-000000000007". */
export function mockUuid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

const T0 = Date.parse("2026-11-16T07:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60000).toISOString();
const SHA = (c: string) => c.repeat(64).slice(0, 64);

export const MOCK_PROFILES: ProfileRow[] = [
  { id: mockUuid(101), handle: "mira-voxel", avatar_url: null, trust_level: 3, reputation: 1840, accepted_count: 212, rejected_count: 9, review_count: 388, created_at: at(-200000) },
  { id: mockUuid(102), handle: "quentin_b", avatar_url: null, trust_level: 2, reputation: 905, accepted_count: 97, rejected_count: 11, review_count: 143, created_at: at(-150000) },
  { id: mockUuid(103), handle: "nodegraph", avatar_url: null, trust_level: 2, reputation: 640, accepted_count: 71, rejected_count: 6, review_count: 80, created_at: at(-120000) },
  { id: mockUuid(104), handle: "saoirse", avatar_url: null, trust_level: 1, reputation: 188, accepted_count: 19, rejected_count: 4, review_count: 31, created_at: at(-40000) },
  { id: mockUuid(105), handle: "petit-lod", avatar_url: null, trust_level: 0, reputation: 12, accepted_count: 1, rejected_count: 1, review_count: 2, created_at: at(-3000) },
];

export const MOCK_LEADERBOARD: LeaderboardRow[] = MOCK_PROFILES.map((p, i) => ({
  contributor_id: p.id,
  handle: p.handle,
  avatar_url: p.avatar_url,
  trust_level: p.trust_level,
  reputation: p.reputation,
  accepted_count: p.accepted_count,
  review_count: p.review_count,
  points_30d: [620, 410, 365, 120, 12][i] as number,
  rank: i + 1,
}));

const taskType = (t: Partial<TaskTypeRow> & Pick<TaskTypeRow, "id" | "title" | "description" | "kind" | "capabilities">): TaskTypeRow => ({
  produces_kind: null,
  review_type_id: null,
  verify_type_id: null,
  review_quorum: 0,
  min_trust_level: 0,
  lease_seconds: 900,
  max_attempts: 3,
  reward_points: 5,
  enabled: true,
  instructions: "",
  ...t,
});

export const MOCK_TASK_TYPES: TaskTypeRow[] = [
  taskType({ id: "asset.create", title: "Créer un asset 3D", description: "Écrire une recette paramétrique, la faire construire par Blender en local, soumettre le manifeste.", kind: "generate", capabilities: ["llm", "blender"], produces_kind: "asset", review_type_id: "asset.review.visual", verify_type_id: "asset.verify.replay", review_quorum: 2, lease_seconds: 1800, reward_points: 20 }),
  taskType({ id: "material.define", title: "Référencer un matériau PBR", description: "Associer un jeu de textures CC0 à une classe PBR.", kind: "generate", capabilities: ["llm"], produces_kind: "material", review_type_id: "logic.review", review_quorum: 1, reward_points: 6 }),
  taskType({ id: "biome.author", title: "Écrire une règle de biome", description: "Décrire la niche climatique, les couches de sol et de végétation d'un biome.", kind: "generate", capabilities: ["llm"], produces_kind: "biome_rule", review_type_id: "logic.review", review_quorum: 2, reward_points: 15 }),
  taskType({ id: "stylekit.author", title: "Écrire un kit architectural", description: "Définir la grammaire de bâtiment d'un style.", kind: "generate", capabilities: ["llm"], produces_kind: "style_kit", review_type_id: "logic.review", review_quorum: 2, reward_points: 15 }),
  taskType({ id: "lighting.author", title: "Écrire un preset d'éclairage", description: "Paramétrer une ambiance lumineuse physiquement plausible.", kind: "generate", capabilities: ["llm"], produces_kind: "lighting_preset", review_type_id: "logic.review", review_quorum: 1, reward_points: 6 }),
  taskType({ id: "generator.author", title: "Écrire un générateur Blender", description: "Nouveau générateur paramétrique Python (contributeurs de confiance).", kind: "generate", capabilities: ["llm", "blender"], produces_kind: "generator", review_type_id: "logic.review", review_quorum: 3, min_trust_level: 2, lease_seconds: 3600, reward_points: 60 }),
  taskType({ id: "asset.review.visual", title: "Revue visuelle d'asset", description: "Juger les vignettes d'un asset par rapport à son brief (IA de vision).", kind: "review", capabilities: ["vision"], lease_seconds: 600, reward_points: 4 }),
  taskType({ id: "asset.verify.replay", title: "Rejeu déterministe", description: "Reconstruire l'asset depuis sa recette et comparer l'empreinte des métriques. Aucun crédit IA requis.", kind: "review", capabilities: ["blender"], lease_seconds: 900, reward_points: 4 }),
  taskType({ id: "logic.review", title: "Revue logique", description: "Vérifier la plausibilité d'une règle, d'un kit ou d'une liste de propositions.", kind: "review", capabilities: ["llm"], lease_seconds: 600, reward_points: 3 }),
  taskType({ id: "meta.gap_analysis", title: "Analyse des manques", description: "Lire la couverture du catalogue et proposer de nouvelles tâches utiles.", kind: "meta", capabilities: ["llm"], review_type_id: "logic.review", review_quorum: 1, min_trust_level: 1, reward_points: 10 }),
  taskType({ id: "meta.taxonomy_expand", title: "Étendre la taxonomie", description: "Proposer de nouveaux biomes, styles ou catégories.", kind: "meta", capabilities: ["llm"], review_type_id: "logic.review", review_quorum: 3, min_trust_level: 2, reward_points: 12 }),
];

const oakBrief = {
  title: "Hêtre commun adulte",
  description: "Hêtre de futaie, tronc lisse et droit, houppier ovale dense. Doit se lire clairement à 100 m.",
  category: "vegetation_tree" as const,
  tags: ["tree", "broadleaf", "beech"],
  biomes: ["temperate_forest"],
  styleIds: [],
  targetDimensionsM: [8, 18, 8] as Vec3,
  triangleBudget: 9000,
  requiredSockets: [],
  materialClasses: ["bark.rough", "foliage.broadleaf"],
};

const task = (n: number, t: Partial<TaskRow> & Pick<TaskRow, "type_id" | "title" | "payload" | "status">): TaskRow => ({
  id: mockUuid(n),
  priority: 100,
  dedupe_key: null,
  parent_task_id: null,
  origin: "seed",
  depth: 0,
  required_capabilities: (MOCK_TASK_TYPES.find((x) => x.id === t.type_id) as TaskTypeRow).capabilities,
  attempts: 0,
  max_attempts: 3,
  lease_owner: null,
  lease_expires_at: null,
  target_submission_id: null,
  created_by: null,
  created_at: at(n),
  updated_at: at(n + 3),
  completed_at: null,
  ...t,
});

export const MOCK_TASKS: TaskRow[] = [
  task(1, { type_id: "asset.create", title: "Hêtre commun adulte", status: "queued", priority: 140, dedupe_key: "asset:vegetation_tree:beech-adult", payload: { brief: oakBrief, generatorIds: ["veg.tree_broadleaf"], referenceAssetIds: ["veg.tree.oak_a"] } }),
  task(2, {
    type_id: "asset.create",
    title: "Banc de village en bois",
    status: "leased",
    attempts: 1,
    lease_owner: mockUuid(104),
    lease_expires_at: at(45),
    payload: {
      brief: { title: "Banc de village en bois", description: "Banc rustique à deux places, assise en planches épaisses.", category: "prop", tags: ["bench", "seat", "medieval"], biomes: [], styleIds: ["medieval_timber"], targetDimensionsM: [1.8, 0.9, 0.6], triangleBudget: 1500, requiredSockets: [{ type: "spawn.npc", count: 2 }], materialClasses: ["wood.planks"] },
      generatorIds: ["core.shape_program"],
      referenceAssetIds: [],
    },
  }),
  task(3, {
    type_id: "asset.create",
    title: "Module de mur à colombages 3 m",
    status: "submitted",
    attempts: 1,
    priority: 160,
    payload: {
      brief: { title: "Module de mur à colombages 3 m", description: "Pan de mur plein de 3 m × 2,8 m, connectable des deux côtés.", category: "building_module", tags: ["wall", "module", "medieval"], biomes: [], styleIds: ["medieval_timber"], targetDimensionsM: [3, 2.8, 0.3], triangleBudget: 1200, requiredSockets: [{ type: "wall.edge.3m", count: 2 }], materialClasses: ["plaster.lime", "wood.planks"] },
      generatorIds: ["core.shape_program"],
      referenceAssetIds: [],
    },
  }),
  task(4, {
    type_id: "asset.review.visual",
    title: "Revue : Module de mur à colombages 3 m",
    status: "queued",
    origin: "review",
    priority: 300,
    target_submission_id: mockUuid(201),
    payload: {
      submissionId: mockUuid(201),
      brief: { title: "Module de mur à colombages 3 m", description: "Pan de mur plein de 3 m × 2,8 m, connectable des deux côtés.", category: "building_module", tags: ["wall", "module", "medieval"], biomes: [], styleIds: ["medieval_timber"], targetDimensionsM: [3, 2.8, 0.3], triangleBudget: 1200, requiredSockets: [{ type: "wall.edge.3m", count: 2 }], materialClasses: ["plaster.lime", "wood.planks"] },
      thumbnailPaths: [`${mockUuid(103)}/${mockUuid(201)}/front.png`, `${mockUuid(103)}/${mockUuid(201)}/three_quarter.png`],
      rubric: ["Fidélité au brief", "Lisibilité de la silhouette", "Propreté du maillage visible", "Échelle crédible"],
    },
  }),
  task(5, {
    type_id: "asset.verify.replay",
    title: "Rejeu : Module de mur à colombages 3 m",
    status: "queued",
    origin: "review",
    priority: 300,
    target_submission_id: mockUuid(201),
    payload: { submissionId: mockUuid(201), recipe: { recipeVersion: 1, generatorId: "core.shape_program", generatorVersion: 1, seed: 4242, params: { ops: [] } }, expectedMetricsHash: SHA("3c") },
  }),
  task(6, { type_id: "material.define", title: "Matériau : ardoise de toiture", status: "queued", payload: { pbrClass: "roof.slate", description: "Ardoises naturelles gris-bleu, pose droite.", providers: ["ambientcg", "polyhaven"] } }),
  task(7, { type_id: "biome.author", title: "Biome : lande atlantique", status: "queued", origin: "meta", depth: 1, parent_task_id: mockUuid(9), payload: { biomeId: "atlantic_heath", description: "Lande à bruyères et ajoncs sur sol acide, battue par le vent.", availableAssetTags: ["bush", "rock", "tree"], availableMaterialIds: ["ground.grass.meadow", "ground.rock.granite", "ground.dirt.packed"] } }),
  task(8, { type_id: "lighting.author", title: "Éclairage : orage imminent", status: "accepted", attempts: 1, completed_at: at(180), payload: { presetId: "storm_incoming", description: "Ciel plombé, lumière verdâtre, trouées de soleil rasant." } }),
  task(9, {
    type_id: "meta.gap_analysis",
    title: "Analyse des manques du catalogue",
    status: "accepted",
    origin: "system",
    attempts: 1,
    completed_at: at(120),
    payload: { coverage: [], taxonomy: { biome: ["temperate_forest", "alpine_meadow", "atlantic_heath"], style: ["medieval_timber"] }, allowedTypeIds: ["asset.create", "material.define", "biome.author"], maxProposals: 20 },
  }),
  task(10, { type_id: "stylekit.author", title: "Kit : cabanes de pêcheurs nordiques", status: "rejected", attempts: 3, completed_at: at(400), payload: { styleId: "nordic_fishing", description: "Cabanes en bois peint sur pilotis.", availableAssetIds: [] } }),
  task(11, {
    type_id: "asset.create",
    title: "Meule de foin",
    status: "dead",
    attempts: 3,
    completed_at: at(500),
    payload: {
      brief: { title: "Meule de foin", description: "Meule conique traditionnelle.", category: "prop", tags: ["haystack", "farm"], biomes: [], styleIds: [], targetDimensionsM: [3, 3.2, 3], triangleBudget: 2500, requiredSockets: [], materialClasses: ["roof.thatch"] },
      generatorIds: ["core.shape_program"],
      referenceAssetIds: [],
    },
  }),
  task(12, { type_id: "logic.review", title: "Revue : Éclairage orage imminent", status: "accepted", origin: "review", attempts: 1, completed_at: at(175), target_submission_id: mockUuid(202), payload: { submissionId: mockUuid(202), kind: "lighting_preset", item: { id: "storm_incoming" }, rubric: ["Plausibilité physique", "Cohérence avec la description"] } }),
];

export const MOCK_SUBMISSIONS: SubmissionRow[] = [
  {
    id: mockUuid(201),
    task_id: mockUuid(3),
    contributor_id: mockUuid(103),
    status: "in_review",
    result: { item: { id: "bld.module.wall_timber_3m", title: "Module de mur à colombages 3 m" } },
    artifacts: [
      { role: "glb", path: `${mockUuid(103)}/${mockUuid(201)}/lod0.glb`, sha256: SHA("a1"), bytes: 184320 },
      { role: "thumbnail", path: `${mockUuid(103)}/${mockUuid(201)}/front.png`, sha256: SHA("b2"), bytes: 48211 },
    ],
    client_report: { passed: true, triangles: 1104, metricsHash: SHA("3c") },
    model_info: { provider: "anthropic", model: "claude-sonnet-5-5", inputTokens: 5210, outputTokens: 1830 },
    accept_votes: 1,
    reject_votes: 0,
    quorum: 2,
    created_at: at(30),
    decided_at: null,
  },
  {
    id: mockUuid(202),
    task_id: mockUuid(8),
    contributor_id: mockUuid(102),
    status: "accepted",
    result: { item: { id: "storm_incoming", title: "Orage imminent" } },
    artifacts: [],
    client_report: null,
    model_info: { provider: "google", model: "gemini-argon", inputTokens: 1900, outputTokens: 420 },
    accept_votes: 1,
    reject_votes: 0,
    quorum: 1,
    created_at: at(150),
    decided_at: at(180),
  },
  {
    id: mockUuid(203),
    task_id: mockUuid(10),
    contributor_id: mockUuid(105),
    status: "rejected",
    result: { item: { id: "nordic_fishing", title: "Cabanes de pêcheurs nordiques" } },
    artifacts: [],
    client_report: null,
    model_info: null,
    accept_votes: 0,
    reject_votes: 2,
    quorum: 2,
    created_at: at(360),
    decided_at: at(400),
  },
];

export const MOCK_REVIEWS: ReviewRow[] = [
  { id: mockUuid(301), submission_id: mockUuid(202), task_id: mockUuid(12), reviewer_id: mockUuid(101), verdict: "accept", scores: { plausibility: 4.5, coherence: 5 }, notes: "Valeurs cohérentes avec un ciel d'orage ; turbidité élevée justifiée.", created_at: at(175) },
  { id: mockUuid(302), submission_id: mockUuid(203), task_id: mockUuid(13), reviewer_id: mockUuid(102), verdict: "reject", scores: { plausibility: 2, coherence: 1.5 }, notes: "Référence des modules absents du catalogue ; grille incohérente (2,7 m).", created_at: at(390) },
];

export const MOCK_CATALOG_ITEMS: CatalogItemRow[] = [
  ...MOCK_ASSETS.map(
    (a, i): CatalogItemRow => ({
      id: mockUuid(400 + i),
      kind: "asset",
      slug: a.id,
      version: a.version,
      status: i === MOCK_ASSETS.length - 1 ? "candidate" : "published",
      title: a.title,
      category: a.category,
      tags: a.tags,
      biomes: a.biomes,
      data: a as unknown as Record<string, unknown>,
      content_hash: null,
      source_submission_id: null,
      author_id: (MOCK_PROFILES[i % MOCK_PROFILES.length] as ProfileRow).id,
      quality_score: 3.6 + ((i * 7) % 13) / 10,
      usage_count: 40 + ((i * 37) % 900),
      created_at: at(-9000 + i * 300),
      published_at: i === MOCK_ASSETS.length - 1 ? null : at(-8000 + i * 300),
    }),
  ),
  ...MOCK_MATERIALS.map(
    (m, i): CatalogItemRow => ({
      id: mockUuid(450 + i),
      kind: "material",
      slug: m.id,
      version: 1,
      status: "published",
      title: m.title,
      category: m.pbrClass,
      tags: [],
      biomes: [],
      data: m as unknown as Record<string, unknown>,
      content_hash: null,
      source_submission_id: null,
      author_id: (MOCK_PROFILES[i % MOCK_PROFILES.length] as ProfileRow).id,
      quality_score: 4,
      usage_count: 120 + i * 11,
      created_at: at(-9500 + i * 100),
      published_at: at(-9400 + i * 100),
    }),
  ),
];

export const MOCK_CATALOG_COVERAGE: CatalogCoverageRow[] = [
  { kind: "asset", category: "building", biome: null, published: 3, candidates: 0 },
  { kind: "asset", category: "building_module", biome: null, published: 0, candidates: 1 },
  { kind: "asset", category: "landmark", biome: null, published: 1, candidates: 0 },
  { kind: "asset", category: "vegetation_tree", biome: "temperate_forest", published: 2, candidates: 0 },
  { kind: "asset", category: "vegetation_tree", biome: "alpine_meadow", published: 1, candidates: 0 },
  { kind: "asset", category: "vegetation_bush", biome: "temperate_forest", published: 1, candidates: 0 },
  { kind: "asset", category: "rock", biome: null, published: 2, candidates: 0 },
  { kind: "asset", category: "prop", biome: null, published: 3, candidates: 1 },
  { kind: "asset", category: "light_fixture", biome: null, published: 1, candidates: 0 },
  { kind: "material", category: null, biome: null, published: 12, candidates: 0 },
  { kind: "biome_rule", category: null, biome: null, published: 2, candidates: 0 },
  { kind: "style_kit", category: null, biome: null, published: 1, candidates: 0 },
  { kind: "lighting_preset", category: null, biome: null, published: 5, candidates: 1 },
  { kind: "generator", category: null, biome: null, published: 2, candidates: 0 },
];

export const MOCK_QUEUE_STATS: QueueStatsRow = {
  queued: 148,
  leased: 12,
  in_review: 31,
  accepted_24h: 87,
  active_contributors_24h: 23,
  catalog_published: 26,
};

export const MOCK_MAPS: MapRow[] = [
  {
    id: mockUuid(501),
    owner_id: mockUuid(102),
    title: MOCK_BLUEPRINT.title,
    description: "Village médiéval dans une vallée boisée, heure dorée.",
    blueprint: MOCK_BLUEPRINT as unknown as Record<string, unknown>,
    seed: MOCK_BLUEPRINT.seed,
    catalog_version: MOCK_CATALOG.version,
    thumbnail_url: null,
    is_public: true,
    likes: 42,
    created_at: at(-600),
    updated_at: at(-590),
  },
];

// =====================================================================================
// MOTEURS SIMULÉS (mêmes interfaces que les vrais)
// =====================================================================================

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const id = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(id);
      reject(new DOMException("Aborted", "AbortError"));
    });
  });

/** Faux solveur : simule la progression par étapes puis renvoie le monde simulé (graine du blueprint). */
export function createMockSolver(stageDelayMs = 180): WorldSolverEngine {
  return {
    name: "mock-solver",
    version: "0.0.0",
    async solve(blueprint, _catalog, options) {
      for (let i = 0; i < SOLVER_STAGES.length; i++) {
        const stage = SOLVER_STAGES[i] as (typeof SOLVER_STAGES)[number];
        options?.onProgress?.({ stage, stageIndex: i, stageCount: SOLVER_STAGES.length, fraction: i / SOLVER_STAGES.length, message: `Étape ${stage}…` });
        if (stageDelayMs > 0) await wait(stageDelayMs, options?.signal);
      }
      options?.onProgress?.({ stage: "validate", stageIndex: SOLVER_STAGES.length - 1, stageCount: SOLVER_STAGES.length, fraction: 1, message: "Terminé" });
      return createMockWorldSolution({ seed: blueprint.seed, title: blueprint.title, terrainResolution: options?.terrainResolution });
    },
  };
}

/** Réponse qu'un LLM pourrait renvoyer pour `request` : le blueprint simulé, adapté au prompt. */
export function mockLlmBlueprintResponse(request: BlueprintRequest): string {
  return JSON.stringify({ ...MOCK_BLUEPRINT, prompt: request.prompt, seed: request.seed >>> 0, world: { ...MOCK_BLUEPRINT.world, sizeM: request.sizeM } }, null, 2);
}

export function createMockAuthoringKit(): BlueprintAuthoringKit {
  return {
    buildPrompt(request, catalog) {
      return {
        system:
          "Tu es un level designer. Tu réponds UNIQUEMENT par un objet JSON MapBlueprint valide. Tu n'écris jamais de coordonnées : seulement des archétypes, des ancres cardinales, des relations et des identifiants du catalogue.",
        user: [
          `Demande : ${request.prompt}`,
          `Taille : ${request.sizeM} m — graine : ${request.seed}`,
          `Biomes disponibles : ${catalog.biomes.map((b) => b.id).join(", ")}`,
          `Kits architecturaux : ${catalog.styleKits.map((k) => k.id).join(", ")}`,
          `Presets d'éclairage : ${catalog.lightingPresets.map((l) => l.id).join(", ")}`,
        ].join("\n"),
        responseJsonSchema: { type: "object", description: "MapBlueprint (schéma complet fourni par le vrai kit)" },
      };
    },
    parseResponse(text, _request, catalog) {
      let raw: unknown;
      try {
        const start = text.indexOf("{");
        const end = text.lastIndexOf("}");
        raw = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
      } catch {
        return { ok: false, blueprint: null, issues: [{ path: "", code: "invalid_json", message: "La réponse n'est pas du JSON valide." }] };
      }
      const parsed = MapBlueprintSchema.safeParse(raw);
      if (!parsed.success) {
        return { ok: false, blueprint: null, issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), code: String(i.code), message: i.message })) };
      }
      const issues = validateBlueprintReferences(parsed.data, catalog);
      return issues.length > 0 ? { ok: false, blueprint: null, issues } : { ok: true, blueprint: parsed.data, issues: [] };
    },
  };
}

/** Faux exporteur : produit un paquet factice (un résumé JSON + un LISEZMOI), pas un vrai World Package. */
export function createMockExporter(target: ExportTarget): WorldExporter {
  return {
    target,
    async export(solution) {
      const enc = new TextEncoder();
      const summary = { mock: true, target, world: solution.title, instances: solution.report.totalInstances, batches: solution.instances.length };
      return [
        { path: "world.mock.json", data: enc.encode(JSON.stringify(summary, null, 2)) },
        { path: "LISEZMOI.txt", data: enc.encode(`Export simulé pour ${target}. Le vrai exporteur est livré par @terraloom/exporters.\n`) },
      ];
    },
  };
}

/** Le lot complet de moteurs simulés. apps/web l'utilise tant que les vrais ne sont pas branchés. */
export function createMockEngine(): EngineBundle {
  return {
    solver: createMockSolver(),
    authoring: createMockAuthoringKit(),
    exporters: {
      godot: createMockExporter("godot"),
      unity: createMockExporter("unity"),
      unreal: createMockExporter("unreal"),
      generic: createMockExporter("generic"),
    },
    loadCatalog: async () => MOCK_CATALOG,
  };
}
