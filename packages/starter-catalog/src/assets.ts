/**
 * Assets de départ. La plupart n'ont aucun fichier GLB (`lods: []`) : le viewer et les importeurs les
 * dessinent avec leurs formes proxy. Ceux que le pipeline du blender-sdk a construits (`STARTER_BUILT_ASSETS`,
 * fichiers livrés dans `files/`) prennent ses LOD, son imposteur, ses bornes et sa recette. Un asset publié
 * par la communauté qui porte les mêmes tags les remplace (voir `mergeWithStarter`).
 */
import type { AssetCategory, AssetManifest, Color, Footprint, MaterialSlot, ProxyShape, Socket, Vec3 } from "@terraloom/contracts";
import { STARTER_BUILT_ASSETS } from "./files";
import { isFoliageClass } from "./rules";

const C = {
  plaster: [0.76, 0.71, 0.6],
  timber: [0.3, 0.19, 0.11],
  planks: [0.36, 0.24, 0.14],
  thatch: [0.52, 0.41, 0.2],
  stone: [0.44, 0.42, 0.39],
  stoneDark: [0.33, 0.32, 0.31],
  bark: [0.18, 0.13, 0.09],
  birch: [0.62, 0.6, 0.55],
  oakLeaf: [0.1, 0.24, 0.05],
  birchLeaf: [0.2, 0.34, 0.08],
  pine: [0.04, 0.13, 0.06],
  spruce: [0.03, 0.11, 0.07],
  olive: [0.24, 0.29, 0.16],
  cypress: [0.06, 0.16, 0.07],
  bush: [0.13, 0.27, 0.08],
  scrub: [0.29, 0.31, 0.15],
  dryGrass: [0.47, 0.41, 0.19],
  grass: [0.19, 0.34, 0.08],
  cactus: [0.14, 0.28, 0.13],
  sandstone: [0.6, 0.45, 0.29],
  iron: [0.09, 0.09, 0.1],
  glow: [1, 0.72, 0.36],
} satisfies Record<string, Color>;

const box = (size: Vec3, offset: Vec3, color: Color): ProxyShape => ({ primitive: "box", size, offset, color });
const cyl = (size: Vec3, offset: Vec3, color: Color): ProxyShape => ({ primitive: "cylinder", size, offset, color });
const cone = (size: Vec3, offset: Vec3, color: Color): ProxyShape => ({ primitive: "cone", size, offset, color });
const ball = (size: Vec3, offset: Vec3, color: Color): ProxyShape => ({ primitive: "sphere", size, offset, color });
const roof = (size: Vec3, offset: Vec3, color: Color): ProxyShape => ({ primitive: "prism", size, offset, color });

const slot = (name: string, pbrClass: string, defaultMaterialId: string, tintable = false): MaterialSlot => ({
  slot: name,
  pbrClass,
  uvMode: isFoliageClass(pbrClass) ? "atlas" : "metric",
  defaultMaterialId,
  tintable,
});
const circle = (radiusM: number): Footprint => ({ shape: "circle", radiusM });
const rect = (x: number, z: number): Footprint => ({ shape: "rect", halfExtentsM: [x, z] });

/** Porte en façade (−Z) : normale sortante vers −Z, haut +Y. */
const doorAt = (z: number): Socket => ({ id: "door-front", type: "door.entry", role: "neutral", position: [0, 0, z], rotation: [0, 1, 0, 0], payload: null });

interface Spec {
  id: string;
  title: string;
  description: string;
  category: AssetCategory;
  tags: string[];
  biomes?: string[];
  styleIds?: string[];
  /** Formes de repli ; absentes pour un scan construit : un ellipsoïde de ses bornes (`proxyColor`). */
  proxy?: ProxyShape[];
  proxyColor?: Color;
  /** Emprise ; absente pour un scan construit : tirée de ses bornes (`footprintOf`). */
  footprint?: Footprint;
  slots: MaterialSlot[];
  sockets?: Socket[];
  collision: AssetManifest["collision"]["type"];
  maxSlopeDeg: number;
  alignToSlope?: number;
  sinkDepthM?: number;
  scaleRange?: [number, number];
  randomYaw?: boolean;
  flattenTerrain?: boolean;
  castShadows?: boolean;
}

/** Arrondi au 0,1 mm : des bornes lisibles et stables. */
const mm = (v: number): number => Math.round(v * 1e4) / 1e4 + 0;

/** Boîte englobante EXACTE des formes ; la base est ramenée à Y = 0 (contrat : `bounds.min[1]` vaut 0). */
function boundsOf(proxy: readonly ProxyShape[]): AssetManifest["bounds"] {
  const min: Vec3 = [Infinity, 0, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const { size, offset } of proxy) {
    for (const axis of [0, 1, 2] as const) {
      if (axis !== 1) min[axis] = Math.min(min[axis], mm(offset[axis] - size[axis] / 2));
      max[axis] = Math.max(max[axis], mm(offset[axis] + size[axis] / 2));
    }
  }
  return { min, max };
}

/** Copie profonde d'une donnée JSON (les entrées générées restent intactes). */
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/**
 * Emprise tirée des bornes d'un scan [lot S1] : rectangle à 90 % des demi-étendues pour un objet allongé (au moins
 * deux fois plus long que large), sinon disque de 45 % de la plus grande étendue.
 */
export function footprintOf(bounds: AssetManifest["bounds"]): Footprint {
  const hx = (bounds.max[0] - bounds.min[0]) / 2;
  const hz = (bounds.max[2] - bounds.min[2]) / 2;
  if (Math.max(hx, hz) >= 2 * Math.min(hx, hz)) return rect(mm(0.9 * hx), mm(0.9 * hz));
  return circle(mm(0.9 * Math.max(hx, hz)));
}

/** Ellipsoïde de repli inscrit dans des bornes. */
const proxyOf = (bounds: AssetManifest["bounds"], color: Color): ProxyShape[] => {
  const size: Vec3 = [mm(bounds.max[0] - bounds.min[0]), mm(bounds.max[1] - bounds.min[1]), mm(bounds.max[2] - bounds.min[2])];
  const offset: Vec3 = [mm((bounds.max[0] + bounds.min[0]) / 2), mm((bounds.max[1] + bounds.min[1]) / 2), mm((bounds.max[2] + bounds.min[2]) / 2)];
  return [ball(size, offset, color)];
};

function asset(s: Spec): AssetManifest {
  const built = Object.hasOwn(STARTER_BUILT_ASSETS, s.id) ? STARTER_BUILT_ASSETS[s.id] : undefined;
  // un scan pas encore construit garde une forme d'un mètre (le catalogue reste valide)
  const unit: AssetManifest["bounds"] = { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] };
  const proxy = s.proxy ?? proxyOf(built?.bounds ?? unit, s.proxyColor ?? C.stone);
  const footprint = s.footprint ?? footprintOf(built?.bounds ?? unit);
  return {
    id: s.id,
    version: 1,
    title: s.title,
    description: s.description,
    category: s.category,
    tags: s.tags,
    biomes: s.biomes ?? [],
    styleIds: s.styleIds ?? [],
    bounds: built ? copy(built.bounds) : boundsOf(proxy),
    lods: built ? copy(built.lods) : [],
    imposter: built ? copy(built.imposter) : null,
    collision: { type: s.collision, uri: null },
    sockets: s.sockets ?? [],
    materialSlots: s.slots,
    placement: {
      footprint,
      alignToSlope: s.alignToSlope ?? 0,
      maxSlopeDeg: s.maxSlopeDeg,
      sinkDepthM: s.sinkDepthM ?? 0,
      scaleRange: s.scaleRange ?? [1, 1],
      randomYaw: s.randomYaw ?? true,
      yawSnapDeg: null,
      flattenTerrain: s.flattenTerrain ?? false,
    },
    proxy,
    thumbnails: [],
    castShadows: s.castShadows ?? true,
    recipe: built ? copy(built.recipe) : null,
    license: "CC0-1.0",
    author: "terraloom",
  };
}

const houseSlots = [slot("walls", "plaster.lime", "plaster.lime.white"), slot("frame", "wood.planks", "wood.planks.aged"), slot("roof", "roof.thatch", "roof.thatch.straw")];
// Emplacements nommés comme dans les GLB du blender-sdk (nom = classe PBR).
const treeSlots = (leaves: "foliage.broadleaf" | "foliage.conifer", material: string) => [slot("bark.rough", "bark.rough", "bark.oak.rough"), slot(leaves, leaves, material, true)];
const broadleaf = treeSlots("foliage.broadleaf", "foliage.broadleaf.green");
const conifer = treeSlots("foliage.conifer", "foliage.conifer.dark");
const rockSlot = [slot("rock", "ground.rock", "ground.rock.granite")];
// Couvert de sol (lot 3B) : cartes et brindilles générées (`scripts/cover-meshes.ts`), UV en atlas des scans.
const coverSlot = (pbrClass: string, material: string): MaterialSlot[] => [{ slot: pbrClass, pbrClass, uvMode: "atlas", defaultMaterialId: material, tintable: true }];
const coverPlant = { category: "vegetation_ground", collision: "none", castShadows: false, randomYaw: true } as const;
// Scans de modèles (lot 3C, `ingest.py`) : un emplacement nommé comme la classe PBR, UV d'origine (atlas).
const scanSlot = (pbrClass: string, material: string, tintable = false): MaterialSlot[] => [{ slot: pbrClass, pbrClass, uvMode: "atlas", defaultMaterialId: material, tintable }];

const building = { category: "building", styleIds: ["medieval_timber"], randomYaw: false, flattenTerrain: true, collision: "box", maxSlopeDeg: 8 } as const;
const tree = { category: "vegetation_tree", collision: "capsule", sinkDepthM: 0.15, scaleRange: [0.75, 1.3] as [number, number] } as const;
const low = { collision: "none", sinkDepthM: 0.05, alignToSlope: 0.4, scaleRange: [0.7, 1.3] as [number, number] } as const;

export const STARTER_ASSETS: AssetManifest[] = [
  // ---- bâtiments du kit
  asset({
    ...building,
    styleIds: [...building.styleIds],
    id: "starter.bld.cottage",
    title: "Chaumière",
    description: "Petite maison de plain-pied, toit de chaume à deux pans, porte en façade.",
    tags: ["house", "residential", "medieval", "cottage"],
    proxy: [box([6, 2.9, 7], [0, 1.45, 0], C.plaster), roof([6.8, 3.1, 7.6], [0, 4.45, 0], C.thatch), box([1.1, 2.1, 0.16], [0, 1.05, -3.5], C.timber), box([0.9, 2, 0.9], [1.6, 5.3, 1.8], C.stone)],
    footprint: rect(3.4, 3.8),
    slots: houseSlots,
    sockets: [doorAt(-3.5)],
  }),
  asset({
    ...building,
    styleIds: [...building.styleIds],
    id: "starter.bld.house_gable",
    title: "Maison à pignon",
    description: "Maison à étage, colombages et pignon sur rue.",
    tags: ["house", "residential", "medieval"],
    proxy: [box([7, 5.4, 9], [0, 2.7, 0], C.plaster), roof([7.8, 3.8, 9.8], [0, 7.3, 0], C.thatch), box([7.1, 0.28, 9.1], [0, 2.75, 0], C.timber), box([1.2, 2.2, 0.16], [0, 1.1, -4.5], C.timber), box([0.9, 2.4, 0.9], [2, 8.2, 2.6], C.stone)],
    footprint: rect(3.9, 4.9),
    slots: houseSlots,
    sockets: [doorAt(-4.5)],
  }),
  asset({
    ...building,
    styleIds: [...building.styleIds],
    id: "starter.bld.house_wide",
    title: "Maison longue",
    description: "Maison longue à étage, façade large sur la rue.",
    tags: ["house", "residential", "medieval"],
    proxy: [box([10, 5.2, 7], [0, 2.6, 0], C.plaster), roof([10.6, 3.4, 7.8], [0, 6.9, 0], C.thatch), box([10.1, 0.28, 7.1], [0, 2.7, 0], C.timber), box([1.2, 2.2, 0.16], [0, 1.1, -3.5], C.timber)],
    footprint: rect(5.3, 3.9),
    slots: houseSlots,
    sockets: [doorAt(-3.5)],
  }),
  asset({
    ...building,
    styleIds: [...building.styleIds],
    id: "starter.bld.barn",
    title: "Grange",
    description: "Grange agricole en planches à double porte.",
    tags: ["barn", "farm", "medieval"],
    maxSlopeDeg: 6,
    proxy: [box([9, 4.6, 12], [0, 2.3, 0], C.planks), roof([9.8, 4.4, 12.8], [0, 6.8, 0], C.thatch), box([3.2, 3.2, 0.16], [0, 1.6, -6], C.timber)],
    footprint: rect(4.9, 6.4),
    slots: [slot("walls", "wood.planks", "wood.planks.aged"), slot("roof", "roof.thatch", "roof.thatch.straw")],
    sockets: [doorAt(-6)],
  }),

  // ---- points d'intérêt
  asset({
    id: "starter.lmk.watchtower",
    title: "Tour de guet",
    description: "Tour carrée en maçonnerie, hourd de bois et toit conique.",
    category: "landmark",
    tags: ["landmark", "watchtower", "tower", "defensive", "medieval"],
    proxy: [box([4.8, 11, 4.8], [0, 5.5, 0], C.stone), box([5.8, 1.8, 5.8], [0, 11.9, 0], C.timber), cone([6.6, 3.2, 6.6], [0, 14.4, 0], C.thatch)],
    footprint: rect(2.9, 2.9),
    slots: [slot("walls", "stone.masonry", "stone.masonry.rough"), slot("wood", "wood.planks", "wood.planks.aged"), slot("roof", "roof.thatch", "roof.thatch.straw")],
    collision: "box",
    maxSlopeDeg: 12,
    randomYaw: false,
    flattenTerrain: true,
  }),
  asset({
    id: "starter.lmk.standing_stones",
    title: "Pierres levées",
    description: "Cercle de mégalithes dressés.",
    category: "landmark",
    tags: ["landmark", "standing-stones", "ruins", "ancient", "shrine"],
    proxy: [box([1.1, 3.4, 0.7], [3.4, 1.7, 0], C.stone), box([0.7, 3, 1.1], [0, 1.5, 3.4], C.stoneDark), box([1.1, 3.6, 0.7], [-3.4, 1.8, 0], C.stone), box([0.7, 2.6, 1.1], [0, 1.3, -3.4], C.stoneDark), box([1.8, 0.6, 1.2], [0, 0.3, 0], C.stone)],
    footprint: circle(4.4),
    slots: [slot("stone", "stone.masonry", "stone.masonry.rough")],
    collision: "box",
    maxSlopeDeg: 12,
    flattenTerrain: true,
  }),
  asset({
    id: "starter.lmk.ruined_keep",
    title: "Donjon en ruine",
    description: "Pans de murs effondrés d'un ancien donjon.",
    category: "landmark",
    tags: ["landmark", "ruins", "castle", "ancient", "medieval"],
    proxy: [box([9, 6.5, 1.2], [0, 3.25, 4], C.stone), box([1.2, 4.2, 7], [-4, 2.1, 0], C.stone), box([1.2, 2.2, 5], [4, 1.1, 1], C.stoneDark), box([2.4, 1, 2], [1, 0.5, -2.6], C.stoneDark)],
    footprint: rect(4.6, 4.6),
    slots: [slot("walls", "stone.masonry", "stone.masonry.rough")],
    collision: "box",
    maxSlopeDeg: 12,
    flattenTerrain: true,
  }),
  asset({
    id: "starter.lmk.lighthouse",
    title: "Phare",
    description: "Phare côtier en pierre enduite, lanterne allumée.",
    category: "landmark",
    tags: ["landmark", "lighthouse", "tower", "coastal", "harbor"],
    proxy: [cyl([6, 16, 6], [0, 8, 0], C.plaster), cyl([7, 0.6, 7], [0, 16.3, 0], C.iron), cyl([3, 2.4, 3], [0, 17.8, 0], C.glow), cone([3.8, 1.6, 3.8], [0, 19.8, 0], C.iron)],
    footprint: circle(3.5),
    slots: [slot("walls", "plaster.lime", "plaster.lime.white"), slot("metal", "metal.iron", "metal.iron.wrought")],
    sockets: [{ id: "light", type: "light.point", role: "neutral", position: [0, 17.8, 0], rotation: [0, 0, 0, 1], payload: { lumens: 12000, colorTemperatureK: 3000, rangeM: 80 } }],
    collision: "box",
    maxSlopeDeg: 14,
    flattenTerrain: true,
  }),

  // ---- mobilier
  asset({
    id: "starter.prop.lantern",
    title: "Lanterne sur poteau",
    description: "Poteau de bois portant une lanterne de fer forgé.",
    category: "light_fixture",
    tags: ["lamp", "street", "medieval"],
    styleIds: ["medieval_timber"],
    proxy: [cyl([0.16, 3.6, 0.16], [0, 1.8, 0], C.timber), box([0.34, 0.44, 0.34], [0, 3.8, 0], C.glow)],
    footprint: circle(0.25),
    slots: [slot("post", "wood.planks", "wood.planks.aged"), slot("lantern", "metal.iron", "metal.iron.wrought")],
    sockets: [{ id: "light", type: "light.point", role: "neutral", position: [0, 3.8, 0], rotation: [0, 0, 0, 1], payload: { lumens: 900, colorTemperatureK: 2200, rangeM: 14 } }],
    collision: "capsule",
    maxSlopeDeg: 15,
    randomYaw: false,
  }),
  asset({
    id: "starter.prop.well",
    title: "Puits",
    description: "Puits maçonné à petit toit, au centre du village.",
    category: "prop",
    tags: ["well", "village-center", "medieval"],
    styleIds: ["medieval_timber"],
    proxy: [cyl([2.2, 1, 2.2], [0, 0.5, 0], C.stone), box([0.14, 2.4, 0.14], [1, 1.2, 0], C.timber), box([0.14, 2.4, 0.14], [-1, 1.2, 0], C.timber), roof([2.6, 0.9, 2.2], [0, 2.85, 0], C.thatch)],
    footprint: circle(1.4),
    slots: [slot("stone", "stone.masonry", "stone.masonry.rough"), slot("wood", "wood.planks", "wood.planks.aged")],
    collision: "convex",
    maxSlopeDeg: 6,
  }),
  asset({
    id: "starter.prop.crate",
    title: "Caisse",
    description: "Caisse de marchandises.",
    category: "prop",
    tags: ["crate", "clutter"],
    proxy: [box([0.9, 0.8, 0.9], [0, 0.4, 0], C.planks)],
    footprint: circle(0.65),
    slots: [slot("wood", "wood.planks", "wood.planks.aged")],
    collision: "box",
    maxSlopeDeg: 12,
  }),
  asset({
    id: "starter.prop.fence",
    title: "Clôture",
    description: "Tronçon de clôture de 3 m, connectable bout à bout.",
    category: "prop",
    tags: ["fence", "boundary"],
    proxy: [box([3, 0.1, 0.06], [0, 0.95, 0], C.planks), box([3, 0.1, 0.06], [0, 0.5, 0], C.planks), box([0.12, 1.1, 0.12], [-1.44, 0.55, 0], C.timber), box([0.12, 1.1, 0.12], [1.44, 0.55, 0], C.timber)],
    footprint: rect(1.5, 0.08),
    slots: [slot("wood", "wood.planks", "wood.planks.aged")],
    sockets: [
      { id: "end-a", type: "fence.end.3m", role: "neutral", position: [-1.5, 0, 0], rotation: [0, -0.7071068, 0, 0.7071068], payload: null },
      { id: "end-b", type: "fence.end.3m", role: "neutral", position: [1.5, 0, 0], rotation: [0, 0.7071068, 0, 0.7071068], payload: null },
    ],
    collision: "box",
    maxSlopeDeg: 20,
    alignToSlope: 0.5,
    randomYaw: false,
  }),

  // ---- arbres
  asset({ ...tree, id: "starter.tree.oak", title: "Chêne", description: "Chêne adulte à houppier large.", tags: ["tree", "broadleaf", "oak"], biomes: ["temperate_forest", "grassland_steppe"], proxy: [cyl([0.8, 4.8, 0.8], [0, 2.4, 0], C.bark), ball([8.6, 7.2, 8.6], [0, 8, 0], C.oakLeaf)], footprint: circle(1.4), slots: broadleaf, maxSlopeDeg: 32 }),
  asset({ ...tree, id: "starter.tree.birch", title: "Bouleau", description: "Bouleau élancé à écorce claire.", tags: ["tree", "broadleaf", "birch"], biomes: ["temperate_forest", "boreal_taiga", "wetland_marsh"], proxy: [cyl([0.4, 6, 0.4], [0, 3, 0], C.birch), ball([4.2, 7.4, 4.2], [0, 8.2, 0], C.birchLeaf)], footprint: circle(0.9), slots: broadleaf, maxSlopeDeg: 34 }),
  asset({ ...tree, id: "starter.tree.pine", title: "Pin sylvestre", description: "Pin d'altitude à cime étagée.", tags: ["tree", "conifer", "pine"], biomes: ["alpine_meadow", "temperate_forest", "boreal_taiga"], proxy: [cyl([0.55, 5, 0.55], [0, 2.5, 0], C.bark), cone([5, 7, 5], [0, 7.5, 0], C.pine), cone([3.4, 5.4, 3.4], [0, 12.1, 0], C.pine)], footprint: circle(1.1), slots: conifer, maxSlopeDeg: 40 }),
  asset({ ...tree, id: "starter.tree.spruce", title: "Épicéa", description: "Épicéa étroit de forêt boréale.", tags: ["tree", "conifer", "spruce"], biomes: ["boreal_taiga", "alpine_meadow"], proxy: [cyl([0.45, 3, 0.45], [0, 1.5, 0], C.bark), cone([4, 8, 4], [0, 6, 0], C.spruce), cone([2.6, 6.4, 2.6], [0, 11.4, 0], C.spruce)], footprint: circle(1), slots: conifer, maxSlopeDeg: 38 }),
  asset({ ...tree, id: "starter.tree.olive", title: "Olivier", description: "Olivier noueux au feuillage argenté.", tags: ["tree", "broadleaf", "olive", "evergreen"], biomes: ["mediterranean_scrub"], proxy: [cyl([0.6, 1.9, 0.6], [0, 0.95, 0], C.bark), ball([4.6, 3.6, 4.6], [0, 3.4, 0], C.olive)], footprint: circle(1.1), slots: broadleaf, maxSlopeDeg: 30 }),
  asset({ ...tree, id: "starter.tree.cypress", title: "Cyprès", description: "Cyprès en fuseau.", tags: ["tree", "conifer", "cypress", "evergreen"], biomes: ["mediterranean_scrub"], proxy: [cyl([0.35, 1.2, 0.35], [0, 0.6, 0], C.bark), ball([2, 9.6, 2], [0, 5.6, 0], C.cypress)], footprint: circle(0.8), slots: conifer, maxSlopeDeg: 34 }),
  asset({ ...tree, id: "starter.tree.palm", title: "Palmier", description: "Palmier des oasis et des forêts humides.", tags: ["tree", "palm", "tropical", "evergreen"], biomes: ["arid_desert", "tropical_rainforest"], proxy: [cyl([0.45, 8, 0.45], [0, 4, 0], C.bark), ball([5.4, 1.8, 5.4], [0, 8.4, 0], C.oakLeaf)], footprint: circle(0.8), slots: broadleaf, maxSlopeDeg: 25 }),
  asset({ ...tree, id: "starter.tree.kapok", title: "Fromager", description: "Grand arbre de canopée tropicale.", tags: ["tree", "broadleaf", "tropical", "evergreen"], biomes: ["tropical_rainforest"], proxy: [cyl([1.3, 13, 1.3], [0, 6.5, 0], C.bark), ball([11, 6.4, 11], [0, 14.6, 0], C.oakLeaf)], footprint: circle(1.8), slots: broadleaf, maxSlopeDeg: 30 }),

  // ---- buissons et végétation basse
  asset({ ...low, id: "starter.bush.hazel", title: "Noisetier", description: "Buisson dense de sous-bois.", category: "vegetation_bush", tags: ["bush", "understory", "broadleaf", "hazel"], biomes: ["temperate_forest", "boreal_taiga", "wetland_marsh", "tropical_rainforest"], proxy: [ball([2.4, 1.9, 2.4], [0, 0.9, 0], C.bush)], footprint: circle(0.9), slots: [slot("foliage.broadleaf", "foliage.broadleaf", "foliage.broadleaf.green", true)], maxSlopeDeg: 36 }),
  // Scan Poly Haven « Shrub 02 » (variante a, ≈ 1,7 m) normalisé par le blender-sdk (lot 3C-1, pilote).
  asset({ ...low, id: "starter.bush.shrub_02", title: "Buisson de sous-bois", description: "Buisson clair de rameaux feuillus (scan).", category: "vegetation_bush", tags: ["bush", "understory", "broadleaf", "shade"], biomes: ["temperate_forest"], proxy: [ball([1.3, 1.65, 1.6], [0, 0.83, 0], C.bush)], footprint: circle(0.7), slots: scanSlot("foliage.shrub", "foliage.scan.shrub_02", true), maxSlopeDeg: 36, alignToSlope: 0.2, scaleRange: [0.8, 1.2] }),
  asset({ ...low, id: "starter.bush.garrigue", title: "Buisson de garrigue", description: "Buisson bas et sec, aromatique.", category: "vegetation_bush", tags: ["bush", "dry", "shrub"], biomes: ["mediterranean_scrub", "grassland_steppe", "arid_desert"], proxy: [ball([1.5, 0.9, 1.5], [0, 0.4, 0], C.scrub)], footprint: circle(0.6), slots: [slot("foliage.broadleaf", "foliage.broadleaf", "foliage.broadleaf.green", true)], maxSlopeDeg: 38 }),
  asset({ ...low, id: "starter.ground.grass_tuft", title: "Touffe d'herbe", description: "Touffe d'herbes hautes.", category: "vegetation_ground", tags: ["grass", "tuft"], biomes: ["temperate_forest", "alpine_meadow", "grassland_steppe", "wetland_marsh"], proxy: [cone([0.8, 0.6, 0.8], [0, 0.3, 0], C.grass)], footprint: circle(0.3), slots: [slot("foliage.broadleaf", "foliage.broadleaf", "foliage.broadleaf.green", true)], maxSlopeDeg: 40, castShadows: false }),
  asset({ ...low, id: "starter.ground.dry_tuft", title: "Touffe sèche", description: "Graminée jaunie des milieux secs.", category: "vegetation_ground", tags: ["grass", "tuft", "dry"], biomes: ["grassland_steppe", "mediterranean_scrub", "arid_desert"], proxy: [cone([0.7, 0.7, 0.7], [0, 0.35, 0], C.dryGrass)], footprint: circle(0.3), slots: [slot("foliage.broadleaf", "foliage.broadleaf", "foliage.broadleaf.green", true)], maxSlopeDeg: 40, castShadows: false }),
  asset({ ...low, id: "starter.ground.reeds", title: "Roseaux", description: "Massif de roseaux des berges.", category: "vegetation_ground", tags: ["reeds", "wetland"], biomes: ["wetland_marsh"], proxy: [cyl([1.2, 1.8, 1.2], [0, 0.9, 0], C.dryGrass)], footprint: circle(0.5), slots: [slot("foliage.broadleaf", "foliage.broadleaf", "foliage.broadleaf.green", true)], maxSlopeDeg: 15, castShadows: false }),
  asset({ ...low, id: "starter.ground.cactus", title: "Cactus cierge", description: "Cactus ramifié du désert.", category: "vegetation_ground", tags: ["cactus", "dry", "evergreen"], biomes: ["arid_desert"], proxy: [cyl([0.5, 3.2, 0.5], [0, 1.6, 0], C.cactus), cyl([0.34, 1.2, 0.34], [0.55, 1.9, 0], C.cactus), box([0.6, 0.3, 0.3], [0.3, 1.4, 0], C.cactus)], footprint: circle(0.6), slots: [slot("foliage.broadleaf", "foliage.broadleaf", "foliage.broadleaf.green", true)], maxSlopeDeg: 25 }),

  // ---- couvert de sol 3D (lot 3B) : posé par le moteur autour de la caméra, jamais par la dispersion
  // (aucune couche de dispersion ne demande le tag « groundcover »). Maillages générés, scans Poly Haven.
  asset({ ...coverPlant, id: "starter.cover.grass_clump", title: "Touffe de graminées", description: "Quatre cartes croisées de touffes d'herbe photographiées.", tags: ["groundcover", "grass", "clump"], biomes: ["temperate_forest"], proxy: [ball([0.76, 0.4, 0.8], [0.03, 0.2, 0], C.grass)], footprint: circle(0.3), slots: coverSlot("foliage.grass", "foliage.grass.meadow"), maxSlopeDeg: 40, sinkDepthM: 0.03, scaleRange: [0.7, 1.25] }),
  asset({ ...coverPlant, id: "starter.cover.grass_tuft", title: "Petite touffe d'herbe", description: "Deux cartes croisées de petites touffes.", tags: ["groundcover", "grass", "short"], biomes: ["temperate_forest"], proxy: [ball([0.34, 0.28, 0.5], [0, 0.14, 0], C.grass)], footprint: circle(0.2), slots: coverSlot("foliage.grass", "foliage.grass.meadow"), maxSlopeDeg: 40, sinkDepthM: 0.02, scaleRange: [0.7, 1.3] }),
  asset({ ...coverPlant, id: "starter.cover.fern", title: "Fougère", description: "Frondes arquées rayonnant du pied.", tags: ["groundcover", "fern"], biomes: ["temperate_forest"], proxy: [ball([1.1, 0.45, 1.1], [0, 0.225, 0], C.bush)], footprint: circle(0.6), slots: coverSlot("foliage.fern", "foliage.fern.green"), maxSlopeDeg: 40, sinkDepthM: 0.02, scaleRange: [0.85, 1.35] }),
  asset({ ...coverPlant, id: "starter.cover.twigs", title: "Brindilles", description: "Petites branches mortes tombées au sol.", tags: ["groundcover", "debris", "twig"], biomes: ["temperate_forest"], proxy: [box([0.38, 0.025, 0.6], [-0.065, 0.0125, -0.07], C.bark)], footprint: circle(0.4), slots: coverSlot("bark.branch", "bark.branch.dry"), maxSlopeDeg: 40, sinkDepthM: 0.005, scaleRange: [0.7, 1.3] }),
  asset({ ...coverPlant, id: "starter.cover.moss", title: "Coussin de mousse", description: "Brins de mousse serrés en coussin bombé.", tags: ["groundcover", "moss"], biomes: ["temperate_forest"], proxy: [ball([0.44, 0.06, 0.42], [0, 0.03, 0], C.grass)], footprint: circle(0.25), slots: coverSlot("foliage.moss", "foliage.moss.green"), maxSlopeDeg: 60, sinkDepthM: 0.01, scaleRange: [0.9, 1.7] }),

  // ---- rochers
  asset({ id: "starter.rock.small", title: "Rocher", description: "Bloc de granite érodé.", category: "rock", tags: ["rock", "granite"], proxy: [ball([1.8, 1.3, 1.5], [0, 0.45, 0], C.stone)], footprint: circle(0.9), slots: rockSlot, collision: "convex", maxSlopeDeg: 52, alignToSlope: 1, sinkDepthM: 0.2, scaleRange: [0.6, 1.5] }),
  // Scan Poly Haven « Boulder 01 » (1,3 × 1,0 × 1,8 m) normalisé par le blender-sdk (lot 3C-1, pilote), agrandi à la pose.
  // Lot S1 : pris aussi par les couches de débris (chutes de pierres, chaos de blocs, éboulis).
  asset({ id: "starter.rock.boulder", title: "Bloc erratique", description: "Gros bloc lichéneux, bon couvert de jeu (scan).", category: "rock", tags: ["rock", "granite", "boulder", "cover", "block", "rockfall", "scree"], footprint: circle(1.1), slots: scanSlot("rock.boulder", "rock.scan.boulder_01"), collision: "convex", maxSlopeDeg: 50, alignToSlope: 0.8, sinkDepthM: 0.12, scaleRange: [0.45, 2] }),
  // Lot S1 : rochers moussus de sous-bois, scans Poly Haven « Rock Moss Set 01 » (six blocs de 2 à 3,4 m) et « 02 »
  // (sept blocs de 1 à 2,2 m), un asset par bloc ; réduits à la pose (0,45 à 1,1) pour couvrir 0,5 à 3 m.
  ...["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12", "13"].map((k) =>
    asset({
      id: `starter.rock.mossy_${k}`,
      title: "Rocher moussu",
      description: "Bloc de sous-bois gagné par la mousse, à demi enterré (scan).",
      category: "rock",
      // les grands blocs tombent aussi des parois ; les plus petits (planche 02) roulent dans les éboulis
      tags: Number(k) <= 6 ? ["rock", "mossy", "block", "forest", "rockfall"] : ["rock", "mossy", "block", "forest", "rockfall", "scree"],
      biomes: ["temperate_forest", "boreal_taiga", "alpine_meadow"],
      slots: scanSlot("rock.mossy", Number(k) <= 6 ? "rock.scan.rock_moss_set_01" : "rock.scan.rock_moss_set_02"),
      collision: "convex",
      maxSlopeDeg: 48,
      alignToSlope: 0.7,
      sinkDepthM: 0.1,
      scaleRange: Number(k) <= 6 ? [0.35, 0.9] : [0.45, 1.2],
    }),
  ),
  // Lot S1 : pierres (« Rock 07 », 0,32 m, rougeâtre, hors des éboulis ; « Rock 09 », 0,15 m, grise), agrandies à la pose.
  asset({ id: "starter.rock.stone_07", title: "Pierre d'éboulis", description: "Pierre anguleuse lichénée (scan).", category: "rock", tags: ["rock", "stone"], slots: scanSlot("rock.stone", "rock.scan.rock_07"), collision: "convex", maxSlopeDeg: 56, alignToSlope: 0.85, sinkDepthM: 0.02, scaleRange: [1.2, 5] }),
  asset({ id: "starter.rock.stone_09", title: "Pierre d'éboulis", description: "Petite pierre plate (scan).", category: "rock", tags: ["rock", "stone", "scree"], slots: scanSlot("rock.stone", "rock.scan.rock_09"), collision: "convex", maxSlopeDeg: 56, alignToSlope: 0.9, sinkDepthM: 0.01, scaleRange: [2, 9] }),
  // Lot S1 : pans de paroi (« Rock Face 01 » 5 × 3,6 × 3,8 m, « Rock Face 02 » 2,7 × 2,5 × 2,1 m) : coques ouvertes
  // au dos (bords libres), donc jamais posées librement ; pièces de la chaîne des parois du lot R3 (tag `cliff`),
  // adossées au relief. Aucune couche ne les demande (ni `rock`, ni `block`, ni `rockfall`, ni `scree`).
  asset({ id: "starter.rock.face_01", title: "Pan de paroi", description: "Pan de roche fissuré, ouvert au dos (scan).", category: "rock", tags: ["cliff", "face", "open-back"], slots: scanSlot("rock.face", "rock.scan.rock_face_01"), collision: "convex", maxSlopeDeg: 90, alignToSlope: 0, sinkDepthM: 0.3, scaleRange: [0.6, 1.6], randomYaw: false }),
  asset({ id: "starter.rock.face_02", title: "Pan de paroi", description: "Pan de roche en gradins, ouvert au dos (scan).", category: "rock", tags: ["cliff", "face", "open-back"], slots: scanSlot("rock.face", "rock.scan.rock_face_02"), collision: "convex", maxSlopeDeg: 90, alignToSlope: 0, sinkDepthM: 0.3, scaleRange: [0.6, 1.6], randomYaw: false }),

  // ---- bois mort (lot 3C-1, pilotes) : scans Poly Haven normalisés par le blender-sdk
  // Lot S1 : chablis (`windthrow`) et mortalité (`fallen`).
  asset({ id: "starter.deadwood.stump", title: "Souche", description: "Souche moussue aux racines apparentes (scan).", category: "prop", tags: ["deadwood", "stump", "wood", "windthrow", "fallen"], biomes: ["temperate_forest", "boreal_taiga"], proxy: [cyl([1, 0.55, 1], [0, 0.275, 0], C.bark)], footprint: circle(0.7), slots: scanSlot("bark.stump", "bark.scan.tree_stump_01"), collision: "convex", maxSlopeDeg: 35, alignToSlope: 0.6, sinkDepthM: 0.05, scaleRange: [0.8, 1.25], randomYaw: true }),
  asset({ id: "starter.deadwood.trunk", title: "Tronc mort", description: "Tronc tombé, écorce gagnée par la mousse (scan).", category: "prop", tags: ["deadwood", "log", "wood", "windthrow", "fallen"], biomes: ["temperate_forest", "boreal_taiga"], proxy: [box([3, 0.28, 0.27], [0, 0.14, 0], C.bark)], footprint: rect(1.5, 0.2), slots: scanSlot("bark.deadwood", "bark.scan.dead_tree_trunk"), collision: "convex", maxSlopeDeg: 30, alignToSlope: 1, sinkDepthM: 0.05, scaleRange: [0.8, 1.5], randomYaw: true }),
  // Lot S1 : souche basse aux racines étalées (« Tree Stump 02 », 1,5 × 0,5 m), tronc tombé fourchu (« Dead Tree
  // Trunk 02 », 4 m, une branche dressée) et trois branches tombées (« Dry Branches Medium 01 », 0,8 à 1,3 m).
  asset({ id: "starter.deadwood.stump_02", title: "Souche basse", description: "Souche rongée aux racines étalées (scan).", category: "prop", tags: ["deadwood", "stump", "wood", "windthrow", "fallen"], biomes: ["temperate_forest", "boreal_taiga"], proxyColor: C.bark, slots: scanSlot("bark.stump", "bark.scan.tree_stump_02"), collision: "convex", maxSlopeDeg: 35, alignToSlope: 0.7, sinkDepthM: 0.04, scaleRange: [0.75, 1.2] }),
  asset({ id: "starter.deadwood.trunk_02", title: "Tronc tombé fourchu", description: "Gros tronc mort couché, une branche dressée (scan).", category: "prop", tags: ["deadwood", "log", "wood", "windthrow", "fallen"], biomes: ["temperate_forest", "boreal_taiga"], proxyColor: C.bark, slots: scanSlot("bark.deadwood", "bark.scan.dead_tree_trunk_02"), collision: "convex", maxSlopeDeg: 30, alignToSlope: 1, sinkDepthM: 0.05, scaleRange: [0.8, 1.35] }),
  ...(["a", "b", "c"] as const).map((k) =>
    asset({ id: `starter.deadwood.branch_${k}`, title: "Branche tombée", description: "Branche morte au sol (scan).", category: "prop", tags: ["deadwood", "branch", "wood", "fallen"], biomes: ["temperate_forest", "boreal_taiga"], proxyColor: C.bark, slots: scanSlot("bark.branch", "bark.scan.dry_branches_medium_01"), collision: "none", maxSlopeDeg: 40, alignToSlope: 1, sinkDepthM: 0.01, scaleRange: [0.9, 1.8] }),
  ),
  asset({ id: "starter.rock.sandstone", title: "Dalle de grès", description: "Rocher tabulaire des déserts.", category: "rock", tags: ["rock", "sandstone"], biomes: ["arid_desert", "mediterranean_scrub"], proxy: [box([2.6, 1, 2], [0, 0.5, 0], C.sandstone), box([1.6, 0.6, 1.2], [0.2, 1.2, 0.1], C.sandstone)], footprint: circle(1.6), slots: rockSlot, collision: "convex", maxSlopeDeg: 40, alignToSlope: 0.6, sinkDepthM: 0.25, scaleRange: [0.7, 1.6] }),
];
