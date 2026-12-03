/**
 * WORLD — la sortie du WorldSolver (en mémoire). C'est ce que le viewer Three.js affiche
 * et ce que les exporteurs sérialisent. Les gros volumes sont des TypedArray, jamais du JSON.
 * Fichier GELÉ (voir ARCHITECTURE.md §9).
 */
import { z } from "zod";
import {
  ColorSchema,
  IsoDateSchema,
  SeedSchema,
  Sha256Schema,
  SlugSchema,
  Unit01Schema,
  Vec2Schema,
  Vec3Schema,
  WeatherSchema,
} from "./core";
import { AssetManifestSchema, COVER_CHANNELS, CoverChannelSchema, MaterialDefSchema } from "./catalog";
import { RoadClassSchema, SettlementKindSchema } from "./blueprint";

// =====================================================================================
// TERRAIN
// =====================================================================================

/**
 * Champ de hauteur carré.
 *  - `heights[row * resolution + col]` en mètres ; col -> +X (Ouest->Est), row -> +Z (Nord->Sud)
 *  - x = -sizeM/2 + col * sizeM/(resolution-1) ; z = -sizeM/2 + row * sizeM/(resolution-1)
 *  - `splat[(row * splatResolution + col) * layers.length + k]` = poids 0..255 de la couche k
 *  - `biomeMap[row * splatResolution + col]` = index dans `biomeIds`
 *  - `cover.density[(row * cover.resolution + col) * 4 + k]` = densité 0..255 du canal COVER_CHANNELS[k],
 *    rapportée à `cover.layers[…].densityPerM2` du canal (même grille que le splat)
 */

/**
 * Couvert de sol 3D [contrats 2.2.0] : densités, jamais de positions. Par canal, les assets
 * (union sur les biomes, 4 au plus) et la densité maximale, qui correspond à la valeur 255.
 */
export const TerrainCoverSchema = z
  .object({
    resolution: z.number().int().min(2),
    layers: z
      .array(z.object({ channel: CoverChannelSchema, assetIds: z.array(SlugSchema).min(1).max(4), densityPerM2: z.number().positive().max(64) }))
      .max(COVER_CHANNELS.length),
    density: z.instanceof(Uint8Array),
  })
  .superRefine((c, ctx) => {
    if (c.density.length !== c.resolution * c.resolution * 4)
      ctx.addIssue({ code: "custom", message: "density.length doit valoir resolution² × 4", path: ["density"] });
    if (new Set(c.layers.map((l) => l.channel)).size !== c.layers.length)
      ctx.addIssue({ code: "custom", message: "un canal de couvert au plus par couche", path: ["layers"] });
  });
export type TerrainCover = z.infer<typeof TerrainCoverSchema>;

/**
 * Masques du relief [contrats 2.3.0, lot R1] : huit canaux 8 bits par sommet de la grille du terrain
 * (`resolution` = `Terrain.resolution`), `data[(row * resolution + col) * 8 + k]` = canal TERRAIN_MASK_CHANNELS[k].
 * Calculés par le solveur sur le relief final ; décodage en unités physiques : `decodeTerrainMask` (helpers).
 *   flow       aire drainée (écoulement multidirectionnel), 12 pas par octave : A = 2^(v/12) m²
 *   wetness    indice topographique d'humidité ln(a / tan β), linéaire de 5 (0) à 15 (255)
 *   sediment   alluvions déposées (m), d = 4 · (v/255)²
 *   scree      éboulis déposés par le glissement (m), même codage que `sediment`
 *   slope      pente : v/255 = tan(θ/2), θ = 2·atan(v/255)
 *   curvature  laplacien du relief lissé (1/m, > 0 en creux) : s = (v − 127,5)/127,5, κ = 0,05 · s/(1 − |s|)
 *   rock       roche à nu, 0..1 linéaire
 *   bank       proximité de l'eau libre : 1 dans l'eau et sur la rive, 0 à 8 m et au-delà, linéaire
 */
export const TERRAIN_MASK_CHANNELS = ["flow", "wetness", "sediment", "scree", "slope", "curvature", "rock", "bank"] as const;
export const TerrainMaskChannelSchema = z.enum(TERRAIN_MASK_CHANNELS);
export type TerrainMaskChannel = z.infer<typeof TerrainMaskChannelSchema>;

export const TerrainMasksSchema = z
  .object({
    resolution: z.number().int().min(2),
    data: z.instanceof(Uint8Array),
  })
  .superRefine((m, ctx) => {
    if (m.data.length !== m.resolution * m.resolution * TERRAIN_MASK_CHANNELS.length)
      ctx.addIssue({ code: "custom", message: "data.length doit valoir resolution² × 8", path: ["data"] });
  });
export type TerrainMasks = z.infer<typeof TerrainMasksSchema>;

export const TerrainSchema = z
  .object({
    sizeM: z.number().positive(),
    /** Sommets par côté (2^n + 1 : 129, 257, 513, 1025...). */
    resolution: z.number().int().min(3),
    heights: z.instanceof(Float32Array),
    minHeightM: z.number(),
    maxHeightM: z.number(),
    seaLevelM: z.number().nullable(),
    layers: z.array(z.object({ materialId: SlugSchema, tilingM: z.number().positive() })).min(1).max(8),
    splatResolution: z.number().int().min(2),
    splat: z.instanceof(Uint8Array),
    biomeIds: z.array(SlugSchema).min(1).max(255),
    biomeMap: z.instanceof(Uint8Array),
    /** Absent ou null : aucun couvert. [contrats 2.2.0, facultatif] */
    cover: TerrainCoverSchema.nullable().optional(),
    /** Masques du relief, même grille que `heights`. Absent ou null : aucun. [contrats 2.3.0, facultatif] */
    masks: TerrainMasksSchema.nullable().optional(),
  })
  .superRefine((t, ctx) => {
    if (t.heights.length !== t.resolution * t.resolution)
      ctx.addIssue({ code: "custom", message: "heights.length doit valoir resolution²", path: ["heights"] });
    if (t.splat.length !== t.splatResolution * t.splatResolution * t.layers.length)
      ctx.addIssue({ code: "custom", message: "splat.length doit valoir splatResolution² × layers.length", path: ["splat"] });
    if (t.biomeMap.length !== t.splatResolution * t.splatResolution)
      ctx.addIssue({ code: "custom", message: "biomeMap.length doit valoir splatResolution²", path: ["biomeMap"] });
    if (t.masks && t.masks.resolution !== t.resolution)
      ctx.addIssue({ code: "custom", message: "masks.resolution doit valoir resolution", path: ["masks", "resolution"] });
  });
export type Terrain = z.infer<typeof TerrainSchema>;

export const WaterSchema = z.object({
  seaLevelM: z.number().nullable(),
  rivers: z.array(
    z.object({
      id: SlugSchema,
      widthM: z.number().positive(),
      /** Ligne centrale, de l'amont vers l'aval, posée sur la surface de l'eau. */
      points: z.array(Vec3Schema).min(2),
    }),
  ),
  lakes: z.array(
    z.object({
      id: SlugSchema,
      surfaceLevelM: z.number(),
      /** Contour (x, z) dans le sens anti-horaire vu du dessus. */
      polygon: z.array(Vec2Schema).min(3),
    }),
  ),
});
export type Water = z.infer<typeof WaterSchema>;

// =====================================================================================
// RÉSEAU ROUTIER
// =====================================================================================

export const RoadNodeSchema = z.object({
  id: SlugSchema,
  kind: z.enum(["junction", "settlement", "poi", "map_edge"]),
  position: Vec3Schema,
});
export type RoadNode = z.infer<typeof RoadNodeSchema>;

export const RoadSegmentSchema = z.object({
  id: SlugSchema,
  from: SlugSchema,
  to: SlugSchema,
  roadClass: RoadClassSchema,
  widthM: z.number().positive(),
  /** Ligne centrale lissée, posée sur le terrain (déjà terrassé sous la route). */
  points: z.array(Vec3Schema).min(2),
  materialId: SlugSchema,
  isBridge: z.boolean(),
});
export type RoadSegment = z.infer<typeof RoadSegmentSchema>;

export const RoadNetworkSchema = z.object({
  nodes: z.array(RoadNodeSchema),
  segments: z.array(RoadSegmentSchema),
});
export type RoadNetwork = z.infer<typeof RoadNetworkSchema>;

// =====================================================================================
// LIEUX RÉSOLUS
// =====================================================================================

export const ResolvedSettlementSchema = z.object({
  /** Même id que dans le blueprint. */
  id: SlugSchema,
  title: z.string(),
  kind: SettlementKindSchema,
  styleKitId: SlugSchema,
  center: Vec3Schema,
  radiusM: z.number().positive(),
  /** Enveloppe (x, z). */
  boundary: z.array(Vec2Schema).min(3),
  buildingCount: z.number().int().nonnegative(),
});
export type ResolvedSettlement = z.infer<typeof ResolvedSettlementSchema>;

export const ResolvedPoiSchema = z.object({
  id: SlugSchema,
  title: z.string(),
  assetId: SlugSchema,
  position: Vec3Schema,
});
export type ResolvedPoi = z.infer<typeof ResolvedPoiSchema>;

// =====================================================================================
// INSTANCES (GPU instancing)
// =====================================================================================

/** Flottants par instance : position(3) + quaternion xyzw(4) + échelle(3). */
export const INSTANCE_STRIDE = 10;
export const INSTANCE_LAYOUT = "TRS_F32_10" as const;

/**
 * État de surface par instance [contrats 2.6.0] : 4 octets 0..255 par instance, R mousse (part de la surface
 * tournée vers le haut qui en porte), G altération ou décomposition (âge), B humidité du milieu, A réservé (0).
 * Calculé par le solveur d'après le milieu (humidité, ombre du couvert, âge du débris) : un moteur le lit tel quel.
 */
export const INSTANCE_SURFACE_LAYOUT = "MOSS_DECAY_WET_U8x4" as const;

export const InstanceLayerSchema = z.enum(["building", "vegetation", "rock", "prop", "infrastructure"]);
export type InstanceLayer = z.infer<typeof InstanceLayerSchema>;

/**
 * Un lot = un asset dans un chunk = UN draw call instancié
 * (InstancedMesh Three.js / MultiMesh Godot / RenderMeshInstanced Unity / HISM Unreal).
 * `transforms` : count × INSTANCE_STRIDE flottants en espace MONDE.
 */
export const InstanceBatchSchema = z
  .object({
    assetId: SlugSchema,
    /** Coordonnées de chunk [cx, cz] : cx = floor((x + sizeM/2) / chunkSizeM). */
    chunk: z.tuple([z.number().int(), z.number().int()]),
    layer: InstanceLayerSchema,
    count: z.number().int().positive(),
    transforms: z.instanceof(Float32Array),
    /** Teinte multiplicative RGBA 0..255 par instance (variation de couleur), ou null. */
    tints: z.instanceof(Uint8Array).nullable(),
    /** État de surface par instance (`INSTANCE_SURFACE_LAYOUT`, count × 4 octets), ou null [contrats 2.6.0, facultatif]. */
    surface: z.instanceof(Uint8Array).nullable().optional(),
    castShadows: z.boolean(),
    collision: z.boolean(),
  })
  .superRefine((b, ctx) => {
    if (b.transforms.length !== b.count * INSTANCE_STRIDE)
      ctx.addIssue({ code: "custom", message: "transforms.length doit valoir count × 10", path: ["transforms"] });
    if (b.tints && b.tints.length !== b.count * 4)
      ctx.addIssue({ code: "custom", message: "tints.length doit valoir count × 4", path: ["tints"] });
    if (b.surface && b.surface.length !== b.count * 4)
      ctx.addIssue({ code: "custom", message: "surface.length doit valoir count × 4", path: ["surface"] });
  });
export type InstanceBatch = z.infer<typeof InstanceBatchSchema>;

// =====================================================================================
// ÉCLAIRAGE — unités physiques, traduisibles nativement par chaque moteur
// =====================================================================================

export const LocalLightSchema = z.object({
  type: z.enum(["point", "spot"]),
  position: Vec3Schema,
  /** Direction d'émission (spots), vecteur unitaire. */
  direction: Vec3Schema.nullable(),
  color: ColorSchema,
  /** Flux lumineux en lumens. */
  lumens: z.number().nonnegative(),
  rangeM: z.number().positive(),
  spotAngleDeg: z.number().min(1).max(179).nullable(),
  castShadows: z.boolean(),
});
export type LocalLight = z.infer<typeof LocalLightSchema>;

export const LightingRigSchema = z.object({
  time: z.object({
    timeOfDay: z.number().min(0).max(24),
    dayOfYear: z.number().int().min(1).max(365),
    latitudeDeg: z.number(),
    weather: WeatherSchema,
  }),
  sun: z.object({
    /** Vecteur unitaire DU SOL VERS LE SOLEIL (les rayons voyagent dans le sens opposé). */
    direction: Vec3Schema,
    azimuthDeg: z.number(),
    elevationDeg: z.number(),
    /** Éclairement au sol, en lux (plein soleil ≈ 100 000, heure dorée ≈ 20 000, lune ≈ 0,25). */
    illuminanceLux: z.number().nonnegative(),
    colorTemperatureK: z.number().positive(),
    /** Couleur linéaire équivalente (pour les moteurs sans température de couleur). */
    color: ColorSchema,
    angularDiameterDeg: z.number().positive(),
    castShadows: z.boolean(),
  }),
  sky: z.object({
    model: z.enum(["physical", "gradient"]),
    turbidity: z.number().min(1).max(12),
    groundAlbedo: ColorSchema,
    /** Couleurs de repli (modèle "gradient" ou moteur sans ciel physique). */
    zenithColor: ColorSchema,
    horizonColor: ColorSchema,
    /** Éclairement ambiant du ciel en lux. */
    illuminanceLux: z.number().nonnegative(),
  }),
  fog: z.object({
    enabled: z.boolean(),
    color: ColorSchema,
    /** Densité exponentielle en 1/m. */
    density: z.number().min(0),
    /** Décroissance avec l'altitude en 1/m (0 = brouillard uniforme). */
    heightFalloff: z.number().min(0),
  }),
  exposure: z.object({
    /** Exposition photographique EV100 (plein soleil ≈ 15, heure dorée ≈ 13, nuit ≈ 0). */
    ev100: z.number(),
  }),
  postprocess: z.object({
    tonemapper: z.enum(["aces", "agx", "neutral"]),
    bloomIntensity: Unit01Schema,
  }),
  shadows: z.object({
    maxDistanceM: z.number().positive(),
    cascades: z.number().int().min(1).max(4),
  }),
  localLights: z.array(LocalLightSchema),
});
export type LightingRig = z.infer<typeof LightingRigSchema>;

// =====================================================================================
// RAPPORT & SOLUTION
// =====================================================================================

export const SOLVER_STAGES = [
  "terrain",
  "hydrology",
  "biomes",
  "sites",
  "roads",
  "urban",
  "scatter",
  "lighting",
  "validate",
] as const;
export const SolverStageSchema = z.enum(SOLVER_STAGES);
export type SolverStage = z.infer<typeof SolverStageSchema>;

/** Invariants que le solveur PROUVE avant de rendre la main (voir ARCHITECTURE.md §4.9). */
export const SolveReportSchema = z.object({
  totalInstances: z.number().int().nonnegative(),
  totalBatches: z.number().int().nonnegative(),
  estimatedTriangles: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  stageTimingsMs: z.record(z.string(), z.number()),
  invariants: z.array(
    z.object({
      /** ex. "no_overlap", "roads_connected", "road_grade", "instances_on_ground", "spawn_reachable". */
      id: SlugSchema,
      passed: z.boolean(),
      detail: z.string().nullable(),
    }),
  ),
  warnings: z.array(z.object({ stage: SolverStageSchema, code: SlugSchema, message: z.string() })),
});
export type SolveReport = z.infer<typeof SolveReportSchema>;

export const WorldSolutionSchema = z.object({
  contractsVersion: z.string(),
  id: SlugSchema,
  title: z.string(),
  blueprintId: SlugSchema,
  /** SHA-256 du blueprint canonique : (blueprintHash, seed, catalogVersion, solver.version) => monde identique. */
  blueprintHash: Sha256Schema,
  seed: SeedSchema,
  catalogVersion: z.string(),
  solver: z.object({ name: z.string(), version: z.string() }),
  generatedAt: IsoDateSchema,
  bounds: z.object({
    sizeM: z.number().positive(),
    chunkSizeM: z.number().positive(),
    minY: z.number(),
    maxY: z.number(),
  }),
  terrain: TerrainSchema,
  water: WaterSchema,
  roads: RoadNetworkSchema,
  settlements: z.array(ResolvedSettlementSchema),
  pois: z.array(ResolvedPoiSchema),
  instances: z.array(InstanceBatchSchema),
  /** Sous-ensemble du catalogue réellement utilisé : la solution est autoportante. */
  palette: z.object({
    baseUrl: z.string(),
    assets: z.record(z.string(), AssetManifestSchema),
    materials: z.record(z.string(), MaterialDefSchema),
  }),
  lighting: LightingRigSchema,
  gameplay: z.object({
    spawnPoints: z.array(z.object({ id: SlugSchema, position: Vec3Schema, yawDeg: z.number() })),
    objectives: z.array(z.object({ id: SlugSchema, title: z.string(), position: Vec3Schema })),
  }),
  report: SolveReportSchema,
});
export type WorldSolution = z.infer<typeof WorldSolutionSchema>;
