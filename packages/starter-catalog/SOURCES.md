# Sources des fichiers du catalogue de départ

Tout le contenu de `packages/starter-catalog/` est sous **CC0-1.0** (voir `LICENSE`). Les fichiers de `files/`
sont désignés dans le catalogue par des URI `terraloom-starter:<chemin>`. Leur taille et leur SHA-256 sont dans
`src/files.generated.ts`. Le script `npm --prefix packages run starter:files` les reconstruit ou les réindexe.

| Fichiers | Origine | Licence |
|---|---|---|
| `materials/ground.grass.meadow/baseColor.png`, `normal.png`, `orm.png` | Poly Haven, « Leafy Grass » (Charlotte Baglioni), https://polyhaven.com/a/leafy_grass. Cartes 1K téléchargées le 2026-11-26 : `leafy_grass_diff_1k.png`, `leafy_grass_nor_gl_1k.png` (normale OpenGL) et `leafy_grass_arm_1k.png` (R occlusion, G rugosité, B métal, soit l'ORM du contrat). Seule modification : passage de 16 à 8 bits par canal. Échantillon de 2 m × 2 m. | CC0-1.0 (Poly Haven publie tous ses assets en CC0) |
| `materials/ground.forest.litter/baseColor.png`, `normal.png`, `orm.png` | Poly Haven, « Forest Leaves 02 » (Rob Tuytel), https://polyhaven.com/a/forest_leaves_02. Cartes 1K téléchargées le 2026-11-27 : `forest_leaves_02_diffuse_1k.png`, `forest_leaves_02_nor_gl_1k.png`, `forest_leaves_02_arm_1k.png` (déjà en 8 bits, simplement réencodées). Échantillon de 3 m × 3 m. | CC0-1.0 |
| `materials/ground.rock.granite/baseColor.png`, `normal.png`, `orm.png` | Poly Haven, « Rock Face » (Greg Zaal, Dario Barresi), https://polyhaven.com/a/rock_face. Cartes 1K téléchargées le 2026-11-27 : `rock_face_diff_1k.png`, `rock_face_nor_gl_1k.png`, `rock_face_arm_1k.png`. Seule modification : passage de 16 à 8 bits par canal. Échantillon de 2,38 m × 2,38 m. | CC0-1.0 |
| `materials/ground.dirt.packed/baseColor.png`, `normal.png`, `orm.png` | Poly Haven, « Dirt Floor » (eye-candy.xyz), https://polyhaven.com/a/dirt_floor. Cartes 1K téléchargées le 2026-11-27 : `dirt_floor_diff_1k.png`, `dirt_floor_nor_gl_1k.png`, `dirt_floor_arm_1k.png`. Seule modification : passage de 16 à 8 bits par canal. Échantillon de 2,07 m × 2,07 m. | CC0-1.0 |
| `materials/foliage.broadleaf.green/baseColor.png` | Procédural : `terraloom_blender/textures.py`, fonction `leaf_atlas` (512 px, graine 1). | CC0-1.0 |
| `materials/bark.oak.rough/baseColor.png`, `normal.png` | Procédural : `terraloom_blender/textures.py`, fonction `bark` (512 px, graine 1). | CC0-1.0 |
| `assets/starter.tree.oak/lod0.glb` à `lod2.glb`, `imposter_baseColor.png`, `imposter_normal.png` | Pipeline du blender-sdk en Python pur (`--dry-run`), recette `veg.tree_broadleaf` v1, graine 7. L'imposteur échantillonne les deux textures procédurales ci-dessus. Le manifeste produit est `asset.json`. | CC0-1.0 |

Les fichiers commités font foi. Les reconstruire avec un autre Python (ou un autre zlib) peut changer leurs
octets, donc l'empreinte du catalogue et `STARTER_VERSION`.
