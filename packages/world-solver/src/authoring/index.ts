/**
 * Kit de rédaction du blueprint (interface `BlueprintAuthoringKit` des contrats).
 *
 *   const kit = createAuthoringKit();
 *   const prompt = kit.buildPrompt(request, catalog);        // -> LLM de l'utilisateur, SA clé
 *   const result = kit.parseResponse(reply, request, catalog);
 *   if (!result.ok) conversation.push(kit.buildRepairMessage(result.issues));
 *
 * Le LLM n'écrit qu'une recette JSON validée (ARCHITECTURE.md §2–3) : jamais de code exécuté,
 * jamais de coordonnée. Aucune clé ne passe par le kit, qui ne fait aucune E/S.
 */
import type { BlueprintAuthoringKit, BlueprintRequest, CatalogSnapshot, ContractIssue, LlmPrompt } from "@terraloom/contracts";
import { parseBlueprintResponse } from "./parse";
import { buildBlueprintPrompt, summarizeCatalog, type AuthoringOptions } from "./prompt";
import { buildRepairMessage, buildRepairPrompt, type RepairPromptOptions } from "./repair";

/** Version du kit (prompt + analyse) : à journaliser avec les blueprints produits. */
export const AUTHORING_KIT_VERSION = "1.0.0";

export interface TerraloomAuthoringKit extends BlueprintAuthoringKit {
  readonly name: string;
  readonly version: string;
  /** Résumé compact du catalogue tel qu'il figure dans le prompt. */
  summarizeCatalog(catalog: CatalogSnapshot, request?: Pick<BlueprintRequest, "prompt">): string;
  /** Message de réparation (tour user) listant les problèmes ; null s'il n'y a rien de bloquant. */
  buildRepairMessage(issues: readonly ContractIssue[]): string | null;
  /** Prompt complet et sans état pour une nouvelle tentative ; null s'il n'y a rien de bloquant. */
  buildRepairPrompt(request: BlueprintRequest, catalog: CatalogSnapshot, previousResponse: string, issues: readonly ContractIssue[]): LlmPrompt | null;
}

export function createAuthoringKit(options: RepairPromptOptions = {}): TerraloomAuthoringKit {
  const authoring: AuthoringOptions = options;
  return {
    name: "terraloom-authoring",
    version: AUTHORING_KIT_VERSION,
    buildPrompt: (request, catalog) => buildBlueprintPrompt(request, catalog, authoring),
    parseResponse: (text, request, catalog) => parseBlueprintResponse(text, request, catalog),
    summarizeCatalog: (catalog, request) => summarizeCatalog(catalog, request, authoring),
    buildRepairMessage: (issues) => buildRepairMessage(issues, options),
    buildRepairPrompt: (request, catalog, previousResponse, issues) => buildRepairPrompt(request, catalog, previousResponse, issues, options),
  };
}

export { AUTHORING_WARNING_CODES, MAX_RESPONSE_CHARS, closestMatches, describeExpected, describeValue, isBlockingIssue, parseBlueprintResponse, parseIssuePath, slugify } from "./parse";
export {
  DEFAULT_SUMMARY_LIMITS,
  blueprintJsonSchema,
  buildBlueprintPrompt,
  buildResponseJsonSchema,
  buildSystemPrompt,
  buildUserPrompt,
  catalogTags,
  isRoadMaterial,
  summarizeCatalog,
  typeExpression,
  type AuthoringOptions,
  type CatalogSummaryLimits,
  type JsonSchemaNode,
} from "./prompt";
export {
  authorBlueprint,
  buildRepairMessage,
  buildRepairPrompt,
  type AuthorBlueprintOptions,
  type AuthorBlueprintResult,
  type AuthoringAttempt,
  type LlmComplete,
  type LlmTurn,
  type RepairMessageOptions,
  type RepairPromptOptions,
} from "./repair";
export { JSON_REPAIR_LABELS, parseLenientJson, type JsonRepair, type LenientJsonResult } from "./lenient-json";
