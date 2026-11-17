import type { EngineBundle } from "@terraloom/contracts";
import {
  createMockEngine,
  mockLlmBlueprintResponse,
} from "@terraloom/contracts/mocks";

export { mockLlmBlueprintResponse };

/**
 * POINT D'INTÉGRATION UNIQUE entre le site et les moteurs.
 *
 * Tout le code de apps/web obtient le solveur, le kit de rédaction, les exporteurs et le
 * catalogue par `getEngine()` — jamais autrement. Pendant les sessions parallèles, ce sont
 * les moteurs simulés. À la phase d'intégration (ARCHITECTURE.md §10), seul ce fichier change
 * pour brancher @terraloom/world-solver et @terraloom/exporters.
 */
let bundle: EngineBundle | null = null;

export function getEngine(): EngineBundle {
  bundle ??= createMockEngine();
  return bundle;
}
