/**
 * @terraloom/exporters — COULOIR CLAUDE.
 *
 * `createExporter(target): WorldExporter` sérialise une `WorldSolution` en World Package
 * (voir packages/contracts/src/package.ts, ARCHITECTURE.md §5) ; `readWorldPackage` le relit et
 * en contrôle l'intégrité ; `createZip` / `readZip` l'emballent en un seul fichier `.tlw`.
 * Les importeurs moteur (GDScript, C#, Python Unreal) vivent dans packages/exporters/importers/ ;
 * `buildCalibrationWorld` fournit le monde de calibration qui les valide (ARCHITECTURE.md §5).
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
export {
  CALIBRATION_ARROW_ID,
  CALIBRATION_MARKER_ID,
  CALIBRATION_MATERIAL_IDS,
  CALIBRATION_TEXTURE_URIS,
  CALIBRATION_TINT_B,
  CALIBRATION_WORLD,
  CALIBRATION_WORLD_EXPECTED,
  buildCalibrationWorld,
  CALIBRATION_COVER,
  calibrationCoverAt,
  calibrationLayerAt,
  calibrationTerrainHeight,
  calibrationTextures,
  withCalibrationCover,
  type CalibrationInstance,
  type CalibrationWorldOptions,
} from "./calibration-world";

import type { ExportTarget, WorldExporter } from "@terraloom/contracts";
import { createExporter, type ExporterConfig } from "./package-writer";

/** Les quatre exporteurs, prêts pour `EngineBundle.exporters` (même configuration pour tous). */
export function createExporters(config: ExporterConfig = {}): Record<ExportTarget, WorldExporter> {
  return {
    godot: createExporter("godot", config),
    unity: createExporter("unity", config),
    unreal: createExporter("unreal", config),
    generic: createExporter("generic", config),
  };
}
