/**
 * Fournisseur Ollama (modèles locaux), par `POST {hôte}/api/chat`.
 *
 * - Aucune clé : rien de secret ne part. Hôte : `OLLAMA_HOST` (même convention que l'outil
 *   `ollama` : « 127.0.0.1:11434 », « http://machine:11434 »…), par défaut le poste local.
 * - Modèle : obligatoire (`TERRALOOM_AI_MODEL`, un nom de « ollama list »).
 * - Sortie structurée : `format` reçoit le schéma JSON (grammaire côté Ollama, mode `guided`),
 *   et le schéma figure aussi dans les consignes.
 * - Vision : d'après `capabilities` de `/api/show` (après `probe`), à défaut d'après le nom du
 *   modèle ; `TERRALOOM_AI_VISION` l'impose.
 * - Coût nul : le plafond en dollars ne joue pas, le plafond de jetons s'applique s'il est fixé.
 */
import {
  AiError,
  FREE_PRICE,
  at,
  base64Of,
  commonErrorMessage,
  httpJson,
  nonNegInt,
  normalizeSchema,
  partsOf,
  textOf,
} from "./core";
import type { AdapterCall, AdapterResult, AiMessage, AiProbeResult, AiFetch, FinishReason, JsonSchema, PreparedSchema, ProviderAdapter } from "./core";
import type { Clock } from "../loop";

export const OLLAMA_HOST_ENV = "OLLAMA_HOST";
export const OLLAMA_DEFAULT_HOST = "http://127.0.0.1:11434";
export const OLLAMA_MAX_OUTPUT_TOKENS = 131_072;

/**
 * « 127.0.0.1:11434 », « localhost », « http://machine:8080/ », « 0.0.0.0 » -> adresse de base.
 * L'adresse d'écoute universelle (0.0.0.0, ::) désigne le poste local, comme pour l'outil `ollama`.
 */
export function normalizeOllamaHost(input: string | undefined): string {
  const raw = (input ?? "").trim();
  if (!raw) return OLLAMA_DEFAULT_HOST;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new AiError("config", `Adresse Ollama invalide « ${raw} » (${OLLAMA_HOST_ENV}) : attendu par exemple « 127.0.0.1:11434 » ou « http://machine:11434 ».`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new AiError("config", `Adresse Ollama invalide « ${raw} » (${OLLAMA_HOST_ENV}) : http ou https attendu.`);
  if (url.username || url.password || url.search || url.hash) throw new AiError("config", `Adresse Ollama invalide (${OLLAMA_HOST_ENV}) : ni identifiants, ni paramètres, ni ancre.`);
  if (url.hostname === "0.0.0.0" || url.hostname === "[::]") url.hostname = "127.0.0.1";
  // Port absent : 11434 en http (convention d'Ollama), port par défaut en https.
  const explicitPort = /^[a-z][a-z0-9+.-]*:\/\/[^/]*:\d+(?=$|\/)/i.test(withScheme);
  if (!explicitPort && url.protocol === "http:") url.port = "11434";
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
}

/** Familles de modèles locaux qui lisent les images (repli quand `/api/show` n'a pas répondu). */
const VISION_NAME = /(?:llava|bakllava|vision|[-_.]vl\b|vl[-_:]|moondream|minicpm-v|gemma3|gemma4|llama4|qwen2\.5vl|qwen3-vl|mistral-small3\.[12]|granite3\.2-vision)/i;

export function guessOllamaVision(model: string): boolean {
  return VISION_NAME.test(model);
}

export interface OllamaAdapterOptions {
  host: string;
  model: string;
  vision: boolean | null;
  fetch: AiFetch;
  clock: Clock;
}

function toOllamaMessage(m: AiMessage): Record<string, unknown> {
  const images = partsOf(m).flatMap((p) => (p.type === "image" ? [base64Of(p.data)] : []));
  return images.length ? { role: m.role, content: textOf(m), images } : { role: m.role, content: textOf(m) };
}

export function prepareOllamaSchema(schema: JsonSchema): PreparedSchema {
  return { schema: normalizeSchema(schema), enforcement: "guided", notes: ["grammaire Ollama : décodage guidé"] };
}

export function readOllamaResponse(body: unknown, requested: string): AdapterResult {
  const content = at(body, "message", "content");
  if (typeof content !== "string") throw new AiError("protocol", "Ollama : réponse sans « message.content ».", { provider: "ollama" });
  const reason = at(body, "done_reason");
  const done = at(body, "done");
  let finish: FinishReason;
  if (reason === "stop" || (reason === undefined && done === true)) finish = "stop";
  else if (reason === "length") finish = "length";
  else finish = "other";
  const served = typeof at(body, "model") === "string" ? (at(body, "model") as string) : requested;
  const input = nonNegInt(at(body, "prompt_eval_count"));
  const output = nonNegInt(at(body, "eval_count"));
  // Un prompt entièrement servi par le cache peut omettre `prompt_eval_count`.
  const usage = output !== null ? [{ model: served, inputTokens: input ?? 0, outputTokens: output }] : null;
  return { text: content, finish, finishDetail: typeof reason === "string" && finish !== "stop" ? `done_reason ${reason}` : undefined, usage, servedModel: served };
}

function ollamaError(e: unknown, model: string): AiError {
  const err = e instanceof AiError ? e : new AiError("protocol", `Ollama : erreur inattendue (${e instanceof Error ? e.message : String(e)}).`, { provider: "ollama" });
  if (err.kind === "not_found") return new AiError("not_found", `Ollama : modèle « ${model} » absent de ce poste (« ollama pull ${model} »).`, err.details);
  if (err.kind === "network") return new AiError("network", `${err.message} — Ollama est-il lancé (« ollama serve ») ?`, err.details);
  return err;
}

export function createOllamaAdapter(options: OllamaAdapterOptions): ProviderAdapter {
  let probedVision: boolean | null = null;
  return {
    id: "ollama",
    model: options.model,
    vision: () => options.vision ?? probedVision ?? guessOllamaVision(options.model),
    price: () => FREE_PRICE,
    maxOutputTokensLimit: OLLAMA_MAX_OUTPUT_TOKENS,
    retries: "core",
    prepareSchema: prepareOllamaSchema,
    async call(call: AdapterCall): Promise<AdapterResult> {
      const messages = call.messages.map(toOllamaMessage);
      if (call.system) messages.unshift({ role: "system", content: call.system });
      const body: Record<string, unknown> = {
        model: options.model,
        messages,
        stream: false,
        options: { num_predict: call.maxOutputTokens },
      };
      if (call.json) body.format = call.json.schema ?? "json";
      try {
        const res = await httpJson({
          provider: "ollama",
          fetch: options.fetch,
          url: `${options.host}/api/chat`,
          headers: {},
          body,
          timeoutMs: call.timeoutMs,
          signal: call.signal,
          clock: options.clock,
          errorMessage: commonErrorMessage,
        });
        return readOllamaResponse(res.body, options.model);
      } catch (e) {
        throw ollamaError(e, options.model);
      }
    },
    async probe(signal, timeoutMs): Promise<AiProbeResult> {
      try {
        const res = await httpJson({
          provider: "ollama",
          fetch: options.fetch,
          url: `${options.host}/api/show`,
          headers: {},
          body: { model: options.model },
          timeoutMs,
          signal,
          clock: options.clock,
          errorMessage: commonErrorMessage,
        });
        const caps = at(res.body, "capabilities");
        if (Array.isArray(caps)) probedVision = caps.includes("vision");
        const vision = options.vision ?? probedVision ?? guessOllamaVision(options.model);
        return { ok: true, detail: `modèle ${options.model} disponible sur ${options.host}${vision ? " (lit les images)" : " (texte seul)"}`, vision };
      } catch (e) {
        return { ok: false, detail: ollamaError(e, options.model).message };
      }
    },
  };
}
