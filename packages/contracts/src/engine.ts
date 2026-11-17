/**
 * ENGINE — les interfaces que Claude IMPLÉMENTE (packages/) et que Gemini CONSOMME (apps/).
 * Pendant les sessions parallèles, Gemini code contre les implémentations simulées de
 * `@terraloom/contracts/mocks` ; à l'intégration, un seul fichier bascule vers les vraies.
 * Fichier GELÉ (voir ARCHITECTURE.md §9).
 */
import type { ContractIssue } from "./core";
import type { CatalogSnapshot } from "./catalog";
import type { MapBlueprint } from "./blueprint";
import type { ExportTarget, ExportedFile } from "./package";
import type { SolverStage, WorldSolution } from "./world";

export interface SolveProgress {
  stage: SolverStage;
  stageIndex: number;
  stageCount: number;
  /** Progression globale 0..1. */
  fraction: number;
  message: string;
}

export interface SolveOptions {
  signal?: AbortSignal;
  onProgress?: (progress: SolveProgress) => void;
  /** Sommets par côté du terrain (2^n + 1). Défaut selon blueprint.world.perfTier. */
  terrainResolution?: number;
}

/**
 * Le moteur de génération. PUR et DÉTERMINISTE : mêmes (blueprint, catalog.version, version)
 * => même WorldSolution, octet pour octet. Aucune E/S réseau, aucun Math.random, aucun Date
 * (hors `generatedAt`). Tourne dans un Web Worker du navigateur ou dans Node.
 */
export interface WorldSolverEngine {
  readonly name: string;
  readonly version: string;
  solve(blueprint: MapBlueprint, catalog: CatalogSnapshot, options?: SolveOptions): Promise<WorldSolution>;
}

export interface ExportOptions {
  /** Embarquer les GLB/textures dans le paquet (true) ou référencer les URL du CDN (false). */
  embedAssets: boolean;
  signal?: AbortSignal;
}

/** Sérialise une WorldSolution en World Package (voir package.ts). */
export interface WorldExporter {
  readonly target: ExportTarget;
  export(solution: WorldSolution, options: ExportOptions): Promise<ExportedFile[]>;
}

// ---------- rédaction du blueprint par l'IA de l'utilisateur ----------

export interface BlueprintRequest {
  /** Description libre de la map voulue. */
  prompt: string;
  sizeM: number;
  seed: number;
}

export interface LlmPrompt {
  system: string;
  user: string;
  /** JSON Schema de la réponse attendue (sortie structurée des fournisseurs). */
  responseJsonSchema: Record<string, unknown>;
}

export type BlueprintParseResult =
  | { ok: true; blueprint: MapBlueprint; issues: ContractIssue[] }
  | { ok: false; blueprint: null; issues: ContractIssue[] };

/**
 * Kit de rédaction : construit le prompt (avec un résumé du catalogue) et valide la réponse.
 * L'appel au LLM lui-même est fait par l'appelant, avec la clé de l'utilisateur, dans SON
 * navigateur (ou par copier-coller dans son assistant) : aucune clé ne transite par nos serveurs.
 */
export interface BlueprintAuthoringKit {
  buildPrompt(request: BlueprintRequest, catalog: CatalogSnapshot): LlmPrompt;
  parseResponse(text: string, request: BlueprintRequest, catalog: CatalogSnapshot): BlueprintParseResult;
}

/** Point d'intégration unique consommé par apps/web (voir apps/web/src/lib/engine.ts). */
export interface EngineBundle {
  solver: WorldSolverEngine;
  authoring: BlueprintAuthoringKit;
  exporters: Record<ExportTarget, WorldExporter>;
  loadCatalog(): Promise<CatalogSnapshot>;
}
