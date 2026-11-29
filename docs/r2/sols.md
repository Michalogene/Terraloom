# R2 — Sols

Lot R2 de la feuille de route (`ARCHITECTURE.md` §10) : mélange des sols par hauteur, piloté par les masques du relief, macro-variation, anti-répétition stochastique, plus de quatre couches, humidité ; Terrain3D en option de l'importeur Godot ; calage du seuil de répétition (§0.1). Décisions D-020 à D-025 de `TRACK_CLAUDE.md`.

## 1. Ce qui est calculé hors moteur (portable, dans le `.tlw`)

Le solveur (0.5.0) peint les couches de sol d'après ce que l'érosion et l'hydrologie savent du terrain (`world-solver/src/stages/biomes.ts`, D-020). Les champs sont ceux des masques du `.tlw` (lot R1), calculés de la même façon (`rockExposure`, `topographicWetness` de `stages/masks.ts`) :

| Rôle (contrats 2.4.0) | Piloté par | Seuils |
|---|---|---|
| `slope` (roche) | roche à nu (roche en place ou paroi raide que les dépôts ne couvrent pas) **ou** pente du rôle × part non couverte par les dépôts | roche à nu de 0,15 à 0,55 ; 25 cm de dépôts cachent la pente |
| `scree` (nouveau) | dépôts du glissement thermique | 4 cm (pierres éparses) à 30 cm (cône continu) |
| `wet` | humidité du climat **ou** indice topographique d'humidité (TWI) | TWI de 10 à 13 |
| `shore` | distance à l'eau libre | plein jusqu'à ½ `shoreM`, nul à `shoreM` (4 m au pas de 2 m) |
| `bed` (nouveau) | distance à l'eau libre | plein jusqu'à 0,4 `bedM`, nul à `bedM` (2,5 m au pas de 2 m) |

Un bruit fractal de 12 m (deux octaves) rompt les bords de la roche, des éboulis, de la rive, du lit et du sol humide : ce ne sont jamais des courbes de niveau. Ordre de peinture : base, canopée, humide, rive, roche, éboulis, lit, sommet, chemin. Des dépôts ne cachent la roche que si le biome a un sol d'éboulis pour les dessiner (sinon, un talus d'éboulis d'un biome sans ce sol resterait en roche, comme avant). La litière de canopée ne recouvre ni la roche, ni les éboulis, ni la rive, ni le lit.

Contrats 2.4.0, ajouts seulement : rôles `scree` et `bed`, huit couches de sol par biome au lieu de quatre (autant que `Terrain.layers`). Format de paquet inchangé (2.2) : les cartes de hauteur des matériaux (`maps.height`) existaient déjà.

Socle `starter-7` : trois scans Poly Haven CC0 de plus (Rob Tuytel) — « Rock Ground 02 » (éboulis, 3 m), « Brown Mud Rocks 01 » (berge boueuse, 1,3 m), « River Small Rocks » (lit de ruisseau, 2,9 m, avec Rico Cilliers) — et la carte de hauteur (`disp`) des sept sols, en 1K et 2K chez l'éditeur (N1). La forêt tempérée a sept couches : prairie, litière, berge, roche, éboulis, galets, chemin. Aperçus N0 : 256 px pour la couleur des nouveaux sols et 128 px pour leurs autres cartes, hauteur en 128 px pour tous (D-022, budget de 96 Ko par matériau). Les fichiers N2 ne changent pas : la release reste `starter-6` (D-021).

## 2. Rendu Godot (importeur 0.5.0)

`shaders/terrain.gdshader`, D-023 :

- **Huit couches texturées** dans quatre `Texture2DArray` (couleur, normale, ORM, hauteur). Un `Texture2DArray` ne s'enregistre pas en import sans affichage (essai : la scène relue a 0 calque) : le nœud `Terrain/TerrainLayers` (`core/terrain_layers.gd`) garde les images prêtes (même taille, mipmaps, compression VRAM) et crée les tableaux au chargement de la scène. Une carte absente devient un calque uni de secours.
- Par fragment, les **trois couches les plus lourdes** de la carte de mélange.
- **Anti-répétition stochastique** : pavage hexagonal (Heitz et Neyret 2018, Mikkelsen 2022 ; algorithme réimplémenté, aucun code repris) dans l'espace UV de chaque couche, une cellule tous les ½ répétition ; chaque sommet lit la texture tournée d'un angle aléatoire et décalée.
- **Mélange par hauteur** : chaque lecture candidate (couche × sommet du pavage) a un poids (poids de la couche × barycentrique) et une hauteur (carte `disp` du scan) ; seules les lectures à moins de 0,12 du meilleur score `a + 0,45 h` comptent. Les pierres sortent de la terre, et les coutures du pavage suivent le relief de la texture au lieu d'un fondu flou.
- **Au loin** (empreinte du pixel au sol de 4 à 12 cm), le pavage se resserre sur un seul sommet par couche et la hauteur n'est plus lue : la vue aérienne coûtait 4,1 ms de plus qu'une lecture simple, puis 2,5 ms.
- **Macro-variation** : bruit de valeur à 23 et 97 m (luminance et saturation ± 8 %), creux du relief légèrement assombris (masque `curvature`).
- **Humidité** : rive (masque `bank`) et TWI (masque `wetness`) ; sol plus sombre selon la porosité de la couche (terre 0,9, roche 0,35), moins rugueux, flaques sur le plat saturé au fond des creux de la carte de hauteur. Options `terrain/anti_repetition` et `terrain/humidite`.

Essai écarté : un pavage commun à toutes les couches, en mètres (une seule cellule et une seule rotation par sommet). Il était **plus lent** (prise 4 : 17,4 ms contre 14,0), sans doute par pression sur les registres.

### Option Terrain3D (D-024)

`terrain/terrain3d` (faux par défaut) rend le terrain par l'extension Terrain3D (TokisanGames, MIT, v1.1.0, Godot 4.5 à 4.8) si elle est installée dans le projet ; sinon l'importeur avertit (`terrain.terrain3d_unavailable`) et garde son terrain. Terrain3D ne fait que du rendu : hauteurs du R16 ; une texture par couche (couleur + hauteur, normale + rugosité, assemblées par `Terrain3DUtil.pack_image`), `uv_scale` = 2 / `tilingM` ; carte de contrôle des deux couches les plus lourdes et de leur proportion ; humidité des masques dans la carte de couleur (assombrissement, rugosité). La grille est alignée sur les régions de 256 sommets, les pixels hors de la carte sont des trous et il n'y a pas de plan infini autour.

Défaut de Terrain3D 1.1.0 contourné : changer `data_directory` d'un nœud déjà entré une fois dans l'arbre plante Godot 4.7.2 (division par zéro, signal 8), alors que le même dossier, posé avant la première entrée, se charge bien. Un nœud de travail importe et enregistre donc les régions, puis la scène reçoit un nœud neuf qui désigne le dossier (`terrain/terrain3d_dossier`, un sous-dossier par monde).

Éprouvé dans Godot 4.7.2 avec Terrain3D 1.1.0 (projet d'essai hors dépôt) sur le monde de calibration : import, scène enregistrée puis rouverte, 4 régions, hauteur de la colline (6 m) au nord-est, rendu fenêtré correct. **Non éprouvé** : le monde du banc et ses performances sous Terrain3D, l'éditeur de Terrain3D.

## 3. Seuil de répétition (D-025)

`npm --prefix packages run --silent bench -- --calibrate-repetition [<dossier>]` mesure le pic d'autocorrélation (`repetitionPeak`, la mesure des prises 4 et 8) sur des photos réelles et écrit `packages/agent/test/bench/repetition-reference.json` (statistiques et SHA-256 seulement). Chaque photo est mise en luminance linéaire et découpée en fenêtres disjointes de 512 px (ses quatre quarts au-delà de 2048 px), et une fenêtre trop lisse (lobe central plus large que la plage de recherche) est écartée. Le seuil est le plus grand pic des fenêtres : « pas plus répétitif que la plus répétitive des vraies », comme les critères de relief.

La planche de l'humain n'étant pas fournie, le seuil est **provisoire** : il est calé sur les sept scans de sol du socle, de vraies photographies de sol. Chacun n'est mesuré qu'à l'intérieur d'un échantillon, donc sa répétition n'est jamais vue. On obtient 27 fenêtres et un seuil de **0,159** (pic de « Mossy Rock »). Il vaut pour la vue rasante, dont l'échelle est voisine. Pour la vue aérienne, il faudra des orthophotos (par exemple SWISSIMAGE sur les tuiles de calage du relief), à passer au même outil.

## 4. Mesures (banc, machine de référence, monde `420bc1a06fd1`, solveur 0.5.0, `starter-7`)

| # | Prise de vue | GPU moyen R1 → R2 (ms) | GPU 99e c. R2 (ms) | Répétition R1 → R2 |
|---|---|---|---|---|
| 1 | Clairière à midi | 10,29 → 10,50 | 11,03 | |
| 2 | Sous-bois à contre-jour | 20,42 → 20,80 | 22,44 | |
| 3 | Lisière le matin | 16,75 → 17,11 | 17,71 | |
| 4 | Sol en vue rasante à 1 m | 13,55 → 13,92 | 14,47 | 0,360 → **0,061** |
| 5 | Pente d'éboulis | 13,34 → 13,85 | 14,38 | |
| 6 | Berge de ruisseau | 21,41 → 21,80 | 22,58 | |
| 7 | Vue longue crête-vallée | 22,19 → 23,10 | 24,48 | |
| 8 | Vue aérienne à 300 m | 13,81 → 15,92 | 18,35 | 0,328 → **0,140** |

Densité de texels minimale : 683 px/m (sept sols en 2K). 0 erreur Godot. Le coût du nouveau sol va de +0,2 à +0,9 ms par prise de vue, et de +2,1 ms en vue aérienne (le terrain y remplit l'écran). Quatre prises de vue restent au-dessus de 16,6 ms, comme en R1 : végétation (E1, T1, V). Rapport complet : `mesures-R2.json`.

Un premier passage du banc avait donné 25,5 ms en prise 1 et 50 ms au 99e centile en prise 2, sur toute la série d'images. Le profilage A/B (`terraloom_bench/prof.gd`, hors dépôt) et un second passage donnent 10,3 à 10,5 ms. La cause n'est pas établie : compilation des pipelines du nouveau shader, ou état thermique de la machine. Le premier passage n'est donc pas retenu.

Captures dans `captures/` (prises 4, 5, 6, 8 et les albédos orthographiques de la mesure de répétition), aux cadrages de `docs/r1/captures/`. Captures 4 et 6 validées par l'humain le 2026-11-29.

## 5. Limites et suites

- Le Studio (`apps/`, étape 5) ne mélange que quatre couches texturées ; la forêt tempérée en a désormais sept.
- Les importeurs Unity et Unreal ignorent les cartes de hauteur et le mélange par hauteur (couches de poids ordinaires).
- Seuil aérien à recaler sur des orthophotos ; seuil rasant à recaler sur la planche de l'humain.
- La berge boueuse est étroite à l'échelle du banc (texels de 2 m) : le mélange par hauteur en fait des liserés, pas des plages.
