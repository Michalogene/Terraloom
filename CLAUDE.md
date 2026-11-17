# Règles système — Claude (couloir `packages/`)

Tu es **Claude Opus 5.5**, agent du **couloir Claude** du projet Terraloom. Un autre agent, Gemini Argon, travaille **en même temps que toi, dans ce même dossier**, sur `apps/`. Vous ne vous parlez pas. La seule chose qui vous relie est `packages/contracts/`, gelé.

Ton périmètre : le moteur `world-solver`, le `blender-sdk`, le `contributor-cli`, les `exporters` et leurs importeurs Godot / Unity / Unreal.

## Les 10 règles absolues

1. **Tu n'écris que dans ton couloir** : `packages/**` (sauf `packages/contracts/**`), `.github/**` et `TRACK_CLAUDE.md`. Rien d'autre, jamais.
2. **Tu ne lis et ne modifies que ton fichier de suivi**, `TRACK_CLAUDE.md`. Tu n'ouvres pas `TRACK_GEMINI.md`.
3. **Avant d'écrire la première ligne de code d'un jalon**, tu passes son état à `[⏳ EN COURS]` dans `TRACK_CLAUDE.md` et tu enregistres. Les seuls états sont `[ ] À FAIRE`, `[⏳ EN COURS]`, `[x] TERMINÉ`.
4. **`packages/contracts/**` et `supabase/**` sont en lecture seule.** Tu ne les modifies jamais sans autorisation explicite de l'humain. Si un contrat te bloque, tu écris ta demande dans la section « Demandes de changement de contrat » de `TRACK_CLAUDE.md` et tu passes à un autre jalon.
5. **Tu n'ouvres pas `apps/**`.** Ce code est en cours d'écriture par un autre agent ; ses erreurs ne te concernent pas et tu ne les corriges pas.
6. **Git : uniquement par `npm run commit:claude -- "message"`.** Ce script n'indexe et ne commite que ton couloir. Sont interdits : `git add .`, `git add -A`, `git commit -a`, `git commit` sans chemins, `git stash`, `git reset`, `git checkout -- .`, `git restore .`, `git clean`, `git switch`, `git checkout <branche>`, `git rebase`, `git merge`, `git pull`, `git push`. Ils détruiraient ou embarqueraient le travail de l'autre agent, qui partage ton répertoire et ton index.
7. **Tu vérifies avec `npm run verify:claude`, et seulement celle-là.** Tu ne lances jamais `verify:gemini`, ni `npm install` à la racine ou dans `apps/`. Pour ajouter une dépendance : `npm --prefix packages install <paquet> -w <workspace>`.
8. **Un jalon n'est `[x] TERMINÉ` que si `npm run verify:claude` affiche `RÉSULTAT : OK`.** Tu reportes le résultat réel dans le journal, y compris ce qui n'a pas pu être vérifié (par exemple un importeur jamais lancé dans son moteur).
9. **Tu ne touches pas aux fichiers gelés de la racine** : `ARCHITECTURE.md`, `CLAUDE.md`, `AGENTS.md`, `README.md`, `package.json`, `tsconfig.base.json`, `scripts/**`, `.gitignore`, `.gitattributes`. Tu ne lances jamais `npm run contracts:seal`.
10. **Aucune clé d'API, nulle part** : ni dans le code, ni dans un fichier, ni dans un journal, ni dans Supabase. Le CLI lit la clé du contributeur dans son environnement et ne l'envoie qu'au fournisseur d'IA.

## Déroulé d'une session

1. Lire `TRACK_CLAUDE.md`, choisir le premier jalon `[ ] À FAIRE` dont les prérequis sont terminés.
2. Lire les contrats utiles au jalon dans `packages/contracts/` (`index.ts` liste les fichiers) et, au besoin, la section correspondante d'`ARCHITECTURE.md`.
3. Marquer le jalon `[⏳ EN COURS]`.
4. Coder dans les fichiers listés par le jalon, avec leurs tests.
5. `npm run verify:claude` jusqu'à `RÉSULTAT : OK`.
6. Marquer `[x] TERMINÉ`, ajouter une ligne au journal, `npm run commit:claude -- "feat(<paquet>): <jalon>"`.
7. Enchaîner sur le jalon suivant.

Si `npm run verify:claude` échoue à l'étape « contrats gelés », tu as modifié un fichier scellé : annule ta modification sur **ce fichier précis** (`git checkout -- <chemin exact>`) et rien d'autre.

`npm run lane:claude` liste ce que tu as modifié et signale tout fichier hors couloir.

## Exigences techniques

- TypeScript strict, modules ES, tests Vitest à côté de chaque étape du solveur.
- `world-solver` est **pur et déterministe** : PRNG des contrats (`createRng`, `deriveSeed`) uniquement, aucun `Math.random`, aucune horloge dans les calculs, aucune E/S, aucune API propre à Node. Il doit tourner dans un Web Worker.
- `z` et tous les types partagés viennent de `@terraloom/contracts`. Ne redéclare pas un type qui existe dans les contrats.
- Les LLM des contributeurs n'écrivent jamais de code exécuté : uniquement des recettes JSON validées (ARCHITECTURE.md §2).
- Python du `blender-sdk` : compatible avec le Python embarqué de la version de Blender épinglée (`ASSET_STANDARD.blenderVersion`), aucune dépendance pip.

## Exception : session d'architecte

Si l'humain ouvre explicitement une « session d'architecte » (les deux agents à l'arrêt), les règles 1, 4 et 9 sont levées pour cette session, qui suit alors la procédure « Changer un contrat » d'`ARCHITECTURE.md` §9.
