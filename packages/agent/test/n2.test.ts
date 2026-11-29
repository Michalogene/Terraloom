/**
 * Artefacts N2 (lot 3C-1) sur un serveur local qui imite GitHub Releases : la page de téléchargement
 * répond par une redirection 302 vers le stockage (`release-assets.githubusercontent.com`), comme GitHub.
 * Le dépôt restant privé pendant le lot, aucun test ne contacte le vrai GitHub.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AssetManifest, LodLevel, WorldSolution } from "@terraloom/contracts";
import { readWorldPackage } from "@terraloom/exporters";
import { STARTER_N2_FILES, STARTER_N2_PREFIX, STARTER_N2_RELEASE, starterN2Uri } from "@terraloom/starter-catalog";
import { ContentCache } from "../src/catalog/cache";
import { availableChain, isN2Url, n2Redirect, resolveAssets } from "../src/catalog/n2";
import { noNetwork, smallBlueprint, success, tempDir, terraloom } from "./helpers";

const sha = (d: Uint8Array): string => createHash("sha256").update(d).digest("hex");
const STORAGE = "https://release-assets.githubusercontent.com";

/** Serveur : nom de fichier -> octets ; `redirectTo` remplace la cible de la redirection. */
function githubLike(files: Map<string, Uint8Array>, options: { redirectTo?: string } = {}) {
  const hits: string[] = [];
  const releasePath = new URL(STARTER_N2_PREFIX).pathname;
  const server: Server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? "/").split("?")[0] as string);
    hits.push(path);
    if (path.startsWith(releasePath)) {
      const name = path.slice(path.lastIndexOf("/") + 1);
      res.writeHead(302, { location: `${options.redirectTo ?? STORAGE}/github-production-release-asset/${name}?sig=jeton-temporaire` });
      res.end();
      return;
    }
    const prefix = "/github-production-release-asset/";
    const body = path.startsWith(prefix) ? files.get(path.slice(prefix.length)) : undefined;
    if (!body) {
      res.writeHead(404);
      res.end("absent");
      return;
    }
    res.writeHead(200, { "content-length": String(body.byteLength) });
    res.end(Buffer.from(body));
  });
  let origin = "";
  /** fetch qui envoie github.com et le stockage vers le serveur local (sans suivre seul les redirections). */
  const fetchImpl: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== "https://github.com" && url.origin !== STORAGE) return Promise.reject(new Error(`hôte inattendu : ${url.origin}`));
    return fetch(`${origin}${url.pathname}${url.search}`, init);
  };
  return {
    hits,
    fetchImpl,
    start: () => new Promise<void>((done) => server.listen(0, "127.0.0.1", () => ((origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`), done()))),
    stop: () => new Promise<void>((done) => server.close(() => done())),
  };
}

describe("N2 : adresses admises", () => {
  it("seules les releases de Terraloom, en https, sans requête ni détour", () => {
    expect(isN2Url(starterN2Uri("starter.tree.oak.lod0.glb"))).toBe(true);
    expect(isN2Url(`${STARTER_N2_PREFIX}starter-9/x.glb`)).toBe(true);
    for (const bad of [
      "https://github.com/autre/depot/releases/download/starter-6/x.glb",
      `${STARTER_N2_PREFIX}starter-6/x.glb?token=1`,
      `${STARTER_N2_PREFIX}starter-6/../../x.glb`,
      `${STARTER_N2_PREFIX}starter-6/sous/x.glb`,
      `http://github.com/Michalogene/Terraloom/releases/download/starter-6/x.glb`,
      "https://dl.polyhaven.org/file/x.jpg",
    ])
      expect(isN2Url(bad), bad).toBe(false);
    expect(n2Redirect(new URL(`${STORAGE}/a`))).toBe(true);
    expect(n2Redirect(new URL("https://evil.example/a"))).toBe(false);
    expect(n2Redirect(new URL("http://release-assets.githubusercontent.com/a"))).toBe(false);
  });

  it("chaîne réduite aux fichiers disponibles : niveaux renumérotés, seuil de l'imposteur repris", () => {
    const lod = (level: number, uri: string, h: number): LodLevel => ({ level, uri, triangles: 1000 >> level, minScreenHeight: h, bytes: 1, sha256: null });
    const asset = {
      lods: [lod(0, "n2:a", 0.35), lod(1, "n2:b", 0.15), lod(2, "n0:c", 0.05)],
      imposter: { kind: "billboard", views: 8, columns: 4, framePx: 256, sizeM: [1, 1], minScreenHeight: 0, baseColor: { uri: "n2:i", bytes: 1, sha256: null }, normal: null },
    } as unknown as Pick<AssetManifest, "lods" | "imposter">;
    const r = availableChain(asset, (u) => u.startsWith("n0:"));
    expect(r.lods.map((l) => [l.level, l.uri, l.minScreenHeight])).toEqual([[0, "n0:c", 0]]);
    expect(r.imposter).toBeNull();
    expect(availableChain(asset, () => true)).toEqual(asset);
    expect(availableChain(asset, () => false)).toEqual({ lods: [], imposter: null });
  });
});

describe("N2 : téléchargement depuis un serveur qui imite GitHub Releases", () => {
  const A = new Uint8Array(Buffer.from("lod0 du rocher"));
  const B = new Uint8Array(Buffer.from("lod1 du rocher"));
  const I = new Uint8Array(Buffer.from("imposteur"));
  const files = new Map([
    ["essai.lod0.glb", A],
    ["essai.lod1.glb", B],
    ["essai.imposter_baseColor.png", I],
  ]);
  const n2 = (name: string, data: Uint8Array) => ({ uri: starterN2Uri(name), bytes: data.byteLength, sha256: sha(data) });
  const asset = (): AssetManifest =>
    ({
      id: "essai",
      lods: [
        { level: 0, triangles: 400, minScreenHeight: 0.35, ...n2("essai.lod0.glb", A) },
        { level: 1, triangles: 200, minScreenHeight: 0.15, ...n2("essai.lod1.glb", B) },
        { level: 2, triangles: 80, minScreenHeight: 0.05, uri: "terraloom-starter:assets/essai/lod2.glb", bytes: 10, sha256: "0".repeat(64) },
      ],
      imposter: { kind: "billboard", views: 8, columns: 4, framePx: 256, sizeM: [1, 1], minScreenHeight: 0, baseColor: n2("essai.imposter_baseColor.png", I), normal: null },
    }) as unknown as AssetManifest;
  const world = (a: AssetManifest = asset()): WorldSolution => ({ palette: { baseUrl: "", assets: { [a.id]: a }, materials: {} } }) as unknown as WorldSolution;
  const server = githubLike(files);
  beforeAll(() => server.start());
  afterAll(() => server.stop());

  it("en ligne : suit la redirection vers le stockage, vérifie, met en cache ; ensuite plus aucun réseau", async () => {
    const cache = new ContentCache(tempDir("cache"));
    const r = await resolveAssets(world(), { cache, fetchImpl: server.fetchImpl, timeoutMs: 5000 });
    expect(r.report).toMatchObject({ full: 1, reduced: 0, files: 3, fromCache: 0, downloadedBytes: A.byteLength + B.byteLength + I.byteLength, fallbacks: [], sources: ["Terraloom (GitHub Releases)"] });
    expect(r.world.palette.assets.essai).toEqual(asset());
    expect([...r.known.keys()].sort()).toEqual([starterN2Uri("essai.imposter_baseColor.png"), starterN2Uri("essai.lod0.glb"), starterN2Uri("essai.lod1.glb")]);
    expect(server.hits.filter((h) => h.includes(`/releases/download/${STARTER_N2_RELEASE}/`)).length).toBe(3);
    expect(cache.get(sha(A))).not.toBeNull();
    // Le cache sert hors ligne : aucune requête, chaîne complète.
    const again = await resolveAssets(world(), { cache, fetchImpl: noNetwork, timeoutMs: 5000, offline: true });
    expect(again.report).toMatchObject({ full: 1, reduced: 0, fromCache: 3, downloadedBytes: 0 });
  });

  it("hors ligne sans cache : repli N0 (LOD2 renuméroté, visible jusqu'au bout), signalé", async () => {
    const r = await resolveAssets(world(), { cache: new ContentCache(tempDir("cache")), fetchImpl: noNetwork, timeoutMs: 5000, offline: true });
    expect(r.report).toMatchObject({ full: 0, reduced: 1, fallbacks: [{ assetId: "essai", reason: "offline" }], sources: [] });
    const a = r.world.palette.assets.essai as AssetManifest;
    expect(a.lods.map((l) => [l.level, l.uri, l.minScreenHeight])).toEqual([[0, "terraloom-starter:assets/essai/lod2.glb", 0]]);
    expect(a.imposter).toBeNull();
    expect(r.known.size).toBe(0);
  });

  it("serveur injoignable : même repli, sans insister fichier après fichier", async () => {
    let calls = 0;
    const down: typeof fetch = () => {
      calls++;
      return Promise.reject(new TypeError("fetch failed"));
    };
    const r = await resolveAssets(world(), { cache: new ContentCache(tempDir("cache")), fetchImpl: down, timeoutMs: 5000 });
    expect(r.report.fallbacks).toEqual([{ assetId: "essai", reason: "catalog.unreachable" }]);
    expect(calls).toBe(1);
  });

  it("fichier altéré sur la release : refusé (empreinte), repli N0, rien en cache", async () => {
    const altered = githubLike(new Map([...files, ["essai.lod1.glb", new Uint8Array(Buffer.from("lod1 du rocheR"))]]));
    await altered.start();
    try {
      const cache = new ContentCache(tempDir("cache"));
      const r = await resolveAssets(world(), { cache, fetchImpl: altered.fetchImpl, timeoutMs: 5000 });
      expect(r.report.fallbacks).toEqual([{ assetId: "essai", reason: "catalog.hash_mismatch" }]);
      expect((r.world.palette.assets.essai as AssetManifest).lods.map((l) => l.level)).toEqual([0]);
      expect(r.known.size).toBe(0);
    } finally {
      await altered.stop();
    }
  });

  it("redirection vers un autre hôte : refusée", async () => {
    const evil = githubLike(files, { redirectTo: "https://evil.example" });
    await evil.start();
    try {
      const r = await resolveAssets(world(), { cache: new ContentCache(tempDir("cache")), fetchImpl: evil.fetchImpl, timeoutMs: 5000 });
      expect(r.report.fallbacks).toEqual([{ assetId: "essai", reason: "catalog.unreachable" }]);
      expect(evil.hits.some((h) => h.startsWith("/github-production-release-asset/"))).toBe(false);
    } finally {
      await evil.stop();
    }
  });
});

// Build réel du socle avec ses vrais fichiers N2 (dossier `starter-catalog/n2/`, hors de Git) servis par le
// serveur local : sans ce dossier (machine sans artefacts construits), le test est ignoré.
const N2_DIR = join(import.meta.dirname, "../../starter-catalog/n2");
const haveN2 = existsSync(N2_DIR) && readdirSync(N2_DIR).length === Object.keys(STARTER_N2_FILES).length;

describe.skipIf(!haveN2)("N2 : build du socle, en ligne puis hors ligne", () => {
  const real = new Map(Object.keys(STARTER_N2_FILES).map((name) => [name, new Uint8Array(readFileSync(join(N2_DIR, name)))]));
  const server = githubLike(real);
  beforeAll(() => server.start());
  afterAll(() => server.stop());
  const bp = smallBlueprint({ climate: { temperature: "medium", humidity: "high", season: "summer", biomes: [{ biomeId: "temperate_forest", weight: 1, anchor: null }] } });
  type Built = { package: { assets: { full: number; reduced: number; fallbacks: Array<{ assetId: string; reason: string }> } } };

  it("en ligne : le chêne a ses trois LOD et son imposteur N2 ; hors ligne : son LOD2 N0", async () => {
    const online = tempDir("godot");
    const cacheDir = tempDir("cache");
    // textures N1 hors ligne (Poly Haven n'est pas simulé ici) ; N2 par le serveur local
    const r = success<Built>(await terraloom(online, { cacheDir, fetchImpl: server.fetchImpl }).callUnknown("build", { blueprint: bp, create: true, textureQuality: "1k" }));
    expect(r.data.package.assets.reduced).toBe(0);
    expect(r.data.package.assets.full).toBeGreaterThan(0);
    const pack = readWorldPackage(new Uint8Array(readFileSync(join(online, `terraloom/worlds/${bp.id}.tlw`))));
    const oak = pack.manifest.assets.find((a) => a.id === "starter.tree.oak");
    expect(oak?.lods.length).toBe(3);
    expect(oak?.imposter).not.toBeNull();
    expect(sha(pack.files.get("assets/starter.tree.oak/lod0.glb")!)).toBe(STARTER_N2_FILES["starter.tree.oak.lod0.glb"]!.sha256);

    const offline = tempDir("godot");
    const o = success<Built>(await terraloom(offline, { cacheDir: tempDir("cache"), fetchImpl: noNetwork, offline: true }).callUnknown("build", { blueprint: bp, create: true }));
    expect(o.data.package.assets.full).toBe(0);
    expect(o.data.package.assets.fallbacks.map((f) => f.reason)).toContain("offline");
    const small = readWorldPackage(new Uint8Array(readFileSync(join(offline, `terraloom/worlds/${bp.id}.tlw`))));
    expect(small.manifest.assets.find((a) => a.id === "starter.tree.oak")?.lods.length).toBe(1);
    expect(small.manifest.assets.find((a) => a.id === "starter.tree.oak")?.imposter ?? null).toBeNull();
  }, 120_000);
});
