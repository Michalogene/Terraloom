"use client";

import { Canvas } from "@react-three/fiber";
import { useState, type ReactNode } from "react";
import type { WorldSolution } from "@terraloom/contracts";
import {
  CAMERA_MODES,
  CameraRig,
  type CameraMode,
} from "./CameraRig";
import { InstancedAssets } from "./InstancedAssets";
import {
  computePhysicalExposure,
  Lighting,
  resolveToneMapping,
} from "./Lighting";
import { Roads } from "./Roads";
import { Terrain } from "./Terrain";
import { Water } from "./Water";

export interface WorldCanvasProps {
  world: WorldSolution;
  wireframe?: boolean;
  cameraMode?: CameraMode;
  onCameraModeChange?: (mode: CameraMode) => void;
  className?: string;
  children?: ReactNode;
}

const CAMERA_MODE_LABELS: Record<CameraMode, string> = {
  orbit: "Orbite",
  fly: "Survol",
  walk: "Marche",
};

/**
 * Canevas 3D principal du viewer Terraloom.
 *
 * Repère monde canonique : main droite, +Y vers le haut, 1 unité = 1 mètre, Nord = -Z.
 * Aucune conversion d'axes n'est appliquée entre les contrats et Three.js.
 */
export function WorldCanvas({
  world,
  wireframe = false,
  cameraMode,
  onCameraModeChange,
  className = "relative h-[600px] w-full overflow-hidden rounded-2xl border border-slate-800 bg-slate-950",
  children,
}: WorldCanvasProps) {
  const [internalMode, setInternalMode] = useState<CameraMode>("orbit");
  const activeCameraMode = cameraMode ?? internalMode;

  const handleModeSelect = (nextMode: CameraMode) => {
    if (cameraMode === undefined) {
      setInternalMode(nextMode);
    }
    onCameraModeChange?.(nextMode);
  };

  const { terrain, water, roads, palette, lighting, bounds } = world;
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
      data-world-id={world.id}
      data-terrain-resolution={terrain.resolution}
      data-camera-mode={activeCameraMode}
    >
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
          wireframe={wireframe}
        />
        <Water
          water={water}
          sizeM={bounds.sizeM}
          wireframe={wireframe}
        />
        <Roads
          roads={roads}
          terrain={terrain}
          materials={palette.materials}
          wireframe={wireframe}
        />
        <InstancedAssets
          batches={world.instances}
          assets={palette.assets}
          materials={palette.materials}
          baseUrl={palette.baseUrl}
          wireframe={wireframe}
        />
        {children}
        <CameraRig world={world} mode={activeCameraMode} />
      </Canvas>
    </div>
  );
}
