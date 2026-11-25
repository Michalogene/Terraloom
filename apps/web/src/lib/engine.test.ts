import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { WorldSolutionSchema, countInstances } from "@terraloom/contracts";
import { getDemoBlueprint } from "@/lib/demo-blueprint";
import { getEngine } from "@/lib/engine";

describe("point d'intégration des moteurs", () => {
  it("fournit les vrais moteurs, pas les simulés", () => {
    const engine = getEngine();
    expect(engine.solver.name).toBe("terraloom-world-solver");
    expect(engine.solver.version).not.toBe("0.0.0");
    expect(Object.keys(engine.exporters).sort()).toEqual(["generic", "godot", "unity", "unreal"]);
    expect(getEngine()).toBe(engine);
  });

  it("calcule un monde valide, aux invariants prouvés, à froid (sans réseau ni contribution)", async () => {
    const engine = getEngine();
    const catalog = await engine.loadCatalog();
    const world = await engine.solver.solve(getDemoBlueprint(), catalog, { terrainResolution: 129 });
    expect(() => WorldSolutionSchema.parse(world)).not.toThrow();
    expect(world.report.invariants.length).toBeGreaterThanOrEqual(6);
    expect(world.report.invariants.filter((i) => !i.passed)).toEqual([]);
    expect(world.catalogVersion).toBe(catalog.version);
    expect(countInstances(world)).toBe(world.report.totalInstances);
    expect(countInstances(world)).toBeGreaterThan(1000);
  }, 60_000);

  it("les moteurs ne s'importent que par ce module (et le catalogue de départ par son chargeur)", () => {
    const root = path.resolve(import.meta.dirname, "..");
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = path.join(dir, e.name);
        return e.isDirectory() ? walk(full) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [full] : [];
      });
    const importers = walk(root)
      .filter((f) => /from "@terraloom\/(world-solver|exporters|starter-catalog)"/.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(root, f).replaceAll("\\", "/"))
      .sort();
    expect(importers).toEqual(["lib/catalog/loader.ts", "lib/engine.ts"]);
  });
});
