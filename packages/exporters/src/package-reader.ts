/**
 * Relecture d'un World Package (dossier ou `.tlw`), avec contrôle d'intégrité complet.
 *
 * Sert aux tests aller-retour, au site (aperçu d'un paquet) et aux outils : c'est aussi la
 * référence exécutable de ce que les importeurs moteur doivent lire. Un paquet venu d'ailleurs
 * n'est pas digne de confiance : le manifeste est validé par `WorldPackageManifestSchema`, chaque
 * chemin est contrôlé, chaque tampon est confronté à sa taille et à son SHA-256, chaque lot à
 * l'emprise de son tampon.
 */
import {
  INSTANCE_STRIDE,
  TERRAIN_MASK_CHANNELS,
  WORLD_PACKAGE_MANIFEST_NAME,
  WorldPackageManifestSchema,
  type ExportedFile,
  type InstanceBatch,
  type TerrainCover,
  type TerrainMasks,
  type WorldPackageManifest,
} from "@terraloom/contracts";
import { sha256Hex } from "@terraloom/world-solver";
import { assertSafePath, isAbsoluteUrl, leBytesToFloat32, utf8Decode } from "./bytes";
import { WorldPackageError } from "./errors";
import { decodePng } from "./png";
import { decodeR16 } from "./r16";
import { looksLikeZip, readZip, type ZipReadOptions } from "./zip";

export interface ReadWorldPackageOptions extends ZipReadOptions {
  /** Recalculer et comparer les SHA-256 déclarés (vrai par défaut). */
  verifyHashes?: boolean;
}

/** Contenu décodé d'un World Package, dans les conventions de `Terrain` et `InstanceBatch`. */
export interface WorldPackageContents {
  manifest: WorldPackageManifest;
  /** Hauteurs en mètres, `heights[row * resolution + col]` (déquantifiées depuis le R16). */
  heights: Float32Array;
  /** Poids entrelacés, `splat[(row * splatResolution + col) * layers.length + k]`. */
  splat: Uint8Array;
  /** Lots d'instances dans l'ordre du manifeste, transforms et teintes recopiés au bit près. */
  instances: InstanceBatch[];
  /** Couvert de sol (format 2.1), dans la convention de `TerrainCover` ; null s'il n'y en a pas. */
  cover: TerrainCover | null;
  /** Masques du relief (format 2.2), entrelacés dans l'ordre de TERRAIN_MASK_CHANNELS ; null s'il n'y en a pas. */
  masks: TerrainMasks | null;
  /** Tous les fichiers du paquet, par chemin relatif. */
  files: ReadonlyMap<string, Uint8Array>;
}

function bad(code: "package.bad_manifest" | "package.bad_buffer" | "package.missing_file", message: string, path: string | null): WorldPackageError {
  return new WorldPackageError(code, message, path);
}

/** Relit un paquet : liste de fichiers (dossier) ou octets d'une archive `.tlw`. */
export function readWorldPackage(input: readonly ExportedFile[] | Uint8Array, options: ReadWorldPackageOptions = {}): WorldPackageContents {
  const verify = options.verifyHashes ?? true;
  let list: readonly ExportedFile[];
  if (input instanceof Uint8Array) {
    if (!looksLikeZip(input)) throw new WorldPackageError("zip.invalid", "zip invalide : signature absente");
    list = readZip(input, options);
  } else {
    list = input;
  }

  const files = new Map<string, Uint8Array>();
  for (const f of list) {
    assertSafePath(f.path);
    if (files.has(f.path)) throw new WorldPackageError("package.bad_path", `fichier en double : « ${f.path} »`, f.path);
    files.set(f.path, f.data);
  }
  const need = (path: string, context: string): Uint8Array => {
    assertSafePath(path);
    const data = files.get(path);
    if (!data) throw bad("package.missing_file", `${context} : fichier « ${path} » absent du paquet`, path);
    return data;
  };

  // ---- manifeste
  const rawManifest = need(WORLD_PACKAGE_MANIFEST_NAME, "manifeste");
  let json: unknown;
  try {
    json = JSON.parse(utf8Decode(rawManifest));
  } catch (cause) {
    throw new WorldPackageError("package.bad_manifest", `${WORLD_PACKAGE_MANIFEST_NAME} n'est pas du JSON UTF-8 valide`, WORLD_PACKAGE_MANIFEST_NAME, { cause });
  }
  const parsed = WorldPackageManifestSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(racine)"} : ${i.message}`);
    const more = parsed.error.issues.length > 5 ? ` (+${parsed.error.issues.length - 5} autres)` : "";
    throw bad("package.bad_manifest", `manifeste non conforme — ${issues.join(" ; ")}${more}`, WORLD_PACKAGE_MANIFEST_NAME);
  }
  const manifest = parsed.data;

  // ---- tampons déclarés
  const buffers = new Map<string, Uint8Array>();
  manifest.buffers.forEach((b, i) => {
    const where = `buffers[${i}]`;
    if (buffers.has(b.id)) throw bad("package.bad_manifest", `id de tampon en double : « ${b.id} »`, where);
    const data = need(b.uri, `tampon « ${b.id} »`);
    if (data.length !== b.byteLength) throw bad("package.bad_buffer", `tampon « ${b.id} » de ${data.length} octets, ${b.byteLength} déclarés`, b.uri);
    if (verify && b.sha256 !== null && sha256Hex(data) !== b.sha256) throw bad("package.bad_buffer", `tampon « ${b.id} » : SHA-256 incorrect`, b.uri);
    buffers.set(b.id, data);
  });

  // ---- terrain
  const t = manifest.terrain;
  const heightBytes = need(t.heightmap.uri, "carte de hauteur");
  const texels = t.resolution * t.resolution;
  if (heightBytes.length !== texels * 2)
    throw bad("package.bad_buffer", `carte de hauteur de ${heightBytes.length} octets, ${texels * 2} attendus (${t.resolution}² × 2)`, t.heightmap.uri);
  if (!(t.maxHeightM > t.minHeightM)) throw bad("package.bad_manifest", "terrain.maxHeightM doit dépasser terrain.minHeightM", "terrain.maxHeightM");
  const heights = decodeR16(heightBytes, texels, t.minHeightM, t.maxHeightM);

  const layerCount = t.layers.length;
  const covered = new Array<number>(layerCount).fill(0);
  const splatTexels = t.splatResolution * t.splatResolution;
  const splat = new Uint8Array(splatTexels * layerCount);
  t.splatmaps.forEach((map, m) => {
    const image = decodePng(need(map.uri, `carte de mélange ${m}`));
    if (image.width !== t.splatResolution || image.height !== t.splatResolution)
      throw bad("package.bad_buffer", `carte de mélange ${image.width} × ${image.height}, ${t.splatResolution}² attendue`, map.uri);
    if (image.channels < map.layerIndices.length)
      throw bad("package.bad_buffer", `carte de mélange à ${image.channels} canaux pour ${map.layerIndices.length} couches`, map.uri);
    map.layerIndices.forEach((k, c) => {
      if (k >= layerCount) throw bad("package.bad_manifest", `couche ${k} inexistante (${layerCount} couches)`, `terrain.splatmaps[${m}]`);
      covered[k] = (covered[k] as number) + 1;
      for (let p = 0; p < splatTexels; p++) splat[p * layerCount + k] = image.data[p * image.channels + c] as number;
    });
  });
  covered.forEach((n, k) => {
    if (n !== 1) throw bad("package.bad_manifest", `la couche ${k} apparaît dans ${n} carte(s) de mélange (exactement 1 attendue)`, "terrain.splatmaps");
  });

  // ---- couvert de sol (format 2.1, facultatif)
  let cover: TerrainCover | null = null;
  if (t.cover) {
    const image = decodePng(need(t.cover.uri, "carte du couvert de sol"));
    if (image.width !== t.cover.resolution || image.height !== t.cover.resolution || image.channels !== 4)
      throw bad("package.bad_buffer", `carte du couvert ${image.width} × ${image.height} à ${image.channels} canaux, ${t.cover.resolution}² RGBA attendue`, t.cover.uri);
    const ids = new Set(manifest.assets.map((a) => a.id));
    t.cover.layers.forEach((l, i) => {
      for (const a of l.assets) if (!ids.has(a.id)) throw bad("package.bad_manifest", `asset de couvert « ${a.id} » absent de assets`, `terrain.cover.layers[${i}]`);
    });
    cover = { resolution: t.cover.resolution, layers: t.cover.layers.map((l) => ({ channel: l.channel, assetIds: l.assets.map((a) => a.id), densityPerM2: l.densityPerM2 })), density: image.data.slice() };
  }

  // ---- masques du relief (format 2.2, facultatifs) : chaque canal exactement une fois
  let masks: TerrainMasks | null = null;
  if (t.masks) {
    const C = TERRAIN_MASK_CHANNELS.length;
    const n = t.masks.resolution;
    if (n !== t.resolution) throw bad("package.bad_manifest", `masques de ${n}², ${t.resolution}² attendus (grille de la carte de hauteur)`, "terrain.masks.resolution");
    const data = new Uint8Array(n * n * C);
    const seen = new Set<string>();
    t.masks.maps.forEach((m, g) => {
      const image = decodePng(need(m.uri, "carte des masques du relief"));
      if (image.width !== n || image.height !== n || image.channels !== 4)
        throw bad("package.bad_buffer", `carte des masques ${image.width} × ${image.height} à ${image.channels} canaux, ${n}² RGBA attendue`, m.uri);
      m.channels.forEach((ch, k) => {
        if (seen.has(ch)) throw bad("package.bad_manifest", `canal de masque « ${ch} » présent deux fois`, `terrain.masks.maps[${g}]`);
        seen.add(ch);
        const c = TERRAIN_MASK_CHANNELS.indexOf(ch);
        for (let i = 0; i < n * n; i++) data[i * C + c] = image.data[i * 4 + k] as number;
      });
    });
    if (seen.size !== C) throw bad("package.bad_manifest", `${seen.size} canaux de masque sur ${C}`, "terrain.masks.maps");
    masks = { resolution: n, data };
  }

  // ---- assets embarqués : fichiers présents et empreintes
  manifest.assets.forEach((a, i) => {
    a.lods.forEach((lod, l) => {
      if (isAbsoluteUrl(lod.uri)) return;
      const data = need(lod.uri, `LOD ${lod.level} de « ${a.id} »`);
      if (verify && lod.sha256 !== null && sha256Hex(data) !== lod.sha256)
        throw bad("package.bad_buffer", `LOD ${lod.level} de « ${a.id} » : SHA-256 incorrect`, `assets[${i}].lods[${l}]`);
    });
    if (a.collision.uri !== null && !isAbsoluteUrl(a.collision.uri)) need(a.collision.uri, `collision de « ${a.id} »`);
  });
  for (const m of manifest.materials)
    for (const uri of Object.values(m.maps)) if (typeof uri === "string" && !isAbsoluteUrl(uri)) need(uri, `texture de « ${m.id} »`);

  // ---- instances
  let total = 0;
  const instances: InstanceBatch[] = manifest.instanceBatches.map((b, i) => {
    const where = `instanceBatches[${i}]`;
    const asset = manifest.assets[b.assetIndex];
    if (!asset) throw bad("package.bad_manifest", `assetIndex ${b.assetIndex} hors de la liste (${manifest.assets.length} assets)`, where);
    const data = buffers.get(b.buffer);
    if (!data) throw bad("package.bad_manifest", `tampon « ${b.buffer} » non déclaré`, where);
    const transformBytes = b.count * INSTANCE_STRIDE * 4;
    if (b.byteOffset % 4 !== 0 || b.byteOffset + transformBytes > data.length)
      throw bad("package.bad_buffer", `transforms [${b.byteOffset}, +${transformBytes}[ hors du tampon « ${b.buffer} » (${data.length} octets) ou non alignés`, where);
    let tints: Uint8Array<ArrayBuffer> | null = null;
    if (b.tintsByteOffset !== null) {
      if (b.tintsByteOffset + b.count * 4 > data.length)
        throw bad("package.bad_buffer", `teintes hors du tampon « ${b.buffer} »`, where);
      tints = data.slice(b.tintsByteOffset, b.tintsByteOffset + b.count * 4);
    }
    let surface: Uint8Array<ArrayBuffer> | null = null;
    if (b.surfaceByteOffset !== undefined && b.surfaceByteOffset !== null) {
      if (b.surfaceByteOffset + b.count * 4 > data.length)
        throw bad("package.bad_buffer", `état de surface hors du tampon « ${b.buffer} »`, where);
      surface = data.slice(b.surfaceByteOffset, b.surfaceByteOffset + b.count * 4);
    }
    total += b.count;
    return {
      assetId: asset.id,
      chunk: [b.chunk[0], b.chunk[1]],
      layer: b.layer,
      count: b.count,
      transforms: leBytesToFloat32(data, b.byteOffset, b.count * INSTANCE_STRIDE),
      tints,
      ...(surface ? { surface } : {}),
      castShadows: b.castShadows,
      collision: b.collision,
    };
  });
  if (total !== manifest.world.totalInstances)
    throw bad("package.bad_manifest", `${total} instances dans les lots, ${manifest.world.totalInstances} annoncées`, "world.totalInstances");

  return { manifest, heights, splat, instances, cover, masks, files };
}
