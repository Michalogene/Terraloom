/**
 * Appel direct du fournisseur d'IA depuis le navigateur de l'utilisateur, avec SA clé.
 *
 * - La clé part uniquement chez le fournisseur choisi, dans un EN-TÊTE : jamais dans l'adresse (les
 *   adresses finissent dans les journaux et l'historique) et jamais vers un serveur Terraloom.
 * - Le schéma JSON du kit de rédaction est imposé au décodage (sortie structurée). Chaque fournisseur
 *   n'en accepte qu'un sous-ensemble : les contraintes qu'il ignore passent en description, et la
 *   réponse est de toute façon revalidée par le kit.
 * - Un modèle qui refuse la sortie structurée (HTTP 400) est rappelé une fois sans schéma : les
 *   consignes du kit décrivent déjà la structure attendue.
 *
 * Mêmes API, mêmes formes et mêmes modèles par défaut que le `contributor-cli`.
 */
import type { LlmPrompt } from "@terraloom/contracts";

/** Fournisseurs IA compatibles avec un appel direct depuis le navigateur. */
export type StudioLlmProvider = "openai" | "anthropic" | "gemini";

export const DEFAULT_MODEL_BY_PROVIDER: Record<StudioLlmProvider, string> = {
  openai: "gpt-6.2-sol",
  anthropic: "claude-opus-5-5",
  gemini: "gemini-3.8-flash",
};

/** Plafond de sortie d'un appel : un blueprint complet, raisonnement du modèle compris. */
export const STUDIO_MAX_OUTPUT_TOKENS = 16_000;

const SCHEMA_NAME = "map_blueprint";

type JsonSchema = Record<string, unknown>;

// =====================================================================================
// Schémas
// =====================================================================================

function isSchema(value: unknown): value is JsonSchema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Copie d'un schéma dont chaque nœud (propriétés, éléments, alternatives) est passé à `adapt`. */
function mapSchema(
  node: JsonSchema,
  adapt: (node: JsonSchema) => JsonSchema,
): JsonSchema {
  const copy: JsonSchema = { ...node };
  delete copy.$schema;
  if (isSchema(copy.properties)) {
    copy.properties = Object.fromEntries(
      Object.entries(copy.properties).map(([key, child]) => [
        key,
        isSchema(child) ? mapSchema(child, adapt) : child,
      ]),
    );
  }
  if (isSchema(copy.items)) copy.items = mapSchema(copy.items, adapt);
  if (Array.isArray(copy.anyOf)) {
    copy.anyOf = copy.anyOf.map((child) =>
      isSchema(child) ? mapSchema(child, adapt) : child,
    );
  }
  return adapt(copy);
}

/** Déplace des mots-clés que le fournisseur n'impose pas dans la description du nœud. */
function moveToDescription(node: JsonSchema, keywords: readonly string[]): void {
  const moved: string[] = [];
  for (const keyword of keywords) {
    if (node[keyword] === undefined) continue;
    moved.push(`${keyword}: ${JSON.stringify(node[keyword])}`);
    delete node[keyword];
  }
  if (moved.length === 0) return;
  const note = `{${moved.join(", ")}}`;
  node.description =
    typeof node.description === "string" ? `${node.description}\n\n${note}` : note;
}

function constToEnum(node: JsonSchema): void {
  if (!("const" in node)) return;
  node.enum ??= [node.const];
  delete node.const;
}

const STRING_KEYWORDS = ["minLength", "maxLength", "pattern"] as const;

/** Schéma adapté au décodage contraint d'un fournisseur. */
export function adaptResponseSchema(
  provider: StudioLlmProvider,
  schema: JsonSchema,
): JsonSchema {
  return mapSchema(schema, (node) => {
    switch (provider) {
      case "openai":
        constToEnum(node);
        moveToDescription(node, STRING_KEYWORDS);
        break;
      case "gemini":
        constToEnum(node);
        moveToDescription(node, [...STRING_KEYWORDS, "exclusiveMinimum", "exclusiveMaximum"]);
        break;
      case "anthropic":
        // Constantes et énumérations s'y écrivent sans type ; seuls minItems 0 et 1 sont imposés.
        if ("const" in node || "enum" in node) delete node.type;
        moveToDescription(node, [
          ...STRING_KEYWORDS,
          "minimum",
          "maximum",
          "exclusiveMinimum",
          "exclusiveMaximum",
          "maxItems",
          ...(typeof node.minItems === "number" && node.minItems > 1 ? ["minItems"] : []),
        ]);
        break;
    }
    return node;
  });
}

// =====================================================================================
// Requêtes et réponses
// =====================================================================================

interface ProviderRequest {
  url: string;
  headers: Record<string, string>;
  body: JsonSchema;
}

interface ProviderReply {
  text: string;
  /** Réponse coupée par le plafond de sortie. */
  truncated: boolean;
  /** Refus du modèle ou blocage de sécurité. */
  refused: boolean;
}

interface ProviderSpec {
  label: string;
  request(call: {
    model: string;
    apiKey: string;
    prompt: LlmPrompt;
    /** `null` : appel sans sortie structurée. */
    schema: JsonSchema | null;
  }): ProviderRequest;
  read(payload: unknown): ProviderReply;
}

/** Lecture sûre d'un chemin dans une réponse de forme inconnue. */
function at(value: unknown, ...path: (string | number)[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string | number, unknown>)[key];
  }
  return current;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const GEMINI_REFUSALS: ReadonlySet<unknown> = new Set([
  "SAFETY",
  "RECITATION",
  "LANGUAGE",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
]);

const PROVIDERS: Record<StudioLlmProvider, ProviderSpec> = {
  openai: {
    label: "OpenAI",
    request: ({ model, apiKey, prompt, schema }) => ({
      url: "https://api.openai.com/v1/responses",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: {
        model,
        instructions: prompt.system,
        input: prompt.user,
        max_output_tokens: STUDIO_MAX_OUTPUT_TOKENS,
        // La demande n'est pas conservée chez OpenAI.
        store: false,
        text: {
          format: schema
            ? { type: "json_schema", name: SCHEMA_NAME, schema, strict: true }
            : { type: "json_object" },
        },
      },
    }),
    read(payload) {
      const parts = list(at(payload, "output"))
        .filter((item) => at(item, "type") === "message")
        .flatMap((item) => list(at(item, "content")));
      const reason = at(payload, "incomplete_details", "reason");
      return {
        text: parts
          .filter((part) => at(part, "type") === "output_text")
          .map((part) => textOf(at(part, "text")))
          .join(""),
        truncated: reason === "max_output_tokens",
        refused:
          reason === "content_filter" ||
          parts.some((part) => at(part, "type") === "refusal"),
      };
    },
  },

  anthropic: {
    label: "Anthropic",
    request: ({ model, apiKey, prompt, schema }) => ({
      url: "https://api.anthropic.com/v1/messages",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: {
        model,
        max_tokens: STUDIO_MAX_OUTPUT_TOKENS,
        system: prompt.system,
        messages: [{ role: "user", content: prompt.user }],
        ...(schema
          ? { output_config: { format: { type: "json_schema", schema } } }
          : {}),
      },
    }),
    read: (payload) => ({
      text: list(at(payload, "content"))
        .filter((block) => at(block, "type") === "text")
        .map((block) => textOf(at(block, "text")))
        .join(""),
      truncated: at(payload, "stop_reason") === "max_tokens",
      refused: at(payload, "stop_reason") === "refusal",
    }),
  },

  gemini: {
    label: "Gemini",
    request: ({ model, apiKey, prompt, schema }) => ({
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      headers: { "x-goog-api-key": apiKey },
      body: {
        systemInstruction: { parts: [{ text: prompt.system }] },
        contents: [{ role: "user", parts: [{ text: prompt.user }] }],
        generationConfig: {
          maxOutputTokens: STUDIO_MAX_OUTPUT_TOKENS,
          responseMimeType: "application/json",
          ...(schema ? { responseJsonSchema: schema } : {}),
        },
      },
    }),
    read(payload) {
      const reason = at(payload, "candidates", 0, "finishReason");
      return {
        text: list(at(payload, "candidates", 0, "content", "parts"))
          .filter((part) => at(part, "thought") !== true)
          .map((part) => textOf(at(part, "text")))
          .join(""),
        truncated: reason === "MAX_TOKENS",
        refused:
          GEMINI_REFUSALS.has(reason) ||
          typeof at(payload, "promptFeedback", "blockReason") === "string",
      };
    },
  },
};

async function describeHttpError(
  label: string,
  response: Response,
  apiKey: string,
): Promise<string> {
  let detail = "";
  try {
    detail = textOf(at(await response.json(), "error", "message"));
  } catch {
    // Corps absent ou illisible : le code HTTP suffit.
  }
  // Certains fournisseurs recopient la clé refusée dans leur message.
  detail = detail.replaceAll(apiKey, "[clé masquée]").slice(0, 300);
  return `Erreur ${label} (${response.status})${detail ? ` : ${detail}` : ""}`;
}

/**
 * Appelle directement l'API du fournisseur IA depuis le navigateur de l'utilisateur.
 * Aucune clé ni aucun prompt ne transite par un serveur Terraloom.
 */
export async function callProviderDirectlyFromBrowser(params: {
  provider: StudioLlmProvider;
  model: string;
  apiKey: string;
  prompt: LlmPrompt;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const { provider, prompt } = params;
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new Error(
      "Veuillez saisir votre clé API personnelle (stockée uniquement dans ce navigateur) ou utiliser le mode copier-coller.",
    );
  }
  const doFetch = params.fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== "function") {
    throw new Error("API fetch indisponible dans cet environnement.");
  }

  const spec = PROVIDERS[provider];
  const model = params.model.trim() || DEFAULT_MODEL_BY_PROVIDER[provider];
  const send = (schema: JsonSchema | null) => {
    const { url, headers, body } = spec.request({ model, apiKey, prompt, schema });
    return doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  };

  let response = await send(adaptResponseSchema(provider, prompt.responseJsonSchema));
  // 400 : modèle sans sortie structurée, ou schéma refusé. Rien n'a été généré ni facturé.
  if (response.status === 400) response = await send(null);
  if (!response.ok) {
    throw new Error(await describeHttpError(spec.label, response, apiKey));
  }

  const reply = spec.read(await response.json());
  if (reply.refused) throw new Error(`${spec.label} : le modèle a refusé de répondre.`);
  if (reply.truncated) {
    throw new Error(`${spec.label} : réponse coupée avant la fin. Essayez une demande plus courte ou un autre modèle.`);
  }
  if (!reply.text.trim()) throw new Error(`${spec.label} : réponse vide.`);
  return reply.text;
}
