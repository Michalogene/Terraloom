# Aiguillage des agents

Deux agents travaillent **simultanément** dans ce dossier. Chacun a un couloir exclusif.

| Si tu es… | Tes règles | Ton suivi | Ton couloir | Ta vérification |
|---|---|---|---|---|
| **Claude** (Claude Code) | `CLAUDE.md` | `TRACK_CLAUDE.md` | `packages/` (sauf `contracts/`), `.github/` | `npm run verify:claude` |
| **Gemini** (Antigravity, Cursor) | `.antigravityRules` (copies : `GEMINI.md`, `.cursorrules`, `.agent/rules/`) | `TRACK_GEMINI.md` | `apps/` | `npm run verify:gemini` |

Règles communes, sans exception :

- Lis **tes** règles en entier avant toute action. N'ouvre ni les règles ni le suivi de l'autre agent.
- `packages/contracts/` et `supabase/` sont gelés : lecture seule.
- N'écris jamais hors de ton couloir. Ne corrige jamais le code de l'autre couloir.
- Git uniquement par `npm run commit:claude` ou `npm run commit:gemini`. Jamais `git add .`, `git stash`, `git reset`, `git clean` ni changement de branche : l'autre agent partage ton répertoire.
- La conception d'ensemble est dans `ARCHITECTURE.md`.
