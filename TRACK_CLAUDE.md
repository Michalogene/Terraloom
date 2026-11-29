# TRACK_CLAUDE — mémoire de pilotage de Claude Opus 5.5

> **Ce fichier appartient exclusivement à Claude.** Gemini ne le lit pas et ne le modifie pas, et Claude n'ouvre pas `TRACK_GEMINI.md`.
> Organisation de la mémoire du projet : `ARCHITECTURE.md` §9.3. Le cap et les critères sont au §0.1, l'ordre des lots au §10.
> L'historique complet jusqu'au lot 3C-1 (jalons C1 à C18, étapes 0 à 3C-1, journal détaillé) est archivé dans `docs/journal/TRACK_CLAUDE-archive-2026-11-29.md`. Ne le lire qu'en cas de besoin précis.

## Relais

_À lire en premier à chaque session, et à réécrire (pas allonger) à la fin de chaque session. 40 lignes au plus._

- **Régime** : session d'architecte permanente, ouverte par l'humain le 2026-11-29 (§9.3). Gemini est à l'arrêt.
- **Périmètre ouvert** : `packages/**` (contrats selon §9 ; un changement rétrocompatible se fait sans consulter l'humain, un changement cassant lui revient), `ARCHITECTURE.md`, `CLAUDE.md`, `TRACK_CLAUDE.md`, `docs/**`. Interdits : `apps/**`, `supabase/**`, push, écriture sur `main`.
- **Dernier lot** : P0 — Cadre, `[x] TERMINÉ`, commit local sur `feat/p0-cadre` (partie de `main` 5eb0790), non poussé. **Lot suivant** : P1.
- **Dernier `verify:claude`** (2026-11-29, P0) : `RÉSULTAT : OK` — 41 fichiers, 1048 tests réussis et 1 ignoré, avec `TERRALOOM_GODOT` (4.7.2) et `TERRALOOM_BLENDER` (4.5.17).
- **Prochain pas exact** : ouvrir P1 sur une branche `feat/p1-banc`, partie de `main` après fusion de P0, ou de `feat/p0-cadre` si l'humain n'a pas encore fusionné.
  1. Créer le monde du banc et les huit prises de vue de §0.1.
  2. Écrire le script de mesure : temps GPU moyen et au 99e centile, répétition, texels.
  3. Inscrire les mesures de départ dans le tableau des critères.
  4. Faire le rebasage Blender 4.5.17 (`docs/p0/rebasage-blender-4.5.17.md`).
- **Outils** :
  - `TERRALOOM_BLENDER` = `C:\Users\miche\Tools\blender\blender-4.5.17-windows-x64\blender.exe` (jamais 5.2) ;
  - `TERRALOOM_GODOT` = Godot 4.7.2 console (WinGet) ;
  - machine de référence : RTX 4060 Laptop, 1080p.
- **En attente de l'humain** : push et PR de `feat/p0-cadre` vers `main` (action externe), puis release `starter-7` en fin de P1 si les octets N2 changent.
- **Bloquants** : aucun.

## Protocole de lot (régime d'architecte permanent)

1. Lire le Relais, le tableau des critères et la fiche du lot. Rien d'autre par défaut.
2. Passer le lot à `[⏳ EN COURS]` et enregistrer avant toute ligne de code, puis créer la branche `feat/<lot>`.
3. Coder avec les tests. Un choix technique non trivial donne une décision D-nnn.
4. `npm run verify:claude` jusqu'à `RÉSULTAT : OK`, avec `TERRALOOM_BLENDER` et `TERRALOOM_GODOT` quand le lot touche Blender ou Godot. Ajouter `verify:gemini:full` si le lot touche `apps/**`.
5. Captures Godot : s'arrêter pour la validation visuelle de l'humain.
6. Passer le lot à `[x] TERMINÉ`, inscrire les mesures au tableau, ajouter une ligne au journal et réécrire le Relais.
7. Commit : `git add <chemins explicites>` puis `git commit --only <chemins explicites>`. Jamais `git add .`, `-A` ou `-a`, jamais de push.
8. Finir par le **bloc de relais** : continuité, niveau de réflexion recommandé, prompt exact du pas suivant.

États autorisés : `[ ] À FAIRE` · `[⏳ EN COURS]` · `[x] TERMINÉ`

## Règles de code propres à ce couloir

- **Déterminisme absolu** dans `world-solver` : PRNG `createRng` / `deriveSeed` des contrats uniquement ; jamais `Math.random`, jamais `Date.now()` dans un calcul, jamais d'itération sur un `Map`/`Set` dont l'ordre dépend de l'exécution ; aucune E/S.
- Le solveur doit tourner **dans un Web Worker et dans Node** : pas d'API Node (`fs`, `path`, `Buffer`) dans `world-solver` ni dans la partie écriture de `exporters`.
- Les sorties sont validées contre les schémas Zod des contrats dans les tests, jamais dans le chemin chaud.
- `z` s'importe depuis `@terraloom/contracts`. Les types viennent de `z.infer`, pas de redéclarations.
- Ajouter une dépendance : `npm --prefix packages install <paquet> -w <workspace>` — jamais à la racine, jamais dans `apps/`.
- **Portabilité** (§1) : toute donnée utile au rendu est calculée hors moteur et écrite dans le `.tlw`. Un importeur ne fait que du rendu.
- Code tiers : MIT, BSD ou Apache-2.0 seulement, licence reconfirmée au commit exact et notice dans un fichier d'avis de tiers (`docs/p0/briques-open-source.md`).
- Aucune clé d'IA n'est écrite sur disque ni envoyée ailleurs que chez le fournisseur.

## Lots — feuille de route photoréaliste (`ARCHITECTURE.md` §10)

### P0 — Cadre `[x] TERMINÉ`
Branche : `feat/p0-cadre`.
- `ARCHITECTURE.md` : §0 (cap), nouveau §0.1 (banc et critères), §1 (portabilité), nouveau §9.3 (mémoire et autonomie), §10 (lots), §11.
- `CLAUDE.md` : régime d'architecte permanent et protocole de relais.
- Ce fichier restructuré (Relais, Décisions, Tableau des critères), journal archivé dans `docs/journal/`.
- `docs/p0/` : essai du plafond des arbres et son script, synthèse des briques open source, plan de rebasage Blender 4.5.17.
- Fini quand : `verify:claude` est vert et le commit local est fait.

### P1 — Banc de référence et rebasage `[ ] À FAIRE`
Prérequis : P0.
- Monde du banc (blueprint et graine verrouillés dans `packages/agent/test/bench/`), huit prises de vue fixes (§0.1), script de mesure : temps GPU moyen et au 99e centile, pic d'autocorrélation de l'albédo, densité de texels.
- Planche de photos de référence : à demander à l'humain, hors dépôt si elle n'est pas libre.
- Rebasage des 4 pilotes avec Blender 4.5.17 et rejeu G2 réel (deux passes identiques), `starter-7` si les octets changent (`docs/p0/rebasage-blender-4.5.17.md`).
- Agent : choix des textures N1 par densité de texels ; `godot-check.gd` accepte la version N1 du sol en ligne.
- Fini quand : le banc est reproductible, les mesures de départ sont au tableau, et la release est publiée par l'humain si nécessaire.

### R1 — Relief `[ ] À FAIRE`
Prérequis : P1. Érosion hydraulique et thermique, drainage, rives, éboulis ; masques dans le `.tlw` (format de paquet 2.2). Critères de relief du §0.1.

### R2 — Sols `[ ] À FAIRE`
Prérequis : R1. Mélange par hauteur piloté par les masques, macro-variation, anti-répétition stochastique, plus de quatre couches, humidité ; Terrain3D en option de l'importeur.

### E1 — Écologie `[ ] À FAIRE`
Prérequis : R1. Niches, compétition, dispersion, agrégats, lisières et clairières.

### S1 — Minéral et bois mort `[ ] À FAIRE`
Prérequis : R1 et E1. Rochers et éboulis liés à l'érosion thermique, couche de bois mort, LOD par meshoptimizer.

### S2 — Végétation basse `[ ] À FAIRE`
Prérequis : E1. Buissons, fougères et plantes basses selon l'humidité et la lumière.

### T1 — Arbres `[ ] À FAIRE`
Prérequis : E1. Générateur v2, atlas de grappes cuit, ombrage du houppier, LOD0 ≈ 40–50 k, imposteur octaédrique, fondu par instance, vent. Voir `docs/p0/essai-plafond-arbres.md`.

### V — Hameau et validation finale `[ ] À FAIRE`
Prérequis : R2, S1, S2 et T1. Hameau texturé ; les huit prises de vue sont validées et les performances au seuil.

## Tableau des critères (§0.1)

Valeurs mesurées par le banc sur la machine de référence. « — » : pas encore mesurable (le banc naît en P1).

| Critère | Seuil | Mesure de départ (P1) | Dernière mesure | Lot |
|---|---|---|---|---|
| GPU moyen par prise de vue | ≤ 16,6 ms | — | — | — |
| GPU au 99e centile | ≤ 25 ms | — | — | — |
| Répétition du sol (pic d'autocorrélation) | calé en R2 | — | — | — |
| Densité de texels à moins de 10 m | ≥ 512 px/m | — | — | — |
| Pentes et drainage par rapport aux MNT réels | calé en R1 | — | — | — |
| Artefacts de grille (laplacien) | calé en R1 | — | — | — |
| Clark-Evans R et corrélation de paires des arbres | ni uniforme ni grille | — | — | — |
| Corrélation espèce ↔ milieu | significative | — | — | — |
| Arbres : LOD sans saut, cartes invisibles à 5 m | validé par l'humain | — | — | — |
| Couverture du format `.tlw` | 100 % | — | — | — |

Repère hors banc (essai P0, forêt dense de 703 chênes, LOD0 à moins de 40 m) : 8,2 ms au budget actuel, 13,7 ms à six fois le budget.

## Décisions

_Format : D-nnn · date · décision · raison · alternatives écartées · réversibilité._

- **D-001** · 2026-11-29 · La feuille de route photoréaliste P0 → P1 → R1 → R2 → E1 → S1/S2 → T1 → V remplace 3C-2, 3R et 3D ; 3C-2a est en pause et devient S1. · Le relief et l'écologie conditionnent le placement des rochers, du bois mort et de la végétation : les faire après la série obligerait à tout refaire. · Écarté : poursuivre 3C-2a d'abord. · Réversible (ordre seulement).
- **D-002** · 2026-11-29 · Machine de référence : RTX 4060 Laptop 8 Go, Vulkan, 1920×1080, Forward+, qualité haute. · C'est la machine de développement, une carte de milieu de gamme courante. · Écarté : seuils abstraits sans machine. · Réversible : on ajoutera un palier bas mesuré plus tard.
- **D-003** · 2026-11-29 · Les feuillus restent générés (`veg.tree_broadleaf` v2), et tous les arbres, scannés ou générés, passent par une cuisson en cartes. · Poly Haven n'a aucun feuillu tempéré ; ses conifères (7,8 M à 17 M polygones) ne tiennent pas en temps réel tels quels. · Écarté : simple réduction des scans. · Réversible.
- **D-004** · 2026-11-29 · Le LOD0 des arbres pourra monter à ≈ 40–50 k triangles en T1 (changement de contrat rétrocompatible de `ASSET_STANDARD.maxTriangles.vegetation_tree`), avec une chaîne LOD stricte. · L'essai P0 montre que les triangles ne sont pas le plafond avec une bascule à 40 m (+5,4 ms à six fois le budget). · Écarté : garder 12 k. · Réversible.
- **D-005** · 2026-11-29 · Code tiers : MIT, BSD ou Apache-2.0 seulement. Les algorithmes sont réimplémentés dans le solveur, et les extensions Godot ne servent que d'options de l'importeur. · Pureté et déterminisme du solveur, portabilité du `.tlw`. · Écarté : GPL, NC, licences maison. · Structurant : on ne revient dessus qu'avec l'humain.

## Demandes de changement de contrat

Aucune en attente. Les demandes appliquées (contrats 1.1.0) sont dans l'archive. En régime d'architecte, un changement rétrocompatible suit directement la procédure « Changer un contrat » d'`ARCHITECTURE.md` §9 ; un changement cassant est d'abord écrit ici et soumis à l'humain.

## Journal d'état

_Une ligne par session : date · lot · résultat de `verify:claude` · notes. Le journal détaillé jusqu'au 2026-11-29 est dans l'archive._

| Date | Lot | Vérification | Notes |
|---|---|---|---|
| 2026-11-29 | Clôture 3C-1 (hors dépôt) | — | Release `starter-6` publiée (19 fichiers N2, SHA-256 conformes) ; essai réel sans jeton : 19/19 fichiers téléchargés et vérifiés, build en ligne OK, import Godot 4.7.2 réel OK (76 lots, 4 imposteurs, sol N1 en 2048 px) ; hors ligne avec cache vide : repli N0 signalé. Les 6 fichiers de bois mort ne sont jamais placés (aucune couche ne les demande) : traité en S1. Les artefacts des pilotes datent de Blender 5.2 : traité en P1. |
| 2026-11-29 | P0 — Cadre (session d'architecte permanente) | OK — `verify:claude` 41 fichiers, 1048 réussis et 1 ignoré, avec Godot 4.7.2 et Blender 4.5.17 ; documentation seulement, aucun code modifié | Branche `feat/p0-cadre`. `ARCHITECTURE.md` §0, §0.1, §1, §8, §9.1, §9.3, §10 et §11 ; `CLAUDE.md` (régime permanent, protocole de relais) ; ce fichier restructuré, ancien suivi archivé dans `docs/journal/` ; `docs/p0/` (essai des arbres : 8,2 ms puis 13,7 ms GPU pour une forêt dense avec un LOD0 de ×1 puis ×6 à moins de 40 m ; briques open source ; rebasage). Décisions D-001 à D-005. Non vérifié : `verify:gemini:full` (hors périmètre, `apps/**` intact). |
