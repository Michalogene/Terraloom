/**
 * Artefacts N2 (ARCHITECTURE.md §2.4, lot 3C) : GLB normalisés, imposteurs et atlas que Terraloom
 * fabrique, publiés sur GitHub Releases (une release par version du catalogue de départ).
 *
 * Seules les URL des releases du dépôt Terraloom sont admises (`STARTER_N2_PREFIX`) ; GitHub y répond
 * par une redirection vers son stockage, suivie seulement vers `N2_REDIRECT_ORIGINS`. Chaque fichier
 * est vérifié (taille et SHA-256 annoncés par le catalogue) puis rangé dans le cache adressé par
 * contenu : une fois téléchargé, il sert hors ligne.
 *
 * Un asset dont un fichier N2 manque (hors ligne, release absente, empreinte différente) garde ses
 * seuls niveaux disponibles, livrés avec Terraloom (N0) : le monde se construit toujours, plus léger,
 * et le rapport le dit.
 */
import type { AssetManifest, WorldSolution } from "@terraloom/contracts";
import { STARTER_N2_PREFIX, availableChain } from "@terraloom/starter-catalog";
import { TerraloomError } from "../errors";
import { download, safeUrl, sha256 } from "../io/http";
import type { ContentCache } from "./cache";
import { MAX_FILE_BYTES } from "./files";

/** Stockage vers lequel GitHub redirige le téléchargement d'un fichier de release. */
export const N2_REDIRECT_ORIGINS: ReadonlySet<string> = new Set(["https://release-assets.githubusercontent.com", "https://objects.githubusercontent.com"]);
/** Provenance affichée dans le rapport. */
export const N2_PUBLISHER = "Terraloom (GitHub Releases)";

/** URL d'un fichier N2 admis : https, sous le préfixe des releases de Terraloom, sans détour. */
export function isN2Url(raw: string): boolean {
  if (!raw.startsWith(STARTER_N2_PREFIX)) return false;
  const url = safeUrl(raw);
  if (url === null || url.protocol !== "https:" || url.search !== "" || url.hash !== "") return false;
  const rest = url.pathname.slice(new URL(STARTER_N2_PREFIX).pathname.length);
  return /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(rest) && !rest.split("/").includes("..");
}

export { availableChain };

/** Redirection admise pendant le téléchargement d'un fichier N2. */
export const n2Redirect = (target: URL): boolean => target.protocol === "https:" && N2_REDIRECT_ORIGINS.has(target.origin);

/** Fichiers N2 d'un asset : URL et empreinte annoncée (null si le catalogue n'en donne pas). */
function n2Files(asset: AssetManifest): Array<{ uri: string; sha256: string | null; bytes: number | null }> {
  const out: Array<{ uri: string; sha256: string | null; bytes: number | null }> = [];
  for (const l of asset.lods) if (isN2Url(l.uri)) out.push({ uri: l.uri, sha256: l.sha256, bytes: l.bytes });
  for (const map of [asset.imposter?.baseColor, asset.imposter?.normal]) if (map && isN2Url(map.uri)) out.push({ uri: map.uri, sha256: map.sha256, bytes: map.bytes });
  return out;
}

export interface AssetFallback {
  assetId: string;
  /** Code de l'erreur (`catalog.unreachable`, `catalog.hash_mismatch`…), ou `offline`. */
  reason: string;
}

export interface AssetReport {
  /** Assets dont tous les fichiers N2 sont là (chaîne complète). */
  full: number;
  /** Assets réduits à leurs niveaux N0 faute de fichier N2 joignable. */
  reduced: number;
  /** Fichiers N2 utilisés, dont ceux lus dans le cache. */
  files: number;
  fromCache: number;
  downloadedBytes: number;
  fallbacks: AssetFallback[];
  sources: string[];
}

export interface ResolvedAssets {
  world: WorldSolution;
  /** URL N2 retenue -> SHA-256 attendu (le téléchargeur du paquet relit le cache). */
  known: ReadonlyMap<string, string>;
  report: AssetReport;
}

/** Télécharge (ou lit dans le cache) les fichiers N2 des assets de la palette ; repli N0 sinon. */
export async function resolveAssets(
  world: WorldSolution,
  deps: { cache: ContentCache; fetchImpl: typeof fetch; timeoutMs: number; offline?: boolean | undefined; signal?: AbortSignal | undefined },
): Promise<ResolvedAssets> {
  const report: AssetReport = { full: 0, reduced: 0, files: 0, fromCache: 0, downloadedBytes: 0, fallbacks: [], sources: [] };
  const known = new Map<string, string>();
  /** Fichiers déjà obtenus (un fichier peut servir à plusieurs assets) ou en échec, avec la raison. */
  const got = new Map<string, true | string>();
  let down: string | null = null;
  const fetchOne = async (f: { uri: string; sha256: string | null; bytes: number | null }): Promise<true | string> => {
    const seen = got.get(f.uri);
    if (seen !== undefined) return seen;
    const result = await (async (): Promise<true | string> => {
      if (f.sha256 === null || f.bytes === null) return "catalog.hash_mismatch";
      if (deps.cache.get(f.sha256)) {
        report.fromCache++;
        return true;
      }
      if (deps.offline) return "offline";
      if (down) return down;
      let data: Uint8Array;
      try {
        data = await download(new URL(f.uri), { fetchImpl: deps.fetchImpl, maxBytes: Math.min(MAX_FILE_BYTES, f.bytes), timeoutMs: deps.timeoutMs, signal: deps.signal, redirects: n2Redirect });
      } catch (cause) {
        if (deps.signal?.aborted) throw new TerraloomError("aborted", "opération annulée", { cause });
        const code = cause instanceof TerraloomError ? cause.code : "catalog.unreachable";
        // Hors ligne : chaque essai attendrait le délai ; on n'insiste pas fichier après fichier.
        if (code === "catalog.unreachable") down = code;
        return code;
      }
      if (data.byteLength !== f.bytes || sha256(data) !== f.sha256) return "catalog.hash_mismatch";
      deps.cache.put(data);
      report.downloadedBytes += data.byteLength;
      return true;
    })();
    got.set(f.uri, result);
    return result;
  };

  const assets: Record<string, AssetManifest> = {};
  for (const id of Object.keys(world.palette.assets).sort()) {
    const asset = world.palette.assets[id] as AssetManifest;
    const files = n2Files(asset);
    if (files.length === 0) {
      assets[id] = asset;
      continue;
    }
    let reason: string | null = null;
    for (const f of files) {
      const r = await fetchOne(f);
      if (r !== true) {
        reason ??= r;
        continue;
      }
      known.set(f.uri, f.sha256 as string);
    }
    if (reason === null) {
      report.full++;
      report.files += files.length;
      assets[id] = asset;
      continue;
    }
    // Repli N0 : les niveaux livrés avec Terraloom (jamais un fichier N2 partiellement obtenu).
    for (const f of files) known.delete(f.uri);
    report.reduced++;
    report.fallbacks.push({ assetId: id, reason });
    assets[id] = { ...asset, ...availableChain(asset, (uri) => !isN2Url(uri)) };
  }
  if (report.full > 0) report.sources = [N2_PUBLISHER];
  return { world: { ...world, palette: { ...world.palette, assets } }, known, report };
}
