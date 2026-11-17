import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import type {
  AssetManifest,
  InstanceBatch,
  LodLevel,
  MaterialDef,
} from "@terraloom/contracts";
import {
  computeBatchMaxScreenHeight,
  resolveAvailableLod,
  selectLodForScreenHeight,
  sortLodLevels,
  type LodSelection,
  type SelectLodOptions,
} from "./lod";
import {
  bindMaterialsToScene,
  buildAssetSlotMaterials,
  createFallbackPbrMaterial,
  disposePbrMaterial,
  resolveCatalogUri,
  type PbrMaterialOptions,
  type TextureLoaderFn,
} from "./pbr-materials";

export type BinaryFetcherFn = (url: string) => Promise<ArrayBuffer>;

export interface LoadedLodAsset {
  assetId: string;
  level: number;
  uri: string;
  resolvedUrl: string;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial | THREE.MeshStandardMaterial[];
  slotMaterials: Map<string, THREE.MeshStandardMaterial>;
  scene: THREE.Group;
  triangleCount: number;
}

export interface AssetLoaderOptions {
  baseUrl?: string;
  materials?: Record<string, MaterialDef>;
  wireframe?: boolean;
  slotOverrides?: Record<string, string>;
  binaryFetcher?: BinaryFetcherFn;
  textureLoader?: TextureLoaderFn;
  selectLodOptions?: SelectLodOptions;
}

async function defaultBinaryFetcher(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Échec du chargement GLB (${response.status} ${response.statusText}) : ${url}`,
    );
  }
  return response.arrayBuffer();
}

/**
 * Parse un tampon binaire `.glb` (glTF 2.0) en scène Three.js via `GLTFLoader`.
 */
export function parseGlbArrayBuffer(
  buffer: ArrayBuffer,
  resourcePath = "",
): Promise<GLTF> {
  const loader = new GLTFLoader();
  return new Promise<GLTF>((resolve, reject) => {
    loader.parse(
      buffer,
      resourcePath,
      (gltf) => resolve(gltf),
      (err) =>
        reject(
          err instanceof Error
            ? err
            : new Error(`Erreur de parsing GLB : ${String(err)}`),
        ),
    );
  });
}

function countGeometryTriangles(geometry: THREE.BufferGeometry): number {
  const index = geometry.getIndex();
  if (index) {
    return Math.floor(index.count / 3);
  }
  const pos = geometry.getAttribute("position");
  return pos ? Math.floor(pos.count / 3) : 0;
}

/**
 * Extrait et fusionne les maillages d'une scène GLB en une seule `BufferGeometry`
 * compatible `THREE.InstancedMesh`, en conservant les groupes de matériaux (`materialSlots`).
 */
export function extractInstancedGeometryAndMaterials(
  scene: THREE.Object3D,
  asset: Pick<AssetManifest, "id" | "materialSlots">,
  slotMaterials: Map<string, THREE.MeshStandardMaterial>,
  wireframe = false,
): {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial | THREE.MeshStandardMaterial[];
  triangleCount: number;
} {
  scene.updateMatrixWorld(true);

  const fallbackMat =
    (slotMaterials.values().next().value as
      | THREE.MeshStandardMaterial
      | undefined) ?? createFallbackPbrMaterial(null, { wireframe });

  interface SubMeshEntry {
    geometry: THREE.BufferGeometry;
    material: THREE.MeshStandardMaterial;
  }

  const subMeshes: SubMeshEntry[] = [];

  scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) {
      return;
    }
    const srcGeo = obj.geometry as THREE.BufferGeometry | undefined;
    if (!srcGeo || !srcGeo.getAttribute("position")) {
      return;
    }

    const cloned = srcGeo.clone();
    cloned.applyMatrix4(obj.matrixWorld);

    if (!cloned.getAttribute("normal")) {
      cloned.computeVertexNormals();
    }

    const rawMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const matName = rawMat?.name ?? "";
    const resolvedMat =
      slotMaterials.get(matName) ??
      (asset.materialSlots[subMeshes.length]
        ? slotMaterials.get(asset.materialSlots[subMeshes.length]!.slot)
        : undefined) ??
      fallbackMat;

    subMeshes.push({
      geometry: cloned,
      material: resolvedMat,
    });
  });

  if (subMeshes.length === 0) {
    throw new Error(`Le GLB de l'asset "${asset.id}" ne contient aucun maillage.`);
  }

  if (subMeshes.length === 1) {
    const only = subMeshes[0]!;
    const uv = only.geometry.getAttribute("uv");
    if (uv && !only.geometry.getAttribute("uv1")) {
      only.geometry.setAttribute("uv1", uv);
    }
    only.geometry.name = `glb:${asset.id}`;
    only.geometry.computeBoundingBox();
    only.geometry.computeBoundingSphere();

    return {
      geometry: only.geometry,
      material: only.material,
      triangleCount: countGeometryTriangles(only.geometry),
    };
  }

  let totalVertices = 0;
  let totalIndices = 0;
  let hasUv = false;

  for (const sub of subMeshes) {
    const pos = sub.geometry.getAttribute("position");
    const idx = sub.geometry.getIndex();
    totalVertices += pos.count;
    totalIndices += idx ? idx.count : pos.count;
    if (sub.geometry.getAttribute("uv")) {
      hasUv = true;
    }
  }

  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);
  const uvs = hasUv ? new Float32Array(totalVertices * 2) : null;
  const indices = new Uint32Array(totalIndices);

  const materialsList: THREE.MeshStandardMaterial[] = [];
  const merged = new THREE.BufferGeometry();

  let vertexOffset = 0;
  let indexOffset = 0;

  try {
    for (const sub of subMeshes) {
      const pos = sub.geometry.getAttribute("position") as THREE.BufferAttribute;
      const norm = sub.geometry.getAttribute("normal") as THREE.BufferAttribute;
      const uv = sub.geometry.getAttribute("uv") as
        | THREE.BufferAttribute
        | undefined;
      const count = pos.count;

      for (let i = 0; i < count; i++) {
        const dst3 = (vertexOffset + i) * 3;
        positions[dst3] = pos.getX(i);
        positions[dst3 + 1] = pos.getY(i);
        positions[dst3 + 2] = pos.getZ(i);

        normals[dst3] = norm.getX(i);
        normals[dst3 + 1] = norm.getY(i);
        normals[dst3 + 2] = norm.getZ(i);

        if (uvs && uv) {
          const dst2 = (vertexOffset + i) * 2;
          uvs[dst2] = uv.getX(i);
          uvs[dst2 + 1] = uv.getY(i);
        }
      }

      const idx = sub.geometry.getIndex();
      const subIndexCount = idx ? idx.count : count;
      if (idx) {
        for (let i = 0; i < idx.count; i++) {
          indices[indexOffset + i] = idx.getX(i) + vertexOffset;
        }
      } else {
        for (let i = 0; i < count; i++) {
          indices[indexOffset + i] = vertexOffset + i;
        }
      }

      let matIndex = materialsList.indexOf(sub.material);
      if (matIndex === -1) {
        matIndex = materialsList.length;
        materialsList.push(sub.material);
      }

      merged.addGroup(indexOffset, subIndexCount, matIndex);

      vertexOffset += count;
      indexOffset += subIndexCount;
    }
  } finally {
    for (const sub of subMeshes) {
      sub.geometry.dispose();
    }
  }

  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  if (uvs) {
    const uvAttr = new THREE.BufferAttribute(uvs, 2);
    merged.setAttribute("uv", uvAttr);
    merged.setAttribute("uv1", uvAttr);
  }
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  merged.name = `glb:${asset.id}`;
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  return {
    geometry: merged,
    material: materialsList.length === 1 ? materialsList[0]! : materialsList,
    triangleCount: Math.floor(totalIndices / 3),
  };
}

/**
 * Charge un niveau de LOD GLB depuis `resolveCatalogUri(baseUrl, lod.uri)` et lie ses
 * emplacements matériaux (`asset.materialSlots`) aux définitions `MaterialDef` de la palette.
 */
export async function loadAssetLodGlb(
  asset: AssetManifest,
  lod: LodLevel,
  options: AssetLoaderOptions = {},
): Promise<LoadedLodAsset> {
  const baseUrl = options.baseUrl ?? "";
  const resolvedUrl = resolveCatalogUri(baseUrl, lod.uri);
  const fetcher = options.binaryFetcher ?? defaultBinaryFetcher;

  const pbrOptions: PbrMaterialOptions = {
    baseUrl,
    wireframe: options.wireframe,
    slotOverrides: options.slotOverrides,
    textureLoader: options.textureLoader,
  };

  const [buffer, slotMaterials] = await Promise.all([
    fetcher(resolvedUrl),
    buildAssetSlotMaterials(asset, options.materials ?? {}, pbrOptions),
  ]);

  const gltf = await parseGlbArrayBuffer(buffer);
  bindMaterialsToScene(gltf.scene, slotMaterials);

  const { geometry, material, triangleCount } =
    extractInstancedGeometryAndMaterials(
      gltf.scene,
      asset,
      slotMaterials,
      options.wireframe ?? false,
    );
  geometry.name = `glb:${asset.id}:lod${lod.level}`;

  return {
    assetId: asset.id,
    level: lod.level,
    uri: lod.uri,
    resolvedUrl,
    geometry,
    material,
    slotMaterials,
    scene: gltf.scene,
    triangleCount,
  };
}

export interface BatchLodBinding {
  batch: InstanceBatch;
  asset: AssetManifest;
  mesh: THREE.InstancedMesh;
  proxyGeometry: THREE.BufferGeometry;
  proxyMaterial: THREE.Material;
  activeSelection: LodSelection;
}

/**
 * Contrôleur de chargement GLB asynchrone et de commutation de LOD pour un ensemble de lots
 * `InstancedMesh`.
 *
 * - Si `asset.lods` est vide (`[]`), le lot conserve son proxy sans déclencher aucun chargement.
 * - Si `asset.lods` n'est pas vide, le proxy sert de placeholder initial, puis est remplacé dès
 *   l'arrivée du GLB chargé depuis `palette.baseUrl + uri`.
 * - Les changements de distance caméra / `screenHeight` basculent dynamiquement entre niveaux de LOD
 *   selon `minScreenHeight` (et reviennent au proxy en dernier recours).
 */
export class InstancedAssetLodController {
  private readonly bindings: BatchLodBinding[] = [];
  private readonly loadedCache = new Map<string, LoadedLodAsset>();
  private readonly pendingLoads = new Map<string, Promise<LoadedLodAsset>>();
  private readonly loadedLevelsByAsset = new Map<string, Set<number>>();
  private readonly options: AssetLoaderOptions;
  private disposed = false;

  constructor(
    batches: readonly InstanceBatch[],
    meshes: readonly THREE.InstancedMesh[],
    assets: Record<string, AssetManifest>,
    options: AssetLoaderOptions = {},
  ) {
    this.options = options;

    const count = Math.min(batches.length, meshes.length);
    for (let i = 0; i < count; i++) {
      const batch = batches[i]!;
      const mesh = meshes[i]!;
      const asset = assets[batch.assetId];
      if (!asset) {
        continue;
      }

      const proxyGeometry = mesh.geometry;
      const proxyMaterial = Array.isArray(mesh.material)
        ? mesh.material[0]!
        : mesh.material;

      mesh.userData = {
        ...mesh.userData,
        isProxy: true,
        activeLodLevel: null,
      };

      this.bindings.push({
        batch,
        asset,
        mesh,
        proxyGeometry,
        proxyMaterial,
        activeSelection: { kind: "proxy", level: null, lod: null },
      });
    }
  }

  private getCacheKey(assetId: string, level: number): string {
    return `${assetId}@lod${level}`;
  }

  private getLoadedLevels(assetId: string): Set<number> {
    let set = this.loadedLevelsByAsset.get(assetId);
    if (!set) {
      set = new Set<number>();
      this.loadedLevelsByAsset.set(assetId, set);
    }
    return set;
  }

  /**
   * Charge (ou récupère du cache) un niveau de LOD précis d'un `AssetManifest`.
   */
  public loadLod(asset: AssetManifest, lod: LodLevel): Promise<LoadedLodAsset> {
    const key = this.getCacheKey(asset.id, lod.level);
    const cached = this.loadedCache.get(key);
    if (cached) {
      return Promise.resolve(cached);
    }

    const existing = this.pendingLoads.get(key);
    if (existing) {
      return existing;
    }

    const promise = loadAssetLodGlb(asset, lod, this.options)
      .then((loaded) => {
        this.pendingLoads.delete(key);
        if (this.disposed) {
          this.disposeLoadedEntry(loaded);
          return loaded;
        }
        this.loadedCache.set(key, loaded);
        this.getLoadedLevels(asset.id).add(lod.level);
        return loaded;
      })
      .catch((err) => {
        this.pendingLoads.delete(key);
        throw err;
      });

    this.pendingLoads.set(key, promise);
    return promise;
  }

  private applySelectionToBinding(
    binding: BatchLodBinding,
    selection: LodSelection,
  ): void {
    if (this.disposed) {
      return;
    }

    if (selection.kind === "proxy") {
      binding.mesh.geometry = binding.proxyGeometry;
      binding.mesh.material = binding.proxyMaterial;
      binding.mesh.userData = {
        ...binding.mesh.userData,
        isProxy: true,
        activeLodLevel: null,
      };
      binding.activeSelection = selection;
      return;
    }

    const loaded = this.loadedCache.get(
      this.getCacheKey(binding.asset.id, selection.level),
    );
    if (!loaded) {
      return;
    }

    binding.mesh.geometry = loaded.geometry;
    binding.mesh.material = loaded.material;
    binding.mesh.userData = {
      ...binding.mesh.userData,
      isProxy: false,
      activeLodLevel: loaded.level,
      activeLodUri: loaded.uri,
    };
    binding.activeSelection = selection;
  }

  /**
   * Précharge le premier niveau de LOD (`LOD0`) pour tous les assets utilisés ayant `lods.length > 0`,
   * et remplace immédiatement le proxy sur chaque `InstancedMesh` à l'arrivée du GLB.
   */
  public async preloadInitialLods(): Promise<void> {
    const tasks: Promise<void>[] = [];

    for (const binding of this.bindings) {
      const { asset } = binding;
      if (asset.lods.length === 0) {
        continue;
      }

      const primaryLod = sortLodLevels(asset.lods)[0]!;
      tasks.push(
        this.loadLod(asset, primaryLod).then(() => {
          if (this.disposed) {
            return;
          }
          // Si le lot est encore sur son proxy initial, on le remplace dès l'arrivée du GLB
          if (binding.activeSelection.kind === "proxy") {
            this.applySelectionToBinding(binding, {
              kind: "lod",
              level: primaryLod.level,
              lod: primaryLod,
            });
          }
        }),
      );
    }

    await Promise.all(tasks);
  }

  /**
   * Met à jour le LOD de tous les lots en fonction d'une hauteur d'écran relative explicite
   * `screenHeight` (`0..1+`). Charge à la volée le GLB requis et remplace le proxy / LOD précédent.
   */
  public async updateForScreenHeight(screenHeight: number): Promise<void> {
    const tasks: Promise<void>[] = [];

    for (const binding of this.bindings) {
      const { asset } = binding;
      if (asset.lods.length === 0) {
        continue;
      }

      const desired = selectLodForScreenHeight(
        asset.lods,
        screenHeight,
        this.options.selectLodOptions,
      );

      if (desired.kind === "proxy") {
        this.applySelectionToBinding(binding, desired);
        continue;
      }

      // Applique immédiatement le meilleur LOD déjà disponible (ou proxy en attendant)
      const available = resolveAvailableLod(
        asset.lods,
        screenHeight,
        this.getLoadedLevels(asset.id),
        this.options.selectLodOptions,
      );
      this.applySelectionToBinding(binding, available);

      // Si le LOD cible n'est pas encore en cache, on le charge puis on l'applique à l'arrivée
      if (!this.getLoadedLevels(asset.id).has(desired.level)) {
        tasks.push(
          this.loadLod(asset, desired.lod).then(() => {
            this.applySelectionToBinding(binding, desired);
          }),
        );
      }
    }

    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
  }

  /**
   * Met à jour le LOD de chaque lot selon la position de la caméra et son angle d'ouverture vertical.
   */
  public async updateForCamera(
    cameraPosition: THREE.Vector3 | readonly [number, number, number],
    verticalFovDeg = 50,
  ): Promise<void> {
    const tasks: Promise<void>[] = [];

    for (const binding of this.bindings) {
      const { asset, batch } = binding;
      if (asset.lods.length === 0) {
        continue;
      }

      const screenHeight = computeBatchMaxScreenHeight(
        batch,
        asset,
        cameraPosition,
        verticalFovDeg,
      );

      const desired = selectLodForScreenHeight(
        asset.lods,
        screenHeight,
        this.options.selectLodOptions,
      );

      if (desired.kind === "proxy") {
        this.applySelectionToBinding(binding, desired);
        continue;
      }

      const available = resolveAvailableLod(
        asset.lods,
        screenHeight,
        this.getLoadedLevels(asset.id),
        this.options.selectLodOptions,
      );
      this.applySelectionToBinding(binding, available);

      if (!this.getLoadedLevels(asset.id).has(desired.level)) {
        tasks.push(
          this.loadLod(asset, desired.lod).then(() => {
            this.applySelectionToBinding(binding, desired);
          }),
        );
      }
    }

    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
  }

  public getBindings(): readonly BatchLodBinding[] {
    return this.bindings;
  }

  private disposeLoadedEntry(entry: LoadedLodAsset): void {
    entry.geometry.dispose();
    for (const mat of entry.slotMaterials.values()) {
      disposePbrMaterial(mat);
    }
    entry.slotMaterials.clear();
  }

  public dispose(): void {
    this.disposed = true;
    for (const entry of this.loadedCache.values()) {
      this.disposeLoadedEntry(entry);
    }
    this.loadedCache.clear();
    this.pendingLoads.clear();
    this.loadedLevelsByAsset.clear();
  }
}

/**
 * Construit un tampon binaire glTF 2.0 (`.glb`) minimal et valide contenant un maillage indexé
 * (`POSITION`, `NORMAL`, `TEXCOORD_0`) et un matériau nommé `materialSlotName`.
 * Utile pour les tests et pour générer des ressources `.glb` locales de test.
 */
export function buildMinimalGlbBuffer(options: {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
  materialSlotName?: string;
  meshName?: string;
}): ArrayBuffer {
  const {
    positions,
    normals,
    uvs,
    indices,
    materialSlotName = "walls",
    meshName = "terraloom_mesh",
  } = options;

  const vertexCount = positions.length / 3;
  if (normals.length !== vertexCount * 3 || uvs.length !== vertexCount * 2) {
    throw new Error("Dimensions incohérentes des attributs de sommets GLB.");
  }

  const minPos: [number, number, number] = [Infinity, Infinity, Infinity];
  const maxPos: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3]!;
    const y = positions[i * 3 + 1]!;
    const z = positions[i * 3 + 2]!;
    if (x < minPos[0]) minPos[0] = x;
    if (y < minPos[1]) minPos[1] = y;
    if (z < minPos[2]) minPos[2] = z;
    if (x > maxPos[0]) maxPos[0] = x;
    if (y > maxPos[1]) maxPos[1] = y;
    if (z > maxPos[2]) maxPos[2] = z;
  }

  const posBytes = positions.byteLength;
  const normBytes = normals.byteLength;
  const uvBytes = uvs.byteLength;
  const idxBytes = indices.byteLength;
  const rawBinLength = posBytes + normBytes + uvBytes + idxBytes;
  const paddedBinLength = (rawBinLength + 3) & ~3;

  const binBuffer = new ArrayBuffer(paddedBinLength);
  const binView = new Uint8Array(binBuffer);
  binView.set(
    new Uint8Array(positions.buffer, positions.byteOffset, posBytes),
    0,
  );
  binView.set(
    new Uint8Array(normals.buffer, normals.byteOffset, normBytes),
    posBytes,
  );
  binView.set(
    new Uint8Array(uvs.buffer, uvs.byteOffset, uvBytes),
    posBytes + normBytes,
  );
  binView.set(
    new Uint8Array(indices.buffer, indices.byteOffset, idxBytes),
    posBytes + normBytes + uvBytes,
  );

  const gltfJson = {
    asset: { version: "2.0", generator: "terraloom-glb-builder" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: meshName, mesh: 0 }],
    materials: [
      {
        name: materialSlotName,
        pbrMetallicRoughness: {
          baseColorFactor: [1, 1, 1, 1],
          metallicFactor: 0,
          roughnessFactor: 0.9,
        },
      },
    ],
    meshes: [
      {
        name: meshName,
        primitives: [
          {
            attributes: {
              POSITION: 0,
              NORMAL: 1,
              TEXCOORD_0: 2,
            },
            indices: 3,
            material: 0,
          },
        ],
      },
    ],
    buffers: [{ byteLength: paddedBinLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes, byteLength: normBytes, target: 34962 },
      {
        buffer: 0,
        byteOffset: posBytes + normBytes,
        byteLength: uvBytes,
        target: 34962,
      },
      {
        buffer: 0,
        byteOffset: posBytes + normBytes + uvBytes,
        byteLength: idxBytes,
        target: 34963,
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: vertexCount,
        type: "VEC3",
        min: minPos,
        max: maxPos,
      },
      {
        bufferView: 1,
        componentType: 5126,
        count: vertexCount,
        type: "VEC3",
      },
      {
        bufferView: 2,
        componentType: 5126,
        count: vertexCount,
        type: "VEC2",
      },
      {
        bufferView: 3,
        componentType: 5123,
        count: indices.length,
        type: "SCALAR",
      },
    ],
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltfJson));
  const paddedJsonLength = (jsonBytes.byteLength + 3) & ~3;
  const jsonChunkData = new Uint8Array(paddedJsonLength);
  jsonChunkData.fill(0x20); // remplissage avec des espaces ASCII selon la spec glTF 2.0
  jsonChunkData.set(jsonBytes, 0);

  const totalLength = 12 + 8 + paddedJsonLength + 8 + paddedBinLength;
  const glb = new ArrayBuffer(totalLength);
  const view = new DataView(glb);
  const bytes = new Uint8Array(glb);

  // En-tête GLB (12 octets)
  view.setUint32(0, 0x46546c67, true); // "glTF"
  view.setUint32(4, 2, true); // version 2
  view.setUint32(8, totalLength, true);

  // Chunk 0 : JSON
  view.setUint32(12, paddedJsonLength, true);
  view.setUint32(16, 0x4e4f534a, true); // "JSON"
  bytes.set(jsonChunkData, 20);

  // Chunk 1 : BIN
  const binChunkOffset = 20 + paddedJsonLength;
  view.setUint32(binChunkOffset, paddedBinLength, true);
  view.setUint32(binChunkOffset + 4, 0x004e4942, true); // "BIN\0"
  bytes.set(binView, binChunkOffset + 8);

  return glb;
}
