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

/** Nombre maximal de couches de sol (contrat `Terrain.layers`, plafond de `solveBiomes`). */
export const MAX_SPLAT_LAYERS = 8;

/** Couches par texture de poids (canaux RGBA) : couches 4N..4N+3, comme `terrain/splat_N.png`. */
export const SPLAT_LAYERS_PER_TEXTURE = 4;

/** Textures de poids toujours liées par le shader (la seconde est vide jusqu'à 4 couches). */
export const SPLAT_TEXTURE_COUNT = MAX_SPLAT_LAYERS / SPLAT_LAYERS_PER_TEXTURE;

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
  /** Poids normalisés (somme = 1), un par couche de `terrain.layers`. */
  weights: number[];
  baseColor: Color;
  roughness: number;
  metallic: number;
}

/** Uniforms du shader de sol. Les tableaux ont toujours `MAX_SPLAT_LAYERS` éléments. */
export interface TerrainSplatUniforms {
  terrainSplat0: { value: THREE.Texture };
  terrainSplat1: { value: THREE.Texture };
  terrainLayerCount: { value: number };
  /** rgb = couleur linéaire, a = rugosité. */
  terrainLayerSurface: { value: THREE.Vector4[] };
  terrainLayerMetallic: { value: number[] };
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
  /** Calque par défaut : poids des couches, mélangés par le GPU. Vide pour les calques de diagnostic. */
  weightTextures: THREE.DataTexture[];
  uniforms: TerrainSplatUniforms | null;
  /** Calques de diagnostic : couleur précalculée. `null` pour le calque par défaut. */
  colorTexture: THREE.DataTexture | null;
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
 * Résout les couches de `terrain.layers` (8 au plus) contre le dictionnaire `palette.materials`.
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
 * Lit et normalise les poids (une valeur par couche, somme = 1) au texel `(row, col)` de la carte `splat`.
 * Si tous les poids sont nuls, replie l'intégralité du poids sur la couche 0.
 */
export function readNormalizedSplatWeights(
  terrain: TerrainSplatInput,
  row: number,
  col: number,
): number[] {
  const { layers, splatResolution, splat } = terrain;
  const clampedRow = Math.min(splatResolution - 1, Math.max(0, row));
  const clampedCol = Math.min(splatResolution - 1, Math.max(0, col));
  const stride = layers.length;
  const activeCount = Math.min(MAX_SPLAT_LAYERS, stride);
  const baseOffset = (clampedRow * splatResolution + clampedCol) * stride;

  const weights: number[] = [];
  let sum = 0;
  for (let k = 0; k < activeCount; k++) {
    const w = Math.max(0, splat[baseOffset + k] ?? 0);
    weights.push(w);
    sum += w;
  }

  if (sum <= 0) {
    return weights.map((_, k) => (k === 0 ? 1 : 0));
  }
  return weights.map((w) => w / sum);
}

function blendLayers(
  layers: readonly ResolvedTerrainLayer[],
  weights: readonly number[],
): Omit<SplatSample, "weights"> {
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
    baseColor: [clamp01(r), clamp01(g), clamp01(b)],
    roughness: clamp01(roughness),
    metallic: clamp01(metallic),
  };
}

/**
 * Évalue le mélange de toutes les couches au texel `(row, col)` de la carte `splat`
 * à partir des couleurs `fallback` des matériaux. C'est la référence CPU du shader de sol.
 */
export function evaluateSplatSample(
  terrain: TerrainSplatInput,
  materials: Record<string, MaterialDef>,
  row: number,
  col: number,
): SplatSample {
  const layers = resolveTerrainLayers(terrain, materials);
  const weights = readNormalizedSplatWeights(terrain, row, col);
  return { weights, ...blendLayers(layers, weights) };
}

/**
 * Répartit `terrain.splat` en tampons RGBA de 4 couches, octet pour octet (aucune normalisation :
 * le solveur garantit une somme de 255 par texel, et le shader renormalise). Même découpage que
 * les `terrain/splat_N.png` du World Package.
 */
export function buildSplatWeightBuffers(terrain: TerrainSplatInput): Uint8Array[] {
  const { layers, splatResolution, splat } = terrain;
  const stride = layers.length;
  const activeCount = Math.min(MAX_SPLAT_LAYERS, stride);
  const texelCount = splatResolution * splatResolution;
  const buffers: Uint8Array[] = [];

  for (let first = 0; first < activeCount; first += SPLAT_LAYERS_PER_TEXTURE) {
    const channels = Math.min(SPLAT_LAYERS_PER_TEXTURE, activeCount - first);
    const rgba = new Uint8Array(texelCount * 4);
    for (let t = 0; t < texelCount; t++) {
      for (let c = 0; c < channels; c++) {
        rgba[t * 4 + c] = splat[t * stride + first + c] ?? 0;
      }
    }
    buffers.push(rgba);
  }
  return buffers;
}

/** Mélange CPU de toutes les couches en un tampon de couleur RGBA linéaire (calques de diagnostic). */
export function buildSplatColorBuffer(
  terrain: TerrainSplatInput,
  materials: Record<string, MaterialDef>,
): Uint8Array {
  const { splatResolution } = terrain;
  const layers = resolveTerrainLayers(terrain, materials);
  const colorRgba = new Uint8Array(splatResolution * splatResolution * 4);

  for (let row = 0; row < splatResolution; row++) {
    for (let col = 0; col < splatResolution; col++) {
      const weights = readNormalizedSplatWeights(terrain, row, col);
      const { baseColor } = blendLayers(layers, weights);
      const offset = (row * splatResolution + col) * 4;
      colorRgba[offset] = toByte(baseColor[0]);
      colorRgba[offset + 1] = toByte(baseColor[1]);
      colorRgba[offset + 2] = toByte(baseColor[2]);
      colorRgba[offset + 3] = 255;
    }
  }
  return colorRgba;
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
  const { splatResolution } = terrain;

  if (displayLayer === "default") {
    return buildSplatColorBuffer(terrain, materials);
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
  const base = buildSplatColorBuffer(terrain, materials);
  for (let i = 0; i < base.length; i += 4) {
    out[i] = Math.round(base[i]! * 0.35);
    out[i + 1] = Math.round(base[i + 1]! * 0.38);
    out[i + 2] = Math.round(base[i + 2]! * 0.42);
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

function createSplatDataTexture(
  rgba: Uint8Array,
  resolution: number,
  colorSpace: THREE.ColorSpace,
  nearest = false,
): THREE.DataTexture {
  const texture = new THREE.DataTexture(
    rgba as Uint8Array<ArrayBuffer>,
    resolution,
    resolution,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  texture.colorSpace = colorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.magFilter = nearest ? THREE.NearestFilter : THREE.LinearFilter;
  texture.minFilter = nearest ? THREE.NearestFilter : THREE.LinearFilter;
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}

const SPLAT_VERTEX_PARS = /* glsl */ `
varying vec2 vTerrainUv;
`;

const SPLAT_VERTEX_MAIN = /* glsl */ `
vTerrainUv = uv;
`;

const SPLAT_FRAGMENT_PARS = /* glsl */ `
varying vec2 vTerrainUv;
uniform sampler2D terrainSplat0;
uniform sampler2D terrainSplat1;
uniform int terrainLayerCount;
uniform vec4 terrainLayerSurface[ ${MAX_SPLAT_LAYERS} ];
uniform float terrainLayerMetallic[ ${MAX_SPLAT_LAYERS} ];
`;

/** Même calcul que `evaluateSplatSample` et que `terrain.gdshader` (importeur Godot). */
const SPLAT_FRAGMENT_MIX = /* glsl */ `
vec4 terrainW0 = texture2D( terrainSplat0, vTerrainUv );
vec4 terrainW1 = texture2D( terrainSplat1, vTerrainUv );
float terrainW[ ${MAX_SPLAT_LAYERS} ];
terrainW[ 0 ] = terrainW0.r;
terrainW[ 1 ] = terrainW0.g;
terrainW[ 2 ] = terrainW0.b;
terrainW[ 3 ] = terrainW0.a;
terrainW[ 4 ] = terrainW1.r;
terrainW[ 5 ] = terrainW1.g;
terrainW[ 6 ] = terrainW1.b;
terrainW[ 7 ] = terrainW1.a;
float terrainTotal = 0.0;
for ( int k = 0; k < ${MAX_SPLAT_LAYERS}; k ++ ) {
  if ( k >= terrainLayerCount ) terrainW[ k ] = 0.0;
  terrainTotal += terrainW[ k ];
}
if ( terrainTotal <= 0.0001 ) {
  terrainW[ 0 ] = 1.0;
  terrainTotal = 1.0;
}
vec4 terrainSurface = vec4( 0.0 );
float terrainMetallic = 0.0;
for ( int k = 0; k < ${MAX_SPLAT_LAYERS}; k ++ ) {
  float w = terrainW[ k ] / terrainTotal;
  terrainSurface += w * terrainLayerSurface[ k ];
  terrainMetallic += w * terrainLayerMetallic[ k ];
}
diffuseColor.rgb *= terrainSurface.rgb;
`;

/** Remplace un point d'inclusion du shader de Three.js, en échouant si la version l'a renommé. */
function patchChunk(shader: string, chunk: string, code: string): string {
  const include = `#include <${chunk}>`;
  if (!shader.includes(include)) {
    throw new Error(`Shader de sol : « ${include} » est introuvable dans le shader de Three.js.`);
  }
  return shader.replace(include, code);
}

export interface PatchableShader {
  uniforms: Record<string, THREE.IUniform>;
  vertexShader: string;
  fragmentShader: string;
}

/** Branche le mélange des couches de sol dans le shader PBR standard de Three.js. */
export function patchTerrainSplatShader(
  shader: PatchableShader,
  uniforms: TerrainSplatUniforms,
): void {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = patchChunk(
    patchChunk(
      shader.vertexShader,
      "common",
      `#include <common>${SPLAT_VERTEX_PARS}`,
    ),
    "begin_vertex",
    `#include <begin_vertex>${SPLAT_VERTEX_MAIN}`,
  );
  let fragment = patchChunk(
    shader.fragmentShader,
    "common",
    `#include <common>${SPLAT_FRAGMENT_PARS}`,
  );
  fragment = patchChunk(
    fragment,
    "map_fragment",
    `#include <map_fragment>${SPLAT_FRAGMENT_MIX}`,
  );
  fragment = patchChunk(
    fragment,
    "roughnessmap_fragment",
    "float roughnessFactor = terrainSurface.a;",
  );
  shader.fragmentShader = patchChunk(
    fragment,
    "metalnessmap_fragment",
    "float metalnessFactor = terrainMetallic;",
  );
}

export function createTerrainSplatUniforms(
  layers: readonly ResolvedTerrainLayer[],
  weightTextures: readonly THREE.Texture[],
): TerrainSplatUniforms {
  const surfaces = Array.from({ length: MAX_SPLAT_LAYERS }, (_, k) => {
    const layer = layers[k];
    return layer
      ? new THREE.Vector4(...layer.baseColor, layer.roughness)
      : new THREE.Vector4(0, 0, 0, 0);
  });
  return {
    terrainSplat0: { value: weightTextures[0]! },
    terrainSplat1: { value: weightTextures[1]! },
    terrainLayerCount: { value: layers.length },
    terrainLayerSurface: { value: surfaces },
    terrainLayerMetallic: {
      value: Array.from(
        { length: MAX_SPLAT_LAYERS },
        (_, k) => layers[k]?.metallic ?? 0,
      ),
    },
  };
}

/**
 * Crée le matériau Three.js du terrain : mélange par le GPU de toutes les couches (8 au plus) selon
 * la carte `splat`, avec la couleur, la rugosité et le métal `fallback` des matériaux (espace
 * linéaire), ou calque diagnostique sélectionné (`biomes`, `slope`, `footprints`).
 */
export function createTerrainSplatMaterial(
  terrain: TerrainSplatInput,
  materials: Record<string, MaterialDef>,
  options: TerrainSplatMaterialOptions = {},
): THREE.MeshStandardMaterial {
  const displayLayer = options.displayLayer ?? "default";
  const { splatResolution } = terrain;
  const layers = resolveTerrainLayers(terrain, materials);
  const wireframe = options.wireframe ?? false;

  if (displayLayer !== "default") {
    const colorTexture = createSplatDataTexture(
      buildDisplayLayerRgbaBuffer(
        terrain,
        materials,
        displayLayer,
        options.footprintsContext,
      ),
      splatResolution,
      // Les couleurs des contrats sont déjà en RGB linéaire (voir core.ts ColorSchema).
      THREE.LinearSRGBColorSpace,
      displayLayer === "biomes",
    );
    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(1, 1, 1),
      map: colorTexture,
      roughness: 0.92,
      metalness: 0,
      wireframe,
    });
    material.userData = {
      splatResolution,
      layers,
      displayLayer,
      weightTextures: [],
      uniforms: null,
      colorTexture,
    } satisfies TerrainSplatMaterialUserData;
    return material;
  }

  const weightTextures = buildSplatWeightBuffers(terrain).map((rgba) =>
    createSplatDataTexture(rgba, splatResolution, THREE.NoColorSpace),
  );
  while (weightTextures.length < SPLAT_TEXTURE_COUNT) {
    weightTextures.push(
      createSplatDataTexture(new Uint8Array(4), 1, THREE.NoColorSpace),
    );
  }
  const uniforms = createTerrainSplatUniforms(layers, weightTextures);

  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(1, 1, 1),
    roughness: 1,
    metalness: 0,
    wireframe,
  });
  material.onBeforeCompile = (shader) => patchTerrainSplatShader(shader, uniforms);
  material.customProgramCacheKey = () => "terraloom-terrain-splat-8";
  material.userData = {
    splatResolution,
    layers,
    displayLayer,
    weightTextures,
    uniforms,
    colorTexture: null,
  } satisfies TerrainSplatMaterialUserData;

  return material;
}

/**
 * Libère le matériau du terrain ainsi que ses textures `DataTexture` associées.
 */
export function disposeTerrainSplatMaterial(
  material: THREE.MeshStandardMaterial,
): void {
  const userData = material.userData as Partial<TerrainSplatMaterialUserData> | undefined;
  for (const texture of userData?.weightTextures ?? []) texture.dispose();
  userData?.colorTexture?.dispose();
  material.dispose();
}
