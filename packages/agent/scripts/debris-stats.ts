/**
 * Débris du monde du banc [lot S1] : effectifs par asset et par couche de débris, état de surface moyen, densités
 * sur les terres analysées. Diagnostic (pas un critère du §0.1) :
 *
 *   npm --prefix packages exec -- tsx agent/scripts/debris-stats.ts
 */
import { STARTER_CATALOG } from "@terraloom/starter-catalog";
import { createWorldSolver } from "@terraloom/world-solver";
import { loadBenchBlueprint } from "./bench";

const bp = loadBenchBlueprint();
const world = await createWorldSolver().solve(bp, STARTER_CATALOG);
const assets = new Map(STARTER_CATALOG.assets.map((a) => [a.id, a]));
const rows = new Map<string, { n: number; moss: number; decay: number; surfaced: number }>();
for (const b of world.instances) {
  const a = assets.get(b.assetId);
  if (!a || (a.category !== "rock" && !a.tags.includes("deadwood"))) continue;
  const r = rows.get(b.assetId) ?? { n: 0, moss: 0, decay: 0, surfaced: 0 };
  r.n += b.count;
  if (b.surface) {
    for (let i = 0; i < b.count; i++) {
      r.moss += (b.surface[i * 4] as number) / 255;
      r.decay += (b.surface[i * 4 + 1] as number) / 255;
    }
    r.surfaced += b.count;
  }
  rows.set(b.assetId, r);
}
const ha = (bp.world.sizeM * bp.world.sizeM) / 1e4;
console.log(`Monde du banc : ${world.report.totalInstances} instances, ${ha.toFixed(0)} ha.`);
console.log("| Asset | n | /ha | mousse moyenne | âge moyen |");
console.log("|---|---|---|---|---|");
let total = 0;
for (const [id, r] of [...rows.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1))) {
  total += r.n;
  const m = r.surfaced ? (r.moss / r.surfaced).toFixed(2) : "—";
  const d = r.surfaced ? (r.decay / r.surfaced).toFixed(2) : "—";
  console.log(`| ${id} | ${r.n} | ${(r.n / ha).toFixed(1)} | ${m} | ${d} |`);
}
console.log(`Total débris : ${total} (${(total / ha).toFixed(1)}/ha).`);
for (const w of world.report.warnings) if (w.stage === "scatter") console.log(`avertissement : ${w.code} — ${w.message}`);
