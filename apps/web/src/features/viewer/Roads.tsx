"use client";

import "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { Color, MaterialDef, RoadNetwork } from "@terraloom/contracts";
import {
  buildRoadRibbonGeometry,
  DEFAULT_ROAD_ELEVATION_OFFSET_M,
  type TerrainHeightInput,
} from "./road-ribbon";

const DEFAULT_ROAD_COLOR: Color = [0.3, 0.21, 0.13];
const DEFAULT_ROAD_ROUGHNESS = 0.9;
const DEFAULT_ROAD_METALLIC = 0;

export interface RoadsOptions {
  wireframe?: boolean;
  receiveShadow?: boolean;
  elevationOffsetM?: number;
  subdivideMaxStepM?: number;
}

export interface RoadsBundle {
  group: THREE.Group;
  meshes: THREE.Mesh[];
  materials: Map<string, THREE.MeshStandardMaterial>;
}

export interface RoadsProps {
  roads: RoadNetwork;
  terrain?: TerrainHeightInput;
  materials?: Record<string, MaterialDef>;
  wireframe?: boolean;
  receiveShadow?: boolean;
  elevationOffsetM?: number;
}

/**
 * Crée un matériau Three.js pour la chaussée d'un tronçon de route à partir
 * du `MaterialDef` correspondant du catalogue (`fallback` linéaire).
 */
export function createRoadSurfaceMaterial(
  materialDef?: MaterialDef,
  options: { wireframe?: boolean } = {},
): THREE.MeshStandardMaterial {
  const baseColor = materialDef
    ? materialDef.fallback.baseColor
    : DEFAULT_ROAD_COLOR;
  const roughness = materialDef
    ? materialDef.fallback.roughness
    : DEFAULT_ROAD_ROUGHNESS;
  const metalness = materialDef
    ? materialDef.fallback.metallic
    : DEFAULT_ROAD_METALLIC;

  const color = new THREE.Color().fromArray(baseColor);

  return new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness,
    wireframe: options.wireframe ?? false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
}

/**
 * Construit le groupe Three.js contenant les rubans de route de `world.roads`,
 * plaqués sur `terrain`.
 */
export function buildRoadsGroup(
  roads: RoadNetwork,
  terrain?: TerrainHeightInput,
  materials: Record<string, MaterialDef> = {},
  options: RoadsOptions = {},
): RoadsBundle {
  const group = new THREE.Group();
  group.name = "terraloom-roads";

  const materialMap = new Map<string, THREE.MeshStandardMaterial>();
  const meshes: THREE.Mesh[] = [];
  const receiveShadow = options.receiveShadow ?? true;
  const elevationOffsetM =
    options.elevationOffsetM ?? DEFAULT_ROAD_ELEVATION_OFFSET_M;

  for (const segment of roads.segments) {
    let mat = materialMap.get(segment.materialId);
    const matDef = materials[segment.materialId];
    if (!mat) {
      mat = createRoadSurfaceMaterial(matDef, {
        wireframe: options.wireframe,
      });
      materialMap.set(segment.materialId, mat);
    }

    const geometry = buildRoadRibbonGeometry(segment, {
      terrain,
      elevationOffsetM,
      subdivideMaxStepM: options.subdivideMaxStepM,
      tilingM: matDef?.tilingM ?? 4,
    });

    const mesh = new THREE.Mesh(geometry, mat);
    mesh.name = `road-mesh:${segment.id}`;
    mesh.receiveShadow = receiveShadow;
    mesh.castShadow = segment.isBridge;
    mesh.userData = {
      segmentId: segment.id,
      roadClass: segment.roadClass,
      widthM: segment.widthM,
      materialId: segment.materialId,
      isBridge: segment.isBridge,
    };

    meshes.push(mesh);
    group.add(mesh);
  }

  return {
    group,
    meshes,
    materials: materialMap,
  };
}

/**
 * Libère les géométries et matériaux d'un `RoadsBundle`.
 */
export function disposeRoadsGroup(bundle: RoadsBundle): void {
  for (const mesh of bundle.meshes) {
    mesh.geometry.dispose();
  }
  for (const material of bundle.materials.values()) {
    material.dispose();
  }
  bundle.materials.clear();
  bundle.group.clear();
}

/**
 * Composant React Three Fiber affichant le réseau routier plaqué sur le terrain.
 */
export function Roads({
  roads,
  terrain,
  materials = {},
  wireframe = false,
  receiveShadow = true,
  elevationOffsetM = DEFAULT_ROAD_ELEVATION_OFFSET_M,
}: RoadsProps) {
  const bundle = useMemo(
    () =>
      buildRoadsGroup(roads, terrain, materials, {
        wireframe,
        receiveShadow,
        elevationOffsetM,
      }),
    [roads, terrain, materials, wireframe, receiveShadow, elevationOffsetM],
  );

  useEffect(() => {
    return () => {
      disposeRoadsGroup(bundle);
    };
  }, [bundle]);

  return <primitive object={bundle.group} />;
}
