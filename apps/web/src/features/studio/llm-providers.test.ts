import { describe, expect, it, vi } from "vitest";
import { loadCatalog } from "@/lib/catalog/loader";
import { getEngine } from "@/lib/engine";
import {
  DEFAULT_MODEL_BY_PROVIDER,
  adaptResponseSchema,
  callProviderDirectlyFromBrowser,
  type StudioLlmProvider,
} from "./llm-providers";

const KEY = "cle-de-test-0123456789";
const PROVIDERS: StudioLlmProvider[] = ["openai", "anthropic", "gemini"];

const REPLIES: Record<StudioLlmProvider, unknown> = {
  openai: {
    status: "completed",
    output: [
      { type: "reasoning", summary: [] },
      { type: "message", content: [{ type: "output_text", text: "{}" }] },
    ],
  },
  anthropic: {
    stop_reason: "end_turn",
    content: [{ type: "thinking", thinking: "…" }, { type: "text", text: "{}" }],
  },
  gemini: {
    candidates: [
      { finishReason: "STOP", content: { parts: [{ text: "…", thought: true }, { text: "{}" }] } },
    ],
  },
};

const AUTH_HEADER: Record<StudioLlmProvider, [string, string]> = {
  openai: ["Authorization", `Bearer ${KEY}`],
  anthropic: ["x-api-key", KEY],
  gemini: ["x-goog-api-key", KEY],
};

async function buildPrompt() {
  const { catalog } = await loadCatalog({ env: {} });
  return getEngine().authoring.buildPrompt({ prompt: "Un village", sizeM: 1024, seed: 7 }, catalog);
}

function fakeFetch(...responses: Array<{ status?: number; body: unknown }>) {
  const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const impl = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(init.body as string),
    });
    const next = responses[Math.min(calls.length, responses.length) - 1]!;
    return Response.json(next.body, { status: next.status ?? 200 });
  });
  return { calls, fetchImpl: impl as unknown as typeof fetch };
}

/** Schéma transmis dans la requête, là où chaque API l'attend. */
function sentSchema(provider: StudioLlmProvider, body: Record<string, unknown>) {
  const b = body as {
    text?: { format?: { type?: string; strict?: boolean; schema?: unknown } };
    output_config?: { format?: { type?: string; schema?: unknown } };
    generationConfig?: { responseMimeType?: string; responseJsonSchema?: unknown };
  };
  if (provider === "openai") return b.text?.format?.schema;
  if (provider === "anthropic") return b.output_config?.format?.schema;
  return b.generationConfig?.responseJsonSchema;
}

function keywordsOf(node: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(node)) for (const child of node) keywordsOf(child, found);
  else if (typeof node === "object" && node !== null) {
    for (const [key, child] of Object.entries(node)) {
      found.add(key);
      // Sous « properties », les clés sont des noms de champs, pas des mots-clés.
      if (key === "properties") for (const sub of Object.values(child as object)) keywordsOf(sub, found);
      else if (key === "items" || key === "anyOf") keywordsOf(child, found);
    }
  }
  return found;
}

describe("appel direct des fournisseurs d'IA depuis le navigateur", () => {
  it.each(PROVIDERS)("%s : schéma imposé, clé en en-tête et jamais dans l'adresse", async (provider) => {
    const prompt = await buildPrompt();
    const { calls, fetchImpl } = fakeFetch({ body: REPLIES[provider] });
    const text = await callProviderDirectlyFromBrowser({
      provider,
      model: DEFAULT_MODEL_BY_PROVIDER[provider],
      apiKey: ` ${KEY} `,
      prompt,
      fetchImpl,
    });
    expect(text).toBe("{}");
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call!.url).not.toContain(KEY);
    expect(new URL(call!.url).search).toBe("");
    expect(JSON.stringify(call!.body)).not.toContain(KEY);
    const [header, value] = AUTH_HEADER[provider];
    expect(call!.headers[header]).toBe(value);
    expect(sentSchema(provider, call!.body)).toEqual(
      adaptResponseSchema(provider, prompt.responseJsonSchema),
    );
  });

  it.each(PROVIDERS)("%s : le schéma n'emploie que des mots-clés acceptés et garde sa structure", async (provider) => {
    const { responseJsonSchema } = await buildPrompt();
    const before = JSON.stringify(responseJsonSchema);
    const adapted = adaptResponseSchema(provider, responseJsonSchema);
    expect(JSON.stringify(responseJsonSchema)).toBe(before);

    const keywords = keywordsOf(adapted);
    const forbidden: Record<StudioLlmProvider, string[]> = {
      openai: ["$schema", "const", "minLength", "maxLength", "pattern"],
      anthropic: ["$schema", "minLength", "maxLength", "pattern", "minimum", "maximum", "exclusiveMinimum", "maxItems"],
      gemini: ["$schema", "const", "minLength", "maxLength", "pattern", "exclusiveMinimum"],
    };
    for (const keyword of forbidden[provider]) expect(keywords).not.toContain(keyword);

    const root = adapted as { properties: Record<string, { description?: string; enum?: unknown[] }>; required: string[]; additionalProperties: boolean };
    const original = responseJsonSchema as { properties: object; required: string[] };
    expect(Object.keys(root.properties)).toEqual(Object.keys(original.properties));
    expect(root.required).toEqual(original.required);
    expect(root.additionalProperties).toBe(false);
    // Une contrainte retirée reste lisible par le modèle.
    expect(root.properties.id!.description).toContain("pattern");
    expect(JSON.stringify(root.properties.seed)).toContain("7");
  });

  it.each(PROVIDERS)("%s : un modèle sans sortie structurée est rappelé sans schéma", async (provider) => {
    const { calls, fetchImpl } = fakeFetch(
      { status: 400, body: { error: { message: "schema not supported" } } },
      { body: REPLIES[provider] },
    );
    const text = await callProviderDirectlyFromBrowser({
      provider,
      model: "ancien-modele",
      apiKey: KEY,
      prompt: await buildPrompt(),
      fetchImpl,
    });
    expect(text).toBe("{}");
    expect(calls).toHaveLength(2);
    expect(sentSchema(provider, calls[1]!.body)).toBeUndefined();
  });

  it("explique les erreurs sans recopier la clé, les refus et les réponses coupées", async () => {
    const prompt = await buildPrompt();
    const call = (provider: StudioLlmProvider, body: unknown, status = 200) =>
      callProviderDirectlyFromBrowser({
        provider,
        model: "m",
        apiKey: KEY,
        prompt,
        fetchImpl: fakeFetch({ status, body }).fetchImpl,
      });

    await expect(call("openai", { error: { message: `Incorrect API key: ${KEY}` } }, 401)).rejects.toThrow(
      "Erreur OpenAI (401) : Incorrect API key: [clé masquée]",
    );
    await expect(call("anthropic", { stop_reason: "refusal", content: [] })).rejects.toThrow("refusé");
    await expect(call("anthropic", { stop_reason: "max_tokens", content: [{ type: "text", text: "{" }] })).rejects.toThrow("coupée");
    await expect(call("gemini", { promptFeedback: { blockReason: "SAFETY" } })).rejects.toThrow("refusé");
    await expect(call("gemini", {})).rejects.toThrow("vide");
  });
});
