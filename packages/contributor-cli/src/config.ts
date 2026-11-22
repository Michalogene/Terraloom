/**
 * Configuration locale du contributeur.
 *
 * Deux fichiers, dans le dossier de configuration de l'utilisateur (jamais dans le dépôt) :
 *  - `config.json`  : adresse du projet Supabase, clé PUBLIQUE (anon / publishable) du projet,
 *                     capacités et types de tâches par défaut ;
 *  - `session.json` : session Supabase Auth (jetons d'accès et de rafraîchissement), écrite par
 *                     supabase-js à travers `createFileSessionStorage`.
 * Les deux sont écrits de façon atomique, en accès privé (0600, dossier 0700 ; sous Windows le
 * dossier du profil utilisateur fait foi). AUCUNE clé d'IA n'y est jamais écrite : le schéma est
 * strict et la clé d'IA reste dans l'environnement (CLAUDE.md, règle 10).
 *
 * Priorité des réglages : option de ligne de commande > variable d'environnement > config.json.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { posix, win32 } from "node:path";
import { CapabilitySchema, TASK_TYPE_IDS, TaskTypeIdSchema, z } from "@terraloom/contracts";
import type { Capability, TaskTypeId } from "@terraloom/contracts";
import type { Env } from "./secrets";

export const CONFIG_FILE = "config.json";
export const SESSION_FILE = "session.json";

/** Variables d'environnement lues par le CLI. */
export const ENV = {
  configDir: "TERRALOOM_CONFIG_DIR",
  supabaseUrl: "TERRALOOM_SUPABASE_URL",
  supabaseAnonKey: "TERRALOOM_SUPABASE_ANON_KEY",
  capabilities: "TERRALOOM_CAPABILITIES",
  taskTypes: "TERRALOOM_TASK_TYPES",
} as const;

export class ConfigError extends Error {
  override readonly name = "ConfigError";
  constructor(
    readonly code:
      | "config.unreadable"
      | "config.invalid_json"
      | "config.invalid"
      | "settings.url_invalid"
      | "settings.anon_key_invalid"
      | "settings.service_key"
      | "settings.capabilities_invalid"
      | "settings.task_types_invalid",
    message: string,
  ) {
    super(message);
  }
}

// =====================================================================================
// Schéma du fichier
// =====================================================================================

export const ContributorConfigSchema = z
  .object({
    version: z.literal(1),
    supabaseUrl: z.string().nullable().default(null),
    supabaseAnonKey: z.string().nullable().default(null),
    capabilities: z.array(CapabilitySchema).default([]),
    /** null = tous les types pour lesquels ce CLI a un exécuteur. */
    typeIds: z.array(TaskTypeIdSchema).nullable().default(null),
  })
  .strict();
export type ContributorConfig = z.infer<typeof ContributorConfigSchema>;

export function defaultConfig(): ContributorConfig {
  return { version: 1, supabaseUrl: null, supabaseAnonKey: null, capabilities: [], typeIds: null };
}

// =====================================================================================
// Système de fichiers (remplaçable dans les tests)
// =====================================================================================

export interface ConfigFs {
  /** Contenu du fichier, ou null s'il n'existe pas. Lève pour toute autre erreur. */
  readText(path: string): string | null;
  /** Écriture atomique en accès privé ; crée le dossier parent si besoin. */
  writeText(path: string, text: string): void;
  /** Supprime le fichier ; sans effet s'il n'existe pas. */
  remove(path: string): void;
  /** Bits de permission POSIX (ex. 0o600), ou null si le fichier n'existe pas. */
  mode(path: string): number | null;
}

function isMissing(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "ENOENT";
}

export function createNodeConfigFs(platform: NodeJS.Platform = process.platform): ConfigFs {
  const p = platform === "win32" ? win32 : posix;
  return {
    readText(path) {
      try {
        return readFileSync(path, "utf8");
      } catch (e) {
        if (isMissing(e)) return null;
        throw e;
      }
    },
    writeText(path, text) {
      mkdirSync(p.dirname(path), { recursive: true, mode: 0o700 });
      const tmp = `${path}.${process.pid}.tmp`;
      try {
        writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
        renameSync(tmp, path);
      } catch (e) {
        rmSync(tmp, { force: true });
        throw e;
      }
    },
    remove(path) {
      rmSync(path, { force: true });
    },
    mode(path) {
      try {
        return statSync(path).mode & 0o777;
      } catch (e) {
        if (isMissing(e)) return null;
        throw e;
      }
    },
  };
}

// =====================================================================================
// Emplacements
// =====================================================================================

export interface PlatformContext {
  env: Env;
  platform: NodeJS.Platform;
  home: string;
}

/** Dossier de configuration : TERRALOOM_CONFIG_DIR, sinon l'emplacement usuel de l'OS. */
export function configDir(ctx: PlatformContext): string {
  const p = ctx.platform === "win32" ? win32 : posix;
  const override = ctx.env[ENV.configDir]?.trim();
  if (override) return p.resolve(override);
  if (ctx.platform === "win32") {
    const appData = ctx.env.APPDATA?.trim() || p.join(ctx.home, "AppData", "Roaming");
    return p.join(appData, "Terraloom");
  }
  if (ctx.platform === "darwin") return p.join(ctx.home, "Library", "Application Support", "Terraloom");
  const xdg = ctx.env.XDG_CONFIG_HOME?.trim();
  return p.join(xdg && p.isAbsolute(xdg) ? xdg : p.join(ctx.home, ".config"), "terraloom");
}

export interface ConfigPaths {
  dir: string;
  config: string;
  session: string;
}

export function configPaths(ctx: PlatformContext): ConfigPaths {
  const p = ctx.platform === "win32" ? win32 : posix;
  const dir = configDir(ctx);
  return { dir, config: p.join(dir, CONFIG_FILE), session: p.join(dir, SESSION_FILE) };
}

// =====================================================================================
// Lecture / écriture
// =====================================================================================

export function loadConfig(fs: ConfigFs, path: string): ContributorConfig {
  let text: string | null;
  try {
    text = fs.readText(path);
  } catch (e) {
    throw new ConfigError("config.unreadable", `Configuration illisible (${path}) : ${(e as Error).message}`);
  }
  if (text === null) return defaultConfig();
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    throw new ConfigError("config.invalid_json", `Configuration corrompue (${path}) : JSON invalide (${(e as Error).message}).`);
  }
  const parsed = ContributorConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(racine)"} : ${i.message}`).join(" ; ");
    throw new ConfigError("config.invalid", `Configuration invalide (${path}) : ${issues}`);
  }
  return parsed.data;
}

export function saveConfig(fs: ConfigFs, path: string, config: ContributorConfig): void {
  const checked = ContributorConfigSchema.parse(config);
  fs.writeText(path, `${JSON.stringify(checked, null, 2)}\n`);
}

// =====================================================================================
// Validation des réglages
// =====================================================================================

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Adresse du projet Supabase normalisée (sans « / » final). HTTPS obligatoire hors machine locale. */
export function validateSupabaseUrl(input: string): string {
  const raw = input.trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("settings.url_invalid", `Adresse Supabase invalide : « ${raw} » (attendu : https://<projet>.supabase.co).`);
  }
  const local = LOCAL_HOSTS.has(url.hostname) || url.hostname.endsWith(".localhost");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new ConfigError("settings.url_invalid", "L'adresse Supabase doit être en https:// (http:// n'est accepté que pour une instance locale).");
  }
  if (url.username || url.password) throw new ConfigError("settings.url_invalid", "L'adresse Supabase ne doit pas contenir d'identifiants.");
  if (url.search || url.hash) throw new ConfigError("settings.url_invalid", "L'adresse Supabase ne doit contenir ni paramètres ni fragment.");
  if (url.pathname !== "/" && url.pathname !== "") {
    throw new ConfigError(
      "settings.url_invalid",
      `Donnez la racine du projet (https://<projet>.supabase.co), sans chemin : « ${url.pathname} » est en trop.`,
    );
  }
  return `${url.protocol}//${url.host}`;
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((x) => /^[A-Za-z0-9_-]+$/.test(x))) return null;
  try {
    const json: unknown = JSON.parse(Buffer.from(parts[1] as string, "base64url").toString("utf8"));
    return json !== null && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Vérifie que la clé est bien la clé PUBLIQUE du projet (JWT de rôle `anon` ou `sb_publishable_…`).
 * Une clé `service_role` ou `sb_secret_…` contourne toute la sécurité de la base : elle est refusée.
 */
export function validateAnonKey(input: string): string {
  const key = input.trim();
  if (/^sb_secret_/.test(key)) {
    throw new ConfigError("settings.service_key", "Ceci est une clé SECRÈTE Supabase : ne la donnez jamais au CLI. Utilisez la clé publique (publishable / anon).");
  }
  if (/^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(key)) return key;
  const payload = decodeJwtPayload(key);
  if (payload) {
    if (payload.role === "service_role") {
      throw new ConfigError("settings.service_key", "Ceci est la clé service_role du projet : ne la donnez jamais au CLI. Utilisez la clé publique (anon).");
    }
    if (payload.role === "anon") return key;
    throw new ConfigError("settings.anon_key_invalid", `Clé Supabase de rôle inattendu (« ${String(payload.role)} ») : la clé publique (anon) est attendue.`);
  }
  if (/^sk-|^AIza/.test(key)) {
    throw new ConfigError("settings.anon_key_invalid", "Ceci ressemble à une clé d'IA : elle ne doit jamais être donnée à Supabase. La clé publique du projet Supabase est attendue.");
  }
  throw new ConfigError("settings.anon_key_invalid", "Clé publique Supabase attendue (« sb_publishable_… » ou JWT de rôle anon).");
}

const CAPABILITY_ORDER = CapabilitySchema.options;

/** « llm, blender » -> ["llm", "blender"] (ordre canonique, sans doublon). Chaîne vide -> []. */
export function parseCapabilities(input: string): Capability[] {
  const items = input.split(/[\s,]+/).filter(Boolean);
  const unknown = items.filter((x) => !(CAPABILITY_ORDER as readonly string[]).includes(x));
  if (unknown.length) {
    throw new ConfigError("settings.capabilities_invalid", `Capacité(s) inconnue(s) : ${unknown.join(", ")} (attendu : ${CAPABILITY_ORDER.join(", ")}).`);
  }
  return CAPABILITY_ORDER.filter((c) => items.includes(c));
}

/** « all » ou « * » -> null (tous) ; sinon liste validée de types, dans l'ordre du contrat. */
export function parseTypeIds(input: string): TaskTypeId[] | null {
  const items = input.split(/[\s,]+/).filter(Boolean);
  if (items.length === 1 && (items[0] === "all" || items[0] === "*")) return null;
  const unknown = items.filter((x) => !(TASK_TYPE_IDS as readonly string[]).includes(x));
  if (unknown.length) {
    throw new ConfigError("settings.task_types_invalid", `Type(s) de tâche inconnu(s) : ${unknown.join(", ")} (attendu : ${TASK_TYPE_IDS.join(", ")} ou « all »).`);
  }
  if (!items.length) throw new ConfigError("settings.task_types_invalid", "Liste de types de tâche vide (utilisez « all » pour tous les types).");
  return TASK_TYPE_IDS.filter((t) => items.includes(t));
}

// =====================================================================================
// Résolution
// =====================================================================================

export type SettingSource = "option" | "env" | "config" | "default";

export interface SettingOverrides {
  supabaseUrl?: string | undefined;
  supabaseAnonKey?: string | undefined;
  capabilities?: string | undefined;
  typeIds?: string | undefined;
}

export interface ResolvedSettings {
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  capabilities: Capability[];
  typeIds: TaskTypeId[] | null;
  sources: Record<"supabaseUrl" | "supabaseAnonKey" | "capabilities" | "typeIds", SettingSource>;
}

function pick(option: string | undefined, env: string | undefined): { value: string; source: SettingSource } | null {
  if (option !== undefined && option.trim() !== "") return { value: option, source: "option" };
  if (env !== undefined && env.trim() !== "") return { value: env, source: "env" };
  return null;
}

/** Combine options, environnement et fichier ; valide tout ce qui est fourni. */
export function resolveSettings(config: ContributorConfig, env: Env, overrides: SettingOverrides = {}): ResolvedSettings {
  const url = pick(overrides.supabaseUrl, env[ENV.supabaseUrl]);
  const key = pick(overrides.supabaseAnonKey, env[ENV.supabaseAnonKey]);
  const caps = pick(overrides.capabilities, env[ENV.capabilities]);
  const types = pick(overrides.typeIds, env[ENV.taskTypes]);

  const supabaseUrl = url ? validateSupabaseUrl(url.value) : config.supabaseUrl ? validateSupabaseUrl(config.supabaseUrl) : null;
  const supabaseAnonKey = key ? validateAnonKey(key.value) : config.supabaseAnonKey ? validateAnonKey(config.supabaseAnonKey) : null;
  return {
    supabaseUrl,
    supabaseAnonKey,
    capabilities: caps ? parseCapabilities(caps.value) : CAPABILITY_ORDER.filter((c) => config.capabilities.includes(c)),
    typeIds: types ? parseTypeIds(types.value) : config.typeIds ? TASK_TYPE_IDS.filter((t) => config.typeIds?.includes(t)) : null,
    sources: {
      supabaseUrl: url ? url.source : config.supabaseUrl ? "config" : "default",
      supabaseAnonKey: key ? key.source : config.supabaseAnonKey ? "config" : "default",
      capabilities: caps ? caps.source : config.capabilities.length ? "config" : "default",
      typeIds: types ? types.source : config.typeIds ? "config" : "default",
    },
  };
}

// =====================================================================================
// Stockage de session pour supabase-js
// =====================================================================================

/** Interface attendue par supabase-js (`auth.storage`). */
export interface SessionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Stockage clé -> valeur persisté dans `session.json`. Un fichier corrompu est traité comme vide
 * (l'utilisateur devra se reconnecter) plutôt que de bloquer le CLI.
 */
export function createFileSessionStorage(fs: ConfigFs, path: string): SessionStorage & { clear(): void } {
  let cache: Map<string, string> | null = null;
  const load = (): Map<string, string> => {
    if (cache) return cache;
    const data = new Map<string, string>();
    const text = fs.readText(path);
    if (text !== null) {
      try {
        const raw: unknown = JSON.parse(text);
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
          for (const [k, v] of Object.entries(raw)) if (typeof v === "string") data.set(k, v);
        }
      } catch {
        data.clear();
      }
    }
    cache = data;
    return data;
  };
  const persist = (data: Map<string, string>) => {
    if (data.size === 0) fs.remove(path);
    // Clés triées : contenu stable d'une écriture à l'autre.
    else fs.writeText(path, `${JSON.stringify(Object.fromEntries([...data].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))}\n`);
  };
  return {
    getItem(key) {
      return load().get(key) ?? null;
    },
    setItem(key, value) {
      const data = new Map(load());
      data.set(key, value);
      persist(data);
      cache = data;
    },
    removeItem(key) {
      if (!load().has(key)) return;
      const data = new Map(load());
      data.delete(key);
      persist(data);
      cache = data;
    },
    clear() {
      fs.remove(path);
      cache = new Map();
    },
  };
}
