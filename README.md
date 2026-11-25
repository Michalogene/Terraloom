# Terraloom

Demandez un monde 3D à **votre** IA de code (Claude Code, Cursor, Codex), en local. Elle écrit une intention en JSON ; un solveur déterministe calcule le terrain, les routes, les lieux, la végétation et la lumière ; vous récupérez un monde à ouvrir dans un moteur de jeu. La matière première est un catalogue communautaire : modèles, matériaux PBR, biomes, styles, ambiances.

- **Aucune clé d'API** : votre agent est l'IA. Terraloom n'en demande pas et n'en stocke pas.
- **Aucun serveur de calcul** : tout tourne sur votre machine.
- **Aucun code généré n'est exécuté** : uniquement des recettes JSON validées.
- **Reproductible** : même blueprint, même graine, mêmes versions, même monde.

La conception complète est dans [ARCHITECTURE.md](ARCHITECTURE.md).

## Où en est le projet

En développement. Le parcours d'un agent fonctionne en local jusqu'à une scène Godot, mais le rendu est encore en boîtes et couleurs unies.

| Brique | État |
|---|---|
| Solveur de mondes, kit de rédaction, exporteurs | existent, testés |
| Recettes d'assets, normalisation et LOD (Blender) | existent ; trois générateurs |
| CLI + serveur MCP locaux, paquet autonome | existent, testés ; pas encore publiés ([mode d'emploi](packages/agent/README.md)) |
| Rendu : feuillage, LOD et imposteurs, textures du sol | insuffisant aujourd'hui (étape 2) |
| Biome vitrine « forêt tempérée » | à venir (étape 3) |
| Contribution par Pull Request | à venir (étape 4) |
| Site (Accueil, Studio, Catalogue) | existe sous une forme plus large, à réduire (étape 5) |

| Moteur | Statut |
|---|---|
| Godot 4 | pris en charge |
| Unity | expérimental : jamais compilé par Unity |
| Unreal | expérimental : jamais exécuté dans Unreal |

Le détail des étapes et les limites connues sont dans [ARCHITECTURE.md §10 et §11](ARCHITECTURE.md).

## Contribuer

Les contributions passeront par des **Pull Requests GitHub** (étape 4, pas encore ouverte), à deux vitesses :

- **légère, sans Blender** : biomes, règles, ambiances, liaisons de matériaux PBR CC0, blueprints de référence ;
- **modèles 3D** : une recette, reconstruite par une chaîne de confiance et jamais publiée automatiquement.

La file de tâches Supabase (`packages/contributor-cli`, `supabase/`) est gelée : son code est conservé, mais ce n'est pas le canal de contribution.

## Développer

Prérequis : Node.js ≥ 22.12, git. Blender n'est requis que pour produire des assets.

```bash
npm run setup
```

Cela installe les deux racines séparément (`packages/` puis `apps/`). La racine du dépôt n'a aucune dépendance.

| Commande | Rôle |
|---|---|
| `npm run verify:claude` | contrats scellés + typecheck + tests de `packages/` |
| `npm run verify:gemini` | contrats scellés + typecheck + lint + tests de `apps/` (`:full` ajoute `next build`) |
| `npm run verify:db` | exécute `supabase/schema.sql` (gelé) sur un Postgres embarqué et déroule un scénario complet |
| `npm run dev` | site en local |
| `npm --prefix packages run pack:agent` | archive autonome du CLI et du serveur MCP (rien n'est publié) |
| `npm --prefix packages run demo:agent -- <dossier neuf>` | projet de démonstration prêt à ouvrir dans Claude Code |
| `npm run lane:claude` / `lane:gemini` | fichiers modifiés, et alerte si l'un sort du couloir |
| `npm run commit:claude -- "msg"` / `commit:gemini -- "msg"` | commit limité au couloir |
| `npm run contracts:seal -- --architect` | re-scelle les contrats (humain ou architecte uniquement) |

Les agents lisent [AGENTS.md](AGENTS.md) avant d'écrire quoi que ce soit ; la répartition des dossiers est dans [ARCHITECTURE.md §9](ARCHITECTURE.md).

## Licences

- **Code** : [Apache-2.0](LICENSE).
- **Contenu du catalogue** (`packages/starter-catalog/`, puis toute entrée publiée) : [CC0-1.0](packages/starter-catalog/LICENSE).
