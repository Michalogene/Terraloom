#!/usr/bin/env node
// Garde-fou git par couloir. Les deux agents partagent UN SEUL index git :
// un `git add .` ou un `git commit` nu embarquerait les fichiers de l'autre agent.
// Ce script est la seule façon autorisée de commiter.
//
//   node scripts/lane.mjs status <claude|gemini>
//       liste les fichiers modifiés et signale ceux qui sortent du couloir
//   node scripts/lane.mjs commit <claude|gemini> "message"
//       git add + git commit --only, strictement limités aux chemins du couloir
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LANES, ownedBy } from "./lanes.config.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const [, , action, lane, ...rest] = process.argv;

function git(args, { retry = false, input } = {}) {
  const attempts = retry ? 8 : 1;
  let last;
  for (let i = 0; i < attempts; i++) {
    last = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", input });
    const err = `${last.stderr ?? ""}`;
    // L'autre agent tient l'index : on attend et on réessaie.
    if (last.status !== 0 && /index\.lock|Unable to create .*\.lock/i.test(err)) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400 + i * 300);
      continue;
    }
    break;
  }
  return last;
}

function changedFiles() {
  const r = git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  if (r.status !== 0) {
    console.error(r.stderr || "git status a échoué (le dépôt est-il initialisé ?)");
    process.exit(1);
  }
  const entries = r.stdout.split("\0").filter(Boolean);
  const files = [];
  for (let i = 0; i < entries.length; i++) {
    const code = entries[i].slice(0, 2);
    files.push(entries[i].slice(3));
    // Renommage : l'entrée suivante est l'ancien nom, dont la suppression doit aussi être commitée.
    if (code[0] === "R") files.push(entries[++i]);
    else if (code[0] === "C") i++;
  }
  return [...new Set(files)];
}

if (!LANES[lane] || !["status", "commit"].includes(action)) {
  console.error('Usage : node scripts/lane.mjs <status|commit> <claude|gemini> ["message"]');
  process.exit(2);
}

const files = changedFiles();
const mine = files.filter((f) => ownedBy(lane, f));
const others = files.filter((f) => !ownedBy(lane, f));
const otherLane = lane === "claude" ? "gemini" : "claude";
const foreign = others.filter((f) => !ownedBy(otherLane, f)); // ni à moi, ni à l'autre agent => gelé

if (action === "status") {
  console.log(`Couloir ${lane} — ${LANES[lane].label}`);
  console.log(`\nÀ moi (${mine.length}) :`);
  for (const f of mine) console.log("  " + f);
  console.log(`\nÀ l'autre agent, À IGNORER (${others.length - foreign.length}) — ne pas lire, ne pas corriger, ne pas commiter.`);
  if (foreign.length > 0) {
    console.log(`\n⚠ Fichiers GELÉS modifiés (${foreign.length}) :`);
    for (const f of foreign) console.log("  " + f);
    console.log("  Si c'est vous : annulez (git checkout -- <fichier>). Sinon, signalez-le dans votre TRACK.");
  }
  process.exit(0);
}

// --- commit ---
const message = rest.join(" ").trim();
if (!message) {
  console.error(`Message de commit manquant : npm run commit:${lane} -- "feat(...): ..."`);
  process.exit(2);
}
if (mine.length === 0) {
  console.log("Rien à commiter dans ce couloir.");
  process.exit(0);
}
// La liste EXACTE des fichiers modifiés du couloir, passée par l'entrée standard
// (pas de limite de longueur de ligne de commande, pas de chemin inexistant).
const list = mine.join("\0");
const fromStdin = ["--pathspec-from-file=-", "--pathspec-file-nul"];
const present = mine.filter((f) => existsSync(join(ROOT, f)));
const deleted = mine.filter((f) => !existsSync(join(ROOT, f)));
if (present.length > 0) {
  const add = git(["add", ...fromStdin], { retry: true, input: present.join("\0") });
  if (add.status !== 0) {
    console.error(add.stderr);
    process.exit(1);
  }
}
if (deleted.length > 0) {
  // Fichiers supprimés : on retire de l'index (sans erreur si la suppression est déjà indexée).
  const rm = git(["rm", "--cached", "--quiet", "--ignore-unmatch", ...fromStdin], { retry: true, input: deleted.join("\0") });
  if (rm.status !== 0) {
    console.error(rm.stderr);
    process.exit(1);
  }
}
// `--only` : ne commite QUE ces chemins, même si l'autre agent a des fichiers indexés.
const commit = git(["commit", "--only", "-m", `[${lane}] ${message}`, ...fromStdin], { retry: true, input: list });
process.stdout.write(commit.stdout ?? "");
process.stderr.write(commit.stderr ?? "");
process.exit(commit.status ?? 1);
