import { afterEach, describe, expect, it, vi } from "vitest";
import { CatalogSnapshotSchema, type CatalogSnapshot } from "@terraloom/contracts";
import { MOCK_CATALOG } from "@terraloom/contracts/mocks";
import { STARTER_CATALOG, STARTER_VERSION, withoutN2 } from "@terraloom/starter-catalog";
import { loadCatalog, parseCatalogLeniently, resetCatalogCache, resolveCatalogUrl } from "./loader";

const URL_LATEST = "https://cdn.example/data/catalog/latest.json";
const env = { NEXT_PUBLIC_CATALOG_URL: URL_LATEST };
const published: CatalogSnapshot = { ...MOCK_CATALOG, version: "a1b2c3", baseUrl: "https://cdn.example/data/" };

/** Faux CDN : adresse -> corps JSON, ou une erreur. */
function cdn(files: Record<string, unknown>) {
  const seen: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    seen.push(url);
    const body = files[url];
    if (body instanceof Error) throw body;
    if (body === undefined) return new Response("absent", { status: 404 });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return { fetchImpl, seen };
}

afterEach(() => {
  resetCatalogCache();
  vi.restoreAllMocks();
});

describe("chargeur du catalogue", () => {
  it("n'accepte qu'une adresse https (http en local) vers un fichier .json", () => {
    expect(resolveCatalogUrl(env)?.href).toBe(URL_LATEST);
    expect(resolveCatalogUrl({ NEXT_PUBLIC_CATALOG_URL: "http://localhost:9000/catalog/latest.json" })).not.toBeNull();
    for (const bad of ["", "  ", "pas une adresse", "http://cdn.example/catalog/latest.json", "javascript:alert(1)", "https://cdn.example/catalog/"]) {
      expect(resolveCatalogUrl({ NEXT_PUBLIC_CATALOG_URL: bad }), bad).toBeNull();
    }
  });

  it("sans adresse : catalogue de départ, sans requête ni message", async () => {
    const { fetchImpl, seen } = cdn({});
    const r = await loadCatalog({ env: {}, fetchImpl });
    expect(r).toMatchObject({ origin: "starter", notice: null, exact: true });
    expect(r.catalog).toEqual(withoutN2(STARTER_CATALOG));
    expect(seen).toEqual([]);
  });

  it("adresse mal formée : catalogue de départ, et on le dit", async () => {
    const r = await loadCatalog({ env: { NEXT_PUBLIC_CATALOG_URL: "ftp://x" }, fetchImpl: cdn({}).fetchImpl });
    expect(r.origin).toBe("starter");
    expect(r.notice).toMatch(/NEXT_PUBLIC_CATALOG_URL/);
  });

  it("catalogue publié : complété par le socle, version combinée, entrées publiées prioritaires", async () => {
    const { fetchImpl, seen } = cdn({ [URL_LATEST]: published });
    const r = await loadCatalog({ env, fetchImpl });
    expect(seen).toEqual([URL_LATEST]);
    expect(r).toMatchObject({ origin: "published", notice: null, dropped: [] });
    expect(r.catalog.version).toBe(`a1b2c3+${STARTER_VERSION}`);
    expect(r.catalog.baseUrl).toBe("https://cdn.example/data/");
    expect(r.catalog.assets.map((a) => a.id)).toContain("veg.tree.oak_a");
    expect(r.catalog.biomes.find((b) => b.id === "temperate_forest")?.description).toBe(published.biomes[0]?.description);
    expect(() => CatalogSnapshotSchema.parse(r.catalog)).not.toThrow();
  });

  it.each([
    ["réseau coupé", new TypeError("fetch failed")],
    ["fichier absent", undefined],
    ["JSON illisible", "<html>erreur</html>"],
    ["enveloppe sans version", { assets: [] }],
    ["liste au lieu d'un objet", []],
  ])("%s : catalogue de départ et message, jamais d'exception", async (_label, body) => {
    const r = await loadCatalog({ env, fetchImpl: cdn({ [URL_LATEST]: body }).fetchImpl });
    expect(r.catalog).toEqual(withoutN2(STARTER_CATALOG));
    expect(r.notice).toMatch(/injoignable/);
  });

  it("une entrée invalide isolée est écartée et signalée ; le reste est gardé", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const [first, ...others] = published.assets;
    const damaged = { ...published, assets: [{ ...first, bounds: "cassé" }, ...others, others[0], null], biomes: "pas une liste" };
    const { snapshot, dropped } = parseCatalogLeniently(damaged);
    expect(snapshot.assets).toHaveLength(others.length);
    expect(dropped.map((d) => [d.collection, d.id])).toEqual([
      ["assets", first?.id],
      ["assets", others[0]?.id],
      ["assets", null],
      ["biomes", null],
    ]);

    const r = await loadCatalog({ env, fetchImpl: cdn({ [URL_LATEST]: damaged }).fetchImpl });
    expect(r.origin).toBe("published");
    expect(r.notice).toMatch(/4 entrée\(s\) invalide\(s\)/);
    expect(warn).toHaveBeenCalledTimes(1);
    // Sans un seul biome publié lisible, le socle garde le monde calculable.
    expect(r.catalog.biomes.length).toBe(STARTER_CATALOG.biomes.length);
  });

  describe("map enregistrée : instantané de SA version", () => {
    const versioned = "https://cdn.example/data/catalog/a1b2c3.json";
    const newer = { ...published, version: "d4e5f6" };

    it("socle seul, publiée seule ou combinée : catalogue exact", async () => {
      const { fetchImpl } = cdn({ [URL_LATEST]: newer, [versioned]: published });
      const starter = await loadCatalog({ env, fetchImpl, version: STARTER_VERSION });
      expect(starter).toMatchObject({ exact: true, notice: null });
      expect(starter.catalog).toEqual(withoutN2(STARTER_CATALOG));
      const alone = await loadCatalog({ env, fetchImpl, version: "a1b2c3" });
      expect(alone).toMatchObject({ exact: true, notice: null });
      expect(alone.catalog.version).toBe("a1b2c3");
      const merged = await loadCatalog({ env, fetchImpl, version: `a1b2c3+${STARTER_VERSION}` });
      expect(merged.exact).toBe(true);
      expect(merged.catalog.version).toBe(`a1b2c3+${STARTER_VERSION}`);
    });

    it("version introuvable, socle d'une autre version, version simulée : catalogue courant, et on le dit", async () => {
      const { fetchImpl } = cdn({ [URL_LATEST]: newer });
      for (const version of ["a1b2c3", "a1b2c3+starter-999", "mock-2026.11.16", "starter-999"]) {
        const r = await loadCatalog({ env, fetchImpl, version });
        expect(r.exact, version).toBe(false);
        expect(r.notice, version).toContain(version);
        expect(r.catalog.version, version).toBe(`d4e5f6+${STARTER_VERSION}`);
      }
    });

    it("un fichier versionné qui contient une autre version n'est pas accepté", async () => {
      const { fetchImpl } = cdn({ [URL_LATEST]: newer, [versioned]: newer });
      expect((await loadCatalog({ env, fetchImpl, version: "a1b2c3" })).exact).toBe(false);
    });

    it("une version hostile ne sort pas du dossier du catalogue", async () => {
      const { fetchImpl, seen } = cdn({ [URL_LATEST]: newer });
      await loadCatalog({ env, fetchImpl, version: "../../secret?x=1#" });
      expect(seen.every((u) => u.startsWith("https://cdn.example/data/catalog/"))).toBe(true);
    });
  });
});
