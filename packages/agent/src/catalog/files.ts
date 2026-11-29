/**
 * Téléchargeur des fichiers d'un paquet (GLB, textures), branché sur l'exporteur.
 *
 * Un fichier du catalogue de départ (`terraloom-starter:`) est lu sur le disque et vérifié contre l'index
 * du socle : jamais de réseau.
 * Un fichier dont l'empreinte est connue (champ `sha256` d'un LOD ou d'une carte d'imposteur) est cherché
 * dans le cache puis vérifié.
 * Les autres le sont par le fragment d'empreinte que le Publisher met dans leur nom
 * (`baseColor.<16 chiffres>.png`) ; sans ce fragment, le fichier est compté comme non vérifié.
 */
import type { CatalogSnapshot } from "@terraloom/contracts";
import type { FetchBytes } from "@terraloom/exporters";
import { isStarterFileUri } from "@terraloom/starter-catalog";
import { TerraloomError } from "../errors";
import { download, safeUrl, sha256 } from "../io/http";
import type { ContentCache } from "./cache";
import { isN2Url, n2Redirect } from "./n2";
import { readStarterFile } from "./starter-files";

export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 1024 * 1024 * 1024;

export interface FileStats {
  verified: number;
  /** Fichiers livrés avec Terraloom (catalogue de départ), comptés aussi dans `verified`. */
  builtin: number;
  unverified: number;
  fromCache: number;
  bytes: number;
}

export function createFileFetcher(
  catalog: CatalogSnapshot,
  origins: ReadonlySet<string>,
  options: { cache: ContentCache; fetchImpl: typeof fetch; timeoutMs: number; starterFilesDir: string; textures?: ReadonlyMap<string, string> },
): { fetchBytes: FetchBytes; stats: FileStats } {
  const stats: FileStats = { verified: 0, builtin: 0, unverified: 0, fromCache: 0, bytes: 0 };
  const count = (data: Uint8Array) => {
    stats.bytes += data.byteLength;
    if (stats.bytes > MAX_TOTAL_BYTES) throw new TerraloomError("catalog.too_large", `les fichiers du monde dépassent ${MAX_TOTAL_BYTES} octets`);
  };
  const known = new Map<string, string>();
  const base = catalog.baseUrl.replace(/\/+$/, "");
  const remember = (uri: string, hash: string | null) => {
    if (hash) known.set(/^https?:/i.test(uri) ? uri : `${base}/${uri.replace(/^\/+/, "")}`, hash);
  };
  for (const a of catalog.assets) {
    for (const l of a.lods) remember(l.uri, l.sha256);
    for (const map of [a.imposter?.baseColor, a.imposter?.normal]) if (map) remember(map.uri, map.sha256);
  }
  // Versions complètes des textures retenues (`resolveTextures`) et fichiers N2 des assets (`resolveAssets`) :
  // ces URL exactes, et elles seules, sont admises hors de l'origine du catalogue, pour l'empreinte annoncée.
  const textures = options.textures ?? new Map<string, string>();
  for (const [uri, hash] of textures) known.set(uri, hash);
  const fetchBytes: FetchBytes = async (raw, signal) => {
    if (isStarterFileUri(raw)) {
      const data = readStarterFile(options.starterFilesDir, raw);
      count(data);
      stats.verified++;
      stats.builtin++;
      return data;
    }
    const url = safeUrl(raw);
    if (!url || !(origins.has(url.origin) || textures.has(raw))) throw new TerraloomError("catalog.url_invalid", "fichier du catalogue hébergé hors de l'origine autorisée");
    const expected = known.get(raw) ?? null;
    const cached = expected ? options.cache.get(expected) : null;
    const data = cached ?? (await download(url, { fetchImpl: options.fetchImpl, maxBytes: MAX_FILE_BYTES, timeoutMs: options.timeoutMs, signal, redirects: isN2Url(raw) ? n2Redirect : undefined }));
    const actual = sha256(data);
    const fragment = /\.([0-9a-f]{16})\.[a-z0-9]{1,8}$/.exec(url.pathname)?.[1] ?? null;
    if ((expected && actual !== expected) || (fragment && !actual.startsWith(fragment)))
      throw new TerraloomError("catalog.hash_mismatch", `${url.host}${url.pathname} : empreinte différente de celle annoncée par le catalogue`);
    count(data);
    if (cached) stats.fromCache++;
    if (expected || fragment) stats.verified++;
    else stats.unverified++;
    if (expected && !cached) options.cache.put(data);
    return data;
  };
  return { fetchBytes, stats };
}
