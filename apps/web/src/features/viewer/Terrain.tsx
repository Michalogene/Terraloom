"use client";

import { useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import type { MaterialDef, Terrain as TerrainData } from "@terraloom/contracts";
import { buildTerrainGeometry } from "./terrain-geometry";
import { resolveCatalogUri } from "./pbr-materials";
import {
  createTerrainSplatMaterial,
  disposeTerrainSplatMaterial,
  loadTerrainLayerTextures,
  type TerrainFootprintsOverlayContext,
  type ViewerDisplayLayer,
} from "./splat-material";

export interface TerrainProps {
  terrain: TerrainData;
  materials: Record<string, MaterialDef>;
  /** `palette.baseUrl` : adresses des textures PBR des couches (`MaterialDef.maps`). */
  baseUrl?: string;
  wireframe?: boolean;
  receiveShadow?: boolean;
  displayLayer?: ViewerDisplayLayer;
  footprintsContext?: TerrainFootprintsOverlayContext;
}

/**
 * Maillage 3D du terrain dans le repère canonique Three.js (+Y haut, mètres, Nord = -Z). Les couleurs
 * de secours s'affichent tout de suite ; les textures PBR des couches arrivent ensuite.
 */
export function Terrain({
  terrain,
  materials,
  baseUrl = "",
  wireframe = false,
  receiveShadow = true,
  displayLayer = "default",
  footprintsContext,
}: TerrainProps) {
  const geometry = useMemo(() => buildTerrainGeometry(terrain), [terrain]);
  const material = useMemo(
    () =>
      createTerrainSplatMaterial(terrain, materials, {
        wireframe,
        displayLayer,
        footprintsContext,
      }),
    [terrain, materials, wireframe, displayLayer, footprintsContext],
  );

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    let cancelled = false;
    void loadTerrainLayerTextures(material, materials, { baseUrl, resolveUri: resolveCatalogUri }).then((bound) => {
      if (!cancelled && bound > 0) invalidate();
    });
    return () => {
      cancelled = true;
    };
  }, [material, materials, baseUrl, invalidate]);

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
