import type {
  ExportOptions,
  ExportTarget,
  ExportedFile,
  WorldSolution,
} from "@terraloom/contracts";
import { getEngine } from "@/lib/engine";

const ZIP_LOCAL_FILE_HEADER_SIG = 0x04034b50;
const ZIP_CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const ZIP_END_OF_CENTRAL_DIR_SIG = 0x06054b50;
const ZIP_VERSION_NEEDED = 20;
const ZIP_UTF8_FLAG = 0x0800;
const ZIP_STORE_METHOD = 0;
// Date DOS fixe déterministe (2026-11-16 09:00:00) pour garantir un binaire reproductible
const ZIP_FIXED_DOS_TIME = 0x4800;
const ZIP_FIXED_DOS_DATE = 0x5d70;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Calcule la somme de contrôle CRC-32 (IEEE 802.3) d'un tampon d'octets.
 */
export function computeCrc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.byteLength; i++) {
    const byte = data[i] as number;
    const lookupIndex = (crc ^ byte) & 0xff;
    crc = (CRC32_TABLE[lookupIndex] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function normalizeZipPath(rawPath: string): string {
  const cleaned = rawPath.replace(/\\/g, "/").replace(/^\/+/, "");
  return cleaned || "file.bin";
}

/**
 * Assemble une archive PKZIP standard (méthode STORE, sans compression avec perte,
 * noms de fichiers UTF-8 et sommes CRC-32 vérifiées) à partir des fichiers produits
 * par un `WorldExporter`.
 */
export function buildZipArchive(files: readonly ExportedFile[]): Uint8Array {
  const encoder = new TextEncoder();

  interface PreparedEntry {
    nameBytes: Uint8Array;
    data: Uint8Array;
    crc32: number;
    localHeaderOffset: number;
  }

  const entries: PreparedEntry[] = [];
  let localSectionBytes = 0;
  let centralDirBytes = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(normalizeZipPath(file.path));
    const data = file.data;
    const crc32 = computeCrc32(data);
    entries.push({
      nameBytes,
      data,
      crc32,
      localHeaderOffset: localSectionBytes,
    });
    localSectionBytes += 30 + nameBytes.byteLength + data.byteLength;
    centralDirBytes += 46 + nameBytes.byteLength;
  }

  const totalBytes = localSectionBytes + centralDirBytes + 22;
  const output = new Uint8Array(totalBytes);
  const view = new DataView(output.buffer);

  let offset = 0;
  for (const entry of entries) {
    const { nameBytes, data, crc32 } = entry;
    view.setUint32(offset, ZIP_LOCAL_FILE_HEADER_SIG, true);
    view.setUint16(offset + 4, ZIP_VERSION_NEEDED, true);
    view.setUint16(offset + 6, ZIP_UTF8_FLAG, true);
    view.setUint16(offset + 8, ZIP_STORE_METHOD, true);
    view.setUint16(offset + 10, ZIP_FIXED_DOS_TIME, true);
    view.setUint16(offset + 12, ZIP_FIXED_DOS_DATE, true);
    view.setUint32(offset + 14, crc32, true);
    view.setUint32(offset + 18, data.byteLength, true);
    view.setUint32(offset + 22, data.byteLength, true);
    view.setUint16(offset + 26, nameBytes.byteLength, true);
    view.setUint16(offset + 28, 0, true);
    offset += 30;

    output.set(nameBytes, offset);
    offset += nameBytes.byteLength;

    output.set(data, offset);
    offset += data.byteLength;
  }

  const centralDirStart = offset;
  for (const entry of entries) {
    const { nameBytes, data, crc32, localHeaderOffset } = entry;
    view.setUint32(offset, ZIP_CENTRAL_DIR_HEADER_SIG, true);
    view.setUint16(offset + 4, ZIP_VERSION_NEEDED, true);
    view.setUint16(offset + 6, ZIP_VERSION_NEEDED, true);
    view.setUint16(offset + 8, ZIP_UTF8_FLAG, true);
    view.setUint16(offset + 10, ZIP_STORE_METHOD, true);
    view.setUint16(offset + 12, ZIP_FIXED_DOS_TIME, true);
    view.setUint16(offset + 14, ZIP_FIXED_DOS_DATE, true);
    view.setUint32(offset + 16, crc32, true);
    view.setUint32(offset + 20, data.byteLength, true);
    view.setUint32(offset + 24, data.byteLength, true);
    view.setUint16(offset + 28, nameBytes.byteLength, true);
    view.setUint16(offset + 30, 0, true);
    view.setUint16(offset + 32, 0, true);
    view.setUint16(offset + 34, 0, true);
    view.setUint16(offset + 36, 0, true);
    view.setUint32(offset + 38, 0, true);
    view.setUint32(offset + 42, localHeaderOffset, true);
    offset += 46;

    output.set(nameBytes, offset);
    offset += nameBytes.byteLength;
  }

  // End of Central Directory Record (22 octets)
  view.setUint32(offset, ZIP_END_OF_CENTRAL_DIR_SIG, true);
  view.setUint16(offset + 4, 0, true);
  view.setUint16(offset + 6, 0, true);
  view.setUint16(offset + 8, entries.length, true);
  view.setUint16(offset + 10, entries.length, true);
  view.setUint32(offset + 12, centralDirBytes, true);
  view.setUint32(offset + 16, centralDirStart, true);
  view.setUint16(offset + 20, 0, true);

  return output;
}

/**
 * Lit et vérifie une archive PKZIP (STORE) pour en extraire les fichiers et
 * valider l'intégrité CRC-32 de chaque entrée.
 */
export function readZipArchive(zipBytes: Uint8Array): ExportedFile[] {
  if (zipBytes.byteLength < 22) {
    throw new Error("Archive ZIP invalide : taille inférieure à 22 octets.");
  }

  const view = new DataView(
    zipBytes.buffer,
    zipBytes.byteOffset,
    zipBytes.byteLength,
  );
  const eocdOffset = zipBytes.byteLength - 22;
  const eocdSig = view.getUint32(eocdOffset, true);
  if (eocdSig !== ZIP_END_OF_CENTRAL_DIR_SIG) {
    throw new Error("Signature End-of-Central-Directory ZIP introuvable.");
  }

  const entryCount = view.getUint16(eocdOffset + 8, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder();

  const extracted: ExportedFile[] = [];
  let cursor = centralDirOffset;

  for (let i = 0; i < entryCount; i++) {
    const cdSig = view.getUint32(cursor, true);
    if (cdSig !== ZIP_CENTRAL_DIR_HEADER_SIG) {
      throw new Error(`Signature Central Directory invalide à l'entrée ${i}.`);
    }

    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const pathBytes = zipBytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const path = decoder.decode(pathBytes);

    const localSig = view.getUint32(localHeaderOffset, true);
    if (localSig !== ZIP_LOCAL_FILE_HEADER_SIG) {
      throw new Error(`Signature Local File Header invalide pour "${path}".`);
    }

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const data = zipBytes.slice(dataStart, dataStart + compressedSize);

    const actualCrc = computeCrc32(data);
    if (actualCrc !== expectedCrc) {
      throw new Error(`Somme CRC-32 invalide pour "${path}".`);
    }

    extracted.push({ path, data });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return extracted;
}

/**
 * Construit le nom de fichier `.tlw` (archive ZIP) attendu par les importeurs Godot, Unity et Unreal.
 */
export function formatExportZipFilename(
  world: Pick<WorldSolution, "id" | "seed">,
  target: ExportTarget,
): string {
  const safeId =
    world.id
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "world";
  return `${safeId}-${target}-seed-${world.seed >>> 0}.tlw`;
}

/**
 * Déclenche le téléchargement navigateur d'un tampon binaire sous forme de fichier.
 * Retourne `true` si l'API DOM de téléchargement était disponible et a été invoquée.
 */
export function triggerBrowserDownload(
  bytes: Uint8Array,
  filename: string,
  mimeType = "application/octet-stream",
): boolean {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return false;
  }

  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);

  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    return true;
  } finally {
    if (typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

export interface ExportWorldZipResult {
  target: ExportTarget;
  filename: string;
  files: ExportedFile[];
  zipBytes: Uint8Array;
  totalUncompressedBytes: number;
  downloaded: boolean;
}

/**
 * Exporte une `WorldSolution` via `getEngine().exporters[target]`, assemble l'archive
 * `.tlw` et déclenche son téléchargement dans le navigateur.
 */
export async function exportWorldToZip(
  solution: WorldSolution,
  target: ExportTarget,
  options: ExportOptions & { autoDownload?: boolean } = { embedAssets: false },
): Promise<ExportWorldZipResult> {
  const exporter = getEngine().exporters[target];
  if (!exporter) {
    throw new Error(`Exporteur introuvable pour la cible "${target}".`);
  }

  const files = await exporter.export(solution, {
    embedAssets: options.embedAssets,
    signal: options.signal,
  });

  const zipBytes = buildZipArchive(files);
  const filename = formatExportZipFilename(solution, target);
  const totalUncompressedBytes = files.reduce(
    (sum, f) => sum + f.data.byteLength,
    0,
  );
  const downloaded =
    options.autoDownload === false
      ? false
      : triggerBrowserDownload(zipBytes, filename);

  return {
    target,
    filename,
    files,
    zipBytes,
    totalUncompressedBytes,
    downloaded,
  };
}
