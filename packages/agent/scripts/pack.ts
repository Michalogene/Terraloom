/**
 * Empaquetage autonome : un seul fichier JavaScript sans dépendance, le greffon Godot et les licences.
 * Rien n'est publié (`private: true` dans le paquet produit) ; le résultat s'essaie avec `npx` ou `npm install`.
 *
 *   npm --prefix packages run pack:agent        -> packages/agent/build/terraloom/ et terraloom-<version>.tgz
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { STARTER_FILES, starterFileUri } from "@terraloom/starter-catalog";
import { readStarterFile, repositoryStarterFilesDir } from "../src/catalog/starter-files";
import { addonFiles, repositoryAddonDir } from "../src/godot/addon";
import { AGENT_VERSION } from "../src/terraloom";

const AGENT = fileURLToPath(new URL("../", import.meta.url));
const PACKAGES = resolve(AGENT, "..");
const REPOSITORY = resolve(PACKAGES, "..");
const BUNDLE = "dist/terraloom.mjs";

interface PackageJson {
  name: string;
  version: string;
  license?: string;
}

const readJson = (path: string): PackageJson => JSON.parse(readFileSync(path, "utf8")) as PackageJson;

function write(path: string, data: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

/** Dossier du paquet npm qui contient un fichier source du bundle ; null pour nos propres sources. */
function npmPackageOf(input: string): string | null {
  const at = input.lastIndexOf("node_modules/");
  if (at < 0) return null;
  const [scope, name] = input.slice(at + "node_modules/".length).split("/") as [string, string];
  return input.slice(0, at) + (scope.startsWith("@") ? `node_modules/${scope}/${name}` : `node_modules/${scope}`);
}

/** Textes de licence de tout ce qui est recopié dans le bundle. Une licence introuvable arrête l'empaquetage. */
function thirdPartyNotices(inputs: readonly string[]): string {
  const dirs = [...new Set(inputs.map(npmPackageOf).filter((d) => d !== null))].sort();
  const sections = dirs.map((dir) => {
    const abs = resolve(PACKAGES, dir);
    const { name, version, license } = readJson(join(abs, "package.json"));
    const file = ["LICENSE", "LICENSE.md", "LICENSE.txt", "license"].map((f) => join(abs, f)).find((f) => existsSync(f));
    if (file === undefined) throw new Error(`licence introuvable : ${name}`);
    return `${name} ${version} (${license ?? "voir le texte"})\n\n${readFileSync(file, "utf8").trim()}`;
  });
  for (const name of inlinedPackages(inputs)) {
    const notice = INLINED_NOTICES[name];
    if (notice === undefined) throw new Error(`module recopié par une dépendance, licence à ajouter : ${name}`);
    sections.push(`${name}, recopié par une dépendance\n\n${notice}`);
  }
  const rule = `\n\n${"-".repeat(80)}\n\n`;
  return `Code tiers inclus dans ${BUNDLE}${rule}${sections.join(rule)}\n`;
}

/** Modules qu'une dépendance a recopiés dans ses propres fichiers : son bundler laisse un commentaire `#region`. */
function inlinedPackages(inputs: readonly string[]): string[] {
  const found = new Set<string>();
  for (const input of inputs.filter((i) => npmPackageOf(i) !== null))
    for (const m of readFileSync(resolve(PACKAGES, input), "utf8").matchAll(/^\/\/#region .*node_modules\/((?:@[^/\s]+\/)?[^/\s]+)\//gm)) found.add(m[1] as string);
  return [...found].sort();
}

const INLINED_NOTICES: Record<string, string | undefined> = {
  "content-type": `(The MIT License)

Copyright (c) 2015 Douglas Christopher Wilson

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
'Software'), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`,
};

/** Compose le dossier du paquet. `outDir` est remplacé : il doit être vide, absent ou déjà un paquet Terraloom. */
export async function buildPackage(outDir: string): Promise<void> {
  if (existsSync(outDir) && !existsSync(join(outDir, BUNDLE))) throw new Error(`${outDir} existe et n'est pas un paquet Terraloom`);
  rmSync(outDir, { recursive: true, force: true });
  const version = readJson(join(AGENT, "package.json")).version;
  if (version !== AGENT_VERSION) throw new Error(`versions différentes : package.json ${version}, AGENT_VERSION ${AGENT_VERSION}`);

  const result = await build({
    absWorkingDir: PACKAGES,
    entryPoints: ["agent/src/main-packaged.ts"],
    outfile: join(outDir, BUNDLE),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    charset: "utf8",
    legalComments: "none", // repris dans THIRD_PARTY_NOTICES.txt
    metafile: true,
    logLevel: "silent",
    alias: { "@modelcontextprotocol/server/_shims": join(AGENT, "src/mcp/sdk-shims.ts") },
  });
  if (result.warnings.length > 0) throw new Error(`avertissements de compilation : ${result.warnings.map((w) => w.text).join(" ; ")}`);
  const output = Object.values(result.metafile.outputs)[0];
  const foreign = (output?.imports ?? []).map((i) => i.path).filter((p) => !builtinModules.includes(p.replace(/^node:/, "")));
  if (foreign.length > 0) throw new Error(`le bundle n'est pas autonome : ${foreign.join(", ")}`);

  for (const f of addonFiles(repositoryAddonDir())) write(join(outDir, "godot", f.path), f.data);
  // Fichiers du catalogue de départ, vérifiés contre leur index avant d'être recopiés.
  const starterDir = repositoryStarterFilesDir();
  for (const path of Object.keys(STARTER_FILES).sort()) write(join(outDir, "catalog", ...path.split("/")), readStarterFile(starterDir, starterFileUri(path)));
  copyFileSync(join(PACKAGES, "starter-catalog/SOURCES.md"), join(outDir, "catalog", "SOURCES.md"));
  const used = Object.entries(output?.inputs ?? {}).filter(([, v]) => v.bytesInOutput > 0).map(([k]) => k);
  write(join(outDir, "THIRD_PARTY_NOTICES.txt"), thirdPartyNotices(used));
  copyFileSync(join(REPOSITORY, "LICENSE"), join(outDir, "LICENSE"));
  copyFileSync(join(PACKAGES, "starter-catalog/LICENSE"), join(outDir, "LICENSE-CATALOG"));
  copyFileSync(join(AGENT, "README.md"), join(outDir, "README.md"));
  const manifest = {
    name: "terraloom",
    version,
    private: true, // aucune publication avant l'étape 6
    description: "Mondes 3D demandés à votre IA de code, en local : CLI et serveur MCP, sortie Godot.",
    type: "module",
    license: "(Apache-2.0 AND CC0-1.0)",
    repository: { type: "git", url: "git+https://github.com/Michalogene/terraloom.git", directory: "packages/agent" },
    engines: { node: ">=22.12" },
    bin: { terraloom: BUNDLE },
    files: ["dist", "godot", "catalog", "LICENSE", "LICENSE-CATALOG", "THIRD_PARTY_NOTICES.txt", "README.md"],
  };
  write(join(outDir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Programme de npm, lancé par Node : aucun interpréteur de commandes, aucun chemin à échapper. */
export function npmCli(tool: "npm" | "npx"): string {
  const node = dirname(process.execPath);
  const candidates = [process.env.npm_execpath ? dirname(process.env.npm_execpath) : "", join(node, "node_modules/npm/bin"), join(node, "../lib/node_modules/npm/bin")];
  const found = candidates.map((d) => join(d, `${tool}-cli.js`)).find((f) => existsSync(f));
  if (found === undefined) throw new Error(`${tool} introuvable à côté de Node`);
  return found;
}

/** `npm pack` du dossier composé ; rend le chemin de l'archive. */
export function packTarball(packageDir: string, destination: string): string {
  mkdirSync(destination, { recursive: true });
  const r = spawnSync(process.execPath, [npmCli("npm"), "pack", "--json", "--ignore-scripts", "--pack-destination", destination], { cwd: packageDir, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`npm pack a échoué : ${r.stderr}`);
  return join(destination, `terraloom-${AGENT_VERSION}.tgz`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = join(AGENT, "build/terraloom");
  await buildPackage(out);
  console.log(packTarball(out, join(AGENT, "build")));
}
