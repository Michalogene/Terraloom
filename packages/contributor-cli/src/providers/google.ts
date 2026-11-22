/**
 * Fournisseur Google Gemini, par l'API `generateContent`
 * (`POST https://generativelanguage.googleapis.com/v1beta/models/{modèle}:generateContent`).
 *
 * - Clé : `GEMINI_API_KEY` (ou `GOOGLE_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`), envoyée
 *   seulement à `generativelanguage.googleapis.com`, dans l'en-tête `x-goog-api-key` et jamais
 *   dans l'adresse (`?key=` finirait dans les journaux).
 * - Sortie structurée : `generationConfig.responseMimeType: "application/json"` et
 *   `responseJsonSchema`. Gemini accepte `additionalProperties`, `prefixItems`, `anyOf`,
 *   `$ref`/`$defs`, bornes numériques et d'effectifs ; les contraintes de chaîne qu'il ignore
 *   (`minLength`, `pattern`…) passent en description. Mode `strict` sauf schéma à valeur
 *   quelconque ou à composition logique (mode `guided`).
 * - Refus : `promptFeedback.blockReason` ou `finishReason` de sécurité.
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
} from "./core";
import type { Clock } from "../loop";

/** Variables reconnues, par ordre de préférence. */
export const GOOGLE_KEY_ENVS = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"] as const;
export const GOOGLE_DEFAULT_MODEL = "gemini-3.8-flash";
export const GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
export const GOOGLE_MAX_OUTPUT_TOKENS = 65_536;

/**
 * Modèles connus (tarifs publics relevés le 2026-11-22). Quand une hausse est déjà annoncée,
 * le tarif le plus élevé est retenu : le plafond de dépense reste prudent.
 */
export const GOOGLE_MODELS: readonly ModelSpec[] = [
  { id: "gemini-4-carbon", price: { inputPerMTok: 4, outputPerMTok: 20 }, vision: true, structuredOutput: true },
  { id: "gemini-4-argon", price: { inputPerMTok: 4, outputPerMTok: 20 }, vision: true, structuredOutput: true },
  { id: "gemini-4-neon", price: { inputPerMTok: 3, outputPerMTok: 15 }, vision: true, structuredOutput: true },
  { id: "gemini-4-hydrogen", price: { inputPerMTok: 1.5, outputPerMTok: 7.5 }, vision: true, structuredOutput: true },
  { id: "gemini-3.8-flash", price: { inputPerMTok: 1.5, outputPerMTok: 7.5 }, vision: true, structuredOutput: true },
  { id: "gemini-3.6-flash", price: { inputPerMTok: 1.5, outputPerMTok: 7.5 }, vision: true, structuredOutput: true },
  { id: "gemini-3.5-flash-lite", price: { inputPerMTok: 0.3, outputPerMTok: 2.5 }, vision: true, structuredOutput: true },
  { id: "gemini-3.1-flash-lite", price: { inputPerMTok: 0.25, outputPerMTok: 1.5 }, vision: true, structuredOutput: true },
];

/** Formats de chaîne pris en charge par Gemini. */
const GOOGLE_FORMATS: ReadonlySet<string> = new Set(["date-time", "date", "time"]);
/** Mots-clés ignorés par Gemini (déplacés en description pour guider le modèle). */
const MOVED_KEYWORDS = ["minLength", "maxLength", "pattern", "minProperties", "maxProperties", "uniqueItems", "contains", "minContains", "maxContains", "propertyNames", "multipleOf", "exclusiveMinimum", "exclusiveMaximum", "default", "examples"] as const;

export function prepareGoogleSchema(schema: JsonSchema, structuredOutput: boolean): PreparedSchema {
  const normalized = normalizeSchema(schema);
  if (!structuredOutput) return { schema: null, enforcement: "prompt", notes: ["modèle sans sortie structurée"] };
  const adapted = cloneJson(normalized);
  visitSchema(adapted, (node) => {
    if ("const" in node && !("enum" in node)) {
      node.enum = [node.const];
      delete node.const;
    }
    if (typeof node.format === "string" && !GOOGLE_FORMATS.has(node.format)) moveToDescription(node, ["format"]);
    moveToDescription(node, MOVED_KEYWORDS);
  });
  const { issues } = schemaIssues(adapted);
  const notes = (["any_value", "all_of", "composition"] as const).filter((i) => issues.has(i)).map((i) => `schéma : ${i}`);
  return { schema: adapted, enforcement: notes.length ? "guided" : "strict", notes };
}

export interface GoogleAdapterOptions {
  apiKey: string;
  model: string;
  effort: AiEffort | null;
  vision: boolean | null;
  priceOverride: ModelPrice | null;
  fetch: AiFetch;
  clock: Clock;
}

function toContent(m: AiMessage): Record<string, unknown> {
  return {
    role: m.role === "assistant" ? "model" : "user",
    parts: partsOf(m).map((p) => (p.type === "text" ? { text: p.text } : { inlineData: { mimeType: p.mediaType, data: base64Of(p.data) } })),
  };
}

const GOOGLE_EFFORT: Readonly<Record<AiEffort, string>> = { low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" };
const SAFETY_FINISH: ReadonlySet<string> = new Set(["SAFETY", "RECITATION", "LANGUAGE", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "IMAGE_RECITATION"]);

export function readGoogleResponse(body: unknown, requested: string): AdapterResult {
  const served = typeof at(body, "modelVersion") === "string" ? (at(body, "modelVersion") as string) : requested;
  const prompt = nonNegInt(at(body, "usageMetadata", "promptTokenCount"));
  const candidates = nonNegInt(at(body, "usageMetadata", "candidatesTokenCount")) ?? 0;
  const thoughts = nonNegInt(at(body, "usageMetadata", "thoughtsTokenCount")) ?? 0;
  const cached = nonNegInt(at(body, "usageMetadata", "cachedContentTokenCount")) ?? 0;
  const usage = prompt !== null ? [{ model: served, inputTokens: Math.max(0, prompt - cached), cacheReadTokens: Math.min(cached, prompt), outputTokens: candidates + thoughts }] : null;
  const blockReason = at(body, "promptFeedback", "blockReason");
  const first = at(body, "candidates", 0);
  if (typeof blockReason === "string" && first === undefined) {
    return { text: "", finish: "refusal", finishDetail: `demande bloquée : ${blockReason}`, usage, servedModel: served };
  }
  if (first === undefined) throw new AiError("protocol", "Google Gemini : réponse sans candidat.", { provider: "google" });
  const parts = at(first, "content", "parts");
  let text = "";
  if (Array.isArray(parts)) {
    for (const p of parts) {
      if (at(p, "thought") === true) continue;
      const t = at(p, "text");
      if (typeof t === "string") text += t;
    }
  }
  const reason = at(first, "finishReason");
  let finish: FinishReason;
  if (reason === "STOP" || reason === undefined) finish = "stop";
  else if (reason === "MAX_TOKENS") finish = "length";
  else if (typeof reason === "string" && SAFETY_FINISH.has(reason)) finish = "refusal";
  else finish = "other";
  return { text, finish, finishDetail: typeof reason === "string" && finish !== "stop" ? reason : undefined, usage, servedModel: served };
}

/** Gemini répond HTTP 400 « API key not valid » (API_KEY_INVALID) pour une clé refusée. */
export function googleError(e: unknown): AiError {
  const err = e instanceof AiError ? e : new AiError("protocol", `Google Gemini : erreur inattendue (${e instanceof Error ? e.message : String(e)}).`, { provider: "google" });
  if (err.kind === "bad_request" && /API[ _]key not valid|API_KEY_INVALID/i.test(err.message)) return new AiError("auth", err.message, err.details);
  return err;
}

async function googleCall(req: Parameters<typeof httpJson>[0]): ReturnType<typeof httpJson> {
  try {
    return await httpJson(req);
  } catch (e) {
    throw googleError(e);
  }
}

export function createGoogleAdapter(options: GoogleAdapterOptions): ProviderAdapter {
  const spec = lookupModel(GOOGLE_MODELS, options.model);
  const fallbackPrice = highestPrice(GOOGLE_MODELS);
  const headers = () => ({ "x-goog-api-key": options.apiKey });
  const modelPath = encodeURIComponent(options.model);
  return {
    id: "google",
    model: options.model,
    vision: () => options.vision ?? spec?.vision ?? true,
    price: (model) => options.priceOverride ?? lookupModel(GOOGLE_MODELS, model)?.price ?? spec?.price ?? fallbackPrice,
    maxOutputTokensLimit: GOOGLE_MAX_OUTPUT_TOKENS,
    retries: "core",
    prepareSchema: (schema) => prepareGoogleSchema(schema, spec?.structuredOutput ?? true),
    async call(call: AdapterCall): Promise<AdapterResult> {
      const generationConfig: Record<string, unknown> = { maxOutputTokens: call.maxOutputTokens };
      if (call.json) {
        generationConfig.responseMimeType = "application/json";
        if (call.json.schema) generationConfig.responseJsonSchema = call.json.schema;
      }
      if (options.effort) generationConfig.thinkingConfig = { thinkingLevel: GOOGLE_EFFORT[options.effort] };
      const body: Record<string, unknown> = { contents: call.messages.map(toContent), generationConfig };
      if (call.system) body.systemInstruction = { parts: [{ text: call.system }] };
      const res = await googleCall({
        provider: "google",
        fetch: options.fetch,
        url: `${GOOGLE_BASE_URL}/models/${modelPath}:generateContent`,
        headers: headers(),
        body,
        timeoutMs: call.timeoutMs,
        signal: call.signal,
        clock: options.clock,
        errorMessage: commonErrorMessage,
      });
      return readGoogleResponse(res.body, options.model);
    },
    async probe(signal, timeoutMs): Promise<AiProbeResult> {
      try {
        const res = await httpJson({
          provider: "google",
          fetch: options.fetch,
          url: `${GOOGLE_BASE_URL}/models/${modelPath}`,
          method: "GET",
          headers: headers(),
          timeoutMs,
          signal,
          clock: options.clock,
          errorMessage: commonErrorMessage,
        });
        const name = at(res.body, "displayName");
        return {
          ok: true,
          detail: `clé acceptée, modèle ${typeof name === "string" ? `${name} (${options.model})` : options.model}${spec ? "" : " — tarif inconnu de ce CLI : estimation prudente"}`,
          vision: options.vision ?? spec?.vision ?? true,
        };
      } catch (e) {
        const err = googleError(e);
        if (err.kind === "not_found") return { ok: false, detail: `modèle « ${options.model} » inconnu de Gemini (TERRALOOM_AI_MODEL)` };
        if (err.kind === "auth") return { ok: false, detail: `clé refusée par Gemini (${GOOGLE_KEY_ENVS.join(" / ")})` };
        return { ok: false, detail: err.message };
      }
    },
  };
}
