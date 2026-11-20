/**
 * Kit de rédaction — RÉPARATION.
 *
 * Transforme les `ContractIssue` d'une analyse en un message que le LLM peut suivre : problèmes
 * bloquants numérotés (chemin, explication, code), remarques non bloquantes à part, rappel des
 * règles. Deux usages :
 *   - conversationnel : ajouter la réponse fautive (assistant) puis `buildRepairMessage` (user) ;
 *   - sans état (copier-coller, fournisseur sans historique) : `buildRepairPrompt` reprend la
 *     demande, la réponse fautive et les corrections dans un seul message.
 * `authorBlueprint` enchaîne l'appel, l'analyse et au plus `maxRepairs` réparations, l'appel au
 * modèle restant à la charge de l'appelant (sa clé, son fournisseur) : aucune E/S ici.
 */
import type { BlueprintAuthoringKit, BlueprintParseResult, BlueprintRequest, CatalogSnapshot, ContractIssue, LlmPrompt } from "@terraloom/contracts";
import { isBlockingIssue } from "./parse";
import { buildBlueprintPrompt, type AuthoringOptions } from "./prompt";

export interface RepairMessageOptions {
  /** Nombre maximal de problèmes bloquants détaillés (défaut 30). */
  maxIssues?: number;
  /** Nombre maximal de remarques non bloquantes détaillées (défaut 10). */
  maxWarnings?: number;
}

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
const where = (path: string) => (path === "" ? "(racine)" : path);

/**
 * Message de réparation, ou null s'il n'y a aucun problème bloquant (rien à réparer).
 * Déterministe : l'ordre suit celui des problèmes.
 */
export function buildRepairMessage(issues: readonly ContractIssue[], options: RepairMessageOptions = {}): string | null {
  const blocking = issues.filter(isBlockingIssue);
  if (blocking.length === 0) return null;
  const warnings = issues.filter((i) => !isBlockingIssue(i));
  const maxIssues = Math.max(1, Math.floor(options.maxIssues ?? 30));
  const maxWarnings = Math.max(0, Math.floor(options.maxWarnings ?? 10));
  const syntax = blocking.some((i) => ["no_json", "invalid_json", "truncated_json", "not_a_blueprint", "empty_response"].includes(i.code));

  const lines: string[] = [
    `Ta réponse précédente n'est pas un MapBlueprint valide : ${plural(blocking.length, "problème bloquant", "problèmes bloquants")}.`,
    "Corrige-les puis renvoie l'objet JSON MapBlueprint COMPLET (pas un extrait ni une liste de modifications), sans aucun texte autour.",
    "",
    "À corriger :",
  ];
  blocking.slice(0, maxIssues).forEach((i, k) => lines.push(`${k + 1}. ${where(i.path)} — ${i.message} [${i.code}]`));
  if (blocking.length > maxIssues) lines.push(`… et ${plural(blocking.length - maxIssues, "autre problème", "autres problèmes")} : relis tout le blueprint avec les mêmes règles.`);

  if (warnings.length > 0 && maxWarnings > 0) {
    lines.push("", "Remarques (non bloquantes, à corriger si possible) :");
    for (const w of warnings.slice(0, maxWarnings)) lines.push(`- ${where(w.path)} — ${w.message} [${w.code}]`);
    if (warnings.length > maxWarnings) lines.push(`- … et ${plural(warnings.length - maxWarnings, "autre remarque", "autres remarques")}.`);
  }

  lines.push(
    "",
    "Rappels :",
    syntax ? "- La réponse doit être un unique objet JSON valide, de « { » à « } », sans Markdown." : "- Garde tout ce qui était correct, avec les mêmes ids.",
    "- Aucune coordonnée ni dimension chiffrée : ancres, indices de site et relations uniquement.",
    "- Uniquement des ids et des tags présents dans le catalogue fourni.",
  );
  return lines.join("\n");
}

export interface RepairPromptOptions extends RepairMessageOptions, AuthoringOptions {
  /** Longueur maximale de la réponse fautive recopiée (défaut 60 000 caractères). */
  maxPreviousChars?: number;
}

/**
 * Prompt complet et sans état pour une nouvelle tentative : demande d'origine, réponse fautive,
 * corrections. null s'il n'y a rien à réparer.
 */
export function buildRepairPrompt(
  request: BlueprintRequest,
  catalog: CatalogSnapshot,
  previousResponse: string,
  issues: readonly ContractIssue[],
  options: RepairPromptOptions = {},
): LlmPrompt | null {
  const message = buildRepairMessage(issues, options);
  if (message === null) return null;
  const base = buildBlueprintPrompt(request, catalog, options);
  const max = Math.max(0, Math.floor(options.maxPreviousChars ?? 60_000));
  const previous = previousResponse.length > max ? `${previousResponse.slice(0, max)}\n[… réponse coupée ici : ${previousResponse.length - max} caractères non recopiés]` : previousResponse;
  return {
    system: base.system,
    user: [base.user, "", "Réponse précédente (entre les marques <<< et >>>) :", "<<<", previous, ">>>", "", message].join("\n"),
    responseJsonSchema: base.responseJsonSchema,
  };
}

// =====================================================================================
// boucle bornée
// =====================================================================================

export interface LlmTurn {
  role: "user" | "assistant";
  content: string;
}

/**
 * Appel au modèle fourni par l'appelant. `prompt.system` et `prompt.responseJsonSchema` sont
 * constants ; `conversation` contient les tours user/assistant, le dernier étant toujours user.
 */
export type LlmComplete = (prompt: LlmPrompt, conversation: readonly LlmTurn[], signal?: AbortSignal) => Promise<string>;

export interface AuthoringAttempt {
  response: string;
  result: BlueprintParseResult;
}

export interface AuthorBlueprintOptions extends RepairMessageOptions {
  /** Réparations au plus après la première réponse (défaut 2, borné à 5). */
  maxRepairs?: number;
  signal?: AbortSignal;
}

export interface AuthorBlueprintResult {
  /** Résultat de la dernière tentative. */
  result: BlueprintParseResult;
  attempts: AuthoringAttempt[];
  conversation: LlmTurn[];
}

const abortError = () => new DOMException("Aborted", "AbortError");

/**
 * Demande un blueprint au modèle, l'analyse et le fait réparer tant qu'il reste des problèmes
 * bloquants, dans la limite de `maxRepairs`. S'arrête aussi si le modèle renvoie deux fois la
 * même réponse (il ne progresse plus).
 */
export async function authorBlueprint(
  kit: BlueprintAuthoringKit,
  request: BlueprintRequest,
  catalog: CatalogSnapshot,
  complete: LlmComplete,
  options: AuthorBlueprintOptions = {},
): Promise<AuthorBlueprintResult> {
  const maxRepairs = Math.min(5, Math.max(0, Math.floor(options.maxRepairs ?? 2)));
  const prompt = kit.buildPrompt(request, catalog);
  const conversation: LlmTurn[] = [{ role: "user", content: prompt.user }];
  const attempts: AuthoringAttempt[] = [];
  for (let k = 0; ; k++) {
    if (options.signal?.aborted) throw abortError();
    const response = await complete(prompt, conversation.slice(), options.signal);
    if (options.signal?.aborted) throw abortError();
    const result = kit.parseResponse(response, request, catalog);
    attempts.push({ response, result });
    conversation.push({ role: "assistant", content: response });
    const repeated = attempts.length > 1 && attempts[attempts.length - 2]?.response === response;
    if (result.ok || k >= maxRepairs || repeated) return { result, attempts, conversation };
    const message = buildRepairMessage(result.issues, options);
    if (message === null) return { result, attempts, conversation };
    conversation.push({ role: "user", content: message });
  }
}
