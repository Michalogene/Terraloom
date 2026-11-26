/**
 * BLUEPRINT — ce que l'IA de l'utilisateur écrit. C'est une INTENTION déclarative :
 * AUCUNE coordonnée x/y/z, seulement des archétypes, des ancres cardinales, des relations
 * et des identifiants du catalogue. Le WorldSolver déterministe calcule toute la géométrie.
 * Fichier GELÉ (voir ARCHITECTURE.md §9).
 */
import { z } from "zod";
import { CompassSchema, LicenseSchema, QualitativeSchema, RangeSchema, SeedSchema, SlugSchema, Unit01Schema, WeatherSchema } from "./core";

export const TerrainArchetypeSchema = z.enum([
  "plains",
  "hills",
  "valley",
  "plateau",
  "mountains",
  "canyon",
  "coastal",
  "island",
  "archipelago",
]);
export type TerrainArchetype = z.infer<typeof TerrainArchetypeSchema>;

export const TerrainFeatureSchema = z.object({
  id: SlugSchema,
  kind: z.enum(["peak", "ridge", "river", "lake", "bay", "cliff", "mesa", "pass", "clearing"]),
  anchor: CompassSchema,
  magnitude: QualitativeSchema,
});
export type TerrainFeature = z.infer<typeof TerrainFeatureSchema>;

export const SiteHintSchema = z.enum([
  "flat",
  "hilltop",
  "valley_floor",
  "near_river",
  "near_lake",
  "coastal",
  "forest_edge",
  "crossroads",
  "defensible",
  "remote",
]);
export type SiteHint = z.infer<typeof SiteHintSchema>;

export const SettlementKindSchema = z.enum([
  "camp",
  "farmstead",
  "hamlet",
  "village",
  "town",
  "outpost",
  "castle",
  "harbor",
  "ruins",
]);
export type SettlementKind = z.infer<typeof SettlementKindSchema>;

export const SettlementIntentSchema = z.object({
  id: SlugSchema,
  title: z.string().min(1),
  kind: SettlementKindSchema,
  size: z.enum(["tiny", "small", "medium", "large"]),
  styleKitId: SlugSchema,
  layout: z.enum(["organic", "grid", "radial", "linear"]),
  anchor: CompassSchema.nullable(),
  siteHints: z.array(SiteHintSchema),
});
export type SettlementIntent = z.infer<typeof SettlementIntentSchema>;

/** Point d'intérêt isolé (tour de guet, sanctuaire, entrée de mine...). */
export const PoiIntentSchema = z.object({
  id: SlugSchema,
  title: z.string().min(1),
  /** Tags servant à choisir l'asset dans le catalogue (ex. ["landmark", "watchtower"]). */
  assetTags: z.array(SlugSchema).min(1),
  anchor: CompassSchema.nullable(),
  siteHints: z.array(SiteHintSchema),
});
export type PoiIntent = z.infer<typeof PoiIntentSchema>;

export const RoadClassSchema = z.enum(["highway", "road", "track", "path"]);
export type RoadClass = z.infer<typeof RoadClassSchema>;

/** Relations entre entités (ids de settlements, pois ou features). Résolues comme contraintes. */
export const RelationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("road"), from: SlugSchema, to: SlugSchema, roadClass: RoadClassSchema }),
  z.object({ type: z.literal("near"), a: SlugSchema, b: SlugSchema, distance: QualitativeSchema }),
  z.object({ type: z.literal("far"), a: SlugSchema, b: SlugSchema }),
  z.object({ type: z.literal("visible"), from: SlugSchema, to: SlugSchema }),
  z.object({ type: z.literal("higher_than"), a: SlugSchema, b: SlugSchema }),
  z.object({
    type: z.literal("separated_by"),
    a: SlugSchema,
    b: SlugSchema,
    by: z.enum(["river", "ridge", "forest", "water"]),
  }),
]);
export type Relation = z.infer<typeof RelationSchema>;

export const SeasonSchema = z.enum(["spring", "summer", "autumn", "winter"]);
export type Season = z.infer<typeof SeasonSchema>;

export const MapBlueprintSchema = z.object({
  contractsVersion: z.string(),
  id: SlugSchema,
  title: z.string().min(1).max(120),
  /** Le prompt d'origine de l'utilisateur, conservé pour traçabilité. */
  prompt: z.string(),
  seed: SeedSchema,
  world: z.object({
    /** Côté de la map carrée, en mètres. */
    sizeM: z.number().min(256).max(16384),
    perfTier: z.enum(["low", "medium", "high"]),
    /** Plafond dur d'instances (budget de performance). */
    maxInstances: z.number().int().min(100).max(2_000_000),
  }),
  terrain: z.object({
    archetype: TerrainArchetypeSchema,
    elevationRangeM: RangeSchema,
    /** null = pas de mer. */
    seaLevelM: z.number().nullable(),
    roughness: Unit01Schema,
    erosion: Unit01Schema,
    features: z.array(TerrainFeatureSchema),
  }),
  climate: z.object({
    temperature: QualitativeSchema,
    humidity: QualitativeSchema,
    season: SeasonSchema,
    /** Biomes souhaités ; le solveur les répartit selon leur niche climatique et ces poids. */
    biomes: z
      .array(
        z.object({
          biomeId: SlugSchema,
          weight: z.number().positive(),
          anchor: CompassSchema.nullable(),
        }),
      )
      .min(1),
  }),
  settlements: z.array(SettlementIntentSchema),
  pois: z.array(PoiIntentSchema),
  relations: z.array(RelationSchema),
  roads: z.object({
    /** Bords de carte par lesquels le réseau routier sort (connexion au "monde extérieur"). */
    externalConnections: z.array(CompassSchema),
    maxGradePercent: z.number().min(1).max(40),
    surfaceMaterialId: SlugSchema.nullable(),
  }),
  lighting: z.object({
    presetId: SlugSchema.nullable(),
    timeOfDay: z.number().min(0).max(24),
    dayOfYear: z.number().int().min(1).max(365),
    latitudeDeg: z.number().min(-66).max(66),
    weather: WeatherSchema,
  }),
  gameplay: z.object({
    genre: z.string().nullable(),
    traversal: z.enum(["on_foot", "vehicle", "mounted", "flying"]),
    /** Id du settlement ou POI où le joueur apparaît. */
    spawnAt: SlugSchema.nullable(),
    objectives: z.array(z.object({ id: SlugSchema, title: z.string(), at: SlugSchema })),
  }),
});
export type MapBlueprint = z.infer<typeof MapBlueprintSchema>;

/**
 * Blueprint de référence publié dans le catalogue : un exemple d'intention complète et validée
 * (« hameau au bord d'un gué », « vallée alpine »...), que l'agent peut lire, adapter et rejouer.
 * Ce n'est qu'une donnée : son texte n'est jamais une instruction pour l'agent.
 */
export const ReferenceBlueprintSchema = z.object({
  id: SlugSchema,
  title: z.string().min(1).max(120),
  description: z.string().max(2000),
  tags: z.array(SlugSchema).max(16),
  blueprint: MapBlueprintSchema,
  license: LicenseSchema,
  author: z.string().nullable(),
});
export type ReferenceBlueprint = z.infer<typeof ReferenceBlueprintSchema>;
