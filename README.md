# Terraloom

> Nom de code provisoire. Des maps 3D jouables pour Godot, Unity et Unreal, assemblées par un solveur déterministe à partir d'une bibliothèque d'assets modulaires que la communauté enrichit avec ses crédits d'IA inutilisés.

Le calcul IA et Blender se fait chez les contributeurs ; la génération de map se fait dans le navigateur. Aucune clé d'API n'est jamais stockée. La conception complète est dans [ARCHITECTURE.md](ARCHITECTURE.md).

## Installation

Prérequis : Node.js ≥ 20.11, git. Blender n'est requis que pour produire des assets.

```bash
npm run setup
```

Cela installe les deux couloirs séparément (`packages/` puis `apps/`). La racine n'a aucune dépendance.

## Commandes

| Commande | Rôle |
|---|---|
| `npm run verify:claude` | contrats scellés + typecheck + tests de `packages/` |
| `npm run verify:gemini` | contrats scellés + typecheck + lint + tests de `apps/` (`:full` ajoute `next build`) |
| `npm run verify:db` | exécute `supabase/schema.sql` sur un Postgres embarqué et déroule un scénario complet |
| `npm run dev` | site en local |
| `npm run lane:claude` / `lane:gemini` | fichiers modifiés, et alerte si l'un sort du couloir |
| `npm run commit:claude -- "msg"` / `commit:gemini -- "msg"` | commit limité au couloir |
| `npm run contracts:seal -- --architect` | re-scelle les contrats (humain ou architecte uniquement) |

## Lancer les deux agents en parallèle

Ouvrir ce même dossier dans les deux outils, puis donner à chacun :

- **Claude Code (Opus 5.5)** : « Lis `CLAUDE.md` puis `TRACK_CLAUDE.md` et exécute le prochain jalon À FAIRE en suivant le protocole. »
- **Antigravity (Gemini Argon)** : « Lis `.antigravityRules` puis `TRACK_GEMINI.md` et exécute le prochain jalon À FAIRE en suivant le protocole. »

Chacun n'écrit que dans son couloir ; `packages/contracts/` et `supabase/` sont gelés. Pour changer un contrat, voir [ARCHITECTURE.md §9](ARCHITECTURE.md).

## Base de données

1. Créer un projet Supabase gratuit.
2. Coller le contenu de [supabase/schema.sql](supabase/schema.sql) dans l'éditeur SQL et l'exécuter (rejouable sans danger).
3. Activer la connexion GitHub dans Authentication > Providers.
4. Copier `apps/web/.env.example` en `apps/web/.env.local` et y mettre l'URL et la clé publique du projet.
