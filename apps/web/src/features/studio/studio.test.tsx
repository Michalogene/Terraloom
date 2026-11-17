import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SOLVER_STAGES,
  WorldSolutionSchema,
  countInstances,
  type ExportTarget,
  type SolveProgress,
} from "@terraloom/contracts";
import StudioPage from "@/app/studio/page";
import { getDataSource } from "@/lib/data";
import { mockLlmBlueprintResponse } from "@/lib/engine";
import { BlueprintEditor } from "./BlueprintEditor";
import { ExportPanel } from "./ExportPanel";
import { IssueList } from "./IssueList";
import { PromptPanel } from "./PromptPanel";
import { StudioShell } from "./StudioShell";
import {
  buildZipArchive,
  computeCrc32,
  formatExportZipFilename,
  readZipArchive,
} from "./download";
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

describe("Studio G9 — Éditeur de blueprint et export", () => {
  beforeEach(() => {
    useStudioStore.getState().resetStudio();
  });

  it("édite le blueprint par formulaire et JSON, remonte les ContractIssue et affiche le rapport du solveur", async () => {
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

    // 1. Édition valide par formulaire (titre, archétype, saison)
    const validFormEdit = await useStudioStore
      .getState()
      .updateBlueprintFromForm((bp) => ({
        ...bp,
        title: "Hauts de Granit",
        terrain: { ...bp.terrain, archetype: "mountains" },
        climate: { ...bp.climate, season: "autumn" },
      }));

    expect(validFormEdit.ok).toBe(true);
    expect(useStudioStore.getState().blueprint?.title).toBe("Hauts de Granit");
    expect(useStudioStore.getState().blueprintJsonText).toContain(
      '"Hauts de Granit"',
    );
    expect(useStudioStore.getState().blueprintIssues).toEqual([]);

    // 2. Édition formulaire introduisant une erreur référentielle (kit absent du catalogue)
    const invalidKitEdit = await useStudioStore
      .getState()
      .updateBlueprintFromForm((bp) => ({
        ...bp,
        settlements: bp.settlements.map((s) => ({
          ...s,
          styleKitId: "kit.inexistant",
        })),
      }));

    expect(invalidKitEdit.ok).toBe(false);
    expect(invalidKitEdit.issues[0]?.code).toBe("unknown_catalog_id");
    expect(invalidKitEdit.issues[0]?.path).toBe("settlements[0].styleKitId");

    // Rendu de IssueList avec les ContractIssue + rapport du solveur (invariants & warnings)
    const issueHtml = renderToStaticMarkup(
      <IssueList
        issues={useStudioStore.getState().blueprintIssues}
        report={world.report}
      />,
    );
    expect(issueHtml).toContain("studio-contract-issues");
    expect(issueHtml).toContain("settlements[0].styleKitId");
    expect(issueHtml).toContain("unknown_catalog_id");
    expect(issueHtml).toContain("studio-invariant-no_overlap");
    expect(issueHtml).toContain("studio-invariant-roads_connected");
    expect(issueHtml).toContain("studio-report-warnings");
    expect(issueHtml).toContain("prefab-fallback");

    // 3. Correction par l'éditeur JSON brut
    const restoredJson = JSON.stringify(
      { ...blueprint, title: "Val Restauré", seed: 13579 },
      null,
      2,
    );
    const jsonApply = await useStudioStore
      .getState()
      .applyBlueprintJson(restoredJson);
    expect(jsonApply.ok).toBe(true);
    expect(useStudioStore.getState().blueprintIssues).toEqual([]);
    expect(useStudioStore.getState().blueprint?.title).toBe("Val Restauré");
    expect(useStudioStore.getState().seed).toBe(13579);

    // Rendu de BlueprintEditor en mode formulaire et en mode JSON
    const formEditorHtml = renderToStaticMarkup(
      <BlueprintEditor modeOverride="form" />,
    );
    expect(formEditorHtml).toContain("blueprint-form-panel");
    expect(formEditorHtml).toContain("Val Restauré");

    const jsonEditorHtml = renderToStaticMarkup(
      <BlueprintEditor modeOverride="json" />,
    );
    expect(jsonEditorHtml).toContain("blueprint-json-panel");
    expect(jsonEditorHtml).toContain("blueprint-json-textarea");
  });

  it("relance le solveur avec une nouvelle graine déterministe depuis le BlueprintEditor", async () => {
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

    const initialSeed = useStudioStore.getState().seed;
    const rerolledBp = useStudioStore.getState().rerollBlueprintSeed();
    expect(rerolledBp).not.toBeNull();
    expect(rerolledBp!.seed).not.toBe(initialSeed);
    expect(useStudioStore.getState().blueprint?.seed).toBe(rerolledBp!.seed);

    const job = startSolverWorkerJob({
      blueprint: rerolledBp!,
      catalog,
    });
    const outcome = await job.promise;
    expect(outcome.status).toBe("done");
    if (outcome.status === "done") {
      expect(outcome.world.seed).toBe(rerolledBp!.seed);
      expect(countInstances(outcome.world)).toBe(500);
    }
  });

  it("exporte le monde pour Godot, Unity et Unreal via getEngine().exporters[cible] et construit un zip valide", async () => {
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

    const targets: ExportTarget[] = ["godot", "unity", "unreal"];
    const decoder = new TextDecoder();

    for (const target of targets) {
      const result = await useStudioStore.getState().exportCurrentWorld({
        target,
        embedAssets: target === "unreal",
        autoDownload: false,
      });

      expect(result).not.toBeNull();
      expect(result!.target).toBe(target);
      expect(result!.filename).toBe(formatExportZipFilename(world, target));
      expect(result!.filename).toContain(`-${target}-seed-${world.seed}.tlw.zip`);
      expect(result!.files.length).toBeGreaterThanOrEqual(2);
      expect(result!.zipBytes.byteLength).toBeGreaterThan(100);

      // Vérifie l'intégrité de l'archive PKZIP et des sommes CRC-32 en la relisant
      const extracted = readZipArchive(result!.zipBytes);
      expect(extracted.map((f) => f.path)).toEqual(
        result!.files.map((f) => f.path),
      );

      const mockManifestEntry = extracted.find(
        (f) => f.path === "world.mock.json",
      );
      expect(mockManifestEntry).toBeDefined();
      const parsedSummary = JSON.parse(
        decoder.decode(mockManifestEntry!.data),
      ) as {
        mock: boolean;
        target: string;
        world: string;
        instances: number;
      };
      expect(parsedSummary.target).toBe(target);
      expect(parsedSummary.world).toBe(world.title);
      expect(parsedSummary.instances).toBe(500);

      // Vérifie la cohérence CRC-32 directe
      expect(computeCrc32(mockManifestEntry!.data)).toBeGreaterThan(0);
    }

    // Vérifie qu'une corruption d'octet dans le ZIP est détectée par CRC-32
    const sampleZip = buildZipArchive([
      { path: "test.txt", data: new TextEncoder().encode("Terraloom ZIP test") },
    ]);
    const corruptedZip = sampleZip.slice();
    corruptedZip[40] = (corruptedZip[40]! ^ 0xff) & 0xff;
    expect(() => readZipArchive(corruptedZip)).toThrow(/CRC-32/);

    // Vérifie le rendu du panneau ExportPanel avec le dernier résultat d'export
    const exportHtml = renderToStaticMarkup(<ExportPanel />);
    expect(exportHtml).toContain("studio-export-panel");
    expect(exportHtml).toContain("studio-export-result");
    expect(exportHtml).toContain("world.mock.json");
    expect(exportHtml).toContain("LISEZMOI.txt");
  });
});
