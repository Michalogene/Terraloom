"use client";

import "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { AssetManifest, InstanceBatch } from "@terraloom/contracts";
import {
  buildAssetProxyGeometry,
  buildMergedProxyGeometry,
} from "./proxy-geometry";
import { createInstancedBatchMesh } from "./instance-matrices";

export interface InstancedAssetsOptions {
  wireframe?: boolean;
  receiveShadow?: boolean;
}

export interface InstancedAssetsBundle {
  group: THREE.Group;
  meshes: THREE.InstancedMesh[];
  geometries: Map<string, THREE.BufferGeometry>;
  material: THREE.MeshStandardMaterial;
  drawCallCount: number;
  totalInstanceCount: number;
}

export interface InstancedAssetsProps {
  batches: readonly InstanceBatch[];
  assets: Record<string, AssetManifest>;
  wireframe?: boolean;
  receiveShadow?: boolean;
}

/**
 * Crée le matériau standard partagé pour les géométries proxy colorées par sommet.
 */
export function createProxyInstanceMaterial(
  options: { wireframe?: boolean } = {},
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.85,
    metalness: 0.05,
    wireframe: options.wireframe ?? false,
  });
}

/**
 * Construit le groupe Three.js contenant exactement un `THREE.InstancedMesh` par `InstanceBatch`
 * (soit un nombre de draw calls égal au nombre de lots) en partageant une géométrie fusionnée
 * par `assetId`.
 */
export function buildInstancedAssetsGroup(
  batches: readonly InstanceBatch[],
  assets: Record<string, AssetManifest>,
  options: InstancedAssetsOptions = {},
): InstancedAssetsBundle {
  const group = new THREE.Group();
  group.name = "terraloom-instanced-assets";

  const geometries = new Map<string, THREE.BufferGeometry>();
  const material = createProxyInstanceMaterial({ wireframe: options.wireframe });
  const receiveShadow = options.receiveShadow ?? true;
  const meshes: THREE.InstancedMesh[] = [];
  let totalInstanceCount = 0;

  for (const batch of batches) {
    let geometry = geometries.get(batch.assetId);
    if (!geometry) {
      const asset = assets[batch.assetId];
      geometry = asset
        ? buildAssetProxyGeometry(asset)
        : buildMergedProxyGeometry([
            {
              primitive: "box",
              size: [1, 1, 1],
              offset: [0, 0.5, 0],
              color: [0.8, 0.2, 0.8],
            },
          ]);
      geometries.set(batch.assetId, geometry);
    }

    const mesh = createInstancedBatchMesh(batch, geometry, material, receiveShadow);
    meshes.push(mesh);
    group.add(mesh);
    totalInstanceCount += batch.count;
  }

  return {
    group,
    meshes,
    geometries,
    material,
    drawCallCount: meshes.length,
    totalInstanceCount,
  };
}

/**
 * Libère les géométries, le matériau et les tampons d'instances d'un groupe `InstancedAssetsBundle`.
 */
export function disposeInstancedAssetsGroup(bundle: InstancedAssetsBundle): void {
  for (const mesh of bundle.meshes) {
    mesh.dispose();
  }
  for (const geometry of bundle.geometries.values()) {
    geometry.dispose();
  }
  bundle.geometries.clear();
  bundle.material.dispose();
  bundle.group.clear();
}

/**
 * Rendu GPU instancié des lots `world.instances` dans le repère Three.js (+Y haut, mètres).
 */
export function InstancedAssets({
  batches,
  assets,
  wireframe = false,
  receiveShadow = true,
}: InstancedAssetsProps) {
  const bundle = useMemo(
    () =>
      buildInstancedAssetsGroup(batches, assets, {
        wireframe,
        receiveShadow,
      }),
    [batches, assets, wireframe, receiveShadow],
  );

  useEffect(() => {
    return () => {
      disposeInstancedAssetsGroup(bundle);
    };
  }, [bundle]);

  return <primitive object={bundle.group} />;
}
