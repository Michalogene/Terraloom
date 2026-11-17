"use client";

import { OrbitControls } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import type { ReactNode } from "react";
import * as THREE from "three";
import type { WorldSolution } from "@terraloom/contracts";
import { InstancedAssets } from "./InstancedAssets";
import { Terrain } from "./Terrain";

export interface WorldCanvasProps {
  world: WorldSolution;
  wireframe?: boolean;
  className?: string;
  children?: ReactNode;
}

/**
 * Canevas 3D principal du viewer Terraloom.
 *
 * Repère monde canonique : main droite, +Y vers le haut, 1 unité = 1 mètre, Nord = -Z.
 * Aucune conversion d'axes n'est appliquée entre les contrats et Three.js.
 */
export function WorldCanvas({
  world,
  wireframe = false,
  className = "relative h-[600px] w-full overflow-hidden rounded-2xl border border-slate-800 bg-slate-950",
  children,
}: WorldCanvasProps) {
  const { terrain, palette, lighting, bounds } = world;
  const sunDistance = bounds.sizeM * 0.75;
  const sunPosition: [number, number, number] = [
    lighting.sun.direction[0] * sunDistance,
    lighting.sun.direction[1] * sunDistance,
    lighting.sun.direction[2] * sunDistance,
  ];
  const sunColor = new THREE.Color().fromArray(lighting.sun.color);
  const skyColor = new THREE.Color().fromArray(lighting.sky.zenithColor);
  const groundColor = new THREE.Color().fromArray(lighting.sky.groundAlbedo);

  const initialCameraY = Math.max(terrain.maxHeightM + 120, bounds.sizeM * 0.22);
  const initialCameraZ = bounds.sizeM * 0.35;

  return (
    <div
      className={className}
      data-testid="world-canvas"
      data-world-id={world.id}
      data-terrain-resolution={terrain.resolution}
    >
      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{
          position: [0, initialCameraY, initialCameraZ],
          fov: 50,
          near: 0.5,
          far: bounds.sizeM * 4,
        }}
      >
        <hemisphereLight args={[skyColor, groundColor, 0.65]} />
        <directionalLight
          position={sunPosition}
          color={sunColor}
          intensity={2.2}
          castShadow={lighting.sun.castShadows}
        />
        <Terrain
          terrain={terrain}
          materials={palette.materials}
          wireframe={wireframe}
        />
        <InstancedAssets
          batches={world.instances}
          assets={palette.assets}
          wireframe={wireframe}
        />
        {children}
        <OrbitControls
          makeDefault
          target={[0, (terrain.minHeightM + terrain.maxHeightM) * 0.5, 0]}
          maxDistance={bounds.sizeM * 1.75}
          minDistance={8}
        />
      </Canvas>
    </div>
  );
}
