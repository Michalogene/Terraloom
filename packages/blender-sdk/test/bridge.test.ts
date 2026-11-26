/**
 * Pont TypeScript du blender-sdk (jalon C10).
 *
 *  1. localisation de Blender et de Python sur Windows, macOS et Linux SIMULÉS (système de
 *     fichiers et environnement injectés) : variable d'environnement, PATH, emplacements usuels,
 *     préférence pour la version épinglée, erreurs typées avec la liste des emplacements examinés ;
 *  2. porte G0 locale (recette et descripteur) : problèmes en français, aucun processus lancé ;
 *  3. gestion du processus avec un FAUX moteur (Node) : ligne de commande exacte des deux moteurs,
 *     fichiers d'entrée temporaires supprimés, codes de sortie traduits en erreurs typées, délai
 *     maximal, annulation, sorties illisibles ou falsifiées détectées ;
 *  4. moteur Python réel (si Python ≥ 3.10) : description des générateurs contre les contrats,
 *     arbre, rocher et flèche de calibration construits, rapport / manifeste / résultat de tâche
 *     conformes, axes de la flèche relus dans le GLB, `metricsHash` reproductible ;
 *  5. Blender réel (si trouvé ; `TERRALOOM_SKIP_BLENDER=1` pour l'ignorer) : mêmes `metricsHash`
 *     qu'en Python pur, délai maximal sur un vrai processus, description et validation.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ASSET_STANDARD,
  AssetManifestSchema,
  AssetValidationReportSchema,
  GeneratorSpecSchema,
  TASK_RESULT_SCHEMAS,
  type AssetRecipe,
  lodChainIssues,
} from "@terraloom/contracts";
import { MOCK_GENERATORS } from "@terraloom/contracts/mocks";
import {
  assetCreateResult,
  BLENDER_SDK_VERSION,
  BlenderBridgeError,
  BlenderNotFoundError,
  BridgeUsageError,
  BuildFailedError,
  bundledPythonPaths,
  CALIBRATION_ARMS_M,
  CALIBRATION_DESCRIPTOR,
  CALIBRATION_EXPECTED,
  CALIBRATION_MATERIALS,
  CALIBRATION_RECIPE,
  checkDescriptor,
  checkRecipe,
  describeRuntime,
  engineCommand,
  findBlender,
  findPython,
  FOUNDING_GENERATOR_IDS,
  locateBlender,
  locatePython,
  PINNED_BLENDER_VERSION,
  PythonNotFoundError,
  RecipeInvalidError,
  runRecipe,
  RUNTIME_SCRIPT,
  RuntimeCrashError,
  RuntimeOutputError,
  RuntimeSpawnError,
  RuntimeTimeoutError,
  standardBlenderPaths,
  validateRecipe,
  versionFromPath,
  withProbedVersion,
  type AssetDescriptor,
  type BlenderLocation,
  type LocateFs,
  type RecipeRunResult,
  type RuntimeEngine,
} from "../src/index";

const tmp = mkdtempSync(join(tmpdir(), "tl-c10-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let dirCounter = 0;
const freshDir = (name: string) => join(tmp, `${name}-${++dirCounter}`);

/** Système de fichiers simulé : `files` = exécutables existants (chemins complets). */
function fakeFs(files: string[], path: typeof posix | typeof win32): LocateFs {
  const norm = (p: string) => (path === win32 ? p.toLowerCase().replace(/\//g, "\\") : p);
  const set = new Set(files.map(norm));
  const dirs = new Set<string>();
  for (const f of files) {
    let d = path.dirname(f);
    while (d && path.dirname(d) !== d) {
      dirs.add(norm(d));
      d = path.dirname(d);
    }
    dirs.add(norm(d));
  }
  return {
    isFile: (p) => set.has(norm(p)),
    isDirectory: (p) => dirs.has(norm(p)),
    list: (p) => {
      const base = norm(p);
      const out = new Set<string>();
      for (const f of files) {
        const n = norm(f);
        if (!n.startsWith(base + (path === win32 ? "\\" : "/"))) continue;
        const rest = f.slice(p.length + 1);
        const first = rest.split(/[\\/]/)[0];
        if (first) out.add(first);
      }
      return [...out];
    },
  };
}

// =====================================================================================
// 1. localisation
// =====================================================================================

describe("localisation de Blender (systèmes simulés)", () => {
  const WIN_ENV = { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\ana\\AppData\\Local" };
  const win = (files: string[], env: Record<string, string> = {}) => ({
    platform: "win32" as const,
    env: { ...WIN_ENV, ...env },
    home: "C:\\Users\\ana",
    fs: fakeFs(files, win32),
  });

  it("lit la version dans les chemins usuels", () => {
    expect(versionFromPath("C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe")).toBe("4.5");
    expect(versionFromPath("/opt/blender-4.2.3-linux-x64/blender")).toBe("4.2");
    expect(versionFromPath("/Applications/Blender 5.2.app/Contents/MacOS/Blender")).toBe("5.2");
    expect(versionFromPath("/usr/bin/blender")).toBeNull();
    expect(PINNED_BLENDER_VERSION).toBe(ASSET_STANDARD.blenderVersion.split(" ")[0]);
  });

  it("TERRALOOM_BLENDER : exécutable, dossier, paquet .app ; une valeur invalide est une erreur", () => {
    const exe = "D:\\Outils\\Blender 4.5\\blender.exe";
    expect(locateBlender(win([exe], { TERRALOOM_BLENDER: exe }))).toEqual({ command: exe, args: [], source: "env", version: "4.5", pinned: true });
    expect(locateBlender(win([exe], { TERRALOOM_BLENDER: "D:\\Outils\\Blender 4.5" })).command).toBe(exe);
    // casse de la variable indifférente sous Windows
    expect(locateBlender(win([exe], { terraloom_blender: exe })).source).toBe("env");
    const app = "/Applications/Blender.app/Contents/MacOS/Blender";
    const mac = { platform: "darwin" as const, env: { TERRALOOM_BLENDER: "/Applications/Blender.app" }, home: "/Users/ana", fs: fakeFs([app], posix) };
    expect(locateBlender(mac)).toMatchObject({ command: app, source: "env", version: null, pinned: null });
    // une installation usuelle existe, mais la configuration explicite ne l'écrase pas en silence
    const installed = "C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe";
    let error: unknown;
    try {
      locateBlender(win([installed], { TERRALOOM_BLENDER: "D:\\absent\\blender.exe" }));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(BlenderNotFoundError);
    expect(error).toMatchObject({ code: "blender.env_invalid", searched: ["D:\\absent\\blender.exe"] });
    expect(() => findBlender(win([installed], { TERRALOOM_BLENDER: "D:\\absent\\blender.exe" }))).toThrow(BlenderNotFoundError);
  });

  it("PATH : premier exécutable trouvé (.exe ou .com sous Windows, jamais un script .bat)", () => {
    const bat = "C:\\scripts\\blender.bat";
    const exe = "C:\\tools\\blender\\blender.exe";
    const loc = locateBlender(win([bat, exe], { Path: 'C:\\scripts;"C:\\tools\\blender"' }));
    expect(loc).toMatchObject({ command: exe, source: "path" });
    const linux = { platform: "linux" as const, env: { PATH: "/usr/local/sbin:/home/ana/bin" }, home: "/home/ana", fs: fakeFs(["/home/ana/bin/blender", "/usr/bin/blender"], posix) };
    expect(locateBlender(linux)).toMatchObject({ command: "/home/ana/bin/blender", source: "path" });
  });

  it("Windows : préfère la version épinglée, sinon la plus récente", () => {
    const pf = "C:\\Program Files\\Blender Foundation";
    const all = [`${pf}\\Blender 4.2\\blender.exe`, `${pf}\\Blender 4.5\\blender.exe`, `${pf}\\Blender 5.2\\blender.exe`];
    expect(locateBlender(win(all))).toMatchObject({ command: all[1], source: "standard", version: "4.5", pinned: true });
    expect(locateBlender(win([all[0] as string, all[2] as string]))).toMatchObject({ command: all[2], version: "5.2", pinned: false });
    const steam = "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Blender\\blender.exe";
    expect(locateBlender(win([steam]))).toMatchObject({ command: steam, version: null, pinned: null });
    const local = "C:\\Users\\ana\\AppData\\Local\\Programs\\Blender Foundation\\Blender 4.5\\blender.exe";
    expect(locateBlender(win([local])).command).toBe(local);
    const scoop = "C:\\Users\\ana\\scoop\\apps\\blender\\current\\blender.exe";
    expect(locateBlender(win([scoop])).command).toBe(scoop);
  });

  it("macOS et Linux : applications, Flatpak, archives dans /opt", () => {
    const apps = ["/Applications/Blender.app/Contents/MacOS/Blender", "/Applications/Blender 4.5.app/Contents/MacOS/Blender"];
    const mac = { platform: "darwin" as const, env: {}, home: "/Users/ana", fs: fakeFs(apps, posix) };
    expect(locateBlender(mac)).toMatchObject({ command: apps[1], version: "4.5", pinned: true });
    const flatpak = "/var/lib/flatpak/exports/bin/org.blender.Blender";
    const linux = (files: string[]) => ({ platform: "linux" as const, env: { PATH: "/usr/sbin" }, home: "/home/ana", fs: fakeFs(files, posix) });
    expect(locateBlender(linux([flatpak]))).toMatchObject({ command: flatpak, source: "standard" });
    const opt = ["/opt/blender-4.5.1-linux-x64/blender", "/opt/blender-5.2.0-linux-x64/blender"];
    expect(locateBlender(linux([flatpak, ...opt])).command).toBe(opt[0]);
    expect(standardBlenderPaths(linux([]))).toEqual(expect.arrayContaining(["/usr/bin/blender", "/snap/bin/blender", flatpak]));
  });

  it("rien trouvé : BlenderNotFoundError avec les emplacements examinés, findBlender -> null", () => {
    const empty = win([], { Path: "C:\\Windows" });
    let error: unknown;
    try {
      locateBlender(empty);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(BlenderNotFoundError);
    const e = error as BlenderNotFoundError;
    expect(e.code).toBe("blender.not_found");
    expect(e.searched).toEqual(expect.arrayContaining(["C:\\Windows\\blender.exe", "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Blender\\blender.exe"]));
    expect(e.message).toContain("TERRALOOM_BLENDER");
    expect(e).toBeInstanceOf(BlenderBridgeError);
    expect(findBlender(empty)).toBeNull();
  });
});

describe("localisation de Python (moteur pur)", () => {
  const blender: BlenderLocation = { command: "C:\\B\\Blender 4.5\\blender.exe", args: [], source: "standard", version: "4.5", pinned: true };
  const versions: Record<string, string | null> = {};
  const probe = (command: string, args: readonly string[]) => versions[[command, ...args].join(" ")] ?? null;

  it("TERRALOOM_PYTHON, puis python / py -3 / python3, puis le Python embarqué de Blender", () => {
    versions["C:\\Py\\python.exe"] = "3.11.9";
    expect(locatePython({ platform: "win32", env: { TERRALOOM_PYTHON: "C:\\Py\\python.exe" }, probe })).toEqual({
      command: "C:\\Py\\python.exe",
      args: [],
      source: "env",
      version: "3.11.9",
    });
    versions["python"] = "3.9.2"; // trop ancien : ignoré
    versions["py -3"] = "3.12.1";
    expect(locatePython({ platform: "win32", env: {}, probe })).toMatchObject({ command: "py", args: ["-3"], source: "path", version: "3.12.1" });
    delete versions["py -3"];
    const bundled = "C:\\B\\Blender 4.5\\4.5\\python\\bin\\python.exe";
    versions[bundled] = "3.11.11";
    const fs = fakeFs([blender.command, bundled], win32);
    expect(locatePython({ platform: "win32", env: {}, probe, blender, fs })).toMatchObject({ command: bundled, source: "blender" });
    expect(findPython({ platform: "win32", env: {}, probe, fs })).toBeNull();
  });

  it("une configuration explicite trop ancienne est une erreur typée", () => {
    versions["/usr/bin/python3.8"] = "3.8.10";
    let error: unknown;
    try {
      locatePython({ platform: "linux", env: { TERRALOOM_PYTHON: "/usr/bin/python3.8" }, probe });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(PythonNotFoundError);
    expect(error).toMatchObject({ code: "python.env_invalid" });
    expect((error as Error).message).toContain("3.8.10");
  });

  it("Python embarqué : dossiers de version, du plus récent au plus ancien (Linux, macOS)", () => {
    const linuxBlender: BlenderLocation = { command: "/opt/blender-4.5.1/blender", args: [], source: "standard", version: "4.5", pinned: true };
    const files = ["/opt/blender-4.5.1/blender", "/opt/blender-4.5.1/4.5/python/bin/python3.11", "/opt/blender-4.5.1/4.5/python/bin/python3"];
    expect(bundledPythonPaths(linuxBlender, { platform: "linux", fs: fakeFs(files, posix) })).toEqual([
      "/opt/blender-4.5.1/4.5/python/bin/python3.11",
      "/opt/blender-4.5.1/4.5/python/bin/python3",
    ]);
    const app = "/Applications/Blender.app/Contents/MacOS/Blender";
    const macFiles = [app, "/Applications/Blender.app/Contents/Resources/4.5/python/bin/python3.11"];
    const macBlender: BlenderLocation = { command: app, args: [], source: "standard", version: null, pinned: null };
    expect(bundledPythonPaths(macBlender, { platform: "darwin", fs: fakeFs(macFiles, posix) })).toEqual([
      "/Applications/Blender.app/Contents/Resources/4.5/python/bin/python3.11",
    ]);
  });
});

// =====================================================================================
// 2. porte G0 locale
// =====================================================================================

const TREE_RECIPE: AssetRecipe = { recipeVersion: 1, generatorId: "veg.tree_broadleaf", generatorVersion: 1, seed: 11, params: {} };
const ROCK_RECIPE: AssetRecipe = {
  recipeVersion: 1,
  generatorId: "geo.rock",
  generatorVersion: 1,
  seed: 7,
  params: { widthM: 2.4, heightM: 1.1, depthM: 1.7, moss: 0.6, angularity: 0.8 },
};
const NOWHERE: RuntimeEngine = { kind: "python", python: { command: "terraloom-moteur-inexistant", args: [], source: "env", version: "3.12.0" } };

describe("porte G0 locale", () => {
  it("refuse une recette mal formée avec des problèmes en français, sans lancer de processus", async () => {
    const bad = { recipeVersion: 2, generatorId: "Veg Tree", seed: -1, params: {}, extra: true };
    let error: unknown;
    try {
      await runRecipe(bad, { outDir: freshDir("g0"), engine: NOWHERE });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(RecipeInvalidError);
    const issues = (error as RecipeInvalidError).issues.map((i) => [i.path, i.code]);
    expect(issues).toEqual(
      expect.arrayContaining([
        ["recipeVersion", "field.enum"],
        ["generatorId", "field.format"],
        ["generatorVersion", "field.missing"],
        ["seed", "field.range"],
        ["extra", "field.unknown"],
      ]),
    );
    const slug = (error as RecipeInvalidError).issues.find((i) => i.path === "generatorId");
    expect(slug?.message).toContain("slug invalide");
    expect(checkRecipe(TREE_RECIPE)).toEqual(TREE_RECIPE);
    const typed = (() => {
      try {
        checkRecipe({ ...TREE_RECIPE, seed: "12" });
      } catch (e) {
        return e as RecipeInvalidError;
      }
      return null;
    })();
    expect(typed?.issues[0]).toMatchObject({ path: "seed", code: "field.type" });
    expect(typed?.issues[0]?.message).toContain('(reçu : "12")');
  });

  it("refuse un descripteur d'asset invalide", () => {
    expect(checkDescriptor(CALIBRATION_DESCRIPTOR)).toEqual(CALIBRATION_DESCRIPTOR);
    let error: unknown;
    try {
      checkDescriptor({ id: "x", title: "", category: "tree", couleur: "rouge" });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(RecipeInvalidError);
    expect((error as RecipeInvalidError).issues.map((i) => i.path).sort()).toEqual(["asset.category", "asset.couleur", "asset.id", "asset.title"]);
  });

  it("refuse les options incompatibles avant d'écrire quoi que ce soit", async () => {
    const used = freshDir("used");
    mkdirSync(used);
    writeFileSync(join(used, "vieux.txt"), "x");
    await expect(runRecipe(TREE_RECIPE, { outDir: used, engine: NOWHERE })).rejects.toBeInstanceOf(BridgeUsageError);
    const fresh = freshDir("opts");
    await expect(runRecipe(TREE_RECIPE, { outDir: fresh, engine: NOWHERE, buildOnly: true, thumbnails: false })).rejects.toThrow(/buildOnly/);
    await expect(runRecipe(TREE_RECIPE, { outDir: fresh, engine: NOWHERE, saveBlend: true })).rejects.toThrow(/Blender/);
    await expect(runRecipe(TREE_RECIPE, { outDir: fresh, engine: NOWHERE, thumbnailSize: 16 })).rejects.toThrow(/thumbnailSize/);
    expect(existsSync(fresh)).toBe(false);
  });
});

// =====================================================================================
// 3. gestion du processus (faux moteur)
// =====================================================================================

const FAKE = join(tmp, "fake-runtime.mjs");
writeFileSync(
  FAKE,
  `import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
const mode = process.env.FAKE_MODE ?? "ok";
let script = argv.includes("--") ? argv.slice(argv.indexOf("--") + 1) : argv.slice(argv.findIndex((a) => a.endsWith("runtime.py")) + 1);
const positional = [];
for (let i = 0; i < script.length; i++) {
  if (script[i] === "--asset" || script[i] === "--thumbnail-size") { i++; continue; }
  if (!script[i].startsWith("--")) positional.push(script[i]);
}
const [recipePath, outDir] = positional;
const assetPath = script.includes("--asset") ? script[script.indexOf("--asset") + 1] : null;
if (process.env.FAKE_LOG) {
  writeFileSync(process.env.FAKE_LOG, JSON.stringify({
    argv, recipePath, cwd: process.cwd(), io: process.env.PYTHONIOENCODING,
    recipe: JSON.parse(readFileSync(recipePath, "utf8")),
    asset: assetPath ? JSON.parse(readFileSync(assetPath, "utf8")) : null,
  }));
}
console.log("faux runtime : ligne 1");
console.error("faux runtime : ligne 2");
const build = (status, exitCode, issues = [], files = []) => ({
  format: "terraloom.build", formatVersion: 1, sdkVersion: "0.3.0", status, exitCode,
  runtime: { backend: "pure", blenderVersion: null, pinnedBlenderVersion: "4.5", python: "3.12.0" },
  recipe: { generatorId: "veg.tree_broadleaf", generatorVersion: 1, seed: 1 }, issues,
  build: null, pipeline: null, outputs: { blend: null, files },
});
const write = (b) => writeFileSync(join(outDir, "build.json"), JSON.stringify(b));
const issue = (code, message) => ({ path: "params.heightM", code, message, severity: "error" });
switch (mode) {
  case "sleep": setInterval(() => {}, 1000); break;
  case "crash": process.exit(5);
  case "mismatch": write(build("ok", 0)); process.exit(1);
  case "invalid": write(build("invalid", 3, [issue("field.range", "params.heightM : doit être ≤ 30.")])); process.exit(3);
  case "failed": write(build("failed", 4, [issue("budget.triangles", "trop de triangles.")])); process.exit(4);
  case "internal": write(build("error", 5, [issue("runtime.internal", "erreur interne du runtime : KeyError.")])); process.exit(5);
  case "garbage": writeFileSync(join(outDir, "build.json"), "pas du JSON"); process.exit(0);
  case "copy": {
    cpSync(process.env.FAKE_SOURCE, outDir, { recursive: true });
    const tamper = process.env.FAKE_TAMPER;
    if (tamper === "lod") { const p = join(outDir, "lod1.glb"); const d = readFileSync(p); d[d.length - 1] ^= 0xff; writeFileSync(p, d); }
    if (tamper === "report") writeFileSync(join(outDir, "report.json"), JSON.stringify({ passed: true }));
    if (tamper === "missing") rmSync(join(outDir, "lod1.glb"));
    process.exit(Number(process.env.FAKE_EXIT ?? 0));
  }
  default: write(build("ok", 0)); process.exit(0);
}
`,
  "utf8",
);

const fakePython: RuntimeEngine = { kind: "python", python: { command: process.execPath, args: [FAKE], source: "env", version: "3.12.0" } };
const fakeBlender: RuntimeEngine = {
  kind: "blender",
  blender: { command: process.execPath, args: [FAKE], source: "env", version: PINNED_BLENDER_VERSION, pinned: true },
};
const fakeEnv = (mode: string, extra: Record<string, string> = {}) => ({ ...process.env, FAKE_MODE: mode, ...extra });

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  throw new Error("une erreur était attendue");
}

describe("gestion du processus (faux moteur)", () => {
  it("lance Blender avec la ligne de commande attendue et supprime ses fichiers d'entrée", async () => {
    const log = join(tmp, "blender-argv.json");
    const outDir = freshDir("argv");
    const lines: string[] = [];
    // le faux moteur annonce un succès sans écrire de rapport : le pont le détecte
    const error = await failure(
      runRecipe(CALIBRATION_RECIPE, {
        outDir,
        engine: fakeBlender,
        descriptor: CALIBRATION_DESCRIPTOR,
        buildOnly: false,
        thumbnailSize: 64,
        saveBlend: true,
        env: fakeEnv("ok", { FAKE_LOG: log }),
        onOutput: (line, stream) => lines.push(`${stream}:${line}`),
      }),
    );
    expect(error).toBeInstanceOf(RuntimeOutputError);
    expect(error).toMatchObject({ file: "report.json" });
    const seen = JSON.parse(readFileSync(log, "utf8")) as { argv: string[]; recipePath: string; io: string; recipe: unknown; asset: unknown };
    expect(seen.argv).toEqual([
      "--background",
      "--factory-startup",
      "--disable-autoexec",
      "--python-exit-code",
      "5",
      "--python",
      RUNTIME_SCRIPT,
      "--",
      seen.recipePath,
      outDir,
      "--asset",
      expect.stringMatching(/asset\.json$/),
      "--thumbnail-size",
      "64",
      "--save-blend",
    ]);
    expect(seen.recipe).toEqual(CALIBRATION_RECIPE);
    expect(seen.asset).toEqual(CALIBRATION_DESCRIPTOR);
    expect(seen.io).toBe("utf-8");
    expect(existsSync(dirname(seen.recipePath))).toBe(false); // dossier d'entrée temporaire supprimé
    expect(lines).toEqual(expect.arrayContaining(["stdout:faux runtime : ligne 1", "stderr:faux runtime : ligne 2"]));
  });

  it("lance Python en mode isolé avec --dry-run", async () => {
    const log = join(tmp, "python-argv.json");
    const outDir = freshDir("argv-py");
    const run = await runRecipe(TREE_RECIPE, { outDir, engine: fakePython, buildOnly: true, env: fakeEnv("ok", { FAKE_LOG: log }) });
    expect(run).toMatchObject({ status: "ok", engine: "python", report: null, manifest: null });
    expect(run.files.map((f) => f.name)).toEqual(["build.json"]);
    const seen = JSON.parse(readFileSync(log, "utf8")) as { argv: string[]; recipePath: string };
    expect(seen.argv).toEqual(["-I", RUNTIME_SCRIPT, seen.recipePath, outDir, "--dry-run", "--build-only"]);
    expect(engineCommand(fakePython, ["--describe", "x.json"]).args).toEqual([FAKE, "-I", RUNTIME_SCRIPT, "--describe", "x.json"]);
  });

  it("traduit chaque code de sortie en erreur typée", async () => {
    const invalid = await failure(runRecipe(TREE_RECIPE, { outDir: freshDir("x3"), engine: fakePython, env: fakeEnv("invalid") }));
    expect(invalid).toBeInstanceOf(RecipeInvalidError);
    expect((invalid as RecipeInvalidError).issues[0]).toMatchObject({ path: "params.heightM", code: "field.range" });
    expect((invalid as Error).message).toContain("doit être ≤ 30");
    expect(await failure(runRecipe(TREE_RECIPE, { outDir: freshDir("x4"), engine: fakePython, env: fakeEnv("failed") }))).toBeInstanceOf(BuildFailedError);
    const internal = await failure(runRecipe(TREE_RECIPE, { outDir: freshDir("x5"), engine: fakePython, env: fakeEnv("internal") }));
    expect(internal).toBeInstanceOf(RuntimeCrashError);
    expect((internal as RuntimeCrashError).issues[0]?.code).toBe("runtime.internal");
    const crash = await failure(runRecipe(TREE_RECIPE, { outDir: freshDir("crash"), engine: fakePython, env: fakeEnv("crash") }));
    expect(crash).toBeInstanceOf(RuntimeCrashError);
    expect(crash).toMatchObject({ code: "runtime.crashed", exitCode: 5 });
    expect((crash as RuntimeCrashError).stderrTail).toContain("ligne 2");
    const mismatch = await failure(runRecipe(TREE_RECIPE, { outDir: freshDir("mm"), engine: fakePython, env: fakeEnv("mismatch") }));
    expect(mismatch).toBeInstanceOf(RuntimeCrashError);
    expect((mismatch as Error).message).toContain("arrêté anormalement");
    const garbage = await failure(runRecipe(TREE_RECIPE, { outDir: freshDir("gb"), engine: fakePython, env: fakeEnv("garbage") }));
    expect(garbage).toBeInstanceOf(RuntimeOutputError);
    expect(garbage).toMatchObject({ file: "build.json" });
  });

  it("arrête le processus au-delà du délai maximal", async () => {
    const started = performance.now();
    const error = await failure(runRecipe(TREE_RECIPE, { outDir: freshDir("slow"), engine: fakePython, env: fakeEnv("sleep"), timeoutMs: 400 }));
    expect(error).toBeInstanceOf(RuntimeTimeoutError);
    expect(error).toMatchObject({ code: "runtime.timeout", timeoutMs: 400 });
    expect(performance.now() - started).toBeLessThan(15_000);
  });

  it("s'annule par AbortSignal (avant ou pendant l'exécution)", async () => {
    const controller = new AbortController();
    const pending = runRecipe(TREE_RECIPE, { outDir: freshDir("abort"), engine: fakePython, env: fakeEnv("sleep"), signal: controller.signal });
    setTimeout(() => controller.abort(), 300);
    const error = await failure(pending);
    expect((error as Error).name).toBe("AbortError");
    const already = AbortSignal.abort();
    expect(((await failure(runRecipe(TREE_RECIPE, { outDir: freshDir("abort2"), engine: NOWHERE, signal: already }))) as Error).name).toBe("AbortError");
  });

  it("signale un exécutable introuvable", async () => {
    const error = await failure(runRecipe(TREE_RECIPE, { outDir: freshDir("enoent"), engine: NOWHERE }));
    expect(error).toBeInstanceOf(RuntimeSpawnError);
    expect(error).toMatchObject({ code: "runtime.spawn_failed" });
  });
});

// =====================================================================================
// 4. moteur Python réel
// =====================================================================================

const PYTHON = findPython();
if (!PYTHON) console.warn("[blender-sdk] Python ≥ 3.10 introuvable : exécutions réelles du pont IGNORÉES (définir TERRALOOM_PYTHON).");
const pure: RuntimeEngine | null = PYTHON ? { kind: "python", python: PYTHON } : null;

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

interface Glb {
  doc: {
    materials: Array<{ name: string }>;
    meshes: Array<{ primitives: Array<{ attributes: { POSITION: number }; indices: number; material: number }> }>;
    accessors: Array<{ bufferView: number; count: number; min?: number[]; max?: number[] }>;
    bufferViews: Array<{ byteOffset?: number; byteLength: number }>;
  };
  bin: Buffer;
}

function readGlb(data: Buffer): Glb {
  expect(data.readUInt32LE(0)).toBe(0x46546c67);
  const jsonLength = data.readUInt32LE(12);
  const doc = JSON.parse(data.subarray(20, 20 + jsonLength).toString("utf8")) as Glb["doc"];
  const binStart = 20 + jsonLength;
  return { doc, bin: data.subarray(binStart + 8, binStart + 8 + data.readUInt32LE(binStart)) };
}

/** Positions (float32) des sommets utilisés par chaque emplacement matériau, par nom de matériau. */
function positionsByMaterial(glb: Glb): Map<string, Array<[number, number, number]>> {
  const { doc, bin } = glb;
  const read = (accessor: number, comps: number, kind: "f32" | "index") => {
    const acc = doc.accessors[accessor] as Glb["doc"]["accessors"][number] & { componentType?: number };
    const view = doc.bufferViews[acc.bufferView] as Glb["doc"]["bufferViews"][number];
    const base = view.byteOffset ?? 0;
    const out: number[] = [];
    for (let i = 0; i < acc.count * comps; i++) {
      if (kind === "f32") out.push(bin.readFloatLE(base + 4 * i));
      else out.push(acc.componentType === 5125 ? bin.readUInt32LE(base + 4 * i) : bin.readUInt16LE(base + 2 * i));
    }
    return out;
  };
  const result = new Map<string, Array<[number, number, number]>>();
  for (const prim of doc.meshes[0]?.primitives ?? []) {
    const pos = read(prim.attributes.POSITION, 3, "f32");
    const idx = read(prim.indices, 1, "index");
    const pts = [...new Set(idx)].map((i) => [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]] as [number, number, number]);
    result.set(doc.materials[prim.material]?.name ?? "?", pts);
  }
  return result;
}

const TREE_DESCRIPTOR: AssetDescriptor = {
  id: "veg.tree.c10_beech",
  title: "Hêtre de test",
  category: "vegetation_tree",
  tags: ["tree", "broadleaf"],
  biomes: ["temperate_forest"],
  license: "CC0-1.0",
  author: "verify-claude",
};

describe.skipIf(!pure)("moteur Python réel", () => {
  const engine = pure as RuntimeEngine;
  let calibration: RecipeRunResult;

  beforeAll(async () => {
    calibration = await runRecipe(CALIBRATION_RECIPE, { outDir: freshDir("calibration"), engine, descriptor: CALIBRATION_DESCRIPTOR, thumbnailSize: 64 });
  }, 240_000);

  it("décrit les générateurs fondateurs conformément aux contrats", async () => {
    const d = await describeRuntime({ engine });
    expect(d.sdkVersion).toBe(BLENDER_SDK_VERSION);
    expect(d.standard).toEqual(ASSET_STANDARD);
    const ids = d.generators.map((g) => g.id);
    expect(ids).toEqual(["core.shape_program", ...FOUNDING_GENERATOR_IDS]);
    for (const g of d.generators) GeneratorSpecSchema.parse(g);
    const treeSpec = d.generators.find((g) => g.id === "veg.tree_broadleaf");
    const mock = MOCK_GENERATORS.find((g) => g.id === "veg.tree_broadleaf");
    for (const key of ["id", "version", "title", "description", "category", "entrypoint", "determinism"] as const) {
      expect(treeSpec?.[key], key).toBe(mock?.[key]);
    }
    const ours = treeSpec?.paramsSchema.properties as Record<string, Record<string, unknown>>;
    const theirs = mock?.paramsSchema.properties as Record<string, Record<string, unknown>>;
    expect(Object.keys(ours).sort()).toEqual(Object.keys(theirs).sort());
    for (const [name, prop] of Object.entries(theirs)) {
      expect(ours[name], name).toMatchObject(prop); // même type et mêmes bornes que le catalogue simulé
    }
    const rockSpec = d.generators.find((g) => g.id === "geo.rock");
    expect(rockSpec).toMatchObject({ category: "rock", entrypoint: "generators.rock", determinism: "metric", version: 1 });
    expect(d.references["geo.rock"]).toContain("- widthM :");
    expect(d.references["veg.tree_broadleaf"]).toContain("- leafDensity :");
  }, 120_000);

  it("construit un arbre conforme : rapport, manifeste, résultat de tâche, capsule", async () => {
    const run = await runRecipe(TREE_RECIPE, { outDir: freshDir("tree"), engine, descriptor: TREE_DESCRIPTOR, thumbnailSize: 64 });
    expect(run.status).toBe("ok");
    expect(run.issues).toEqual([]);
    expect(run.blenderVersion).toBeNull();
    expect(run.sdkVersion).toBe(BLENDER_SDK_VERSION);
    const result = assetCreateResult(run);
    expect(TASK_RESULT_SCHEMAS["asset.create"].parse(result)).toEqual(result);
    const report = run.report!;
    const manifest = run.manifest!;
    expect(report.passed).toBe(true);
    expect(report.metrics.triangles).toBeLessThanOrEqual(ASSET_STANDARD.maxTriangles.vegetation_tree);
    expect(report.metrics.bounds.min[1]).toBe(0);
    expect(report.metrics.bounds.max[1]).toBeCloseTo(12, 5);
    expect(manifest.materialSlots.map((s) => [s.slot, s.tintable])).toEqual([
      ["bark.rough", false],
      ["foliage.broadleaf", true],
    ]);
    expect(manifest.collision).toEqual({ type: "capsule", uri: null });
    expect(manifest.placement.footprint.shape).toBe("circle");
    expect(manifest.recipe).toEqual(TREE_RECIPE);
    // arbre : trois niveaux maillés sous leurs plafonds, puis l'imposteur
    expect(manifest.lods).toHaveLength(3);
    expect(lodChainIssues(manifest)).toEqual([]);
    expect(manifest.imposter).toMatchObject({ kind: "billboard", views: ASSET_STANDARD.imposterViews, columns: 4, minScreenHeight: 0 });
    expect(manifest.materialSlots.map((s) => s.uvMode)).toEqual(["metric", "atlas"]);
    for (const lod of manifest.lods) {
      const file = run.files.find((f) => f.name === `lod${lod.level}.glb`);
      expect(file?.bytes).toBe(lod.bytes);
      expect(lod.sha256).toBe(sha256(readFileSync(file?.path ?? "")));
    }
    expect(run.files.map((f) => f.name)).toEqual(expect.arrayContaining(["build.json", "manifest.json", "report.json", "thumb_front.png"]));
  }, 240_000);

  it("rejoue au même metricsHash ; une autre graine donne un autre individu", async () => {
    const opts = { engine, thumbnails: false } as const;
    const a = await runRecipe(TREE_RECIPE, { ...opts, outDir: freshDir("tree-a") });
    const b = await runRecipe(TREE_RECIPE, { ...opts, outDir: freshDir("tree-b") });
    const c = await runRecipe({ ...TREE_RECIPE, seed: 12 }, { ...opts, outDir: freshDir("tree-c") });
    expect(a.report?.metricsHash).toBe(b.report?.metricsHash);
    expect(readFileSync(join(a.outDir, "lod0.glb")).equals(readFileSync(join(b.outDir, "lod0.glb")))).toBe(true);
    expect(c.report?.metricsHash).not.toBe(a.report?.metricsHash);
  }, 240_000);

  it("construit un rocher moussu aux dimensions exactes", async () => {
    const run = await runRecipe(ROCK_RECIPE, { outDir: freshDir("rock"), engine, thumbnails: false });
    expect(run.status).toBe("ok");
    const { bounds } = run.report!.metrics;
    expect(bounds.max[0] - bounds.min[0]).toBeCloseTo(2.4, 5);
    expect(bounds.max[1] - bounds.min[1]).toBeCloseTo(1.1, 5);
    expect(bounds.max[2] - bounds.min[2]).toBeCloseTo(1.7, 5);
    expect(run.manifest?.materialSlots.map((s) => s.slot)).toEqual(["ground.rock", "foliage.moss"]);
    expect(run.manifest?.category).toBe("rock");
    expect(["convex", "box"]).toContain(run.manifest?.collision.type);
    expect(run.report!.metrics.nonManifoldEdges).toBe(0);
  }, 240_000);

  it("flèche de calibration : axes, échelle et sockets relus dans le GLB", () => {
    expect(calibration.status).toBe("ok");
    const report = AssetValidationReportSchema.parse(calibration.report);
    const manifest = AssetManifestSchema.parse(calibration.manifest);
    for (let k = 0; k < 3; k++) {
      expect(report.metrics.bounds.min[k]).toBeCloseTo(CALIBRATION_EXPECTED.bounds.min[k] as number, 6);
      expect(report.metrics.bounds.max[k]).toBeCloseTo(CALIBRATION_EXPECTED.bounds.max[k] as number, 6);
    }
    expect(manifest.materialSlots.map((s) => s.slot)).toEqual([...CALIBRATION_EXPECTED.materials]);
    expect(manifest.placement.randomYaw).toBe(false);
    for (const socket of manifest.sockets) {
      const expected = CALIBRATION_EXPECTED.sockets[socket.id as keyof typeof CALIBRATION_EXPECTED.sockets];
      expect(expected, socket.id).toBeDefined();
      socket.position.forEach((v, k) => expect(v).toBeCloseTo(expected.position[k] as number, 9));
      socket.rotation.forEach((v, k) => expect(v).toBeCloseTo(expected.rotation[k] as number, 9));
    }
    const glb = readGlb(readFileSync(join(calibration.outDir, "lod0.glb")));
    const parts = positionsByMaterial(glb);
    const all = [...parts.values()].flat();
    const extreme = (axis: number, sign: 1 | -1) => all.reduce((best, p) => (sign * (p[axis] as number) > sign * (best[axis] as number) ? p : best));
    const near = (a: readonly number[], b: readonly number[]) => a.every((v, k) => Math.abs(v - (b[k] as number)) < 1e-5);
    // le point le plus au Nord (−Z) est la pointe rouge, à 4 m du coin
    const north = extreme(2, -1);
    expect(north).toEqual(CALIBRATION_EXPECTED.northTip.map((v) => expect.closeTo(v, 5)));
    expect(parts.get(CALIBRATION_MATERIALS.north)?.some((p) => near(p, north))).toBe(true);
    expect(CALIBRATION_EXPECTED.northTip[2] - (CALIBRATION_EXPECTED.mastTop[2] as number)).toBeCloseTo(-CALIBRATION_ARMS_M.north, 9);
    // le point le plus à l'Est (+X) est sur le bras vert, à 2 m du coin
    const east = extreme(0, 1);
    expect(east[0]).toBeCloseTo(CALIBRATION_EXPECTED.eastTip[0], 5);
    expect(parts.get(CALIBRATION_MATERIALS.east)?.some((p) => Math.abs(p[0] - CALIBRATION_EXPECTED.eastTip[0]) < 1e-5)).toBe(true);
    // le point le plus haut (+Y) est le sommet du mât bleu, à 3 m
    const top = extreme(1, 1);
    expect(top[1]).toBeCloseTo(CALIBRATION_ARMS_M.up, 5);
    expect(parts.get(CALIBRATION_MATERIALS.up)?.some((p) => Math.abs(p[1] - CALIBRATION_ARMS_M.up) < 1e-5)).toBe(true);
    expect(Math.min(...all.map((p) => p[1]))).toBeCloseTo(0, 6);
  });

  it("renvoie un asset refusé par la porte G1 avec son rapport (pas d'exception)", async () => {
    const leaf = { ...TREE_RECIPE, generatorId: "core.shape_program", params: { ops: [{ op: "plane", id: "leaf", size: [0.4, 0.6], material: "foliage.leaves" }] } };
    const run = await runRecipe(leaf, { outDir: freshDir("rejected"), engine, thumbnails: false });
    expect(run.status).toBe("rejected");
    expect(run.passed).toBe(false);
    expect(run.report?.passed).toBe(false);
    expect(run.issues[0]).toMatchObject({ code: "g1.mesh.closed", severity: "error" });
    expect(() => assetCreateResult(run)).toThrow(BlenderBridgeError);
  }, 120_000);

  it("traduit un refus du générateur en RecipeInvalidError", async () => {
    const tooThick = { ...TREE_RECIPE, params: { heightM: 3, crownRadiusM: 2, trunkRadiusM: 0.5 } };
    const outDir = freshDir("refused");
    const error = await failure(runRecipe(tooThick, { outDir, engine }));
    expect(error).toBeInstanceOf(RecipeInvalidError);
    expect((error as RecipeInvalidError).issues[0]).toMatchObject({ path: "params.trunkRadiusM", code: "tree.trunk_too_thick" });
    expect(readdirSync(outDir)).toEqual(["build.json"]);
    const unknown = await failure(runRecipe({ ...TREE_RECIPE, generatorId: "veg.tree_conifer" }, { outDir: freshDir("unknown"), engine }));
    expect((unknown as RecipeInvalidError).issues[0]?.code).toBe("recipe.generator_unknown");
  }, 120_000);

  it("valide une recette sans construire", async () => {
    expect(await validateRecipe(ROCK_RECIPE, { engine })).toEqual({ ok: true, recipe: ROCK_RECIPE, issues: [] });
    const bad = await validateRecipe({ ...ROCK_RECIPE, params: { widthM: 30, couleur: 1 } }, { engine });
    expect(bad.ok).toBe(false);
    expect(bad.issues.map((i) => [i.path, i.code])).toEqual([
      ["params.couleur", "field.unknown"],
      ["params.widthM", "field.range"],
    ]);
    const g0 = await validateRecipe({ seed: 1 }, { engine: NOWHERE });
    expect(g0.ok).toBe(false);
    expect(g0.recipe).toBeNull();
  }, 120_000);

  it("détecte des sorties falsifiées (SHA-256, schéma, fichier manquant)", async () => {
    const source = calibration.outDir;
    const lod = await failure(runRecipe(CALIBRATION_RECIPE, { outDir: freshDir("t1"), engine: fakePython, env: fakeEnv("copy", { FAKE_SOURCE: source, FAKE_TAMPER: "lod" }) }));
    expect(lod).toBeInstanceOf(RuntimeOutputError);
    expect((lod as Error).message).toContain("SHA-256");
    const report = await failure(runRecipe(CALIBRATION_RECIPE, { outDir: freshDir("t2"), engine: fakePython, env: fakeEnv("copy", { FAKE_SOURCE: source, FAKE_TAMPER: "report" }) }));
    expect(report).toMatchObject({ code: "runtime.output_invalid", file: "report.json" });
    const missing = await failure(runRecipe(CALIBRATION_RECIPE, { outDir: freshDir("t3"), engine: fakePython, env: fakeEnv("copy", { FAKE_SOURCE: source, FAKE_TAMPER: "missing" }) }));
    expect((missing as Error).message).toContain("lod1.glb");
    const intact = await runRecipe(CALIBRATION_RECIPE, { outDir: freshDir("t4"), engine: fakePython, env: fakeEnv("copy", { FAKE_SOURCE: source }) });
    expect(intact.report).toEqual(calibration.report);
    const lying = await failure(runRecipe(CALIBRATION_RECIPE, { outDir: freshDir("t5"), engine: fakePython, env: fakeEnv("copy", { FAKE_SOURCE: source, FAKE_EXIT: "6" }) }));
    expect(lying).toBeInstanceOf(RuntimeCrashError); // code 6 alors que build.json annonce 0
  }, 120_000);
});

// =====================================================================================
// 5. Blender réel
// =====================================================================================

const BLENDER = process.env.TERRALOOM_SKIP_BLENDER === "1" ? null : findBlender();
if (!BLENDER) console.warn("[blender-sdk] Blender introuvable : exécutions Blender du pont IGNORÉES (TERRALOOM_BLENDER, PATH, emplacements usuels).");

describe.skipIf(!BLENDER || !pure)("Blender réel", () => {
  let engine: RuntimeEngine;

  beforeAll(async () => {
    const blender = await withProbedVersion(BLENDER as BlenderLocation);
    expect(blender.version).toMatch(/^\d+\.\d+$/);
    if (!blender.pinned) console.warn(`[blender-sdk] Blender ${blender.version} au lieu de ${PINNED_BLENDER_VERSION} (épinglé) : rejeu G2 non comparable entre versions.`);
    engine = { kind: "blender", blender };
  }, 120_000);

  it("calibration et rocher : même metricsHash que le moteur pur", async () => {
    for (const [name, recipe, descriptor] of [
      ["calib", CALIBRATION_RECIPE, CALIBRATION_DESCRIPTOR],
      ["rock", ROCK_RECIPE, undefined],
    ] as const) {
      const inBlender = await runRecipe(recipe, { outDir: freshDir(`b-${name}`), engine, descriptor, thumbnails: false });
      const inPython = await runRecipe(recipe, { outDir: freshDir(`p-${name}`), engine: pure as RuntimeEngine, descriptor, thumbnails: false });
      expect(inBlender.status, name).toBe("ok");
      expect(inBlender.engine).toBe("blender");
      expect(inBlender.blenderVersion).toMatch(/^\d+\.\d+/);
      expect(inBlender.report?.metricsHash, name).toBe(inPython.report?.metricsHash);
      expect(inBlender.report?.checks.find((c) => c.id === "scale.applied")?.passed).toBe(true);
      const versionWarning = inBlender.issues.filter((i) => i.code === "runtime.blender_version");
      expect(versionWarning).toHaveLength(engine.kind === "blender" && engine.blender.pinned ? 0 : 1);
    }
  }, 300_000);

  it("arbre : porte G1 passée dans Blender, même metricsHash qu'en Python pur", async () => {
    const inBlender = await runRecipe(TREE_RECIPE, { outDir: freshDir("b-tree"), engine, thumbnails: false });
    const inPython = await runRecipe(TREE_RECIPE, { outDir: freshDir("p-tree"), engine: pure as RuntimeEngine, thumbnails: false });
    expect(inBlender.status).toBe("ok");
    expect(inBlender.report?.metricsHash).toBe(inPython.report?.metricsHash);
  }, 300_000);

  it("refus, délai maximal, description et validation avec un vrai Blender", async () => {
    const refused = await failure(runRecipe({ ...ROCK_RECIPE, params: { detail: 9 } }, { outDir: freshDir("b-refused"), engine }));
    expect(refused).toBeInstanceOf(RecipeInvalidError);
    expect((refused as RecipeInvalidError).issues[0]).toMatchObject({ path: "params.detail", code: "field.range" });
    const slow = await failure(runRecipe(ROCK_RECIPE, { outDir: freshDir("b-timeout"), engine, timeoutMs: 300 }));
    expect(slow).toBeInstanceOf(RuntimeTimeoutError);
    const d = await describeRuntime({ engine });
    expect(d.generators.map((g) => g.id)).toEqual(["core.shape_program", ...FOUNDING_GENERATOR_IDS]);
    expect(d.sdkVersion).toBe(BLENDER_SDK_VERSION);
    expect((await validateRecipe(TREE_RECIPE, { engine })).ok).toBe(true);
    const bad = await validateRecipe({ ...TREE_RECIPE, params: { leafDensity: 3 } }, { engine });
    expect(bad.issues[0]).toMatchObject({ path: "params.leafDensity", code: "field.range" });
  }, 300_000);
});

// =====================================================================================
// cohérence des constantes
// =====================================================================================

describe("constantes du pont", () => {
  it("la recette de calibration est une recette valide des contrats", () => {
    expect(checkRecipe(CALIBRATION_RECIPE)).toEqual(CALIBRATION_RECIPE);
    expect(CALIBRATION_EXPECTED.eastTip[0] - (CALIBRATION_EXPECTED.mastTop[0] as number)).toBeCloseTo(CALIBRATION_ARMS_M.east, 12);
    expect(CALIBRATION_EXPECTED.bounds.min[0] + CALIBRATION_EXPECTED.bounds.max[0]).toBeCloseTo(0, 12);
    expect(CALIBRATION_EXPECTED.bounds.min[2] + CALIBRATION_EXPECTED.bounds.max[2]).toBeCloseTo(0, 12);
    for (const s of Object.values(CALIBRATION_EXPECTED.sockets)) {
      expect(Math.hypot(...s.rotation)).toBeCloseTo(1, 12);
    }
  });

  it("le script du runtime est livré avec le paquet", () => {
    expect(existsSync(RUNTIME_SCRIPT)).toBe(true);
  });
});
