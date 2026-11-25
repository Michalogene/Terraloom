/**
 * Réglages du Publisher, lus dans l'environnement seul (secrets et variables de GitHub Actions).
 * Les secrets ne sont ni écrits, ni affichés, ni transmis à Blender (`childEnv`).
 */
import { resolve } from "node:path";
import { ConfigError, validateSupabaseUrl } from "../config";
import type { Clock } from "../loop";
import type { Env } from "../secrets";
import type { FetchLike } from "../supabase";
import { PublisherError } from "./core";
import { createHuggingFaceStore, huggingFaceBaseUrl } from "./huggingface";
import { createR2Store } from "./r2";
import { createLocalStore } from "./store";
import type { PublishStore } from "./store";

export const PUBLISHER_ENV = {
  supabaseUrl: "TERRALOOM_SUPABASE_URL",
  serviceKey: "TERRALOOM_SUPABASE_SERVICE_KEY",
  store: "TERRALOOM_STORE",
  baseUrl: "TERRALOOM_CDN_BASE_URL",
  r2Endpoint: "TERRALOOM_R2_ENDPOINT",
  r2Bucket: "TERRALOOM_R2_BUCKET",
  r2AccessKeyId: "TERRALOOM_R2_ACCESS_KEY_ID",
  r2SecretAccessKey: "TERRALOOM_R2_SECRET_ACCESS_KEY",
  hfRepo: "TERRALOOM_HF_REPO",
  hfRevision: "TERRALOOM_HF_REVISION",
  hfToken: "TERRALOOM_HF_TOKEN",
  localDir: "TERRALOOM_PUBLISH_DIR",
} as const;

/** Variables secrètes (pour la garde anti-fuite : leur nom ne suffit pas toujours à les reconnaître). */
export const PUBLISHER_SECRET_NAMES: readonly string[] = [PUBLISHER_ENV.serviceKey, PUBLISHER_ENV.r2AccessKeyId, PUBLISHER_ENV.r2SecretAccessKey, PUBLISHER_ENV.hfToken];

export type StoreSettings =
  | { kind: "r2"; endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string; publicBaseUrl: string }
  | { kind: "huggingface"; repo: string; revision: string; token: string; publicBaseUrl: string }
  | { kind: "local"; dir: string; publicBaseUrl: string };

export interface PublisherSettings {
  supabaseUrl: string;
  serviceKey: string;
  store: StoreSettings;
}

const bad = (message: string) => new PublisherError("config", message);

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw bad(`variable ${name} absente`);
  return value;
}

/** La clé SECRÈTE du projet : JWT `service_role` ou `sb_secret_…`. Sa valeur n'est jamais recopiée. */
export function validateServiceKey(input: string): string {
  const key = input.trim();
  if (/^sb_secret_[A-Za-z0-9_-]{10,}$/.test(key)) return key;
  const parts = key.split(".");
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1] as string, "base64url").toString("utf8")) as { role?: unknown } | null;
      if (payload?.role === "service_role") return key;
    } catch {
      // Pas un JWT : message commun ci-dessous.
    }
  }
  throw bad(`${PUBLISHER_ENV.serviceKey} : clé secrète du projet attendue (JWT de rôle service_role ou « sb_secret_… »)`);
}

/** Adresse publique normalisée, sans « / » final. Vide = catalogue sans fichiers (proxys seulement). */
export function validateBaseUrl(input: string): string {
  const raw = input.trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw bad(`${PUBLISHER_ENV.baseUrl} : adresse invalide`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw bad(`${PUBLISHER_ENV.baseUrl} : adresse https:// attendue`);
  if (url.username || url.password || url.search || url.hash) throw bad(`${PUBLISHER_ENV.baseUrl} : ni identifiants, ni paramètres, ni fragment`);
  return url.href.replace(/\/+$/, "");
}

function validateEndpoint(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw bad(`${PUBLISHER_ENV.r2Endpoint} : adresse invalide (attendu : https://<compte>.r2.cloudflarestorage.com)`);
  }
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw bad(`${PUBLISHER_ENV.r2Endpoint} : racine https:// sans chemin attendue (https://<compte>.r2.cloudflarestorage.com)`);
  }
  return url.origin;
}

function readStore(env: Env): StoreSettings {
  const kind = required(env, PUBLISHER_ENV.store);
  const baseUrl = env[PUBLISHER_ENV.baseUrl]?.trim();
  switch (kind) {
    case "r2": {
      const bucket = required(env, PUBLISHER_ENV.r2Bucket);
      if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw bad(`${PUBLISHER_ENV.r2Bucket} : nom de bucket invalide`);
      return {
        kind,
        endpoint: validateEndpoint(required(env, PUBLISHER_ENV.r2Endpoint)),
        bucket,
        accessKeyId: required(env, PUBLISHER_ENV.r2AccessKeyId),
        secretAccessKey: required(env, PUBLISHER_ENV.r2SecretAccessKey),
        // L'adresse de l'API S3 n'est pas publique : celle du CDN est obligatoire.
        publicBaseUrl: validateBaseUrl(required(env, PUBLISHER_ENV.baseUrl)),
      };
    }
    case "huggingface": {
      const repo = required(env, PUBLISHER_ENV.hfRepo);
      if (!/^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/.test(repo)) throw bad(`${PUBLISHER_ENV.hfRepo} : « organisation/jeu-de-donnees » attendu`);
      const revision = env[PUBLISHER_ENV.hfRevision]?.trim() || "main";
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(revision)) throw bad(`${PUBLISHER_ENV.hfRevision} : nom de branche invalide`);
      return { kind, repo, revision, token: required(env, PUBLISHER_ENV.hfToken), publicBaseUrl: baseUrl ? validateBaseUrl(baseUrl) : huggingFaceBaseUrl(repo, revision) };
    }
    case "local":
      return { kind, dir: resolve(required(env, PUBLISHER_ENV.localDir)), publicBaseUrl: baseUrl ? validateBaseUrl(baseUrl) : "" };
    default:
      throw bad(`${PUBLISHER_ENV.store} : « r2 », « huggingface » ou « local » attendu`);
  }
}

export function readSettings(env: Env): PublisherSettings {
  let supabaseUrl: string;
  try {
    supabaseUrl = validateSupabaseUrl(required(env, PUBLISHER_ENV.supabaseUrl));
  } catch (e) {
    if (e instanceof ConfigError) throw bad(`${PUBLISHER_ENV.supabaseUrl} : ${e.message}`);
    throw e;
  }
  return { supabaseUrl, serviceKey: validateServiceKey(required(env, PUBLISHER_ENV.serviceKey)), store: readStore(env) };
}

export function createStore(settings: StoreSettings, deps: { clock: Clock; fetch?: FetchLike }): PublishStore {
  switch (settings.kind) {
    case "r2":
      return createR2Store({
        endpoint: settings.endpoint,
        bucket: settings.bucket,
        credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
        publicBaseUrl: settings.publicBaseUrl,
        ...deps,
      });
    case "huggingface":
      return createHuggingFaceStore({ repo: settings.repo, revision: settings.revision, token: settings.token, publicBaseUrl: settings.publicBaseUrl, ...deps });
    case "local":
      return createLocalStore(settings.dir, settings.publicBaseUrl);
  }
}

/** Variables transmises à Blender et à Python : le strict nécessaire pour démarrer, aucun secret. */
const CHILD_ENV_NAMES = new Set([
  "PATH",
  "HOME",
  "USERPROFILE",
  "TMPDIR",
  "TEMP",
  "TMP",
  "SYSTEMROOT",
  "WINDIR",
  "SYSTEMDRIVE",
  "COMSPEC",
  "PATHEXT",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "LANG",
  "LC_ALL",
  "LD_LIBRARY_PATH",
  "XDG_RUNTIME_DIR",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "NUMBER_OF_PROCESSORS",
]);

export function childEnv(env: Env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) if (value !== undefined && CHILD_ENV_NAMES.has(name.toUpperCase())) out[name] = value;
  return out;
}
