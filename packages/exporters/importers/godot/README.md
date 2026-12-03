# Importeur Godot Terraloom

Addon GDScript qui importe un **World Package** Terraloom (format `terraloom.world` 2.0 ou 2.1, contrats 2.x,
voir `packages/contracts/src/package.ts` et ARCHITECTURE.md §5) dans **Godot 4.4 ou plus récent**
(éprouvé avec Godot 4.7.2). Aucune dépendance, aucun GDExtension.

Ce qui est importé : terrain (un maillage par chunk + collision `HeightMapShape3D`, mélange de 1 à 8
couches de sol), lots d'instances (`MultiMeshInstance3D`, LOD par plages de visibilité, teintes,
collisions), matériaux PBR, soleil, ciel, brouillard, exposition, lumières locales, eau (mer, lacs,
rivières), tabliers des ponts, tracés des routes (`Path3D`), points d'apparition, objectifs, lieux et
agglomérations, et le couvert de sol 3D du format 2.1 (herbes, fougères, débris, mousse), posé à
l'exécution autour de la caméra.

## Installation

1. Copier `addons/terraloom/` dans le dossier `res://addons/` du projet Godot.
2. **Projet > Paramètres du projet > Plugins** : activer « Terraloom World Importer ».

## Utilisation

**Archive `.tlw` déposée dans le projet.** Godot l'importe comme une scène : la glisser dans une
scène l'instancie. Les options d'import (dock Import) sont décrites plus bas ; le préréglage
« Aperçu rapide » allège le terrain et retire les collisions.

**Paquet situé n'importe où sur le disque** (dossier contenant `world.json`, ou `.tlw`) : menu
**Projet > Outils > « Terraloom : importer un World Package… »**. La scène `.scn` est écrite dans le
dossier du réglage de projet `terraloom/import/dossier_scenes` (par défaut `res://terraloom_worlds`)
puis ouverte. Garder les paquets en dossier HORS de `res://` : Godot importerait inutilement leurs
PNG et GLB.

**À l'exécution** (chargement d'une carte par le jeu) — l'importeur n'utilise aucune API d'éditeur :

```gdscript
var importer := TerraloomWorldImporter.new()
var world := importer.import_package("user://cartes/val-de-brume.tlw", {"instances/collisions": true})
if world == null:
    push_error(importer.error_text())   # code, message et champ fautif
else:
    add_child(world)
    for spawn in get_tree().get_nodes_in_group("terraloom_spawn_point"):
        print(spawn.name, spawn.global_transform)
```

## Scène produite

| Nœud | Contenu |
|---|---|
| `<id du monde>` | racine `Node3D` ; métadonnée `terraloom` (format, contrats, générateur, monde, importeur, statistiques) |
| `Terrain/chunk_X_Z` | `MeshInstance3D` par chunk de `world.chunkSizeM`, shader `shaders/terrain.gdshader` |
| `Terrain/TerrainLayers` | images des couches du sol (couleur, normale, ORM, hauteur), en calques de même taille ; le script `core/terrain_layers.gd` en fait les `Texture2DArray` du shader au chargement de la scène (lot R2) |
| `Terrain/Collision/HeightMap` | `HeightMapShape3D` unique (données ÷ pas, nœud mis à l'échelle uniforme du pas) |
| `Terrain/Terrain3D` | avec l'option `terrain/terrain3d` et l'extension Terrain3D installée : le terrain rendu par Terrain3D, à la place des chunks, de `TerrainLayers` et de la collision |
| `Instances/<couche>/<asset>_X_Z[_cN][_lodK \| _imposter]` | `MultiMeshInstance3D` par lot (et par cellule de LOD), un par niveau de LOD, plus l'imposteur s'il existe |
| `Collisions/<asset>_X_Z_collision` | `StaticBody3D` par lot avec `collision: true` : une `CollisionShape3D` par instance |
| `GroundCover` | couvert de sol 3D (format 2.1, si le paquet en a un) : nœud du script `core/ground_cover.gd` (TerraloomGroundCover), voir ci-dessous |
| `Water/` | `Sea` (plan de 3 × la carte), un maillage par lac et par rivière |
| `Roads/<tronçon>/` | `Deck` (tablier des ponts) + collision, `Path` (`Path3D`), `Roads/Nodes/` (carrefours) |
| `Lighting/` | `Sun` (`DirectionalLight3D`), `Environment` (`WorldEnvironment`), `LocalLights/`, `HeightFog` (option) |
| `Gameplay/` | `SpawnPoints/`, `Objectives/`, `Pois/`, `Settlements/` : `Marker3D` dans les groupes `terraloom_spawn_point`, `terraloom_objective`, `terraloom_poi`, `terraloom_settlement` |

Les noms de nœuds sont les identifiants du paquet, « . » remplacé par « _ » (interdit par Godot) ;
l'identifiant exact est dans les métadonnées `terraloom_*` de chaque nœud.

## Couvert de sol 3D (format 2.1)

Le paquet ne donne que des **densités** (`terrain/cover_0.png`, RGBA = graminées, fougères, débris,
mousse ; 255 = `densityPerM2` du canal) et, par canal, ses assets avec leur placement (échelle,
alignement sur la pente, enfoncement). `GroundCover` pose les individus **à l'exécution**, dans un
anneau de tuiles de 16 m autour de la caméra active, jusqu'à `couvert/rayon_m` :

- positions, lacets, échelles, rangs et teintes tirés par un hachage entier de (graine du monde,
  tuile, canal, rang) : une tuile donne toujours les mêmes individus, d'où qu'on y arrive ;
- un `MultiMeshInstance3D` par (tuile, asset), sans ombre portée ; les tuiles quittées retournent à
  un pool et sont réutilisées (mémoire bornée par l'anneau) ; en jeu, les tuiles neuves (les plus
  proches d'abord) sont construites sous un budget de `build_budget_ms` (2 ms) par image, une tuile
  commencée reprenant à l'image suivante et n'apparaissant qu'entière : pas d'à-coup au
  franchissement d'une tuile. Au premier affichage, ou si la caméra arrive sur une tuile non
  construite (téléportation), tout l'anneau est construit sur-le-champ ; `fill_now(position)` fait
  de même sur appel, `stats()` en donne le relevé ;
- shader `shaders/ground_cover.gdshader` : normales du maillage gardées sur les deux faces (cartes
  croisées éclairées comme un volume), découpe alpha à bord net, rétroéclairage (`translucency` du
  matériau), vent sur les herbes et les fougères, variation de teinte par zone et par individu,
  éclaircissement au-delà de 25 m puis disparition au rayon ;
- rien n'est posé dans l'éditeur ni enregistré : les tuiles sont recréées à chaque exécution.

Un matériau peut publier sa couverture à part (`maps.opacity`, contrats 2.2.0) : elle remplace l'alpha
de la couleur de base à l'import.

## Conversions

- **Espace** : l'espace canonique (main droite, +Y haut, mètres, Nord = −Z, Est = +X) EST celui de
  Godot : aucune conversion d'axes ni d'échelle. Les GLB du blender-sdk (Y-up, façade vers −Z) sont
  lus par l'importeur glTF intégré, qui ne convertit rien non plus.
- **Hauteurs** : R16 little-endian, ligne 0 = bord Nord, `h = minHeightM + q × (maxHeightM − minHeightM) / 65535`
  (même calcul que `decodeR16`).
- **Mélange** : texel (col, ligne) au même endroit que dans les contrats (UV = (x, z) / taille + ½) ;
  poids recopiés tels quels (jamais compressés, jamais sRGB).
- **Instances** : TRS_F32_10 (position, quaternion xyzw normalisé, échelle) converti en bloc vers le
  tampon natif `MultiMesh.buffer` (base 3 × 3 en lignes, origine, puis teinte RGBA / 255),
  transformation T · R · S. Aucun appel au serveur de rendu par instance.
- **Lacet** : rotation autour de +Y, 0° = regard vers −Z (Nord) = avant natif de Godot.
- **Matériaux** : `StandardMaterial3D` (ou `ORMMaterial3D` si le matériau a une carte ORM),
  `albedo_color` = couleur de secours linéaire convertie en sRGB, `vertex_color_use_as_albedo` pour
  la teinte par instance. Un matériau par (id, `uvMode` de l'emplacement) : `metric` (UV en mètres)
  donne `uv1_scale` = 1 / `tilingM`, `atlas` (feuillage) aucune échelle. `alphaMode` « mask » avec une
  texture baseColor : découpe alpha (`alpha_scissor_threshold` = `alphaCutoff`) ; `doubleSided` :
  faces arrière rendues ; `translucency` : rétroéclairage (`backlight`) gris de cette intensité.
  Tangentes calculées à l'import (cartes normales). La carte `height` ne sert qu'au sol.
- **Sol** (lot R2) : les huit couches sont texturées (baseColor, normale OpenGL, ORM, hauteur) dans quatre
  `Texture2DArray`, une carte absente devenant un calque uni (couleur de secours, normale plate, ORM de
  secours, hauteur 0,5) ; un `Texture2DArray` ne s'enregistre pas en import sans interface, d'où le nœud
  `TerrainLayers` qui le crée au chargement. Projection plane monde (U = +X, V = +Z), normales rendues
  dans la base (+X, −Z, normale du terrain). Par fragment : les trois couches les plus lourdes ; pavage
  hexagonal stochastique (anti-répétition sans flou : chaque cellule lit la texture tournée et décalée) ;
  mélange par hauteur (les pierres sortent de la terre, les coutures du pavage suivent le relief de la
  texture) ; macro-variation (bruit de 23 et 97 m, creux du relief plus sombres d'après le masque de
  courbure) ; humidité d'après les masques de rive et de TWI (sol plus sombre selon la porosité de la
  couche, moins rugueux, flaques sur le plat saturé).
- **Imposteur** (`PackageAsset.imposter`, dernier niveau après le dernier LOD maillé) : quadrilatère
  de `sizeM` que `shaders/imposter.gdshader` tourne vers la caméra autour de +Y, dans le repère de
  l'instance (lacet compris) ; il affiche la vue de l'atlas la plus proche de l'azimut de la caméra
  (vue k depuis k × 360° / views, 0° = caméra côté −Z), normales de la vue reprojetées, découpe à 0,5.
  Il ne projette pas d'ombre.
- **Formes de repli** : un asset sans maillage utilisable est rendu par ses formes `proxy` (boîte,
  cylindre, cône, ellipsoïde, prisme), à leur couleur ; sans forme, par sa boîte englobante.
- **Eau** : `shaders/water.gdshader`, eau douce vert-brun foncé, plus opaque vers l'horizon ; rides sans motif
  (quatre octaves tournées à fréquences non commensurables, risées et zones calmes par plaques de ~25 m, atténuées
  quand un pixel couvre plus qu'une ride) ; reflet de ciel naturel en vue rasante, borné à ~50 % (SPECULAR 0,25,
  F0 = 0,01 ; rugosité 0,12) : ni ciel éteint ni miroir « blanc brûlé » ; les rivières sont relevées de 8 cm et
  leurs berges, peu profondes, plus claires et plus transparentes.
- **Sol** : filtrage anisotrope ; sur les pentes raides (normale verticale sous 0,9, fondu complet à 0,7),
  projection triplanaire des couches retenues (plans YZ et XY, normales combinées par la méthode UDN) au lieu
  d'une texture étirée.
  Godot l'applique au niveau du projet (`rendering/textures/default_filters/anisotropic_filtering_level`,
  2× par défaut) : régler 16× garde le sol net en vue rasante.
- **LOD** : le LOD k cède la place au suivant sous la hauteur d'écran `minScreenHeight_k`, soit à la
  distance `d_k = taille × échelle_max / (2 · minScreenHeight_k · tan(champ / 2))` (taille = plus
  grande dimension de la boîte de l'asset). Godot mesure la distance au **centre** de la boîte du
  nœud (vérifié sur Godot 4.7) : chaque borne est repoussée du rayon horizontal R du lot, ce qui
  garantit qu'aucune instance n'est jamais affichée plus grossière que demandé. Au-delà du dernier
  LOD, le lot est masqué (option) ; l'imposteur (`minScreenHeight` 0) ne l'est jamais.
- **Éclairage** (voir l'en-tête de `core/lighting_builder.gd`) :
  - mode classique (défaut de Godot) : exposition « cuite » dans les énergies avec
    N = 1 / (1,2 · 2^EV100) ; soleil `N · lux / π`, lumière locale `N · I / π` (I en candelas ;
    projecteur : flux concentré dans le cône, I = Φ / (2π (1 − cos θ/2))) ;
  - mode physique (`rendering/lights_and_shadows/use_physical_light_units`) : lux, lumens et kelvins
    recopiés, `CameraAttributesPhysical` f/4, ISO 100, vitesse donnant l'EV100 du paquet ;
  - ciel : `PhysicalSkyMaterial` (modèle `physical`, couleur de Rayleigh 0,22 ; 0,38 ; 0,66, plus saturée que
    celle de Godot, qui rend un ciel gris-ardoise sous AgX) ou `ProceduralSkyMaterial` (`gradient`), étalonné
    par intégration numérique de son propre shader pour qu'il apporte au sol `sky.illuminanceLux` ;
  - brouillard (mode `auto`, par défaut) : brume exponentielle de densité `fog.density` (1/m), à
    perspective aérienne (le lointain prend la couleur du ciel) et diffusion vers le soleil ; une
    nappe au ras du sol (hauteur d'échelle `1 / fog.heightFalloff` de moins de 300 m) est rendue en
    plus par un `FogVolume` à décroissance d'altitude (Forward+), la brume exponentielle étant alors
    bornée à celle de l'air au-dessus (visibilité de 20 km) ; les modes `exponentiel` et
    `volumetrique` gardent leur comportement d'avant le lot 3A ;
  - rebond du sol (`Lighting/GroundBounce`) : `DirectionalLight3D` sans ombre ni reflet, vers le haut,
    teinte `sky.groundAlbedo`, éclairement E = soleil projeté sur l'horizontale + ciel (`N · E / π` en
    mode classique) ;
  - effets d'écran selon `rendu/qualite` : `moyen` occlusion ambiante (SSAO), `eleve` SSAO et
    illumination indirecte (SSIL) ; jamais SDFGI ; rien en Mobile ni en Compatibility ;
  - tonemapper : `aces` → ACES, `agx` → AgX, `neutral` → Filmic (Godot n'a pas de PBR Neutral).

## Options d'import

| Option | Défaut | Effet |
|---|---|---|
| `integrite/verifier_sha256` | vrai | contrôle le SHA-256 de chaque tampon déclaré |
| `terrain/pas_maillage` | 1 | un sommet de terrain sur N (allège l'affichage ; la collision garde tout) |
| `terrain/collision` | vrai | crée la `HeightMapShape3D` |
| `terrain/taille_max_texture_px` | 2048 | côté maximal des textures de sol (réduites au-delà) ; les versions complètes du socle sont en 2K |
| `terrain/masques` | vrai | lit les masques du relief (format 2.2 : `terrain/masks_N.png`) : humidité (rive et TWI) et courbure dans le shader du terrain, huit canaux exposés sur le nœud `Terrain` (méta `terraloom_masks` : `resolution`, `maps` = canaux et texture) ; faux : ni lus ni exposés |
| `terrain/anti_repetition` | vrai | pavage hexagonal stochastique du sol ; faux : une seule lecture par couche (moins coûteux, répétition visible) |
| `terrain/humidite` | 1 | intensité du sol mouillé (rive, TWI) et des flaques ; 0 : coupée |
| `terrain/terrain3d` | faux | rend le terrain par l'extension Terrain3D (MIT, 1.1 ou plus) si elle est installée dans le projet : hauteurs, une texture par couche (couleur + hauteur, normale + rugosité), carte de contrôle des deux couches les plus lourdes, humidité dans la carte de couleur ; sans l'extension : avertissement et terrain Terraloom |
| `terrain/terrain3d_dossier` | `res://terraloom_terrain3d` | dossier des fichiers de région de Terrain3D (un sous-dossier par monde) |
| `instances/collisions` | vrai | collisions des lots qui en demandent |
| `lod/champ_vision_deg` | 75 | champ vertical de référence pour les distances de LOD (caméra Godot par défaut) |
| `lod/cellule_m` | 0 | si > 0, découpe chaque lot en cellules de cette taille pour des LOD plus fins (plus de nœuds) |
| `lod/cellule_auto` | vrai | avec `lod/cellule_m` à 0 : découpe chaque lot en cellules de 2 × d₁ (distance de bascule du LOD1, bornée à 16–128 m), pour que le rayon d'un grand lot ne retarde pas les bascules (lot S1) |
| `lod/masquer_au_dela_du_dernier` | vrai | masque un lot au-delà de la distance du dernier LOD |
| `lod/marge_m` | 0 | marge des plages de visibilité ; si > 0, fondu enchaîné entre LOD |
| `materiaux/compression_vram` | vrai | compression VRAM des textures (S3TC sur un GPU de bureau, ETC2 sinon), jamais des poids ; choisie d'après ce que le GPU lit, sans dépendre des réglages `rendering/textures/vram_compression/import_*` du projet (à faux dans un projet neuf), qui ne font que départager |
| `eclairage/unites_physiques` | auto | `auto` suit le réglage du projet ; `oui` / `non` forcent le mode |
| `eclairage/ombres_douces` | vrai | taille angulaire du soleil (ombres douces, disque solaire du ciel) |
| `eclairage/rebond_sol` | vrai | lumière sans ombre dirigée vers le haut : l'éclairement que le sol ensoleillé renvoie (ρ · E) aux surfaces tournées vers le bas (dessous des houppiers) ; le ciel physique de Godot le sous-estime |
| `rendu/qualite` | eleve | `bas` (aucun effet d'écran), `moyen` (SSAO, brume réaliste), `eleve` (SSAO et SSIL) |
| `brouillard/mode` | auto | `auto` (brume à perspective aérienne, nappe au sol en volume), `exponentiel`, `volumetrique` (Forward+) ou `aucun` |
| `brouillard/longueur_volumetrique_m` | 256 | portée du brouillard volumétrique |
| `couvert/rayon_m` | 72 | rayon de l'anneau du couvert de sol autour de la caméra ; 0 : aucun couvert |
| `couvert/densite` | 1 | multiplicateur des densités du couvert (0,5 : deux fois moins d'individus) |
| `routes/maillages` | ponts | tabliers des `ponts` seulement, `toutes` les chaussées, ou `aucune` (elles sont peintes dans le terrain) |
| `routes/chemins_path3d` | vrai | un `Path3D` par tronçon |
| `eau/maillages` | vrai | mer, lacs et rivières |
| `telechargement/autorise` | vrai | télécharge les LOD et textures référencés par URL absolue |
| `telechargement/cache` | `user://terraloom_cache` | cache des téléchargements, nommé par SHA-256 |
| `telechargement/delai_s` | 30 | délai maximal d'un téléchargement |
| `metadonnees/manifeste_complet` | faux | copie tout `world.json` dans la métadonnée `terraloom_manifest` |

## Erreurs et avertissements

Un paquet venu d'ailleurs n'est pas digne de confiance : manifeste contrôlé champ par champ, chemins
relatifs vérifiés (mêmes règles que l'exporteur), taille et SHA-256 de chaque tampon. Erreurs
bloquantes (`importer.error_code`, l'import renvoie `null`) :

| Code | Cause |
|---|---|
| `package.missing_file` | paquet ou fichier référencé introuvable |
| `package.bad_path` | chemin absolu, `..`, caractère interdit, entrée d'archive dangereuse ou en double |
| `package.bad_manifest` | `world.json` illisible ou non conforme (le chemin du champ est donné) |
| `package.unsupported_version` | `formatVersion` autre que 2.0 ou 2.1, ou contrats d'une autre version majeure |
| `package.bad_buffer` | tampon de taille ou de SHA-256 incorrect, lot hors de son tampon, carte de taille fausse |
| `png.invalid` | carte de mélange ou du couvert de sol illisible |
| `zip.invalid` | ni dossier, ni `world.json`, ni archive zip lisible |
| `scene.pack_failed`, `scene.save_failed` | enregistrement de la scène impossible |

Avertissements (`importer.warnings`, l'import continue) : `asset.lod_missing` (LOD absent,
injoignable ou d'empreinte fausse : il n'est pas utilisé), `asset.glb_invalid`, `asset.proxy` (boîte
de repli affichées), `asset.imposter_missing` (atlas illisible : la chaîne s'arrête au dernier LOD
maillé), `asset.collision_missing`, `asset.material_missing`, `asset.unbound_slot`,
`material.texture_missing`, `material.texture_invalid`, `texture.uncompressed`,
`terrain.layer_material_missing`, `terrain.splat_remapped`, `cover.asset_proxy` (asset de couvert sans
maillage : il n'est pas posé), `terrain.terrain3d_unavailable` (option `terrain/terrain3d` sans l'extension),
`terrain.terrain3d_failed` (Terrain3D n'a pas pu créer ses données), `lighting.sky_fallback`,
`water.lake_invalid`, `cache.unwritable`, `option.unknown`.

## Validation manuelle avec le monde de calibration

Le monde de calibration (`packages/exporters/src/calibration-world.ts`) rend visible toute erreur
d'axe, de signe, d'ordre de lignes, d'échelle ou d'unité. Il contient la flèche en L du blender-sdk
(bras ROUGE de 4 m vers le Nord terminé par un cône, bras VERT de 2 m vers l'Est, mât BLEU de 3 m).

1. Générer le monde (Python ≥ 3.10 requis pour construire la flèche ; Blender n'est pas nécessaire),
   depuis la racine du dépôt :

   ```
   npm --prefix packages exec -- tsx packages/exporters/scripts/calibration-world.ts <dossier>
   ```

   Il écrit `<dossier>/terraloom-calibration/` et `<dossier>/terraloom-calibration.tlw`.
2. Créer un projet Godot 4.4+, y installer et activer l'addon, copier `terraloom-calibration.tlw` dans
   le projet, double-cliquer la scène importée (ou passer par le menu Projet > Outils avec le dossier).
3. Vérifier dans la vue 3D, gizmo d'axes en haut à droite (−Z = Nord, +X = Est) :
   - [ ] **A** (−12, 0, 12) : pointe rouge vers −Z (Nord), bras vert vers +X (Est), mât bleu vertical
     de 3 m (règle : 3 graduations de la grille de 1 m) ;
   - [ ] **A'** (−4, 0, 12) : demi-tour, pointe rouge vers le Sud ;
   - [ ] **B** (12, 0, 12) : lacet +90°, pointe vers l'OUEST, bras vert vers le Nord, teinte orange
     (mât presque noir : bleu × orange) ;
   - [ ] **C** (−12, 0, −12) : flèche deux fois plus grande (bras de 8 m, mât de 6 m) ;
   - [ ] **D** (−24, 0, −4) : seul le mât est allongé (6 m) ;
   - [ ] boîte jaune de 1 × 2 × 0,5 m en (−8, 0, 4), tournée de 30° (asset sans GLB) ;
   - [ ] sol ROUGE au nord-est, BLEU au nord-ouest, damier gris ailleurs avec un carré rouge dans
     le coin nord-ouest de chaque carreau de 4 m ; colline de 6 m centrée en (16, −16) ;
   - [ ] soleil à l'Est, 30° au-dessus de l'horizon : les ombres des mâts tombent vers l'Ouest ;
   - [ ] lac octogonal au sud-ouest traversé par un pont d'Ouest en Est, rivière au sud-est ;
   - [ ] marqueur `calibration-spawn` au centre regardant le Nord, `calibration-spawn-west` l'Ouest ;
   - [ ] en jeu (F6 avec une caméra au point d'apparition) : on marche sur le terrain, on bute sur
     les flèches A, A', B et la boîte, on traverse C et D (lot sans collision).
4. Aperçu rendu reproductible (fenêtre, moteur de rendu réel), utile pour comparer deux versions :

   ```
   godot --path <projet> --resolution 1280x720 -s res://terraloom_tests/render_preview.gd -- --package <dossier>/terraloom-calibration --out apercu.png
   ```

   (copier `tests/` dans `res://terraloom_tests/` ; `--eye x,y,z --target x,y,z --fov 60` règlent
   la caméra, `--options '{"eclairage/unites_physiques": "oui"}'` passe des options d'import).

## Tests automatiques

`npm run verify:claude` lance `packages/exporters/test/godot.test.ts` : contrôles statiques de
l'addon (constantes = contrats, scripts `@tool`, options, ce README), puis, si Godot ≥ 4.4
(`TERRALOOM_GODOT`, PATH ou emplacements usuels) et Python ≥ 3.10 sont trouvés, l'import réel du
monde de calibration sans interface : par le greffon (`godot --headless --import`) et par l'API,
depuis le dossier et l'archive ; la scène est décrite par `tests/run_import.gd` et confrontée aux
attentes calculées depuis les contrats (transformations au flottant près, pointes de la flèche,
LOD, teintes, matériaux, terrain, collisions, éclairage, gameplay, eau), plus le téléchargement HTTP
avec cache, les paquets corrompus et le monde simulé des contrats. Le rendu à l'écran n'y est pas
comparé : c'est l'objet de la validation manuelle.

## Limites connues

- Sol : quatre couches texturées au plus (limite de 16 échantillonneurs des petits GPU).
- Couvert de sol : un seul LOD par asset (cartes légères) ; au-delà de 25 m, une part décroissante
  des individus reste, rien au-delà du rayon (le sol texturé prend le relais) ; pas d'ombre portée.
  Les assets d'un canal sont l'union de ceux des biomes, sans distinction de biome à l'exécution.
- Imposteur : tourné autour de +Y seulement ; vu de très haut, il s'amincit. Pas d'ombre.
- LOD choisi par lot (un lot = un chunk, centre de sa boîte) : conservateur, donc plus de triangles
  que nécessaire près d'un grand lot ; `lod/cellule_m` affine au prix de plus de nœuds.
- Collision « capsule » : le contrat ne donne pas de rayon ; 10 % de la plus petite largeur de la
  boîte (entre 10 cm et la demi-largeur).
- `PackageAsset` n'a pas de liste d'emplacements teintables : la teinte d'un lot s'applique à tout
  l'asset (imposteur compris).
- Décroissance du brouillard avec l'altitude rendue seulement en mode volumétrique (portée limitée).
- Les sockets des GLB (`socket_*`) ne sont pas recréés : les lumières des sockets arrivent déjà dans
  `lighting.localLights`.
