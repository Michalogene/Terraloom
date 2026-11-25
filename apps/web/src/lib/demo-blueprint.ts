import { MapBlueprintSchema, type MapBlueprint } from "@terraloom/contracts";
import { MOCK_BLUEPRINT } from "@terraloom/contracts/mocks";

/**
 * Blueprint de démonstration (une intention, aucune géométrie) proposé à l'ouverture du Studio.
 * Le monde correspondant est calculé par le vrai solveur, dans le navigateur.
 */
export function getDemoBlueprint(): MapBlueprint {
  return MapBlueprintSchema.parse(MOCK_BLUEPRINT);
}
