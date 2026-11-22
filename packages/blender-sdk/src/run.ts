/**
 * Lancement du runtime Python du blender-sdk et relecture de ses sorties (jalon C10).
 *
 * Deux moteurs exécutent le MÊME runtime (`python/terraloom_blender/runtime.py`) :
 *   - `blender` : `blender --background --factory-startup --disable-autoexec --python runtime.py -- …`
 *     (usage normal ; biseau et booléen exigent le noyau Blender) ;
 *   - `python`  : `python -I runtime.py --dry-run …` (noyau pur : mêmes fichiers et même
 *     `metricsHash` pour toute recette sans biseau ni booléen — c'est le cas des générateurs
 *     paramétriques ; utile sans Blender, en CI, et pour `--validate` / `--describe`).
 *
 * `runRecipe` :
 *   1. porte G0 locale : la recette contre `AssetRecipeSchema` (champs inconnus refusés), le
 *      descripteur d'asset contre son schéma, AVANT de lancer quoi que ce soit ;
 *   2. écrit recette et descripteur dans un dossier temporaire (supprimé ensuite), lance le
 *      moteur avec un délai maximal (arrêt du processus au-delà) et un `AbortSignal` facultatif ;
 *   3. relit `build.json` (toujours écrit par le runtime) et traduit le code de sortie en erreur
 *      typée — 3 recette invalide, 4 construction impossible, 5 erreur interne — ou en résultat :
 *      0 accepté, 6 refusé par la porte G1 (rapport fourni pour la réparation) ;
 *   4. confronte `report.json` et `manifest.json` aux schémas Zod des contrats, et vérifie la
 *      taille et le SHA-256 de chaque GLB annoncé par le manifeste.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AssetManifestSchema,
  AssetRecipeSchema,
  AssetValidationReportSchema,
  GeneratorSpecSchema,
  SlugSchema,
  TASK_RESULT_SCHEMAS,
  z,
  type AssetManifest,
  type AssetRecipe,
  type AssetValidationReport,
  type TaskResult,
} from "@terraloom/contracts";
import {
  BlenderBridgeError,
  BridgeUsageError,
  BuildFailedError,
  RecipeInvalidError,
  RuntimeCrashError,
  RuntimeOutputError,
  RuntimeSpawnError,
  RuntimeTimeoutError,
  type RuntimeIssue,
} from "./errors";
import { locateBlender, type BlenderLocation, type PythonLocation } from "./locate";

/** Dossier du paquet Python `terraloom_blender`. */
export const PYTHON_ROOT = fileURLToPath(new URL("../python/", import.meta.url));
/** Script lancé par Blender (`--python`) ou par Python. */
export const RUNTIME_SCRIPT = join(PYTHON_ROOT, "terraloom_blender", "runtime.py");

/** Codes de sortie du runtime (voir runtime.py). */
export const RUNTIME_EXIT = { ok: 0, usage: 2, invalid: 3, buildFailed: 4, internal: 5, rejected: 6 } as const;

/** Délai maximal par défaut d'une exécution (un premier lancement à froid de Blender prend ≈ 15 s). */
export const DEFAULT_TIMEOUT_MS = 10 * 60_000;
/** Délai maximal par défaut d'une description ou d'une validation. */
export const DEFAULT_QUICK_TIMEOUT_MS = 2 * 60_000;
/** Octets conservés de la fin de stdout et de stderr. */
const TAIL_BYTES = 64 * 1024;

export type RuntimeEngine = { kind: "blender"; blender: BlenderLocation } | { kind: "python"; python: PythonLocation };

// =====================================================================================
// schémas des fichiers du runtime (formats internes au blender-sdk)
// =====================================================================================

const RuntimeIssueSchema = z.object({
  path: z.string(),
  code: z.string(),
  message: z.string(),
  severity: z.enum(["error", "warning"]),
});

/** `build.json`, écrit par runtime.py à chaque exécution. Champs de diagnostic conservés tels quels. */
export const RuntimeBuildReportSchema = z.object({
  format: z.literal("terraloom.build"),
  formatVersion: z.literal(1),
  sdkVersion: z.string().min(1),
  status: z.enum(["ok", "invalid", "failed", "error", "rejected"]),
  exitCode: z.number().int(),
  runtime: z.object({
    backend: z.enum(["blender", "pure", "unknown"]),
    blenderVersion: z.string().nullable(),
    pinnedBlenderVersion: z.string(),
    python: z.string(),
  }),
  recipe: z.object({ generatorId: SlugSchema, generatorVersion: z.number().int().positive(), seed: z.number().int() }).nullable(),
  issues: z.array(RuntimeIssueSchema),
  build: z.looseObject({ triangles: z.number().int().nonnegative(), vertices: z.number().int().nonnegative() }).nullable(),
  pipeline: z.looseObject({ passed: z.boolean(), metricsHash: z.string(), category: z.string(), assetId: z.string() }).nullable(),
  outputs: z.object({ blend: z.string().nullable(), files: z.array(z.string()) }),
});
export type RuntimeBuildReport = z.infer<typeof RuntimeBuildReportSchema>;

/** Sortie de `--describe`. */
export const RuntimeDescriptionSchema = z.object({
  sdkVersion: z.string().min(1),
  pinnedBlenderVersion: z.string().min(1),
  limits: z.record(z.string(), z.number()),
  standard: z.record(z.string(), z.unknown()),
  generators: z.array(GeneratorSpecSchema),
  references: z.record(z.string(), z.string()),
});
export type RuntimeDescription = z.infer<typeof RuntimeDescriptionSchema>;

const MaterialOverrideSchema = z.strictObject({
  defaultMaterialId: SlugSchema.nullable().optional(),
  tintable: z.boolean().optional(),
});

/**
 * Descripteur d'asset (`--asset`) : champs descriptifs du manifeste choisis par le contributeur ;
 * le reste (bornes, LOD, sockets, proxys, emprise) est mesuré par le runtime.
 */
export const AssetDescriptorSchema = z.strictObject({
  ...AssetManifestSchema.pick({ id: true, title: true, category: true }).shape,
  ...AssetManifestSchema.pick({
    version: true,
    description: true,
    tags: true,
    biomes: true,
    styleIds: true,
    castShadows: true,
    placement: true,
    license: true,
    author: true,
  }).partial().shape,
  /** Par emplacement (classe PBR) : matériau par défaut du catalogue et teinte par instance. */
  materials: z.record(SlugSchema, MaterialOverrideSchema).optional(),
});
export type AssetDescriptor = z.infer<typeof AssetDescriptorSchema>;

// =====================================================================================
// traduction des problèmes Zod (porte G0 locale) au format du runtime
// =====================================================================================

function issuePath(root: string, path: readonly PropertyKey[]): string {
  let out = root;
  for (const key of path) {
    if (typeof key === "number") out += `[${key}]`;
    else out += out ? `.${String(key)}` : String(key);
  }
  return out || root;
}

const MISSING = Symbol("absent");

/** Valeur de l'entrée au chemin d'un problème (MISSING si une clé manque en route). */
function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let cur: unknown = input;
  for (const key of path) {
    if (cur === null || typeof cur !== "object" || !Object.prototype.hasOwnProperty.call(cur, key)) return MISSING;
    cur = (cur as Record<PropertyKey, unknown>)[key];
  }
  return cur;
}

function show(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length <= 60 ? text : `${text.slice(0, 59)}…`;
}

/** Problèmes Zod -> `RuntimeIssue` en français (mêmes codes que le runtime Python). */
export function zodIssues(error: z.ZodError, input: unknown, root = ""): RuntimeIssue[] {
  const out: RuntimeIssue[] = [];
  for (const issue of error.issues) {
    const path = issuePath(root, issue.path);
    const where = path || "valeur";
    switch (issue.code) {
      case "unrecognized_keys":
        for (const key of issue.keys) {
          const p = issuePath(root, [...issue.path, key]);
          out.push({ path: p, code: "field.unknown", message: `${p} : champ inconnu.`, severity: "error" });
        }
        break;
      case "invalid_type": {
        const value = valueAt(input, issue.path);
        out.push(
          value === MISSING
            ? { path, code: "field.missing", message: `${where} : champ obligatoire manquant.`, severity: "error" }
            : { path, code: "field.type", message: `${where} : type ${issue.expected} attendu (reçu : ${show(value)}).`, severity: "error" },
        );
        break;
      }
      case "too_small":
      case "too_big": {
        const bound = issue.code === "too_small" ? issue.minimum : issue.maximum;
        const strict = issue.inclusive === false;
        const op = issue.code === "too_small" ? (strict ? ">" : "≥") : strict ? "<" : "≤";
        const what = issue.origin === "string" ? "longueur" : issue.origin === "array" ? "nombre d'éléments" : "valeur";
        out.push({ path, code: "field.range", message: `${where} : ${what} ${op} ${String(bound)} attendue.`, severity: "error" });
        break;
      }
      case "invalid_value":
        out.push({
          path,
          code: "field.enum",
          message: `${where} : valeur parmi ${issue.values.map((v) => JSON.stringify(v)).join(", ")} attendue.`,
          severity: "error",
        });
        break;
      default:
        out.push({ path, code: issue.code === "invalid_format" ? "field.format" : "field.invalid", message: `${where} : ${issue.message}`, severity: "error" });
    }
  }
  return out;
}

const StrictRecipeSchema = z.strictObject(AssetRecipeSchema.shape);

/** Porte G0 locale de la recette : `AssetRecipeSchema`, champs inconnus refusés. */
export function checkRecipe(recipe: unknown): AssetRecipe {
  const parsed = StrictRecipeSchema.safeParse(recipe);
  if (!parsed.success) {
    const issues = zodIssues(parsed.error, recipe);
    throw new RecipeInvalidError(`recette invalide : ${issues[0]?.message ?? "forme inattendue"}`, issues);
  }
  return parsed.data;
}

/** Porte G0 locale du descripteur d'asset. */
export function checkDescriptor(descriptor: unknown): AssetDescriptor {
  const parsed = AssetDescriptorSchema.safeParse(descriptor);
  if (!parsed.success) {
    const issues = zodIssues(parsed.error, descriptor, "asset");
    throw new RecipeInvalidError(`descripteur d'asset invalide : ${issues[0]?.message ?? "forme inattendue"}`, issues);
  }
  return parsed.data;
}

// =====================================================================================
// lancement d'un processus
// =====================================================================================

export interface SpawnOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Chaque ligne écrite par le processus (stdout et stderr), pour un journal de progression. */
  onOutput?: (line: string, stream: "stdout" | "stderr") => void;
  /** Environnement du processus (défaut : celui du processus courant). */
  env?: NodeJS.ProcessEnv;
}

interface SpawnResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

class Tail {
  private chunks: Buffer[] = [];
  private size = 0;
  private partial = "";

  constructor(
    private readonly stream: "stdout" | "stderr",
    private readonly onLine?: (line: string, stream: "stdout" | "stderr") => void,
  ) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size > TAIL_BYTES && this.chunks.length > 1) {
      this.size -= (this.chunks.shift() as Buffer).length;
    }
    if (this.onLine) {
      const text = this.partial + chunk.toString("utf8");
      const lines = text.split(/\r?\n/);
      this.partial = lines.pop() ?? "";
      for (const line of lines) this.onLine(line, this.stream);
    }
  }

  finish(): string {
    if (this.onLine && this.partial) this.onLine(this.partial, this.stream);
    this.partial = "";
    const all = Buffer.concat(this.chunks);
    return all.subarray(Math.max(0, all.length - TAIL_BYTES)).toString("utf8");
  }
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

/** Commande et arguments complets d'une exécution du runtime par un moteur. */
export function engineCommand(engine: RuntimeEngine, runtimeArgs: readonly string[]): { command: string; args: string[] } {
  if (engine.kind === "blender") {
    const b = engine.blender;
    return {
      command: b.command,
      args: [
        ...b.args,
        "--background",
        "--factory-startup",
        "--disable-autoexec",
        "--python-exit-code",
        String(RUNTIME_EXIT.internal),
        "--python",
        RUNTIME_SCRIPT,
        "--",
        ...runtimeArgs,
      ],
    };
  }
  // -I : ni PYTHONPATH, ni site utilisateur, ni dossier courant ; runtime.py ajoute lui-même son paquet
  return { command: engine.python.command, args: [...engine.python.args, "-I", RUNTIME_SCRIPT, ...runtimeArgs] };
}

function runProcess(command: string, args: readonly string[], options: SpawnOptions): Promise<SpawnResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const signal = options.signal;
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  return new Promise<SpawnResult>((resolvePromise, rejectPromise) => {
    const started = performance.now();
    const env = { ...(options.env ?? process.env), PYTHONIOENCODING: "utf-8", PYTHONDONTWRITEBYTECODE: "1" };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, [...args], { cwd: PYTHON_ROOT, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      rejectPromise(new RuntimeSpawnError(`impossible de lancer « ${command} » : ${(e as Error).message}`, e));
      return;
    }
    const out = new Tail("stdout", options.onOutput);
    const err = new Tail("stderr", options.onOutput);
    child.stdout?.on("data", (c: Buffer) => out.push(c));
    child.stderr?.on("data", (c: Buffer) => err.push(c));
    let settled = false;
    let timedOut = false;
    let aborted = false;
    const kill = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    const onAbort = () => {
      aborted = true;
      kill();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(new RuntimeSpawnError(`impossible de lancer « ${command} » : ${e.message}`, e));
    });
    child.on("close", (code, sig) => {
      if (settled) return;
      settled = true;
      cleanup();
      const stdout = out.finish();
      const stderr = err.finish();
      if (aborted && signal) rejectPromise(abortReason(signal));
      else if (timedOut) rejectPromise(new RuntimeTimeoutError(timeoutMs, stderr.slice(-4000)));
      else resolvePromise({ code, signal: sig, stdout, stderr, durationMs: performance.now() - started });
    });
  });
}

// =====================================================================================
// exécution d'une recette
// =====================================================================================

export interface RunRecipeOptions extends SpawnOptions {
  /** Dossier de sortie : créé s'il manque ; il doit être vide (sinon `BridgeUsageError`). */
  outDir: string;
  /** Moteur ; défaut : Blender localisé par `locateBlender()`. */
  engine?: RuntimeEngine;
  /** Champs descriptifs du manifeste ; sans lui, identifiant local et catégorie du générateur. */
  descriptor?: AssetDescriptor;
  /** S'arrêter à la scène construite (interpréteur seul, sans pipeline). */
  buildOnly?: boolean;
  /** Vignettes (défaut : oui) et leur côté en pixels (32 à 2048, défaut 512). */
  thumbnails?: boolean;
  thumbnailSize?: number;
  /** Blender seulement : enregistrer aussi `asset.blend`. */
  saveBlend?: boolean;
  /** Blender seulement : relevé de la scène construite dans `build.json`. */
  sceneReport?: boolean;
}

export interface RuntimeFile {
  name: string;
  path: string;
  bytes: number;
}

export interface RecipeRunResult {
  /** "ok" : porte G1 passée (ou construction seule réussie) ; "rejected" : refusé par G1. */
  status: "ok" | "rejected";
  passed: boolean;
  engine: RuntimeEngine["kind"];
  /** Version de Blender qui a construit l'asset (null avec le moteur pur). */
  blenderVersion: string | null;
  sdkVersion: string;
  recipe: AssetRecipe;
  build: RuntimeBuildReport;
  /** `AssetValidationReport` (null avec `buildOnly`). */
  report: AssetValidationReport | null;
  /** `AssetManifest` (null avec `buildOnly`). */
  manifest: AssetManifest | null;
  /** Tous les problèmes du runtime (refus de la porte G1 compris), erreurs d'abord. */
  issues: RuntimeIssue[];
  outDir: string;
  files: RuntimeFile[];
  durationMs: number;
  stdout: string;
  stderr: string;
}

const tailOf = (text: string) => text.slice(-4000);

function readJsonFile(path: string, name: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw new RuntimeOutputError(name, `fichier illisible (${(e as Error).message}).`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    throw new RuntimeOutputError(name, `JSON invalide (${(e as Error).message}).`);
  }
}

function parseOutput<T>(schema: z.ZodType<T>, value: unknown, name: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issues = zodIssues(parsed.error, value, name.replace(/\.json$/, ""));
    throw new RuntimeOutputError(name, `non conforme à son schéma : ${issues[0]?.message ?? "forme inattendue"}`, issues);
  }
  return parsed.data;
}

function prepareOutDir(outDir: string): string {
  const dir = resolve(outDir);
  if (existsSync(dir)) {
    if (!statSync(dir).isDirectory()) throw new BridgeUsageError(`le dossier de sortie « ${dir} » est un fichier.`);
    if (readdirSync(dir).length) throw new BridgeUsageError(`le dossier de sortie « ${dir} » n'est pas vide : donnez un dossier neuf.`);
  } else {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Taille et SHA-256 des fichiers référencés par le manifeste (LOD et collision). */
function verifyManifestFiles(manifest: AssetManifest, outDir: string): void {
  for (const lod of manifest.lods) {
    const name = lod.uri.split("/").pop() ?? lod.uri;
    const path = join(outDir, name);
    if (!existsSync(path)) throw new RuntimeOutputError("manifest.json", `LOD ${lod.level} : fichier « ${name} » absent.`);
    const data = readFileSync(path);
    if (lod.bytes !== null && lod.bytes !== data.length) {
      throw new RuntimeOutputError("manifest.json", `LOD ${lod.level} : ${data.length} octets au lieu des ${lod.bytes} annoncés.`);
    }
    if (lod.sha256 !== null && lod.sha256 !== sha256(data)) {
      throw new RuntimeOutputError("manifest.json", `LOD ${lod.level} : SHA-256 différent de celui annoncé.`);
    }
  }
  if (manifest.collision.uri) {
    const name = manifest.collision.uri.split("/").pop() ?? manifest.collision.uri;
    if (!existsSync(join(outDir, name))) throw new RuntimeOutputError("manifest.json", `collision : fichier « ${name} » absent.`);
  }
}

function runtimeFlags(options: RunRecipeOptions, engine: RuntimeEngine, descriptorPath: string | null): string[] {
  const flags: string[] = engine.kind === "python" ? ["--dry-run"] : [];
  if (options.buildOnly) {
    if (descriptorPath || options.thumbnails === false || options.thumbnailSize !== undefined) {
      throw new BridgeUsageError("buildOnly exclut descriptor, thumbnails et thumbnailSize (aucun pipeline).");
    }
    flags.push("--build-only");
  } else {
    if (descriptorPath) flags.push("--asset", descriptorPath);
    if (options.thumbnails === false) flags.push("--no-thumbnails");
    if (options.thumbnailSize !== undefined) {
      const size = options.thumbnailSize;
      if (!Number.isInteger(size) || size < 32 || size > 2048) throw new BridgeUsageError(`thumbnailSize : entier de 32 à 2048 attendu (reçu : ${size}).`);
      flags.push("--thumbnail-size", String(size));
    }
  }
  if (options.saveBlend || options.sceneReport) {
    if (engine.kind !== "blender") throw new BridgeUsageError("saveBlend et sceneReport demandent le moteur Blender.");
    if (options.saveBlend) flags.push("--save-blend");
    if (options.sceneReport) flags.push("--scene-report");
  }
  return flags;
}

function sortIssues(issues: readonly RuntimeIssue[]): RuntimeIssue[] {
  return [...issues.filter((i) => i.severity === "error"), ...issues.filter((i) => i.severity !== "error")];
}

/**
 * Construit un asset depuis sa recette. Lève une erreur typée (`BlenderBridgeError`) sauf pour un
 * asset construit : accepté (`status: "ok"`) ou refusé par la porte G1 (`status: "rejected"`).
 */
export async function runRecipe(recipe: unknown, options: RunRecipeOptions): Promise<RecipeRunResult> {
  const checked = checkRecipe(recipe);
  const descriptor = options.descriptor === undefined ? undefined : checkDescriptor(options.descriptor);
  const engine: RuntimeEngine = options.engine ?? { kind: "blender", blender: locateBlender() };
  // contrôle des options avant toute écriture
  runtimeFlags(options, engine, descriptor ? "descriptor" : null);
  const outDir = prepareOutDir(options.outDir);
  const inputDir = mkdtempSync(join(tmpdir(), "terraloom-run-"));
  try {
    const recipePath = join(inputDir, "recipe.json");
    writeFileSync(recipePath, JSON.stringify(checked), "utf8");
    let descriptorPath: string | null = null;
    if (descriptor) {
      descriptorPath = join(inputDir, "asset.json");
      writeFileSync(descriptorPath, JSON.stringify(descriptor), "utf8");
    }
    const { command, args } = engineCommand(engine, [recipePath, outDir, ...runtimeFlags(options, engine, descriptorPath)]);
    const proc = await runProcess(command, args, options);
    return interpret(proc, checked, engine, outDir, options.buildOnly === true);
  } finally {
    rmSync(inputDir, { recursive: true, force: true });
  }
}

function interpret(proc: SpawnResult, recipe: AssetRecipe, engine: RuntimeEngine, outDir: string, buildOnly: boolean): RecipeRunResult {
  const buildPath = join(outDir, "build.json");
  if (!existsSync(buildPath)) {
    const why = proc.code === RUNTIME_EXIT.usage ? "erreur d'usage du runtime" : "le runtime s'est arrêté sans écrire build.json";
    throw new RuntimeCrashError(`${why} (code ${proc.code ?? proc.signal ?? "?"}).`, proc.code, proc.signal, tailOf(proc.stderr));
  }
  const build = parseOutput(RuntimeBuildReportSchema, readJsonFile(buildPath, "build.json"), "build.json");
  const issues = sortIssues(build.issues);
  if (proc.code !== build.exitCode) {
    throw new RuntimeCrashError(
      `code de sortie ${proc.code ?? proc.signal ?? "?"} alors que build.json annonce ${build.exitCode} (« ${build.status} ») : le moteur s'est arrêté anormalement.`,
      proc.code,
      proc.signal,
      tailOf(proc.stderr),
      issues,
    );
  }
  const first = issues.find((i) => i.severity === "error")?.message;
  switch (build.exitCode) {
    case RUNTIME_EXIT.invalid:
      throw new RecipeInvalidError(`recette refusée : ${first ?? "problème non précisé"}`, issues);
    case RUNTIME_EXIT.buildFailed:
      throw new BuildFailedError(`construction impossible : ${first ?? "problème non précisé"}`, issues);
    case RUNTIME_EXIT.ok:
    case RUNTIME_EXIT.rejected:
      break;
    default:
      throw new RuntimeCrashError(`le runtime a échoué (code ${build.exitCode}) : ${first ?? "erreur interne"}`, proc.code, proc.signal, tailOf(proc.stderr), issues);
  }
  const files: RuntimeFile[] = [{ name: "build.json", path: buildPath, bytes: statSync(buildPath).size }];
  for (const name of build.outputs.files) {
    const path = join(outDir, name);
    if (!existsSync(path)) throw new RuntimeOutputError("build.json", `le fichier annoncé « ${name} » est absent.`);
    files.push({ name, path, bytes: statSync(path).size });
  }
  if (build.outputs.blend) {
    const path = join(outDir, build.outputs.blend);
    if (existsSync(path)) files.push({ name: build.outputs.blend, path, bytes: statSync(path).size });
  }
  let report: AssetValidationReport | null = null;
  let manifest: AssetManifest | null = null;
  if (!buildOnly) {
    report = parseOutput(AssetValidationReportSchema, readJsonFile(join(outDir, "report.json"), "report.json"), "report.json");
    manifest = parseOutput(AssetManifestSchema, readJsonFile(join(outDir, "manifest.json"), "manifest.json"), "manifest.json");
    verifyManifestFiles(manifest, outDir);
    if (report.passed !== (build.exitCode === RUNTIME_EXIT.ok)) {
      throw new RuntimeOutputError("report.json", `passed = ${report.passed} contredit le code de sortie ${build.exitCode}.`);
    }
  }
  const passed = build.exitCode === RUNTIME_EXIT.ok;
  return {
    status: passed ? "ok" : "rejected",
    passed,
    engine: engine.kind,
    blenderVersion: build.runtime.blenderVersion,
    sdkVersion: build.sdkVersion,
    recipe,
    build,
    report,
    manifest,
    issues,
    outDir,
    files,
    durationMs: proc.durationMs,
    stdout: tailOf(proc.stdout),
    stderr: tailOf(proc.stderr),
  };
}

/**
 * Résultat d'une tâche `asset.create` (`TASK_RESULT_SCHEMAS["asset.create"]`), validé AVANT envoi.
 * Lève `BlenderBridgeError` si l'asset a été refusé par la porte G1 ou construit sans pipeline.
 */
export function assetCreateResult(run: RecipeRunResult): TaskResult<"asset.create"> {
  if (!run.passed || !run.manifest || !run.report) {
    throw new BlenderBridgeError(
      "runtime.output_invalid",
      run.passed ? "asset construit sans pipeline (buildOnly) : aucun manifeste à soumettre." : "asset refusé par la porte G1 : rien à soumettre.",
      run.issues,
    );
  }
  return TASK_RESULT_SCHEMAS["asset.create"].parse({ item: run.manifest, recipe: run.recipe, report: run.report });
}

// =====================================================================================
// description et validation sans construction
// =====================================================================================

export interface QuickOptions extends Omit<SpawnOptions, "timeoutMs"> {
  engine: RuntimeEngine;
  timeoutMs?: number;
}

/** Description du runtime : version du SDK, limites, standard d'asset, générateurs et aide-mémoire. */
export async function describeRuntime(options: QuickOptions): Promise<RuntimeDescription> {
  const dir = mkdtempSync(join(tmpdir(), "terraloom-describe-"));
  try {
    const out = join(dir, "describe.json");
    const { command, args } = engineCommand(options.engine, ["--describe", out]);
    const proc = await runProcess(command, args, { ...options, timeoutMs: options.timeoutMs ?? DEFAULT_QUICK_TIMEOUT_MS });
    if (proc.code !== RUNTIME_EXIT.ok || !existsSync(out)) {
      throw new RuntimeCrashError(`--describe a échoué (code ${proc.code ?? proc.signal ?? "?"}).`, proc.code, proc.signal, tailOf(proc.stderr));
    }
    return parseOutput(RuntimeDescriptionSchema, readJsonFile(out, "describe.json"), "describe.json");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const ValidateOutputSchema = z.object({ status: z.enum(["ok", "invalid"]), issues: z.array(RuntimeIssueSchema) });

/** Extrait le document JSON écrit par le runtime sur stdout (Blender y ajoute ses propres lignes). */
function jsonFromStdout(stdout: string): unknown {
  const lines = stdout.split(/\r?\n/);
  const start = lines.findIndex((l) => l === "{");
  let end = -1;
  for (let i = lines.length - 1; i > start; i--) {
    if (lines[i] === "}") {
      end = i;
      break;
    }
  }
  if (start < 0 || end < 0) throw new RuntimeOutputError("stdout", "aucun document JSON trouvé.");
  try {
    return JSON.parse(lines.slice(start, end + 1).join("\n")) as unknown;
  } catch (e) {
    throw new RuntimeOutputError("stdout", `JSON invalide (${(e as Error).message}).`);
  }
}

export interface RecipeValidation {
  ok: boolean;
  recipe: AssetRecipe | null;
  issues: RuntimeIssue[];
}

/**
 * Validation complète d'une recette SANS construction : porte G0 du pont, puis validateur du
 * générateur dans le runtime (`--validate` : champs, budgets, cycle de vie des parties…).
 */
export async function validateRecipe(recipe: unknown, options: QuickOptions): Promise<RecipeValidation> {
  let checked: AssetRecipe;
  try {
    checked = checkRecipe(recipe);
  } catch (e) {
    if (e instanceof RecipeInvalidError) return { ok: false, recipe: null, issues: [...e.issues] };
    throw e;
  }
  const dir = mkdtempSync(join(tmpdir(), "terraloom-validate-"));
  try {
    const path = join(dir, "recipe.json");
    writeFileSync(path, JSON.stringify(checked), "utf8");
    const { command, args } = engineCommand(options.engine, ["--validate", path]);
    const proc = await runProcess(command, args, { ...options, timeoutMs: options.timeoutMs ?? DEFAULT_QUICK_TIMEOUT_MS });
    if (proc.code !== RUNTIME_EXIT.ok && proc.code !== RUNTIME_EXIT.invalid) {
      throw new RuntimeCrashError(`--validate a échoué (code ${proc.code ?? proc.signal ?? "?"}).`, proc.code, proc.signal, tailOf(proc.stderr));
    }
    const out = parseOutput(ValidateOutputSchema, jsonFromStdout(proc.stdout), "validate.json");
    const ok = out.status === "ok" && proc.code === RUNTIME_EXIT.ok;
    return { ok, recipe: checked, issues: sortIssues(out.issues) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
