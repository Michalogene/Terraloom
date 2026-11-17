"use client";

import { Canvas } from "@react-three/fiber";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { countInstances, type WorldSolution } from "@terraloom/contracts";
import {
  CAMERA_MODES,
  CameraRig,
  type CameraMode,
} from "./CameraRig";
import {
  DebugOverlay,
  FootprintsGizmo,
} from "./DebugOverlay";
import { InstancedAssets } from "./InstancedAssets";
import {
  computePhysicalExposure,
  Lighting,
  resolveToneMapping,
} from "./Lighting";
import { Minimap } from "./Minimap";
import { Roads } from "./Roads";
import { Terrain } from "./Terrain";
import { Water } from "./Water";
import {
  buildChunkIndex,
  estimateTerrainTriangles,
  type ViewerPerformanceStats,
} from "./chunk-culling";
import type {
  TerrainFootprintsOverlayContext,
  ViewerDisplayLayer,
} from "./splat-material";
import { createStressWorldSolution } from "./stress";

export interface WorldCanvasProps {
  world: WorldSolution;
  wireframe?: boolean;
  cameraMode?: CameraMode;
  onCameraModeChange?: (mode: CameraMode) => void;
  displayLayer?: ViewerDisplayLayer;
  onDisplayLayerChange?: (layer: ViewerDisplayLayer) => void;
  chunkCullingEnabled?: boolean;
  onChunkCullingChange?: (enabled: boolean) => void;
  stressModeEnabled?: boolean;
  onStressModeChange?: (enabled: boolean) => void;
  showMinimap?: boolean;
  showDebugOverlay?: boolean;
  className?: string;
  children?: ReactNode;
}

const CAMERA_MODE_LABELS: Record<CameraMode, string> = {
  orbit: "Orbite",
  fly: "Survol",
  walk: "Marche",
};

/**
 * Calcule l'état initial des statistiques de performance d'un `WorldSolution`
 * avant la première frame WebGL.
 */
export function computeInitialPerformanceStats(
  world: WorldSolution,
): ViewerPerformanceStats {
  const chunkIndex = buildChunkIndex(world.instances, world.bounds);
  const totalChunks = chunkIndex.size;
  const totalBatches = world.instances.length;
  const totalInstances = countInstances(world);
  const totalTriangles = Math.max(
    world.report.estimatedTriangles,
    estimateTerrainTriangles(world.terrain),
  );

  return {
    fps: 60,
    frameTimeMs: 16.7,
    totalChunks,
    visibleChunks: totalChunks,
    culledChunks: 0,
    totalBatches,
    visibleBatches: totalBatches,
    totalInstances,
    visibleInstances: totalInstances,
    totalTriangles,
    visibleTriangles: totalTriangles,
  };
}

/**
 * Canevas 3D principal du viewer Terraloom.
 *
 * Repère monde canonique : main droite, +Y vers le haut, 1 unité = 1 mètre, Nord = -Z.
 * Aucune conversion d'axes n'est appliquée entre les contrats et Three.js.
 */
export function WorldCanvas({
  world,
  wireframe: controlledWireframe,
  cameraMode,
  onCameraModeChange,
  displayLayer: controlledDisplayLayer,
  onDisplayLayerChange,
  chunkCullingEnabled: controlledCulling,
  onChunkCullingChange,
  stressModeEnabled: controlledStress,
  onStressModeChange,
  showMinimap = true,
  showDebugOverlay = true,
  className = "relative h-[600px] w-full overflow-hidden rounded-2xl border border-slate-800 bg-slate-950",
  children,
}: WorldCanvasProps) {
  const [internalMode, setInternalMode] = useState<CameraMode>("orbit");
  const [internalWireframe, setInternalWireframe] = useState<boolean>(false);
  const [internalDisplayLayer, setInternalDisplayLayer] =
    useState<ViewerDisplayLayer>("default");
  const [internalCulling, setInternalCulling] = useState<boolean>(true);
  const [internalStress, setInternalStress] = useState<boolean>(false);

  const activeCameraMode = cameraMode ?? internalMode;
  const activeWireframe = controlledWireframe ?? internalWireframe;
  const activeDisplayLayer = controlledDisplayLayer ?? internalDisplayLayer;
  const activeCulling = controlledCulling ?? internalCulling;
  const activeStress = controlledStress ?? internalStress;

  const activeWorld = useMemo(
    () => (activeStress ? createStressWorldSolution(world) : world),
    [world, activeStress],
  );

  const initialStats = useMemo(
    () => computeInitialPerformanceStats(activeWorld),
    [activeWorld],
  );
  const [liveStats, setLiveStats] = useState<ViewerPerformanceStats | null>(
    null,
  );
  const [liveCameraPosition, setLiveCameraPosition] = useState<
    [number, number, number] | null
  >(null);

  const effectiveStats =
    liveStats && liveStats.totalInstances === initialStats.totalInstances
      ? liveStats
      : initialStats;

  const handlePerformanceStats = useCallback(
    (
      nextStats: ViewerPerformanceStats,
      cameraPos: [number, number, number],
    ) => {
      setLiveStats(nextStats);
      setLiveCameraPosition(cameraPos);
    },
    [],
  );

  const handleModeSelect = (nextMode: CameraMode) => {
    if (cameraMode === undefined) {
      setInternalMode(nextMode);
    }
    onCameraModeChange?.(nextMode);
  };

  const handleDisplayLayerSelect = (nextLayer: ViewerDisplayLayer) => {
    if (controlledDisplayLayer === undefined) {
      setInternalDisplayLayer(nextLayer);
    }
    onDisplayLayerChange?.(nextLayer);
  };

  const handleCullingToggle = (nextEnabled: boolean) => {
    if (controlledCulling === undefined) {
      setInternalCulling(nextEnabled);
    }
    onChunkCullingChange?.(nextEnabled);
  };

  const handleStressToggle = (nextStress: boolean) => {
    if (controlledStress === undefined) {
      setInternalStress(nextStress);
    }
    setLiveStats(null);
    onStressModeChange?.(nextStress);
  };

  const handleWireframeToggle = (nextWireframe: boolean) => {
    if (controlledWireframe === undefined) {
      setInternalWireframe(nextWireframe);
    }
  };

  const { terrain, water, roads, settlements, palette, lighting, bounds } =
    activeWorld;

  const footprintsContext = useMemo<TerrainFootprintsOverlayContext>(
    () => ({
      settlements,
      roads,
      water,
      instances: activeWorld.instances,
      assets: palette.assets,
    }),
    [settlements, roads, water, activeWorld.instances, palette.assets],
  );

  const baseTriangles = useMemo(
    () => estimateTerrainTriangles(terrain),
    [terrain],
  );

  const initialCameraY = Math.max(
    terrain.maxHeightM + 120,
    bounds.sizeM * 0.22,
  );
  const initialCameraZ = bounds.sizeM * 0.35;

  const toneMapping = resolveToneMapping(lighting.postprocess.tonemapper);
  const toneMappingExposure = computePhysicalExposure(lighting.exposure.ev100);

  return (
    <div
      className={className}
      data-testid="world-canvas"
      data-world-id={activeWorld.id}
      data-terrain-resolution={terrain.resolution}
      data-camera-mode={activeCameraMode}
      data-display-layer={activeDisplayLayer}
      data-stress-mode={activeStress ? "on" : "off"}
    >
      {/* Sélecteur de caméra (haut droite) */}
      <div
        className="pointer-events-auto absolute top-3 right-3 z-10 flex items-center gap-1 rounded-xl border border-slate-800/80 bg-slate-950/85 p-1 backdrop-blur"
        role="group"
        aria-label="Mode de caméra"
      >
        {CAMERA_MODES.map((mode) => {
          const isActive = mode === activeCameraMode;
          return (
            <button
              key={mode}
              type="button"
              onClick={() => handleModeSelect(mode)}
              aria-pressed={isActive}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                isActive
                  ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                  : "text-slate-300 hover:bg-slate-800/80 hover:text-white border border-transparent"
              }`}
            >
              {CAMERA_MODE_LABELS[mode]}
            </button>
          );
        })}
      </div>

      {/* Panneau de statistiques et calques (haut gauche) */}
      {showDebugOverlay ? (
        <div className="pointer-events-none absolute top-3 left-3 z-10">
          <DebugOverlay
            stats={effectiveStats}
            displayLayer={activeDisplayLayer}
            onDisplayLayerChange={handleDisplayLayerSelect}
            chunkCullingEnabled={activeCulling}
            onChunkCullingChange={handleCullingToggle}
            stressModeEnabled={activeStress}
            onStressModeChange={handleStressToggle}
            wireframe={activeWireframe}
            onWireframeChange={
              controlledWireframe === undefined
                ? handleWireframeToggle
                : undefined
            }
            biomeIds={terrain.biomeIds}
          />
        </div>
      ) : null}

      {/* Minimap (bas droite) */}
      {showMinimap ? (
        <div className="pointer-events-none absolute right-3 bottom-3 z-10">
          <Minimap
            world={activeWorld}
            cameraPosition={
              liveCameraPosition ?? [0, initialCameraY, initialCameraZ]
            }
          />
        </div>
      ) : null}

      <Canvas
        shadows
        dpr={[1, 2]}
        gl={{
          toneMapping,
          toneMappingExposure,
        }}
        camera={{
          position: [0, initialCameraY, initialCameraZ],
          fov: 50,
          near: 0.5,
          far: bounds.sizeM * 4,
        }}
      >
        <Lighting lighting={lighting} worldSizeM={bounds.sizeM} />
        <Terrain
          terrain={terrain}
          materials={palette.materials}
          wireframe={activeWireframe}
          displayLayer={activeDisplayLayer}
          footprintsContext={footprintsContext}
        />
        <Water
          water={water}
          sizeM={bounds.sizeM}
          wireframe={activeWireframe}
        />
        <Roads
          roads={roads}
          terrain={terrain}
          materials={palette.materials}
          wireframe={activeWireframe}
        />
        <InstancedAssets
          batches={activeWorld.instances}
          assets={palette.assets}
          materials={palette.materials}
          baseUrl={palette.baseUrl}
          bounds={bounds}
          chunkCullingEnabled={activeCulling}
          baseTriangles={baseTriangles}
          onPerformanceStats={handlePerformanceStats}
          wireframe={activeWireframe}
        />
        <FootprintsGizmo
          world={activeWorld}
          visible={activeDisplayLayer === "footprints"}
        />
        {children}
        <CameraRig world={activeWorld} mode={activeCameraMode} />
      </Canvas>
    </div>
  );
}
