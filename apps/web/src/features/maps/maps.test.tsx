import fs from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SOLVER_STAGES } from "@terraloom/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import MapsPage from "@/app/maps/page";
import SharedMapPage, {
  generateMetadata as generateSharedMapMetadata,
} from "@/app/maps/[id]/page";
import {
  createMockDataSource,
  createSupabaseDataSource,
} from "@/lib/data";
import type { SolverWorkerIncomingMessage } from "@/features/studio/solver.worker";
import type { SolverTransportFactory } from "@/features/studio/use-solver";
import { loadCatalog } from "@/lib/catalog/loader";
import {
  MapsGalleryView,
  SaveMapPanel,
  SharedMapDetailView,
  buildMapShareUrl,
  computeBlueprintByteSize,
  computeMapReproducibilityKey,
  enrichMapRows,
  extractMapGalleryFacets,
  filterAndSortMaps,
  formatByteSize,
  loadMapsWorkspaceData,
  reconstructWorldFromMap,
} from "./index";

/** Résolution réduite : le vrai solveur, en un temps compatible avec des tests unitaires. */
const TEST_RESOLUTION = 129;

describe("Galerie de maps (G13) — Enregistrement du blueprint seul, publication, lien de partage déterministe et RPC toggle_map_like", () => {
  it("enregistre une map (le blueprint seul, zéro coordonnée), gère sa visibilité publique/privée et génère son lien de partage", async () => {
    const ds = createMockDataSource();
    const data = await loadMapsWorkspaceData(ds);

    const byteSize = computeBlueprintByteSize(data.demoBlueprint);
    expect(byteSize).toBeGreaterThan(200);
    expect(byteSize).toBeLessThan(16384); // Quelques Ko seulement (< 256 Ko)
    expect(formatByteSize(byteSize)).toContain("Ko");

    // Enregistrement d'une map publique
    const publicMap = await ds.saveMap({
      title: "Citadelle des Brumes",
      description: "Forteresse perchée au-dessus d'une vallée boisée.",
      blueprint: data.demoBlueprint,
      seed: 908070,
      catalogVersion: data.catalog.version,
      isPublic: true,
    });
    expect(publicMap.is_public).toBe(true);
    expect(publicMap.seed).toBe(908070);
    expect(publicMap.likes).toBe(0);

    // Enregistrement d'une map privée
    const privateMap = await ds.saveMap({
      title: "Brouillon Secret",
      description: "Variante personnelle non listée publiquement.",
      blueprint: data.demoBlueprint,
      seed: 112233,
      catalogVersion: data.catalog.version,
      isPublic: false,
    });
    expect(privateMap.is_public).toBe(false);

    // Vérifie que seul le MapBlueprint déclaratif est stocké (aucune géométrie terrain/instances)
    expect(publicMap.blueprint).not.toHaveProperty("heights");
    expect(publicMap.blueprint).not.toHaveProperty("instances");
    expect(publicMap.blueprint).toHaveProperty("terrain");
    expect(publicMap.blueprint).toHaveProperty("settlements");

    const shareUrl = buildMapShareUrl(publicMap.id, {
      origin: "https://terraloom.app",
      seed: publicMap.seed,
    });
    expect(shareUrl).toBe(
      `https://terraloom.app/maps/${publicMap.id}?seed=908070`,
    );

    // Filtrage et facettes de la galerie
    const allMaps = await ds.listMaps();
    const enriched = enrichMapRows(allMaps, data.profiles);
    const facets = extractMapGalleryFacets(enriched);

    expect(facets.totalCount).toBe(3);
    expect(facets.publicCount).toBe(2);
    expect(facets.privateCount).toBe(1);

    const onlyPublic = filterAndSortMaps(enriched, { visibility: "public" });
    expect(onlyPublic).toHaveLength(2);
    expect(onlyPublic.every((e) => e.row.is_public)).toBe(true);

    const onlyPrivate = filterAndSortMaps(enriched, { visibility: "private" });
    expect(onlyPrivate).toHaveLength(1);
    expect(onlyPrivate[0]?.row.title).toBe("Brouillon Secret");

    const bySearch = filterAndSortMaps(enriched, { search: "Citadelle" });
    expect(bySearch).toHaveLength(1);
    expect(bySearch[0]?.row.id).toBe(publicMap.id);
  });

  it("recalcule le monde 3D exactement à l'identique (bit-à-bit) à partir du lien de partage", async () => {
    const ds = createMockDataSource();
    const data = await loadMapsWorkspaceData(ds);
    const sharedRow = data.maps[0]!;

    // Deux visiteurs ouvrent le même lien de partage et recalculent le monde séparément
    const progress: string[] = [];
    const runA = await reconstructWorldFromMap(sharedRow, {
      terrainResolution: TEST_RESOLUTION,
      onProgress: (p) => progress.push(p.stage),
    });
    const runB = await reconstructWorldFromMap(sharedRow, {
      terrainResolution: TEST_RESOLUTION,
    });
    expect([...new Set(progress)]).toEqual([...SOLVER_STAGES]);
    expect(runA.world.solver.name).toBe("terraloom-world-solver");
    // La map simulée cite un catalogue qui n'est pas publié : on le dit au lieu de le cacher.
    expect(runA.exactCatalog).toBe(false);
    expect(runA.catalogNotice).toContain(sharedRow.catalog_version);

    expect(runA.reproducibilityKey).toBe(runB.reproducibilityKey);
    expect(runA.reproducibilityKey).toBe(
      computeMapReproducibilityKey(
        runA.blueprint,
        sharedRow.seed,
        runA.catalog.version,
        runA.world.solver.version,
      ),
    );

    // Hauteurs du terrain identiques à l'octet sur les 16 641 sommets
    expect(runA.world.terrain.heights.length).toBe(TEST_RESOLUTION ** 2);
    expect(Array.from(runA.world.terrain.heights)).toEqual(
      Array.from(runB.world.terrain.heights),
    );

    // Lots d'instances et matrices TRS identiques à l'octet
    expect(runA.world.instances).toHaveLength(runB.world.instances.length);
    for (let i = 0; i < runA.world.instances.length; i++) {
      const batchA = runA.world.instances[i]!;
      const batchB = runB.world.instances[i]!;
      expect(batchA.assetId).toBe(batchB.assetId);
      expect(batchA.count).toBe(batchB.count);
      expect(Array.from(batchA.transforms)).toEqual(
        Array.from(batchB.transforms),
      );
      expect(batchA.tints ? Array.from(batchA.tints) : null).toEqual(
        batchB.tints ? Array.from(batchB.tints) : null,
      );
    }

    // Invariants tous prouvés
    expect(runA.world.report.invariants.every((inv) => inv.passed)).toBe(true);

    // Le lien peut imposer une autre graine
    const other = await reconstructWorldFromMap(sharedRow, {
      terrainResolution: TEST_RESOLUTION,
      seedOverride: 99,
    });
    expect(other.world.seed).toBe(99);
    expect(other.reproducibilityKey).not.toBe(runA.reproducibilityKey);
  }, 60_000);

  it("passe par le Web Worker (jamais par le fil principal), s'annule et rend une erreur lisible", async () => {
    const row = (await createMockDataSource().listMaps())[0]!;
    const { catalog } = await loadCatalog();
    const sent: SolverWorkerIncomingMessage[] = [];
    let disposed = 0;
    const silentWorker: SolverTransportFactory = () => ({
      send: (msg) => void sent.push(msg),
      dispose: () => void (disposed += 1),
    });

    const controller = new AbortController();
    const pending = reconstructWorldFromMap(row, {
      catalog,
      signal: controller.signal,
      transportFactory: silentWorker,
    });
    const aborted = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await Promise.resolve();
    controller.abort();
    await aborted;
    expect(sent.map((m) => m.type)).toEqual(["solve", "cancel"]);
    expect(disposed).toBe(1);

    const brokenWorker: SolverTransportFactory = (_onMessage, onFatalError) => ({
      send: () => onFatalError("Worker indisponible"),
      dispose: () => undefined,
    });
    await expect(
      reconstructWorldFromMap(row, { catalog, transportFactory: brokenWorker }),
    ).rejects.toThrow("Worker indisponible");
  });

  it("met à jour le compteur « j'aime » en local (MockDataSource) et par la RPC toggle_map_like (SupabaseDataSource)", async () => {
    const mockDs = createMockDataSource();
    const maps = await mockDs.listMaps({ onlyPublic: true });
    const targetMap = maps[0]!;
    const initialLikes = targetMap.likes;

    // 1. MockDataSource : bascule +1 puis -1
    const afterLike = await mockDs.toggleMapLike(targetMap.id);
    expect(afterLike).toBe(initialLikes + 1);
    const afterUnlike = await mockDs.toggleMapLike(targetMap.id);
    expect(afterUnlike).toBe(initialLikes);

    // 2. SupabaseDataSource : appelle la RPC public.toggle_map_like(p_map_id)
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const fakeSupabase = {
      from() {
        throw new Error("Non utilisé pour toggleMapLike");
      },
      async rpc(fn: string, args: Record<string, unknown>) {
        rpcCalls.push({ fn, args });
        return { data: initialLikes + 1, error: null };
      },
    } as unknown as SupabaseClient;

    const sbDs = createSupabaseDataSource(fakeSupabase);
    const rpcLikes = await sbDs.toggleMapLike(targetMap.id);
    expect(rpcLikes).toBe(initialLikes + 1);
    expect(rpcCalls).toEqual([
      { fn: "toggle_map_like", args: { p_map_id: targetMap.id } },
    ]);
  });

  it("rend SaveMapPanel, MapsGalleryView, SharedMapDetailView et résout les pages /maps et /maps/[id]", async () => {
    const ds = createMockDataSource();
    const data = await loadMapsWorkspaceData(ds);
    const firstEntry = data.entries[0]!;

    const savePanelHtml = renderToStaticMarkup(
      <SaveMapPanel
        initialBlueprint={data.demoBlueprint}
        catalog={data.catalog}
        dataSource={ds}
      />,
    );
    expect(savePanelHtml).toContain("save-map-panel");
    expect(savePanelHtml).toContain("save-map-byte-size");
    expect(savePanelHtml).toContain("save-map-submit-btn");

    const galleryHtml = renderToStaticMarkup(
      <MapsGalleryView
        initialMaps={data.maps}
        profiles={data.profiles}
        catalog={data.catalog}
        initialBlueprint={data.demoBlueprint}
        dataSource={ds}
      />,
    );
    expect(galleryHtml).toContain("maps-gallery-view");
    expect(galleryHtml).toContain(`map-card-${firstEntry.row.id}`);
    expect(galleryHtml).toContain(`map-like-button-${firstEntry.row.id}`);
    expect(galleryHtml).toContain("Val de Brume");

    const reconstructed = await reconstructWorldFromMap(firstEntry.row, {
      terrainResolution: TEST_RESOLUTION,
    });
    const detailHtml = renderToStaticMarkup(
      <SharedMapDetailView
        mapRow={reconstructed.row}
        owner={firstEntry.owner}
        initialBlueprint={reconstructed.blueprint}
        initialWorld={reconstructed.world}
        blueprintBytes={reconstructed.blueprintBytes}
        disableWebGLCanvas
      />,
    );
    expect(detailHtml).toContain("shared-map-detail-view");
    expect(detailHtml).toContain("shared-map-viewer-placeholder");
    expect(detailHtml).toContain("shared-map-determinism-card");
    expect(detailHtml).toContain("shared-map-like-btn");
    expect(detailHtml).toContain("Val de Brume");

    // Pages serveur Next.js App Router (/maps et /maps/[id])
    const mapsPageEl = await MapsPage({
      searchParams: Promise.resolve({ visibility: "public", sort: "popular" }),
    });
    expect(mapsPageEl).toBeTruthy();

    const metadata = await generateSharedMapMetadata({
      params: Promise.resolve({ id: firstEntry.row.id }),
    });
    expect(String(metadata.title)).toContain("Val de Brume");

    const sharedMapPageEl = await SharedMapPage({
      params: Promise.resolve({ id: firstEntry.row.id }),
      searchParams: Promise.resolve({ seed: String(firstEntry.row.seed) }),
    });
    expect(sharedMapPageEl).toBeTruthy();

    // Aucun calcul côté serveur : la page ne transporte que le blueprint, jamais un monde.
    const pageHtml = renderToStaticMarkup(sharedMapPageEl);
    expect(pageHtml).toContain("shared-map-pending");
    expect(pageHtml.length).toBeLessThan(60_000);
    expect(galleryHtml.length).toBeLessThan(100_000);
  }, 60_000);

  it("aucune page ni source de données ne lance le solveur côté serveur", () => {
    const src = path.resolve(import.meta.dirname, "../..");
    const files = ["app/maps/[id]/page.tsx", "app/maps/page.tsx", "app/studio/page.tsx", "app/page.tsx", "lib/data/supabase-source.ts", "lib/data/mock-source.ts"];
    for (const file of files) {
      const code = fs.readFileSync(path.join(src, file), "utf8");
      expect(code, file).not.toMatch(/solver\.solve\(|reconstructWorldFromMap|startSolverWorkerJob/);
    }
  });
});
