/**
 * Critères d'écologie du banc (ARCHITECTURE.md §0.1, lot E1), sans Godot.
 *
 *   npm --prefix packages run --silent ecology                    mesure le monde du banc et rend le rapport
 *   npm --prefix packages run --silent ecology -- --json          statistiques brutes en JSON
 *   npm --prefix packages run --silent ecology -- --map <png>     carte vue de dessus des espèces (relief ombré,
 *                                                                 eau, routes, houppiers ; 1 px = 1 m)
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STARTER_CATALOG } from "@terraloom/starter-catalog";
import { createWorldSolver } from "@terraloom/world-solver";
import { encodePng } from "@terraloom/exporters";
import { sampleTerrainHeight, sampleTerrainSlopeDeg, type Vec3, type WorldSolution } from "@terraloom/contracts";
import { loadBenchBlueprint } from "./bench";
import { ecologyStats, plantsOf } from "./bench/ecology";
import { checkEcology, ecologyReport } from "./bench/ecology-criteria";

/** Couleurs des espèces du socle sur la carte ; les autres en noir. */
export const SPECIES_COLORS: Readonly<Record<string, readonly [number, number, number]>> = {
  "starter.tree.oak": [24, 92, 30],
  "starter.tree.birch": [235, 225, 70],
  "starter.bush.hazel": [225, 120, 35],
  "starter.bush.shrub_02": [150, 50, 190],
};

/** Carte RGBA vue de dessus (1 px par mètre au plus, 2048 px de côté au plus). */
export function ecologyMap(world: WorldSolution): { width: number; height: number; channels: 4; data: Uint8Array } {
  const t = world.terrain;
  const S = t.sizeM;
  const N = Math.min(2048, Math.round(S));
  const px = S / N;
  const half = S / 2;
  const img = new Uint8Array(N * N * 4);
  const span = t.maxHeightM - t.minHeightM || 1;
  for (let r = 0; r < N; r++)
    for (let c = 0; c < N; c++) {
      const x = -half + (c + 0.5) * px;
      const z = -half + (r + 0.5) * px;
      const h = (sampleTerrainHeight(t, x, z) - t.minHeightM) / span;
      const v = Math.max(0, Math.min(255, 150 + 80 * h - 2 * sampleTerrainSlopeDeg(t, x, z)));
      const i = (r * N + c) * 4;
      img[i] = v * 0.95;
      img[i + 1] = v;
      img[i + 2] = v * 0.8;
      img[i + 3] = 255;
    }
  const dot = (x: number, z: number, rad: number, rgb: readonly number[]) => {
    const c0 = Math.round((x + half) / px);
    const r0 = Math.round((z + half) / px);
    const R = Math.ceil(rad);
    for (let dr = -R; dr <= R; dr++)
      for (let dc = -R; dc <= R; dc++) {
        if (dr * dr + dc * dc > rad * rad + 0.5) continue;
        const rr = r0 + dr;
        const cc = c0 + dc;
        if (rr < 0 || cc < 0 || rr >= N || cc >= N) continue;
        const i = (rr * N + cc) * 4;
        img[i] = rgb[0] as number;
        img[i + 1] = rgb[1] as number;
        img[i + 2] = rgb[2] as number;
      }
  };
  const line = (pts: readonly Vec3[], rad: number, rgb: readonly number[]) => {
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k] as Vec3;
      const b = pts[k + 1] as Vec3;
      const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / px));
      for (let s = 0; s <= steps; s++) dot(a[0] + ((b[0] - a[0]) * s) / steps, a[2] + ((b[2] - a[2]) * s) / steps, rad, rgb);
    }
  };
  for (const s of world.roads.segments) line(s.points, s.widthM / 2 / px, [120, 100, 80]);
  for (const rv of world.water.rivers) line(rv.points, Math.max(1, rv.widthM / 2 / px), [40, 80, 230]);
  const plants = plantsOf(world);
  for (const p of plants) if (!p.tree) dot(p.x, p.z, 1, SPECIES_COLORS[p.assetId] ?? [0, 0, 0]);
  for (const p of plants) if (p.tree) dot(p.x, p.z, Math.max(1, (0.45 * p.crownM) / px), SPECIES_COLORS[p.assetId] ?? [0, 0, 0]);
  return { width: N, height: N, channels: 4, data: img };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const world = await createWorldSolver().solve(loadBenchBlueprint(), STARTER_CATALOG);
  const m = args.indexOf("--map");
  if (m >= 0) {
    const out = resolve(args[m + 1] ?? "ecologie.png");
    writeFileSync(out, encodePng(ecologyMap(world)));
    console.log(`écologie : carte écrite dans ${out}`);
  }
  const stats = ecologyStats(world);
  if (args.includes("--json")) console.log(JSON.stringify(stats, null, 1));
  else console.log(ecologyReport(stats, checkEcology(stats, STARTER_CATALOG)));
}
