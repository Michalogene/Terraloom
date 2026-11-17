import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SOLVER_STAGES,
  WorldSolutionSchema,
  countInstances,
  type SolveProgress,
} from "@terraloom/contracts";
import StudioPage from "@/app/studio/page";
import { getDataSource } from "@/lib/data";
import { mockLlmBlueprintResponse } from "@/lib/engine";
import { PromptPanel } from "./PromptPanel";
import { StudioShell } from "./StudioShell";
import {
  collectWorldTransferables,
  createSolverWorkerRuntime,
  type SolverWorkerOutgoingMessage,
} from "./solver.worker";
import {
  formatPromptForClipboard,
  useStudioStore,
} from "./store";
import { startSolverWorkerJob } from "./use-solver";

describe("Studio G8 — Du prompt au monde", () => {
  beforeEach(() => {
    useStudioStore.getState().resetStudio();
  });

  it("construit le prompt, simule la réponse IA (mockLlmBlueprintResponse) et valide le MapBlueprint", async () => {
    const store = useStudioStore.getState();
    store.setPrompt("Une île volcanique escarpée avec un phare au sud et un port fortifié.");
    store.setSizeM(2048);
    store.setSeed(987654);

    const built = await useStudioStore.getState().buildAuthoringPrompt();
    expect(built.system).toContain("MapBlueprint");
    expect(built.user).toContain("2048 m");
    expect(built.user).toContain("987654");
    expect(built.user).toContain("temperate_forest");

    const clipboardText = formatPromptForClipboard(built);
    expect(clipboardText).toContain("=== INSTRUCTIONS SYSTÈME ===");
    expect(clipboardText).toContain("=== DEMANDE UTILISATEUR ===");

    const simulated = await useStudioStore.getState().simulateAiResponse();
    expect(simulated.ok).toBe(true);
    expect(simulated.issues).toEqual([]);
    expect(simulated.blueprint?.seed).toBe(987654);
    expect(simulated.blueprint?.world.sizeM).toBe(2048);
    expect(simulated.blueprint?.prompt).toContain("île volcanique");

    // En mode copier-coller : une réponse JSON invalide remonte des ContractIssue
    const badJsonResult = await useStudioStore
      .getState()
      .parseAuthoringResponse("{ json cassé ");
    expect(badJsonResult.ok).toBe(false);
    expect(badJsonResult.issues[0]?.code).toBe("invalid_json");
    expect(useStudioStore.getState().parseIssues.length).toBeGreaterThan(0);
  });

  it("appelle directement le fournisseur IA depuis le navigateur avec la clé locale et valide la réponse", async () => {
    const store = useStudioStore.getState();
    store.setAiMode("api_key");
    store.setPrompt("Vallée brumeuse entourée de forêts de chênes.");
    store.setSizeM(1024);
    store.setSeed(424242);

    // Sans clé API : erreur immédiate sans appel réseau
    const missingKeyResult = await useStudioStore
      .getState()
      .requestAiBlueprintWithBrowserKey();
    expect(missingKeyResult.ok).toBe(false);
    expect(useStudioStore.getState().llmStatus).toBe("error");

    // Avec clé API OpenAI simulée en local
    store.setLlmProvider("openai");
    store.setApiKey("sk-test-browser-only-key");
    const expectedJson = mockLlmBlueprintResponse(
      useStudioStore.getState().getRequest(),
    );

    const mockFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: expectedJson } }],
      }),
    })) as unknown as typeof fetch;

    const okResult = await useStudioStore
      .getState()
      .requestAiBlueprintWithBrowserKey({ fetchImpl: mockFetch });

    expect(okResult.ok).toBe(true);
    expect(okResult.blueprint?.seed).toBe(424242);
    expect(useStudioStore.getState().llmStatus).toBe("idle");
    expect(useStudioStore.getState().llmError).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("exécute solver.solve dans le Worker avec progression sur les 9 étapes et supporte l'annulation", async () => {
    const ds = getDataSource();
    const [{ blueprint }, catalog] = await Promise.all([
      ds.getDemoWorld(),
      ds.getCatalogSnapshot(),
    ]);

    const stagesSeen: SolveProgress[] = [];
    const customBlueprint = { ...blueprint, seed: 777888, title: "Val Test Worker" };

    const job = startSolverWorkerJob({
      blueprint: customBlueprint,
      catalog,
      onProgress: (p) => stagesSeen.push(p),
    });

    const outcome = await job.promise;
    expect(outcome.status).toBe("done");
    if (outcome.status !== "done") {
      throw new Error("Résolution attendue à l'état done");
    }

    // Toutes les 9 étapes de SOLVER_STAGES ont émis une progression
    const uniqueStageNames = [...new Set(stagesSeen.map((s) => s.stage))];
    expect(uniqueStageNames).toEqual([...SOLVER_STAGES]);
    expect(stagesSeen[stagesSeen.length - 1]?.fraction).toBe(1);

    // Le monde résolu est valide et déterministe pour la graine demandée
    expect(() => WorldSolutionSchema.parse(outcome.world)).not.toThrow();
    expect(outcome.world.seed).toBe(777888);
    expect(outcome.world.title).toBe("Val Test Worker");
    expect(countInstances(outcome.world)).toBe(500);

    // Les ArrayBuffer transférables sont collectés sans doublon
    const transferables = collectWorldTransferables(outcome.world);
    expect(transferables.length).toBeGreaterThanOrEqual(4);

    // Test d'annulation en cours de calcul
    const cancelMessages: SolverWorkerOutgoingMessage[] = [];
    const runtime = createSolverWorkerRuntime((msg) => {
      cancelMessages.push(msg);
    });

    const solvePromise = runtime.handleMessage({
      type: "solve",
      requestId: "req-cancel-1",
      blueprint: customBlueprint,
      catalog,
    });

    await runtime.handleMessage({
      type: "cancel",
      requestId: "req-cancel-1",
    });
    await solvePromise;

    expect(
      cancelMessages.some(
        (m) => m.type === "cancelled" && m.requestId === "req-cancel-1",
      ),
    ).toBe(true);
  });

  it("rend StudioShell, PromptPanel et StudioPage avec les deux modes IA et les 9 étapes du solveur", async () => {
    const ds = getDataSource();
    const [{ blueprint, world }, catalog] = await Promise.all([
      ds.getDemoWorld(),
      ds.getCatalogSnapshot(),
    ]);

    useStudioStore.getState().hydrateInitialData({
      blueprint,
      world,
      catalog,
    });

    // Mode copier-coller par défaut
    const copyPasteHtml = renderToStaticMarkup(
      <StudioShell
        initialBlueprint={blueprint}
        initialWorld={world}
        initialCatalog={catalog}
        disableWebGLCanvas
      />,
    );

    expect(copyPasteHtml).toContain("Studio Terraloom");
    expect(copyPasteHtml).toContain("Val de Brume");
    expect(copyPasteHtml).toContain("studio-mode-copy-paste-panel");
    for (const stage of SOLVER_STAGES) {
      expect(copyPasteHtml).toContain(`studio-stage-${stage}`);
    }

    // Bascule en mode clé API personnelle
    useStudioStore.getState().setAiMode("api_key");
    expect(useStudioStore.getState().aiMode).toBe("api_key");
    const apiKeyHtml = renderToStaticMarkup(
      <PromptPanel aiModeOverride={useStudioStore.getState().aiMode} />,
    );
    expect(apiKeyHtml).toContain("studio-mode-api-key-panel");
    expect(apiKeyHtml).toContain("localStorage");

    // Vérifie que la page serveur /studio se résout sans erreur
    const pageElement = await StudioPage();
    expect(pageElement).toBeTruthy();
  });
});
