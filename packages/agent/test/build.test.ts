import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ASSET_STANDARD, type AssetManifest } from "@terraloom/contracts";
import { readWorldPackage } from "@terraloom/exporters";
import { STARTER_CATALOG, STARTER_N2_PREFIX } from "@terraloom/starter-catalog";
import { sha256Hex } from "@terraloom/world-solver";
import { pluginState } from "../src/godot/project";
import { LOCK_FILE } from "../src/index";
import { failureOf, fakeNetwork, publish, smallBlueprint, success, tempDir, terraloom, tree, write } from "./helpers";

interface BuildData {
  scene: string;
  world: string;
  pluginEnabled: boolean;
  written: { created: string[]; replaced: string[]; unchanged: number; kept: string[]; lockCreated: boolean };
  package: { files: number; catalogFiles: { verified: number; unverified: number; fromCache: number } };
  report: { instances: { total: number }; invariantsPassed: boolean };
}

const bp = JSON.stringify(smallBlueprint());
const PROJECT = 'config_version=5\n\n[application]\n\nconfig/name="Mon jeu"\n';
const projectText = (dir: string) => readFileSync(join(dir, "project.godot"), "utf8");
const build = async (dir: string, input: Record<string, unknown> = {}, config = {}) => terraloom(dir, config).callUnknown("build", { blueprint: bp, ...input });

describe("build — projet neuf", () => {
  it("crée un projet complet, un paquet relisible et un verrou", async () => {
    const dir = join(tempDir(), "jeu");
    const r = success<BuildData>(await build(dir, { create: true }));
    expect(r.data.scene).toBe("res://terraloom/petit-val.tscn");
    expect(r.data.written).toMatchObject({ replaced: [], kept: [], lockCreated: true });
    expect(r.data.report.invariantsPassed).toBe(true);
    expect(r.attachments[0]).toMatchObject({ mimeType: "image/png" });

    const pack = readWorldPackage(new Uint8Array(readFileSync(join(dir, "terraloom/worlds/petit-val.tlw"))));
    expect(pack.manifest.world.totalInstances).toBe(r.data.report.instances.total);
    expect(existsSync(join(dir, "addons/terraloom/plugin.cfg"))).toBe(true);
    expect(existsSync(join(dir, "terraloom/sources/.gdignore"))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, "terraloom/sources/petit-val.blueprint.json"), "utf8"))).toEqual(smallBlueprint());
    expect(projectText(dir)).toContain('run/main_scene="res://terraloom/petit-val.tscn"');
    expect(pluginState(projectText(dir)).enabled).toBe(true);
    expect(readFileSync(join(dir, "terraloom/petit-val.tscn"), "utf8")).toContain('path="res://terraloom/worlds/petit-val.tlw"');
    expect(readdirSync(dir)).toContain(LOCK_FILE);
  });

  it("le greffon copié est celui du dépôt, fichier pour fichier", async () => {
    const dir = tempDir();
    success(await build(dir, { create: true }));
    const source = tree(join(__dirname, "../../exporters/importers/godot/addons/terraloom"));
    expect(tree(join(dir, "addons/terraloom"))).toEqual(source);
  });

  it("refuse un dossier sans projet Godot si la création n'est pas demandée, sans rien écrire", async () => {
    const dir = tempDir();
    expect(failureOf(await build(dir)).code).toBe("godot.not_a_project");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuse un blueprint invalide ou un id réservé, sans rien écrire", async () => {
    const dir = tempDir();
    const invalid = failureOf(await build(dir, { create: true, blueprint: JSON.stringify({ ...smallBlueprint(), terrain: null }) }));
    expect(invalid.code).toBe("blueprint.invalid");
    expect(JSON.stringify(invalid.details)).toContain("terrain");
    expect(failureOf(await build(dir, { create: true, blueprint: JSON.stringify(smallBlueprint({ id: "nul" })) })).code).toBe("blueprint.reserved_id");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("un titre hostile reste une chaîne dans project.godot", async () => {
    const dir = tempDir();
    const title = 'A"\n[autoload]\nx="*res://evil.gd';
    success(await build(dir, { create: true, blueprint: JSON.stringify(smallBlueprint({ title })) }));
    expect(projectText(dir).split("\n").filter((l) => l.startsWith("["))).toEqual(["[application]", "[editor_plugins]"]);
    expect(projectText(dir)).toContain('config/name="A\\" [autoload] x=\\"*res://evil.gd"');
  });
});

describe("build — projet existant", () => {
  it("n'y touche pas à project.godot sans accord, et le dit", async () => {
    const dir = tempDir();
    write(dir, "project.godot", PROJECT);
    const r = success<BuildData>(await build(dir));
    expect(projectText(dir)).toBe(PROJECT);
    expect(r.data.pluginEnabled).toBe(false);
    expect(r.notices.join(" ")).toContain("enablePlugin");
    const enabled = success<BuildData>(await build(dir, { enablePlugin: true }));
    expect(enabled.data).toMatchObject({ pluginEnabled: true });
    expect(enabled.data.written.replaced).toEqual(["project.godot"]);
    expect(projectText(dir).startsWith(PROJECT.trimEnd())).toBe(true);
  });

  it("reconstruire le même monde ne change rien ; un autre monde est un conflit qui n'écrit RIEN", async () => {
    const dir = tempDir();
    success(await build(dir, { create: true }));
    const before = tree(dir);
    const again = success<BuildData>(await build(dir));
    expect(again.data.written).toMatchObject({ created: [], replaced: [], kept: [], lockCreated: false });
    expect(tree(dir)).toEqual(before);

    const other = JSON.stringify(smallBlueprint({ seed: 8 }));
    const e = failureOf(await build(dir, { blueprint: other }));
    expect(e.code).toBe("build.conflict");
    expect(e.details?.conflicts).toEqual(["terraloom/sources/petit-val.blueprint.json", "terraloom/sources/petit-val.report.json", "terraloom/sources/petit-val.preview.png", "terraloom/worlds/petit-val.tlw"]);
    expect(tree(dir)).toEqual(before);

    const partial = failureOf(await build(dir, { blueprint: other, overwrite: ["terraloom/worlds/petit-val.tlw"] }));
    expect(partial.details?.conflicts).toHaveLength(3);
    const ok = success<BuildData>(await build(dir, { blueprint: other, overwrite: "all" }));
    expect(ok.data.written.replaced).toHaveLength(4);
    expect(ok.data.written.kept).toEqual(["terraloom/petit-val.tscn"]);
    expect(tree(dir)["terraloom/petit-val.tscn"]).toBe(before["terraloom/petit-val.tscn"]);
  });

  it("un greffon modifié par l'utilisateur n'est pas écrasé", async () => {
    const dir = tempDir();
    write(dir, "project.godot", PROJECT);
    write(dir, "addons/terraloom/plugin.gd", "# à moi\n");
    expect(failureOf(await build(dir)).details?.conflicts).toEqual(["addons/terraloom/plugin.gd"]);
    expect(readdirSync(dir).sort()).toEqual(["addons", "project.godot"]);
  });

  it("le projet Godot peut être un sous-dossier ; le verrou reste à la racine ; rien hors du projet", async () => {
    const dir = tempDir();
    mkdirSync(join(dir, "client"));
    write(dir, "client/project.godot", PROJECT);
    success(await build(dir, { godotDir: "client" }));
    expect(readdirSync(dir).sort()).toEqual(["client", LOCK_FILE]);
    for (const godotDir of ["../ailleurs", "C:/ailleurs", "client/../.."]) expect(failureOf(await build(dir, { godotDir, create: true })).code).toBe("path.outside");
    expect(failureOf(await build(dir, { godotDir: ".git", create: true })).code).toBe("path.outside");
  });

  it("refuse un projet Godot 3", async () => {
    const dir = tempDir();
    write(dir, "project.godot", "config_version=4\n");
    expect(failureOf(await build(dir)).code).toBe("godot.project_unreadable");
  });
});

describe("pluginState", () => {
  const ENABLED = 'enabled=PackedStringArray("res://addons/terraloom/plugin.cfg")';
  it("complète la liste sans toucher au reste, fins de ligne comprises", () => {
    expect(pluginState("a=1\n").updated).toBe(`a=1\n\n[editor_plugins]\n\n${ENABLED}\n`);
    expect(pluginState('a=1\r\n\r\n[editor_plugins]\r\n\r\nenabled=PackedStringArray("res://x")\r\n\r\n[z]\r\nb=2\r\n').updated).toBe(
      'a=1\r\n\r\n[editor_plugins]\r\n\r\nenabled=PackedStringArray("res://x", "res://addons/terraloom/plugin.cfg")\r\n\r\n[z]\r\nb=2\r\n',
    );
    expect(pluginState("[editor_plugins]\n\nenabled=PackedStringArray()\n").updated).toBe(`[editor_plugins]\n\n${ENABLED}\n`);
    expect(pluginState("[editor_plugins]\n[z]\nenabled=1\n").updated).toContain(ENABLED);
    expect(pluginState(`[editor_plugins]\n${ENABLED}\n`)).toMatchObject({ enabled: true });
  });
  it("renonce devant une forme inconnue plutôt que de la casser", () => {
    expect(pluginState("[editor_plugins]\nenabled=PackedStringArray(\n").updated).toBeNull();
  });
});

describe("build — fichiers d'un catalogue publié", () => {
  const LATEST = "https://cdn.example.test/catalog/latest.json";
  const glb = new TextEncoder().encode("glTF factice");
  const glbSha = sha256Hex(glb);
  const png = new TextEncoder().encode("PNG factice");
  const pngSha = sha256Hex(png);
  // les arbres publiés avec un maillage finissent par un imposteur (LOD stricts, contrats v2)
  const imposterOf = (a: AssetManifest, hash: string | null): AssetManifest["imposter"] =>
    (ASSET_STANDARD.imposterCategories as readonly string[]).includes(a.category)
      ? { kind: "billboard", views: 8, columns: 4, framePx: 64, sizeM: [8, 10], baseColor: { uri: `assets/${a.id}/v1/imposter_baseColor.png`, bytes: png.length, sha256: hash && pngSha }, normal: null, minScreenHeight: 0 }
      : null;
  const withMeshes = (hash: string | null): AssetManifest[] =>
    STARTER_CATALOG.assets.map((a) => ({
      ...a,
      lods: [{ level: 0, uri: `assets/${a.id}/v1/lod0.glb`, triangles: 12, minScreenHeight: 0.05, bytes: glb.length, sha256: hash }],
      imposter: imposterOf(a, hash),
    }));
  const setup = (hash: string | null) => {
    const p = publish({ assets: withMeshes(hash) });
    const files: Record<string, Uint8Array | string> = { [LATEST]: p.text };
    for (const a of p.snapshot.assets) {
      files[`https://cdn.example.test/assets/${a.id}/v1/lod0.glb`] = glb;
      if (a.imposter) files[`https://cdn.example.test/${a.imposter.baseColor.uri}`] = png;
    }
    return fakeNetwork(files);
  };
  // Hors ligne pour les textures complètes du socle (lot 3A) : seuls les fichiers du catalogue publié passent par le réseau simulé.
  const config = { catalog: { url: LATEST, sha256: null }, offline: true };

  it("embarque les maillages vérifiés, puis les relit du cache sans réseau", async () => {
    const net = setup(glbSha);
    const cacheDir = tempDir("cache");
    const dir = tempDir();
    const r = success<BuildData>(await build(dir, { create: true }, { ...config, cacheDir, fetchImpl: net.fetchImpl }));
    expect(r.data.package.catalogFiles.unverified).toBe(0);
    expect(net.calls.filter((c) => c.endsWith(".glb")).length).toBeGreaterThan(0);
    expect(r.data.package.catalogFiles.verified).toBeGreaterThan(5);
    const pack = readWorldPackage(new Uint8Array(readFileSync(join(dir, "terraloom/worlds/petit-val.tlw"))));
    expect(pack.manifest.assets.every((a) => a.lods[0]?.uri.startsWith("assets/"))).toBe(true);

    net.calls.length = 0;
    const second = success<BuildData>(await build(dir, {}, { ...config, cacheDir, fetchImpl: net.fetchImpl }));
    expect(second.data.package.catalogFiles.fromCache).toBe(second.data.package.catalogFiles.verified);
    expect(net.calls).toEqual([]);
  });

  it("refuse un maillage altéré et n'écrit rien", async () => {
    const dir = tempDir();
    const e = failureOf(await build(dir, { create: true }, { ...config, fetchImpl: setup("a".repeat(64)).fetchImpl }));
    expect(e.code).toBe("catalog.hash_mismatch");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("signale les fichiers sans empreinte", async () => {
    const r = success<BuildData>(await build(tempDir(), { create: true }, { ...config, fetchImpl: setup(null).fetchImpl }));
    expect(r.data.package.catalogFiles.unverified).toBeGreaterThan(5);
    expect(r.notices.join(" ")).toContain("non vérifié");
  });
});

describe("build — fichiers livrés avec le catalogue de départ", () => {
  const REPO_FILES = join(import.meta.dirname, "../../starter-catalog/files");

  it("embarque les GLB et textures du socle, vérifiés, sans aucun réseau", async () => {
    const dir = tempDir();
    const r = success<BuildData & { package: { catalogFiles: { builtin: number }; assets: { fallbacks: Array<{ assetId: string; reason: string }> } } }>(await build(dir, { create: true }));
    expect(r.data.package.catalogFiles).toMatchObject({ unverified: 0, fromCache: 0 });
    expect(r.data.package.catalogFiles.builtin).toBeGreaterThan(0);
    expect(r.data.package.catalogFiles.builtin).toBe(r.data.package.catalogFiles.verified);
    const pack = readWorldPackage(new Uint8Array(readFileSync(join(dir, "terraloom/worlds/petit-val.tlw"))));
    const oak = pack.manifest.assets.find((a) => a.id === "starter.tree.oak");
    // Sans réseau, les niveaux N2 (GitHub Releases) manquent : le chêne garde son LOD2 livré avec
    // Terraloom (N0), renuméroté LOD0 et visible aussi loin que l'imposteur qu'il remplace (lot 3C-1).
    expect(oak?.lods.map((l) => [l.uri, l.minScreenHeight])).toEqual([["assets/starter.tree.oak/lod0.glb", 0]]);
    expect(oak?.imposter ?? null).toBeNull();
    expect(r.data.package.assets.fallbacks).toContainEqual({ assetId: "starter.tree.oak", reason: "catalog.unreachable" });
    expect(r.notices.join(" ")).toContain("version légère livrée avec Terraloom");
    expect(oak?.materialBindings).toEqual([
      { slot: "bark.rough", materialId: "bark.oak.rough", uvMode: "metric" },
      { slot: "foliage.broadleaf", materialId: "foliage.broadleaf.green", uvMode: "atlas" },
    ]);
    const meadow = pack.manifest.materials.find((m) => m.id === "ground.grass.meadow");
    // Sans réseau : les aperçus N0 du socle (lot 3A, JPEG).
    expect(meadow?.maps).toMatchObject({ baseColor: "materials/ground.grass.meadow/baseColor.jpg", orm: "materials/ground.grass.meadow/orm.jpg" });
    for (const [path, repo] of [["assets/starter.tree.oak/lod0.glb", "assets/starter.tree.oak/lod2.glb"], ["materials/ground.grass.meadow/normal.jpg", "materials/ground.grass.meadow/normal.jpg"]] as const)
      expect(sha256Hex(pack.files.get(path)!)).toBe(sha256Hex(new Uint8Array(readFileSync(join(REPO_FILES, repo)))));
  });

  it("refuse un fichier du socle modifié ou absent, et n'écrit rien", async () => {
    const altered = tempDir("socle");
    for (const [path, data] of Object.entries(tree(REPO_FILES))) {
      mkdirSync(join(altered, path, ".."), { recursive: true });
      writeFileSync(join(altered, path), Buffer.from(`${data}x`, "latin1"));
    }
    const dir = tempDir();
    expect(failureOf(await build(dir, { create: true }, { starterFilesDir: altered })).code).toBe("catalog.hash_mismatch");
    expect(failureOf(await build(dir, { create: true }, { starterFilesDir: tempDir("vide") })).code).toBe("catalog.file_missing");
    expect(readdirSync(dir)).toEqual([]);
  });
});

// Import réel : seulement si TERRALOOM_GODOT désigne un exécutable (la CI et les postes sans Godot l'ignorent).
const GODOT = process.env.TERRALOOM_GODOT?.trim();
describe.skipIf(!GODOT)("build — import réel dans Godot", () => {
  it("le projet créé s'importe, et la scène d'ouverture instancie le monde", { timeout: 240_000 }, async () => {
    const dir = tempDir("godot");
    // Fichiers N2 (lot 3C-1) servis comme par GitHub Releases quand ils sont construits (dossier hors de Git) ;
    // le reste du réseau est coupé (textures N1 : aperçus N0).
    const n2Dir = join(import.meta.dirname, "../../starter-catalog/n2");
    const haveN2 = existsSync(n2Dir);
    const n2Fetch: typeof fetch = (input) => {
      const url = String(input);
      if (!url.startsWith(STARTER_N2_PREFIX)) return Promise.reject(new Error(`hors ligne : ${url}`));
      return Promise.resolve(new Response(new Uint8Array(readFileSync(join(n2Dir, url.slice(url.lastIndexOf("/") + 1))))));
    };
    success(await build(dir, { create: true }, haveN2 ? { fetchImpl: n2Fetch } : {}));
    const run = (args: string[]) => spawnSync(GODOT as string, ["--headless", "--path", dir, ...args], { encoding: "utf8", timeout: 200_000 });
    const imported = run(["--import"]);
    expect(`${imported.stdout}${imported.stderr}`).toContain("importé en");
    writeFileSync(join(dir, "check.gd"), readFileSync(join(import.meta.dirname, "godot-check.gd")));
    const checked = run(["-s", "res://check.gd"]);
    expect(checked.stdout).toMatch(/TERRAIN=true CAMERA=true LOTS=[1-9]/);
    // Fichiers du socle rendus : imposteur du chêne (N2 ; sans eux, repli N0 sans imposteur), feuillage en
    // découpe alpha double face, sol texturé, même après un import sans interface (textures 2D, enregistrables).
    expect(checked.stdout).toMatch(haveN2 ? /IMPOSTERS=[1-9]\d* FOLIAGE=true GROUND=true/ : /IMPOSTERS=0 FOLIAGE=true GROUND=true/);
    rmSync(join(dir, ".godot"), { recursive: true, force: true });
  });
});
