import { describe, expect, it } from "vitest";
import { WorldSolutionSchema, countInstances } from "@terraloom/contracts";
import { MOCK_BLUEPRINT } from "@terraloom/contracts/mocks";
import { getEngine } from "@/lib/engine";

describe("point d'intégration des moteurs", () => {
  it("génère un monde valide de 500 instances à partir du blueprint simulé", async () => {
    const engine = getEngine();
    const catalog = await engine.loadCatalog();
    const world = await engine.solver.solve(MOCK_BLUEPRINT, catalog);
    expect(() => WorldSolutionSchema.parse(world)).not.toThrow();
    expect(countInstances(world)).toBe(500);
  }, 15000);
});
