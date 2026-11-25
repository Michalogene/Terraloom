# Terraloom — Architecture

> **Terraloom** est un nom de code provisoire (scope npm `@terraloom/*`). Le renommer = un rechercher-remplacer.
> Ce document est **gelé** pendant les sessions parallèles : ni Claude ni Gemini ne le modifient.

## 0. L'essentiel en une minute

- **Deux boucles indépendantes.** La *boucle de contribution* enrichit en continu un catalogue (assets 3D modulaires, matériaux PBR, règles de biomes, kits architecturaux, éclairages). La *boucle de génération* assemble une map unique à partir de ce catalogue.
- **L'IA n'écrit jamais de géométrie ni de coordonnées.** Côté assets, elle remplit les paramètres d'un générateur Blender testé. Côté map, elle écrit une *intention* (`MapBlueprint`) ; un solveur déterministe calcule tout le reste.
- **Aucun serveur de calcul.** L'IA et Blender tournent chez les contributeurs ; le solveur tourne dans le navigateur de l'utilisateur. Le centre ne fait que stocker et arbitrer (Supabase gratuit, fichiers statiques sur CDN gratuit, GitHub Actions gratuit).
- **Deux agents, zéro collision.** `packages/` appartient à Claude, `apps/` à Gemini. Chacun a sa propre installation npm, son propre lockfile, sa propre commande de vérification, son propre fichier de suivi. Le seul pont est `packages/contracts/`, gelé et scellé par empreinte.

```
 BOUCLE DE CONTRIBUTION (enrichit le catalogue)              BOUCLE DE GÉNÉRATION (consomme le catalogue)

 PC du contributeur                                           Navigateur de l'utilisateur
 ┌──────────────────────────────┐                             ┌───────────────────────────────────┐
 │ contributor-cli              │                             │ Studio (Next.js)                  │
 │  1 claim_task ───────────────┼──► Supabase (file, RLS)     │  1 prompt ──► SON IA (SA clé)     │
 │  2 SON IA + SA clé ─► recette│                             │  2 MapBlueprint (intention)       │
 │  3 blender-sdk (headless)    │                             │  3 WorldSolver (Web Worker)       │
 │     ─► GLB, LOD, vignettes   │                             │  4 WorldSolution ─► viewer Three  │
 │  4 validation locale (G1)    │                             │  5 export World Package (.tlw)    │
 │  5 submit_task ──────────────┼──► revues par des pairs     └───────────────┬───────────────────┘
 └──────────────────────────────┘        │                                    │ lit
                                         ▼                                    ▼
                        Publisher (GitHub Actions) ──► catalogue STATIQUE sur CDN (R2 / Hugging Face)
```

---

## 1. Contraintes non négociables et réponse de l'architecture

| Contrainte | Comment elle est tenue |
|---|---|
| **0 € de serveur et d'IA** | Aucun calcul central. Supabase Free (file de tâches, comptes, galerie), Vercel Hobby (site statique + pages), Cloudflare R2 ou Hugging Face Datasets (fichiers), GitHub Actions sur dépôt public (republication). Le catalogue consommé par les utilisateurs est un **fichier statique** : générer une map ne touche jamais la base. |
| **Zéro clé API stockée** | Contributeurs : la clé vit dans une variable d'environnement de leur machine, lue par le CLI local. Utilisateurs : la clé reste dans le `localStorage` de leur navigateur et l'appel part directement vers le fournisseur (ou mode copier-coller sans clé). Le schéma SQL n'a **aucune colonne** pouvant contenir une clé ; `model_info` ne stocke que le nom du modèle. |
| **100 % codé par des agents** | TypeScript strict, Zod, Next.js, Three.js, Python `bpy`, SQL. Chaque couloir a une vérification unique et automatique (`verify:*`). Les invariants métier sont des tests, pas des relectures humaines. |
| **Deux agents simultanés dans le même dossier** | Voir §8 et §9 : propriété exclusive par dossier, deux racines npm, contrats scellés, commits par `git commit --only` restreints au couloir. |

---

## 2. Défi 1 — Abstraction Blender et standardisation 3D

**Principe : le LLM du contributeur ne produit jamais de code exécuté.** Un script `bpy` libre échoue souvent et peut tout faire sur la machine. On remplace « écrire du code » par « remplir un formulaire typé ».

### 2.1 Trois niveaux de liberté

| Niveau | Ce que le LLM écrit | Qui l'exécute | Taux de succès visé |
|---|---|---|---|
| **A. Paramètres** | `AssetRecipe.params` d'un générateur existant (ex. `veg.tree_broadleaf` : hauteur, rayon du houppier, niveaux de branches) | générateur Python testé | ≈ 99 % : le JSON Schema du générateur borne toutes les valeurs avant même de lancer Blender |
| **B. Programme de formes** | un arbre d'opérations sûres pour le générateur `core.shape_program` (primitives, extrusion de profil, révolution, biseau, réseau, miroir, booléen exact, bruit de déplacement) | interpréteur Python figé | ≈ 95 % : opérations validées une à une, budget d'opérations plafonné |
| **C. Nouveau générateur** | un module Python (tâche `generator.author`) | bac à sable + revue renforcée | réservé au niveau de confiance ≥ 2, quorum 3, analyse statique de l'AST (liste blanche d'imports), essai sur 20 jeux de paramètres aléatoires |

La variété vient de la combinatoire : peu de générateurs × beaucoup de jeux de paramètres × graines.

### 2.2 Le pipeline de normalisation (aucune IA, toujours identique)

Après la génération, le `blender-sdk` **force** le standard (`ASSET_STANDARD` dans les contrats) :

1. Unités : scène en mètres, échelle appliquée (1, 1, 1), rotation appliquée.
2. Pivot : origine translatée au centre de la base, base posée sur **Z = 0** (Blender est Z-up ; l'export glTF donne Y-up avec la base à Y = 0).
3. Maillage : fusion des sommets proches, normales recalculées vers l'extérieur, triangulation, suppression des faces dégénérées.
4. UV : dépliage automatique à densité de texels constante (512 px/m), pour que les textures PBR externes se raccordent entre assets.
5. Matériaux : chaque emplacement est renommé selon une **classe PBR** (`wood.planks`, `stone.masonry`…). Le GLB ne contient aucune texture : elles sont liées au moment de l'assemblage (`MaterialSlot` → `MaterialDef`). Un même mur change de matériau selon le biome ou le style.
6. Sockets : les connecteurs déclarés deviennent des repères nommés, vérifiés dans la boîte englobante. Repère d'un socket : +Z = normale sortante, +Y = haut.
7. LOD : 4 niveaux par décimation (ratios 1 / 0,5 / 0,2 / 0,06) + forme proxy (`ProxyShape`) comme dernier recours.
8. Collision : enveloppe convexe simplifiée ou boîte.
9. Vignettes : 4 vues normalisées (face, trois-quarts, dessus, silhouette avec un humain de 1,8 m).
10. Export GLB + `AssetManifest` + `AssetValidationReport`.

### 2.3 Portes de validation

| Porte | Où | Quoi | Coût IA |
|---|---|---|---|
| **G0** structure | CLI (Zod, JSON Schema) puis SQL (`submit_task`) | la recette et le résultat ont la bonne forme | 0 |
| **G1** géométrie | `blender-sdk`, en local | échelle, pivot, budget de triangles, arêtes non variétés, UV présents, sockets dans les bornes, ≤ 4 emplacements matériau | 0 |
| **G2** rejeu | un autre contributeur (`asset.verify.replay`) | il reconstruit l'asset depuis la recette et compare `metricsHash` | **0** — utile aux contributeurs sans crédit IA |
| **G3** revue visuelle | un autre contributeur (`asset.review.visual`) | une IA de vision juge les vignettes face au brief, grille notée | faible |
| **G4** republication | Publisher (GitHub Actions) | reconstruction de confiance, LOD, mise en ligne sur le CDN | 0 |

**La recette est la source de vérité** (quelques Ko en base). Le GLB est un artefact reconstructible : c'est ce qui rend G2 possible sans confiance, et ce qui garde la base minuscule. Le déterminisme est obtenu par une version de Blender épinglée, des graines explicites et un `metricsHash` calculé sur des métriques arrondies (pas sur les octets, qui varient selon les plateformes).

---

## 3. Défi 2 — Grammaire spatiale et cohérence de la map

**Principe : séparer l'intention (probabiliste, écrite par l'IA) de la géométrie (déterministe, calculée).**

```
prompt ──► IA de l'utilisateur ──► MapBlueprint ──► WorldSolver ──► WorldSolution
           (créativité)            (zéro coordonnée)  (mathématiques)  (terrain, routes, instances, lumière)
```

Le `MapBlueprint` ne contient que des archétypes (`hills`, `coastal`…), des ancres cardinales (`north_east`), des indices de site (`hilltop`, `near_river`), des relations (`road`, `visible`, `higher_than`, `separated_by`) et des identifiants du catalogue. Un test des contrats vérifie qu'aucune clé de coordonnée n'y figure.

### 3.1 Les neuf étapes du solveur

| # | Étape | Méthode |
|---|---|---|
| 1 | `terrain` | Champ de hauteur par bruit fractal (fBm, crêtes, déformation de domaine) modulé par le masque de l'archétype et les ancres des reliefs ; érosion hydraulique par gouttes. Champs dérivés : pente, courbure, exposition. |
| 2 | `hydrology` | Comblement des dépressions (*priority-flood*) → lacs ; accumulation d'écoulement D8 → rivières au-dessus d'un seuil ; lit creusé dans le terrain. |
| 3 | `biomes` | Température (altitude, latitude) et humidité (distance à l'eau, écoulement) → diagramme de Whittaker, pondéré par les biomes demandés. Sortie : carte de biomes + carte de mélange des sols. |
| 4 | `sites` | Pour chaque lieu, un champ d'aptitude (planéité, eau, altitude, indices de site). Les relations sont des contraintes : résolution par candidats espacés (disque de Poisson) puis recuit simulé sur le graphe de relations. |
| 5 | `roads` | Graphe : arbre couvrant minimal entre lieux + quelques arêtes de bouclage + sorties de carte. Chaque arête = plus court chemin **anisotrope** sur le terrain, coût = distance × (1 + k·pente²) + surcoût de pont. Les lacets apparaissent d'eux-mêmes ; la pente maximale est une contrainte dure. Lissage puis terrassement du terrain sous la chaussée. |
| 6 | `urban` | Rues secondaires selon le plan (`organic`, `grid`, `radial`, `linear`), îlots, parcelles par découpe récursive, puis bâtiments : empreinte sur la grille du kit, modules assemblés **par leurs sockets** (mur ↔ mur, mur ↔ toit), façade vers la rue, terrain aplani sous l'emprise. |
| 7 | `scatter` | Par couche écologique, de la plus grande à la plus petite : densité = règle du biome × pente × altitude × humidité × masques d'évitement ; tirage par disque de Poisson à rayon variable. |
| 8 | `lighting` | Position solaire astronomique (latitude, jour, heure) ; éclairement en lux, température de couleur, turbidité, brouillard, exposition EV100 : des **unités physiques** que chaque moteur traduit nativement. Lumières locales issues des sockets `light.*`. |
| 9 | `validate` | Preuve des invariants ci-dessous ; sinon l'étape fautive est rejouée avec une sous-graine dérivée. |

### 3.2 Pourquoi il ne peut pas y avoir de chevauchement

Toute pose d'objet passe par une seule fonction, `OccupancyIndex.tryInsert(emprise)`, adossée à une grille de hachage spatial. Routes, parcelles et eau y sont inscrites d'abord. Une insertion qui croise une emprise existante est refusée. La hauteur Y vient toujours de l'échantillonnage du terrain (`sampleTerrainHeight`), jamais d'ailleurs.

### 3.3 Invariants prouvés à chaque génération (`SolveReport.invariants`)

`no_overlap` · `instances_on_ground` · `roads_connected` (tous les lieux reliés) · `road_grade` (pente ≤ limite) · `spawn_reachable` (remplissage par diffusion sur la carte de franchissabilité) · `budget` (instances ≤ `maxInstances`).

### 3.4 Déterminisme

`(hash du blueprint, graine, version du catalogue, version du solveur)` ⇒ monde identique à l'octet. Conséquences : on ne stocke que le blueprint (quelques Ko) dans `maps` ; partager une map = partager un lien ; un bug est rejouable. Règles pour le solveur : un seul PRNG (`createRng`), sous-graines par étape (`deriveSeed`), aucun `Math.random`, aucune dépendance à l'ordre d'itération d'un `Map` non trié, aucune E/S.

---

## 4. Défi 3 — Attribution des tâches et croissance infinie

Tout est dans `supabase/schema.sql`, vérifié hors ligne par `npm run verify:db` (82 assertions sur un Postgres embarqué).

### 4.1 Cycle de vie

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

### 4.2 Filtrage automatique des contributions

1. **G0 en SQL** : forme du résultat, taille, artefacts obligatoires.
2. **Revues par des pairs** : chaque soumission engendre `quorum` tâches de revue. On ne relit jamais son propre travail, on ne vote jamais deux fois. Quorum d'acceptations ⇒ accepté ; quorum de rejets ⇒ rejeté ; égalité ⇒ un relecteur de départage est ajouté.
3. **Réputation** : l'auteur accepté gagne des points ; le relecteur aligné sur la décision finale en gagne, le minoritaire en perd (voter au hasard coûte). Le niveau de confiance monte automatiquement (0 → 1 → 2) et réduit le quorum exigé.
4. **Publication** : une entrée acceptée reste `candidate` (`auto_publish = false`) jusqu'à sa reconstruction de confiance (G4) par le Publisher.
5. **Anti-abus** : baux simultanés et soumissions quotidiennes plafonnés selon le niveau ; revues invisibles tant que la décision n'est pas prise.

### 4.3 Croissance infinie sans serveur d'IA

Quand la file de production passe sous un seuil (`queue_low_watermark`), **la base crée elle-même** une méta-tâche `meta.gap_analysis` dont la charge utile contient l'instantané de couverture du catalogue (catégorie × biome) et la taxonomie. L'IA d'un contributeur y répond par une liste de propositions. Après revue, `materialize_proposals` les transforme en tâches, avec quatre garde-fous :

- une méta-tâche ne peut créer **que** des tâches de production autorisées (jamais de méta-tâche ni de revue : pas d'emballement, pas d'auto-validation) ;
- dédoublonnage exact (`dedupe_key`) et approché (similarité de trigrammes sur les titres, contre les tâches **et** le catalogue) ;
- plafond de propositions par méta-tâche, priorité bornée ;
- contre-pression : tant qu'il reste du travail, rien n'est inventé.

Une seconde méta-tâche, `meta.taxonomy_expand`, étend le vocabulaire lui-même (nouveaux biomes, styles, classes PBR), au plus une fois par semaine. Le catalogue grandit donc en largeur (nouveaux termes) et en profondeur (cases de la matrice à remplir), indéfiniment.

### 4.4 Tenir dans l'offre gratuite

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
instances/chunk_X_Z.bin    transforms float32 : position(3) + quaternion(4) + échelle(3)
assets/<id>/lodN.glb       maillages, partagés entre toutes les maps (cache par sha256)
materials/<id>/*.png       textures PBR
```

**Pourquoi l'import prend des secondes :** aucun objet n'est décrit individuellement. Un lot = un asset dans un chunk = un bloc mémoire recopié tel quel dans la structure d'instancing du moteur. Une map de 500 000 objets pèse 20 Mo de tampons et se charge en un `memcpy`. Les maillages sont importés une seule fois.

| | Godot 4 | Unity 6 | Unreal 5 |
|---|---|---|---|
| Importeur | addon GDScript (`EditorImportPlugin`) | paquet C# (`ScriptedImporter`) | script Python éditeur |
| Terrain | maillage par chunk + `HeightMapShape3D` | `TerrainData` + `TerrainLayer` | Landscape depuis R16, couches de poids |
| Instancing | `MultiMeshInstance3D` par lot | `RenderMeshInstanced` / arbres de terrain | `HierarchicalInstancedStaticMesh` (+ Nanite) |
| Soleil | `DirectionalLight3D` | lumière directionnelle en lux (HDRP) | `DirectionalLight` en lux |
| Ciel et brouillard | `PhysicalSkyMaterial`, brouillard volumétrique | ciel physique, `Fog` | `SkyAtmosphere`, `ExponentialHeightFog` |
| Matériaux | `ORMMaterial3D` | Lit (masque converti depuis ORM) | instance d'un matériau maître ORM |
| LOD | plages de visibilité | `LODGroup` | LOD de `StaticMesh` |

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

### 6.3 Le point d'intégration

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
| Supabase Free | comptes, file de tâches, revues, galerie de maps, bucket de transit | taille de base et de stockage, pause après inactivité |
| Vercel Hobby | site Next.js | usage non commercial, bande passante |
| Cloudflare R2 ou Hugging Face Datasets | GLB, textures, instantanés du catalogue | stockage (R2), pas de frais de sortie |
| GitHub Actions (dépôt public) | Publisher : reconstruction de confiance, mise en ligne, archivage, battement de cœur | minutes gratuites sur dépôt public |
| Machines des contributeurs | IA + Blender | — |
| Navigateur des utilisateurs | solveur, viewer, export | — |

Les quotas exacts évoluent : les revérifier au moment du déploiement. Le déploiement Vercel se fait avec `apps/web` comme répertoire racine, l'option d'inclusion des fichiers hors de ce répertoire, et `npm run setup` (depuis la racine du dépôt) comme commande d'installation, car le site compile `packages/contracts`.

---

## 8. Arborescence

```
/
├─ ARCHITECTURE.md            ce document (gelé)
├─ CLAUDE.md                  règles de Claude Opus 5.5
├─ GEMINI.md · .antigravityRules · .cursorrules · .agent/rules/   règles de Gemini Argon (copies identiques)
├─ AGENTS.md                  aiguillage commun
├─ TRACK_CLAUDE.md            feuille de route + journal de Claude
├─ TRACK_GEMINI.md            feuille de route + journal de Gemini
├─ package.json               scripts d'orchestration uniquement, aucune dépendance
├─ tsconfig.base.json
├─ scripts/                   verify.mjs · lane.mjs · contracts-lock.mjs · lanes.config.mjs · contracts.lock.json
├─ supabase/
│  ├─ schema.sql
│  └─ tests/                  test hors ligne du schéma (3e racine npm, gelée)
├─ packages/                  ══ COULOIR CLAUDE ══ (racine npm n° 1)
│  ├─ contracts/              ⛔ gelé : index.ts · mocks.ts · src/*.ts · test/
│  ├─ world-solver/           MapBlueprint → WorldSolution
│  ├─ starter-catalog/        catalogue de départ (biomes, sols, kit, ambiances)
│  ├─ blender-sdk/            src/ (TypeScript) · python/terraloom_blender/ (runtime Blender)
│  ├─ contributor-cli/        outil local des contributeurs
│  └─ exporters/              World Package + importers/{godot,unity,unreal}/
├─ apps/                      ══ COULOIR GEMINI ══ (racine npm n° 2)
│  └─ web/                    Next.js : site, Studio, viewer 3D, tableau de bord
└─ .github/workflows/         Publisher (couloir Claude)
```

---

## 9. Matrice de propriété des fichiers

La source de vérité exécutable est `scripts/lanes.config.mjs`.

| Chemin | Claude Opus 5.5 | Gemini Argon |
|---|---|---|
| `packages/world-solver/**` | ✍️ écrit | 🚫 ne lit pas |
| `packages/starter-catalog/**` | ✍️ écrit | 🚫 ne lit pas |
| `packages/blender-sdk/**` | ✍️ écrit | 🚫 ne lit pas |
| `packages/contributor-cli/**` | ✍️ écrit | 🚫 ne lit pas |
| `packages/exporters/**` | ✍️ écrit | 🚫 ne lit pas |
| `packages/package.json`, `packages/package-lock.json`, `packages/tsconfig.json`, `packages/vitest.config.ts` | ✍️ écrit | 🚫 ne lit pas |
| `.github/**` | ✍️ écrit | 🚫 ne touche pas |
| `TRACK_CLAUDE.md` | ✍️ écrit | 🚫 ne lit pas |
| `apps/**` (dont `apps/package.json`, `apps/package-lock.json`) | 🚫 ne lit pas | ✍️ écrit |
| `TRACK_GEMINI.md` | 🚫 ne lit pas | ✍️ écrit |
| `packages/contracts/**` | 👁️ lecture seule | 👁️ lecture seule |
| `supabase/**` | 👁️ lecture seule | 👁️ lecture seule |
| `ARCHITECTURE.md`, `README.md`, `AGENTS.md` | 👁️ lecture seule | 👁️ lecture seule |
| `CLAUDE.md` | 👁️ lecture seule | 🚫 |
| `GEMINI.md`, `.antigravityRules`, `.cursorrules`, `.agent/**` | 🚫 | 👁️ lecture seule |
| `package.json` (racine), `tsconfig.base.json`, `scripts/**`, `.gitignore`, `.gitattributes` | 👁️ lecture seule | 👁️ lecture seule |

« Ne lit pas » protège le contexte de chaque agent : le code de l'autre couloir est en cours d'écriture, souvent incomplet, et n'apporte rien — tout ce qui est partagé est dans les contrats.

### Changer un contrat

1. L'agent écrit sa demande dans la section **« Demandes de changement de contrat »** de son propre `TRACK_*.md` (quoi, pourquoi, proposition de schéma) et continue sur un autre jalon, ou contourne localement dans son couloir.
2. L'humain arrête les deux agents (ou attend la fin de leurs jalons en cours).
3. Une session d'architecte, **seule**, modifie `packages/contracts/` ou `supabase/schema.sql`, met à jour les mocks et les tests, incrémente `CONTRACTS_VERSION`, puis lance `npm run contracts:seal -- --architect`, `npm run verify:claude`, `npm run verify:gemini` et `npm run verify:db`.
4. Commit, puis reprise des deux agents.

---

## 10. Phases

| Phase | Qui | Contenu |
|---|---|---|
| **0 — Fondation** | architecte | ce dépôt : contrats, mocks, schéma, squelettes, garde-fous ✅ |
| **1 — Parallèle** | Claude ∥ Gemini | chacun suit son `TRACK_*.md`, en simultané |
| **2 — Intégration** | un seul agent à la fois | brancher les vrais moteurs dans `apps/web/src/lib/engine.ts` (le site ajoute alors `@terraloom/world-solver` et `@terraloom/exporters` à ses dépendances) ✅ en local ; Supabase réel et test de bout en bout en ligne restent à faire |
| **3 — Ouverture** | — | déploiement, premiers contributeurs, Publisher |

---

## 11. Décisions ouvertes et limites connues

- **Nom** : « Terraloom » est provisoire ; vérifier la disponibilité avant toute publication.
- **Licence** : non choisie. Recommandation : Apache-2.0 pour le code, CC0-1.0 pour le contenu du catalogue (le schéma n'accepte déjà que des licences redistribuables).
- **Conventions d'axes Unity / Unreal** : à valider par l'asset de calibration (§5).
- **Concurrence réelle de `claim_task`** : `SKIP LOCKED` est du Postgres standard, mais le test hors ligne n'a qu'une connexion ; à éprouver sur un vrai projet Supabase avec deux CLI simultanés (jalon C15).
- **Stockage et `pg_cron`** : ces blocs du schéma ne s'exécutent que sur Supabase et n'ont pas pu être testés hors ligne.
- **TypeScript** : épinglé en 6.0 dans les deux couloirs, parce que l'outillage ESLint ne prend pas encore en charge TypeScript 7.
- **Version de Blender** : `ASSET_STANDARD.blenderVersion` l'épingle ; le rejeu déterministe (G2) n'a de sens qu'à version identique.
- **Fichiers de règles d'Antigravity** : le nom exact lu par l'outil n'a pas pu être vérifié ici ; les mêmes règles sont donc copiées sous plusieurs noms (§8).
