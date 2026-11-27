/**
 * Matériaux, biomes, kit architectural et ambiances de départ. Les identifiants de biomes et de styles
 * sont ceux de la taxonomie (supabase/schema.sql §12) ; une entrée publiée du même identifiant l'emporte.
 */
import type { BiomeRule, Color, LightingPreset, MaterialDef, Range, ScatterLayer, StyleKit, TerrainLayerRule } from "@terraloom/contracts";
import { starterFileUri } from "./files";

// ---------- matériaux (rendu de secours ; quelques-uns texturés par les fichiers du socle) ----------

/** Classes rendues en cartes à découpe alpha, double face, éclairées par l'arrière (et dépliées en atlas). */
export const isFoliageClass = (pbrClass: string): boolean => pbrClass.startsWith("foliage.");

function material(id: string, title: string, pbrClass: string, baseColor: Color, roughness: number, metallic: number, tilingM: number): MaterialDef {
  const foliage = isFoliageClass(pbrClass);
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
    fallback: { baseColor, roughness, metallic },
    resolutionPx: 2048,
    source: { provider: "procedural", url: null, license: "CC0-1.0" },
  };
}

/**
 * Cartes d'un matériau livrées avec le socle (`files/materials/<id>/<carte>.png`). La couleur de secours
 * est la moyenne linéaire de sa texture : un rendu sans texture garde la même teinte.
 */
function textured(m: MaterialDef, maps: Array<"baseColor" | "normal" | "orm">, resolutionPx: number, source: MaterialDef["source"]): MaterialDef {
  const next = { ...m.maps };
  for (const map of maps) next[map] = starterFileUri(`materials/${m.id}/${map}.png`);
  return { ...m, maps: next, resolutionPx, source };
}

const PROCEDURAL: MaterialDef["source"] = { provider: "procedural", url: null, license: "CC0-1.0" };

export const STARTER_MATERIALS: MaterialDef[] = [
  // sols
  // Poly Haven « Leafy Grass » (Charlotte Baglioni, CC0), échantillon de 2 m × 2 m : une répétition tous les 2 m.
  textured(material("ground.grass.meadow", "Herbe de prairie", "ground.grass", [0.322, 0.236, 0.106], 0.69, 0, 2), ["baseColor", "normal", "orm"], 1024, {
    provider: "polyhaven",
    url: "https://polyhaven.com/a/leafy_grass",
    license: "CC0-1.0",
  }),
  material("ground.grass.dry", "Herbe sèche", "ground.grass", [0.42, 0.37, 0.17], 0.95, 0, 4),
  // Poly Haven « Forest Leaves 02 » (Rob Tuytel, CC0), échantillon de 3 m × 3 m.
  textured(material("ground.forest.litter", "Litière forestière", "ground.forest", [0.297, 0.179, 0.057], 0.93, 0, 3), ["baseColor", "normal", "orm"], 1024, {
    provider: "polyhaven",
    url: "https://polyhaven.com/a/forest_leaves_02",
    license: "CC0-1.0",
  }),
  // Poly Haven « Rock Face » (Greg Zaal, Dario Barresi, CC0), échantillon de 2,38 m × 2,38 m.
  textured(material("ground.rock.granite", "Roche affleurante", "ground.rock", [0.122, 0.061, 0.032], 0.83, 0, 2.38), ["baseColor", "normal", "orm"], 1024, {
    provider: "polyhaven",
    url: "https://polyhaven.com/a/rock_face",
    license: "CC0-1.0",
  }),
  // Poly Haven « Dirt Floor » (eye-candy.xyz, CC0), échantillon de 2,07 m × 2,07 m.
  textured(material("ground.dirt.packed", "Terre battue", "ground.dirt", [0.474, 0.264, 0.129], 0.92, 0, 2.07), ["baseColor", "normal", "orm"], 1024, {
    provider: "polyhaven",
    url: "https://polyhaven.com/a/dirt_floor",
    license: "CC0-1.0",
  }),
  material("ground.sand.dune", "Sable", "ground.sand", [0.62, 0.49, 0.3], 0.97, 0, 4),
  material("ground.mud.marsh", "Vase", "ground.dirt", [0.14, 0.12, 0.08], 0.7, 0, 3),
  // bâti et végétation
  material("wood.planks.aged", "Planches vieillies", "wood.planks", [0.33, 0.21, 0.12], 0.8, 0, 2),
  material("stone.masonry.rough", "Maçonnerie brute", "stone.masonry", [0.45, 0.43, 0.4], 0.88, 0, 2.5),
  material("roof.thatch.straw", "Chaume", "roof.thatch", [0.55, 0.43, 0.2], 0.97, 0, 2),
  material("plaster.lime.white", "Enduit à la chaux", "plaster.lime", [0.78, 0.74, 0.66], 0.9, 0, 3),
  // Écorce et rameau de feuilles procéduraux (blender-sdk, terraloom_blender/textures.py).
  textured(material("bark.oak.rough", "Écorce", "bark.rough", [0.081, 0.061, 0.04], 0.95, 0, 1), ["baseColor", "normal"], 512, PROCEDURAL),
  textured(material("foliage.broadleaf.green", "Feuillage caduc", "foliage.broadleaf", [0.07, 0.141, 0.023], 0.7, 0, 1), ["baseColor"], 512, PROCEDURAL),
  material("foliage.conifer.dark", "Aiguilles de conifère", "foliage.conifer", [0.04, 0.13, 0.06], 0.75, 0, 1),
  material("metal.iron.wrought", "Fer forgé", "metal.iron", [0.2, 0.2, 0.21], 0.55, 1, 1),
];

// ---------- biomes ----------

const ground = (materialId: string, role: TerrainLayerRule["role"], weight = 1, slopeDeg: Range | null = null, altitudeM: Range | null = null): TerrainLayerRule => ({ materialId, role, slopeDeg, altitudeM, weight });

function layer(id: string, assetTags: string[], densityPerHa: number, minSpacingM: number, priority: number, o: Partial<ScatterLayer> = {}): ScatterLayer {
  return { id, assetTags, assetIds: [], densityPerHa, minSpacingM, priority, clustering: 0.5, slopeDeg: [0, 35], altitudeM: null, moisture: null, avoid: { roadsM: 2, buildingsM: 3, waterM: 1 }, ...o };
}
const TREES = { avoid: { roadsM: 4, buildingsM: 6, waterM: 3 } };
const ROCKS: Partial<ScatterLayer> = { slopeDeg: [6, 50], avoid: { roadsM: 2, buildingsM: 4, waterM: 0 } };

export const STARTER_BIOMES: BiomeRule[] = [
  {
    id: "temperate_forest",
    title: "Forêt tempérée",
    description: "Chênaie claire mêlée de bouleaux, sous-bois de noisetiers, de plaine et de colline.",
    climate: { temperatureC: [4, 20], moisture: [0.35, 0.85], altitudeM: [0, 900] },
    terrainLayers: [ground("ground.grass.meadow", "base"), ground("ground.forest.litter", "wet", 0.8), ground("ground.rock.granite", "slope", 1, [26, 90]), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("canopy", ["tree", "broadleaf"], 170, 5, 100, { ...TREES, clustering: 0.55, slopeDeg: [0, 32], moisture: [0.3, 1] }),
      layer("understory", ["bush", "understory"], 80, 2.2, 50, { clustering: 0.7 }),
      layer("grass", ["grass", "tuft"], 60, 1.4, 20, { clustering: 0.6 }),
      layer("stones", ["rock"], 20, 3, 80, { ...ROCKS, clustering: 0.4 }),
    ],
    ambience: { fogDensityScale: 1.1, tint: null },
  },
  {
    id: "alpine_meadow",
    title: "Prairie d'altitude",
    description: "Pelouses rases, pins épars et pierriers au-dessus de la forêt.",
    climate: { temperatureC: [-4, 10], moisture: [0.2, 0.7], altitudeM: [80, 2400] },
    terrainLayers: [ground("ground.grass.meadow", "base"), ground("ground.rock.granite", "slope", 1.4, [20, 90]), ground("ground.rock.granite", "peak", 1, null, [300, 9000]), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("sparse-pines", ["tree", "conifer"], 50, 6, 100, { ...TREES, clustering: 0.6, slopeDeg: [0, 40] }),
      layer("scree", ["rock"], 60, 2.5, 80, { ...ROCKS, slopeDeg: [10, 50], clustering: 0.65 }),
      layer("grass", ["grass", "tuft"], 90, 1.4, 20),
    ],
    ambience: { fogDensityScale: 0.7, tint: [0.92, 0.96, 1] },
  },
  {
    id: "boreal_taiga",
    title: "Taïga boréale",
    description: "Forêt froide d'épicéas et de pins, sols couverts de litière.",
    climate: { temperatureC: [-10, 6], moisture: [0.35, 0.9], altitudeM: [0, 1200] },
    terrainLayers: [ground("ground.forest.litter", "base"), ground("ground.rock.granite", "slope", 1, [26, 90]), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("conifers", ["tree", "conifer"], 210, 4.2, 100, { ...TREES, clustering: 0.45, slopeDeg: [0, 38] }),
      layer("birches", ["tree", "birch"], 25, 4.5, 90, { ...TREES, clustering: 0.7 }),
      layer("understory", ["bush", "understory"], 45, 2.2, 50, { clustering: 0.6 }),
      layer("stones", ["rock"], 25, 3, 80, ROCKS),
    ],
    ambience: { fogDensityScale: 1.2, tint: [0.94, 0.97, 1] },
  },
  {
    id: "grassland_steppe",
    title: "Steppe herbeuse",
    description: "Grandes étendues d'herbes sèches, arbres isolés.",
    climate: { temperatureC: [2, 22], moisture: [0.12, 0.45], altitudeM: [0, 1500] },
    terrainLayers: [ground("ground.grass.dry", "base"), ground("ground.rock.granite", "slope", 1, [26, 90]), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("lone-trees", ["tree", "oak"], 4, 14, 100, { ...TREES, clustering: 0.3, slopeDeg: [0, 25] }),
      layer("shrubs", ["bush", "dry"], 30, 2.5, 50, { clustering: 0.6 }),
      layer("grass", ["grass", "tuft"], 220, 1.2, 20, { clustering: 0.4 }),
      layer("stones", ["rock"], 10, 4, 80, ROCKS),
    ],
    ambience: { fogDensityScale: 0.6, tint: [1, 0.98, 0.92] },
  },
  {
    id: "mediterranean_scrub",
    title: "Garrigue méditerranéenne",
    description: "Oliviers, cyprès et buissons aromatiques sur sols secs et pierreux.",
    climate: { temperatureC: [10, 26], moisture: [0.15, 0.5], altitudeM: [0, 1000] },
    terrainLayers: [ground("ground.grass.dry", "base"), ground("ground.rock.granite", "slope", 1.2, [20, 90]), ground("ground.sand.dune", "shore", 0.8), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("olives", ["tree", "olive"], 45, 6, 100, { ...TREES, clustering: 0.5, slopeDeg: [0, 28] }),
      layer("cypress", ["tree", "cypress"], 14, 5, 90, { ...TREES, clustering: 0.7 }),
      layer("shrubs", ["bush", "dry"], 130, 1.8, 50, { clustering: 0.6 }),
      layer("grass", ["grass", "dry"], 70, 1.4, 20),
      layer("stones", ["rock"], 35, 2.8, 80, ROCKS),
    ],
    ambience: { fogDensityScale: 0.5, tint: [1, 0.98, 0.94] },
  },
  {
    id: "arid_desert",
    title: "Désert aride",
    description: "Sable, dalles de grès, cactus et rares palmiers.",
    climate: { temperatureC: [14, 42], moisture: [0, 0.2], altitudeM: [0, 1500] },
    terrainLayers: [ground("ground.sand.dune", "base"), ground("ground.rock.granite", "slope", 1, [24, 90]), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("cacti", ["cactus"], 14, 4, 90, { clustering: 0.4, slopeDeg: [0, 25] }),
      layer("palms", ["tree", "palm"], 2, 8, 100, { ...TREES, clustering: 0.9, slopeDeg: [0, 18], moisture: [0.15, 1] }),
      layer("shrubs", ["bush", "dry"], 14, 3, 50, { clustering: 0.6 }),
      layer("stones", ["rock", "sandstone"], 24, 3.5, 80, { ...ROCKS, slopeDeg: [0, 40], clustering: 0.6 }),
    ],
    ambience: { fogDensityScale: 0.4, tint: [1, 0.95, 0.86] },
  },
  {
    id: "wetland_marsh",
    title: "Marais",
    description: "Sols détrempés, roseaux et bouleaux épars.",
    climate: { temperatureC: [2, 24], moisture: [0.75, 1], altitudeM: [0, 400] },
    terrainLayers: [ground("ground.mud.marsh", "base"), ground("ground.grass.meadow", "slope", 1, [6, 90]), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("birches", ["tree", "birch"], 35, 5, 100, { ...TREES, clustering: 0.7, slopeDeg: [0, 20] }),
      layer("reeds", ["reeds"], 190, 1.4, 40, { clustering: 0.8, slopeDeg: [0, 12], avoid: { roadsM: 2, buildingsM: 4, waterM: 0 } }),
      layer("grass", ["grass", "tuft"], 90, 1.4, 20),
    ],
    ambience: { fogDensityScale: 2, tint: [0.95, 1, 0.96] },
  },
  {
    id: "tropical_rainforest",
    title: "Forêt tropicale humide",
    description: "Canopée haute, palmiers et sous-bois dense.",
    climate: { temperatureC: [18, 34], moisture: [0.6, 1], altitudeM: [0, 1000] },
    terrainLayers: [ground("ground.forest.litter", "base"), ground("ground.rock.granite", "slope", 1, [30, 90]), ground("ground.sand.dune", "shore", 0.8), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("canopy", ["tree", "broadleaf", "tropical"], 90, 7, 100, { ...TREES, clustering: 0.3 }),
      layer("palms", ["tree", "palm"], 70, 4, 90, { ...TREES, clustering: 0.6 }),
      layer("understory", ["bush", "understory"], 150, 1.8, 50, { clustering: 0.5 }),
    ],
    ambience: { fogDensityScale: 1.8, tint: [0.97, 1, 0.95] },
  },
];

// ---------- kit architectural ----------

export const STARTER_STYLE_KITS: StyleKit[] = [
  {
    id: "medieval_timber",
    title: "Colombages médiévaux",
    description: "Village rural : colombages, enduit à la chaux, toits de chaume. Bâtiments monoblocs.",
    moduleWidthM: 3,
    floorHeightM: 2.8,
    floors: [1, 2],
    footprints: [{ shape: "rect", widthModules: [2, 3], depthModules: [2, 4], weight: 1 }],
    roof: { type: "gable", pitchDeg: 45 },
    modules: { wall: [], door: [], window: [], corner: [], roof: [], foundation: [] },
    prefabs: ["starter.bld.cottage", "starter.bld.house_gable", "starter.bld.house_wide", "starter.bld.barn"],
    props: ["starter.prop.lantern", "starter.prop.well", "starter.prop.crate", "starter.prop.fence"],
    biomes: [],
  },
];

// ---------- ambiances ----------

export const STARTER_LIGHTING_PRESETS: LightingPreset[] = [
  { id: "golden_hour", title: "Heure dorée", description: "Soleil rasant chaud, longues ombres, légère brume.", timeOfDay: 18.6, weather: "clear", turbidity: 3.2, fogDensity: 0.0009, exposureCompensationEv: 0, tint: [1, 0.93, 0.82] },
  { id: "clear_noon", title: "Midi clair", description: "Plein soleil, ciel bleu profond, ombres courtes.", timeOfDay: 12.5, weather: "clear", turbidity: 2.2, fogDensity: 0.0002, exposureCompensationEv: 0, tint: null },
  { id: "overcast_soft", title: "Couvert doux", description: "Ciel uniformément gris, lumière diffuse.", timeOfDay: 14, weather: "overcast", turbidity: 8, fogDensity: 0.0015, exposureCompensationEv: 0.3, tint: [0.92, 0.95, 1] },
  { id: "misty_dawn", title: "Aube brumeuse", description: "Brouillard de vallée, soleil bas et pâle.", timeOfDay: 6.4, weather: "fog", turbidity: 9, fogDensity: 0.006, exposureCompensationEv: 0.5, tint: [1, 0.95, 0.92] },
  { id: "moonlit_night", title: "Nuit de pleine lune", description: "Nuit claire bleutée, lanternes allumées.", timeOfDay: 23.5, weather: "clear", turbidity: 2.5, fogDensity: 0.0006, exposureCompensationEv: 1, tint: [0.7, 0.8, 1] },
];
