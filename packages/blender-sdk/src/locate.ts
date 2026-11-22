/**
 * Localisation de Blender et de Python (jalon C10).
 *
 * Ordre de recherche de Blender (le premier qui répond l'emporte) :
 *   1. `TERRALOOM_BLENDER` : chemin de l'exécutable, ou du dossier qui le contient (sous macOS,
 *      le paquet `Blender.app` convient). Une valeur qui ne désigne rien est une ERREUR
 *      (`blender.env_invalid`) : une configuration explicite n'est jamais ignorée en silence.
 *   2. `blender` dans le PATH (sous Windows, seulement `.exe` ou `.com` : un script `.bat` ne
 *      peut pas être lancé sans interpréteur de commandes).
 *   3. Emplacements usuels de chaque système (installateur officiel, Steam, Scoop, Snap,
 *      Flatpak, archives dans /opt ou le dossier personnel). Parmi plusieurs installations,
 *      la version épinglée (`ASSET_STANDARD.blenderVersion`, « 4.5 ») est préférée, puis la
 *      plus récente, d'après le numéro lu dans le chemin.
 *
 * Python (moteur « pur », sans Blender : `--dry-run`, `--validate`, `--describe`) :
 * `TERRALOOM_PYTHON`, puis `python` / `py -3` / `python3` (≥ 3.10), puis le Python embarqué
 * d'un Blender trouvé.
 *
 * Tout accès au système de fichiers et à l'environnement passe par `LocateOptions` : les tests
 * simulent chaque système d'exploitation sans toucher à la machine.
 */
import { execFile, spawnSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { ASSET_STANDARD } from "@terraloom/contracts";
import { BlenderNotFoundError, PythonNotFoundError } from "./errors";

/** Version épinglée « majeure.mineure » (ex. "4.5"). */
export const PINNED_BLENDER_VERSION = ASSET_STANDARD.blenderVersion.split(" ")[0] ?? ASSET_STANDARD.blenderVersion;
/** Python minimal du runtime (Blender 4.5 embarque Python 3.11). */
export const MIN_PYTHON: readonly [number, number] = [3, 10];

export type BlenderSource = "env" | "path" | "standard";

export interface BlenderLocation {
  /** Exécutable à lancer. */
  command: string;
  /** Arguments placés avant ceux du runtime (lanceur). Vide pour une installation ordinaire. */
  args: readonly string[];
  source: BlenderSource;
  /** « majeure.mineure » lue dans le chemin ou par `--version` ; null si inconnue. */
  version: string | null;
  /** La version est-elle la version épinglée ? null si elle est inconnue. */
  pinned: boolean | null;
}

export type PythonSource = "env" | "path" | "blender";

export interface PythonLocation {
  command: string;
  args: readonly string[];
  source: PythonSource;
  /** Version complète (ex. "3.11.9"). */
  version: string;
}

/** Accès au système de fichiers utilisé par la recherche (remplaçable dans les tests). */
export interface LocateFs {
  isFile(path: string): boolean;
  isDirectory(path: string): boolean;
  /** Entrées d'un dossier (noms seuls) ; [] s'il est absent ou illisible. */
  list(path: string): string[];
}

export interface LocateOptions {
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  home?: string;
  fs?: LocateFs;
}

export interface LocatePythonOptions extends LocateOptions {
  /** Interroge un exécutable Python et renvoie sa version (« 3.12.1 ») ou null. */
  probe?: (command: string, args: readonly string[]) => string | null;
  /** Blender dont le Python embarqué sert de dernier recours (null : aucun). */
  blender?: BlenderLocation | null;
}

const realFs: LocateFs = {
  isFile(path) {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  isDirectory(path) {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  },
  list(path) {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  },
};

interface Context {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  home: string;
  fs: LocateFs;
  path: typeof posix;
}

function context(options: LocateOptions): Context {
  const platform = options.platform ?? process.platform;
  return {
    env: options.env ?? process.env,
    platform,
    home: options.home ?? homedir(),
    fs: options.fs ?? realFs,
    path: platform === "win32" ? win32 : posix,
  };
}

/** Variable d'environnement (insensible à la casse sous Windows, comme le système). */
function envVar(ctx: Context, name: string): string | undefined {
  const direct = ctx.env[name];
  if (direct !== undefined || ctx.platform !== "win32") return direct;
  const key = Object.keys(ctx.env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : ctx.env[key];
}

/** « majeure.mineure » d'un chemin du type « Blender 4.5 », « blender-4.2.3-linux-x64 », « Blender 5.2.app ». */
export function versionFromPath(path: string): string | null {
  const m = /blender[^\\/0-9]{0,3}(\d+)\.(\d+)/i.exec(path);
  return m ? `${Number(m[1])}.${Number(m[2])}` : null;
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function location(command: string, source: BlenderSource, version: string | null = versionFromPath(command)): BlenderLocation {
  return { command, args: [], source, version, pinned: version === null ? null : version === PINNED_BLENDER_VERSION };
}

/** Exécutable de Blender dans un dossier (ou un paquet .app), ou null. */
function executableIn(ctx: Context, dir: string): string | null {
  const p = ctx.path;
  const candidates =
    ctx.platform === "win32"
      ? [p.join(dir, "blender.exe")]
      : ctx.platform === "darwin"
        ? [p.join(dir, "Contents", "MacOS", "Blender"), p.join(dir, "Blender.app", "Contents", "MacOS", "Blender"), p.join(dir, "Blender")]
        : [p.join(dir, "blender")];
  return candidates.find((c) => ctx.fs.isFile(c)) ?? null;
}

/** Recherche dans le PATH ; renvoie le premier exécutable trouvé. */
function whichIn(ctx: Context, name: string, searched: string[]): string | null {
  const raw = envVar(ctx, "PATH") ?? "";
  const dirs = raw.split(ctx.platform === "win32" ? ";" : ":").filter((d) => d.trim() !== "");
  const exts = ctx.platform === "win32" ? [".exe", ".com"] : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = ctx.path.join(dir.replace(/^"(.*)"$/, "$1"), name + ext);
      searched.push(candidate);
      if (ctx.fs.isFile(candidate)) return candidate;
    }
  }
  return null;
}

/** Emplacements usuels de Blender pour le système courant (chemins à vérifier, dans l'ordre). */
export function standardBlenderPaths(options: LocateOptions = {}): string[] {
  const ctx = context(options);
  const p = ctx.path;
  const out: string[] = [];
  const listMatching = (dir: string, re: RegExp) =>
    ctx.fs
      .list(dir)
      .filter((name) => re.test(name))
      .sort()
      .map((name) => p.join(dir, name));
  if (ctx.platform === "win32") {
    const bases = [envVar(ctx, "ProgramFiles"), envVar(ctx, "ProgramW6432"), envVar(ctx, "ProgramFiles(x86)"), "C:\\Program Files"]
      .filter((b): b is string => !!b)
      .filter((b, i, all) => all.findIndex((o) => o.toLowerCase() === b.toLowerCase()) === i);
    for (const base of bases) {
      for (const dir of listMatching(p.join(base, "Blender Foundation"), /^blender/i)) out.push(p.join(dir, "blender.exe"));
    }
    const local = envVar(ctx, "LOCALAPPDATA");
    if (local) for (const dir of listMatching(p.join(local, "Programs", "Blender Foundation"), /^blender/i)) out.push(p.join(dir, "blender.exe"));
    const x86 = envVar(ctx, "ProgramFiles(x86)") ?? "C:\\Program Files (x86)";
    out.push(p.join(x86, "Steam", "steamapps", "common", "Blender", "blender.exe"));
    out.push(p.join(ctx.home, "scoop", "apps", "blender", "current", "blender.exe"));
  } else if (ctx.platform === "darwin") {
    for (const apps of ["/Applications", p.join(ctx.home, "Applications")]) {
      for (const app of listMatching(apps, /^blender.*\.app$/i)) out.push(p.join(app, "Contents", "MacOS", "Blender"));
    }
    out.push(p.join(ctx.home, "Library", "Application Support", "Steam", "steamapps", "common", "Blender", "Blender.app", "Contents", "MacOS", "Blender"));
  } else {
    out.push("/usr/bin/blender", "/usr/local/bin/blender", "/snap/bin/blender");
    out.push("/var/lib/flatpak/exports/bin/org.blender.Blender", p.join(ctx.home, ".local", "share", "flatpak", "exports", "bin", "org.blender.Blender"));
    for (const dir of listMatching("/opt", /^blender/i)) out.push(p.join(dir, "blender"));
    for (const dir of listMatching(ctx.home, /^blender[-_ ]?\d/i)) out.push(p.join(dir, "blender"));
    out.push(p.join(ctx.home, ".steam", "steam", "steamapps", "common", "Blender", "blender"));
    out.push(p.join(ctx.home, ".local", "share", "Steam", "steamapps", "common", "Blender", "blender"));
  }
  return out;
}

/** Choix parmi plusieurs installations : version épinglée, puis la plus récente, puis l'ordre de recherche. */
function preferred(found: string[]): string {
  let best = found[0] as string;
  let bestKey = rank(best);
  for (const candidate of found.slice(1)) {
    const key = rank(candidate);
    if (key.pinned > bestKey.pinned || (key.pinned === bestKey.pinned && compareVersions(key.version, bestKey.version) > 0)) {
      best = candidate;
      bestKey = key;
    }
  }
  return best;
}

function rank(path: string): { pinned: number; version: string } {
  const v = versionFromPath(path);
  return { pinned: v === PINNED_BLENDER_VERSION ? 1 : 0, version: v ?? "0" };
}

/** Localise Blender ; lève `BlenderNotFoundError` avec la liste des emplacements examinés. */
export function locateBlender(options: LocateOptions = {}): BlenderLocation {
  const ctx = context(options);
  const searched: string[] = [];
  const fromEnv = envVar(ctx, "TERRALOOM_BLENDER")?.trim();
  if (fromEnv) {
    searched.push(fromEnv);
    if (ctx.fs.isFile(fromEnv)) return location(fromEnv, "env");
    if (ctx.fs.isDirectory(fromEnv)) {
      const inside = executableIn(ctx, fromEnv);
      if (inside) return location(inside, "env");
    }
    throw new BlenderNotFoundError(
      "blender.env_invalid",
      `TERRALOOM_BLENDER désigne « ${fromEnv} », qui n'est ni l'exécutable de Blender ni un dossier qui le contient.`,
      searched,
    );
  }
  const onPath = whichIn(ctx, "blender", searched);
  if (onPath) return location(onPath, "path");
  const standard = standardBlenderPaths(options);
  searched.push(...standard);
  const found = standard.filter((c) => ctx.fs.isFile(c));
  if (found.length) return location(preferred(found), "standard");
  throw new BlenderNotFoundError(
    "blender.not_found",
    `Blender introuvable : installez Blender ${PINNED_BLENDER_VERSION} LTS ou indiquez son exécutable dans TERRALOOM_BLENDER ` +
      `(${searched.length} emplacement(s) examiné(s)).`,
    searched,
  );
}

/** Comme `locateBlender`, mais renvoie null au lieu de lever (sauf configuration explicite invalide). */
export function findBlender(options: LocateOptions = {}): BlenderLocation | null {
  try {
    return locateBlender(options);
  } catch (e) {
    if (e instanceof BlenderNotFoundError && e.code === "blender.not_found") return null;
    throw e;
  }
}

/** Version complète de Blender (« 5.2.3 ») lue par `blender --version`, ou null. */
export function probeBlenderVersion(blender: BlenderLocation, timeoutMs = 60_000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      blender.command,
      [...blender.args, "--version"],
      { timeout: timeoutMs, windowsHide: true, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
      (_error, stdout) => {
        const m = /Blender\s+(\d+\.\d+(?:\.\d+)?)/.exec(typeof stdout === "string" ? stdout : "");
        resolve(m ? (m[1] as string) : null);
      },
    );
  });
}

/** Met à jour `version` et `pinned` d'une localisation d'après `--version`. */
export async function withProbedVersion(blender: BlenderLocation, timeoutMs?: number): Promise<BlenderLocation> {
  const full = await probeBlenderVersion(blender, timeoutMs);
  if (!full) return blender;
  const short = full.split(".").slice(0, 2).join(".");
  return { ...blender, version: short, pinned: short === PINNED_BLENDER_VERSION };
}

// =====================================================================================
// Python
// =====================================================================================

function defaultProbe(command: string, args: readonly string[]): string | null {
  const r = spawnSync(command, [...args, "-c", "import sys; print('%d.%d.%d' % sys.version_info[:3])"], {
    encoding: "utf8",
    timeout: 20_000,
    windowsHide: true,
  });
  if (r.status !== 0 || typeof r.stdout !== "string") return null;
  const v = r.stdout.trim();
  return /^\d+\.\d+\.\d+$/.test(v) ? v : null;
}

function pythonOk(version: string | null): version is string {
  if (!version) return false;
  const [major, minor] = version.split(".").map(Number) as [number, number];
  return major > MIN_PYTHON[0] || (major === MIN_PYTHON[0] && minor >= MIN_PYTHON[1]);
}

/** Exécutables Python embarqués à côté d'un Blender (dossier « 4.5/python/bin »), du plus récent au plus ancien. */
export function bundledPythonPaths(blender: BlenderLocation, options: LocateOptions = {}): string[] {
  const ctx = context(options);
  const p = ctx.path;
  const exeDir = p.dirname(blender.command);
  // macOS : Blender.app/Contents/MacOS/Blender -> Blender.app/Contents/Resources/<v>/python/bin
  const root = ctx.platform === "darwin" ? p.join(exeDir, "..", "Resources") : exeDir;
  const versions = ctx.fs
    .list(root)
    .filter((name) => /^\d+\.\d+$/.test(name))
    .sort((a, b) => compareVersions(b, a));
  const out: string[] = [];
  for (const v of versions) {
    const bin = p.join(root, v, "python", "bin");
    if (ctx.platform === "win32") {
      out.push(p.join(bin, "python.exe"));
    } else {
      const names = ctx.fs
        .list(bin)
        .filter((name) => /^python3(\.\d+)?$/.test(name))
        .sort((a, b) => b.length - a.length || (a < b ? 1 : -1));
      out.push(...names.map((name) => p.join(bin, name)));
    }
  }
  return out;
}

/** Localise un Python ≥ 3.10 pour le moteur pur ; lève `PythonNotFoundError`. */
export function locatePython(options: LocatePythonOptions = {}): PythonLocation {
  const ctx = context(options);
  const probe = options.probe ?? defaultProbe;
  const searched: string[] = [];
  const fromEnv = envVar(ctx, "TERRALOOM_PYTHON")?.trim();
  if (fromEnv) {
    searched.push(fromEnv);
    const v = probe(fromEnv, []);
    if (pythonOk(v)) return { command: fromEnv, args: [], source: "env", version: v };
    throw new PythonNotFoundError(
      "python.env_invalid",
      `TERRALOOM_PYTHON désigne « ${fromEnv} », qui ${v ? `est Python ${v} (≥ ${MIN_PYTHON.join(".")} requis)` : "ne répond pas comme un Python"}.`,
      searched,
    );
  }
  const candidates: Array<[string, string[]]> =
    ctx.platform === "win32"
      ? [["python", []], ["py", ["-3"]], ["python3", []]]
      : [["python3", []], ["python", []]];
  for (const [command, args] of candidates) {
    searched.push([command, ...args].join(" "));
    const v = probe(command, args);
    if (pythonOk(v)) return { command, args, source: "path", version: v };
  }
  if (options.blender) {
    for (const command of bundledPythonPaths(options.blender, options)) {
      searched.push(command);
      if (!ctx.fs.isFile(command)) continue;
      const v = probe(command, []);
      if (pythonOk(v)) return { command, args: [], source: "blender", version: v };
    }
  }
  throw new PythonNotFoundError(
    "python.not_found",
    `Python ≥ ${MIN_PYTHON.join(".")} introuvable : installez-le ou indiquez-le dans TERRALOOM_PYTHON.`,
    searched,
  );
}

/** Comme `locatePython`, mais renvoie null au lieu de lever (sauf configuration explicite invalide). */
export function findPython(options: LocatePythonOptions = {}): PythonLocation | null {
  try {
    return locatePython(options);
  } catch (e) {
    if (e instanceof PythonNotFoundError && e.code === "python.not_found") return null;
    throw e;
  }
}
