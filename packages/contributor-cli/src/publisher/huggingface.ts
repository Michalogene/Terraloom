/**
 * Dépôt dans un jeu de données Hugging Face : un `write` = UN commit, donc atomique.
 *
 * Protocole du Hub (celui de `huggingface_hub`) :
 *   1. `POST /api/datasets/<dépôt>/preupload/<branche>` dit, fichier par fichier, « regular » ou « lfs » ;
 *   2. les fichiers LFS sont annoncés à `…git/info/lfs/objects/batch`, puis envoyés par PUT à
 *      l'adresse signée renvoyée (rien à envoyer si le Hub a déjà l'objet) ;
 *   3. `POST /api/datasets/<dépôt>/commit/<branche>` en NDJSON : en-tête, fichiers en base64 ou
 *      pointeurs LFS.
 * Lecture : `/datasets/<dépôt>/resolve/<branche>/<chemin>`.
 * Le jeton n'est envoyé qu'à huggingface.co ; les adresses signées n'en reçoivent pas.
 */
import { z } from "@terraloom/contracts";
import type { Clock } from "../loop";
import type { FetchLike } from "../supabase";
import { PublisherError, chunks, forEachLimit, messageOf, retrying, sha256Hex } from "./core";
import type { RetryPolicy } from "./core";
import { MAX_STORE_JSON_BYTES, checkStorePath } from "./store";
import type { PublishStore, StoreFile } from "./store";

export const HF_ORIGIN = "https://huggingface.co";

export interface HuggingFaceOptions {
  /** « organisation/jeu-de-donnees ». */
  repo: string;
  revision: string;
  token: string;
  /** Défaut : l'adresse `resolve` du dépôt. */
  publicBaseUrl?: string | undefined;
  clock: Clock;
  fetch?: FetchLike;
  timeoutMs?: number;
  retry?: RetryPolicy;
}

const DEFAULT_TIMEOUT_MS = 180_000;
/** Fichiers par appel de préparation. */
const PREUPLOAD_CHUNK = 200;
const LFS_JSON = "application/vnd.git-lfs+json";

const PreuploadSchema = z.looseObject({
  files: z.array(z.looseObject({ path: z.string(), uploadMode: z.enum(["regular", "lfs"]), shouldIgnore: z.boolean().optional() })),
});
const LfsActionSchema = z.looseObject({ href: z.string(), header: z.record(z.string(), z.string()).optional() });
const LfsBatchSchema = z.looseObject({
  transfer: z.string().optional(),
  objects: z.array(
    z.looseObject({
      oid: z.string(),
      error: z.looseObject({ message: z.string().optional() }).optional(),
      actions: z.looseObject({ upload: LfsActionSchema.optional(), verify: LfsActionSchema.optional() }).nullish(),
    }),
  ),
});

export const huggingFaceBaseUrl = (repo: string, revision: string) => `${HF_ORIGIN}/datasets/${repo}/resolve/${encodeURIComponent(revision)}`;

export function createHuggingFaceStore(options: HuggingFaceOptions): PublishStore {
  const doFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const auth = { authorization: `Bearer ${options.token}`, "user-agent": "terraloom-publisher" };
  const revision = encodeURIComponent(options.revision);
  const fileUrl = (path: string) => `${huggingFaceBaseUrl(options.repo, options.revision)}/${path}`;

  async function call(what: string, url: string, init: RequestInit, signal: AbortSignal, accept: (r: Response) => boolean = (r) => r.ok): Promise<Response> {
    return retrying(
      options.clock,
      signal,
      async () => {
        let response: Response;
        try {
          response = await doFetch(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
        } catch (e) {
          signal.throwIfAborted();
          throw new PublisherError("store", `Hugging Face injoignable (${what}) : ${messageOf(e)}`, { retryable: true });
        }
        if (accept(response)) return response;
        await response.body?.cancel();
        const retryable = response.status >= 500 || response.status === 429 || response.status === 408;
        throw new PublisherError("store", `Hugging Face : HTTP ${response.status} (${what})`, { retryable });
      },
      options.retry,
    );
  }

  async function json<T>(schema: z.ZodType<T>, what: string, response: Response): Promise<T> {
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new PublisherError("store", `Hugging Face : réponse inattendue (${what})`);
    return parsed.data;
  }

  /** Modes d'envoi décidés par le Hub (d'après la taille, l'extension et `.gitattributes`). */
  async function uploadModes(files: readonly StoreFile[], signal: AbortSignal): Promise<Map<string, "regular" | "lfs">> {
    const modes = new Map<string, "regular" | "lfs">();
    for (const part of chunks(files, PREUPLOAD_CHUNK)) {
      const body = { files: part.map((f) => ({ path: f.path, size: f.data.length, sample: Buffer.from(f.data.subarray(0, 512)).toString("base64") })) };
      const r = await call(
        "preupload",
        `${HF_ORIGIN}/api/datasets/${options.repo}/preupload/${revision}`,
        { method: "POST", redirect: "error", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) },
        signal,
      );
      for (const f of (await json(PreuploadSchema, "preupload", r)).files) {
        if (f.shouldIgnore) throw new PublisherError("store", `Hugging Face : « ${f.path} » est exclu par le .gitignore du dépôt`);
        modes.set(f.path, f.uploadMode);
      }
      for (const f of part) if (!modes.has(f.path)) throw new PublisherError("store", `Hugging Face : aucun mode d'envoi pour ${f.path}`);
    }
    return modes;
  }

  async function uploadLfs(files: ReadonlyArray<{ file: StoreFile; oid: string }>, signal: AbortSignal): Promise<void> {
    for (const part of chunks(files, 100)) {
      const r = await call(
        "lfs batch",
        `${HF_ORIGIN}/datasets/${options.repo}.git/info/lfs/objects/batch`,
        {
          method: "POST",
          redirect: "error",
          headers: { ...auth, accept: LFS_JSON, "content-type": LFS_JSON },
          body: JSON.stringify({
            operation: "upload",
            transfers: ["basic"],
            hash_algo: "sha256",
            ref: { name: options.revision },
            objects: part.map(({ file, oid }) => ({ oid, size: file.data.length })),
          }),
        },
        signal,
      );
      const batch = await json(LfsBatchSchema, "lfs batch", r);
      if (batch.transfer !== undefined && batch.transfer !== "basic") throw new PublisherError("store", `Hugging Face : transfert LFS « ${batch.transfer} » non pris en charge`);
      const byOid = new Map(batch.objects.map((o) => [o.oid, o]));
      await forEachLimit(part, 4, async ({ file, oid }) => {
        const o = byOid.get(oid);
        if (!o || o.error) throw new PublisherError("store", `Hugging Face : objet LFS refusé (${file.path})`);
        const upload = o.actions?.upload;
        // Pas d'action : le Hub a déjà cet objet.
        if (!upload) return;
        const verify = o.actions?.verify;
        if (!upload.href.startsWith("https://") || (verify && !verify.href.startsWith("https://"))) {
          throw new PublisherError("store", "Hugging Face : adresse d'envoi LFS non sécurisée");
        }
        await call(`lfs put ${file.path}`, upload.href, { method: "PUT", redirect: "error", headers: { ...upload.header }, body: new Uint8Array(file.data) }, signal);
        if (verify) {
          const own = new URL(verify.href).origin === HF_ORIGIN;
          await call(
            `lfs verify ${file.path}`,
            verify.href,
            { method: "POST", redirect: "error", headers: { ...(own ? auth : {}), ...verify.header, accept: LFS_JSON, "content-type": LFS_JSON }, body: JSON.stringify({ oid, size: file.data.length }) },
            signal,
          );
        }
      });
    }
  }

  /** Fichier absent d'un dépôt qui existe. Un dépôt introuvable n'est jamais pris pour un catalogue vide. */
  const missing = (r: Response) => r.status === 404 && (r.headers.get("x-error-code") ?? "EntryNotFound") === "EntryNotFound";

  return {
    kind: "huggingface",
    publicBaseUrl: options.publicBaseUrl ?? huggingFaceBaseUrl(options.repo, options.revision),
    async read(path, signal) {
      checkStorePath(path);
      // `fetch` retire l'en-tête Authorization quand la redirection change d'origine (CDN du Hub).
      const r = await call(`lecture ${path}`, fileUrl(path), { headers: auth }, signal, (x) => x.ok || missing(x));
      if (r.status === 404) {
        await r.body?.cancel();
        return null;
      }
      const data = new Uint8Array(await r.arrayBuffer());
      if (data.length > MAX_STORE_JSON_BYTES) throw new PublisherError("store", `${path} : ${data.length} octets, trop volumineux`);
      return data;
    },
    async exists(path, signal) {
      checkStorePath(path);
      const r = await call(`présence ${path}`, fileUrl(path), { method: "HEAD", headers: auth }, signal, (x) => x.ok || missing(x));
      return r.ok;
    },
    async write(files, message, signal) {
      if (files.length === 0) return;
      for (const f of files) checkStorePath(f.path);
      const modes = await uploadModes(files, signal);
      const lfs = files.filter((f) => modes.get(f.path) === "lfs").map((file) => ({ file, oid: sha256Hex(file.data) }));
      await uploadLfs(lfs, signal);
      const oids = new Map(lfs.map(({ file, oid }) => [file.path, oid]));
      const lines: unknown[] = [{ key: "header", value: { summary: message.slice(0, 120), description: "" } }];
      for (const f of files) {
        const oid = oids.get(f.path);
        lines.push(
          oid === undefined
            ? { key: "file", value: { path: f.path, encoding: "base64", content: Buffer.from(f.data).toString("base64") } }
            : { key: "lfsFile", value: { path: f.path, algo: "sha256", oid, size: f.data.length } },
        );
      }
      const r = await call(
        "commit",
        `${HF_ORIGIN}/api/datasets/${options.repo}/commit/${revision}`,
        { method: "POST", redirect: "error", headers: { ...auth, "content-type": "application/x-ndjson" }, body: lines.map((l) => JSON.stringify(l)).join("\n") },
        signal,
      );
      await r.body?.cancel();
    },
  };
}
