"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  CatalogSnapshot,
  MapBlueprint,
  SolveProgress,
  SolverStage,
  WorldSolution,
} from "@terraloom/contracts";
import {
  createSolverWorkerRuntime,
  type SolverWorkerIncomingMessage,
  type SolverWorkerOutgoingMessage,
} from "./solver.worker";
import { useStudioStore } from "./store";

/** Libellés lisibles des 9 étapes déterministes du `WorldSolver`. */
export const SOLVER_STAGE_LABELS: Record<SolverStage, string> = {
  terrain: "1. Terrain & érosion",
  hydrology: "2. Hydrologie (lacs & cours d'eau)",
  biomes: "3. Biomes & couches de sol",
  sites: "4. Emplacements & contraintes",
  roads: "5. Réseau routier anisotrope",
  urban: "6. Urbanisme & bâtiments",
  scatter: "7. Dispersion écologique",
  lighting: "8. Éclairage physique",
  validate: "9. Preuve des invariants",
};

export interface SolverTransport {
  send: (message: SolverWorkerIncomingMessage) => void;
  dispose: () => void;
}

export type SolverTransportFactory = (
  onMessage: (message: SolverWorkerOutgoingMessage) => void,
  onFatalError: (message: string) => void,
) => SolverTransport;

/**
 * Transport par défaut : instancie un vrai `Worker` Web dans le navigateur,
 * et bascule proprement sur le runtime du protocole Worker en mémoire lorsque
 * `Worker` n'est pas disponible (environnement de test Node/Vitest ou SSR).
 */
export const createDefaultSolverTransport: SolverTransportFactory = (
  onMessage,
  onFatalError,
) => {
  if (typeof Worker !== "undefined") {
    try {
      const worker = new Worker(
        new URL("./solver.worker.ts", import.meta.url),
        { type: "module" },
      );

      const handleMessage = (
        event: MessageEvent<SolverWorkerOutgoingMessage>,
      ) => {
        onMessage(event.data);
      };

      const handleError = (event: ErrorEvent) => {
        onFatalError(
          event.message || "Erreur d'exécution dans le Web Worker du solveur.",
        );
      };

      worker.addEventListener("message", handleMessage);
      worker.addEventListener("error", handleError);

      return {
        send: (msg) => {
          worker.postMessage(msg);
        },
        dispose: () => {
          worker.removeEventListener("message", handleMessage);
          worker.removeEventListener("error", handleError);
          worker.terminate();
        },
      };
    } catch {
      // Repli sur le runtime du protocole Worker si l'environnement refuse `new Worker`
    }
  }

  const runtime = createSolverWorkerRuntime((outgoing) => {
    onMessage(outgoing);
  });

  return {
    send: (msg) => {
      void runtime.handleMessage(msg);
    },
    dispose: () => {
      runtime.dispose();
    },
  };
};

export interface RunSolverJobParams {
  blueprint: MapBlueprint;
  catalog: CatalogSnapshot;
  terrainResolution?: number;
  onProgress?: (progress: SolveProgress) => void;
  transportFactory?: SolverTransportFactory;
}

export interface RunningSolverJob {
  requestId: string;
  promise: Promise<
    | { status: "done"; world: WorldSolution }
    | { status: "cancelled" }
    | { status: "error"; message: string }
  >;
  cancel: () => void;
}

let nextRequestCounter = 1;

/**
 * Lance une résolution du `WorldSolver` via le protocole Worker avec suivi de
 * progression par étape et annulation immédiate.
 */
export function startSolverWorkerJob(
  params: RunSolverJobParams,
): RunningSolverJob {
  const requestId = `solve-${nextRequestCounter++}-${params.blueprint.seed}`;
  const factory = params.transportFactory ?? createDefaultSolverTransport;

  let settled = false;
  let transport: SolverTransport | null = null;
  let resolvePromise!: (
    value:
      | { status: "done"; world: WorldSolution }
      | { status: "cancelled" }
      | { status: "error"; message: string },
  ) => void;

  const promise = new Promise<
    | { status: "done"; world: WorldSolution }
    | { status: "cancelled" }
    | { status: "error"; message: string }
  >((resolve) => {
    resolvePromise = resolve;
  });

  const finalize = (
    result:
      | { status: "done"; world: WorldSolution }
      | { status: "cancelled" }
      | { status: "error"; message: string },
  ) => {
    if (settled) return;
    settled = true;
    transport?.dispose();
    transport = null;
    resolvePromise(result);
  };

  transport = factory(
    (msg) => {
      if (msg.requestId !== requestId || settled) return;
      if (msg.type === "progress") {
        params.onProgress?.(msg.progress);
      } else if (msg.type === "complete") {
        finalize({ status: "done", world: msg.world });
      } else if (msg.type === "cancelled") {
        finalize({ status: "cancelled" });
      } else if (msg.type === "error") {
        finalize({ status: "error", message: msg.message });
      }
    },
    (fatalMessage) => {
      finalize({ status: "error", message: fatalMessage });
    },
  );

  transport.send({
    type: "solve",
    requestId,
    blueprint: params.blueprint,
    catalog: params.catalog,
    terrainResolution: params.terrainResolution,
  });

  const cancel = () => {
    if (settled) return;
    try {
      transport?.send({ type: "cancel", requestId });
    } finally {
      finalize({ status: "cancelled" });
    }
  };

  return {
    requestId,
    promise,
    cancel,
  };
}

/**
 * Le Studio n'a qu'un calcul à la fois, quel que soit le panneau qui l'a lancé. `launch` numérote les
 * demandes : une demande dépassée (nouvelle demande, annulation, démontage) ne touche plus au store.
 */
let launch = 0;
let active: { job: RunningSolverJob; owner: object } | null = null;

function stopActiveJob(): void {
  launch += 1;
  const running = active;
  active = null;
  running?.job.cancel();
}

/**
 * Hook React pilotant le `WorldSolver` dans un Web Worker et synchronisant
 * la progression par étape avec le store Zustand du Studio.
 */
export function useSolver(transportFactory?: SolverTransportFactory) {
  const [owner] = useState(() => ({}));

  const solverStatus = useStudioStore((s) => s.solverStatus);
  const solverProgress = useStudioStore((s) => s.solverProgress);
  const solverError = useStudioStore((s) => s.solverError);

  const cancelSolve = useCallback(() => {
    stopActiveJob();
    const state = useStudioStore.getState();
    if (state.solverStatus === "solving") {
      state.setSolverStatus("cancelled");
    }
  }, []);

  useEffect(() => {
    return () => {
      if (active?.owner !== owner) return;
      stopActiveJob();
      const state = useStudioStore.getState();
      if (state.solverStatus === "solving") state.setSolverStatus("idle");
    };
  }, [owner]);

  const solveBlueprint = useCallback(
    async (
      blueprintOverride?: MapBlueprint,
      options?: { terrainResolution?: number },
    ): Promise<WorldSolution | null> => {
      // Annule tout calcul précédent en cours
      stopActiveJob();
      const mine = launch;

      const store = useStudioStore.getState();
      const targetBlueprint = blueprintOverride ?? store.blueprint;
      if (!targetBlueprint) {
        store.setSolverStatus(
          "error",
          "Aucun MapBlueprint valide à résoudre. Générez ou validez d'abord une réponse JSON.",
        );
        return null;
      }

      const catalog = await store.ensureCatalog();
      if (mine !== launch) return null;
      store.setBlueprint(targetBlueprint);
      store.setSolverProgress({
        stage: "terrain",
        stageIndex: 0,
        stageCount: 9,
        fraction: 0,
        message: "Démarrage du Worker…",
      });
      store.setSolverStatus("solving", null);

      const job = startSolverWorkerJob({
        blueprint: targetBlueprint,
        catalog,
        terrainResolution: options?.terrainResolution,
        transportFactory,
        onProgress: (progress) => {
          useStudioStore.getState().setSolverProgress(progress);
        },
      });
      active = { job, owner };

      const outcome = await job.promise;
      if (mine !== launch) return null;
      active = null;

      const latestStore = useStudioStore.getState();
      if (outcome.status === "done") {
        latestStore.setWorld(outcome.world);
        latestStore.setSolverStatus("done", null);
        return outcome.world;
      }

      if (outcome.status === "cancelled") {
        latestStore.setSolverStatus("cancelled", null);
        return null;
      }

      latestStore.setSolverStatus("error", outcome.message);
      return null;
    },
    [owner, transportFactory],
  );

  /**
   * Chaîne complète de bout en bout :
   * Saisie (prompt, taille, graine) → `authoring.buildPrompt` → réponse IA
   * → `authoring.parseResponse` → `solver.solve` (Web Worker) → `world`.
   */
  const runPromptToWorldPipeline = useCallback(
    async (options?: {
      useSimulatedResponse?: boolean;
      terrainResolution?: number;
      fetchImpl?: typeof fetch;
    }): Promise<WorldSolution | null> => {
      const store = useStudioStore.getState();
      const catalog = await store.ensureCatalog();

      const parseResult =
        options?.useSimulatedResponse || store.aiMode === "copy_paste"
          ? await store.simulateAiResponse(catalog)
          : await store.requestAiBlueprintWithBrowserKey({
              catalogOverride: catalog,
              fetchImpl: options?.fetchImpl,
            });

      if (!parseResult.ok || !parseResult.blueprint) {
        return null;
      }

      return await solveBlueprint(parseResult.blueprint, {
        terrainResolution: options?.terrainResolution,
      });
    },
    [solveBlueprint],
  );

  return {
    solverStatus,
    solverProgress,
    solverError,
    isSolving: solverStatus === "solving",
    solveBlueprint,
    runPromptToWorldPipeline,
    cancelSolve,
  };
}
