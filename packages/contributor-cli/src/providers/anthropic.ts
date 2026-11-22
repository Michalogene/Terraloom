/**
 * Fournisseur Anthropic (Claude), par le SDK officiel `@anthropic-ai/sdk`.
 *
 * - Clé : `ANTHROPIC_API_KEY`, lue par le CLI dans SON environnement et passée explicitement
 *   au client ; le SDK ne lit alors aucune autre source d'identifiants (variables, profils
 *   `ant`). L'adresse est fixée à l'API officielle (`ANTHROPIC_BASE_URL` est ignorée) : la clé
 *   ne part que chez Anthropic. Journal du SDK coupé.
 * - Sortie structurée : `output_config.format` (JSON Schema), schéma adapté par le
 *   `transformJSONSchema` du SDK (contraintes non prises en charge déplacées en description,
 *   `additionalProperties: false` partout). Un schéma que le décodage contraint ne sait pas
 *   représenter (dictionnaire à clés libres, valeur quelconque, récursion…) passe en mode
 *   « consignes » : il est donné dans le système et la réponse est validée côté client.
 * - Refus : `stop_reason: "refusal"` est traité ; pour les modèles qui l'acceptent, le repli
 *   côté serveur (`fallbacks: "default"`, bêta `server-side-fallback-2026-07-01`) est activé :
 *   l'API relance la même requête sur un modèle de repli au lieu de s'arrêter. Le coût suit le
 *   modèle qui a réellement servi (`usage.iterations`).
 * - Nouveaux essais : ceux du SDK (429, 5xx, coupures), `maxRetries` réglable.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { ClientOptions } from "@anthropic-ai/sdk";
import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import {
  AiError,
  base64Of,
  errorFromStatus,
  highestPrice,
  lookupModel,
  normalizeSchema,
  partsOf,
  schemaIssues,
  textOf,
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
  UsageEntry,
} from "./core";

export const ANTHROPIC_KEY_ENV = "ANTHROPIC_API_KEY";
export const ANTHROPIC_DEFAULT_MODEL = "claude-opus-5-5";
export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";
export const ANTHROPIC_FALLBACK_BETA = "server-side-fallback-2026-07-01";
/**
 * Plafond de sortie d'une requête sans flux : le SDK refuse une requête non diffusée dont la
 * durée attendue dépasse 10 min (≈ 21 333 jetons).
 */
export const ANTHROPIC_MAX_OUTPUT_TOKENS = 21_000;

const price = (inputPerMTok: number, outputPerMTok: number, longContext?: ModelPrice["longContext"]): ModelPrice => ({
  inputPerMTok,
  outputPerMTok,
  // Tarifs du cache : lecture 0,1 ×, écriture (5 min) 1,25 × le prix d'entrée.
  cacheReadPerMTok: inputPerMTok * 0.1,
  cacheWritePerMTok: inputPerMTok * 1.25,
  longContext,
});

/** Modèles connus (tarifs publics de l'API Anthropic, relevés le 2026-11-22). */
export const ANTHROPIC_MODELS: readonly ModelSpec[] = [
  { id: "claude-fable-5-2", price: price(8, 40), vision: true, structuredOutput: true },
  { id: "claude-mythos-5-2", price: price(8, 40), vision: true, structuredOutput: true },
  { id: "claude-fable-5-1", price: price(10, 50), vision: true, structuredOutput: true },
  { id: "claude-mythos-5-1", price: price(10, 50), vision: true, structuredOutput: true },
  { id: "claude-fable-5", price: price(10, 50), vision: true, structuredOutput: true },
  { id: "claude-mythos-5", price: price(10, 50), vision: true, structuredOutput: true },
  { id: "claude-opus-5-5", price: price(4, 20), vision: true, structuredOutput: true },
  { id: "claude-opus-5", price: price(5, 25), vision: true, structuredOutput: true },
  { id: "claude-opus-4-8", price: price(5, 25), vision: true, structuredOutput: true },
  { id: "claude-opus-4-7", price: price(5, 25), vision: true, structuredOutput: false },
  { id: "claude-opus-4-6", price: price(5, 25), vision: true, structuredOutput: false },
  { id: "claude-sonnet-5-5", price: price(2, 10), vision: true, structuredOutput: true },
  { id: "claude-sonnet-5", price: price(2, 10), vision: true, structuredOutput: true },
  { id: "claude-sonnet-4-6", price: price(3, 15), vision: true, structuredOutput: false },
  { id: "claude-haiku-5-5", price: price(0.1, 0.5, { aboveInputTokens: 100_000, inputPerMTok: 0.5, outputPerMTok: 2.5 }), vision: true, structuredOutput: true },
  { id: "claude-haiku-4-5", price: price(1, 5), vision: true, structuredOutput: true },
];

/** Modèles qui acceptent le repli côté serveur sur refus. */
const FALLBACK_MODELS: ReadonlySet<string> = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);

export interface AnthropicAdapterOptions {
  apiKey: string;
  model: string;
  effort: AiEffort | null;
  /** Vision forcée (TERRALOOM_AI_VISION), sinon d'après la table. */
  vision: boolean | null;
  /** Tarif imposé (TERRALOOM_AI_PRICE_PER_MTOK). */
  priceOverride: ModelPrice | null;
  maxRetries: number;
  fetch?: AiFetch | undefined;
}

type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
type CreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

function toAnthropicMessage(m: AiMessage): BetaMessageParam {
  if (m.role === "assistant") return { role: "assistant", content: textOf(m) };
  return {
    role: "user",
    content: partsOf(m).map((p) =>
      p.type === "text"
        ? { type: "text" as const, text: p.text }
        : { type: "image" as const, source: { type: "base64" as const, media_type: p.mediaType, data: base64Of(p.data) } },
    ),
  };
}

function finishOf(message: BetaMessage): { finish: FinishReason; detail?: string } {
  switch (message.stop_reason) {
    case "end_turn":
    case "stop_sequence":
      return { finish: "stop" };
    case "max_tokens":
    case "model_context_window_exceeded":
      return { finish: "length", detail: message.stop_reason };
    case "refusal": {
      const details = message.stop_details;
      const category = details && "category" in details && details.category ? String(details.category) : null;
      return { finish: "refusal", detail: category ? `catégorie ${category}` : "refus" };
    }
    default:
      return { finish: "other", detail: `stop_reason ${String(message.stop_reason)}` };
  }
}

function usageOf(message: BetaMessage, requested: string): UsageEntry[] {
  const served = message.model || requested;
  const iterations = message.usage.iterations;
  if (Array.isArray(iterations) && iterations.length > 0) {
    const entries: UsageEntry[] = [];
    for (const it of iterations) {
      // Les entrées « compaction » ne sont pas dans l'usage facturé de la réponse.
      if (it.type !== "message" && it.type !== "fallback_message") continue;
      entries.push({
        model: ("model" in it && it.model ? String(it.model) : served) || served,
        inputTokens: it.input_tokens ?? 0,
        outputTokens: it.output_tokens ?? 0,
        cacheReadTokens: it.cache_read_input_tokens ?? 0,
        cacheWriteTokens: it.cache_creation_input_tokens ?? 0,
      });
    }
    if (entries.length > 0) return entries;
  }
  const u = message.usage;
  return [
    {
      model: served,
      inputTokens: u.input_tokens ?? 0,
      outputTokens: u.output_tokens ?? 0,
      cacheReadTokens: u.cache_read_input_tokens ?? 0,
      cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    },
  ];
}

/** Traduit une erreur du SDK (classes typées, de la plus précise à la plus générale). */
export function anthropicError(e: unknown): AiError {
  if (e instanceof AiError) return e;
  if (e instanceof Anthropic.APIUserAbortError) return new AiError("aborted", "Appel à l'IA interrompu.", { provider: "anthropic" });
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new AiError("timeout", "Anthropic : délai de la requête dépassé.", { provider: "anthropic" });
  if (e instanceof Anthropic.APIConnectionError) return new AiError("network", `Anthropic injoignable : ${e.message}`, { provider: "anthropic" });
  if (e instanceof Anthropic.APIError && typeof e.status === "number") {
    const body = e.error as { error?: { message?: unknown } } | undefined;
    const message = typeof body?.error?.message === "string" ? body.error.message : e.message.replace(/^\d{3}\s*/, "");
    return errorFromStatus("anthropic", e.status, message);
  }
  return new AiError("protocol", `Anthropic : erreur inattendue (${e instanceof Error ? e.message : String(e)}).`, { provider: "anthropic" });
}

const ANTHROPIC_BLOCKING_ISSUES: readonly SchemaIssue[] = ["root_not_object", "open_object", "any_value", "tuple", "recursive", "composition"];

/** Adapte un schéma au décodage contraint d'Anthropic, ou se replie sur les consignes. */
export function prepareAnthropicSchema(schema: JsonSchema, structuredOutput: boolean): PreparedSchema {
  const normalized = normalizeSchema(schema);
  if (!structuredOutput) return { schema: null, enforcement: "prompt", notes: ["modèle sans sortie structurée"] };
  const { issues } = schemaIssues(normalized);
  // `allOf` et les propriétés facultatives sont acceptés ; le reste ne l'est pas.
  const blocking = ANTHROPIC_BLOCKING_ISSUES.filter((i) => issues.has(i));
  if (blocking.length > 0) return { schema: null, enforcement: "prompt", notes: blocking.map((b) => `schéma : ${b}`) };
  try {
    return { schema: transformJSONSchema(normalized), enforcement: "strict", notes: [] };
  } catch (e) {
    return { schema: null, enforcement: "prompt", notes: [`schéma non transformable : ${e instanceof Error ? e.message : String(e)}`] };
  }
}

export function createAnthropicAdapter(options: AnthropicAdapterOptions): ProviderAdapter {
  const spec = lookupModel(ANTHROPIC_MODELS, options.model);
  const fallbackPrice = highestPrice(ANTHROPIC_MODELS);
  const priceOf = (model: string): ModelPrice => options.priceOverride ?? lookupModel(ANTHROPIC_MODELS, model)?.price ?? spec?.price ?? fallbackPrice;
  const clientOptions: ClientOptions = {
    apiKey: options.apiKey,
    baseURL: ANTHROPIC_BASE_URL,
    maxRetries: options.maxRetries,
    logLevel: "off",
  };
  if (options.fetch) clientOptions.fetch = options.fetch as unknown as NonNullable<ClientOptions["fetch"]>;
  // Le client (qui détient la clé) reste dans cette fermeture : jamais exposé ni sérialisé.
  const client = new Anthropic(clientOptions);
  const useFallbacks = FALLBACK_MODELS.has(options.model);

  return {
    id: "anthropic",
    model: options.model,
    vision: () => options.vision ?? spec?.vision ?? true,
    price: priceOf,
    maxOutputTokensLimit: ANTHROPIC_MAX_OUTPUT_TOKENS,
    retries: "sdk",
    prepareSchema: (schema) => prepareAnthropicSchema(schema, spec?.structuredOutput ?? true),
    async call(call: AdapterCall): Promise<AdapterResult> {
      const params: CreateParams = {
        model: options.model,
        max_tokens: call.maxOutputTokens,
        messages: call.messages.map(toAnthropicMessage),
      };
      if (call.system) params.system = call.system;
      const outputConfig: NonNullable<CreateParams["output_config"]> = {};
      if (options.effort) outputConfig.effort = options.effort;
      if (call.json?.schema) outputConfig.format = { type: "json_schema", schema: call.json.schema };
      if (Object.keys(outputConfig).length > 0) params.output_config = outputConfig;
      if (useFallbacks) {
        params.betas = [ANTHROPIC_FALLBACK_BETA];
        params.fallbacks = "default";
      }
      let message: BetaMessage;
      try {
        message = await client.beta.messages.create(params, { signal: call.signal ?? null, timeout: call.timeoutMs });
      } catch (e) {
        throw anthropicError(e);
      }
      const text = message.content
        .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
      const { finish, detail } = finishOf(message);
      return { text, finish, finishDetail: detail, usage: usageOf(message, options.model), servedModel: message.model || options.model };
    },
    async probe(signal, timeoutMs): Promise<AiProbeResult> {
      try {
        const info = await client.models.retrieve(options.model, {}, { signal: signal ?? null, timeout: timeoutMs, maxRetries: 0 });
        const name = info.display_name ? `${info.display_name} (${info.id})` : info.id;
        return { ok: true, detail: `clé acceptée, modèle ${name}${spec ? "" : " — tarif inconnu de ce CLI : estimation prudente"}`, vision: options.vision ?? spec?.vision ?? true };
      } catch (e) {
        const err = anthropicError(e);
        if (err.kind === "not_found") return { ok: false, detail: `modèle « ${options.model} » inconnu d'Anthropic (TERRALOOM_AI_MODEL)` };
        if (err.kind === "auth") return { ok: false, detail: `clé refusée par Anthropic (${ANTHROPIC_KEY_ENV})` };
        return { ok: false, detail: err.message };
      }
    },
  };
}
