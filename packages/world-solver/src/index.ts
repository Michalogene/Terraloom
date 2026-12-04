/**
 * @terraloom/world-solver — COULOIR CLAUDE.
 * MapBlueprint + catalogue -> WorldSolution, pur et déterministe (Web Worker ou Node).
 *
 *   import { createWorldSolver } from "@terraloom/world-solver";
 *   const world = await createWorldSolver().solve(blueprint, catalog, { onProgress, signal });
 *
 * Les étapes et les briques numériques sont exportées pour les outils et les tests ; l'unique
 * point d'entrée du site reste `createWorldSolver()` (interface `WorldSolverEngine` des contrats).
 */

// ---- moteur
export {
  BlueprintValidationError,
  DEFAULT_TERRAIN_RESOLUTION,
  MAX_REPLAYS,
  createWorldSolver,
  type SolveTrace,
  type WorldSolverConfig,
} from "./solver";
export { WORLD_SOLVER_NAME, WORLD_SOLVER_VERSION } from "./version";

// ---- rédaction du blueprint par l'IA de l'utilisateur (interface `BlueprintAuthoringKit`)
export {
  AUTHORING_KIT_VERSION,
  AUTHORING_WARNING_CODES,
  authorBlueprint,
  buildRepairMessage,
  buildRepairPrompt,
  buildResponseJsonSchema,
  createAuthoringKit,
  isBlockingIssue,
  parseBlueprintResponse,
  summarizeCatalog,
  type AuthorBlueprintOptions,
  type AuthorBlueprintResult,
  type AuthoringOptions,
  type LlmComplete,
  type LlmTurn,
  type TerraloomAuthoringKit,
} from "./authoring";
export { parseLenientJson } from "./authoring/lenient-json";
export { foldText, isRoadMaterial, relevance, selectRelevant, wordsOf } from "./authoring/prompt";

// ---- briques numériques
export { Field2D, type Field2DPlacement } from "./core/field";
export { OCCUPANCY_LAYERS, OccupancyIndex, layerBits, type OccupancyEntry, type OccupancyLayer } from "./core/occupancy";
export { canonicalJson, hashBlueprint, hashCanonical, sha256Hex } from "./core/hash";
export { createDomainWarp, createFbm, createGradientNoise, createRidged, createValueNoise, createWarp, type Noise2D } from "./core/noise";
export { capsule, convexPolygon, disk, footprintShape, orientedRect, shapesIntersect, type Shape2D } from "./core/geometry";

// ---- étapes
export { solveTerrain, type TerrainStageResult } from "./stages/terrain";
export { binomial, defaultStreamPowerParams, defaultThermalParams, downsampleTent, streamPowerErosion, thermalErosion, thermalErosionWith, upsampleCubic, type StreamPowerParams, type StreamPowerResult, type ThermalParams, type ThermalResult } from "./stages/erosion";
export { buildTerrainMasks, encodeCurvature, encodeDeposit, encodeFlow, encodeSlope, encodeUnit, encodeWetness, log2Det, multiFlowArea, waterDistance, type TerrainMaskInput } from "./stages/masks";
export { solveHydrology, type HydrologyResult } from "./stages/hydrology";
export { solveBiomes, type BiomeStageResult } from "./stages/biomes";
export { solveSites, type SitesResult } from "./stages/sites";
export { checkRoadGrade, checkRoadsConnected, solveRoads, type RoadStageResult } from "./stages/roads";
export { solveUrban, type UrbanStageResult } from "./stages/urban";
export { buildInstanceBatches, chunkSizeFor, solveScatter, type PlacedInstance, type ScatterStageResult } from "./stages/scatter";
export { canopyShade, debrisFootprint, DEBRIS_CLEARANCE_M, solveCover, type CoverStageInput, type CoverStageResult } from "./stages/cover";
export { airMass, cctToLinearRgb, solarPosition, solveLighting, type LightingStageResult, type SolarPosition } from "./stages/lighting";
export { checkInstancesOnGround, checkNoOverlap, checkSpawnReachable, validateWorld, type InvariantResult, type ValidationResult } from "./stages/validate";
