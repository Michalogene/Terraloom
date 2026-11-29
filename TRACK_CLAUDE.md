# TRACK_CLAUDE — mémoire de pilotage de Claude Opus 5.5

> **Ce fichier appartient exclusivement à Claude.** Gemini ne le lit pas et ne le modifie pas, et Claude n'ouvre pas `TRACK_GEMINI.md`.
> Organisation de la mémoire du projet : `ARCHITECTURE.md` §9.3. Le cap et les critères sont au §0.1, l'ordre des lots au §10.
> L'historique complet jusqu'au lot 3C-1 (jalons C1 à C18, étapes 0 à 3C-1, journal détaillé) est archivé dans `docs/journal/TRACK_CLAUDE-archive-2026-11-29.md`. Ne le lire qu'en cas de besoin précis.

## Relais

_À lire en premier à chaque session, et à réécrire (pas allonger) à la fin de chaque session. 40 lignes au plus._

- **Régime** : session d'architecte permanente, ouverte par l'humain le 2026-11-29 (§9.3). Gemini est à l'arrêt.
- **Périmètre ouvert** : `packages/**` (contrats selon §9 ; un changement rétrocompatible se fait sans consulter l'humain, un changement cassant lui revient), `ARCHITECTURE.md`, `CLAUDE.md`, `TRACK_CLAUDE.md`, `docs/**`. Interdits : `apps/**`, `supabase/**`, push, écriture sur `main`.
- **Dernier lot** : R2 — Sols, `[x] TERMINÉ` (captures 4 et 6 validées par l'humain le 2026-11-29). Commits locaux sur `feat/r2-sols`, partie de `feat/r1-relief` (P0, P1, R1 non fusionnés) ; rien n'est poussé. **Lot suivant** : E1.
- **Dernier `verify:claude`** (2026-11-29, R2) : `RÉSULTAT : OK` — 45 fichiers, 1 089 tests réussis et 1 ignoré, avec Godot 4.7.2 et Blender 4.5.17.
- **Fait en R2** : sols pilotés par le relief (roche à nu, éboulis, lit, rive, TWI ; bords rompus par du bruit), contrats 2.4.0 (rôles `scree`, `bed`, 8 couches par biome), solveur 0.5.0, socle `starter-7` (3 scans Poly Haven, hauteurs des 7 sols ; N2 reste `starter-6`), shader Godot (8 couches en `Texture2DArray` via `Terrain/TerrainLayers`, pavage hexagonal stochastique, mélange par hauteur, macro-variation, humidité), option Terrain3D éprouvée sur le monde de calibration, seuil de répétition provisoire 0,159. Détail : `docs/r2/sols.md` , D-020 à D-026.
- **Captures** : `docs/r2/captures/` (4, 5, 6, 8 et albédos orthographiques), mêmes cadrages que `docs/r1/captures/`.
- **Prochain pas exact** :
  1. Ouvrir E1 (écologie) sur `feat/e1-ecologie`, partie de `feat/r2-sols` (sauf fusion entre-temps sur `main`).
  2. E1 commence par caler les critères d'écologie (§0.1 : Clark-Evans R et corrélation de paires par espèce, corrélation espèce ↔ milieu), puis niches, compétition, dispersion, agrégats, lisières et clairières ; revoir les prises 1 et 3 qui partagent leur œil (D-017).
- **Banc** : `npm --prefix packages run --silent bench -- --out <dossier>` (≈ 3 min, fenêtre Godot réelle, ne rien lancer d'autre ; un passage aberrant arrive, le relancer) ; `-- --pick-invalid` ; `-- --calibrate-repetition [<dossier>]` (seuil de répétition) ; critères de relief : `npm --prefix packages run --silent relief`.
- **Outils** :
  - `TERRALOOM_BLENDER` = `C:\Users\miche\Tools\blender\blender-4.5.17-windows-x64\blender.exe` (jamais 5.2) ;
  - `TERRALOOM_GODOT` = `C:\Users\miche\AppData\Local\Microsoft\WinGet\Packages\GodotEngine.GodotEngine_Microsoft.Winget.Source_8wekyb3d8bbwe\Godot_v4.7.2-stable_win64_console.exe` (à passer à la commande) ;
  - MNT de calage : `C:\Users\miche\Tools\terraloom-mnt` ; sources des scans : `C:\Users\miche\Tools\terraloom-sources` (`starter:files -- --sources <dossier> --only <scans>` n'ajoute que ce qui manque) ; Terrain3D 1.1.0 : `C:\Users\miche\Tools\terrain3d-v1.1.0` (hors dépôt) ;
  - éditions par script Python : lire en binaire, normaliser CRLF -> LF, écrire en binaire (certains fichiers de travail sont en CRLF, l'index Git en LF).
- **En attente de l'humain** :
  - planche de photos réelles (une ou plusieurs par prise de vue ; des photos de sol vues de haut pour la rasante, des orthophotos pour l'aérienne, par exemple SWISSIMAGE sur les tuiles de calage) : `bench -- --calibrate-repetition <dossier>` recalera le seuil ;
  - push et PR de `feat/p0-cadre`, `feat/p1-banc`, `feat/r1-relief` puis `feat/r2-sols`. Aucune release : `starter-6` reste la release N2.
- **Bloquants** : aucun.
- **Points d'attention** : 4 prises de vue sur 8 au-dessus de 16,6 ms (pire 23,1 ms, crête-vallée), toutes dominées par la végétation ; le sol R2 coûte +0,2 à +0,9 ms par prise de vue et +2,1 ms en vue aérienne ; prises 1 et 3 avec le même œil (D-017, à revoir en E1) ; le Studio (`apps/`) reste à 4 couches texturées (étape 5) ; résolution du banc ≈ 6 s.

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

### R1 — Relief `[x] TERMINÉ`
Prérequis : P1. Érosion hydraulique et thermique, drainage, rives, éboulis ; masques dans le `.tlw` (format de paquet 2.2). Critères de relief du §0.1.
- Fait (branche `feat/r1-relief`) : mesures de relief au banc (`agent/scripts/bench/relief.ts`, lecteur GeoTIFF `dem.ts`), calées sur 14 tuiles swissALTI3D (`relief-reference.json`, D-010) et vérifiées à chaque verify ; puissance du courant, chute de pierres et glissement (`world-solver/src/stages/erosion.ts`, D-011, D-014) ; hydrologie sans tranchées D8, rivières méandrées et à l'échelle (D-012, D-015) ; masques du relief (`stages/masks.ts`, contrats 2.3.0, format 2.2, exporteur, lecteur, importeur Godot, D-013) ; corrections révélées : `segmentsIntersect`, tronçons courts, place radiale et raccord des rues (D-016), indices de site (D-018) ; prises 1, 3, 4 rechoisies (D-017) ; budget de temps (D-019). Détail : `docs/r1/calage-relief.md`.
- Captures 5 à 8 validées par l'humain le 2026-11-29.

### R2 — Sols `[x] TERMINÉ`
Prérequis : R1. Mélange par hauteur piloté par les masques, macro-variation, anti-répétition stochastique, plus de quatre couches, humidité ; Terrain3D en option de l'importeur.
- Fait (branche `feat/r2-sols`) : sols pilotés par le relief dans le solveur (`stages/biomes.ts`, D-020) ; contrats 2.4.0 (rôles `scree` et `bed`, huit couches par biome) ; socle `starter-7` (« Rock Ground 02 », « Brown Mud Rocks 01 », « River Small Rocks », hauteurs des sept sols ; `--only` dans `build-files.ts`), release N2 découplée (D-021), aperçus N0 compacts (D-022) ; shader Godot à tableaux de textures, pavage hexagonal, mélange par hauteur, macro-variation et humidité (D-023) ; option Terrain3D (D-024) ; seuil de répétition provisoire et outil de calage (D-025). Détail : `docs/r2/sols.md`.
- Critères de sols au seuil (provisoire) : rasante 0,061, aérienne 0,140, seuil 0,159 ; texels ≥ 683 px/m.
- Captures 4 et 6 validées par l'humain le 2026-11-29.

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
| GPU moyen par prise de vue | ≤ 16,6 ms | pire 24,7 ms (berge, clairière) ; 5 sur 8 au-dessus ; de 12,7 à 24,7 | R2 : pire 23,1 ms (crête-vallée) ; 4 sur 8 au-dessus ; de 10,5 à 23,1 (sol : +0,2 à +0,9 ms, aérienne +2,1) | R2 |
| GPU au 99e centile | ≤ 25 ms | pire 26,6 ms (clairière) ; 3 sur 8 au-dessus | R2 : pire 24,5 ms ; aucune au-dessus | R2 |
| Répétition du sol (pic d'autocorrélation) | ≤ 0,159 (R2, provisoire : scans du socle, D-025) | rasante 0,293 (pic à 2,00 m = carrelage de la prairie) ; aérienne 0,346 (à 56,8 m : structure du mélange) | R2 : rasante **0,061** (R1 0,360) ; aérienne **0,140** à 31,0 m (R1 0,328) — au seuil | R2 |
| Densité de texels à moins de 10 m | ≥ 512 px/m | 683 px/m (litière et roche, 2K sur 3 m) | R2 : 683 px/m (sept sols en 2K, berge 1 575) | R2 |
| Pentes et drainage par rapport aux MNT réels | Wasserstein ≤ 8,63° ; drainage 3,65 à 7,86 km/km² (R1) | 2,73° ; 4,89 km/km² (solveur 0.3.0) | R1 : 3,45° ; 5,62 km/km² — au seuil | R1 |
| Artefacts de grille (laplacien) | Nyquist ≤ 1,226 ; axes ≤ 1,331 (R1) | 1,218 ; **4,425** (solveur 0.3.0) | R1 : 0,581 ; 1,125 — au seuil | R1 |
| Clark-Evans R et corrélation de paires des arbres | ni uniforme ni grille | — | — | — |
| Corrélation espèce ↔ milieu | significative | — | — | — |
| Arbres : LOD sans saut, cartes invisibles à 5 m | validé par l'humain | — | — | — |
| Couverture du format `.tlw` | 100 % | — | — | — |

Banc : monde `banc-foret-temperee`, empreinte `420bc1a06fd1` depuis R2 (`46e30cb1194c` en R1, `c77a28d00d15` en P1), solveur 0.5.0, catalogue `starter-7`. Les moyennes GPU se comparent à ± 5 % ; avant de conclure sur un 99e centile, répéter la mesure (`docs/p1/banc-de-reference.md` §4).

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

- **D-010** · 2026-11-29 · Critères de relief calés sur 14 tuiles swissALTI3D à 2 m (collines et vallées forestières suisses, non distribuées : statistiques, identifiant et SHA-256 seulement, `agent/test/bench/relief-reference.json`). Pentes et drainage au pas de 2 m, comparés aux 7 tuiles de la classe de relief du banc (150 à 300 m) : Wasserstein à l'histogramme médian ≤ la plus grande distance d'une tuile de la classe à la médiane des autres (8,63°), drainage (chenaux ≥ 1 ha) dans l'intervalle de la classe (3,65 à 7,86 km/km²). Artefacts de grille au pas natif, sur le spectre du laplacien : remontée de Nyquist ≤ 1,226 et énergie dans les axes ≤ 1,331 (maxima des 14 tuiles). Vérifiés à chaque verify. · La pente dépend d'abord de la dénivelée fixée par le blueprint ; un seuil « pas plus atypique que la plus atypique des vraies » reste objectif sans viser une tuile. · Écarté : une seule tuile de référence ; un seuil arbitraire ; des MNT de 0,5 m (micro-relief anthropique, poids). · Réversible (recalcul par `relief -- --calibrate`).
- **D-011** · 2026-11-29 · Érosion fluviale par la loi de puissance du courant, implicite (Braun et Willett 2013), sur grille grossière de 257 sommets au plus, 32 pas, arbre de drainage recalculé un pas sur deux, avals perturbés (± 50 %, à la Rho8), diffusion de versant et alluvionnement des cuvettes ; correction lissée (binomiale), bords à zéro, interpolée en Catmull-Rom et ajoutée au champ fin ; puis les gouttes existantes. · Dessine un réseau de vallées ramifié sans artefact D8 mesurable (axes 1,05 en sortie du terrain, 1,125 sur le monde final) pour ≈ 0,3 s à 513². · Écarté : puissance du courant à pleine résolution (≈ 10 s) ; gouttes seules (pas de réseau) ; calcul GPU (ni pur ni portable). · Réversible (paramètres dans `defaultStreamPowerParams`).
- **D-012** · 2026-11-29 · Hydrologie : brèche bornée à 1 m et creusement lissé ; lit creusé le long d'une ligne centrale lissée (± 6 m) et méandrée, qui devient `Water.rivers` ; demi-largeur du lit ≥ ¾ de maille, fond rapporté à la surface aval. · Les tranchées D8 (brèches, lits) faisaient à elles seules l'artefact de grille (axes 4,4). · Écarté : garder les chemins D8 ; brèche profonde lissée (bandes plates rectilignes). · Réversible.
- **D-013** · 2026-11-29 · Masques du relief dans le `.tlw` : contrats 2.3.0 et format de paquet 2.2, rétrocompatibles (champs facultatifs) ; huit canaux 8 bits par sommet (flow, wetness, sediment, scree ; slope, curvature, rock, bank), deux PNG RGBA linéaires, codages déterministes fixés par `TERRAIN_MASK_ENCODING` / `decodeTerrainMask`. Godot n'en lit que la rive (sol mouillé), les huit sont exposés pour R2 ; Unity et Unreal les ignorent. · Portabilité du §1 : un moteur mélange ses sols sans rien recalculer ; 8 bits suffisent avec des codages logarithmiques ou angulaires. · Écarté : cartes 16 bits ou flottantes (poids, lecteurs PNG 16 bits inégaux) ; masques à la résolution du mélange (désalignés de la carte de hauteur). · Réversible (format mineur).
- **D-014** · 2026-11-29 · Éboulis : roche en place là où le relief dessiné lissé dépasse 45 à 58° ; chute de pierres (recul ≤ 2 m × `erosion`, débris conduits jusqu'au premier sommet sous 40° puis étalés sur ≈ 2 m) ; glissement à talus 33–37° pour sol et débris, 80° pour la roche nue ; ensemble actif exact au bit près. · Une paroi recule par chutes et nourrit un cône ; le seul glissement ne produisait presque rien (1 700 m³ sur le banc, 8 700 m³ ensuite). · Écarté : roche à 68° (les parois se couchent), débris déposés sur un seul sommet (pics). · Réversible.
- **D-015** · 2026-11-29 · Géométrie hydraulique de ruisseau : largeur 0,8 + 0,006·√(bassin × pluie) m (≈ 2 m à 4 ha, ruisseau du banc ≈ 5 m au lieu de 10 m), profondeur 0,25 + 0,08 × largeur ; méandres d'amplitude 1,2 largeur et de longueur d'onde 12 largeurs. · Un bassin de 3 ha ne porte pas un lit de 4 m ; des lits rectilignes laissaient 0,25 d'artefact d'axes. · Écarté : relever le seuil des rivières (moins de cours d'eau, sans corriger leur largeur). · Réversible.
- **D-016** · 2026-11-29 · Urbanisme : une rue coupée à l'approche d'une route s'y raccorde en T (prolongement jusqu'à l'axe, à moins de sa garde + 4 m) ; une place du plan radial découpée par des routes qui convergent au centre est reconnue par contact avec le centre. Oracle du test des parcelles : un vrai point intérieur au lieu de la moyenne des sommets. · Défaut préexistant révélé par R1 : les arcs de l'anneau de la place, tenus à distance des routes, devenaient des îlots isolés et étaient élagués ; sur le code de P1 la place manquait déjà pour des érosions de 0, 0,1 et 0,5 avec le blueprint des tests. · Écarté : figer les tests sur une plaine plate (le défaut réapparaissait à la moindre variation du terrain). · Réversible.
- **D-017** · 2026-11-29 · Prises de vue 1, 3 et 4 rechoisies (`bench -- --pick-invalid`, nouveau : ne rechoisit que les prises que le monde invalide) ; 5 à 8 inchangées, donc comparables à P1. Les prises 1 et 3 partagent désormais leur œil (regards opposés) : à revoir en E1 si les captures se ressemblent trop. · Le relief déplace les arbres ; les prises de relief restent valides. · Écarté : tout rechoisir (perte de la comparaison avant/après). · Réversible.
- **D-018** · 2026-11-29 · Sites : `hilltop` et `valley_floor` pondèrent l'altitude relative à 0,55 en rampe (0,25 → 0,85) au lieu de 0,45 linéaire. · Sur un relief disséqué, une bosse à mi-pente obtenait l'indice d'une colline. · Réversible.

- **D-019** · 2026-11-29 · Budget du test « 513² : terrain + hydrologie » relevé de 2 à 6 s de CPU du fil. · R1 ajoute ≈ 1 s seule au pire (montagne, érosion 1 : 1,4 s contre 0,56 s avant R1, après optimisation : arbre de drainage une itération sur deux, ensemble actif, pieds de chute mémoïsés) et le temps CPU du fil est multiplié par ≈ 3,1 sous la charge de la suite parallèle (5,6 s mesurées avant optimisation). · Écarté : alléger l'érosion au détriment des critères (l'artefact d'axes remonte) ; un budget relatif à une charge de référence (plus juste, mais à construire). · Réversible.

- **D-020** · 2026-11-29 · Sols pilotés par le relief dans le solveur : la roche (`slope`) suit la roche à nu de l'érosion (0,15 → 0,55) ou la pente × la part non couverte par les dépôts (25 cm les cachent, seulement si le biome a un sol d'éboulis) ; nouveaux rôles `scree` (dépôts du glissement, 4 → 30 cm) et `bed` (distance à l'eau libre, plein à 0,4 `bedM`, nul à `bedM` = max(1,5 ; 1,25 × maille)) ; `wet` suit aussi le TWI (10 → 13) ; bords rompus par un bruit fractal de 12 m ; ordre base, canopée, humide, rive, roche, éboulis, lit, sommet, chemin ; litière de canopée exclue des sols protégés. Contrats 2.4.0 (ajouts : rôles, huit couches par biome). · Portabilité (§1) : le mélange est une donnée du `.tlw`, calculée avec les mêmes champs que les masques ; l'éboulis et la roche étaient invisibles en R1 (prise 5). · Écarté : mélange fait dans le shader seul (non portable) ; éboulis sans matériau propre (granite à une autre échelle). · Réversible (seuils dans `SOIL_THRESHOLDS`).
- **D-021** · 2026-11-29 · La release N2 du socle n'est plus liée à chaque version : `STARTER_N2_RELEASE` reste `starter-6` tant que ses fichiers ne changent pas (`starter-7` n'ajoute que du N0 et du N1). Chaque fichier reste épinglé par son SHA-256. · Évite une publication sans contenu nouveau. · Écarté : release `starter-7` identique. · Réversible.
- **D-022** · 2026-11-29 · Aperçus N0 des sols ajoutés en R2 au budget de 96 Ko des scans de modèles (couleur 256 px, autres cartes 128 px, JPG 85) ; carte de hauteur en 128 px pour tous les sols ; exceptions des quatre sols de 3A relevées de la seule taille de leur hauteur (≈ 5 Ko). · Le N1 (1K, 2K) fait le rendu ; le N0 n'est qu'un repli hors ligne. · Écarté : aperçus de 512 px (≈ 600 Ko par sol). · Réversible.
- **D-023** · 2026-11-29 · Shader du terrain Godot : huit couches en quatre `Texture2DArray` (créés au chargement par le nœud `TerrainLayers`, faute de pouvoir les enregistrer en import sans affichage) ; trois couches les plus lourdes par fragment ; pavage hexagonal stochastique par couche (cellule = ½ répétition, rotation et décalage aléatoires) ; mélange par hauteur (score `a + 0,45 h`, zone de 0,12) ; au loin (empreinte de 4 à 12 cm), un seul sommet par couche et plus de hauteur ; macro-variation (bruit 23 et 97 m, courbure) ; humidité (rive, TWI, porosité, flaques). Coût mesuré : +0,2 à +0,9 ms par prise de vue, +2,1 ms en vue aérienne. · Répétition rasante 0,360 → 0,061, aérienne 0,328 → 0,140, sans flou. · Écarté : pavage commun à toutes les couches (plus lent : 17,4 ms contre 14,0 en prise 4) ; atlas de textures (fuites de mipmaps) ; garder deux lectures fondues (perte de netteté). · Réversible (option `terrain/anti_repetition`).
- **D-024** · 2026-11-29 · Option `terrain/terrain3d` de l'importeur Godot : Terrain3D (MIT, v1.1.0, non distribué) rend le terrain depuis les cartes du `.tlw` (hauteurs, textures couleur + hauteur et normale + rugosité, contrôle des deux couches les plus lourdes, humidité dans la carte de couleur), grille alignée sur des régions de 256 sommets, trous hors de la carte, pas de fond infini ; un nœud de travail importe et enregistre les régions, la scène reçoit un nœud neuf (Terrain3D 1.1.0 plante si `data_directory` change sur un nœud déjà entré dans l'arbre). Éprouvé sur le monde de calibration (import, enregistrement, réouverture, rendu). · §1 : extension de rendu seulement, jamais source. · Écarté : en faire le terrain par défaut (dépendance native, non éprouvée sur le banc). · Réversible.
- **D-025** · 2026-11-29 · Seuil de répétition = plus grand pic d'autocorrélation de photos réelles de sol mesurées comme le banc (fenêtres disjointes de 512 px, fenêtres trop lisses écartées), outil `bench -- --calibrate-repetition [<dossier>]`, référence `agent/test/bench/repetition-reference.json`. **Provisoire** : calé sur les sept scans de sol du socle (photos réelles, mesurées à l'intérieur d'un échantillon), 27 fenêtres, seuil 0,159 ; à recaler sur la planche de l'humain (rasante) et sur des orthophotos (aérienne). · La planche n'est pas fournie ; un seuil « pas plus répétitif que la plus répétitive des vraies » reste objectif (comme D-010). · Écarté : seuil arbitraire ; pic aux seules périodes de carrelage (D-008), devenu sans objet avec le pavage stochastique. · Réversible (recalage par l'outil).

- **D-026** · 2026-11-29 · Budget du test « 513² : biomes et sols » relevé de 1 à 1,5 s de CPU du fil (≈ 0,42 s seul, ×3 sous la charge de la suite parallèle, comme D-019). L'aire drainée n'est calculée que si un biome a un sol humide, le bruit de bord que si un rôle l'emploie, et l'aire est reprise par les masques du relief (même surface d'écoulement) : le solveur entier ne ralentit pas. · Écarté : retirer le TWI du mélange. · Réversible.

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
| 2026-11-29 | R1 — Relief (session d'architecte permanente) | OK — `verify:claude` 44 fichiers, 1 078 réussis et 1 ignoré, avec Godot 4.7.2 et Blender 4.5.17 | Branche `feat/r1-relief`. Critères de relief calés (D-010) et au seuil ; érosion, hydrologie, masques `.tlw` 2.2 (contrats 2.3.0, solveur 0.4.0) ; banc réel : pire GPU moyen 22,2 ms, 99e centile 22,8 ms, 0 erreur Godot ; captures 5 à 8 dans `docs/r1/captures/`. Non vérifié : validation visuelle (attendue) ; `verify:gemini:full` (hors périmètre, `apps/**` intact, changement de contrat additif) ; importeurs Unity et Unreal jamais exécutés dans leur moteur (format 2.2 accepté par leurs constantes, tests statiques verts). |
| 2026-11-29 | Clôture R1 | — (documentation seulement ; dernier verify : celui de R1) | Captures 5 à 8 validées par l'humain ; R1 passé à `[x] TERMINÉ`. La planche de référence reste attendue. |
| 2026-11-29 | R2 — Sols (session d’architecte permanente) | OK — `verify:claude` 45 fichiers, 1 089 réussis et 1 ignoré, avec Godot 4.7.2 et Blender 4.5.17 | Branche `feat/r2-sols`. Contrats 2.4.0 (scellés), solveur 0.5.0, socle `starter-7` (téléchargements autorisés par l'humain : 3 scans Poly Haven, hauteurs des 4 sols, Terrain3D 1.1.0), importeur Godot 0.5.0 ; banc réel : répétition rasante 0,061 et aérienne 0,140 (seuil provisoire 0,159), pire GPU moyen 23,1 ms, 99e centile 24,5 ms, texels 683 px/m, 0 erreur Godot ; captures 4, 5, 6, 8 dans `docs/r2/captures/`. Non vérifié : validation visuelle (attendue) ; `verify:gemini:full` et `verify:db` (hors périmètre, `apps/**` et `supabase/**` intacts, changement de contrat additif) ; Terrain3D sur le monde du banc ; importeurs Unity et Unreal jamais exécutés dans leur moteur (format inchangé, tests statiques verts). |
| 2026-11-29 | Clôture R2 | — (documentation seulement ; dernier verify : celui de R2) | Captures 4 et 6 validées par l'humain ; R2 passé à `[x] TERMINÉ`. Seuil de répétition toujours provisoire (planche attendue). |
