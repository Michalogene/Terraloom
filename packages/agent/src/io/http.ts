/**
 * Téléchargement borné : https (ou http vers la machine locale), taille et durée limitées, sans cookie
 * ni identifiant, sans aucune information sur l'utilisateur ou le projet. Aucune redirection n'est
 * suivie, sauf vers les cibles qu'admet `redirects` (fichiers N2 : stockage de GitHub Releases).
 */
import { createHash } from "node:crypto";
import { TerraloomError } from "../errors";
import { messageOf } from "../text";

export const sha256 = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

export interface DownloadOptions {
  fetchImpl: typeof fetch;
  maxBytes: number;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  /** Cibles de redirection admises (au plus `MAX_REDIRECTS`) ; sans lui, une redirection est une erreur. */
  redirects?: ((target: URL) => boolean) | undefined;
}

const MAX_REDIRECTS = 4;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
/**
 * Identifiant du logiciel, le même pour tous (aucune donnée sur l'utilisateur ni sur son projet) : Poly Haven
 * demande que chaque logiciel s'identifie par son User-Agent.
 */
export const USER_AGENT = "terraloom-agent";

/** URL acceptable pour un téléchargement, ou null. */
export function safeUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;
  if (url.protocol === "https:") return url;
  return url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname) ? url : null;
}

/** Lève `catalog.unreachable`, `catalog.too_large` ou `aborted`. */
export async function download(url: URL, options: DownloadOptions): Promise<Uint8Array> {
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const name = `${url.host}${url.pathname}`;
  const tooLarge = () => new TerraloomError("catalog.too_large", `${name} dépasse ${options.maxBytes} octets`);
  try {
    let current = url;
    let response = await options.fetchImpl(current, { signal, redirect: options.redirects ? "manual" : "error", credentials: "omit", referrerPolicy: "no-referrer", headers: { "User-Agent": USER_AGENT } });
    for (let hop = 0; options.redirects && REDIRECT_STATUS.has(response.status); hop++) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      const next = location === null || hop >= MAX_REDIRECTS ? null : safeUrl(new URL(location, current).href);
      if (next === null || !options.redirects(next)) throw new TerraloomError("catalog.unreachable", `${name} : redirection refusée${next ? ` vers ${next.host}` : ""}`);
      current = next;
      response = await options.fetchImpl(current, { signal, redirect: "manual", credentials: "omit", referrerPolicy: "no-referrer", headers: { "User-Agent": USER_AGENT } });
    }
    if (!response.ok) throw new TerraloomError("catalog.unreachable", `${name} : réponse HTTP ${response.status}`);
    if (Number(response.headers.get("content-length") ?? "0") > options.maxBytes) {
      await response.body?.cancel();
      throw tooLarge();
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > options.maxBytes) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
    return new Uint8Array(Buffer.concat(chunks, size));
  } catch (cause) {
    if (cause instanceof TerraloomError) throw cause;
    if (options.signal?.aborted) throw new TerraloomError("aborted", "opération annulée", { cause });
    const reason = timeout.aborted ? `aucune réponse complète en ${options.timeoutMs} ms` : messageOf(cause);
    throw new TerraloomError("catalog.unreachable", `${name} : ${reason}`, { cause });
  }
}
