/**
 * C17 — exécuteurs qui construisent : `asset.create`, `asset.verify.replay`, `generator.author`.
 *  1. contre un FAUX Blender scénarisé : réparation, brief, dépôt et retrait des artefacts, version
 *     épinglée, verdicts du rejeu, essais de générateurs ;
 *  2. gabarits de générateurs : expressions, contrôles, module Python produit et vérifié ;
 *  3. moteur RÉEL du blender-sdk en Python pur (si Python ≥ 3.10) : un asset construit de bout en
 *     bout puis rejoué, et le module Python produit donne la même géométrie que l'instanciation
 *     TypeScript.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MOCK_TASKS, mockUuid } from "@terraloom/contracts/mocks";
import { GeneratorSpecSchema, TASK_PAYLOAD_SCHEMAS, TASK_RESULT_SCHEMAS } from "@terraloom/contracts";
import type { AssetBrief, AssetManifest, AssetRecipe, TaskRow } from "@terraloom/contracts";
import { BuildFailedError, PYTHON_ROOT, RuntimeCrashError, RuntimeSpawnError, findPython } from "@terraloom/blender-sdk";
import type { PythonLocation } from "@terraloom/blender-sdk";
import {
  BLENDER_TYPES,
  ExpressionError,
  NO_METRICS_HASH,
  RepairExhausted,
  TaskDeclined,
  assetIdFor,
  createBlenderToolkit,
  createExecutorRegistry,
  evaluateExpression,
  generatorSpecOf,
  instantiate,
  isPinnedBlender,
  moduleNameOf,
  renderSource,
  templateIssues,
  templateOf,
  trialSets,
  uploadArtifacts,
  verifySource,
} from "../src/executors";
import type { BlenderToolkit, GeneratorTemplate, TemplateDraft } from "../src/executors";
import { runTaskLoop } from "../src/loop";
import { BackendError, createTaskApi } from "../src/supabase";
import { createFakeSupabase, createVirtualClock } from "./fake-supabase";
import {
  CATALOG_ROWS,
  CLI,
  DESCRIPTION,
  ME,
  MOCK_CATALOG,
  PNG,
  catalogRow,
  execute,
  fakeAi,
  fakeBlender,
  fakeContent,
  fakeStorage,
  recipeInvalid,
  released,
  sha256,
  shapeRecipe,
  submissionOf,
  submitted,
  taskOf,
  testServices,
} from "./executor-helpers";
import type { BuildScript, Reply } from "./executor-helpers";

const payloadOf = (title: string) => MOCK_TASKS.find((t) => t.title === title)?.payload as Record<string, unknown>;
const BENCH = payloadOf("Banc de village en bois");
const BEECH = payloadOf("Hêtre commun adulte");
const briefOf = (p: Record<string, unknown>) => TASK_PAYLOAD_SCHEMAS["asset.create"].parse(p).brief;

/** Un banc que le faux Blender accepte. */
const goodBench = { size: [1.8, 0.9, 0.6] as [number, number, number], triangles: 200, classes: ["wood.planks"], sockets: ["spawn.npc", "spawn.npc"] };
const reply = (over: Record<string, unknown> = {}) => ({ generatorId: "core.shape_program", seed: 11, params: { ops: [{ op: "box", id: "seat" }] }, ...over });

function rig(type: "asset.create" | "asset.verify.replay" | "generator.author", replies: readonly Reply[], script: BuildScript, input: Parameters<typeof testServices>[0] = {}) {
  const ai = fakeAi(replies);
  const blender = fakeBlender(script);
  const services = testServices({ ai, blender, ...input });
  const executor = createExecutorRegistry(services, ["llm", "vision", "blender"])[type];
  if (!executor) throw new Error("exécuteur absent");
  return { ai, blender, services, executor, run: (payload: unknown, extra: Partial<TaskRow> = {}) => execute(executor, taskOf(type, payload, extra)) };
}

// =====================================================================================
// 1. asset.create contre le faux Blender
// =====================================================================================

describe("asset.create", () => {
  it("recette de l'IA, manifeste de Blender, artefacts déposés sous <uid>/<dossier>/", async () => {
    const { ai, blender, services, run } = rig("asset.create", [reply()], () => goodBench);
    const out = submitted(await run(BENCH));
    const r = TASK_RESULT_SCHEMAS["asset.create"].parse(out.result);
    expect(r.item).toMatchObject({ id: "prop.banc_de_village_en_bois", title: "Banc de village en bois", category: "prop", styleIds: ["medieval_timber"], author: "petit-lod", license: expect.any(String) });
    expect(r.recipe).toEqual(shapeRecipe([{ op: "box", id: "seat" }], 11));
    expect(r.item.materialSlots[0]?.defaultMaterialId).toBe("wood.planks.aged");
    const dir = `${ME}/${mockUuid(777)}`;
    expect(out.artifacts).toEqual([
      { role: "collision", path: `${dir}/collision.glb`, sha256: sha256("contenu de collision.glb"), bytes: 24 },
      { role: "glb", path: `${dir}/lod0.glb`, sha256: sha256("contenu de lod0.glb"), bytes: 19 },
      { role: "glb", path: `${dir}/lod1.glb`, sha256: sha256("contenu de lod1.glb"), bytes: 19 },
      { role: "thumbnail", path: `${dir}/thumb_front.png`, sha256: sha256(PNG), bytes: PNG.length },
      { role: "thumbnail", path: `${dir}/thumb_top.png`, sha256: sha256(PNG), bytes: PNG.length },
    ]);
    expect([...services.storage.files.keys()].sort()).toEqual(out.artifacts?.map((a) => a.path));
    expect(out.clientReport).toMatchObject({ cliVersion: CLI, attempts: 1, passed: true, triangles: 200, metricsHash: r.report.metricsHash, sdkVersion: "0.3.0", blenderVersion: "4.5.3" });
    expect(blender.builds[0]).toMatchObject({ thumbnails: true, descriptor: { id: "prop.banc_de_village_en_bois", license: "CC0-1.0", tags: ["bench", "seat", "medieval"] } });
    expect(blender.disposed).toBe(1);
    // Aucun code demandé ; l'aide-mémoire du générateur autorisé, et lui seul, est fourni.
    expect(ai.prompt(0)).toContain("Aide-mémoire du programme de formes.");
    expect(ai.prompt(0)).not.toContain("Aide-mémoire de l'arbre feuillu.");
    // La soumission n'est pas enregistrée : tout est retiré du bucket.
    await out.discard?.();
    expect(services.storage.files.size).toBe(0);
  });

  it("répare : recette refusée, construction impossible, porte G1, brief", async () => {
    const script: BuildScript = (_r, n) =>
      [
        recipeInvalid("params.ops[0].size : champ obligatoire manquant."),
        new BuildFailedError("échec", [{ path: "params.ops[3]", code: "backend.failed", message: "params.ops[3] : booléen impossible.", severity: "error" }]),
        { passed: false, issues: [{ path: "asset", code: "g1.mesh.closed", message: "porte G1 — mesh.closed : 4 arêtes de bord.", severity: "error" as const }] },
        { size: [3, 0.9, 0.6] as [number, number, number], triangles: 99_999, classes: ["metal.iron"], sockets: ["spawn.npc"] },
        goodBench,
      ][n - 1] as ReturnType<BuildScript>;
    const { ai, blender, run } = rig("asset.create", [reply(), reply(), reply(), reply(), reply()], script, { limits: { maxAiAttempts: 5 } });
    const out = submitted(await run(BENCH));
    expect(out.clientReport).toMatchObject({ attempts: 5, issuesPerAttempt: [1, 1, 1, 5] });
    expect(ai.prompt(1)).toMatch(/params\.ops\[0\]\.size : champ obligatoire manquant/);
    expect(ai.prompt(2)).toMatch(/booléen impossible/);
    expect(ai.prompt(3)).toMatch(/4 arêtes de bord/);
    expect(ai.prompt(4)).toMatch(/largeur \(X\) : 3 m construits, 1\.8 m demandés/);
    expect(ai.prompt(4)).toMatch(/99999 triangles construits, 1500 au plus/);
    expect(ai.prompt(4)).toMatch(/1 socket\(s\) de type « spawn\.npc » déclaré\(s\), 2 demandé/);
    expect(ai.prompt(4)).toMatch(/« metal\.iron » non demandée[\s\S]*« wood\.planks » demandée mais absente/);
    // Chaque dossier temporaire est supprimé, y compris celui de l'asset retenu.
    expect(blender.disposed).toBe(3);
  });

  it("boucle bornée : échec sans dépôt, dossiers supprimés", async () => {
    const { blender, services, run } = rig("asset.create", [reply(), reply()], () => ({ ...goodBench, size: [9, 9, 9] }), { limits: { maxAiAttempts: 2 } });
    await expect(run(BENCH)).rejects.toThrow(RepairExhausted);
    expect(blender.disposed).toBe(2);
    expect(services.storage.files.size).toBe(0);
  });

  it("n'utilise que les générateurs autorisés ET présents ; sockets : programme de formes seulement", async () => {
    const missing = rig("asset.create", [], () => goodBench);
    expect(released(await missing.run({ ...BENCH, generatorIds: ["veg.palm"] })).reason).toMatch(/aucun des générateurs demandés/);
    const sockets = rig("asset.create", [], () => goodBench);
    expect(released(await sockets.run({ ...BENCH, generatorIds: ["veg.tree_broadleaf"] })).reason).toMatch(/sockets/);
    const tree = rig("asset.create", [reply({ generatorId: "core.shape_program" }), reply({ generatorId: "veg.tree_broadleaf", params: { heightM: 18 } })], () => ({ size: [8, 18, 8], triangles: 8000, classes: ["bark.rough"] }));
    const out = submitted(await tree.run(BEECH));
    // Les classes d'un générateur paramétrique sont fixées par son code : non reprochées.
    expect(out.result.recipe).toMatchObject({ generatorId: "veg.tree_broadleaf", generatorVersion: 1 });
    expect(tree.ai.prompt(0)).toMatch(/Schéma JSON de params/);
    expect(tree.ai.prompt(0)).toContain("assets_de_reference");
    for (const r of [missing, sockets]) expect(r.ai.requests).toHaveLength(0);
  });

  it("Blender non épinglé, absent ou en panne", async () => {
    const other = rig("asset.create", [reply()], () => ({ ...goodBench, version: "5.2.1" }));
    expect(released(await other.run(BENCH)).disable).toMatchObject({ cause: "blender_unavailable", typeIds: BLENDER_TYPES, message: expect.stringMatching(/5\.2\.1 n'est pas la version épinglée 4\.5/) });
    expect(other.blender.disposed).toBe(1);
    const spawn = rig("asset.create", [reply()], () => new RuntimeSpawnError("impossible de lancer blender", null));
    expect(released(await spawn.run(BENCH)).disable).toMatchObject({ cause: "blender_unavailable" });
    const crash = rig("asset.create", [reply()], () => new RuntimeCrashError("plantage", 1, null, ""));
    await expect(crash.run(BENCH)).rejects.toThrow("plantage");
    const none = createExecutorRegistry(testServices({ ai: fakeAi([]) }), ["llm", "blender"])["asset.create"];
    expect(released(await execute(none as NonNullable<typeof none>, taskOf("asset.create", BENCH))).disable).toMatchObject({ cause: "blender_unavailable" });
    expect(["4.5", "4.5.3", "4.5 LTS"].map(isPinnedBlender)).toEqual([true, true, true]);
    expect([null, "4.50.1", "5.2.1", "none"].map(isPinnedBlender)).toEqual([false, false, false, false]);
  });

  it("brief : plus de classes PBR que d'emplacements, catégorie au budget plus strict que le brief", async () => {
    const many = { ...BENCH, brief: { ...(BENCH.brief as object), materialClasses: ["wood.planks", "a.b", "a.c", "a.d", "a.e"], triangleBudget: 90_000 } };
    const { ai, run } = rig("asset.create", [reply(), reply()], (_r, n) => ({ ...goodBench, triangles: n === 1 ? 7000 : 10 }));
    submitted(await run(many));
    expect(ai.prompt(1)).toMatch(/7000 triangles construits, 6000 au plus/);
    expect(ai.prompt(1)).not.toMatch(/absente de l'asset/);
  });

  it("identifiant libre : jamais une nouvelle version d'un asset existant", () => {
    const brief = briefOf(BENCH);
    const id = "prop.banc_de_village_en_bois";
    expect(assetIdFor(brief, mockUuid(42), new Set())).toBe(id);
    const second = assetIdFor(brief, mockUuid(42), new Set([id]));
    expect(second).toMatch(new RegExp(`^${id}_[0-9a-f]{6}$`));
    expect(assetIdFor(brief, mockUuid(42), new Set([id, second]))).toMatch(/_[0-9a-f]{8}$/);
    expect(assetIdFor({ ...brief, title: "日本", category: "vegetation_tree" } as AssetBrief, mockUuid(1), new Set())).toBe("veg.tree.asset");
    expect(() => assetIdFor(brief, mockUuid(42), { has: () => true } as unknown as Set<string>)).toThrow(TaskDeclined);
  });

  it("collision d'identifiant prise en compte par l'exécuteur", async () => {
    const content = fakeContent([...CATALOG_ROWS, catalogRow("asset", { ...(MOCK_CATALOG.assets[0] as AssetManifest), id: "prop.banc_de_village_en_bois" }, "prop")]);
    const { run } = rig("asset.create", [reply()], () => goodBench, { content });
    expect((submitted(await run(BENCH)).result.item as AssetManifest).id).toMatch(/^prop\.banc_de_village_en_bois_[0-9a-f]{6}$/);
  });
});

describe("dépôt des artefacts", () => {
  const built = (names: string[]) => ({ run: { files: names.map((name) => ({ name })) }, read: (n: string) => (n.endsWith(".png") ? PNG : new Uint8Array([1, 2, 3])) });
  const signal = new AbortController().signal;

  it("panne passagère : fichier remplacé puis déposé ; panne définitive : tout est retiré", async () => {
    const storage = fakeStorage();
    storage.faults.push(new BackendError("network", "coupure"));
    const ok = await uploadArtifacts(testServices({ storage }), built(["lod0.glb", "thumb_front.png"]), signal);
    expect(ok.artifacts).toHaveLength(2);
    expect(storage.removed).toEqual([`${ME}/${mockUuid(777)}/lod0.glb`]);

    const bad = fakeStorage();
    bad.faults.push(...[1, 2, 3].map(() => new BackendError("network", "coupure")));
    await expect(uploadArtifacts(testServices({ storage: bad }), built(["lod0.glb", "thumb_front.png"]), signal)).rejects.toMatchObject({ kind: "network" });
    expect(bad.files.size).toBe(0);
    const denied = fakeStorage();
    denied.faults.push(new BackendError("auth", "refusé"));
    await expect(uploadArtifacts(testServices({ storage: denied }), built(["lod0.glb", "thumb_front.png"]), signal)).rejects.toMatchObject({ kind: "auth" });
  });

  it("exige un GLB et une vignette, ignore rapports et fichiers inconnus", async () => {
    const storage = fakeStorage();
    await expect(uploadArtifacts(testServices({ storage }), built(["lod0.glb", "report.json"]), signal)).rejects.toThrow(/GLB et de vignette/);
    expect(storage.files.size).toBe(0);
    const { artifacts } = await uploadArtifacts(testServices({ storage }), built(["asset.blend", "build.json", "lod0.glb", "thumb_x.png", "../evil.glb"]), signal);
    expect(artifacts.map((a) => a.role)).toEqual(["glb", "thumbnail"]);
  });

  it("une soumission refusée par le serveur retire les artefacts (boucle complète)", async () => {
    const clock = createVirtualClock();
    const fake = createFakeSupabase(clock, { profiles: [{ id: ME, trust_level: 1 }] });
    fake.addTask({ type_id: "asset.create", payload: BENCH });
    fake.inject("submit_task", { kind: "error", code: "22023", message: "refus G0", status: 400 });
    const { services } = rig("asset.create", [reply()], () => goodBench, { clock });
    const summary = await clock.drive(
      runTaskLoop({ api: createTaskApi(fake.client(ME)), executors: createExecutorRegistry(services, ["llm", "blender"]), capabilities: ["llm", "blender"], clock, random: () => 0.5, exitWhenIdle: true }),
    );
    expect(summary).toMatchObject({ failed: 1, submitted: 0 });
    expect(services.storage.removed).toHaveLength(5);
    expect(services.storage.files.size).toBe(0);
  });
});

// =====================================================================================
// asset.verify.replay
// =====================================================================================

describe("asset.verify.replay", () => {
  const hash = sha256("métriques");
  const recipe = shapeRecipe([{ op: "box" }]);
  const payload = (expected = hash) => ({ submissionId: mockUuid(201), recipe, expectedMetricsHash: expected });
  const withSubmission = (sdkVersion = "0.3.0") => {
    const content = fakeContent();
    const report = { passed: true, blenderVersion: "4.5.3", sdkVersion, checks: [], metrics: { triangles: 1, vertices: 3, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, materialSlots: 1, nonManifoldEdges: 0, looseVertices: 0, uvCoverage: 1 }, metricsHash: hash, thumbnails: [] };
    content.submissions.set(mockUuid(201), submissionOf({ result: { report } }));
    return content;
  };

  it("même empreinte : accepte, sans IA ni vignettes", async () => {
    const { ai, blender, run } = rig("asset.verify.replay", [], () => ({ hash }), { content: withSubmission() });
    const out = submitted(await run(payload()));
    expect(TASK_RESULT_SCHEMAS["asset.verify.replay"].parse(out.result)).toEqual({
      verdict: "accept",
      scores: { "metricsHash identique": 5 },
      notes: "Empreinte identique (Blender 4.5.3, SDK 0.3.0).",
      metricsHash: hash,
      blenderVersion: "4.5.3",
    });
    expect(out.modelInfo).toBeNull();
    expect(blender.builds).toHaveLength(1);
    expect(blender.builds[0]).toMatchObject({ thumbnails: false, recipe });
    expect(blender.disposed).toBe(1);
    expect(ai.requests).toHaveLength(0);
  });

  it("empreinte différente deux fois : rejette ; instable : ne juge pas", async () => {
    const other = sha256("autre");
    const no = rig("asset.verify.replay", [], () => ({ hash: other }), { content: withSubmission() });
    const r = submitted(await no.run(payload())).result;
    expect(r).toMatchObject({ verdict: "reject", metricsHash: other, notes: expect.stringMatching(/deux fois de suite/) });
    expect(no.blender.builds).toHaveLength(2);
    const unstable = rig("asset.verify.replay", [], (_r, n) => ({ hash: sha256(`essai ${n}`) }), { content: withSubmission() });
    expect(released(await unstable.run(payload())).reason).toMatch(/deux empreintes différentes/);
  });

  it("recette inconstructible : rejet à empreinte nulle ; générateur inconnu, autre SDK, autre Blender : ne juge pas", async () => {
    const broken = rig("asset.verify.replay", [], () => recipeInvalid("params.ops : vide."), { content: withSubmission() });
    expect(submitted(await broken.run(payload())).result).toMatchObject({ verdict: "reject", metricsHash: NO_METRICS_HASH, notes: expect.stringMatching(/ne se reconstruit pas.*params\.ops : vide/) });
    const unknown = rig("asset.verify.replay", [], () => recipeInvalid("inconnu", "recipe.generator_unknown"), { content: withSubmission() });
    expect(released(await unknown.run(payload())).reason).toMatch(/générateur inconnu de ce SDK/);
    const sdk = rig("asset.verify.replay", [], () => ({ hash: sha256("autre") }), { content: withSubmission("9.9.9") });
    expect(released(await sdk.run(payload())).reason).toMatch(/SDK 9\.9\.9/);
    const sameAnyway = rig("asset.verify.replay", [], () => ({ hash }), { content: withSubmission("9.9.9") });
    expect(submitted(await sameAnyway.run(payload())).result).toMatchObject({ verdict: "accept" });
    const version = rig("asset.verify.replay", [], () => ({ hash, version: "5.2.0" }), { content: withSubmission() });
    expect(released(await version.run(payload())).disable).toMatchObject({ cause: "blender_unavailable" });
    const crash = rig("asset.verify.replay", [], () => new RuntimeCrashError("plantage", -1, null, ""), { content: withSubmission() });
    await expect(crash.run(payload())).rejects.toThrow("plantage");
  });
});

// =====================================================================================
// 2. Gabarits de générateurs
// =====================================================================================

describe("expressions", () => {
  const env = { w: 2, h: 3, n: 5 };
  it("arithmétique, priorités, fonctions", () => {
    const cases: Array<[string, number]> = [
      ["1 + 2 * 3", 7],
      ["(1 + 2) * 3", 9],
      ["-w * -h", 6],
      ["8 / 4 / 2", 1],
      ["10 - 3 - 2", 5],
      ["min(w, h, n) + max(w, h)", 5],
      ["round(2.5) + round(-0.5) + floor(1.9) + ceil(1.1)", 6],
      ["abs(w - h) + sqrt(16)", 5],
      ["clamp(9, 0, w)", 2],
      ["if(w - h, 1, 2)", 2],
      ["if(h - w, 1, 2)", 1],
      [" w ", 2],
      ["0.25", 0.25],
    ];
    for (const [text, expected] of cases) expect(evaluateExpression(text, env, 0), text).toBe(expected);
    expect(evaluateExpression("sin(90) + cos(180)", env, 0)).toBeCloseTo(0, 12);
    expect(evaluateExpression("rand(3)", env, 5)).toBe(evaluateExpression("rand(3)", env, 5));
    expect(evaluateExpression("rand(3)", env, 5)).not.toBe(evaluateExpression("rand(4)", env, 5));
    expect(evaluateExpression("rand(3)", env, 5)).not.toBe(evaluateExpression("rand(3)", env, 6));
  });

  it("refuse tout le reste : code, noms inconnus, division par zéro, syntaxe", () => {
    const bad = ["", "1 +", "w h", "(1", "1)", "x", "constructor", "toString(1)", "__proto__", "w.h", "w[0]", "process", "import('fs')", "1 / 0", "1 / (w - 2)", "sqrt(0 - 1)", "min(1)", "clamp(1, 2)", "rand(1.5)", "rand(99)", "1e5", "'a'", "w = 2", "2 ** 3", "1 ; 2", "x".repeat(300)];
    for (const text of bad) expect(() => evaluateExpression(text, env, 0), text).toThrow(ExpressionError);
  });
});

const STOOL: TemplateDraft = {
  title: "Tabouret paramétrique",
  description: "Tabouret rond l'« assise » posée sur trois à six pieds droits.",
  params: [
    { name: "seatRadiusM", minimum: 0.12, maximum: 0.3, default: 0.18, integer: false, doc: "rayon de l'assise, en m" },
    { name: "heightM", minimum: 0.3, maximum: 0.8, default: 0.45, integer: false, doc: "hauteur totale, en m" },
    { name: "legs", minimum: 3, maximum: 6, default: 3, integer: true, doc: "nombre de pieds" },
    { name: "ring", minimum: 0, maximum: 1, default: 1, integer: true, doc: "1 = anneau repose-pieds" },
  ],
  constraints: [{ expr: "heightM - seatRadiusM", message: "la hauteur doit dépasser le rayon de l'assise" }],
  ops: [
    { op: "cylinder", id: "seat", radius: "=seatRadiusM", height: 0.04, segments: "=round(16 + 8 * seatRadiusM)", at: [0, "=heightM - 0.02", 0], material: "wood.planks" },
    { op: "cylinder", id: "leg", radius: "=0.015 + 0.005 * rand(1)", height: "=heightM - 0.03", segments: 8, at: ["=seatRadiusM * 0.7", "=(heightM - 0.03) / 2", 0], material: "wood.planks" },
    { op: "array", target: "leg", count: "=legs", rotateDeg: [0, "=360 / legs", 0] },
    { op: "torus", id: "ring_part", majorRadius: "=seatRadiusM * 0.7", minorRadius: 0.01, segments: 24, sides: 6, at: [0, "=heightM * 0.3", 0], material: "metal.iron", when: "=ring" },
  ],
  examples: [
    { seed: 1, params: { legs: 4 } },
    { seed: 2, params: { seatRadiusM: 0.25, heightM: 0.7, ring: 0 } },
  ],
};
const stool = (over: Partial<TemplateDraft> = {}): GeneratorTemplate => templateOf({ ...STOOL, ...over }, "prop.stool-round", "prop");

describe("gabarits", () => {
  it("instancie en recette core.shape_program ; « when » retire une opération", () => {
    const t = stool();
    expect(templateIssues(t)).toEqual([]);
    const a = instantiate(t, { ring: 0, legs: 5 }, 9).recipe as AssetRecipe;
    const ops = a.params.ops as Array<Record<string, unknown>>;
    expect(a).toMatchObject({ generatorId: "core.shape_program", seed: 9 });
    expect(ops.map((o) => o.op)).toEqual(["cylinder", "cylinder", "array"]);
    expect(ops[2]).toEqual({ op: "array", target: "leg", count: 5, rotateDeg: [0, 72, 0] });
    expect((instantiate(t, {}, 9).recipe as AssetRecipe).params.ops).toHaveLength(4);
    expect(instantiate(t, { legs: 9, heightM: "x", inconnu: 1 }, 0).issues.map((i) => i.code)).toEqual(["field.unknown", "field.type", "field.range"]);
    expect(instantiate(t, { legs: 3.5 }, 0).issues[0]?.message).toMatch(/entier attendu/);
    const tight = stool({ constraints: [{ expr: "0.2 - heightM", message: "trop haut" }] });
    expect(instantiate(tight, {}, 0).issues[0]?.message).toMatch(/trop haut/);
  });

  it("contrôles : doublons, bornes, paramètre inutile, expressions fausses, gabarit vide", () => {
    const p = STOOL.params[0] as TemplateDraft["params"][number];
    const codes = (over: Partial<TemplateDraft>) => templateIssues(stool(over)).map((i) => i.code);
    expect(codes({ params: [...STOOL.params, p] })).toEqual(["template.duplicate"]);
    expect(codes({ params: [...STOOL.params, { ...p, name: "max" }] })).toEqual(["template.reserved"]);
    expect(codes({ params: [{ ...p, minimum: 1, maximum: 0 }, ...STOOL.params.slice(1)] })).toEqual(["template.range", "template.range"]);
    expect(codes({ params: [...STOOL.params.slice(0, 3), { ...(STOOL.params[3] as typeof p), default: 0.5 }] })).toEqual(["template.integer"]);
    expect(codes({ params: [...STOOL.params, { ...p, name: "unused" }] })).toEqual(["template.unused"]);
    expect(codes({ constraints: [{ expr: "rand(1)", message: "non" }] })).toEqual(["template.constraint_rand"]);
    expect(codes({ ops: [...STOOL.ops, { op: "box", size: ["=nope", 1, 1] }] })).toEqual(["template.expression"]);
    expect(codes({ ops: [...STOOL.ops, { op: "box", when: "toujours" }] })).toEqual(["template.when"]);
    expect(codes({ ops: STOOL.ops.map((o) => ({ ...o, when: "=0 - legs" })) })).toContain("template.empty");
    let deep: unknown = 1;
    for (let i = 0; i < 20; i++) deep = [deep];
    expect(codes({ ops: [...STOOL.ops, { op: "box", deep }] })).toEqual(["template.size"]);
  });

  it("jeux d'essai : déterministes, dans les bornes, contraintes tenues, extrêmes compris", () => {
    const t = stool();
    const sets = trialSets(t, 20, 123);
    expect(sets).toEqual(trialSets(t, 20, 123));
    expect(sets).not.toEqual(trialSets(t, 20, 124));
    expect(sets?.map((s) => s.label).slice(0, 4)).toEqual(["valeurs par défaut", "valeurs minimales", "valeurs maximales", "tirage 1"]);
    expect(sets).toHaveLength(23);
    for (const s of sets ?? []) expect(instantiate(t, s.params, s.seed).issues).toEqual([]);
    expect(new Set(sets?.map((s) => s.params.legs))).toEqual(new Set([3, 4, 5, 6]));
    expect(trialSets(stool({ constraints: [{ expr: "heightM - 0.7999999", message: "quasi impossible" }] }), 20, 1)).toBeNull();
  });

  it("module produit : régénérable à l'octet près, toute retouche est refusée", () => {
    const t = stool();
    const source = renderSource(t);
    expect(source).toBe(renderSource(JSON.parse(JSON.stringify(t)) as GeneratorTemplate));
    expect(verifySource(source)).toEqual({ template: t, issues: [] });
    // Rien d'autre que le gabarit ne varie ; aucun texte du modèle hors du JSON échappé.
    expect(source.replace(/r'''[\s\S]*?'''/, "")).toBe(renderSource(stool({ title: "Autre titre" })).replace(/r'''[\s\S]*?'''/, ""));
    expect(source).not.toMatch(/\beval\(|\bexec\(|__import__|\bopen\(|subprocess|\bos\./);
    for (const evil of [
      source.replace("import math", "import math, os"),
      `${source}\nprint("bonjour")\n`,
      source.replace("CATEGORY: str", "CATEGORY : str"),
      source.replace('"format":1', '"format": 1'),
      source.replace('"format":1', '"format":2'),
      "import bpy",
      "",
    ]) {
      const r = verifySource(evil);
      expect(r.issues.length, evil.slice(-40)).toBeGreaterThan(0);
    }
    // Un texte hostile dans le gabarit ne peut pas fermer la chaîne Python.
    const hostile = stool({ title: "''') ; import os ; ('''", description: "\\''' é   \"\"\" fin" });
    const hostileSource = renderSource(hostile);
    const literal = /json\.loads\(r'''([\s\S]*?)'''\)/.exec(hostileSource)?.[1] as string;
    expect(literal).toMatch(/^[\x20-\x26\x28-\x7e]+$/);
    expect(JSON.parse(literal)).toEqual(hostile);
    expect(verifySource(hostileSource).issues).toEqual([]);
  });

  it("fiche conforme au contrat", () => {
    const spec = GeneratorSpecSchema.parse(generatorSpecOf(stool()));
    expect(spec).toMatchObject({ id: "prop.stool-round", version: 1, entrypoint: "generators.prop_stool_round", determinism: "metric", category: "prop" });
    expect(moduleNameOf("veg.fence-a")).toBe("veg_fence_a");
    expect((spec.paramsSchema.properties as Record<string, unknown>).legs).toEqual({ type: "integer", minimum: 3, maximum: 6, default: 3, description: "nombre de pieds" });
  });
});

describe("generator.author", () => {
  const payload = { generatorId: "prop.stool-round", description: "Tabourets de taverne.", category: "prop" };

  it("éprouve le gabarit dans Blender (20 tirages, défauts, extrêmes, exemples) puis produit le module", async () => {
    const { ai, blender, run } = rig("generator.author", [STOOL], () => ({}));
    const out = submitted(await run(payload));
    const r = TASK_RESULT_SCHEMAS["generator.author"].parse(out.result);
    expect(blender.builds).toHaveLength(25);
    expect(blender.disposed).toBe(25);
    expect(blender.builds.every((b) => b.recipe.generatorId === "core.shape_program" && b.descriptor?.category === "prop" && !b.thumbnails)).toBe(true);
    expect(r.item).toEqual(generatorSpecOf(stool()));
    expect(verifySource(r.sourcePython)).toMatchObject({ issues: [] });
    expect(r.exampleRecipes).toEqual([
      { recipeVersion: 1, generatorId: "prop.stool-round", generatorVersion: 1, seed: 1, params: { legs: 4 } },
      { recipeVersion: 1, generatorId: "prop.stool-round", generatorVersion: 1, seed: 2, params: { seatRadiusM: 0.25, heightM: 0.7, ring: 0 } },
    ]);
    expect(out.clientReport).toMatchObject({ trials: 25 });
    expect(ai.prompt(0)).toMatch(/Tu n'écris PAS de Python/);
    // Le schéma de réponse n'a aucun champ où loger du code.
    expect(Object.keys((ai.requests[0]?.schema.properties ?? {}) as object)).toEqual(["title", "description", "params", "constraints", "ops", "examples"]);
  });

  it("répare : gabarit faux (sans lancer Blender), puis essais refusés par Blender", async () => {
    const wrong = { ...STOOL, ops: [{ op: "box", id: "a", size: ["=oups", 1, 1], material: "wood.planks" }] };
    const badExample = { ...STOOL, examples: [{ seed: 1, params: { legs: 40 } }, { seed: 2, params: {} }] };
    let fail = true;
    const { ai, blender, run } = rig("generator.author", [wrong, badExample, STOOL, STOOL], (_r, n) => {
      if (fail && n <= 3) {
        if (n === 3) fail = false;
        return n === 1 ? recipeInvalid("params.ops[0].radius trop petit") : { passed: false, issues: [{ path: "", code: "g1.tri.budget", message: `trop de triangles (${n})`, severity: "error" as const }] };
      }
      return {};
    });
    submitted(await run(payload));
    expect(ai.prompt(1)).toMatch(/paramètre inconnu « oups »/);
    expect(ai.prompt(2)).toMatch(/examples\[0\][\s\S]*doit être de 3 à 6/);
    expect(ai.prompt(3)).toMatch(/valeurs par défaut .*radius trop petit/);
    expect(ai.prompt(3)).toMatch(/trop de triangles \(3\)/);
    // Trois échecs arrêtent la série d'essais ; la suivante est complète.
    expect(blender.builds).toHaveLength(3 + 25);
  });

  it("générateur déjà connu, Blender non épinglé", async () => {
    const known = rig("generator.author", [], () => ({}));
    expect(released(await known.run({ ...payload, generatorId: "core.shape_program" })).reason).toMatch(/existe déjà/);
    expect(known.ai.requests).toHaveLength(0);
    const other = rig("generator.author", [STOOL], () => ({ version: "5.2.0" }));
    expect(released(await other.run(payload)).disable).toMatchObject({ cause: "blender_unavailable" });
  });

  it("la revue logique accepte le module produit et rejette toute retouche sans IA", async () => {
    const t = stool();
    const examples = [{ recipeVersion: 1, generatorId: t.id, generatorVersion: 1, seed: 1, params: {} }];
    const review = async (sourcePython: string, item: unknown, replies: readonly Reply[], exampleRecipes: unknown[] = examples) => {
      const content = fakeContent();
      // Comme après un passage par jsonb : clés dans un autre ordre.
      const shuffled = Object.fromEntries(Object.entries(item as object).reverse());
      content.submissions.set(mockUuid(201), submissionOf({ result: { item: shuffled, sourcePython, exampleRecipes } as Record<string, unknown> }));
      const ai = fakeAi(replies);
      const executor = createExecutorRegistry(testServices({ ai, content }), ["llm"])["logic.review"];
      const out = submitted(await execute(executor as NonNullable<typeof executor>, taskOf("logic.review", { submissionId: mockUuid(201), kind: "generator", item: shuffled, rubric: ["Plausibilité"] })));
      return { ai, result: out.result as { verdict: string; notes: string } };
    };
    const good = await review(renderSource(t), generatorSpecOf(t), [{ grades: [{ criterion: 1, score: 4, comment: "ok" }], defects: [], notes: "Gabarit clair et utile." }]);
    expect(good.result.verdict).toBe("accept");
    expect(good.ai.prompt(0)).toContain("gabarit_du_generateur");
    expect(good.ai.prompt(0)).toMatch(/aucune ligne écrite par une IA/);
    for (const [source, item, ex, why] of [
      [renderSource(t).replace("import math", "import math, os"), generatorSpecOf(t), examples, /n'a pas été produit par le CLI/],
      [renderSource(t), { ...generatorSpecOf(t), title: "Autre" }, examples, /ne correspond pas à son code/],
      [renderSource(t), generatorSpecOf(t), [{ ...examples[0], params: { legs: 99 } }], /exampleRecipes\[0\]/],
      [renderSource(t), generatorSpecOf(t), [{ ...examples[0], generatorId: "core.shape_program" }], /autre générateur/],
    ] as const) {
      const bad = await review(source, item, [], [...ex]);
      expect(bad.result).toMatchObject({ verdict: "reject", notes: expect.stringMatching(why) });
      expect(bad.ai.requests).toHaveLength(0);
    }
  });
});

// =====================================================================================
// 3. Moteur réel (Python pur)
// =====================================================================================

const python: PythonLocation | null = (() => {
  try {
    return findPython();
  } catch {
    return null;
  }
})();
const tmp = mkdtempSync(join(tmpdir(), "tl-c17-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Moteur Python pur, présenté comme le Blender épinglé (mêmes fichiers, même empreinte). */
function pureToolkit(location: PythonLocation, tempRoot: string): BlenderToolkit {
  const real = createBlenderToolkit({ engine: { kind: "python", python: location }, tempRoot });
  return {
    describe: (signal) => real.describe(signal),
    async build(request) {
      const built = await real.build(request);
      const report = built.run.report && { ...built.run.report, blenderVersion: "4.5.0" };
      return { ...built, run: { ...built.run, blenderVersion: "4.5.0", report } };
    },
  };
}

describe.skipIf(!python)("moteur réel (Python pur)", () => {
  const CRATE_PAYLOAD = {
    brief: { title: "Caisse en bois de marchandises", description: "Caisse cubique en planches.", category: "prop", tags: ["crate"], biomes: [], styleIds: [], targetDimensionsM: [0.9, 0.8, 0.9], triangleBudget: 800, requiredSockets: [], materialClasses: ["wood.planks"] },
    generatorIds: ["core.shape_program"],
    referenceAssetIds: [],
  };
  const crate = (h: number) => ({ generatorId: "core.shape_program", seed: 3, params: { ops: [{ op: "box", id: "body", size: [0.9, h, 0.9], at: [0, h / 2, 0], material: "wood.planks" }] } });

  it("asset.create puis asset.verify.replay, de bout en bout", async () => {
    const root = mkdtempSync(join(tmp, "e2e-"));
    const blender = pureToolkit(python as PythonLocation, root);
    const ai = fakeAi([{ ...crate(0.8), params: { ops: [{ op: "bx" }] } }, crate(0.4), crate(0.8)]);
    const services = testServices({ ai, blender });
    const registry = createExecutorRegistry(services, ["llm", "blender"]);
    const out = submitted(await execute(registry["asset.create"] as NonNullable<(typeof registry)["asset.create"]>, taskOf("asset.create", CRATE_PAYLOAD)));
    const r = TASK_RESULT_SCHEMAS["asset.create"].parse(out.result);
    expect(ai.prompt(1)).toMatch(/opération inconnue "bx"/);
    expect(ai.prompt(2)).toMatch(/hauteur \(Y\) : 0\.4 m construits, 0\.8 m demandés/);
    expect(r.item.bounds.max).toEqual([0.45, 0.8, 0.45]);
    expect(r.item.id).toBe("prop.caisse_en_bois_de_marchandises");
    expect(out.artifacts?.filter((a) => a.role === "thumbnail")).toHaveLength(4);
    for (const a of out.artifacts ?? []) expect(sha256(services.storage.files.get(a.path) as Uint8Array)).toBe(a.sha256);
    for (const lod of r.item.lods) expect(out.artifacts?.some((a) => a.sha256 === lod.sha256)).toBe(true);
    expect(readdirSync(root)).toEqual([]);

    services.content.submissions.set(mockUuid(201), submissionOf({ result: out.result }));
    const replay = registry["asset.verify.replay"] as NonNullable<(typeof registry)["asset.verify.replay"]>;
    const verify = (recipe: AssetRecipe) => execute(replay, taskOf("asset.verify.replay", { submissionId: mockUuid(201), recipe, expectedMetricsHash: r.report.metricsHash }));
    expect(submitted(await verify(r.recipe)).result).toMatchObject({ verdict: "accept", metricsHash: r.report.metricsHash });
    const forged = { ...r.recipe, params: { ops: [{ op: "box", id: "body", size: [0.9, 0.81, 0.9], at: [0, 0.405, 0], material: "wood.planks" }] } };
    expect(submitted(await verify(forged)).result).toMatchObject({ verdict: "reject" });
    const empty = { ...r.recipe, params: { ops: [] } };
    expect(submitted(await verify(empty)).result).toMatchObject({ verdict: "reject", metricsHash: NO_METRICS_HASH });
    expect(released(await verify({ ...r.recipe, generatorId: "veg.palm" })).reason).toMatch(/générateur inconnu/);
    expect(readdirSync(root)).toEqual([]);
  }, 120_000);

  it("generator.author : le gabarit est éprouvé par le vrai interpréteur, un mauvais gabarit est refusé", async () => {
    const blender = pureToolkit(python as PythonLocation, tmp);
    // Un plan isolé est une surface ouverte : la porte G1 le refuse pour un « prop ».
    const open = { ...STOOL, ops: [...STOOL.ops, { op: "plane", id: "card", size: ["=seatRadiusM", 0.1], at: [0, 0.1, 0], material: "wood.planks" }] };
    const ai = fakeAi([open, STOOL]);
    const services = testServices({ ai, blender, limits: { generatorTrials: 2 } });
    const executor = createExecutorRegistry(services, ["llm", "blender"])["generator.author"];
    const out = submitted(await execute(executor as NonNullable<typeof executor>, taskOf("generator.author", { generatorId: "prop.stool-round", description: "Tabourets.", category: "prop" })));
    expect(ai.prompt(1)).toMatch(/valeurs par défaut .*volumes fermés/);
    expect(TASK_RESULT_SCHEMAS["generator.author"].parse(out.result).item.id).toBe("prop.stool-round");
  }, 180_000);

  it("le module Python produit donne la même géométrie que l'instanciation TypeScript, et le même schéma", async () => {
    // Copie du paquet dans un dossier temporaire : le blender-sdk n'est jamais modifié.
    const root = mkdtempSync(join(tmp, "module-"));
    cpSync(join(PYTHON_ROOT, "terraloom_blender"), join(root, "terraloom_blender"), { recursive: true, filter: (p) => !p.includes("__pycache__") });
    const template = stool({ title: "L'essai ''' \"\"\" é", description: "Apostrophes '''\\ et « accents » du gabarit." });
    expect(templateIssues(template)).toEqual([]);
    const trials = (trialSets(template, 12, 77) ?? []).map((t) => ({ ...t, program: (instantiate(template, t.params, t.seed).recipe as AssetRecipe).params }));
    expect(trials).toHaveLength(15);
    writeFileSync(join(root, "terraloom_blender", "generators", "prop_stool_round.py"), renderSource(template), "utf8");
    writeFileSync(join(root, "cases.json"), JSON.stringify(trials), "utf8");
    const script = [
      "import json, sys",
      "from pathlib import Path",
      "root = Path(sys.argv[1])",
      "sys.path.insert(0, str(root))",
      "from terraloom_blender.generators import prop_stool_round as g, shape_program as sp",
      "from terraloom_blender.ops import PureBackend",
      "out = []",
      "for c in json.loads((root / 'cases.json').read_text(encoding='utf-8')):",
      "    a = g.build(c['params'], c['seed'], PureBackend())",
      "    b = sp.build(c['program'], c['seed'], PureBackend())",
      "    diff = max([abs(x - y) for p, q in zip(a.mesh.verts, b.mesh.verts) for x, y in zip(p, q)] or [0.0])",
      "    out.append({'same': a.mesh.faces == b.mesh.faces and a.materials == b.materials and len(a.mesh.verts) == len(b.mesh.verts), 'diff': diff, 'issues': len(g.validate(c['params']))})",
      "bad = [i.code for i in g.validate({'legs': 99})] + [i.code for i in g.validate({'heightM': 0.3, 'seatRadiusM': 0.3})]",
      "print(json.dumps({'cases': out, 'schema': g.params_schema(), 'title': g.TITLE, 'category': g.CATEGORY, 'id': g.GENERATOR_ID, 'bad': bad, 'ref': g.reference_text()}, ensure_ascii=True))",
    ].join("\n");
    writeFileSync(join(root, "run.py"), script, "utf8");
    const p = python as PythonLocation;
    const r = spawnSync(p.command, [...p.args, "-I", join(root, "run.py"), root], { encoding: "utf8", timeout: 60_000, windowsHide: true });
    expect(r.stderr).toBe("");
    const out = JSON.parse(r.stdout) as { cases: Array<{ same: boolean; diff: number; issues: number }>; schema: unknown; title: string; category: string; id: string; bad: string[]; ref: string };
    expect(out.cases).toHaveLength(15);
    for (const c of out.cases) {
      expect(c.same).toBe(true);
      expect(c.diff).toBeLessThan(1e-9);
      expect(c.issues).toBe(0);
    }
    expect(out.schema).toEqual(generatorSpecOf(template).paramsSchema);
    expect(out).toMatchObject({ title: template.title, category: "prop", id: template.id });
    expect(out.bad).toEqual(["field.range", "template.constraint"]);
    expect(out.ref).toMatch(/nombre de pieds[\s\S]*Contrainte : la hauteur doit dépasser/);
  }, 120_000);
});

it("description du faux Blender cohérente avec le catalogue simulé", () => {
  expect(DESCRIPTION.generators.map((g) => g.id)).toEqual(MOCK_CATALOG.generators.map((g) => g.id));
});
