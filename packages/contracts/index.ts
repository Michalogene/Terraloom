/**
 * @terraloom/contracts — LE contrat entre les deux couloirs.
 *
 * ┌──────────────────────────────────────────────────────────────────────────────┐
 * │  LECTURE SEULE pendant les sessions parallèles (Claude ET Gemini).           │
 * │  Empreinte scellée dans scripts/contracts.lock.json : toute modification     │
 * │  fait échouer `npm run verify:claude` et `npm run verify:gemini`.            │
 * │  Besoin d'un changement ? -> section « Demandes de changement de contrat »   │
 * │  de votre TRACK_*.md. Ne modifiez jamais ce dossier vous-même.               │
 * └──────────────────────────────────────────────────────────────────────────────┘
 *
 *   src/core.ts       primitives, espace monde canonique (Y-up, mètres, Nord = -Z)
 *   src/catalog.ts    assets, matériaux PBR, sockets, générateurs, biomes, kits, éclairage
 *   src/blueprint.ts  MapBlueprint — l'intention écrite par l'IA (zéro coordonnée)
 *   src/world.ts      WorldSolution — la sortie du WorldSolver (terrain, instances, lumière)
 *   src/package.ts    World Package — format d'export universel Godot / Unity / Unreal
 *   src/tasks.ts      micro-tâches, soumissions, revues (miroir de supabase/schema.sql)
 *   src/engine.ts     interfaces implémentées par Claude, consommées par Gemini
 *   src/helpers.ts    fonctions pures fixant les conventions numériques
 *   mocks.ts          données simulées réalistes — import "@terraloom/contracts/mocks"
 */
export * from "./src/core";
export * from "./src/catalog";
export * from "./src/blueprint";
export * from "./src/world";
export * from "./src/package";
export * from "./src/tasks";
export * from "./src/engine";
export * from "./src/helpers";
