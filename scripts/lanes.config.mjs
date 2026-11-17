// Source de vérité unique de la Matrice de Propriété des Fichiers.
// FICHIER GELÉ : ni Claude ni Gemini ne le modifient pendant les sessions parallèles.
// Tous les chemins sont relatifs à la racine du dépôt, avec des "/" (jamais "\").

/** Chemins que chaque agent a le droit d'écrire et de commiter. */
export const LANES = {
  claude: {
    label: "Claude Opus 5.5 (Claude Code)",
    track: "TRACK_CLAUDE.md",
    owned: ["packages/", "TRACK_CLAUDE.md", ".github/"],
    // Exceptions à l'intérieur des chemins possédés (lecture seule).
    excluded: ["packages/contracts/"],
  },
  gemini: {
    label: "Gemini Argon (Antigravity)",
    track: "TRACK_GEMINI.md",
    owned: ["apps/", "TRACK_GEMINI.md"],
    excluded: [],
  },
};

/**
 * Fichiers gelés dont l'empreinte est scellée dans scripts/contracts.lock.json.
 * Toute modification fait échouer verify:claude ET verify:gemini.
 */
export const SEALED = ["packages/contracts/", "supabase/schema.sql", "tsconfig.base.json", "scripts/lanes.config.mjs"];

/** Dossiers ignorés lors du calcul d'empreinte. */
export const SEAL_IGNORED_DIRS = ["node_modules", "dist", ".vite", "coverage"];

/** Fichiers que personne ne touche en session parallèle (rappel documentaire, voir ARCHITECTURE.md §9). */
export const FROZEN_DOCS = [
  "ARCHITECTURE.md",
  "CLAUDE.md",
  "GEMINI.md",
  "AGENTS.md",
  ".antigravityRules",
  ".cursorrules",
  ".agent/",
  "README.md",
  "package.json",
  ".gitignore",
  ".gitattributes",
  "scripts/",
  "supabase/",
];

export function normalize(p) {
  return p.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function isUnder(file, prefix) {
  const f = normalize(file);
  return prefix.endsWith("/") ? f.startsWith(prefix) : f === prefix;
}

/** Vrai si `file` appartient au couloir `lane` (et n'est pas dans ses exclusions). */
export function ownedBy(lane, file) {
  const def = LANES[lane];
  if (!def) throw new Error(`Couloir inconnu: ${lane}`);
  if (def.excluded.some((e) => isUnder(file, e))) return false;
  return def.owned.some((o) => isUnder(file, o));
}

/** Pathspecs git limitant une commande au couloir. */
export function pathspecs(lane) {
  const def = LANES[lane];
  return [...def.owned.map((o) => o.replace(/\/$/, "")), ...def.excluded.map((e) => `:(exclude)${e.replace(/\/$/, "")}`)];
}
