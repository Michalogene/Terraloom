# R1 — Relief : calage des critères et nouvelle chaîne d'érosion

Lot R1 de la feuille de route photoréaliste (`ARCHITECTURE.md` §0.1 et §10). Ce document fixe les critères de relief du §0.1 sur des MNT réels, décrit la chaîne d'érosion et les masques du `.tlw` (format de paquet 2.2), et consigne les mesures. Le suivi lot par lot est dans le tableau des critères de `TRACK_CLAUDE.md`. Décisions : D-010 à D-018.

## 1. MNT de calage (non distribués)

- Jeu : **swissALTI3D**, pas de 2 m, Office fédéral de topographie swisstopo. Conditions : données géographiques ouvertes de swisstopo, usage libre avec mention de la source. Les tuiles ne sont **jamais** copiées dans le dépôt ; seules leurs statistiques, leur identifiant, leur URL et leur SHA-256 figurent dans `packages/agent/test/bench/relief-reference.json`.
- Quatorze tuiles de 1 km² de collines et vallées forestières tempérées (Plateau, Jura, Préalpes, Tessin), choisies par coordonnées via l'API STAC `data.geo.admin.ch` (dernier millésime disponible), conservées hors dépôt dans `C:\Users\miche\Tools\terraloom-mnt` avec leur index `tiles.json`.
- Lecture : `agent/scripts/bench/dem.ts`, lecteur GeoTIFF minimal en TypeScript (bandes ou tuiles, LZW, Deflate, prédicteurs 2 et 3, float32), sans dépendance.
- Recalcul : `npm --prefix packages run --silent relief -- --calibrate <dossier>`.

| Tuile | Identifiant | Dénivelée (m) | Pente moyenne | Drainage (km/km²) | Nyquist | Axes |
|---|---|---|---|---|---|---|
| albis | swissalti3d_2026_2681-1236 | 185 | 12,7° | 4,76 | 0,895 | 0,811 |
| areuse | swissalti3d_2021_2551-1201 | 449 | 30,3° | 6,42 | 0,971 | 1,198 |
| clos-du-doubs | swissalti3d_2024_2575-1242 | 324 | 15,5° | 4,65 | 0,944 | 1,051 |
| doubs-soubey | swissalti3d_2024_2570-1240 | 375 | 21,2° | 7,33 | 0,700 | 1,331 |
| hoernli | swissalti3d_2026_2713-1247 | 326 | 31,2° | 4,19 | 0,935 | 0,866 |
| laegern | swissalti3d_2026_2670-1259 | 223 | 20,1° | 6,94 | 1,080 | 0,741 |
| luederenalp | swissalti3d_2025_2627-1206 | 228 | 23,3° | 5,93 | 0,807 | 1,156 |
| malcantone | swissalti3d_2022_2710-1097 | 270 | 26,2° | 7,86 | 0,912 | 1,304 |
| muggio | swissalti3d_2022_2724-1082 | 511 | 31,0° | 5,01 | 0,622 | 0,914 |
| napf | swissalti3d_2025_2638-1206 | 398 | 36,1° | 4,92 | 1,030 | 1,000 |
| pichoux | swissalti3d_2025_2587-1235 | 364 | 25,2° | 6,22 | 1,080 | 0,843 |
| randen | swissalti3d_2026_2683-1289 | 220 | 17,2° | 3,65 | 1,226 | 0,878 |
| schwarzwasser | swissalti3d_2025_2596-1186 | 182 | 22,2° | 7,28 | 0,816 | 1,000 |
| sensegraben | swissalti3d_2025_2589-1183 | 192 | 14,6° | 6,27 | 1,090 | 1,095 |

## 2. Les mesures (`agent/scripts/bench/relief.ts`)

| Mesure | Définition |
|---|---|
| Histogramme des pentes | Pente de Horn (3 × 3), classes de 1° de 0 à 90°, au **pas d'analyse de 2 m** (le monde du banc, au pas de 1 m, est d'abord moyenné par blocs 2 × 2). Comparaison par la distance de Wasserstein-1 (aire entre les fonctions de répartition, en degrés). |
| Densité de drainage | Priority-Flood + ε (graines = bord), D8 de plus grande pente, aire drainée accumulée par altitude décroissante ; chenal = aire ≥ 1 ha. Longueur des tronçons D8 de chenal rapportée à la surface (km/km²), au pas de 2 m. |
| Remontée de Nyquist | Laplacien discret à 5 points sur la plus grande fenêtre centrale de côté 2^k, centrée, fenêtre de Hann, FFT 2D. Densité d'énergie de la bande 0,375 à 0,5 cycle par maille (norme max : les coins, où vit le damier, comptent) rapportée à celle de la bande 0,25 à 0,375. Au **pas natif** de la grille : ce sont les artefacts de la maille du moteur. |
| Énergie dans les axes | Même spectre, au-delà de 0,125 cycle par maille : densité d'énergie à ± 4° des quatre directions de la grille (0°, 45°, 90°, 135°) rapportée à celle des autres directions. Un réseau D8 ou un bruit aligné sur la grille donne plus de 1. |

## 3. Seuils (D-010)

La pente moyenne dépend d'abord de la dénivelée, que fixe le blueprint : les pentes et le drainage se comparent donc aux tuiles de la **même classe de relief** que le banc (dénivelée de 150 à 300 m sur la tuile : albis, laegern, luederenalp, malcantone, randen, schwarzwasser, sensegraben). Les deux rapports spectraux ne dépendent pas de la dénivelée : ils se comparent aux quatorze tuiles.

| Critère | Seuil | Raison |
|---|---|---|
| Pentes | Wasserstein à l'histogramme médian de la classe **≤ 8,63°** | la plus grande distance d'une tuile de la classe à la médiane des six autres : pas plus atypique que la plus atypique des vraies |
| Drainage | **3,65 à 7,86 km/km²** | intervalle des tuiles de la classe |
| Remontée de Nyquist | **≤ 1,226** | maximum des quatorze tuiles |
| Énergie dans les axes | **≤ 1,331** | maximum des quatorze tuiles |

Ces critères sont vérifiés à chaque `verify:claude` sur le monde du banc (`agent/test/bench.test.ts`), sans Godot ; `npm --prefix packages run --silent relief` affiche le tableau.

## 4. Mesures du banc

| Critère | Avant R1 (solveur 0.3.0) | Après R1 (solveur 0.4.0) |
|---|---|---|
| Pentes (Wasserstein) | 2,73° (moyenne 17,1°, replats 15,6 %) | 3,45° (moyenne 16,1°, replats 21,3 %, > 35° 9,0 %) |
| Drainage | 4,89 km/km² | 5,62 km/km² |
| Remontée de Nyquist | 1,218 | 0,581 |
| Énergie dans les axes | **4,425** (échec) | 1,125 |

Lecture honnête : avant R1, la distribution des pentes et la densité de drainage étaient déjà dans la dispersion naturelle de la classe (le relief brut du solveur ressemble statistiquement à Randen). Le défaut mesurable était l'**artefact de grille** : des tranchées D8 rectilignes (brèches des cuvettes, lit des rivières) alignées sur les huit directions de la grille, et une remontée d'énergie à la fréquence de la maille. R1 le supprime, et ajoute ce que les statistiques ne voient pas : un réseau de vallées ramifié, des éboulis au pied des parois, des rives méandrées.

Les replats passent de 15,6 à 21,3 % : l'alluvionnement comble les cuvettes du fond de vallée (sensegraben, la tuile réelle la plus proche, en a 21,7 %).

## 5. Chaîne d'érosion (D-011, D-014)

Dans l'étape `terrain`, après le passage en mètres :

1. **Puissance du courant** (`erosion.ts`, Braun et Willett 2013) sur une grille grossière de 257 sommets au plus (4 m pour le banc) : 32 pas implicites dh = −K·dt·√A·S le long de l'arbre de drainage (recalculé un pas sur deux), alternés avec une diffusion de versant et le comblement progressif des cuvettes (22 % de leur profondeur par pas). L'aval de chaque sommet est tiré par plus grande pente **perturbée** (± 50 %, hachage entier ; à la Rho8) : les talwegs ne suivent pas les huit directions de la grille. La correction est lissée d'une passe binomiale, ses bords remis à zéro (niveau de base), puis interpolée en Catmull-Rom et **ajoutée** au champ fin : le détail fin est conservé.
2. **Gouttes** (Beyer 2015), comme avant : ravines fines et dépôts (canal `sediment`).
3. **Chute de pierres puis glissement** : la roche en place est là où le relief dessiné, lissé sur ≈ 7 m, dépasse 45 à 58°. Chaque sommet de paroi recule d'au plus 2 m × `erosion` (0,9 m pour le banc), ses débris descendent la ligne de plus grande pente jusqu'au premier sommet plus doux que 40°, sont étalés sur ≈ 2 m, puis la matière glisse au-delà de son talus : 33 à 37° pour un sol ou des débris (bruit de 12 m), 80° pour la roche nue. Les cônes forment le canal `scree`. Ensemble actif : seuls les sommets voisins d'un changement sont réévalués, au bit près comme un balayage complet (test).

Dans l'étape `hydrology` (D-012, D-015) :

- brèche des cuvettes bornée à 1 m de profondeur, creusement lissé (≈ 3,5 m d'écart type), le reste comblé à plat ;
- ligne centrale de chaque rivière : chemin D8 lissé (± 6 m) puis **méandré** (amplitude 1,2 largeur, longueur d'onde 12 largeurs, nulle aux extrémités), qui sert au creusement du lit et à `Water.rivers` ;
- géométrie hydraulique de ruisseau : largeur 0,8 + 0,006·√(bassin × pluie) m (≈ 2 m au seuil de 4 ha, ≈ 5 m pour le ruisseau du banc au lieu de 10 m), profondeur 0,25 + 0,08 × largeur ;
- lit d'au moins ¾ de maille de demi-largeur, fond rapporté à la surface aval du tronçon : la ligne centrale reste sous l'eau même entre deux sommets.

Coût : terrain + hydrologie 513² en montagne (érosion 1) 1,4 s de CPU contre 0,56 s avant R1 (budget du test relevé à 6 s, D-019) ; monde du banc complet ≈ 6 s au lieu de 4 s.

## 6. Masques du relief dans le `.tlw` (D-013)

Contrats 2.3.0 (ajouts seulement), format de paquet 2.2 : `Terrain.masks` (huit canaux 8 bits par sommet) et `terrain.masks` du manifeste, deux images `terrain/masks_0.png` (flow, wetness, sediment, scree) et `terrain/masks_1.png` (slope, curvature, rock, bank), données linéaires, même grille que la carte de hauteur. Codage : `TERRAIN_MASK_ENCODING` et `decodeTerrainMask` des contrats.

| Canal | Contenu | Codage |
|---|---|---|
| flow | aire drainée, écoulement multidirectionnel (poids ∝ pente²) | A = 2^(v/12) m² |
| wetness | indice topographique d'humidité ln(a / tan β) | 5 (0) à 15 (255), linéaire |
| sediment | alluvions : dépôts des gouttes, comblements de l'hydrologie | d = 4 m × (v/255)² |
| scree | éboulis : chute de pierres et glissement | idem |
| slope | pente du relief final | θ = 2·atan(v/255) |
| curvature | laplacien du relief lissé (≈ 2 m), > 0 en creux | κ = 0,05 · s/(1 − \|s\|), s = (v − 127,5)/127,5 |
| rock | roche à nu, non couverte | 0..1 |
| bank | proximité de l'eau libre | 1 dans l'eau, 0 à 8 m |

Importeur Godot : lit et contrôle les deux images (option `terrain/masques`), expose les huit canaux sur le nœud `Terrain` (méta `terraloom_masks`) pour le mélange des sols du lot R2, et n'utilise lui-même que la rive : sol mouillé, plus sombre (× 0,62) et moins rugueux (× 0,55), près de l'eau (15 échantillonneurs). Unity et Unreal acceptent le format 2.2 et ignorent les masques.

## 7. Effets de bord traités dans le lot

- `segmentsIntersect` déclarait sécants deux segments presque colinéaires et éloignés (signes des produits vectoriels de l'ordre de l'arrondi) : test des boîtes englobantes ajouté.
- Hydrologie : un tronçon aval de moins de cinq sommets qui reçoit un affluent est gardé (l'affluent finissait dans le vide).
- Sites (D-018) : les indices `hilltop` et `valley_floor` pondèrent davantage l'altitude relative, en rampe, car sur un relief disséqué une bosse à mi-pente n'est pas une colline.
- Urbanisme (D-016) : la place du plan radial disparaissait quand plusieurs routes convergent au centre (défaut préexistant : sur le code d'avant R1, elle manquait déjà pour des érosions de 0, 0,1 et 0,5 avec le blueprint des tests). Une rue coupée à l'approche d'une route s'y raccorde désormais en T, et une place découpée par les routes est reconnue par contact avec le centre.
- Prises de vue (D-017) : le déplacement des arbres invalide les prises 1, 3 et 4, rechoisies par `bench -- --pick-invalid` ; les prises de relief 5 à 8 sont inchangées, donc comparables à P1.

## 8. Banc réel et captures

Banc Godot 4.7.2 sur la machine de référence, monde `46e30cb1194c` (solveur 0.4.0), 0 erreur : pire GPU moyen 22,2 ms (24,7 en P1), pire 99e centile 22,8 ms (26,6), 4 prises de vue sur 8 au-dessus de 16,6 ms (5 en P1). Captures réduites des prises 5 à 8 dans `captures/`, aux mêmes cadrages que `docs/p1/captures/` ; validées par l'humain le 2026-11-29.

Lecture : l'aérienne (8) et la crête-vallée (7) montrent un réseau ramifié et méandré au lieu des tranchées rectilignes de P1 ; la berge (6) montre un ruisseau étroit et sinueux au lieu d'une large mare. La pente d'éboulis (5) change peu à l'œil : les éboulis existent dans le relief et dans le masque `scree`, mais aucun rendu ne les montre encore (mélange des sols au lot R2, rochers au lot S1).
