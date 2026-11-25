import type { BlueprintAuthoringKit } from "@terraloom/contracts";
import {
  WORLD_SOLVER_NAME,
  WORLD_SOLVER_VERSION,
  createAuthoringKit,
  isBlockingIssue,
} from "@terraloom/world-solver";

/**
 * Part des moteurs utilisable par le fil principal du navigateur : léger, sans le solveur ni les
 * exporteurs, qui ne s'exécutent que dans le Web Worker (voir `engine.ts`).
 */
export { isBlockingIssue };

/** Identité du solveur qui tourne dans le Worker. */
export const SOLVER_INFO = { name: WORLD_SOLVER_NAME, version: WORLD_SOLVER_VERSION } as const;

let kit: BlueprintAuthoringKit | null = null;

export function getAuthoringKit(): BlueprintAuthoringKit {
  kit ??= createAuthoringKit();
  return kit;
}
