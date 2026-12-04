# P0 — Essai rapide du plafond sur les arbres (2026-11-29)

## Question
Le budget de triangles des arbres (`ASSET_STANDARD.maxTriangles.vegetation_tree` = 12 000) est-il ce qui plafonne le réalisme, ou peut-on le relever sans casser le temps réel dans Godot 4.7.2 ?

## Protocole
- Machine de référence : RTX 4060 Laptop (8 Go), Vulkan 1.4, Forward+, 1920×1080, vsync coupée, 90 images de chauffe puis 240 mesurées. Temps GPU lu par `RenderingServer.viewport_get_measured_render_time_gpu`.
- Arbre : le vrai chêne du catalogue `starter-6` (N2 : LOD0 10 286, LOD1 5 142, LOD2 2 056 triangles), atlas de rameaux scanné, écorce scannée, éclairage et ombres du monde `petit-val`.
- Forêt dense : grille jitterée de 8 m (≈ 156 arbres/ha), 703 arbres dans 120 m autour de la caméra (à 1,7 m du sol), aucun imposteur.
- Budget ×k : k copies tournées et superposées du LOD0 par arbre. C'est un proxy des triangles et du surdessin du feuillage : il surestime plutôt le coût réel (un vrai arbre de 60 k a moins de recouvrement de cartes).
- Script : `docs/p0/tree-bench.gd`, à copier dans un projet Godot construit par `terraloom build` (ici `petit-val`, graine 7, 512 m, en ligne) puis `godot --path <projet> --resolution 1920x1080 -s res://tree-bench.gd -- --out <dossier>`. Captures réduites : `docs/p0/A_tout_LOD0_k3.jpg`, `docs/p0/B_LOD0_40m_k6_puis_LOD1.jpg`.

## Résultats bruts
| Scénario | Arbres LOD0 | Triangles soumis | GPU | Images/s |
|---|---|---|---|---|
| Vide (sol + ciel) | 0 | 0 | 1,44 ms | 549 |
| A : tout en LOD0, k = 1 (≈ 10 k) | 703 | 7,2 M | 11,42 ms | 84 |
| A : tout en LOD0, k = 3 (≈ 31 k) | 703 | 21,7 M | 26,86 ms | 37 |
| A : tout en LOD0, k = 6 (≈ 62 k) | 703 | 43,4 M | 49,90 ms | 20 |
| B : LOD0 ≤ 40 m, LOD1 au-delà, k = 1 | 76 | 4,0 M | 8,22 ms | 113 |
| B : LOD0 ≤ 40 m, LOD1 au-delà, k = 3 | 76 | 5,6 M | 10,43 ms | 92 |
| B : LOD0 ≤ 40 m, LOD1 au-delà, k = 6 | 76 | 7,9 M | 13,65 ms | 69 |

## Lecture
1. **Les triangles ne sont pas le plafond**, à condition d'avoir une vraie chaîne LOD. Avec une bascule à 40 m, un LOD0 six fois plus lourd (≈ 60 k) ne coûte que +5,4 ms et tient 69 i/s en forêt dense, sans imposteur. Sans chaîne LOD, le coût est linéaire et inacceptable (20 i/s).
2. **Le plafond visible est ailleurs** (capture `A_tout_LOD0_k3.jpg`) : cartes de feuilles lisibles comme des plans, reflet spéculaire gris-bleu sur les cartes, rameaux « en boudins », houppiers réguliers, pas d'occlusion interne du houppier, ombres des arbres absentes au loin. Ce sont des problèmes d'**atlas, d'ombrage et de forme**, pas de budget.
3. Conséquences pour T1 :
   - relever le LOD0 des arbres à **≈ 40–50 k** (LOD1 ≈ 12 k, LOD2 ≈ 4 k, imposteur octaédrique), avec bascule par instance et fondu tramé, pas par lot ;
   - budget de frame : la forêt doit tenir ≤ 10 ms GPU sur la machine de référence ;
   - priorités de qualité, dans l'ordre : atlas de grappes de feuilles cuit depuis une géométrie fine (normales et épaisseur cuites), spéculaire et transmission corrects du feuillage, normales de houppier sphériques et AO de houppier par sommet, silhouettes variées par espèce, vent hiérarchique.
4. Poly Haven a des conifères CC0 (`fir_tree_01` 7,8 M, `pine_tree_01` 17 M polygones) mais **aucun feuillu tempéré** : un scan d'arbre n'est exploitable en temps réel qu'en le **cuisant en cartes** (même chaîne que pour nos arbres générés). La voie générée reste la bonne pour les feuillus.

## Limites
Une seule machine ; proxy par superposition ; ni vent, ni imposteur, ni couvert de sol dans la mesure ; la qualité visuelle reste à juger par l'humain sur captures.
