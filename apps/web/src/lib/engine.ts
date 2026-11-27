import type { EngineBundle } from "@terraloom/contracts";
import { createExporters } from "@terraloom/exporters";
import { createWorldSolver } from "@terraloom/world-solver";
import { studioFetchBytes } from "@/lib/catalog/files";
import { loadCatalog } from "@/lib/catalog/loader";
import { getAuthoringKit } from "@/lib/engine-client";

/**
 * POINT D'INTÉGRATION entre le site et les moteurs : solveur, kit de rédaction, exporteurs, catalogue.
 *
 * Réservé au Web Worker (`features/studio/solver.worker.ts`), au serveur et aux tests : ce module
 * entraîne le solveur et les exporteurs. Le fil principal du navigateur passe par `engine-client`
 * (kit de rédaction, identité du solveur), qui ne les embarque pas.
 *
 * `loadCatalog()` rend l'instantané publié complété par le catalogue de départ ; pour savoir d'où il
 * vient (et l'afficher), utiliser `loadCatalog` de `@/lib/catalog/loader`.
 */
let bundle: EngineBundle | null = null;

export function getEngine(): EngineBundle {
  bundle ??= {
    solver: createWorldSolver(),
    authoring: getAuthoringKit(),
    // Fichiers du catalogue de départ embarqués depuis la route du site (`/catalog-files/…`).
    exporters: createExporters({ fetchBytes: studioFetchBytes }),
    loadCatalog: async () => (await loadCatalog()).catalog,
  };
  return bundle;
}
