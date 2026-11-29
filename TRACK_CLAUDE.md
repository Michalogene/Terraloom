# TRACK_CLAUDE — mémoire de pilotage de Claude Opus 5.5

> **Ce fichier appartient exclusivement à Claude.** Gemini ne le lit pas et ne le modifie pas, et Claude n'ouvre pas `TRACK_GEMINI.md`.
> Organisation de la mémoire du projet : `ARCHITECTURE.md` §9.3. Le cap et les critères sont au §0.1, l'ordre des lots au §10.
> L'historique complet jusqu'au lot 3C-1 (jalons C1 à C18, étapes 0 à 3C-1, journal détaillé) est archivé dans `docs/journal/TRACK_CLAUDE-archive-2026-11-29.md`. Ne le lire qu'en cas de besoin précis.

## Relais

_À lire en premier à chaque session, et à réécrire (pas allonger) à la fin de chaque session. 40 lignes au plus._

- **Régime** : session d'architecte permanente, ouverte par l'humain le 2026-11-29 (§9.3). Gemini est à l'arrêt.
- **Périmètre ouvert** : `packages/**` (contrats selon §9 ; un changement rétrocompatible se fait sans consulter l'humain, un changement cassant lui revient), `ARCHITECTURE.md`, `CLAUDE.md`, `TRACK_CLAUDE.md`, `docs/**`. Interdits : `apps/**`, `supabase/**`, push, écriture sur `main`.
- **Dernier lot** : P1 — Banc et rebasage, `[x] TERMINÉ` (cadrages validés par l'humain le 2026-11-29). Commits locaux sur `feat/p1-banc`, partie de `feat/p0-cadre` (P0 non fusionné) ; rien n'est poussé. **Lot suivant** : R1.
- **Dernier `verify:claude`** (2026-11-29, P1) : `RÉSULTAT : OK` — 42 fichiers, 1 059 tests réussis et 1 ignoré, avec `TERRALOOM_GODOT` (4.7.2) et `TERRALOOM_BLENDER` (4.5.17).
- **Banc** : `npm --prefix packages run --silent bench -- --out <dossier>` (environ 4 min, fenêtre Godot réelle, ne rien lancer d'autre pendant la mesure) ; `-- --pick` pour rechoisir les prises de vue. Mesures de départ au tableau ; détail dans `docs/p1/banc-de-reference.md`.
- **Prochain pas exact** :
  1. Ouvrir R1 sur `feat/r1-relief`, partie de `main` si P0 et P1 sont fusionnés, sinon de `feat/p1-banc`.
  2. R1 commence par le calage des critères de relief : histogramme des pentes et densité de drainage sur des MNT réels (non distribués), énergie du laplacien aux fréquences de la maille. On ajoute ces mesures au banc (`metrics.ts`) avant de toucher à l'érosion.
- **Outils** :
  - `TERRALOOM_BLENDER` = `C:\Users\miche\Tools\blender\blender-4.5.17-windows-x64\blender.exe` (jamais 5.2) ;
  - `TERRALOOM_GODOT` = Godot 4.7.2 console (WinGet ; non défini dans l'environnement, le passer à la commande) ;
  - sources des pilotes : `C:\Users\miche\Tools\terraloom-sources` ;
  - machine de référence : RTX 4060 Laptop, 1080p.
- **En attente de l'humain** :
  - planche de photos réelles, une ou plusieurs par prise de vue, hors dépôt si elles ne sont pas libres ;
  - push et PR de `feat/p0-cadre` puis `feat/p1-banc`.
  - Aucune release : `starter-6` reste valable (D-009).
- **Bloquants** : aucun.
- **Points d'attention** : 5 prises de vue sur 8 dépassent 16,6 ms, avec jusqu'à 78 M de primitives par image ; à profiler (couvert de sol, cascades d'ombre) avant T1. Le pic de répétition en vue aérienne suit la structure du mélange des sols : R2 bornera les décalages.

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

### P1 — Banc de référence et rebasage `[x] TERMINÉ`
Prérequis : P0.
- Monde du banc (blueprint et graine verrouillés dans `packages/agent/test/bench/`), huit prises de vue fixes (§0.1), script de mesure : temps GPU moyen et au 99e centile, pic d'autocorrélation de l'albédo, densité de texels.
- Planche de photos de référence : à demander à l'humain, hors dépôt si elle n'est pas libre.
- Rebasage des 4 pilotes avec Blender 4.5.17 et rejeu G2 réel (deux passes identiques), `starter-7` si les octets changent (`docs/p0/rebasage-blender-4.5.17.md`).
- Agent : choix des textures N1 par densité de texels ; `godot-check.gd` accepte la version N1 du sol en ligne.
- Fini quand : le banc est reproductible, les mesures de départ sont au tableau, et la release est publiée par l'humain si nécessaire.
- Fait (branche `feat/p1-banc`) : monde et `shots.json` verrouillés, `checkShots` à chaque verify ; `npm --prefix packages run bench` (Godot réel) ; mesures de départ au tableau, deux passes concordantes ; rebasage 4.5.17 sans changement d'octets, donc pas de `starter-7` ; D-006 (textures par densité) ; `godot-check.gd` corrigé. Détail : `docs/p1/banc-de-reference.md`.
- Cadrages des huit captures validés par l'humain le 2026-11-29. La planche de photos de référence est encore à fournir : elle servira dès les premières captures à comparer (R1, prises de vue 5 à 8).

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
| GPU moyen par prise de vue | ≤ 16,6 ms | pire 24,7 ms (berge, clairière) ; 5 sur 8 au-dessus ; de 12,7 à 24,7 | idem | P1 |
| GPU au 99e centile | ≤ 25 ms | pire 26,6 ms (clairière) ; 3 sur 8 au-dessus | idem | P1 |
| Répétition du sol (pic d'autocorrélation) | calé en R2 | rasante 0,293 (pic à 2,00 m = carrelage de la prairie) ; aérienne 0,346 (à 56,8 m : structure du mélange) | idem | P1 |
| Densité de texels à moins de 10 m | ≥ 512 px/m | 683 px/m (litière et roche, 2K sur 3 m) | idem | P1 |
| Pentes et drainage par rapport aux MNT réels | calé en R1 | — | — | — |
| Artefacts de grille (laplacien) | calé en R1 | — | — | — |
| Clark-Evans R et corrélation de paires des arbres | ni uniforme ni grille | — | — | — |
| Corrélation espèce ↔ milieu | significative | — | — | — |
| Arbres : LOD sans saut, cartes invisibles à 5 m | validé par l'humain | — | — | — |
| Couverture du format `.tlw` | 100 % | — | — | — |

Banc : monde `banc-foret-temperee`, empreinte `c77a28d00d15`, solveur 0.3.0, catalogue `starter-6`. Les moyennes GPU se comparent à ± 5 % ; avant de conclure sur un 99e centile, répéter la mesure (`docs/p1/banc-de-reference.md` §4).

Repère hors banc (essai P0, forêt dense de 703 chênes, LOD0 à moins de 40 m) : 8,2 ms au budget actuel, 13,7 ms à six fois le budget.

## Décisions

_Format : D-nnn · date · décision · raison · alternatives écartées · réversibilité._

- **D-001** · 2026-11-29 · La feuille de route photoréaliste P0 → P1 → R1 → R2 → E1 → S1/S2 → T1 → V remplace 3C-2, 3R et 3D ; 3C-2a est en pause et devient S1. · Le relief et l'écologie conditionnent le placement des rochers, du bois mort et de la végétation : les faire après la série obligerait à tout refaire. · Écarté : poursuivre 3C-2a d'abord. · Réversible (ordre seulement).
- **D-002** · 2026-11-29 · Machine de référence : RTX 4060 Laptop 8 Go, Vulkan, 1920×1080, Forward+, qualité haute. · C'est la machine de développement, une carte de milieu de gamme courante. · Écarté : seuils abstraits sans machine. · Réversible : on ajoutera un palier bas mesuré plus tard.
- **D-003** · 2026-11-29 · Les feuillus restent générés (`veg.tree_broadleaf` v2), et tous les arbres, scannés ou générés, passent par une cuisson en cartes. · Poly Haven n'a aucun feuillu tempéré ; ses conifères (7,8 M à 17 M polygones) ne tiennent pas en temps réel tels quels. · Écarté : simple réduction des scans. · Réversible.
- **D-004** · 2026-11-29 · Le LOD0 des arbres pourra monter à ≈ 40–50 k triangles en T1 (changement de contrat rétrocompatible de `ASSET_STANDARD.maxTriangles.vegetation_tree`), avec une chaîne LOD stricte. · L'essai P0 montre que les triangles ne sont pas le plafond avec une bascule à 40 m (+5,4 ms à six fois le budget). · Écarté : garder 12 k. · Réversible.
- **D-005** · 2026-11-29 · Code tiers : MIT, BSD ou Apache-2.0 seulement. Les algorithmes sont réimplémentés dans le solveur, et les extensions Godot ne servent que d'options de l'importeur. · Pureté et déterminisme du solveur, portabilité du `.tlw`. · Écarté : GPL, NC, licences maison. · Structurant : on ne revient dessus qu'avec l'humain.
- **D-006** · 2026-11-29 · Textures N1 : la qualité demandée reste la règle (plus grande version qui ne la dépasse pas), mais un matériau répété en UV métriques monte à la plus petite version qui atteint 512 px/m sur sa répétition la plus fine, si la qualité demandée n'y suffit pas ; rapport `raisedForDensity` / `belowDensity`. · Le standard de densité devient une garantie, sans grossir les matériaux qui la tiennent déjà ; au défaut (2K), rien ne change pour le socle. · Écarté : prendre la plus petite version qui tient 512 px/m (la prairie redescendrait en 1K : moins de netteté sans gain mesurable sur 8 Go). · Réversible.
- **D-007** · 2026-11-29 · Banc : prises de vue relatives au sol, choisies une fois par `pickShots` puis verrouillées, avec un contrôle sémantique à chaque verify ; l'heure de chaque prise de vue est une variante d'éclairage du même blueprint, résolue par le solveur et vérifiée sans effet sur le monde (empreinte). · Une caméra en coordonnées absolues finirait sous terre dès R1, et une prise de vue choisie à chaque fois ne serait plus fixe. · Écarté : coordonnées absolues ; un monde par heure. · Réversible (`bench -- --pick` + décision).
- **D-008** · 2026-11-29 · Répétition mesurée sur une vue orthographique de l'albédo du terrain seul (sans éclairage, instances ni couvert), en carrés de 8 m (rasante) et 230 m (aérienne), par autocorrélation normalisée hors lobe central. · Indépendante de la perspective et de la lumière, elle isole le shader du sol, que R2 doit améliorer ; c'est le pire cas, puisque le couvert masque en partie la répétition. · Écarté : l'autocorrélation de la capture en perspective (pas de période dans l'image). · Réversible ; R2 bornera les décalages aux périodes de carrelage avant de caler le seuil.
- **D-009** · 2026-11-29 · Pas de `starter-7` : Blender 4.5.17 reproduit à l'octet les artefacts des pilotes faits en 5.2.3 (deux passes G2 identiques). `build-files.ts` refuse désormais une autre série que 4.5 et consigne la version. · Les sorties sont écrites par le blender-sdk ; Blender ne fait que lire le glTF. · Écarté : republier par principe. · Réversible.

## Demandes de changement de contrat

Aucune en attente. Les demandes appliquées (contrats 1.1.0) sont dans l'archive. En régime d'architecte, un changement rétrocompatible suit directement la procédure « Changer un contrat » d'`ARCHITECTURE.md` §9 ; un changement cassant est d'abord écrit ici et soumis à l'humain.

## Journal d'état

_Une ligne par session : date · lot · résultat de `verify:claude` · notes. Le journal détaillé jusqu'au 2026-11-29 est dans l'archive._

| Date | Lot | Vérification | Notes |
|---|---|---|---|
| 2026-11-29 | Clôture 3C-1 (hors dépôt) | — | Release `starter-6` publiée (19 fichiers N2, SHA-256 conformes) ; essai réel sans jeton : 19/19 fichiers téléchargés et vérifiés, build en ligne OK, import Godot 4.7.2 réel OK (76 lots, 4 imposteurs, sol N1 en 2048 px) ; hors ligne avec cache vide : repli N0 signalé. Les 6 fichiers de bois mort ne sont jamais placés (aucune couche ne les demande) : traité en S1. Les artefacts des pilotes datent de Blender 5.2 : traité en P1. |
| 2026-11-29 | P0 — Cadre (session d'architecte permanente) | OK — `verify:claude` 41 fichiers, 1048 réussis et 1 ignoré, avec Godot 4.7.2 et Blender 4.5.17 ; documentation seulement, aucun code modifié | Branche `feat/p0-cadre`. `ARCHITECTURE.md` §0, §0.1, §1, §8, §9.1, §9.3, §10 et §11 ; `CLAUDE.md` (régime permanent, protocole de relais) ; ce fichier restructuré, ancien suivi archivé dans `docs/journal/` ; `docs/p0/` (essai des arbres : 8,2 ms puis 13,7 ms GPU pour une forêt dense avec un LOD0 de ×1 puis ×6 à moins de 40 m ; briques open source ; rebasage). Décisions D-001 à D-005. Non vérifié : `verify:gemini:full` (hors périmètre, `apps/**` intact). |
| 2026-11-29 | P1 — Banc et rebasage (session d'architecte permanente) | OK — `verify:claude` 42 fichiers, 1 059 réussis et 1 ignoré, avec Godot 4.7.2 et Blender 4.5.17 | Branche `feat/p1-banc`. Banc : `agent/test/bench/` (blueprint, `shots.json`, `bench.gd`), `agent/scripts/bench.ts` et `bench/` (métriques, prises de vue), `bench.test.ts` ; deux passes complètes concordantes (GPU moyen ± 4 %, primitives et répétition identiques) ; mesures de départ au tableau. Rebasage : deux passes Blender 4.5.17 identiques entre elles et à 5.2.3, donc pas de `starter-7` ; version consignée et vérifiée dans `build-files.ts`. Agent : textures N1 par densité de texels (D-006). `godot-check.gd` : N0 512 ou N1 de 1K à 4K. Non vérifié : `godot-check.gd` avec un sol N1 réel (le test d'import coupe le réseau des textures, il voit donc le N0) ; validation visuelle des captures ; `verify:gemini:full` (hors périmètre, `apps/**` intact). |
| 2026-11-29 | Clôture P1 | — (documentation seulement ; dernier verify : celui de P1) | Cadrages des huit prises de vue validés par l'humain ; P1 passé à `[x] TERMINÉ`. La planche de référence reste attendue. |
