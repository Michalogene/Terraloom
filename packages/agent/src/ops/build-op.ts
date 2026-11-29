/**
 * Construction d'un monde dans un projet Godot. Tout est calculé AVANT la première écriture ; si un seul
 * fichier existant devait changer sans accord, rien n'est écrit et la liste est rendue à l'agent.
 *
 *   addons/terraloom/**                    greffon (Apache-2.0), recopié tel quel
 *   terraloom/worlds/<id>.tlw              le monde, importé par le greffon
 *   terraloom/<id>.tscn                    scène d'ouverture (à l'utilisateur ensuite)
 *   terraloom/sources/<id>.blueprint.json  l'intention, pour reconstruire
 *   terraloom/sources/<id>.report.json     rapport du solveur
 *   terraloom/sources/<id>.preview.png     aperçu vu du dessus
 *   project.godot                          créé (`create`) ou complété (`enablePlugin`), sinon intact
 *   terraloom.lock                         à la racine du projet, s'il n'existe pas
 */
import { z, type MapBlueprint, type WorldSolution } from "@terraloom/contracts";
import { WorldPackageError, createExporter, createZip } from "@terraloom/exporters";
import { createFileFetcher, type FileStats } from "../catalog/files";
import { resolveAssets, type AssetReport } from "../catalog/n2";
import { TEXTURE_QUALITIES, resolveTextures, type TextureQuality, type TextureReport } from "../catalog/textures";
import type { LoadedCatalog } from "../catalog/load";
import { lockWrite } from "../catalog/lock";
import type { ContentCache } from "../catalog/cache";
import { TerraloomError } from "../errors";
import { addonFiles } from "../godot/addon";
import { GODOT_PROJECT_FILE, assertGodot4, newProjectFile, openingScene, pluginState } from "../godot/project";
import { isReservedFileName, type OverwriteConsent, type PlannedWrite, type ProjectRoot, type WritePlan } from "../io/project-root";
import { safeMessage } from "../text";
import type { Preview } from "../preview/render";
import { blueprintFields } from "./authoring-ops";
import { previewSizeField, type WorldReport } from "./world-ops";

export const BuildInputSchema = z.strictObject({
  ...blueprintFields,
  godotDir: z.string().min(1).max(512).default(".").describe("Dossier du projet Godot, relatif au dossier du projet."),
  create: z.boolean().default(false).describe("Créer un project.godot minimal s'il n'y en a pas."),
  enablePlugin: z.boolean().default(false).describe("Accord de l'utilisateur pour activer le greffon dans un project.godot existant."),
  overwrite: z
    .union([z.literal("none"), z.literal("all"), z.array(z.string().min(1).max(512)).min(1).max(200)])
    .default("none")
    .describe("Accord EXPLICITE de l'utilisateur pour écraser : « all » (tous les conflits signalés) ou la liste des chemins."),
  sizePx: previewSizeField,
  textureQuality: z
    .enum(TEXTURE_QUALITIES)
    .default("2k")
    .describe("Résolution visée des textures complètes, téléchargées chez l'éditeur CC0 et mises en cache ; hors ligne, les aperçus livrés avec Terraloom sont gardés."),
});
export type BuildInput = z.output<typeof BuildInputSchema>;

const MAX_PROJECT_FILE_BYTES = 4 * 1024 * 1024;
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const json = (v: unknown): Uint8Array => utf8(`${JSON.stringify(v, null, 2)}\n`);

export interface GodotTarget {
  root: ProjectRoot;
  /** Contenu actuel de project.godot ; null : à créer. */
  projectFile: string | null;
}

/** Vérifie la cible avant le moindre calcul. */
export function openGodotTarget(root: ProjectRoot, input: BuildInput): GodotTarget {
  if (input.godotDir.split(/[\\/]/).some((s) => s.startsWith(".") && s !== "." && s !== "..")) throw new TerraloomError("path.outside", "le projet Godot ne peut pas être dans un dossier caché");
  const target = root.sub(input.godotDir);
  const bytes = target.read(GODOT_PROJECT_FILE, MAX_PROJECT_FILE_BYTES);
  if (bytes === null) {
    if (!input.create) throw new TerraloomError("godot.not_a_project", "aucun project.godot dans le dossier cible", { hint: "Indiquer le dossier d'un projet Godot existant (godotDir), ou demander sa création (create)." });
    return { root: target, projectFile: null };
  }
  const text = Buffer.from(bytes).toString("utf8");
  assertGodot4(text);
  return { root: target, projectFile: text };
}

export function assertUsableId(blueprint: MapBlueprint): void {
  if (isReservedFileName(blueprint.id)) throw new TerraloomError("blueprint.reserved_id", "l'id du blueprint est un nom réservé par Windows", { hint: "Choisir un autre id." });
}

export interface PackedWorld {
  tlw: Uint8Array;
  files: number;
  stats: FileStats;
  textures: TextureReport;
  /** Fichiers N2 des assets (GLB normalisés, imposteurs) : chaînes complètes ou repli N0. */
  assets: AssetReport;
}

export async function packWorld(
  world: WorldSolution,
  loaded: LoadedCatalog,
  deps: { cache: ContentCache; fetchImpl: typeof fetch; timeoutMs: number; starterFilesDir: string; textureQuality?: TextureQuality; offline?: boolean; signal?: AbortSignal | undefined },
): Promise<PackedWorld> {
  const resolved = await resolveTextures(world, { ...deps, quality: deps.textureQuality ?? "2k" });
  const assets = await resolveAssets(resolved.world, deps);
  const known = new Map([...resolved.known, ...assets.known]);
  const { fetchBytes, stats } = createFileFetcher(loaded.catalog, loaded.fileOrigins, { ...deps, textures: known });
  try {
    const files = await createExporter("godot", { fetchBytes }).export(assets.world, { embedAssets: true, ...(deps.signal ? { signal: deps.signal } : {}) });
    return { tlw: createZip(files), files: files.length, stats, textures: resolved.report, assets: assets.report };
  } catch (cause) {
    if (deps.signal?.aborted) throw new TerraloomError("aborted", "opération annulée", { cause });
    const inner = cause instanceof Error && cause.cause instanceof TerraloomError ? cause.cause : cause;
    if (inner instanceof TerraloomError) throw inner;
    if (cause instanceof WorldPackageError) throw new TerraloomError("build.failed", `paquet impossible à écrire (${cause.code}) : ${safeMessage(cause.message)}`, { cause });
    throw cause;
  }
}

export interface BuildParts {
  target: GodotTarget;
  blueprint: MapBlueprint;
  world: WorldSolution;
  packed: PackedWorld;
  report: WorldReport;
  preview: Preview;
  addonDir: string;
}

export interface BuildPlan {
  godot: WritePlan;
  paths: { tlw: string; scene: string; blueprint: string; report: string; preview: string };
  pluginEnabled: boolean;
}

export function planBuild(parts: BuildParts, input: BuildInput): BuildPlan {
  const { blueprint, world, target } = parts;
  const id = blueprint.id;
  const paths = {
    tlw: `terraloom/worlds/${id}.tlw`,
    scene: `terraloom/${id}.tscn`,
    blueprint: `terraloom/sources/${id}.blueprint.json`,
    report: `terraloom/sources/${id}.report.json`,
    preview: `terraloom/sources/${id}.preview.png`,
  };
  const writes: PlannedWrite[] = [
    ...addonFiles(parts.addonDir),
    { path: "terraloom/sources/.gdignore", data: new Uint8Array(0), mode: "create_only" },
    { path: paths.blueprint, data: json(blueprint), text: true },
    { path: paths.report, data: json(parts.report), text: true },
    { path: paths.preview, data: parts.preview.png },
    { path: paths.tlw, data: parts.packed.tlw },
    { path: paths.scene, data: utf8(openingScene(world, paths.tlw)), text: true, mode: "create_only" },
  ];
  let pluginEnabled: boolean;
  if (target.projectFile === null) {
    writes.push({ path: GODOT_PROJECT_FILE, data: utf8(newProjectFile(blueprint.title, paths.scene)), text: true });
    pluginEnabled = true;
  } else {
    const state = pluginState(target.projectFile);
    pluginEnabled = state.enabled;
    if (!state.enabled && input.enablePlugin) {
      if (state.updated === null) throw new TerraloomError("godot.project_unreadable", "la liste des greffons de project.godot n'est pas sous une forme reconnue", { hint: "Activer « Terraloom World Importer » dans Projet > Paramètres du projet > Plugins, puis reconstruire sans enablePlugin." });
      writes.push({ path: GODOT_PROJECT_FILE, data: utf8(state.updated), mode: "consented" });
      pluginEnabled = true;
    }
  }
  const godot = target.root.plan(writes, input.overwrite satisfies OverwriteConsent);
  return { godot, paths, pluginEnabled };
}

/** Écrit tout, ou rien : verrou compris, aucun conflit n'est toléré. */
export function commitBuild(plan: BuildPlan, target: GodotTarget, root: ProjectRoot, loaded: LoadedCatalog): { lockCreated: boolean } {
  if (plan.godot.conflicts.length > 0)
    throw new TerraloomError("build.conflict", `${plan.godot.conflicts.length} fichier(s) existant(s) seraient écrasés : rien n'a été écrit`, {
      hint: "Montrer la liste à l'utilisateur ; avec son accord, relancer avec overwrite (« all » ou ces chemins), ou changer l'id du blueprint.",
      details: { conflicts: plan.godot.conflicts.slice(0, 60), conflictsOmitted: Math.max(0, plan.godot.conflicts.length - 60) },
    });
  target.root.commit(plan.godot);
  if (loaded.locked) return { lockCreated: false };
  root.commit(root.plan([lockWrite(loaded.lock)]));
  return { lockCreated: true };
}
