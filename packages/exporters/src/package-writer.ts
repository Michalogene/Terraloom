/**
 * Écriture du World Package (jalon C11) : `WorldSolution` -> fichiers conformes à
 * `WorldPackageManifestSchema` (voir packages/contracts/src/package.ts et ARCHITECTURE.md §5).
 *
 *   world.json                     manifeste (JSON lisible, déterministe)
 *   LISEZMOI.txt                   mode d'emploi court, selon le moteur visé
 *   terrain/height.r16             hauteurs uint16 LE, resolution², ligne 0 = bord Nord
 *   terrain/splat_N.png            poids des couches 4N..4N+3 en RGBA (canaux inutilisés à 0)
 *   terrain/cover_0.png            densités du couvert de sol, RGBA = COVER_CHANNELS (format 2.1, s'il y en a)
 *   terrain/masks_N.png            masques du relief, canaux 4N..4N+3 de TERRAIN_MASK_CHANNELS (format 2.2, s'il y en a)
 *   instances/chunk_X_Z.bin        transforms TRS_F32_10 LE de tous les lots du chunk, puis leurs teintes
 *   assets/<id>/lodN.<ext>         maillages, si `embedAssets` (sinon URL absolues du CDN)
 *   materials/<id>/<carte>.<ext>   textures PBR, si `embedAssets` (sinon URL absolues du CDN)
 *
 * Le format est le même pour les quatre cibles : les conversions d'axes et d'unités sont faites
 * par les importeurs (C12–C14), depuis l'espace canonique rappelé dans `manifest.space`.
 * La cible ne change que `LISEZMOI.txt`.
 *
 * Garanties : mêmes entrées => mêmes octets (aucune date, aucun ordre dépendant de l'exécution) ;
 * transforms et teintes recopiés au bit près ; aucune API propre à Node (Web Worker compatible).
 * Seul `embedAssets: true` fait des E/S, par le téléchargeur fourni (par défaut `fetch`).
 */
import {
  CONTRACTS_VERSION,
  ExportTargetSchema,
  INSTANCE_LAYOUT,
  INSTANCE_STRIDE,
  TERRAIN_MASK_CHANNELS,
  WORLD_PACKAGE_FORMAT,
  WORLD_PACKAGE_FORMAT_VERSION,
  WORLD_PACKAGE_MANIFEST_NAME,
  countInstances,
  type Aabb,
  type AssetManifest,
  type ExportOptions,
  type ExportTarget,
  type ExportedFile,
  type InstanceBatch,
  type MaterialDef,
  type PackageAsset,
  type PackageBuffer,
  type PackageInstanceBatch,
  type WorldExporter,
  type WorldPackageManifest,
  type WorldSolution,
} from "@terraloom/contracts";
import { sha256Hex } from "@terraloom/world-solver";
import { assertSafePath, compareCodeUnits, concatBytes, float32ToLeBytes, isAbsoluteUrl, joinUrl, stringifyJson, uriExtension, utf8Encode } from "./bytes";
import { WorldPackageError, throwIfAborted } from "./errors";
import { encodePng } from "./png";
import { encodeR16, r16Range } from "./r16";

export const EXPORTER_NAME = "@terraloom/exporters";
export const EXPORTERS_VERSION = "0.1.0";

// ---------- chemins du paquet ----------

/** Écriture d'un indice de chunk dans un nom de fichier ou un slug (« m3 » pour −3). */
function chunkLabel(n: number): string {
  return n < 0 ? `m${-n}` : `${n}`;
}

export const PACKAGE_PATHS = {
  manifest: WORLD_PACKAGE_MANIFEST_NAME,
  readme: "LISEZMOI.txt",
  heightmap: "terrain/height.r16",
  splatmap: (group: number) => `terrain/splat_${group}.png`,
  cover: "terrain/cover_0.png",
  masks: (group: number) => `terrain/masks_${group}.png`,
  chunk: (cx: number, cz: number) => `instances/chunk_${chunkLabel(cx)}_${chunkLabel(cz)}.bin`,
  lod: (assetId: string, level: number, ext: string) => `assets/${assetId}/lod${level}.${ext}`,
  collision: (assetId: string, ext: string) => `assets/${assetId}/collision.${ext}`,
  imposter: (assetId: string, map: "baseColor" | "normal", ext: string) => `assets/${assetId}/imposter_${map}.${ext}`,
  texture: (materialId: string, map: string, ext: string) => `materials/${materialId}/${map}.${ext}`,
} as const;

export const BUFFER_IDS = {
  heightmap: "terrain.height",
  splatmap: (group: number) => `terrain.splat_${group}`,
  cover: "terrain.cover_0",
  masks: (group: number) => `terrain.masks_${group}`,
  chunk: (cx: number, cz: number) => `instances.chunk_${chunkLabel(cx)}_${chunkLabel(cz)}`,
} as const;

/** Les cartes de `MaterialDef.maps`, dans l'ordre d'écriture. */
const MATERIAL_MAPS = ["baseColor", "normal", "orm", "height", "emissive", "opacity"] as const;

// ---------- configuration ----------

/** Télécharge une URL absolue et renvoie ses octets (erreur si le serveur ne répond pas 2xx). */
export type FetchBytes = (url: string, signal?: AbortSignal) => Promise<Uint8Array>;

export interface ExporterConfig {
  /** Téléchargeur utilisé quand `embedAssets` est vrai. Par défaut : `fetch` de l'environnement. */
  fetchBytes?: FetchBytes;
  /** Téléchargements simultanés au plus (6 par défaut). */
  fetchConcurrency?: number;
}

export interface BuiltWorldPackage {
  manifest: WorldPackageManifest;
  /** Fichiers du paquet, manifeste en premier, chemins relatifs à sa racine. */
  files: ExportedFile[];
}

async function defaultFetchBytes(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  const f = (globalThis as { fetch?: typeof fetch }).fetch;
  if (typeof f !== "function")
    throw new WorldPackageError("asset.no_fetcher", "embedAssets : aucun `fetch` dans cet environnement ; fournir `fetchBytes` à createExporter");
  const response = await f(url, signal ? { signal } : undefined);
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
  return new Uint8Array(await response.arrayBuffer());
}

// ---------- contrôle de la solution ----------

function invalid(message: string, path: string): WorldPackageError {
  return new WorldPackageError("solution.invalid", message, path);
}

function majorOf(version: string): number | null {
  const m = /^(\d+)\./.exec(version);
  return m ? Number(m[1]) : null;
}

/**
 * Vérifie ce dont l'écriture dépend (pas une validation Zod complète, qui reste dans les tests) :
 * version des contrats, tailles des tampons, nombres finis, assets présents dans la palette.
 */
function checkSolution(solution: WorldSolution): void {
  const major = majorOf(solution.contractsVersion);
  if (major === null) throw invalid(`contractsVersion illisible : « ${solution.contractsVersion} »`, "contractsVersion");
  if (major !== majorOf(CONTRACTS_VERSION))
    throw new WorldPackageError(
      "solution.contracts_mismatch",
      `solution écrite pour les contrats ${solution.contractsVersion}, exporteur en ${CONTRACTS_VERSION}`,
      "contractsVersion",
    );

  const t = solution.terrain;
  if (!Number.isInteger(t.resolution) || t.resolution < 3) throw invalid(`résolution de terrain invalide : ${t.resolution}`, "terrain.resolution");
  if (t.heights.length !== t.resolution * t.resolution) throw invalid("heights.length doit valoir resolution²", "terrain.heights");
  if (t.layers.length < 1 || t.layers.length > 8) throw invalid(`${t.layers.length} couches de sol (1 à 8 attendues)`, "terrain.layers");
  if (!Number.isInteger(t.splatResolution) || t.splatResolution < 2) throw invalid(`résolution de mélange invalide : ${t.splatResolution}`, "terrain.splatResolution");
  if (t.splat.length !== t.splatResolution * t.splatResolution * t.layers.length)
    throw invalid("splat.length doit valoir splatResolution² × layers.length", "terrain.splat");
  if (t.cover) {
    if (!Number.isInteger(t.cover.resolution) || t.cover.resolution < 2) throw invalid(`résolution du couvert invalide : ${t.cover.resolution}`, "terrain.cover.resolution");
    if (t.cover.density.length !== t.cover.resolution * t.cover.resolution * 4) throw invalid("cover.density.length doit valoir resolution² × 4", "terrain.cover.density");
  }
  if (t.masks) {
    if (t.masks.resolution !== t.resolution) throw invalid(`résolution des masques ${t.masks.resolution}, ${t.resolution} attendue`, "terrain.masks.resolution");
    if (t.masks.data.length !== t.resolution * t.resolution * TERRAIN_MASK_CHANNELS.length) throw invalid("masks.data.length doit valoir resolution² × 8", "terrain.masks.data");
  }

  solution.instances.forEach((b, i) => {
    const path = `instances[${i}]`;
    if (!Number.isInteger(b.count) || b.count < 1) throw invalid(`lot de ${b.count} instance(s)`, `${path}.count`);
    if (!Number.isInteger(b.chunk[0]) || !Number.isInteger(b.chunk[1])) throw invalid("coordonnées de chunk non entières", `${path}.chunk`);
    if (b.transforms.length !== b.count * INSTANCE_STRIDE) throw invalid("transforms.length doit valoir count × 10", `${path}.transforms`);
    if (b.tints && b.tints.length !== b.count * 4) throw invalid("tints.length doit valoir count × 4", `${path}.tints`);
    if (b.surface && b.surface.length !== b.count * 4) throw invalid("surface.length doit valoir count × 4", `${path}.surface`);
    for (let k = 0; k < b.transforms.length; k++)
      if (!Number.isFinite(b.transforms[k] as number))
        throw invalid(`transform non fini (${b.transforms[k]}) à l'instance ${Math.floor(k / INSTANCE_STRIDE)}`, `${path}.transforms`);
    if (!solution.palette.assets[b.assetId]) throw invalid(`asset « ${b.assetId} » absent de la palette`, `${path}.assetId`);
  });
}

// ---------- géométrie ----------

/**
 * Boîte englobante monde d'un lot : la boîte locale de l'asset, mise à l'échelle, tournée
 * (quaternion normalisé) et translatée, pour chaque instance. Calcul en double précision depuis
 * les flottants 32 bits du lot : la boîte contient exactement ce que le moteur affichera.
 */
export function batchWorldBounds(transforms: Float32Array, count: number, local: Aabb): Aabb {
  const cx = (local.min[0] + local.max[0]) / 2;
  const cy = (local.min[1] + local.max[1]) / 2;
  const cz = (local.min[2] + local.max[2]) / 2;
  const ex = (local.max[0] - local.min[0]) / 2;
  const ey = (local.max[1] - local.min[1]) / 2;
  const ez = (local.max[2] - local.min[2]) / 2;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    const o = i * INSTANCE_STRIDE;
    const px = transforms[o] as number, py = transforms[o + 1] as number, pz = transforms[o + 2] as number;
    const qx = transforms[o + 3] as number, qy = transforms[o + 4] as number, qz = transforms[o + 5] as number, qw = transforms[o + 6] as number;
    const sx = transforms[o + 7] as number, sy = transforms[o + 8] as number, sz = transforms[o + 9] as number;
    const n = qx * qx + qy * qy + qz * qz + qw * qw;
    const s = n > 0 ? 2 / n : 0;
    // Matrice de rotation (colonnes = images des axes locaux).
    const r00 = 1 - s * (qy * qy + qz * qz), r01 = s * (qx * qy - qz * qw), r02 = s * (qx * qz + qy * qw);
    const r10 = s * (qx * qy + qz * qw), r11 = 1 - s * (qx * qx + qz * qz), r12 = s * (qy * qz - qx * qw);
    const r20 = s * (qx * qz - qy * qw), r21 = s * (qy * qz + qx * qw), r22 = 1 - s * (qx * qx + qy * qy);
    const lx = sx * cx, ly = sy * cy, lz = sz * cz;
    const ax = Math.abs(sx) * ex, ay = Math.abs(sy) * ey, az = Math.abs(sz) * ez;
    const wx = px + r00 * lx + r01 * ly + r02 * lz;
    const wy = py + r10 * lx + r11 * ly + r12 * lz;
    const wz = pz + r20 * lx + r21 * ly + r22 * lz;
    const hx = Math.abs(r00) * ax + Math.abs(r01) * ay + Math.abs(r02) * az;
    const hy = Math.abs(r10) * ax + Math.abs(r11) * ay + Math.abs(r12) * az;
    const hz = Math.abs(r20) * ax + Math.abs(r21) * ay + Math.abs(r22) * az;
    if (wx - hx < min[0]) min[0] = wx - hx;
    if (wy - hy < min[1]) min[1] = wy - hy;
    if (wz - hz < min[2]) min[2] = wz - hz;
    if (wx + hx > max[0]) max[0] = wx + hx;
    if (wy + hy > max[1]) max[1] = wy + hy;
    if (wz + hz > max[2]) max[2] = wz + hz;
  }
  return { min, max };
}

// ---------- terrain ----------

/** Découpe la carte de mélange entrelacée en images RGBA de 4 couches (canaux sans couche à 0). */
export function splitSplat(splat: Uint8Array, splatResolution: number, layerCount: number): Array<{ layerIndices: number[]; rgba: Uint8Array }> {
  const texels = splatResolution * splatResolution;
  const groups: Array<{ layerIndices: number[]; rgba: Uint8Array }> = [];
  for (let first = 0; first < layerCount; first += 4) {
    const layerIndices: number[] = [];
    for (let k = first; k < Math.min(first + 4, layerCount); k++) layerIndices.push(k);
    const rgba = new Uint8Array(texels * 4);
    for (let t = 0; t < texels; t++)
      for (let c = 0; c < layerIndices.length; c++) rgba[t * 4 + c] = splat[t * layerCount + first + c] as number;
    groups.push({ layerIndices, rgba });
  }
  return groups;
}

// ---------- assets et matériaux ----------

interface FetchPlan {
  url: string;
  path: string;
  /** Empreinte annoncée par le catalogue, contrôlée après téléchargement. */
  expectedSha256: string | null;
  bytes: Uint8Array | null;
  sha256: string | null;
}

/** URL absolue d'une URI du catalogue, ou `null` si le catalogue n'a pas de fichiers (`baseUrl` vide). */
function resolveCatalogUri(baseUrl: string, uri: string): string | null {
  if (isAbsoluteUrl(uri)) return uri;
  if (baseUrl === "") return null;
  return joinUrl(baseUrl, uri);
}

async function mapLimit<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const item = items[next++] as T;
      await worker(item);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run));
}

function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";
}

/** Liaison emplacement -> matériau : le défaut de l'asset s'il est dans la palette, sinon le premier de même `pbrClass`. */
function bindMaterials(asset: AssetManifest, materials: readonly MaterialDef[], byId: ReadonlyMap<string, MaterialDef>): PackageAsset["materialBindings"] {
  const bindings: PackageAsset["materialBindings"] = [];
  for (const slot of asset.materialSlots) {
    let id = slot.defaultMaterialId && byId.has(slot.defaultMaterialId) ? slot.defaultMaterialId : null;
    if (!id) id = materials.find((m) => m.pbrClass === slot.pbrClass)?.id ?? null;
    if (id) bindings.push({ slot: slot.slot, materialId: id, uvMode: slot.uvMode });
  }
  return bindings;
}

type PackageUri = (uri: string, embeddedPath: (ext: string) => string, defaultExt: string, sha256: string | null) => string | null;

/**
 * Imposteur du paquet : mêmes règles que les LOD (URI embarquée ou absolue). Sans fichier pour
 * l'atlas baseColor (catalogue sans `baseUrl`), il n'y a pas d'imposteur ; une carte normale
 * introuvable est simplement omise.
 */
function packageImposter(a: AssetManifest, packageUri: PackageUri): PackageAsset["imposter"] {
  const imp = a.imposter;
  if (imp === null) return null;
  const baseColor = packageUri(imp.baseColor.uri, (ext) => PACKAGE_PATHS.imposter(a.id, "baseColor", ext), "png", imp.baseColor.sha256);
  if (baseColor === null) return null;
  const normalUri = imp.normal === null ? null : packageUri(imp.normal.uri, (ext) => PACKAGE_PATHS.imposter(a.id, "normal", ext), "png", imp.normal.sha256);
  return {
    kind: imp.kind,
    views: imp.views,
    columns: imp.columns,
    framePx: imp.framePx,
    sizeM: [imp.sizeM[0], imp.sizeM[1]],
    baseColor: { uri: baseColor, bytes: imp.baseColor.bytes, sha256: imp.baseColor.sha256 },
    normal: imp.normal === null || normalUri === null ? null : { uri: normalUri, bytes: imp.normal.bytes, sha256: imp.normal.sha256 },
    minScreenHeight: imp.minScreenHeight,
  };
}

// ---------- mode d'emploi ----------

const ENGINE_NOTES: Record<ExportTarget, string> = {
  godot:
    "Godot 4 : importer ce dossier avec l'addon Terraloom (addons/terraloom). L'espace canonique est celui de Godot (main droite, +Y haut, mètres) : aucune conversion d'axes.",
  unity:
    "Unity 6 : importer ce dossier avec le paquet com.terraloom.importer. Unity est main gauche : l'importeur inverse un axe horizontal, comme son importeur glTF.",
  unreal:
    "Unreal Engine 5 : importer ce dossier avec le script Python éditeur Terraloom. Unreal est main gauche, Z haut, en centimètres : l'importeur permute Y et Z et multiplie par 100.",
  generic:
    "Paquet générique : lire world.json, puis les tampons binaires qu'il référence. Tout est exprimé dans l'espace canonique décrit ci-dessous.",
};

function readmeText(target: ExportTarget, manifest: WorldPackageManifest): string {
  return [
    `World Package Terraloom (${WORLD_PACKAGE_FORMAT} ${WORLD_PACKAGE_FORMAT_VERSION}) — « ${manifest.world.title} »`,
    "",
    ENGINE_NOTES[target],
    "",
    "Espace canonique : main droite, +Y vers le haut, 1 unité = 1 mètre, Nord = -Z, Est = +X,",
    "origine au centre de la carte. Quaternions [x, y, z, w].",
    "",
    "Contenu :",
    "  world.json               manifeste (schéma WorldPackageManifest des contrats Terraloom)",
    `  terrain/height.r16       hauteurs uint16 little-endian, ${manifest.terrain.resolution}², première ligne = bord Nord,`,
    "                           h = minHeightM + q × (maxHeightM − minHeightM) / 65535",
    "  terrain/splat_N.png      poids 0..255 des couches 4N..4N+3 (RGBA, données linéaires : pas de sRGB)",
    ...(manifest.terrain.cover ? ["  terrain/cover_0.png      densité 0..255 du couvert de sol (RGBA : graminées, fougères, débris, mousse)"] : []),
    ...(manifest.terrain.masks
      ? manifest.terrain.masks.maps.map((m) => `  ${m.uri.padEnd(24)} masques du relief (RGBA : ${m.channels.join(", ")}), codage : decodeTerrainMask des contrats`)
      : []),
    "  instances/chunk_X_Z.bin  float32 little-endian, 10 par instance : position(3) quaternion(4) échelle(3),",
    "                           puis teintes RGBA8 ; positions des lots dans instanceBatches",
    "  assets/, materials/      maillages et textures embarqués (sinon URL absolues dans world.json)",
    "",
    `Monde : ${manifest.world.sizeM} m de côté, ${manifest.world.totalInstances} instances en ${manifest.instanceBatches.length} lots, graine ${manifest.world.seed}.`,
    "",
  ].join("\n");
}

// ---------- assemblage ----------

/**
 * Construit le World Package d'une solution : le manifeste (objet) et la liste des fichiers.
 * Lève `WorldPackageError` sur une solution incohérente ou un téléchargement en échec, et
 * l'`AbortError` du signal en cas d'annulation.
 */
export async function buildWorldPackage(
  solution: WorldSolution,
  target: ExportTarget,
  options: ExportOptions,
  config: ExporterConfig = {},
): Promise<BuiltWorldPackage> {
  const { signal } = options;
  throwIfAborted(signal);
  checkSolution(solution);

  const files: ExportedFile[] = [];
  const buffers: PackageBuffer[] = [];
  const addBuffer = (id: string, uri: string, data: Uint8Array) => {
    files.push({ path: uri, data });
    buffers.push({ id, uri, byteLength: data.length, sha256: sha256Hex(data) });
  };

  // ---- palette : assets et matériaux triés par id (indépendant de l'ordre des clés)
  const baseUrl = solution.palette.baseUrl;
  const materials = Object.keys(solution.palette.materials)
    .sort(compareCodeUnits)
    .map((id) => solution.palette.materials[id] as MaterialDef);
  const materialsById = new Map(materials.map((m) => [m.id, m]));
  const assetIds = Object.keys(solution.palette.assets).sort(compareCodeUnits);
  const assetIndex = new Map(assetIds.map((id, i) => [id, i]));

  const fetchPlans = new Map<string, FetchPlan>();
  /** Chemin du fichier embarqué pour une URL (le premier réservé l'emporte : un fichier par URL). */
  const embed = (url: string, path: string, expectedSha256: string | null): string => {
    const known = fetchPlans.get(url);
    if (known) return known.path;
    assertSafePath(path);
    fetchPlans.set(url, { url, path, expectedSha256, bytes: null, sha256: null });
    return path;
  };
  /** URI à écrire dans le manifeste pour une URI du catalogue, ou `null` (pas de fichier). */
  const packageUri = (uri: string, embeddedPath: (ext: string) => string, defaultExt: string, sha256: string | null): string | null => {
    const url = resolveCatalogUri(baseUrl, uri);
    if (url === null) return null;
    if (options.embedAssets) return embed(url, embeddedPath(uriExtension(url) ?? defaultExt), sha256);
    // Sans embarquement, seul un moteur sait télécharger l'URI : http(s) seulement. Une URI d'un autre
    // schéma (fichiers livrés avec le catalogue de départ, `terraloom-starter:`) n'existe que pour le
    // téléchargeur de l'hôte : l'asset garde ses formes proxy.
    return /^https?:\/\//i.test(url) ? url : null;
  };

  const assets: PackageAsset[] = assetIds.map((id) => {
    const a = solution.palette.assets[id] as AssetManifest;
    const lods: PackageAsset["lods"] = [];
    for (const lod of a.lods) {
      const uri = packageUri(lod.uri, (ext) => PACKAGE_PATHS.lod(a.id, lod.level, ext), "glb", lod.sha256);
      if (uri !== null) lods.push({ level: lod.level, uri, triangles: lod.triangles, minScreenHeight: lod.minScreenHeight, sha256: lod.sha256 });
    }
    const collisionUri = a.collision.uri === null ? null : packageUri(a.collision.uri, (ext) => PACKAGE_PATHS.collision(a.id, ext), "glb", null);
    return {
      id: a.id,
      lods,
      imposter: packageImposter(a, packageUri),
      collision: { type: a.collision.type, uri: collisionUri },
      bounds: { min: [...a.bounds.min], max: [...a.bounds.max] },
      proxy: a.proxy.map((p) => ({ primitive: p.primitive, size: [...p.size], offset: [...p.offset], color: [...p.color] })),
      materialBindings: bindMaterials(a, materials, materialsById),
      castShadows: a.castShadows,
    };
  });

  // Le paquet ne transporte que les cartes retenues (`maps`) : les versions complètes d'un catalogue
  // (`files`, contrats 2.1.0) sont choisies AVANT l'export, par l'hôte qui sait les télécharger.
  const packageMaterials: MaterialDef[] = materials.map(({ files: _files, ...m }) => {
    const maps = { ...m.maps };
    for (const key of MATERIAL_MAPS) {
      const uri = m.maps[key];
      if (uri === undefined) continue; // `opacity` est facultative (contrats 2.2.0)
      maps[key] = uri === null ? null : packageUri(uri, (ext) => PACKAGE_PATHS.texture(m.id, key, ext), "png", null);
    }
    return { ...m, maps, fallback: { ...m.fallback }, source: { ...m.source } };
  });

  // ---- téléchargements (embedAssets) : chemins réservés d'abord, donc indépendants de l'ordre d'arrivée
  if (fetchPlans.size > 0) {
    const fetchBytes = config.fetchBytes ?? defaultFetchBytes;
    const plans = [...fetchPlans.values()];
    await mapLimit(plans, config.fetchConcurrency ?? 6, async (plan) => {
      throwIfAborted(signal);
      let bytes: Uint8Array;
      try {
        bytes = await fetchBytes(plan.url, signal);
      } catch (cause) {
        if (isAbortError(cause) || cause instanceof WorldPackageError) throw cause;
        throw new WorldPackageError("asset.fetch_failed", `téléchargement impossible de ${plan.url} : ${(cause as Error)?.message ?? cause}`, plan.path, { cause });
      }
      const actual = sha256Hex(bytes);
      if (plan.expectedSha256 !== null && plan.expectedSha256 !== actual)
        throw new WorldPackageError("asset.hash_mismatch", `${plan.url} : SHA-256 ${actual}, ${plan.expectedSha256} annoncé par le catalogue`, plan.path);
      plan.bytes = bytes;
      plan.sha256 = actual;
    });
    // Les LOD embarqués portent l'empreinte réelle de leur fichier.
    const shaByPath = new Map(plans.map((p) => [p.path, p.sha256 as string]));
    for (const asset of assets) {
      for (const lod of asset.lods) lod.sha256 = shaByPath.get(lod.uri) ?? lod.sha256;
      for (const map of [asset.imposter?.baseColor, asset.imposter?.normal]) {
        const sha = map ? shaByPath.get(map.uri) : undefined;
        if (map && sha !== undefined) map.sha256 = sha;
      }
    }
  }
  throwIfAborted(signal);

  // ---- terrain
  const t = solution.terrain;
  const range = r16Range(t.heights, t.minHeightM, t.maxHeightM);
  addBuffer(BUFFER_IDS.heightmap, PACKAGE_PATHS.heightmap, encodeR16(t.heights, range.minHeightM, range.maxHeightM));
  const splatmaps: WorldPackageManifest["terrain"]["splatmaps"] = [];
  splitSplat(t.splat, t.splatResolution, t.layers.length).forEach((group, g) => {
    throwIfAborted(signal);
    const uri = PACKAGE_PATHS.splatmap(g);
    addBuffer(BUFFER_IDS.splatmap(g), uri, encodePng({ width: t.splatResolution, height: t.splatResolution, channels: 4, data: group.rgba }));
    splatmaps.push({ uri, layerIndices: group.layerIndices });
  });
  // Couvert de sol (format 2.1) : une image RGBA, canal k = COVER_CHANNELS[k] (données linéaires).
  let cover: WorldPackageManifest["terrain"]["cover"];
  if (t.cover && t.cover.layers.length > 0) {
    addBuffer(BUFFER_IDS.cover, PACKAGE_PATHS.cover, encodePng({ width: t.cover.resolution, height: t.cover.resolution, channels: 4, data: t.cover.density }));
    cover = {
      uri: PACKAGE_PATHS.cover,
      resolution: t.cover.resolution,
      layers: t.cover.layers.map((l) => ({
        channel: l.channel,
        densityPerM2: l.densityPerM2,
        assets: l.assetIds.map((id) => {
          const p = solution.palette.assets[id]?.placement;
          if (!p) throw invalid(`asset de couvert « ${id} » absent de la palette`, "terrain.cover.layers");
          return { id, scaleRange: [p.scaleRange[0], p.scaleRange[1]] as [number, number], alignToSlope: p.alignToSlope, sinkDepthM: p.sinkDepthM };
        }),
      })),
    };
  }

  // Masques du relief (format 2.2) : deux images RGBA, canaux 4N..4N+3 de TERRAIN_MASK_CHANNELS (données linéaires).
  let masks: WorldPackageManifest["terrain"]["masks"];
  if (t.masks) {
    const C = TERRAIN_MASK_CHANNELS.length;
    const texels = t.masks.resolution * t.masks.resolution;
    const maps: NonNullable<WorldPackageManifest["terrain"]["masks"]>["maps"] = [];
    for (let g = 0; g * 4 < C; g++) {
      throwIfAborted(signal);
      const channels = TERRAIN_MASK_CHANNELS.slice(g * 4, g * 4 + 4);
      const rgba = new Uint8Array(texels * 4);
      for (let i = 0; i < texels; i++) for (let k = 0; k < channels.length; k++) rgba[i * 4 + k] = t.masks.data[i * C + g * 4 + k] as number;
      const uri = PACKAGE_PATHS.masks(g);
      addBuffer(BUFFER_IDS.masks(g), uri, encodePng({ width: t.masks.resolution, height: t.masks.resolution, channels: 4, data: rgba }));
      maps.push({ uri, channels: [...channels] });
    }
    masks = { resolution: t.masks.resolution, maps };
  }

  // ---- instances : un tampon par chunk, lots dans l'ordre de la solution, teintes après les transforms
  const byChunk = new Map<string, { cx: number; cz: number; batches: Array<{ index: number; batch: InstanceBatch }> }>();
  solution.instances.forEach((batch, index) => {
    const key = `${batch.chunk[0]},${batch.chunk[1]}`;
    let entry = byChunk.get(key);
    if (!entry) {
      entry = { cx: batch.chunk[0], cz: batch.chunk[1], batches: [] };
      byChunk.set(key, entry);
    }
    entry.batches.push({ index, batch });
  });
  const chunks = [...byChunk.values()].sort((a, b) => a.cz - b.cz || a.cx - b.cx);
  const instanceBatches: PackageInstanceBatch[] = new Array(solution.instances.length);
  for (const chunk of chunks) {
    throwIfAborted(signal);
    const bufferId = BUFFER_IDS.chunk(chunk.cx, chunk.cz);
    const parts: Uint8Array[] = [];
    let offset = 0;
    const transformOffsets: number[] = [];
    for (const { batch } of chunk.batches) {
      const bytes = float32ToLeBytes(batch.transforms);
      transformOffsets.push(offset);
      parts.push(bytes);
      offset += bytes.length;
    }
    chunk.batches.forEach(({ index, batch }, k) => {
      let tintsByteOffset: number | null = null;
      if (batch.tints) {
        tintsByteOffset = offset;
        parts.push(batch.tints.slice());
        offset += batch.tints.length;
      }
      // état de surface par instance [format 2.3] : mousse, altération, humidité
      let surfaceByteOffset: number | null = null;
      if (batch.surface) {
        surfaceByteOffset = offset;
        parts.push(batch.surface.slice());
        offset += batch.surface.length;
      }
      const asset = solution.palette.assets[batch.assetId] as AssetManifest;
      instanceBatches[index] = {
        assetIndex: assetIndex.get(batch.assetId) as number,
        chunk: [batch.chunk[0], batch.chunk[1]],
        layer: batch.layer,
        count: batch.count,
        layout: INSTANCE_LAYOUT,
        buffer: bufferId,
        byteOffset: transformOffsets[k] as number,
        tintsByteOffset,
        ...(surfaceByteOffset !== null ? { surfaceByteOffset } : {}),
        bounds: batchWorldBounds(batch.transforms, batch.count, asset.bounds),
        castShadows: batch.castShadows,
        collision: batch.collision,
      };
    });
    if (offset > 0xffffffff) throw new WorldPackageError("package.too_large", `tampon du chunk ${chunk.cx},${chunk.cz} de plus de 4 Gio`, PACKAGE_PATHS.chunk(chunk.cx, chunk.cz));
    addBuffer(bufferId, PACKAGE_PATHS.chunk(chunk.cx, chunk.cz), concatBytes(parts));
  }

  // ---- manifeste
  const manifest: WorldPackageManifest = {
    format: WORLD_PACKAGE_FORMAT,
    formatVersion: WORLD_PACKAGE_FORMAT_VERSION,
    contractsVersion: CONTRACTS_VERSION,
    generator: { name: EXPORTER_NAME, version: EXPORTERS_VERSION },
    space: { handedness: "right", up: "+Y", north: "-Z", unit: "meter" },
    world: {
      id: solution.id,
      title: solution.title,
      seed: solution.seed,
      sizeM: solution.bounds.sizeM,
      chunkSizeM: solution.bounds.chunkSizeM,
      minY: solution.bounds.minY,
      maxY: solution.bounds.maxY,
      totalInstances: countInstances(solution),
    },
    buffers,
    terrain: {
      resolution: t.resolution,
      sizeM: t.sizeM,
      minHeightM: range.minHeightM,
      maxHeightM: range.maxHeightM,
      seaLevelM: t.seaLevelM,
      heightmap: { uri: PACKAGE_PATHS.heightmap, encoding: "r16-le" },
      layers: t.layers.map((l) => ({ materialId: l.materialId, tilingM: l.tilingM })),
      splatResolution: t.splatResolution,
      splatmaps,
      ...(cover ? { cover } : {}),
      ...(masks ? { masks } : {}),
    },
    assets,
    materials: packageMaterials,
    instanceBatches,
    roads: solution.roads,
    water: solution.water,
    settlements: solution.settlements,
    pois: solution.pois,
    lighting: solution.lighting,
    gameplay: solution.gameplay,
  };

  const head: ExportedFile[] = [
    { path: PACKAGE_PATHS.manifest, data: utf8Encode(stringifyJson(manifest)) },
    { path: PACKAGE_PATHS.readme, data: utf8Encode(readmeText(target, manifest)) },
  ];
  const embedded = [...fetchPlans.values()].map((p) => ({ path: p.path, data: p.bytes as Uint8Array }));
  // Le manifeste reste partagé avec la solution pour les sections recopiées : on le fige par une
  // copie profonde (relecture de son propre JSON) pour que l'appelant puisse modifier l'une sans l'autre.
  const frozen = JSON.parse(new TextDecoder().decode((head[0] as ExportedFile).data)) as WorldPackageManifest;
  return { manifest: frozen, files: [...head, ...files, ...embedded] };
}

/** Exporteur World Package pour une cible moteur (`EngineBundle.exporters`). */
export function createExporter(target: ExportTarget, config: ExporterConfig = {}): WorldExporter {
  if (!ExportTargetSchema.options.includes(target)) throw new RangeError(`cible d'export inconnue : « ${String(target)} »`);
  return {
    target,
    async export(solution: WorldSolution, options: ExportOptions): Promise<ExportedFile[]> {
      return (await buildWorldPackage(solution, target, options, config)).files;
    },
  };
}
