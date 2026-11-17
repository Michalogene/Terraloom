import { describe, expect, it } from "vitest";
import { WORLD_PACKAGE_FORMAT } from "@terraloom/contracts";
import { EXPORTERS_VERSION } from "../src/index";

describe("exporters (squelette)", () => {
  it("connaît le format de paquet", () => {
    expect(WORLD_PACKAGE_FORMAT).toBe("terraloom.world");
    expect(EXPORTERS_VERSION).toBe("0.0.0");
  });
});
