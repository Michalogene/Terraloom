/**
 * Écrit le MONDE DE CALIBRATION sur disque (dossier + archive `.tlw`) pour valider un importeur
 * moteur à la main (README de chaque importeur) ou dans les tests (`test/godot.test.ts`).
 *
 *   npm --prefix packages exec -- tsx packages/exporters/scripts/calibration-world.ts <dossier> [options]
 *   (depuis la racine du dépôt)
 *
 *   --target godot|unity|unreal|generic   cible du LISEZMOI (godot par défaut ; le format est commun)
 *   --no-textures                         couche de base sans damier (couleurs de secours seules)
 *   --remote <url>                        n'embarque rien : LOD et textures référencés sous <url>
 *                                         (les fichiers à servir sont écrits dans <dossier>/catalog/)
 *   --force                               remplace un monde de calibration déjà présent
 *
 * La flèche en L est construite par le blender-sdk avec son moteur Python pur (aucun Blender
 * requis) : Python ≥ 3.10 doit être trouvable (`TERRALOOM_PYTHON`, PATH ou Blender).
 * Outil Node (E/S) : il ne fait pas partie de la partie écriture, pure, des exporteurs.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ExportTargetSchema, type AssetManifest, type ExportTarget, type ExportedFile, type WorldPackageManifest, type WorldSolution } from "@terraloom/contracts";
import { CALIBRATION_DESCRIPTOR, CALIBRATION_RECIPE, findPython, runRecipe, type RuntimeEngine } from "@terraloom/blender-sdk";
import { buildCalibrationWorld, buildWorldPackage, calibrationTextures, createZip, CALIBRATION_WORLD } from "../src/index";

/** URL fictive sous laquelle le catalogue de calibration est « téléchargé » quand il est embarqué. */
export const CALIBRATION_EMBED_BASE_URL = "https://calibration.terraloom.invalid/catalog";

export interface CalibrationArrow {
  manifest: AssetManifest;
  /** Fichiers du catalogue de calibration (LOD, collision, textures) par URI relative du catalogue. */
  catalogFiles: Map<string, Uint8Array>;
}

/** Moteur Python pur du blender-sdk, ou `null` si aucun Python ≥ 3.10 n'est trouvable. */
export function calibrationEngine(): RuntimeEngine | null {
  const python = findPython();
  return python ? { kind: "python", python } : null;
}

/** Construit la flèche en L (moteur Python pur par défaut) et rassemble les fichiers du catalogue. */
export async function buildCalibrationArrow(engine: RuntimeEngine | null = calibrationEngine()): Promise<CalibrationArrow> {
  if (!engine) throw new Error("Python ≥ 3.10 introuvable : définir TERRALOOM_PYTHON pour construire la flèche de calibration.");
  const work = mkdtempSync(join(tmpdir(), "terraloom-calibration-arrow-"));
  try {
    const run = await runRecipe(CALIBRATION_RECIPE, { outDir: join(work, "arrow"), engine, descriptor: CALIBRATION_DESCRIPTOR, thumbnails: false });
    if (run.status !== "ok" || !run.manifest) throw new Error(`flèche de calibration refusée par la porte G1 : ${run.issues.map((i) => i.message).join(" ; ")}`);
    const catalogFiles = new Map<string, Uint8Array>();
    const take = (uri: string) => {
      const name = uri.split("/").pop() as string;
      catalogFiles.set(uri, new Uint8Array(readFileSync(join(run.outDir, name))));
    };
    for (const lod of run.manifest.lods) take(lod.uri);
    if (run.manifest.collision.uri) take(run.manifest.collision.uri);
    for (const [uri, data] of Object.entries(calibrationTextures())) catalogFiles.set(uri, data);
    return { manifest: run.manifest, catalogFiles };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export interface WriteCalibrationOptions {
  /** Dossier qui reçoit `<id>/` (le paquet en clair) et `<id>.tlw` (la même chose en zip). */
  outDir: string;
  target?: ExportTarget;
  textures?: boolean;
  /** URL de base distante : rien n'est embarqué, les fichiers à servir vont dans `<outDir>/catalog/`. */
  remoteBaseUrl?: string;
  /** Remplacer un monde déjà écrit. */
  force?: boolean;
  /** Flèche déjà construite (évite de relancer le blender-sdk). */
  arrow?: CalibrationArrow;
  /** Variante de la solution avant l'export (ex. `withCalibrationCover`). */
  mutate?: (solution: WorldSolution) => WorldSolution;
}

export interface WrittenCalibrationWorld {
  folder: string;
  tlw: string;
  /** Dossier des fichiers du catalogue à servir (mode `remoteBaseUrl`), sinon null. */
  catalogDir: string | null;
  manifest: WorldPackageManifest;
  solution: WorldSolution;
  files: ExportedFile[];
  arrow: CalibrationArrow;
}

function writeTree(root: string, files: Iterable<{ path: string; data: Uint8Array }>): void {
  for (const file of files) {
    const path = join(root, ...file.path.split("/"));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.data);
  }
}

/** Exporte le monde de calibration et l'écrit sur disque. */
export async function writeCalibrationWorld(options: WriteCalibrationOptions): Promise<WrittenCalibrationWorld> {
  const outDir = resolve(options.outDir);
  const folder = join(outDir, CALIBRATION_WORLD.id);
  const tlw = `${folder}.tlw`;
  const catalogDir = options.remoteBaseUrl ? join(outDir, "catalog") : null;
  for (const existing of [folder, tlw, ...(catalogDir ? [catalogDir] : [])]) {
    if (!existsSync(existing)) continue;
    if (!options.force) throw new Error(`« ${existing} » existe déjà : choisir un autre dossier ou passer --force.`);
    rmSync(existing, { recursive: true, force: true });
  }
  const arrow = options.arrow ?? (await buildCalibrationArrow());
  const remote = options.remoteBaseUrl ?? null;
  const base = buildCalibrationWorld(arrow.manifest, { baseUrl: remote ?? CALIBRATION_EMBED_BASE_URL, textures: options.textures ?? true });
  const solution = options.mutate ? options.mutate(base) : base;
  const prefix = `${CALIBRATION_EMBED_BASE_URL}/`;
  const built = await buildWorldPackage(
    solution,
    options.target ?? "godot",
    { embedAssets: remote === null },
    {
      fetchBytes: async (url) => {
        const data = url.startsWith(prefix) ? arrow.catalogFiles.get(url.slice(prefix.length)) : undefined;
        if (!data) throw new Error(`fichier de calibration inconnu : ${url}`);
        return data;
      },
    },
  );
  mkdirSync(folder, { recursive: true });
  writeTree(folder, built.files);
  writeFileSync(tlw, createZip(built.files));
  if (catalogDir) writeTree(catalogDir, [...arrow.catalogFiles].map(([path, data]) => ({ path, data })));
  return { folder, tlw, catalogDir, manifest: built.manifest, solution, files: built.files, arrow };
}

// ---------- ligne de commande ----------

function usage(message: string): never {
  console.error(`calibration-world : ${message}`);
  console.error("usage : npm --prefix packages exec -- tsx packages/exporters/scripts/calibration-world.ts <dossier> [--target godot|unity|unreal|generic] [--no-textures] [--remote <url>] [--force]");
  process.exit(2);
}

async function main(argv: string[]): Promise<void> {
  let outDir: string | null = null;
  let target: ExportTarget = "godot";
  let textures = true;
  let remoteBaseUrl: string | undefined;
  let force = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--target") {
      const value = argv[++i];
      if (!value || !ExportTargetSchema.options.includes(value as ExportTarget)) usage(`cible inconnue « ${value ?? ""} »`);
      target = value as ExportTarget;
    } else if (arg === "--no-textures") textures = false;
    else if (arg === "--remote") {
      remoteBaseUrl = argv[++i];
      if (!remoteBaseUrl || !/^https?:\/\//.test(remoteBaseUrl)) usage("--remote attend une URL http(s)");
    } else if (arg === "--force") force = true;
    else if (arg.startsWith("--")) usage(`option inconnue « ${arg} »`);
    else if (outDir === null) outDir = arg;
    else usage("un seul dossier de sortie attendu");
  }
  if (outDir === null) usage("dossier de sortie manquant");
  const written = await writeCalibrationWorld({ outDir, target, textures, ...(remoteBaseUrl ? { remoteBaseUrl } : {}), force });
  console.log(`Monde de calibration écrit (${written.manifest.world.totalInstances} instances, ${written.files.length} fichiers) :`);
  console.log(`  dossier  ${written.folder}`);
  console.log(`  archive  ${written.tlw}`);
  if (written.catalogDir) console.log(`  catalogue à servir sous ${remoteBaseUrl} : ${written.catalogDir}`);
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(`calibration-world : ${(error as Error)?.message ?? error}`);
    process.exit(1);
  });
}

export const SCRIPT_PATH = fileURLToPath(import.meta.url);
