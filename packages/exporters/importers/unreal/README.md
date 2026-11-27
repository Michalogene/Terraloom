# Importeur Unreal Terraloom

Greffon d'éditeur **Unreal Engine 5.3 ou plus récent** (`TerraloomImporter/`) qui importe un **World
Package** Terraloom (format `terraloom.world` 1.0, contrats 1.x, voir `packages/contracts/src/package.ts` et
ARCHITECTURE.md §5) dans le niveau ouvert. Il est écrit entièrement en **Python d'éditeur** : aucun code C++
à compiler, aucune dépendance pip. Le Python embarqué d'Unreal est 3.9 (5.3) puis 3.11 (5.4 et plus) ; le
greffon reste compatible 3.9 (vérifié par les tests).

Ce qui est importé : terrain (maillages statiques par chunk, matériau de mélange des couches de sol,
collision ; en option, fichiers prêts pour **Landscape > Import from File**), lots d'instances
(`HierarchicalInstancedStaticMeshComponent` par lot, LOD du paquet dans le `StaticMesh`, distance de
coupure, teinte par instance), collisions des assets, matériaux PBR (instances de matériaux maîtres ORM),
soleil (`DirectionalLight` en lux, kelvins), ciel (`SkyAtmosphere` + `SkyLight` à capture temps réel, ou
dôme en dégradé), brouillard (`ExponentialHeightFog`), exposition et bloom (`PostProcessVolume`), lumières
locales (candelas), eau (mer, lacs, rivières), tabliers des ponts, tracés des routes (splines), points
d'apparition (`PlayerStart`), objectifs, lieux, agglomérations et carrefours (`TargetPoint`).

## Installation

1. Copier le dossier `TerraloomImporter/` dans `<projet>/Plugins/` (ou dans `Engine/Plugins/` pour tous
   les projets).
2. Ouvrir le projet : le greffon active ses deux dépendances, **Python Editor Script Plugin** et **Editor
   Scripting Utilities** (Edit > Plugins pour vérifier). Redémarrer l'éditeur si Unreal le demande.
3. Au démarrage, `Content/Python/init_unreal.py` ajoute la section **Terraloom** au menu **Tools**.

Le code Python est en deux parties :

| Partie | Contenu |
|---|---|
| `terraloom_unreal/core/` | lecture et contrôle du paquet (JSON strict, zip, chemins, SHA-256, PNG, R16, GLB), conversions vers l'espace d'Unreal, plan d'import complet : **sans le module `unreal`**, testé hors de l'éditeur |
| `terraloom_unreal/editor/` | construction des assets (textures, matériaux, maillages statiques) et des acteurs ; seul `editor/compat.py` importe `unreal` |

## Utilisation

**Menu** : Tools > Terraloom > *Importer un World Package (dossier)…* (dossier contenant `world.json`) ou
*Importer une archive .tlw…*. Les boîtes de dialogue passent par `tkinter` ; s'il manque, un message
rappelle l'appel équivalent ci-dessous.

**Console Python de l'éditeur** (Output Log > Python), ou script d'automatisation :

```python
import terraloom_unreal
result = terraloom_unreal.import_world(r"C:\cartes\val-de-brume.tlw", {"instances/collisions": True})
if not result.ok:
    print(result.error_text)       # code, message et champ fautif
else:
    print(len(result.actors), "acteurs ;", result.report_path)
```

**En ligne de commande** (sans interface) :

```
UnrealEditor-Cmd <projet.uproject> -run=pythonscript -script="mon_script.py"
```

Ce qui est créé :

| Où | Contenu |
|---|---|
| `/Game/Terraloom/_Shared/` | matériaux maîtres versionnés (`M_TerraloomPBR_v1`, `M_TerraloomPBRTwoSided_v1`, `M_TerraloomWater_v1`, `M_TerraloomHidden_v1`, `M_TerraloomSky_v1`) et textures neutres (`Defaults/`), réutilisés d'un monde à l'autre |
| `/Game/Terraloom/<id>/` | `Textures/`, `Materials/` (instances, matériau de terrain du monde), `Meshes/` (un `SM_<asset>` par asset, LOD compris), `Terrain/`, `Water/`, `Roads/`, `Sky/` |
| niveau ouvert, dossier d'acteurs `Terraloom/<id>/` | `Terrain/Terrain_X_Z`, `Instances/<couche>/<asset>_X_Z` (acteur + HISM), `Water/`, `Roads/` (splines, tabliers), `Lighting/` (`Sun`, `SkyAtmosphere`, `SkyLight`, `HeightFog`, `PostProcess`, `LocalLights/`), `Gameplay/` (`SpawnPoints/`, `Objectives/`, `Pois/`, `Settlements/`), `Roads/Nodes/` |
| `<projet>/Saved/Terraloom/<id>/` | `import_report.json` (format, contrats, générateur, monde, options, statistiques, durées, avertissements) et, en option, `landscape/` |

Chaque acteur porte les étiquettes `terraloom`, `terraloom.world:<id>`, `terraloom.kind:<sorte>` et
`terraloom.id:<id>` (plus `terraloom.road_class:…`, `terraloom.width_m:…`, `terraloom.bridge:…`,
`terraloom.detail:…`, `terraloom.radius_m:…` selon le cas) : à l'exécution,
`UGameplayStatics::GetAllActorsWithTag(World, "terraloom.kind:spawn_point")` retrouve les points
d'apparition, dont le `PlayerStartTag` vaut l'id du paquet. Les lots sont nommés `<asset>_<cx>_<cz>`
(« . » et « - » remplacés par « _ », indice négatif écrit `m3`). Un nouvel import du même monde remplace
les acteurs et les assets du précédent (option `destination/remplacer`). Le niveau n'est **pas** enregistré
automatiquement ; l'import n'est pas annulable par Ctrl+Z (relancer l'import, ou supprimer le dossier
d'acteurs et `/Game/Terraloom/<id>/`).

## Conversions

- **Espace** (`core/space.py`). L'espace canonique (main droite, +Y haut, mètres, Nord = −Z, Est = +X)
  devient celui d'Unreal (main gauche, +Z haut, centimètres) par la **permutation Y ↔ Z et × 100**
  (ARCHITECTURE.md §5), celle de l'importeur glTF d'Unreal : **Est = +X, Sud = +Y, haut = +Z, Nord = −Y**.
  Points (x, y, z) m → (100 x, 100 z, 100 y) cm ; vecteurs (x, y, z) → (x, z, y) ; quaternions
  (x, y, z, w) → (−x, −z, −y, w) (l'axe est permuté et, la main du repère changeant, l'angle change de
  signe) ; échelles locales (sx, sy, sz) → (sx, sz, sy). Un acteur Unreal regarde son +X : le lacet
  canonique θ (0 = regard au Nord) devient le lacet Unreal ψ = −90° − θ.
- **Maillages** : les GLB sont lus par le cœur (`core/glb.py`), pas par l'importeur glTF du projet, dont les
  réglages (Interchange ou ancien greffon, « Force Front X Axis », unités) varient : les instances reçoivent
  ainsi exactement la même conversion que les sommets. POSITION, NORMAL, TEXCOORD_0, indices 8/16/32 bits,
  hiérarchie de nœuds (matrice ou TRS, symétries comprises), primitives fusionnées par matériau
  (= emplacement). UV inchangées (glTF et Unreal placent tous deux l'origine des textures en haut à
  gauche ; les UV du blender-sdk sont en mètres, stockées en pleine précision). Sens des faces : la face
  avant d'Unreal a pour normale (c − a) × (b − a) (`FPlane(P2, P1, P0)` des outils de maillage du
  moteur) ; la permutation retourne le produit vectoriel, l'ordre des sommets glTF est donc gardé (comme le
  fait l'importeur FBX d'Unreal après sa symétrie). Chaque maillage est construit par
  `StaticMeshDescription` puis reconstruit avec normales et tangentes MikkTSpace recalculées par le moteur,
  UV pleine précision et sans UV de lightmap (l'éclairage est dynamique).
- **LOD** : le contrat fait céder le LOD k au suivant quand `taille × échelle / (2 · d · tan(champ/2))`
  passe sous `minScreenHeight_k` (taille = plus grande dimension de la boîte, d mesurée au centre, comme
  Godot et Unity). Unreal compare au seuil le **diamètre** de la sphère englobante (`ComputeBoundsScreenSize`) :
  `ScreenSize_{k+1} = minScreenHeight_k × 2R / taille` (R = plus grande distance d'un sommet du LOD 0 au
  centre de sa boîte, le rayon calculé par Unreal), `ScreenSize_0 = 1`, `auto_compute_lod_screen_size`
  faux. Les LOD sont installés par `SetLods` puis `SetLodFromStaticMesh`. Au-delà du dernier LOD, le lot est
  coupé (`InstanceEndCullDistance`) à la distance où l'instance la plus grande du lot passe sous le dernier
  seuil pour le champ vertical `lod/champ_vision_deg`, repoussée de son rayon (jamais plus tôt que la règle
  du contrat). Un asset sans GLB est rendu par sa boîte englobante.
- **Hauteurs** : R16 little-endian, ligne 0 = bord Nord, valeur q / 65535 sur [minHeightM, maxHeightM] (même
  calcul que `decodeR16`). La colonne avance vers +X et la ligne vers +Y : l'image se lit telle quelle. Le
  terrain est maillé par chunk de `world.chunkSizeM` (un sommet sur `terrain/pas_maillage`), UV0 = (x, z)
  canoniques en mètres ; chaque chunk porte un **anneau de recouvrement** d'une maille vers ses voisins
  (matériau invisible, sans collision ni ombre) pour que les normales recalculées par Unreal soient
  continues d'un chunk à l'autre.
- **Mélange** : le texel (col, ligne) du paquet couvre la cellule [col/N, (col+1)/N] ; le matériau de
  terrain lit les cartes de mélange (importées telles quelles : linéaires, non compressées, bords bloqués)
  aux UV ((x + S/2)/S, (z + S/2)/S), qui tombent exactement au centre des texels : aucun rééchantillonnage.
  Les poids sont renormalisés par leur somme dans le matériau. Chaque couche répète sa texture tous les
  `tilingM` (même placement que les importeurs Godot et Unity).
- **Landscape** (option `terrain/fichiers_landscape`) : Unreal ne sait pas créer de Landscape depuis
  Python ; le greffon écrit dans `Saved/Terraloom/<id>/landscape/` les fichiers de *Landscape > Import from
  File* : `height.r16` au plus petit côté valide (composants × sections × quads + 1, au moins égal à celui du
  paquet ; rééchantillonnage bilinéaire signalé sinon), une image de poids 8 bits par couche (somme
  exactement 255 en chaque sommet), et `landscape.json` avec la taille de section, le nombre de sections et
  de composants, l'échelle et la position qui rendent les mêmes altitudes :
  `échelle Z = 12800 × (max − min) / 65535`, `Z = 100 · min + 32768 × échelle Z / 128` (Unreal :
  `h = Z + (v − 32768) × échelle Z / 128`), `échelle X = échelle Y = 100 S / (côté − 1)`, position
  (−50 S, −50 S) : coin Nord-Ouest du paquet.
- **Instances** : TRS_F32_10 converti en `FTransform` (translation, quaternion, échelle) par instance,
  relatives à l'acteur du lot (posé à l'origine). Teintes multiplicatives et linéaires (RGBA8 / 255) dans
  les données personnalisées 0 à 3 de l'instance, lues par le matériau (1 par défaut).
- **Matériaux** : instance de `M_TerraloomPBR_v1` (double face si le matériau glTF de repli l'est) ;
  couleur de base = texture sRGB × facteur LINÉAIRE × teinte ; normale du paquet en convention OpenGL,
  **vert retourné** à l'import de la texture (Unreal est en DirectX) ; ORM (R occlusion, G rugosité,
  B métal), le format natif des masques d'Unreal, × facteurs ; `UVScale = 1 / tilingM` ; émissif. Sans
  texture : couleur, rugosité et métal de secours du paquet. Les échantillonneurs sont partagés (plus de 16
  textures pour le terrain). La carte `height` n'est pas utilisée.
- **Éclairage** (`core/lighting.py`) — Unreal 5 éclaire en unités physiques, rien n'est cuit dans les
  intensités :
  - soleil : `Intensity` en lux, température de couleur en kelvins (ou couleur linéaire, option
    `eclairage/temperature_couleur`), `LightSourceAngle` = diamètre apparent, lumière de l'atmosphère,
    distance d'ombre `maxDistanceM × 100` et cascades ; son +X suit les rayons (−direction convertie) ;
  - lumières locales en candelas : I = Φ / 4π (ponctuelle), I = Φ / (2π (1 − cos θ/2)) (projecteur, flux
    concentré dans le cône), `OuterConeAngle` = θ/2, `InnerConeAngle` = 0,9 × θ/2, rayon d'atténuation =
    portée, atténuation en 1/d² ;
  - exposition manuelle par caméra physique f/4, ISO 100, vitesse d'obturation `2^EV100 / 16`
    (EV100 = log2(N² / t)) ; bloom = `bloomIntensity` (copie directe, comme Godot et Unity) ;
  - ciel physique : `SkyAtmosphere` (albédo du sol ; diffusion de Mie d'après la turbidité de Preetham
    T = (τ_Mie + τ_Rayleigh) / τ_Rayleigh, épaisseurs à 550 nm de l'atmosphère par défaut d'Unreal) et
    `SkyLight` à capture temps réel ; ciel en dégradé : dôme « Is Sky » non éclairé, luminances
    zénith / horizon / sol en cd/m², d'éclairement au sol exactement `sky.illuminanceLux`
    (E = 2π k (Y_horizon / 6 + Y_zénith / 3)) ;
  - brouillard : Unreal divise `FogDensity` et `FogHeightFalloff` par 1000 et compte en centimètres, d'où
    `FogDensity = 10 × density` et `FogHeightFalloff = 10 × heightFalloff` (plancher 0,001) ; hauteur de
    référence = niveau de la mer, sinon point le plus bas du terrain ; luminance diffusée = couleur × k du
    ciel en dégradé (le brouillard lointain prend la luminance de l'horizon) ;
  - tonemapper : `aces` = tonemapper filmique d'Unreal ; `agx` et `neutral` n'existent pas dans Unreal et
    sont remplacés (avertissement).

## Options d'import

Clés communes à l'API (`dict`), au menu et au banc d'essai. Une clé inconnue ou une valeur invalide est
signalée (`option.unknown`, `option.invalid`) et la valeur par défaut gardée.

| Option | Défaut | Effet |
|---|---|---|
| `integrite/verifier_sha256` | vrai | contrôle le SHA-256 de chaque tampon déclaré |
| `destination/dossier` | `/Game/Terraloom` | dossier de contenu des assets (sous-dossier `<id du monde>`, maîtres dans `_Shared`) |
| `destination/remplacer` | vrai | remplace les acteurs et assets d'un import précédent du même monde ; faux : refus si le dossier existe |
| `destination/enregistrer` | vrai | enregistre les assets créés (le niveau reste à enregistrer) |
| `terrain/maillage` | vrai | terrain en maillages statiques, un par chunk |
| `terrain/pas_maillage` | 1 | un sommet de terrain sur N dans les maillages (1 à 64) |
| `terrain/collision` | vrai | collision des maillages de terrain (complexe utilisée comme simple) |
| `terrain/fichiers_landscape` | faux | écrit hauteurs, poids et réglages pour *Landscape > Import from File* (lent sur une grande carte) |
| `instances/collisions` | vrai | collisions des lots qui en demandent |
| `instances/teintes` | vrai | teintes par instance (données personnalisées 0 à 3) |
| `lod/champ_vision_deg` | 58,7155 | champ vertical de référence de la distance de coupure (90° horizontaux en 16:9, caméra par défaut) |
| `lod/masquer_au_dela_du_dernier` | vrai | coupe un lot au-delà de la distance de son dernier LOD |
| `maillages/nanite` | faux | active Nanite sur les maillages des assets (Nanite ignore alors les LOD du paquet) |
| `eclairage/exposition_fixe` | vrai | exposition manuelle EV100 du paquet dans le volume de post-traitement |
| `eclairage/post_traitement` | vrai | volume de post-traitement global (exposition, bloom) |
| `eclairage/temperature_couleur` | vrai | lumières en kelvins ; faux = couleur linéaire équivalente du paquet |
| `ciel/mode` | `auto` | `auto` (`SkyAtmosphere` pour le modèle physique, dôme pour le dégradé), `atmosphere`, `degrade` ou `aucun` |
| `brouillard/mode` | `exponentiel` | `exponentiel`, `volumetrique` (brouillard volumétrique en plus) ou `aucun` |
| `routes/maillages` | `ponts` | tabliers des `ponts`, `toutes` les chaussées, ou `aucune` (elles sont peintes dans le terrain) |
| `routes/splines` | vrai | une spline (ligne centrale, points linéaires) par tronçon |
| `eau/maillages` | vrai | mer, lacs et rivières |
| `gameplay/player_start` | vrai | un `PlayerStart` par point d'apparition (relevé de 92 cm, demi-hauteur de sa capsule), sinon un `TargetPoint` |
| `telechargement/autorise` | vrai | télécharge les LOD et textures référencés par URL absolue |
| `telechargement/cache` | vide | dossier du cache, nommé par SHA-256 ; vide = `<projet>/Saved/Terraloom/cache` |
| `telechargement/delai_s` | 30 | délai maximal d'un téléchargement (s) |
| `metadonnees/manifeste_complet` | faux | copie tout `world.json` dans le rapport d'import |

## Erreurs et avertissements

Un paquet venu d'ailleurs n'est pas digne de confiance : JSON strict (clé en double, NaN, nombre hors des
flottants, substitut isolé, BOM, plus de 256 niveaux refusés), manifeste contrôlé champ par champ (mêmes
règles et chemins que les importeurs Godot et Unity), chemins relatifs vérifiés (mêmes règles que
l'exporteur), archive zip relue par un lecteur dédié (zip slip, doublons à la casse près, chiffrement,
ZIP64, CRC-32), taille et SHA-256 de chaque tampon, PNG à CRC et Adler-32 contrôlés, GLB borné. Le plan
entier est calculé AVANT toute création dans Unreal. Erreurs bloquantes (`result.error_code`) :

| Code | Cause |
|---|---|
| `package.missing_file` | paquet ou fichier référencé introuvable |
| `package.bad_path` | chemin absolu, `..`, caractère interdit, entrée d'archive dangereuse ou en double |
| `package.bad_manifest` | `world.json` illisible ou non conforme (le chemin du champ est donné) |
| `package.unsupported_version` | `formatVersion` ≠ 1.0 ou contrats d'une autre version majeure |
| `package.bad_buffer` | tampon de taille ou de SHA-256 incorrect, lot hors de son tampon, carte de taille fausse, transformation non finie |
| `png.invalid` | carte de mélange illisible |
| `zip.invalid` | ni dossier, ni `world.json`, ni archive zip lisible |
| `unreal.unavailable` | module `unreal` ou sous-système d'éditeur absent (hors de l'éditeur, ou Unreal antérieur à 5.3) |
| `unreal.destination_exists` | `/Game/…/<id>` existe et `destination/remplacer` est faux |
| `unreal.cancelled` | import annulé depuis la barre de progression (tout ce qui a été créé est supprimé) |
| `unreal.build_failed` | exception pendant la construction (tout ce qui a été créé est supprimé ; trace dans le message) |

Avertissements (`result.warnings`, journal de sortie, `import_report.json` ; l'import continue) :
`asset.lod_missing` (LOD absent, injoignable ou d'empreinte fausse : il n'est pas utilisé),
`asset.glb_invalid`, `asset.proxy` (boîte englobante affichée), `asset.collision_missing`,
`asset.material_missing`, `asset.unbound_slot`, `asset.lod_screen_sizes_adjusted` (seuils non
décroissants rendus strictement décroissants), `material.texture_missing`, `material.texture_invalid`,
`terrain.splat_renormalized`, `terrain.layer_material_missing`, `terrain.landscape_resampled`,
`terrain.landscape_unavailable`, `lighting.tonemapper_substitute`, `water.lake_invalid`,
`cache.unwritable`, `option.unknown`, `option.invalid`, et, côté Unreal : `unreal.property_missing`
(propriété ou fonction absente de cette version du moteur : le réglage est sauté),
`unreal.texture_import_failed`, `unreal.lod_setup_failed` (LOD 0 seul, ou seuils relus différents),
`unreal.collision_setup_failed`.

## Validation manuelle avec le monde de calibration

Le monde de calibration (`packages/exporters/src/calibration-world.ts`) rend visible toute erreur d'axe,
de signe, d'ordre de lignes, d'échelle ou d'unité. Il contient la flèche en L du blender-sdk (bras ROUGE
de 4 m vers le Nord terminé par un cône, bras VERT de 2 m vers l'Est, mât BLEU de 3 m). Coordonnées
ci-dessous dans l'espace d'**Unreal**, en centimètres (Nord = −Y, Est = +X ; dans le gizmo d'axes, X est
rouge, Y vert, Z bleu).

1. Générer le monde (Python ≥ 3.10 requis pour construire la flèche ; Blender n'est pas nécessaire),
   depuis la racine du dépôt :

   ```
   npm --prefix packages exec -- tsx packages/exporters/scripts/calibration-world.ts <dossier> --target unreal
   ```

   Il écrit `<dossier>/terraloom-calibration/` et `<dossier>/terraloom-calibration.tlw`.
2. Créer un projet Unreal 5.3+ (modèle vide), installer le greffon, ouvrir un niveau vide (*File > New
   Level > Empty Level*), puis Tools > Terraloom > *Importer une archive .tlw…*. Journal de sortie : un
   seul avertissement attendu, `lighting.tonemapper_substitute` (le monde de calibration demande AgX), et
   aucun `unreal.property_missing` sur une version testée.
3. Vérifier dans la fenêtre :
   - [ ] **A** (−1200, 1200, 0) : pointe rouge vers **−Y** (Nord), bras vert vers +X (Est), mât bleu
     vertical de 300 cm ;
   - [ ] **A'** (−400, 1200, 0) : demi-tour, pointe rouge vers +Y (Sud) ;
   - [ ] **B** (1200, 1200, 0) : lacet +90° du paquet, pointe vers l'OUEST (−X), bras vert vers −Y (Nord),
     teinte orange (mât presque noir : bleu × orange) ;
   - [ ] **C** (−1200, −1200, 0) : flèche deux fois plus grande (bras de 800 cm, mât de 600 cm) ;
   - [ ] **D** (−2400, −400, 0) : seul le mât est allongé (600 cm) ;
   - [ ] boîte jaune de 100 × 50 × 200 cm en (−800, 400, 0), tournée de 30° (asset sans GLB) ;
   - [ ] sol ROUGE au nord-est (x > 0, y < 0), BLEU au nord-ouest (x < 0, y < 0), damier gris ailleurs
     avec un carré rouge dans le coin nord-ouest (x et y minimaux) de chaque carreau de 400 cm ; colline de
     600 cm centrée en (1600, −1600) ; aucune couture d'éclairage entre les quatre chunks du terrain ;
   - [ ] soleil à l'Est, 30° au-dessus de l'horizon : les ombres des mâts tombent vers −X ;
   - [ ] lac à douze côtés au sud-ouest, centré en (−2000, 2400), traversé par un pont d'Ouest en Est
     (tablier à 160 cm au milieu), rivière au sud-est ;
   - [ ] `calibration-spawn` (`PlayerStart`) au centre, regardant −Y ; `calibration-spawn-west` en
     (400, 0) regardant −X ; toutes les faces visibles de l'extérieur (aucune flèche « creuse ») ;
   - [ ] LOD : en s'éloignant de A (*Lit > LOD Coloration*), la flèche passe par ses 4 niveaux puis
     disparaît ; l'éditeur de `SM_calibration_arrow_l` montre les LOD du manifeste (2 pour la flèche, chaîne stricte) aux seuils du rapport ;
   - [ ] en jeu (*Play*) : on marche sur le terrain, on bute sur A, A', B et la boîte, on traverse C et D
     (lot sans collision), on passe sur le pont.

## Tests automatiques

`npm run verify:claude` lance `packages/exporters/test/unreal.test.ts` :

1. contrôles statiques, toujours exécutés : constantes Python = contrats, `.uplugin` (version, dépendances,
   aucun module C++), cœur sans module `unreal` (seul `editor/compat.py` l'importe), options déclarées =
   lues, chaque code et chaque option dans ce README ;
2. si un Python ≥ 3.10 est trouvé (`TERRALOOM_PYTHON`, PATH, ou Python de Blender) : la suite `unittest`
   du cœur (`tests/test_core.py` : conversions d'espace, sens des faces, anneaux de couture du terrain,
   tailles de Landscape, PNG, zip forgés, JSON strict, GLB, éclairage, options, téléchargements HTTP
   locaux, syntaxe Python 3.9 de tout le greffon), puis le banc d'essai `tests/harness.py` : cas unitaires
   confrontés aux implémentations TypeScript (chemins, JSON, PNG de toutes profondeurs et entrelacés, zip
   de l'exporteur, tailles de Landscape, conversions), plan d'import du monde de calibration (dossier et
   `.tlw`) confronté aux attentes calculées depuis les contrats (hauteurs de chaque sommet, poids de
   mélange, matériaux, flèche orientée et à l'échelle pour chaque instance, sens des faces, seuils de LOD,
   distances de coupure, éclairage, marqueurs, eau, pont), fichiers Landscape, téléchargement HTTP avec
   cache, paquets corrompus refusés avec le bon code, monde simulé des contrats ;
3. si `UnrealEditor-Cmd` 5.3+ est trouvé (`TERRALOOM_UNREAL_EDITOR`, ou installations d'Epic Games) : import
   réel du monde de calibration dans un projet temporaire (`tests/unreal_smoke.py`), instances HISM, LOD
   et soleil relus dans le moteur et confrontés au plan. Ignoré proprement sinon.

Ce que ces tests ne voient pas sans éditeur : la couche `editor/` (appels au module `unreal`) ; aucun
rendu n'est comparé. C'est l'objet de la validation manuelle ci-dessus.

## Limites connues

- Pas de Landscape créé automatiquement (aucune API Python d'Unreal pour en allouer les composants) : le
  terrain est en maillages statiques ; les fichiers Landscape sont à importer à la main, puis à associer à
  un matériau de Landscape et à des *Layer Info* nommés comme dans `landscape.json`.
- Les normales et tangentes des maillages sont recalculées par Unreal (l'API Python des
  `StaticMeshDescription` n'expose pas les normales) : les arêtes vives viennent de la séparation des
  sommets des GLB, le lissage d'Unreal remplace celui du blender-sdk.
- LOD par grappe d'instances (HISM) et non par instance ; distance de coupure par lot (instance la plus
  grande) ; Nanite (option) ignore les LOD du paquet.
- Tonemapper : seul le tonemapper filmique d'Unreal existe ; AgX et neutre sont remplacés.
- Ciel en dégradé : pas de disque solaire ; turbidité -> diffusion de Mie approchée (formule de Preetham).
- Collision « capsule » : le contrat ne donne pas de rayon ; 10 % de la plus petite largeur de la boîte
  (entre 10 cm et la demi-largeur), comme Godot et Unity. Collision « convex » : enveloppe calculée par
  Unreal (une coque de 32 sommets au plus) depuis le LOD 0, pas depuis le GLB de collision ; « trimesh » :
  collision complexe utilisée comme simple, avec le GLB de collision comme `ComplexCollisionMesh` s'il
  existe.
- `PackageAsset` n'a pas de liste d'emplacements teintables : la teinte s'applique à tout l'asset. Pas de
  forme proxy dans le paquet : un asset sans GLB est rendu par sa boîte englobante.
- GLB : pas d'extension requise (Draco, meshopt), pas d'accesseur creux, pas de tampon externe, pas de peau
  ni de morphose. Les sockets des GLB ne sont pas recréés : leurs lumières arrivent déjà dans
  `lighting.localLights`.
- Le décodage des cartes de mélange (et l'écriture des poids Landscape) est en Python pur : quelques
  secondes sur une carte de 1025² ; les textures PBR ne sont pas décodées (structure contrôlée, Unreal les
  importe lui-même).
