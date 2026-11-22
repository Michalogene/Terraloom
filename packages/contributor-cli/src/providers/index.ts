/**
 * Fournisseurs d'IA du contributeur (jalon C16) : choix du fournisseur et de ses réglages,
 * lecture de la clé dans l'ENVIRONNEMENT du contributeur, plafond de dépense de la session.
 *
 *   TERRALOOM_AI_PROVIDER           anthropic | openai | google | ollama (défaut : d'après la clé présente)
 *   TERRALOOM_AI_MODEL              modèle (défaut par fournisseur ; obligatoire pour Ollama)
 *   TERRALOOM_AI_MAX_USD            plafond de dépense de la session, en dollars (défaut 1)
 *   TERRALOOM_AI_MAX_TOKENS         plafond de jetons de la session (défaut : aucun)
 *   TERRALOOM_AI_MAX_OUTPUT_TOKENS  plafond de sortie par appel (défaut 16 000)
 *   TERRALOOM_AI_TIMEOUT_S          délai d'un appel, en secondes (défaut 600)
 *   TERRALOOM_AI_EFFORT             low | medium | high | xhigh | max (défaut : celui du modèle)
 *   TERRALOOM_AI_VISION             1 / 0 : impose ou retire la capacité de lire les images
 *   TERRALOOM_AI_PRICE_PER_MTOK     « entrée,sortie » en $ par million de jetons (modèle hors table)
 *   ANTHROPIC_API_KEY · OPENAI_API_KEY · GEMINI_API_KEY (ou GOOGLE_API_KEY) · OLLAMA_HOST
 *
 * La clé n'est lue qu'ici, transmise à l'adaptateur de SON fournisseur, et n'apparaît dans
 * aucun réglage, message, résultat ou `ModelInfo` (règle 10).
 */
import { systemClock } from "../loop";
import type { Clock } from "../loop";
import { createSecretGuard } from "../secrets";
import type { Env } from "../secrets";
import { ANTHROPIC_DEFAULT_MODEL, ANTHROPIC_KEY_ENV, ANTHROPIC_MAX_OUTPUT_TOKENS, createAnthropicAdapter } from "./anthropic";
import { AI_EFFORTS, AI_PROVIDER_IDS, AiError, DEFAULT_MAX_USD, MAX_ALLOWED_USD, PROVIDER_LABELS, createProvider, createSpendLimiter, parsePriceOverride } from "./core";
import type { AiEffort, AiProvider, AiProviderId, AiFetch, ModelPrice, ProviderAdapter, SpendLimiter } from "./core";
import { GOOGLE_DEFAULT_MODEL, GOOGLE_KEY_ENVS, GOOGLE_MAX_OUTPUT_TOKENS, createGoogleAdapter } from "./google";
import { OLLAMA_HOST_ENV, OLLAMA_MAX_OUTPUT_TOKENS, createOllamaAdapter, normalizeOllamaHost } from "./ollama";
import { OPENAI_DEFAULT_MODEL, OPENAI_KEY_ENV, OPENAI_MAX_OUTPUT_TOKENS, createOpenAiAdapter } from "./openai";

export {
  AI_EFFORTS,
  AI_IMAGE_MEDIA_TYPES,
  AI_PROVIDER_IDS,
  AiError,
  DEFAULT_MAX_USD,
  FREE_PRICE,
  IMAGE_TOKEN_ESTIMATE,
  MAX_ALLOWED_USD,
  MAX_IMAGES_PER_REQUEST,
  MAX_IMAGE_BYTES,
  PROVIDER_LABELS,
  costMicroUsd,
  createProvider,
  createSpendLimiter,
  estimateInputTokens,
  formatUsd,
  lookupModel,
  normalizeSchema,
  parseJsonText,
  parsePriceOverride,
  schemaIssues,
  sumModelInfo,
} from "./core";
export type {
  AdapterCall,
  AdapterResult,
  AiCapabilities,
  AiContentPart,
  AiEffort,
  AiErrorKind,
  AiImageMediaType,
  AiJsonRequest,
  AiJsonResult,
  AiMessage,
  AiProbeResult,
  AiProvider,
  AiProviderId,
  AiRequest,
  AiTextResult,
  AiUsage,
  AiFetch,
  FinishReason,
  JsonEnforcement,
  JsonSchema,
  ModelPrice,
  ModelSpec,
  PreparedSchema,
  ProviderAdapter,
  ProviderDeps,
  SchemaIssue,
  SpendLimiter,
  SpendLimits,
  SpendReservation,
  SpendSnapshot,
  UsageEntry,
} from "./core";
export { ANTHROPIC_BASE_URL, ANTHROPIC_DEFAULT_MODEL, ANTHROPIC_FALLBACK_BETA, ANTHROPIC_KEY_ENV, ANTHROPIC_MAX_OUTPUT_TOKENS, ANTHROPIC_MODELS, createAnthropicAdapter, prepareAnthropicSchema } from "./anthropic";
export { OPENAI_BASE_URL, OPENAI_DEFAULT_MODEL, OPENAI_KEY_ENV, OPENAI_MAX_OUTPUT_TOKENS, OPENAI_MODELS, createOpenAiAdapter, prepareOpenAiSchema } from "./openai";
export { GOOGLE_BASE_URL, GOOGLE_DEFAULT_MODEL, GOOGLE_KEY_ENVS, GOOGLE_MAX_OUTPUT_TOKENS, GOOGLE_MODELS, createGoogleAdapter, prepareGoogleSchema } from "./google";
export { OLLAMA_DEFAULT_HOST, OLLAMA_HOST_ENV, OLLAMA_MAX_OUTPUT_TOKENS, createOllamaAdapter, guessOllamaVision, normalizeOllamaHost, prepareOllamaSchema } from "./ollama";

// =====================================================================================
// Réglages
// =====================================================================================

export const AI_ENV = {
  provider: "TERRALOOM_AI_PROVIDER",
  model: "TERRALOOM_AI_MODEL",
  maxUsd: "TERRALOOM_AI_MAX_USD",
  maxTokens: "TERRALOOM_AI_MAX_TOKENS",
  maxOutputTokens: "TERRALOOM_AI_MAX_OUTPUT_TOKENS",
  timeoutS: "TERRALOOM_AI_TIMEOUT_S",
  effort: "TERRALOOM_AI_EFFORT",
  vision: "TERRALOOM_AI_VISION",
  price: "TERRALOOM_AI_PRICE_PER_MTOK",
} as const;

/** Variables de clé par fournisseur, par ordre de préférence (Ollama n'en a pas). */
export const AI_KEY_ENVS: Readonly<Record<AiProviderId, readonly string[]>> = {
  anthropic: [ANTHROPIC_KEY_ENV],
  openai: [OPENAI_KEY_ENV],
  google: GOOGLE_KEY_ENVS,
  ollama: [],
};

export const DEFAULT_MODELS: Readonly<Record<AiProviderId, string | null>> = {
  anthropic: ANTHROPIC_DEFAULT_MODEL,
  openai: OPENAI_DEFAULT_MODEL,
  google: GOOGLE_DEFAULT_MODEL,
  ollama: null,
};

export const MAX_OUTPUT_LIMITS: Readonly<Record<AiProviderId, number>> = {
  anthropic: ANTHROPIC_MAX_OUTPUT_TOKENS,
  openai: OPENAI_MAX_OUTPUT_TOKENS,
  google: GOOGLE_MAX_OUTPUT_TOKENS,
  ollama: OLLAMA_MAX_OUTPUT_TOKENS,
};

export const DEFAULT_MAX_OUTPUT_TOKENS = 16_000;
export const MIN_MAX_OUTPUT_TOKENS = 256;
export const DEFAULT_TIMEOUT_S = 600;
export const MAX_TIMEOUT_S = 3_600;
export const MIN_TIMEOUT_S = 10;
/** Nouveaux essais sur erreur transitoire (429, 5xx, coupure). */
export const DEFAULT_MAX_RETRIES = 2;

export type AiSettingSource = "option" | "env" | "auto" | "default";

export interface AiSettings {
  provider: AiProviderId;
  model: string;
  /** Nom de la variable qui porte la clé (jamais sa valeur) ; null pour Ollama. */
  keyEnv: string | null;
  effort: AiEffort | null;
  maxUsd: number;
  maxTokens: number | null;
  maxOutputTokens: number;
  timeoutMs: number;
  vision: boolean | null;
  priceOverride: ModelPrice | null;
  /** Adresse d'Ollama (utilisée seulement par ce fournisseur). */
  ollamaHost: string;
  sources: { provider: AiSettingSource; model: AiSettingSource; maxUsd: AiSettingSource };
}

/** Réglages passés en option de commande ; ils priment sur l'environnement. */
export type AiSettingOverrides = Partial<Record<keyof typeof AI_ENV, string | undefined>>;

const KEY_FORMAT_ISSUE = /[\s\u0000-\u001f\u007f]/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;
const OLLAMA_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,159}$/;

function pick(option: string | undefined, envValue: string | undefined): { value: string; source: AiSettingSource } | null {
  if (option !== undefined && option.trim() !== "") return { value: option.trim(), source: "option" };
  if (envValue !== undefined && envValue.trim() !== "") return { value: envValue.trim(), source: "env" };
  return null;
}

/**
 * Variable de clé présente pour un fournisseur : son NOM et sa valeur. La valeur ne quitte
 * cette fonction que vers l'adaptateur du fournisseur.
 */
export function findApiKey(env: Env, provider: AiProviderId): { name: string; value: string } | null {
  for (const name of AI_KEY_ENVS[provider]) {
    const v = env[name];
    if (typeof v === "string" && v.trim() !== "") return { name, value: v.trim() };
  }
  return null;
}

function parseNumber(name: string, value: string, opts: { integer: boolean; min: number; max: number }): number {
  const n = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isFinite(n) || (opts.integer && !Number.isSafeInteger(n)) || n < opts.min || n > opts.max) {
    throw new AiError("config", `${name} invalide (« ${value} ») : attendu ${opts.integer ? "un entier" : "un nombre"} entre ${opts.min} et ${opts.max}.`);
  }
  return n;
}

/** Réglages de l'IA d'après les options et l'environnement. Ne lit aucune valeur de clé. */
export function resolveAiSettings(env: Env, overrides: AiSettingOverrides = {}): AiSettings {
  const get = (k: keyof typeof AI_ENV) => pick(overrides[k], env[AI_ENV[k]]);

  // Fournisseur
  const p = get("provider");
  let provider: AiProviderId;
  let providerSource: AiSettingSource;
  if (p) {
    const v = p.value.toLowerCase();
    const alias: Record<string, AiProviderId> = { claude: "anthropic", gemini: "google", chatgpt: "openai" };
    const id = (alias[v] ?? v) as AiProviderId;
    if (!(AI_PROVIDER_IDS as readonly string[]).includes(id)) {
      throw new AiError("config", `Fournisseur d'IA inconnu « ${p.value} » (${AI_ENV.provider}) : attendu ${AI_PROVIDER_IDS.join(", ")}.`);
    }
    provider = id;
    providerSource = p.source;
  } else {
    const detected = (["anthropic", "openai", "google"] as const).find((id) => findApiKey(env, id) !== null);
    if (detected) provider = detected;
    else if (get("model") || (env[OLLAMA_HOST_ENV] ?? "").trim()) provider = "ollama";
    else {
      throw new AiError(
        "config",
        `Aucun fournisseur d'IA configuré : définissez ${ANTHROPIC_KEY_ENV}, ${OPENAI_KEY_ENV} ou ${GOOGLE_KEY_ENVS[0]} dans l'environnement, ou ${AI_ENV.provider}=ollama avec ${AI_ENV.model}.`,
      );
    }
    providerSource = "auto";
  }

  // Modèle
  const m = get("model");
  let model: string;
  let modelSource: AiSettingSource;
  if (m) {
    model = provider === "google" ? m.value.replace(/^models\//, "") : m.value;
    modelSource = m.source;
    if (!(provider === "ollama" ? OLLAMA_MODEL_ID : MODEL_ID).test(model)) {
      throw new AiError("config", `Nom de modèle invalide « ${m.value} » (${AI_ENV.model}).`);
    }
  } else {
    const def = DEFAULT_MODELS[provider];
    if (!def) throw new AiError("config", `${PROVIDER_LABELS[provider]} : précisez le modèle local (${AI_ENV.model}, un nom de « ollama list »).`);
    model = def;
    modelSource = "default";
  }

  // Clé : seul le NOM de la variable est retenu ; sa forme est contrôlée sans la recopier.
  let keyEnv: string | null = null;
  if (provider !== "ollama") {
    const key = findApiKey(env, provider);
    if (!key) throw new AiError("config", `${PROVIDER_LABELS[provider]} : clé absente de l'environnement (${AI_KEY_ENVS[provider].join(" ou ")}).`);
    if (key.value.length < 8 || KEY_FORMAT_ISSUE.test(key.value)) {
      throw new AiError("config", `${PROVIDER_LABELS[provider]} : la valeur de ${key.name} n'a pas la forme d'une clé (trop courte, espaces ou caractères de contrôle).`);
    }
    keyEnv = key.name;
  }

  // Plafonds et délais
  const usd = get("maxUsd");
  const maxUsd = usd ? parseNumber(AI_ENV.maxUsd, usd.value.replace(",", "."), { integer: false, min: 0.000001, max: MAX_ALLOWED_USD }) : DEFAULT_MAX_USD;
  const tok = get("maxTokens");
  const maxTokens = tok ? parseNumber(AI_ENV.maxTokens, tok.value.replace(/[_\s]/g, ""), { integer: true, min: 1, max: 1e12 }) : null;
  const out = get("maxOutputTokens");
  const limit = MAX_OUTPUT_LIMITS[provider];
  const maxOutputTokens = out
    ? parseNumber(AI_ENV.maxOutputTokens, out.value.replace(/[_\s]/g, ""), { integer: true, min: MIN_MAX_OUTPUT_TOKENS, max: limit })
    : Math.min(DEFAULT_MAX_OUTPUT_TOKENS, limit);
  const t = get("timeoutS");
  const timeoutMs = Math.round((t ? parseNumber(AI_ENV.timeoutS, t.value, { integer: false, min: MIN_TIMEOUT_S, max: MAX_TIMEOUT_S }) : DEFAULT_TIMEOUT_S) * 1000);

  const e = get("effort");
  let effort: AiEffort | null = null;
  if (e) {
    const v = e.value.toLowerCase();
    if (!(AI_EFFORTS as readonly string[]).includes(v)) throw new AiError("config", `${AI_ENV.effort} invalide (« ${e.value} ») : attendu ${AI_EFFORTS.join(", ")}.`);
    if (provider === "ollama") throw new AiError("config", `${AI_ENV.effort} n'est pas pris en charge par Ollama.`);
    effort = v as AiEffort;
  }

  const vis = get("vision");
  let vision: boolean | null = null;
  if (vis) {
    const v = vis.value.toLowerCase();
    if (["1", "true", "oui", "yes", "on"].includes(v)) vision = true;
    else if (["0", "false", "non", "no", "off"].includes(v)) vision = false;
    else throw new AiError("config", `${AI_ENV.vision} invalide (« ${vis.value} ») : attendu 1 ou 0.`);
  }

  const pr = get("price");
  const priceOverride = pr ? parsePriceOverride(pr.value) : null;
  const ollamaHost = normalizeOllamaHost(env[OLLAMA_HOST_ENV]);

  return {
    provider,
    model,
    keyEnv,
    effort,
    maxUsd,
    maxTokens,
    maxOutputTokens,
    timeoutMs,
    vision,
    priceOverride,
    ollamaHost,
    sources: { provider: providerSource, model: modelSource, maxUsd: usd ? usd.source : "default" },
  };
}

// =====================================================================================
// Fabrique
// =====================================================================================

export interface AiProviderDeps {
  /** Environnement du contributeur (seule source de la clé). */
  env: Env;
  /** Plafond de dépense partagé par tous les fournisseurs de la session. */
  limiter: SpendLimiter;
  fetch?: AiFetch | undefined;
  clock?: Clock | undefined;
  maxRetries?: number | undefined;
}

function defaultFetch(): AiFetch {
  if (typeof globalThis.fetch !== "function") throw new AiError("config", "fetch indisponible : Node 22.12 ou plus récent est requis.");
  return (input, init) => globalThis.fetch(input, init);
}

/** Adaptateur du fournisseur choisi, avec sa clé lue dans l'environnement. */
export function createAdapter(settings: AiSettings, deps: Omit<AiProviderDeps, "limiter">): ProviderAdapter {
  const fetch = deps.fetch ?? defaultFetch();
  const clock = deps.clock ?? systemClock;
  const maxRetries = deps.maxRetries ?? DEFAULT_MAX_RETRIES;
  const keyOf = (): string => {
    const key = settings.keyEnv ? findApiKey(deps.env, settings.provider) : null;
    if (!key || key.name !== settings.keyEnv) {
      throw new AiError("config", `${PROVIDER_LABELS[settings.provider]} : clé absente de l'environnement (${AI_KEY_ENVS[settings.provider].join(" ou ")}).`);
    }
    return key.value;
  };
  const common = { model: settings.model, vision: settings.vision, priceOverride: settings.priceOverride };
  switch (settings.provider) {
    case "anthropic":
      return createAnthropicAdapter({ ...common, apiKey: keyOf(), effort: settings.effort, maxRetries, fetch: deps.fetch });
    case "openai":
      return createOpenAiAdapter({ ...common, apiKey: keyOf(), effort: settings.effort, fetch, clock });
    case "google":
      return createGoogleAdapter({ ...common, apiKey: keyOf(), effort: settings.effort, fetch, clock });
    case "ollama":
      return createOllamaAdapter({ model: settings.model, vision: settings.vision, host: settings.ollamaHost, fetch, clock });
  }
}

export function createAiProvider(settings: AiSettings, deps: AiProviderDeps): AiProvider {
  const adapter = createAdapter(settings, deps);
  return createProvider(adapter, {
    guard: createSecretGuard(deps.env),
    limiter: deps.limiter,
    clock: deps.clock,
    timeoutMs: settings.timeoutMs,
    maxRetries: deps.maxRetries ?? DEFAULT_MAX_RETRIES,
    defaultMaxOutputTokens: settings.maxOutputTokens,
  });
}

export interface AiSession {
  settings: AiSettings;
  limiter: SpendLimiter;
  provider: AiProvider;
}

/** Réglages + plafond de la session + fournisseur, en un appel (usage courant du CLI). */
export function createAiSession(env: Env, overrides: AiSettingOverrides = {}, deps: Omit<AiProviderDeps, "env" | "limiter"> = {}): AiSession {
  const settings = resolveAiSettings(env, overrides);
  const limiter = createSpendLimiter({ maxUsd: settings.maxUsd, maxTokens: settings.maxTokens });
  return { settings, limiter, provider: createAiProvider(settings, { ...deps, env, limiter }) };
}

/** Une ligne lisible (sans aucun secret) pour `doctor` et le démarrage de `run`. */
export function describeAiSettings(settings: AiSettings): string {
  const key = settings.keyEnv ? `clé ${settings.keyEnv}` : `sans clé, ${settings.ollamaHost}`;
  const caps = [`plafond ${String(settings.maxUsd).replace(".", ",")} $`];
  if (settings.maxTokens !== null) caps.push(`${settings.maxTokens} jetons`);
  return `${PROVIDER_LABELS[settings.provider]} · ${settings.model} (${key} ; ${caps.join(", ")} par session)`;
}
