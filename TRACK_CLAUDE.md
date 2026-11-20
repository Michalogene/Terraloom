# TRACK_CLAUDE — feuille de route et journal de Claude Opus 5.5

> **Ce fichier appartient exclusivement à Claude.** Gemini ne le lit pas et ne le modifie pas.
> Claude ne lit pas et ne modifie pas `TRACK_GEMINI.md`.

**Couloir :** `packages/` (sauf `packages/contracts/`, gelé) et `.github/`.
**Vérification :** `npm run verify:claude` — **Commit :** `npm run commit:claude -- "message"`.

## Protocole de jalon (obligatoire, dans cet ordre)

1. Choisir le premier jalon `[ ] À FAIRE` dont les prérequis sont `[x] TERMINÉ`.
2. **Avant toute ligne de code**, remplacer son état par `[⏳ EN COURS]` dans ce fichier et enregistrer.
3. Ne toucher que les fichiers listés par le jalon. Un fichier supplémentaire nécessaire ? L'ajouter à la liste du jalon d'abord, et seulement s'il est dans le couloir.
4. Lancer `npm run verify:claude` jusqu'à `RÉSULTAT : OK`.
5. Passer l'état à `[x] TERMINÉ`, ajouter une ligne au journal, puis `npm run commit:claude -- "feat(<paquet>): <jalon>"`.

États autorisés, à l'exclusion de tout autre : `[ ] À FAIRE` · `[⏳ EN COURS]` · `[x] TERMINÉ`

## Règles de code propres à ce couloir

- **Déterminisme absolu** dans `world-solver` : PRNG `createRng` / `deriveSeed` des contrats uniquement ; jamais `Math.random`, jamais `Date.now()` dans un calcul, jamais d'itération sur un `Map`/`Set` dont l'ordre dépend de l'exécution ; aucune E/S.
- Le solveur doit tourner **dans un Web Worker et dans Node** : pas d'API Node (`fs`, `path`, `Buffer`) dans `world-solver` ni dans la partie écriture de `exporters`.
- Les sorties sont validées contre les schémas Zod des contrats dans les tests, jamais dans le chemin chaud.
- `z` s'importe depuis `@terraloom/contracts`. Les types viennent de `z.infer`, pas de redéclarations.
- Ajouter une dépendance : `npm --prefix packages install <paquet> -w <workspace>` — jamais à la racine, jamais dans `apps/`.
- Aucune clé d'IA n'est écrite sur disque ni envoyée ailleurs que chez le fournisseur : le CLI la lit dans l'environnement.

---

## Phase A — WorldSolver (`packages/world-solver`)

### C1 — Socle numérique `[x] TERMINÉ`
Prérequis : aucun.
Fichiers : `packages/world-solver/src/core/field.ts`, `core/occupancy.ts`, `core/hash.ts`, `core/noise.ts`, `core/geometry.ts`, `packages/world-solver/test/core.test.ts`
- `Field2D` (grille flottante : échantillonnage bilinéaire, gradient, pente), bruit de valeur/gradient déterministe, fBm, bruit à crêtes, déformation de domaine.
- `OccupancyIndex` : hachage spatial d'emprises (disque et rectangle orienté), `tryInsert`, `query`, masques (routes, eau, parcelles).
- `hashBlueprint` : JSON canonique (clés triées) + SHA-256 synchrone en TypeScript pur.
- Terminé quand : tests de propriétés (aucune paire insérée ne s'intersecte sur 10 000 tirages ; hash stable quel que soit l'ordre des clés).

### C2 — Terrain et hydrologie `[x] TERMINÉ`
Prérequis : C1.
Fichiers : `packages/world-solver/src/stages/terrain.ts`, `stages/hydrology.ts`, `packages/world-solver/test/terrain.test.ts`
- Un masque par `TerrainArchetype`, placement des `features` selon leur ancre cardinale et leur magnitude, respect de `elevationRangeM`, érosion par gouttes pilotée par `erosion`.
- Comblement des dépressions (priority-flood), accumulation D8, rivières et lacs en sortie `Water`, lit creusé.
- Terminé quand : hauteurs dans les bornes, déterminisme vérifié, les rivières descendent strictement, 513² en moins de 2 s sous Node.

### C3 — Biomes et sols `[x] TERMINÉ`
Prérequis : C2.
Fichiers : `packages/world-solver/src/stages/biomes.ts`, `packages/world-solver/test/biomes.test.ts`
- Champs température et humidité, attribution par niche climatique (`BiomeRule.climate`) pondérée par `climate.biomes`, transitions adoucies.
- Carte de mélange des sols depuis `terrainLayers` (pente, altitude, rôle). Sorties : `biomeMap`, `splat`, `layers`.
- Terminé quand : la somme des poids vaut 255 ± 1 par texel ; chaque biome demandé couvre une surface non nulle.

### C4 — Sites et réseau routier `[x] TERMINÉ`
Prérequis : C3.
Fichiers : `packages/world-solver/src/stages/sites.ts`, `stages/roads.ts`, `core/pathfinding.ts`, `packages/world-solver/test/roads.test.ts`
- Champs d'aptitude par `SiteHint`, candidats espacés, résolution des `relations` par recuit simulé déterministe.
- Graphe routier (arbre couvrant + bouclages + `externalConnections`), plus court chemin anisotrope pénalisant la pente, ponts, lissage, terrassement.
- Terminé quand : invariants `roads_connected` et `road_grade` tenus sur 50 graines ; les relations `higher_than` et `near` du blueprint simulé sont satisfaites.

### C5 — Urbanisme et grammaire de bâtiments `[x] TERMINÉ`
Prérequis : C4.
Fichiers : `packages/world-solver/src/stages/urban.ts`, `urban/streets.ts`, `urban/parcels.ts`, `urban/building-grammar.ts`, `packages/world-solver/test/urban.test.ts`, `packages/world-solver/test/roads.test.ts` (délai explicite d'un test de C4 sensible à la charge, sans changement de fond)
- Rues selon `layout`, îlots, parcelles, puis bâtiments : préfabriqués du kit (`StyleKit.prefabs`) ou assemblage de modules par sockets sur la grille `moduleWidthM`.
- Façade orientée vers la rue, terrain aplani sous l'emprise, mobilier du kit (`props`).
- Terminé quand : aucun bâtiment sur une route, toute porte est à moins de 12 m d'une rue, les modules assemblés ont leurs sockets appariés.

### C6 — Dispersion, éclairage, validation, assemblage `[x] TERMINÉ`
Prérequis : C5.
Fichiers : `packages/world-solver/src/stages/scatter.ts`, `stages/lighting.ts`, `stages/validate.ts`, `src/solver.ts`, `src/index.ts`, `packages/world-solver/test/solver.test.ts`, `packages/world-solver/test/smoke.test.ts` (version du solveur 0.0.0 -> 0.1.0)
- Dispersion par couches écologiques (disque de Poisson à rayon variable, priorité, regroupement), découpage en lots par chunk.
- Position solaire astronomique, `LightingRig` en unités physiques, lumières locales depuis les sockets `light.*`.
- `createWorldSolver(): WorldSolverEngine` avec progression et annulation. `validate` remplit `SolveReport.invariants`.
- Terminé quand : `WorldSolutionSchema.parse` passe ; deux exécutions donnent des tampons identiques ; `MOCK_BLUEPRINT` + `MOCK_CATALOG` se résolvent en moins de 5 s ; tous les invariants passent sur 30 graines.

### C7 — Kit de rédaction du blueprint `[x] TERMINÉ`
Prérequis : aucun (parallélisable avec C1 à C6).
Fichiers : `packages/world-solver/src/authoring/prompt.ts`, `authoring/parse.ts`, `authoring/repair.ts`, `authoring/index.ts`, `packages/world-solver/test/authoring.test.ts`, `authoring/lenient-json.ts` (analyseur JSON tolérant, séparé de `parse.ts` pour la lisibilité), `packages/world-solver/src/index.ts` (export du kit)
- `createAuthoringKit(): BlueprintAuthoringKit` : prompt système + résumé compact du catalogue + JSON Schema de `MapBlueprintSchema` ; analyse tolérante (JSON entouré de texte) ; message de réparation listant les `ContractIssue`.
- Terminé quand : `mockLlmBlueprintResponse` est accepté ; dix réponses volontairement cassées produisent des problèmes lisibles.

## Phase B — Blender (`packages/blender-sdk`)

### C8 — Runtime Python : interpréteur de recettes `[ ] À FAIRE`
Prérequis : aucun.
Fichiers : `packages/blender-sdk/python/terraloom_blender/runtime.py`, `ops/*.py`, `generators/shape_program.py`, `generators/registry.py`, `packages/blender-sdk/python/tests/test_ops.py`
- Point d'entrée `blender --background --python … -- recette.json sortie/`. Opérations sûres du programme de formes, budget d'opérations, aucune évaluation de code venant de la recette.
- Terminé quand : les parties pures se testent avec `python -m unittest` sans Blender ; le test d'intégration Blender est ignoré proprement si Blender est absent.

### C9 — Normalisation, validation, LOD, export `[ ] À FAIRE`
Prérequis : C8.
Fichiers : `packages/blender-sdk/python/terraloom_blender/normalize.py`, `validate.py`, `lods.py`, `thumbnails.py`, `export.py`, `metrics.py`, `packages/blender-sdk/python/tests/test_metrics.py`
- Les dix étapes du pipeline (ARCHITECTURE.md §2.2), les contrôles de la porte G1, `metricsHash` canonique.
- Terminé quand : le rapport produit valide `AssetValidationReportSchema` ; le même `metricsHash` sort deux fois de suite.

### C10 — Pont TypeScript et générateurs fondateurs `[ ] À FAIRE`
Prérequis : C9.
Fichiers : `packages/blender-sdk/src/locate.ts`, `src/run.ts`, `src/index.ts`, `packages/blender-sdk/python/terraloom_blender/generators/tree_broadleaf.py`, `generators/rock.py`, `packages/blender-sdk/test/bridge.test.ts`
- Localiser Blender (variable d'environnement, chemins usuels par OS), lancer, délai maximal, relire manifeste et rapport, erreurs typées.
- Asset de **calibration** asymétrique (flèche en L) pour valider les axes des importeurs.

## Phase C — Export (`packages/exporters`)

### C11 — Écriture du World Package `[ ] À FAIRE`
Prérequis : aucun (testable avec `MOCK_WORLD_SOLUTION`).
Fichiers : `packages/exporters/src/package-writer.ts`, `src/r16.ts`, `src/png.ts`, `src/zip.ts`, `src/index.ts`, `packages/exporters/test/package.test.ts`
- `createExporter(target): WorldExporter` → fichiers conformes à `WorldPackageManifestSchema` ; relecture aller-retour sans perte.
- Terminé quand : le monde simulé s'exporte, se relit, et les 500 transforms sont identiques au bit près.

### C12 — Importeur Godot `[ ] À FAIRE`
Prérequis : C11. Fichiers : `packages/exporters/importers/godot/addons/terraloom/**`, `packages/exporters/importers/godot/README.md`

### C13 — Importeur Unity `[ ] À FAIRE`
Prérequis : C11. Fichiers : `packages/exporters/importers/unity/com.terraloom.importer/**`, `packages/exporters/importers/unity/README.md`

### C14 — Importeur Unreal `[ ] À FAIRE`
Prérequis : C11. Fichiers : `packages/exporters/importers/unreal/**`, `packages/exporters/importers/unreal/README.md`

Pour C12 à C14 : terrain, lots instanciés, matériaux, soleil, ciel, brouillard, points d'apparition. Chaque README décrit la procédure de validation manuelle avec le monde de calibration. Ces importeurs ne peuvent pas être exécutés par `verify:claude` : le noter comme « non vérifié en moteur » dans le journal tant que l'humain ne l'a pas confirmé.

## Phase D — Outil du contributeur (`packages/contributor-cli`)

### C15 — Connexion et boucle de tâches `[ ] À FAIRE`
Prérequis : aucun.
Fichiers : `packages/contributor-cli/src/main.ts`, `src/config.ts`, `src/supabase.ts`, `src/loop.ts`, `src/index.ts`, `packages/contributor-cli/test/loop.test.ts`
- Commandes `login`, `run`, `status`, `doctor`. Boucle : `claim_task` → exécuter → `heartbeat_task` périodique → `submit_task` ou `release_task`. Arrêt propre sur Ctrl+C (relâche le bail).
- Terminé quand : la boucle est testée contre un faux client Supabase ; à noter au journal : la concurrence réelle reste à éprouver avec deux CLI sur un vrai projet.

### C16 — Fournisseurs d'IA du contributeur `[ ] À FAIRE`
Prérequis : C15.
Fichiers : `packages/contributor-cli/src/providers/index.ts`, `providers/anthropic.ts`, `providers/openai.ts`, `providers/google.ts`, `providers/ollama.ts`, `packages/contributor-cli/test/providers.test.ts`
- Interface commune (texte, sortie JSON structurée, vision). Clé lue dans l'environnement uniquement, jamais journalisée, jamais transmise à Supabase. Plafond de dépense par session.

### C17 — Exécuteurs par type de tâche `[ ] À FAIRE`
Prérequis : C10, C16.
Fichiers : `packages/contributor-cli/src/executors/*.ts`, `packages/contributor-cli/test/executors.test.ts`
- Un exécuteur par `TaskTypeId` : charge utile validée par `TASK_PAYLOAD_SCHEMAS`, résultat validé par `TASK_RESULT_SCHEMAS` **avant** l'envoi, boucle de réparation bornée.

### C18 — Publisher `[ ] À FAIRE`
Prérequis : C10, C11.
Fichiers : `.github/workflows/publish.yml`, `packages/contributor-cli/src/publisher/*.ts`
- Reconstruction de confiance des assets acceptés, mise en ligne, instantané statique du catalogue (`CatalogSnapshot`), purge du bucket de transit, archivage, battement de cœur.

---

## Demandes de changement de contrat

_(Vide. Format : date · fichier · besoin · proposition. Ne jamais modifier `packages/contracts/` ou `supabase/` soi-même.)_

## Journal d'état

| Date | Jalon | Résultat de `verify:claude` | Notes |
|---|---|---|---|
| 2026-11-16 | Fondation (architecte) | OK — 5 fichiers de test, 19 tests | Squelettes des quatre paquets créés, contrats scellés. |
| 2026-11-18 | C1 — Socle numérique | OK — 6 fichiers de test, 75 tests (dont 56 dans `core.test.ts`) | `Field2D` bit à bit identique à `sampleTerrainHeight` / `sampleTerrainSlopeDeg` ; bruits valeur/gradient, fBm, crêtes, déformation de domaine (tables tirées de `createRng`, sans fonction transcendante dans le chemin chaud) ; `OccupancyIndex` (formes convexes arrondies : disque, rectangle orienté, capsule, polygone ; masques route/eau/parcelle/réservé ; `rasterize`) ; 10 000 tirages concordant avec un oracle indépendant (axes séparateurs, Cyrus–Beck), aucune paire posée qui se chevauche ; `hashBlueprint` = SHA-256 pur TS du JSON canonique, vérifié contre FIPS 180-4 et `node:crypto`, stable sur 200 permutations de clés. Non vérifié : le déterminisme entre moteurs JS (V8 seul testé) ; `src/index.ts` n'exporte pas encore `core/` (fichier du jalon C6). |
| 2026-11-18 | C2 — Terrain et hydrologie | OK — 7 fichiers de test, 122 tests (dont 47 dans `terrain.test.ts`) | Neuf masques d'archétype (fond basse fréquence évalué sur grille grossière), détail fBm déformé + crêtes selon `roughness` (octaves bornées par Nyquist), neuf reliefs ancrés et dimensionnés par `magnitude`, remappage dans `elevationRangeM` (par morceaux autour de `seaLevelM` pour les archétypes maritimes), érosion par gouttes ∝ `erosion`. Hydrologie : mer reliée au bord, Priority-Flood exact + variante ε, lacs demandés réservés, autres cuvettes percées (brèche bornée, berges) puis reliquats profonds -> lacs naturels (nombre selon l'humidité), D8 + accumulation (Kahn), rivières à profil strictement décroissant (≥ 0,7 mm par point, robuste au Float32), cours demandé prioritaire aux confluences, contour des lacs par marching squares anti-horaire, lit creusé. Mesuré sur cette machine : 513² terrain + hydrologie ≈ 0,6 s (blueprint simulé) et ≈ 1 s (montagnes, érosion 1, rivière). Non vérifié : déterminisme hors V8 ; temps sur une machine plus lente ; `src/index.ts` n'exporte pas encore les étapes (jalon C6). |
| 2026-11-18 | C3 — Biomes et sols | OK — 8 fichiers de test, 154 tests (dont 32 dans `biomes.test.ts`) | Température (niveau qualitatif, latitude, 6,5 °C/km, exposition au soleil selon l'hémisphère, bruit) et humidité (niveau, distance à l'eau par chanfrein 5 × 5, écoulement, pente, bruit) aux sommets. Attribution par niche (`BiomeRule.climate`, décroissance rationnelle strictement positive) ; biome ancré : l'ancre prime, la niche module ; multiplicateurs par biome ajustés (pas adaptatif à la Rprop) jusqu'aux parts visées = poids × plausibilité, plancher 3 % — écart mesuré ≤ 0,01 sur quatre archétypes. Transitions douces (aptitude relative^4), `biomeMap` = dominant, `biomeWeights` exportés pour la dispersion. Sols peints par rôle (base, humide, rivage, pente, sommet ; `path` laissé à 0 et son indice exporté pour C4), 8 couches au plus, quantification à la plus grande partie fractionnaire : somme EXACTEMENT 255 par texel. Sortie validée par `TerrainSchema`. 513² : ≈ 0,35 s. Non vérifié : rendu visuel des transitions dans un moteur ; déterminisme hors V8. La saison n'influe pas sur les biomes (choix documenté). |
| 2026-11-18 | C4 — Sites et réseau routier | OK — 9 fichiers de test, 184 tests (dont 30 dans `roads.test.ts`) | Sites : champs d'aptitude (pente à l'échelle du lieu, TPI, altitude relative, distances rivière/lac/mer par chanfrein, lisière d'après la densité d'arbres des biomes, carrefours entre sorties, isolement, accessibilité = pente des abords rapportée à la pente routière, masse continentale principale) ; semis de Poisson, candidats espacés + candidats proches des reliefs liés par `near` ; recuit déterministe (acceptation 1/(1+x+x²/2+x³/6), température polynomiale, meilleur état gardé ; même énergie à 4× les itérations) puis affinage continu ; le recuit vise les relations avec une marge, le critère de réussite reste exact. Enveloppe anti-horaire, asset de POI par tags, plateformes aplanies. Routes : grille ≤ 257², A* 32 directions, pente dure à 90 % de la limite contrôlée sur la ligne du pas, dévers pénalisé, réutilisation du réseau, croisement interdit hors carrefour (test exact en entiers), raccords redondants abandonnés ; Kruskal + bouclages (détour ≥ 1,8) + sorties de carte ; replis signalés (97 %, rampes d'accès, pente souple, lac/mer) ; Chaikin, profil en long sur cordes cumulées (≤ 99,5 % de la limite, tablier ≥ eau + 2 m), ponts (`isBridge`, têtes de pont), terrassement à talus proportionnel, couche de chaussée peinte (somme 255), masques en capsules, accès de POI orienté. Mesuré : 50 graines du blueprint simulé -> réseau connexe, pente max 11,9 % (limite 12 %), `near` et `higher_than` satisfaits, un seul repli « rampe d'accès » ; 9 archétypes × 3 graines -> connexe et pente tenue (replis signalés sur relief raide, traversées de mer sur île et archipel) ; à 129², écart chaussée–terrain médian 1,6 cm, max 0,52 m hors abords de l'eau, terrassement ≤ 2 m ; 513² : sites + routes ≈ 0,4 à 0,8 s. Non vérifié : déterminisme hors V8 ; rendu visuel en moteur (en repli de pente, des lacets serrés sont irreprésentables sur une maille de 8 m) ; une ancre peut céder devant une relation explicite (4 entités sur 100 à plus de 0,25 × côté de leur ancre sur 50 graines, choix assumé) ; `src/index.ts` n'exporte pas encore ces étapes (jalon C6). |
| 2026-11-18 | C5 — Urbanisme et grammaire de bâtiments | OK — 10 fichiers de test, 211 tests (dont 27 dans `urban.test.ts`) | Rues par plan : `linear` (épine = route traversante, transversales perpendiculaires à sa tangente locale, ruelles décalées à deux profondeurs de parcelle), `grid` (quadrillage 3 fronts × 2 profondeurs), `radial` (place annulaire de 0,18 R borné à [12, 24] m, anneaux, 4 ou 8 rayons alignés sur la route, rayon doublant une route omis), `organic` (croissance par pas de 6 m, cap bruité infléchi vers les courbes de niveau, raccord devant soi d'où des boucles, ramifications). Filtre échantillonné tous les 2 m : eau, POIs, ponts, pente > 0,45, bord de carte, voie parallèle (< 20°) à moins d'une profondeur de parcelle, croisement rasant (< 37°). Planarisation exacte, rues isolées et moignons (< 8 m) retirés, îlots = faces du 2-cœur (pavent ≥ 97 % de l'enveloppe), trous gérés. Altimétrie : cotes des carrefours dans l'enveloppe lipschitzienne (Dijkstra) puis `fitGradeProfile` sur cordes cumulées, rue retirée si terrassement > 4 m ; routes coupées aux carrefours (nœuds `junction`, cote interpolée, tracé et longueur conservés) ; terrassement des rues sans toucher l'emprise des routes principales, chaussée peinte (somme 255), masques d'occupation. Parcelles : découpe récursive par boîtes orientées dans le repère de la voie la plus proche (tangente lissée ± 7 m), coupes calées sur des multiples du front et de la profondeur tirés des gabarits du kit. Bâtiments : façade vers la voie, front à 1,5–3,5 m du bord de chaussée, porte à moins de 12 m de l'axe et côté façade, dégagement 1,2 m, emprise dans la parcelle ; plateforme à la cote la plus haute qui ne laisse jamais flotter le plancher (forme close), enfouissement ≤ 1 m sous un sol verrouillé, déblai/remblai ≤ max(2 m ; tan(pente max) × diagonale). Grammaire : emprises rectangle/L/U sur la grille `moduleWidthM`, travées partitionnées en largeurs disponibles, porte centrée en façade avant, résolution exacte par sockets (mur↔mur, mur↔coin, mur↔toit, fondation↔mur, étage↔étage), recherche bornée (6 000 essais), preuve indépendante `findUnpairedSockets` ; kit sans assemblage valide -> préfabriqués et avertissement `prefab-fallback`. Mobilier : lanternes tous les 22 m, pièce centrale, accessoires près des maisons, clôtures chaînées par leurs sockets au fond des parcelles ; POIs posés (instance + emprise tournée vers l'accès). Sorties : réseau complété, `OccupancyIndex` (eau, chaussées, emprises) à reprendre par C6, instances TRS (quaternions par demi-angle, aucune trigonométrie), bâtiments, parcelles avec motif de refus, budget de 40 % de `maxInstances`. Mesuré : blueprint simulé, 4 plans × 6 graines à 129² -> 8 à 23 bâtiments par graine, porte–axe max 6,9 m, pente max 11,94 % (limite 12 %), connexe, étape urbaine ≤ 74 ms ; grand bourg en plaine à 513² -> 210 bâtiments, 43 à 158 rues, 0,3–0,45 s ; village simulé à 513² -> 22 bâtiments en 0,14 s ; kit modulaire d'essai (L et U compris) -> chaque socket structurel a exactement un partenaire (oracle par produit de quaternions). Test de C4 `poissonDisk` : délai explicite de 30 s (3 s seul, 5,2 s sous la charge des tests parallèles ; aucun changement de fond). Non vérifié : déterminisme hors V8 ; rendu en moteur ; aucun kit modulaire communautaire réel (seuls un kit d'essai et les préfabriqués simulés) ; coins extérieur et intérieur départagés par leurs seuls sockets (un coin au maillage asymétrique pourrait être mal orienté) ; `StyleKit.roof` (type, pente) et `StyleKit.biomes` non exploités (le toit vient des modules `roof`, un par travée) ; à un carrefour en pente, la rue rejoint la route sur l'emprise protégée de celle-ci ; à maille grossière (129²) les plateformes s'appuient sur les sommets de chaussée ; les impasses sont des nœuds `junction` (le contrat n'a pas de type dédié) ; `src/index.ts` n'exporte pas encore l'étape (jalon C6). |
| 2026-11-20 | C6 — Dispersion, éclairage, validation, assemblage | OK — 11 fichiers de test, 243 tests (dont 32 dans `solver.test.ts`) | `createWorldSolver()` (version 0.1.0, `solveWithTrace` pour le diagnostic) : neuf étapes, progression et annulation entre chaque étape (main rendue à la boucle d'événements, `AbortError`), blueprint refusé (`BlueprintValidationError`) sur schéma ou ids en double/inconnus, ids de catalogue inconnus laissés aux avertissements des étapes ; résolution par défaut 257/513/1025 selon `perfTier` ; rejeu de l'étape fautive (`sites`, `urban` ou `scatter`) avec sous-graine dérivée, terrain restauré, au plus 2 fois. Dispersion : densité = règle × poids doux du biome × bandes pente/altitude/humidité × agglomération (0,2) × bosquets (bruit de moyenne 1) × échelle de budget ; disque de Poisson à rayon variable r = clamp(√(0,2/ρ), espacement × échelle relative, 3 × espacement), candidats par tuile éclaircis à λ = −ln(1 − ρπr²)/(πr²) (inverse de Matérn II, logarithme par série), couches par priorité décroissante, pose par `tryInsert`, évitements exacts (chaussées, rivières, lacs, rivage, bâtiments, POIs, places), alignement sur la pente par quaternion, teintes par individu et saison ; effectifs estimés sur grille avec saturation mesurée (ρr² ≈ 0,35) -> densités réduites d'un même facteur si le budget manque ; lots par asset × chunk (256 m, ou côté/16 au-delà de 4 km). Éclairage : Spencer + Bennett, Kasten–Young, extinction lumineuse 0,1·T·m, ciel diffus de Gillette et al. (clair, couvert) puis crépuscule, lune pleine à l'opposé du soleil la nuit, CCT -> sRGB linéaire (lieu de Planck), EV100 par posemètre incident avec adaptation en pénombre, brouillard de Koschmieder modulé par l'humidité et les biomes, albédo du sol moyenné sur la carte de mélange, lumières des sockets `light.*` plafonnées par niveau. Validation : contrôle exhaustif des emprises sur une grille propre (et emprises hors POI vs chaussées/eau), pivots au sol du terrain FINAL (Y des accessoires et POIs recalé), plateformes sans flottement, connexité et pente des routes, diffusion sur la carte de franchissabilité (≤ 257², eau, bâtiments, pente du mode de déplacement, chaussées toujours franchissables), budget. Mesuré : monde simulé à 513² en ≈ 2,1 s (terrain 0,3 ; hydrologie 0,34 ; biomes 0,36 ; sites 0,14 ; routes 0,24 ; urbain 0,12 ; dispersion 0,4 ; éclairage 0,03 ; validation 0,08), 16,7 k instances en 88 lots, 0 intersection, écart pivot–sol ≤ 0,02 mm, pente max 11,9 % (12 %), 3/3 lieux atteints, couvert à 100 % de sa cible (sous-bois ≈ 80 %, cédant le sol aux troncs) ; heure dorée : soleil 291° / 9,9°, 20,5 klx, 3 655 K, EV100 12,1 ; deux exécutions identiques à l'octet (tampons et JSON canonique hors durées) ; 30 graines à 257² et 9 archétypes à 129² : tous les invariants passent, aucun rejeu. Non vérifié : déterminisme hors V8 ; rendu en moteur ; le mécanisme de rejeu n'a jamais été déclenché par un vrai monde (désignation de l'étape testée sur des cas fabriqués) ; `timeOfDay` lu comme heure solaire locale (pas d'équation du temps ni de fuseau) ; phase lunaire supposée pleine ; ciel « partiellement nuageux » approché ; lumières locales allumées de jour comme de nuit ; `yawSnapDeg` non multiple de 90° passe par la trigonométrie. Hors couloir : `ContributeOverview.tsx`, `LeaderboardView.tsx`, `contribute-utils.ts` et `index.ts` non suivis à la racine, présents dès l'ouverture de la session, signalés par `lane:claude` comme gelés : ni lus ni touchés. |
| 2026-11-20 | C7 — Kit de rédaction du blueprint | OK — 12 fichiers de test, 290 tests (dont 47 dans `authoring.test.ts`) | `createAuthoringKit()` (`TerraloomAuthoringKit` ⊇ `BlueprintAuthoringKit`, version 1.0.0, exporté par `src/index.ts`). Prompt : système généré depuis `MapBlueprintSchema` (règles absolues, conventions, guide des champs, structure pseudo-typée tirée du JSON Schema ; toute valeur d'énumération du contrat y figure, test à l'appui ; indépendant de la demande et du catalogue, donc cacheable) ≈ 8,9 k caractères ; message utilisateur = demande entre marques, valeurs imposées (contractsVersion, prompt, seed `>>> 0` comme les mocks, world.sizeM), résumé du catalogue une ligne par entrée (biomes avec niche, kits, presets heure/météo, matériaux de chaussée reconnus par mots entiers, assets de POI et leurs tags, autres tags), sections bornées (40 biomes…) avec sélection des entrées les plus proches des mots de la demande (repli des accents, préfixe de 5 lettres) — ≈ 2,1 k caractères pour le catalogue simulé, < 20 k pour 600 biomes + 600 monuments ; indépendant de l'ordre des tableaux. JSON Schema draft 2020-12 rendu portable (`prefixItems` -> tableau borné, `oneOf` -> `anyOf` ; mots-clés limités à une liste vérifiée) puis resserré : constantes imposées, énumérations des ids du catalogue jusqu'à 256 valeurs, tableau vide forcé si le catalogue n'a ni kit ni asset. Analyse : analyseur JSON tolérant maison (messages français indépendants du moteur, ligne/colonne + extrait ; commentaires, virgules finales, guillemets typographiques/simples, clés nues, littéraux Python, retours bruts, clés en double ; NaN, zéros de tête, virgule manquante refusés ; troncature distinguée ; propriétés propres, `__proto__` inoffensif), extraction parmi ≤ 64 accolades (Markdown, texte autour, enveloppe, plusieurs réponses : la plus complète, la dernière à égalité), valeurs imposées complétées ou remplacées avec remarque, champs inconnus ignorés avec remarque mais clés/valeurs de type coordonnée bloquantes, problèmes Zod traduits (valeur reçue, forme attendue lue dans le schéma, suggestion par égalité lâche/inclusion/Levenshtein, slug proposé ou id du catalogue le plus proche), références via `validateBlueprintReferences` enrichies, cohérence (relation réflexive, near/far contradictoires, cycle de higher_than, doublons, ids d'objectifs, tags de POI inconnus, mer absente pour archétype maritime/port/baie/site côtier, sortie « center », preset ≠ météo ou heure, kit hors biomes) évaluée sur une vue prudente même quand le schéma échoue ; 13 codes non bloquants (`AUTHORING_WARNING_CODES`), bloquants listés d'abord. ≈ 0,6 ms par analyse. Réparation : `buildRepairMessage` (bloquants numérotés avec chemin et code, remarques à part, liste bornée), `buildRepairPrompt` sans état, `authorBlueprint` (boucle bornée à `maxRepairs` ≤ 5, arrêt sur réponse répétée, annulable ; l'appel au LLM reste à l'appelant). Mesuré : `mockLlmBlueprintResponse` accepté sans aucun problème pour 4 demandes (graines 0, 2³²−1 et −1, tailles 256 à 16 384, prompt avec guillemets/retours/émoji), et le blueprint obtenu se résout dans `createWorldSolver` (129²) ; 12 réponses cassées (pas de JSON, tronquée, virgule manquante, énumérations, champs absents/mal typés, coordonnées, ids de catalogue, relations, slugs/intervalles, contradictions/tags, tableaux, objet étranger) -> problèmes en français, chemins exacts, sans formule anglaise de Zod, cités par le message de réparation. Non vérifié : aucun vrai LLM appelé (réponses simulées seulement) ; acceptation du JSON Schema par chaque fournisseur (OpenAI strict, Gemini, Anthropic) non éprouvée — mots-clés restreints au sous-portable courant, la contrainte min ≤ max des intervalles n'y figure pas (vérifiée à l'analyse) ; l'heuristique de pertinence est lexicale (pas de traduction : « montagne » ne rejoint pas « mountain ») ; les remarques de cohérence reflètent le comportement actuel du solveur (C2–C6). Hors couloir : les quatre fichiers non suivis de la racine signalés au journal de C6 sont toujours présents et signalés par `lane:claude` : ni lus ni touchés. |
