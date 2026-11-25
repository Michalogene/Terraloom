import type { EngineBundle } from "@terraloom/contracts";
import { mockLlmBlueprintResponse } from "@terraloom/contracts/mocks";
import { createExporters } from "@terraloom/exporters";
import { createAuthoringKit, createWorldSolver } from "@terraloom/world-solver";
import { loadCatalog } from "@/lib/catalog/loader";

/** Réponse d'IA SIMULÉE (démonstration sans clé) : le Studio la signale comme telle. */
export { mockLlmBlueprintResponse };

/**
 * POINT D'INTÉGRATION UNIQUE entre le site et les moteurs.
 *
 * Tout le code de apps/web obtient le solveur, le kit de rédaction, les exporteurs et le
 * catalogue par `getEngine()` — jamais autrement. Le solveur est pur : ce module est chargé tel quel
 * par le fil principal, par le Web Worker (`features/studio/solver.worker.ts`) et par le serveur.
 *
 * `loadCatalog()` rend l'instantané publié complété par le catalogue de départ ; pour savoir d'où il
 * vient (et l'afficher), utiliser `loadCatalog` de `@/lib/catalog/loader`.
 */
let bundle: EngineBundle | null = null;

export function getEngine(): EngineBundle {
  bundle ??= {
    solver: createWorldSolver(),
    authoring: createAuthoringKit(),
    exporters: createExporters(),
    loadCatalog: async () => (await loadCatalog()).catalog,
  };
  return bundle;
}
