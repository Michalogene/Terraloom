import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  INSTANCE_STRIDE,
  WorldSolutionSchema,
  countInstances,
  sampleTerrainHeight,
  worldToChunk,
} from "@terraloom/contracts";
import { createMockDataSource } from "@/lib/data";
import {
  DebugOverlay,
  buildFootprintsWireframeGeometry,
} from "./DebugOverlay";
import {
  buildInstancedAssetsGroup,
  disposeInstancedAssetsGroup,
} from "./InstancedAssets";
import {
  Minimap,
  polygonToMinimapPoints,
  polyline3DToMinimapPath,
  worldToMinimapCoords,
} from "./Minimap";
import { computeInitialPerformanceStats } from "./WorldCanvas";
import {
  FpsTracker,
  applyChunkCullingToBundle,
  buildChunkIndex,
  computeChunkWorldBounds,
  estimateTerrainTriangles,
  getChunkKey,
} from "./chunk-culling";
import {
  VIEWER_DISPLAY_LAYERS,
  buildDisplayLayerRgbaBuffer,
  computeSlopeDisplayColor,
  createTerrainSplatMaterial,
  disposeTerrainSplatMaterial,
  getBiomeDisplayColor,
  type ViewerDisplayLayer,
} from "./splat-material";
import {
  STRESS_TARGET_INSTANCES,
  createStressWorldSolution,
} from "./stress";

describe("viewer 3D — G7 Performance et outils du viewer", () => {
  it("indexe les lots par chunk et élimine les chunks hors du frustum de la caméra ou au-delà de maxDistanceM", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const bundle = buildInstancedAssetsGroup(
      world.instances,
      world.palette.assets,
    );
    const chunkIndex = buildChunkIndex(world.instances, world.bounds);
    const baseTriangles = estimateTerrainTriangles(world.terrain);

    expect(chunkIndex.size).toBeGreaterThan(1);

    // 1. Caméra en hauteur surplombant toute la carte -> tous les chunks sont visibles
    const overviewCam = new THREE.PerspectiveCamera(60, 1, 0.5, 5000);
    overviewCam.position.set(0, 1500, 0);
    overviewCam.lookAt(0, 0, 0);

    const allVisibleStats = applyChunkCullingToBundle(
      bundle,
      world.instances,
      chunkIndex,
      overviewCam,
      { enabled: true, baseTriangles },
    );

    expect(allVisibleStats.totalChunks).toBe(chunkIndex.size);
    expect(allVisibleStats.visibleChunks).toBe(chunkIndex.size);
    expect(allVisibleStats.culledChunks).toBe(0);
    expect(allVisibleStats.visibleBatches).toBe(world.instances.length);
    expect(allVisibleStats.visibleInstances).toBe(500);
    expect(allVisibleStats.totalInstances).toBe(500);
    expect(allVisibleStats.visibleTriangles).toBe(allVisibleStats.totalTriangles);
    expect(allVisibleStats.totalTriangles).toBeGreaterThan(baseTriangles);
    expect(bundle.meshes.every((m) => m.visible)).toBe(true);

    // 2. Caméra au bord Nord regardant hors de la carte (-Z lointain) -> les chunks Sud sont éliminés
    const edgeCam = new THREE.PerspectiveCamera(45, 1, 0.5, 400);
    edgeCam.position.set(0, 25, -world.bounds.sizeM / 2 + 10);
    edgeCam.lookAt(0, 25, -world.bounds.sizeM);

    const culledStats = applyChunkCullingToBundle(
      bundle,
      world.instances,
      chunkIndex,
      edgeCam,
      { enabled: true, maxDistanceM: 200, baseTriangles },
    );

    expect(culledStats.visibleChunks).toBeLessThan(culledStats.totalChunks);
    expect(culledStats.culledChunks).toBeGreaterThan(0);
    expect(culledStats.visibleInstances).toBeLessThan(500);
    expect(culledStats.visibleTriangles).toBeLessThan(
      culledStats.totalTriangles,
    );
    expect(bundle.meshes.some((m) => !m.visible)).toBe(true);

    // 3. Désactivation du culling -> réaffiche 100 % des chunks et des lots
    const disabledStats = applyChunkCullingToBundle(
      bundle,
      world.instances,
      chunkIndex,
      edgeCam,
      { enabled: false, baseTriangles },
    );
    expect(disabledStats.visibleChunks).toBe(disabledStats.totalChunks);
    expect(disabledStats.visibleInstances).toBe(500);
    expect(bundle.meshes.every((m) => m.visible)).toBe(true);

    // Vérifie FpsTracker
    const tracker = new FpsTracker(10);
    for (let i = 0; i < 10; i++) {
      tracker.recordFrame(1 / 60);
    }
    const fpsSample = tracker.recordFrame(1 / 60);
    expect(fpsSample.fps).toBe(60);
    expect(fpsSample.frameTimeMs).toBeCloseTo(16.7, 1);

    // Vérifie computeChunkWorldBounds et getChunkKey
    const box00 = computeChunkWorldBounds([0, 0], world.bounds, {
      paddingXZ: 0,
      paddingY: 0,
    });
    expect(getChunkKey([0, 0])).toBe("0_0");
    expect(box00.min.x).toBe(-world.bounds.sizeM / 2);
    expect(box00.max.x).toBe(
      -world.bounds.sizeM / 2 + world.bounds.chunkSizeM,
    );

    disposeInstancedAssetsGroup(bundle);
  });

  it("fabrique un monde synthétique de 50 000 instances valide, posé sur le sol, et supporte le culling par chunk", async () => {
    const { world: demoWorld } = await createMockDataSource().getDemoWorld();
    const stressWorld = createStressWorldSolution(demoWorld);

    expect(STRESS_TARGET_INSTANCES).toBe(50_000);
    expect(countInstances(stressWorld)).toBe(50_000);
    expect(stressWorld.report.totalInstances).toBe(50_000);
    expect(stressWorld.report.totalBatches).toBe(stressWorld.instances.length);

    // Valide contre le schéma officiel WorldSolutionSchema
    expect(() => WorldSolutionSchema.parse(stressWorld)).not.toThrow();

    // Vérifie que tous les chunks de la grille (sizeM / chunkSizeM)² sont peuplés
    const chunksPerSide = Math.ceil(
      stressWorld.bounds.sizeM / stressWorld.bounds.chunkSizeM,
    );
    const expectedTotalChunks = chunksPerSide * chunksPerSide;
    const chunkIndex = buildChunkIndex(
      stressWorld.instances,
      stressWorld.bounds,
    );
    expect(chunkIndex.size).toBe(expectedTotalChunks);

    // Vérifie sur un échantillon de lots que chaque instance est posée sur le sol dans son chunk
    for (const batch of stressWorld.instances) {
      const asset = stressWorld.palette.assets[batch.assetId]!;
      const sinkDepthM = asset.placement.sinkDepthM;

      for (const idx of [0, Math.floor(batch.count / 2), batch.count - 1]) {
        const offset = idx * INSTANCE_STRIDE;
        const x = batch.transforms[offset]!;
        const y = batch.transforms[offset + 1]!;
        const z = batch.transforms[offset + 2]!;
        const sy = batch.transforms[offset + 8]!;
        const expectedY =
          sampleTerrainHeight(stressWorld.terrain, x, z) - sinkDepthM * sy;

        expect(Math.abs(y - expectedY)).toBeLessThan(1e-2);

        const [cx, cz] = worldToChunk(
          x,
          z,
          stressWorld.bounds.sizeM,
          stressWorld.bounds.chunkSizeM,
        );
        expect([cx, cz]).toEqual(batch.chunk);
      }
    }

    // Construit le groupe d'InstancedMesh pour les 50 000 instances et applique le culling
    const bundle = buildInstancedAssetsGroup(
      stressWorld.instances,
      stressWorld.palette.assets,
    );
    expect(bundle.totalInstanceCount).toBe(50_000);
    expect(bundle.drawCallCount).toBe(stressWorld.instances.length);

    const localCamera = new THREE.PerspectiveCamera(50, 16 / 9, 0.5, 450);
    localCamera.position.set(0, 35, 0);
    localCamera.lookAt(0, 20, -200);

    const stats = applyChunkCullingToBundle(
      bundle,
      stressWorld.instances,
      chunkIndex,
      localCamera,
      { enabled: true, maxDistanceM: 320 },
    );

    expect(stats.totalInstances).toBe(50_000);
    expect(stats.visibleInstances).toBeGreaterThan(0);
    expect(stats.visibleInstances).toBeLessThan(50_000);
    expect(stats.visibleChunks).toBeGreaterThan(0);
    expect(stats.visibleChunks).toBeLessThan(expectedTotalChunks);

    // Vérifie le déterminisme à graine identique
    const { world: baseWorld } = await createMockDataSource().getDemoWorld();
    const copyA = createStressWorldSolution(baseWorld, {
      targetInstances: 1000,
      seed: 42,
    });
    const copyB = createStressWorldSolution(baseWorld, {
      targetInstances: 1000,
      seed: 42,
    });
    expect(copyA.instances.length).toBe(copyB.instances.length);
    expect(Array.from(copyA.instances[0]!.transforms.slice(0, 20))).toEqual(
      Array.from(copyB.instances[0]!.transforms.slice(0, 20)),
    );

    disposeInstancedAssetsGroup(bundle);
  });

  it("génère les calques d'affichage (biomes, pente, emprises) et la géométrie filaire des emprises", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const { terrain, palette, settlements, roads, water, instances } = world;

    // 1. Vérifie la progression chromatique de la pente (plat -> modéré -> raide)
    const flatColor = computeSlopeDisplayColor(2);
    const moderateColor = computeSlopeDisplayColor(16);
    const steepColor = computeSlopeDisplayColor(38);
    expect(flatColor[1]).toBeGreaterThan(flatColor[0]); // Vert dominant à plat
    expect(moderateColor[0]).toBeGreaterThan(flatColor[0]); // Plus de rouge/ambre sur pente moyenne
    expect(steepColor[0]).toBeGreaterThan(steepColor[1]); // Rouge dominant sur forte pente

    // 2. Vérifie les couleurs de biomes
    const meadowColor = getBiomeDisplayColor("temperate_meadow", 0);
    const rockColor = getBiomeDisplayColor("rocky_highlands", 2);
    expect(meadowColor).not.toEqual(rockColor);

    // 3. Vérifie que chaque calque d'affichage produit un tampon RGBA distinct et valide
    const footprintsContext = {
      settlements,
      roads,
      water,
      instances,
      assets: palette.assets,
    };

    const buffersByLayer = new Map<ViewerDisplayLayer, Uint8Array>();
    for (const layer of VIEWER_DISPLAY_LAYERS) {
      const buf = buildDisplayLayerRgbaBuffer(
        terrain,
        palette.materials,
        layer,
        footprintsContext,
      );
      expect(buf.length).toBe(
        terrain.splatResolution * terrain.splatResolution * 4,
      );
      buffersByLayer.set(layer, buf);

      const mat = createTerrainSplatMaterial(terrain, palette.materials, {
        displayLayer: layer,
        footprintsContext,
      });
      expect(mat.userData.displayLayer).toBe(layer);
      disposeTerrainSplatMaterial(mat);
    }

    const defaultBuf = buffersByLayer.get("default")!;
    const biomesBuf = buffersByLayer.get("biomes")!;
    const slopeBuf = buffersByLayer.get("slope")!;
    const footprintsBuf = buffersByLayer.get("footprints")!;

    expect(Array.from(biomesBuf.slice(0, 64))).not.toEqual(
      Array.from(defaultBuf.slice(0, 64)),
    );
    expect(Array.from(slopeBuf.slice(0, 64))).not.toEqual(
      Array.from(defaultBuf.slice(0, 64)),
    );
    expect(Array.from(footprintsBuf.slice(0, 64))).not.toEqual(
      Array.from(defaultBuf.slice(0, 64)),
    );

    // 4. Vérifie la géométrie filaire 3D des emprises (settlements + instances)
    const fpGeo = buildFootprintsWireframeGeometry(world);
    const posAttr = fpGeo.getAttribute("position") as THREE.BufferAttribute;
    const colAttr = fpGeo.getAttribute("color") as THREE.BufferAttribute;
    expect(posAttr.count).toBeGreaterThan(settlements.length * 4);
    expect(colAttr.count).toBe(posAttr.count);
    fpGeo.dispose();
  });

  it("rend la Minimap (eau, routes, lieux) et le panneau DebugOverlay (FPS, instances, lots, triangles, calques)", async () => {
    const { world } = await createMockDataSource().getDemoWorld();

    // 1. Vérifie les projections 2D de la minimap (Nord = -Z -> y = 0, Est = +X -> x = sizePx)
    const sizeM = world.bounds.sizeM;
    const northEdge = worldToMinimapCoords(0, -sizeM / 2, sizeM, 200);
    const southEdge = worldToMinimapCoords(0, sizeM / 2, sizeM, 200);
    const westEdge = worldToMinimapCoords(-sizeM / 2, 0, sizeM, 200);
    const eastEdge = worldToMinimapCoords(sizeM / 2, 0, sizeM, 200);
    const center = worldToMinimapCoords(0, 0, sizeM, 200);

    expect(northEdge).toEqual({ x: 100, y: 0 });
    expect(southEdge).toEqual({ x: 100, y: 200 });
    expect(westEdge).toEqual({ x: 0, y: 100 });
    expect(eastEdge).toEqual({ x: 200, y: 100 });
    expect(center).toEqual({ x: 100, y: 100 });

    expect(
      polygonToMinimapPoints(
        [
          [-sizeM / 2, -sizeM / 2],
          [sizeM / 2, sizeM / 2],
        ],
        sizeM,
        100,
      ),
    ).toBe("0,0 100,100");
    expect(
      polyline3DToMinimapPath(
        [
          [0, 10, -sizeM / 2],
          [0, 12, sizeM / 2],
        ],
        sizeM,
        100,
      ),
    ).toBe("M 50 0 L 50 100");

    // 2. Rendu statique de la Minimap
    const minimapHtml = renderToStaticMarkup(
      createElement(Minimap, {
        world,
        cameraPosition: [0, 80, 120],
      }),
    );

    expect(minimapHtml).toContain('data-testid="viewer-minimap"');
    for (const lake of world.water.lakes) {
      expect(minimapHtml).toContain(`data-testid="minimap-lake-${lake.id}"`);
    }
    for (const seg of world.roads.segments) {
      expect(minimapHtml).toContain(`data-testid="minimap-road-${seg.id}"`);
    }
    for (const settlement of world.settlements) {
      expect(minimapHtml).toContain(
        `data-testid="minimap-settlement-${settlement.id}"`,
      );
      expect(minimapHtml).toContain(settlement.title);
    }
    for (const poi of world.pois) {
      expect(minimapHtml).toContain(`data-testid="minimap-poi-${poi.id}"`);
      expect(minimapHtml).toContain(poi.title);
    }

    // 3. Rendu statique du DebugOverlay avec les statistiques initiales
    const initialStats = computeInitialPerformanceStats(world);
    expect(initialStats.totalInstances).toBe(500);
    expect(initialStats.totalBatches).toBe(world.instances.length);

    let selectedLayer: ViewerDisplayLayer = "biomes";
    const overlayHtml = renderToStaticMarkup(
      createElement(DebugOverlay, {
        stats: initialStats,
        displayLayer: selectedLayer,
        onDisplayLayerChange: (next) => {
          selectedLayer = next;
        },
        chunkCullingEnabled: true,
        onChunkCullingChange: () => {},
        stressModeEnabled: false,
        onStressModeChange: () => {},
        biomeIds: world.terrain.biomeIds,
      }),
    );

    expect(overlayHtml).toContain('data-testid="viewer-debug-overlay"');
    expect(overlayHtml).toContain('data-testid="debug-stat-fps"');
    expect(overlayHtml).toContain("60 FPS");
    expect(overlayHtml).toContain('data-testid="debug-stat-instances"');
    expect(overlayHtml).toContain("500 / 500");
    expect(overlayHtml).toContain('data-testid="debug-stat-batches"');
    expect(overlayHtml).toContain(
      `${world.instances.length} / ${world.instances.length}`,
    );
    expect(overlayHtml).toContain('data-testid="debug-stat-triangles"');
    expect(overlayHtml).toContain('data-testid="debug-legend-biomes"');
    expect(overlayHtml).toContain('data-testid="debug-toggle-stress"');
  });
});
