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
  WeatherSchema,
} from "./core";
import { ReferenceBlueprintSchema } from "./blueprint";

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
  /**
   * LOD stricts : le niveau n compte au plus ceil(triangles(LOD0) × lodTriangleRatios[n] × lodRatioTolerance)
   * triangles. Contrôlé par `lodChainIssues` (contrats) et la porte G1 `lod.chain` (blender-sdk).
   */
  lodRatioTolerance: 1.25,
  /**
   * Catégories dont la chaîne de LOD se termine obligatoirement par un imposteur (`AssetManifest.imposter`).
   * Le blender-sdk leur produit au plus trois niveaux maillés : l'imposteur tient lieu du quatrième.
   * Une chaîne peut être plus courte que `lodTriangleRatios` : un asset simple (un cube) qui ne tient pas
   * sous un plafond sans erreur visible s'arrête là, il ne garde jamais un niveau trop lourd.
   */
  imposterCategories: ["vegetation_tree"],
  /** Imposteur produit par défaut : nombre de vues autour de +Y et côté d'une vue (px). */
  imposterViews: 8,
  imposterFramePx: 256,
  /** Seuil de découpe alpha par défaut (valeur par défaut de glTF `alphaCutoff`). */
  alphaCutoffDefault: 0.5,
  /** Vignettes normalisées d'un asset (§2.2, étape 9), dans cet ordre. */
  thumbnailViews: ["front", "three_quarter", "top", "silhouette"],
  /** Fraction de la hauteur d'écran sous laquelle on passe au LOD suivant. */
  lodScreenHeights: [0.35, 0.15, 0.05, 0.015],
  /** Budget de triangles LOD0 par catégorie. */
  maxTriangles: {
    building: 60000,
    building_module: 8000,
    vegetation_tree: 12000,
    vegetation_bush: 3000,
    vegetation_ground: 600,
    /** Rochers et bois mort scannés [contrats 2.6.0 ; 4 000 et 6 000 auparavant] : silhouette de près, LOD stricts. */
    rock: 12000,
    prop: 12000,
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
 * Rendu de la couverture d'un matériau (glTF `alphaMode`) :
 *  - opaque : l'alpha de baseColor est ignoré ;
 *  - mask   : découpe nette, le pixel est rejeté si alpha(baseColor) < `alphaCutoff` (feuillage, grillages).
 * Sans texture baseColor, le rendu de secours reste opaque. Pas de mode « blend » : le tri des
 * transparences casse l'instanciation massive et n'apporte rien au feuillage.
 */
export const AlphaModeSchema = z.enum(["opaque", "mask"]);
export type AlphaMode = z.infer<typeof AlphaModeSchema>;

/**
 * Fichier hors du dépôt, désigné par son adresse et vérifié par son contenu (ARCHITECTURE.md §2.4) :
 * octets publiés tels quels par l'éditeur d'une source CC0 (niveau N1) ou par Terraloom (niveau N2).
 * Un fichier dont la taille ou l'empreinte diffère est refusé. [contrats 2.1.0]
 */
export const FileRefSchema = z.object({
  /** URL absolue en https. */
  uri: z.string().regex(/^https:\/\/[^\s/?#]+\/\S*$/, "URL https absolue attendue"),
  sha256: Sha256Schema,
  /** Taille exacte en octets. */
  bytes: z.number().int().positive(),
});
export type FileRef = z.infer<typeof FileRefSchema>;

/** Une version d'une carte de texture, à une résolution donnée (côté le plus long, en pixels). */
export const TextureFileSchema = FileRefSchema.extend({
  resolutionPx: z.number().int().positive().max(16384),
});
export type TextureFile = z.infer<typeof TextureFileSchema>;

/** Versions complètes d'une carte, par résolution strictement croissante. [contrats 2.1.0] */
export const MaterialMapFilesSchema = z.object({
  full: z
    .array(TextureFileSchema)
    .min(1)
    .max(6)
    .refine((list) => list.every((f, i) => i === 0 || f.resolutionPx > (list[i - 1] as TextureFile).resolutionPx), "résolutions strictement croissantes attendues"),
});
export type MaterialMapFiles = z.infer<typeof MaterialMapFilesSchema>;

/** Cartes d'un matériau qui ont des versions complètes (les autres n'existent qu'en aperçu, dans `maps`). */
export const MaterialFilesSchema = z.strictObject({
  baseColor: MaterialMapFilesSchema.optional(),
  normal: MaterialMapFilesSchema.optional(),
  orm: MaterialMapFilesSchema.optional(),
  height: MaterialMapFilesSchema.optional(),
  emissive: MaterialMapFilesSchema.optional(),
  /** [contrats 2.2.0] */
  opacity: MaterialMapFilesSchema.optional(),
});
export type MaterialFiles = z.infer<typeof MaterialFilesSchema>;

/** Préfixes des classes PBR des surfaces naturelles : jamais de texture procédurale (§2.4). */
export const NATURAL_PBR_FAMILIES = ["bark", "foliage", "ground", "rock"] as const;

/**
 * Matériau PBR externe (textures CC0 type ambientCG / Poly Haven), lié aux assets par `pbrClass`.
 * Convention de textures : baseColor sRGB (alpha = couverture si `alphaMode` = mask) ; normal OpenGL (+Y) ;
 * ORM = R:occlusion G:rugosité B:métal.
 */
export const MaterialDefSchema = z.object({
  id: SlugSchema,
  title: z.string().min(1),
  /** Classe sémantique "famille.variante" (ex. "wood.planks", "stone.masonry", "ground.grass"). */
  pbrClass: SlugSchema,
  /**
   * Cartes utilisées par défaut : des APERÇUS légers (niveau N0, 512 px au plus pour le socle) qui
   * suffisent à tout rendu, sans réseau. Les versions complètes sont dans `files`.
   */
  maps: z.object({
    baseColor: z.string().nullable(),
    normal: z.string().nullable(),
    orm: z.string().nullable(),
    height: z.string().nullable(),
    emissive: z.string().nullable(),
    /**
     * Couverture en niveaux de gris (canal R : 0 transparent, 1 opaque), publiée à part par l'éditeur
     * (Poly Haven « Alpha ») : si présente, elle REMPLACE l'alpha de baseColor. Absente ou null :
     * l'alpha de baseColor fait foi. [contrats 2.2.0, facultatif]
     */
    opacity: z.string().nullable().optional(),
  }),
  /** Taille monde (m) d'une répétition de texture. Ignorée par les emplacements en UV `atlas`. */
  tilingM: z.number().positive(),
  alphaMode: AlphaModeSchema,
  /** Seuil de découpe (0..1), utilisé seulement en mode mask. */
  alphaCutoff: Unit01Schema,
  /** Rendu des deux faces (cartes de feuillage, voiles) ; sinon élimination des faces arrière. */
  doubleSided: z.boolean(),
  /** Part de lumière transmise à travers la surface, 0..1 (feuilles fines éclairées par l'arrière) ; 0 = aucune. */
  translucency: Unit01Schema,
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
  /**
   * Versions complètes des cartes (niveau N1 ou N2), téléchargées à la demande par l'agent et
   * vérifiées par leur contenu ; une carte sans aperçu dans `maps` n'en a pas besoin. Absent : les
   * aperçus de `maps` sont les seules cartes. [contrats 2.1.0, facultatif]
   */
  files: MaterialFilesSchema.optional(),
});
export type MaterialDef = z.infer<typeof MaterialDefSchema>;

/**
 * Convention des UV d'un emplacement :
 *  - metric : 1 unité UV = 1 m de surface (dépliage à densité de texels constante, 512 px/m) ;
 *             l'assemblage applique l'échelle 1 / `MaterialDef.tilingM` (textures répétées) ;
 *  - atlas  : UV dans [0, 1] sur une texture unique (atlas de feuilles, décalcomanie) ;
 *             aucune répétition, `tilingM` ignoré.
 */
export const UvModeSchema = z.enum(["metric", "atlas"]);
export type UvMode = z.infer<typeof UvModeSchema>;

/** Emplacement matériau d'un asset. `slot` = nom exact du matériau dans le GLB. */
export const MaterialSlotSchema = z.object({
  slot: SlugSchema,
  pbrClass: SlugSchema,
  uvMode: UvModeSchema,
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

/** Une carte de l'imposteur (fichier PNG relatif à `CatalogSnapshot.baseUrl`). */
export const ImposterMapSchema = z.object({
  uri: z.string().min(1),
  bytes: z.number().int().nonnegative().nullable(),
  sha256: Sha256Schema.nullable(),
});
export type ImposterMap = z.infer<typeof ImposterMapSchema>;

/**
 * Imposteur : dernier niveau de détail d'un asset lointain. Un quadrilatère tourné vers la caméra
 * (rotation autour de +Y seulement) affiche la vue précalculée la plus proche de l'angle de vue.
 *  - atlas : grille de `columns` colonnes et ceil(views / columns) lignes de vues carrées de `framePx` px ;
 *    la vue k montre l'asset depuis l'azimut k × 360° / views (0° = caméra côté −Z, face avant de l'asset ;
 *    sens horaire vu du dessus, 90° = caméra côté +X), caméra orthographique horizontale ;
 *    elle occupe la colonne k % columns, ligne floor(k / columns), ligne 0 en haut de l'image ;
 *  - baseColor : RGBA sRGB, alpha = couverture (découpe à `ASSET_STANDARD.alphaCutoffDefault`) ;
 *    normal : facultatif, OpenGL, dans le repère de la vue ;
 *  - quadrilatère : largeur sizeM[0] centrée sur le pivot, de Y = 0 à Y = sizeM[1].
 * Il prend le relais quand le dernier LOD maillé passe sous son `minScreenHeight`, et disparaît sous
 * le sien (0 = jamais).
 */
export const AssetImposterSchema = z.object({
  kind: z.literal("billboard"),
  views: z.number().int().min(1).max(32),
  columns: z.number().int().min(1).max(32),
  framePx: z.number().int().min(16).max(2048),
  sizeM: z.tuple([z.number().positive(), z.number().positive()]),
  baseColor: ImposterMapSchema,
  normal: ImposterMapSchema.nullable(),
  minScreenHeight: Unit01Schema,
});
export type AssetImposter = z.infer<typeof AssetImposterSchema>;

export const ThumbnailViewSchema = z.enum(ASSET_STANDARD.thumbnailViews);
export type ThumbnailView = z.infer<typeof ThumbnailViewSchema>;

/** Vignette normalisée d'un asset (PNG relatif à `CatalogSnapshot.baseUrl`). */
export const AssetThumbnailSchema = z.object({
  view: ThumbnailViewSchema,
  uri: z.string().min(1),
  widthPx: z.number().int().positive(),
  heightPx: z.number().int().positive(),
  sha256: Sha256Schema.nullable(),
});
export type AssetThumbnail = z.infer<typeof AssetThumbnailSchema>;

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
  /**
   * LOD0 en premier, niveaux 0, 1, 2... consécutifs et soumis aux plafonds stricts (`lodChainIssues`).
   * Peut être vide tant que les GLB ne sont pas publiés : le viewer utilise alors `proxy`.
   */
  lods: z.array(LodLevelSchema).max(ASSET_STANDARD.lodTriangleRatios.length),
  /** Dernier niveau, après le dernier LOD maillé ; obligatoire pour `ASSET_STANDARD.imposterCategories` dès qu'il y a des LOD. */
  imposter: AssetImposterSchema.nullable(),
  collision: CollisionSchema,
  sockets: z.array(SocketSchema),
  materialSlots: z.array(MaterialSlotSchema).max(ASSET_STANDARD.maxMaterialSlots),
  placement: PlacementProfileSchema,
  proxy: z.array(ProxyShapeSchema).min(1).max(8),
  /** Vignettes normalisées, au plus une par vue ([] tant qu'elles ne sont pas publiées). */
  thumbnails: z.array(AssetThumbnailSchema).max(ASSET_STANDARD.thumbnailViews.length),
  castShadows: z.boolean(),
  recipe: AssetRecipeSchema.nullable(),
  license: LicenseSchema,
  /** Pseudo du contributeur. */
  author: z.string().nullable(),
});
export type AssetManifest = z.infer<typeof AssetManifestSchema>;

// ---------- règles de biome ----------

/**
 * Rôle d'une couche de sol. [contrats 2.4.0, ajouts : `scree` (éboulis, d'après les dépôts du glissement
 * thermique) et `bed` (lit des cours d'eau et des lacs, d'après la distance à l'eau libre)]
 */
export const TerrainLayerRoleSchema = z.enum(["base", "slope", "peak", "shore", "wet", "path", "canopy", "scree", "bed"]);
export type TerrainLayerRole = z.infer<typeof TerrainLayerRoleSchema>;

/**
 * Couvert de sol 3D [contrats 2.2.0] : quatre canaux fixes, dans l'ordre des canaux RGBA de
 * `terrain/cover_0.png` (graminées, fougères, débris, mousse).
 */
export const COVER_CHANNELS = ["grass", "fern", "debris", "moss"] as const;
export const CoverChannelSchema = z.enum(COVER_CHANNELS);
export type CoverChannel = z.infer<typeof CoverChannelSchema>;

/**
 * Couche de couvert de sol (herbes, fougères, débris, mousse) : une DENSITÉ, jamais des positions. Le
 * solveur la calcule sur la grille du splat ; le moteur pose les individus autour de la caméra.
 * densité = densityPerM2 × part des couches de sol dont le rôle est dans `groundRoles`
 *           × bandes de pente, d'humidité et d'ombre de canopée × évitements. [contrats 2.2.0]
 */
export const CoverLayerSchema = z.object({
  channel: CoverChannelSchema,
  /** Assets `vegetation_ground` tirés au hasard (même poids) pour chaque individu. */
  assetIds: z.array(SlugSchema).min(1).max(4),
  /** Individus par m² en conditions idéales. */
  densityPerM2: z.number().positive().max(64),
  /** Rôles des couches de sol sur lesquelles pousse le couvert (ex. ["base"], ["canopy", "wet"]). */
  groundRoles: z.array(TerrainLayerRoleSchema).min(1),
  slopeDeg: RangeSchema,
  /** Humidité 0..1 tolérée ; null : toute humidité. */
  moisture: RangeSchema.nullable(),
  /** Ombre de canopée 0..1 tolérée (0 : plein ciel, 1 : sous un houppier dense). */
  canopy: RangeSchema,
  avoid: z.object({
    roadsM: z.number().min(0),
    waterM: z.number().min(0),
  }),
});
export type CoverLayer = z.infer<typeof CoverLayerSchema>;

export const TerrainLayerRuleSchema = z.object({
  materialId: SlugSchema,
  /** `canopy` [contrats 2.2.0] : sol à l'ombre des houppiers (litière), d'après les arbres posés. */
  role: TerrainLayerRoleSchema,
  slopeDeg: RangeSchema.nullable(),
  altitudeM: RangeSchema.nullable(),
  weight: z.number().positive(),
});
export type TerrainLayerRule = z.infer<typeof TerrainLayerRuleSchema>;

/**
 * Réponse d'une espèce à un facteur du milieu [contrats 2.5.0] : aptitude 1 à l'`optimum`, décroissante en
 * cloche, nulle à ± `tolerance` (même unité que le facteur).
 */
export const NicheAxisSchema = z.object({
  optimum: z.number(),
  tolerance: z.number().positive(),
});
export type NicheAxis = z.infer<typeof NicheAxisSchema>;

/**
 * Strates écologiques [contrats 2.5.0] : les couches d'une même strate d'un biome sont résolues ENSEMBLE
 * (recrutement, compétition entre espèces) ; la canopée ombre la strate arbustive.
 */
export const ECOLOGY_STRATA = ["canopy", "shrub"] as const;
export const EcologyStratumSchema = z.enum(ECOLOGY_STRATA);
export type EcologyStratum = z.infer<typeof EcologyStratumSchema>;

/**
 * Écologie d'une espèce (une couche de dispersion = une espèce) [contrats 2.5.0, facultatif]. Présente, elle
 * remplace le bruit de bosquets (`clustering`) : les agrégats naissent de la dispersion des graines, la
 * structure fine de la compétition, la répartition de la niche. Les bandes dures (`slopeDeg`, `altitudeM`,
 * `moisture`) restent des limites absolues.
 */
export const ScatterEcologySchema = z.object({
  stratum: EcologyStratumSchema,
  /** Niche : un axe null est indifférent. */
  niche: z.object({
    /** Humidité du sol 0..1 (climat local, distance à l'eau et indice topographique d'humidité). */
    moisture: NicheAxisSchema.nullable(),
    slopeDeg: NicheAxisSchema.nullable(),
    /** Lumière au sol 0..1 (exposition du versant × ouverture du couvert). */
    light: NicheAxisSchema.nullable(),
    /** Altitude relative 0 (fond) .. 1 (sommet), mêlant la carte entière et le modelé local. */
    altitude: NicheAxisSchema.nullable(),
  }),
  /** Tolérance à l'ombre 0..1 : un individu tolérant s'installe plus près d'un voisin plus vigoureux. */
  shadeTolerance: Unit01Schema,
  /** Dispersion des graines : distance moyenne au semencier (m) et part dispersée au loin (au hasard). */
  dispersal: z.object({
    meanM: z.number().positive().max(500),
    longShare: Unit01Schema,
  }),
});
export type ScatterEcology = z.infer<typeof ScatterEcologySchema>;

/**
 * Origine d'une couche de débris naturels [contrats 2.6.0] : le solveur en tire la densité, la taille, l'orientation
 * et l'état de surface des individus d'après le relief et le peuplement, sans aucune coordonnée écrite à la main.
 *  - `scree`      : éboulis du glissement thermique (masque `scree`) ; la chute trie les blocs, les plus gros au pied ;
 *  - `rockfall`   : blocs tombés des parois (aval de la roche en place, masque `rock`), au-delà du pied du talus ;
 *  - `blockfield` : chaos de blocs du substrat affleurant (sommets convexes, roche peu couverte), en amas ;
 *  - `windthrow`  : chablis des trouées du peuplement : troncs couchés dans le sens de la tempête, avec leur galette
 *                   de racines (tag `rootplate`) ou leur souche cassée (tag `stump`) ;
 *  - `mortality`  : mortalité du peuplement fermé : troncs, branches et souches sous la futaie, d'après les arbres posés.
 */
export const DEBRIS_ORIGINS = ["scree", "rockfall", "blockfield", "windthrow", "mortality"] as const;
export const DebrisOriginSchema = z.enum(DEBRIS_ORIGINS);
export type DebrisOrigin = z.infer<typeof DebrisOriginSchema>;

/**
 * Débris naturels d'une couche [contrats 2.6.0, facultatif] : rochers et bois mort liés au relief et à l'écologie.
 */
export const ScatterDebrisSchema = z.object({
  origin: DebrisOriginSchema,
  /** Tri par la chute 0..1 (éboulis, chutes) : 1 = taille entièrement fixée par la position sur le talus. */
  sorting: Unit01Schema,
  /** Part de la hauteur de l'individu enfouie, tirée dans cet intervalle (0..0,9). */
  burial: RangeSchema.refine(([a, b]) => a >= 0 && b <= 0.9, "enfouissement entre 0 et 0,9"),
  /** Âge ou décomposition 0 (frais) .. 1 (très ancien), tiré dans cet intervalle : il fait la mousse et l'altération. */
  decay: RangeSchema.refine(([a, b]) => a >= 0 && b <= 1, "décomposition entre 0 et 1"),
});
export type ScatterDebris = z.infer<typeof ScatterDebrisSchema>;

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
  /** Niche, strate et dispersion de l'espèce [contrats 2.5.0, facultatif]. Absente : tirage par bosquets. */
  ecology: ScatterEcologySchema.optional(),
  /**
   * Débris naturels [contrats 2.6.0, facultatif] : la couche pose des rochers ou du bois mort selon leur origine
   * (relief, peuplement) au lieu du tirage par bosquets. Une couche qui porte aussi `ecology` reste écologique
   * (le solveur ignore alors `debris` et le signale).
   */
  debris: ScatterDebrisSchema.optional(),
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
  /** Huit couches au plus [contrats 2.4.0 ; quatre auparavant], autant que `Terrain.layers`. */
  terrainLayers: z.array(TerrainLayerRuleSchema).min(1).max(8),
  scatterLayers: z.array(ScatterLayerSchema),
  /**
   * Structure du peuplement [contrats 2.5.0, facultatif] : trouées et clairières naturelles de la canopée
   * (chablis, sols superficiels), part de la surface et rayons. Absente : aucune trouée tirée.
   */
  stand: z
    .object({
      gapShare: z.number().min(0).max(0.8),
      gapRadiusM: RangeSchema,
    })
    .optional(),
  /** Couvert de sol 3D, un canal au plus par couche. Absent : aucun couvert. [contrats 2.2.0, facultatif] */
  coverLayers: z
    .array(CoverLayerSchema)
    .max(COVER_CHANNELS.length)
    .refine((list) => new Set(list.map((l) => l.channel)).size === list.length, "un canal de couvert au plus par couche")
    .optional(),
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
  /** Blueprints de référence (exemples d'intentions validées). Hors de `CatalogKind`, gelé avec Supabase. */
  blueprints: z.array(ReferenceBlueprintSchema),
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
