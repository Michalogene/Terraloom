"use client";

import "@react-three/fiber";
import { useEffect, useMemo } from "react";
import type { MaterialDef, Terrain as TerrainData } from "@terraloom/contracts";
import { buildTerrainGeometry } from "./terrain-geometry";
import {
  createTerrainSplatMaterial,
  disposeTerrainSplatMaterial,
} from "./splat-material";

export interface TerrainProps {
  terrain: TerrainData;
  materials: Record<string, MaterialDef>;
  wireframe?: boolean;
  receiveShadow?: boolean;
}

/**
 * Maillage 3D du terrain dans le repère canonique Three.js (+Y haut, mètres, Nord = -Z).
 */
export function Terrain({
  terrain,
  materials,
  wireframe = false,
  receiveShadow = true,
}: TerrainProps) {
  const geometry = useMemo(() => buildTerrainGeometry(terrain), [terrain]);
  const material = useMemo(
    () => createTerrainSplatMaterial(terrain, materials, { wireframe }),
    [terrain, materials, wireframe],
  );

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  useEffect(() => {
    return () => {
      disposeTerrainSplatMaterial(material);
    };
  }, [material]);

  return (
    <mesh
      name="terraloom-terrain"
      geometry={geometry}
      material={material}
      receiveShadow={receiveShadow}
    />
  );
}
