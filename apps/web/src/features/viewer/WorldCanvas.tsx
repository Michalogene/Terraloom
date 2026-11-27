"use client";

import { Canvas } from "@react-three/fiber";
import { useCallback, useId, useMemo, useState, type ReactNode } from "react";
import { countInstances, type WorldSolution } from "@terraloom/contracts";
import { CanvasGuard } from "./CanvasErrorBoundary";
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
 * Classes par défaut du conteneur : hauteur fluide sur mobile, fixe à partir de `sm`.
 */
export const WORLD_CANVAS_DEFAULT_CLASS =
  "relative h-[60vh] min-h-[360px] w-full overflow-hidden rounded-2xl border border-slate-800 bg-slate-950 sm:h-[600px]";

/**
 * Alternative textuelle d'un monde 3D, pour les lecteurs d'écran et le repli
 * affiché quand WebGL est indisponible ou que la scène a échoué.
 */
export function describeWorldForAccessibility(world: WorldSolution): {
  label: string;
  summary: string;
} {
  const totalInstances = countInstances(world);
  const settlementTitles = world.settlements.map((s) => s.title).filter(Boolean);
  const parts = [
    `Terrain de ${world.bounds.sizeM} m de côté (grille ${world.terrain.resolution}²)`,
    `${totalInstances} objets en ${world.instances.length} lots`,
    `${world.roads.segments.length} tronçon${world.roads.segments.length > 1 ? "s" : ""} de route`,
    `${world.water.lakes.length} lac${world.water.lakes.length > 1 ? "s" : ""}`,
  ];
  if (settlementTitles.length > 0) {
    parts.push(`lieux : ${settlementTitles.join(", ")}`);
  }
  return {
    label: `Viewer 3D : ${world.title} (seed ${world.seed})`,
    summary: `${parts.join(" · ")}.`,
  };
}

/**
 * Canevas 3D principal du viewer Terraloom.
 *
 * Repère monde canonique : main droite, +Y vers le haut, 1 unité = 1 mètre, Nord = -Z.
 * Aucune conversion d'axes n'est appliquée entre les contrats et Three.js.
 *
 * Le `<Canvas>` est entouré d'une `CanvasGuard` : WebGL indisponible, exception
 * de rendu ou perte du contexte GPU affichent un repli au lieu de casser la page.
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
  className = WORLD_CANVAS_DEFAULT_CLASS,
  children,
}: WorldCanvasProps) {
  const descriptionId = useId();
  const toolsPanelId = useId();
  const [toolsOpen, setToolsOpen] = useState<boolean>(false);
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

  const accessibility = useMemo(
    () => describeWorldForAccessibility(activeWorld),
    [activeWorld],
  );

  return (
    <div
      className={className}
      role="region"
      aria-label={accessibility.label}
      aria-describedby={descriptionId}
      data-testid="world-canvas"
      data-world-id={activeWorld.id}
      data-terrain-resolution={terrain.resolution}
      data-camera-mode={activeCameraMode}
      data-display-layer={activeDisplayLayer}
      data-stress-mode={activeStress ? "on" : "off"}
    >
      <p id={descriptionId} className="sr-only">
        {accessibility.summary} Faites glisser pour orienter la caméra, pincez ou
        utilisez la molette pour zoomer. Le mode de caméra se choisit avec les
        boutons en haut à droite.
      </p>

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
              className={`min-h-8 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 ${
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

      {/* Bouton d'outils (mobile uniquement : le panneau masquerait la scène) */}
      {showDebugOverlay ? (
        <button
          type="button"
          onClick={() => setToolsOpen((open) => !open)}
          aria-expanded={toolsOpen}
          aria-controls={toolsPanelId}
          data-testid="world-canvas-tools-toggle"
          className="pointer-events-auto absolute top-3 left-3 z-10 min-h-8 rounded-xl border border-slate-800/80 bg-slate-950/85 px-3 py-1 text-xs font-medium text-slate-200 backdrop-blur focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 sm:hidden"
        >
          {toolsOpen ? "Masquer les outils" : "Outils"}
        </button>
      ) : null}

      {/* Panneau de statistiques et calques (haut gauche) */}
      {showDebugOverlay ? (
        <div
          id={toolsPanelId}
          className={`pointer-events-none absolute top-14 left-3 z-10 max-w-[calc(100%-1.5rem)] sm:top-3 sm:block ${
            toolsOpen ? "block" : "hidden"
          }`}
        >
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

      {/* Minimap (bas droite, masquée sur les très petits écrans) */}
      {showMinimap ? (
        <div className="pointer-events-none absolute right-3 bottom-3 z-10 hidden sm:block">
          <Minimap
            world={activeWorld}
            cameraPosition={
              liveCameraPosition ?? [0, initialCameraY, initialCameraZ]
            }
          />
        </div>
      ) : null}

      <CanvasGuard
        label={accessibility.label}
        summary={accessibility.summary}
        resetKeys={[activeWorld]}
      >
        {({ onCreated }) => (
          <Canvas
            shadows
            dpr={[1, 2]}
            onCreated={onCreated}
            aria-hidden="true"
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
              baseUrl={palette.baseUrl}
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
        )}
      </CanvasGuard>
    </div>
  );
}
