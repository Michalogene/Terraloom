# TRACK_GEMINI — feuille de route et journal de Gemini Argon

> **Ce fichier appartient exclusivement à Gemini.** Claude ne le lit pas et ne le modifie pas.
> Gemini ne lit pas et ne modifie pas `TRACK_CLAUDE.md`.

**Couloir :** `apps/` uniquement.
**Vérification :** `npm run verify:gemini` (ajouter `:full` pour inclure `next build`) — **Commit :** `npm run commit:gemini -- "message"`.

## Protocole de jalon (obligatoire, dans cet ordre)

1. Choisir le premier jalon `[ ] À FAIRE` dont les prérequis sont `[x] TERMINÉ`.
2. **Avant toute ligne de code**, remplacer son état par `[⏳ EN COURS]` dans ce fichier et enregistrer.
3. Ne toucher que les fichiers listés par le jalon. Un fichier supplémentaire nécessaire ? L'ajouter à la liste du jalon d'abord, et seulement s'il est sous `apps/`.
4. Lancer `npm run verify:gemini` jusqu'à `RÉSULTAT : OK`.
5. Passer l'état à `[x] TERMINÉ`, ajouter une ligne au journal, puis `npm run commit:gemini -- "feat(web): <jalon>"`.

États autorisés, à l'exclusion de tout autre : `[ ] À FAIRE` · `[⏳ EN COURS]` · `[x] TERMINÉ`

## Ce qui est disponible dès maintenant

```ts
import { WorldSolutionSchema, sampleTerrainHeight, readInstance, type WorldSolution } from "@terraloom/contracts";
import { MOCK_WORLD_SOLUTION, MOCK_BLUEPRINT, MOCK_CATALOG, MOCK_TASKS, MOCK_LEADERBOARD,
         MOCK_QUEUE_STATS, MOCK_CATALOG_COVERAGE, createMockEngine } from "@terraloom/contracts/mocks";
import { getEngine } from "@/lib/engine"; // solveur, kit de rédaction, exporteurs, catalogue (simulés)
```

- Le monde simulé : 1024 m, terrain 129², **500 instances** en lots par chunk, 3 tronçons de route, un lac, 12 lanternes, éclairage d'heure dorée.
- Les assets simulés n'ont **aucun fichier GLB** (`lods: []`) : il faut les dessiner avec leur `proxy` (primitives colorées).
- Lire les conventions dans `packages/contracts/src/core.ts` (espace monde) et `src/world.ts` (disposition des tampons).

## Règles de code propres à ce couloir

- `apps/` n'importe **que** `@terraloom/contracts` et `@terraloom/contracts/mocks`. Jamais un chemin vers `packages/` (ESLint le refuse).
- `z` s'importe depuis `@terraloom/contracts`, pas depuis `zod`.
- Les moteurs s'obtiennent **uniquement** par `getEngine()`. Ne pas appeler `createMockEngine()` ailleurs que dans `src/lib/engine.ts`.
- Toute donnée venant de Supabase est validée par le schéma `*RowSchema` correspondant avant usage.
- Le solveur s'exécute dans un **Web Worker** : l'interface ne doit jamais se figer.
- Aucune clé d'IA ne passe par un serveur : elle reste dans le navigateur de l'utilisateur (`localStorage`) et l'appel part directement chez le fournisseur ; proposer toujours le mode copier-coller sans clé.
- Ajouter une dépendance : `npm --prefix apps install <paquet> -w web` — jamais à la racine, jamais dans `packages/`.
- Repères Three.js : l'espace monde des contrats **est** celui de Three.js (Y haut, mètres). Aucune conversion d'axes.

---

## Phase A — Socle

### G1 — Socle d'interface `[x] TERMINÉ`
Prérequis : aucun.
Fichiers : `apps/web/src/app/layout.tsx`, `app/page.tsx`, `app/globals.css`, `apps/web/src/components/ui/*`, `src/components/site/Header.tsx`, `site/Footer.tsx`, `apps/web/vitest.config.ts`
- Système visuel (couleurs, typographie, composants de base), navigation : Accueil · Studio · Catalogue · Contribuer · Maps.
- Page d'accueil expliquant les deux boucles, avec les chiffres de `MOCK_QUEUE_STATS`.

### G2 — Couche de données commutable `[x] TERMINÉ`
Prérequis : aucun.
Fichiers : `apps/web/src/lib/data/types.ts`, `data/mock-source.ts`, `data/index.ts`, `apps/web/src/lib/data/data.test.ts`, `apps/web/src/app/page.tsx`, `apps/web/src/components/ui/ui.test.tsx`
- Interface `DataSource` (tâches, types de tâches, catalogue, couverture, classement, statistiques, maps). Implémentation simulée branchée sur les `MOCK_*`. Choix par `NEXT_PUBLIC_DATA_SOURCE`.
- Terminé quand : tout le site lit ses données par `getDataSource()` et jamais directement les mocks.

## Phase B — Viewer 3D (`apps/web/src/features/viewer`)

### G3 — Terrain `[x] TERMINÉ`
Prérequis : aucun.
Fichiers : `apps/web/src/features/viewer/WorldCanvas.tsx`, `viewer/Terrain.tsx`, `viewer/terrain-geometry.ts`, `viewer/splat-material.ts`, `viewer/terrain-geometry.test.ts`
- `BufferGeometry` construite depuis `terrain.heights` (sommet `(x, h, z)`, `index = row * resolution + col`), normales calculées, triangles orientés vers +Y.
- Matériau mélangeant jusqu'à 4 couches par la carte `splat` (couleurs `fallback` des matériaux tant qu'il n'y a pas de textures).
- Terminé quand : un test vérifie que la hauteur d'un sommet égale `sampleTerrainHeight` au même point.

### G4 — Instances `[x] TERMINÉ`
Prérequis : G3.
Fichiers : `features/viewer/InstancedAssets.tsx`, `viewer/proxy-geometry.ts`, `viewer/instance-matrices.ts`, `viewer/proxy-geometry.test.ts`, `viewer/WorldCanvas.tsx`
- `ProxyShape[]` → une géométrie fusionnée avec couleurs par sommet (cinq primitives, voir `src/catalog.ts`).
- Un `InstancedMesh` par `InstanceBatch` : matrices composées depuis les TRS (pas `count × 10` objets JavaScript), `instanceColor` depuis `tints`, ombres selon `castShadows`.
- Terminé quand : les 500 instances s'affichent, posées sur le sol, en un nombre de draw calls égal au nombre de lots.

### G5 — Routes, eau, éclairage, caméra `[x] TERMINÉ`
Prérequis : G4.
Fichiers : `features/viewer/Roads.tsx`, `viewer/Water.tsx`, `viewer/Lighting.tsx`, `viewer/CameraRig.tsx`, `viewer/road-ribbon.ts`, `viewer/WorldCanvas.tsx`, `viewer/road-ribbon.test.ts`
- Rubans de route plaqués sur le terrain, plan d'eau des lacs.
- `LightingRig` : direction du soleil (`sun.direction` pointe **vers** le soleil), couleur, ciel, brouillard exponentiel, tone mapping ACES, lumières ponctuelles locales, ombres en cascade.
- Exposition physique : `toneMappingExposure = 1 / (1.2 × 2^ev100)` avec des intensités en lux, ou une normalisation équivalente documentée dans le fichier.
- Caméras : orbite, survol, marche au sol (collée au terrain, part de `gameplay.spawnPoints[0]`).

### G6 — Vrais assets GLB, LOD, matériaux PBR `[x] TERMINÉ`
Prérequis : G4.
Fichiers : `features/viewer/asset-loader.ts`, `viewer/lod.ts`, `viewer/pbr-materials.ts`, `viewer/InstancedAssets.tsx`, `viewer/WorldCanvas.tsx`, `viewer/asset-loader.test.ts`, `apps/web/public/assets/test-lod0.glb`, `apps/web/public/assets/test-lod1.glb`
- Si `asset.lods` n'est pas vide : charger le GLB depuis `palette.baseUrl + uri`, remplacer le proxy à l'arrivée, changer de LOD selon `minScreenHeight`. Lier les textures par emplacement (`materialSlots` → `MaterialDef.maps`, ORM = R occlusion, G rugosité, B métal).
- Terminé quand : le comportement sans fichier (proxy) reste intact ; testable avec un GLB local placé sous `apps/web/public/`.

### G7 — Performance et outils du viewer `[x] TERMINÉ`
Prérequis : G5.
Fichiers : `features/viewer/chunk-culling.ts`, `viewer/Minimap.tsx`, `viewer/DebugOverlay.tsx`, `viewer/stress.ts`, `viewer/splat-material.ts`, `viewer/Terrain.tsx`, `viewer/InstancedAssets.tsx`, `viewer/WorldCanvas.tsx`, `viewer/chunk-culling.test.ts`
- Élimination par chunk, panneau de statistiques (instances, lots, triangles, images par seconde), minimap (routes, lieux, eau), calques d'affichage (biomes, pente, emprises).
- Test de charge : monde synthétique de 50 000 instances fabriqué localement en dupliquant les lots simulés.

## Phase C — Studio (`apps/web/src/features/studio`)

### G8 — Du prompt au monde `[x] TERMINÉ`
Prérequis : G5.
Fichiers : `apps/web/src/app/studio/page.tsx`, `features/studio/StudioShell.tsx`, `studio/PromptPanel.tsx`, `studio/solver.worker.ts`, `studio/use-solver.ts`, `studio/store.ts`, `studio/studio.test.tsx`, `apps/web/src/lib/engine.ts`
- Saisie (prompt, taille, graine) → `authoring.buildPrompt` → réponse de l'IA → `authoring.parseResponse` → `solver.solve` dans un Worker avec barre de progression par étape et annulation → viewer.
- Deux modes pour l'IA : clé personnelle dans le navigateur, ou copier le prompt / coller la réponse. En développement, `mockLlmBlueprintResponse` simule la réponse.

### G9 — Éditeur de blueprint et export `[x] TERMINÉ`
Prérequis : G8.
Fichiers : `features/studio/BlueprintEditor.tsx`, `studio/IssueList.tsx`, `studio/ExportPanel.tsx`, `studio/download.ts`, `studio/StudioShell.tsx`, `studio/PromptPanel.tsx`, `studio/store.ts`, `studio/studio.test.tsx`
- Édition du blueprint (formulaire + JSON), affichage des `ContractIssue`, relance avec une nouvelle graine, rapport du solveur (`report.invariants`, avertissements).
- Export Godot / Unity / Unreal par `getEngine().exporters[cible]` puis téléchargement d'un zip.

## Phase D — Communauté

### G10 — Catalogue `[x] TERMINÉ`
Prérequis : G2, G4.
Fichiers : `apps/web/src/app/catalog/page.tsx`, `app/catalog/[kind]/[slug]/page.tsx`, `features/catalog/*`
- Parcours filtrable (genre, catégorie, biome, tags, statut), fiche détaillée avec aperçu 3D du proxy, sockets, emplacements matériau, auteur.
- Matrice de couverture (catégorie × biome) depuis `catalog_coverage`.

### G11 — Contribuer `[x] TERMINÉ`
Prérequis : G2.
Fichiers : `apps/web/src/app/contribute/page.tsx`, `app/contribute/tasks/page.tsx`, `app/leaderboard/page.tsx`, `features/contribute/*`
- Explication du fonctionnement (les clés ne quittent jamais la machine), installation du CLI, file de tâches en direct, détail d'une tâche et de ses revues, classement, profil.

### G12 — Supabase réel `[x] TERMINÉ`
Prérequis : G2.
Fichiers : `apps/web/src/lib/supabase/client.ts`, `supabase/server.ts`, `supabase/index.ts`, `apps/web/src/lib/data/supabase-source.ts`, `apps/web/src/lib/data/index.ts`, `apps/web/src/lib/data/data.test.ts`, `apps/web/src/app/auth/callback/route.ts`, `features/auth/*`, `apps/web/src/components/site/Header.tsx`
- Connexion GitHub, `DataSource` réelle (tables et vues de `supabase/schema.sql`, en lecture seule), validation Zod de chaque ligne.
- Terminé quand : `NEXT_PUBLIC_DATA_SOURCE=supabase` fonctionne sans autre changement de code ; sans variables d'environnement, le site retombe proprement sur les données simulées.

### G13 — Galerie de maps `[x] TERMINÉ`
Prérequis : G8, G12.
Fichiers : `apps/web/src/app/maps/page.tsx`, `app/maps/[id]/page.tsx`, `features/maps/*`
- Enregistrer une map (le blueprint seul), la rendre publique, lien de partage qui recalcule le monde à l'identique, « j'aime » par la RPC `toggle_map_like`.

### G14 — Finitions `[x] TERMINÉ`
Prérequis : tous les précédents.
Fichiers : `apps/web/src/app/layout.tsx`, `app/globals.css`, `app/error.tsx`, `app/global-error.tsx`, `app/not-found.tsx`, `app/loading.tsx`, `app/opengraph-image.tsx`, `app/icon.svg`, `app/robots.ts`, `app/sitemap.ts`, `app/finitions.test.tsx`, `app/studio/page.tsx`, `app/catalog/page.tsx`, `app/catalog/[kind]/[slug]/page.tsx`, `app/contribute/page.tsx`, `app/contribute/tasks/page.tsx`, `app/leaderboard/page.tsx`, `app/maps/page.tsx`, `app/maps/[id]/page.tsx`, `apps/web/src/lib/site-metadata.ts`, `apps/web/src/lib/supabase/universal.ts`, `supabase/server.ts`, `supabase/index.ts`, `apps/web/src/lib/data/supabase-source.ts`, `apps/web/src/components/ui/EmptyState.tsx`, `ui/ErrorState.tsx`, `ui/index.ts`, `apps/web/src/components/site/Header.tsx`, `apps/web/src/features/viewer/CanvasErrorBoundary.tsx`, `viewer/webgl-support.ts`, `viewer/WorldCanvas.tsx`, `apps/web/src/features/catalog/ProxyPreview3D.tsx`, `catalog/CatalogBrowser.tsx`, `apps/web/src/features/contribute/TaskQueueBrowser.tsx`, `contribute/contribute-utils.ts`, `contribute/LeaderboardView.tsx`, `contribute/ContributeOverview.tsx`, `contribute/index.ts`, `apps/web/src/features/maps/MapsGalleryView.tsx`, `maps/SharedMapDetailView.tsx`, `apps/web/src/features/studio/StudioShell.tsx`
- Mobile, accessibilité, états vides et d'erreur, limites d'erreur autour du canvas, métadonnées de partage, `npm run verify:gemini:full` au vert.

---

## Demandes de changement de contrat

_(Vide. Format : date · fichier · besoin · proposition. Ne jamais modifier `packages/contracts/` ou `supabase/` soi-même.)_

## Journal d'état

| Date | Jalon | Résultat de `verify:gemini` | Notes |
|---|---|---|---|
| 2026-11-16 | Fondation (architecte) | OK — typecheck, lint, 1 test, `next build` | Squelette Next.js créé, contrats et mocks résolus depuis `apps/web`. |
| 2026-11-17 | G1 — Socle d'interface | OK — typecheck, lint, 2 fichiers de tests (4 tests), `next build` | Système visuel, composants UI, Header/Footer, page d'accueil (2 boucles + `MOCK_QUEUE_STATS`), JSX activé dans `vitest.config.ts`. Rendu visuel non inspecté dans un navigateur. |
| 2026-11-17 | G2 — Couche de données commutable | OK — contrats gelés, typecheck, lint, 3 fichiers de tests (10 tests) | Interface `DataSource`, `MockDataSource` avec validation Zod `*RowSchema`, sélection par `NEXT_PUBLIC_DATA_SOURCE` (`getDataSource()`), migration de `app/page.tsx` vers `getDataSource()`, test garantissant zéro import direct de `@terraloom/contracts/mocks` dans les pages/composants. Rendu visuel non inspecté dans un navigateur. |
| 2026-11-17 | G3 — Terrain | OK — contrats gelés, typecheck, lint, 4 fichiers de tests (14 tests) | `BufferGeometry` construite depuis `terrain.heights` (`index = row * resolution + col`, sommets `(x, h, z)`, normales et triangles orientés vers `+Y`), matériau splat mélangeant jusqu'à 4 couches (`fallback` linéaire) via `DataTexture`, composants `Terrain` et `WorldCanvas`, test vérifiant `h === sampleTerrainHeight(terrain, x, z)` sur les 16 641 sommets. Rendu WebGL non inspecté dans un navigateur. |
| 2026-11-17 | G4 — Instances | OK — contrats gelés, typecheck, lint, 5 fichiers de tests (18 tests) | Construction et fusion des 5 primitives `ProxyShape[]` (`box`, `cylinder`, `cone`, `sphere`, `prism`) avec attribut `color` linéaire (`proxy-geometry.ts`), composition directe des matrices 4×4 TRS et teintes `instanceColor` sans allocations par instance (`instance-matrices.ts`), un `InstancedMesh` par `InstanceBatch` (`InstancedAssets.tsx`) branché dans `WorldCanvas.tsx`, tests vérifiant les 500 instances posées sur le sol en autant de draw calls que de lots. Rendu WebGL non inspecté dans un navigateur. |
| 2026-11-17 | G5 — Routes, eau, éclairage, caméra | OK — contrats gelés, typecheck, lint, 6 fichiers de tests (22 tests) | Rubans de route plaqués sur le terrain (`road-ribbon.ts`, `Roads.tsx`), plans d'eau des lacs triangulés à `surfaceLevelM` (`Water.tsx`), éclairage physique complet en lux/candelas avec exposition `1 / (1.2 × 2^ev100)`, tone mapping ACES, dôme de ciel, brouillard exponentiel `FogExp2`, 12 lanternes locales et découpage d'ombres en cascade (`Lighting.tsx`), 3 modes de caméra orbite/survol/marche au sol collée au terrain depuis `gameplay.spawnPoints[0]` (`CameraRig.tsx`), intégration dans `WorldCanvas.tsx`. Rendu WebGL non inspecté dans un navigateur. |
| 2026-11-17 | G6 — Vrais assets GLB, LOD, matériaux PBR | OK — contrats gelés, typecheck, lint, 7 fichiers de tests (26 tests) | Liaison des matériaux PBR par emplacement (`materialSlots` → `MaterialDef.maps`, texture ORM liée sur `aoMap` (R), `roughnessMap` (G) et `metalnessMap` (B), répétition `1 / tilingM` dans `pbr-materials.ts`), sélection de niveau de LOD selon `minScreenHeight` et hauteur projetée avec repli proxy (`lod.ts`), chargement GLB depuis `palette.baseUrl + uri` via `GLTFLoader` et remplacement dynamique des proxys `InstancedMesh` à l'arrivée (`asset-loader.ts`, `InstancedAssets.tsx`, `WorldCanvas.tsx`), GLB locaux de test (`apps/web/public/assets/test-lod0.glb` et `test-lod1.glb`) et tests unitaires/intégration (`asset-loader.test.ts`). Rendu WebGL non inspecté dans un navigateur. |
| 2026-11-17 | G7 — Performance et outils du viewer | OK — contrats gelés, typecheck, lint, 8 fichiers de tests (30 tests) | Indexation et élimination frustum/distance par chunk (`chunk-culling.ts`), monde synthétique de test de charge à 50 000 instances posées sur le sol par duplication déterministe des lots simulés (`stress.ts`), calques d'affichage diagnostiques biomes/pente/emprises sur le terrain et gizmo filaire 3D (`splat-material.ts`, `Terrain.tsx`, `DebugOverlay.tsx`), panneau de statistiques FPS/instances/lots/triangles (`DebugOverlay.tsx`), minimap vectorielle 2D eau/routes/lieux (`Minimap.tsx`), intégration dans `InstancedAssets.tsx` et `WorldCanvas.tsx`, tests unitaires (`chunk-culling.test.ts`). Rendu WebGL non inspecté dans un navigateur. |
| 2026-11-17 | G8 — Du prompt au monde | OK — contrats gelés, typecheck, lint, 9 fichiers de tests (34 tests) | Store Zustand du Studio (`store.ts`), chaîne complète `authoring.buildPrompt` → réponse IA → `authoring.parseResponse` avec les deux modes IA (copier-coller sans clé et clé personnelle dans `localStorage` avec appel direct au fournisseur) et simulation de développement via `mockLlmBlueprintResponse` (`engine.ts`), protocole d'exécution du `WorldSolver` en Web Worker avec transfert d'`ArrayBuffer`, suivi de progression sur les 9 étapes et annulation (`solver.worker.ts`, `use-solver.ts`), interface `PromptPanel.tsx`, `StudioShell.tsx` et route `/studio` (`app/studio/page.tsx`) reliées à `WorldCanvas`, tests unitaires et d'intégration (`studio.test.tsx`). Rendu WebGL et Worker navigateur non inspectés visuellement dans un navigateur. |
| 2026-11-17 | G9 — Éditeur de blueprint et export | OK — contrats gelés, typecheck, lint, 9 fichiers de tests (37 tests) | Éditeur de blueprint bimodal formulaire structuré + JSON brut (`BlueprintEditor.tsx`, `store.ts`) avec validation Zod `MapBlueprintSchema` et intégrité référentielle `validateBlueprintReferences`, affichage des `ContractIssue` et du rapport du solveur (`report.invariants`, `report.warnings`) dans `IssueList.tsx`, relance déterministe avec nouvelle graine (`rerollBlueprintSeed`), assemblage d'archive PKZIP standard CRC-32 (`buildZipArchive`, `readZipArchive`, `exportWorldToZip` dans `download.ts`) et panneau d'export Godot / Unity / Unreal via `getEngine().exporters[cible]` (`ExportPanel.tsx`), intégration dans `StudioShell.tsx` et `PromptPanel.tsx`, tests dans `studio.test.tsx`. Rendu visuel et téléchargement DOM non inspectés dans un navigateur. |
| 2026-11-17 | G10 — Catalogue | OK — contrats gelés, typecheck, lint, 10 fichiers de tests (41 tests) | Parcours filtrable multicritère par genre (`CatalogKind`), catégorie, biome, tag, statut et recherche (`CatalogBrowser.tsx`, `catalog-utils.ts`), matrice de couverture `catégorie × biome` construite depuis `catalog_coverage` (`CoverageMatrix.tsx`), fiche détaillée `/catalog/[kind]/[slug]` (`CatalogItemDetail.tsx`) avec aperçu 3D interactif et projection 2D des primitives `ProxyShape[]` (`ProxyPreview3D.tsx`), sockets logiques, emplacements matériau liés aux `MaterialDef` et profil auteur, routes `/catalog` et `/catalog/[kind]/[slug]`, tests unitaires et d'intégration (`catalog.test.tsx`). Rendu visuel et WebGL non inspectés dans un navigateur. |
| 2026-11-17 | G11 — Contribuer | OK — contrats gelés, typecheck, lint, 11 fichiers de tests (46 tests) | Explication complète du protocole sans serveur d'IA (clés en variables d'environnement locales, 3 niveaux d'abstraction Blender A/B/C, portes G0–G4, rejeu G2 à 0 crédit IA, croissance infinie par méta-tâches) et configurateur interactif du `@terraloom/contributor-cli` (`CliSetupGuide.tsx`, `ContributeOverview.tsx`), file de micro-tâches en direct filtrable par statut/famille/type/capacité/origine (`TaskQueueBrowser.tsx`), panneau de détail d'une tâche avec charge utile validée par `TASK_PAYLOAD_SCHEMAS`, soumissions, artefacts G1 et revues notées par les pairs (`TaskDetailPanel.tsx`), classement communautaire et fiche profil détaillée des contributeurs (`LeaderboardView.tsx`, `contribute-utils.ts`), routes `/contribute`, `/contribute/tasks` et `/leaderboard`, tests (`contribute.test.tsx`). Rendu visuel non inspecté dans un navigateur. |
| 2026-11-17 | G12 — Supabase réel | OK — contrats gelés, typecheck, lint, 12 fichiers de tests (51 tests) | Clients Supabase navigateur et serveur (`@supabase/ssr` dans `src/lib/supabase/client.ts` et `server.ts`), implémentation complète `SupabaseDataSource` (`src/lib/data/supabase-source.ts`) lisant toutes les tables et vues de `supabase/schema.sql` avec validation Zod `*RowSchema` de chaque ligne et RPC `toggle_map_like`, commutation automatique par `NEXT_PUBLIC_DATA_SOURCE=supabase` avec repli propre sur `MockDataSource` en l'absence des variables publiques (`src/lib/data/index.ts`), route OAuth GitHub PKCE `/auth/callback` (`src/app/auth/callback/route.ts`), composants et utilitaires d'authentification GitHub (`src/features/auth/*`) intégrés dans `Header.tsx`, tests (`auth.test.tsx`). Flux OAuth GitHub réel non inspecté dans un navigateur. |
| 2026-11-17 | G13 — Galerie de maps | OK — contrats gelés, typecheck, lint, 13 fichiers de tests (55 tests) | Enregistrement et publication d'une map stockant uniquement le `MapBlueprint` déclaratif (< 256 Ko, zéro coordonnée) avec contrôle de visibilité `is_public` (`SaveMapPanel.tsx`), galerie filtrable et triable par archétype/biome/visibilité/popularité/taille (`MapsGalleryView.tsx`), lien de partage `/maps/[id]` recalculant le monde 3D à l'identique (`reconstructWorldFromMap`, `computeMapReproducibilityKey` dans `maps-utils.ts`) et l'affichant dans `WorldCanvas` avec export `.tlw.zip` (`SharedMapDetailView.tsx`), compteur « j'aime » branché sur la RPC `toggle_map_like`, routes `/maps` et `/maps/[id]`, tests (`maps.test.tsx`). Rendu visuel et WebGL non inspectés dans un navigateur. |
| 2026-11-21 | G14 — Finitions | OK — contrats gelés, typecheck, lint (0 erreur, 0 avertissement), 14 fichiers de tests (70 tests), `next build` | Accessibilité et responsive mobile (lien d'évitement `#contenu-principal`, focus clavier visible, `prefers-reduced-motion` et `prefers-contrast` dans `globals.css`, menu mobile avec fermeture `Échap` et accès `AuthButton` dans `Header.tsx`, panneau d'outils repliable et hauteur fluide sur `WorldCanvas.tsx`), états vides et d'erreur unifiés (`EmptyState`, `ErrorState`, `app/error.tsx`, `app/global-error.tsx`, `app/not-found.tsx`, `app/loading.tsx`, états vides distincts dans `CatalogBrowser`, `TaskQueueBrowser`, `LeaderboardView` et `MapsGalleryView`), limites d'erreur et sonde WebGL / perte de contexte GPU autour des canvas 3D (`CanvasErrorBoundary.tsx`, `webgl-support.ts`, `WorldCanvas.tsx`, `ProxyPreview3D.tsx`), métadonnées de partage Open Graph / Twitter / canoniques / `robots.ts` / `sitemap.ts` / `opengraph-image.tsx` / `icon.svg` (`site-metadata.ts` + toutes les routes), découplage client/serveur pour `next build` (`supabase/universal.ts`, `trustLevelBadgeVariant` dans `contribute-utils.ts`), 15 tests dédiés (`finitions.test.tsx`). Rendu visuel, mobile et WebGL non inspectés dans un navigateur. |
