import type {
  CatalogSnapshot,
  ExportTarget,
  MapBlueprint,
  SolveProgress,
  WorldSolution,
} from "@terraloom/contracts";
import { getEngine } from "@/lib/engine";
import { buildZipArchive, type PackagedFileInfo } from "./download";

/** Messages envoyés du fil principal vers le Web Worker du solveur. */
export type SolverWorkerIncomingMessage =
  | {
      type: "solve";
      requestId: string;
      blueprint: MapBlueprint;
      catalog: CatalogSnapshot;
      terrainResolution?: number;
    }
  | {
      /** Écrit le World Package d'un monde et l'archive en `.tlw`. */
      type: "export";
      requestId: string;
      world: WorldSolution;
      target: ExportTarget;
      embedAssets: boolean;
    }
  | {
      type: "cancel";
      requestId: string;
    };

/** Messages émis par le Web Worker du solveur vers le fil principal. */
export type SolverWorkerOutgoingMessage =
  | {
      type: "progress";
      requestId: string;
      progress: SolveProgress;
    }
  | {
      type: "complete";
      requestId: string;
      world: WorldSolution;
    }
  | {
      type: "exported";
      requestId: string;
      /** Archive complète ; son tampon est transféré, pas copié. */
      zipBytes: Uint8Array;
      files: PackagedFileInfo[];
    }
  | {
      type: "cancelled";
      requestId: string;
    }
  | {
      type: "error";
      requestId: string;
      message: string;
    };

export type SolverWorkerPostMessage = (
  message: SolverWorkerOutgoingMessage,
  transfer?: Transferable[],
) => void;

/**
 * Collecte les `ArrayBuffer` détachables d'une `WorldSolution` pour un transfert
 * zéro-copie entre le Web Worker et le fil principal.
 */
export function collectWorldTransferables(world: WorldSolution): Transferable[] {
  const seen = new Set<ArrayBuffer>();
  const addView = (view: ArrayBufferView | null | undefined) => {
    if (!view) return;
    if (
      view.buffer instanceof ArrayBuffer &&
      view.byteOffset === 0 &&
      view.byteLength === view.buffer.byteLength
    ) {
      seen.add(view.buffer);
    }
  };

  addView(world.terrain.heights);
  addView(world.terrain.splat);
  addView(world.terrain.biomeMap);
  for (const batch of world.instances) {
    addView(batch.transforms);
    addView(batch.tints);
  }

  return [...seen];
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: string }).name;
  return name === "AbortError";
}

/**
 * Crée une instance d'exécution du protocole Worker (calcul d'un monde, export d'un World Package).
 *
 * Utilisé à la fois par l'écouteur global du vrai Web Worker et par le pont
 * de repli / test unitaire hors navigateur.
 */
export function createSolverWorkerRuntime(postMessage: SolverWorkerPostMessage) {
  const controllers = new Map<string, AbortController>();

  async function handleMessage(msg: SolverWorkerIncomingMessage): Promise<void> {
    if (msg.type === "cancel") {
      const active = controllers.get(msg.requestId);
      if (active) {
        active.abort();
        controllers.delete(msg.requestId);
      }
      return;
    }

    if (msg.type === "export") {
      const controller = new AbortController();
      controllers.set(msg.requestId, controller);
      try {
        const exporter = getEngine().exporters[msg.target];
        if (!exporter) {
          throw new Error(`Exporteur introuvable pour la cible "${msg.target}".`);
        }
        const files = await exporter.export(msg.world, {
          embedAssets: msg.embedAssets,
          signal: controller.signal,
        });
        const zipBytes = buildZipArchive(files);
        controller.signal.throwIfAborted();
        postMessage(
          {
            type: "exported",
            requestId: msg.requestId,
            zipBytes,
            files: files.map((f) => ({ path: f.path, byteLength: f.data.byteLength })),
          },
          [zipBytes.buffer as ArrayBuffer],
        );
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) {
          postMessage({ type: "cancelled", requestId: msg.requestId });
          return;
        }
        postMessage({
          type: "error",
          requestId: msg.requestId,
          message:
            error instanceof Error
              ? error.message
              : "Échec lors de l'export du World Package.",
        });
      } finally {
        controllers.delete(msg.requestId);
      }
      return;
    }

    if (msg.type === "solve") {
      // Annule toute requête précédente encore en cours dans ce worker
      for (const [id, prevController] of controllers.entries()) {
        prevController.abort();
        controllers.delete(id);
      }

      const controller = new AbortController();
      controllers.set(msg.requestId, controller);

      try {
        const solver = getEngine().solver;
        const world = await solver.solve(msg.blueprint, msg.catalog, {
          signal: controller.signal,
          terrainResolution: msg.terrainResolution,
          onProgress: (progress) => {
            if (controller.signal.aborted) return;
            postMessage({
              type: "progress",
              requestId: msg.requestId,
              progress,
            });
          },
        });

        if (controller.signal.aborted) {
          postMessage({ type: "cancelled", requestId: msg.requestId });
          return;
        }

        const transferables = collectWorldTransferables(world);
        postMessage(
          {
            type: "complete",
            requestId: msg.requestId,
            world,
          },
          transferables,
        );
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) {
          postMessage({ type: "cancelled", requestId: msg.requestId });
          return;
        }
        const message =
          error instanceof Error
            ? error.message
            : "Erreur inattendue lors de la résolution du monde.";
        postMessage({
          type: "error",
          requestId: msg.requestId,
          message,
        });
      } finally {
        controllers.delete(msg.requestId);
      }
    }
  }

  function dispose(): void {
    for (const controller of controllers.values()) {
      controller.abort();
    }
    controllers.clear();
  }

  return {
    handleMessage,
    dispose,
  };
}

interface WorkerScopeLike {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  addEventListener: (
    type: "message",
    listener: (event: MessageEvent<SolverWorkerIncomingMessage>) => void,
  ) => void;
}

const isDedicatedWorkerScope =
  typeof globalThis !== "undefined" &&
  "DedicatedWorkerGlobalScope" in globalThis &&
  globalThis instanceof
    (globalThis as unknown as {
      DedicatedWorkerGlobalScope: abstract new () => unknown;
    }).DedicatedWorkerGlobalScope;

if (isDedicatedWorkerScope) {
  const workerSelf = globalThis as unknown as WorkerScopeLike;
  const runtime = createSolverWorkerRuntime((message, transfer) => {
    workerSelf.postMessage(message, transfer ?? []);
  });

  workerSelf.addEventListener(
    "message",
    (event: MessageEvent<SolverWorkerIncomingMessage>) => {
      void runtime.handleMessage(event.data);
    },
  );
}
