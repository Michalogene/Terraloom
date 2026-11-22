import { describe, expect, it } from "vitest";
import { ASSET_STANDARD } from "@terraloom/contracts";
import { BLENDER_SDK_VERSION } from "../src/index";

describe("blender-sdk (squelette)", () => {
  it("connaît le standard d'asset", () => {
    expect(ASSET_STANDARD.unitMeters).toBe(1);
    expect(BLENDER_SDK_VERSION).toBe("0.3.0");
  });
});
