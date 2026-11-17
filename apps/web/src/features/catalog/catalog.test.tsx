import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import CatalogItemPage, {
  generateMetadata,
} from "@/app/catalog/[kind]/[slug]/page";
import CatalogPage from "@/app/catalog/page";
import { getDataSource } from "@/lib/data";
import {
  ALL_ASSET_CATEGORIES,
  ALL_CATALOG_KINDS,
  CatalogBrowser,
  CatalogItemDetail,
  CoverageMatrix,
  UNIVERSAL_BIOME_KEY,
  buildCoverageMatrix,
  buildUnifiedCatalogItems,
  computeProxyPreviewMetrics,
  extractAssetManifest,
  extractCatalogFacets,
  filterCatalogItems,
  resolveCatalogEntry,
} from "./index";

describe("Catalogue G10 — Parcours filtrable, matrice de couverture et fiche détaillée", () => {
  it("unifie et filtre le catalogue par genre, catégorie, biome, tag, statut et recherche", async () => {
    const ds = getDataSource();
    const [items, snapshot, profiles] = await Promise.all([
      ds.listCatalogItems(),
      ds.getCatalogSnapshot(),
      ds.listProfiles(),
    ]);

    const unified = buildUnifiedCatalogItems(items, snapshot, profiles);
    const facets = extractCatalogFacets(unified, snapshot);

    // Les 6 genres de CatalogKind sont présents dans le catalogue unifié
    for (const kind of ALL_CATALOG_KINDS) {
      expect(facets.kindCounts[kind]).toBeGreaterThan(0);
    }

    // Filtrage par genre (kind)
    const onlyAssets = filterCatalogItems(unified, { kind: "asset" });
    expect(onlyAssets.length).toBe(snapshot.assets.length);
    expect(onlyAssets.every((i) => i.kind === "asset")).toBe(true);

    const onlyMaterials = filterCatalogItems(unified, { kind: "material" });
    expect(onlyMaterials.length).toBe(snapshot.materials.length);

    // Filtrage par catégorie
    const trees = filterCatalogItems(unified, {
      kind: "asset",
      category: "vegetation_tree",
    });
    expect(trees.map((t) => t.slug).sort()).toEqual([
      "veg.tree.oak_a",
      "veg.tree.pine_a",
    ]);

    // Filtrage par biome spécifique vs universel
    const alpineAssets = filterCatalogItems(unified, {
      kind: "asset",
      biome: "alpine_meadow",
    });
    expect(alpineAssets.map((a) => a.slug)).toEqual(["veg.tree.pine_a"]);

    const universalAssets = filterCatalogItems(unified, {
      kind: "asset",
      biome: UNIVERSAL_BIOME_KEY,
    });
    expect(universalAssets.length).toBeGreaterThanOrEqual(8);
    expect(universalAssets.every((a) => a.biomes.length === 0)).toBe(true);

    // Filtrage par tag
    const medievalAssets = filterCatalogItems(unified, {
      kind: "asset",
      tag: "medieval",
    });
    expect(medievalAssets.some((a) => a.slug === "bld.house.timber_a")).toBe(
      true,
    );
    expect(medievalAssets.every((a) => a.tags.includes("medieval"))).toBe(true);

    // Filtrage par statut (published vs candidate)
    const candidateItems = filterCatalogItems(unified, {
      status: "candidate",
    });
    expect(candidateItems.length).toBe(1);
    expect(candidateItems[0]?.slug).toBe("prop.fence.wood_a");

    // Recherche textuelle
    const watchtowerSearch = filterCatalogItems(unified, {
      search: "tour de guet",
    });
    expect(watchtowerSearch.map((i) => i.slug)).toEqual([
      "lmk.watchtower.stone_a",
    ]);
  });

  it("construit la matrice de couverture (catégorie × biome) depuis catalog_coverage", async () => {
    const ds = getDataSource();
    const [coverage, snapshot] = await Promise.all([
      ds.getCatalogCoverage(),
      ds.getCatalogSnapshot(),
    ]);

    const matrix = buildCoverageMatrix(coverage, snapshot.biomes);

    // Toutes les catégories d'assets sont représentées en lignes
    expect(matrix.rows.map((r) => r.category)).toEqual([
      ...ALL_ASSET_CATEGORIES,
    ]);

    // Colonnes : universel + temperate_forest + alpine_meadow
    expect(matrix.columns.map((c) => c.key)).toEqual([
      UNIVERSAL_BIOME_KEY,
      "temperate_forest",
      "alpine_meadow",
    ]);

    // Vérification de cellules précises de catalog_coverage
    const treeRow = matrix.rows.find((r) => r.category === "vegetation_tree");
    expect(treeRow?.cells["temperate_forest"]?.published).toBe(2);
    expect(treeRow?.cells["alpine_meadow"]?.published).toBe(1);
    expect(treeRow?.totalPublished).toBe(3);

    const moduleRow = matrix.rows.find((r) => r.category === "building_module");
    expect(moduleRow?.cells[UNIVERSAL_BIOME_KEY]?.published).toBe(0);
    expect(moduleRow?.cells[UNIVERSAL_BIOME_KEY]?.candidates).toBe(1);
    expect(moduleRow?.cells[UNIVERSAL_BIOME_KEY]?.status).toBe("candidate_only");

    const groundVegRow = matrix.rows.find(
      (r) => r.category === "vegetation_ground",
    );
    expect(groundVegRow?.totalPublished).toBe(0);
    expect(groundVegRow?.cells["temperate_forest"]?.status).toBe("empty");

    // Autres genres (material, biome_rule, style_kit, lighting_preset, generator)
    const matSummary = matrix.otherKinds.find((k) => k.kind === "material");
    expect(matSummary?.published).toBe(12);
    const lightSummary = matrix.otherKinds.find(
      (k) => k.kind === "lighting_preset",
    );
    expect(lightSummary?.published).toBe(5);
    expect(lightSummary?.candidates).toBe(1);

    // Rendu HTML de CoverageMatrix
    const html = renderToStaticMarkup(
      <CoverageMatrix coverage={coverage} biomes={snapshot.biomes} />,
    );
    expect(html).toContain("catalog-coverage-matrix");
    expect(html).toContain("coverage-cell-vegetation_tree-temperate_forest");
    expect(html).toContain("coverage-cell-building_module-__universal__");
    expect(html).toContain("coverage-kind-material");
  });

  it("affiche la fiche détaillée d'un asset avec aperçu 3D du proxy, sockets, emplacements matériau et auteur", async () => {
    const ds = getDataSource();

    // 1. Maison à colombages A (3 formes proxy dont prisme, 3 emplacements matériau, 1 socket door-front)
    const houseResolved = await resolveCatalogEntry(
      ds,
      "asset",
      "bld.house.timber_a",
    );
    expect(houseResolved).not.toBeNull();
    expect(houseResolved!.authorProfile?.handle).toBe("mira-voxel");

    const houseAsset = extractAssetManifest(houseResolved!.item);
    expect(houseAsset).not.toBeNull();
    const houseMetrics = computeProxyPreviewMetrics(houseAsset!);
    expect(houseMetrics.dimensionsM).toEqual([7, 7.6, 8]);
    expect(houseMetrics.vertexCount).toBeGreaterThan(20);
    expect(houseMetrics.triangleCount).toBeGreaterThan(15);

    const houseHtml = renderToStaticMarkup(
      <CatalogItemDetail
        item={houseResolved!.item}
        authorProfile={houseResolved!.authorProfile}
        snapshot={houseResolved!.snapshot}
        disableWebGLCanvas
      />,
    );

    expect(houseHtml).toContain("Maison à colombages A");
    expect(houseHtml).toContain("catalog-detail-proxy-preview");
    expect(houseHtml).toContain("proxy-elevation-svg");
    expect(houseHtml).toContain("catalog-detail-material-slots");
    expect(houseHtml).toContain("material-slot-walls");
    expect(houseHtml).toContain("material-slot-frame");
    expect(houseHtml).toContain("material-slot-roof");
    expect(houseHtml).toContain("Enduit à la chaux (plaster.lime.white)");
    expect(houseHtml).toContain("catalog-detail-sockets");
    expect(houseHtml).toContain("socket-item-door-front");
    expect(houseHtml).toContain("door.entry");
    expect(houseHtml).toContain("catalog-detail-author");
    expect(houseHtml).toContain("@mira-voxel");

    // 2. Lanterne sur poteau (socket light.point avec payload lumens/kelvins)
    const lampResolved = await resolveCatalogEntry(
      ds,
      "asset",
      "prop.lamp.post_a",
    );
    expect(lampResolved).not.toBeNull();
    const lampHtml = renderToStaticMarkup(
      <CatalogItemDetail
        item={lampResolved!.item}
        authorProfile={lampResolved!.authorProfile}
        snapshot={lampResolved!.snapshot}
        disableWebGLCanvas
      />,
    );
    expect(lampHtml).toContain("socket-item-light");
    expect(lampHtml).toContain("light.point");
    expect(lampHtml).toContain("900");
    expect(lampHtml).toContain("2200");
  });

  it("rend CatalogBrowser et résout les pages serveur /catalog et /catalog/[kind]/[slug]", async () => {
    const ds = getDataSource();
    const [items, coverage, snapshot, profiles] = await Promise.all([
      ds.listCatalogItems(),
      ds.getCatalogCoverage(),
      ds.getCatalogSnapshot(),
      ds.listProfiles(),
    ]);

    const browserHtml = renderToStaticMarkup(
      <CatalogBrowser
        items={items}
        coverage={coverage}
        snapshot={snapshot}
        profiles={profiles}
        initialFilter={{ kind: "asset", category: "building" }}
      />,
    );

    expect(browserHtml).toContain("catalog-browser");
    expect(browserHtml).toContain("catalog-item-card-bld.house.timber_a");
    expect(browserHtml).toContain("catalog-item-card-bld.house.timber_b");
    expect(browserHtml).toContain("catalog-item-card-bld.barn.plank_a");
    expect(browserHtml).not.toContain("catalog-item-card-veg.tree.oak_a");

    // Page serveur /catalog
    const catalogPageEl = await CatalogPage({
      searchParams: Promise.resolve({ kind: "asset", status: "candidate" }),
    });
    expect(catalogPageEl).toBeTruthy();

    // Page serveur /catalog/[kind]/[slug] et métadonnées
    const meta = await generateMetadata({
      params: Promise.resolve({ kind: "asset", slug: "veg.tree.oak_a" }),
    });
    expect(meta.title).toContain("Chêne pédonculé");

    const detailPageEl = await CatalogItemPage({
      params: Promise.resolve({ kind: "asset", slug: "veg.tree.oak_a" }),
    });
    expect(detailPageEl).toBeTruthy();
  });
});
