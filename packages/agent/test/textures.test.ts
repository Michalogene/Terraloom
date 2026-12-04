/**
 * Textures complètes (niveau N1, ARCHITECTURE.md §2.4) : choix de la version, téléchargement vérifié,
 * cache, repli sur l'aperçu hors ligne, origines admises.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { MaterialDef, TextureFile, WorldSolution } from "@terraloom/contracts";
import { readWorldPackage } from "@terraloom/exporters";
import { STARTER_CATALOG } from "@terraloom/starter-catalog";
import { ContentCache } from "../src/catalog/cache";
import { N1_ORIGINS, metricTilings, pickForDensity, pickVersion, resolveTextures, texelDensity } from "../src/catalog/textures";
import { USER_AGENT } from "../src/io/http";
import { fakeNetwork, noNetwork, smallBlueprint, success, tempDir, terraloom } from "./helpers";

const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const bytes = (text: string) => new TextEncoder().encode(text);
const ref = (uri: string, data: Uint8Array, resolutionPx: number): TextureFile => ({ uri, sha256: sha(data), bytes: data.byteLength, resolutionPx });

const LOW = bytes("carte 1k");
const HIGH = bytes("carte 2k, plus détaillée");
const NORMAL = bytes("normale 2k");
const U = (name: string) => `https://dl.polyhaven.org/file/ph-assets/Textures/jpg/x/${name}`;

function material(files: MaterialDef["files"]): MaterialDef {
  const base = STARTER_CATALOG.materials.find((m) => m.id === "ground.grass.meadow") as MaterialDef;
  return { ...base, maps: { ...base.maps }, files };
}

const worldWith = (materials: Record<string, MaterialDef>): WorldSolution => ({ palette: { assets: {}, materials } }) as unknown as WorldSolution;

const sample = () =>
  worldWith({
    "ground.grass.meadow": material({ baseColor: { full: [ref(U("c_1k.jpg"), LOW, 1024), ref(U("c_2k.jpg"), HIGH, 2048)] }, normal: { full: [ref(U("n_2k.jpg"), NORMAL, 2048)] } }),
    "wood.planks.aged": STARTER_CATALOG.materials.find((m) => m.id === "wood.planks.aged") as MaterialDef,
  });
const network = () => fakeNetwork({ [U("c_1k.jpg")]: LOW, [U("c_2k.jpg")]: HIGH, [U("n_2k.jpg")]: NORMAL });

describe("textures complètes (N1)", () => {
  it("choisit la plus grande version qui ne dépasse pas la qualité demandée, sinon la plus petite", () => {
    const full = [ref("https://a/1", LOW, 1024), ref("https://a/2", HIGH, 2048)];
    expect(pickVersion(full, 1024).resolutionPx).toBe(1024);
    expect(pickVersion(full, 2048).resolutionPx).toBe(2048);
    expect(pickVersion(full, 4096).resolutionPx).toBe(2048);
    expect(pickVersion(full, 512).resolutionPx).toBe(1024);
  });

  it("télécharge, vérifie et met en cache ; la seconde fois, aucun réseau", async () => {
    const cache = new ContentCache(tempDir("cache"));
    const net = network();
    const r = await resolveTextures(sample(), { cache, fetchImpl: net.fetchImpl, timeoutMs: 5000, quality: "2k" });
    const grass = r.world.palette.materials["ground.grass.meadow"] as MaterialDef;
    expect(grass.maps.baseColor).toBe(U("c_2k.jpg"));
    expect(grass.maps.normal).toBe(U("n_2k.jpg"));
    expect(grass.maps.orm).toMatch(/^terraloom-starter:/); // aucune version complète décrite : l'aperçu reste
    expect(grass.files).toBeUndefined();
    expect(r.report).toMatchObject({ quality: "2k", full: 2, preview: 0, fromCache: 0, downloadedBytes: HIGH.byteLength + NORMAL.byteLength, fallbacks: [], sources: ["Poly Haven (polyhaven.com)"] });
    expect([...r.known.entries()]).toEqual([
      [U("c_2k.jpg"), sha(HIGH)],
      [U("n_2k.jpg"), sha(NORMAL)],
    ]);
    expect(net.calls.sort()).toEqual([U("c_2k.jpg"), U("n_2k.jpg")]);
    for (const init of net.inits) expect(new Headers(init?.headers).get("user-agent")).toBe(USER_AGENT);
    // le matériau sans version complète est inchangé
    expect(r.world.palette.materials["wood.planks.aged"]).toEqual(sample().palette.materials["wood.planks.aged"]);

    const again = await resolveTextures(sample(), { cache, fetchImpl: noNetwork, timeoutMs: 5000, quality: "2k" });
    expect(again.report).toMatchObject({ full: 2, fromCache: 2, downloadedBytes: 0, preview: 0 });
  });

  it("couverture publiée à part (`opacity`, contrats 2.2.0) : résolue comme les autres cartes", async () => {
    const ALPHA = bytes("couverture 2k");
    const UM = (name: string) => `https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/x/${name}`;
    const grass = STARTER_CATALOG.materials.find((m) => m.id === "foliage.grass.meadow") as MaterialDef;
    expect(grass.maps.opacity).toMatch(/^terraloom-starter:materials\/foliage\.grass\.meadow\/opacity\.png$/);
    const world = worldWith({ "foliage.grass.meadow": { ...grass, files: { opacity: { full: [ref(UM("a_2k.jpg"), ALPHA, 2048)] } } } });
    const r = await resolveTextures(world, { cache: new ContentCache(tempDir("cache")), fetchImpl: fakeNetwork({ [UM("a_2k.jpg")]: ALPHA }).fetchImpl, timeoutMs: 5000, quality: "2k" });
    const out = r.world.palette.materials["foliage.grass.meadow"] as MaterialDef;
    expect(out.maps.opacity).toBe(UM("a_2k.jpg"));
    expect(out.maps.baseColor).toBe(grass.maps.baseColor); // pas de version complète décrite ici : l'aperçu reste
    expect(r.report.full).toBe(1);
  });

  it("qualité 1k : la version 1K ; une carte qui n'existe qu'en 2K prend celle-ci", async () => {
    const r = await resolveTextures(sample(), { cache: new ContentCache(tempDir("cache")), fetchImpl: network().fetchImpl, timeoutMs: 5000, quality: "1k" });
    const grass = r.world.palette.materials["ground.grass.meadow"] as MaterialDef;
    expect([grass.maps.baseColor, grass.maps.normal]).toEqual([U("c_1k.jpg"), U("n_2k.jpg")]);
  });

  it("densité de texels (D-006) : en UV métriques, monte au-dessus de la qualité demandée si elle ne tient pas 512 px/m", () => {
    const full = [ref("https://a/1", LOW, 1024), ref("https://a/2", HIGH, 2048)];
    // 2 m : le 1K donne 512 px/m, il suffit ; 2,07 m (« Dirt Floor ») : 495 px/m, on monte au 2K.
    expect(pickForDensity(full, 1024, 2)).toEqual({ file: full[0], raised: false });
    expect(pickForDensity(full, 1024, 2.07)).toEqual({ file: full[1], raised: true });
    // la qualité demandée suffit déjà, ou UV atlas (pas de répétition) : la règle de la qualité seule
    expect(pickForDensity(full, 2048, 3)).toEqual({ file: full[1], raised: false });
    expect(pickForDensity(full, 1024, null)).toEqual({ file: full[0], raised: false });
    // aucune version n'atteint la densité : la plus grande
    expect(pickForDensity(full, 1024, 8)).toEqual({ file: full[1], raised: true });
    expect(texelDensity({ resolutionPx: 2048 }, 3)).toBeCloseTo(682.67, 2);
  });

  it("répétitions métriques : couches du sol (la plus fine), matériaux d'assets, jamais ceux des seuls emplacements atlas", () => {
    const grass = material(undefined);
    const leaf = { ...grass, id: "foliage.leaf", tilingM: 1 };
    const world = {
      ...worldWith({ "ground.grass.meadow": grass, "foliage.leaf": leaf }),
      terrain: { layers: [{ materialId: "ground.grass.meadow", tilingM: 1.5 }] },
    } as unknown as WorldSolution;
    (world.palette.assets as Record<string, unknown>)["a"] = { materialSlots: [{ uvMode: "atlas", defaultMaterialId: "foliage.leaf" }] };
    expect([...metricTilings(world)]).toEqual([["ground.grass.meadow", 1.5]]);
  });

  it("qualité 1k sur un sol répété à 2,07 m : la version 2K, et le rapport le dit", async () => {
    const world = worldWith({ "ground.grass.meadow": { ...material({ baseColor: { full: [ref(U("c_1k.jpg"), LOW, 1024), ref(U("c_2k.jpg"), HIGH, 2048)] } }), tilingM: 2.07 } });
    const r = await resolveTextures(world, { cache: new ContentCache(tempDir("cache")), fetchImpl: network().fetchImpl, timeoutMs: 5000, quality: "1k" });
    expect((r.world.palette.materials["ground.grass.meadow"] as MaterialDef).maps.baseColor).toBe(U("c_2k.jpg"));
    expect(r.report).toMatchObject({ raisedForDensity: ["ground.grass.meadow"], belowDensity: [] });
  });

  it("hors ligne : les aperçus restent, l'éditeur n'est contacté qu'une fois, le rapport le dit", async () => {
    const calls: string[] = [];
    const offline: typeof fetch = (input) => {
      calls.push(String(input));
      return Promise.reject(new Error("réseau coupé"));
    };
    const world = sample();
    const r = await resolveTextures(world, { cache: new ContentCache(tempDir("cache")), fetchImpl: offline, timeoutMs: 5000, quality: "2k" });
    const grass = r.world.palette.materials["ground.grass.meadow"] as MaterialDef;
    const before = world.palette.materials["ground.grass.meadow"] as MaterialDef;
    expect(grass.maps).toEqual(before.maps);
    expect(r.report).toMatchObject({ full: 0, preview: 2, sources: [] });
    expect(r.report.fallbacks.map((f) => [f.map, f.reason])).toEqual([
      ["baseColor", "catalog.unreachable"],
      ["normal", "catalog.unreachable"],
    ]);
    expect(calls).toHaveLength(1);
  });

  it("hors ligne demandé : aucun réseau, le cache sert encore, le reste en aperçu", async () => {
    const cache = new ContentCache(tempDir("cache"));
    cache.put(NORMAL);
    const r = await resolveTextures(sample(), { cache, fetchImpl: noNetwork, timeoutMs: 5000, quality: "2k", offline: true });
    expect(r.report).toMatchObject({ full: 1, fromCache: 1, preview: 1 });
    expect(r.report.fallbacks).toEqual([{ materialId: "ground.grass.meadow", map: "baseColor", reason: "offline" }]);
  });

  it("TERRALOOM_OFFLINE=1 : le build n'essaie aucun téléchargement de texture", async () => {
    const calls: string[] = [];
    const watch: typeof fetch = (input) => {
      calls.push(String(input));
      return Promise.reject(new Error("réseau interdit"));
    };
    const dir = tempDir("jeu");
    const r = success<{ package: { textures: { fallbacks: Array<{ reason: string }> } } }>(
      await terraloom(dir, { env: { TERRALOOM_OFFLINE: "1" }, fetchImpl: watch }).callUnknown("build", { blueprint: JSON.stringify(smallBlueprint()), create: true }),
    );
    expect(calls).toEqual([]);
    expect(new Set(r.data.package.textures.fallbacks.map((f) => f.reason))).toEqual(new Set(["offline"]));
  });

  it("fichier modifié chez l'éditeur : refusé, rien en cache, l'aperçu reste", async () => {
    const cacheDir = tempDir("cache");
    const net = fakeNetwork({ [U("c_2k.jpg")]: bytes("autre contenu, même taille ?"), [U("n_2k.jpg")]: NORMAL });
    const r = await resolveTextures(sample(), { cache: new ContentCache(cacheDir), fetchImpl: net.fetchImpl, timeoutMs: 5000, quality: "2k" });
    expect(r.report.fallbacks).toEqual([{ materialId: "ground.grass.meadow", map: "baseColor", reason: expect.stringMatching(/^catalog\.(hash_mismatch|too_large)$/) }]);
    expect(new ContentCache(cacheDir).get(sha(HIGH))).toBeNull();
    expect((r.world.palette.materials["ground.grass.meadow"] as MaterialDef).maps.normal).toBe(U("n_2k.jpg"));
  });

  it("n'écrit jamais à une origine hors des éditeurs connus, même avec une empreinte", async () => {
    expect([...N1_ORIGINS]).toEqual(["https://dl.polyhaven.org"]);
    const world = worldWith({ m: material({ baseColor: { full: [ref("https://evil.example/c.jpg", HIGH, 2048)] } }) });
    const r = await resolveTextures(world, { cache: new ContentCache(tempDir("cache")), fetchImpl: noNetwork, timeoutMs: 5000, quality: "2k" });
    expect(r.report.fallbacks).toEqual([{ materialId: "m", map: "baseColor", reason: "catalog.url_invalid" }]);
  });

  it("build hors ligne : monde complet en aperçus, signalé ; le paquet ne transporte pas `files`", async () => {
    const dir = tempDir("jeu");
    const r = success<{ package: { textures: { full: number; preview: number; quality: string } } }>(
      await terraloom(dir).callUnknown("build", { blueprint: JSON.stringify(smallBlueprint()), create: true }),
    );
    expect(r.data.package.textures).toMatchObject({ quality: "2k", full: 0 });
    expect(r.data.package.textures.preview).toBeGreaterThan(0);
    expect(r.notices.join(" ")).toMatch(/en aperçu/);
    const pack = readWorldPackage(new Uint8Array(readFileSync(join(dir, "terraloom/worlds/petit-val.tlw"))));
    for (const m of pack.manifest.materials) expect(m, m.id).not.toHaveProperty("files");
  });
});
