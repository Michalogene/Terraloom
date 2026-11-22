# Importeur Unity Terraloom

Paquet UPM `com.terraloom.importer` qui importe un **World Package** Terraloom (format `terraloom.world`
1.0, contrats 1.x, voir `packages/contracts/src/package.ts` et ARCHITECTURE.md §5) dans **Unity 2022.3 LTS
ou plus récent** (Unity 6 compris), avec le pipeline intégré, l'URP ou HDRP. Aucune dépendance : ni
glTFast, ni Newtonsoft, ni paquet de pipeline (les réglages propres à l'URP et à HDRP passent par
réflexion).

Ce qui est importé : terrain (`TerrainData` + `TerrainLayer` par couche de sol, `TerrainCollider`), lots
d'instances (`Graphics.RenderMeshInstanced` avec LOD par instance, ou un GameObject par instance avec
`LODGroup`), teintes, collisions, matériaux PBR (Lit du pipeline, masque converti depuis l'ORM), soleil,
lumière ambiante, ciel, brouillard, exposition, tonemapper et bloom (Volume URP / HDRP), lumières locales,
eau (mer, lacs, rivières), tabliers des ponts, tracés des routes, points d'apparition, objectifs, lieux et
agglomérations.

## Installation

Le paquet est le dossier `com.terraloom.importer/` (avec ses fichiers `.meta`, nécessaires à un paquet
installé par URL git).

- **Depuis le disque** : Window > Package Manager > « + » > *Add package from disk…* > choisir
  `packages/exporters/importers/unity/com.terraloom.importer/package.json`.
- **Par git** : *Add package from git URL…* >
  `<url du dépôt>.git?path=packages/exporters/importers/unity/com.terraloom.importer`.

Niveau de compatibilité d'API recommandé : **.NET Standard 2.1** (défaut de Unity) ; le cœur utilise
`System.Net.Http`, `System.IO.Compression.DeflateStream` et `System.Security.Cryptography.SHA256`.

Le code est en trois assemblages :

| Assemblage | Contenu |
|---|---|
| `Terraloom.Importer.Core` (`Runtime/Core`, `noEngineReferences`) | lecture et contrôle du paquet, JSON, zip, PNG, R16, GLB, conversions d'espace, plan d'import : **sans UnityEngine**, testé hors de Unity |
| `Terraloom.Importer` (`Runtime`) | construction des objets Unity, composants, API d'import utilisable à l'exécution |
| `Terraloom.Importer.Editor` (`Editor`) | importeur d'assets `.tlw`, menu Tools > Terraloom |

## Utilisation

**Archive `.tlw` déposée dans `Assets/`.** L'importeur d'assets (`TlwScriptedImporter`) en fait un
préfabriqué : la glisser dans une scène l'instancie. Les options d'import sont dans l'inspecteur de
l'archive (tableau plus bas) ; maillages, matériaux, textures, `TerrainData`, `TerrainLayer` et profil de
Volume sont des sous-assets.

**Paquet situé n'importe où sur le disque** (dossier contenant `world.json`, ou `.tlw`) : menu
**Tools > Terraloom > Importer un World Package (dossier)…** ou **Importer une archive .tlw…**. Le monde
est créé dans la scène ouverte, ses assets enregistrés dans `Assets/TerraloomWorlds/<id>/<id>.assets.asset`
et sa hiérarchie dans le préfabriqué `<id>.prefab`. Garder les paquets en dossier HORS de `Assets/` :
Unity importerait inutilement leurs PNG et GLB.

**À l'exécution** (chargement d'une carte par le jeu) — l'API n'utilise aucune API d'éditeur :

```csharp
using Terraloom.Importer;

var result = TerraloomWorldImporter.Import(
    System.IO.Path.Combine(Application.persistentDataPath, "cartes/val-de-brume.tlw"),
    new Dictionary<string, object> { ["instances/collisions"] = true });
if (!result.Ok)
    Debug.LogError(result.ErrorText);           // code, message et champ fautif
else
    foreach (var spawn in TerraloomMarker.FindAll(TerraloomMarkerKind.SpawnPoint))
        Debug.Log(spawn.id + " " + spawn.transform.position);
```

Dans un lecteur (build), les shaders sont trouvés par `Shader.Find` : `Standard` /
`Universal Render Pipeline/Lit` / `HDRP/Lit`, le shader de terrain du pipeline et `Skybox/Procedural`
doivent être inclus (Project Settings > Graphics > *Always Included Shaders*, ou référencés par un
matériau du jeu).

## Scène produite

| Objet | Contenu |
|---|---|
| `<id du monde>` | `TerraloomWorld` : identité du paquet, métadonnées JSON de l'import (options, statistiques, durées), avertissements |
| `Terrain` | `Terrain` + `TerrainCollider` ; `TerrainData` de `resolution²` hauteurs, une `TerrainLayer` par couche de sol |
| `Instances/<couche>/<asset>_X_Z` | `TerraloomInstanceBatch` par lot (mode `instancie`), ou un GameObject par instance avec `LODGroup` (mode `objets`) |
| `Collisions/<lot>_collision` | un enfant par instance des lots `collision: true` : `BoxCollider`, `CapsuleCollider` ou `MeshCollider` |
| `Water/` | `Sea` (plan de 3 × la carte), un maillage par lac et par rivière |
| `Roads/<tronçon>` | `TerraloomRoad` (ligne centrale, classe, largeur) ; `Deck` (tablier des ponts) + `MeshCollider` ; `Roads/Nodes/` |
| `Lighting/` | `Sun` (`Light` directionnelle), `LocalLights/`, `Environment` (`TerraloomEnvironment`), `PostProcessVolume` (URP / HDRP) |
| `Gameplay/` | `SpawnPoints/`, `Objectives/`, `Pois/`, `Settlements/` : `TerraloomMarker` (registre `TerraloomMarker.FindAll(kind)`) |

Les objets portent les identifiants exacts du paquet ; les lots sont nommés `<asset>_<cx>_<cz>`
(« . » remplacé par « _ », indice négatif écrit `m3`).

## Conversions

- **Espace** (`Runtime/Core/Space.cs`). L'espace canonique (main droite, +Y haut, mètres, Nord = −Z,
  Est = +X) devient celui de Unity (main gauche, +Y haut, mètres) par la symétrie **z → −z** :
  **Nord = +Z** (l'avant de Unity, `transform.forward`), Est = +X, la vue de dessus de Unity montre le
  Nord en haut et l'Est à droite. Positions et vecteurs (x, y, z) → (x, y, −z) ; quaternions
  (x, y, z, w) → (−x, −y, z, w) ; échelles inchangées ; lacet θ (sens trigonométrique vu du dessus) →
  −θ (Euler Y de Unity) ; ordre des sommets de chaque triangle inversé. C'est l'« axe horizontal
  inversé » d'ARCHITECTURE.md §5 : les GLB sont lus par le lecteur intégré au paquet
  (`Runtime/Core/Glb.cs`) avec exactement la même symétrie, donc la façade des assets (−Z dans le
  blender-sdk) regarde l'avant de Unity. (glTFast inverse X : ne pas mélanger les deux lecteurs.)
- **Maillages** : POSITION, NORMAL, TEXCOORD_0, indices 8/16/32 bits, hiérarchie de nœuds (matrice ou
  TRS), primitives fusionnées par matériau (= emplacement) ; UV (u, v) → (u, −v) (origine de texture en
  bas dans Unity : −v garde la même ligne d'image à un entier près, donc pour toute texture répétée,
  quelle que soit l'échelle 1 / `tilingM` des UV en mètres) ; tangentes recalculées par Unity.
- **Hauteurs** : R16 little-endian, ligne 0 = bord Nord ; `TerrainData.heights[y, x] = q[(res − 1 − y) · res + x] / 65535`
  (y vers le Nord), `size = (S, maxHeightM − minHeightM, S)`, terrain posé en (−S/2, minHeightM, −S/2).
  Unity exige `2^n + 1` entre 33 et 4097 sommets (sinon rééchantillonnage bilinéaire) et stocke ses
  hauteurs sur 15 bits : précision (max − min) / 32766.
- **Mélange** : le texel (col, ligne) du paquet couvre la cellule [col/N, (col+1)/N] ; Unity place le
  centre du texel j de son alphamap sur u = j / (M − 1). L'alphamap (M = plus petite puissance de deux
  ≥ N, option `terrain/resolution_melange`) est donc rééchantillonnée bilinéairement, chaque texel
  sommant à 1 (poids renormalisés ; un texel du paquet qui s'écarte de 255 de plus de 1 est signalé). Répétition des couches : `tileSize = tilingM`, `tileOffset = −S/2 mod tilingM` (même
  placement de la texture que dans le paquet et l'importeur Godot).
- **Instances** : TRS_F32_10 converti en `Matrix4x4.TRS` (T · R · S, quaternion normalisé), relatives
  au GameObject du lot (déplacer le monde déplace les instances).
- **LOD** : le LOD k cède la place au suivant sous la hauteur d'écran `minScreenHeight_k`, soit
  `hauteur relative = taille × échelle_max / (2 · distance · tan(champ / 2))` (taille = plus grande
  dimension de la boîte de l'asset, distance au centre de la boîte) : c'est la règle de `LODGroup`. Le
  mode `objets` utilise un `LODGroup` réglé avec ces hauteurs ; le mode `instancie` applique la même
  règle **par instance** et par caméra (scène et jeu), multipliée par `QualitySettings.lodBias` et
  `lod/biais`. Au-delà du dernier LOD, l'instance est masquée (option). Un asset sans GLB est rendu par
  sa boîte englobante.
- **Teintes** : multiplicatives et linéaires (RGBA8 / 255). En mode `instancie`, les Lit de Unity n'ont
  pas de couleur par instance : les teintes d'un lot sont regroupées en au plus
  `instances/groupes_teintes_max` couleurs (coupe médiane déterministe, exact si le lot en a moins), un
  appel de dessin par groupe ; en mode `objets`, chaque instance a sa teinte exacte
  (`MaterialPropertyBlock`).
- **Matériaux** : shader Lit du pipeline ; couleur de secours LINÉAIRE convertie en sRGB pour
  `SetColor` ; baseColor sRGB ; normale OpenGL (convention de Unity) ; ORM (R occlusion, G rugosité,
  B métal) converti en masque Unity R métal, G occlusion, B 0,5, A lissé = 1 − rugosité, utilisé comme
  `_MaskMap` (HDRP, et `TerrainLayer.maskMapTexture`) ou comme `_MetallicGlossMap` + `_OcclusionMap`
  (Built-in, URP) ; répétition `1 / tilingM` ; GPU instancing activé. La carte `height` n'est pas
  utilisée. PNG décodés par le cœur (à l'octet, sans gamma) ; JPEG par `Texture2D.LoadImage`.
- **Éclairage** (en-tête de `Runtime/Core/LightingMath.cs`) :
  - mode classique (Built-in, URP ; défaut hors HDRP) : exposition cuite avec
    N = 1 / (1,2 · 2^EV100) ; soleil `N · lux / π` ; lumière locale `N · I / π`, I en candelas
    (projecteur : flux concentré dans le cône, I = Φ / (2π (1 − cos θ/2))) ; lumière ambiante Trilight
    de luminance `N · E_ciel / π` (zénith, horizon, sol éclairé) ; température de couleur si
    `GraphicsSettings.lightsUseColorTemperature`, sinon couleur linéaire convertie en sRGB ;
  - mode physique (HDRP, ou `eclairage/unites_physiques` = `oui`) : lux et lumens recopiés
    (`Light.lightUnit` ou `HDAdditionalLightData.SetIntensity`), exposition fixe EV100, ciel physique et
    brouillard (libre parcours moyen 1 / densité) par le Volume global ;
  - ciel : `Skybox/Procedural` (épaisseur d'atmosphère d'après la turbidité, disque solaire d'après
    son diamètre apparent, exposition rapportée à la luminance ambiante) ;
  - brouillard exponentiel de densité `fog.density` (1/m) : `RenderSettings.fogMode = Exponential` ;
  - tonemapper : `aces` → ACES, `neutral` → Neutral, `agx` → AgX s'il existe dans le pipeline, sinon ACES.
  - Ciel, ambiance, brouillard et soleil sont des réglages de la SCÈNE (`RenderSettings`) :
    `TerraloomEnvironment` les applique à l'activation du monde et rend les précédents à sa désactivation.
    L'import ne modifie jamais les réglages du projet ; la distance d'ombre et les cascades du paquet sont
    dans `TerraloomWorld` (menu Tools > Terraloom > *Appliquer les ombres…* ou `ApplyShadowQualitySettings()`).

## Options d'import

Clés communes à l'API (`IDictionary<string, object>`), à l'inspecteur de l'importeur d'assets et au
banc d'essai. Une clé inconnue ou une valeur invalide est signalée (`option.unknown`, `option.invalid`)
et la valeur par défaut gardée.

| Option | Défaut | Effet |
|---|---|---|
| `integrite/verifier_sha256` | vrai | contrôle le SHA-256 de chaque tampon déclaré |
| `terrain/collision` | vrai | ajoute un `TerrainCollider` |
| `terrain/resolution_melange` | 0 | côté de l'alphamap (puissance de deux, 16 à 4096) ; 0 = la plus petite au moins égale à celle du paquet |
| `instances/mode` | `instancie` | `instancie` : `Graphics.RenderMeshInstanced` par lot ; `objets` : un GameObject par instance avec `LODGroup` |
| `instances/collisions` | vrai | collisions des lots qui en demandent |
| `instances/groupes_teintes_max` | 8 | teintes d'un lot instancié regroupées en au plus N couleurs ; 0 = teintes ignorées |
| `lod/biais` | 1 | multiplie les distances de bascule des LOD (en plus de `QualitySettings.lodBias`) |
| `lod/masquer_au_dela_du_dernier` | vrai | masque une instance au-delà de la distance de son dernier LOD |
| `materiaux/compression` | vrai | compresse les textures de couleur et de normales (jamais les cartes de mélange) |
| `eclairage/unites_physiques` | `auto` | `auto` : unités physiques sous HDRP, exposition cuite sinon ; `oui` / `non` forcent le mode |
| `eclairage/appliquer_environnement` | vrai | ciel, ambiance et brouillard appliqués à la scène à l'activation du monde (restaurés à la désactivation) |
| `eclairage/volume_post_traitement` | vrai | Volume global URP / HDRP : tonemapper, bloom ; exposition, ciel et brouillard sous HDRP |
| `brouillard/mode` | `exponentiel` | `exponentiel` (densité du paquet) ou `aucun` |
| `routes/maillages` | `ponts` | tabliers des `ponts`, `toutes` les chaussées, ou `aucune` (elles sont peintes dans le terrain) |
| `routes/chemins` | vrai | un composant `TerraloomRoad` (ligne centrale) par tronçon |
| `eau/maillages` | vrai | mer, lacs et rivières |
| `telechargement/autorise` | vrai | télécharge les LOD et textures référencés par URL absolue |
| `telechargement/cache` | vide | dossier du cache, nommé par SHA-256 ; vide = `<persistentDataPath>/terraloom_cache` |
| `telechargement/delai_s` | 30 | délai maximal d'un téléchargement (s) |
| `metadonnees/manifeste_complet` | faux | copie tout `world.json` dans `TerraloomWorld.manifestJson` |

## Erreurs et avertissements

Un paquet venu d'ailleurs n'est pas digne de confiance : JSON strict (clé en double refusée),
manifeste contrôlé champ par champ (mêmes règles et chemins que l'importeur Godot), chemins relatifs
vérifiés (mêmes règles que l'exporteur), archive zip relue par un lecteur dédié (zip slip, doublons à la
casse près, chiffrement, ZIP64, CRC-32), taille et SHA-256 de chaque tampon, PNG à CRC et Adler-32
contrôlés, GLB borné (aucune lecture hors des tampons). Erreurs bloquantes (`result.ErrorCode`, aucun
objet n'est créé) :

| Code | Cause |
|---|---|
| `package.missing_file` | paquet ou fichier référencé introuvable |
| `package.bad_path` | chemin absolu, `..`, caractère interdit, entrée d'archive dangereuse ou en double |
| `package.bad_manifest` | `world.json` illisible ou non conforme (le chemin du champ est donné) |
| `package.unsupported_version` | `formatVersion` ≠ 1.0 ou contrats d'une autre version majeure |
| `package.bad_buffer` | tampon de taille ou de SHA-256 incorrect, lot hors de son tampon, carte de taille fausse, transformation non finie |
| `png.invalid` | carte de mélange illisible |
| `zip.invalid` | ni dossier, ni `world.json`, ni archive zip lisible |
| `unity.shader_missing` | shader Lit du pipeline introuvable (lecteur : shader non inclus) |
| `unity.build_failed` | exception pendant la construction des objets Unity (tout ce qui a été créé est détruit) |

Avertissements (`result.Warnings`, `TerraloomWorld.warnings`, journal de l'éditeur ; l'import continue) :
`asset.lod_missing` (LOD absent, injoignable ou d'empreinte fausse : il n'est pas utilisé),
`asset.glb_invalid`, `asset.proxy` (boîte englobante affichée), `asset.collision_missing`,
`asset.material_missing`, `asset.unbound_slot`, `material.texture_missing`, `material.texture_invalid`,
`texture.uncompressed`, `terrain.resampled`, `terrain.splat_renormalized`,
`terrain.layer_material_missing`, `instances.tints_grouped`, `lighting.sky_fallback`,
`lighting.ambient_clamped`, `lighting.physical_units_unavailable`, `lighting.volume_unavailable`,
`lighting.volume_partial`, `lighting.tonemapper_substitute`, `water.lake_invalid`, `cache.unwritable`,
`option.unknown`, `option.invalid`.

## Validation manuelle avec le monde de calibration

Le monde de calibration (`packages/exporters/src/calibration-world.ts`) rend visible toute erreur d'axe,
de signe, d'ordre de lignes, d'échelle ou d'unité. Il contient la flèche en L du blender-sdk (bras ROUGE
de 4 m vers le Nord terminé par un cône, bras VERT de 2 m vers l'Est, mât BLEU de 3 m). Coordonnées
ci-dessous dans l'espace de **Unity** (Nord = +Z).

1. Générer le monde (Python ≥ 3.10 requis pour construire la flèche ; Blender n'est pas nécessaire),
   depuis la racine du dépôt :

   ```
   npm --prefix packages exec -- tsx packages/exporters/scripts/calibration-world.ts <dossier> --target unity
   ```

   Il écrit `<dossier>/terraloom-calibration/` et `<dossier>/terraloom-calibration.tlw`.
2. Créer un projet Unity 2022.3+ (essayer le pipeline intégré, l'URP et HDRP), installer le paquet,
   copier `terraloom-calibration.tlw` dans `Assets/` et glisser le préfabriqué dans une scène vide (ou
   passer par Tools > Terraloom avec le dossier). Console : un seul avertissement attendu, dû au
   tonemapper AgX du monde de calibration : `lighting.tonemapper_substitute` sous l'URP (pas d'AgX),
   `lighting.volume_unavailable` sous le pipeline intégré (ni tonemapper ni bloom sans Volume) ; aucun
   sous un HDRP qui a AgX.
3. Vérifier dans la vue de scène, gizmo d'axes en haut à droite (Z bleu = Nord, X rouge = Est) :
   - [ ] **A** (−12, 0, −12) : pointe rouge vers +Z (Nord), bras vert vers +X (Est), mât bleu vertical de
     3 m ;
   - [ ] **A'** (−4, 0, −12) : demi-tour, pointe rouge vers le Sud (−Z) ;
   - [ ] **B** (12, 0, −12) : lacet +90° du paquet, pointe vers l'OUEST (−X), bras vert vers le Nord,
     teinte orange (mât presque noir : bleu × orange) ;
   - [ ] **C** (−12, 0, 12) : flèche deux fois plus grande (bras de 8 m, mât de 6 m) ;
   - [ ] **D** (−24, 0, 4) : seul le mât est allongé (6 m) ;
   - [ ] boîte jaune de 1 × 2 × 0,5 m en (−8, 0, −4), tournée de 30° (asset sans GLB) ;
   - [ ] sol ROUGE au nord-est (x > 0, z > 0), BLEU au nord-ouest, damier gris ailleurs avec un carré
     rouge dans le coin nord-ouest de chaque carreau de 4 m ; colline de 6 m centrée en (16, 16) ;
   - [ ] soleil à l'Est, 30° au-dessus de l'horizon : les ombres des mâts tombent vers l'Ouest (−X) ;
   - [ ] lac à douze côtés au sud-ouest (−20, −24) traversé par un pont d'Ouest en Est, rivière au sud-est ;
   - [ ] marqueur `calibration-spawn` au centre regardant le Nord (+Z), `calibration-spawn-west` l'Ouest ;
   - [ ] LOD : en s'éloignant de A, la flèche passe par ses 4 niveaux puis disparaît (mode `instancie`
     et mode `objets` : même distance de bascule) ;
   - [ ] en jeu (une caméra avec un `CharacterController` au point d'apparition) : on marche sur le
     terrain, on bute sur les flèches A, A', B et la boîte, on traverse C et D (lot sans collision), on
     passe sur le pont.

## Tests automatiques

`npm run verify:claude` lance `packages/exporters/test/unity.test.ts` :

1. contrôles statiques, toujours exécutés : constantes C# = contrats, `package.json`, asmdef (cœur
   `noEngineReferences`, aucun `using UnityEngine` dans le cœur), un fichier par composant sérialisable,
   chaque fichier et dossier du paquet avec son `.meta` (GUID déterministe, importeur adapté), options
   déclarées = lues = champs de l'importeur d'assets, chaque code et chaque option dans ce README ;
2. si un compilateur C# est trouvé (Roslyn `csc.dll` : `TERRALOOM_CSC`, cache NuGet
   `microsoft.net.compilers.toolset`, ou SDK .NET ; référence netstandard 2.1 :
   `TERRALOOM_NETSTANDARD_REF`, cache NuGet `netstandard.library.ref`, ou SDK) et `dotnet` : le cœur et
   le banc d'essai `tests/` sont compilés en C# 9 contre netstandard 2.1 (la surface d'API de Unity),
   avertissements traités en erreurs, puis exécutés : cas unitaires confrontés aux implémentations
   TypeScript (chemins, JSON, PNG de toutes profondeurs et entrelacés, zip, triangulation, teintes,
   rotations, hauteurs), plan d'import du monde de calibration (dossier et `.tlw`) confronté aux attentes
   calculées depuis les contrats (hauteurs, alphamap, matériaux, flèche orientée et à l'échelle pour
   chaque instance, sens des faces, matrices de Unity, éclairage, marqueurs, eau, pont), téléchargement
   HTTP avec cache, paquets corrompus refusés avec le bon code, monde simulé des contrats.

Sous Windows 11, Smart App Control peut refuser de charger la DLL de test fraîchement compilée
(HRESULT 0x800711C7, verdict propre à chaque binaire) : la compilation reste vérifiée, l'exécution est
alors ignorée avec un avertissement (elle n'est jamais forcée).

Ce que ces tests ne voient pas : la couche Unity (`Runtime/*.cs`, `Editor/*.cs`) n'est compilée que par
Unity ; aucun rendu n'est comparé. C'est l'objet de la validation manuelle ci-dessus.

## Limites connues

- Mode `instancie` : pas de sélection dans la vue de scène ni d'occlusion culling (dessin immédiat) ;
  culling par lot (boîte du lot) et LOD par instance. Le mode `objets` donne des objets ordinaires
  (sélection, lightmapping, occlusion) au prix d'un GameObject par instance.
- Teintes regroupées en mode `instancie` (écart signalé par `instances.tints_grouped` au-delà de 0,02, soit 5 / 255).
- Pipeline intégré : atténuation des lumières locales non physique, pas de Volume (tonemapper, bloom),
  intensités approchées si `GraphicsSettings.lightsUseLinearIntensity` est faux, pas de matériau double
  face dans le shader Standard, eau opaque sous HDRP (transparence non réglée par script).
- Lumière ambiante Trilight : la conversion de Unity en harmoniques sphériques n'est pas documentée ;
  l'éclairement ambiant d'une surface horizontale est approché (le ciel affiché n'est pas étalonné).
- Brouillard : décroissance avec l'altitude rendue seulement sous HDRP (hauteur maximale ≈ base + 1 / décroissance).
- Collision « capsule » : le contrat ne donne pas de rayon ; 10 % de la plus petite largeur de la boîte
  (entre 10 cm et la demi-largeur), comme l'importeur Godot.
- `PackageAsset` n'a pas de liste d'emplacements teintables : la teinte s'applique à tout l'asset. Pas de
  forme proxy dans le paquet : un asset sans GLB est rendu par sa boîte englobante.
- GLB : pas d'extension requise (Draco, meshopt), pas d'accesseur creux, pas de tampon externe, pas de
  peau ni de morphose (l'asset retombe sur sa boîte, `asset.glb_invalid`). Les sockets des GLB ne sont pas
  recréés : leurs lumières arrivent déjà dans `lighting.localLights`.
- Téléchargements bloquants par `System.Net.Http` : indisponibles sous WebGL.
