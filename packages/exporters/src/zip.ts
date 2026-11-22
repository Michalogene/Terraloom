/**
 * Archive zip du World Package (`.tlw`), écrite et relue en TypeScript pur.
 *
 * fflate ne fournit ici que deflate / inflate bruts : l'enveloppe zip est écrite à la main pour
 * être DÉTERMINISTE (même liste de fichiers => mêmes octets, sur toute machine et à toute heure) :
 * date DOS figée au 1er janvier 1980, aucun champ « extra », attributs Unix 0644, ordre des
 * fichiers conservé. Les fichiers déjà compressés (PNG, JPEG, KTX2…) sont stockés tels quels ;
 * un fichier que deflate ne réduit pas l'est aussi.
 *
 * Lecture : répertoire central, contrôle des chemins (pas de « zip slip »), refus explicite du
 * chiffrement, de ZIP64, des archives multi-volumes et des méthodes autres que stored/deflate,
 * vérification des tailles et du CRC-32 de chaque fichier, plafond de taille décompressée.
 * Limites du format sans ZIP64 : 65 535 fichiers et 4 Gio par fichier comme pour l'archive.
 */
import { deflateSync, inflateSync } from "fflate";
import type { ExportedFile } from "@terraloom/contracts";
import { assertSafePath, utf8Decode, utf8Encode, uriExtension } from "./bytes";
import { WorldPackageError } from "./errors";
import { crc32 } from "./png";

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;

const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
/** 1980-01-01 00:00:00 en heure DOS : la plus petite date représentable, identique partout. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
/** « Créé par » Unix (3), spécification 2.0 : les attributs externes portent le mode 0644. */
const VERSION_MADE_BY = (3 << 8) | 20;
const EXTERNAL_ATTRS = (0o100644 << 16) >>> 0;
const MAX_U32 = 0xffffffff;
const MAX_ENTRIES = 0xffff;

/** Formats déjà compressés : deflate n'y gagnerait rien. */
const PRECOMPRESSED = new Set(["png", "jpg", "jpeg", "webp", "ktx2", "basis", "zip", "tlw", "gz", "br", "zst", "mp3", "ogg"]);

export interface ZipWriteOptions {
  /** Niveau deflate (1 à 9, 6 par défaut). */
  level?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
}

export interface ZipReadOptions {
  /** Plafond de la taille décompressée totale (octets) ; 2 Gio par défaut. */
  maxUncompressedBytes?: number;
}

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 0x7e) return false;
  return true;
}

/** Clé de collision : deux chemins égaux à la casse près s'écraseraient sous Windows et macOS. */
function collisionKey(path: string): string {
  return path.normalize("NFC").toLowerCase();
}

/** Écrit une archive zip déterministe. Les chemins doivent être relatifs et sûrs, sans doublon. */
export function createZip(files: readonly ExportedFile[], options: ZipWriteOptions = {}): Uint8Array {
  if (files.length > MAX_ENTRIES)
    throw new WorldPackageError("package.too_large", `${files.length} fichiers : le zip sans ZIP64 en accepte ${MAX_ENTRIES} au plus`);
  const seen = new Set<string>();
  const entries: Array<{ name: Uint8Array; flags: number; method: number; crc: number; size: number; data: Uint8Array; offset: number }> = [];
  let offset = 0;
  for (const file of files) {
    assertSafePath(file.path);
    const key = collisionKey(file.path);
    if (seen.has(key)) throw new WorldPackageError("package.bad_path", `chemin en double (à la casse près) : « ${file.path} »`, file.path);
    seen.add(key);
    if (file.data.length > MAX_U32 - 1)
      throw new WorldPackageError("package.too_large", `« ${file.path} » dépasse 4 Gio (ZIP64 non pris en charge)`, file.path);

    let method = METHOD_STORE;
    let data = file.data;
    const ext = uriExtension(file.path);
    if (file.data.length > 0 && !(ext && PRECOMPRESSED.has(ext))) {
      const deflated = deflateSync(file.data, { level: options.level ?? 6 });
      if (deflated.length < file.data.length) {
        method = METHOD_DEFLATE;
        data = deflated;
      }
    }
    const name = utf8Encode(file.path);
    entries.push({ name, flags: isAscii(file.path) ? 0 : FLAG_UTF8, method, crc: crc32(file.data), size: file.data.length, data, offset });
    offset += 30 + name.length + data.length;
    if (offset > MAX_U32 - 1) throw new WorldPackageError("package.too_large", "archive de plus de 4 Gio (ZIP64 non pris en charge)");
  }

  let centralSize = 0;
  for (const e of entries) centralSize += 46 + e.name.length;
  const total = offset + centralSize + 22;
  if (total > MAX_U32) throw new WorldPackageError("package.too_large", "archive de plus de 4 Gio (ZIP64 non pris en charge)");

  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let o = 0;
  for (const e of entries) {
    view.setUint32(o, SIG_LOCAL, true);
    view.setUint16(o + 4, e.method === METHOD_DEFLATE ? 20 : 10, true);
    view.setUint16(o + 6, e.flags, true);
    view.setUint16(o + 8, e.method, true);
    view.setUint16(o + 10, DOS_TIME, true);
    view.setUint16(o + 12, DOS_DATE, true);
    view.setUint32(o + 14, e.crc, true);
    view.setUint32(o + 18, e.data.length, true);
    view.setUint32(o + 22, e.size, true);
    view.setUint16(o + 26, e.name.length, true);
    view.setUint16(o + 28, 0, true);
    out.set(e.name, o + 30);
    out.set(e.data, o + 30 + e.name.length);
    o += 30 + e.name.length + e.data.length;
  }
  const centralOffset = o;
  for (const e of entries) {
    view.setUint32(o, SIG_CENTRAL, true);
    view.setUint16(o + 4, VERSION_MADE_BY, true);
    view.setUint16(o + 6, e.method === METHOD_DEFLATE ? 20 : 10, true);
    view.setUint16(o + 8, e.flags, true);
    view.setUint16(o + 10, e.method, true);
    view.setUint16(o + 12, DOS_TIME, true);
    view.setUint16(o + 14, DOS_DATE, true);
    view.setUint32(o + 16, e.crc, true);
    view.setUint32(o + 20, e.data.length, true);
    view.setUint32(o + 24, e.size, true);
    view.setUint16(o + 28, e.name.length, true);
    view.setUint16(o + 30, 0, true); // extra
    view.setUint16(o + 32, 0, true); // commentaire
    view.setUint16(o + 34, 0, true); // disque
    view.setUint16(o + 36, 0, true); // attributs internes
    view.setUint32(o + 38, EXTERNAL_ATTRS, true);
    view.setUint32(o + 42, e.offset, true);
    out.set(e.name, o + 46);
    o += 46 + e.name.length;
  }
  view.setUint32(o, SIG_END, true);
  view.setUint16(o + 4, 0, true);
  view.setUint16(o + 6, 0, true);
  view.setUint16(o + 8, entries.length, true);
  view.setUint16(o + 10, entries.length, true);
  view.setUint32(o + 12, centralSize, true);
  view.setUint32(o + 16, centralOffset, true);
  view.setUint16(o + 20, 0, true);
  return out;
}

function bad(message: string, path: string | null = null): WorldPackageError {
  return new WorldPackageError("zip.invalid", `zip invalide : ${message}`, path);
}

/** Relit une archive zip (stored/deflate) et renvoie ses fichiers dans l'ordre du répertoire central. */
export function readZip(bytes: Uint8Array, options: ZipReadOptions = {}): ExportedFile[] {
  const maxTotal = options.maxUncompressedBytes ?? 2 ** 31;
  if (bytes.length < 22) throw bad("fichier trop court");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Fin du répertoire central : dernière signature dont le commentaire s'arrête pile en fin de fichier.
  let end = -1;
  for (let o = bytes.length - 22; o >= Math.max(0, bytes.length - 22 - 0xffff); o--) {
    if (view.getUint32(o, true) === SIG_END && o + 22 + view.getUint16(o + 20, true) === bytes.length) {
      end = o;
      break;
    }
  }
  if (end < 0) throw bad("fin du répertoire central introuvable");
  if (end >= 20 && view.getUint32(end - 20, true) === SIG_ZIP64_LOCATOR) throw bad("ZIP64 non pris en charge");
  const disk = view.getUint16(end + 4, true);
  const cdDisk = view.getUint16(end + 6, true);
  const onDisk = view.getUint16(end + 8, true);
  const count = view.getUint16(end + 10, true);
  const cdSize = view.getUint32(end + 12, true);
  const cdOffset = view.getUint32(end + 16, true);
  if (disk !== 0 || cdDisk !== 0 || onDisk !== count) throw bad("archive multi-volumes non prise en charge");
  if (count === MAX_ENTRIES || cdSize === MAX_U32 || cdOffset === MAX_U32) throw bad("ZIP64 non pris en charge");
  if (cdOffset + cdSize > end) throw bad("répertoire central hors de l'archive");

  const files: ExportedFile[] = [];
  const seen = new Set<string>();
  let declaredTotal = 0;
  let o = cdOffset;
  for (let i = 0; i < count; i++) {
    if (o + 46 > end || view.getUint32(o, true) !== SIG_CENTRAL) throw bad(`entrée ${i} du répertoire central illisible`);
    const flags = view.getUint16(o + 8, true);
    const method = view.getUint16(o + 10, true);
    const crc = view.getUint32(o + 16, true);
    const csize = view.getUint32(o + 20, true);
    const usize = view.getUint32(o + 24, true);
    const nameLen = view.getUint16(o + 28, true);
    const extraLen = view.getUint16(o + 30, true);
    const commentLen = view.getUint16(o + 32, true);
    const localOffset = view.getUint32(o + 42, true);
    if (o + 46 + nameLen + extraLen + commentLen > end) throw bad(`entrée ${i} du répertoire central tronquée`);
    let name: string;
    try {
      name = utf8Decode(bytes.subarray(o + 46, o + 46 + nameLen));
    } catch {
      throw bad(`nom de fichier ${i} illisible (UTF-8 attendu)`);
    }
    o += 46 + nameLen + extraLen + commentLen;

    if (csize === MAX_U32 || usize === MAX_U32 || localOffset === MAX_U32) throw bad("ZIP64 non pris en charge", name);
    if (name.endsWith("/")) {
      if (usize !== 0) throw bad("dossier de taille non nulle", name);
      continue; // entrée de dossier : rien à extraire
    }
    assertSafePath(name);
    const key = collisionKey(name);
    if (seen.has(key)) throw new WorldPackageError("package.bad_path", `chemin en double (à la casse près) : « ${name} »`, name);
    seen.add(key);
    if (flags & FLAG_ENCRYPTED) throw bad("fichier chiffré", name);
    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) throw bad(`méthode de compression ${method} non prise en charge`, name);
    declaredTotal += usize;
    if (declaredTotal > maxTotal) throw new WorldPackageError("package.too_large", `contenu décompressé de plus de ${maxTotal} octets`, name);

    if (localOffset + 30 > cdOffset || view.getUint32(localOffset, true) !== SIG_LOCAL) throw bad("en-tête local introuvable", name);
    const localName = view.getUint16(localOffset + 26, true);
    const localExtra = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + localName + localExtra;
    if (start + csize > cdOffset) throw bad("données hors de l'archive", name);
    const stored = bytes.subarray(start, start + csize);
    let data: Uint8Array;
    if (method === METHOD_STORE) {
      if (csize !== usize) throw bad("taille stockée incohérente", name);
      data = stored.slice();
    } else {
      try {
        data = inflateSync(stored);
      } catch (cause) {
        throw new WorldPackageError("zip.invalid", `zip invalide : flux deflate corrompu`, name, { cause });
      }
    }
    if (data.length !== usize) throw bad(`taille décompressée ${data.length}, ${usize} déclarée`, name);
    if (crc32(data) !== crc) throw bad("CRC-32 incorrect", name);
    files.push({ path: name, data });
  }
  if (o !== cdOffset + cdSize) throw bad("taille du répertoire central incohérente");
  return files;
}

/** Vrai si les octets commencent comme une archive zip (en-tête local ou archive vide). */
export function looksLikeZip(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const sig = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  return sig === SIG_LOCAL || sig === SIG_END;
}
