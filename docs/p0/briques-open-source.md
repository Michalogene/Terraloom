# P0 — Briques open source utiles au photoréalisme (vérifiées le 2026-11-29)

Licence lue sur l'API GitHub (`license.spdx_id`), étoiles et dernier push au 2026-11-29. **Reconfirmer le fichier LICENSE au commit exact au moment de toute reprise**, et l'inscrire dans un fichier d'avis de tiers.

Règles du projet : MIT, BSD et Apache-2.0 se reprennent, en gardant la notice. GPL, NC, « recherche seulement » et licences maison sont exclus pour le code. Le solveur reste pur et déterministe, donc on y **réimplémente** les algorithmes : on n'y embarque pas de code étranger. Les extensions Godot peuvent servir de **dépendance facultative de l'importeur**, jamais de format cœur (le `.tlw` reste agnostique).

## Retenues

| Brique | Licence | Activité | Usage proposé | Lot |
|---|---|---|---|---|
| [princeton-vl/infinigen](https://github.com/princeton-vl/infinigen) | BSD-3-Clause | 7,5 k ★, actif (2026-11) | **Référence d'algorithmes** : terrain (érosion, éléments), placement écologique, générateurs de plantes. Réimplémentés dans le solveur ou le blender-sdk. Ses textures sont procédurales, donc interdites sur nos classes naturelles. Aucune déclaration formelle sur la licence des sorties générées : on ne reprend pas de sorties | R1, E1, T1 |
| [TokisanGames/Terrain3D](https://github.com/TokisanGames/Terrain3D) | MIT | 4,9 k ★, actif | Option de rendu du terrain dans l'importeur Godot (clipmap, jusqu'à 32 textures, anti-répétition). Il serait alimenté **depuis** les cartes du `.tlw`, sans en devenir la source | R2 |
| [Zylann/godot_heightmap_plugin](https://github.com/Zylann/godot_heightmap_plugin) | MIT (texte lu ; SPDX non détecté) | 2,3 k ★, actif | Alternative à Terrain3D, référence de shaders de mélange | R2 |
| [zeux/meshoptimizer](https://github.com/zeux/meshoptimizer) | MIT | 9 k ★, très actif | Simplification qui préserve les attributs et les bordures, pour des LOD de qualité. Il remplacerait la « réduction simple » de 3C-1 (A6) | S1, T1 |
| [donmccurdy/glTF-Transform](https://github.com/donmccurdy/glTF-Transform) | MIT | 2,1 k ★, actif | Outillage glTF en TypeScript (dédoublonnage, quantification, Meshopt) côté build N2 | S1 |
| [jpcy/xatlas](https://github.com/jpcy/xatlas) | MIT | 2,6 k ★ | Dépliage UV pour cuire des imposteurs et des cartes | T1 |
| [zhangjt93/godot-imposter](https://github.com/zhangjt93/godot-imposter) | MIT | 169 ★, 2025-08 | Imposteurs octaédriques sous Godot 4. L'atlas d'imposteur reste un artefact N2 agnostique, seul le shader est côté Godot. Il corrigerait l'imposteur actuel, qui ne tourne qu'autour de +Y | T1 |
| [dgreenheck/ez-tree](https://github.com/dgreenheck/ez-tree) | MIT | 1,8 k ★, 2026-07 | Référence de paramètres d'arbres et de LOD (Three.js) | T1 |
| [Cosmo Tree Gen](https://store.godotengine.org/asset/cosmonaut-frog/cosmo-tree-gen/) | MIT (selon la fiche) | v1.1.0 du 2026-11-17 | Générateur d'arbres Godot 4.6+ avec LOD et cartes. Référence de techniques seulement : dépôt source non trouvé, licence à confirmer | T1 |
| [SebLague/Hydraulic-Erosion](https://github.com/SebLague/Hydraulic-Erosion) | MIT | 1 k ★ | Érosion par gouttes, simple et déterministe avec notre PRNG : point de départ de R1 | R1 |
| [dandrino/terrain-erosion-3-ways](https://github.com/dandrino/terrain-erosion-3-ways) | MIT | 964 ★ | Comparaison de trois méthodes d'érosion, dont la simulation de rivières | R1 |
| [Mindwerks/worldengine](https://github.com/Mindwerks/worldengine) | MIT | 1,1 k ★, actif | Grande échelle (tectonique, précipitations, biomes) : idées pour l'humidité et l'altitude | E1 |
| [Auburn/FastNoiseLite](https://github.com/Auburn/FastNoiseLite) | MIT | 3,6 k ★, actif | Bruits de référence (OpenSimplex2, cellulaire, domain warp) | R1, R2 |
| [HungryProton/scatter](https://github.com/HungryProton/scatter) | MIT | 3 k ★ | Dispersion dans Godot : référence d'ergonomie. Notre placement reste dans le solveur | E1 |
| [dreadpon/godot_spatial_gardener](https://github.com/dreadpon/godot_spatial_gardener) | MIT | 1,3 k ★, 2025-03 | Rendu de grandes quantités de végétation (octree, LOD) dans Godot | E1, T1 |
| [2Retr0/GodotGrass](https://github.com/2Retr0/GodotGrass) | MIT | 708 ★ | Herbe dense par shader (référence pour le couvert de 3B) | S2 |
| [Arnklit/Waterways](https://github.com/Arnklit/Waterways) | MIT | 1,4 k ★ | Rivières sous Godot (cartes de flux) : réutilisable par le `.tlw` une fois R1 fait | R1+ |

## Avis de tiers (repris ou appelés)

| Brique | Licence, reconfirmée | Usage | Lot |
|---|---|---|---|
| [TokisanGames/Terrain3D](https://github.com/TokisanGames/Terrain3D) | MIT, `LICENSE.txt` lu à l'étiquette `v1.1.0-stable` (2026-11-29) : « Copyright (c) 2023-2026 Cory Petkovsek, Roope Palmroos, and Contributors » | Extension Godot **facultative**, installée par l'utilisateur : l'importeur n'appelle que son API (option `terrain/terrain3d`), aucun code ni binaire n'est repris ni distribué | R2 |
| Pavage hexagonal stochastique (Heitz et Neyret, « High-Performance By-Example Noise using a Histogram-Preserving Blending Operator », HPG 2018 ; Mikkelsen, « Practical Real-Time Hex-Tiling », JCGT 2022) | algorithmes publiés | Réimplémentés dans `shaders/terrain.gdshader`, aucun code repris | R2 |
| [zeux/meshoptimizer](https://github.com/zeux/meshoptimizer) | MIT, `LICENSE.md` du paquet npm `meshoptimizer@1.3.0` lu le 2026-12-03 (intégrité `sha512-2oZqMAcE…` du verrou) : « Copyright (c) 2016-2026 Arseny Kapoulkine » | Dépendance de développement de `starter-catalog` (WebAssembly), appelée par `scripts/meshopt-lods.mjs` pour réduire les LOD des scans solides ; aucun code repris, rien n'est distribué avec le `.tlw` | S1 |

## Écartées
| Projet | Raison |
|---|---|
| [friggog/tree-gen](https://github.com/friggog/tree-gen), Sapling, Arbaro | GPL-3.0 : idées seulement |
| [Tencent-Hunyuan/HunyuanWorld-1.0](https://github.com/Tencent-Hunyuan/HunyuanWorld-1.0) | Licence maison Tencent (SPDX « NOASSERTION ») : exclue |
| [weigert/SimpleHydrology](https://github.com/weigert/SimpleHydrology), SoilMachine | Aucune licence : rien de réutilisable. Les articles et billets de l'auteur restent des idées libres |
| Oasis (érosion et végétation, 2025) | Article sous CC BY-NC-ND ; licence du code non trouvée |
| « Octahedral Impostor LOD » (hdrsniped) | Licence propriétaire avec attribution |
| [wojtekpil/Godot-Octahedral-Impostors](https://github.com/wojtekpil/Godot-Octahedral-Impostors) | MIT, mais Godot 3 et sans activité depuis 2021 : référence seulement |

## Contenu (CC0 seulement)
Poly Haven a des arbres CC0 de qualité film (`fir_tree_01` 7,8 M, `pine_tree_01` 17 M, `tree_small_02` 4,7 M polygones) mais aucun feuillu tempéré. Ils ne sont utilisables qu'en les **cuisant en cartes** (essai des arbres) : ce sont des candidats pour les conifères et pour des atlas de rameaux.

## Sources des recherches web
- [80.lv — générateur d'arbres Godot](https://80.lv/articles/free-procedural-low-poly-tree-generator-for-godot/), [CG Channel — EZ-Tree](https://www.cgchannel.com/2025/04/ez-tree-is-a-lightweight-free-open-source-tree-generator), [GPUOpen — Real-Time GPU Tree Generation](https://gpuopen.com/download/Real-Time_GPU_Tree_Generation.pdf) (article, pas de code publié)
- [Godot Asset Library — Octahedral Impostor LOD](https://godotengine.org/asset-library/asset/5528), [godot-imposter](https://godotengine.org/asset-library/asset/edit/9569)
- [Infinigen (arXiv 2306.09310)](https://ar5iv.labs.arxiv.org/html/2306.09310), [infinigen.org](https://infinigen.org/)
- [VMV 2024 — érosion 3D](https://diglib.eg.org/bitstream/handle/10.2312/vmv20241211/vmv20241211.pdf), [Stava 2008 — érosion GPU](https://www.cs.purdue.edu/homes/bbenes/papers/Stava08SCA.pdf), [ctkrug/erosion](https://github.com/ctkrug/erosion)
