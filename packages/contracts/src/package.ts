/**
 * WORLD PACKAGE — format universel d'export sur disque (dossier ou zip `.tlw`).
 * Un petit manifeste JSON + des tampons binaires bruts. Les importeurs moteur lisent
 * les tampons d'un seul bloc (aucun parsing par objet) => import en secondes.
 *
 *   world.json                 ce manifeste
 *   terrain/height.r16         hauteurs uint16 little-endian, resolution², normalisées [minHeightM, maxHeightM]
 *   terrain/splat_0.png        poids des couches 0..3 (RGBA), splat_1.png pour 4..7
 *   terrain/cover_0.png        densité du couvert de sol (RGBA = COVER_CHANNELS) [format 2.1, facultatif]
 *   terrain/masks_N.png        masques du relief, 4 canaux de TERRAIN_MASK_CHANNELS par image [format 2.2, facultatif]
 *   instances/chunk_X_Z.bin    transforms float32 LE (TRS_F32_10) de tous les lots du chunk, puis teintes
 *   assets/<id>/lodN.glb       maillages (ou URL distantes mises en cache par sha256)
 *   assets/<id>/imposter_*.png atlas de l'imposteur (baseColor, normal)
 *   materials/<id>/*.png       textures PBR (baseColor, normal, orm)
 *
 * Fichier GELÉ (voir ARCHITECTURE.md §9).
 */
import { z } from "zod";
import { AabbSchema, RangeSchema, SeedSchema, Sha256Schema, SlugSchema, Unit01Schema, Vec3Schema } from "./core";
import { AssetImposterSchema, CollisionSchema, CoverChannelSchema, MaterialDefSchema, ProxyShapeSchema, UvModeSchema } from "./catalog";
import {
  INSTANCE_LAYOUT,
  TerrainMaskChannelSchema,
  InstanceLayerSchema,
  LightingRigSchema,
  ResolvedPoiSchema,
  ResolvedSettlementSchema,
  RoadNetworkSchema,
  WaterSchema,
} from "./world";

export const WORLD_PACKAGE_FORMAT = "terraloom.world" as const;
/**
 * Version écrite. [format 2.1 : `terrain.cover` facultatif ; format 2.2 : `terrain.masks` facultatif ;
 * format 2.3 : `instanceBatches[].surfaceByteOffset` facultatif]
 */
export const WORLD_PACKAGE_FORMAT_VERSION = "2.3" as const;
/** Versions lisibles : une version mineure n'ajoute que des champs facultatifs. */
export const WORLD_PACKAGE_READABLE_FORMAT_VERSIONS = ["2.0", "2.1", "2.2", "2.3"] as const;
export const WORLD_PACKAGE_MANIFEST_NAME = "world.json" as const;

export const ExportTargetSchema = z.enum(["godot", "unity", "unreal", "generic"]);
export type ExportTarget = z.infer<typeof ExportTargetSchema>;

export const PackageBufferSchema = z.object({
  id: SlugSchema,
  /** Chemin relatif au manifeste. */
  uri: z.string().min(1),
  byteLength: z.number().int().nonnegative(),
  sha256: Sha256Schema.nullable(),
});
export type PackageBuffer = z.infer<typeof PackageBufferSchema>;

export const PackageAssetSchema = z.object({
  id: SlugSchema,
  lods: z.array(
    z.object({
      level: z.number().int().min(0),
      /** Chemin relatif OU URL absolue (alors mise en cache par l'importeur). */
      uri: z.string().min(1),
      triangles: z.number().int().nonnegative(),
      minScreenHeight: z.number().min(0).max(1),
      sha256: Sha256Schema.nullable(),
    }),
  ),
  /**
   * Dernier niveau de détail (voir `AssetImposterSchema`) ; ses URI sont, comme celles des LOD, relatives
   * au manifeste OU absolues. null : la chaîne s'arrête au dernier LOD maillé.
   */
  imposter: AssetImposterSchema.nullable(),
  collision: CollisionSchema,
  bounds: AabbSchema,
  /** Formes de remplacement quand aucun LOD n'est disponible (au lieu de la boîte englobante). */
  proxy: z.array(ProxyShapeSchema).max(8),
  /**
   * Liaison définitive emplacement -> matériau (résolue par le solveur selon style/biome), avec la
   * convention UV de l'emplacement : `metric` applique l'échelle 1 / tilingM, `atlas` aucune.
   */
  materialBindings: z.array(z.object({ slot: SlugSchema, materialId: SlugSchema, uvMode: UvModeSchema })),
  castShadows: z.boolean(),
});
export type PackageAsset = z.infer<typeof PackageAssetSchema>;

export const PackageInstanceBatchSchema = z.object({
  /** Index dans `assets`. */
  assetIndex: z.number().int().nonnegative(),
  chunk: z.tuple([z.number().int(), z.number().int()]),
  layer: InstanceLayerSchema,
  count: z.number().int().positive(),
  layout: z.literal(INSTANCE_LAYOUT),
  buffer: SlugSchema,
  byteOffset: z.number().int().nonnegative(),
  /** Teintes RGBA8 optionnelles (count × 4 octets) dans le même tampon. */
  tintsByteOffset: z.number().int().nonnegative().nullable(),
  /**
   * État de surface par instance (`INSTANCE_SURFACE_LAYOUT` : mousse, altération, humidité ; count × 4 octets) dans le
   * même tampon, ou null [format 2.3, facultatif]. Un importeur qui ne le lit pas l'ignore.
   */
  surfaceByteOffset: z.number().int().nonnegative().nullable().optional(),
  /** Boîte englobante monde du lot (culling par chunk). */
  bounds: AabbSchema,
  castShadows: z.boolean(),
  collision: z.boolean(),
});
export type PackageInstanceBatch = z.infer<typeof PackageInstanceBatchSchema>;

export const WorldPackageManifestSchema = z.object({
  format: z.literal(WORLD_PACKAGE_FORMAT),
  formatVersion: z.enum(WORLD_PACKAGE_READABLE_FORMAT_VERSIONS),
  contractsVersion: z.string(),
  generator: z.object({ name: z.string(), version: z.string() }),
  /** Rappel de l'espace canonique : les importeurs convertissent DEPUIS cet espace. */
  space: z.object({
    handedness: z.literal("right"),
    up: z.literal("+Y"),
    north: z.literal("-Z"),
    unit: z.literal("meter"),
  }),
  world: z.object({
    id: SlugSchema,
    title: z.string(),
    seed: SeedSchema,
    sizeM: z.number().positive(),
    chunkSizeM: z.number().positive(),
    minY: z.number(),
    maxY: z.number(),
    totalInstances: z.number().int().nonnegative(),
  }),
  buffers: z.array(PackageBufferSchema),
  terrain: z.object({
    resolution: z.number().int().min(3),
    sizeM: z.number().positive(),
    minHeightM: z.number(),
    maxHeightM: z.number(),
    seaLevelM: z.number().nullable(),
    heightmap: z.object({ uri: z.string(), encoding: z.literal("r16-le") }),
    layers: z.array(z.object({ materialId: SlugSchema, tilingM: z.number().positive() })),
    splatResolution: z.number().int().min(2),
    /** Une image RGBA par groupe de 4 couches. */
    splatmaps: z.array(z.object({ uri: z.string(), layerIndices: z.array(z.number().int().nonnegative()).max(4) })),
    /**
     * Couvert de sol 3D : image RGBA `resolution`², canal k = densité du canal COVER_CHANNELS[k]
     * (0..255, rapportée à `densityPerM2`). Chaque asset est un `id` de `assets`, avec son placement
     * (échelle, alignement sur la pente, enfoncement : `PlacementProfile`) ; le moteur pose les
     * individus autour de la caméra. Absent : aucun couvert. [format 2.1, facultatif]
     */
    cover: z
      .object({
        uri: z.string().min(1),
        resolution: z.number().int().min(2),
        layers: z
          .array(
            z.object({
              channel: CoverChannelSchema,
              densityPerM2: z.number().positive().max(64),
              assets: z
                .array(z.object({ id: SlugSchema, scaleRange: RangeSchema, alignToSlope: Unit01Schema, sinkDepthM: z.number().min(0) }))
                .min(1)
                .max(4),
            }),
          )
          .max(4),
      })
      .optional(),
    /**
     * Masques du relief : images RGBA `resolution`² (même grille que la carte de hauteur, première ligne = bord
     * Nord, données linéaires), quatre canaux nommés par image, codés comme `Terrain.masks` (voir
     * `TERRAIN_MASK_CHANNELS` et `decodeTerrainMask`). Absent : aucun masque. [format 2.2, facultatif]
     */
    masks: z
      .object({
        resolution: z.number().int().min(2),
        maps: z.array(z.object({ uri: z.string().min(1), channels: z.array(TerrainMaskChannelSchema).min(1).max(4) })).min(1).max(2),
      })
      .optional(),
  }),
  assets: z.array(PackageAssetSchema),
  materials: z.array(MaterialDefSchema),
  instanceBatches: z.array(PackageInstanceBatchSchema),
  roads: RoadNetworkSchema,
  water: WaterSchema,
  settlements: z.array(ResolvedSettlementSchema),
  pois: z.array(ResolvedPoiSchema),
  lighting: LightingRigSchema,
  gameplay: z.object({
    spawnPoints: z.array(z.object({ id: SlugSchema, position: Vec3Schema, yawDeg: z.number() })),
    objectives: z.array(z.object({ id: SlugSchema, title: z.string(), position: Vec3Schema })),
  }),
});
export type WorldPackageManifest = z.infer<typeof WorldPackageManifestSchema>;

/** Fichier produit par un exporteur (chemin relatif à la racine du paquet). */
export interface ExportedFile {
  path: string;
  data: Uint8Array;
}
