/**
 * Exécuteurs par type de tâche (jalon C17) : un par `TaskTypeId`, et leur assemblage selon ce que
 * la machine sait faire (IA de texte, IA de vision, Blender épinglé).
 */
import { randomUUID } from "node:crypto";
import { TASK_TYPE_IDS } from "@terraloom/contracts";
import type { Capability, TaskTypeId, TaskTypeRow } from "@terraloom/contracts";
import type { Clock, ExecutorRegistry, TaskExecutor } from "../loop";
import type { AiProvider } from "../providers";
import type { Backend } from "../supabase";
import { assetCreateExecutor, replayExecutor } from "./assets";
import { DEFAULT_EXECUTOR_LIMITS } from "./core";
import type { BlenderToolkit, ExecutorLimits, ExecutorServices } from "./core";
import { generatorExecutor } from "./generator";
import { materialExecutor } from "./material";
import { gapAnalysisExecutor, taxonomyExecutor } from "./meta";
import { logicReviewExecutor, visualReviewExecutor } from "./review";
import { biomeExecutor, lightingExecutor, styleKitExecutor } from "./rules";
import { createTextureSources } from "./texture-sources";
import type { TextureSources } from "./texture-sources";

export {
  AI_TYPES,
  BLENDER_TYPES,
  DEFAULT_EXECUTOR_LIMITS,
  MAX_RESULT_BYTES,
  RepairExhausted,
  TaskDeclined,
  VISION_TYPES,
  askStructured,
  dataBlock,
  defineExecutor,
  estimateJsonbBytes,
  hexToLinear,
  outcomeOfError,
  slugOf,
  trigramSimilarity,
} from "./core";
export type { BlenderToolkit, BuildRequest, BuiltAsset, CheckResult, ExecutorContext, ExecutorLimits, ExecutorOutput, ExecutorServices, StructuredRequest, StructuredResult } from "./core";
export { createBlenderToolkit, isPinnedBlender } from "./blender";
export { NO_METRICS_HASH, assetIdFor, briefIssues, uploadArtifacts } from "./assets";
export {
  ExpressionError,
  GeneratorTemplateSchema,
  TemplateDraftSchema,
  evaluateExpression,
  generatorSpecOf,
  instantiate,
  moduleNameOf,
  renderSource,
  templateIssues,
  templateOf,
  trialSets,
  verifySource,
} from "./generator-template";
export type { GeneratorTemplate, TemplateDraft, Trial } from "./generator-template";
export { setupExecutors } from "./setup";
export type { ExecutorSetup, ExecutorSetupDeps, ExecutorSetupRequest, SetupNote } from "./setup";
export { materialIssues } from "./material";
export { PROPOSABLE_TYPES, catalogFacts, generatorsFor, proposalOf, termIssues } from "./meta";
export { verdictOf } from "./review";
export { WEATHER_LIMITS, biomeIssues, lightingIssues, maxDensityPerHa, styleKitIssues } from "./rules";
export { TextureSourceError, createTextureSources } from "./texture-sources";
export type { TextureCandidate, TextureSources } from "./texture-sources";

const FACTORIES: Readonly<Record<TaskTypeId, (services: ExecutorServices) => TaskExecutor>> = {
  "asset.create": assetCreateExecutor,
  "material.define": materialExecutor,
  "biome.author": biomeExecutor,
  "stylekit.author": styleKitExecutor,
  "lighting.author": lightingExecutor,
  "generator.author": generatorExecutor,
  "asset.review.visual": visualReviewExecutor,
  "asset.verify.replay": replayExecutor,
  "logic.review": logicReviewExecutor,
  "meta.gap_analysis": gapAnalysisExecutor,
  "meta.taxonomy_expand": taxonomyExecutor,
};

/** Capacités exigées par chaque exécuteur (miroir de `task_types.capabilities`). */
export const EXECUTOR_CAPABILITIES: Readonly<Record<TaskTypeId, readonly Capability[]>> = {
  "asset.create": ["llm", "blender"],
  "material.define": ["llm"],
  "biome.author": ["llm"],
  "stylekit.author": ["llm"],
  "lighting.author": ["llm"],
  "generator.author": ["llm", "blender"],
  "asset.review.visual": ["vision"],
  "asset.verify.replay": ["blender"],
  "logic.review": ["llm"],
  "meta.gap_analysis": ["llm"],
  "meta.taxonomy_expand": ["llm"],
};

/** Types exécutables avec ces capacités, dans l'ordre du contrat. */
export function executableTypes(capabilities: readonly Capability[]): TaskTypeId[] {
  return TASK_TYPE_IDS.filter((t) => EXECUTOR_CAPABILITIES[t].every((c) => capabilities.includes(c)));
}

/** Exécuteurs des types que ces capacités permettent. */
export function createExecutorRegistry(services: ExecutorServices, capabilities: readonly Capability[]): ExecutorRegistry {
  const out: ExecutorRegistry = {};
  for (const type of executableTypes(capabilities)) out[type] = FACTORIES[type](services);
  return out;
}

export interface ServicesInput {
  backend: Pick<Backend, "content" | "storage">;
  ai: AiProvider | null;
  blender: BlenderToolkit | null;
  contributor: { userId: string; handle: string | null };
  taskTypes: readonly Pick<TaskTypeRow, "id" | "instructions">[];
  clock: Clock;
  cliVersion: string;
  textures?: TextureSources;
  limits?: Partial<ExecutorLimits>;
  newId?: () => string;
}

export function createExecutorServices(input: ServicesInput): ExecutorServices {
  return {
    ai: input.ai,
    blender: input.blender,
    content: input.backend.content,
    storage: input.backend.storage,
    textures: input.textures ?? createTextureSources(),
    contributor: input.contributor,
    instructions: new Map(input.taskTypes.map((t) => [t.id, t.instructions])),
    clock: input.clock,
    cliVersion: input.cliVersion,
    limits: { ...DEFAULT_EXECUTOR_LIMITS, ...input.limits },
    newId: input.newId ?? randomUUID,
  };
}
