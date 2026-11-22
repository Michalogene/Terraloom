/**
 * @terraloom/exporters — COULOIR CLAUDE.
 *
 * `createExporter(target): WorldExporter` sérialise une `WorldSolution` en World Package
 * (voir packages/contracts/src/package.ts, ARCHITECTURE.md §5) ; `readWorldPackage` le relit et
 * en contrôle l'intégrité ; `createZip` / `readZip` l'emballent en un seul fichier `.tlw`.
 * Les importeurs moteur (GDScript, C#, Python Unreal) vivent dans packages/exporters/importers/.
 */
export {
  BUFFER_IDS,
  EXPORTERS_VERSION,
  EXPORTER_NAME,
  PACKAGE_PATHS,
  batchWorldBounds,
  buildWorldPackage,
  createExporter,
  splitSplat,
  type BuiltWorldPackage,
  type ExporterConfig,
  type FetchBytes,
} from "./package-writer";
export { readWorldPackage, type ReadWorldPackageOptions, type WorldPackageContents } from "./package-reader";
export { R16_MAX, R16_MIN_SPAN_M, decodeR16, encodeR16, r16Range, r16Step } from "./r16";
export { PNG_MAX_SIDE, crc32, decodePng, encodePng, type PngImage } from "./png";
export { createZip, looksLikeZip, readZip, type ZipReadOptions, type ZipWriteOptions } from "./zip";
export { WorldPackageError, type WorldPackageErrorCode } from "./errors";
export { stringifyJson, unsafePathReason } from "./bytes";

import type { ExportTarget, WorldExporter } from "@terraloom/contracts";
import { createExporter } from "./package-writer";

/** Les quatre exporteurs, prêts pour `EngineBundle.exporters`. */
export function createExporters(): Record<ExportTarget, WorldExporter> {
  return {
    godot: createExporter("godot"),
    unity: createExporter("unity"),
    unreal: createExporter("unreal"),
    generic: createExporter("generic"),
  };
}
