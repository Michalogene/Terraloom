"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type {
  AssetManifest,
  InstanceBatch,
  MaterialDef,
} from "@terraloom/contracts";
import {
  InstancedAssetLodController,
  type AssetLoaderOptions,
} from "./asset-loader";
import {
  buildAssetProxyGeometry,
  buildMergedProxyGeometry,
} from "./proxy-geometry";
import { createInstancedBatchMesh } from "./instance-matrices";

export interface InstancedAssetsOptions extends AssetLoaderOptions {
  wireframe?: boolean;
  receiveShadow?: boolean;
}

export interface InstancedAssetsBundle {
  group: THREE.Group;
  meshes: THREE.InstancedMesh[];
  geometries: Map<string, THREE.BufferGeometry>;
  material: THREE.MeshStandardMaterial;
  lodController: InstancedAssetLodController;
  drawCallCount: number;
  totalInstanceCount: number;
}

export interface InstancedAssetsProps {
  batches: readonly InstanceBatch[];
  assets: Record<string, AssetManifest>;
  materials?: Record<string, MaterialDef>;
  baseUrl?: string;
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
 * par `assetId`. Attache également un `InstancedAssetLodController` chargé de remplacer
 * dynamiquement les proxys par les GLB de chaque LOD lorsque `asset.lods` n'est pas vide.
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

  const lodController = new InstancedAssetLodController(
    batches,
    meshes,
    assets,
    options,
  );

  return {
    group,
    meshes,
    geometries,
    material,
    lodController,
    drawCallCount: meshes.length,
    totalInstanceCount,
  };
}

/**
 * Libère les géométries, le matériau, les LOD GLB et les tampons d'instances
 * d'un groupe `InstancedAssetsBundle`.
 */
export function disposeInstancedAssetsGroup(bundle: InstancedAssetsBundle): void {
  bundle.lodController.dispose();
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
 * Rendu GPU instancié des lots `world.instances` dans le repère Three.js (+Y haut, mètres),
 * avec remplacement automatique du proxy par les GLB et commutation de LOD selon `minScreenHeight`.
 */
export function InstancedAssets({
  batches,
  assets,
  materials,
  baseUrl = "",
  wireframe = false,
  receiveShadow = true,
}: InstancedAssetsProps) {
  const bundle = useMemo(
    () =>
      buildInstancedAssetsGroup(batches, assets, {
        baseUrl,
        materials,
        wireframe,
        receiveShadow,
      }),
    [batches, assets, materials, baseUrl, wireframe, receiveShadow],
  );

  const hasLodAssets = useMemo(
    () => Object.values(assets).some((asset) => asset.lods.length > 0),
    [assets],
  );

  const lastCameraPosRef = useRef(new THREE.Vector3(Infinity, Infinity, Infinity));

  useEffect(() => {
    if (hasLodAssets) {
      void bundle.lodController.preloadInitialLods();
    }
    return () => {
      disposeInstancedAssetsGroup(bundle);
    };
  }, [bundle, hasLodAssets]);

  useFrame(({ camera }) => {
    if (!hasLodAssets) {
      return;
    }
    if (camera.position.distanceToSquared(lastCameraPosRef.current) < 1.0) {
      return;
    }
    lastCameraPosRef.current.copy(camera.position);
    const fov =
      camera instanceof THREE.PerspectiveCamera ? camera.fov : 50;
    void bundle.lodController.updateForCamera(camera.position, fov);
  });

  return <primitive object={bundle.group} />;
}
