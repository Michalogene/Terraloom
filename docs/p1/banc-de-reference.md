# P1 — Banc de référence et rebasage

Lot P1 de la feuille de route photoréaliste (`ARCHITECTURE.md` §0.1 et §10). Ce document décrit le banc, définit ses mesures et consigne les mesures de départ. Le suivi lot par lot est dans le tableau des critères de `TRACK_CLAUDE.md`.

## 1. Le monde du banc

- Blueprint et graine verrouillés : `packages/agent/test/bench/blueprint.json` (`banc-foret-temperee`, graine 20261129).
- Contenu : vallée de 1 024 m de côté, de 40 à 230 m d'altitude, forêt tempérée seule (le biome vitrine), un ruisseau au centre, une crête au nord, une falaise au nord-est (pente d'éboulis), une clairière au sud-ouest et un hameau minuscule au bord de l'eau (pour le lot V). Qualité « high » : terrain de 1 025 × 1 025 sommets.
- Résolu par le solveur 0.3.0 sur le catalogue `starter-6` : 19 426 instances, dont 5 632 chênes, 5 865 bouleaux (formes de substitution jusqu'au lot T1), 6 523 buissons et 1 391 rochers.
- **Empreinte** (`worldFingerprint` : relief, mélange des sols, couvert, instances, eau, routes) : `c77a28d00d15…`. Elle figure dans chaque rapport : deux mesures ne se comparent que si elles portent la même empreinte, ou si le lot qui l'a changée le dit.

## 2. Les huit prises de vue

Fichier verrouillé : `packages/agent/test/bench/shots.json`. Chaque prise de vue est écrite **relativement au sol** (x, z, hauteur au-dessus du terrain), avec son heure solaire. Quand un lot change le relief, la caméra suit le sol au lieu de finir sous terre.

| # | Prise de vue | Heure | Œil (x, z, hauteur) | Ce que vérifie `checkShots` |
|---|---|---|---|---|
| 1 | Clairière à midi | 12 h 30 | −248, 464, 1,7 m | aucun arbre à moins de 12 m, au moins 25 arbres à 70 m |
| 2 | Sous-bois à contre-jour | 17 h 30 | 16, 346, 1,7 m | au moins 8 arbres à 20 m, regard vers le soleil |
| 3 | Lisière le matin | 8 h | 344, 408, 1,7 m | œil dégagé (10 m), mur d'arbres devant, soleil dans le dos |
| 4 | Sol en vue rasante à 1 m | 12 h 30 | 136, −26, 1 m | sol plat, rien au premier plan |
| 5 | Pente d'éboulis | 15 h | 175, −198, 1,7 m | pente moyenne d'au moins 30° à la cible |
| 6 | Berge de ruisseau | 12 h 30 | −253, 27, 1,6 m | entre 0,5 et 8 m de l'eau |
| 7 | Vue longue crête-vallée | 15 h | 296, −280, 1,7 m | œil au-dessus de 60 % du relief, 60 m de dénivelé au moins |
| 8 | Vue aérienne à 300 m | 12 h 30 | 0, 379, 300 m | 300 m au-dessus du sol |

- Les prises de vue ont été choisies une fois par `pickShots` (déterministe, sur le monde résolu), puis verrouillées. `checkShots` tourne à chaque `verify:claude` (`agent/test/bench.test.ts`) : si un lot casse une promesse (une clairière qui se remplit, une berge qui s'éloigne), le test échoue, et l'on choisit de nouveau (`bench -- --pick`) avec une décision D-nnn.
- L'heure ne change que l'éclairage : le banc résout le monde à chaque heure et vérifie que l'empreinte ne bouge pas (test et script). Godot reconstruit l'éclairage de chaque heure avec le constructeur d'éclairage de l'importeur, à partir du `LightingRig` résolu par le solveur.
- Champ vertical 55°, caméra de 0,05 à 4 000 m.

## 3. Les mesures

Lancement : `npm --prefix packages run --silent bench -- --out <dossier> [--project <dossier>]`, avec `TERRALOOM_GODOT`. Le script construit le monde par l'agent, comme pour un utilisateur (textures N1 et modèles N2 du cache, téléchargés au besoin), l'importe dans Godot à l'exécution avec les options par défaut de l'importeur (qualité « eleve »), puis rend chaque prise de vue dans une vraie fenêtre de 1 920 × 1 080 (Vulkan, Forward+, vsync coupée). Il écrit `report.json`, `report.md`, les captures et `godot.log`.

| Mesure | Définition |
|---|---|
| Temps GPU | `RenderingServer.viewport_get_measured_render_time_gpu` image par image : 120 images de chauffe (couvert rempli autour de la caméra, LOD stabilisés), puis 300 images mesurées. Moyenne et 99e centile au rang le plus proche. |
| Temps CPU | Même chose avec `viewport_get_measured_render_time_cpu` (rendu seul). |
| Appels de dessin, primitives | `RENDERING_INFO_TOTAL_DRAW_CALLS_IN_FRAME` et `…_PRIMITIVES_IN_FRAME`, ombres comprises, à la dernière image mesurée. |
| Répétition du sol | Vue orthographique de dessus, nord en haut, centrée sur la cible des prises 4 (carré de 8 m) et 8 (carré de 230 m) : terrain seul (instances, couvert, eau et routes masqués), rendu sans éclairage (`DEBUG_DRAW_UNSHADED`, mappage de tons linéaire), recadré en 1 024 × 1 024, en niveaux de gris. Autocorrélation normalisée (image centrée, fenêtre de Hann, zéros jusqu'à 2n, estimateur corrigé du recouvrement de la fenêtre). Le lobe central, c'est-à-dire le grain du motif naturel, est exclu jusqu'à 1,5 fois le premier rayon où la moyenne radiale passe sous 0,1 (3 px au moins). Le pic est cherché jusqu'à n/4 de décalage. 1 = motif répété à l'identique, 0 = aucune ressemblance. |
| Densité de texels | Pour chaque couche du sol : côté de la texture réellement chargée par Godot (albédo, normale et ORM, la plus petite) / répétition de la couche (m). |

Les seuils de répétition (R2) et de relief (R1) seront calés par ces lots sur des photos et des MNT réels, traités par le même code (`agent/scripts/bench/metrics.ts`).

## 4. Mesures de départ (P1)

2026-11-29, RTX 4060 Laptop (Vulkan 1.4.325), Godot 4.7.2, 1 920 × 1 080, textures N1 en 2K et modèles N2 du cache, aucune erreur de Godot. Deux passes complètes (A et B), chacune avec le build, l'import et les huit prises de vue. Rapport complet de la passe A : `mesures-depart-P1.json`. Captures réduites de moitié : `captures/`.

| # | Prise de vue | GPU moyen A / B (ms) | GPU 99e c. A / B (ms) | Appels de dessin | Primitives |
|---|---|---|---|---|---|
| 1 | Clairière à midi | 24,66 / 23,82 | 26,63 / 26,37 | 349 | 74,5 M |
| 2 | Sous-bois à contre-jour | 21,08 / 20,10 | 22,29 / 20,64 | 309 | 58,8 M |
| 3 | Lisière le matin | 18,47 / 18,20 | 19,19 / 18,83 | 294 | 51,8 M |
| 4 | Sol en vue rasante à 1 m | 15,39 / 15,07 | 15,84 / 15,63 | 300 | 43,6 M |
| 5 | Pente d'éboulis | 13,02 / 12,68 | 13,37 / 13,23 | 166 | 36,8 M |
| 6 | Berge de ruisseau | 24,49 / 24,17 | 25,19 / 24,77 | 346 | 77,6 M |
| 7 | Vue longue crête-vallée | 21,76 / 21,40 | 24,64 / 24,62 | 333 | 64,7 M |
| 8 | Vue aérienne à 300 m | 14,29 / 14,44 | 14,71 / 19,88 | 216 | 23,3 M |

- **Reproductibilité** : appels de dessin, primitives et répétition sont identiques d'une passe à l'autre. Les temps GPU moyens varient de 4 % au plus (chauffe du GPU portable). Le 99e centile est plus bruité : jusqu'à +5 ms sur une passe pour la vue aérienne. Un lot compare donc les moyennes à ± 5 % et répète la mesure avant de conclure sur un 99e centile.
- **Performance** : 5 prises de vue sur 8 dépassent 16,6 ms en moyenne, et 3 dépassent 25 ms au 99e centile. Le CPU de rendu reste sous 1 ms : la charge est sur le GPU. Les primitives, de 23 à 78 millions par image ombres comprises, désignent le couvert de sol 3D et les cascades d'ombre comme premiers suspects. Ce n'est pas encore diagnostiqué ; à profiler avant T1, qui doit loger des arbres plus lourds.
- **Répétition du sol** : 0,293 en vue rasante, avec un pic à 2,00 m, exactement la répétition de « Leafy Grass » ; la mesure voit donc bien le carrelage. 0,346 en vue aérienne, avec un pic à 56,8 m : à cette échelle, le pic suit la structure du mélange des sols (bandes de pente), pas le carrelage, qui est plus fin que le pixel (0,22 m/px). R2 devra borner les décalages aux périodes de carrelage (quelques mètres) avant de caler son seuil sur une photo aérienne réelle. La pente d'éboulis (capture 5) montre à l'œil un carrelage de roche marqué, non mesuré par la vue 4 : R2 pourra ajouter une vue de répétition sur cette pente.
- **Densité de texels** : 683 px/m au minimum (litière et roche, 2K sur 3 m) ; prairie 1 024, terre 989. Le seuil de 512 px/m est tenu.
- **Contenu** : 8 des 16 assets du monde sont encore des formes de substitution (bouleau, noisetier, petits rochers, bâtiments) et 5 matériaux sur 17 sont en couleur unie. Les captures montrent l'état de départ ; elles ne sont pas encore un objectif de réalisme.

## 5. Rebasage Blender 4.5.17

- `build-files.ts --models` relancé deux fois avec Blender 4.5.17 LTS (`--background --factory-startup`), à partir des sources épinglées (glTF 1K Poly Haven, déjà en cache local) : 33 s par passe.
- **Rejeu G2 réel** : les deux passes donnent des octets identiques pour les 19 fichiers N2, les fichiers N0 et les index générés.
- **Par rapport à Blender 5.2.3** (`starter-6`) : octets identiques eux aussi. Blender ne sert qu'à lire le glTF source, joindre les objets, appliquer les transformations et décoder les textures ; la normalisation, les LOD, l'imposteur et l'écriture des GLB sont faits par le blender-sdk. Le `metricsHash` de chaque pilote est inchangé.
- **Conséquence** : pas de `starter-7`. `starter-6` reste la release en vigueur, sans action de l'humain.
- **Garde-fou ajouté** : `build-files.ts` refuse une version de Blender hors de la série épinglée (`ASSET_STANDARD.blenderVersion`, « 4.5 LTS ») et consigne `blenderVersion` dans chaque `asset.json` des scans. Ce fichier annexe n'entre pas dans l'index : l'empreinte du catalogue ne bouge pas.
- Pilotes concernés : `starter.rock.boulder` (boulder_01), `starter.deadwood.stump` (tree_stump_01), `starter.deadwood.trunk` (dead_tree_trunk), `starter.bush.shrub_02` (shrub_02 ; le plan du P0 citait shrub_04 par erreur).
