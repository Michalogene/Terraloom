/**
 * Dépôt sur Cloudflare R2 (API S3), signature AWS V4 écrite ici : le processus détient la clé
 * `service_role`, il ne charge donc aucune dépendance de plus.
 * Référence : « Signature Calculations for the Authorization Header » (documentation AWS), dont les
 * exemples officiels servent de tests.
 */
import { createHash, createHmac } from "node:crypto";
import type { Clock } from "../loop";
import type { FetchLike } from "../supabase";
import { PublisherError, forEachLimit, messageOf, retrying, sha256Hex } from "./core";
import type { RetryPolicy } from "./core";
import { CACHE_CONTROL, MAX_STORE_JSON_BYTES, checkStorePath, splitMarkers } from "./store";
import type { PublishStore, StoreFile } from "./store";

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface SignRequest {
  method: string;
  /** Adresse complète, chemin déjà encodé. */
  url: URL;
  /** En-têtes signés (noms en minuscules), sans `host`. */
  headers: Readonly<Record<string, string>>;
  payloadSha256: string;
  region: string;
  /** « 20130524T000000Z ». */
  amzDate: string;
}

const hmac = (key: string | Buffer, text: string) => createHmac("sha256", key).update(text, "utf8").digest();

/** Encodage RFC 3986 de S3 (`encodeURIComponent` laisse passer « !'()* »). */
export function s3Encode(text: string): string {
  return encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** En-têtes complets, signature comprise, d'une requête S3 (signature AWS V4). */
export function signV4(request: SignRequest, credentials: S3Credentials): Record<string, string> {
  const { url, region, amzDate, payloadSha256 } = request;
  const headers: Record<string, string> = { ...request.headers, "x-amz-content-sha256": payloadSha256, "x-amz-date": amzDate };
  const signed: Record<string, string> = { ...headers, host: url.host };
  const names = Object.keys(signed).sort();
  const query = [...url.searchParams.entries()]
    .map(([k, v]) => `${s3Encode(k)}=${s3Encode(v)}`)
    .sort()
    .join("&");
  const canonicalRequest = [
    request.method,
    url.pathname,
    query,
    ...names.map((n) => `${n}:${(signed[n] as string).trim().replace(/ +/g, " ")}`),
    "",
    names.join(";"),
    payloadSha256,
  ].join("\n");
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, createHash("sha256").update(canonicalRequest, "utf8").digest("hex")].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), region), "s3"), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign, "utf8").digest("hex");
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope},SignedHeaders=${names.join(";")},Signature=${signature}` };
}

export interface R2Options {
  /** « https://<compte>.r2.cloudflarestorage.com ». */
  endpoint: string;
  bucket: string;
  credentials: S3Credentials;
  publicBaseUrl: string;
  clock: Clock;
  fetch?: FetchLike;
  timeoutMs?: number;
  concurrency?: number;
  retry?: RetryPolicy;
}

const EMPTY_SHA256 = sha256Hex("");
const DEFAULT_TIMEOUT_MS = 120_000;

export function createR2Store(options: R2Options): PublishStore {
  const doFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function call(method: "GET" | "HEAD" | "PUT", path: string, signal: AbortSignal, file?: StoreFile): Promise<Response> {
    checkStorePath(path);
    const url = new URL(`${options.endpoint}/${s3Encode(options.bucket)}/${path.split("/").map(s3Encode).join("/")}`);
    return retrying(
      options.clock,
      signal,
      async () => {
        const headers = signV4(
          {
            method,
            url,
            headers: file ? { "cache-control": CACHE_CONTROL[file.cache], "content-type": file.contentType } : {},
            payloadSha256: file ? sha256Hex(file.data) : EMPTY_SHA256,
            region: "auto",
            amzDate: new Date(options.clock.now()).toISOString().replace(/[-:]|\.\d{3}/g, ""),
          },
          options.credentials,
        );
        let response: Response;
        try {
          response = await doFetch(url, {
            method,
            headers,
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
            ...(file ? { body: new Uint8Array(file.data) } : {}),
          });
        } catch (e) {
          signal.throwIfAborted();
          throw new PublisherError("store", `R2 injoignable (${method} ${path}) : ${messageOf(e)}`, { retryable: true });
        }
        if (response.ok) return response;
        // Le code d'erreur S3 (« AccessDenied »…) aide ; le reste du corps n'est pas recopié.
        const code = /<Code>([A-Za-z]{1,60})<\/Code>/.exec(await response.text().catch(() => ""))?.[1] ?? "";
        // Fichier absent. Un bucket absent (« NoSuchBucket ») n'est jamais pris pour un catalogue vide.
        if (response.status === 404 && method !== "PUT" && (code === "" || code === "NoSuchKey")) return response;
        const retryable = response.status >= 500 || response.status === 429 || response.status === 408;
        throw new PublisherError("store", `R2 : HTTP ${response.status}${code ? ` ${code}` : ""} (${method} ${path})`, { retryable });
      },
      options.retry,
    );
  }

  return {
    kind: "r2",
    publicBaseUrl: options.publicBaseUrl,
    async read(path, signal) {
      const r = await call("GET", path, signal);
      if (r.status === 404) return null;
      const data = new Uint8Array(await r.arrayBuffer());
      if (data.length > MAX_STORE_JSON_BYTES) throw new PublisherError("store", `${path} : ${data.length} octets, trop volumineux`);
      return data;
    },
    async exists(path, signal) {
      return (await call("HEAD", path, signal)).ok;
    },
    async write(files, _message, signal) {
      const put = async (f: StoreFile) => {
        const r = await call("PUT", f.path, signal, f);
        await r.body?.cancel();
      };
      const { first, last } = splitMarkers(files);
      await forEachLimit(first, options.concurrency ?? 6, put);
      for (const f of last) await put(f);
    },
  };
}
