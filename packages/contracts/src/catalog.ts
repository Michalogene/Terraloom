/**
 * CATALOG — tout ce que la communauté produit et que le WorldSolver consomme :
 * assets 3D modulaires, matériaux PBR, générateurs Blender, règles de biomes,
 * kits architecturaux, presets d'éclairage.
 * Fichier GELÉ (voir ARCHITECTURE.md §9).
 */
import { z } from "zod";
import {
  AabbSchema,
  ColorSchema,
  IsoDateSchema,
  JsonRecordSchema,
  LicenseSchema,
  QuatSchema,
  RangeSchema,
  SeedSchema,
  Sha256Schema,
  SlugSchema,
  Unit01Schema,
  Vec2Schema,
  Vec3Schema,
} from "./core";

// =====================================================================================
// STANDARD D'ASSET — les règles que le blender-sdk FORCE (le LLM ne peut pas les violer)
// =====================================================================================

export const ASSET_STANDARD = {
  /** 1 unité Blender = 1 mètre ; échelle d'objet appliquée (1,1,1). */
  unitMeters: 1,
  /** Blender : Z-up, pivot au centre de la base, base posée sur Z=0. glTF exporté : Y-up, base à Y=0. */
  pivot: "base-center",
  /** Tolérance sur la position du pivot / de la base, en mètres. */
  pivotToleranceM: 0.01,
  /** Ratios de triangles des LOD générés automatiquement (LOD0 = 1). */
  lodTriangleRatios: [1, 0.5, 0.2, 0.06],
  /** Fraction de la hauteur d'écran sous laquelle on passe au LOD suivant. */
  lodScreenHeights: [0.35, 0.15, 0.05, 0.015],
  /** Budget de triangles LOD0 par catégorie. */
  maxTriangles: {
    building: 60000,
    building_module: 8000,
    vegetation_tree: 12000,
    vegetation_bush: 3000,
    vegetation_ground: 600,
    rock: 4000,
    prop: 6000,
    infrastructure: 10000,
    light_fixture: 3000,
    landmark: 120000,
  },
  /** Emplacements matériaux maximum par asset (1 emplacement = 1 draw call). */
  maxMaterialSlots: 4,
  /** Densité de texels cible, en pixels par mètre. */
  texelDensityPxPerM: 512,
  /** Version de Blender épinglée pour le rejeu déterministe. */
  blenderVersion: "4.5 LTS",
} as const;

export const AssetCategorySchema = z.enum([
  "building",
  "building_module",
  "vegetation_tree",
  "vegetation_bush",
  "vegetation_ground",
  "rock",
  "prop",
  "infrastructure",
  "light_fixture",
  "landmark",
]);
export type AssetCategory = z.infer<typeof AssetCategorySchema>;

// ---------- matériaux PBR ----------

/**
 * Matériau PBR externe (textures CC0 type ambientCG / Poly Haven), lié aux assets par `pbrClass`.
 * Convention de textures : baseColor sRGB ; normal OpenGL (+Y) ; ORM = R:occlusion G:rugosité B:métal.
 */
export const MaterialDefSchema = z.object({
  id: SlugSchema,
  title: z.string().min(1),
  /** Classe sémantique "famille.variante" (ex. "wood.planks", "stone.masonry", "ground.grass"). */
  pbrClass: SlugSchema,
  maps: z.object({
    baseColor: z.string().nullable(),
    normal: z.string().nullable(),
    orm: z.string().nullable(),
    height: z.string().nullable(),
    emissive: z.string().nullable(),
  }),
  /** Taille monde (m) d'une répétition de texture. */
  tilingM: z.number().positive(),
  /** Rendu de secours sans textures (chargement, mocks, LOD lointain). */
  fallback: z.object({
    baseColor: ColorSchema,
    roughness: Unit01Schema,
    metallic: Unit01Schema,
  }),
  resolutionPx: z.number().int().positive(),
  source: z.object({
    provider: z.enum(["ambientcg", "polyhaven", "procedural", "other"]),
    url: z.string().nullable(),
    license: LicenseSchema,
  }),
});
export type MaterialDef = z.infer<typeof MaterialDefSchema>;

/** Emplacement matériau d'un asset. `slot` = nom exact du matériau dans le GLB. */
export const MaterialSlotSchema = z.object({
  slot: SlugSchema,
  pbrClass: SlugSchema,
  /** Matériau utilisé si le style/biome n'en impose pas. */
  defaultMaterialId: SlugSchema.nullable(),
  /** L'instance peut-elle moduler la couleur (teinte par instance) ? */
  tintable: z.boolean(),
});
export type MaterialSlot = z.infer<typeof MaterialSlotSchema>;

// ---------- sockets ----------

/**
 * Connecteur logique. Repère local du socket : +Z = normale sortante, +Y = haut.
 * Deux sockets se connectent s'ils ont le même `type` et des rôles compatibles
 * (plug <-> receptacle, ou neutral <-> neutral).
 * Types réservés : "ground.anchor", "light.point", "light.spot", "spawn.npc", "fx.smoke".
 */
export const SocketSchema = z.object({
  id: SlugSchema,
  type: SlugSchema,
  role: z.enum(["plug", "receptacle", "neutral"]),
  position: Vec3Schema,
  rotation: QuatSchema,
  /** Données libres selon le type (ex. { lumens, colorTemperatureK, rangeM } pour "light.point"). */
  payload: JsonRecordSchema.nullable(),
});
export type Socket = z.infer<typeof SocketSchema>;

// ---------- géométrie ----------

/**
 * Forme proxy : géométrie primitive de remplacement. Sert de placeholder pendant le
 * chargement du GLB, de dernier LOD, et permet au viewer de tout afficher sans aucun fichier.
 *  - box      : size = dimensions (x, y, z)
 *  - cylinder : diamètre size.x (= size.z), hauteur size.y, axe Y
 *  - cone     : diamètre de base size.x, hauteur size.y, pointe vers +Y
 *  - sphere   : ellipsoïde de diamètres size
 *  - prism    : prisme triangulaire (toit), faîtage parallèle à Z, base size.x × size.z, hauteur size.y
 * `offset` = position du CENTRE de la primitive dans le repère local de l'asset.
 */
export const ProxyShapeSchema = z.object({
  primitive: z.enum(["box", "cylinder", "cone", "sphere", "prism"]),
  size: Vec3Schema,
  offset: Vec3Schema,
  color: ColorSchema,
});
export type ProxyShape = z.infer<typeof ProxyShapeSchema>;

export const LodLevelSchema = z.object({
  level: z.number().int().min(0).max(4),
  /** URI relative à `CatalogSnapshot.baseUrl` (ex. "assets/veg.tree.oak_a/v1/lod0.glb"). */
  uri: z.string().min(1),
  triangles: z.number().int().nonnegative(),
  /** Hauteur d'écran relative (0..1) sous laquelle ce LOD cède la place au suivant. */
  minScreenHeight: Unit01Schema,
  bytes: z.number().int().nonnegative().nullable(),
  sha256: Sha256Schema.nullable(),
});
export type LodLevel = z.infer<typeof LodLevelSchema>;

export const CollisionSchema = z.object({
  type: z.enum(["none", "box", "capsule", "convex", "trimesh"]),
  uri: z.string().nullable(),
});
export type Collision = z.infer<typeof CollisionSchema>;

/** Emprise au sol 2D (plan XZ local) utilisée par le solveur pour garantir zéro chevauchement. */
export const FootprintSchema = z.discriminatedUnion("shape", [
  z.object({ shape: z.literal("circle"), radiusM: z.number().positive() }),
  z.object({ shape: z.literal("rect"), halfExtentsM: Vec2Schema }),
]);
export type Footprint = z.infer<typeof FootprintSchema>;

export const PlacementProfileSchema = z.object({
  footprint: FootprintSchema,
  /** 0 = toujours vertical (bâtiments, arbres) ; 1 = épouse la normale du terrain (rochers). */
  alignToSlope: Unit01Schema,
  maxSlopeDeg: z.number().min(0).max(90),
  /** Enfoncement dans le sol (m) pour masquer la jonction avec le terrain. */
  sinkDepthM: z.number().min(0),
  scaleRange: RangeSchema,
  randomYaw: z.boolean(),
  /** Si non nul, le lacet est un multiple de cette valeur (modules architecturaux). */
  yawSnapDeg: z.number().positive().nullable(),
  /** Le terrain doit-il être aplani sous l'asset (bâtiments) ? */
  flattenTerrain: z.boolean(),
});
export type PlacementProfile = z.infer<typeof PlacementProfileSchema>;

// ---------- générateurs & recettes Blender ----------

/**
 * Générateur paramétrique du blender-sdk. Les LLM n'écrivent PAS de code bpy : ils
 * remplissent `params` (validés contre `paramsSchema`) d'un générateur testé.
 */
export const GeneratorSpecSchema = z.object({
  id: SlugSchema,
  version: z.number().int().positive(),
  title: z.string().min(1),
  description: z.string(),
  category: AssetCategorySchema,
  /** JSON Schema (draft 2020-12) des paramètres. */
  paramsSchema: JsonRecordSchema,
  /** Module Python du blender-sdk (ex. "generators.tree_broadleaf"). */
  entrypoint: z.string().min(1),
  /** bitexact : mêmes octets ; metric : mêmes métriques arrondies (voir AssetValidationReport.metricsHash). */
  determinism: z.enum(["bitexact", "metric"]),
});
export type GeneratorSpec = z.infer<typeof GeneratorSpecSchema>;

/** Recette = SOURCE DE VÉRITÉ d'un asset (quelques Ko). Le GLB n'est qu'un artefact reconstructible. */
export const AssetRecipeSchema = z.object({
  recipeVersion: z.literal(1),
  generatorId: SlugSchema,
  generatorVersion: z.number().int().positive(),
  seed: SeedSchema,
  params: JsonRecordSchema,
});
export type AssetRecipe = z.infer<typeof AssetRecipeSchema>;

export const ValidationCheckSchema = z.object({
  /** ex. "scale.applied", "pivot.base_center", "tri.budget", "mesh.manifold", "uv.present", "sockets.in_bounds". */
  id: SlugSchema,
  passed: z.boolean(),
  value: z.number().nullable(),
  limit: z.number().nullable(),
  message: z.string().nullable(),
});
export type ValidationCheck = z.infer<typeof ValidationCheckSchema>;

/** Rapport produit par le blender-sdk (porte G1). Le `metricsHash` permet le rejeu sans confiance. */
export const AssetValidationReportSchema = z.object({
  passed: z.boolean(),
  blenderVersion: z.string(),
  sdkVersion: z.string(),
  checks: z.array(ValidationCheckSchema),
  metrics: z.object({
    triangles: z.number().int().nonnegative(),
    vertices: z.number().int().nonnegative(),
    bounds: AabbSchema,
    materialSlots: z.number().int().nonnegative(),
    nonManifoldEdges: z.number().int().nonnegative(),
    looseVertices: z.number().int().nonnegative(),
    uvCoverage: Unit01Schema.nullable(),
  }),
  /** SHA-256 des métriques canoniques arrondies : identique sur toute machine qui rejoue la recette. */
  metricsHash: Sha256Schema,
  thumbnails: z.array(z.string()),
});
export type AssetValidationReport = z.infer<typeof AssetValidationReportSchema>;

// ---------- manifeste d'asset ----------

export const AssetManifestSchema = z.object({
  id: SlugSchema,
  version: z.number().int().positive(),
  title: z.string().min(1),
  description: z.string(),
  category: AssetCategorySchema,
  tags: z.array(SlugSchema),
  /** Biomes où l'asset est plausible ([] = partout). */
  biomes: z.array(SlugSchema),
  /** Styles architecturaux ([] = neutre). */
  styleIds: z.array(SlugSchema),
  /** Boîte englobante locale en mètres ; `bounds.min[1]` vaut 0 (pivot à la base). */
  bounds: AabbSchema,
  /** LOD0 en premier. Peut être vide tant que les GLB ne sont pas publiés : le viewer utilise alors `proxy`. */
  lods: z.array(LodLevelSchema).max(5),
  collision: CollisionSchema,
  sockets: z.array(SocketSchema),
  materialSlots: z.array(MaterialSlotSchema).max(ASSET_STANDARD.maxMaterialSlots),
  placement: PlacementProfileSchema,
  proxy: z.array(ProxyShapeSchema).min(1).max(8),
  castShadows: z.boolean(),
  recipe: AssetRecipeSchema.nullable(),
  license: LicenseSchema,
  /** Pseudo du contributeur. */
  author: z.string().nullable(),
});
export type AssetManifest = z.infer<typeof AssetManifestSchema>;

// ---------- règles de biome ----------

export const TerrainLayerRuleSchema = z.object({
  materialId: SlugSchema,
  role: z.enum(["base", "slope", "peak", "shore", "wet", "path"]),
  slopeDeg: RangeSchema.nullable(),
  altitudeM: RangeSchema.nullable(),
  weight: z.number().positive(),
});
export type TerrainLayerRule = z.infer<typeof TerrainLayerRuleSchema>;

/**
 * Couche de dispersion écologique. Le solveur évalue la densité sur les champs du terrain
 * puis tire les positions par bruit bleu (disque de Poisson) : aucune coordonnée n'est écrite à la main.
 */
export const ScatterLayerSchema = z.object({
  id: SlugSchema,
  /** Sélection par tags (ET logique) ; `assetIds` permet de forcer des assets précis. */
  assetTags: z.array(SlugSchema),
  assetIds: z.array(SlugSchema),
  /** Individus par hectare en conditions idéales. */
  densityPerHa: z.number().nonnegative(),
  minSpacingM: z.number().positive(),
  /** Ordre de placement : les couches à priorité haute (grands arbres) occupent le sol en premier. */
  priority: z.number().int(),
  /** 0 = uniforme, 1 = fortement groupé (bosquets). */
  clustering: Unit01Schema,
  slopeDeg: RangeSchema,
  altitudeM: RangeSchema.nullable(),
  /** Humidité 0..1 tolérée. */
  moisture: RangeSchema.nullable(),
  avoid: z.object({
    roadsM: z.number().min(0),
    buildingsM: z.number().min(0),
    waterM: z.number().min(0),
  }),
});
export type ScatterLayer = z.infer<typeof ScatterLayerSchema>;

export const BiomeRuleSchema = z.object({
  id: SlugSchema,
  title: z.string().min(1),
  description: z.string(),
  /** Niche climatique (diagramme de Whittaker) : le solveur attribue le biome dont la niche correspond. */
  climate: z.object({
    temperatureC: RangeSchema,
    moisture: RangeSchema,
    altitudeM: RangeSchema,
  }),
  terrainLayers: z.array(TerrainLayerRuleSchema).min(1).max(4),
  scatterLayers: z.array(ScatterLayerSchema),
  ambience: z.object({
    fogDensityScale: z.number().min(0),
    tint: ColorSchema.nullable(),
  }),
});
export type BiomeRule = z.infer<typeof BiomeRuleSchema>;

// ---------- kits architecturaux ----------

/** Grammaire de bâtiment : le solveur assemble les modules sur une grille via leurs sockets. */
export const StyleKitSchema = z.object({
  id: SlugSchema,
  title: z.string().min(1),
  description: z.string(),
  /** Pas de la grille modulaire (m). Tous les modules du kit font un multiple de cette largeur. */
  moduleWidthM: z.number().positive(),
  floorHeightM: z.number().positive(),
  floors: RangeSchema,
  footprints: z
    .array(
      z.object({
        shape: z.enum(["rect", "l_shape", "u_shape"]),
        widthModules: RangeSchema,
        depthModules: RangeSchema,
        weight: z.number().positive(),
      }),
    )
    .min(1),
  roof: z.object({
    type: z.enum(["gable", "hip", "flat", "shed"]),
    pitchDeg: z.number().min(0).max(75),
  }),
  /** Ids d'assets par rôle. Un rôle vide = le solveur se rabat sur `prefabs`. */
  modules: z.object({
    wall: z.array(SlugSchema),
    door: z.array(SlugSchema),
    window: z.array(SlugSchema),
    corner: z.array(SlugSchema),
    roof: z.array(SlugSchema),
    foundation: z.array(SlugSchema),
  }),
  /** Bâtiments monoblocs utilisables tels quels. */
  prefabs: z.array(SlugSchema),
  /** Mobilier urbain associé (lampadaires, clôtures, caisses...). */
  props: z.array(SlugSchema),
  biomes: z.array(SlugSchema),
});
export type StyleKit = z.infer<typeof StyleKitSchema>;

// ---------- presets d'éclairage ----------

export const WeatherSchema = z.enum(["clear", "partly_cloudy", "overcast", "fog", "rain", "storm", "snow"]);
export type Weather = z.infer<typeof WeatherSchema>;

export const LightingPresetSchema = z.object({
  id: SlugSchema,
  title: z.string().min(1),
  description: z.string(),
  /** Heure solaire locale 0..24. */
  timeOfDay: z.number().min(0).max(24),
  weather: WeatherSchema,
  /** Turbidité atmosphérique (2 = air très pur, 10 = brume épaisse). */
  turbidity: z.number().min(1).max(12),
  fogDensity: z.number().min(0),
  exposureCompensationEv: z.number(),
  tint: ColorSchema.nullable(),
});
export type LightingPreset = z.infer<typeof LightingPresetSchema>;

// ---------- instantané de catalogue ----------

/** Tout ce dont le WorldSolver a besoin, figé à une version donnée. Téléchargé en un fichier statique. */
export const CatalogSnapshotSchema = z.object({
  /** Version/empreinte de l'instantané (entre dans le hash de reproductibilité des maps). */
  version: z.string().min(1),
  generatedAt: IsoDateSchema,
  /** Base des URI relatives (CDN R2 / Hugging Face). Chaîne vide = pas de fichiers (proxys seulement). */
  baseUrl: z.string(),
  assets: z.array(AssetManifestSchema),
  materials: z.array(MaterialDefSchema),
  biomes: z.array(BiomeRuleSchema),
  styleKits: z.array(StyleKitSchema),
  lightingPresets: z.array(LightingPresetSchema),
  generators: z.array(GeneratorSpecSchema),
});
export type CatalogSnapshot = z.infer<typeof CatalogSnapshotSchema>;

export const CatalogKindSchema = z.enum([
  "asset",
  "material",
  "generator",
  "biome_rule",
  "style_kit",
  "lighting_preset",
]);
export type CatalogKind = z.infer<typeof CatalogKindSchema>;

/** Schéma de `catalog_items.data` selon `kind`. */
export const CATALOG_DATA_SCHEMAS = {
  asset: AssetManifestSchema,
  material: MaterialDefSchema,
  generator: GeneratorSpecSchema,
  biome_rule: BiomeRuleSchema,
  style_kit: StyleKitSchema,
  lighting_preset: LightingPresetSchema,
} as const satisfies Record<CatalogKind, z.ZodType>;
