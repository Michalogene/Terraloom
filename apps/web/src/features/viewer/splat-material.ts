import * as THREE from "three";
import type { Color, MaterialDef, Terrain } from "@terraloom/contracts";

/** Nombre maximal de couches de sol mélangées par la carte splat (RGBA = 4 canaux). */
export const MAX_SPLAT_LAYERS = 4;

const DEFAULT_FALLBACK_COLOR: Color = [0.25, 0.24, 0.22];
const DEFAULT_FALLBACK_ROUGHNESS = 0.9;
const DEFAULT_FALLBACK_METALLIC = 0;

export type TerrainSplatInput = Pick<
  Terrain,
  "layers" | "splatResolution" | "splat"
>;

export interface ResolvedTerrainLayer {
  materialId: string;
  tilingM: number;
  baseColor: Color;
  roughness: number;
  metallic: number;
}

export interface SplatSample {
  weights: [number, number, number, number];
  baseColor: Color;
  roughness: number;
  metallic: number;
}

export interface SplatTextureBuffers {
  splatResolution: number;
  layers: ResolvedTerrainLayer[];
  weightsRgba: Uint8Array;
  colorRgba: Uint8Array;
  averageRoughness: number;
  averageMetallic: number;
}

export interface TerrainSplatMaterialOptions {
  wireframe?: boolean;
}

export interface TerrainSplatMaterialUserData {
  splatResolution: number;
  layers: ResolvedTerrainLayer[];
  weightsTexture: THREE.DataTexture;
  colorTexture: THREE.DataTexture;
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function toByte(unitValue: number): number {
  return Math.round(clamp01(unitValue) * 255);
}

/**
 * Résout jusqu'à 4 couches de `terrain.layers` contre le dictionnaire `palette.materials`.
 * Utilise les valeurs `fallback` du matériau tant qu'aucune texture PBR n'est chargée.
 */
export function resolveTerrainLayers(
  terrain: Pick<Terrain, "layers">,
  materials: Record<string, MaterialDef>,
): ResolvedTerrainLayer[] {
  const sliced = terrain.layers.slice(0, MAX_SPLAT_LAYERS);

  return sliced.map((layer) => {
    const mat = materials[layer.materialId];
    return {
      materialId: layer.materialId,
      tilingM: layer.tilingM,
      baseColor: mat
        ? ([
            mat.fallback.baseColor[0],
            mat.fallback.baseColor[1],
            mat.fallback.baseColor[2],
          ] as Color)
        : DEFAULT_FALLBACK_COLOR,
      roughness: mat ? mat.fallback.roughness : DEFAULT_FALLBACK_ROUGHNESS,
      metallic: mat ? mat.fallback.metallic : DEFAULT_FALLBACK_METALLIC,
    };
  });
}

/**
 * Lit et normalise les poids (jusqu'à 4 couches, somme = 1) au texel `(row, col)` de la carte `splat`.
 * Si tous les poids sont nuls, replie l'intégralité du poids sur la couche 0 (`[1, 0, 0, 0]`).
 */
export function readNormalizedSplatWeights(
  terrain: TerrainSplatInput,
  row: number,
  col: number,
): [number, number, number, number] {
  const { layers, splatResolution, splat } = terrain;
  const clampedRow = Math.min(splatResolution - 1, Math.max(0, row));
  const clampedCol = Math.min(splatResolution - 1, Math.max(0, col));
  const stride = layers.length;
  const activeCount = Math.min(MAX_SPLAT_LAYERS, stride);
  const baseOffset = (clampedRow * splatResolution + clampedCol) * stride;

  const raw: [number, number, number, number] = [0, 0, 0, 0];
  let sum = 0;
  for (let k = 0; k < activeCount; k++) {
    const w = Math.max(0, splat[baseOffset + k] ?? 0);
    raw[k] = w;
    sum += w;
  }

  if (sum <= 0) {
    return [1, 0, 0, 0];
  }

  return [raw[0] / sum, raw[1] / sum, raw[2] / sum, raw[3] / sum];
}

/**
 * Évalue le mélange des couches (jusqu'à 4) au texel `(row, col)` de la carte `splat`
 * à partir des couleurs `fallback` des matériaux.
 */
export function evaluateSplatSample(
  terrain: TerrainSplatInput,
  materials: Record<string, MaterialDef>,
  row: number,
  col: number,
): SplatSample {
  const layers = resolveTerrainLayers(terrain, materials);
  const weights = readNormalizedSplatWeights(terrain, row, col);

  let r = 0;
  let g = 0;
  let b = 0;
  let roughness = 0;
  let metallic = 0;

  for (let k = 0; k < layers.length; k++) {
    const layer = layers[k]!;
    const w = weights[k] ?? 0;
    r += w * layer.baseColor[0];
    g += w * layer.baseColor[1];
    b += w * layer.baseColor[2];
    roughness += w * layer.roughness;
    metallic += w * layer.metallic;
  }

  return {
    weights,
    baseColor: [clamp01(r), clamp01(g), clamp01(b)],
    roughness: clamp01(roughness),
    metallic: clamp01(metallic),
  };
}

/**
 * Construit les tampons RGBA (`weightsRgba` et `colorRgba`) pour la carte `splat` du terrain.
 */
export function buildSplatTextureBuffers(
  terrain: TerrainSplatInput,
  materials: Record<string, MaterialDef>,
): SplatTextureBuffers {
  const { splatResolution } = terrain;
  const layers = resolveTerrainLayers(terrain, materials);
  const texelCount = splatResolution * splatResolution;
  const weightsRgba = new Uint8Array(texelCount * 4);
  const colorRgba = new Uint8Array(texelCount * 4);

  let totalRoughness = 0;
  let totalMetallic = 0;

  for (let row = 0; row < splatResolution; row++) {
    for (let col = 0; col < splatResolution; col++) {
      const weights = readNormalizedSplatWeights(terrain, row, col);
      let r = 0;
      let g = 0;
      let b = 0;
      let roughness = 0;
      let metallic = 0;

      for (let k = 0; k < layers.length; k++) {
        const layer = layers[k]!;
        const w = weights[k] ?? 0;
        r += w * layer.baseColor[0];
        g += w * layer.baseColor[1];
        b += w * layer.baseColor[2];
        roughness += w * layer.roughness;
        metallic += w * layer.metallic;
      }

      const rgbaOffset = (row * splatResolution + col) * 4;
      weightsRgba[rgbaOffset] = toByte(weights[0]);
      weightsRgba[rgbaOffset + 1] = toByte(weights[1]);
      weightsRgba[rgbaOffset + 2] = toByte(weights[2]);
      weightsRgba[rgbaOffset + 3] = toByte(weights[3]);

      colorRgba[rgbaOffset] = toByte(r);
      colorRgba[rgbaOffset + 1] = toByte(g);
      colorRgba[rgbaOffset + 2] = toByte(b);
      colorRgba[rgbaOffset + 3] = 255;

      totalRoughness += roughness;
      totalMetallic += metallic;
    }
  }

  const invCount = texelCount > 0 ? 1 / texelCount : 1;

  return {
    splatResolution,
    layers,
    weightsRgba,
    colorRgba,
    averageRoughness: clamp01(totalRoughness * invCount),
    averageMetallic: clamp01(totalMetallic * invCount),
  };
}

/**
 * Crée le matériau Three.js du terrain mélangeant jusqu'à 4 couches par la carte `splat`
 * en utilisant les couleurs `fallback` des matériaux (espace linéaire).
 */
export function createTerrainSplatMaterial(
  terrain: TerrainSplatInput,
  materials: Record<string, MaterialDef>,
  options: TerrainSplatMaterialOptions = {},
): THREE.MeshStandardMaterial {
  const {
    splatResolution,
    layers,
    weightsRgba,
    colorRgba,
    averageRoughness,
    averageMetallic,
  } = buildSplatTextureBuffers(terrain, materials);

  const weightsTexture = new THREE.DataTexture(
    weightsRgba,
    splatResolution,
    splatResolution,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  weightsTexture.colorSpace = THREE.NoColorSpace;
  weightsTexture.wrapS = THREE.ClampToEdgeWrapping;
  weightsTexture.wrapT = THREE.ClampToEdgeWrapping;
  weightsTexture.magFilter = THREE.LinearFilter;
  weightsTexture.minFilter = THREE.LinearFilter;
  weightsTexture.flipY = false;
  weightsTexture.needsUpdate = true;

  const colorTexture = new THREE.DataTexture(
    colorRgba,
    splatResolution,
    splatResolution,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  // Les couleurs des contrats sont déjà en RGB linéaire (voir core.ts ColorSchema).
  colorTexture.colorSpace = THREE.LinearSRGBColorSpace;
  colorTexture.wrapS = THREE.ClampToEdgeWrapping;
  colorTexture.wrapT = THREE.ClampToEdgeWrapping;
  colorTexture.magFilter = THREE.LinearFilter;
  colorTexture.minFilter = THREE.LinearFilter;
  colorTexture.flipY = false;
  colorTexture.needsUpdate = true;

  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(1, 1, 1),
    map: colorTexture,
    roughness: averageRoughness,
    metalness: averageMetallic,
    wireframe: options.wireframe ?? false,
  });

  const userData: TerrainSplatMaterialUserData = {
    splatResolution,
    layers,
    weightsTexture,
    colorTexture,
  };
  material.userData = userData;

  return material;
}

/**
 * Libère le matériau du terrain ainsi que ses textures `DataTexture` associées.
 */
export function disposeTerrainSplatMaterial(
  material: THREE.MeshStandardMaterial,
): void {
  const userData = material.userData as Partial<TerrainSplatMaterialUserData> | undefined;
  userData?.weightsTexture?.dispose();
  userData?.colorTexture?.dispose();
  material.dispose();
}
