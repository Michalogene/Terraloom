import { create } from "zustand";
import {
  MapBlueprintSchema,
  deriveSeed,
  validateBlueprintReferences,
  type BlueprintParseResult,
  type BlueprintRequest,
  type CatalogSnapshot,
  type ContractIssue,
  type ExportTarget,
  type LlmPrompt,
  type MapBlueprint,
  type SolveProgress,
  type WorldSolution,
} from "@terraloom/contracts";
import { loadCatalog, type CatalogOrigin } from "@/lib/catalog/loader";
import { simulateLlmBlueprintResponse } from "@/lib/demo-blueprint";
import { getAuthoringKit, isBlockingIssue } from "@/lib/engine-client";
import { exportWorldToZip, type ExportWorldZipResult } from "./export-job";
import {
  DEFAULT_MODEL_BY_PROVIDER,
  callProviderDirectlyFromBrowser,
  type StudioLlmProvider,
} from "./llm-providers";

export {
  DEFAULT_MODEL_BY_PROVIDER,
  callProviderDirectlyFromBrowser,
  type StudioLlmProvider,
};

/** Clé de stockage local (navigateur uniquement) pour la clé API personnelle de l'utilisateur. */
export const STUDIO_API_KEY_STORAGE_KEY = "terraloom.studio.llm_api_key";

/** Clé de stockage local pour le fournisseur IA choisi dans le navigateur. */
export const STUDIO_PROVIDER_STORAGE_KEY = "terraloom.studio.llm_provider";

/** Mode d'interaction avec l'IA pour rédiger le `MapBlueprint`. */
export type StudioAiMode = "copy_paste" | "api_key";

/** État du cycle de résolution du `WorldSolver`. */
export type StudioSolverStatus =
  | "idle"
  | "solving"
  | "done"
  | "cancelled"
  | "error";

/** État de l'appel direct au LLM. */
export type StudioLlmStatus = "idle" | "calling" | "error";

/** Mode d'édition dans l'éditeur de Blueprint (formulaire structuré ou JSON brut). */
export type BlueprintEditorMode = "form" | "json";

/** État du cycle d'export World Package (.tlw). */
export type StudioExportStatus = "idle" | "exporting" | "done" | "error";

export const DEFAULT_STUDIO_PROMPT =
  "Un village médiéval paisible au creux de collines boisées, traversé par une route marchande. Au nord, des hauteurs rocheuses avec une vieille tour de guet qui surveille la vallée. Un petit lac au sud-est. Lumière de fin de journée.";

export const DEFAULT_STUDIO_SIZE_M = 1024;
export const DEFAULT_STUDIO_SEED = 20261116;

export const STUDIO_SIZE_PRESETS_M = [512, 1024, 2048, 4096] as const;

function readBrowserStorage(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeBrowserStorage(key: string, value: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (value === null || value.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Stockage indisponible (navigation privée stricte ou quota).
  }
}

/**
 * Formate un `LlmPrompt` en texte complet prêt à être copié-collé dans un assistant IA.
 */
export function formatPromptForClipboard(prompt: LlmPrompt): string {
  return [
    "=== INSTRUCTIONS SYSTÈME ===",
    prompt.system,
    "",
    "=== DEMANDE UTILISATEUR ===",
    prompt.user,
    "",
    "=== SCHÉMA DE SORTIE ATTENDU ===",
    JSON.stringify(prompt.responseJsonSchema, null, 2),
  ].join("\n");
}

/**
 * Valide un candidat `MapBlueprint` contre `MapBlueprintSchema` ET vérifie son
 * intégrité référentielle (`validateBlueprintReferences`) contre le catalogue.
 */
export function validateBlueprintCandidate(
  raw: unknown,
  catalog?: CatalogSnapshot | null,
): BlueprintParseResult {
  const parsed = MapBlueprintSchema.safeParse(raw);
  if (!parsed.success) {
    const issues: ContractIssue[] = parsed.error.issues.map((i) => ({
      path: i.path.join("."),
      code: String(i.code),
      message: i.message,
    }));
    return { ok: false, blueprint: null, issues };
  }

  const refIssues = validateBlueprintReferences(
    parsed.data,
    catalog ?? undefined,
  );
  if (refIssues.length > 0) {
    return { ok: false, blueprint: null, issues: refIssues };
  }

  return { ok: true, blueprint: parsed.data, issues: [] };
}

/**
 * Sépare les problèmes bloquants des remarques du kit de rédaction. Une réponse acceptée peut porter
 * des remarques (JSON réparé, clé inconnue, kit inadapté au biome…) : elles s'affichent sans bloquer.
 */
export function splitAuthoringIssues(issues: readonly ContractIssue[]): {
  parseIssues: ContractIssue[];
  parseWarnings: ContractIssue[];
} {
  return {
    parseIssues: issues.filter(isBlockingIssue),
    parseWarnings: issues.filter((issue) => !isBlockingIssue(issue)),
  };
}

export interface StudioState {
  // Paramètres de la demande (`BlueprintRequest`)
  prompt: string;
  sizeM: number;
  seed: number;

  // Mode IA & configuration locale navigateur
  aiMode: StudioAiMode;
  llmProvider: StudioLlmProvider;
  llmModel: string;
  apiKey: string;
  llmStatus: StudioLlmStatus;
  llmError: string | null;

  // Catalogue, prompt construit et réponse brute
  catalog: CatalogSnapshot | null;
  /** Provenance du catalogue chargé par `ensureCatalog` ; null tant qu'il ne l'est pas. */
  catalogOrigin: CatalogOrigin | null;
  catalogNotice: string | null;
  builtPrompt: LlmPrompt | null;
  rawResponseText: string;
  /** Problèmes bloquants de la dernière réponse analysée. */
  parseIssues: ContractIssue[];
  /** Remarques non bloquantes du kit de rédaction sur la dernière réponse analysée. */
  parseWarnings: ContractIssue[];

  // Éditeur de Blueprint (G9 : Formulaire + JSON + ContractIssue[])
  editorMode: BlueprintEditorMode;
  blueprintJsonText: string;
  blueprintIssues: ContractIssue[];

  // Blueprint validé et monde résolu
  blueprint: MapBlueprint | null;
  world: WorldSolution | null;

  // Progression du WorldSolver (Web Worker)
  solverStatus: StudioSolverStatus;
  solverProgress: SolveProgress | null;
  solverError: string | null;

  // Export World Package (.tlw) pour Godot / Unity / Unreal (G9)
  exportTarget: ExportTarget;
  embedAssets: boolean;
  exportStatus: StudioExportStatus;
  exportError: string | null;
  lastExportResult: ExportWorldZipResult | null;

  // Actions de saisie
  setPrompt: (prompt: string) => void;
  setSizeM: (sizeM: number) => void;
  setSeed: (seed: number) => void;
  randomizeSeed: () => number;

  // Actions IA & clé locale
  setAiMode: (mode: StudioAiMode) => void;
  setLlmProvider: (provider: StudioLlmProvider) => void;
  setLlmModel: (model: string) => void;
  setApiKey: (apiKey: string) => void;
  clearApiKey: () => void;
  hydrateBrowserCredentials: () => void;

  // Hydratation initiale et catalogue
  hydrateInitialData: (bundle: {
    blueprint: MapBlueprint;
    world?: WorldSolution | null;
    catalog: CatalogSnapshot;
  }) => void;
  ensureCatalog: () => Promise<CatalogSnapshot>;

  // Chaîne d'authoring : buildPrompt -> réponse IA -> parseResponse
  getRequest: () => BlueprintRequest;
  buildAuthoringPrompt: (catalogOverride?: CatalogSnapshot) => Promise<LlmPrompt>;
  setRawResponseText: (text: string) => void;
  parseAuthoringResponse: (
    textOverride?: string,
    catalogOverride?: CatalogSnapshot,
  ) => Promise<BlueprintParseResult>;
  simulateAiResponse: (
    catalogOverride?: CatalogSnapshot,
  ) => Promise<BlueprintParseResult>;
  requestAiBlueprintWithBrowserKey: (options?: {
    catalogOverride?: CatalogSnapshot;
    fetchImpl?: typeof fetch;
  }) => Promise<BlueprintParseResult>;

  // Édition du Blueprint (G9 : formulaire + JSON + relance de graine)
  setEditorMode: (mode: BlueprintEditorMode) => void;
  setBlueprintJsonText: (text: string) => void;
  applyBlueprintJson: (
    jsonTextOverride?: string,
    catalogOverride?: CatalogSnapshot,
  ) => Promise<BlueprintParseResult>;
  updateBlueprintFromForm: (
    updater: (current: MapBlueprint) => MapBlueprint,
    catalogOverride?: CatalogSnapshot,
  ) => Promise<BlueprintParseResult>;
  rerollBlueprintSeed: () => MapBlueprint | null;

  // Export World Package (G9)
  setExportTarget: (target: ExportTarget) => void;
  setEmbedAssets: (embedAssets: boolean) => void;
  exportCurrentWorld: (options?: {
    target?: ExportTarget;
    embedAssets?: boolean;
    autoDownload?: boolean;
    /** Monde à exporter à la place de celui du Studio. */
    world?: WorldSolution | null;
  }) => Promise<ExportWorldZipResult | null>;

  // Actions solveur & monde
  setBlueprint: (blueprint: MapBlueprint | null) => void;
  setWorld: (world: WorldSolution | null) => void;
  setSolverProgress: (progress: SolveProgress | null) => void;
  setSolverStatus: (status: StudioSolverStatus, error?: string | null) => void;
  resetStudio: () => void;
}

const initialBaseState = {
  prompt: DEFAULT_STUDIO_PROMPT,
  sizeM: DEFAULT_STUDIO_SIZE_M,
  seed: DEFAULT_STUDIO_SEED,
  aiMode: "copy_paste" as StudioAiMode,
  llmProvider: "openai" as StudioLlmProvider,
  llmModel: DEFAULT_MODEL_BY_PROVIDER.openai,
  apiKey: "",
  llmStatus: "idle" as StudioLlmStatus,
  llmError: null as string | null,
  catalog: null as CatalogSnapshot | null,
  catalogOrigin: null as CatalogOrigin | null,
  catalogNotice: null as string | null,
  builtPrompt: null as LlmPrompt | null,
  rawResponseText: "",
  parseIssues: [] as ContractIssue[],
  parseWarnings: [] as ContractIssue[],
  editorMode: "form" as BlueprintEditorMode,
  blueprintJsonText: "",
  blueprintIssues: [] as ContractIssue[],
  blueprint: null as MapBlueprint | null,
  world: null as WorldSolution | null,
  solverStatus: "idle" as StudioSolverStatus,
  solverProgress: null as SolveProgress | null,
  solverError: null as string | null,
  exportTarget: "godot" as ExportTarget,
  embedAssets: false,
  exportStatus: "idle" as StudioExportStatus,
  exportError: null as string | null,
  lastExportResult: null as ExportWorldZipResult | null,
};

export const useStudioStore = create<StudioState>((set, get) => ({
  ...initialBaseState,

  setPrompt: (prompt) => set({ prompt }),

  setSizeM: (sizeM) => {
    const clamped = Math.min(16384, Math.max(256, Math.round(sizeM)));
    set({ sizeM: clamped });
  },

  setSeed: (seed) => {
    const normalized = Number.isFinite(seed) ? (Math.trunc(seed) >>> 0) : DEFAULT_STUDIO_SEED;
    set({ seed: normalized });
  },

  randomizeSeed: () => {
    const current = get().seed;
    const nextSeed = deriveSeed(current, `studio-reroll-${current}`);
    set({ seed: nextSeed });
    return nextSeed;
  },

  setAiMode: (aiMode) => set({ aiMode, llmError: null }),

  setLlmProvider: (llmProvider) => {
    writeBrowserStorage(STUDIO_PROVIDER_STORAGE_KEY, llmProvider);
    set({
      llmProvider,
      llmModel: DEFAULT_MODEL_BY_PROVIDER[llmProvider],
      llmError: null,
    });
  },

  setLlmModel: (llmModel) => set({ llmModel }),

  setApiKey: (apiKey) => {
    writeBrowserStorage(STUDIO_API_KEY_STORAGE_KEY, apiKey);
    set({ apiKey, llmError: null });
  },

  clearApiKey: () => {
    writeBrowserStorage(STUDIO_API_KEY_STORAGE_KEY, null);
    set({ apiKey: "", llmError: null });
  },

  hydrateBrowserCredentials: () => {
    const storedKey = readBrowserStorage(STUDIO_API_KEY_STORAGE_KEY);
    const storedProvider = readBrowserStorage(STUDIO_PROVIDER_STORAGE_KEY);
    const validProvider: StudioLlmProvider =
      storedProvider === "openai" ||
      storedProvider === "anthropic" ||
      storedProvider === "gemini"
        ? storedProvider
        : get().llmProvider;

    set({
      apiKey: storedKey ?? "",
      llmProvider: validProvider,
      llmModel: DEFAULT_MODEL_BY_PROVIDER[validProvider],
    });
  },

  hydrateInitialData: ({ blueprint, world, catalog }) => {
    const current = get();
    const request: BlueprintRequest = {
      prompt: blueprint.prompt,
      sizeM: blueprint.world.sizeM,
      seed: blueprint.seed,
    };
    const builtPrompt = getAuthoringKit().buildPrompt(request, catalog);
    const formattedBlueprintJson = JSON.stringify(blueprint, null, 2);
    const rawResponseText = current.rawResponseText || formattedBlueprintJson;
    const blueprintJsonText = current.blueprintJsonText || formattedBlueprintJson;

    set({
      catalog,
      blueprint: current.blueprint ?? blueprint,
      world: current.world ?? world ?? null,
      prompt: current.blueprint ? current.prompt : blueprint.prompt,
      sizeM: current.blueprint ? current.sizeM : blueprint.world.sizeM,
      seed: current.blueprint ? current.seed : blueprint.seed,
      builtPrompt: current.builtPrompt ?? builtPrompt,
      rawResponseText,
      blueprintJsonText,
    });
  },

  ensureCatalog: async () => {
    const existing = get().catalog;
    if (existing) return existing;
    const loaded = await loadCatalog();
    set({
      catalog: loaded.catalog,
      catalogOrigin: loaded.origin,
      catalogNotice: loaded.notice,
    });
    return loaded.catalog;
  },

  getRequest: () => {
    const { prompt, sizeM, seed } = get();
    return {
      prompt: prompt.trim() || DEFAULT_STUDIO_PROMPT,
      sizeM,
      seed: seed >>> 0,
    };
  },

  buildAuthoringPrompt: async (catalogOverride) => {
    const catalog = catalogOverride ?? (await get().ensureCatalog());
    const request = get().getRequest();
    const builtPrompt = getAuthoringKit().buildPrompt(request, catalog);
    set({ builtPrompt, catalog });
    return builtPrompt;
  },

  setRawResponseText: (rawResponseText) => set({ rawResponseText }),

  parseAuthoringResponse: async (textOverride, catalogOverride) => {
    const catalog = catalogOverride ?? (await get().ensureCatalog());
    const request = get().getRequest();
    const rawText = textOverride ?? get().rawResponseText;
    if (textOverride !== undefined) {
      set({ rawResponseText: textOverride });
    }
    const result = getAuthoringKit().parseResponse(rawText, request, catalog);
    const { parseIssues, parseWarnings } = splitAuthoringIssues(result.issues);
    if (result.ok) {
      const formattedJson = JSON.stringify(result.blueprint, null, 2);
      set({
        blueprint: result.blueprint,
        blueprintJsonText: formattedJson,
        blueprintIssues: [],
        parseIssues: [],
        parseWarnings,
        llmError: null,
        seed: result.blueprint.seed,
        sizeM: result.blueprint.world.sizeM,
        prompt: result.blueprint.prompt,
      });
    } else {
      set({
        parseIssues,
        parseWarnings,
        blueprintIssues: parseIssues,
      });
    }
    return result;
  },

  simulateAiResponse: async (catalogOverride) => {
    const catalog = catalogOverride ?? (await get().ensureCatalog());
    const request = get().getRequest();
    const builtPrompt = getAuthoringKit().buildPrompt(request, catalog);
    const simulatedText = simulateLlmBlueprintResponse(request);
    const parsed = getAuthoringKit().parseResponse(
      simulatedText,
      request,
      catalog,
    );
    const { parseIssues, parseWarnings } = splitAuthoringIssues(parsed.issues);

    set({
      catalog,
      builtPrompt,
      rawResponseText: simulatedText,
      blueprintJsonText: parsed.ok
        ? JSON.stringify(parsed.blueprint, null, 2)
        : simulatedText,
      blueprint: parsed.ok ? parsed.blueprint : get().blueprint,
      parseIssues,
      parseWarnings,
      blueprintIssues: parseIssues,
      llmStatus: "idle",
      llmError: null,
    });

    return parsed;
  },

  requestAiBlueprintWithBrowserKey: async (options) => {
    const catalog = options?.catalogOverride ?? (await get().ensureCatalog());
    const request = get().getRequest();
    const builtPrompt = getAuthoringKit().buildPrompt(request, catalog);
    set({ builtPrompt, catalog, llmStatus: "calling", llmError: null });

    try {
      const responseText = await callProviderDirectlyFromBrowser({
        provider: get().llmProvider,
        model: get().llmModel,
        apiKey: get().apiKey,
        prompt: builtPrompt,
        fetchImpl: options?.fetchImpl,
      });

      set({ rawResponseText: responseText, llmStatus: "idle" });
      return await get().parseAuthoringResponse(responseText, catalog);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Échec de l'appel direct au fournisseur IA.";
      set({ llmStatus: "error", llmError: message });
      return {
        ok: false,
        blueprint: null,
        issues: [{ path: "", code: "llm_call_failed", message }],
      };
    }
  },

  setEditorMode: (editorMode) => set({ editorMode }),

  setBlueprintJsonText: (blueprintJsonText) => set({ blueprintJsonText }),

  applyBlueprintJson: async (jsonTextOverride, catalogOverride) => {
    const catalog = catalogOverride ?? (await get().ensureCatalog());
    const text = jsonTextOverride ?? get().blueprintJsonText;
    if (jsonTextOverride !== undefined) {
      set({ blueprintJsonText: jsonTextOverride });
    }

    let raw: unknown;
    try {
      const start = text.indexOf("{");
      const end = text.lastIndexOf("}");
      raw = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
    } catch {
      const issues: ContractIssue[] = [
        {
          path: "",
          code: "invalid_json",
          message: "Le JSON du blueprint n'est pas syntaxiquement valide.",
        },
      ];
      set({ blueprintIssues: issues, parseIssues: issues, parseWarnings: [] });
      return { ok: false, blueprint: null, issues };
    }

    const result = validateBlueprintCandidate(raw, catalog);
    if (result.ok) {
      const formatted = JSON.stringify(result.blueprint, null, 2);
      set({
        blueprint: result.blueprint,
        blueprintJsonText: formatted,
        rawResponseText: formatted,
        blueprintIssues: [],
        parseIssues: [],
        parseWarnings: [],
        seed: result.blueprint.seed,
        sizeM: result.blueprint.world.sizeM,
        prompt: result.blueprint.prompt,
      });
    } else {
      set({
        blueprintIssues: result.issues,
        parseIssues: result.issues,
        parseWarnings: [],
      });
    }
    return result;
  },

  updateBlueprintFromForm: async (updater, catalogOverride) => {
    const catalog = catalogOverride ?? (await get().ensureCatalog());
    const currentBp = get().blueprint;
    if (!currentBp) {
      const issues: ContractIssue[] = [
        {
          path: "",
          code: "missing_blueprint",
          message: "Aucun blueprint initial à éditer.",
        },
      ];
      set({ blueprintIssues: issues });
      return { ok: false, blueprint: null, issues };
    }

    const candidate = updater(currentBp);
    const formatted = JSON.stringify(candidate, null, 2);
    const result = validateBlueprintCandidate(candidate, catalog);

    if (result.ok) {
      set({
        blueprint: result.blueprint,
        blueprintJsonText: formatted,
        rawResponseText: formatted,
        blueprintIssues: [],
        parseIssues: [],
        parseWarnings: [],
        seed: result.blueprint.seed,
        sizeM: result.blueprint.world.sizeM,
        prompt: result.blueprint.prompt,
      });
    } else {
      // Conserve le brouillon dans le formulaire pour que l'utilisateur puisse le corriger
      set({
        blueprint: candidate,
        blueprintJsonText: formatted,
        blueprintIssues: result.issues,
        parseIssues: result.issues,
        parseWarnings: [],
      });
    }
    return result;
  },

  rerollBlueprintSeed: () => {
    const currentSeed = get(). blueprint?.seed ?? get().seed;
    const nextSeed = deriveSeed(currentSeed, `blueprint-reroll-${currentSeed}`);
    const currentBp = get().blueprint;
    if (!currentBp) {
      set({ seed: nextSeed });
      return null;
    }
    const nextBp: MapBlueprint = {
      ...currentBp,
      seed: nextSeed,
    };
    const formatted = JSON.stringify(nextBp, null, 2);
    set({
      seed: nextSeed,
      blueprint: nextBp,
      blueprintJsonText: formatted,
      rawResponseText: formatted,
    });
    return nextBp;
  },

  setExportTarget: (exportTarget) => set({ exportTarget, exportError: null }),

  setEmbedAssets: (embedAssets) => set({ embedAssets }),

  exportCurrentWorld: async (options) => {
    const activeWorld =
      options?.world !== undefined ? options.world : get().world;
    const target = options?.target ?? get().exportTarget;
    const embedAssets = options?.embedAssets ?? get().embedAssets;

    if (!activeWorld) {
      const message = "Aucun monde résolu disponible pour l'export.";
      set({ exportStatus: "error", exportError: message });
      return null;
    }

    set({
      exportTarget: target,
      embedAssets,
      exportStatus: "exporting",
      exportError: null,
    });

    try {
      const result = await exportWorldToZip(activeWorld, target, {
        embedAssets,
        autoDownload: options?.autoDownload,
      });
      set({
        exportStatus: "done",
        exportError: null,
        lastExportResult: result,
      });
      return result;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Échec lors de l'export du World Package.";
      set({ exportStatus: "error", exportError: message });
      return null;
    }
  },

  setBlueprint: (blueprint) => {
    if (blueprint) {
      const formatted = JSON.stringify(blueprint, null, 2);
      set({
        blueprint,
        blueprintJsonText: formatted,
        seed: blueprint.seed,
        sizeM: blueprint.world.sizeM,
      });
    } else {
      set({ blueprint: null });
    }
  },

  setWorld: (world) => set({ world }),

  setSolverProgress: (solverProgress) => set({ solverProgress }),

  setSolverStatus: (solverStatus, error = null) =>
    set({ solverStatus, solverError: error }),

  resetStudio: () => set({ ...initialBaseState }),
}));
