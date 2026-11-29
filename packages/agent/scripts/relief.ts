/**
 * Critères de relief du banc (ARCHITECTURE.md §0.1, lot R1), sans Godot.
 *
 *   npm --prefix packages run --silent relief                      mesure le monde du banc, le compare à la référence
 *   npm --prefix packages run --silent relief -- --calibrate <dir>  mesure les MNT GeoTIFF de <dir> (tiles.json) et
 *                                                                   réécrit test/bench/relief-reference.json
 *
 * Les MNT de calage ne sont jamais distribués : seules leurs statistiques, leur provenance et leur empreinte
 * SHA-256 entrent dans le dépôt (`docs/r1/calage-relief.md`).
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STARTER_CATALOG } from "@terraloom/starter-catalog";
import { createWorldSolver, sha256Hex } from "@terraloom/world-solver";
import type { WorldSolution } from "@terraloom/contracts";
import { loadBenchBlueprint } from "./bench";
import { readGeoTiff } from "./bench/dem";
import { RELIEF_REFERENCE, checkRelief, reliefReport, writeReference, type ReliefTile } from "./bench/relief-criteria";
import { reliefStats, type ReliefGrid } from "./bench/relief";

/** Grille du terrain d'un monde résolu (pas natif de la maille). */
export function terrainGrid(world: WorldSolution): ReliefGrid {
  const t = world.terrain;
  return { cols: t.resolution, rows: t.resolution, spacingM: t.sizeM / (t.resolution - 1), data: t.heights };
}

async function calibrate(dir: string): Promise<void> {
  const index = JSON.parse(readFileSync(join(dir, "tiles.json"), "utf8")) as Record<string, { id: string; href: string }>;
  const files = readdirSync(dir).filter((f) => f.endsWith(".tif"));
  const tiles: ReliefTile[] = [];
  for (const [name, t] of Object.entries(index).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const file = files.find((f) => t.href.endsWith(f));
    if (!file) throw new Error(`tuile ${name} absente de ${dir}`);
    const bytes = new Uint8Array(readFileSync(join(dir, file)));
    const dem = readGeoTiff(bytes);
    const stats = reliefStats({ cols: dem.cols, rows: dem.rows, spacingM: dem.spacingM, data: dem.data });
    tiles.push({ name, id: t.id, source: t.href, sha256: sha256Hex(bytes), stats });
    console.log(`${name.padEnd(14)} relief ${stats.reliefM.toFixed(0)} m, pente moy. ${stats.slope.meanDeg.toFixed(1)}°, Dd ${stats.drainage.densityPerKm.toFixed(1)} km/km², nyquist ${stats.grid.nyquistRatio.toFixed(3)}, axes ${stats.grid.axisExcess.toFixed(3)}`);
  }
  const path = writeReference(tiles);
  console.log(`relief : référence écrite dans ${path}`);
}

async function measureBench(): Promise<void> {
  const world = await createWorldSolver().solve(loadBenchBlueprint(), STARTER_CATALOG);
  const stats = reliefStats(terrainGrid(world));
  const check = checkRelief(stats, RELIEF_REFERENCE);
  console.log(reliefReport(stats, check));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const i = args.indexOf("--calibrate");
  await (i >= 0 ? calibrate(resolve(args[i + 1] ?? ".")) : measureBench());
}
