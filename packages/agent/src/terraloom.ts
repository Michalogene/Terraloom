/**
 * LA bibliothèque : le CLI et le serveur MCP n'en sont que des façades.
 *
 *   const tl = createTerraloom({ projectDir });
 *   const result = await tl.call("validate", { blueprintFile: "monde.json" });
 *
 * Le dossier de projet est fixé par l'hôte à la création, jamais par l'appelant d'une opération : un agent
 * ne peut ni lire ni écrire ailleurs. `call` ne lève pas pour un échec attendu : il rend `ok: false` avec un
 * code stable. Aucune clé, aucune télémétrie, aucune base de données, aucun modèle appelé.
 */
import { ASSET_STANDARD, z } from "@terraloom/contracts";
import { ContentCache, defaultCacheDir } from "./catalog/cache";
import { catalogConfigFromEnv, loadCatalog, type CatalogConfig, type LoadedCatalog } from "./catalog/load";
import { LOCK_FILE, lockWrite, readLock, type TerraloomLock } from "./catalog/lock";
import { TerraloomError, type TerraloomErrorCode } from "./errors";
import { repositoryStarterFilesDir } from "./catalog/starter-files";
import { repositoryAddonDir } from "./godot/addon";
import { ProjectRoot } from "./io/project-root";
import { BriefInputSchema, ValidateInputSchema, blueprintText, briefFor, requireBlueprint, validateBlueprint } from "./ops/authoring-ops";
import { BuildInputSchema, assertUsableId, commitBuild, openGodotTarget, packWorld, planBuild } from "./ops/build-op";
import { DescribeInputSchema, SearchInputSchema, describeEntry, searchCatalog } from "./ops/catalog-ops";
import { PreviewInputSchema, previewData, solveWorld, worldNotices, worldReport } from "./ops/world-ops";
import { renderPreview } from "./preview/render";
import { messageOf, safeMessage } from "./text";

export const AGENT_VERSION = "0.1.0";
/** Exécutable Godot de la machine, donné par l'hôte. Jamais lancé par Terraloom : seulement rendu à l'agent. */
export const ENV_GODOT = "TERRALOOM_GODOT";

// =====================================================================================
// configuration et résultats
// =====================================================================================

export interface TerraloomConfig {
  /** Dossier du projet : seule zone lue et écrite (hors cache). */
  projectDir: string;
  /** Catalogue ; par défaut `TERRALOOM_CATALOG_URL` / `TERRALOOM_CATALOG_SHA256`. */
  catalog?: CatalogConfig;
  env?: Readonly<Record<string, string | undefined>>;
  cacheDir?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Dossier du greffon Godot à recopier (le paquet autonome l'embarque ailleurs). */
  godotAddonDir?: string;
  /** Dossier des fichiers du catalogue de départ (GLB, PNG ; le paquet autonome les embarque ailleurs). */
  starterFilesDir?: string;
  /**
   * Hors ligne : aucune texture complète n'est téléchargée (les aperçus livrés suffisent ; le cache sert
   * encore). Par défaut `TERRALOOM_OFFLINE` (« 1 » ou « true »).
   */
  offline?: boolean;
}

export interface CallOptions {
  signal?: AbortSignal;
  onProgress?: (stage: string, fraction: number) => void;
}

/** Pièce jointe binaire, à rendre à l'agent (image MCP) ou à écrire dans un fichier (CLI). */
export interface Attachment {
  name: string;
  mimeType: "image/png";
  bytes: Uint8Array;
}

export interface CatalogInfo {
  version: string;
  origin: LoadedCatalog["origin"];
  verification: LoadedCatalog["verification"];
  locked: boolean;
}

export interface OperationSuccess<T = unknown> {
  ok: true;
  operation: OperationName;
  data: T;
  catalog: CatalogInfo;
  notices: string[];
  attachments: Attachment[];
}

export interface OperationFailure {
  ok: false;
  /** null : opération inconnue. */
  operation: OperationName | null;
  error: { code: TerraloomErrorCode; message: string; hint: string | null; details: Record<string, unknown> | null };
}

export type OperationResult<T = unknown> = OperationSuccess<T> | OperationFailure;

// =====================================================================================
// registre des opérations
// =====================================================================================

export const LockInputSchema = z.strictObject({
  update: z.boolean().default(false).describe("Accord de l'utilisateur pour remplacer un verrou existant par le catalogue configuré."),
});

/** Nom, rôle et entrée de chaque opération : sert à l'aide du CLI et aux outils MCP. */
export const OPERATIONS = {
  search: { title: "Chercher dans le catalogue", description: "Liste les entrées du catalogue (assets, matériaux, biomes, kits, ambiances, générateurs) correspondant à des mots et des filtres.", input: SearchInputSchema, writes: false },
  describe: { title: "Décrire une entrée", description: "Fiche complète d'une entrée du catalogue, par identifiant exact.", input: DescribeInputSchema, writes: false },
  brief: { title: "Consignes de rédaction", description: "Consignes, identifiants disponibles et JSON Schema pour écrire le MapBlueprint qui répond à une demande.", input: BriefInputSchema, writes: false },
  validate: { title: "Valider un blueprint", description: "Contrôle un MapBlueprint et rend la liste des problèmes à corriger, champ par champ.", input: ValidateInputSchema, writes: false },
  preview: { title: "Aperçu du monde", description: "Calcule le monde et rend une image vue du dessus (PNG) avec le rapport du solveur. N'écrit rien.", input: PreviewInputSchema, writes: false },
  build: { title: "Construire dans Godot", description: "Calcule le monde et l'écrit dans un projet Godot (paquet .tlw, greffon, scène d'ouverture). N'écrase rien sans accord explicite.", input: BuildInputSchema, writes: true },
  lock: { title: "Verrouiller le catalogue", description: `Affiche ou écrit ${LOCK_FILE}, qui fige la version du catalogue du projet.`, input: LockInputSchema, writes: true },
} as const;

export type OperationName = keyof typeof OPERATIONS;
export const OPERATION_NAMES = Object.keys(OPERATIONS) as OperationName[];
export type OperationInput<N extends OperationName> = z.input<(typeof OPERATIONS)[N]["input"]>;

/** JSON Schema de l'entrée d'une opération (outils MCP). */
export function operationJsonSchema(name: OperationName): Record<string, unknown> {
  return z.toJSONSchema(OPERATIONS[name].input, { target: "draft-2020-12", io: "input" }) as Record<string, unknown>;
}

interface Handled<T> {
  data: T;
  notices?: string[];
  attachments?: Attachment[];
}

type Handlers = { [N in OperationName]: (input: z.output<(typeof OPERATIONS)[N]["input"]>, loaded: LoadedCatalog, options: CallOptions) => Promise<Handled<unknown>> | Handled<unknown> };

// =====================================================================================
// moteur
// =====================================================================================

export interface Terraloom {
  readonly projectDir: string;
  call<N extends OperationName>(name: N, input: OperationInput<N>, options?: CallOptions): Promise<OperationResult>;
  /** Même chose pour une entrée non typée (ligne de commande, MCP). */
  callUnknown(name: string, input: unknown, options?: CallOptions): Promise<OperationResult>;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export function createTerraloom(config: TerraloomConfig): Terraloom {
  const env = config.env ?? process.env;
  const root = new ProjectRoot(config.projectDir);
  const cache = new ContentCache(config.cacheDir ?? defaultCacheDir(env));
  const net = { fetchImpl: config.fetchImpl ?? globalThis.fetch, timeoutMs: config.timeoutMs ?? DEFAULT_TIMEOUT_MS };
  const catalogConfig = config.catalog ?? catalogConfigFromEnv(env);
  const addonDir = config.godotAddonDir ?? repositoryAddonDir();
  const starterFilesDir = config.starterFilesDir ?? repositoryStarterFilesDir();
  const offline = config.offline ?? /^(?:1|true)$/i.test(env.TERRALOOM_OFFLINE?.trim() ?? "");

  const load = (lock: TerraloomLock | null, signal?: AbortSignal) => loadCatalog({ config: catalogConfig, lock, cache, ...net, signal });

  const handlers: Handlers = {
    search: (input, loaded) => ({ data: searchCatalog(input, loaded.catalog) }),
    describe: (input, loaded) => ({ data: describeEntry(input, loaded.catalog) }),
    brief: (input, loaded) => ({ data: briefFor(input, loaded.catalog) }),
    validate: (input, loaded) => ({ data: validateBlueprint(blueprintText(input, root), loaded.catalog).data }),

    preview: async (input, loaded, options) => {
      const { blueprint, warnings } = requireBlueprint(blueprintText(input, root), loaded.catalog);
      const world = await solveWorld(blueprint, loaded.catalog, options);
      const report = worldReport(world, warnings);
      const preview = renderPreview(world, input.sizePx);
      return {
        data: { preview: previewData(preview), report, timingsMs: timings(world.report) },
        notices: worldNotices(report),
        attachments: [{ name: `${blueprint.id}-${world.blueprintHash.slice(0, 8)}.png`, mimeType: "image/png", bytes: preview.png }],
      };
    },

    build: async (input, loaded, options) => {
      // Ce qui peut échouer vite échoue avant le calcul.
      const target = openGodotTarget(root, input);
      const { blueprint, warnings } = requireBlueprint(blueprintText(input, root), loaded.catalog);
      assertUsableId(blueprint);
      const world = await solveWorld(blueprint, loaded.catalog, options);
      const report = worldReport(world, warnings);
      const packed = await packWorld(world, loaded, { cache, ...net, starterFilesDir, textureQuality: input.textureQuality, offline, signal: options.signal });
      const preview = renderPreview(world, input.sizePx);
      if (options.signal?.aborted) throw new TerraloomError("aborted", "opération annulée");
      const plan = planBuild({ target, blueprint, world, packed, report, preview, addonDir }, input);
      const { lockCreated } = commitBuild(plan, target, root, loaded);
      const of = (status: string) => plan.godot.entries.filter((e) => e.status === status).map((e) => e.write.path);
      const notices = worldNotices(report);
      if (packed.stats.unverified > 0) notices.push(`${packed.stats.unverified} fichier(s) du catalogue sans empreinte : contenu non vérifié.`);
      if (packed.textures.preview > 0)
        notices.push(`${packed.textures.preview} texture(s) restée(s) en aperçu (${[...new Set(packed.textures.fallbacks.map((f) => f.reason))].join(", ")}) : le monde est complet mais moins détaillé ; reconstruire une fois en ligne pour les versions complètes.`);
      if (packed.textures.raisedForDensity.length > 0)
        notices.push(`${packed.textures.raisedForDensity.length} matériau(x) en version plus grande que la qualité demandée, pour tenir la densité de texels du standard (${ASSET_STANDARD.texelDensityPxPerM} px/m).`);
      if (packed.textures.sources.length > 0) notices.push(`Textures complètes : ${packed.textures.sources.join(", ")}, sous licence CC0.`);
      if (packed.assets.reduced > 0)
        notices.push(`${packed.assets.reduced} modèle(s) réduit(s) à leur version légère livrée avec Terraloom (${[...new Set(packed.assets.fallbacks.map((f) => f.reason))].join(", ")}) : reconstruire une fois en ligne pour les modèles complets (GitHub Releases, mis en cache).`);
      const kept = of("keep").filter((p) => !p.endsWith(".gdignore"));
      if (kept.length > 0) notices.push(`Conservé(s) tel(s) quel(s) : ${kept.join(", ")}. La caméra peut ne plus correspondre au nouveau monde ; pour le régénérer, avec l'accord de l'utilisateur, nommer ce chemin dans overwrite.`);
      if (!plan.pluginEnabled) notices.push("Le greffon n'est pas activé dans project.godot : avec l'accord de l'utilisateur, relancer avec enablePlugin, ou l'activer dans Projet > Paramètres du projet > Plugins. Sans lui, Godot n'importe pas le .tlw.");
      return {
        data: {
          godotProject: input.godotDir,
          scene: `res://${plan.paths.scene}`,
          world: `res://${plan.paths.tlw}`,
          package: { bytes: packed.tlw.byteLength, files: packed.files, catalogFiles: packed.stats, textures: packed.textures, assets: packed.assets },
          written: { created: of("create"), replaced: of("replace"), unchanged: of("identical").length, kept: of("keep"), lockCreated },
          pluginEnabled: plan.pluginEnabled,
          ...godotCommands(env, target.root.dir, plan.paths.scene),
          next: "Ouvrir la scène dans l'éditeur Godot 4.4+ : lancer `open.command` avec `open.args`, en arrière-plan (l'éditeur reste ouvert ; il importe le monde à la première ouverture). Sa vue part de l'origine, souvent sous le terrain : pour VOIR le monde par la caméra, une fois l'import fini, lancer `run` (ou F6 dans l'éditeur).",
          preview: previewData(preview),
          report,
          timingsMs: timings(world.report),
        },
        notices,
        attachments: [{ name: `${blueprint.id}-${world.blueprintHash.slice(0, 8)}.png`, mimeType: "image/png", bytes: preview.png }],
      };
    },

    lock: async (input, loaded) => {
      const plan = root.plan([lockWrite(loaded.lock, input.update)]);
      if (!loaded.locked) root.commit(plan);
      const status = plan.entries[0]?.status;
      return { data: { file: LOCK_FILE, status: status === "create" ? "created" : status === "replace" ? "replaced" : "unchanged", lock: loaded.lock } };
    },
  };

  async function run(name: string, raw: unknown, options: CallOptions = {}): Promise<OperationResult> {
    const operation = (OPERATION_NAMES as string[]).includes(name) ? (name as OperationName) : null;
    if (operation === null) return failure(null, new TerraloomError("input.invalid", `opération inconnue ; connues : ${OPERATION_NAMES.join(", ")}`));
    try {
      const parsed = OPERATIONS[operation].input.safeParse(raw ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues.slice(0, 10).map((i) => ({ path: safeMessage(i.path.map(String).join(".")), message: safeMessage(i.message) }));
        throw new TerraloomError("input.invalid", `entrée invalide pour ${operation}`, { details: { issues } });
      }
      if (options.signal?.aborted) throw new TerraloomError("aborted", "opération annulée");
      // `lock --update` ignore le verrou existant, même illisible : c'est son rôle.
      const updating = operation === "lock" && (parsed.data as { update: boolean }).update;
      const loaded = await load(updating ? null : readLock(root), options.signal);
      const handler = handlers[operation] as (input: unknown, loaded: LoadedCatalog, options: CallOptions) => Promise<Handled<unknown>> | Handled<unknown>;
      const handled = await handler(parsed.data, loaded, options);
      return {
        ok: true,
        operation,
        data: handled.data,
        catalog: { version: loaded.catalog.version, origin: loaded.origin, verification: loaded.verification, locked: loaded.locked },
        notices: [...loaded.notices, ...(handled.notices ?? [])],
        attachments: handled.attachments ?? [],
      };
    } catch (cause) {
      return failure(operation, cause);
    }
  }

  return { projectDir: root.dir, call: run, callUnknown: run };
}

/** Godot à lancer : celui que l'hôte désigne (`TERRALOOM_GODOT`), sinon celui du PATH. Arguments séparés : rien à échapper. */
function godotCommands(env: Readonly<Record<string, string | undefined>>, dir: string, scene: string): Record<"open" | "run", { command: string; args: string[] }> {
  const command = env[ENV_GODOT]?.trim() || "godot";
  const args = ["--path", dir, `res://${scene}`];
  return { open: { command, args: ["--editor", ...args] }, run: { command, args } };
}

function timings(report: { durationMs: number }): { solve: number } {
  return { solve: Math.round(report.durationMs) };
}

function failure(operation: OperationName | null, cause: unknown): OperationFailure {
  const e = cause instanceof TerraloomError ? cause : new TerraloomError("internal", `erreur inattendue : ${messageOf(cause)}`, { cause });
  return { ok: false, operation, error: { code: e.code, message: safeMessage(e.message), hint: e.hint, details: e.details } };
}
