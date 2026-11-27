import * as THREE from "three";
import type {
  AssetManifest,
  MaterialDef,
  MaterialSlot,
  UvMode,
} from "@terraloom/contracts";
import { isStarterUri, starterFileUrl } from "@/lib/catalog/files";

/**
 * Convention de canaux ORM (glTF / contrat `MaterialDefSchema`) :
 *  - Canal R (Red)   -> Occlusion ambiante (`aoMap`)
 *  - Canal G (Green) -> Rugosité (`roughnessMap`)
 *  - Canal B (Blue)  -> Métallicité (`metalnessMap`)
 */
export const ORM_CHANNELS = {
  occlusion: "r",
  roughness: "g",
  metallic: "b",
} as const;

export type TextureLoaderFn = (
  url: string,
) => THREE.Texture | Promise<THREE.Texture>;

export interface PbrMaterialOptions {
  baseUrl?: string;
  wireframe?: boolean;
  slotName?: string;
  tintable?: boolean;
  slotOverrides?: Record<string, string>;
  textureLoader?: TextureLoaderFn;
  /**
   * Convention UV de l'emplacement (`MaterialSlot.uvMode`) : `metric` répète la texture tous les
   * `tilingM` mètres, `atlas` (feuillage) la pose une fois, sans répétition. `metric` par défaut.
   */
  uvMode?: UvMode;
}

/**
 * Résout une URI relative (texture ou asset) par rapport à `baseUrl`. Les fichiers du catalogue de
 * départ (`terraloom-starter:<chemin>`) sont servis par le site sous `/catalog-files/<chemin>`.
 */
export function resolveCatalogUri(baseUrl: string, uri: string): string {
  const trimmedUri = uri.trim();
  if (isStarterUri(trimmedUri)) {
    return starterFileUrl(trimmedUri) ?? trimmedUri;
  }
  if (
    /^(https?:|data:|blob:)/i.test(trimmedUri)
  ) {
    return trimmedUri;
  }

  const trimmedBase = baseUrl.trim().replace(/\/+$/, "");
  const cleanRelative = trimmedUri.replace(/^\/+/, "");

  if (trimmedBase.length === 0) {
    return `/${cleanRelative}`;
  }

  return `${trimmedBase}/${cleanRelative}`;
}

/**
 * Résout le `MaterialDef` correspondant à un `MaterialSlot` d'asset :
 *  1. surcharge explicite `slotOverrides[slot.slot]` si présente
 *  2. `slot.defaultMaterialId` si présent dans `materials`
 *  3. premier matériau de `materials` partageant la même classe `pbrClass`
 *  4. `null` sinon
 */
export function resolveSlotMaterialDef(
  slot: MaterialSlot,
  materials: Record<string, MaterialDef>,
  slotOverrides?: Record<string, string>,
): MaterialDef | null {
  const overrideId = slotOverrides?.[slot.slot];
  if (overrideId && materials[overrideId]) {
    return materials[overrideId]!;
  }

  if (slot.defaultMaterialId && materials[slot.defaultMaterialId]) {
    return materials[slot.defaultMaterialId]!;
  }

  for (const candidate of Object.values(materials)) {
    if (candidate.pbrClass === slot.pbrClass) {
      return candidate;
    }
  }

  return null;
}

/**
 * Configure la répétition monde (`1 / tilingM`), le mode d'enroulement et l'espace colorimétrique
 * d'une texture PBR selon la convention glTF (`flipY = false`).
 */
export function configurePbrTexture(
  texture: THREE.Texture,
  tilingM: number,
  colorSpace: THREE.ColorSpace,
): THREE.Texture {
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  const repeat = tilingM > 0 ? 1 / tilingM : 1;
  texture.repeat.set(repeat, repeat);
  texture.colorSpace = colorSpace;
  texture.flipY = false;
  texture.channel = 0;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Extrait les trois canaux R (occlusion), G (rugosité) et B (métal) d'un tampon RGBA ORM.
 */
export function unpackOrmChannels(rgba: Uint8Array | Uint8ClampedArray): {
  occlusion: Uint8Array;
  roughness: Uint8Array;
  metallic: Uint8Array;
} {
  if (rgba.length % 4 !== 0) {
    throw new Error("Le tampon ORM doit contenir un multiple de 4 octets (RGBA).");
  }
  const pixelCount = rgba.length / 4;
  const occlusion = new Uint8Array(pixelCount);
  const roughness = new Uint8Array(pixelCount);
  const metallic = new Uint8Array(pixelCount);

  for (let i = 0; i < pixelCount; i++) {
    const base = i * 4;
    occlusion[i] = rgba[base]!;
    roughness[i] = rgba[base + 1]!;
    metallic[i] = rgba[base + 2]!;
  }

  return { occlusion, roughness, metallic };
}

/**
 * Assemble une `THREE.DataTexture` ORM à partir des canaux séparés
 * R = occlusion, G = rugosité, B = métal.
 */
export function packOrmDataTexture(
  occlusion: Uint8Array,
  roughness: Uint8Array,
  metallic: Uint8Array,
  width: number,
  height: number,
): THREE.DataTexture {
  const pixelCount = width * height;
  if (
    occlusion.length !== pixelCount ||
    roughness.length !== pixelCount ||
    metallic.length !== pixelCount
  ) {
    throw new Error(
      `Chaque canal ORM doit avoir une longueur égale à width × height (${pixelCount}).`,
    );
  }

  const data = new Uint8Array(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const base = i * 4;
    data[base] = occlusion[i]!;
    data[base + 1] = roughness[i]!;
    data[base + 2] = metallic[i]!;
    data[base + 3] = 255;
  }

  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  texture.colorSpace = THREE.NoColorSpace;
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Crée de façon synchrone le matériau PBR avec ses valeurs `fallback` (couleur linéaire,
 * rugosité, métallicité) avant ou en l'absence de textures externes.
 */
export function createFallbackPbrMaterial(
  def: MaterialDef | null,
  options: PbrMaterialOptions = {},
): THREE.MeshStandardMaterial {
  const color = new THREE.Color();
  if (def) {
    color.setRGB(
      def.fallback.baseColor[0],
      def.fallback.baseColor[1],
      def.fallback.baseColor[2],
      THREE.LinearSRGBColorSpace,
    );
  } else {
    color.setRGB(0.65, 0.65, 0.65, THREE.LinearSRGBColorSpace);
  }

  const material = new THREE.MeshStandardMaterial({
    name: options.slotName ?? def?.id ?? "pbr-default",
    color,
    roughness: def ? def.fallback.roughness : 0.85,
    metalness: def ? def.fallback.metallic : 0.05,
    wireframe: options.wireframe ?? false,
    // Cartes de feuillage : les deux faces (`doubleSided`).
    side: def?.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
  });

  material.userData = {
    materialId: def?.id ?? null,
    pbrClass: def?.pbrClass ?? null,
    slot: options.slotName ?? null,
    tintable: options.tintable ?? false,
    tilingM: def?.tilingM ?? 1,
    uvMode: options.uvMode ?? "metric",
    ormChannels: ORM_CHANNELS,
  };

  return material;
}

function defaultLoadTexture(url: string): Promise<THREE.Texture> {
  const loader = new THREE.TextureLoader();
  return loader.loadAsync(url);
}

/**
 * Lie une texture ORM (R = occlusion, G = rugosité, B = métal) sur un `THREE.MeshStandardMaterial`.
 */
export function bindOrmTextureToMaterial(
  material: THREE.MeshStandardMaterial,
  ormTexture: THREE.Texture,
  tilingM: number,
): void {
  configurePbrTexture(ormTexture, tilingM, THREE.NoColorSpace);
  material.aoMap = ormTexture;
  material.aoMapIntensity = 1.0;
  material.roughnessMap = ormTexture;
  material.roughness = 1.0;
  material.metalnessMap = ormTexture;
  material.metalness = 1.0;
  material.needsUpdate = true;
}

/**
 * Charge et lie les textures déclarées dans `MaterialDef.maps` sur un `THREE.MeshStandardMaterial` :
 *  - `baseColor` -> `map` (sRGB)
 *  - `normal`    -> `normalMap` (linéaire, OpenGL +Y)
 *  - `orm`       -> `aoMap` (R), `roughnessMap` (G), `metalnessMap` (B) (linéaire)
 *  - `height`    -> `bumpMap` et `displacementMap` (linéaire)
 *  - `emissive`  -> `emissiveMap` (sRGB)
 */
export async function applyMaterialDefMaps(
  material: THREE.MeshStandardMaterial,
  def: MaterialDef,
  options: PbrMaterialOptions = {},
): Promise<THREE.MeshStandardMaterial> {
  const baseUrl = options.baseUrl ?? "";
  const loadTexture = options.textureLoader ?? defaultLoadTexture;
  const { maps } = def;
  // Atlas : une seule pose de la texture, bords serrés (aucune répétition ni bavure au filtrage).
  const atlas = options.uvMode === "atlas";
  const tilingM = atlas ? 1 : def.tilingM;
  const clampIfAtlas = (tex: THREE.Texture) => {
    if (atlas) {
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
    }
  };

  const tasks: Promise<void>[] = [];

  if (maps.baseColor) {
    const url = resolveCatalogUri(baseUrl, maps.baseColor);
    tasks.push(
      Promise.resolve(loadTexture(url)).then((tex) => {
        configurePbrTexture(tex, tilingM, THREE.SRGBColorSpace);
        clampIfAtlas(tex);
        material.map = tex;
        material.color.setRGB(1, 1, 1, THREE.LinearSRGBColorSpace);
        // `alphaMode` « mask » : découpe nette au seuil, seulement avec la texture (le contrat
        // garde le secours opaque).
        if (def.alphaMode === "mask") {
          material.alphaTest = def.alphaCutoff;
          material.transparent = false;
        }
      }),
    );
  }

  if (maps.normal) {
    const url = resolveCatalogUri(baseUrl, maps.normal);
    tasks.push(
      Promise.resolve(loadTexture(url)).then((tex) => {
        configurePbrTexture(tex, tilingM, THREE.NoColorSpace);
        clampIfAtlas(tex);
        material.normalMap = tex;
        material.normalMapType = THREE.TangentSpaceNormalMap;
      }),
    );
  }

  if (maps.orm) {
    const url = resolveCatalogUri(baseUrl, maps.orm);
    tasks.push(
      Promise.resolve(loadTexture(url)).then((tex) => {
        bindOrmTextureToMaterial(material, tex, tilingM);
      }),
    );
  }

  if (maps.height) {
    const url = resolveCatalogUri(baseUrl, maps.height);
    tasks.push(
      Promise.resolve(loadTexture(url)).then((tex) => {
        configurePbrTexture(tex, tilingM, THREE.NoColorSpace);
        material.bumpMap = tex;
        material.displacementMap = tex;
        material.displacementScale = 0.05;
      }),
    );
  }

  if (maps.emissive) {
    const url = resolveCatalogUri(baseUrl, maps.emissive);
    tasks.push(
      Promise.resolve(loadTexture(url)).then((tex) => {
        configurePbrTexture(tex, tilingM, THREE.SRGBColorSpace);
        material.emissiveMap = tex;
        material.emissive.setRGB(1, 1, 1, THREE.LinearSRGBColorSpace);
        material.emissiveIntensity = 1.0;
      }),
    );
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);
    material.needsUpdate = true;
  }

  return material;
}

/**
 * Construit un `THREE.MeshStandardMaterial` complet (fallback + textures éventuelles)
 * à partir d'un `MaterialDef`.
 */
export async function createPbrMaterial(
  def: MaterialDef | null,
  options: PbrMaterialOptions = {},
): Promise<THREE.MeshStandardMaterial> {
  const material = createFallbackPbrMaterial(def, options);
  if (def) {
    await applyMaterialDefMaps(material, def, options);
  }
  return material;
}

/**
 * Construit la table `slot -> MeshStandardMaterial` pour tous les emplacements `materialSlots`
 * d'un `AssetManifest`.
 */
export async function buildAssetSlotMaterials(
  asset: Pick<AssetManifest, "id" | "materialSlots">,
  materials: Record<string, MaterialDef>,
  options: PbrMaterialOptions = {},
): Promise<Map<string, THREE.MeshStandardMaterial>> {
  const result = new Map<string, THREE.MeshStandardMaterial>();

  await Promise.all(
    asset.materialSlots.map(async (slot) => {
      const def = resolveSlotMaterialDef(slot, materials, options.slotOverrides);
      const mat = await createPbrMaterial(def, {
        ...options,
        slotName: slot.slot,
        tintable: slot.tintable,
        uvMode: slot.uvMode,
      });
      result.set(slot.slot, mat);
    }),
  );

  return result;
}

/**
 * Construit de manière synchrone la table `slot -> MeshStandardMaterial` avec les couleurs fallback,
 * et lance en arrière-plan le chargement des textures PBR éventuelles.
 */
export function buildAssetSlotFallbackMaterials(
  asset: Pick<AssetManifest, "id" | "materialSlots">,
  materials: Record<string, MaterialDef>,
  options: PbrMaterialOptions = {},
): Map<string, THREE.MeshStandardMaterial> {
  const result = new Map<string, THREE.MeshStandardMaterial>();

  for (const slot of asset.materialSlots) {
    const def = resolveSlotMaterialDef(slot, materials, options.slotOverrides);
    const mat = createFallbackPbrMaterial(def, {
      ...options,
      slotName: slot.slot,
      tintable: slot.tintable,
      uvMode: slot.uvMode,
    });
    result.set(slot.slot, mat);
  }

  return result;
}

/**
 * Lie les matériaux résolus par emplacement (`MaterialSlot.slot`) aux maillages d'une scène GLB.
 * Si un maillage possède un attribut `uv` mais pas `uv1`, copie la référence `uv` vers `uv1`
 * pour garantir la compatibilité avec `aoMap`.
 */
export function bindMaterialsToScene(
  root: THREE.Object3D,
  slotMaterials: ReadonlyMap<string, THREE.MeshStandardMaterial>,
  fallbackMaterial?: THREE.MeshStandardMaterial,
): void {
  const firstSlotMaterial = slotMaterials.values().next().value as
    | THREE.MeshStandardMaterial
    | undefined;
  const defaultMat =
    fallbackMaterial ??
    firstSlotMaterial ??
    createFallbackPbrMaterial(null);

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) {
      return;
    }

    const geometry = obj.geometry as THREE.BufferGeometry | undefined;
    if (geometry) {
      const uv = geometry.getAttribute("uv");
      if (uv && !geometry.getAttribute("uv1")) {
        geometry.setAttribute("uv1", uv);
      }
    }

    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map((mat) => {
        const slotName = mat?.name ?? "";
        return slotMaterials.get(slotName) ?? defaultMat;
      });
    } else {
      const slotName = obj.material?.name ?? "";
      obj.material = slotMaterials.get(slotName) ?? defaultMat;
    }
  });
}

/**
 * Libère proprement un `THREE.MeshStandardMaterial` ainsi que ses textures PBR associées.
 */
export function disposePbrMaterial(material: THREE.MeshStandardMaterial): void {
  const textures = new Set<THREE.Texture>();
  if (material.map) textures.add(material.map);
  if (material.normalMap) textures.add(material.normalMap);
  if (material.aoMap) textures.add(material.aoMap);
  if (material.roughnessMap) textures.add(material.roughnessMap);
  if (material.metalnessMap) textures.add(material.metalnessMap);
  if (material.bumpMap) textures.add(material.bumpMap);
  if (material.displacementMap) textures.add(material.displacementMap);
  if (material.emissiveMap) textures.add(material.emissiveMap);

  for (const tex of textures) {
    tex.dispose();
  }
  material.dispose();
}
