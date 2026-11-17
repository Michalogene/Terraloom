#!/usr/bin/env node
// Scellé des contrats : empreinte SHA-256 de tous les fichiers gelés.
//   node scripts/contracts-lock.mjs check   -> échoue si un fichier gelé a changé
//   node scripts/contracts-lock.mjs seal --architect   -> re-scelle (réservé à l'humain / l'architecte)
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { SEALED, SEAL_IGNORED_DIRS, normalize } from "./lanes.config.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOCK = join(ROOT, "scripts", "contracts.lock.json");

function walk(abs, out) {
  const st = statSync(abs);
  if (st.isFile()) {
    out.push(abs);
    return;
  }
  for (const name of readdirSync(abs).sort()) {
    if (SEAL_IGNORED_DIRS.includes(name)) continue;
    walk(join(abs, name), out);
  }
}

function fingerprint() {
  const files = [];
  for (const entry of SEALED) {
    const abs = join(ROOT, entry);
    if (existsSync(abs)) walk(abs, files);
  }
  const result = {};
  for (const abs of files.sort()) {
    // Normalisation CRLF -> LF : l'empreinte ne dépend pas de core.autocrlf.
    const text = readFileSync(abs, "utf8").replaceAll("\r\n", "\n");
    result[normalize(relative(ROOT, abs))] = createHash("sha256").update(text).digest("hex");
  }
  return result;
}

const mode = process.argv[2];
const current = fingerprint();

if (mode === "seal") {
  if (!process.argv.includes("--architect")) {
    console.error("REFUSÉ. Re-sceller les contrats est réservé à l'humain / l'architecte :");
    console.error("  npm run contracts:seal -- --architect");
    console.error("Agents : écrivez une demande dans la section « Demandes de changement de contrat » de votre TRACK_*.md.");
    process.exit(1);
  }
  writeFileSync(LOCK, JSON.stringify({ sealedAt: new Date().toISOString(), files: current }, null, 2) + "\n");
  console.log(`Contrats scellés : ${Object.keys(current).length} fichiers.`);
  process.exit(0);
}

if (mode === "check") {
  if (!existsSync(LOCK)) {
    console.error("scripts/contracts.lock.json introuvable. L'architecte doit lancer : npm run contracts:seal -- --architect");
    process.exit(1);
  }
  const sealed = JSON.parse(readFileSync(LOCK, "utf8")).files;
  const problems = [];
  for (const f of Object.keys(sealed)) {
    if (!(f in current)) problems.push(`SUPPRIMÉ  ${f}`);
    else if (current[f] !== sealed[f]) problems.push(`MODIFIÉ   ${f}`);
  }
  for (const f of Object.keys(current)) if (!(f in sealed)) problems.push(`AJOUTÉ    ${f}`);
  if (problems.length > 0) {
    console.error("✖ CONTRATS GELÉS VIOLÉS — ces fichiers sont en lecture seule :");
    for (const p of problems) console.error("   " + p);
    console.error("\nAnnulez vos modifications (git checkout -- <fichier>) et écrivez une demande dans votre TRACK_*.md.");
    process.exit(1);
  }
  console.log(`✔ Contrats intacts (${Object.keys(sealed).length} fichiers scellés).`);
  process.exit(0);
}

console.error("Usage : node scripts/contracts-lock.mjs <check|seal --architect>");
process.exit(2);
