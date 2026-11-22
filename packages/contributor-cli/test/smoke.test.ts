import { describe, expect, it } from "vitest";
import { RPC } from "@terraloom/contracts";
import { CLI_VERSION } from "../src/index";

describe("contributor-cli (squelette)", () => {
  it("connaît les RPC du protocole de tâches", () => {
    expect(RPC.claimTask).toBe("claim_task");
    expect(CLI_VERSION).toBe("0.2.0");
  });
});
