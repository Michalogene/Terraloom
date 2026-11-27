/**
 * Faux services des exécuteurs (C17) : IA scénarisée, catalogue simulé, stockage en mémoire, faux
 * Blender. Chaque requête adressée à la fausse IA est contrôlée comme le feraient les vrais
 * fournisseurs : conversation valide, schéma acceptable par les quatre adaptateurs, aucun secret.
 */
import { createHash } from "node:crypto";
import { expect } from "vitest";
import { MOCK_ASSETS, MOCK_BIOMES, MOCK_CATALOG, MOCK_CATALOG_ITEMS, MOCK_GENERATORS, MOCK_LIGHTING_PRESETS, MOCK_MATERIALS, MOCK_STYLE_KITS, MOCK_TASK_TYPES, mockUuid } from "@terraloom/contracts/mocks";
import { AssetValidationReportSchema } from "@terraloom/contracts";
import type { AssetManifest, AssetRecipe, CatalogItemRow, SubmissionRow, TaskRow, TaskTypeId } from "@terraloom/contracts";
import { RecipeInvalidError } from "@terraloom/blender-sdk";
import type { RecipeRunResult, RuntimeDescription } from "@terraloom/blender-sdk";
import { createExecutorServices } from "../src/executors";
import type { BlenderToolkit, BuildRequest, BuiltAsset, ExecutorServices, TextureSources } from "../src/executors";
import type { ServicesInput } from "../src/executors";
import type { TaskExecutionContext, TaskExecutor, TaskOutcome } from "../src/loop";
import { AiError, normalizeSchema, prepareAnthropicSchema, prepareGoogleSchema, prepareOllamaSchema, prepareOpenAiSchema } from "../src/providers";
import type { AiJsonRequest, AiProvider, JsonSchema } from "../src/providers";
import { validateRequest } from "../src/providers/core";
import { BackendError, isSafeArtifactPath } from "../src/supabase";
import type { ArtifactStorage, CatalogIndexRow, ContentApi } from "../src/supabase";
import type { Clock } from "../src/loop";

export const ME = mockUuid(105);
export const AUTHOR = mockUuid(103);
export const CLI = "0.3.0";

// =====================================================================================
// IA scénarisée
// =====================================================================================

export type Reply = unknown | AiError | ((request: AiJsonRequest) => unknown);

export interface FakeAi extends AiProvider {
  readonly requests: AiJsonRequest[];
  /** Texte complet (système + messages) de la requête n. */
  prompt(n: number): string;
}

const textOfRequest = (r: AiJsonRequest) =>
  [r.system ?? "", ...r.messages.map((m) => (typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "[image]")).join("")))].join("\n");

export function fakeAi(replies: readonly Reply[], options: { vision?: boolean } = {}): FakeAi {
  const requests: AiJsonRequest[] = [];
  const queue = [...replies];
  const capabilities = { text: true, json: true, vision: options.vision ?? true } as const;
  return {
    id: "anthropic",
    model: "faux-modele",
    capabilities,
    requests,
    prompt: (n) => textOfRequest(requests[n] as AiJsonRequest),
    async generateText() {
      throw new Error("aucun exécuteur ne demande de texte libre");
    },
    async generateJson(request) {
      validateRequest(request, "anthropic", 21_000);
      expect(request.schema.type).toBe("object");
      for (const prepare of [prepareAnthropicSchema, prepareOpenAiSchema, prepareGoogleSchema, prepareOllamaSchema] as Array<(schema: JsonSchema, structured: boolean) => unknown>) {
        expect(() => prepare(request.schema, true)).not.toThrow();
      }
      expect(() => normalizeSchema(request.schema)).not.toThrow();
      requests.push(request);
      request.signal?.throwIfAborted();
      if (queue.length === 0) throw new Error(`fausse IA : réponse ${requests.length} non prévue\n${textOfRequest(request).slice(-1500)}`);
      const next = queue.shift();
      const value = typeof next === "function" ? (next as (r: AiJsonRequest) => unknown)(request) : next;
      if (value instanceof Error) throw value;
      return {
        text: JSON.stringify(value),
        value: JSON.parse(JSON.stringify(value)) as unknown,
        enforcement: "guided",
        usage: { inputTokens: 100, outputTokens: 10, costUsd: 0.001, costEstimated: false },
        modelInfo: { provider: "anthropic", model: "faux-modele", inputTokens: 100, outputTokens: 10 },
      };
    },
    async probe() {
      return { ok: true, detail: "ok" };
    },
    toJSON: () => ({ id: "anthropic", model: "faux-modele", capabilities }),
  };
}

// =====================================================================================
// Catalogue, soumissions, stockage
// =====================================================================================

const row = (kind: CatalogIndexRow["kind"], item: { id: string; title: string }, category: string | null, tags: string[] = [], biomes: string[] = []): CatalogItemRow => ({
  ...(MOCK_CATALOG_ITEMS[0] as CatalogItemRow),
  kind,
  slug: item.id,
  version: 1,
  status: "published",
  title: item.title,
  category,
  tags,
  biomes,
  data: JSON.parse(JSON.stringify(item)) as Record<string, unknown>,
});

/** Le catalogue simulé des contrats, en lignes de base. */
export const CATALOG_ROWS: readonly CatalogItemRow[] = [
  ...MOCK_ASSETS.map((a) => row("asset", a, a.category, a.tags, a.biomes)),
  ...MOCK_MATERIALS.map((m) => row("material", m, m.pbrClass)),
  ...MOCK_GENERATORS.map((g) => row("generator", g, g.category)),
  ...MOCK_BIOMES.map((b) => row("biome_rule", b, null)),
  ...MOCK_STYLE_KITS.map((k) => row("style_kit", k, null, [], k.biomes)),
  ...MOCK_LIGHTING_PRESETS.map((p) => row("lighting_preset", p, null)),
];
export { row as catalogRow };

export interface FakeContent extends ContentApi {
  rows: CatalogItemRow[];
  submissions: Map<string, SubmissionRow>;
  tasks: Map<string, TaskRow>;
  calls: string[];
  /** Pannes passagères injectées, consommées dans l'ordre. */
  faults: BackendError[];
}

export function fakeContent(rows: readonly CatalogItemRow[] = CATALOG_ROWS): FakeContent {
  const c: FakeContent = {
    rows: [...rows],
    submissions: new Map(),
    tasks: new Map(),
    calls: [],
    faults: [],
    async submission(id) {
      c.calls.push(`submission ${id}`);
      const f = c.faults.shift();
      if (f) throw f;
      return c.submissions.get(id) ?? null;
    },
    async task(id) {
      return c.tasks.get(id) ?? null;
    },
    async catalogIndex(kinds) {
      c.calls.push(`index ${kinds.join(",")}`);
      const f = c.faults.shift();
      if (f) throw f;
      return c.rows
        .filter((r) => kinds.includes(r.kind))
        .map(({ kind, slug, version, status, title, category, tags, biomes }) => ({ kind, slug, version, status, title, category, tags, biomes }));
    },
    async catalogItems(kind, slugs) {
      return c.rows.filter((r) => r.kind === kind && slugs.includes(r.slug));
    },
  };
  return c;
}

export interface FakeStorage extends ArtifactStorage {
  files: Map<string, Uint8Array>;
  removed: string[];
  faults: Error[];
}

export function fakeStorage(): FakeStorage {
  const s: FakeStorage = {
    files: new Map(),
    removed: [],
    faults: [],
    async upload(path, data) {
      if (!isSafeArtifactPath(path)) throw new BackendError("protocol", "chemin");
      const f = s.faults.shift();
      if (f) throw f;
      if (s.files.has(path)) throw new BackendError("server", "déjà là");
      s.files.set(path, data);
    },
    async download(path) {
      return s.files.get(path) ?? null;
    },
    async remove(paths) {
      for (const p of paths) {
        s.removed.push(p);
        s.files.delete(p);
      }
    },
  };
  return s;
}

// =====================================================================================
// Faux Blender
// =====================================================================================

export const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);

export const DESCRIPTION: RuntimeDescription = {
  sdkVersion: "0.3.0",
  pinnedBlenderVersion: "4.5",
  limits: {},
  standard: {},
  generators: MOCK_GENERATORS,
  references: { "core.shape_program": "Aide-mémoire du programme de formes.", "veg.tree_broadleaf": "Aide-mémoire de l'arbre feuillu." },
};

export interface FakeBuild {
  passed?: boolean;
  issues?: Array<{ path: string; code: string; message: string; severity: "error" | "warning" }>;
  size?: [number, number, number];
  triangles?: number;
  classes?: string[];
  sockets?: string[];
  hash?: string;
  version?: string | null;
  /** Fichiers produits (défaut : LOD, collision, vignettes, rapports). */
  files?: string[];
}

/** Compilation d'une recette par le faux Blender : résultat, refus (`RecipeInvalidError`), ou panne. */
export type BuildScript = (request: BuildRequest, n: number) => FakeBuild | Error;

export interface FakeBlender extends BlenderToolkit {
  builds: BuildRequest[];
  disposed: number;
  description: RuntimeDescription;
}

export function fakeBlender(script: BuildScript): FakeBlender {
  const b: FakeBlender = {
    builds: [],
    disposed: 0,
    description: DESCRIPTION,
    async describe() {
      return b.description;
    },
    async build(request): Promise<BuiltAsset> {
      b.builds.push(request);
      const out = script(request, b.builds.length);
      if (out instanceof Error) throw out;
      const [w, h, d] = out.size ?? [1, 1, 1];
      const version = out.version === undefined ? "4.5.3" : out.version;
      const report = AssetValidationReportSchema.parse({
        passed: out.passed ?? true,
        blenderVersion: version ?? "none",
        sdkVersion: b.description.sdkVersion,
        checks: [],
        metrics: { triangles: out.triangles ?? 120, vertices: 80, bounds: { min: [-w / 2, 0, -d / 2], max: [w / 2, h, d / 2] }, materialSlots: 1, nonManifoldEdges: 0, looseVertices: 0, uvCoverage: 1 },
        metricsHash: out.hash ?? sha256("métriques"),
        thumbnails: ["thumb_front.png"],
      });
      const manifest: AssetManifest = {
        ...(MOCK_ASSETS[0] as AssetManifest),
        id: request.descriptor?.id ?? "local.asset",
        title: request.descriptor?.title ?? "Local",
        description: request.descriptor?.description ?? "",
        category: request.descriptor?.category ?? "prop",
        tags: request.descriptor?.tags ?? [],
        biomes: request.descriptor?.biomes ?? [],
        styleIds: request.descriptor?.styleIds ?? [],
        bounds: report.metrics.bounds,
        sockets: (out.sockets ?? []).map((type, i) => ({ id: `s${i}x`, type, role: "neutral", position: [0, 0, 0], rotation: [0, 0, 0, 1], payload: null })),
        materialSlots: (out.classes ?? ["wood.planks"]).map((c) => ({ slot: c, pbrClass: c, uvMode: "metric" as const, defaultMaterialId: request.descriptor?.materials?.[c]?.defaultMaterialId ?? null, tintable: false })),
        recipe: request.recipe,
        author: request.descriptor?.author ?? null,
      };
      const names = out.files ?? ["build.json", "collision.glb", "lod0.glb", "lod1.glb", "manifest.json", "report.json", ...(request.thumbnails ? ["thumb_front.png", "thumb_top.png"] : [])];
      const run = {
        status: report.passed ? "ok" : "rejected",
        passed: report.passed,
        engine: "blender",
        blenderVersion: version,
        sdkVersion: report.sdkVersion,
        recipe: request.recipe,
        report,
        manifest,
        issues: out.issues ?? [],
        files: names.map((name) => ({ name, path: name, bytes: 4 })),
      } as unknown as RecipeRunResult;
      return {
        run,
        read: (name) => (name.endsWith(".png") ? PNG : new TextEncoder().encode(`contenu de ${name}`)),
        dispose: () => {
          b.disposed++;
        },
      };
    },
  };
  return b;
}

export const recipeInvalid = (message: string, code = "field.range") => new RecipeInvalidError("recette refusée", [{ path: "params", code, message, severity: "error" }]);

// =====================================================================================
// Services et exécution
// =====================================================================================

export const noTextures: TextureSources = {
  async search() {
    return [];
  },
  async resolve() {
    return null;
  },
};

export function instantClock(): Clock & { waits: number[] } {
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

export interface TestServices extends ExecutorServices {
  content: FakeContent;
  storage: FakeStorage;
}

export function testServices(input: Partial<Pick<ServicesInput, "ai" | "blender" | "textures" | "limits">> & { content?: FakeContent; storage?: FakeStorage; clock?: Clock } = {}): TestServices {
  const content = input.content ?? fakeContent();
  const storage = input.storage ?? fakeStorage();
  return createExecutorServices({
    backend: { content, storage },
    ai: input.ai ?? null,
    blender: input.blender ?? null,
    contributor: { userId: ME, handle: "petit-lod" },
    taskTypes: MOCK_TASK_TYPES.map((t) => ({ id: t.id, instructions: `consigne-de-${t.id}` })),
    clock: input.clock ?? instantClock(),
    cliVersion: CLI,
    textures: input.textures ?? noTextures,
    newId: () => mockUuid(777),
    ...(input.limits ? { limits: input.limits } : {}),
  }) as TestServices;
}

export function taskOf(type_id: TaskTypeId, payload: unknown, extra: Partial<TaskRow> = {}): TaskRow {
  return {
    id: mockUuid(42),
    type_id,
    status: "leased",
    title: "Tâche d'essai",
    priority: 100,
    payload: JSON.parse(JSON.stringify(payload)) as Record<string, unknown>,
    dedupe_key: null,
    parent_task_id: null,
    origin: "seed",
    depth: 0,
    required_capabilities: [],
    attempts: 1,
    max_attempts: 3,
    lease_owner: ME,
    lease_expires_at: "2026-11-25T09:00:00+00:00",
    target_submission_id: null,
    created_by: null,
    created_at: "2026-11-25T08:00:00+00:00",
    updated_at: "2026-11-25T08:00:00+00:00",
    completed_at: null,
    ...extra,
  };
}

export async function execute(executor: TaskExecutor, task: TaskRow, signal: AbortSignal = new AbortController().signal): Promise<TaskOutcome & { logs: string[] }> {
  const logs: string[] = [];
  const context: TaskExecutionContext = { task, signal, log: (m) => logs.push(m), leaseDeadline: () => Number.MAX_SAFE_INTEGER };
  return { ...(await executor(context)), logs };
}

export function submitted(outcome: TaskOutcome): Extract<TaskOutcome, { kind: "submit" }> {
  if (outcome.kind !== "submit") throw new Error(`soumission attendue, tâche rendue : ${outcome.reason}`);
  return outcome;
}

export function released(outcome: TaskOutcome): Extract<TaskOutcome, { kind: "release" }> {
  if (outcome.kind !== "release") throw new Error("relâche attendue, résultat soumis");
  return outcome;
}

export function submissionOf(extra: Partial<SubmissionRow> & Pick<SubmissionRow, "result">): SubmissionRow {
  return {
    id: mockUuid(201),
    task_id: mockUuid(3),
    contributor_id: AUTHOR,
    status: "in_review",
    artifacts: [],
    client_report: null,
    model_info: null,
    accept_votes: 0,
    reject_votes: 0,
    quorum: 2,
    created_at: "2026-11-25T08:00:00+00:00",
    decided_at: null,
    ...extra,
  };
}

export const shapeRecipe = (ops: unknown[], seed = 7): AssetRecipe => ({ recipeVersion: 1, generatorId: "core.shape_program", generatorVersion: 1, seed, params: { ops } });
export { MOCK_CATALOG };
