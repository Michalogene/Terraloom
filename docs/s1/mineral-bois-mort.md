# Lot S1 — Minéral et bois mort

Branche `feat/s1-mineral` (partie de `feat/e1-ecologie`). Contrats 2.6.0, format de paquet 2.3, solveur 0.7.0, socle `starter-9`. Décisions D-033 à D-037 de `TRACK_CLAUDE.md`.

## 1. Ce qui change

Avant S1, les rochers étaient une couche « stones » tirée au hasard (20 par hectare, un seul scan, posé debout), et le bois mort n'était jamais placé : aucune couche ne demandait les deux scans de 3C-1. Leurs LOD venaient du Decimate « collapse » de Blender, qui ignore les UV et les normales, recalculées ensuite.

Depuis S1 :

- une couche peut déclarer des **débris naturels** (`ScatterLayer.debris`, contrats 2.6.0, facultatif) : leur **origine** fixe la densité, la taille, la pose et l'âge de chaque individu d'après le relief (R1) et le peuplement (E1) ;
- chaque instance porte un **état de surface** (`InstanceBatch.surface`, format 2.3 : mousse, altération, humidité), calculé par le solveur et rendu par l'importeur Godot ;
- les scans solides (rochers, bois mort) sont réduits par **meshoptimizer** (`simplifyWithAttributes`), qui garde les normales et les UV du scan ;
- le socle passe de 3 à 23 scans posables : 13 rochers moussus, 2 pierres, 1 bloc erratique, 2 souches, 2 troncs, 3 branches ; plus 2 pans de paroi réservés à R3.

## 2. Les origines (`world-solver/src/stages/debris.ts`, `scatter.ts`)

| Origine | Densité | Taille | Pose |
|---|---|---|---|
| `scree` (éboulis) | ∝ épaisseur des dépôts du glissement thermique (4 cm → 60 cm, masque `scree`) | triée par la chute : petite en haut du talus (≥ 38°), grande au pied (≤ 20°), en part `sorting` | lacet au hasard, inclinaison ≈ 8°, alignée sur la pente, peu enfouie |
| `rockfall` (chutes de pierres) | aval des parois (roche en place lissée sur 16 m), là où la pente retombe sous 30–42°, hors de la paroi | moitié haute de l'intervalle | idem, plus enfouie |
| `blockfield` (chaos de blocs) | bosses (relief au-dessus de sa moyenne sur 12 m) et roche peu couverte, pentes 6–42°, en amas (bruit de bosquets) | au hasard | inclinaison ≈ 5°, enfouie de 15 à 45 % de sa hauteur |
| `windthrow` (chablis) | dans chaque trouée du peuplement (E1), `densityPerHa` arbres tombés par hectare de trouée | au hasard | troncs couchés dans le sens d'une tempête dominante (une par monde, ± 20° par trouée, ± 12° par arbre), ramenés vers l'aval sur les pentes ; galette de racines (55 %, tag `rootplate`) ou souche cassée (60 % du reste) au pied ; sans galette au socle, souche dans 27 % des cas |
| `mortality` | ∝ fermeture du couvert d'après les arbres réellement posés (ombre 0,35 → 0,85) × peuplement | au hasard | troncs et branches couchés vers l'aval sur les pentes, au hasard ailleurs ; souches debout |

**Un tronc couché** repose sur l'enveloppe supérieure du profil du sol (neuf échantillons le long de son axe) : il porte sur les bosses et enjambe les creux, sans jamais traverser le sol aux échantillons ; il s'enfonce ensuite de `burial` × son diamètre (litière, bois décomposé). Sa rotation est construite par sa base orthonormée (axe, haut incliné par la pente transversale), sans fonction transcendante.

**L'âge** `decay` est tiré dans l'intervalle de la couche ; plus un débris est ancien, plus il est enfoui.

**L'état de surface** (`INSTANCE_SURFACE_LAYOUT` « MOSS_DECAY_WET_U8x4 ») :

- mousse d'un rocher = rampe(humidité, 0,1 → 0,45) × (0,25 + 0,75 × ombre) × (0,3 + 0,7 × âge), divisée par deux sur l'éboulis mobile ;
- mousse du bois mort = rampe(humidité, 0,1 → 0,45) × (0,3 + 0,7 × ombre) × lissé(âge, 0,1 → 0,7) ;
- altération = âge ; humidité = celle du milieu (E1).

L'invariant `instances_on_ground` vérifie désormais l'enfoncement réel de chaque débris (`ScatterInstance.sinkM`), négatif pour un tronc qui enjambe un creux.

## 3. Le socle (`starter-9`)

Scans CC0 de Poly Haven (téléchargements autorisés par l'humain le 2026-12-02), normalisés par `ingest.py` dans Blender 4.5.17, LOD par meshoptimizer. Les couches les choisissent par **tags** (D-031) :

| Scans | Tags qui les font choisir | Couches qui les posent |
|---|---|---|
| `rock.mossy_01` à `_06` (« Rock Moss Set 01 », grands blocs, 0,35 à 0,9 ×) | `block`, `rockfall` | chaos de blocs, chutes de pierres |
| `rock.mossy_07` à `_13` (« Rock Moss Set 02 », blocs moyens, 0,45 à 1,2 ×) | `block`, `rockfall`, `scree` | chaos, chutes, éboulis |
| `rock.boulder` (« Boulder 01 ») | `block`, `rockfall`, `scree` | idem (le plus gros) |
| `rock.stone_07`, `rock.stone_09` (« Rock 07 », « Rock 09 ») | `stone` ; `stone_09` aussi `scree` | éboulis (petite pierre plate) |
| `deadwood.stump`, `stump_02` | `stump`, `windthrow`, `fallen` | souche cassée d'un chablis, souche de mortalité |
| `deadwood.trunk`, `trunk_02` | `log`, `windthrow`, `fallen` | troncs couchés |
| `deadwood.branch_a/b/c` (« Dry Branches Medium 01 ») | `branch`, `fallen` | mortalité (branches) |
| `rock.face_01`, `face_02` | `cliff`, `face`, `open-back` | aucune : coques ouvertes au dos, réservées à R3 |

`root_cluster_01` (amas de racines) a été écarté à l'ingestion : aucun asset du socle ne porte le tag `rootplate`. Au pied d'un chablis, le solveur pose donc une souche cassée dans 27 % des cas (part `SNAPPED_STUMP_SHARE` de ce qui n'est pas une galette), sinon rien. Budgets du LOD0 : 12 000 triangles pour `rock` et `prop` (contrats 2.6.0, D-035).

Couches (`starter-catalog/src/rules.ts`) : la forêt tempérée a `windthrow` (45 / ha de trouée), `deadwood` (mortalité, 70 / ha), `rockfall` (30 / ha), `blocks` (chaos, 140 / ha, en amas) et `scree` (9 000 / ha d'éboulis plein, espacement 0,45 m) ; la prairie alpine a `rockfall` et `scree`. Le couvert de sol (fougères, graminées, brindilles, mousse) est retiré sous l'emprise de chaque rocher et de chaque débris, élargie de 25 cm (D-037).


## 4. Les LOD par meshoptimizer

Chaîne : `ingest.py` (dans Blender) dépose chaque demande de réduction (`req-NNN.tlms`) dans un dossier d'échange et attend la réponse (`req-NNN.tlmo`) ; `starter-catalog/scripts/build-files.ts` la sert pendant que Blender tourne en appelant `meshopt-lods.mjs`. Le blender-sdk ne lance ainsi aucun programme (sa garde de sécurité interdit `subprocess`) ; une réingestion de `mossy_07` par cette chaîne redonne le N0 du socle à l'octet près.

Mesure `docs/s1/lod-fidelite.py` (2026-12-03), sur quatre rochers moussus dont le LOD0 est la source pleine résolution (sous le budget de 12 000 triangles) : deux passes `ingest.py` dans Blender 4.5.17, l'une avec `simplifier` (meshoptimizer, « mo »), l'autre sans (Decimate « collapse », « bl »), aux mêmes cibles de triangles. Écarts du niveau réduit au LOD0, **95e centile** (la moyenne des UV est tirée par quelques points pris de l'autre côté d'une couture, elle n'est pas représentative) :

| Asset | LOD | triangles | géométrie mm (mo / bl) | glissement UV, texels 2K (mo / bl) | normale ° (mo / bl) |
|---|---|---|---|---|---|
| mossy_01 | 1 | 5 500 | 7,9 / 6,6 | **1,4** / 2,0 | **8,3** / 10,7 |
| mossy_01 | 2 | 2 200 | 14,9 / 9,6 | **2,1** / 4,9 | **15,4** / 18,9 |
| mossy_01 | 3 | 660 | 35,2 / 21,6 | **4,3** / 304 | **27,9** / 29,0 |
| mossy_04 | 1 | 5 294 | 6,1 / 5,5 | **1,0** / 1,6 | **6,3** / 8,3 |
| mossy_04 | 2 | 2 116 | 11,2 / 6,9 | **1,7** / 3,0 | **12,6** / 15,0 |
| mossy_04 | 3 | 634 | 28,0 / 16,8 | **4,8** / 10,3 | **24,3** / 27,6 |
| mossy_07 | 1 | 4 912 | 3,8 / 3,6 | **0,9** / 1,6 | **4,2** / 5,8 |
| mossy_07 | 2 | 1 964 | 5,4 / 4,0 | **1,2** / 3,2 | **8,8** / 12,4 |
| mossy_07 | 3 | 588 | 12,9 / 7,1 | **3,2** / 7,4 | **17,9** / 23,3 |
| mossy_09 | 1 | 3 946 | 3,4 / 2,9 | **0,9** / 1,6 | **6,3** / 9,3 |
| mossy_09 | 2 | 1 578 | 6,6 / 4,0 | **1,3** / 2,6 | **12,5** / 18,1 |
| mossy_09 | 3 | 472 | 15,2 / 8,7 | **2,8** / 5,8 | **24,4** / 30,1 |

Lecture : meshoptimizer **divise par deux le glissement de texture** à chaque niveau (et supprime l'arrachement d'UV du LOD3 de `mossy_01` : 304 texels) et **réduit l'écart des normales de 10 à 30 %** ; c'est ce qui se voit à la bascule d'un scan texturé. En échange, l'**écart géométrique est 10 à 75 % plus grand** (les poids donnés aux attributs déplacent le budget de la forme vers la surface) : au plus 35 mm au LOD3, montré au-delà de d₂ où il couvre moins d'un pixel. Si la silhouette des blocs de paroi (R3) en souffre, baisser `SIMPLIFIER_WEIGHTS` dans `ingest.py`.

## 5. Le rendu Godot

**Shader** `shaders/debris.gdshader` : textures du scan (couleur, normale OpenGL, ORM), teinte par instance, état de surface lu dans `INSTANCE_CUSTOM`. La mousse est une couverture des faces hautes (seuil selon la mousse de l'instance, bord rompu par un bruit attaché à l'objet à deux échelles), colorée par le scan de mousse du couvert en projection triplanaire, avec des coussinets (≈ 12 cm) clairs au sommet et sombres dans les creux, une normale propre et une rugosité haute ; l'altération grisaille le bois et patine la roche ; l'humidité assombrit.

**Cellules de LOD automatiques** (`lod/cellule_auto`, défaut actif) : un lot est découpé en cellules de 2 × d₁ (16 à 128 m). Avant, le rayon d'un lot de 256 m repoussait chaque bascule et gardait le LOD0 d'un rocher jusqu'à ≈ 180 m.

**Banc** (`docs/s1/mesures-S1.json`, captures dans `docs/s1/captures/`, 2026-12-03, monde `f3052c21d11f`, solveur 0.7.0, catalogue `starter-9`) : 0 erreur Godot ; GPU moyen de 8,6 à **18,1 ms** (E1 : 9,9 à 24,2), une seule prise au-dessus de 16,6 ms (2, sous-bois) au lieu de cinq ; 99e centile au pire 19,9 ms ; répétition du sol inchangée (0,056 / 0,124). Le gain vient des cellules : les arbres et les buissons en profitent autant que les débris.

**Vues d'inspection** (`docs/s1/captures/` 9 à 13, mesures dans `docs/s1/mesures-vues-S1.json`, choisies par `agent/scripts/debris-views.ts` sur le monde du banc, œil là où ni les troncs ni le relief ne masquent la visée) : 9 chablis, 10 chaos de blocs, 11 éboulis, 12 tronc moussu, 13 chablis à contre-jour ; GPU 8,5 à 17,8 ms.

**Effectifs** (`agent/scripts/debris-stats.ts`) : 12 944 débris sur le banc (123 / ha) : 3 168 pierres et 5 306 blocs moyens d'éboulis, 1 067 blocs erratiques, 382 grands blocs moussus, 2 043 souches et troncs, aucune pierre `stone_07`, 978 branches. La couche `rockfall` de la forêt ne pose rien sur ce monde (2 attendus, aucune paroi boisée).

## 6. La chaîne des blocs scannés pour R3

R3 assemblera des parois en géométrie réelle. S1 lui laisse :

- la chaîne complète d'un scan solide : téléchargement épinglé (URL + SHA-256), `ingest.py` (fusion des objets retenus, pivot, budget de la catégorie), LOD par meshoptimizer qui gardent normales et UV, N0 sous 48 Ko, textures en N1 chez l'éditeur ;
- deux pans de paroi (`face_01`, `face_02`) déjà ingérés : ce sont des coques ouvertes au dos, à poser contre le relief et à raccorder au terrain, jamais isolées ;
- le shader de débris (mousse sur les faces hautes, patine, humidité) et l'état de surface par instance, que les blocs de paroi réutiliseront ;
- les origines `rockfall` et `scree`, qui posent déjà le pierrier au pied des masques `rock` et `scree`.

## 7. Limites

- La mousse du shader est une couverture sur les faces hautes, pas une géométrie : de près, le tapis n'a pas d'épaisseur (R4 pour les raccords, T1/S2 pour les cartes).
- Le chaos de blocs reste clairsemé (382 grands blocs moussus sur 105 ha, 5 au plus dans un rayon de 12 m) : loin des amas jointifs des photos de référence ; à recaler (densité et amas de la couche `blocks`) si l'humain le juge à la validation.
- Les débris ne s'empilent pas : un bloc ne repose jamais sur un autre (éboulis jointif à venir avec R3).
- Le couvert est retiré par texel du splat (≈ 1 m sur le banc) : sous une branche fine, la densité baisse sans s'annuler.
- Aucune galette de racines au socle (tag `rootplate`) : la plupart des chablis n'ont rien à leur pied.
- Les importeurs Unity et Unreal lisent le format 2.3 mais n'appliquent pas l'état de surface (expérimentaux, jamais lancés dans leur moteur).
