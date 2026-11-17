import { describe, expect, it } from "vitest";
import { CONTRACTS_VERSION } from "@terraloom/contracts";
import { WORLD_SOLVER_VERSION } from "../src/index";

describe("world-solver (squelette)", () => {
  it("résout les contrats partagés", () => {
    expect(CONTRACTS_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(WORLD_SOLVER_VERSION).toBe("0.0.0");
  });
});
