# Sources des fichiers du catalogue de départ

Tout le contenu de `packages/starter-catalog/` est sous **CC0-1.0** (voir `LICENSE`). Les fichiers de `files/`
(niveau N0 de `ARCHITECTURE.md` §2.4) sont désignés dans le catalogue par des URI `terraloom-starter:<chemin>`. Leur
taille et leur SHA-256 sont dans `src/files.generated.ts`. Les versions complètes des scans (niveau N1) ne sont pas
dans le dépôt : leur adresse chez l'éditeur, leur taille et leur SHA-256 sont dans `src/sources.generated.ts`.

`npm --prefix packages run starter:files -- --sources <dossier> --tree` télécharge les scans dans `<dossier>` (hors du
dépôt), reconstruit les aperçus, l'atlas de rameau et l'arbre, puis réindexe.

## Scans Poly Haven (CC0-1.0 ; Poly Haven publie tous ses assets en CC0)

Versions complètes : les JPG 1K et 2K publiés par Poly Haven, octets non modifiés
(`https://dl.polyhaven.org/file/ph-assets/Textures/jpg/<1k|2k>/<asset>/<asset>_<carte>_<1k|2k>.jpg`) :
couleur (`diff`, ou `diffuse` pour Forest Leaves 02), normale OpenGL (`nor_gl`), ORM (`arm` : R occlusion,
G rugosité, B métal). Aperçus livrés (`baseColor.jpg`, `normal.jpg`, `orm.jpg`) : le 2K réduit à 512 px par
moyenne de blocs 4 × 4 (couleur en espace linéaire, normales renormalisées), JPEG qualité 90 (jpeg-js).

| Matériau | Asset Poly Haven | Auteur | Échantillon (= une répétition) |
|---|---|---|---|
| `ground.grass.meadow` | « Forest Ground 01 », https://polyhaven.com/a/forrest_ground_01 | Rob Tuytel | 2 m × 2 m |
| `ground.forest.litter` | « Forest Leaves 02 », https://polyhaven.com/a/forest_leaves_02 | Rob Tuytel | 3 m × 3 m |
| `ground.rock.granite` | « Mossy Rock », https://polyhaven.com/a/mossy_rock | Rob Tuytel | 3 m × 3 m |
| `ground.dirt.packed` | « Dirt Floor », https://polyhaven.com/a/dirt_floor | eye-candy.xyz | 2,07 m × 2,07 m |
| `bark.oak.rough` | « Bark Brown 02 », https://polyhaven.com/a/bark_brown_02 | Poly Haven | 1 m × 1 m |

JPG 1K et 2K téléchargés le 2026-11-27 (lot 3A). Au lot 3A, la prairie « Leafy Grass » (herbe parsemée de feuilles
brunes, trop sèche de loin) et la roche « Rock Face » (brune, confondue avec la terre battue) du lot 2B ont été
remplacées par « Forest Ground 01 » et « Mossy Rock » ; l'écorce remplace l'écorce procédurale du lot 2B.

## Atlas de rameau (CC0-1.0)

`materials/foliage.broadleaf.green/baseColor.png` (RGBA, 1024 px), `normal.jpg`, `orm.jpg` : composés par
`scripts/leaf-atlas.ts` à partir de la planche de feuilles scannées d'ambientCG « Leaf Set 009 »
(https://ambientcg.com/a/LeafSet009, CC0-1.0), archive `LeafSet009_2K-JPG.zip` téléchargée le 2026-11-27 : couleur,
opacité, normale OpenGL et rugosité. Les six feuilles de la planche sont découpées par leur opacité, puis posées en
alternance le long d'une tige (15 feuilles, graine 1, PRNG des contrats), tournées, mises à l'échelle et parfois
retournées ; leurs normales tournent avec elles. Albédo étalonné vers celui d'une feuille verte réelle (moyenne
linéaire 0,07 ; 0,14 ; 0,022 : le scan, éclairé pour la prise de vue, était 2 à 3 fois plus clair). Fichier dérivé :
embarqué en 1K tant que le niveau N2 n'existe pas (lot 3C). Il remplace, au lot 3A, l'atlas procédural du lot 2B.

## Arbre

`assets/starter.tree.oak/lod0.glb` à `lod2.glb`, `imposter_baseColor.png`, `imposter_normal.png` : pipeline du
blender-sdk en Python pur (`--dry-run`), recette `veg.tree_broadleaf` v1, graine 7. L'imposteur échantillonne l'atlas
de rameau et l'aperçu de l'écorce ci-dessus. Le manifeste produit est `asset.json`.

Les fichiers commités font foi. Les reconstruire avec un autre Python, un autre zlib ou un autre encodeur JPEG peut
changer leurs octets, donc l'empreinte du catalogue et `STARTER_VERSION`.
