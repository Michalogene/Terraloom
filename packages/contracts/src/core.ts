/**
 * CORE — primitives partagées et conventions d'espace.
 * Fichier GELÉ (voir ARCHITECTURE.md §9). Ne pas modifier en session parallèle.
 */
import { z } from "zod";

/** Toujours importer `z` depuis @terraloom/contracts (une seule instance de Zod dans tout le dépôt). */
export { z };

export const CONTRACTS_VERSION = "2.5.0" as const;

/**
 * ESPACE MONDE CANONIQUE (identique à glTF 2.0 et Three.js) :
 *  - main droite, +Y vers le haut, 1 unité = 1 mètre
 *  - Nord = -Z, Est = +X, Sud = +Z, Ouest = -X
 *  - origine (0,0,0) au centre de la map ; le terrain couvre [-sizeM/2, +sizeM/2] en X et Z
 *  - rotations : quaternions [x, y, z, w] ; lacet (yaw) = rotation autour de +Y
 *  - azimut solaire : 0° = Nord, sens horaire vu du dessus (90° = Est)
 * Dans Blender les assets sont modélisés en Z-up (pivot à la base, Z=0) ; l'export glTF
 * les convertit en Y-up (pivot à Y=0). Les importeurs moteur convertissent depuis cet espace.
 */
export const WORLD_SPACE = {
  handedness: "right",
  up: "+Y",
  north: "-Z",
  east: "+X",
  unit: "meter",
  origin: "map-center",
  quaternionOrder: "xyzw",
} as const;

// ---------- scalaires ----------

/** Identifiant lisible : minuscules, chiffres, séparateurs . _ - (ex. "veg.tree.oak_a"). */
export const SlugSchema = z
  .string()
  .min(2)
  .max(96)
  .regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/, "slug invalide (minuscules, chiffres, . _ -)");
export type Slug = z.infer<typeof SlugSchema>;

export const UuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "uuid invalide");
export type Uuid = z.infer<typeof UuidSchema>;

export const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, "sha256 hexadécimal attendu");
export type Sha256 = z.infer<typeof Sha256Schema>;

/** Horodatage ISO 8601 (format renvoyé par Supabase/PostgREST). */
export const IsoDateSchema = z.string().min(10);
export type IsoDate = z.infer<typeof IsoDateSchema>;

/** Graine déterministe : entier non signé 32 bits. */
export const SeedSchema = z.number().int().min(0).max(0xffffffff);
export type Seed = z.infer<typeof SeedSchema>;

export const Unit01Schema = z.number().min(0).max(1);

// ---------- vecteurs ----------

export const Vec2Schema = z.tuple([z.number(), z.number()]);
export type Vec2 = z.infer<typeof Vec2Schema>;

export const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
export type Vec3 = z.infer<typeof Vec3Schema>;

/** Quaternion unitaire [x, y, z, w]. */
export const QuatSchema = z.tuple([z.number(), z.number(), z.number(), z.number()]);
export type Quat = z.infer<typeof QuatSchema>;

/** Couleur RGB LINÉAIRE (pas sRGB), composantes 0..1. */
export const ColorSchema = z.tuple([Unit01Schema, Unit01Schema, Unit01Schema]);
export type Color = z.infer<typeof ColorSchema>;

export const RangeSchema = z
  .tuple([z.number(), z.number()])
  .refine(([a, b]) => a <= b, "intervalle [min, max] avec min <= max attendu");
export type Range = z.infer<typeof RangeSchema>;

export const AabbSchema = z.object({ min: Vec3Schema, max: Vec3Schema });
export type Aabb = z.infer<typeof AabbSchema>;

// ---------- vocabulaire transverse ----------

/**
 * Seule licence acceptée pour le CONTENU du catalogue (ARCHITECTURE.md §7.1) : domaine public, aucune
 * attribution à transporter jusqu'au jeu. Le code, lui, est sous Apache-2.0 et n'entre pas dans ce champ.
 */
export const LicenseSchema = z.enum(["CC0-1.0"]);
export type License = z.infer<typeof LicenseSchema>;

/** Météo d'une ambiance ou d'une intention (partagée par le catalogue, le blueprint et la solution). */
export const WeatherSchema = z.enum(["clear", "partly_cloudy", "overcast", "fog", "rain", "storm", "snow"]);
export type Weather = z.infer<typeof WeatherSchema>;

export const CompassSchema = z.enum([
  "center",
  "north",
  "north_east",
  "east",
  "south_east",
  "south",
  "south_west",
  "west",
  "north_west",
]);
export type Compass = z.infer<typeof CompassSchema>;

/** Échelle qualitative : l'IA exprime une intention, jamais une coordonnée. */
export const QualitativeSchema = z.enum(["very_low", "low", "medium", "high", "very_high"]);
export type Qualitative = z.infer<typeof QualitativeSchema>;

export const JsonRecordSchema = z.record(z.string(), z.unknown());
export type JsonRecord = z.infer<typeof JsonRecordSchema>;

/** Problème de validation renvoyé par les helpers (jamais d'exception pour une donnée invalide). */
export interface ContractIssue {
  path: string;
  code: string;
  message: string;
}
