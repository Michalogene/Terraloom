/**
 * C18 — passages complets du Publisher contre le VRAI schéma SQL (PGlite) et le vrai supabase-js :
 * publication, retrait, purge, archivage, reprises sur panne, garde-fous, ligne de commande, workflow.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { ASSET_STANDARD, AssetManifestSchema, CatalogSnapshotSchema, MaterialDefSchema } from "@terraloom/contracts";
import type { CatalogSnapshot, JsonRecord, MaterialDef } from "@terraloom/contracts";
import { MOCK_CATALOG, MOCK_LIGHTING_PRESETS, MOCK_MATERIALS } from "@terraloom/contracts/mocks";
import { PINNED_BLENDER_VERSION } from "@terraloom/blender-sdk";
import type { BlenderLocation } from "@terraloom/blender-sdk";
import { createSecretGuard } from "../src/secrets";
import type { FetchLike } from "../src/supabase";
import { archiveOldRows, redactDeep } from "../src/publisher/archive";
import { parsePublisherArgs, publisherCli } from "../src/publisher/cli";
import type { PublisherCliDeps } from "../src/publisher/cli";
import { PUBLISHER_ENV } from "../src/publisher/config";
import { PublisherError } from "../src/publisher/core";
import { createDryRunDb } from "../src/publisher/db";
import type { StagingFile } from "../src/publisher/db";
import { DEFAULT_PURGE, artifactPaths, planPurge, stagingFolder } from "../src/publisher/purge";
import { renderMarkdown } from "../src/publisher/report";
import type { RunReport, StepName } from "../src/publisher/report";
import { runPublisher } from "../src/publisher/run";
import type { PublisherDeps, PublisherOptions } from "../src/publisher/run";
import { loadState } from "../src/publisher/state";
import { createDryRunStore, storeFile } from "../src/publisher/store";
import {
  GUARD,
  NEVER,
  SERVICE_KEY,
  SUPABASE_URL,
  addUsers,
  age,
  artifactsOf,
  assetResult,
  contribute,
  createFakeHub,
  createFakeS3,
  createSupabaseEmulator,
  fakeBuilder,
  hashOf,
  jpeg,
  memoryStore,
  recipe,
  sha256,
  testClock,
  HF_TOKEN,
} from "./publisher-helpers";
import type { Contribution, FakeBuilder, MemoryStore, SupabaseEmulator, TestClock } from "./publisher-helpers";
import { FAKE_AI_KEY } from "./helpers";

const DAY = 86_400_000;
const HOUR = 3_600_000;

let em: SupabaseEmulator;
let mira: string;
let tom: string;
/** Instant « présent » : celui de la base, pour que les dates SQL (`now()`) s'accordent. */
let clock: TestClock;

beforeAll(async () => {
  em = await createSupabaseEmulator();
}, 60_000);
afterAll(() => em.close());

beforeEach(async () => {
  em.intercept = null;
  em.requests.length = 0;
  em.objects.clear();
  await em.sql("delete from public.tasks where origin <> 'seed'");
  await em.sql("delete from public.submissions");
  await em.sql("delete from public.catalog_items where kind <> 'generator'");
  await em.sql("delete from public.contribution_events");
  await em.sql("delete from auth.users");
  // Seules les tâches des tests sont réclamables.
  await em.sql("update public.tasks set status = 'dead', completed_at = now() - interval '300 days' where origin = 'seed'");
  [mira, tom] = (await addUsers(em, ["mira", "tom"])) as [string, string];
  clock = testClock(new Date().toISOString());
});

interface Setup {
  store: MemoryStore;
  builder: FakeBuilder;
  logs: string[];
  run(options?: PublisherOptions, deps?: Partial<PublisherDeps>): Promise<RunReport>;
}

function setup(builder: FakeBuilder = fakeBuilder(), store: MemoryStore = memoryStore()): Setup {
  const logs: string[] = [];
  return {
    store,
    builder,
    logs,
    run: (options = {}, deps = {}) =>
      runPublisher({ db: em.db, store, builder: async () => builder, clock, guard: GUARD, log: (l) => logs.push(l), signal: NEVER, fetch: async () => new Response(null, { status: 404 }), ...deps }, options),
  };
}

const steps = (r: RunReport) => Object.fromEntries(r.steps.map((s) => [s.name, s.status]));
const detail = (r: RunReport, name: StepName) => r.steps.find((s) => s.name === name)?.detail ?? "";
const ALL_OK = { heartbeat: "ok", maintenance: "ok", load: "ok", build: "ok", textures: "ok", snapshot: "ok", sync: "ok", purge: "ok", archive: "ok" };
const latest = (s: Setup): CatalogSnapshot => CatalogSnapshotSchema.parse(s.store.json("catalog/latest.json"));
const catalogRow = async (slug: string, version = 1) => (await em.sql<{ id: string; status: string; data: JsonRecord; published_at: string | null; content_hash: string | null; source_submission_id: string | null }>("select * from public.catalog_items where slug = $1 and version = $2", [slug, version]))[0];

let folders = 0;
/** Asset soumis et accepté par les vraies RPC ; ses fichiers sont dans le bucket. */
async function asset(id: string, seed: number, options: { verdict?: "accept" | "reject" | null; result?: unknown; title?: string } = {}): Promise<Contribution & { files: string[] }> {
  const artifacts = artifactsOf(mira, `dossier-${++folders}`);
  for (const a of artifacts) em.objects.set(a.path, { bytes: a.bytes, createdAt: new Date(clock.now()).toISOString() });
  const c = await contribute(em, { author: mira, reviewer: tom, type: "asset.create", title: options.title ?? `Créer ${id}`, result: options.result ?? assetResult(id, recipe(seed)), artifacts, ...(options.verdict === undefined ? {} : { verdict: options.verdict }) });
  return { ...c, files: artifacts.map((a) => a.path) };
}

const material = (id = "wood.planks.aged") => MOCK_MATERIALS.find((m) => m.id === id) as MaterialDef;
const submitMaterial = (def: MaterialDef) => contribute(em, { author: mira, reviewer: tom, type: "material.define", title: `Matériau ${def.id}`, result: { item: def } });

// =====================================================================================
// Publication
// =====================================================================================

describe("un passage complet", () => {
  it("base vide : instantané vide mais valide, générateurs du SDK, rien d'effacé", async () => {
    const s = setup();
    const r = await s.run();
    expect(steps(r)).toEqual(ALL_OK);
    expect(r.ok).toBe(true);
    expect(latest(s)).toMatchObject({ assets: [], materials: [], baseUrl: "https://cdn.example.test" });
    expect(latest(s).generators.map((g) => g.id)).toEqual(["core.shape_program", "veg.tree_broadleaf"]);
    expect(s.store.files.has(`catalog/${latest(s).version}.json`)).toBe(true);
    expect(detail(r, "heartbeat")).toMatch(/file : \d+ en attente/);
    expect(em.requests.filter((x) => x.startsWith("DELETE") || x.startsWith("PATCH"))).toEqual([]);
  });

  it("assets, matériau et éclairage acceptés par les pairs : reconstruits, en ligne, base à jour", async () => {
    await submitMaterial(material());
    await contribute(em, { author: mira, reviewer: tom, type: "lighting.author", title: "Heure dorée bis", result: { item: MOCK_LIGHTING_PRESETS[0] } });
    await asset("prop.crate_a", 1);
    await asset("prop.crate_b", 2);
    // Une seconde version du premier : promote_to_catalog lui donne le numéro 2.
    await asset("prop.crate_a", 3, { title: "Caisse A refaite" });
    const s = setup();
    const r = await s.run();
    expect(steps(r)).toEqual(ALL_OK);
    expect(r.published.sort()).toEqual(["prop.crate_a@2", "prop.crate_b@1"]);
    expect(s.builder.builds.map((b) => b.descriptor.author)).toEqual(["mira", "mira"]);

    const snapshot = latest(s);
    expect(snapshot.assets.map((a) => [a.id, a.version, a.author])).toEqual([["prop.crate_a", 2, "mira"], ["prop.crate_b", 1, "mira"]]);
    expect(snapshot.assets[0]?.recipe).toEqual(recipe(3));
    expect(snapshot.assets[0]?.materialSlots[0]?.defaultMaterialId).toBe("wood.planks.aged");
    expect(snapshot.materials.map((m) => m.id)).toEqual(["wood.planks.aged"]);
    expect(snapshot.lightingPresets.map((l) => l.id)).toEqual(["golden_hour"]);
    for (const a of snapshot.assets) {
      for (const l of a.lods) expect(sha256(s.store.files.get(l.uri)?.data as Uint8Array)).toBe(l.sha256);
      expect(s.store.files.has(a.collision.uri as string)).toBe(true);
      expect(s.store.json(`assets/${a.id}/v${a.version}/publication.json`)).toMatchObject({ metricsHash: hashOf(a.recipe as ReturnType<typeof recipe>), drift: null });
    }
    // Rien de ce qu'a déposé le contributeur n'est publié.
    expect([...s.store.files.keys()].filter((p) => p.startsWith(mira))).toEqual([]);

    const row = await catalogRow("prop.crate_a", 2);
    expect(AssetManifestSchema.parse(row?.data)).toEqual(expect.objectContaining({ version: 2, author: "mira" }));
    expect((row?.data.lods as Array<{ uri: string }>)[0]?.uri).toBe("assets/prop.crate_a/v2/lod0.glb");
    expect(row?.status).toBe("published");

    // Second passage : rien ne change, rien n'est réécrit.
    const version = snapshot.version;
    const writes = s.store.writes.length;
    s.builder.builds.length = 0;
    em.requests.length = 0;
    clock.advance(6 * HOUR);
    const again = await s.run();
    expect(steps(again)).toEqual(ALL_OK);
    expect(s.builder.builds).toEqual([]);
    expect(again.catalog).toMatchObject({ version, changed: false });
    expect(latest(s).generatedAt).toBe(snapshot.generatedAt);
    expect(s.store.writes.slice(writes).flat()).toEqual(["publisher/state.json.gz"]);
    expect(em.requests.filter((x) => x.startsWith("PATCH"))).toEqual([]);
  });

  it("auto_publish désactivé : les candidats validés deviennent publiés", async () => {
    await em.sql("update public.app_config set value = 'false' where key = 'auto_publish'");
    try {
      await asset("prop.crate_a", 1);
      await submitMaterial(material());
      await submitMaterial({ ...material(), id: "wood.planks.faux", fallback: { ...material().fallback, metallic: 0.9 } });
      expect((await catalogRow("prop.crate_a"))?.status).toBe("candidate");
      const r = await setup().run();
      expect(r.ok).toBe(true);
      expect(detail(r, "sync")).toMatch(/1 manifestes mis à jour, 2 entrées candidates publiées/);
      const a = await catalogRow("prop.crate_a");
      expect(a?.status).toBe("published");
      expect(a?.published_at).not.toBeNull();
      expect((await catalogRow("wood.planks.aged"))?.status).toBe("published");
      // Refusé par les règles de plausibilité : reste candidat, et le compte rendu dit pourquoi.
      expect((await catalogRow("wood.planks.faux"))?.status).toBe("candidate");
      expect(r.withheld).toEqual([{ key: "material:wood.planks.faux@1", reason: expect.stringMatching(/non métallique/) as unknown }]);
    } finally {
      await em.sql("update public.app_config set value = 'true' where key = 'auto_publish'");
    }
  });

  it("une correction de mainteneur (titre, tags) suit sans reconstruction", async () => {
    await asset("prop.crate_a", 1);
    const s = setup();
    await s.run();
    await em.sql("update public.catalog_items set title = 'Titre corrigé', tags = '{crate,wood}' where slug = 'prop.crate_a'");
    s.builder.builds.length = 0;
    const r = await s.run();
    expect(r.catalog?.changed).toBe(true);
    expect(latest(s).assets[0]).toMatchObject({ title: "Titre corrigé", tags: ["crate", "wood"] });
    expect(s.builder.builds).toEqual([]);
    // L'ancien instantané reste disponible : une map rejoue avec le sien.
    expect([...s.store.files.keys()].filter((p) => /^catalog\/c[0-9a-f]{20}\.json$/.test(p))).toHaveLength(2);
  });

  it("une entrée dépréciée quitte l'instantané, ses fichiers restent", async () => {
    await asset("prop.crate_a", 1);
    const s = setup();
    await s.run();
    await em.sql("update public.catalog_items set status = 'deprecated' where slug = 'prop.crate_a'");
    await s.run();
    expect(latest(s).assets).toEqual([]);
    expect(s.store.files.has("assets/prop.crate_a/v1/lod0.glb")).toBe(true);
  });
});

// =====================================================================================
// Fraudes et pannes de reconstruction
// =====================================================================================

describe("porte G4", () => {
  it("retire du catalogue une falsification prouvée, jamais les autres", async () => {
    await asset("prop.crate_a", 1);
    await asset("prop.crate_faux", 2);
    const s = setup(fakeBuilder((r) => (r.seed === 2 ? { hash: "e".repeat(64) } : {})));
    const r = await s.run();
    expect(r.ok).toBe(true);
    expect(r.rejected).toEqual([{ key: "asset:prop.crate_faux@1", reason: expect.stringMatching(/empreinte différente/) as unknown }]);
    expect((await catalogRow("prop.crate_faux"))?.status).toBe("deprecated");
    expect((await catalogRow("prop.crate_a"))?.status).toBe("published");
    expect(latest(s).assets.map((a) => a.id)).toEqual(["prop.crate_a"]);
    expect([...s.store.files.keys()].some((p) => p.includes("crate_faux"))).toBe(false);
  });

  it("démasque une recette de fiche différente de celle qu'ont rejouée les pairs", async () => {
    const honest = assetResult("prop.crate_a", recipe(1));
    await asset("prop.crate_a", 1, { result: { ...honest, item: { ...honest.item, recipe: recipe(99) } } });
    const s = setup();
    const r = await s.run();
    expect(r.rejected[0]?.reason).toMatch(/n'est pas celle que les pairs ont rejouée/);
    expect(s.builder.builds).toEqual([]);
  });

  it("des rejets en masse sont une panne du Publisher : rien n'est retiré", async () => {
    for (let i = 1; i <= 5; i++) await asset(`prop.crate_${i}`, i);
    const s = setup(fakeBuilder((r) => (r.seed === 5 ? {} : { hash: "e".repeat(64) })));
    const r = await s.run();
    expect(r.ok).toBe(false);
    expect(steps(r)).toMatchObject({ build: "failed", snapshot: "ok", sync: "ok" });
    expect(detail(r, "build")).toMatch(/4 rejets sur 5.*aucune entrée n'est retirée/);
    expect(r.rejected).toEqual([]);
    expect(await em.sql("select slug from public.catalog_items where status = 'deprecated'")).toEqual([]);
    expect(latest(s).assets.map((a) => a.id)).toEqual(["prop.crate_5"]);
    // Le Publisher réparé publie tout.
    clock.advance(7 * HOUR);
    const fixed = await setup(fakeBuilder(), s.store).run();
    expect(fixed.ok).toBe(true);
    expect(latest(s).assets).toHaveLength(5);
  });

  it("une panne passagère est notée, espacée, puis retentée ; une version plus ancienne sert entre-temps", async () => {
    await asset("prop.crate_a", 1);
    await asset("prop.crate_a", 2, { title: "Caisse A refaite" });
    let broken = true;
    const s = setup(fakeBuilder((r) => (broken && r.seed === 2 ? { corrupt: "lod0.glb" } : {})));
    const first = await s.run();
    expect(first.ok).toBe(true);
    expect(first.held).toEqual([{ key: "asset:prop.crate_a@2", reason: expect.stringMatching(/LOD 0.*\(essai 1\)/) as unknown }]);
    expect(latest(s).assets).toEqual([]);
    s.builder.builds.length = 0;
    const second = await s.run();
    expect(s.builder.builds.map((b) => b.recipe.seed)).toEqual([1]);
    expect(second.held[0]?.reason).toMatch(/nouvel essai après/);
    expect(latest(s).assets[0]?.version).toBe(1);
    broken = false;
    clock.advance(6 * HOUR);
    await s.run();
    expect(latest(s).assets[0]?.version).toBe(2);
    expect((await loadState(s.store, "", NEVER)).state.attempts).toEqual({});
  });

  it("Blender absent : l'étape échoue, le reste du passage continue sur l'existant", async () => {
    await asset("prop.crate_a", 1);
    const s = setup();
    await s.run();
    await asset("prop.crate_b", 2);
    await submitMaterial(material());
    const r = await s.run({}, { builder: async () => Promise.reject(new PublisherError("blender", "Blender 5.2.0 trouvé")) });
    expect(steps(r)).toEqual({ ...ALL_OK, build: "failed" });
    expect(r.ok).toBe(false);
    expect(latest(s).assets.map((a) => a.id)).toEqual(["prop.crate_a"]);
    expect(latest(s).materials).toHaveLength(1);
    // Les générateurs de l'instantané précédent sont gardés.
    expect(latest(s).generators).toHaveLength(2);
  });

  it("une panne de Blender en cours de série met en ligne ce qui est prêt", async () => {
    for (let i = 1; i <= 4; i++) await asset(`prop.crate_${i}`, i);
    let n = 0;
    const s = setup(fakeBuilder(() => (++n > 2 ? { blender: "5.2.0" } : {})));
    const r = await s.run({ concurrency: 1 });
    expect(steps(r).build).toBe("failed");
    expect(r.published).toHaveLength(2);
    expect(latest(s).assets).toHaveLength(2);
  });

  it("respecte le nombre et la durée des reconstructions, les plus anciennes d'abord", async () => {
    for (let i = 1; i <= 4; i++) {
      const c = await asset(`prop.crate_${i}`, i);
      await em.sql(`update public.catalog_items set created_at = now() - interval '${i} hours' where source_submission_id = $1`, [c.submissionId]);
    }
    const s = setup();
    const r = await s.run({ maxBuilds: 2, concurrency: 1 });
    expect(r.published).toEqual(["prop.crate_4@1", "prop.crate_3@1"]);
    expect(detail(r, "build")).toMatch(/2 reportés/);
    const slow = setup(fakeBuilder(() => (clock.advance(40 * 60_000), {})), s.store);
    const r2 = await slow.run({ concurrency: 1, buildBudgetMs: 30 * 60_000 });
    expect(r2.published).toEqual(["prop.crate_2@1"]);
    expect(detail(r2, "build")).toMatch(/1 reportés/);
  });
});

// =====================================================================================
// Reprises
// =====================================================================================

describe("reprise après interruption", () => {
  it("état perdu : les marqueurs publiés sont relus, rien n'est reconstruit", async () => {
    for (let i = 1; i <= 3; i++) await asset(`prop.crate_${i}`, i);
    const s = setup();
    await s.run();
    const before = latest(s);
    s.store.files.delete("publisher/state.json.gz");
    s.builder.builds.length = 0;
    const r = await s.run();
    expect(r.ok).toBe(true);
    expect(r.adopted.sort()).toEqual(["prop.crate_1@1", "prop.crate_2@1", "prop.crate_3@1"]);
    expect(s.builder.builds).toEqual([]);
    expect(latest(s)).toEqual(before);
    await s.store.write([storeFile("publisher/state.json.gz", new Uint8Array([1]), "revalidate")], "m", NEVER);
    const corrupted = await s.run();
    expect(corrupted.ok).toBe(true);
    expect(corrupted.warnings[0]).toMatch(/état illisible/);
    expect(latest(s)).toEqual(before);
  });

  it("arrêt entre la mise en ligne et l'état : le passage suivant adopte le marqueur", async () => {
    await asset("prop.crate_a", 1);
    const s = setup();
    s.store.failWrite = (_n, files) => (files.some((f) => f.path === "publisher/state.json.gz") ? new PublisherError("store", "coupure") : null);
    const r = await s.run();
    expect(r.ok).toBe(false);
    expect(s.store.files.has("assets/prop.crate_a/v1/publication.json")).toBe(true);
    s.store.failWrite = null;
    s.builder.builds.length = 0;
    const again = await s.run();
    expect(steps(again)).toEqual(ALL_OK);
    expect(again.adopted).toEqual(["prop.crate_a@1"]);
    expect(s.builder.builds).toEqual([]);
    expect(latest(s).assets).toHaveLength(1);
  });

  it("mise en ligne échouée : ni état, ni instantané ne la mentionnent ; tout est refait ensuite", async () => {
    await asset("prop.crate_a", 1);
    const s = setup();
    s.store.failWrite = (_n, files) => (files.some((f) => f.path.endsWith("lod0.glb")) ? new PublisherError("store", "HTTP 500") : null);
    const r = await s.run();
    expect(steps(r)).toMatchObject({ build: "failed", snapshot: "ok" });
    expect(r.published).toEqual([]);
    expect(latest(s).assets).toEqual([]);
    expect((await loadState(s.store, "", NEVER)).state.assets).toEqual({});
    s.store.failWrite = null;
    expect((await s.run()).published).toEqual(["prop.crate_a@1"]);
  });

  it("un marqueur d'un autre contenu n'est jamais écrasé", async () => {
    await asset("prop.crate_a", 1);
    const s = setup();
    await s.run();
    const marker = s.store.text("assets/prop.crate_a/v1/publication.json");
    // La base est restaurée d'une sauvegarde : la même version désigne un autre asset.
    await em.sql("update public.catalog_items set content_hash = $1 where slug = 'prop.crate_a'", ["d".repeat(64)]);
    s.store.files.delete("publisher/state.json.gz");
    const r = await s.run();
    expect(r.held).toEqual([{ key: "asset:prop.crate_a@1", reason: expect.stringMatching(/jamais écrasé/) as unknown }]);
    expect(s.store.text("assets/prop.crate_a/v1/publication.json")).toBe(marker);
    const s2 = setup();
    await s2.store.write([storeFile("assets/prop.crate_a/v1/publication.json", "pas du json", "immutable")], "m", NEVER);
    expect((await s2.run()).held[0]?.reason).toMatch(/illisible/);
  });

  it("base occupée : les requêtes sont rejouées ; panne durable : rien n'est publié ni effacé", async () => {
    await asset("prop.crate_a", 1);
    const s = setup();
    let faults = 2;
    em.intercept = (method) => (method === "GET" && faults-- > 0 ? new Response(JSON.stringify({ message: "occupé" }), { status: 503 }) : null);
    expect((await s.run()).ok).toBe(true);
    const before = new Map(s.store.files);
    em.intercept = () => new TypeError("fetch failed");
    const r = await s.run();
    expect(steps(r)).toEqual({ heartbeat: "failed", maintenance: "failed", load: "failed", build: "skipped", textures: "skipped", snapshot: "skipped", sync: "skipped", purge: "skipped", archive: "skipped" });
    expect(s.store.files).toEqual(before);
  });

  it("une interruption (arrêt du travail GitHub) ne publie rien de partiel", async () => {
    for (let i = 1; i <= 3; i++) await asset(`prop.crate_${i}`, i);
    const stop = new AbortController();
    const s = setup(
      fakeBuilder(() => {
        stop.abort(new DOMException("arrêt", "AbortError"));
        return {};
      }),
    );
    const r = await s.run({ concurrency: 1 }, { signal: stop.signal });
    expect(r.ok).toBe(false);
    expect(s.store.files.has("catalog/latest.json")).toBe(false);
    expect(steps(r)).toMatchObject({ build: "failed", purge: "skipped", archive: "skipped" });
  });
});

// =====================================================================================
// Garde-fous
// =====================================================================================

describe("garde-fous", () => {
  it("n'écrase jamais un instantané illisible", async () => {
    const s = setup();
    for (const bad of ["pas du json", '{"version":1}']) {
      await s.store.write([storeFile("catalog/latest.json", bad, "revalidate")], "m", NEVER);
      const r = await s.run();
      expect(steps(r)).toMatchObject({ load: "failed", snapshot: "skipped", purge: "skipped", archive: "skipped" });
      expect(s.store.text("catalog/latest.json")).toBe(bad);
    }
    const forced = await s.run({ allowShrink: true });
    expect(forced.ok).toBe(true);
    expect(latest(s).assets).toEqual([]);
  });

  it("refuse un instantané qui s'effondre, et n'efface alors rien", async () => {
    for (let i = 1; i <= 8; i++) await asset(`prop.crate_${i}`, i);
    const s = setup();
    await s.run();
    const before = s.store.text("catalog/latest.json");
    await em.sql("update public.catalog_items set status = 'deprecated' where kind = 'asset' and slug <> 'prop.crate_1'");
    const r = await s.run();
    expect(steps(r)).toMatchObject({ snapshot: "failed", sync: "skipped", purge: "skipped", archive: "skipped" });
    expect(detail(r, "snapshot")).toMatch(/assets : 8 → 1/);
    expect(s.store.text("catalog/latest.json")).toBe(before);
    const forced = await s.run({ allowShrink: true });
    expect(forced.ok).toBe(true);
    expect(forced.warnings[0]).toMatch(/assets : 8 → 1/);
    expect(latest(s).assets).toHaveLength(1);
  });

  it("une ligne de catalogue extravagante n'arrête rien", async () => {
    await asset("prop.crate_a", 1);
    await em.sql("insert into public.catalog_items (kind, slug, title, data) values ('asset', 'x', 'trop court', '{}'), ('material', 'm1', 'vide', '{}'), ('biome_rule', 'b1', 'faux', '{\"id\":\"b1\",\"terrainLayers\":\"oui\"}')");
    const s = setup();
    const r = await s.run();
    expect(steps(r)).toEqual(ALL_OK);
    expect(latest(s).assets.map((a) => a.id)).toEqual(["prop.crate_a"]);
    expect(r.rejected.map((x) => x.key)).toEqual(["asset:x@1"]);
    expect(r.withheld.map((w) => w.key).sort()).toEqual(["biome_rule:b1@1", "material:m1@1"]);
  });

  it("répétition : tout est parcouru, rien n'est écrit nulle part", async () => {
    await asset("prop.crate_a", 1);
    const faux = await asset("prop.crate_faux", 2);
    const old = await submitMaterial(material());
    await age(em, old, 60);
    em.objects.set(`${mira}/vieux/lod0.glb`, { bytes: 5, createdAt: "2026-01-01T00:00:00Z" });
    const s = setup(fakeBuilder((r) => (r.seed === 2 ? { hash: "e".repeat(64) } : {})));
    const dry = createDryRunStore(s.store);
    const before = await em.sql("select id, status, data from public.catalog_items order by id");
    const r = await s.run({ dryRun: true }, { db: createDryRunDb(em.db), store: dry });
    expect(steps(r)).toEqual(ALL_OK);
    expect(r).toMatchObject({ dryRun: true, published: ["prop.crate_a@1"], purge: { removed: 1 }, archive: { tasks: 1 } });
    expect(r.rejected).toHaveLength(1);
    expect(dry.written.has("catalog/latest.json")).toBe(true);
    expect(s.store.files.size).toBe(0);
    expect(em.objects.has(`${mira}/vieux/lod0.glb`)).toBe(true);
    expect(await em.sql("select id, status, data from public.catalog_items order by id")).toEqual(before);
    expect(await em.sql("select id from public.tasks where id = any($1)", [[old.taskId, faux.taskId]])).toHaveLength(2);
    expect(em.requests.filter((x) => /^(PATCH|DELETE)/.test(x))).toEqual([]);
  });

  it("sans privilèges pour service_role : message exploitable, rien de touché", async () => {
    const none = await createSupabaseEmulator({ grants: "none" });
    try {
      const s = setup();
      const r = await s.run({}, { db: none.db });
      expect(steps(r)).toMatchObject({ heartbeat: "failed", maintenance: "failed", load: "failed" });
      expect(detail(r, "load")).toMatch(/accès refusé par Supabase \(42501\).*service_role.*README/);
      expect(s.store.files.size).toBe(0);
    } finally {
      await none.close();
    }
  }, 60_000);

  it("les privilèges posés par schema.sql suffisent à un passage complet, et à rien d'autre", async () => {
    const poor = await createSupabaseEmulator({ grants: "schema" });
    try {
      const s = setup();
      const [a, b] = (await addUsers(poor, ["mira", "tom"])) as [string, string];
      const old = await contribute(poor, { author: a, reviewer: b, type: "asset.create", title: "Caisse", result: assetResult("prop.crate_a", recipe(1)), artifacts: artifactsOf(a, "x") });
      const fine = await s.run({}, { db: poor.db });
      expect(steps(fine)).toEqual(ALL_OK);
      expect(detail(fine, "sync")).toMatch(/1 manifestes mis à jour/);
      await age(poor, old, 60);
      await poor.sql("update public.contribution_events set created_at = now() - interval '200 days'");
      expect((await s.run({}, { db: poor.db })).archive).toMatchObject({ tasks: 1, submissions: 1, reviews: 1, events: 2 });
      expect(await poor.sql("select 1 from public.submissions")).toEqual([]);
      const as = async (sql: string) => {
        await poor.pg.exec("set role service_role");
        try {
          return await poor.pg.query(sql).then(
            () => "permis",
            (e: unknown) => (e as { code?: string }).code,
          );
        } finally {
          await poor.pg.exec("reset role");
        }
      };
      for (const sql of ["update public.profiles set reputation = 9", "insert into public.tasks (type_id, title) values ('asset.create', 'Intrus')", "delete from public.catalog_items", "update public.catalog_items set slug = 'x'", "select app_private.replenish_queue()"]) {
        expect(await as(sql), sql).toBe("42501");
      }
    } finally {
      await poor.close();
    }
  }, 60_000);

  it("ménage : un bail expiré retourne en file, la répétition n'y touche pas", async () => {
    const [task] = await em.sql<{ id: string }>("insert into public.tasks (type_id, title, status, lease_owner, lease_expires_at) values ('lighting.author', 'Bail expiré', 'leased', $1, now() - interval '1 hour') returning id", [mira]);
    const status = async () => (await em.sql<{ status: string }>("select status from public.tasks where id = $1", [task?.id]))[0]?.status;
    const s = setup();
    await s.run({ dryRun: true }, { db: createDryRunDb(em.db) });
    expect(await status()).toBe("leased");
    expect(steps(await s.run())).toEqual(ALL_OK);
    expect(await status()).toBe("queued");
  });

  it("étapes désactivées : consignées, les autres tournent", async () => {
    const r = await setup().run({ skip: ["build", "purge", "archive"] });
    expect(steps(r)).toEqual({ ...ALL_OK, build: "skipped", purge: "skipped", archive: "skipped" });
    expect(r.ok).toBe(true);
  });
});

// =====================================================================================
// Textures
// =====================================================================================

describe("textures", () => {
  const PH = "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/planks";
  const def: MaterialDef = { ...material(), maps: { baseColor: `${PH}/diff.jpg`, normal: `${PH}/nor.jpg`, orm: null, height: null, emissive: null }, source: { provider: "polyhaven", url: "https://polyhaven.com/a/planks", license: "CC0-1.0" } };

  it("les cartes sont recopiées une fois ; une carte en panne est retentée plus tard", async () => {
    await submitMaterial(def);
    const urls: string[] = [];
    let normalUp = false;
    const fetchTextures: FetchLike = async (u) => {
      urls.push(String(u));
      return String(u).endsWith("nor.jpg") && !normalUp ? new Response(null, { status: 404 }) : new Response(new Uint8Array(jpeg(2048, 2048)));
    };
    const s = setup();
    const first = await s.run({}, { fetch: fetchTextures });
    expect(steps(first)).toEqual(ALL_OK);
    expect(first.warnings[0]).toMatch(/material:wood\.planks\.aged@1 : normal : dl\.polyhaven\.org : HTTP 404/);
    const maps = () => (latest(s).materials[0] as MaterialDef).maps;
    expect(maps().baseColor).toMatch(/^materials\/wood\.planks\.aged\/v1\/baseColor\.[0-9a-f]{16}\.jpg$/);
    expect(maps().normal).toBe(def.maps.normal);
    expect(s.store.files.has(maps().baseColor as string)).toBe(true);
    // Trop tôt : rien n'est retéléchargé.
    urls.length = 0;
    await s.run({}, { fetch: fetchTextures });
    expect(urls).toEqual([]);
    normalUp = true;
    clock.advance(6 * HOUR);
    const third = await s.run({}, { fetch: fetchTextures });
    expect(third.warnings).toEqual([]);
    expect(maps().normal).toMatch(/^materials\//);
    urls.length = 0;
    clock.advance(30 * DAY);
    await s.run({}, { fetch: fetchTextures });
    expect(urls).toEqual([]);
    // La base garde les adresses d'origine : elle suffit à refaire le CDN.
    expect(MaterialDefSchema.parse((await catalogRow("wood.planks.aged"))?.data).maps).toEqual(def.maps);
  });

  it("une fiche corrigée est recopiée ; la limite par passage est respectée", async () => {
    await submitMaterial(def);
    await submitMaterial({ ...def, id: "wood.planks.bis", maps: { ...def.maps, baseColor: `${PH}/autre.jpg` } });
    const s = setup();
    const ok: FetchLike = async () => new Response(new Uint8Array(jpeg(1024, 1024)));
    const r = await s.run({ maxMaterials: 1 }, { fetch: ok });
    expect(detail(r, "textures")).toMatch(/1 matériaux recopiés, 0 incomplets, 0 déjà en ligne, 1 reportés/);
    await s.run({}, { fetch: ok });
    await em.sql(`update public.catalog_items set data = jsonb_set(data, '{maps,baseColor}', '"${PH}/nouvelle.jpg"') where slug = 'wood.planks.bis'`);
    const urls: string[] = [];
    await s.run({}, { fetch: async (u) => (urls.push(String(u)), new Response(new Uint8Array(jpeg(512, 512)))) });
    expect(urls).toEqual([`${PH}/nouvelle.jpg`, `${PH}/nor.jpg`]);
    expect(latest(s).materials.find((m) => m.id === "wood.planks.bis")?.resolutionPx).toBe(512);
  });
});

// =====================================================================================
// Purge
// =====================================================================================

describe("purge du bucket de transit", () => {
  it("garde ce qui sert encore, retire le reste après le délai", async () => {
    const review = await asset("prop.en_revue", 1, { verdict: null });
    const accepted = await asset("prop.accepte", 2);
    const refused = await asset("prop.refuse", 3, { verdict: "reject" });
    const blocked = await asset("prop.bloque", 4);
    const orphan = `${mira}/abandon/lod0.glb`;
    const root = "fichier-sans-dossier.glb";
    em.objects.set(orphan, { bytes: 7, createdAt: new Date(clock.now()).toISOString() });
    em.objects.set(root, { bytes: 3, createdAt: new Date(clock.now()).toISOString() });
    // Un fichier du même dossier qu'une soumission en revue, mais qu'elle ne cite pas.
    const sibling = review.files[0]?.replace("lod0.glb", "lod1.glb") as string;
    em.objects.set(sibling, { bytes: 1, createdAt: new Date(clock.now()).toISOString() });
    const s = setup(fakeBuilder((r) => (r.seed === 4 ? { corrupt: "lod0.glb" } : {})));
    const all = new Set(em.objects.keys());

    const first = await s.run();
    expect(first.purge).toMatchObject({ listed: all.size, removed: 0, complete: true });
    expect(new Set(em.objects.keys())).toEqual(all);

    clock.advance(3 * DAY);
    const r = await s.run();
    expect(r.ok).toBe(true);
    expect([...em.objects.keys()].sort()).toEqual([...review.files, sibling, ...blocked.files].sort());
    expect(r.purge?.removed).toBe(accepted.files.length + refused.files.length + 2);
    expect(r.purge?.bytes).toBe(10 * 4 + 7 + 3);
  });

  it("liste un bucket de plus d'une page et de plusieurs niveaux", async () => {
    const at = new Date(clock.now() - 10 * DAY).toISOString();
    for (let i = 0; i < 1203; i++) em.objects.set(`${mira}/gros/f${String(i).padStart(5, "0")}.glb`, { bytes: 1, createdAt: at });
    em.objects.set(`${tom}/a/b/c.glb`, { bytes: 1, createdAt: at });
    const r = await setup().run();
    expect(r.purge).toMatchObject({ listed: 1204, removed: 1204, complete: true });
    expect(em.objects.size).toBe(0);
    const partial = await em.db.listStaging(0, NEVER);
    expect(partial.complete).toBe(false);
  });

  it("décide fichier par fichier", () => {
    const now = Date.parse("2026-11-25T12:00:00Z");
    const file = (path: string, ageH: number | null): StagingFile => ({ path, bytes: 1, createdAt: ageH === null ? null : now - ageH * HOUR });
    const plan = planPurge({
      files: [file("u/a/x.glb", 100), file("u/a/x.glb", 100), file("u/b/x.glb", 100), file("u/c/x.glb", 47), file("u/d/x.glb", null), file("u/e/x.glb", 49)],
      submissions: [{ id: "00000000-0000-4000-8000-000000000001", status: "in_review", artifacts: [{ path: "u/a/autre.glb" }, null, "x", { path: 3 }], decided_at: null }],
      keepPaths: ["u/b/thumb.png"],
      nowMs: now,
      limits: DEFAULT_PURGE,
    });
    expect(plan.remove.map((f) => f.path)).toEqual(["u/e/x.glb"]);
    expect(plan.kept).toBe(4);
    expect(artifactPaths("pas un tableau")).toEqual([]);
    expect(stagingFolder("u/a/b/c.png")).toBe("u/a");
  });

  it("une panne du bucket n'efface rien et n'empêche pas l'archivage", async () => {
    em.objects.set(`${mira}/vieux/a.glb`, { bytes: 1, createdAt: "2026-01-01T00:00:00Z" });
    em.intercept = (method, path) => (method === "POST" && path.startsWith("/storage/") ? Response.json({ statusCode: "403", error: "Unauthorized", message: "refus" }, { status: 400 }) : null);
    const r = await setup().run();
    expect(steps(r)).toEqual({ ...ALL_OK, purge: "failed" });
    expect(detail(r, "purge")).toMatch(/accès refusé par Supabase/);
    expect(em.objects.size).toBe(1);
  });
});

// =====================================================================================
// Archivage
// =====================================================================================

interface ArchiveLine {
  kind: string;
  task: { id: string };
  submissions: Array<{ id: string; result: JsonRecord }>;
  reviewTasks: Array<{ id: string }>;
  reviews: Array<{ id: string; verdict: string; notes: string }>;
  event: { id: number };
}

const archived = (store: MemoryStore, kind: "tasks" | "events"): ArchiveLine[] =>
  [...store.files.keys()]
    .filter((p) => p.startsWith(`archive/${kind}/`))
    .flatMap((p) => gunzipSync(store.files.get(p)?.data as Uint8Array).toString("utf8").trim().split("\n"))
    .map((l) => JSON.parse(l) as ArchiveLine);

const count = async (table: string) => Number((await em.sql<{ n: number }>(`select count(*)::int as n from public.${table}`))[0]?.n);

describe("archivage", () => {
  it("une tâche ancienne part avec ses soumissions et ses revues ; le catalogue et la réputation restent", async () => {
    const old = await asset("prop.vieille", 1);
    const recent = await asset("prop.recente", 2);
    const refused = await asset("prop.refusee", 3, { verdict: "reject" });
    await age(em, old, 60);
    await age(em, refused, 60);
    const s = setup();
    const profile = await em.sql("select reputation, accepted_count, rejected_count from public.profiles where id = $1", [mira]);
    const events = await count("contribution_events");
    const first = await s.run();
    expect(steps(first)).toEqual(ALL_OK);
    expect(first.archive).toMatchObject({ tasks: 2, submissions: 2, reviews: 2, events: 0, blocked: {} });

    const lines = archived(s.store, "tasks");
    expect(lines.map((l) => l.task.id).sort()).toEqual([old.taskId, refused.taskId].sort());
    const line = lines.find((l) => l.task.id === old.taskId) as ArchiveLine;
    expect(line.submissions[0]?.result.recipe).toEqual(recipe(1));
    expect(line.reviews[0]).toMatchObject({ verdict: "accept", notes: "relu" });
    expect(line.reviewTasks.length).toBeGreaterThan(0);
    expect((await em.sql("select id from public.tasks where origin not in ('seed', 'system') and target_submission_id is null")).map((r) => (r as { id: string }).id)).toEqual([recent.taskId]);
    expect(await em.sql("select 1 from public.submissions where id = any($1)", [[old.submissionId, refused.submissionId]])).toEqual([]);
    expect(await em.sql("select 1 from public.tasks where target_submission_id = any($1)", [[old.submissionId, refused.submissionId]])).toEqual([]);

    // Le catalogue publié et les compteurs ne bougent pas ; les événements restent (liens mis à nul).
    expect(await em.sql("select reputation, accepted_count, rejected_count from public.profiles where id = $1", [mira])).toEqual(profile);
    expect(await count("contribution_events")).toBe(events);
    expect((await catalogRow("prop.vieille"))?.source_submission_id).toBeNull();
    const index = s.store.json<{ files: Array<{ path: string; count: number; sha256: string; from: string; to: string }> }>("archive/index.json");
    expect(index.files).toHaveLength(1);
    expect(index.files[0]).toMatchObject({ count: 2, kind: "tasks" });
    expect(sha256(s.store.files.get(index.files[0]?.path as string)?.data as Uint8Array)).toBe(index.files[0]?.sha256);

    // L'asset archivé reste publié au passage suivant, sans reconstruction, même si l'état est perdu.
    const before = latest(s);
    s.builder.builds.length = 0;
    s.store.files.delete("publisher/state.json.gz");
    const again = await s.run();
    expect(again.ok).toBe(true);
    expect(again.archive).toMatchObject({ tasks: 0, events: 0 });
    expect(s.builder.builds).toEqual([]);
    expect(latest(s)).toEqual(before);
  });

  it("ne touche ni aux tâches d'amorçage, ni à une revue en cours, ni à un asset pas encore publié", async () => {
    const blocked = await asset("prop.bloquee", 4);
    const running = await asset("prop.en_revue", 5, { verdict: null });
    await age(em, blocked, 60);
    await age(em, running, 60);
    // Décision prise, mais un relecteur tient encore un bail sur une revue devenue inutile.
    const late = await submitMaterial(material());
    await age(em, late, 60);
    await em.sql("update public.tasks set status = 'leased', lease_owner = $2 where target_submission_id = $1", [late.submissionId, tom]);
    const seeds = await em.sql("select id from public.tasks where origin = 'seed' order by id");
    const s = setup(fakeBuilder(() => ({ corrupt: "lod0.glb" })));
    const r = await s.run();
    expect(r.archive).toMatchObject({ tasks: 0, blocked: { "asset accepté pas encore publié": 1, "revue en cours": 1 } });
    expect(await em.sql("select id from public.tasks where origin = 'seed' order by id")).toEqual(seeds);
    expect(s.store.files.has("archive/index.json")).toBe(false);
    // Reconstruit : l'unité peut partir.
    clock.advance(7 * HOUR);
    const fixed = await setup(fakeBuilder(), s.store).run();
    expect(fixed.archive).toMatchObject({ tasks: 1, blocked: { "revue en cours": 1 } });
  });

  it("n'efface rien si l'archive relue diffère, si l'index est illisible ou si l'écriture échoue", async () => {
    const old = await submitMaterial(material());
    await age(em, old, 60);
    const still = async () => expect(await em.sql("select id from public.tasks where id = $1", [old.taskId])).toHaveLength(1);

    const lying = setup();
    const read = lying.store.read.bind(lying.store);
    lying.store.read = async (p, sig) => (p.startsWith("archive/tasks/") ? new Uint8Array([0]) : read(p, sig));
    const r1 = await lying.run();
    expect(detail(r1, "archive")).toMatch(/relu différent.*aucune ligne n'est effacée/);
    await still();

    const broken = setup();
    await broken.store.write([storeFile("archive/index.json", "[]", "revalidate")], "m", NEVER);
    expect(detail(await broken.run(), "archive")).toMatch(/archive\/index\.json illisible/);
    expect(broken.store.text("archive/index.json")).toBe("[]");
    await still();

    const down = setup();
    down.store.failWrite = (_n, files) => (files[0]?.path === "archive/index.json" ? new PublisherError("store", "HTTP 500") : null);
    expect(steps(await down.run()).archive).toBe("failed");
    await still();
    // Le passage suivant reprend : même contenu, même fichier, aucun doublon.
    down.store.failWrite = null;
    expect((await down.run()).archive).toMatchObject({ tasks: 1 });
    expect([...down.store.files.keys()].filter((p) => p.startsWith("archive/tasks/"))).toHaveLength(1);
    expect(await em.sql("select id from public.tasks where id = $1", [old.taskId])).toEqual([]);
  });

  it("masque les secrets échappés dans les soumissions : l'archive est publique", async () => {
    const leaky = await contribute(em, { author: mira, reviewer: tom, type: "lighting.author", title: "Fuite", verdict: "reject", result: { item: { id: "fuite", title: "Fuite", note: `clé ${FAKE_AI_KEY}` } } });
    await age(em, leaky, 60);
    const s = setup();
    expect((await s.run()).archive).toMatchObject({ tasks: 1 });
    const text = JSON.stringify(archived(s.store, "tasks"));
    expect(text).not.toContain(FAKE_AI_KEY);
    expect(text).toContain("[masqué]");
    expect(redactDeep({ [FAKE_AI_KEY]: [1, null, true, FAKE_AI_KEY] }, GUARD)).toEqual({ "[masqué]": [1, null, true, "[masqué]"] });
  });

  it("archive les événements anciens, jamais ceux du classement", async () => {
    await submitMaterial(material());
    const total = await count("contribution_events");
    expect(total).toBe(2);
    await em.sql("update public.contribution_events set created_at = now() - interval '200 days' where kind = 'review'");
    const s = setup();
    const r = await s.run();
    expect(r.archive).toMatchObject({ events: 1, tasks: 0 });
    expect(archived(s.store, "events")[0]).toMatchObject({ kind: "event", event: { kind: "review" } });
    expect((await em.sql<{ kind: string }>("select kind from public.contribution_events")).map((e) => e.kind)).toEqual(["accepted"]);
  });

  it("refuse une conservation trop courte", async () => {
    const limits = { taskRetentionMs: DAY, eventRetentionMs: 180 * DAY, maxTasks: 10, maxEvents: 10 };
    await expect(archiveOldRows(em.db, memoryStore(), { nowMs: clock.now(), limits, pendingSubmissions: new Set(), guard: GUARD, signal: NEVER })).rejects.toThrow(/trop courte/);
  });

  it("le schéma rejoué après archivage ne recrée aucune tâche ni aucun doublon", async () => {
    const old = await submitMaterial(material());
    await age(em, old, 60);
    await setup().run();
    const before = await count("tasks");
    await em.pg.exec(readFileSync(fileURLToPath(new URL("../../../supabase/schema.sql", import.meta.url)), "utf8"));
    expect(await count("tasks")).toBe(before);
    expect((await catalogRow("wood.planks.aged"))?.status).toBe("published");
  });
});

// =====================================================================================
// Lectures paginées
// =====================================================================================

describe("accès à la base", () => {
  it("lit un catalogue de plus de 1000 lignes sans en perdre", async () => {
    await em.sql("insert into public.catalog_items (kind, slug, title, data, status) select 'lighting_preset', 'preset_' || i, 'P', jsonb_build_object('id', 'preset_' || i), 'published' from generate_series(1, 2345) i");
    const index = await em.db.catalogIndex();
    expect(index.rows.filter((r) => r.kind === "lighting_preset")).toHaveLength(2345);
    expect(index.malformed).toEqual([]);
    const ids = index.rows.slice(0, 120).map((r) => r.id);
    expect((await em.db.catalogData([...ids, ...ids])).size).toBe(120);
  });

  it("ne modifie qu'une entrée encore vivante", async () => {
    await submitMaterial(material());
    const row = await catalogRow("wood.planks.aged");
    expect(await em.db.updateCatalog(row?.id as string, { status: "deprecated" })).toBe(true);
    expect(await em.db.updateCatalog(row?.id as string, { status: "published" })).toBe(false);
    expect((await catalogRow("wood.planks.aged"))?.status).toBe("deprecated");
  });

  it("ne supprime pas une tâche redevenue active", async () => {
    const c = await submitMaterial(material());
    await em.sql("update public.tasks set status = 'queued', completed_at = null where id = $1", [c.taskId]);
    expect(await em.db.deleteTasks([c.taskId], new Date().toISOString())).toEqual([]);
    expect(await em.sql("select id from public.tasks where id = $1", [c.taskId])).toHaveLength(1);
  });
});

// =====================================================================================
// Ligne de commande
// =====================================================================================

describe("ligne de commande", () => {
  const PINNED: BlenderLocation = { command: "/opt/blender", args: [], path: "/opt/blender", source: "env", version: "4.5.17" } as unknown as BlenderLocation;
  const ENV = {
    TERRALOOM_SUPABASE_URL: SUPABASE_URL,
    TERRALOOM_SUPABASE_SERVICE_KEY: SERVICE_KEY,
    TERRALOOM_STORE: "r2",
    TERRALOOM_CDN_BASE_URL: "https://cdn.example.test",
    TERRALOOM_R2_ENDPOINT: "https://compte.r2.cloudflarestorage.com",
    TERRALOOM_R2_BUCKET: "terraloom",
    TERRALOOM_R2_ACCESS_KEY_ID: "AKIDEXEMPLE",
    TERRALOOM_R2_SECRET_ACCESS_KEY: "secret-de-test-0123",
    GITHUB_ACTIONS: "true",
    GITHUB_STEP_SUMMARY: "/tmp/resume.md",
  };
  const harness = (fetchStore: FetchLike, env: Record<string, string> = ENV, blender: BlenderLocation = PINNED) => {
    const out: string[] = [];
    const files = new Map<string, string>();
    const deps: PublisherCliDeps = {
      env,
      clock,
      signal: NEVER,
      out: (l) => out.push(l),
      appendFile: (p, t) => void files.set(p, (files.get(p) ?? "") + t),
      writeFile: (p, t) => void files.set(p, t),
      findBlender: async () => blender,
      toolkit: () => fakeBuilder(),
      fetch: (input, init) => (String(input instanceof Request ? input.url : input).startsWith(SUPABASE_URL) ? em.fetch(input, init) : fetchStore(input, init)),
    };
    return { out, files, run: (...argv: string[]) => publisherCli(deps, argv) };
  };

  it("de bout en bout sur R2 : publication, résumé GitHub, compte rendu JSON", async () => {
    await asset("prop.crate_a", 1);
    await asset("prop.crate_b", 2, { title: "Caisse ::error::piégée ##[warning] <b>" });
    const s3 = createFakeS3();
    const h = harness(s3.fetch);
    expect(await h.run("--report", "rapport.json", "--concurrency", "4")).toBe(0);
    const snapshot = CatalogSnapshotSchema.parse(JSON.parse(new TextDecoder().decode(s3.objects.get("catalog/latest.json")?.data)));
    expect(snapshot.assets.map((a) => a.id)).toEqual(["prop.crate_a", "prop.crate_b"]);
    expect(s3.objects.get("assets/prop.crate_a/v1/lod0.glb")?.headers.get("cache-control")).toMatch(/immutable/);
    const report = JSON.parse(h.files.get("rapport.json") as string) as RunReport;
    expect(report).toMatchObject({ ok: true, published: ["prop.crate_a@1", "prop.crate_b@1"], store: "r2" });
    expect(h.files.get("/tmp/resume.md")).toMatch(/## Publisher — réussi[\s\S]*\| build \| ✔ \|[\s\S]*### Publiés \(2\)/);
    const everything = [...h.out, ...h.files.values()].join("\n");
    for (const secret of [SERVICE_KEY, "secret-de-test-0123"]) expect(everything).not.toContain(secret);
    for (const line of h.out) expect(line).not.toMatch(/##\[|^\s*::(?!warning|error|notice)/);
  });

  it("de bout en bout sur Hugging Face", async () => {
    await asset("prop.crate_a", 1);
    const hub = createFakeHub();
    const { TERRALOOM_CDN_BASE_URL: _cdn, ...rest } = ENV;
    const h = harness(hub.fetch, { ...rest, TERRALOOM_STORE: "huggingface", TERRALOOM_HF_REPO: "terraloom/catalogue", TERRALOOM_HF_TOKEN: HF_TOKEN });
    expect(await h.run()).toBe(0);
    const snapshot = CatalogSnapshotSchema.parse(JSON.parse(new TextDecoder().decode(hub.files.get("catalog/latest.json"))));
    expect(snapshot.baseUrl).toBe("https://huggingface.co/datasets/terraloom/catalogue/resolve/main");
    const lod = snapshot.assets[0]?.lods[0];
    expect(sha256(hub.files.get(lod?.uri as string) as Uint8Array)).toBe(lod?.sha256);
    expect(h.out.join("\n")).not.toContain(HF_TOKEN);
  });

  it("codes de sortie et annotations", async () => {
    const s3 = createFakeS3();
    expect(await harness(s3.fetch).run("--help")).toBe(0);
    const bad = harness(s3.fetch, { ...ENV, TERRALOOM_STORE: "" });
    expect(await bad.run()).toBe(2);
    expect(bad.out).toEqual(["::error title=Publisher::variable TERRALOOM_STORE absente"]);
    expect(await harness(s3.fetch).run("--inconnue")).toBe(2);
    expect(await harness(s3.fetch).run("positionnel")).toBe(2);
    const wrong = harness(s3.fetch, ENV, { ...PINNED, version: "5.2.0" });
    expect(await wrong.run()).toBe(1);
    expect(wrong.out.some((l) => /^::error title=Publisher::étape build : Blender 5\.2\.0 trouvé, la version épinglée est 4\.5/.test(l))).toBe(true);
    const local = harness(s3.fetch, { ...ENV, GITHUB_ACTIONS: "" }, { ...PINNED, version: null } as BlenderLocation);
    expect(await local.run()).toBe(1);
    expect(local.out.some((l) => l.startsWith("ERREUR : étape build : Blender (version inconnue)"))).toBe(true);
  });

  it("--heartbeat-only ne contacte que la base", async () => {
    const h = harness(async () => {
      throw new Error("aucun dépôt ne doit être contacté");
    });
    expect(await h.run("--heartbeat-only")).toBe(0);
    expect(em.requests).toEqual(["GET queue_stats"]);
    em.intercept = () => new TypeError("fetch failed");
    expect(await h.run("--heartbeat-only")).toBe(1);
  });

  it("options contrôlées", () => {
    expect(parsePublisherArgs([])).toEqual({ options: { dryRun: false, allowShrink: false, skip: [] }, heartbeatOnly: false, help: false, report: null });
    expect(parsePublisherArgs(["--dry-run", "--allow-shrink", "--max-builds", "0", "--concurrency", "8", "--build-minutes", "90", "--skip", "purge, archive", "--report", "r.json"])).toEqual({
      options: { dryRun: true, allowShrink: true, skip: ["purge", "archive"], maxBuilds: 0, concurrency: 8, buildBudgetMs: 5_400_000 },
      heartbeatOnly: false,
      help: false,
      report: "r.json",
    });
    for (const argv of [["--max-builds", "-1"], ["--max-builds", "1e3"], ["--concurrency", "0"], ["--concurrency", "9"], ["--build-minutes", "301"], ["--skip", "load"], ["--skip", "snapshot"], ["--skip", "x"], ["--max-builds", ""]]) {
      expect(() => parsePublisherArgs(argv), argv.join(" ")).toThrow(PublisherError);
    }
  });

  it("le résumé Markdown n'interprète rien de ce qu'écrit la communauté", async () => {
    const r = await setup().run();
    const md = renderMarkdown({ ...r, ok: false, held: [{ key: "asset:x@1", reason: "<script>alert(1)</script> | [clic](https://evil.test)\n# Titre" }], published: Array.from({ length: 60 }, (_, i) => `a@${i}`) }, createSecretGuard({}));
    expect(md).toMatch(/ÉCHEC/);
    expect(md).not.toMatch(/<script>|\]\(http|\n# Titre/);
    expect(md).toMatch(/… et 10 de plus/);
  });
});

// =====================================================================================
// Workflow GitHub Actions
// =====================================================================================

describe("workflow publish.yml", () => {
  interface Step {
    name: string;
    uses?: string;
    run?: string;
    env?: Record<string, string>;
    with?: Record<string, unknown>;
  }
  interface Job {
    if?: string;
    permissions: Record<string, string>;
    environment?: string;
    env?: Record<string, string>;
    "timeout-minutes": number;
    steps: Step[];
  }
  const path = fileURLToPath(new URL("../../../.github/workflows/publish.yml", import.meta.url));
  const text = readFileSync(path, "utf8");
  const wf = parseYaml(text) as { on: { workflow_dispatch: { inputs: Record<string, unknown> } }; concurrency: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, Job> };
  const publish = wf.jobs.publish as Job;
  const keep = wf.jobs["keep-schedule"] as Job;
  const packages = fileURLToPath(new URL("../../", import.meta.url));

  it("planification suspendue pendant le gel, jamais deux fois à la fois, et jamais sur du code non relu", () => {
    // Gel de Supabase (ARCHITECTURE.md §4.0 bis) : lancement manuel seulement. La planification
    // reste écrite en commentaire, prête à être rétablie au dégel.
    expect(Object.keys(wf.on).sort()).toEqual(["workflow_dispatch"]);
    expect(text).toContain('#   - cron: "17 */6 * * *"');
    expect(wf.concurrency).toEqual({ group: "publisher", "cancel-in-progress": false });
    expect(publish.if).toMatch(/vars\.TERRALOOM_SUPABASE_URL != ''/);
    expect(publish["timeout-minutes"]).toBeGreaterThan(90);
  });

  it("droits minimaux, actions épinglées par empreinte, aucun jeton laissé dans le dépôt cloné", () => {
    expect(wf.permissions).toEqual({});
    expect(publish.permissions).toEqual({ contents: "read" });
    expect(keep.permissions).toEqual({ actions: "write" });
    const uses = [...publish.steps, ...keep.steps].flatMap((s) => (s.uses ? [s.uses] : []));
    expect(uses.length).toBeGreaterThan(2);
    for (const u of uses) expect(u).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
    expect(publish.steps[0]?.with).toEqual({ "persist-credentials": false });
    // Le travail qui peut écrire dans GitHub n'exécute aucun code du dépôt et n'a aucun secret.
    expect(keep.steps.every((s) => !s.uses && !/npm|node/.test(s.run ?? ""))).toBe(true);
    expect(JSON.stringify(keep)).not.toContain("secrets.");
  });

  it("les secrets ne sont donnés qu'aux étapes qui en ont besoin, jamais interpolés dans un script", () => {
    for (const job of [publish, keep]) {
      expect(JSON.stringify(job.env ?? {})).not.toContain("secrets.");
      for (const s of job.steps) if (s.run) expect(s.run, s.name).not.toMatch(/\$\{\{/);
    }
    const withSecrets = publish.steps.filter((s) => JSON.stringify(s.env ?? {}).includes("secrets."));
    expect(withSecrets.map((s) => s.name)).toEqual(["Battement de cœur", "Publisher"]);
    // Le battement de cœur précède tout ce qui peut échouer (téléchargement de Blender).
    const names = publish.steps.map((s) => s.name);
    expect(names.indexOf("Battement de cœur")).toBeLessThan(names.indexOf("Blender"));
    expect(text).not.toMatch(/sb_secret_|eyJ[A-Za-z0-9]{10}|hf_[A-Za-z0-9]{20}/);
  });

  it("donne au Publisher toutes ses variables, et seulement celles qu'il connaît", () => {
    const env = publish.steps.find((s) => s.name === "Publisher")?.env ?? {};
    const known = new Set<string>(Object.values(PUBLISHER_ENV));
    for (const name of Object.keys(env)) if (name.startsWith("TERRALOOM_") && name !== "TERRALOOM_BLENDER") expect(known.has(name), name).toBe(true);
    for (const name of known) if (name !== PUBLISHER_ENV.localDir) expect(Object.keys(env), name).toContain(name);
  });

  it("Blender est la version épinglée, contrôlée par empreinte", () => {
    expect(publish.env?.BLENDER_VERSION).toMatch(new RegExp(`^${PINNED_BLENDER_VERSION.replace(".", "\\.")}\\.\\d+$`));
    expect(ASSET_STANDARD.blenderVersion.startsWith(PINNED_BLENDER_VERSION)).toBe(true);
    expect(publish.env?.BLENDER_SHA256).toMatch(/^[0-9a-f]{64}$/);
    const run = publish.steps.find((s) => s.name === "Blender")?.run ?? "";
    expect(run.indexOf("sha256sum --check --strict")).toBeGreaterThan(run.indexOf("curl"));
    expect(run.indexOf("tar --extract")).toBeGreaterThan(run.indexOf("sha256sum"));
  });

  it("appelle des scripts et des options qui existent", () => {
    const scripts = (JSON.parse(readFileSync(`${packages}package.json`, "utf8")) as { scripts: Record<string, string> }).scripts;
    expect(scripts.publisher).toBe("tsx contributor-cli/src/publisher/main.ts");
    expect(existsSync(`${packages}contributor-cli/src/publisher/main.ts`)).toBe(true);
    const runs = publish.steps.map((s) => s.run ?? "").join("\n");
    const flags = [...new Set([...runs.matchAll(/(?<=publisher -- .*|args\+=\()(--[a-z-]+)/g)].map((m) => m[1] as string))];
    expect(flags.sort()).toEqual(["--allow-shrink", "--build-minutes", "--dry-run", "--heartbeat-only", "--max-builds"]);
    for (const f of flags) expect(() => parsePublisherArgs(/builds|minutes/.test(f) ? [f, "10"] : [f])).not.toThrow();
  });
});

it("le catalogue simulé des contrats reste publiable de bout en bout", () => {
  expect(CatalogSnapshotSchema.safeParse(MOCK_CATALOG).success).toBe(true);
});
