/**
 * Runtime Python du blender-sdk (jalons C8 et C9), vu depuis `verify:claude`.
 *
 *  1. lance `python -m unittest discover -s tests` dans `blender-sdk/python` (tests purs, plus
 *     l'intégration Blender si un Blender est trouvé — sinon elle est ignorée proprement) ;
 *  2. confronte ce que produit le Python aux schémas Zod des contrats : description des
 *     générateurs (`GeneratorSpecSchema`, `MOCK_GENERATORS`, `ASSET_STANDARD`), bilan d'une
 *     construction (`SocketSchema`, `AabbSchema`, `SlugSchema`), recette de rejeu simulée ;
 *  3. (C9) pipeline complet : `report.json` contre `AssetValidationReportSchema`, `manifest.json`
 *     contre `AssetManifestSchema`, résultat de tâche contre `TASK_RESULT_SCHEMAS["asset.create"]`,
 *     GLB relus (en-tête, blocs, matériaux, sockets, SHA-256 annoncés), `metricsHash` reproduit.
 *
 * Python est cherché dans TERRALOOM_PYTHON, puis `python`, `python3`, `py -3` (≥ 3.10, pas de
 * dépendance pip). Absent : la suite est ignorée avec un avertissement, jamais en échec muet.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  AabbSchema,
  ASSET_STANDARD,
  AssetCategorySchema,
  AssetManifestSchema,
  AssetRecipeSchema,
  AssetValidationReportSchema,
  GeneratorSpecSchema,
  SlugSchema,
  SocketSchema,
  TASK_PAYLOAD_SCHEMAS,
  TASK_RESULT_SCHEMAS,
  z,
  lodChainIssues,
} from "@terraloom/contracts";
import { MOCK_GENERATORS, MOCK_TASKS } from "@terraloom/contracts/mocks";

const PY_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "python");

interface PythonCmd {
  cmd: string;
  prefix: string[];
  version: string;
}

function probe(cmd: string, prefix: string[]): PythonCmd | null {
  const r = spawnSync(cmd, [...prefix, "-c", "import sys; print('%d.%d.%d' % sys.version_info[:3])"], {
    encoding: "utf8",
    timeout: 20_000,
    windowsHide: true,
  });
  if (r.status !== 0 || typeof r.stdout !== "string") return null;
  const version = r.stdout.trim();
  const m = /^(\d+)\.(\d+)\.\d+$/.exec(version);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > 3 || (major === 3 && minor >= 10) ? { cmd, prefix, version } : null;
}

function findPython(): PythonCmd | null {
  const fromEnv = process.env.TERRALOOM_PYTHON;
  if (fromEnv) return probe(fromEnv, []);
  const candidates: Array<[string, string[]]> =
    process.platform === "win32"
      ? [["python", []], ["py", ["-3"]], ["python3", []]]
      : [["python3", []], ["python", []]];
  for (const [cmd, prefix] of candidates) {
    const found = probe(cmd, prefix);
    if (found) return found;
  }
  return null;
}

const PYTHON = findPython();
if (!PYTHON) console.warn("[blender-sdk] Python ≥ 3.10 introuvable : tests du runtime Python IGNORÉS (définir TERRALOOM_PYTHON).");

function runPython(args: string[], timeout = 120_000) {
  const py = PYTHON as PythonCmd;
  return spawnSync(py.cmd, [...py.prefix, ...args], {
    cwd: PY_ROOT,
    encoding: "utf8",
    timeout,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONDONTWRITEBYTECODE: "1" },
  });
}

const tmp = mkdtempSync(join(tmpdir(), "tl-c8-ts-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Bilan `build.json` tel qu'écrit par runtime.py (seuls les champs vérifiés ici). */
const BuildReportSchema = z.object({
  format: z.literal("terraloom.build"),
  formatVersion: z.literal(1),
  status: z.enum(["ok", "invalid", "failed", "error", "rejected"]),
  exitCode: z.number().int(),
  sdkVersion: z.string().min(1),
  recipe: z.object({ generatorId: SlugSchema, generatorVersion: z.number().int().positive(), seed: z.number().int() }).nullable(),
  issues: z.array(z.object({ path: z.string(), code: z.string(), message: z.string(), severity: z.enum(["error", "warning"]) })),
  build: z
    .object({
      vertices: z.number().int().nonnegative(),
      faces: z.number().int().nonnegative(),
      triangles: z.number().int().nonnegative(),
      bounds: AabbSchema,
      closed: z.boolean(),
      materialSlots: z.array(SlugSchema).max(ASSET_STANDARD.maxMaterialSlots),
      facesPerSlot: z.array(z.number().int().nonnegative()),
      sockets: z.array(SocketSchema),
      geometryHash: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .nullable(),
});

const BENCH_RECIPE = {
  recipeVersion: 1,
  generatorId: "core.shape_program",
  generatorVersion: 1,
  seed: 4242,
  params: {
    ops: [
      { op: "box", id: "seat", size: [1.8, 0.08, 0.45], at: [0, 0.45, 0], material: "wood.planks" },
      { op: "box", id: "leg", size: [0.08, 0.41, 0.4], at: [-0.8, 0.205, 0], material: "wood.planks" },
      { op: "mirror", target: "leg", axis: "x" },
      { op: "cylinder", id: "bolt", radius: 0.015, height: 0.02, segments: 8, at: [-0.6, 0.495, -0.15], material: "metal.iron" },
      { op: "array", target: "bolt", count: 5, offset: [0.3, 0, 0] },
      { op: "socket", id: "seat_left", type: "spawn.npc", role: "neutral", at: [-0.45, 0.49, 0], normal: [0, 0, -1] },
      { op: "socket", id: "seat_right", type: "spawn.npc", role: "neutral", at: [0.45, 0.49, 0], normal: [0, 0, -1], payload: { pose: "sit" } },
    ],
  },
};

function dryRun(name: string, recipe: unknown, descriptor?: unknown) {
  const recipePath = join(tmp, `${name}.json`);
  const outDir = join(tmp, name);
  writeFileSync(recipePath, JSON.stringify(recipe), "utf8");
  const args = ["-m", "terraloom_blender.runtime", "--dry-run", recipePath, outDir, "--thumbnail-size", "64"];
  if (descriptor !== undefined) {
    const descriptorPath = join(tmp, `${name}.asset.json`);
    writeFileSync(descriptorPath, JSON.stringify(descriptor), "utf8");
    args.push("--asset", descriptorPath);
  }
  const r = runPython(args);
  const report = BuildReportSchema.parse(JSON.parse(readFileSync(join(outDir, "build.json"), "utf8")));
  return { status: r.status, report, outDir, stderr: r.stderr };
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** En-tête GLB 2.0 et bloc JSON (relecture indépendante de l'écrivain Python). */
function readGlb(data: Buffer) {
  expect(data.readUInt32LE(0)).toBe(0x46546c67);
  expect(data.readUInt32LE(4)).toBe(2);
  expect(data.readUInt32LE(8)).toBe(data.length);
  const jsonLength = data.readUInt32LE(12);
  expect(data.readUInt32LE(16)).toBe(0x4e4f534a);
  const doc = JSON.parse(data.subarray(20, 20 + jsonLength).toString("utf8")) as {
    asset: { version: string };
    nodes: Array<{ name: string; children?: number[]; translation?: number[]; rotation?: number[] }>;
    materials: Array<{ name: string }>;
    meshes: Array<{ primitives: Array<{ material: number; indices: number }> }>;
    accessors: Array<{ count: number; componentType: number }>;
    buffers: Array<{ byteLength: number }>;
  };
  const binOffset = 20 + jsonLength;
  expect(binOffset % 4).toBe(0);
  expect(data.readUInt32LE(binOffset + 4)).toBe(0x004e4942);
  expect(data.readUInt32LE(binOffset)).toBe(doc.buffers[0]?.byteLength);
  return doc;
}

const DESCRIPTOR = {
  id: "prop.bench.oak_ts",
  title: "Banc de chêne",
  description: "Banc de place, deux places assises.",
  category: "prop",
  tags: ["bench"],
  biomes: [],
  styleIds: [],
  license: "CC0-1.0",
  author: "verify-claude",
};

describe.skipIf(!PYTHON)("runtime Python du blender-sdk (C8)", () => {
  it("passe sa suite unittest (tests purs + intégration Blender si disponible)", () => {
    const r = runPython(["-m", "unittest", "discover", "-s", "tests"], 900_000);
    const summary = `${r.stderr ?? ""}`.trim().split("\n").slice(-3).join(" | ");
    console.info(`[blender-sdk] Python ${PYTHON?.version} — ${summary}`);
    expect(r.error, String(r.error)).toBeUndefined();
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(r.stderr).toMatch(/\nOK( \(skipped=\d+\))?\s*$/);
  }, 900_000);

  it("décrit ses générateurs conformément aux contrats", () => {
    const r = runPython(["-m", "terraloom_blender.runtime", "--describe"]);
    expect(r.status, r.stderr).toBe(0);
    const d = JSON.parse(r.stdout) as {
      sdkVersion: string;
      pinnedBlenderVersion: string;
      limits: Record<string, number>;
      generators: unknown[];
      references: Record<string, string>;
      standard: { maxTriangles: Record<string, number> };
    };
    // miroir Python d'ASSET_STANDARD (porte G1) : identique au contrat, une entrée par catégorie
    // (--describe trie les clés : on compare les ensembles)
    expect(d.standard).toEqual(ASSET_STANDARD);
    expect(Object.keys(d.standard.maxTriangles).sort()).toEqual([...AssetCategorySchema.options].sort());
    const specs = d.generators.map((g) => GeneratorSpecSchema.parse(g));
    const shape = specs.find((g) => g.id === "core.shape_program");
    const mock = MOCK_GENERATORS.find((g) => g.id === "core.shape_program");
    expect(shape && mock).toBeTruthy();
    for (const key of ["id", "version", "category", "entrypoint", "determinism"] as const) {
      expect(shape?.[key], key).toBe(mock?.[key]);
    }
    const mockOps = (mock?.paramsSchema.properties as Record<string, { maxItems: number }>).ops;
    const ops = (shape?.paramsSchema.properties as Record<string, { maxItems: number }>).ops;
    expect(ops?.maxItems).toBe(mockOps?.maxItems);
    expect(d.limits.maxOps).toBe(mockOps?.maxItems);
    expect(shape?.paramsSchema.required).toEqual(mock?.paramsSchema.required);
    expect(d.pinnedBlenderVersion).toBe(ASSET_STANDARD.blenderVersion.split(" ")[0]);
    expect(d.limits.maxMaterialSlots).toBe(ASSET_STANDARD.maxMaterialSlots);
    expect(d.limits.maxTriangles).toBeGreaterThanOrEqual(Math.max(...Object.values(ASSET_STANDARD.maxTriangles)));
    expect(d.references["core.shape_program"]).toContain("- boolean [Blender]");
  });

  it("produit un bilan conforme aux schémas Zod (sockets, bornes, matériaux)", () => {
    expect(AssetRecipeSchema.parse(BENCH_RECIPE)).toEqual(BENCH_RECIPE);
    const { status, report } = dryRun("bench", BENCH_RECIPE);
    expect(status).toBe(0);
    expect(report.status).toBe("ok");
    expect(report.issues).toEqual([]);
    const build = report.build;
    expect(build?.materialSlots).toEqual(["wood.planks", "metal.iron"]);
    expect(build?.closed).toBe(true);
    expect(build?.bounds.min[1]).toBeCloseTo(0, 12);
    expect(build?.sockets.map((s) => s.id)).toEqual(["seat_left", "seat_right"]);
    expect(build?.sockets[1]?.payload).toEqual({ pose: "sit" });
    // normale [0, 0, -1] (vers la façade) : demi-tour autour de +Y
    expect(build?.sockets[0]?.rotation).toEqual([0, 1, 0, 0]);
    // deux exécutions : bilan identique à l'octet près
    expect(dryRun("bench2", BENCH_RECIPE).report).toEqual(report);
  });

  it("refuse proprement la recette de rejeu simulée des contrats (programme vide)", () => {
    const replay = MOCK_TASKS.find((t) => t.type_id === "asset.verify.replay");
    const payload = TASK_PAYLOAD_SCHEMAS["asset.verify.replay"].parse(replay?.payload);
    const { status, report } = dryRun("replay", payload.recipe);
    expect(status).toBe(3);
    expect(report.status).toBe("invalid");
    expect(report.issues[0]).toMatchObject({ path: "params.ops", code: "program.empty" });
  });

  it("signale une recette invalide par des problèmes au format ContractIssue", () => {
    const broken = { ...BENCH_RECIPE, params: { ops: [{ op: "cilinder", id: "c" }, { op: "box", id: "b", size: [1, 0, 1], material: "wood.planks" }] } };
    const { status, report } = dryRun("broken", broken);
    expect(status).toBe(3);
    expect(report.build).toBeNull();
    expect(report.issues.map((i) => [i.path, i.code])).toEqual([
      ["params.ops[0].op", "op.unknown"],
      ["params.ops[1].size[1]", "field.range"],
    ]);
    expect(report.issues[0]?.message).toContain("« cylinder »");
  });

  it("(C9) produit un rapport, un manifeste et un résultat de tâche conformes aux contrats", () => {
    const { status, report: build, outDir, stderr } = dryRun("asset", BENCH_RECIPE, DESCRIPTOR);
    expect(status, stderr).toBe(0);
    expect(build.status).toBe("ok");
    const report = AssetValidationReportSchema.parse(readJson(join(outDir, "report.json")));
    const manifest = AssetManifestSchema.parse(readJson(join(outDir, "manifest.json")));
    const recipe = AssetRecipeSchema.parse(BENCH_RECIPE);
    // ce que le CLI (C17) soumettra pour une tâche asset.create
    const result = TASK_RESULT_SCHEMAS["asset.create"].parse({ item: manifest, recipe, report });
    expect(result.item.recipe).toEqual(recipe);

    expect(report.passed).toBe(true);
    expect(report.checks.every((c) => c.passed)).toBe(true);
    expect(report.checks.map((c) => c.id)).toEqual(
      expect.arrayContaining(["scale.applied", "pivot.base_center", "tri.budget", "mesh.manifold", "uv.present", "sockets.in_bounds", "material.slots"]),
    );
    expect(report.metrics.triangles).toBeLessThanOrEqual(ASSET_STANDARD.maxTriangles.prop);
    expect(report.metrics.materialSlots).toBe(2);
    expect(report.metrics.uvCoverage).toBeGreaterThanOrEqual(0.99);
    expect(report.metrics.bounds.min[1]).toBe(0); // pivot à la base
    expect(report.metrics.bounds.min[0]).toBeCloseTo(-report.metrics.bounds.max[0], 9);

    expect(manifest.id).toBe(DESCRIPTOR.id);
    expect(manifest.bounds).toEqual(report.metrics.bounds);
    expect(manifest.materialSlots.map((s) => s.slot)).toEqual(["wood.planks", "metal.iron"]);
    expect(manifest.sockets.map((s) => s.id)).toEqual(["seat_left", "seat_right"]);
    expect(manifest.sockets[1]?.payload).toEqual({ pose: "sit" });
    // chaîne stricte : niveaux consécutifs sous leurs plafonds, seuils du standard (un banc simple peut en avoir moins de 4)
    expect(manifest.lods.length).toBeGreaterThanOrEqual(2);
    expect(manifest.lods.map((l) => l.level)).toEqual(manifest.lods.map((_, i) => i));
    expect(manifest.lods.map((l) => l.minScreenHeight)).toEqual(ASSET_STANDARD.lodScreenHeights.slice(0, manifest.lods.length));
    expect(lodChainIssues(manifest)).toEqual([]);
    expect(manifest.imposter).toBeNull();
    expect(manifest.lods[0]?.triangles).toBe(report.metrics.triangles);
    for (let i = 1; i < manifest.lods.length; i++) {
      expect(manifest.lods[i]?.triangles).toBeLessThanOrEqual(manifest.lods[i - 1]?.triangles ?? 0);
    }
    for (const lod of manifest.lods) {
      expect(lod.uri).toBe(`assets/${DESCRIPTOR.id}/v1/lod${lod.level}.glb`);
      const data = readFileSync(join(outDir, `lod${lod.level}.glb`));
      expect(lod.bytes).toBe(data.length);
      expect(lod.sha256).toBe(sha256(data));
      const doc = readGlb(data);
      expect(doc.asset.version).toBe("2.0");
      expect(doc.materials.map((m) => m.name)).toEqual(manifest.materialSlots.map((s) => s.slot));
      const root = doc.nodes[0];
      expect(root?.name).toBe("asset");
      expect((root?.children ?? []).map((i) => doc.nodes[i]?.name)).toEqual(["socket.seat_left", "socket.seat_right"]);
      const sockets = (root?.children ?? []).map((i) => doc.nodes[i]);
      expect(sockets.map((n) => n?.translation)).toEqual(manifest.sockets.map((s) => s.position));
      expect(sockets.map((n) => n?.rotation)).toEqual(manifest.sockets.map((s) => s.rotation));
      const tris = doc.meshes[0]?.primitives.reduce((sum, p) => sum + (doc.accessors[p.indices]?.count ?? 0) / 3, 0);
      expect(tris).toBe(lod.triangles);
    }
    if (manifest.collision.uri) {
      const file = manifest.collision.uri.split("/").pop() ?? "";
      expect(existsSync(join(outDir, file))).toBe(true);
      expect(readGlb(readFileSync(join(outDir, file))).nodes[0]?.name).toBe("collision");
    }
    expect(report.thumbnails).toHaveLength(4);
    for (const thumb of report.thumbnails) {
      expect(readFileSync(join(outDir, thumb)).subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }
    // rejeu (porte G2) : même recette -> même metricsHash, même rapport
    const again = dryRun("asset-again", BENCH_RECIPE, DESCRIPTOR);
    expect(AssetValidationReportSchema.parse(readJson(join(again.outDir, "report.json")))).toEqual(report);
  });

  it("(C9) refuse à la porte G1 une surface ouverte hors végétation, rapport toujours conforme", () => {
    const leaf = {
      ...BENCH_RECIPE,
      params: { ops: [{ op: "plane", id: "leaf", size: [0.4, 0.6], material: "foliage.leaves" }] },
    };
    const { status, report: build, outDir } = dryRun("open", leaf);
    expect(status).toBe(6);
    expect(build.status).toBe("rejected");
    const report = AssetValidationReportSchema.parse(readJson(join(outDir, "report.json")));
    expect(report.passed).toBe(false);
    expect(report.checks.filter((c) => !c.passed).map((c) => c.id)).toEqual(["mesh.closed"]);
    expect(report.metrics.nonManifoldEdges).toBeGreaterThan(0);
    AssetManifestSchema.parse(readJson(join(outDir, "manifest.json")));
    const veg = dryRun("open-veg", leaf, { id: "veg.leaf.card", title: "Feuille", category: "vegetation_ground" });
    expect(veg.status).toBe(0);
    expect(AssetValidationReportSchema.parse(readJson(join(veg.outDir, "report.json"))).passed).toBe(true);
  });
});
