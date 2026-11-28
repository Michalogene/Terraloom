/**
 * Le paquet autonome, tel qu'un développeur l'aurait : archive `npm pack`, installée hors du monorepo, sans réseau.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { createDemo } from "../scripts/demo";
import { buildPackage, npmCli, packTarball } from "../scripts/pack";
import { AGENT_VERSION, OPERATION_NAMES } from "../src/index";
import { smallBlueprint, success, tempDir, terraloom, tree, write } from "./helpers";
import { callTool, connectStdio, type Program } from "./mcp-helpers";

const REPOSITORY = fileURLToPath(new URL("../../../", import.meta.url));
const bp = JSON.stringify(smallBlueprint());

/** Environnement minimal : ni NODE_PATH, ni variable Terraloom, ni cache npm ou registre de la machine. */
const cacheDir = tempDir("cache");
const env: Record<string, string> = {
  ...Object.fromEntries(["PATH", "Path", "SystemRoot", "TEMP", "TMP", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "ComSpec", "PATHEXT"].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))),
  TERRALOOM_CACHE_DIR: cacheDir,
  // Aucun téléchargement de texture complète pendant les tests (lot 3A) : les aperçus livrés suffisent.
  TERRALOOM_OFFLINE: "1",
  npm_config_cache: tempDir("npm"),
  npm_config_offline: "true",
  npm_config_audit: "false",
  npm_config_fund: "false",
  npm_config_update_notifier: "false",
};

let staged = "";
let tarball = "";
let installed = "";
let main = "";

beforeAll(async () => {
  staged = join(tempDir("paquet"), "terraloom");
  await buildPackage(staged);
  tarball = packTarball(staged, tempDir("archive espacée")); // un chemin avec espace et accent
  installed = tempDir("outil");
  const r = spawnSync(process.execPath, [npmCli("npm"), "install", "--prefix", installed, tarball], { cwd: installed, env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`npm install a échoué : ${r.stdout}${r.stderr}`);
  main = join(installed, "node_modules/terraloom/dist/terraloom.mjs");
}, 180_000);

const run = (args: string[], cwd: string, input?: string) => spawnSync(process.execPath, [main, ...args], { cwd, env, encoding: "utf8", ...(input === undefined ? {} : { input }) });
const served = (projectDir: string, extraEnv: Record<string, string> = {}): Program => ({ command: process.execPath, args: [main, "mcp", "--project", projectDir], cwd: installed, env: { ...env, ...extraEnv } });

describe("paquet autonome", () => {
  it("ne contient que le programme, le greffon, les fichiers du catalogue et les licences ; il n'est pas publiable", () => {
    const dir = join(installed, "node_modules/terraloom");
    expect(readdirSync(dir).sort()).toEqual(["LICENSE", "LICENSE-CATALOG", "README.md", "THIRD_PARTY_NOTICES.txt", "catalog", "dist", "godot", "package.json"]);
    expect(readdirSync(join(dir, "dist"))).toEqual(["terraloom.mjs"]);
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    expect(manifest).toMatchObject({ name: "terraloom", version: AGENT_VERSION, private: true, bin: { terraloom: "dist/terraloom.mjs" } });
    expect(manifest).not.toHaveProperty("dependencies");
    expect(manifest).not.toHaveProperty("scripts");
    expect(readdirSync(join(installed, "node_modules")).filter((n) => !n.startsWith("."))).toEqual(["terraloom"]);
    const notices = readFileSync(join(dir, "THIRD_PARTY_NOTICES.txt"), "utf8");
    for (const name of ["@modelcontextprotocol/server", "fflate", "zod", "content-type"]) expect(notices).toContain(name);
    const bundle = readFileSync(main, "utf8");
    expect(bundle.startsWith("#!/usr/bin/env node\n")).toBe(true);
    expect(bundle).not.toContain(REPOSITORY.replace(/\\/g, "/").replace(/\/$/, ""));
    expect(bundle).not.toContain("class Ajv");
  });

  it("budget (ARCHITECTURE.md §2.4) : l'archive tient sous 12 Mo", () => {
    expect(statSync(tarball).size).toBeLessThanOrEqual(12 * 1024 * 1024);
  });

  it("embarque le greffon du dépôt, fichier pour fichier", () => {
    expect(tree(join(installed, "node_modules/terraloom/godot/addons/terraloom"))).toEqual(tree(join(REPOSITORY, "packages/exporters/importers/godot/addons/terraloom")));
  });

  it("embarque les fichiers indexés du catalogue de départ, et leurs sources", () => {
    const shipped = tree(join(installed, "node_modules/terraloom/catalog"));
    const repo = tree(join(REPOSITORY, "packages/starter-catalog/files"));
    const indexed = Object.fromEntries(Object.entries(repo).filter(([path]) => !path.endsWith("asset.json")));
    expect(Object.keys(indexed).length).toBeGreaterThan(0);
    expect(Object.fromEntries(Object.entries(shipped).filter(([path]) => path !== "SOURCES.md"))).toEqual(indexed);
    expect(Object.keys(shipped)).toContain("SOURCES.md");
  });

  it("s'exécute hors du monorepo : aide, version, consignes, construction identique à celle du dépôt", async () => {
    const dir = tempDir("projet");
    expect(dirname(dir).startsWith(REPOSITORY)).toBe(false);
    expect(run(["--version"], dir).stdout.trim()).toBe(AGENT_VERSION);
    expect(Object.keys(JSON.parse(run(["schema"], dir).stdout).data)).toEqual(OPERATION_NAMES);
    const built = run(["build", "-q", "-b", "-", "--create"], dir, bp);
    expect([built.status, built.stderr]).toEqual([0, ""]);
    const reference = tempDir("reference");
    success(await terraloom(reference).callUnknown("build", { blueprint: bp, create: true }));
    expect(tree(dir)).toEqual(tree(reference));
  });

  it("se lance par npx depuis l'archive, sans réseau", () => {
    const dir = tempDir("npx");
    const r = spawnSync(process.execPath, [npmCli("npx"), "--yes", "--package", tarball, "terraloom", "validate", "-b", "-"], { cwd: dir, env, encoding: "utf8", input: bp });
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, data: { valid: true } });
    expect(readdirSync(dir)).toEqual([]);
  }, 120_000);

  it("le serveur MCP se lance par npx et répond", async () => {
    const dir = tempDir("npx");
    const { client } = await connectStdio({ command: process.execPath, args: [npmCli("npx"), "--yes", "--package", tarball, "terraloom", "mcp"], cwd: dir, env });
    expect((await client.listTools()).tools).toHaveLength(OPERATION_NAMES.length);
    write(dir, "monde.json", bp); // sans --project : le dossier d'où l'hôte lance npx
    expect((await callTool(client, "validate", { blueprintFile: "monde.json" })).json.data.valid).toBe(true);
  }, 120_000);

  it("le serveur MCP installé mène de la demande au projet Godot", async () => {
    const dir = tempDir("projet");
    const { client, stderr } = await connectStdio(served(dir, { TERRALOOM_GODOT: "C:/outils/godot.exe" }));
    expect((await callTool(client, "brief", { prompt: "Un petit val boisé", sizeM: 512 })).json.ok).toBe(true);
    write(dir, "monde.json", bp);
    const preview = await callTool(client, "preview", { blueprintFile: "monde.json" });
    expect(preview.images).toHaveLength(1);
    const built = await callTool(client, "build", { blueprintFile: "monde.json", godotDir: "jeu", create: true });
    expect(built.json).toMatchObject({ ok: true, data: { pluginEnabled: true, open: { command: "C:/outils/godot.exe" } } });
    expect(existsSync(join(dir, "jeu/addons/terraloom/plugin.cfg"))).toBe(true);
    expect(existsSync(join(dir, "terraloom.lock"))).toBe(true);
    expect(stderr().trim().split("\n")).toHaveLength(1); // le seul message de démarrage
  });

  it("la démonstration écrit un .mcp.json directement utilisable, jamais dans le dépôt ni dans un dossier occupé", async () => {
    const target = join(tempDir("demo"), "neuf");
    const { project } = await createDemo(target, "C:\\outils\\godot.exe");
    const server = JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8")).mcpServers.terraloom as { command: string; args: string[]; env: Record<string, string> };
    expect(server.env).toEqual({ TERRALOOM_GODOT: "C:/outils/godot.exe" });
    const { client } = await connectStdio({ ...server, cwd: tempDir("ailleurs"), env: { ...env, ...server.env } });
    write(project, "monde.json", bp);
    expect((await callTool(client, "validate", { blueprintFile: "monde.json" })).json.data.valid).toBe(true);
    await expect(createDemo(target)).rejects.toThrow("n'est pas vide");
    await expect(createDemo(join(REPOSITORY, "packages/agent/build/demo"))).rejects.toThrow("hors du dépôt");
    expect(existsSync(join(REPOSITORY, "packages/agent/build/demo"))).toBe(false);
  }, 120_000);

  it("signale une installation incomplète sans rien écrire", async () => {
    const broken = join(tempDir("casse"), "terraloom");
    write(broken, "dist/terraloom.mjs", readFileSync(main, "utf8"));
    const build = () => {
      const dir = tempDir("projet");
      const r = spawnSync(process.execPath, [join(broken, "dist/terraloom.mjs"), "build", "-q", "-b", "-", "--create"], { cwd: dir, env, encoding: "utf8", input: bp });
      expect(readdirSync(dir)).toEqual([]);
      return [r.status, JSON.parse(r.stdout).error.code];
    };
    expect(build()).toEqual([1, "catalog.file_missing"]);
    cpSync(join(installed, "node_modules/terraloom/catalog"), join(broken, "catalog"), { recursive: true });
    expect(build()).toEqual([1, "godot.addon_missing"]);
  });

  it("l'empaquetage ne remplace pas un dossier qui n'est pas le sien", async () => {
    const mine = tempDir("a-moi");
    write(mine, "precieux.txt", "x");
    await expect(buildPackage(mine)).rejects.toThrow("n'est pas un paquet Terraloom");
    expect(readdirSync(mine)).toEqual(["precieux.txt"]);
  });
});

// Godot réel : seulement si TERRALOOM_GODOT désigne un exécutable. Sinon le test est ignoré ET le dit.
const GODOT = process.env.TERRALOOM_GODOT?.trim();
// Écrit sur le descripteur : certains reporters taisent la console des tests réussis.
if (!GODOT) writeSync(2, "NON VÉRIFIÉ : TERRALOOM_GODOT n'est pas défini, l'ouverture du paquet autonome dans Godot n'est pas exécutée.\n");

describe("paquet autonome dans Godot", () => {
  it.skipIf(!GODOT)("la commande rendue par build ouvre la scène dans un projet jamais importé", { timeout: 300_000 }, async () => {
    const dir = tempDir("godot");
    const { client } = await connectStdio(served(dir, { TERRALOOM_GODOT: GODOT as string }));
    const built = await callTool(client, "build", { blueprint: bp, create: true });
    const { command, args } = built.json.data.open as { command: string; args: string[] };
    expect(command).toBe(GODOT);
    // L'éditeur réel, sans fenêtre, qui se ferme seul.
    const editor = spawnSync(command, [...args, "--headless", "--quit-after", "600"], { encoding: "utf8", timeout: 240_000 });
    const log = `${editor.stdout}${editor.stderr}`;
    expect(log).toContain("importé en");
    expect(log).not.toMatch(/SCRIPT ERROR|Failed loading resource|Parse Error/);
    const play = built.json.data.run as { command: string; args: string[] };
    const game = spawnSync(play.command, [...play.args, "--headless", "--quit-after", "10"], { encoding: "utf8", timeout: 60_000 });
    expect([game.status, `${game.stdout}${game.stderr}`]).toEqual([0, expect.not.stringMatching(/ERROR/)]);
    writeFileSync(
      join(dir, "check.gd"),
      'extends SceneTree\nfunc _init() -> void:\n\tvar s: Node = (load("res://terraloom/petit-val.tscn") as PackedScene).instantiate()\n\tprint("TERRAIN=", s.has_node("World/Terrain"), " CAMERA=", s.has_node("Camera3D"), " LOTS=", s.find_children("*", "MultiMeshInstance3D", true, false).size())\n\ts.free()\n\tquit(0)\n',
    );
    const checked = spawnSync(command, ["--headless", "--path", dir, "-s", "res://check.gd"], { encoding: "utf8", timeout: 60_000 });
    expect(checked.stdout).toMatch(/TERRAIN=true CAMERA=true LOTS=[1-9]/);
  });
});
