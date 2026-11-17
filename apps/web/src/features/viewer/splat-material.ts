import * as THREE from "three";
import {
  INSTANCE_STRIDE,
  sampleTerrainSlopeDeg,
  type AssetManifest,
  type Color,
  type InstanceBatch,
  type MaterialDef,
  type ResolvedSettlement,
  type RoadNetwork,
  type Terrain,
  type Water,
} from "@terraloom/contracts";

/** Nombre maximal de couches de sol mélangées par la carte splat (RGBA = 4 canaux). */
export const MAX_SPLAT_LAYERS = 4;

/** Calques d'affichage diagnostiques du viewer (G7). */
export type ViewerDisplayLayer = "default" | "biomes" | "slope" | "footprints";

export const VIEWER_DISPLAY_LAYERS: readonly ViewerDisplayLayer[] = [
  "default",
  "biomes",
  "slope",
  "footprints",
] as const;

const DEFAULT_FALLBACK_COLOR: Color = [0.25, 0.24, 0.22];
const DEFAULT_FALLBACK_ROUGHNESS = 0.9;
const DEFAULT_FALLBACK_METALLIC = 0;

const KNOWN_BIOME_COLORS: Record<string, Color> = {
  temperate_meadow: [0.26, 0.64, 0.22],
  temperate_broadleaf: [0.11, 0.42, 0.16],
  boreal_conifer: [0.08, 0.28, 0.22],
  alpine_meadow: [0.52, 0.72, 0.34],
  rocky_highlands: [0.52, 0.49, 0.46],
  wetland_fen: [0.16, 0.48, 0.46],
  coastal_dunes: [0.78, 0.68, 0.38],
};

const FALLBACK_BIOME_PALETTE: readonly Color[] = [
  [0.24, 0.62, 0.24],
  [0.14, 0.44, 0.2],
  [0.54, 0.5, 0.44],
  [0.2, 0.52, 0.64],
  [0.68, 0.56, 0.22],
  [0.52, 0.28, 0.58],
];

export type TerrainSplatInput = Pick<
  Terrain,
  "layers" | "splatResolution" | "splat"
> &
  Partial<Pick<Terrain, "sizeM" | "resolution" | "heights" | "biomeIds" | "biomeMap">>;

export interface TerrainFootprintsOverlayContext {
  settlements?: readonly ResolvedSettlement[];
  roads?: RoadNetwork;
  water?: Water;
  instances?: readonly InstanceBatch[];
  assets?: Record<string, AssetManifest>;
}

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
  displayLayer?: ViewerDisplayLayer;
  footprintsContext?: TerrainFootprintsOverlayContext;
}

export interface TerrainSplatMaterialUserData {
  splatResolution: number;
  layers: ResolvedTerrainLayer[];
  displayLayer: ViewerDisplayLayer;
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

function lerpColor(a: Color, b: Color, t: number): Color {
  const u = clamp01(t);
  return [
    a[0] + (b[0] - a[0]) * u,
    a[1] + (b[1] - a[1]) * u,
    a[2] + (b[2] - a[2]) * u,
  ];
}

/**
 * Renvoie la couleur diagnostique linéaire associée à un biome (`biomeIds[index]`).
 */
export function getBiomeDisplayColor(biomeId: string, index = 0): Color {
  const known = KNOWN_BIOME_COLORS[biomeId];
  if (known) {
    return known;
  }
  return FALLBACK_BIOME_PALETTE[
    Math.abs(index) % FALLBACK_BIOME_PALETTE.length
  ]!;
}

/**
 * Renvoie une couleur diagnostique selon la pente en degrés :
 *  - `0° .. 8°` (terrain constructible) : vert émeraude
 *  - `8° .. 25°` (pente modérée / routes) : jaune ambré
 *  - `25° .. 45°+` (escarpement / falaise) : rouge orangé
 */
export function computeSlopeDisplayColor(slopeDeg: number): Color {
  const s = Math.max(0, slopeDeg);
  const flatColor: Color = [0.12, 0.62, 0.26];
  const gentleColor: Color = [0.46, 0.74, 0.18];
  const moderateColor: Color = [0.88, 0.56, 0.1];
  const steepColor: Color = [0.84, 0.14, 0.12];

  if (s <= 8) {
    return lerpColor(flatColor, gentleColor, s / 8);
  }
  if (s <= 25) {
    return lerpColor(gentleColor, moderateColor, (s - 8) / (25 - 8));
  }
  return lerpColor(moderateColor, steepColor, (s - 25) / 20);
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

function paintDiskOnRgba(
  rgba: Uint8Array,
  resolution: number,
  sizeM: number,
  worldX: number,
  worldZ: number,
  radiusM: number,
  color: Color,
  blend = 0.85,
): void {
  const halfSize = sizeM / 2;
  const last = resolution - 1;
  const minCol = Math.max(
    0,
    Math.floor(((worldX - radiusM + halfSize) / sizeM) * last),
  );
  const maxCol = Math.min(
    last,
    Math.ceil(((worldX + radiusM + halfSize) / sizeM) * last),
  );
  const minRow = Math.max(
    0,
    Math.floor(((worldZ - radiusM + halfSize) / sizeM) * last),
  );
  const maxRow = Math.min(
    last,
    Math.ceil(((worldZ + radiusM + halfSize) / sizeM) * last),
  );
  const rSq = radiusM * radiusM;

  for (let row = minRow; row <= maxRow; row++) {
    const z = -halfSize + (row / last) * sizeM;
    const dz = z - worldZ;
    for (let col = minCol; col <= maxCol; col++) {
      const x = -halfSize + (col / last) * sizeM;
      const dx = x - worldX;
      if (dx * dx + dz * dz <= rSq) {
        const offset = (row * resolution + col) * 4;
        const inv = 1 - blend;
        rgba[offset] = Math.round(rgba[offset]! * inv + toByte(color[0]) * blend);
        rgba[offset + 1] = Math.round(
          rgba[offset + 1]! * inv + toByte(color[1]) * blend,
        );
        rgba[offset + 2] = Math.round(
          rgba[offset + 2]! * inv + toByte(color[2]) * blend,
        );
        rgba[offset + 3] = 255;
      }
    }
  }
}

/**
 * Construit le tampon RGBA (`splatResolution × splatResolution × 4`) correspondant
 * au calque d'affichage sélectionné (`default`, `biomes`, `slope`, `footprints`).
 */
export function buildDisplayLayerRgbaBuffer(
  terrain: TerrainSplatInput,
  materials: Record<string, MaterialDef>,
  displayLayer: ViewerDisplayLayer,
  footprintsContext?: TerrainFootprintsOverlayContext,
): Uint8Array {
  const base = buildSplatTextureBuffers(terrain, materials);
  const { splatResolution } = terrain;

  if (displayLayer === "default") {
    return base.colorRgba;
  }

  const out = new Uint8Array(splatResolution * splatResolution * 4);

  if (displayLayer === "biomes") {
    const biomeIds = terrain.biomeIds ?? ["default"];
    const biomeMap = terrain.biomeMap;
    for (let row = 0; row < splatResolution; row++) {
      for (let col = 0; col < splatResolution; col++) {
        const texelIdx = row * splatResolution + col;
        const biomeIdx = biomeMap ? (biomeMap[texelIdx] ?? 0) : 0;
        const biomeId = biomeIds[biomeIdx] ?? `biome_${biomeIdx}`;
        const color = getBiomeDisplayColor(biomeId, biomeIdx);
        const offset = texelIdx * 4;
        out[offset] = toByte(color[0]);
        out[offset + 1] = toByte(color[1]);
        out[offset + 2] = toByte(color[2]);
        out[offset + 3] = 255;
      }
    }
    return out;
  }

  if (displayLayer === "slope") {
    const sizeM = terrain.sizeM ?? 1024;
    const resolution = terrain.resolution ?? splatResolution;
    const heights = terrain.heights;
    const last = Math.max(1, splatResolution - 1);

    for (let row = 0; row < splatResolution; row++) {
      const z = -sizeM / 2 + (row / last) * sizeM;
      for (let col = 0; col < splatResolution; col++) {
        const x = -sizeM / 2 + (col / last) * sizeM;
        const slopeDeg =
          heights && heights.length === resolution * resolution
            ? sampleTerrainSlopeDeg({ sizeM, resolution, heights }, x, z)
            : 0;
        const color = computeSlopeDisplayColor(slopeDeg);
        const offset = (row * splatResolution + col) * 4;
        out[offset] = toByte(color[0]);
        out[offset + 1] = toByte(color[1]);
        out[offset + 2] = toByte(color[2]);
        out[offset + 3] = 255;
      }
    }
    return out;
  }

  // Calque "footprints" : assombrit le sol de base et peint les emprises (eau, lieux, routes, instances)
  for (let i = 0; i < base.colorRgba.length; i += 4) {
    out[i] = Math.round(base.colorRgba[i]! * 0.35);
    out[i + 1] = Math.round(base.colorRgba[i + 1]! * 0.38);
    out[i + 2] = Math.round(base.colorRgba[i + 2]! * 0.42);
    out[i + 3] = 255;
  }

  const sizeM = terrain.sizeM ?? 1024;

  // 1. Eau (lacs et rivières) en bleu azur
  if (footprintsContext?.water) {
    for (const lake of footprintsContext.water.lakes) {
      let cx = 0;
      let cz = 0;
      for (const pt of lake.polygon) {
        cx += pt[0];
        cz += pt[1];
      }
      if (lake.polygon.length > 0) {
        cx /= lake.polygon.length;
        cz /= lake.polygon.length;
        paintDiskOnRgba(
          out,
          splatResolution,
          sizeM,
          cx,
          cz,
          36,
          [0.12, 0.55, 0.92],
          0.75,
        );
      }
    }
  }

  // 2. Lieux habités (settlements) en cyan
  if (footprintsContext?.settlements) {
    for (const settlement of footprintsContext.settlements) {
      paintDiskOnRgba(
        out,
        splatResolution,
        sizeM,
        settlement.center[0],
        settlement.center[2],
        settlement.radiusM,
        [0.08, 0.72, 0.78],
        0.45,
      );
    }
  }

  // 3. Tronçons de route en ambre
  if (footprintsContext?.roads) {
    for (const seg of footprintsContext.roads.segments) {
      const radiusM = Math.max(4, seg.widthM * 0.9);
      for (const pt of seg.points) {
        paintDiskOnRgba(
          out,
          splatResolution,
          sizeM,
          pt[0],
          pt[2],
          radiusM,
          [0.92, 0.64, 0.14],
          0.8,
        );
      }
    }
  }

  // 4. Emprises des instances (bâtiments en magenta/rose vif, végétation/rochers en vert vif)
  if (footprintsContext?.instances) {
    const assets = footprintsContext.assets ?? {};
    for (const batch of footprintsContext.instances) {
      const asset = assets[batch.assetId];
      const fp = asset?.placement.footprint;
      const radiusM = fp
        ? fp.shape === "circle"
          ? Math.max(3.5, fp.radiusM)
          : Math.max(4, Math.hypot(fp.halfExtentsM[0], fp.halfExtentsM[1]))
        : 4;
      const fpColor: Color =
        batch.layer === "building" || batch.layer === "infrastructure"
          ? [0.95, 0.24, 0.58]
          : [0.22, 0.88, 0.44];

      // Limite l'échantillonnage par lot en cas de stress test 50k pour rester instantané
      const step = batch.count > 250 ? Math.ceil(batch.count / 250) : 1;
      for (let i = 0; i < batch.count; i += step) {
        const offset = i * INSTANCE_STRIDE;
        const px = batch.transforms[offset]!;
        const pz = batch.transforms[offset + 2]!;
        paintDiskOnRgba(
          out,
          splatResolution,
          sizeM,
          px,
          pz,
          radiusM,
          fpColor,
          0.85,
        );
      }
    }
  }

  return out;
}

/**
 * Crée le matériau Three.js du terrain mélangeant jusqu'à 4 couches par la carte `splat`
 * en utilisant les couleurs `fallback` des matériaux (espace linéaire), ou le calque
 * diagnostique sélectionné (`biomes`, `slope`, `footprints`).
 */
export function createTerrainSplatMaterial(
  terrain: TerrainSplatInput,
  materials: Record<string, MaterialDef>,
  options: TerrainSplatMaterialOptions = {},
): THREE.MeshStandardMaterial {
  const displayLayer = options.displayLayer ?? "default";
  const {
    splatResolution,
    layers,
    weightsRgba,
    colorRgba: defaultColorRgba,
    averageRoughness,
    averageMetallic,
  } = buildSplatTextureBuffers(terrain, materials);

  const activeColorRgba =
    displayLayer === "default"
      ? defaultColorRgba
      : buildDisplayLayerRgbaBuffer(
          terrain,
          materials,
          displayLayer,
          options.footprintsContext,
        );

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
    activeColorRgba,
    splatResolution,
    splatResolution,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  // Les couleurs des contrats sont déjà en RGB linéaire (voir core.ts ColorSchema).
  colorTexture.colorSpace = THREE.LinearSRGBColorSpace;
  colorTexture.wrapS = THREE.ClampToEdgeWrapping;
  colorTexture.wrapT = THREE.ClampToEdgeWrapping;
  colorTexture.magFilter =
    displayLayer === "biomes" ? THREE.NearestFilter : THREE.LinearFilter;
  colorTexture.minFilter =
    displayLayer === "biomes" ? THREE.NearestFilter : THREE.LinearFilter;
  colorTexture.flipY = false;
  colorTexture.needsUpdate = true;

  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(1, 1, 1),
    map: colorTexture,
    roughness: displayLayer === "default" ? averageRoughness : 0.92,
    metalness: displayLayer === "default" ? averageMetallic : 0.0,
    wireframe: options.wireframe ?? false,
  });

  const userData: TerrainSplatMaterialUserData = {
    splatResolution,
    layers,
    displayLayer,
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
