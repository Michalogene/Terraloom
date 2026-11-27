/**
 * Démonstration locale, hors du monorepo : installe le paquet autonome et prépare un projet prêt à ouvrir dans Claude Code.
 *
 *   npm --prefix packages run --silent demo:agent -- <dossier neuf> [exécutable Godot]
 *
 *   <dossier>/outil/           l'archive et son installation (rien de publié, aucun réseau)
 *   <dossier>/projet/.mcp.json le serveur MCP, dossier de projet fixé
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPackage, npmCli, packTarball } from "./pack";

const REPOSITORY = fileURLToPath(new URL("../../../", import.meta.url));
const slashes = (p: string): string => p.replace(/\\/g, "/");

export async function createDemo(target: string, godot?: string): Promise<{ project: string; main: string }> {
  const rel = relative(REPOSITORY, target);
  if (rel === "" || (!rel.startsWith("..") && resolve(REPOSITORY, rel) === target)) throw new Error("choisir un dossier hors du dépôt : Claude Code y lirait les règles du dépôt");
  if (existsSync(target) && readdirSync(target).length > 0) throw new Error(`${target} existe et n'est pas vide`);
  const tool = join(target, "outil");
  const project = join(target, "projet");
  mkdirSync(tool, { recursive: true });
  mkdirSync(project);

  const temp = mkdtempSync(join(tmpdir(), "terraloom-pack-"));
  try {
    const staged = join(temp, "terraloom");
    await buildPackage(staged);
    const r = spawnSync(process.execPath, [npmCli("npm"), "install", "--offline", "--no-audit", "--no-fund", "--prefix", tool, packTarball(staged, tool)], { cwd: tool, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`npm install a échoué : ${r.stderr}`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }

  const main = join(tool, "node_modules/terraloom/dist/terraloom.mjs");
  const server = { type: "stdio", command: "node", args: [slashes(main), "mcp", "--project", slashes(project)], ...(godot ? { env: { TERRALOOM_GODOT: slashes(godot) } } : {}) };
  writeFileSync(join(project, ".mcp.json"), `${JSON.stringify({ mcpServers: { terraloom: server } }, null, 2)}\n`);
  return { project, main };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [target, godot = process.env.TERRALOOM_GODOT?.trim()] = process.argv.slice(2);
  if (target === undefined) {
    console.error("Usage : npm --prefix packages run --silent demo:agent -- <dossier neuf> [exécutable Godot]");
    process.exit(2);
  }
  const { project } = await createDemo(resolve(process.env.INIT_CWD ?? process.cwd(), target), godot || undefined);
  console.log(`Prêt. Ouvrir ce dossier dans Claude Code, accepter le serveur MCP « terraloom », puis demander un monde :\n${project}`);
}
