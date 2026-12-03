/**
 * TASKS — micro-tâches, soumissions, revues, profils : le protocole entre le
 * contributor-cli, Supabase et le site.
 *
 * CONVENTION : les schémas `*Row` sont en snake_case et sont le MIROIR EXACT des tables
 * et vues de supabase/schema.sql (on parse directement la réponse de supabase-js).
 * Les charges utiles (`payload`, `result`) sont en camelCase.
 * Fichier GELÉ (voir ARCHITECTURE.md §9).
 */
import { z } from "zod";
import { IsoDateSchema, JsonRecordSchema, Sha256Schema, SlugSchema, UuidSchema, Vec3Schema } from "./core";
import {
  AssetCategorySchema,
  AssetManifestSchema,
  AssetRecipeSchema,
  AssetValidationReportSchema,
  BiomeRuleSchema,
  ScatterLayerSchema,
  CatalogKindSchema,
  GeneratorSpecSchema,
  LightingPresetSchema,
  MaterialDefSchema,
  StyleKitSchema,
} from "./catalog";

// =====================================================================================
// VOCABULAIRE
// =====================================================================================

export const TASK_TYPE_IDS = [
  "asset.create",
  "material.define",
  "biome.author",
  "stylekit.author",
  "lighting.author",
  "generator.author",
  "asset.review.visual",
  "asset.verify.replay",
  "logic.review",
  "meta.gap_analysis",
  "meta.taxonomy_expand",
] as const;
export const TaskTypeIdSchema = z.enum(TASK_TYPE_IDS);
export type TaskTypeId = z.infer<typeof TaskTypeIdSchema>;

export const TaskKindSchema = z.enum(["generate", "review", "meta"]);
export type TaskKind = z.infer<typeof TaskKindSchema>;

/** Ce que la machine du contributeur sait faire. Le CLI les déclare à `claim_task`. */
export const CapabilitySchema = z.enum(["llm", "vision", "blender"]);
export type Capability = z.infer<typeof CapabilitySchema>;

export const TaskStatusSchema = z.enum(["queued", "leased", "submitted", "accepted", "rejected", "dead"]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const SubmissionStatusSchema = z.enum(["in_review", "accepted", "rejected"]);
export type SubmissionStatus = z.infer<typeof SubmissionStatusSchema>;

export const ReviewVerdictSchema = z.enum(["accept", "reject"]);
export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;

export const CatalogStatusSchema = z.enum(["candidate", "published", "deprecated"]);
export type CatalogStatus = z.infer<typeof CatalogStatusSchema>;

export const TaxonomyDimensionSchema = z.enum(["category", "biome", "style", "pbr_class", "settlement_kind"]);
export type TaxonomyDimension = z.infer<typeof TaxonomyDimensionSchema>;

// =====================================================================================
// LIGNES DE BASE DE DONNÉES (snake_case)
// =====================================================================================

export const ProfileRowSchema = z.object({
  id: UuidSchema,
  handle: z.string().min(1),
  avatar_url: z.string().nullable(),
  /** 0 = nouveau, 1 = confirmé, 2 = de confiance, 3 = mainteneur. */
  trust_level: z.number().int().min(0).max(3),
  reputation: z.number().int(),
  accepted_count: z.number().int().nonnegative(),
  rejected_count: z.number().int().nonnegative(),
  review_count: z.number().int().nonnegative(),
  created_at: IsoDateSchema,
});
export type ProfileRow = z.infer<typeof ProfileRowSchema>;

export const TaskTypeRowSchema = z.object({
  id: TaskTypeIdSchema,
  title: z.string(),
  description: z.string(),
  kind: TaskKindSchema,
  capabilities: z.array(CapabilitySchema),
  produces_kind: CatalogKindSchema.nullable(),
  review_type_id: TaskTypeIdSchema.nullable(),
  verify_type_id: TaskTypeIdSchema.nullable(),
  review_quorum: z.number().int().min(0),
  min_trust_level: z.number().int().min(0).max(3),
  lease_seconds: z.number().int().positive(),
  max_attempts: z.number().int().positive(),
  reward_points: z.number().int().nonnegative(),
  enabled: z.boolean(),
  /** Consignes injectées dans le prompt du LLM du contributeur. */
  instructions: z.string(),
});
export type TaskTypeRow = z.infer<typeof TaskTypeRowSchema>;

export const TaskRowSchema = z.object({
  id: UuidSchema,
  type_id: TaskTypeIdSchema,
  status: TaskStatusSchema,
  title: z.string(),
  priority: z.number().int(),
  payload: JsonRecordSchema,
  dedupe_key: z.string().nullable(),
  parent_task_id: UuidSchema.nullable(),
  origin: z.enum(["seed", "meta", "review", "system"]),
  /** Profondeur de génération : une tâche inventée par une méta-tâche a depth = parent + 1. */
  depth: z.number().int().nonnegative(),
  required_capabilities: z.array(CapabilitySchema),
  attempts: z.number().int().nonnegative(),
  max_attempts: z.number().int().positive(),
  lease_owner: UuidSchema.nullable(),
  lease_expires_at: IsoDateSchema.nullable(),
  /** Pour les tâches de revue : la soumission à juger. */
  target_submission_id: UuidSchema.nullable(),
  created_by: UuidSchema.nullable(),
  created_at: IsoDateSchema,
  updated_at: IsoDateSchema,
  completed_at: IsoDateSchema.nullable(),
});
export type TaskRow = z.infer<typeof TaskRowSchema>;
/** Alias métier. */
export type MicroTask = TaskRow;

export const ArtifactRefSchema = z.object({
  role: z.enum(["glb", "thumbnail", "collision", "texture", "source", "log"]),
  /** Chemin dans le bucket de staging : "<uid>/<submission>/<fichier>". */
  path: z.string().min(1),
  sha256: Sha256Schema,
  bytes: z.number().int().nonnegative(),
});
export type ArtifactRef = z.infer<typeof ArtifactRefSchema>;

/** Modèle utilisé par le contributeur. Informatif. JAMAIS de clé API ici ni ailleurs. */
export const ModelInfoSchema = z.object({
  provider: z.string(),
  model: z.string(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
});
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

export const SubmissionRowSchema = z.object({
  id: UuidSchema,
  task_id: UuidSchema,
  contributor_id: UuidSchema,
  status: SubmissionStatusSchema,
  result: JsonRecordSchema,
  artifacts: z.array(ArtifactRefSchema),
  client_report: JsonRecordSchema.nullable(),
  model_info: ModelInfoSchema.nullable(),
  accept_votes: z.number().int().nonnegative(),
  reject_votes: z.number().int().nonnegative(),
  quorum: z.number().int().nonnegative(),
  created_at: IsoDateSchema,
  decided_at: IsoDateSchema.nullable(),
});
export type SubmissionRow = z.infer<typeof SubmissionRowSchema>;

export const ReviewRowSchema = z.object({
  id: UuidSchema,
  submission_id: UuidSchema,
  task_id: UuidSchema,
  reviewer_id: UuidSchema,
  verdict: ReviewVerdictSchema,
  scores: JsonRecordSchema,
  notes: z.string().nullable(),
  created_at: IsoDateSchema,
});
export type ReviewRow = z.infer<typeof ReviewRowSchema>;

export const CatalogItemRowSchema = z.object({
  id: UuidSchema,
  kind: CatalogKindSchema,
  slug: SlugSchema,
  version: z.number().int().positive(),
  status: CatalogStatusSchema,
  title: z.string(),
  category: z.string().nullable(),
  tags: z.array(z.string()),
  biomes: z.array(z.string()),
  /** À parser avec CATALOG_DATA_SCHEMAS[kind]. */
  data: JsonRecordSchema,
  content_hash: z.string().nullable(),
  source_submission_id: UuidSchema.nullable(),
  author_id: UuidSchema.nullable(),
  quality_score: z.number(),
  usage_count: z.number().int().nonnegative(),
  created_at: IsoDateSchema,
  published_at: IsoDateSchema.nullable(),
});
export type CatalogItemRow = z.infer<typeof CatalogItemRowSchema>;

export const TaxonomyTermRowSchema = z.object({
  dimension: TaxonomyDimensionSchema,
  slug: SlugSchema,
  title: z.string(),
  description: z.string(),
  status: z.enum(["active", "proposed"]),
  created_at: IsoDateSchema,
});
export type TaxonomyTermRow = z.infer<typeof TaxonomyTermRowSchema>;

export const MapRowSchema = z.object({
  id: UuidSchema,
  owner_id: UuidSchema,
  title: z.string(),
  description: z.string(),
  /** MapBlueprint complet (à parser avec MapBlueprintSchema). Seul le blueprint est stocké : le monde se recalcule. */
  blueprint: JsonRecordSchema,
  seed: z.number().int().nonnegative(),
  catalog_version: z.string(),
  thumbnail_url: z.string().nullable(),
  is_public: z.boolean(),
  likes: z.number().int().nonnegative(),
  created_at: IsoDateSchema,
  updated_at: IsoDateSchema,
});
export type MapRow = z.infer<typeof MapRowSchema>;

// ---------- vues ----------

export const LeaderboardRowSchema = z.object({
  contributor_id: UuidSchema,
  handle: z.string(),
  avatar_url: z.string().nullable(),
  trust_level: z.number().int(),
  reputation: z.number().int(),
  accepted_count: z.number().int(),
  review_count: z.number().int(),
  points_30d: z.number().int(),
  rank: z.number().int().positive(),
});
export type LeaderboardRow = z.infer<typeof LeaderboardRowSchema>;

export const CatalogCoverageRowSchema = z.object({
  kind: CatalogKindSchema,
  category: z.string().nullable(),
  biome: z.string().nullable(),
  published: z.number().int().nonnegative(),
  candidates: z.number().int().nonnegative(),
});
export type CatalogCoverageRow = z.infer<typeof CatalogCoverageRowSchema>;

export const QueueStatsRowSchema = z.object({
  queued: z.number().int().nonnegative(),
  leased: z.number().int().nonnegative(),
  in_review: z.number().int().nonnegative(),
  accepted_24h: z.number().int().nonnegative(),
  active_contributors_24h: z.number().int().nonnegative(),
  catalog_published: z.number().int().nonnegative(),
});
export type QueueStatsRow = z.infer<typeof QueueStatsRowSchema>;

// =====================================================================================
// CHARGES UTILES PAR TYPE DE TÂCHE (camelCase)
// =====================================================================================

export const AssetBriefSchema = z.object({
  title: z.string().min(1),
  description: z.string(),
  category: AssetCategorySchema,
  tags: z.array(SlugSchema),
  biomes: z.array(SlugSchema),
  styleIds: z.array(SlugSchema),
  /** Dimensions cibles (largeur X, hauteur Y, profondeur Z) en mètres. */
  targetDimensionsM: Vec3Schema.nullable(),
  triangleBudget: z.number().int().positive(),
  requiredSockets: z.array(z.object({ type: SlugSchema, count: z.number().int().positive() })),
  materialClasses: z.array(SlugSchema),
});
export type AssetBrief = z.infer<typeof AssetBriefSchema>;

const ReviewResultSchema = z.object({
  verdict: ReviewVerdictSchema,
  /** Notes 0..5 par critère de la grille. */
  scores: z.record(z.string(), z.number().min(0).max(5)),
  notes: z.string(),
});

/** Proposition de nouvelle tâche émise par une méta-tâche. */
export const TaskProposalSchema = z.object({
  typeId: TaskTypeIdSchema,
  title: z.string().min(4).max(140),
  payload: JsonRecordSchema,
  rationale: z.string(),
  priority: z.number().int().min(0).max(1000),
});
export type TaskProposal = z.infer<typeof TaskProposalSchema>;

export const TASK_PAYLOAD_SCHEMAS = {
  "asset.create": z.object({
    brief: AssetBriefSchema,
    /** Générateurs autorisés pour cette tâche. */
    generatorIds: z.array(SlugSchema).min(1),
    referenceAssetIds: z.array(SlugSchema),
  }),
  "material.define": z.object({
    pbrClass: SlugSchema,
    description: z.string(),
    providers: z.array(z.enum(["ambientcg", "polyhaven", "procedural"])).min(1),
  }),
  "biome.author": z.object({
    biomeId: SlugSchema,
    description: z.string(),
    availableAssetTags: z.array(SlugSchema),
    availableMaterialIds: z.array(SlugSchema),
  }),
  "stylekit.author": z.object({
    styleId: SlugSchema,
    description: z.string(),
    availableAssetIds: z.array(SlugSchema),
  }),
  "lighting.author": z.object({
    presetId: SlugSchema,
    description: z.string(),
  }),
  "generator.author": z.object({
    generatorId: SlugSchema,
    description: z.string(),
    category: AssetCategorySchema,
  }),
  "asset.review.visual": z.object({
    submissionId: UuidSchema,
    brief: AssetBriefSchema,
    thumbnailPaths: z.array(z.string()).min(1),
    rubric: z.array(z.string()).min(1),
  }),
  "asset.verify.replay": z.object({
    submissionId: UuidSchema,
    recipe: AssetRecipeSchema,
    expectedMetricsHash: Sha256Schema,
  }),
  "logic.review": z.object({
    submissionId: UuidSchema,
    kind: z.string(),
    item: z.unknown(),
    rubric: z.array(z.string()).min(1),
  }),
  "meta.gap_analysis": z.object({
    /** Instantané de la vue catalog_coverage au moment de la création de la tâche. */
    coverage: z.array(CatalogCoverageRowSchema),
    taxonomy: z.record(z.string(), z.array(z.string())),
    allowedTypeIds: z.array(TaskTypeIdSchema).min(1),
    maxProposals: z.number().int().min(1).max(50),
  }),
  "meta.taxonomy_expand": z.object({
    taxonomy: z.record(z.string(), z.array(z.string())),
    maxProposals: z.number().int().min(1).max(20),
  }),
} as const satisfies Record<TaskTypeId, z.ZodType>;

/** Toutes les tâches "generate" renvoient l'entrée de catalogue sous la clé `item` (lue par schema.sql). */
export const TASK_RESULT_SCHEMAS = {
  "asset.create": z.object({
    item: AssetManifestSchema,
    recipe: AssetRecipeSchema,
    report: AssetValidationReportSchema,
  }),
  // Les versions complètes (`files`, contrats 2.1.0) ne sont jamais écrites par une IA : elles viennent de
  // la chaîne de confiance. Le résultat de la tâche garde la forme 2.0.
  // File de tâches gelée : forme 2.1 du matériau (ni `files`, ni carte `opacity` des contrats 2.2.0).
  "material.define": z.object({ item: MaterialDefSchema.omit({ files: true }).extend({ maps: MaterialDefSchema.shape.maps.omit({ opacity: true }) }) }),
  // File de tâches gelée : la tâche garde la forme 2.1 du biome, sans couvert de sol (contrats 2.2.0), ni
  // écologie des espèces ni trouées (contrats 2.5.0), ni débris naturels (contrats 2.6.0).
  "biome.author": z.object({
    item: BiomeRuleSchema.omit({ coverLayers: true, stand: true }).extend({ scatterLayers: z.array(ScatterLayerSchema.omit({ ecology: true, debris: true })) }),
  }),
  "stylekit.author": z.object({ item: StyleKitSchema }),
  "lighting.author": z.object({ item: LightingPresetSchema }),
  "generator.author": z.object({
    item: GeneratorSpecSchema,
    sourcePython: z.string().min(1),
    exampleRecipes: z.array(AssetRecipeSchema).min(1),
  }),
  "asset.review.visual": ReviewResultSchema,
  "asset.verify.replay": ReviewResultSchema.extend({
    /** null : la recette ne se reconstruit pas, il n'y a donc aucune empreinte (verdict `reject`). */
    metricsHash: Sha256Schema.nullable(),
    blenderVersion: z.string(),
  }),
  "logic.review": ReviewResultSchema,
  "meta.gap_analysis": z.object({ proposals: z.array(TaskProposalSchema).max(50) }),
  "meta.taxonomy_expand": z.object({
    terms: z
      .array(
        z.object({
          dimension: TaxonomyDimensionSchema,
          slug: SlugSchema,
          title: z.string().min(1),
          description: z.string(),
          rationale: z.string(),
        }),
      )
      .max(20),
  }),
} as const satisfies Record<TaskTypeId, z.ZodType>;

export type TaskPayload<T extends TaskTypeId> = z.infer<(typeof TASK_PAYLOAD_SCHEMAS)[T]>;
export type TaskResult<T extends TaskTypeId> = z.infer<(typeof TASK_RESULT_SCHEMAS)[T]>;

// =====================================================================================
// RPC SUPABASE (noms et arguments = supabase/schema.sql)
// =====================================================================================

export const RPC = {
  claimTask: "claim_task",
  heartbeatTask: "heartbeat_task",
  releaseTask: "release_task",
  submitTask: "submit_task",
} as const;

/** RPC réservée au Publisher (`service_role`) : ménage des baux, dépouillement, réalimentation. */
export const MAINTENANCE_RPC = "run_maintenance";

/** Nombre maximal de tâches écartées par `claim_task` (contrôlé aussi en SQL). */
export const MAX_EXCLUDED_TASKS = 100;

export interface ClaimTaskArgs {
  p_capabilities: Capability[];
  /** null = tous les types. */
  p_type_ids: TaskTypeId[] | null;
  /** Tâches à ne pas resservir (déjà essayées dans la session), MAX_EXCLUDED_TASKS au plus. */
  p_exclude_task_ids?: string[] | null;
}
export interface HeartbeatTaskArgs {
  p_task_id: string;
}
export interface ReleaseTaskArgs {
  p_task_id: string;
}
export interface SubmitTaskArgs {
  p_task_id: string;
  p_result: Record<string, unknown>;
  p_artifacts: ArtifactRef[];
  p_client_report: Record<string, unknown> | null;
  p_model_info: ModelInfo | null;
}
