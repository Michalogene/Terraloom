/**
 * Chargeur du catalogue consommé par le solveur, le Studio et les maps.
 *
 * Source : l'instantané STATIQUE publié par le Publisher (`NEXT_PUBLIC_CATALOG_URL` =
 * `https://<cdn>/catalog/latest.json`), complété par le catalogue de départ livré avec le code.
 * Aucune lecture de la base : générer une map ne consomme aucune requête Supabase (ARCHITECTURE.md §4.4).
 *
 * Sans adresse, ou si le CDN est injoignable ou illisible, le catalogue de départ seul est utilisé et
 * `notice` le dit. Une entrée isolée invalide est écartée, jamais bloquante.
 *
 * Le site ne télécharge pas les fichiers N2 du socle (releases GitHub, jusqu'à l'étape 6) : le catalogue
 * rendu en est privé (`withoutN2`), chaque asset garde ses niveaux N0.
 */
import {
  AssetManifestSchema,
  BiomeRuleSchema,
  GeneratorSpecSchema,
  LightingPresetSchema,
  MaterialDefSchema,
  ReferenceBlueprintSchema,
  StyleKitSchema,
  type CatalogSnapshot,
} from "@terraloom/contracts";
import {
  STARTER_CATALOG,
  STARTER_VERSION,
  mergeWithStarter,
  parseCatalogVersion,
  withoutN2,
} from "@terraloom/starter-catalog";
import { readPublicEnv, type PublicEnv } from "@/lib/public-env";

export type CatalogOrigin = "published" | "starter";

/** Entrée de l'instantané écartée parce qu'elle ne respecte pas son contrat. */
export interface DroppedCatalogEntry {
  collection: string;
  index: number;
  id: string | null;
  message: string;
}

export interface LoadedCatalog {
  catalog: CatalogSnapshot;
  /** `starter` : aucun contenu publié n'a pu être lu. */
  origin: CatalogOrigin;
  /** Message pour l'utilisateur quand le résultat n'est pas celui attendu ; null sinon. */
  notice: string | null;
  dropped: DroppedCatalogEntry[];
  /** Vrai si le catalogue est exactement celui de la version demandée (toujours vrai sans demande). */
  exact: boolean;
}

export interface CatalogLoadOptions {
  /** Version d'une map enregistrée : l'instantané immuable correspondant est recherché. */
  version?: string;
  env?: PublicEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 20_000;

/** Adresse de l'instantané courant, ou null si elle est absente ou invalide. */
export function resolveCatalogUrl(env: PublicEnv = readPublicEnv()): URL | null {
  const raw = env.NEXT_PUBLIC_CATALOG_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
    return url.pathname.endsWith(".json") ? url : null;
  } catch {
    return null;
  }
}

interface EntrySchema<T> {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> } };
}

/**
 * Valide un instantané entrée par entrée. Lève seulement si l'enveloppe elle-même est illisible
 * (pas un objet, pas de version) ; une entrée invalide ou en double est écartée et consignée.
 */
export function parseCatalogLeniently(raw: unknown): { snapshot: CatalogSnapshot; dropped: DroppedCatalogEntry[] } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("l'instantané du catalogue n'est pas un objet JSON");
  }
  const source = raw as Record<string, unknown>;
  if (typeof source.version !== "string" || source.version.length === 0) {
    throw new Error("l'instantané du catalogue n'a pas de version");
  }
  const dropped: DroppedCatalogEntry[] = [];

  function collect<T extends { id: string }>(collection: string, schema: EntrySchema<T>): T[] {
    const list = source[collection];
    if (list === undefined) return [];
    if (!Array.isArray(list)) {
      dropped.push({ collection, index: -1, id: null, message: "liste attendue" });
      return [];
    }
    const out = new Map<string, T>();
    list.forEach((entry: unknown, index) => {
      const id = typeof entry === "object" && entry !== null && "id" in entry && typeof entry.id === "string" ? entry.id : null;
      const parsed = schema.safeParse(entry);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        dropped.push({ collection, index, id, message: issue ? `${issue.path.join(".")} : ${issue.message}` : "entrée invalide" });
      } else if (out.has(parsed.data.id)) {
        dropped.push({ collection, index, id, message: "identifiant en double" });
      } else {
        out.set(parsed.data.id, parsed.data);
      }
    });
    return [...out.values()];
  }

  return {
    snapshot: {
      version: source.version,
      generatedAt: typeof source.generatedAt === "string" && source.generatedAt.length >= 10 ? source.generatedAt : STARTER_CATALOG.generatedAt,
      baseUrl: typeof source.baseUrl === "string" ? source.baseUrl : "",
      assets: collect("assets", AssetManifestSchema),
      materials: collect("materials", MaterialDefSchema),
      biomes: collect("biomes", BiomeRuleSchema),
      styleKits: collect("styleKits", StyleKitSchema),
      lightingPresets: collect("lightingPresets", LightingPresetSchema),
      generators: collect("generators", GeneratorSpecSchema),
      blueprints: collect("blueprints", ReferenceBlueprintSchema),
    },
    dropped,
  };
}

async function fetchSnapshot(url: URL, immutable: boolean, options: CatalogLoadOptions) {
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const init: RequestInit & { next?: { revalidate: number } } = {
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  };
  // Serveur Next.js : lecture partagée pendant 5 min. Navigateur : « latest » est toujours revalidé.
  if (typeof window === "undefined") init.next = { revalidate: immutable ? 86_400 : 300 };
  else if (!immutable) init.cache = "no-cache";

  const response = await doFetch(url, init);
  if (!response.ok) throw new Error(`réponse ${response.status}`);
  return parseCatalogLeniently(await response.json());
}

const starterOnly = (notice: string | null, exact: boolean): LoadedCatalog => ({
  catalog: STARTER_CATALOG,
  origin: "starter",
  notice,
  dropped: [],
  exact,
});

function reportDropped(dropped: readonly DroppedCatalogEntry[]): void {
  if (dropped.length === 0) return;
  console.warn(
    `[catalogue] ${dropped.length} entrée(s) invalide(s) écartée(s) : ${dropped
      .slice(0, 5)
      .map((d) => `${d.collection}/${d.id ?? d.index} (${d.message})`)
      .join(" ; ")}`,
  );
}

async function loadCurrent(options: CatalogLoadOptions): Promise<LoadedCatalog> {
  const env = options.env ?? readPublicEnv();
  const url = resolveCatalogUrl(env);
  if (!url) {
    return starterOnly(
      env.NEXT_PUBLIC_CATALOG_URL?.trim()
        ? "NEXT_PUBLIC_CATALOG_URL n'est pas une adresse https valide vers un fichier .json : catalogue de départ utilisé."
        : null,
      true,
    );
  }
  try {
    const { snapshot, dropped } = await fetchSnapshot(url, false, options);
    reportDropped(dropped);
    return {
      catalog: mergeWithStarter(snapshot),
      origin: "published",
      notice: dropped.length > 0 ? `${dropped.length} entrée(s) invalide(s) du catalogue publié ont été ignorées.` : null,
      dropped,
      exact: true,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return starterOnly(`Catalogue publié injoignable (${reason}) : catalogue de départ utilisé.`, true);
  }
}

async function loadVersion(version: string, options: CatalogLoadOptions): Promise<LoadedCatalog> {
  const wanted = parseCatalogVersion(version);
  if (wanted.published === null) {
    if (wanted.starter === STARTER_VERSION) return starterOnly(null, true);
  } else if (wanted.starter === null || wanted.starter === STARTER_VERSION) {
    const latest = resolveCatalogUrl(options.env ?? readPublicEnv());
    if (latest) {
      try {
        const url = new URL(`${encodeURIComponent(wanted.published)}.json`, latest);
        const { snapshot, dropped } = await fetchSnapshot(url, true, options);
        if (snapshot.version === wanted.published) {
          reportDropped(dropped);
          const catalog = wanted.starter === null ? snapshot : mergeWithStarter(snapshot);
          return { catalog, origin: "published", notice: null, dropped, exact: true };
        }
      } catch {
        // Version introuvable : on recalcule avec le catalogue courant, en le disant.
      }
    }
  }
  const current = await loadCurrent(options);
  if (current.catalog.version === version) return current;
  return {
    ...current,
    exact: false,
    notice: `Cette map a été enregistrée avec le catalogue « ${version} », introuvable ici ; elle est recalculée avec « ${current.catalog.version} » et peut différer.`,
  };
}

const cache = new Map<string, Promise<LoadedCatalog>>();

/** Vide le cache (tests, nouvelle tentative explicite). */
export function resetCatalogCache(): void {
  cache.clear();
}

/** Charge le catalogue ; jamais d'exception. Un résultat dégradé n'est pas gardé en cache. */
export function loadCatalog(options: CatalogLoadOptions = {}): Promise<LoadedCatalog> {
  const run = async (): Promise<LoadedCatalog> => {
    const loaded = await (options.version ? loadVersion(options.version, options) : loadCurrent(options));
    return { ...loaded, catalog: withoutN2(loaded.catalog) };
  };
  if (options.env || options.fetchImpl) return run();
  // Le cache du serveur est celui de `fetch` (revalidation) : un module y vit trop longtemps.
  if (typeof window === "undefined") return run();

  const key = options.version ?? "";
  const known = cache.get(key);
  if (known) return known;
  const promise = run();
  cache.set(key, promise);
  void promise.then((loaded) => {
    if (loaded.notice !== null) cache.delete(key);
  });
  return promise;
}
