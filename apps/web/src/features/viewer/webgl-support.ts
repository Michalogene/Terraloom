import { useSyncExternalStore } from "react";

/**
 * Détection de la prise en charge de WebGL et gestion de la perte de contexte.
 *
 * - `unknown` : rendu serveur ou pré-hydratation (on ne présume rien et on ne
 *   bloque pas le premier rendu) ;
 * - `supported` / `unsupported` : résultat de la sonde côté navigateur.
 */
export type WebGLSupport = "supported" | "unsupported" | "unknown";

/** Contexte minimal renvoyé par `canvas.getContext` utilisé par la sonde. */
interface ProbeContext {
  getExtension?: (name: string) => unknown;
}

/** Fabrique minimale de `<canvas>` (le `document` du navigateur, ou un double en test). */
export interface CanvasFactory {
  createElement(tagName: "canvas"): {
    getContext(contextId: string): unknown;
  };
}

const WEBGL_CONTEXT_IDS = ["webgl2", "webgl", "experimental-webgl"] as const;

/**
 * Sonde la prise en charge de WebGL en créant un `<canvas>` hors document.
 * Le contexte d'essai est immédiatement libéré (`WEBGL_lose_context`) pour ne
 * pas consommer l'un des rares contextes autorisés par le navigateur.
 */
export function detectWebGLSupport(factory?: CanvasFactory | null): WebGLSupport {
  const target: CanvasFactory | null =
    factory ?? (typeof document !== "undefined" ? (document as unknown as CanvasFactory) : null);
  if (!target) return "unknown";

  try {
    const canvas = target.createElement("canvas");
    for (const id of WEBGL_CONTEXT_IDS) {
      const ctx = canvas.getContext(id) as ProbeContext | null | undefined;
      if (ctx) {
        const loseExt = ctx.getExtension?.("WEBGL_lose_context") as
          | { loseContext?: () => void }
          | null
          | undefined;
        loseExt?.loseContext?.();
        return "supported";
      }
    }
    return "unsupported";
  } catch {
    return "unsupported";
  }
}

let cachedSupport: WebGLSupport | null = null;

/** Résultat mémorisé de la sonde (une seule création de contexte par session). */
export function getWebGLSupportSnapshot(): WebGLSupport {
  if (cachedSupport === null || cachedSupport === "unknown") {
    cachedSupport = detectWebGLSupport();
  }
  return cachedSupport;
}

/** Valeur côté serveur : on ne sait pas encore, le canvas est rendu normalement. */
export function getServerWebGLSupportSnapshot(): WebGLSupport {
  return "unknown";
}

/** Réinitialise le cache (tests). */
export function resetWebGLSupportCache(): void {
  cachedSupport = null;
}

function subscribeToNothing(): () => void {
  return () => {};
}

/**
 * Hook React : prise en charge de WebGL, sans effet ni re-rendu en cascade
 * (`useSyncExternalStore`, valeur stable une fois sondée).
 */
export function useWebGLSupport(): WebGLSupport {
  return useSyncExternalStore(
    subscribeToNothing,
    getWebGLSupportSnapshot,
    getServerWebGLSupportSnapshot,
  );
}

/** Cible minimale d'écoute de la perte de contexte (le `<canvas>` du renderer). */
export interface ContextLossTarget {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

/**
 * Écoute `webglcontextlost` / `webglcontextrestored` sur le canvas du renderer.
 * `preventDefault()` signale au navigateur que l'application sait restaurer le
 * contexte. Renvoie la fonction de désabonnement.
 */
export function attachContextLossListeners(
  target: ContextLossTarget,
  handlers: { onLost: () => void; onRestored?: () => void },
): () => void {
  const handleLost = (event: Event) => {
    event.preventDefault();
    handlers.onLost();
  };
  const handleRestored = () => {
    handlers.onRestored?.();
  };
  target.addEventListener("webglcontextlost", handleLost);
  target.addEventListener("webglcontextrestored", handleRestored);
  return () => {
    target.removeEventListener("webglcontextlost", handleLost);
    target.removeEventListener("webglcontextrestored", handleRestored);
  };
}

/** Message d'erreur lisible pour l'utilisateur, à partir de n'importe quelle valeur levée. */
export function describeCanvasError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return "Erreur inconnue pendant le rendu 3D.";
}
