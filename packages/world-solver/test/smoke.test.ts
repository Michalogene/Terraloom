import { describe, expect, it } from "vitest";
import { CONTRACTS_VERSION } from "@terraloom/contracts";
import { WORLD_SOLVER_VERSION, createWorldSolver } from "../src/index";

describe("world-solver (point d'entrée)", () => {
  it("résout les contrats partagés et expose le moteur", () => {
    expect(CONTRACTS_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(WORLD_SOLVER_VERSION).toBe("0.1.0");
    const solver = createWorldSolver();
    expect(solver.version).toBe(WORLD_SOLVER_VERSION);
    expect(typeof solver.solve).toBe("function");
  });
});
