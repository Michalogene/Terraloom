/**
 * Fournisseur OpenAI, par l'API Responses (`POST https://api.openai.com/v1/responses`).
 *
 * - Clé : `OPENAI_API_KEY`, envoyée seulement à `api.openai.com` (en-tête `Authorization`,
 *   jamais dans l'adresse). `store: false` : la conversation n'est pas conservée chez OpenAI.
 * - Sortie structurée : `text.format` `json_schema` en mode `strict` quand le schéma respecte
 *   les règles du mode strict (racine objet, toutes les propriétés requises, aucun dictionnaire
 *   libre, aucune valeur quelconque, `additionalProperties: false` posé partout, ≤ 10 niveaux,
 *   ≤ 5 000 propriétés, ≤ 1 000 valeurs d'énumération). Les contraintes que le mode strict
 *   n'impose pas (`minLength`, `pattern`…) passent en description ; Zod les revérifie.
 *   Sinon : mode JSON (`json_object`, réponse JSON garantie) et schéma dans les consignes.
 * - Refus : partie `refusal` du message, ou `incomplete_details.reason: "content_filter"`.
 */
import {
  AiError,
  at,
  base64Of,
  cloneJson,
  commonErrorMessage,
  highestPrice,
  httpJson,
  lookupModel,
  moveToDescription,
  nonNegInt,
  normalizeSchema,
  partsOf,
  schemaIssues,
  textOf,
  visitSchema,
} from "./core";
import type {
  AdapterCall,
  AdapterResult,
  AiEffort,
  AiMessage,
  AiProbeResult,
  AiFetch,
  FinishReason,
  JsonSchema,
  ModelPrice,
  ModelSpec,
  PreparedSchema,
  ProviderAdapter,
  SchemaIssue,
} from "./core";
import type { Clock } from "../loop";

export const OPENAI_KEY_ENV = "OPENAI_API_KEY";
export const OPENAI_DEFAULT_MODEL = "gpt-6.2-sol";
export const OPENAI_BASE_URL = "https://api.openai.com/v1";
export const OPENAI_MAX_OUTPUT_TOKENS = 128_000;

/** Modèles connus (tarifs publics, relevés le 2026-11-22 ; lecture du cache comptée au prix d'entrée, par prudence). */
export const OPENAI_MODELS: readonly ModelSpec[] = [
  { id: "gpt-6.2-astra", price: { inputPerMTok: 8, outputPerMTok: 40 }, vision: true, structuredOutput: true },
  { id: "gpt-6.2-sol", price: { inputPerMTok: 2, outputPerMTok: 10 }, vision: true, structuredOutput: true },
  { id: "gpt-6.1-terra", price: { inputPerMTok: 1, outputPerMTok: 5 }, vision: true, structuredOutput: true },
  { id: "gpt-6-luna", price: { inputPerMTok: 0.1, outputPerMTok: 0.5 }, vision: true, structuredOutput: true },
];

/** Formats de chaîne imposés par le mode strict. */
const STRICT_FORMATS: ReadonlySet<string> = new Set(["date-time", "time", "date", "duration", "email", "hostname", "ipv4", "ipv6", "uuid"]);
/** Mots-clés que le mode strict n'impose pas (déplacés en description). */
const MOVED_KEYWORDS = ["minLength", "maxLength", "pattern", "minProperties", "maxProperties", "uniqueItems", "contains", "minContains", "maxContains", "propertyNames", "default", "examples", "contentEncoding", "contentMediaType"] as const;
const STRICT_BLOCKING: readonly SchemaIssue[] = ["root_not_object", "open_object", "optional_property", "any_value", "tuple", "all_of", "composition"];
export const OPENAI_STRICT_LIMITS = { maxObjectDepth: 10, maxProperties: 5_000, maxEnumValues: 1_000 } as const;

/** Prépare un schéma pour le mode strict d'OpenAI, ou se replie sur le mode JSON. */
export function prepareOpenAiSchema(schema: JsonSchema, structuredOutput: boolean): PreparedSchema {
  const normalized = normalizeSchema(schema);
  if (!structuredOutput) return { schema: null, enforcement: "prompt", notes: ["modèle sans sortie structurée"] };
  const { issues, maxObjectDepth, propertyCount, enumValues } = schemaIssues(normalized);
  const notes: string[] = STRICT_BLOCKING.filter((i) => issues.has(i)).map((i) => `schéma : ${i}`);
  if (maxObjectDepth > OPENAI_STRICT_LIMITS.maxObjectDepth) notes.push(`schéma : ${maxObjectDepth} niveaux d'objets (10 au plus)`);
  if (propertyCount > OPENAI_STRICT_LIMITS.maxProperties) notes.push(`schéma : ${propertyCount} propriétés (5 000 au plus)`);
  if (enumValues > OPENAI_STRICT_LIMITS.maxEnumValues) notes.push(`schéma : ${enumValues} valeurs d'énumération (1 000 au plus)`);
  // Mode JSON : réponse JSON garantie, schéma dans les consignes seulement.
  if (notes.length > 0) return { schema: null, enforcement: "prompt", notes };
  // (le mode JSON exige le mot « JSON » dans l'entrée : la consigne ajoutée le contient)
  const strict = cloneJson(normalized);
  visitSchema(strict, (node) => {
    if (node.type === "object" || node.properties !== undefined) node.additionalProperties = false;
    if ("const" in node && !("enum" in node)) {
      node.enum = [node.const];
      delete node.const;
    }
    if (typeof node.format === "string" && !STRICT_FORMATS.has(node.format)) moveToDescription(node, ["format"]);
    moveToDescription(node, MOVED_KEYWORDS);
  });
  return { schema: strict, enforcement: "strict", notes: [] };
}

export interface OpenAiAdapterOptions {
  apiKey: string;
  model: string;
  effort: AiEffort | null;
  vision: boolean | null;
  priceOverride: ModelPrice | null;
  fetch: AiFetch;
  clock: Clock;
}

function toInput(m: AiMessage): Record<string, unknown> {
  if (m.role === "assistant") return { role: "assistant", content: [{ type: "output_text", text: textOf(m) }] };
  return {
    role: "user",
    content: partsOf(m).map((p) =>
      p.type === "text" ? { type: "input_text", text: p.text } : { type: "input_image", image_url: `data:${p.mediaType};base64,${base64Of(p.data)}`, detail: "auto" },
    ),
  };
}

/** L'API Responses connaît `low`, `medium` et `high` : les niveaux au-delà sont ramenés à `high`. */
const OPENAI_EFFORT: Readonly<Record<AiEffort, string>> = { low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" };

/** Lit une réponse de l'API Responses. */
export function readOpenAiResponse(body: unknown, requested: string): AdapterResult {
  const status = at(body, "status");
  if (status === "failed") {
    const message = at(body, "error", "message");
    throw new AiError("server", `OpenAI : génération échouée${typeof message === "string" ? ` (${message})` : ""}.`, { provider: "openai" });
  }
  const output = at(body, "output");
  if (!Array.isArray(output)) throw new AiError("protocol", "OpenAI : réponse sans « output ».", { provider: "openai" });
  let text = "";
  let refusal: string | null = null;
  for (const item of output) {
    if (at(item, "type") !== "message") continue;
    const content = at(item, "content");
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      const type = at(part, "type");
      if (type === "output_text" && typeof at(part, "text") === "string") text += at(part, "text") as string;
      else if (type === "refusal") refusal = typeof at(part, "refusal") === "string" ? (at(part, "refusal") as string) : "refus";
    }
  }
  let finish: FinishReason = "stop";
  let detail: string | undefined;
  if (refusal !== null) {
    finish = "refusal";
    detail = refusal.slice(0, 200);
  } else if (status === "incomplete") {
    const reason = at(body, "incomplete_details", "reason");
    finish = reason === "max_output_tokens" ? "length" : reason === "content_filter" ? "refusal" : "other";
    detail = typeof reason === "string" ? reason : "incomplete";
  } else if (status !== "completed" && status !== undefined) {
    finish = "other";
    detail = `status ${String(status)}`;
  }
  const served = typeof at(body, "model") === "string" ? (at(body, "model") as string) : requested;
  const input = nonNegInt(at(body, "usage", "input_tokens"));
  const out = nonNegInt(at(body, "usage", "output_tokens"));
  const cached = nonNegInt(at(body, "usage", "input_tokens_details", "cached_tokens")) ?? 0;
  const usage =
    input !== null && out !== null ? [{ model: served, inputTokens: Math.max(0, input - cached), cacheReadTokens: Math.min(cached, input), outputTokens: out }] : null;
  return { text, finish, finishDetail: detail, usage, servedModel: served };
}

export function createOpenAiAdapter(options: OpenAiAdapterOptions): ProviderAdapter {
  const spec = lookupModel(OPENAI_MODELS, options.model);
  const fallbackPrice = highestPrice(OPENAI_MODELS);
  const headers = () => ({ authorization: `Bearer ${options.apiKey}` });
  const errorMessage = commonErrorMessage;
  return {
    id: "openai",
    model: options.model,
    vision: () => options.vision ?? spec?.vision ?? true,
    price: (model) => options.priceOverride ?? lookupModel(OPENAI_MODELS, model)?.price ?? spec?.price ?? fallbackPrice,
    maxOutputTokensLimit: OPENAI_MAX_OUTPUT_TOKENS,
    retries: "core",
    prepareSchema: (schema) => prepareOpenAiSchema(schema, spec?.structuredOutput ?? true),
    async call(call: AdapterCall): Promise<AdapterResult> {
      const body: Record<string, unknown> = {
        model: options.model,
        input: call.messages.map(toInput),
        max_output_tokens: call.maxOutputTokens,
        store: false,
      };
      if (call.system) body.instructions = call.system;
      if (options.effort) body.reasoning = { effort: OPENAI_EFFORT[options.effort] };
      if (call.json) {
        body.text = {
          format: call.json.schema ? { type: "json_schema", name: call.json.name, schema: call.json.schema, strict: true } : { type: "json_object" },
        };
      }
      const res = await httpJson({
        provider: "openai",
        fetch: options.fetch,
        url: `${OPENAI_BASE_URL}/responses`,
        headers: headers(),
        body,
        timeoutMs: call.timeoutMs,
        signal: call.signal,
        clock: options.clock,
        errorMessage,
      });
      return readOpenAiResponse(res.body, options.model);
    },
    async probe(signal, timeoutMs): Promise<AiProbeResult> {
      try {
        await httpJson({
          provider: "openai",
          fetch: options.fetch,
          url: `${OPENAI_BASE_URL}/models/${encodeURIComponent(options.model)}`,
          method: "GET",
          headers: headers(),
          timeoutMs,
          signal,
          clock: options.clock,
          errorMessage,
        });
        return { ok: true, detail: `clé acceptée, modèle ${options.model}${spec ? "" : " — tarif inconnu de ce CLI : estimation prudente"}`, vision: options.vision ?? spec?.vision ?? true };
      } catch (e) {
        const err = e instanceof AiError ? e : new AiError("protocol", String(e));
        if (err.kind === "not_found") return { ok: false, detail: `modèle « ${options.model} » inconnu d'OpenAI (TERRALOOM_AI_MODEL)` };
        if (err.kind === "auth") return { ok: false, detail: `clé refusée par OpenAI (${OPENAI_KEY_ENV})` };
        return { ok: false, detail: err.message };
      }
    },
  };
}
