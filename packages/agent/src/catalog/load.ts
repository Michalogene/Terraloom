/**
 * Chargeur de catalogue commun au CLI et au serveur MCP.
 *
 *   verrou présent    exactement le catalogue verrouillé (cache, sinon réseau, SHA-256 exigé), ou une erreur
 *   CDN configuré     instantané téléchargé, vérifié (empreinte exigée si elle est donnée, sinon empreinte
 *                     de contenu portée par la version), complété par le catalogue de départ
 *   rien              catalogue de départ livré avec le code, aucun accès réseau
 *
 * Jamais de repli silencieux : un CDN configuré mais injoignable est une erreur, car un autre catalogue
 * donnerait un autre monde. Aucune base de données, aucune télémétrie.
 */
import type { AssetManifest, CatalogSnapshot, MaterialDef } from "@terraloom/contracts";
import { Sha256Schema, CONTRACTS_VERSION } from "@terraloom/contracts";
import { STARTER_CATALOG, mergeWithStarter } from "@terraloom/starter-catalog";
import { WORLD_SOLVER_VERSION } from "@terraloom/world-solver";
import { TerraloomError } from "../errors";
import { download, safeUrl, sha256 } from "../io/http";
import type { ContentCache } from "./cache";
import { makeLock, type TerraloomLock } from "./lock";
import { contentSha256, contentVersionMatches, decodeSnapshot, parseSnapshot, type DroppedEntry } from "./parse";

export const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;
export const ENV_CATALOG_URL = "TERRALOOM_CATALOG_URL";
export const ENV_CATALOG_SHA256 = "TERRALOOM_CATALOG_SHA256";

export interface CatalogConfig {
  /** Adresse https d'un instantané `.json` ; null : catalogue de départ. */
  url: string | null;
  /** Empreinte exigée de l'instantané. */
  sha256: string | null;
}

export function catalogConfigFromEnv(env: Readonly<Record<string, string | undefined>>): CatalogConfig {
  return { url: env[ENV_CATALOG_URL]?.trim() || null, sha256: env[ENV_CATALOG_SHA256]?.trim().toLowerCase() || null };
}

/**
 * Comment l'instantané a été vérifié :
 *   builtin          livré avec le code ;
 *   locked           SHA-256 de `terraloom.lock` ;
 *   pinned           SHA-256 donné par la configuration ;
 *   content_version  la version annoncée est bien l'empreinte du contenu (intégrité, pas authenticité) ;
 *   first_use        rien à quoi comparer : à verrouiller.
 */
export type CatalogVerification = "builtin" | "locked" | "pinned" | "content_version" | "first_use";

export interface LoadedCatalog {
  catalog: CatalogSnapshot;
  origin: "starter" | "cdn";
  verification: CatalogVerification;
  /** Verrou correspondant à ce catalogue (à écrire s'il n'existe pas). */
  lock: TerraloomLock;
  locked: boolean;
  dropped: DroppedEntry[];
  notices: string[];
  /** Origines (schéma + hôte) d'où les fichiers du catalogue peuvent être téléchargés. */
  fileOrigins: ReadonlySet<string>;
}

export interface LoadContext {
  config: CatalogConfig;
  lock: TerraloomLock | null;
  cache: ContentCache;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

const UPDATE_HINT = "Pour changer de catalogue volontairement : « terraloom lock --update » (le monde obtenu peut différer).";

function starter(): Omit<LoadedCatalog, "locked" | "notices"> {
  const catalog = STARTER_CATALOG;
  return {
    catalog,
    origin: "starter",
    verification: "builtin",
    lock: makeLock({ version: catalog.version, contentSha256: contentSha256(catalog), source: { kind: "starter" } }),
    dropped: [],
    fileOrigins: new Set(),
  };
}

function fromBytes(bytes: Uint8Array, url: URL, verification: CatalogVerification): Omit<LoadedCatalog, "locked" | "notices"> {
  const source = decodeSnapshot(bytes);
  const matches = contentVersionMatches(source);
  if (matches === false)
    throw new TerraloomError("catalog.hash_mismatch", `le contenu de l'instantané ne correspond pas à la version qu'il annonce (${source.version as string})`, {
      hint: "Instantané altéré ou mal publié : ne pas l'utiliser.",
    });
  const { snapshot, dropped } = parseSnapshot(source);
  const { catalog, origins } = restrictFiles(snapshot, url);
  const merged = mergeWithStarter(catalog);
  return {
    catalog: merged,
    origin: "cdn",
    verification: verification === "first_use" && matches ? "content_version" : verification,
    lock: makeLock({ version: merged.version, contentSha256: contentSha256(merged), source: { kind: "cdn", url: url.href, sha256: sha256(bytes) } }),
    dropped,
    fileOrigins: origins,
  };
}

const ABSOLUTE = /^[a-z][a-z0-9+.-]*:|^\/\//i;

/**
 * Un catalogue ne doit pas pouvoir faire contacter n'importe quel hôte par la machine de l'utilisateur
 * (ni par Godot, qui télécharge les adresses absolues d'un paquet) : seuls les fichiers servis par
 * l'origine de l'instantané sont gardés, les autres références sont retirées. Les URI du catalogue de
 * départ (`terraloom-starter:`) n'en font pas partie : un catalogue publié ne peut pas désigner un
 * fichier local ; seules les entrées du socle, ajoutées APRÈS ce filtre, en portent.
 */
function restrictFiles(snapshot: CatalogSnapshot, url: URL): { catalog: CatalogSnapshot; origins: Set<string> } {
  const origins = new Set([url.origin]);
  const base = snapshot.baseUrl === "" ? null : safeUrl(snapshot.baseUrl);
  const baseOk = base !== null && origins.has(base.origin);
  const allowed = (uri: string): boolean => {
    if (!ABSOLUTE.test(uri)) return baseOk && !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(uri) && !uri.startsWith("/") && !uri.includes("\\");
    const target = safeUrl(uri);
    return target !== null && origins.has(target.origin);
  };
  const keep = (uri: string | null): string | null => (uri !== null && allowed(uri) ? uri : null);
  const assets: AssetManifest[] = snapshot.assets.map((a) => ({
    ...a,
    lods: a.lods.every((l) => allowed(l.uri)) ? a.lods : [],
    imposter: a.imposter && allowed(a.imposter.baseColor.uri) && (a.imposter.normal === null || allowed(a.imposter.normal.uri)) ? a.imposter : null,
    collision: { ...a.collision, uri: keep(a.collision.uri) },
  }));
  const materials: MaterialDef[] = snapshot.materials.map((m) => ({
    ...m,
    maps: { baseColor: keep(m.maps.baseColor), normal: keep(m.maps.normal), orm: keep(m.maps.orm), height: keep(m.maps.height), emissive: keep(m.maps.emissive), ...(m.maps.opacity !== undefined ? { opacity: keep(m.maps.opacity) } : {}) },
  }));
  return { catalog: { ...snapshot, baseUrl: baseOk ? snapshot.baseUrl : "", assets, materials }, origins };
}

function parseCatalogUrl(raw: string, where: string): URL {
  const url = safeUrl(raw);
  if (!url || !url.pathname.endsWith(".json"))
    throw new TerraloomError("catalog.url_invalid", `${where} : adresse https d'un fichier .json attendue`, { hint: "Retirer cette adresse utilise le catalogue de départ." });
  return url;
}

async function loadLocked(lock: TerraloomLock, ctx: LoadContext): Promise<LoadedCatalog> {
  const source = lock.catalog.source;
  let loaded: Omit<LoadedCatalog, "locked" | "notices">;
  if (source.kind === "starter") loaded = starter();
  else {
    const url = parseCatalogUrl(source.url, "terraloom.lock");
    let bytes = ctx.cache.get(source.sha256);
    if (!bytes) {
      bytes = await download(url, { fetchImpl: ctx.fetchImpl, maxBytes: MAX_SNAPSHOT_BYTES, timeoutMs: ctx.timeoutMs, signal: ctx.signal });
      const actual = sha256(bytes);
      if (actual !== source.sha256)
        throw new TerraloomError("catalog.hash_mismatch", `l'instantané téléchargé (SHA-256 ${actual}) n'est pas celui que le projet a verrouillé (${source.sha256})`, { hint: UPDATE_HINT });
      ctx.cache.put(bytes);
    }
    loaded = fromBytes(bytes, url, "locked");
  }
  if (loaded.lock.catalog.version !== lock.catalog.version || loaded.lock.catalog.contentSha256 !== lock.catalog.contentSha256)
    throw new TerraloomError("lock.mismatch", `le projet est verrouillé sur le catalogue « ${lock.catalog.version} », cette version de Terraloom fournit « ${loaded.lock.catalog.version} »`, {
      hint: UPDATE_HINT,
      details: { lockedSha256: lock.catalog.contentSha256, availableSha256: loaded.lock.catalog.contentSha256 },
    });
  const notices: string[] = [];
  if (source.kind === "starter" && ctx.config.url) notices.push(`Le verrou du projet retient le catalogue de départ : l'adresse configurée est ignorée. ${UPDATE_HINT}`);
  if (lock.solver.version !== WORLD_SOLVER_VERSION || lock.contractsVersion !== CONTRACTS_VERSION)
    notices.push(`Verrou écrit avec le solveur ${lock.solver.version} et les contrats ${lock.contractsVersion} ; ici ${WORLD_SOLVER_VERSION} et ${CONTRACTS_VERSION} : un même blueprint peut donner un monde différent.`);
  return { ...loaded, verification: source.kind === "starter" ? "builtin" : "locked", lock, locked: true, notices };
}

async function loadConfigured(ctx: LoadContext): Promise<LoadedCatalog> {
  if (!ctx.config.url) return { ...starter(), locked: false, notices: [] };
  const url = parseCatalogUrl(ctx.config.url, ENV_CATALOG_URL);
  const expected = ctx.config.sha256;
  if (expected !== null && !Sha256Schema.safeParse(expected).success) throw new TerraloomError("catalog.url_invalid", `${ENV_CATALOG_SHA256} : 64 chiffres hexadécimaux attendus`);
  let bytes = expected ? ctx.cache.get(expected) : null;
  if (!bytes) {
    bytes = await download(url, { fetchImpl: ctx.fetchImpl, maxBytes: MAX_SNAPSHOT_BYTES, timeoutMs: ctx.timeoutMs, signal: ctx.signal });
    const actual = sha256(bytes);
    if (expected && actual !== expected) throw new TerraloomError("catalog.hash_mismatch", `SHA-256 de l'instantané : ${actual} ; attendu : ${expected}`, { hint: "Instantané modifié : ne pas l'utiliser sans comprendre pourquoi." });
    ctx.cache.put(bytes);
  }
  // « latest.json » change : le verrou retient la copie immuable publiée à côté, mêmes octets.
  const version = decodeSnapshot(bytes).version as string;
  const frozen = /\/latest\.json$/.test(url.pathname) ? new URL(`${encodeURIComponent(version)}.json`, url) : url;
  const loaded = fromBytes(bytes, frozen, expected ? "pinned" : "first_use");
  const notices = loaded.verification === "first_use" ? ["Instantané sans empreinte de référence : son SHA-256 sera exigé une fois le projet verrouillé (terraloom.lock)."] : [];
  return { ...loaded, locked: false, notices };
}

export async function loadCatalog(ctx: LoadContext): Promise<LoadedCatalog> {
  const loaded = ctx.lock ? await loadLocked(ctx.lock, ctx) : await loadConfigured(ctx);
  if (loaded.dropped.length > 0) loaded.notices.push(`${loaded.dropped.length} entrée(s) du catalogue ignorée(s) : hors contrat ou en double.`);
  return loaded;
}
