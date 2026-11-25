import type {
  SolverWorkerIncomingMessage,
  SolverWorkerOutgoingMessage,
} from "./solver.worker";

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

  // Chargé à la demande : le solveur n'entre pas dans le bundle du fil principal.
  const runtime = import("./solver.worker").then((module) =>
    module.createSolverWorkerRuntime(onMessage),
  );
  runtime.catch(() => onFatalError("Le moteur n'a pas pu être chargé."));

  return {
    send: (msg) => {
      runtime.then((r) => r.handleMessage(msg)).catch(() => {});
    },
    dispose: () => {
      runtime.then((r) => r.dispose()).catch(() => {});
    },
  };
};
