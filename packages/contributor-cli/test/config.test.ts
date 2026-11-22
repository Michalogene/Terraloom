/** C15 — configuration locale : emplacements, schéma strict, validation des réglages, session. */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ConfigError,
  configDir,
  configPaths,
  createFileSessionStorage,
  createNodeConfigFs,
  defaultConfig,
  ENV,
  loadConfig,
  parseCapabilities,
  parseTypeIds,
  resolveSettings,
  saveConfig,
  validateAnonKey,
  validateSupabaseUrl,
} from "../src/config";
import { ANON_KEY, jwt, memoryFs } from "./helpers";

const err = (fn: () => unknown): ConfigError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ConfigError) return e;
    throw e;
  }
  throw new Error("ConfigError attendue");
};

describe("emplacement de la configuration", () => {
  it("suit les conventions de chaque OS", () => {
    expect(configDir({ env: { APPDATA: "C:\\Users\\x\\AppData\\Roaming" }, platform: "win32", home: "C:\\Users\\x" })).toBe("C:\\Users\\x\\AppData\\Roaming\\Terraloom");
    expect(configDir({ env: {}, platform: "win32", home: "C:\\Users\\x" })).toBe("C:\\Users\\x\\AppData\\Roaming\\Terraloom");
    expect(configDir({ env: {}, platform: "darwin", home: "/Users/x" })).toBe("/Users/x/Library/Application Support/Terraloom");
    expect(configDir({ env: {}, platform: "linux", home: "/home/x" })).toBe("/home/x/.config/terraloom");
    expect(configDir({ env: { XDG_CONFIG_HOME: "/xdg" }, platform: "linux", home: "/home/x" })).toBe("/xdg/terraloom");
    // Un XDG_CONFIG_HOME relatif est invalide selon la spécification : ignoré.
    expect(configDir({ env: { XDG_CONFIG_HOME: "rel" }, platform: "linux", home: "/home/x" })).toBe("/home/x/.config/terraloom");
  });

  it("TERRALOOM_CONFIG_DIR prime", () => {
    expect(configDir({ env: { [ENV.configDir]: "/opt/tl" }, platform: "linux", home: "/home/x" })).toBe("/opt/tl");
    expect(configPaths({ env: { [ENV.configDir]: "/opt/tl" }, platform: "linux", home: "/h" })).toEqual({
      dir: "/opt/tl",
      config: "/opt/tl/config.json",
      session: "/opt/tl/session.json",
    });
  });
});

describe("fichier config.json", () => {
  it("absent : réglages par défaut", () => {
    expect(loadConfig(memoryFs(), "/c.json")).toEqual(defaultConfig());
  });

  it("aller-retour, BOM toléré", () => {
    const fs = memoryFs();
    const cfg = { ...defaultConfig(), supabaseUrl: "https://abc.supabase.co", capabilities: ["llm" as const], typeIds: ["material.define" as const] };
    saveConfig(fs, "/c.json", cfg);
    expect(loadConfig(fs, "/c.json")).toEqual(cfg);
    fs.files.set("/c.json", `\uFEFF${fs.files.get("/c.json")}`);
    expect(loadConfig(fs, "/c.json")).toEqual(cfg);
  });

  it("refuse un JSON corrompu ou un champ inconnu (aucune clé d'IA ne peut y être rangée)", () => {
    expect(err(() => loadConfig(memoryFs({ "/c.json": "{ nope" }), "/c.json")).code).toBe("config.invalid_json");
    const withKey = memoryFs({ "/c.json": JSON.stringify({ version: 1, anthropicApiKey: "sk-ant-xxx" }) });
    const e = err(() => loadConfig(withKey, "/c.json"));
    expect(e.code).toBe("config.invalid");
    expect(e.message).not.toContain("sk-ant-xxx");
    expect(err(() => loadConfig(memoryFs({ "/c.json": JSON.stringify({ version: 1, capabilities: ["gpu"] }) }), "/c.json")).code).toBe("config.invalid");
    expect(err(() => loadConfig(memoryFs({ "/c.json": JSON.stringify({ version: 2 }) }), "/c.json")).code).toBe("config.invalid");
    expect(() => saveConfig(memoryFs(), "/c.json", { ...defaultConfig(), extra: 1 } as never)).toThrow();
  });

  it("une erreur de lecture autre que l'absence est signalée", () => {
    const fs = memoryFs();
    fs.readText = () => {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    };
    expect(err(() => loadConfig(fs, "/c.json")).code).toBe("config.unreadable");
  });
});

describe("système de fichiers réel", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("écrit de façon atomique, crée le dossier, en accès privé", () => {
    const root = mkdtempSync(join(tmpdir(), "terraloom-cli-"));
    dirs.push(root);
    const fs = createNodeConfigFs();
    const file = join(root, "nested", "config.json");
    expect(fs.readText(file)).toBeNull();
    expect(fs.mode(file)).toBeNull();
    saveConfig(fs, file, { ...defaultConfig(), capabilities: ["vision"] });
    expect(loadConfig(fs, file).capabilities).toEqual(["vision"]);
    saveConfig(fs, file, { ...defaultConfig(), capabilities: ["blender"] });
    expect(loadConfig(fs, file).capabilities).toEqual(["blender"]);
    expect(readdirSync(join(root, "nested"))).toEqual(["config.json"]); // aucun fichier temporaire résiduel
    if (process.platform !== "win32") expect(fs.mode(file)).toBe(0o600);
    fs.remove(file);
    fs.remove(file);
    expect(fs.readText(file)).toBeNull();
  });
});

describe("validation des réglages", () => {
  it("adresse Supabase : https, racine du projet, normalisée", () => {
    expect(validateSupabaseUrl(" https://abc.supabase.co/ ")).toBe("https://abc.supabase.co");
    expect(validateSupabaseUrl("http://127.0.0.1:54321")).toBe("http://127.0.0.1:54321");
    expect(validateSupabaseUrl("http://localhost:54321")).toBe("http://localhost:54321");
    for (const bad of ["abc.supabase.co", "http://abc.supabase.co", "ftp://abc.supabase.co", "https://u:p@abc.supabase.co", "https://abc.supabase.co/rest/v1", "https://abc.supabase.co?x=1"]) {
      expect(err(() => validateSupabaseUrl(bad)).code).toBe("settings.url_invalid");
    }
  });

  it("clé : seule la clé PUBLIQUE est acceptée", () => {
    expect(validateAnonKey(` ${ANON_KEY} `)).toBe(ANON_KEY);
    expect(validateAnonKey("sb_publishable_AbCdEf0123456789")).toBe("sb_publishable_AbCdEf0123456789");
    expect(err(() => validateAnonKey(jwt({ role: "service_role" }))).code).toBe("settings.service_key");
    expect(err(() => validateAnonKey("sb_secret_AbCdEf0123456789xyz")).code).toBe("settings.service_key");
    expect(err(() => validateAnonKey(jwt({ role: "authenticated" }))).code).toBe("settings.anon_key_invalid");
    const ai = err(() => validateAnonKey(`sk-ant-api03-${"a".repeat(40)}`));
    expect(ai.code).toBe("settings.anon_key_invalid");
    expect(ai.message).toMatch(/clé d'IA/);
    expect(ai.message).not.toContain("a".repeat(40));
    expect(err(() => validateAnonKey("n'importe quoi")).code).toBe("settings.anon_key_invalid");
    expect(err(() => validateAnonKey("a.b.c")).code).toBe("settings.anon_key_invalid");
  });

  it("listes de capacités et de types", () => {
    expect(parseCapabilities("blender, llm llm")).toEqual(["llm", "blender"]);
    expect(parseCapabilities("")).toEqual([]);
    expect(err(() => parseCapabilities("llm,gpu")).code).toBe("settings.capabilities_invalid");
    expect(parseTypeIds("all")).toBeNull();
    expect(parseTypeIds("*")).toBeNull();
    expect(parseTypeIds("logic.review,material.define")).toEqual(["material.define", "logic.review"]);
    expect(err(() => parseTypeIds("asset.destroy")).code).toBe("settings.task_types_invalid");
    expect(err(() => parseTypeIds(" , ")).code).toBe("settings.task_types_invalid");
  });

  it("priorité : option > environnement > config.json > défaut", () => {
    const config = { ...defaultConfig(), supabaseUrl: "https://cfg.supabase.co", supabaseAnonKey: ANON_KEY, capabilities: ["llm" as const] };
    const env = { [ENV.supabaseUrl]: "https://env.supabase.co", [ENV.capabilities]: "vision" };
    const a = resolveSettings(config, env, { supabaseUrl: "https://opt.supabase.co" });
    expect(a).toMatchObject({ supabaseUrl: "https://opt.supabase.co", supabaseAnonKey: ANON_KEY, capabilities: ["vision"], typeIds: null });
    expect(a.sources).toEqual({ supabaseUrl: "option", supabaseAnonKey: "config", capabilities: "env", typeIds: "default" });
    const b = resolveSettings(config, {}, {});
    expect(b.sources.supabaseUrl).toBe("config");
    expect(b.capabilities).toEqual(["llm"]);
    const c = resolveSettings(defaultConfig(), {}, { capabilities: "  " });
    expect(c).toMatchObject({ supabaseUrl: null, supabaseAnonKey: null, capabilities: [] });
    expect(err(() => resolveSettings(defaultConfig(), { [ENV.supabaseAnonKey]: jwt({ role: "service_role" }) })).code).toBe("settings.service_key");
  });
});

describe("stockage de session (supabase-js)", () => {
  it("persiste, relit, efface le fichier quand il est vide", () => {
    const fs = memoryFs();
    const a = createFileSessionStorage(fs, "/s.json");
    expect(a.getItem("k")).toBeNull();
    a.setItem("sb-abc-auth-token", '{"access_token":"t"}');
    a.setItem("autre", "v");
    const b = createFileSessionStorage(fs, "/s.json");
    expect(b.getItem("sb-abc-auth-token")).toBe('{"access_token":"t"}');
    expect(JSON.parse(fs.files.get("/s.json") as string)).toEqual({ autre: "v", "sb-abc-auth-token": '{"access_token":"t"}' });
    b.removeItem("absente");
    b.removeItem("autre");
    b.removeItem("sb-abc-auth-token");
    expect(fs.files.has("/s.json")).toBe(false);
  });

  it("un fichier corrompu vaut session vide ; les clés spéciales ne polluent rien", () => {
    const fs = memoryFs({ "/s.json": "{oops" });
    const s = createFileSessionStorage(fs, "/s.json");
    expect(s.getItem("x")).toBeNull();
    s.setItem("__proto__", "v");
    expect(s.getItem("__proto__")).toBe("v");
    expect(createFileSessionStorage(fs, "/s.json").getItem("__proto__")).toBe("v");
    expect(({} as Record<string, unknown>).v).toBeUndefined();
    s.clear();
    expect(fs.files.has("/s.json")).toBe(false);
    expect(s.getItem("__proto__")).toBeNull();
  });
});
