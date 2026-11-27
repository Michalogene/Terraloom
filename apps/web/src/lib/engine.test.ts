import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { WorldSolutionSchema, countInstances } from "@terraloom/contracts";
import { MOCK_BLUEPRINT, mockLlmBlueprintResponse } from "@terraloom/contracts/mocks";
import { getDemoBlueprint, simulateLlmBlueprintResponse } from "@/lib/demo-blueprint";
import { getEngine } from "@/lib/engine";
import { SOLVER_INFO } from "@/lib/engine-client";

describe("point d'intégration des moteurs", () => {
  it("fournit les vrais moteurs, pas les simulés", () => {
    const engine = getEngine();
    expect(engine.solver.name).toBe("terraloom-world-solver");
    expect(engine.solver.version).not.toBe("0.0.0");
    expect(Object.keys(engine.exporters).sort()).toEqual(["generic", "godot", "unity", "unreal"]);
    expect(getEngine()).toBe(engine);
  });

  it("le blueprint et la réponse simulée recopiés restent identiques à ceux des contrats", () => {
    expect(getDemoBlueprint()).toEqual(MOCK_BLUEPRINT);
    const request = { prompt: "Un port", sizeM: 2048, seed: 5 };
    expect(simulateLlmBlueprintResponse(request)).toBe(mockLlmBlueprintResponse(request));
    expect(SOLVER_INFO).toEqual({ name: getEngine().solver.name, version: getEngine().solver.version });
  });

  it("le code du navigateur n'entraîne ni les données simulées, ni le solveur, ni les exporteurs", () => {
    const root = path.resolve(import.meta.dirname, "..");
    const resolve = (from: string, spec: string): string | null => {
      if (!spec.startsWith("@/") && !spec.startsWith(".")) return null;
      const base = spec.startsWith("@/") ? path.join(root, spec.slice(2)) : path.resolve(path.dirname(from), spec);
      return (
        [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")].find(
          (f) => fs.existsSync(f) && fs.statSync(f).isFile(),
        ) ?? null
      );
    };
    // Imports statiques seulement : un `import()` est chargé à la demande, un Worker est à part.
    const staticImports = (file: string): string[] =>
      [...fs.readFileSync(file, "utf8").matchAll(/^(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?"([^"]+)"/gm)].map((m) => m[1]!);
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = path.join(dir, e.name);
        return e.isDirectory() ? walk(full) : /(?<!\.test)\.tsx?$/.test(e.name) ? [full] : [];
      });
    const clientRoots = walk(root).filter((f) => /^"use client"/.test(fs.readFileSync(f, "utf8")));
    expect(clientRoots.length).toBeGreaterThan(20);

    const seen = new Set<string>();
    const queue = [...clientRoots];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const spec of staticImports(file)) {
        expect(spec, file).not.toBe("@terraloom/contracts/mocks");
        expect(spec, file).not.toBe("@terraloom/exporters");
        const target = resolve(file, spec);
        if (target) queue.push(target);
      }
    }
    const reached = [...seen].map((f) => path.relative(root, f).replaceAll("\\", "/"));
    for (const heavy of ["lib/engine.ts", "lib/data/index.ts", "lib/data/mock-source.ts", "features/studio/solver.worker.ts"]) {
      expect(reached).not.toContain(heavy);
    }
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

  it("les moteurs ne s'importent que par ces modules (et le catalogue de départ par son chargeur)", () => {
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
    // files.ts et serve.ts : index des fichiers livrés avec le socle (route `/catalog-files/…`).
    expect(importers).toEqual([
      "lib/catalog/files.ts",
      "lib/catalog/loader.ts",
      "lib/catalog/serve.ts",
      "lib/engine-client.ts",
      "lib/engine.ts",
    ]);
  });
});
