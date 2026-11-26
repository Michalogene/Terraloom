/**
 * C18 — porte G4 (reconstruction de confiance), état et instantané du catalogue.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CatalogSnapshotSchema, TASK_RESULT_SCHEMAS } from "@terraloom/contracts";
import type { AssetRecipe, BiomeRule, CatalogSnapshot, JsonRecord, MaterialDef, StyleKit } from "@terraloom/contracts";
import { MOCK_BIOMES, MOCK_CATALOG, MOCK_GENERATORS, MOCK_LIGHTING_PRESETS, MOCK_MATERIALS, MOCK_STYLE_KITS } from "@terraloom/contracts/mocks";
import { BuildFailedError, RecipeInvalidError, RuntimeCrashError, RuntimeSpawnError, RuntimeTimeoutError, findPython } from "@terraloom/blender-sdk";
import type { PythonLocation } from "@terraloom/blender-sdk";
import { createBlenderToolkit } from "../src/executors";
import { createSecretGuard } from "../src/secrets";
import { geometryDifferences, rebuildAsset, rebuildRequest, recipeSha256 } from "../src/publisher/build";
import type { RebuildRequest, TrustedBuilder } from "../src/publisher/build";
import { childEnv } from "../src/publisher/config";
import { PublisherError, versionKey } from "../src/publisher/core";
import type { IndexRow, SubmissionRecord } from "../src/publisher/db";
import { assembleSnapshot, shrinkIssues } from "../src/publisher/snapshot";
import type { SnapshotInput } from "../src/publisher/snapshot";
import { PublicationSchema, emptyState, isDue, loadState, publishedFrom, recordAttempt, retryDelayMs, stateFile } from "../src/publisher/state";
import type { PublishedAsset } from "../src/publisher/state";
import { materialSourceSha256 } from "../src/publisher/textures";
import { storeFile } from "../src/publisher/store";
import { BLENDER, GUARD, NEVER, SDK, assetResult, fakeBuilder, fakeManifest, fakeReport, hashOf, memoryStore, recipe, sha256, uuid } from "./publisher-helpers";
import type { FakeBuild } from "./publisher-helpers";
import { FAKE_AI_KEY } from "./helpers";

const NOW = "2026-11-25T12:00:00.000Z";
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const rowOf = (extra: Partial<IndexRow> = {}): IndexRow => ({
  id: uuid(900),
  kind: "asset",
  slug: "prop.crate_a",
  version: 1,
  status: "published",
  title: "Caisse",
  category: "prop",
  tags: ["crate"],
  biomes: [],
  content_hash: hashOf(recipe(1)),
  source_submission_id: uuid(800),
  author_id: uuid(1),
  created_at: NOW,
  published_at: NOW,
  ...extra,
});

const submissionOf = (result: unknown, extra: Partial<SubmissionRecord> = {}): SubmissionRecord => ({
  id: uuid(800),
  task_id: uuid(700),
  contributor_id: uuid(1),
  status: "accepted",
  result: copy(result) as JsonRecord,
  decided_at: NOW,
  ...extra,
});

/** Demande conforme : fiche et soumission telles que le CLI les produit. */
function request(options: { row?: Partial<IndexRow>; r?: AssetRecipe; declared?: FakeBuild } = {}): RebuildRequest {
  const r = options.r ?? recipe(1);
  const result = assetResult("prop.crate_a", r, {}, options.declared);
  const row = rowOf({ content_hash: result.report.metricsHash, ...options.row });
  const out = rebuildRequest(row, copy(result.item) as unknown as JsonRecord, submissionOf(result), "mira", GUARD);
  if (!out.ok) throw new Error(out.reason);
  return out.request;
}

// =====================================================================================
// Demande
// =====================================================================================

describe("demande de reconstruction", () => {
  const result = assetResult("prop.crate_a", recipe(1));
  const data = () => copy(result.item) as unknown as JsonRecord;
  const ask = (row: Partial<IndexRow> = {}, d: JsonRecord | undefined = data(), s: SubmissionRecord | null = submissionOf(result), guard = GUARD) => rebuildRequest(rowOf(row), d, s, "mira", guard);
  const refusal = (r: ReturnType<typeof rebuildRequest>) => (r.ok ? null : `${r.kind} : ${r.reason}`);

  it("ne reprend de la fiche que ses champs descriptifs ; l'auteur vient du profil", () => {
    const forged = { ...data(), author: "usurpateur", bounds: { min: [0, 0, 0], max: [99, 99, 99] }, placement: { ...result.item.placement, maxSlopeDeg: 90 }, proxy: [], sockets: [{ faux: true }], castShadows: false };
    const r = ask({ version: 4 }, forged);
    if (!r.ok) throw new Error(r.reason);
    expect(r.request.descriptor).toEqual({
      id: "prop.crate_a",
      version: 4,
      title: "Caisse prop.crate_a",
      description: "",
      category: "prop",
      tags: ["crate"],
      biomes: [],
      styleIds: [],
      license: "CC0-1.0",
      author: "mira",
      materials: { "wood.planks": { defaultMaterialId: "wood.planks.aged", tintable: false } },
    });
    expect(r.request.expectedHash).toBe(hashOf(recipe(1)));
    const orphan = ask({ author_id: null });
    expect(orphan.ok && orphan.request.descriptor.author).toBeNull();
    const gone = rebuildRequest(rowOf(), data(), submissionOf(result), null, GUARD);
    expect(gone.ok && gone.request.descriptor.author).toBeNull();
  });

  it("rejette ce qui est prouvé, garde ce qui ne l'est pas", () => {
    expect(refusal(ask({ slug: "x" }))).toMatch(/rejected : identifiant hors contrat/);
    expect(refusal(rebuildRequest(rowOf(), undefined, submissionOf(result), "mira", GUARD))).toMatch(/held : données/);
    expect(refusal(ask({}, { ...data(), id: "autre.asset" }))).toMatch(/rejected : .*autre\.asset/);
    expect(refusal(ask({}, data(), submissionOf(result, { status: "in_review" })))).toMatch(/held : soumission/);
    expect(refusal(ask({}, { ...data(), recipe: recipe(2) }))).toMatch(/rejected : la recette de la fiche n'est pas celle/);
    expect(refusal(ask({}, data(), submissionOf({ ...result, recipe: { ...recipe(1), seed: -1 } })))).toMatch(/rejected : recette non conforme/);
    expect(refusal(ask({}, { ...data(), recipe: { ...recipe(1), cache: 1 } }, submissionOf({ ...result, recipe: { ...recipe(1), cache: 1 } })))).toMatch(/rejected : .*champs inconnus/);
    expect(refusal(ask({}, { ...data(), category: "vaisseau" }))).toMatch(/rejected : fiche non conforme.*category/);
    expect(refusal(ask({}, { ...data(), license: "propriétaire" }))).toMatch(/rejected : fiche non conforme.*license/);
    expect(refusal(ask({ content_hash: "f".repeat(64) }))).toMatch(/rejected : l'empreinte du catalogue/);
    expect(refusal(ask({}, { ...data(), recipe: null }, null))).toMatch(/rejected : recette non conforme/);
    const { recipe: _r, ...without } = data();
    expect(refusal(ask({}, without, null))).toMatch(/held : recette introuvable/);
    // Fiche sans recette mais soumission complète : la soumission suffit.
    expect(refusal(ask({}, without))).toBeNull();
  });

  it("bloque une fiche qui contient un secret", () => {
    expect(refusal(ask({}, { ...data(), description: `ma clé ${FAKE_AI_KEY}` }))).toMatch(/held : .*secret/);
    const guard = createSecretGuard({ TERRALOOM_HF_TOKEN: "jeton-du-publisher-0123" }, ["TERRALOOM_HF_TOKEN"]);
    expect(refusal(ask({}, { ...data(), title: "jeton-du-publisher-0123" }, submissionOf(result), guard))).toMatch(/held : .*TERRALOOM_HF_TOKEN/);
  });

  it("une entrée de mainteneur (sans soumission) se reconstruit depuis sa fiche", () => {
    const r = ask({ content_hash: null, source_submission_id: null, author_id: null }, data(), null);
    expect(r.ok && r.request).toMatchObject({ expectedHash: null, submissionId: null, recipeSha256: recipeSha256(recipe(1)) });
  });

  it("l'ordre des clés (jsonb) ne change rien à la recette", () => {
    const shuffled = { params: { ops: [] }, seed: 1, generatorVersion: 1, generatorId: "core.shape_program", recipeVersion: 1 };
    expect(recipeSha256(shuffled as unknown as AssetRecipe)).toBe(recipeSha256(recipe(1)));
    expect(refusal(ask({}, { ...data(), recipe: shuffled }))).toBeNull();
  });
});

// =====================================================================================
// Reconstruction
// =====================================================================================

describe("reconstruction de confiance", () => {
  const run = (builder: TrustedBuilder, q: RebuildRequest = request()) => rebuildAsset(builder, q, NOW, NEVER);

  it("publie une reconstruction identique, marqueur compris", async () => {
    const b = fakeBuilder();
    const out = await run(b, request({ row: { version: 3 } }));
    if (out.kind !== "published") throw new Error(out.reason);
    expect(b.builds).toHaveLength(1);
    expect(b.disposed).toBe(1);
    expect(b.builds[0]?.descriptor.version).toBe(3);
    const p = PublicationSchema.parse(out.publication);
    expect(p).toMatchObject({ id: "prop.crate_a", version: 3, metricsHash: hashOf(recipe(1)), drift: null, sdkVersion: SDK, blenderVersion: BLENDER, builtAt: NOW, submissionId: uuid(800) });
    expect(p.manifest.author).toBe("mira");
    expect(out.files.map((f) => f.path)).toEqual(["collision.glb", "lod0.glb", "lod1.glb", "thumb_front.png", "thumb_top.png", "publication.json"].map((n) => `assets/prop.crate_a/v3/${n}`));
    for (const f of p.files) expect(sha256(out.files.find((x) => x.path === f.path)?.data as Uint8Array)).toBe(f.sha256);
    for (const l of p.manifest.lods) expect(p.files.some((f) => f.path === l.uri && f.sha256 === l.sha256)).toBe(true);
  });

  it("rejette une empreinte falsifiée, après confirmation", async () => {
    const b = fakeBuilder(() => ({ hash: "e".repeat(64) }));
    const out = await run(b);
    expect(out).toMatchObject({ kind: "rejected", reason: expect.stringMatching(/empreinte différente/) as unknown });
    expect(b.builds.map((x) => x.thumbnails)).toEqual([true, false]);
    expect(b.disposed).toBe(2);
  });

  it("ne rejette pas sur une machine instable", async () => {
    const b = fakeBuilder((_r, n) => ({ hash: String(n).repeat(64) }));
    expect(await run(b)).toMatchObject({ kind: "held", reason: expect.stringMatching(/machine instable/) as unknown });
  });

  it("accepte une géométrie équivalente si le SDK ou le correctif de Blender a changé", async () => {
    const sdk = await run(fakeBuilder(() => ({ hash: "e".repeat(64) }), "0.4.0"));
    expect(sdk.kind === "published" && sdk.publication.drift).toMatch(/géométrie équivalente \(SDK 0\.3\.0 → 0\.4\.0/);
    const patch = await run(fakeBuilder(() => ({ hash: "e".repeat(64), blender: "4.5.18", height: 1.005, triangles: 103 })));
    expect(patch.kind === "published" && patch.publication.drift).toMatch(/Blender 4\.5\.17 → 4\.5\.18/);
    // Au-delà des tolérances : rien n'est prouvé, rien n'est publié.
    expect(await run(fakeBuilder(() => ({ hash: "e".repeat(64), height: 1.2 }), "0.4.0"))).toMatchObject({ kind: "held", reason: expect.stringMatching(/bornes max\[1\] : 1 → 1\.2 m/) as unknown });
    expect(await run(fakeBuilder(() => ({ hash: "e".repeat(64), triangles: 150 }), "0.4.0"))).toMatchObject({ kind: "held", reason: expect.stringMatching(/triangles : 100 → 150/) as unknown });
  });

  it("refus de la porte G1 : rejet seulement à SDK et Blender identiques, et confirmé", async () => {
    expect(await run(fakeBuilder(() => ({ passed: false })))).toMatchObject({ kind: "rejected", reason: expect.stringMatching(/porte G1.*tri\.budget/) as unknown });
    expect(await run(fakeBuilder(() => ({ passed: false }), "0.4.0"))).toMatchObject({ kind: "held" });
    expect(await run(fakeBuilder((_r, n) => ({ passed: n > 1 })))).toMatchObject({ kind: "held", reason: expect.stringMatching(/non confirmé/) as unknown });
  });

  it("recette inconstructible : rejet confirmé ; générateur inconnu, délai, plantage : en attente", async () => {
    const issue = (code: string) => [{ path: "params", code, message: "champ hors bornes", severity: "error" as const }];
    const invalid = new RecipeInvalidError("refus", issue("field.range"));
    expect(await run(fakeBuilder(() => invalid))).toMatchObject({ kind: "rejected", reason: expect.stringMatching(/ne se reconstruit pas : champ hors bornes/) as unknown });
    expect(await run(fakeBuilder(() => invalid, "0.4.0"))).toMatchObject({ kind: "held" });
    expect(await run(fakeBuilder((_r, n) => (n === 1 ? new BuildFailedError("x", issue("x.y")) : {})))).toMatchObject({ kind: "held", reason: expect.stringMatching(/non confirmé/) as unknown });
    expect(await run(fakeBuilder(() => new RecipeInvalidError("refus", issue("recipe.generator_unknown"))))).toMatchObject({ kind: "held", reason: expect.stringMatching(/générateur inconnu/) as unknown });
    expect(await run(fakeBuilder(() => new RuntimeTimeoutError(300_000, "")))).toMatchObject({ kind: "held", reason: expect.stringMatching(/runtime\.timeout/) as unknown });
    expect(await run(fakeBuilder(() => new RuntimeCrashError("boum", 139, "SIGSEGV", "")))).toMatchObject({ kind: "held" });
  });

  it("une panne de Blender lui-même arrête la série", async () => {
    await expect(run(fakeBuilder(() => new RuntimeSpawnError("introuvable", null)))).rejects.toMatchObject({ code: "blender" });
    await expect(run(fakeBuilder(() => ({ blender: "5.2.0" })))).rejects.toThrow(/5\.2\.0 au lieu de la version épinglée/);
    await expect(run(fakeBuilder(() => ({ blender: null })))).rejects.toThrow(/\(aucun\)/);
    const b = fakeBuilder(() => ({ blender: "5.2.0" }));
    await run(b).catch(() => undefined);
    expect(b.disposed).toBe(1);
  });

  it("des fichiers incohérents avec le manifeste ne sont jamais publiés", async () => {
    expect(await run(fakeBuilder(() => ({ corrupt: "lod1.glb" })))).toMatchObject({ kind: "held", reason: expect.stringMatching(/LOD 1 : empreinte différente/) as unknown });
    expect(await run(fakeBuilder(() => ({ omit: "lod0.glb" })))).toMatchObject({ kind: "held", reason: expect.stringMatching(/LOD 0 : .*absent/) as unknown });
    expect(await run(fakeBuilder(() => ({ omit: "collision.glb" })))).toMatchObject({ kind: "held", reason: expect.stringMatching(/collision absente/) as unknown });
  });

  it("géométries comparées champ par champ", () => {
    const q = request();
    const same = fakeManifest(recipe(1), q.descriptor);
    expect(geometryDifferences(q.declared, fakeReport(recipe(1)), same.manifest)).toEqual([]);
    expect(geometryDifferences({ report: null, manifest: null }, fakeReport(recipe(1)), same.manifest)).toEqual(["rapport d'origine indisponible"]);
    const other = { ...same.manifest, sockets: [{ id: "s1", type: "light.point", role: "neutral" as const, position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number], payload: null }], materialSlots: [] };
    expect(geometryDifferences(q.declared, fakeReport(recipe(1)), other)).toEqual(["sockets différents", "classes PBR différentes"]);
  });
});

// =====================================================================================
// État
// =====================================================================================

describe("état du Publisher", () => {
  it("se relit à l'identique ; illisible, il repart de zéro en le disant", async () => {
    const store = memoryStore();
    expect(await loadState(store, NOW, NEVER)).toEqual({ state: emptyState(NOW), reset: null });
    const state = emptyState(NOW);
    const { manifest } = fakeManifest(recipe(1), { id: "prop.crate_a", title: "Caisse", category: "prop" });
    state.assets["prop.crate_a@1"] = publishedFrom({ metricsHash: hashOf(recipe(1)), recipeSha256: recipeSha256(recipe(1)), manifest });
    recordAttempt(state, "asset:x@1", Date.parse(NOW), "r".repeat(900), SDK);
    await store.write([stateFile(state)], "m", NEVER);
    expect((await loadState(store, NOW, NEVER)).state).toEqual(state);
    expect(state.attempts["asset:x@1"]?.reason).toHaveLength(500);
    for (const bad of [new Uint8Array([1, 2, 3]), stateFile({ ...state, formatVersion: 2 as 1 }).data]) {
      await store.write([storeFile("publisher/state.json.gz", bad, "revalidate")], "m", NEVER);
      const r = await loadState(store, NOW, NEVER);
      expect(r.reset).toMatch(/reconstitué depuis les marqueurs/);
      expect(r.state).toEqual(emptyState(NOW));
    }
  });

  it("espace les essais jusqu'à une semaine ; un nouveau SDK les relance", () => {
    const state = emptyState(NOW);
    const t0 = Date.parse(NOW);
    const hours = (n: number) => n * 3_600_000;
    expect([1, 2, 3, 5, 6, 40].map((n) => retryDelayMs(n) / hours(1))).toEqual([6, 12, 24, 96, 168, 168]);
    expect(isDue(undefined, t0, SDK)).toBe(true);
    const first = recordAttempt(state, "k", t0, "panne", SDK);
    expect(isDue(first, t0 + hours(5), SDK)).toBe(false);
    // Un passage planifié toutes les 6 h, quelques minutes en avance, ne rate pas l'échéance.
    expect(isDue(first, t0 + hours(6) - 10 * 60_000, SDK)).toBe(true);
    expect(isDue(first, t0 + 1, "0.4.0")).toBe(true);
    expect(recordAttempt(state, "k", t0 + hours(6), "panne", SDK).attempts).toBe(2);
    expect(recordAttempt(state, "k", t0 + hours(12), "panne", "0.4.0").attempts).toBe(1);
  });
});

// =====================================================================================
// Instantané
// =====================================================================================

/** Catalogue de travail : lignes, données et assets publiés tirés des mocks des contrats. */
function world(): { rows: IndexRow[]; data: Map<string, JsonRecord>; assets: Record<string, PublishedAsset> } {
  const rows: IndexRow[] = [];
  const data = new Map<string, JsonRecord>();
  const assets: Record<string, PublishedAsset> = {};
  let n = 1000;
  const add = (kind: IndexRow["kind"], item: { id: string; title: string }, extra: Partial<IndexRow> = {}) => {
    const row = rowOf({ id: uuid(n++), kind, slug: item.id, title: item.title, category: null, tags: [], biomes: [], content_hash: null, source_submission_id: null, author_id: null, ...extra });
    rows.push(row);
    data.set(row.id, copy(item) as unknown as JsonRecord);
    return row;
  };
  for (const a of MOCK_CATALOG.assets) {
    const row = add("asset", a, { category: a.category, tags: [...a.tags], biomes: [...a.biomes] });
    data.delete(row.id);
    assets[versionKey(a.id, 1)] = { metricsHash: sha256(a.id), recipeSha256: sha256(a.id), manifest: copy(a), dbSynced: true };
  }
  for (const m of MOCK_MATERIALS) add("material", m);
  for (const b of MOCK_BIOMES) add("biome_rule", b);
  for (const k of MOCK_STYLE_KITS) add("style_kit", k);
  for (const l of MOCK_LIGHTING_PRESETS) add("lighting_preset", l);
  for (const g of MOCK_GENERATORS) add("generator", g);
  return { rows, data, assets };
}

describe("instantané du catalogue", () => {
  const base = world();
  const assemble = (change: Partial<SnapshotInput> = {}) =>
    assembleSnapshot({ rows: base.rows, data: base.data, assets: base.assets, materials: {}, generators: MOCK_GENERATORS, previous: null, baseUrl: "https://cdn.example.test", now: NOW, guard: GUARD, ...change });
  const patched = (slug: string, change: (d: JsonRecord) => JsonRecord) => {
    const row = base.rows.find((r) => r.slug === slug) as IndexRow;
    return new Map(base.data).set(row.id, change(copy(base.data.get(row.id) as JsonRecord)));
  };

  it("publie tout le catalogue simulé, au contrat, trié, sans perte", () => {
    const r = assemble();
    expect(r.withheld).toEqual([]);
    expect(r.pruned).toEqual([]);
    expect(CatalogSnapshotSchema.parse(r.snapshot)).toEqual(r.snapshot);
    const ids = (xs: readonly { id: string }[]) => xs.map((x) => x.id);
    for (const c of ["assets", "materials", "biomes", "styleKits", "lightingPresets", "generators"] as const) {
      expect(ids(r.snapshot[c])).toEqual(ids(MOCK_CATALOG[c]).sort());
    }
    const oak = r.snapshot.assets.find((a) => a.id === "veg.tree.oak_a");
    expect(oak).toEqual(MOCK_CATALOG.assets.find((a) => a.id === "veg.tree.oak_a"));
    expect(r.includedRowIds.size).toBe(base.rows.length);
    expect(r.snapshot.version).toMatch(/^c[0-9a-f]{20}$/);
  });

  it("la version est l'empreinte du contenu : ni l'ordre des lignes ni la date ne la changent", () => {
    const a = assemble();
    const b = assemble({ rows: [...base.rows].reverse(), now: "2027-01-01T00:00:00.000Z", previous: a.snapshot });
    expect(b.snapshot).toEqual(a.snapshot);
    expect(assemble({ baseUrl: "https://autre.example.test" }).snapshot.version).not.toBe(a.snapshot.version);
    const edited = assemble({ rows: base.rows.map((r) => (r.slug === "veg.tree.oak_a" ? { ...r, title: "Chêne corrigé" } : r)), previous: a.snapshot, now: "2027-01-01T00:00:00.000Z" });
    expect(edited.snapshot.version).not.toBe(a.snapshot.version);
    expect(edited.snapshot.generatedAt).toBe("2027-01-01T00:00:00.000Z");
    expect(edited.snapshot.assets.find((x) => x.id === "veg.tree.oak_a")?.title).toBe("Chêne corrigé");
  });

  it("un asset non reconstruit n'est pas publié ; la version précédente reste", () => {
    const row = base.rows.find((r) => r.slug === "veg.tree.oak_a") as IndexRow;
    const v2 = { ...row, id: uuid(5000), version: 2, status: "candidate" as const };
    const r = assemble({ rows: [...base.rows, v2] });
    expect(r.snapshot.assets.find((a) => a.id === "veg.tree.oak_a")?.version).toBe(1);
    expect(r.withheld).toEqual([{ key: "asset:veg.tree.oak_a@2", reason: "en attente de reconstruction de confiance" }]);
    expect(r.includedRowIds.has(v2.id)).toBe(false);
    expect(r.includedRowIds.has(row.id)).toBe(true);
    const manifest = { ...copy(MOCK_CATALOG.assets.find((a) => a.id === "veg.tree.oak_a") as (typeof MOCK_CATALOG.assets)[number]), version: 2 };
    const r2 = assemble({ rows: [...base.rows, v2], assets: { ...base.assets, "veg.tree.oak_a@2": { metricsHash: sha256("2"), recipeSha256: sha256("2"), manifest, dbSynced: false } } });
    expect(r2.snapshot.assets.filter((a) => a.id === "veg.tree.oak_a").map((a) => a.version)).toEqual([2]);
    expect(r2.includedRowIds.has(row.id)).toBe(false);
  });

  it("retire d'un asset un matériau par défaut non publié ou d'une autre classe", () => {
    const without = assemble({ rows: base.rows.filter((r) => r.slug !== "bark.oak.rough") });
    const slots = (s: CatalogSnapshot) => s.assets.find((a) => a.id === "veg.tree.oak_a")?.materialSlots.map((x) => x.defaultMaterialId);
    expect(slots(assemble().snapshot)).toEqual(["bark.oak.rough", "foliage.broadleaf.green"]);
    expect(slots(without.snapshot)).toEqual([null, "foliage.broadleaf.green"]);
    const wrong = assemble({ data: patched("bark.oak.rough", (d) => ({ ...d, pbrClass: "ground.grass" })) });
    expect(slots(wrong.snapshot)?.[0]).toBeNull();
  });

  it("remplace les cartes d'un matériau par leurs copies, seulement si elles correspondent à la fiche", () => {
    const def = MOCK_MATERIALS.find((m) => m.id === "ground.grass.meadow") as MaterialDef;
    const maps = { ...def.maps, baseColor: "materials/ground.grass.meadow/v1/baseColor.aa.jpg" };
    const mirror = { sourceSha256: materialSourceSha256(def), maps, resolutionPx: 4096, complete: true };
    const find = (s: CatalogSnapshot) => s.materials.find((m) => m.id === def.id);
    expect(find(assemble({ materials: { "ground.grass.meadow@1": mirror } }).snapshot)).toMatchObject({ maps, resolutionPx: 4096 });
    expect(find(assemble({ materials: { "ground.grass.meadow@1": { ...mirror, sourceSha256: "0".repeat(64) } } }).snapshot)).toEqual(def);
  });

  it("applique aux règles les contrôles des auteurs et des relecteurs", () => {
    const reasons = (data: Map<string, JsonRecord>) => assemble({ data }).withheld.map((w) => `${w.key} ${w.reason}`);
    expect(reasons(patched("metal.iron.wrought", (d) => ({ ...d, fallback: { ...(d.fallback as object), metallic: 0 } })))[0]).toMatch(/^material:metal\.iron\.wrought@1 .*métal/);
    expect(reasons(patched("golden_hour", (d) => ({ ...d, fogDensity: 3 })))[0]).toMatch(/^lighting_preset:golden_hour@1 .*extinction/);
    expect(reasons(patched("medieval_timber", (d) => ({ ...d, floorHeightM: 40 })))[0]).toMatch(/^style_kit:medieval_timber@1 .*hauteur d'étage/);
    expect(reasons(patched("temperate_forest", (d) => ({ ...d, climate: { temperatureC: [500, 600], moisture: [0, 1], altitudeM: [0, 1] } })))[0]).toMatch(/^biome_rule:temperate_forest@1 .*températures/);
    expect(reasons(patched("golden_hour", (d) => ({ ...d, timeOfDay: 99 })))[0]).toMatch(/hors contrat \(timeOfDay/);
    expect(reasons(patched("golden_hour", (d) => ({ ...d, id: "autre" })))[0]).toMatch(/porte l'identifiant « autre »/);
    expect(assemble({ data: new Map([...base.data].filter(([id]) => id !== base.rows.find((r) => r.slug === "golden_hour")?.id)) }).withheld[0]?.reason).toBe("données illisibles");
    expect(reasons(patched("golden_hour", (d) => ({ ...d, description: `clé ${FAKE_AI_KEY}` })))[0]).toMatch(/ressemble à un secret/);
  });

  it("retire les références non publiées ; une règle qui n'est plus utilisable est écartée", () => {
    const forest = MOCK_BIOMES.find((b) => b.id === "temperate_forest") as BiomeRule;
    const lost = forest.terrainLayers.find((l) => l.role !== "base")?.materialId as string;
    const r = assemble({ rows: base.rows.filter((x) => x.slug !== lost) });
    const b = r.snapshot.biomes.find((x) => x.id === "temperate_forest");
    expect(b?.terrainLayers.map((l) => l.materialId)).toEqual(forest.terrainLayers.map((l) => l.materialId).filter((id) => id !== lost));
    expect(r.pruned.some((p) => p.key === "biome_rule:temperate_forest@1" && p.reason.includes(lost))).toBe(true);
    const noBase = assemble({ rows: base.rows.filter((x) => !forest.terrainLayers.some((l) => l.role === "base" && l.materialId === x.slug)) });
    expect(noBase.withheld.some((w) => w.key === "biome_rule:temperate_forest@1" && /« base »/.test(w.reason))).toBe(true);
    const noMaterial = assemble({ rows: base.rows.filter((x) => x.kind !== "material") });
    expect(noMaterial.withheld.filter((w) => w.key.startsWith("biome_rule:")).every((w) => /aucun de ses matériaux/.test(w.reason))).toBe(true);

    const data = patched("temperate_forest", (d) => ({
      ...d,
      scatterLayers: [
        { ...(forest.scatterLayers[0] as object), id: "seuls", assetTags: [], assetIds: ["veg.tree.absent"] },
        { ...(forest.scatterLayers[0] as object), id: "mixte", assetTags: ["tree"], assetIds: ["veg.tree.absent", "veg.tree.oak_a"] },
      ],
    }));
    const scatter = assemble({ data }).snapshot.biomes.find((x) => x.id === "temperate_forest")?.scatterLayers;
    expect(scatter?.map((l) => [l.id, l.assetIds])).toEqual([["mixte", ["veg.tree.oak_a"]]]);

    const kit = MOCK_STYLE_KITS[0] as StyleKit;
    const half = assemble({ rows: base.rows.filter((x) => x.slug !== kit.prefabs[0]) });
    expect(half.snapshot.styleKits[0]?.prefabs).toEqual(kit.prefabs.slice(1));
    const none = assemble({ rows: base.rows.filter((x) => !kit.prefabs.includes(x.slug) && !Object.values(kit.modules).flat().includes(x.slug)) });
    expect(none.snapshot.styleKits).toEqual([]);
    expect(none.withheld.some((w) => w.key.startsWith("style_kit:") && /ne peut rien bâtir.*non publiés/.test(w.reason))).toBe(true);
  });

  it("la version valable la plus récente l'emporte, les autres servent de repli", () => {
    const row = base.rows.find((r) => r.slug === "golden_hour") as IndexRow;
    const v2 = { ...row, id: uuid(5001), version: 2 };
    const v3 = { ...row, id: uuid(5002), version: 3 };
    const d = base.data.get(row.id) as JsonRecord;
    const data = new Map(base.data).set(v2.id, { ...d, title: "Deux" }).set(v3.id, { ...d, turbidity: 999 });
    const r = assemble({ rows: [v3, row, v2, ...base.rows.filter((x) => x !== row)], data });
    expect(r.snapshot.lightingPresets.find((p) => p.id === "golden_hour")?.title).toBe("Deux");
    expect(r.withheld).toEqual([{ key: "lighting_preset:golden_hour@3", reason: expect.stringMatching(/hors contrat/) as unknown }]);
  });

  it("un générateur n'est publié que s'il existe dans le SDK, avec la fiche du SDK", () => {
    const only = MOCK_GENERATORS.filter((g) => g.id === "core.shape_program").map((g) => ({ ...g, title: "Fiche du SDK" }));
    const r = assemble({ generators: only });
    expect(r.snapshot.generators.map((g) => g.title)).toEqual(["Fiche du SDK"]);
    expect(r.withheld[0]?.reason).toMatch(/absent du SDK/);
    // Blender en panne : la liste précédente est gardée.
    const kept = assemble({ generators: null, previous: r.snapshot });
    expect(kept.snapshot.generators).toEqual(r.snapshot.generators);
    expect(assemble({ generators: null }).snapshot.generators).toEqual([]);
  });

  it("détecte un effondrement du catalogue", () => {
    const full = assemble().snapshot;
    expect(shrinkIssues(null, full)).toEqual([]);
    expect(shrinkIssues(full, { ...full, assets: full.assets.slice(0, 7), lightingPresets: [] })).toEqual([]);
    expect(shrinkIssues(full, { ...full, assets: full.assets.slice(0, 6), materials: [] })).toEqual([`assets : ${full.assets.length} → 6`, `materials : ${full.materials.length} → 0`]);
  });

  it("un catalogue vide donne un instantané vide et valide", () => {
    const r = assemble({ rows: [], data: new Map(), assets: {} });
    expect(r.snapshot).toMatchObject({ assets: [], materials: [], biomes: [], styleKits: [], lightingPresets: [], generators: [] });
  });

  it("signale un instantané hors contrat au lieu de le publier", () => {
    const broken = copy(base.assets);
    (broken["veg.tree.oak_a@1"] as PublishedAsset).manifest.proxy = [];
    expect(() => assemble({ assets: broken })).toThrow(PublisherError);
  });
});

// =====================================================================================
// Moteur réel (Python pur)
// =====================================================================================

const python: PythonLocation | null = (() => {
  try {
    return findPython();
  } catch {
    return null;
  }
})();
const tmp = mkdtempSync(join(tmpdir(), "tl-c18-build-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe.skipIf(!python)("moteur réel (Python pur)", () => {
  /** Le vrai runtime du blender-sdk, avec l'environnement épuré du Publisher, présenté comme le Blender épinglé. */
  const real = (): TrustedBuilder => {
    const toolkit = createBlenderToolkit({ engine: { kind: "python", python: python as PythonLocation }, tempRoot: tmp, env: childEnv(process.env) });
    return {
      describe: (signal) => toolkit.describe(signal),
      async build(q) {
        const built = await toolkit.build(q);
        const report = built.run.report && { ...built.run.report, blenderVersion: BLENDER };
        return { ...built, run: { ...built.run, blenderVersion: BLENDER, report } };
      },
    };
  };
  const crate = (h: number): AssetRecipe => recipe(3, { ops: [{ op: "box", id: "body", size: [0.9, h, 0.9], at: [0, h / 2, 0], material: "wood.planks" }] });

  it("reconstruit une vraie recette, publie des GLB lisibles, démasque une falsification", async () => {
    const builder = real();
    const signal = NEVER;
    // Ce que soumet un contributeur honnête.
    const honest = await builder.build({ recipe: crate(0.8), descriptor: { id: "prop.crate_a", title: "Caisse", category: "prop", tags: ["crate"], license: "CC0-1.0", author: "autre" }, thumbnails: false, signal });
    const result = TASK_RESULT_SCHEMAS["asset.create"].parse({ item: honest.run.manifest, recipe: crate(0.8), report: honest.run.report });
    honest.dispose();
    const row = rowOf({ version: 2, content_hash: result.report.metricsHash });
    const ask = (r: typeof result, hash = r.report.metricsHash) => {
      const q = rebuildRequest({ ...row, content_hash: hash }, copy(r.item) as unknown as JsonRecord, submissionOf(r), "mira", GUARD);
      if (!q.ok) throw new Error(q.reason);
      return q.request;
    };
    const out = await rebuildAsset(builder, ask(result), NOW, signal);
    if (out.kind !== "published") throw new Error(out.reason);
    expect(out.publication).toMatchObject({ version: 2, drift: null, metricsHash: result.report.metricsHash });
    expect(out.publication.manifest).toMatchObject({ id: "prop.crate_a", version: 2, author: "mira", bounds: { min: [-0.45, 0, -0.45], max: [0.45, 0.8, 0.45] } });
    const names = out.files.map((f) => f.path.replace("assets/prop.crate_a/v2/", ""));
    // chaîne de LOD stricte : une caisse simple peut s'arrêter au LOD0, chaque niveau du manifeste est publié
    const levels = out.publication.manifest.lods.map((l) => `lod${l.level}.glb`);
    expect(levels[0]).toBe("lod0.glb");
    expect(names).toEqual(expect.arrayContaining([...levels, "publication.json"]));
    expect(names.filter((n) => n.startsWith("thumb_"))).toHaveLength(4);
    expect(names.at(-1)).toBe("publication.json");

    // La recette relue est celle d'une caisse de 0,8 m ; l'auteur prétend à l'empreinte d'une autre.
    const lie = { ...result, report: { ...result.report, metricsHash: "a".repeat(64) } };
    expect(await rebuildAsset(builder, ask(lie), NOW, signal)).toMatchObject({ kind: "rejected", reason: expect.stringMatching(/empreinte différente/) as unknown });
    // Recette impossible à construire.
    const empty = { ...result, recipe: recipe(3, { ops: [] }), item: { ...result.item, recipe: recipe(3, { ops: [] }) } };
    expect(await rebuildAsset(builder, ask(empty), NOW, signal)).toMatchObject({ kind: "rejected", reason: expect.stringMatching(/ne se reconstruit pas/) as unknown });
    // Générateur que ce SDK ne connaît pas.
    const palm = { ...crate(0.8), generatorId: "veg.palm" };
    const unknown = { ...result, recipe: palm, item: { ...result.item, recipe: palm } };
    expect(await rebuildAsset(builder, ask(unknown), NOW, signal)).toMatchObject({ kind: "held", reason: expect.stringMatching(/générateur inconnu/) as unknown });
    expect(readdirSync(tmp)).toEqual([]);
  }, 120_000);
});
