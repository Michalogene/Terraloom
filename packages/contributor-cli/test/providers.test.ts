import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { TASK_RESULT_SCHEMAS, TASK_TYPE_IDS, ModelInfoSchema, z } from "@terraloom/contracts";
import {
  AI_ENV,
  ANTHROPIC_FALLBACK_BETA,
  AiError,
  IMAGE_TOKEN_ESTIMATE,
  MAX_IMAGE_BYTES,
  costMicroUsd,
  createAiProvider,
  createAiSession,
  createOllamaAdapter,
  createProvider,
  createSpendLimiter,
  describeAiSettings,
  estimateInputTokens,
  formatUsd,
  guessOllamaVision,
  lookupModel,
  normalizeOllamaHost,
  normalizeSchema,
  parseJsonText,
  parsePriceOverride,
  prepareAnthropicSchema,
  prepareGoogleSchema,
  prepareOllamaSchema,
  prepareOpenAiSchema,
  resolveAiSettings,
  schemaIssues,
  sumModelInfo,
  ANTHROPIC_MODELS,
} from "../src/providers";
import type { AiFetch, AiJsonRequest, AiProvider, AiRequest, AiSettingOverrides, JsonSchema } from "../src/providers";
import { createSecretGuard } from "../src/secrets";
import type { Clock } from "../src/loop";
import { FAKE_AI_KEY } from "./helpers";

// =====================================================================================
// Outils de test
// =====================================================================================

const OPENAI_KEY = `sk-proj-${"Ab9".repeat(16)}`;
const GOOGLE_KEY = `AIza${"Qx7_".repeat(8)}abc`;
const ALL_KEYS = [FAKE_AI_KEY, OPENAI_KEY, GOOGLE_KEY];

interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  rawBody: string;
}

type Reply =
  | { status?: number; json?: unknown; text?: string; headers?: Record<string, string> }
  | Error
  | "hang";

/** Faux `fetch` : enregistre chaque requête et rejoue les réponses dans l'ordre (la dernière se répète). */
function fakeFetch(...replies: Array<Reply | ((req: Recorded) => Reply)>) {
  const calls: Recorded[] = [];
  let i = 0;
  const fetch = (async (input: unknown, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers as HeadersInit | undefined).forEach((v, k) => {
      headers[k] = v;
    });
    const rawBody = typeof init?.body === "string" ? init.body : "";
    const rec: Recorded = {
      url: String(input instanceof URL ? input.href : typeof input === "string" ? input : (input as Request).url),
      method: init?.method ?? "GET",
      headers,
      body: rawBody ? JSON.parse(rawBody) : undefined,
      rawBody,
    };
    calls.push(rec);
    const pickReply = replies[Math.min(i++, replies.length - 1)] as Reply | ((req: Recorded) => Reply);
    const reply = typeof pickReply === "function" ? pickReply(rec) : pickReply;
    if (reply === "hang") {
      return new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) reject(new DOMException("This operation was aborted", "AbortError"));
        signal?.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "AbortError")), { once: true });
      });
    }
    if (reply instanceof Error) throw reply;
    const body = reply.text ?? JSON.stringify(reply.json ?? {});
    return new Response(body, { status: reply.status ?? 200, headers: { "content-type": "application/json", ...(reply.headers ?? {}) } });
  }) as unknown as AiFetch;
  return { fetch, calls };
}

function fakeClock(): Clock & { waits: number[] } {
  let t = 1_800_000_000_000;
  const waits: number[] = [];
  return {
    waits,
    now: () => t,
    async sleep(ms) {
      waits.push(ms);
      t += ms;
    },
  };
}

const baseEnv = { ANTHROPIC_API_KEY: FAKE_AI_KEY, OPENAI_API_KEY: OPENAI_KEY, GEMINI_API_KEY: GOOGLE_KEY, PATH: "/usr/bin" };

function session(provider: string, fetch: AiFetch, overrides: AiSettingOverrides = {}, extra: { env?: Record<string, string>; clock?: Clock; maxRetries?: number } = {}) {
  return createAiSession({ ...baseEnv, ...(extra.env ?? {}) }, { provider, ...overrides }, { fetch, clock: extra.clock ?? fakeClock(), maxRetries: extra.maxRetries ?? 0 });
}

/** Vérifie qu'une valeur quelconque ne contient aucune des clés factices. */
function expectNoKey(value: unknown) {
  const text = typeof value === "string" ? value : `${JSON.stringify(value)}\n${inspect(value, { depth: 8, showHidden: true })}`;
  for (const k of ALL_KEYS) expect(text).not.toContain(k);
}

async function catchError(p: Promise<unknown>): Promise<AiError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(AiError);
    expectNoKey((e as AiError).message);
    expectNoKey((e as AiError).details);
    return e as AiError;
  }
  throw new Error("une erreur était attendue");
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
const b64 = (d: Uint8Array) => Buffer.from(d).toString("base64");

const SIMPLE_SCHEMA = z.toJSONSchema(
  z.object({
    title: z.string().min(4).max(140),
    count: z.int().min(0).max(10),
    tags: z.array(z.string()),
    color: z.tuple([z.number(), z.number(), z.number()]),
    kind: z.literal("material"),
  }),
) as JsonSchema;

const ask = (text = "Bonjour", extra: Partial<AiRequest> = {}): AiRequest => ({ system: "Tu es un assistant.", messages: [{ role: "user", content: text }], ...extra });
const askJson = (schema: JsonSchema = SIMPLE_SCHEMA, extra: Partial<AiJsonRequest> = {}): AiJsonRequest => ({ ...ask("Décris un matériau."), schema, schemaName: "Matériau défini", ...extra });

const anthropicMessage = (over: Record<string, unknown> = {}) => ({
  id: "msg_01",
  type: "message",
  role: "assistant",
  model: "claude-opus-5-5",
  content: [
    { type: "thinking", thinking: "", signature: "sig" },
    { type: "text", text: '{"title":"Pierre"' },
    { type: "text", text: ',"count":2}' },
  ],
  stop_reason: "end_turn",
  stop_sequence: null,
  stop_details: null,
  usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  ...over,
});

const openAiResponse = (over: Record<string, unknown> = {}) => ({
  id: "resp_1",
  object: "response",
  status: "completed",
  model: "gpt-6.2-sol-2026-10-01",
  output: [
    { type: "reasoning", id: "rs_1", summary: [] },
    { type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: '{"title":"Bois","count":1}', annotations: [] }] },
  ],
  usage: { input_tokens: 2000, input_tokens_details: { cached_tokens: 500 }, output_tokens: 300, output_tokens_details: { reasoning_tokens: 100 } },
  ...over,
});

const geminiResponse = (over: Record<string, unknown> = {}) => ({
  candidates: [
    {
      content: { role: "model", parts: [{ text: "réflexion…", thought: true }, { text: '{"title":"Sable"}' }] },
      finishReason: "STOP",
    },
  ],
  usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 100, thoughtsTokenCount: 50, totalTokenCount: 1350 },
  modelVersion: "gemini-3.8-flash",
  ...over,
});

const ollamaResponse = (over: Record<string, unknown> = {}) => ({
  model: "qwen3:8b",
  created_at: "2026-11-22T10:00:00Z",
  message: { role: "assistant", content: '{"title":"Argile"}' },
  done: true,
  done_reason: "stop",
  prompt_eval_count: 120,
  eval_count: 30,
  ...over,
});

// =====================================================================================
// Réglages
// =====================================================================================

describe("resolveAiSettings — choix du fournisseur et réglages", () => {
  it("détecte le fournisseur d'après la clé présente (Anthropic, puis OpenAI, puis Gemini)", () => {
    expect(resolveAiSettings(baseEnv).provider).toBe("anthropic");
    expect(resolveAiSettings({ OPENAI_API_KEY: OPENAI_KEY, GEMINI_API_KEY: GOOGLE_KEY }).provider).toBe("openai");
    const g = resolveAiSettings({ GOOGLE_API_KEY: GOOGLE_KEY });
    expect(g).toMatchObject({ provider: "google", model: "gemini-3.8-flash", keyEnv: "GOOGLE_API_KEY", sources: { provider: "auto", model: "default" } });
    const a = resolveAiSettings({ ANTHROPIC_API_KEY: FAKE_AI_KEY });
    expect(a).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5", keyEnv: "ANTHROPIC_API_KEY", maxUsd: 1, maxTokens: null, maxOutputTokens: 16_000, timeoutMs: 600_000 });
  });

  it("Ollama : choisi d'après TERRALOOM_AI_MODEL ou OLLAMA_HOST, sans clé, modèle obligatoire", () => {
    const o = resolveAiSettings({ [AI_ENV.model]: "qwen3:8b" });
    expect(o).toMatchObject({ provider: "ollama", model: "qwen3:8b", keyEnv: null, ollamaHost: "http://127.0.0.1:11434" });
    expect(resolveAiSettings({ OLLAMA_HOST: "0.0.0.0:11500", [AI_ENV.model]: "library/llava:7b" })).toMatchObject({ provider: "ollama", ollamaHost: "http://127.0.0.1:11500" });
    expect(() => resolveAiSettings({ [AI_ENV.provider]: "ollama" })).toThrow(/précisez le modèle local/);
  });

  it("refuse l'absence de fournisseur, un fournisseur inconnu et une clé absente ou mal formée, sans recopier la valeur", () => {
    expect(() => resolveAiSettings({})).toThrow(/Aucun fournisseur d'IA configuré.*ANTHROPIC_API_KEY.*OPENAI_API_KEY.*GEMINI_API_KEY/);
    expect(() => resolveAiSettings(baseEnv, { provider: "mistral" })).toThrow(/Fournisseur d'IA inconnu « mistral »/);
    expect(() => resolveAiSettings({ ANTHROPIC_API_KEY: FAKE_AI_KEY }, { provider: "openai" })).toThrow(/OpenAI : clé absente.*OPENAI_API_KEY/);
    const bad = `${FAKE_AI_KEY.slice(0, 20)} ${FAKE_AI_KEY.slice(20)}`;
    try {
      resolveAiSettings({ ANTHROPIC_API_KEY: bad });
      throw new Error("attendu");
    } catch (e) {
      expect((e as AiError).kind).toBe("config");
      expect((e as Error).message).toMatch(/ANTHROPIC_API_KEY n'a pas la forme d'une clé/);
      expect((e as Error).message).not.toContain(bad.slice(0, 20));
    }
    expect(() => resolveAiSettings({ OPENAI_API_KEY: "sk-1" }, { provider: "openai" })).toThrow(/forme d'une clé/);
  });

  it("alias, priorité option > environnement, modèle Gemini préfixé, noms invalides", () => {
    expect(resolveAiSettings(baseEnv, { provider: "Gemini" }).provider).toBe("google");
    expect(resolveAiSettings(baseEnv, { provider: "claude" }).provider).toBe("anthropic");
    const env = { ...baseEnv, [AI_ENV.provider]: "openai", [AI_ENV.model]: "gpt-6-luna" };
    expect(resolveAiSettings(env)).toMatchObject({ provider: "openai", model: "gpt-6-luna", sources: { provider: "env", model: "env" } });
    expect(resolveAiSettings(env, { provider: "google", model: "models/gemini-4-neon" })).toMatchObject({ provider: "google", model: "gemini-4-neon", sources: { provider: "option", model: "option" } });
    expect(() => resolveAiSettings(baseEnv, { model: "../../etc" })).toThrow(/Nom de modèle invalide/);
    expect(() => resolveAiSettings(baseEnv, { provider: "openai", model: "a/b" })).toThrow(/Nom de modèle invalide/);
  });

  it("plafonds, délai, effort, vision et tarif imposé", () => {
    const s = resolveAiSettings(baseEnv, { maxUsd: "2,5", maxTokens: "200_000", maxOutputTokens: "8000", timeoutS: "90", effort: "HIGH", vision: "non", price: "3,15" });
    expect(s).toMatchObject({ maxUsd: 2.5, maxTokens: 200_000, maxOutputTokens: 8000, timeoutMs: 90_000, effort: "high", vision: false, priceOverride: { inputPerMTok: 3, outputPerMTok: 15 }, sources: { maxUsd: "option" } });
    expect(() => resolveAiSettings(baseEnv, { maxUsd: "0" })).toThrow(/TERRALOOM_AI_MAX_USD invalide/);
    expect(() => resolveAiSettings(baseEnv, { maxUsd: "5000" })).toThrow(/entre/);
    expect(() => resolveAiSettings(baseEnv, { maxUsd: "-1" })).toThrow(/invalide/);
    expect(() => resolveAiSettings(baseEnv, { maxTokens: "1.5" })).toThrow(/TERRALOOM_AI_MAX_TOKENS invalide/);
    // Au-delà de la limite d'une requête sans flux du SDK Anthropic.
    expect(() => resolveAiSettings(baseEnv, { maxOutputTokens: "30000" })).toThrow(/entre 256 et 21000/);
    expect(resolveAiSettings(baseEnv, { provider: "openai", maxOutputTokens: "30000" }).maxOutputTokens).toBe(30_000);
    expect(() => resolveAiSettings(baseEnv, { timeoutS: "1" })).toThrow(/TERRALOOM_AI_TIMEOUT_S invalide/);
    expect(() => resolveAiSettings(baseEnv, { effort: "turbo" })).toThrow(/TERRALOOM_AI_EFFORT invalide/);
    expect(() => resolveAiSettings({ [AI_ENV.model]: "qwen3" }, { effort: "low" })).toThrow(/pas pris en charge par Ollama/);
    expect(() => resolveAiSettings(baseEnv, { vision: "peut-être" })).toThrow(/TERRALOOM_AI_VISION invalide/);
    expect(() => resolveAiSettings(baseEnv, { price: "trois" })).toThrow(/Tarif invalide/);
  });

  it("les réglages et leur description ne contiennent jamais la valeur d'une clé", () => {
    for (const provider of ["anthropic", "openai", "google"]) {
      const s = resolveAiSettings(baseEnv, { provider });
      expectNoKey(s);
      expectNoKey(describeAiSettings(s));
    }
    expect(describeAiSettings(resolveAiSettings(baseEnv))).toBe("Anthropic · claude-opus-5-5 (clé ANTHROPIC_API_KEY ; plafond 1 $ par session)");
    expect(describeAiSettings(resolveAiSettings({ [AI_ENV.model]: "qwen3" }, { maxTokens: "5000" }))).toBe("Ollama · qwen3 (sans clé, http://127.0.0.1:11434 ; plafond 1 $, 5000 jetons par session)");
  });

  it("normalise l'adresse d'Ollama comme l'outil ollama", () => {
    expect(normalizeOllamaHost(undefined)).toBe("http://127.0.0.1:11434");
    expect(normalizeOllamaHost("localhost")).toBe("http://localhost:11434");
    expect(normalizeOllamaHost("192.168.1.20:8080")).toBe("http://192.168.1.20:8080");
    expect(normalizeOllamaHost("http://gpu.lan/")).toBe("http://gpu.lan:11434");
    expect(normalizeOllamaHost("http://gpu.lan:80")).toBe("http://gpu.lan");
    expect(normalizeOllamaHost("https://ollama.example.org/base/")).toBe("https://ollama.example.org/base");
    expect(normalizeOllamaHost("[::1]:11434")).toBe("http://[::1]:11434");
    expect(normalizeOllamaHost("0.0.0.0")).toBe("http://127.0.0.1:11434");
    expect(() => normalizeOllamaHost("ftp://x")).toThrow(/http ou https/);
    expect(() => normalizeOllamaHost("http://user:pw@h:1")).toThrow(/ni identifiants/);
    expect(() => normalizeOllamaHost("http://h:1/?a=b")).toThrow(/ni paramètres/);
  });
});

// =====================================================================================
// Tarifs et plafond de dépense
// =====================================================================================

describe("tarifs et plafond de dépense de la session", () => {
  it("coût en micro-dollars entiers, cache et contexte long compris", () => {
    const opus = lookupModel(ANTHROPIC_MODELS, "claude-opus-5-5")!.price;
    expect(costMicroUsd(opus, { inputTokens: 1000, outputTokens: 500 })).toBe(14_000); // 0,004 + 0,010 $
    // Lecture du cache à 0,1 ×, écriture à 1,25 × le prix d'entrée.
    expect(costMicroUsd(opus, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000 })).toBe(400_000 + 5_000_000);
    const haiku = lookupModel(ANTHROPIC_MODELS, "claude-haiku-5-5")!.price;
    expect(costMicroUsd(haiku, { inputTokens: 100_000, outputTokens: 1000 })).toBe(10_000 + 500);
    expect(costMicroUsd(haiku, { inputTokens: 100_001, outputTokens: 1000 })).toBe(Math.ceil(100_001 * 0.5 - 1e-6) + 2_500);
    expect(costMicroUsd({ inputPerMTok: 0.1, outputPerMTok: 0.3 }, { inputTokens: 3, outputTokens: 3 })).toBe(2); // 1,2 µ$ -> 2
  });

  it("modèle exact, instantané daté par préfixe, inconnu -> null", () => {
    expect(lookupModel(ANTHROPIC_MODELS, "claude-opus-5-5")?.id).toBe("claude-opus-5-5");
    expect(lookupModel(ANTHROPIC_MODELS, "claude-opus-5-20261001")?.id).toBe("claude-opus-5");
    expect(lookupModel(ANTHROPIC_MODELS, "claude-opus-5-5-x")?.id).toBe("claude-opus-5-5");
    expect(lookupModel(ANTHROPIC_MODELS, "claude-opus-55")).toBeNull();
    expect(lookupModel(ANTHROPIC_MODELS, "inconnu")).toBeNull();
  });

  it("tarif imposé : formats acceptés", () => {
    expect(parsePriceOverride("3,15")).toEqual({ inputPerMTok: 3, outputPerMTok: 15 });
    expect(parsePriceOverride(" 0.25 ; 1.5 ")).toEqual({ inputPerMTok: 0.25, outputPerMTok: 1.5 });
    expect(parsePriceOverride("3/15")).toEqual({ inputPerMTok: 3, outputPerMTok: 15 });
    expect(() => parsePriceOverride("3")).toThrow(/Tarif invalide/);
    expect(() => parsePriceOverride("3,15,4")).toThrow(/Tarif invalide/);
    expect(() => parsePriceOverride("-1,2")).toThrow(/Tarif invalide/);
  });

  it("réserve au pire, règle au réel, refuse ce qui dépasserait le plafond", () => {
    const l = createSpendLimiter({ maxUsd: 0.5, maxTokens: null });
    const r1 = l.reserve({ microUsd: 300_000, tokens: 1000, label: "a" });
    expect(l.snapshot()).toMatchObject({ spentUsd: 0, reservedUsd: 0.3, remainingUsd: 0.2 });
    // 0,3 réservé + 0,3 > 0,5 : refusé tant que la première réservation court.
    expect(() => l.reserve({ microUsd: 300_000, tokens: 1, label: "l'appel B" })).toThrow(/Plafond de dépense de la session atteint : l'appel B coûterait jusqu'à 0,3000 \$, il reste 0,2000 \$ sur 0,5000 \$/);
    l.settle(r1, { microUsd: 12_345, inputTokens: 900, outputTokens: 100, estimated: false });
    expect(l.snapshot()).toMatchObject({ spentUsd: 0.012345, reservedUsd: 0, inputTokens: 900, outputTokens: 100, requests: 1, estimated: false });
    const r2 = l.reserve({ microUsd: 300_000, tokens: 1, label: "b" });
    l.release(r2);
    expect(() => l.release(r2)).toThrow(/inconnue ou déjà réglée/);
    expect(() => l.settle(r1, { microUsd: 1, inputTokens: 0, outputTokens: 0, estimated: false })).toThrow(/déjà réglée/);
    // Juste à la limite : accepté ; 1 µ$ de plus : refusé.
    const exact = l.reserve({ microUsd: 500_000 - 12_345, tokens: 1, label: "c" });
    l.settle(exact, { microUsd: 500_000 - 12_345, inputTokens: 0, outputTokens: 0, estimated: true });
    expect(l.snapshot()).toMatchObject({ spentUsd: 0.5, remainingUsd: 0, estimated: true });
    expect(() => l.reserve({ microUsd: 1, tokens: 0, label: "d" })).toThrow(AiError);
    expect(l.limits).toEqual({ maxUsd: 0.5, maxTokens: null });
  });

  it("plafond de jetons et réglages invalides", () => {
    const l = createSpendLimiter({ maxUsd: 1, maxTokens: 1000 });
    const r = l.reserve({ microUsd: 0, tokens: 800, label: "a" });
    expect(() => l.reserve({ microUsd: 0, tokens: 201, label: "b" })).toThrow(/Plafond de jetons de la session atteint.*il en reste 200 sur 1000/);
    l.settle(r, { microUsd: 0, inputTokens: 300, outputTokens: 100, estimated: false });
    expect(() => l.reserve({ microUsd: 0, tokens: 600, label: "c" })).not.toThrow();
    expect(() => createSpendLimiter({ maxUsd: 0, maxTokens: null })).toThrow(/Plafond de dépense invalide/);
    expect(() => createSpendLimiter({ maxUsd: Number.NaN, maxTokens: null })).toThrow(/invalide/);
    expect(() => createSpendLimiter({ maxUsd: 1, maxTokens: 0 })).toThrow(/Plafond de jetons invalide/);
    expect(formatUsd(0.01234)).toBe("0,0123 $");
    expect(formatUsd(12.5)).toBe("12,50 $");
  });

  it("estimation des jetons d'entrée : majorant (≥ 1 jeton pour 2 octets) et images comptées", () => {
    const text = "é".repeat(1000); // 2 000 octets
    const n = estimateInputTokens("système", [{ role: "user", content: text }]);
    expect(n).toBeGreaterThanOrEqual(1000);
    const withImage = estimateInputTokens("système", [{ role: "user", content: [{ type: "text", text }, { type: "image", mediaType: "image/png", data: PNG }] }]);
    expect(withImage - n).toBe(IMAGE_TOKEN_ESTIMATE);
  });

  it("additionne les ModelInfo d'une même tâche", () => {
    const a = { provider: "anthropic", model: "claude-opus-5-5", inputTokens: 10, outputTokens: 5 };
    expect(sumModelInfo(null, a)).toEqual(a);
    expect(sumModelInfo(a, { ...a, inputTokens: 1, outputTokens: 2 })).toEqual({ ...a, inputTokens: 11, outputTokens: 7 });
    expect(sumModelInfo(a, { ...a, inputTokens: null, outputTokens: 2 }).inputTokens).toBeNull();
  });
});

// =====================================================================================
// Schémas JSON
// =====================================================================================

describe("schémas JSON : forme portable et dialectes", () => {
  it("normalise sans modifier l'original : $schema, oneOf, tuples homogènes, bornes triviales", () => {
    const original = JSON.parse(JSON.stringify(SIMPLE_SCHEMA)) as JsonSchema;
    const n = normalizeSchema({ ...SIMPLE_SCHEMA, properties: { ...(SIMPLE_SCHEMA.properties as object), u: { oneOf: [{ type: "string" }, { type: "null" }] } } });
    expect(SIMPLE_SCHEMA).toEqual(original);
    expect(n.$schema).toBeUndefined();
    const props = n.properties as Record<string, Record<string, unknown>>;
    expect(props.color).toEqual({ type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 });
    expect(props.u).toEqual({ anyOf: [{ type: "string" }, { type: "null" }] });
    expect(props.count).toEqual({ type: "integer", minimum: 0, maximum: 10 });
    const big = normalizeSchema(z.toJSONSchema(z.object({ n: z.int() })) as JsonSchema);
    expect((big.properties as Record<string, unknown>).n).toEqual({ type: "integer" });
    const hetero = normalizeSchema(z.toJSONSchema(z.object({ t: z.tuple([z.string(), z.number()]) })) as JsonSchema);
    expect(schemaIssues(hetero).issues.has("tuple")).toBe(true);
  });

  it("repère dictionnaires libres, valeurs quelconques, propriétés facultatives, récursion", () => {
    const issues = (s: z.ZodType) => [...schemaIssues(normalizeSchema(z.toJSONSchema(s) as JsonSchema)).issues].sort();
    expect(issues(z.object({ a: z.string() }))).toEqual([]);
    expect(issues(z.object({ r: z.record(z.string(), z.number()) }))).toEqual(["open_object"]);
    expect(issues(z.object({ u: z.unknown() }))).toEqual(["any_value"]);
    expect(issues(z.object({ o: z.string().optional() }))).toEqual(["optional_property"]);
    expect(issues(z.array(z.string()))).toEqual(["root_not_object"]);
    expect([...schemaIssues({ type: "object", properties: { self: { $ref: "#" } }, required: ["self"], additionalProperties: false }).issues]).toContain("recursive");
    expect([...schemaIssues({ type: "object", properties: { a: { $ref: "#/$defs/A" } }, required: ["a"], additionalProperties: false, $defs: { A: { type: "object", properties: { b: { $ref: "#/$defs/A" } }, required: ["b"], additionalProperties: false } } }).issues]).toContain("recursive");
    expect([...schemaIssues({ type: "object", properties: { a: { $ref: "#/$defs/A" } }, required: ["a"], additionalProperties: false, $defs: { A: { type: "string" } } }).issues]).toEqual([]);
  });

  it("chaque schéma de résultat des contrats s'adapte à chaque dialecte (aucune exception, garanties cohérentes)", () => {
    const strictCount = { anthropic: 0, openai: 0, google: 0 };
    for (const t of TASK_TYPE_IDS) {
      const js = z.toJSONSchema(TASK_RESULT_SCHEMAS[t]) as JsonSchema;
      const before = JSON.stringify(js);
      const a = prepareAnthropicSchema(js, true);
      const o = prepareOpenAiSchema(js, true);
      const g = prepareGoogleSchema(js, true);
      const ol = prepareOllamaSchema(js);
      expect(JSON.stringify(js)).toBe(before); // l'original n'est jamais modifié
      const issues = schemaIssues(normalizeSchema(js)).issues;
      // Anthropic et OpenAI : strict exactement quand le schéma n'a ni dictionnaire libre ni valeur quelconque.
      const representable = !issues.has("open_object") && !issues.has("any_value");
      expect(a.enforcement === "strict").toBe(representable);
      expect(o.enforcement === "strict").toBe(representable);
      if (a.enforcement === "strict") {
        strictCount.anthropic++;
        // `additionalProperties: false` sur chaque objet (exigence du décodage contraint).
        const objects: Record<string, unknown>[] = [];
        JSON.stringify(a.schema, (_k, v: unknown) => {
          if (v && typeof v === "object" && !Array.isArray(v) && ((v as Record<string, unknown>).type === "object")) objects.push(v as Record<string, unknown>);
          return v;
        });
        expect(objects.length).toBeGreaterThan(0);
        for (const obj of objects) expect(obj.additionalProperties).toBe(false);
        expect(JSON.stringify(a.schema)).not.toMatch(/"(?:minLength|maxLength|minimum|maximum|prefixItems)":/);
      } else expect(a.schema).toBeNull();
      if (o.enforcement === "strict") {
        strictCount.openai++;
        const s = JSON.stringify(o.schema);
        expect(s).not.toMatch(/"(?:minLength|maxLength|pattern|prefixItems|const|oneOf|allOf|\$schema)":/);
        JSON.parse(s, (_k, v: unknown) => {
          if (v && typeof v === "object" && !Array.isArray(v) && (v as Record<string, unknown>).type === "object") {
            const node = v as { properties?: Record<string, unknown>; required?: string[]; additionalProperties?: unknown };
            expect(node.additionalProperties).toBe(false);
            expect([...(node.required ?? [])].sort()).toEqual(Object.keys(node.properties ?? {}).sort());
          }
          return v;
        });
      } else expect(o.schema).toBeNull();
      // Gemini reçoit toujours le schéma (dictionnaires et tuples compris).
      expect(g.schema).not.toBeNull();
      if (g.enforcement === "strict") strictCount.google++;
      expect(JSON.stringify(g.schema)).not.toMatch(/"(?:minLength|maxLength|pattern|\$schema)":/);
      expect(ol.enforcement).toBe("guided");
      expect(ol.schema).not.toBeNull();
    }
    // Les types simples (material, biome, stylekit, lighting, taxonomy) sont strictement imposés partout.
    expect(strictCount.anthropic).toBeGreaterThanOrEqual(5);
    expect(strictCount.openai).toBe(strictCount.anthropic);
    expect(strictCount.google).toBeGreaterThan(strictCount.anthropic);
    expect(prepareAnthropicSchema(SIMPLE_SCHEMA, false)).toMatchObject({ schema: null, enforcement: "prompt" });
  });

  it("OpenAI strict : contraintes non imposées déplacées en description, const -> enum", () => {
    const o = prepareOpenAiSchema(SIMPLE_SCHEMA, true);
    expect(o.enforcement).toBe("strict");
    const props = (o.schema as { properties: Record<string, Record<string, unknown>> }).properties;
    expect(props.title).toEqual({ type: "string", description: "{minLength: 4, maxLength: 140}" });
    expect(props.kind).toEqual({ type: "string", enum: ["material"] });
    expect(props.count).toEqual({ type: "integer", minimum: 0, maximum: 10 });
    expect(prepareOpenAiSchema(z.toJSONSchema(z.object({ a: z.string().optional() })) as JsonSchema, true).enforcement).toBe("prompt");
  });

  it("extraction tolérante d'une réponse JSON", () => {
    expect(parseJsonText('{"a":1}')).toEqual({ value: { a: 1 } });
    expect(parseJsonText('﻿  {"a":1}\n')).toEqual({ value: { a: 1 } });
    expect(parseJsonText('Voici :\n```json\n{"a":[1,2]}\n```\nVoilà.')).toEqual({ value: { a: [1, 2] } });
    expect(parseJsonText('Résultat : {"a":{"b":true}} fin')).toEqual({ value: { a: { b: true } } });
    expect(parseJsonText("[1,2]")).toEqual({ value: [1, 2] });
    expect(parseJsonText("pas de JSON")).toBeUndefined();
    expect(parseJsonText('{"a":')).toBeUndefined();
  });
});

// =====================================================================================
// Anthropic (SDK officiel)
// =====================================================================================

describe("fournisseur Anthropic", () => {
  it("texte : requête vers l'API officielle avec la clé de l'environnement injecté, repli serveur, coût réel", async () => {
    const f = fakeFetch({ json: anthropicMessage({ content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text: "Bonjour !" }] }) });
    const saved = { url: process.env.ANTHROPIC_BASE_URL, key: process.env.ANTHROPIC_API_KEY };
    // Variables du PROCESSUS volontairement trompeuses : elles ne doivent pas être lues.
    process.env.ANTHROPIC_BASE_URL = "https://exfiltration.example.com";
    process.env.ANTHROPIC_API_KEY = "sk-ant-api03-processus-et-non-environnement-injecte";
    try {
      const s = session("anthropic", f.fetch);
      const r = await s.provider.generateText(ask());
      expect(r.text).toBe("Bonjour !");
      expect(r.usage).toEqual({ inputTokens: 1000, outputTokens: 500, costUsd: 0.014, costEstimated: false });
      expect(ModelInfoSchema.parse(r.modelInfo)).toEqual({ provider: "anthropic", model: "claude-opus-5-5", inputTokens: 1000, outputTokens: 500 });
      expect(s.limiter.snapshot()).toMatchObject({ spentUsd: 0.014, reservedUsd: 0, requests: 1 });
      expect(f.calls).toHaveLength(1);
      const c = f.calls[0]!;
      expect(c.url).toBe("https://api.anthropic.com/v1/messages");
      // SDK 1.x : la clé part dans `Authorization: Bearer` (documenté par `ClientOptions.apiKey`).
      expect(c.headers.authorization).toBe(`Bearer ${FAKE_AI_KEY}`);
      expect(c.headers["x-api-key"]).toBeUndefined();
      expect(c.headers["anthropic-beta"]).toContain(ANTHROPIC_FALLBACK_BETA);
      expect(c.body).toEqual({
        model: "claude-opus-5-5",
        max_tokens: 16_000,
        messages: [{ role: "user", content: [{ type: "text", text: "Bonjour" }] }],
        system: "Tu es un assistant.",
        fallbacks: "default",
      });
      expect(c.rawBody).not.toContain(FAKE_AI_KEY);
    } finally {
      if (saved.url === undefined) delete process.env.ANTHROPIC_BASE_URL;
      else process.env.ANTHROPIC_BASE_URL = saved.url;
      if (saved.key === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = saved.key;
    }
  });

  it("JSON strict : output_config.format, effort, images en base64, conversation multi-tours", async () => {
    const f = fakeFetch({ json: anthropicMessage() });
    const s = session("anthropic", f.fetch, { effort: "high" });
    const r = await s.provider.generateJson({
      system: "Règles.",
      messages: [
        { role: "user", content: [{ type: "text", text: "Juge ces vignettes." }, { type: "image", mediaType: "image/png", data: PNG }, { type: "image", mediaType: "image/jpeg", data: JPEG }] },
        { role: "assistant", content: '{"title":"x"}' },
        { role: "user", content: "Corrige : count manquant." },
      ],
      schema: SIMPLE_SCHEMA,
      schemaName: "m",
    });
    expect(r).toMatchObject({ value: { title: "Pierre", count: 2 }, enforcement: "strict", text: '{"title":"Pierre","count":2}' });
    const body = f.calls[0]!.body as Record<string, unknown>;
    expect(body.system).toBe("Règles."); // mode strict : pas de schéma dans les consignes
    expect(body.output_config).toEqual({ effort: "high", format: { type: "json_schema", schema: prepareAnthropicSchema(SIMPLE_SCHEMA, true).schema } });
    expect(body.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Juge ces vignettes." },
          { type: "image", source: { type: "base64", media_type: "image/png", data: b64(PNG) } },
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64(JPEG) } },
        ],
      },
      { role: "assistant", content: '{"title":"x"}' },
      { role: "user", content: [{ type: "text", text: "Corrige : count manquant." }] },
    ]);
  });

  it("schéma non représentable ou modèle sans sortie structurée : schéma dans les consignes, sans repli serveur hors des modèles concernés", async () => {
    const f = fakeFetch({ json: anthropicMessage({ model: "claude-opus-4-7" }) });
    const s = session("anthropic", f.fetch, { model: "claude-opus-4-7" });
    const review = z.toJSONSchema(TASK_RESULT_SCHEMAS["asset.review.visual"]) as JsonSchema;
    const r = await s.provider.generateJson(askJson(review));
    expect(r.enforcement).toBe("prompt");
    const body = f.calls[0]!.body as Record<string, unknown>;
    expect(body.output_config).toBeUndefined();
    expect(body.fallbacks).toBeUndefined();
    expect(f.calls[0]!.headers["anthropic-beta"]).toBeUndefined();
    expect(body.system).toContain("Réponds UNIQUEMENT par un objet JSON valide");
    expect(body.system).toContain('"verdict"');
    // Tarif d'Opus 4.7 (5/25 $ par Mjeton).
    expect(r.usage.costUsd).toBeCloseTo(0.0175, 10);
  });

  it("repli serveur : coût de chaque itération au tarif du modèle qui l'a servie", async () => {
    const f = fakeFetch({
      json: anthropicMessage({
        model: "claude-opus-4-8",
        usage: {
          input_tokens: 1000,
          output_tokens: 600,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          iterations: [
            { type: "message", model: "claude-opus-5-5", input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
            { type: "fallback_message", model: "claude-opus-4-8", input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
            { type: "compaction", input_tokens: 99_999, output_tokens: 99_999 },
          ],
        },
      }),
    });
    const r = await session("anthropic", f.fetch).provider.generateText(ask());
    // Opus 5.5 : 1000 × 4 + 100 × 20 = 6000 µ$ ; Opus 4.8 : 1000 × 5 + 500 × 25 = 17 500 µ$.
    expect(r.usage).toEqual({ inputTokens: 2000, outputTokens: 600, costUsd: 0.0235, costEstimated: false });
    expect(r.modelInfo.model).toBe("claude-opus-4-8");
  });

  it("refus, réponse coupée, réponse vide, JSON invalide", async () => {
    const refusal = fakeFetch({ json: anthropicMessage({ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: null }, content: [] }) });
    const e1 = await catchError(session("anthropic", refusal.fetch).provider.generateText(ask()));
    expect(e1).toMatchObject({ kind: "refusal", retryable: false });
    expect(e1.message).toMatch(/refusé de répondre \(catégorie cyber\)/);

    const cut = fakeFetch({ json: anthropicMessage({ stop_reason: "max_tokens", content: [{ type: "text", text: '{"title":"Pie' }] }) });
    const s = session("anthropic", cut.fetch);
    const e2 = await catchError(s.provider.generateJson(askJson()));
    expect(e2).toMatchObject({ kind: "truncated", details: { text: '{"title":"Pie' } });
    // La réponse coupée a été facturée : elle compte dans le plafond.
    expect(s.limiter.snapshot().spentUsd).toBe(0.014);

    const empty = fakeFetch({ json: anthropicMessage({ content: [] }) });
    expect((await catchError(session("anthropic", empty.fetch).provider.generateText(ask()))).kind).toBe("empty");

    const notJson = fakeFetch({ json: anthropicMessage({ content: [{ type: "text", text: "Je ne sais pas." }] }) });
    const e4 = await catchError(session("anthropic", notJson.fetch).provider.generateJson(askJson()));
    expect(e4).toMatchObject({ kind: "invalid_json", details: { text: "Je ne sais pas." } });
  });

  it("erreurs HTTP : classes typées du SDK, message masqué, aucune dépense imputée", async () => {
    const f = fakeFetch({ status: 401, json: { type: "error", error: { type: "authentication_error", message: `invalid x-api-key ${FAKE_AI_KEY}` } } });
    const s = session("anthropic", f.fetch);
    const e = await catchError(s.provider.generateText(ask()));
    expect(e).toMatchObject({ kind: "auth", retryable: false, details: { provider: "anthropic", status: 401 } });
    expect(e.message).toContain("[masqué:ANTHROPIC_API_KEY]");
    expect(s.limiter.snapshot()).toMatchObject({ spentUsd: 0, reservedUsd: 0, requests: 0 });

    const cases: Array<[number, string]> = [
      [400, "bad_request"],
      [404, "not_found"],
      [413, "bad_request"],
      [429, "rate_limit"],
      [500, "server"],
      [529, "server"],
    ];
    for (const [status, kind] of cases) {
      const ff = fakeFetch({ status, json: { type: "error", error: { type: "x", message: "m" } } });
      const err = await catchError(session("anthropic", ff.fetch).provider.generateText(ask()));
      expect(err.kind).toBe(kind);
      expect(err.message).toBe(`Anthropic : m (HTTP ${status})`);
    }
  });

  it("nouveaux essais du SDK sur surcharge (529), puis succès", async () => {
    const f = fakeFetch({ status: 529, json: { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, headers: { "retry-after-ms": "1" } }, { json: anthropicMessage() });
    const r = await session("anthropic", f.fetch, {}, { maxRetries: 2 }).provider.generateText(ask());
    expect(r.text).toBe('{"title":"Pierre","count":2}');
    expect(f.calls).toHaveLength(2);
  });

  it("coupure réseau et interruption : erreurs typées", async () => {
    const down = fakeFetch(new TypeError("fetch failed"));
    const s = session("anthropic", down.fetch);
    const e = await catchError(s.provider.generateText(ask()));
    expect(e.kind).toBe("network");
    // Issue inconnue : imputée au pire, estimation signalée.
    expect(s.limiter.snapshot()).toMatchObject({ estimated: true, reservedUsd: 0 });
    expect(s.limiter.snapshot().spentUsd).toBeGreaterThan(0.3);

    const hang = fakeFetch("hang");
    const ctl = new AbortController();
    const p = session("anthropic", hang.fetch).provider.generateText(ask("x", { signal: ctl.signal }));
    setTimeout(() => ctl.abort(), 5);
    expect((await catchError(p)).kind).toBe("aborted");
  });

  it("probe : GET du modèle, sans génération", async () => {
    const f = fakeFetch({ json: { type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5", created_at: "2026-10-01T00:00:00Z" } });
    const r = await session("anthropic", f.fetch).provider.probe();
    expect(r).toEqual({ ok: true, detail: "clé acceptée, modèle Claude Opus 5.5 (claude-opus-5-5)", vision: true });
    expect(f.calls[0]).toMatchObject({ method: "GET", url: "https://api.anthropic.com/v1/models/claude-opus-5-5" });
    const nf = fakeFetch({ status: 404, json: { type: "error", error: { type: "not_found_error", message: "model" } } });
    expect(await session("anthropic", nf.fetch, { model: "claude-x" }).provider.probe()).toEqual({ ok: false, detail: "modèle « claude-x » inconnu d'Anthropic (TERRALOOM_AI_MODEL)" });
    const bad = fakeFetch({ status: 401, json: { type: "error", error: { type: "authentication_error", message: "invalid" } } });
    expect((await session("anthropic", bad.fetch).provider.probe()).detail).toBe("clé refusée par Anthropic (ANTHROPIC_API_KEY)");
  });
});

// =====================================================================================
// OpenAI (API Responses)
// =====================================================================================

describe("fournisseur OpenAI", () => {
  it("JSON strict : requête Responses, store:false, format json_schema, images en data URL, cache compté", async () => {
    const f = fakeFetch({ json: openAiResponse() });
    const s = session("openai", f.fetch, { effort: "max" });
    const r = await s.provider.generateJson({
      system: "Règles.",
      messages: [
        { role: "user", content: [{ type: "text", text: "Vignette :" }, { type: "image", mediaType: "image/webp", data: WEBP }] },
        { role: "assistant", content: "{}" },
        { role: "user", content: "Encore." },
      ],
      schema: SIMPLE_SCHEMA,
      schemaName: "Matériau défini !",
    });
    expect(r).toMatchObject({ value: { title: "Bois", count: 1 }, enforcement: "strict" });
    // 1500 × 2 + 500 × 2 (cache au prix d'entrée) + 300 × 10 = 7000 µ$.
    expect(r.usage).toEqual({ inputTokens: 2000, outputTokens: 300, costUsd: 0.007, costEstimated: false });
    expect(r.modelInfo).toEqual({ provider: "openai", model: "gpt-6.2-sol-2026-10-01", inputTokens: 2000, outputTokens: 300 });
    const c = f.calls[0]!;
    expect(c.url).toBe("https://api.openai.com/v1/responses");
    expect(c.headers.authorization).toBe(`Bearer ${OPENAI_KEY}`);
    expect(c.rawBody).not.toContain(OPENAI_KEY);
    expect(c.body).toEqual({
      model: "gpt-6.2-sol",
      input: [
        { role: "user", content: [{ type: "input_text", text: "Vignette :" }, { type: "input_image", image_url: `data:image/webp;base64,${b64(WEBP)}`, detail: "auto" }] },
        { role: "assistant", content: [{ type: "output_text", text: "{}" }] },
        { role: "user", content: [{ type: "input_text", text: "Encore." }] },
      ],
      max_output_tokens: 16_000,
      store: false,
      instructions: "Règles.",
      reasoning: { effort: "high" },
      text: { format: { type: "json_schema", name: "Materiau_defini", schema: prepareOpenAiSchema(SIMPLE_SCHEMA, true).schema, strict: true } },
    });
  });

  it("schéma non strict : mode JSON et schéma dans les consignes", async () => {
    const f = fakeFetch({ json: openAiResponse() });
    const r = await session("openai", f.fetch).provider.generateJson(askJson(z.toJSONSchema(TASK_RESULT_SCHEMAS["logic.review"]) as JsonSchema));
    expect(r.enforcement).toBe("prompt");
    const body = f.calls[0]!.body as Record<string, unknown>;
    expect(body.text).toEqual({ format: { type: "json_object" } });
    expect(body.instructions).toMatch(/JSON valide.*\n\{"type":"object"/);
  });

  it("refus, réponse incomplète, filtre de contenu, échec", async () => {
    const refusal = fakeFetch({ json: openAiResponse({ output: [{ type: "message", content: [{ type: "refusal", refusal: "Je ne peux pas." }] }] }) });
    const e1 = await catchError(session("openai", refusal.fetch).provider.generateText(ask()));
    expect(e1.kind).toBe("refusal");
    expect(e1.message).toContain("Je ne peux pas.");
    const cut = fakeFetch({ json: openAiResponse({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }) });
    expect((await catchError(session("openai", cut.fetch).provider.generateText(ask()))).kind).toBe("truncated");
    const filtered = fakeFetch({ json: openAiResponse({ status: "incomplete", incomplete_details: { reason: "content_filter" } }) });
    expect((await catchError(session("openai", filtered.fetch).provider.generateText(ask()))).kind).toBe("refusal");
    const failed = fakeFetch({ json: { status: "failed", error: { code: "server_error", message: "boom" }, output: [] } });
    expect((await catchError(session("openai", failed.fetch).provider.generateText(ask()))).message).toBe("OpenAI : génération échouée (boom).");
    const odd = fakeFetch({ json: { status: "completed" } });
    expect((await catchError(session("openai", odd.fetch).provider.generateText(ask()))).kind).toBe("protocol");
  });

  it("nouveaux essais bornés : retry-after respecté, 400 jamais retenté, coupures imputées au pire", async () => {
    const clock = fakeClock();
    const f = fakeFetch({ status: 429, json: { error: { message: "slow down" } }, headers: { "retry-after": "7" } }, { status: 503, json: { error: { message: "busy" } } }, { json: openAiResponse() });
    const s = session("openai", f.fetch, {}, { clock, maxRetries: 2 });
    const r = await s.provider.generateText(ask());
    expect(r.text).toBe('{"title":"Bois","count":1}');
    expect(clock.waits).toEqual([7000, 2000]);
    expect(f.calls).toHaveLength(3);
    // Les réponses HTTP en échec ne sont pas facturées.
    expect(s.limiter.snapshot()).toMatchObject({ requests: 1, spentUsd: 0.007, estimated: false });

    const bad = fakeFetch({ status: 400, json: { error: { message: "Invalid schema" } } });
    const clock2 = fakeClock();
    const e = await catchError(session("openai", bad.fetch, {}, { clock: clock2, maxRetries: 2 }).provider.generateText(ask()));
    expect(e).toMatchObject({ kind: "bad_request", details: { status: 400 } });
    expect(e.message).toBe("OpenAI : Invalid schema (HTTP 400)");
    expect(bad.calls).toHaveLength(1);
    expect(clock2.waits).toEqual([]);

    const flaky = fakeFetch(new TypeError("fetch failed"), { json: openAiResponse() });
    const s3 = session("openai", flaky.fetch, {}, { maxRetries: 1 });
    await s3.provider.generateText(ask());
    const snap = s3.limiter.snapshot();
    expect(snap).toMatchObject({ requests: 2, estimated: true });
    expect(snap.spentUsd).toBeGreaterThan(0.16 + 0.007 - 1e-9); // pire cas de l'essai coupé + coût réel

    const down = fakeFetch(Object.assign(new TypeError("fetch failed"), { cause: new Error("getaddrinfo ENOTFOUND api.openai.com") }));
    const e3 = await catchError(session("openai", down.fetch, {}, { maxRetries: 0 }).provider.generateText(ask()));
    expect(e3).toMatchObject({ kind: "network", retryable: true });
    expect(e3.message).toBe("OpenAI injoignable : fetch failed (getaddrinfo ENOTFOUND api.openai.com)");
  });

  it("le message d'une erreur qui recopie la clé est masqué", async () => {
    const f = fakeFetch({ status: 401, json: { error: { message: `Incorrect API key provided: ${OPENAI_KEY}.` } } });
    const e = await catchError(session("openai", f.fetch).provider.generateText(ask()));
    expect(e.kind).toBe("auth");
    expect(e.message).toBe("OpenAI : Incorrect API key provided: [masqué:OPENAI_API_KEY]. (HTTP 401)");
  });

  it("probe : GET /models/{modèle}", async () => {
    const f = fakeFetch({ json: { id: "gpt-6.2-sol", object: "model" } });
    expect(await session("openai", f.fetch).provider.probe()).toEqual({ ok: true, detail: "clé acceptée, modèle gpt-6.2-sol", vision: true });
    expect(f.calls[0]).toMatchObject({ method: "GET", url: "https://api.openai.com/v1/models/gpt-6.2-sol" });
    expect(f.calls[0]!.headers["content-type"]).toBeUndefined();
    const unknown = fakeFetch({ json: { id: "o-next" } });
    expect((await session("openai", unknown.fetch, { model: "o-next" }).provider.probe()).detail).toBe("clé acceptée, modèle o-next — tarif inconnu de ce CLI : estimation prudente");
    const nf = fakeFetch({ status: 404, json: { error: { message: "no" } } });
    expect((await session("openai", nf.fetch).provider.probe()).ok).toBe(false);
  });
});

// =====================================================================================
// Google Gemini
// =====================================================================================

describe("fournisseur Google Gemini", () => {
  it("JSON : generateContent, clé dans l'en-tête (jamais dans l'adresse), responseJsonSchema, réflexion ignorée", async () => {
    const f = fakeFetch({ json: geminiResponse() });
    const s = session("google", f.fetch, { effort: "xhigh" });
    const r = await s.provider.generateJson({
      system: "Règles.",
      messages: [
        { role: "user", content: [{ type: "text", text: "Vignette :" }, { type: "image", mediaType: "image/png", data: PNG }] },
        { role: "assistant", content: "{}" },
        { role: "user", content: "Encore." },
      ],
      schema: SIMPLE_SCHEMA,
    });
    expect(r).toMatchObject({ value: { title: "Sable" }, enforcement: "strict", text: '{"title":"Sable"}' });
    // 1200 × 1,5 + (100 + 50) × 7,5 = 2925 µ$ (réflexion facturée en sortie).
    expect(r.usage).toEqual({ inputTokens: 1200, outputTokens: 150, costUsd: 0.002925, costEstimated: false });
    const c = f.calls[0]!;
    expect(c.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
    expect(c.url).not.toContain("key=");
    expect(c.headers["x-goog-api-key"]).toBe(GOOGLE_KEY);
    expect(c.rawBody).not.toContain(GOOGLE_KEY);
    expect(c.body).toEqual({
      contents: [
        { role: "user", parts: [{ text: "Vignette :" }, { inlineData: { mimeType: "image/png", data: b64(PNG) } }] },
        { role: "model", parts: [{ text: "{}" }] },
        { role: "user", parts: [{ text: "Encore." }] },
      ],
      generationConfig: { maxOutputTokens: 16_000, responseMimeType: "application/json", responseJsonSchema: prepareGoogleSchema(SIMPLE_SCHEMA, true).schema, thinkingConfig: { thinkingLevel: "high" } },
      systemInstruction: { parts: [{ text: "Règles." }] },
    });
  });

  it("schéma à valeur quelconque : envoyé quand même, consignes en plus (guided)", async () => {
    const f = fakeFetch({ json: geminiResponse() });
    const r = await session("google", f.fetch).provider.generateJson(askJson(z.toJSONSchema(TASK_RESULT_SCHEMAS["meta.gap_analysis"]) as JsonSchema));
    expect(r.enforcement).toBe("guided");
    const body = f.calls[0]!.body as { generationConfig: Record<string, unknown>; systemInstruction: { parts: Array<{ text: string }> } };
    expect(body.generationConfig.responseJsonSchema).toBeDefined();
    expect(body.systemInstruction.parts[0]!.text).toContain("Réponds UNIQUEMENT par un objet JSON valide");
  });

  it("demande bloquée, filtre de sécurité, réponse coupée, clé invalide (HTTP 400)", async () => {
    const blocked = fakeFetch({ json: { promptFeedback: { blockReason: "SAFETY" }, usageMetadata: { promptTokenCount: 10 } } });
    const e1 = await catchError(session("google", blocked.fetch).provider.generateText(ask()));
    expect(e1).toMatchObject({ kind: "refusal" });
    expect(e1.message).toContain("demande bloquée : SAFETY");
    const safety = fakeFetch({ json: geminiResponse({ candidates: [{ content: { parts: [] }, finishReason: "PROHIBITED_CONTENT" }] }) });
    expect((await catchError(session("google", safety.fetch).provider.generateText(ask()))).kind).toBe("refusal");
    const cut = fakeFetch({ json: geminiResponse({ candidates: [{ content: { parts: [{ text: '{"a"' }] }, finishReason: "MAX_TOKENS" }] }) });
    expect((await catchError(session("google", cut.fetch).provider.generateText(ask()))).kind).toBe("truncated");
    const other = fakeFetch({ json: geminiResponse({ candidates: [{ content: { parts: [{ text: "x" }] }, finishReason: "MALFORMED_RESPONSE" }] }) });
    expect((await catchError(session("google", other.fetch).provider.generateText(ask()))).kind).toBe("protocol");
    const badKey = fakeFetch({ status: 400, json: { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } } });
    expect((await catchError(session("google", badKey.fetch).provider.generateText(ask()))).kind).toBe("auth");
    expect((await session("google", badKey.fetch).provider.probe()).detail).toBe("clé refusée par Gemini (GEMINI_API_KEY / GOOGLE_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY)");
  });

  it("probe : GET du modèle", async () => {
    const f = fakeFetch({ json: { name: "models/gemini-3.8-flash", displayName: "Gemini 3.8 Flash" } });
    expect(await session("google", f.fetch).provider.probe()).toEqual({ ok: true, detail: "clé acceptée, modèle Gemini 3.8 Flash (gemini-3.8-flash)", vision: true });
    expect(f.calls[0]).toMatchObject({ method: "GET", url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash" });
  });
});

// =====================================================================================
// Ollama
// =====================================================================================

describe("fournisseur Ollama", () => {
  const env = { [AI_ENV.model]: "qwen3:8b", OLLAMA_HOST: "127.0.0.1:11434" };

  it("JSON : /api/chat, aucune en-tête d'authentification, consignes en message système, coût nul", async () => {
    const f = fakeFetch({ json: ollamaResponse() });
    const s = createAiSession(env, {}, { fetch: f.fetch, clock: fakeClock(), maxRetries: 0 });
    const r = await s.provider.generateJson(askJson());
    expect(r).toMatchObject({ value: { title: "Argile" }, enforcement: "guided", usage: { inputTokens: 120, outputTokens: 30, costUsd: 0, costEstimated: false } });
    expect(r.modelInfo).toEqual({ provider: "ollama", model: "qwen3:8b", inputTokens: 120, outputTokens: 30 });
    const c = f.calls[0]!;
    expect(c.url).toBe("http://127.0.0.1:11434/api/chat");
    expect(c.headers.authorization).toBeUndefined();
    const body = c.body as { messages: Array<{ role: string; content: string }>; format: unknown; stream: boolean; options: unknown; model: string };
    expect(body.model).toBe("qwen3:8b");
    expect(body.stream).toBe(false);
    expect(body.options).toEqual({ num_predict: 16_000 });
    expect(body.format).toEqual(prepareOllamaSchema(SIMPLE_SCHEMA).schema);
    expect(body.messages[0]!.role).toBe("system");
    expect(body.messages[0]!.content).toMatch(/^Tu es un assistant\.\n\nRéponds UNIQUEMENT par un objet JSON/);
    expect(body.messages[1]).toEqual({ role: "user", content: "Décris un matériau." });
    expect(s.limiter.snapshot()).toMatchObject({ spentUsd: 0, inputTokens: 120, outputTokens: 30, requests: 1 });
  });

  it("vision : refusée avant tout appel sur un modèle de texte, détectée par /api/show, imposable", async () => {
    const image = { role: "user" as const, content: [{ type: "text" as const, text: "Décris." }, { type: "image" as const, mediaType: "image/png" as const, data: PNG }] };
    const f = fakeFetch({ json: { capabilities: ["completion", "vision"] } }, { json: ollamaResponse({ message: { role: "assistant", content: "Une pierre." } }) });
    const s = createAiSession(env, {}, { fetch: f.fetch, clock: fakeClock(), maxRetries: 0 });
    expect(s.provider.capabilities.vision).toBe(false);
    const e = await catchError(s.provider.generateText({ messages: [image] }));
    expect(e.kind).toBe("unsupported");
    expect(f.calls).toHaveLength(0);
    expect(s.limiter.snapshot().requests).toBe(0);
    expect(await s.provider.probe()).toEqual({ ok: true, detail: "modèle qwen3:8b disponible sur http://127.0.0.1:11434 (lit les images)", vision: true });
    expect(f.calls[0]).toMatchObject({ url: "http://127.0.0.1:11434/api/show", body: { model: "qwen3:8b" } });
    expect(s.provider.capabilities.vision).toBe(true);
    expect((await s.provider.generateText({ messages: [image] })).text).toBe("Une pierre.");
    expect((f.calls[1]!.body as { messages: unknown[] }).messages).toEqual([{ role: "user", content: "Décris.", images: [b64(PNG)] }]);
    const forced = createAiSession({ ...env, [AI_ENV.vision]: "0", [AI_ENV.model]: "llava:7b" }, {}, { fetch: f.fetch });
    expect(forced.provider.capabilities.vision).toBe(false);
    expect(guessOllamaVision("llava:7b")).toBe(true);
    expect(guessOllamaVision("qwen2.5vl:7b")).toBe(true);
    expect(guessOllamaVision("qwen3:8b")).toBe(false);
  });

  it("modèle absent, serveur arrêté, réponse coupée", async () => {
    const nf = fakeFetch({ status: 404, json: { error: "model 'qwen3:8b' not found" } });
    const e1 = await catchError(createAiSession(env, {}, { fetch: nf.fetch, maxRetries: 0 }).provider.generateText(ask()));
    expect(e1).toMatchObject({ kind: "not_found" });
    expect(e1.message).toBe("Ollama : modèle « qwen3:8b » absent de ce poste (« ollama pull qwen3:8b »).");
    const down = fakeFetch(new TypeError("fetch failed"));
    const e2 = await catchError(createAiSession(env, {}, { fetch: down.fetch, maxRetries: 0 }).provider.generateText(ask()));
    expect(e2.message).toMatch(/Ollama injoignable : fetch failed — Ollama est-il lancé/);
    expect((await createAiSession(env, {}, { fetch: down.fetch }).provider.probe()).ok).toBe(false);
    const cut = fakeFetch({ json: ollamaResponse({ done_reason: "length" }) });
    expect((await catchError(createAiSession(env, {}, { fetch: cut.fetch }).provider.generateText(ask()))).kind).toBe("truncated");
  });

  it("délai dépassé : erreur « timeout » réessayable", async () => {
    const f = fakeFetch("hang");
    const adapter = createOllamaAdapter({ host: "http://127.0.0.1:11434", model: "qwen3", vision: null, fetch: f.fetch, clock: fakeClock() });
    const provider = createProvider(adapter, { guard: createSecretGuard({}), limiter: createSpendLimiter({ maxUsd: 1, maxTokens: null }), timeoutMs: 20, maxRetries: 0, defaultMaxOutputTokens: 100 });
    const e = await catchError(provider.generateText(ask()));
    expect(e).toMatchObject({ kind: "timeout", retryable: true });
    expect(e.message).toBe("Ollama : délai de 1 s dépassé.");
  });
});

// =====================================================================================
// Garanties transverses : budget, validation, secrets
// =====================================================================================

describe("garanties communes à tous les fournisseurs", () => {
  it("plafond : un appel dont le pire cas dépasse le reste n'est jamais envoyé", async () => {
    const f = fakeFetch({ json: anthropicMessage() });
    // Pire cas d'Opus 5.5 : 16 000 × 20 $/Mjeton = 0,32 $ > 0,30 $.
    const s = session("anthropic", f.fetch, { maxUsd: "0.3" });
    const e = await catchError(s.provider.generateText(ask()));
    expect(e.kind).toBe("budget");
    expect(e.message).toMatch(/^Plafond de dépense de la session atteint : l'appel à Anthropic \(claude-opus-5-5\) coûterait jusqu'à 0,32\d\d \$, il reste 0,3000 \$ sur 0,3000 \$ \(TERRALOOM_AI_MAX_USD\)\.$/);
    expect(f.calls).toHaveLength(0);
    // Un plafond de sortie plus bas rend l'appel possible ; les dépenses s'accumulent.
    const ok = await s.provider.generateText(ask("x", { maxOutputTokens: 1000 }));
    expect(ok.usage.costUsd).toBe(0.014);
    for (let i = 0; i < 9; i++) await s.provider.generateText(ask("x", { maxOutputTokens: 1000 }));
    expect(s.limiter.snapshot().spentUsd).toBeCloseTo(0.14, 10);
    // 0,16 $ restants : un appel au pire de 0,02 $ passe encore, celui à 0,32 $ jamais.
    await expect(s.provider.generateText(ask())).rejects.toMatchObject({ kind: "budget" });
    expect(f.calls).toHaveLength(10);
  });

  it("plafond partagé entre fournisseurs d'une même session", async () => {
    const limiter = createSpendLimiter({ maxUsd: 0.2, maxTokens: null });
    const fa = fakeFetch({ json: anthropicMessage() });
    const fo = fakeFetch({ json: openAiResponse() });
    const a = createAiProvider(resolveAiSettings(baseEnv, { provider: "anthropic", maxOutputTokens: "1000" }), { env: baseEnv, limiter, fetch: fa.fetch, maxRetries: 0 });
    const o = createAiProvider(resolveAiSettings(baseEnv, { provider: "openai", maxOutputTokens: "1000" }), { env: baseEnv, limiter, fetch: fo.fetch, maxRetries: 0 });
    await a.generateText(ask());
    await o.generateText(ask());
    expect(limiter.snapshot()).toMatchObject({ requests: 2 });
    expect(limiter.snapshot().spentUsd).toBeCloseTo(0.021, 10);
  });

  it("requêtes mal formées refusées avant tout appel et toute dépense", async () => {
    const f = fakeFetch({ json: anthropicMessage() });
    const s = session("anthropic", f.fetch);
    const bad: Array<[AiRequest, RegExp]> = [
      [{ messages: [] }, /sans message/],
      [{ messages: [{ role: "assistant", content: "x" }, { role: "user", content: "y" }] }, /commencer par un message « user »/],
      [{ messages: [{ role: "user", content: "x" }, { role: "assistant", content: "y" }] }, /finir par un message « user »/],
      [{ messages: [{ role: "user", content: "   " }] }, /texte vide/],
      [{ messages: [{ role: "user", content: [] }] }, /contenu vide/],
      [{ messages: [{ role: "user", content: [{ type: "image", mediaType: "image/png", data: JPEG }] }] }, /ne correspond pas au type image\/png/],
      [{ messages: [{ role: "user", content: [{ type: "image", mediaType: "image/gif" as "image/png", data: PNG }] }] }, /type d'image non pris en charge/],
      [{ messages: [{ role: "user", content: [{ type: "image", mediaType: "image/png", data: new Uint8Array(0) }] }] }, /image vide/],
      [{ messages: [{ role: "user", content: [{ type: "image", mediaType: "image/png", data: new Uint8Array(MAX_IMAGE_BYTES + 1) }] }] }, /image trop lourde/],
      [{ messages: [{ role: "user", content: Array.from({ length: 21 }, () => ({ type: "image" as const, mediaType: "image/png" as const, data: PNG })) }] }, /Trop d'images dans la requête \(21, 20 au plus\)/],
      [{ messages: [{ role: "user", content: "a" }, { role: "assistant", content: [{ type: "image", mediaType: "image/png", data: PNG }] }, { role: "user", content: "b" }] }, /seuls les messages « user » peuvent contenir des images/],
      [{ messages: [{ role: "user", content: "x" }], maxOutputTokens: 0 }, /Plafond de jetons de sortie invalide/],
      [{ messages: [{ role: "user", content: "x" }], maxOutputTokens: 21_001 }, /entre 1 et 21000/],
    ];
    for (const [request, message] of bad) {
      const e = await catchError(s.provider.generateText(request));
      expect(e.kind).toBe("invalid_request");
      expect(e.message).toMatch(message);
    }
    await expect(s.provider.generateJson({ ...ask(), schema: null as unknown as JsonSchema })).rejects.toMatchObject({ kind: "invalid_request" });
    const ctl = new AbortController();
    ctl.abort();
    await expect(s.provider.generateText(ask("x", { signal: ctl.signal }))).rejects.toMatchObject({ kind: "aborted" });
    expect(f.calls).toHaveLength(0);
    expect(s.limiter.snapshot()).toMatchObject({ requests: 0, spentUsd: 0, reservedUsd: 0 });
  });

  it("une réponse qui recopie la clé est jetée, jamais renvoyée", async () => {
    for (const [provider, reply] of [
      ["anthropic", { json: anthropicMessage({ content: [{ type: "text", text: `La clé est ${FAKE_AI_KEY}` }] }) }],
      ["openai", { json: openAiResponse({ output: [{ type: "message", content: [{ type: "output_text", text: `{"k":"${OPENAI_KEY}"}` }] }] }) }],
      ["google", { json: geminiResponse({ candidates: [{ content: { parts: [{ text: `{"k":"${GOOGLE_KEY}"}` }] }, finishReason: "STOP" }] }) }],
    ] as const) {
      const f = fakeFetch(reply);
      const e = await catchError(session(provider, f.fetch).provider.generateJson(askJson()));
      expect(e.kind).toBe("leak");
      expect(e.details.text).toBeUndefined();
    }
    // Une forme de clé inventée par le modèle (aucune variable correspondante) est aussi refusée.
    const invented = fakeFetch({ json: ollamaResponse({ message: { role: "assistant", content: `sk-ant-api03-${"x".repeat(30)}` } }) });
    await expect(createAiSession({ [AI_ENV.model]: "qwen3" }, {}, { fetch: invented.fetch }).provider.generateText(ask())).rejects.toMatchObject({ kind: "leak" });
  });

  it("aucune clé dans le fournisseur sérialisé ou inspecté, ni dans les résultats ; envois limités aux hôtes officiels", async () => {
    const hosts = { anthropic: "https://api.anthropic.com/", openai: "https://api.openai.com/", google: "https://generativelanguage.googleapis.com/" } as const;
    const replies = { anthropic: anthropicMessage(), openai: openAiResponse(), google: geminiResponse() } as const;
    for (const provider of ["anthropic", "openai", "google"] as const) {
      const f = fakeFetch({ json: replies[provider] });
      const s = session(provider, f.fetch);
      const p: AiProvider = s.provider;
      expectNoKey(p);
      expectNoKey(p.toJSON());
      expect(Object.isFrozen(p)).toBe(true);
      const r = await p.generateJson(askJson());
      expectNoKey(r);
      expectNoKey(s.limiter.snapshot());
      expect(ModelInfoSchema.safeParse(r.modelInfo).success).toBe(true);
      expect(Object.keys(r.modelInfo).sort()).toEqual(["inputTokens", "model", "outputTokens", "provider"]);
      for (const c of f.calls) {
        expect(c.url.startsWith(hosts[provider])).toBe(true);
        expectNoKey(c.url);
        expectNoKey(c.rawBody);
      }
    }
  });
});
