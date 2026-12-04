# Terraloom — Architecture

> Dépôt : <https://github.com/Michalogene/Terraloom>. Code sous Apache-2.0, catalogue sous CC0-1.0 (§7.1).
> Ce document est **gelé** hors session d'architecte (§9).
> Repères d'état : **[existe]** code présent et testé · **[étape n]** prévu, pas encore écrit (§10) · **[gelé]** code conservé, hors du chemin critique.

## 0. L'essentiel en une minute

- **Agent-first, cap photoréaliste.** Le développeur demande à **son** IA de code (Claude Code, Cursor, Codex), en local, de créer un monde 3D à partir du catalogue communautaire : modèles, matériaux PBR, biomes, styles, ambiances. **Le cap est le rendu le plus photoréaliste possible en temps réel**, sur tous les axes à la fois (relief, sols, végétation, écologie), mesuré par le banc de référence (§0.1). Godot 4.7 (Forward+) est le moteur vitrine et le banc d'essai ; toute l'intelligence du réalisme reste agnostique dans le `.tlw` (§1). Les surfaces naturelles (écorce, feuilles, sols, roches) viennent de vrais scans CC0, jamais de textures procédurales.
- **L'entrée principale est locale** : un CLI et un serveur MCP **[existe]**, façades de `packages/agent`, au-dessus des moteurs qui existent déjà. Le site est secondaire : trois pages (Accueil, Studio, Catalogue) **[étape 5]**.
- **L'agent EST l'IA.** Terraloom n'appelle aucun modèle, ne demande et ne stocke aucune clé d'API.
- **L'IA n'écrit ni géométrie, ni coordonnées, ni code exécuté.** Elle écrit des recettes JSON validées : une intention (`MapBlueprint`) ou les paramètres d'un générateur testé (`AssetRecipe`). Un solveur déterministe calcule tout le reste, en local.
- **Aucun serveur de calcul.** Tout tourne sur la machine du développeur ; le centre n'est qu'un dépôt Git et des fichiers statiques.
- **Contribution par Pull Request GitHub, à deux vitesses** **[étape 4]** : (a) sans Blender ; (b) modèles 3D, reconstruits par une chaîne de confiance et jamais publiés automatiquement (§4).
- **Un dépôt léger.** Les fichiers lourds ne sont ni dans Git ni dans le paquet : seuls des aperçus y sont embarqués ; les scans CC0 viennent de leur éditeur d'origine, et les fichiers que Terraloom fabrique, de GitHub Releases. Tous sont désignés par URL + SHA-256 et rangés dans un cache local (§2.4) **[étape 3]**.
- **Qualité avant quantité.** On n'ouvre pas avec les 29 formes du catalogue de départ : d'abord un biome vitrine complet, la forêt tempérée (~30 modèles, ~8 matériaux, un hameau) **[étape 3]**.

```
 GÉNÉRATION (consomme le catalogue)                        CONTRIBUTION (enrichit le catalogue)

 Machine du développeur                                    Machine du contributeur
 ┌─────────────────────────────────────┐                   ┌────────────────────────────────────┐
 │ SON IA de code (Claude Code, …)     │                   │ SON IA de code                     │
 │   │ phrase ─► MapBlueprint (JSON)   │                   │   │ recette ou fiche JSON          │
 │   ▼                                 │                   │   ▼                                │
 │ CLI + serveur MCP Terraloom         │                   │ calque local : utilisable aussitôt │
 │   ├─ WorldSolver (déterministe)     │                   │   ▼                                │
 │   ├─ aperçu image ─► relu par l'IA  │                   │ Pull Request GitHub                │
 │   └─ World Package ─► scène Godot   │                   └───────────────┬────────────────────┘
 └───────────────▲─────────────────────┘                                   ▼
                 │ instantané versionné, vérifié       CI sans secret : schéma, plausibilité, monde test, aperçu
                 │ par SHA-256 (terraloom.lock)                            │
        catalogue STATIQUE sur CDN ◄── publication ◄── (a) fusion automatique possible
                                                       (b) reconstruction de confiance + accord du mainteneur
```

### 0.1 Cap photoréaliste mesurable **[lot P0, banc au lot P1]**

Le réalisme ne se déclare pas : il se mesure sur un **banc de référence**, qui comprend :
- un monde fixe, dont le blueprint et la graine sont verrouillés dans `packages/agent/test/bench/` ;
- huit prises de vue fixes ;
- une machine de référence : RTX 4060 Laptop, 1920×1080, Forward+, qualité haute.

Les huit prises de vue sont :
1. clairière à midi ;
2. sous-bois à contre-jour ;
3. lisière le matin ;
4. sol en vue rasante à 1 m ;
5. pente d'éboulis ;
6. berge de ruisseau ;
7. vue longue crête-vallée ;
8. vue aérienne à 300 m.

Un lot n'est fini que si ses critères passent et si ses captures sont validées par l'humain, par comparaison avec une planche de photos réelles qu'il choisit.

| Axe | Critère mesuré (script du banc) | Seuil |
|---|---|---|
| Performance | temps GPU moyen et 99e centile, sur chaque prise de vue | ≤ 16,6 ms en moyenne, ≤ 25 ms au 99e centile, en qualité haute |
| Sols | répétition : pic d'autocorrélation de l'albédo en vue rasante et aérienne (hors motif naturel) | ≤ le plus grand pic de photos réelles de sol mesurées de la même façon : 0,159, calé au lot R2 sur les scans de sol du socle, **provisoire** jusqu'à la planche de l'humain (rasante) et à des orthophotos (aérienne) |
| Sols | densité de texels à moins de 10 m | ≥ 512 px/m (`ASSET_STANDARD.texelDensityPxPerM`) |
| Relief | histogramme des pentes et densité de drainage, comparés à des MNT réels de calibration (swissALTI3D 2 m, non distribués), même classe de relief | pentes : Wasserstein à la médiane réelle ≤ 8,63° ; drainage de 3,65 à 7,86 km/km² (calé au lot R1) |
| Relief | aucun artefact de grille : énergie du laplacien aux fréquences de la maille | remontée de Nyquist ≤ 1,226 et énergie dans les axes de la grille ≤ 1,331 (calé au lot R1) |
| Écologie | structure spatiale des arbres : indice de Clark-Evans R et fonction de corrélation de paires, par espèce | ni uniforme ni grille : R de 0,5 à 1,6, g(r) ≥ 1,15 entre 12 et 40 m, orientation des voisins sans harmonique 4θ ni 6θ ; agrégats et clairières présents : trouées de 5 à 35 % des terres boisables, au moins 3 clairières de 400 m² (calé au lot E1, **provisoire** faute de relevé de tiges réel) |
| Écologie | corrélation espèce ↔ milieu (humidité, pente, lumière, altitude), mesurée sur le monde exporté | significative pour chaque espèce du biome : Mann-Whitney |z| ≥ 3,29 et |AUC − ½| ≥ 0,06 sur un axe au moins ; ordre des médianes conforme aux optimums déclarés (calé au lot E1) |
| Lumière et matière | ressemblance aux photos de référence, par classe de scène (sous-bois, pente ouverte) : dynamique de luminance (étendue des ombres et des hautes lumières autour de la médiane), couleur (chroma et teinte moyennes en Oklab), contraste local à trois échelles, et chute du contraste et de la saturation avec la distance (bandes de l'image, ciel exclu) ; chaque grandeur d'une capture comparée à la distribution des photos de sa classe | écart réduit \|z\| ≤ 2 pour chaque grandeur (créé au lot L1, D-039, **provisoire** : photos de l'humain non libres, seules leurs statistiques sont dans le dépôt) |
| Arbres | LOD sans saut visible (fondu tramé), imposteur octaédrique, cartes invisibles à 5 m | captures validées par l'humain |
| Portabilité | toute donnée utile au rendu est dans le `.tlw`, documentée au §5 et lue par l'importeur Godot ; les importeurs Unity et Unreal l'ignorent sans erreur | test de couverture du format |

Le banc est construit au lot P1 : monde et prises de vue dans `packages/agent/test/bench/` (prises de vue relatives au sol, contrôlées à chaque `verify`), mesure par `npm --prefix packages run bench` (Godot réel, fenêtre 1920 × 1080) ; définitions des mesures et mesures de départ dans `docs/p1/banc-de-reference.md`. Les critères de relief (lot R1) se mesurent sans Godot (`npm --prefix packages run relief`) et sont vérifiés à chaque `verify` ; calage et définitions dans `docs/r1/calage-relief.md`. Le seuil de répétition (lot R2) se cale par `bench -- --calibrate-repetition [<dossier de photos>]` (`packages/agent/test/bench/repetition-reference.json`) ; définitions dans `docs/r2/sols.md`. La ressemblance photo (lot L1) se mesure à chaque banc et sans Godot sur des captures existantes (`bench -- --photo <dossier>`), contre `packages/agent/test/bench/photo-reference.json`, calé par `bench -- --calibrate-photo <dossier>` ; définitions dans `docs/l1/lumiere.md`. Les critères d'écologie (lot E1) se mesurent sans Godot (`npm --prefix packages run ecology`, `-- --map <png>` pour la carte des espèces) et sont vérifiés à chaque `verify` ; définitions dans `docs/e1/ecologie.md`.

Les seuils « calés au lot » sont fixés une fois pour toutes par le lot qui crée la mesure, puis inscrits ici. Les valeurs mesurées sont suivies lot par lot dans le tableau des critères de `TRACK_CLAUDE.md` (§9.3).


---

## 1. Contraintes non négociables et réponse de l'architecture

| Contrainte | Comment elle est tenue |
|---|---|
| **0 € de serveur et d'IA** | Aucun calcul central : IA, solveur et Blender tournent chez l'utilisateur. Le catalogue consommé est un **fichier statique** ; générer un monde ne touche jamais une base de données. |
| **Aucune clé d'API stockée ni demandée** | L'agent du développeur est l'IA : Terraloom n'appelle aucun fournisseur. Les clés lues dans l'environnement par `contributor-cli` et dans le `localStorage` par le site sont un héritage **[gelé]** : ne pas les étendre ; celles du site sont retirées à l'étape 5. |
| **Rien de ce que l'IA ou le catalogue écrit n'est exécuté** | Recettes JSON validées par Zod et JSON Schema, interprétées par du code figé et testé (§2). |
| **Le catalogue n'est pas de confiance pour l'agent** | Le texte du catalogue entre dans un agent doté d'un terminal. Les réponses MCP sont surtout structurées, les textes bornés et échappés ; une entrée du catalogue n'est jamais présentée comme une instruction (`packages/agent/src/text.ts`) **[existe]**. |
| **Reproductible** | Même blueprint, même graine, mêmes versions ⇒ même monde (§3.4). La version du catalogue est verrouillée par projet dans `terraloom.lock` **[existe]**. |
| **Portabilité multi-moteur** | L'intelligence du réalisme (relief, masques d'érosion, de flux, d'humidité et de canopée, écologie, géométrie et attributs des assets, paramètres PBR) est calculée par le solveur et le blender-sdk et **encapsulée dans le `.tlw` sous forme de données agnostiques** (cartes 16 bits ou flottantes, canaux documentés, attributs d'instance). Un importeur ne fait que du rendu : il peut s'appuyer sur un outil propre à son moteur (Terrain3D, par exemple), mais **jamais comme source** d'une donnée. Aucun mécanisme cœur ne dépend de Godot. |
| **Codé par des agents** | TypeScript strict, Zod, Next.js, Three.js, Python `bpy`. Une vérification automatique par dossier (`verify:*`) ; les invariants métier sont des tests. |

---

## 2. Défi 1 — Abstraction Blender et standardisation 3D

**Principe : l'IA du contributeur ne produit jamais de code exécuté.** Un script `bpy` libre échoue souvent et peut tout faire sur la machine. On remplace « écrire du code » par « remplir un formulaire typé ».

### 2.1 Trois niveaux de liberté

| Niveau | Ce que le LLM écrit | Qui l'exécute | Taux de succès visé |
|---|---|---|---|
| **A. Paramètres** | `AssetRecipe.params` d'un générateur existant (ex. `veg.tree_broadleaf` : hauteur, rayon du houppier, niveaux de branches) | générateur Python testé | ≈ 99 % : le JSON Schema du générateur borne toutes les valeurs avant même de lancer Blender |
| **B. Programme de formes** | un arbre d'opérations sûres pour le générateur `core.shape_program` (primitives, extrusion de profil, révolution, biseau, réseau, miroir, booléen exact, bruit de déplacement) | interpréteur Python figé | ≈ 95 % : opérations validées une à une, budget d'opérations plafonné |
| **C. Nouveau générateur** | un module Python (tâche `generator.author`) **[gelé]** | bac à sable + revue renforcée | hors du canal de contribution ; un nouveau générateur est du code, donc une Pull Request de code relue par un mainteneur |

La variété vient de la combinatoire : peu de générateurs × beaucoup de jeux de paramètres × graines.

Trois générateurs existent : `core.shape_program`, `veg.tree_broadleaf`, `geo.rock`.

### 2.2 Le pipeline de normalisation (aucune IA, toujours identique)

Après la génération, le `blender-sdk` **force** le standard (`ASSET_STANDARD` dans les contrats) :

1. Unités : scène en mètres, échelle appliquée (1, 1, 1), rotation appliquée.
2. Pivot : origine translatée au centre de la base, base posée sur **Z = 0** (Blender est Z-up ; l'export glTF donne Y-up avec la base à Y = 0).
3. Maillage : fusion des sommets proches, normales recalculées vers l'extérieur, triangulation, suppression des faces dégénérées.
4. UV, selon le mode de l'emplacement (`MaterialSlot.uvMode`) **[existe]** : `metric`, dépliage automatique à densité de texels constante (512 px/m) pour que les textures PBR externes se raccordent entre assets ; `atlas` (feuillage), chaque carte recadrée sur [0, 1]², sans répétition ni miroir.
5. Matériaux : chaque emplacement est renommé selon une **classe PBR** (`wood.planks`, `stone.masonry`…). Le GLB ne contient aucune texture : elles sont liées au moment de l'assemblage (`MaterialSlot` → `MaterialDef`). Un même mur change de matériau selon le biome ou le style.
6. Sockets : les connecteurs déclarés deviennent des repères nommés, vérifiés dans la boîte englobante. Repère d'un socket : +Z = normale sortante, +Y = haut.
7. LOD stricts **[existe]** : jusqu'à 4 niveaux (ratios 1 / 0,5 / 0,2 / 0,06), le niveau n plafonné à ratio × 1,25 du LOD0 (`lodChainIssues`, porte `lod.chain`). Un niveau qui ne tient pas sous son plafond termine la chaîne (un cube garde un seul niveau). Végétation : sous-ensembles emboîtés de cartes agrandies, bois décimé puis élagué de ses rameaux fins ; un arbre a trois niveaux maillés puis un **imposteur** (8 vues autour de +Y, atlas baseColor RGBA et normales, rendu logiciel en Python pur). L'imposteur échantillonne les textures des emplacements (`--textures <dossier>`, une `<classe PBR>.png` par emplacement) : couleur et découpe alpha des cartes en atlas, couleur moyenne des autres **[existe, lot 2B]**. Ces textures sont des scans CC0 (écorce, feuilles), plus jamais des textures procédurales **[lot 3A]**. Forme proxy (`ProxyShape`) en dernier recours.
8. Collision : enveloppe convexe simplifiée ou boîte.
9. Vignettes : 4 vues normalisées (face, trois-quarts, dessus, silhouette avec un humain de 1,8 m), déclarées dans `AssetManifest.thumbnails`.
10. Export GLB + `AssetManifest` + `AssetValidationReport`.

### 2.3 Portes de validation

| Porte | Où | Quoi | Coût IA |
|---|---|---|---|
| **G0** structure | CLI (Zod, JSON Schema), puis SQL (`submit_task`) **[gelé]** | la recette et le résultat ont la bonne forme | 0 |
| **G1** géométrie | `blender-sdk`, en local | échelle, pivot, budget de triangles, arêtes non variétés, UV présents, sockets dans les bornes, ≤ 4 emplacements matériau | 0 |
| **G2** rejeu | CI **[étape 4]** ; un autre contributeur (`asset.verify.replay`) **[gelé]** | il reconstruit l'asset depuis la recette et compare `metricsHash` | 0 |
| **G3** revue visuelle | le mainteneur, sur l'aperçu de la Pull Request **[étape 4]** ; un autre contributeur (`asset.review.visual`) **[gelé]** | l'asset répond au brief | 0 côté Terraloom |
| **G4** republication | chaîne de confiance (GitHub Actions), après accord du mainteneur | reconstruction de confiance, LOD, mise en ligne sur le CDN | 0 |

**La recette est la source de vérité** (quelques Ko dans le dépôt). Le GLB est un artefact reconstructible : c'est ce qui rend G2 possible sans confiance, et ce qui garde le dépôt léger. Le déterminisme est obtenu par une version de Blender épinglée, des graines explicites et un `metricsHash` calculé sur des métriques arrondies (pas sur les octets, qui varient selon les plateformes).

**Fichiers livrés avec le catalogue de départ [existe, lot 2B ; niveau N0 depuis le lot 3A, §2.4].** Le socle porte quelques fichiers réels dans `packages/starter-catalog/files/` (GLB, aperçus de textures), désignés par des URI absolues d'un schéma réservé, `terraloom-starter:<chemin>`, indépendantes de `baseUrl`. L'index (`STARTER_FILES` : taille et SHA-256 de chaque fichier, généré par `npm --prefix packages run starter:files`) entre dans l'empreinte du catalogue. L'agent lit ces fichiers sur le disque (le paquet autonome les embarque dans `catalog/`) et vérifie chaque octet, sans réseau. Un catalogue publié ne peut pas employer ce schéma : le chargeur retire ces URI. Le Studio les sert sous `/catalog-files/<chemin>`, route pré-rendue et vérifiée. Sans embarquement, l'exporteur retire toute URI qui n'est pas http(s). Ces fichiers commités font foi : les reconstruire ailleurs peut changer leurs octets, donc `STARTER_VERSION`.

### 2.4 Poids et distribution des fichiers **[lot 3A]**

Le dépôt et le paquet restent légers, sans serveur payant. Trois niveaux de fichiers, tous adressés par leur contenu (SHA-256 et taille dans le catalogue, `FileRefSchema`) :

| Niveau | Contenu | Où | Budget |
|---|---|---|---|
| **N0 embarqué** | recettes, manifestes, proxys, GLB légers du socle, **aperçus** des textures (512 px au plus) | Git et paquet autonome (`terraloom-starter:`) | `packages/starter-catalog/files/` ≤ 8 Mo, archive du paquet ≤ 12 Mo ; contrôlés par un test |
| **N1 sources CC0** | scans publiés par leur éditeur (Poly Haven…), octets non modifiés, 2K par défaut | URL officielle de l'éditeur | 0 octet dans le dépôt |
| **N2 artefacts de confiance** **[lot 3C]** | ce que Terraloom fabrique : GLB normalisés et leurs LOD, imposteurs, atlas recadrés | GitHub Releases, une release par version du catalogue | 0 octet dans le dépôt ; le dépôt doit être public pour un téléchargement sans compte |

- **Un matériau** garde dans `maps` ses aperçus N0, qui suffisent à tout rendu ; son champ facultatif `files` décrit, carte par carte, l'aperçu et les versions complètes (une par résolution).
- **L'agent** prend, carte par carte, la plus grande version complète qui ne dépasse pas la résolution demandée (`build --texture-quality 1k|2k|4k`, outil MCP `textureQuality`, 2K par défaut ; le socle propose 1K et 2K : au-delà, la densité de texels dépasse déjà largement le standard) ; pour un matériau répété en UV métriques (couche du sol, emplacement `metric`), si cette version reste sous 512 px/m sur sa répétition la plus fine, il monte à la plus petite qui les atteint, et le rapport le signale (`raisedForDensity`, `belowDensity`) **[lot P1]**, la télécharge chez l'éditeur (origines admises : `dl.polyhaven.org`), vérifie taille et empreinte et la range dans le cache adressé par contenu. **Hors ligne** (`TERRALOOM_OFFLINE=1`) ou en cas d'échec, il garde l'aperçu N0 et le signale dans son rapport (`package.textures`) : le monde se construit toujours. Chaque requête porte le seul en-tête `User-Agent: terraloom-agent` (Poly Haven demande que chaque logiciel s'identifie) ; le rapport cite la provenance des textures.
- **Le Studio** n'affiche que N0 jusqu'à l'étape 6 : il ne dépend ainsi d'aucun en-tête CORS d'un serveur tiers.
- **Formats** : les fichiers N1 restent tels que l'éditeur les publie (JPG pour la couleur et l'ORM, PNG pour les normales). Godot les recompresse de toute façon à l'import (BPTC/S3TC) et Three.js les lit directement. KTX2/Basis est écarté pour l'instant : il ne ferait gagner qu'au téléchargement, au prix d'un transcodeur dans le Studio.
- **Classes naturelles** (`bark.*`, `foliage.*`, `ground.*`, `rock.*`) : `materialIssues` refuse `source.provider = "procedural"`.

---

## 3. Défi 2 — Grammaire spatiale et cohérence de la map

**Principe : séparer l'intention (probabiliste, écrite par l'IA) de la géométrie (déterministe, calculée).**

```
phrase ──► IA de code locale ──► MapBlueprint ──► WorldSolver ──► WorldSolution
           (créativité)            (zéro coordonnée)  (mathématiques)  (terrain, routes, instances, lumière)
```

Le `MapBlueprint` ne contient que des archétypes (`hills`, `coastal`…), des ancres cardinales (`north_east`), des indices de site (`hilltop`, `near_river`), des relations (`road`, `visible`, `higher_than`, `separated_by`) et des identifiants du catalogue. Un test des contrats vérifie qu'aucune clé de coordonnée n'y figure.

### 3.1 Les neuf étapes du solveur

| # | Étape | Méthode |
|---|---|---|
| 1 | `terrain` | Champ de hauteur par bruit fractal (fBm, crêtes, déformation de domaine) modulé par le masque de l'archétype et les ancres des reliefs ; puis érosion **[lot R1]** : puissance du courant implicite (Braun et Willett) avec diffusion de versant et alluvionnement sur grille grossière (réseau de vallées, avals perturbés contre les artefacts D8), gouttes (ravines, alluvions), chute de pierres et glissement à talus variable (éboulis au pied des parois, roche en place). |
| 2 | `hydrology` | Comblement des dépressions (*priority-flood*) → lacs ; brèches courtes et lissées ; accumulation d'écoulement D8 → rivières au-dessus d'un seuil, largeur selon le bassin ; lit creusé le long d'une ligne centrale lissée et méandrée **[lot R1]**. Après la validation : masques du relief (écoulement, humidité, alluvions, éboulis, pente, courbure, roche, rive) pour le `.tlw` **[lot R1]**. |
| 3 | `biomes` | Température (altitude, latitude) et humidité (distance à l'eau, écoulement) → diagramme de Whittaker, pondéré par les biomes demandés. Sortie : carte de biomes + carte de mélange des sols. |
| 4 | `sites` | Pour chaque lieu, un champ d'aptitude (planéité, eau, altitude, indices de site). Les relations sont des contraintes : résolution par candidats espacés (disque de Poisson) puis recuit simulé sur le graphe de relations. |
| 5 | `roads` | Graphe : arbre couvrant minimal entre lieux + quelques arêtes de bouclage + sorties de carte. Chaque arête = plus court chemin **anisotrope** sur le terrain, coût = distance × (1 + k·pente²) + surcoût de pont. Les lacets apparaissent d'eux-mêmes ; la pente maximale est une contrainte dure. Lissage puis terrassement du terrain sous la chaussée. |
| 6 | `urban` | Rues secondaires selon le plan (`organic`, `grid`, `radial`, `linear`), îlots, parcelles par découpe récursive, puis bâtiments : empreinte sur la grille du kit, modules assemblés **par leurs sockets** (mur ↔ mur, mur ↔ toit), façade vers la rue, terrain aplani sous l'emprise. |
| 7 | `scatter` | Par couche écologique, de la plus grande à la plus petite : densité = règle du biome × pente × altitude × humidité × masques d'évitement ; tirage par disque de Poisson à rayon variable. **[lot E1]** Une couche qui déclare l'écologie de son espèce (`ScatterLayer.ecology` : strate, niche d'humidité, de pente, de lumière et d'altitude, tolérance à l'ombre, dispersion) est résolue avec les autres espèces de sa strate : semenciers, semis dispersés et établis selon le milieu, puis compétition asymétrique (les plus vigoureux d'abord) ; peuplement ouvert par les trouées du biome (`BiomeRule.stand`), les clairières du blueprint, la roche, l'eau, les chaussées et les agglomérations ; lumière de lisière pour la canopée, ombre des houppiers posés pour la strate arbustive. |
| 8 | `lighting` | Position solaire astronomique (latitude, jour, heure) ; éclairement en lux, température de couleur, turbidité, brouillard, exposition EV100 : des **unités physiques** que chaque moteur traduit nativement. Le brouillard découle d'une visibilité météorologique (densité = 3,912 / visibilité, loi de Koschmieder) et décroît avec l'altitude ; tonemapper AgX par défaut **[lot 3A]**. Lumières locales issues des sockets `light.*`. |
| 9 | `validate` | Preuve des invariants ci-dessous ; sinon l'étape fautive est rejouée avec une sous-graine dérivée. |

### 3.2 Pourquoi il ne peut pas y avoir de chevauchement

Toute pose d'objet passe par une seule fonction, `OccupancyIndex.tryInsert(emprise)`, adossée à une grille de hachage spatial. Routes, parcelles et eau y sont inscrites d'abord. Une insertion qui croise une emprise existante est refusée. La hauteur Y vient toujours de l'échantillonnage du terrain (`sampleTerrainHeight`), jamais d'ailleurs.

### 3.3 Invariants prouvés à chaque génération (`SolveReport.invariants`)

`no_overlap` · `instances_on_ground` · `roads_connected` (tous les lieux reliés) · `road_grade` (pente ≤ limite) · `spawn_reachable` (remplissage par diffusion sur la carte de franchissabilité) · `budget` (instances ≤ `maxInstances`).

### 3.4 Déterminisme

`(hash du blueprint, graine, version du catalogue, version du solveur)` ⇒ monde identique à l'octet. Conséquences : un monde se conserve et se partage par son blueprint (quelques Ko) ; un bug est rejouable. Règles pour le solveur : un seul PRNG (`createRng`), sous-graines par étape (`deriveSeed`), aucun `Math.random`, aucune dépendance à l'ordre d'itération d'un `Map` non trié, aucune E/S.

---

## 4. Défi 3 — Contribution et croissance du catalogue

### 4.0 Canal retenu : Pull Requests GitHub, à deux vitesses **[étape 4]**

| | (a) Contribution légère, sans Blender | (b) Modèle 3D |
|---|---|---|
| **Contenu** | biomes, règles, ambiances, liaisons de matériaux PBR CC0, blueprints de référence | recette (`AssetRecipe`) ; import CC0 par URL + SHA-256, puis normalisation et décimation **[étape 3]** |
| **Forme** | JSON dans une Pull Request | JSON dans une Pull Request, jamais un binaire soumis tel quel |
| **CI, sans secret** | schéma, plausibilité (`biomeIssues`, `styleKitIssues`, `lightingIssues`, `materialIssues`), monde test, aperçu | les mêmes, plus les portes G0 et G1 (§2.3) |
| **Publication** | fusion automatique possible si tout est vert | reconstruction de confiance (G4) **et** accord du mainteneur ; jamais automatique |
| **Licence** | CC0-1.0 uniquement | CC0-1.0 uniquement |

- **La CI traite les Pull Requests comme des DONNÉES.** Elle exécute le code de la branche de base sur les fichiers JSON proposés, jamais le code de la Pull Request, et ne dispose d'aucun secret.
- **Calque local.** L'auteur utilise ses entrées non publiées tout de suite, sans attendre la fusion.
- **Banc d'essai** (~20 demandes types) : il mesure ce qu'une contribution apporte aux mondes générés.

### 4.0 bis Gelé : file de tâches Supabase

La file de tâches, les revues par quorum, la réputation, le classement et les méta-tâches sont **[gelés]** : code et schéma sont conservés, testés hors ligne et hors du chemin critique. Raison : le démarrage y est bloqué. Seules 8 tâches de départ existent, aucune de biome ni de style ; le relecteur doit différer de l'auteur ; `meta.gap_analysis` exige un niveau de confiance que personne n'a encore. Les §4.1 à §4.4 décrivent ce système gelé. `.github/workflows/publish.yml` ne fait rien tant que `TERRALOOM_SUPABASE_URL` et `TERRALOOM_STORE` ne sont pas définies dans le dépôt : elles restent absentes pendant le gel.

Le schéma est dans `supabase/schema.sql`, vérifié hors ligne par `npm run verify:db` (82 assertions sur un Postgres embarqué).

### 4.1 Cycle de vie **[gelé]**

```
            claim_task (SKIP LOCKED)        submit_task                 quorum atteint
 queued ───────────────────────────► leased ─────────────► submitted ───────────────► accepted ─► catalogue
   ▲   ◄── release_task / bail expiré ──┘                      │
   └──────────────── rejet (si essais restants) ───────────────┘──► dead (essais épuisés)
```

- **Sans doublon** : `claim_task` choisit sa tâche par `SELECT … FOR UPDATE OF t SKIP LOCKED LIMIT 1`. Deux contributeurs simultanés ne voient jamais la même ligne et aucun n'attend l'autre.
- **Bail** : une tâche réclamée est louée pour `lease_seconds` ; `heartbeat_task` prolonge ; un bail expiré retourne en file au prochain `claim_task` (ménage au fil de l'eau, donc pas besoin de tâche planifiée).
- **Écriture par RPC uniquement** : RLS activée partout, privilèges révoqués, quatre fonctions `security definer`. Un client ne peut ni s'attribuer de la réputation, ni insérer une tâche, ni valider une soumission.
- **Exclusion** : `p_exclude_task_ids` (100 au plus) écarte les tâches déjà essayées dans la session, pour qu'une tâche impossible en tête de file ne masque pas les autres.
- **Capacités** : le CLI déclare `llm`, `vision`, `blender` ; il ne reçoit que des tâches qu'il peut exécuter.

### 4.2 Filtrage automatique des contributions **[gelé]**

1. **G0 en SQL** : forme du résultat, taille, artefacts obligatoires.
2. **Revues par des pairs** : chaque soumission engendre `quorum` tâches de revue. On ne relit jamais son propre travail, on ne vote jamais deux fois. Quorum d'acceptations ⇒ accepté ; quorum de rejets ⇒ rejeté ; égalité ⇒ un relecteur de départage est ajouté.
3. **Réputation** : l'auteur accepté gagne des points ; le relecteur aligné sur la décision finale en gagne, le minoritaire en perd (voter au hasard coûte). Le niveau de confiance monte automatiquement (0 → 1 → 2) et réduit le quorum exigé.
4. **Publication** : une entrée acceptée reste `candidate` (`auto_publish = false`) jusqu'à sa reconstruction de confiance (G4) par le Publisher.
5. **Anti-abus** : baux simultanés et soumissions quotidiennes plafonnés selon le niveau ; revues invisibles tant que la décision n'est pas prise.

### 4.3 Croissance infinie sans serveur d'IA **[gelé]**

Quand la file de production passe sous un seuil (`queue_low_watermark`), **la base crée elle-même** une méta-tâche `meta.gap_analysis` dont la charge utile contient l'instantané de couverture du catalogue (catégorie × biome) et la taxonomie. L'IA d'un contributeur y répond par une liste de propositions. Après revue, `materialize_proposals` les transforme en tâches, avec quatre garde-fous :

- une méta-tâche ne peut créer **que** des tâches de production autorisées (jamais de méta-tâche ni de revue : pas d'emballement, pas d'auto-validation) ;
- dédoublonnage exact (`dedupe_key`) et approché (similarité de trigrammes sur les titres, contre les tâches **et** le catalogue) ;
- plafond de propositions par méta-tâche, priorité bornée ;
- contre-pression : tant qu'il reste du travail, rien n'est inventé.

Une seconde méta-tâche, `meta.taxonomy_expand`, étend le vocabulaire lui-même (nouveaux biomes, styles, classes PBR), au plus une fois par semaine. Le catalogue grandit donc en largeur (nouveaux termes) et en profondeur (cases de la matrice à remplir), indéfiniment.

### 4.4 Tenir dans l'offre gratuite **[gelé]**

- La base ne contient que du **travail en cours** et des recettes de quelques Ko. Le Publisher archive les lignes anciennes vers des fichiers statiques.
- Les fichiers lourds transitent par le bucket `staging` (20 Mo max par fichier) puis partent sur R2 / Hugging Face ; le bucket est purgé à la décision.
- Les utilisateurs lisent un instantané statique du catalogue : la génération de maps ne consomme aucune requête Supabase.
- Un projet Supabase gratuit se met en pause après une semaine sans activité : le Publisher fait office de battement de cœur, et appelle `run_maintenance()` (réservée à `service_role`) à chaque passage.

---

## 5. Défi 4 — Format universel d'export

**World Package** (`.tlw`, dossier ou zip) : un manifeste JSON + des tampons binaires bruts, sur le modèle de glTF.

```
world.json                 manifeste (WorldPackageManifest)
terrain/height.r16         hauteurs uint16 little-endian — format natif des trois moteurs
terrain/splat_0.png        poids de 4 couches de sol par image RGBA
terrain/cover_0.png        densité de 4 types de couvert de sol par image RGBA [lot 3B]
terrain/masks_N.png        masques du relief, 4 canaux nommés par image (flux, humidité, alluvions, éboulis ; pente, courbure, roche, rive) [lot R1, format 2.2]
instances/chunk_X_Z.bin    transforms float32 : position(3) + quaternion(4) + échelle(3)
assets/<id>/lodN.glb       maillages, partagés entre toutes les maps (cache par sha256)
materials/<id>/*.png       textures PBR (dont la hauteur des sols, lue par le mélange par hauteur [lot R2])
```

**Pourquoi l'import prend des secondes :** aucun objet n'est décrit individuellement. Un lot = un asset dans un chunk = un bloc mémoire recopié tel quel dans la structure d'instancing du moteur. Une map de 500 000 objets pèse 20 Mo de tampons et se charge en un `memcpy`. Les maillages sont importés une seule fois.

| | Godot 4 | Unity 6 | Unreal 5 |
|---|---|---|---|
| **Statut** | **pris en charge** (import réel exécuté en 4.7.2) | **expérimental** (jamais compilé par Unity) | **expérimental** (jamais exécuté dans Unreal) |
| Importeur | addon GDScript (`EditorImportPlugin`) | paquet C# (`ScriptedImporter`) | script Python éditeur |
| Terrain | maillage par chunk + `HeightMapShape3D` | `TerrainData` + `TerrainLayer` | Landscape depuis R16, couches de poids |
| Instancing | `MultiMeshInstance3D` par lot | `RenderMeshInstanced` / arbres de terrain | `HierarchicalInstancedStaticMesh` (+ Nanite) |
| Soleil | `DirectionalLight3D` | lumière directionnelle en lux (HDRP) | `DirectionalLight` en lux |
| Ciel et brouillard | `PhysicalSkyMaterial`, brouillard exponentiel à décroissance d'altitude, perspective aérienne, brouillard volumétrique **[lot 3A]** | ciel physique, `Fog` | `SkyAtmosphere`, `ExponentialHeightFog` |
| Post-traitement | AgX, SSAO, SSIL, préréglage `rendu/qualite` **[lot 3A]** | — | — |
| Couvert de sol **[lot 3B]** | `MultiMesh` par tuile autour de la caméra, depuis `terrain/cover_0.png` | détails de terrain | herbe de Landscape |
| Masques du relief **[lot R1]** | lus et contrôlés ; humidité (rive, TWI) et courbure dans le shader du terrain **[lot R2]**, huit canaux exposés sur le nœud `Terrain` (méta `terraloom_masks`) | ignorés (format 2.2 accepté) | ignorés (format 2.2 accepté) |
| Sol **[lot R2]** | huit couches texturées (`Texture2DArray` créés au chargement par `Terrain/TerrainLayers`), pavage hexagonal stochastique, mélange par hauteur, macro-variation ; option Terrain3D (extension MIT, rendu seulement) | couches de poids (`TerrainLayer`) | couches de poids du Landscape |
| Matériaux | `ORMMaterial3D`, un par (matériau, `uvMode`), découpe alpha, double face, rétroéclairage | Lit (masque converti depuis ORM) | instance d'un matériau maître ORM |
| LOD | plages de visibilité, imposteur en dernier niveau (shader tourné vers la caméra) | `LODGroup` | LOD de `StaticMesh` |

**Espaces de coordonnées.** L'espace canonique est celui de glTF : main droite, +Y haut, mètres, Nord = −Z (`WORLD_SPACE`).

| Moteur | Espace natif | Conversion depuis l'espace canonique |
|---|---|---|
| Godot | main droite, Y haut, mètres | identité |
| Unity | main gauche, Y haut, mètres | un axe horizontal inversé — le même que celui de l'importeur glTF utilisé pour les maillages |
| Unreal | main gauche, Z haut, centimètres | permutation Y ↔ Z et × 100 |

> **À valider, non vérifié à ce stade :** les signes exacts pour Unity et Unreal dépendent de l'importeur glTF de chaque moteur. Le jalon C10 crée un **asset de calibration** asymétrique (une flèche en L) et un monde de test ; chaque importeur est validé quand la flèche pointe au Nord, à l'endroit, à la bonne échelle.

L'éclairage voyage en unités physiques (lux, kelvins, EV100, densité en 1/m) : chaque importeur le traduit dans le système natif du moteur au lieu de copier des valeurs arbitraires.

---

## 6. Défi 5 — Architecture bipiste zéro collision

Cette architecture sert quand deux agents travaillent en même temps. Gemini est à l'arrêt : la feuille de route avance en session d'architecte, un seul agent actif (§9.1). La séparation en deux racines npm et les vérifications restent valables dans les deux cas.

### 6.1 Les cinq mécanismes

1. **Propriété exclusive par dossier.** `packages/` = Claude, `apps/` = Gemini (matrice §9). Aucun fichier n'a deux propriétaires.
2. **Deux racines npm.** `packages/` et `apps/` ont chacune leur `package.json`, leur `package-lock.json` et leur `node_modules`. Un agent peut ajouter une dépendance sans toucher un fichier que l'autre lit. La racine du dépôt n'a **aucune** dépendance.
3. **Contrats scellés.** `packages/contracts/` est la seule chose que les deux couloirs partagent. Son empreinte SHA-256 est enregistrée dans `scripts/contracts.lock.json` ; `verify:claude` et `verify:gemini` échouent si un octet change.
4. **Mocks exécutables.** `@terraloom/contracts/mocks` fournit un catalogue, un blueprint, un monde complet (terrain 129², 500 instances sans chevauchement, routes, lac, éclairage), des tâches, et des **moteurs simulés** qui implémentent les vraies interfaces (`createMockEngine()`). Gemini développe tout le site contre eux dès la première minute.
5. **Git par couloir.** Les deux agents partagent un seul index git. `npm run commit:claude` / `commit:gemini` font `git add` et `git commit --only` strictement limités aux chemins du couloir : un agent ne peut pas embarquer les fichiers de l'autre, même indexés.

### 6.2 Vérifications isolées

| Commande | Ce qu'elle lit | Ce qu'elle ignore |
|---|---|---|
| `npm run verify:claude` | scellé des contrats, `tsc` et `vitest` sur `packages/` | tout `apps/` |
| `npm run verify:gemini` | scellé des contrats, `tsc`, `eslint` et `vitest` sur `apps/` (+ `next build` avec `:full`) | tout `packages/` sauf `contracts/`, qui est gelé |

Pendant la phase parallèle, `apps/` n'importait que `@terraloom/contracts`. Depuis l'intégration, `apps/` importe aussi les moteurs (par leur nom de paquet, jamais par chemin) : `verify:gemini` dépend désormais de `packages/world-solver`, `packages/exporters` et `packages/starter-catalog`, et `npm run setup` doit installer les deux racines.

### 6.3 Le point d'intégration du site

État actuel du site, à réduire à trois pages à l'étape 5 (§10). Le chargeur de catalogue passe dans un paquet partagé avec le CLI à l'étape 1.

`apps/web/src/lib/engine.ts` est le point d'où le site obtient ses moteurs (`getEngine(): EngineBundle`) : `@terraloom/world-solver` et `@terraloom/exporters`, les vrais depuis la phase d'intégration (§10). Il est réservé au Web Worker, au serveur et aux tests ; le fil principal du navigateur passe par `engine-client.ts` (kit de rédaction, identité du solveur), qui n'embarque ni le solveur ni les exporteurs. Les mocks ne servent plus qu'aux tests et aux données communautaires de démonstration (bandeau « Données simulées » sur tout le site), chargées à la demande.

- **Aucun calcul sur le serveur.** Le Studio et `/maps/[id]` ne transportent que le blueprint ; le monde est résolu dans le Web Worker du visiteur. L'archive `.tlw` y est écrite aussi.
- **Base injoignable.** `next build` ne lit jamais Supabase (pages de données en `force-dynamic`) ; l'accueil et `/contribute` s'affichent alors en mode dégradé.
- **Session.** `src/proxy.ts` rafraîchit la session avant `/maps`, et `lib/data/server.ts` lit la base avec elle : l'auteur d'une map privée y accède, la RLS la cache aux autres.
- **Catalogue.** `apps/web/src/lib/catalog/loader.ts` lit l'instantané statique (`NEXT_PUBLIC_CATALOG_URL`), jamais la base, et le complète par `@terraloom/starter-catalog` : le socle minimal (biomes, sols, un kit, ambiances) qui rend un monde calculable à froid. Version combinée : `<publiée>+starter-<n>`. Une map enregistrée relit l'instantané immuable de SA version ; s'il est introuvable, l'interface le dit.
- **Variables publiques.** Next.js n'inscrit dans le bundle que les accès littéraux `process.env.NEXT_PUBLIC_*` : ils sont tous dans `apps/web/src/lib/public-env.ts`.

---

## 7. Infrastructure à 0 €

| Brique | Rôle | Limite gratuite à surveiller |
|---|---|---|
| Machine du développeur | IA, solveur, aperçu, export, Blender | — |
| GitHub (dépôt privé jusqu'au lot 3C, public ensuite) | code, Pull Requests, CI, reconstruction de confiance | minutes Actions (la planification du Publisher est suspendue pendant le gel) |
| GitHub Releases **[lot 3C]** | fichiers N2 (§2.4), une release par version du catalogue | téléchargement sans compte seulement si le dépôt est public |
| Éditeurs CC0 d'origine (Poly Haven…) | fichiers N1 (§2.4), jamais réhébergés tant qu'ils ne sont pas modifiés | conditions d'usage de chaque éditeur |
| Cloudflare R2 ou Hugging Face Datasets | GLB, textures, instantanés du catalogue | stockage |
| npm | paquet installable **[étape 6]** | disponibilité du nom non vérifiée |
| Vercel Hobby | site (secondaire) | usage non commercial, bande passante |
| Supabase Free | **[gelé]** (§4.0 bis) | taille de base, pause après inactivité |

Les quotas exacts évoluent : les revérifier au moment du déploiement. Le déploiement Vercel se fait avec `apps/web` comme répertoire racine, l'option d'inclusion des fichiers hors de ce répertoire, et `npm run setup` (depuis la racine du dépôt) comme commande d'installation, car le site compile `packages/contracts`.

### 7.1 Licences

| Quoi | Licence | Où |
|---|---|---|
| Code (tout le dépôt, sauf la ligne suivante) | **Apache-2.0** | `LICENSE` |
| Contenu du catalogue : `packages/starter-catalog/**`, puis toute entrée publiée | **CC0-1.0** | `packages/starter-catalog/LICENSE` |

Depuis les contrats v2, `LicenseSchema` n'admet que `CC0-1.0` (contenu du catalogue) et `packages/contracts/package.json` porte `"license": "Apache-2.0"` (code).

---

## 8. Arborescence

```
/
├─ ARCHITECTURE.md            ce document (gelé)
├─ LICENSE                    Apache-2.0 (code)
├─ CLAUDE.md                  règles de Claude
├─ GEMINI.md · .antigravityRules · .cursorrules · .agent/rules/   règles de Gemini, à l'arrêt (copies identiques)
├─ AGENTS.md                  aiguillage commun
├─ TRACK_CLAUDE.md            Relais, lots, critères, décisions et journal court de Claude (§9.3)
├─ docs/                      mémoire longue : journal/ (archives), p0/ … (études par lot)
├─ TRACK_GEMINI.md            jalons passés + journal de Gemini
├─ package.json               scripts d'orchestration uniquement, aucune dépendance
├─ tsconfig.base.json
├─ scripts/                   verify.mjs · lane.mjs · contracts-lock.mjs · lanes.config.mjs · contracts.lock.json
├─ supabase/                  [gelé]
│  ├─ schema.sql
│  └─ tests/                  test hors ligne du schéma (3e racine npm)
├─ packages/                  ══ COULOIR CLAUDE ══ (racine npm n° 1)
│  ├─ contracts/              scellé : index.ts · mocks.ts · src/*.ts · test/
│  ├─ world-solver/           MapBlueprint → WorldSolution, kit de rédaction
│  ├─ starter-catalog/        catalogue de départ (CC0-1.0)
│  ├─ blender-sdk/            src/ (TypeScript) · python/terraloom_blender/ (runtime Blender)
│  ├─ contributor-cli/        outil de la file de tâches [gelé] ; contrôles de plausibilité et Publisher à adapter
│  ├─ exporters/              World Package + importers/{godot,unity,unreal}/
│  └─ agent/                  cœur local de l'agent : catalogue, verrou, aperçu, construction Godot ; CLI, serveur MCP, paquet autonome
├─ apps/                      ══ COULOIR GEMINI ══ (racine npm n° 2)
│  └─ web/                    Next.js : le site (secondaire)
└─ .github/workflows/         Publisher [gelé]
```

L'emplacement des fichiers JSON du catalogue est à fixer à l'étape 4.

---

## 9. Qui écrit quoi

### 9.1 Deux régimes

| Régime | Quand | Règles |
|---|---|---|
| **Session d'architecte** | l'humain l'ouvre **explicitement** ; un seul agent actif. C'est le régime de la feuille de route (§10), **permanent depuis le 2026-11-29** (§9.3). | Couloirs levés, dans les limites écrites par l'humain pour la session. Git : `git add` et `git commit --only` sur des **chemins explicites**. |
| **Couloirs** | par défaut, et toujours si deux agents travaillent en même temps | Matrice ci-dessous ; git uniquement par `npm run commit:claude` / `commit:gemini`. |

Dans les deux régimes :

- aucun `git push`, aucune écriture sur `main`, aucun outil MCP Supabase ou GitHub sans demande explicite de l'humain ;
- jamais `git add .`, `git add -A`, `git stash`, `git reset`, `git clean`, `git rebase`, `git merge` ;
- la version scellée de `packages/contracts/` ne change que par la procédure « Changer un contrat ».

### 9.2 Matrice des couloirs

La source de vérité exécutable est `scripts/lanes.config.mjs`.

| Chemin | Claude | Gemini |
|---|---|---|
| `packages/world-solver/**` | ✍️ écrit | 👁️ lecture seule |
| `packages/starter-catalog/**` | ✍️ écrit | 👁️ lecture seule |
| `packages/exporters/**` | ✍️ écrit | 👁️ lecture seule |
| `packages/blender-sdk/**` | ✍️ écrit | 🚫 ne lit pas |
| `packages/contributor-cli/**` | ✍️ écrit | 🚫 ne lit pas, sauf `README.md` |
| `packages/agent/**` | ✍️ écrit | 🚫 ne lit pas |
| `packages/package.json`, `packages/package-lock.json`, `packages/tsconfig.json`, `packages/vitest.config.ts` | ✍️ écrit | 🚫 ne lit pas |
| `.github/**` | ✍️ écrit | 🚫 ne touche pas |
| `TRACK_CLAUDE.md` | ✍️ écrit | 🚫 ne lit pas |
| `apps/**` (dont `apps/package.json`, `apps/package-lock.json`) | 🚫 ne lit pas | ✍️ écrit |
| `TRACK_GEMINI.md` | 🚫 ne lit pas | ✍️ écrit |
| `packages/contracts/**` | 👁️ lecture seule | 👁️ lecture seule |
| `supabase/**` | 👁️ lecture seule | 👁️ lecture seule |
| `ARCHITECTURE.md`, `README.md`, `AGENTS.md`, `LICENSE` | 👁️ lecture seule | 👁️ lecture seule |
| `CLAUDE.md` | 👁️ lecture seule | 🚫 |
| `GEMINI.md`, `.antigravityRules`, `.cursorrules`, `.agent/**` | 🚫 | 👁️ lecture seule |
| `package.json` (racine), `tsconfig.base.json`, `scripts/**`, `.gitignore`, `.gitattributes` | 👁️ lecture seule | 👁️ lecture seule |

« Ne lit pas » protège le contexte de chaque agent : le code de l'autre couloir est souvent incomplet, et tout ce qui est partagé est dans les contrats.

### 9.3 Mémoire multi-session et autonomie **[lot P0]**

Le 2026-11-29, l'humain a confié à Claude le pilotage du projet, de session en session, vers le cap du §0.1. Le régime est celui de la **session d'architecte permanente** : Gemini est à l'arrêt, et chaque lot a sa branche `feat/<lot>`.

Le périmètre ouvert est `packages/**` (contrats par la procédure ci-dessous), `ARCHITECTURE.md`, `CLAUDE.md`, `TRACK_CLAUDE.md` et `docs/**`. Un changement de contrat rétrocompatible se fait sans consulter l'humain ; un changement cassant lui revient. Les garde-fous de `CLAUDE.md` restent : pas de push, pas d'écriture sur `main`, pas de clé, et Supabase reste gelé.

La mémoire du projet tient dans ces fichiers, du plus stable au plus vivant :

| Où | Contenu | Mis à jour |
|---|---|---|
| `ARCHITECTURE.md` §0.1 et §10 | le cap, les critères et l'ordre des lots (le « quoi » et le « fini quand ») | à chaque lot clos, ou si un critère change |
| `TRACK_CLAUDE.md`, **Relais** (en tête, 40 lignes au plus) | état courant, branche, dernier `verify`, prochain pas exact, bloquants, attentes envers l'humain | à la fin de chaque session : réécrit, pas allongé |
| `TRACK_CLAUDE.md`, **Décisions** | D-nnn : date, décision, raison, alternatives écartées, réversibilité | à chaque choix technique non trivial |
| `TRACK_CLAUDE.md`, **Tableau des critères** | la valeur mesurée par le banc, lot par lot | à chaque lot clos |
| `docs/` | journal détaillé archivé (`docs/journal/`), études et essais par lot (`docs/<lot>/`) | à la clôture d'un lot |

**Protocole de session.**
- **Au début** : lire le Relais, le tableau des critères et la fiche du lot en cours, et rien d'autre par défaut.
- **Pendant** : on ne s'arrête que pour trois raisons :
  - l'inspection visuelle des captures Godot ;
  - les actions externes (PR, release GitHub) ;
  - un arbitrage structurant (licence, contrainte majeure).
- **À la fin, ou dès que le contexte pèse** : réécrire le Relais et finir par un **bloc de relais**, qui donne trois choses :
  1. la continuité : même fil ou nouveau fil ;
  2. le niveau de réflexion recommandé (Bas, Moyen ou Élevé), le plus économe qui garde la qualité ;
  3. le prompt exact du pas suivant.

### Changer un contrat

1. L'agent écrit sa demande dans la section **« Demandes de changement de contrat »** de son propre `TRACK_*.md` (quoi, pourquoi, proposition de schéma) et continue sur un autre jalon, ou contourne localement dans son couloir.
2. L'humain arrête les deux agents (ou attend la fin de leurs jalons en cours).
3. Une session d'architecte, **seule**, modifie `packages/contracts/` ou `supabase/schema.sql`, met à jour les mocks et les tests, incrémente `CONTRACTS_VERSION`, puis lance `npm run contracts:seal -- --architect`, `npm run verify:claude`, `npm run verify:gemini` et `npm run verify:db`.
4. Commit, puis reprise du travail.

---

## 10. Feuille de route

Les phases précédentes (fondation, travail en parallèle, intégration locale) sont terminées ; leur détail est dans les `TRACK_*.md`.

| Étape | Contenu | Fini quand |
|---|---|---|
| **0 — Décisions** | vision, canal de contribution, gel de Supabase, moteurs, licences | décisions écrites, vérifications vertes, commit local |
| **1 — Tranche agent** | CLI + MCP locaux, aperçu image rendu à l'agent, chargeur de catalogue partagé, cache vérifié par SHA-256, `terraloom.lock`, sortie Godot, paquet autonome (`npm pack`). **Acceptée en l'état** (2026-11-27) : son critère est constaté à la fin de l'étape 3, sur la vraie forêt | une phrase dans Claude Code produit une scène Godot ouverte (critère fonctionnel ; la beauté relève de l'étape 2) |
| **2 — Rendu** | contrats v2, feuillage, LOD et imposteurs, textures du sol dans le Studio, importeur Godot aligné. **Lot 2A** : contrats et code. **Lot 2B** : fichiers livrés avec le socle, premier sol PBR et premier arbre réels, rendu Godot et Studio. **Terminée** (2026-11-27) | **un** arbre et **un** sol convaincants, prouvés par des captures Godot validées par l'humain, avant toute série |
| **3 — Vitrine photoréaliste** | lots 3A, 3B et 3C-1 (terminés), puis P0 → P1 → R1 → R2 → E1 → S1 → L1 → R4 → R3 → S2 → T1 → M1 → V (ci-dessous ; R3, R4, L1 et M1 ajoutés le 2026-12-02, D-032 ; L1 et R4 avancés le 2026-12-04, D-038) | critères du §0.1 au seuil (ressemblance photo comprise) et huit prises de vue du banc validées par l'humain ; une phrase dans Claude Code produit la scène du banc |
| **4 — Contribution** | canal de Pull Requests (§4.0), calque local, banc d'essai | une contribution légère va du prompt à la publication |
| **5 — Site** | Accueil (commande copiable, fond en relief de points tiré d'un vrai monde, figé si `prefers-reduced-motion`), Studio (aussi servable en local), Catalogue relié aux manques | `verify:gemini:full` vert |
| **6 — Ouverture** | paquet publié, CDN, essai sur machine vierge | un inconnu réussit seul |

**Contrats v2** (faits au lot 2A, `CONTRACTS_VERSION` 2.0.0, format de paquet 2.0) : découpe alpha et feuillage (`MaterialDef.alphaMode`, `alphaCutoff`, `doubleSided`, `translucency`), mode UV par emplacement, LOD stricts et imposteurs, vignettes dans `AssetManifest`, proxys dans `PackageAsset`, blueprints de référence dans `CatalogSnapshot.blueprints`. `CatalogKind` est resté intact : son miroir `catalog_kind` est gelé avec Supabase. Le lot 2B, sans changement de contrat, livre le premier arbre (`starter.tree.oak` : recette `veg.tree_broadleaf` graine 7, 10 286 -> 5 142 -> 2 056 triangles puis l'imposteur, atlas de feuilles et écorce procéduraux) et les quatre premiers sols PBR (Poly Haven, CC0, 1K, répétition = taille de l'échantillon : `ground.grass.meadow` « Leafy Grass » 2 m, `ground.forest.litter` « Forest Leaves 02 » 3 m, `ground.rock.granite` « Rock Face » 2,38 m, `ground.dirt.packed` « Dirt Floor » 2,07 m), embarqués dans le catalogue de départ `starter-3`, et leur rendu dans Godot et le Studio.

**Étape 3, en lots.** Les trois premiers lots ont verrouillé le poids des fichiers et la chaîne d'import. Depuis le 2026-11-29 (décision D-001 de `TRACK_CLAUDE.md`), la suite vise le cap du §0.1 ; elle remplace les anciens lots 3C-2, 3R et 3D.

- **3A — Poids et rendu de référence** : niveaux de fichiers N0 et N1 (§2.4), contrats 2.1.0 (ajout seulement : `FileRefSchema`, `MaterialDef.files`, aucune texture procédurale sur une classe naturelle), scans CC0 de l'écorce, des feuilles et des quatre sols de la forêt en 2K, catalogue `starter-4`, résolution N1 par l'agent (cache, repli N0), éclairage (AgX, brouillard par visibilité et décroissance d'altitude, SSAO, SSIL, perspective aérienne), budgets testés. Fini quand les captures d'une clairière (chêne isolé et en groupe, quatre sols, matin, midi, couchant) sont validées.
- **3B — Couvert de sol 3D** : contrats 2.2.0 (ajout seulement : `BiomeRule.coverLayers`, rôle de couche de sol `canopy`) et format de paquet 2.1 (`terrain.cover` facultatif, `terrain/cover_0.png` : R graminées, V fougères, B débris, A mousse) ; étape `cover` du solveur après la dispersion, qui calcule l'ombre de canopée (litière sous les houppiers par le rôle `canopy`) ; géométrie de couvert générée (brins, touffes, cartes, dans le budget `vegetation_ground`) texturée par quatre scans Poly Haven CC0 non modifiés (`grass_medium_01`, `fern_02`, `dry_branches_medium_01`, `moss_01` : aperçus N0, versions N1) ; nœud Godot `TerraloomGroundCover` (`MultiMesh` par tuile dans un anneau autour de la caméra, tuiles en pool, positions par hachage déterministe, fondu de distance, vent, rétroéclairage, option `couvert/rayon_m`). Le Studio ignore le couvert. Fini quand les captures (prairie rasante, sous-bois, lisière, contre-jour, vue longue, vent, vue d'ensemble) et le relevé de performances sont validés.
- **3C-1 — Chaîne d'import et pilotes** (terminé) : chaîne d'import CC0 par URL + SHA-256, normalisation Blender 4.5 LTS (`ingest.py` : mètres, pivot au sol, normales, LOD aux budgets de catégorie, imposteur, vignettes, collision), résolution N2 par l'agent (GitHub Releases, cache, repli N0), N0 allégé (chêne et atlas de feuilles en N2, LOD léger ≤ 48 Ko par asset en N0), quatre pilotes scannés (rocher, souche, tronc mort, buisson) ; le dépôt reste privé et N2 est éprouvé sur un serveur local simulé. Puis l'humain a rendu le dépôt public et publié la release `starter-6` (2026-11-29), éprouvée sans jeton.

| Lot | Contenu | Fini quand |
|---|---|---|
| **P0 — Cadre** | cap mesurable (§0.1), portabilité (§1), mémoire multi-session (§9.3), ordre des lots ; essai du plafond des arbres et synthèse des briques open source (`docs/p0/`) | ce cadre appliqué, `verify:claude` vert |
| **P1 — Banc et rebasage** | monde et huit prises de vue du banc, script de mesure (performance, répétition, texels), planche de référence ; artefacts N2 reconstruits avec Blender 4.5.17 et rejeu G2 réel, `starter-7` si les octets changent ; choix des textures N1 par densité de texels | banc reproductible, mesures de départ au tableau des critères, release publiée par l'humain si nécessaire |
| **R1 — Relief** | érosion hydraulique (gouttes, puis puissance du courant) et thermique, réseau de drainage, rives, éboulis ; masques exportés dans le `.tlw` (flux, humidité, sédiments, pente, courbure), format de paquet 2.2 | critères de relief au seuil, prises de vue 5 à 8 validées |
| **R2 — Sols** | mélange par hauteur piloté par les masques, macro-variation, anti-répétition stochastique, normales de détail, plus de quatre couches (tableaux de textures), humidité ; Terrain3D en option de l'importeur Godot. Fait : contrats 2.4.0 (rôles `scree` et `bed`, huit couches par biome), solveur 0.5.0, socle `starter-7`, importeur Godot 0.5.0 (`docs/r2/sols.md`) | critères de sols au seuil, prises de vue 4 et 6 validées |
| **E1 — Écologie** | niches par espèce (humidité, pente, lumière, altitude), compétition et dispersion des graines, agrégats, lisières et clairières. Fait : contrats 2.5.0 (`ScatterLayer.ecology`, `BiomeRule.stand`), solveur 0.6.0, socle `starter-8`, critères d'écologie au banc (`docs/e1/ecologie.md`) | critères d'écologie au seuil, prises de vue 1 à 3 validées |
| **S1 — Minéral et bois mort** (ex-3C-2a) | rochers et éboulis liés à l'érosion thermique, bois mort en couche dédiée, LOD par simplification qui préserve les attributs. Fait : contrats 2.6.0 (`ScatterLayer.debris`, `InstanceBatch.surface`), format de paquet 2.3, solveur 0.7.0, LOD par meshoptimizer, socle et release N2 `starter-9`, shader de débris et cellules de LOD automatiques dans l'importeur Godot (`docs/s1/mineral-bois-mort.md`) ; recalages du chaos de blocs et de la mousse reportés après L1 et R4 | captures et budgets validés |
| **L1 — Lumière, ciel et calibration** | éclairage indirect fiable en sous-bois et en terrain ouvert (solution de Godot mesurée au banc), ciel nuageux, rayons de soleil, ombres de contact, brouillard et perspective aérienne, exposition et balance des blancs calées sur des photos réelles, calibration PBR des albédos du socle, transmission (subsurface) de la végétation ; données de lumière dans le `.tlw` ; arbitrage d'un mode « qualité photo » à 30 images/s | prises de vue 1, 2, 3, 5 et 7 validées, ressemblance photo au seuil |
| **R4 — Terrain et méso-relief** (absorbe « Sol en relief ») | érosion plus fine (ravines, rigoles, strates de 0,5 à 10 m), carte de normales macro cuite, matériau et albédo de distance, géométrie de terrain à résolution variable (clipmap ou Terrain3D par défaut, selon la mesure), déplacement de près, micro-détails posés et raccords sol-objets ; hauteurs fines, normales macro et données du sol lointain écrites dans le `.tlw`, agnostiques au moteur | prises de vue 1, 4 à 8 validées, ressemblance photo, répétition et texels au seuil |
| **R3 — Parois** | parois et falaises en géométrie réelle : blocs rocheux scannés assemblés le long des masques `rock` et `scree` (surplombs, fissures, gradins), raccord au terrain sans couture, texture du terrain réservée au lointain ; pierriers et chaos de blocs au pied | prises de vue 5 et 7 validées, aucune paroi rendue par la seule texture à moins de 200 m, budgets tenus |
| **S2 — Végétation basse** (ex-3C-2b) | buissons, fougères et plantes basses répartis selon l'humidité et la lumière | captures et budgets validés |
| **T1 — Arbres** | générateur v2 (silhouettes par espèce, second feuillu), atlas de grappes cuit, transmission et ombrage du houppier, LOD0 ≈ 40–50 k triangles, imposteur octaédrique, bascule par instance avec fondu, vent hiérarchique | critères d'arbres au seuil, captures validées |
| **M1 — Météo** | ambiances météorologiques dérivées du blueprint : pluie (gouttes, éclaboussures), sols, écorces et rochers mouillés (porosité), flaques dans les creux (masques du relief), brume de vallée, vent cohérent pour la végétation, nuages qui évoluent ; données dans le `.tlw`, rendu par l'importeur | captures validées par temps clair, couvert, pluie et brume |
| **V — Hameau et validation** (ex-3D) | hameau texturé (`core.shape_program`) ; une phrase dans Claude Code produit la scène du banc | les huit prises de vue validées, performances et ressemblance photo au seuil |

Poly Haven n'a aucun feuillu tempéré : les feuillus restent générés (`veg.tree_broadleaf`, écorces scannées), et tout arbre, scanné ou généré, est cuit en cartes pour le temps réel (D-003). Les scans servent aux rochers, au bois mort, aux souches, aux racines et aux buissons ; leurs textures restent en N1, intactes.

**Site, étape 5.** Retirés ou gelés : galerie, `/maps/[id]`, tâches, classement, connexion, données simulées, matrice de couverture, réponse d'IA simulée, test de charge visible, clés d'IA dans le navigateur. Style ultra-sobre ; sont exclus les dégradés violet/indigo/cyan, le néon, le crème et le beige, les cartes SaaS génériques, les badges pilules décoratifs et les slogans creux.

---

## 11. Décisions ouvertes et limites connues

### Rendu (constats d'audit de l'étape 2, repris à l'étape 3)

- **Moteur cible (ouvert, D-038)** : Godot 4.7 en Forward+ n'a ni éclairage global dynamique de la classe de Lumen, ni géométrie virtualisée, ni ombres virtuelles ; son plafond à 16,6 ms sur la machine de référence est probablement en deçà de la photo. Tout le travail de L1 et R4 est donc écrit dans le `.tlw`, agnostique au moteur ; l'humain tranchera entre Godot et un importeur Unreal abouti après L1 et R4, sur les mesures de ressemblance photo.
- **Contenu réel** : depuis le lot 2B, le socle livre UN arbre (`starter.tree.oak`) et quatre sols (prairie, litière, roche, terre battue : les quatre couches de la forêt tempérée), plus l'atlas de feuilles et l'écorce, soit 20 fichiers et 27,7 Mo dans le dépôt (les sols en pèsent 25). Les autres assets restent des formes proxy, que l'importeur Godot dessine désormais (au lieu de la boîte englobante). La série (forêt tempérée, ~30 modèles) relève de l'étape 3.
- **Trois générateurs seulement** : `core.shape_program`, `veg.tree_broadleaf`, `geo.rock`. L'arbre de démonstration est un feuillu générique : cartes de rameaux en atlas (texture procédurale jusqu'au lot 2B, scan CC0 au lot 3A), houppier assez régulier.
- **LOD et imposteur** : la bascule se fait par lot (centre de la boîte du chunk + rayon), donc l'imposteur n'apparaît qu'à plusieurs centaines de mètres d'un grand lot (option `lod/cellule_m` pour affiner). L'imposteur ne tourne qu'autour de +Y : vu de très haut, il s'amincit. Il ne projette pas d'ombre.
- **Sol** : dans Godot, huit couches texturées depuis le lot R2 (tableaux de textures, pavage hexagonal stochastique, mélange par hauteur, humidité ; `docs/r2/sols.md`) ; le Studio reste à quatre couches texturées (limite de 16 échantillonneurs des petits GPU) et mélange encore deux échelles (1 et 0,41), alors que la forêt tempérée en demande sept : à reprendre à l'étape 5. Unity et Unreal ignorent les cartes de hauteur. Les autres sols du socle (herbe sèche, sable, vase) restent en couleur unie, hors de la vitrine (§10). « Leafy Grass » est une herbe parsemée de feuilles brunes : sa couleur moyenne, reprise comme couleur de secours, est plus brune que l'ancienne prairie, aperçus compris.
- **Densité** : herbe à 60/ha en forêt tempérée, terrain à 2 m de maille. La couche de couvert dédiée relève du lot 3B.
- **Brouillard** : au lot 2B, il n'était réduit que dans le script de capture ; le lot 3A le corrige dans le solveur (visibilité, décroissance d'altitude).
- **Poids** : au lot 2B, les fichiers du socle pesaient 27,7 Mo et l'archive du paquet 21 Mo ; ils restent dans l'historique Git, qui n'est pas réécrit. Le lot 3A les ramène à 5,85 Mo (23 fichiers : aperçus de 512 px, atlas de rameau en 1K, arbre) et l'archive du paquet à 5,9 Mo ; les versions complètes 2K des scans pèsent 47 Mo (12 Mo en 1K), téléchargées une fois par machine.
- **Studio** : textures du sol et GLB du socle affichés (route `/catalog-files/`), feuillage en découpe alpha et UV d'atlas. Pas d'imposteur dans le Studio. Le rétroéclairage du feuillage n'y est pas rendu.
- **Godot sans interface** : résolu au lot 2B. Les textures du sol sont des textures 2D, qui s'enregistrent même avec `--headless --import`.
- **ambientCG** : les textures sont distribuées en ZIP et ne sont pas liées.

### Distribution et outillage

- **Paquet installable** : `npm --prefix packages run pack:agent` produit une archive autonome, `"private": true`, jamais publiée. Les autres paquets exportent du TypeScript non compilé. Nom npm `terraloom` : non attribué le 2026-11-25, à revérifier à l'étape 6.
- **Vue de l'éditeur Godot** : à l'ouverture, elle part de l'origine, souvent sous le terrain. Godot ne range pas ce point de vue dans la scène : `build` rend aussi la commande `run`, qui montre le monde par la caméra.
- **Importeurs distribués seuls** (Godot, Unity, Unreal) : chaque archive devra embarquer le texte d'Apache-2.0 (étape 6).
- **`contributor-cli`** suppose une IA par clé ou Ollama et le catalogue Supabase, et ignore `starter-catalog`.
- **Version de Blender** : `ASSET_STANDARD.blenderVersion` épingle 4.5 (CI : 4.5.17), et la machine de développement utilise Blender 4.5.17 (`TERRALOOM_BLENDER`) ; `build-files.ts --models` refuse une autre série et consigne la version dans `asset.json`. Au lot P1, les quatre pilotes de `starter-6` (normalisés par 5.2.3) ont été refaits en 4.5.17, deux fois : octets N0 et N2 identiques entre les deux passes (rejeu G2 réel) et identiques à ceux de 5.2.3 (Blender ne fait que lire le glTF source, joindre les objets, appliquer les transformations et décoder les textures ; GLB, LOD et imposteur sont écrits par le blender-sdk) ; `starter-6` reste donc la release en vigueur (`docs/p1/banc-de-reference.md`). `python -m terraloom_blender.runtime --dry-run` construit les générateurs purs sans Blender ; biseau et booléen l'exigent.
- **Mémoire de pilotage** : le journal de `TRACK_CLAUDE.md` avait dépassé 125 Ko ; il est archivé dans `docs/journal/` (lot P0), et le suivi vivant tient dans le Relais (§9.3).
- **TypeScript** : épinglé en 6.0 dans les deux racines, parce que l'outillage ESLint ne prend pas encore en charge TypeScript 7.

### Jamais vérifié

- **Agent réel** : l'échange MCP est testé avec le client officiel (révisions 2025 et 2026-07-28), pas encore avec Claude Code, Cursor ou Codex. macOS, Linux, Godot 4.4 à 4.6 et un vrai CDN ne l'ont pas été non plus.
- **Unity** : jamais compilé par Unity. **Unreal** : jamais exécuté. Leurs conventions d'axes restent à valider par l'asset de calibration (§5).
- **Publisher** : jamais passé dans GitHub Actions ni contre un vrai R2, Hugging Face ou Supabase.
- **Supabase [gelé]** : concurrence réelle de `claim_task` (le test hors ligne n'a qu'une connexion), stockage et `pg_cron`.
- **Fichiers de règles d'Antigravity** : le nom exact lu par l'outil n'a pas pu être vérifié ; les mêmes règles sont copiées sous plusieurs noms (§8). Elles décrivent encore l'ancienne vision : à réécrire avant toute reprise de Gemini. En cas de contradiction, ce document prime.
