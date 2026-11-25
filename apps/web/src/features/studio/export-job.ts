import type { ExportOptions, ExportTarget, WorldSolution } from "@terraloom/contracts";
import {
  formatExportZipFilename,
  triggerBrowserDownload,
  type PackagedFileInfo,
} from "./download";
import {
  createDefaultSolverTransport,
  type SolverTransport,
  type SolverTransportFactory,
} from "./solver-transport";

export interface ExportWorldZipResult {
  target: ExportTarget;
  filename: string;
  files: PackagedFileInfo[];
  zipBytes: Uint8Array;
  totalUncompressedBytes: number;
  downloaded: boolean;
}

export interface ExportWorldZipOptions extends ExportOptions {
  autoDownload?: boolean;
  transportFactory?: SolverTransportFactory;
}

let nextExportCounter = 1;

/**
 * Écrit le World Package et son archive dans un Web Worker : encodage, empreintes SHA-256, CRC-32 et
 * téléchargement éventuel des assets ne bloquent jamais le fil principal. Le monde y est copié (le
 * viewer garde le sien), l'archive en revient par transfert.
 */
function packageInWorker(
  world: WorldSolution,
  target: ExportTarget,
  options: ExportWorldZipOptions,
): Promise<{ zipBytes: Uint8Array; files: PackagedFileInfo[] }> {
  const { signal } = options;
  const requestId = `export-${nextExportCounter++}-${target}`;
  const factory = options.transportFactory ?? createDefaultSolverTransport;

  return new Promise((resolve, reject) => {
    const aborted = () => new DOMException("Export annulé.", "AbortError");
    if (signal?.aborted) {
      reject(aborted());
      return;
    }
    let transport: SolverTransport | null = null;
    let settled = false;
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      transport?.dispose();
      action();
    };
    const onAbort = () => settle(() => reject(aborted()));
    signal?.addEventListener("abort", onAbort);

    transport = factory(
      (msg) => {
        if (msg.requestId !== requestId) return;
        if (msg.type === "exported") {
          settle(() => resolve({ zipBytes: msg.zipBytes, files: msg.files }));
        } else if (msg.type === "cancelled") {
          settle(() => reject(aborted()));
        } else if (msg.type === "error") {
          settle(() => reject(new Error(msg.message)));
        }
      },
      (message) => settle(() => reject(new Error(message))),
    );
    try {
      transport.send({
        type: "export",
        requestId,
        world,
        target,
        embedAssets: options.embedAssets,
      });
    } catch (error) {
      settle(() => reject(error));
    }
  });
}

/** Exporte une `WorldSolution` en archive `.tlw` et déclenche son téléchargement. */
export async function exportWorldToZip(
  solution: WorldSolution,
  target: ExportTarget,
  options: ExportWorldZipOptions = { embedAssets: false },
): Promise<ExportWorldZipResult> {
  const { zipBytes, files } = await packageInWorker(solution, target, options);
  const filename = formatExportZipFilename(solution, target);
  return {
    target,
    filename,
    files,
    zipBytes,
    totalUncompressedBytes: files.reduce((sum, f) => sum + f.byteLength, 0),
    downloaded:
      options.autoDownload === false
        ? false
        : triggerBrowserDownload(zipBytes, filename),
  };
}
