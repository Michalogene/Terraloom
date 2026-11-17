#!/usr/bin/env node
// Auto-vérification par couloir. Chaque agent ne lance QUE la sienne.
//   node scripts/verify.mjs claude          -> contrats + typecheck + tests de packages/
//   node scripts/verify.mjs gemini          -> contrats + typecheck + lint + tests de apps/
//   node scripts/verify.mjs gemini --full   -> idem + `next build`
// Aucune étape d'un couloir ne lit les fichiers en cours d'écriture de l'autre couloir.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const lane = process.argv[2];
const full = process.argv.includes("--full");

const PLANS = {
  claude: {
    dir: "packages",
    steps: [
      ["contrats gelés", "node", ["scripts/contracts-lock.mjs", "check"], "."],
      ["typecheck packages/", "npm", ["run", "typecheck", "--silent"], "packages"],
      ["tests packages/", "npm", ["run", "test", "--silent"], "packages"],
    ],
  },
  gemini: {
    dir: "apps",
    steps: [
      ["contrats gelés", "node", ["scripts/contracts-lock.mjs", "check"], "."],
      ["typecheck apps/", "npm", ["run", "typecheck", "--silent"], "apps"],
      ["lint apps/", "npm", ["run", "lint", "--silent"], "apps"],
      ["tests apps/", "npm", ["run", "test", "--silent"], "apps"],
      ...(full ? [["build apps/", "npm", ["run", "build", "--silent"], "apps"]] : []),
    ],
  },
};

const plan = PLANS[lane];
if (!plan) {
  console.error("Usage : node scripts/verify.mjs <claude|gemini> [--full]");
  process.exit(2);
}
if (!existsSync(join(ROOT, plan.dir, "node_modules"))) {
  console.error(`Dépendances absentes dans ${plan.dir}/. Lancez : npm run setup:${lane}`);
  process.exit(1);
}

const results = [];
let failed = false;
for (const [name, cmd, args, cwd] of plan.steps) {
  if (failed) {
    results.push([name, "IGNORÉ", 0]);
    continue;
  }
  console.log(`\n━━ ${name} ━━`);
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: join(ROOT, cwd), stdio: "inherit", shell: process.platform === "win32" });
  const ok = r.status === 0;
  results.push([name, ok ? "OK" : "ÉCHEC", Date.now() - t0]);
  if (!ok) failed = true;
}

console.log(`\n══ verify:${lane} ══`);
for (const [name, status, ms] of results) {
  const mark = status === "OK" ? "✔" : status === "ÉCHEC" ? "✖" : "–";
  console.log(` ${mark} ${name.padEnd(22)} ${status}${ms ? `  (${(ms / 1000).toFixed(1)}s)` : ""}`);
}
console.log(failed ? "\nRÉSULTAT : ÉCHEC — corrigez avant de marquer le jalon [x] TERMINÉ." : "\nRÉSULTAT : OK");
process.exit(failed ? 1 : 0);
