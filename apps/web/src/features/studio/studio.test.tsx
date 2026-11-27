import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SOLVER_STAGES,
  WorldPackageManifestSchema,
  WorldSolutionSchema,
  countInstances,
  type CatalogSnapshot,
  type ExportTarget,
  type MapBlueprint,
  type SolveProgress,
  type WorldSolution,
} from "@terraloom/contracts";
import StudioPage from "@/app/studio/page";
import { createMockDataSource } from "@/lib/data";
import { getDemoBlueprint, simulateLlmBlueprintResponse as mockLlmBlueprintResponse } from "@/lib/demo-blueprint";
import { getEngine } from "@/lib/engine";
import { STARTER_FILES_ROUTE } from "@/lib/catalog/files";
import { loadCatalog } from "@/lib/catalog/loader";
import { starterFileResponse } from "@/lib/catalog/serve";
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
import { exportWorldToZip } from "./export-job";
import { startSolverWorkerJob, type SolverTransportFactory } from "./use-solver";

/** Résolution réduite : le vrai solveur, en un temps compatible avec des tests unitaires. */
const TEST_RESOLUTION = 129;
const SOLVE_TIMEOUT_MS = 60_000;

/** Le monde de démonstration, calculé une fois par le vrai solveur sur le catalogue de départ. */
let solvedDemo: Promise<{ blueprint: MapBlueprint; world: WorldSolution; catalog: CatalogSnapshot }> | null = null;
function solveDemo() {
  solvedDemo ??= (async () => {
    const blueprint = getDemoBlueprint();
    const { catalog } = await loadCatalog();
    const world = await getEngine().solver.solve(blueprint, catalog, { terrainResolution: TEST_RESOLUTION });
    return { blueprint, world, catalog };
  })();
  return solvedDemo;
}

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
    expect(built.user).toContain("2048");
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
        status: "completed",
        output: [{ type: "message", content: [{ type: "output_text", text: expectedJson }] }],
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

  it("affiche les remarques non bloquantes du kit sans invalider le blueprint", async () => {
    const request = useStudioStore.getState().getRequest();
    const reply = JSON.parse(mockLlmBlueprintResponse(request));
    reply.cleInventee = true;
    const result = await useStudioStore
      .getState()
      .parseAuthoringResponse(`Voici le blueprint :\n\`\`\`json\n${JSON.stringify(reply)}\n\`\`\``);
    expect(result.ok).toBe(true);

    const state = useStudioStore.getState();
    expect(state.parseIssues).toEqual([]);
    expect(state.blueprintIssues).toEqual([]);
    expect(state.parseWarnings.map((w) => w.code)).toContain("unknown_key");
    const html = renderToStaticMarkup(
      <IssueList issues={state.parseIssues} warnings={state.parseWarnings} />,
    );
    expect(html).toContain("studio-authoring-warnings");
    expect(html).toContain("cleInventee");
    expect(html).not.toContain("Contrat invalide");

    // Une édition manuelle remplace la réponse : ses remarques ne valent plus.
    await useStudioStore.getState().applyBlueprintJson();
    expect(useStudioStore.getState().parseWarnings).toEqual([]);
  });

  it("exécute solver.solve dans le Worker avec progression sur les 9 étapes et supporte l'annulation", async () => {
    const blueprint = getDemoBlueprint();
    const { catalog } = await loadCatalog();

    const stagesSeen: SolveProgress[] = [];
    const customBlueprint = { ...blueprint, seed: 777888, title: "Val Test Worker" };

    const job = startSolverWorkerJob({
      blueprint: customBlueprint,
      catalog,
      terrainResolution: TEST_RESOLUTION,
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
    expect(outcome.world.solver).toEqual({
      name: getEngine().solver.name,
      version: getEngine().solver.version,
    });
    expect(outcome.world.terrain.resolution).toBe(TEST_RESOLUTION);
    expect(outcome.world.report.invariants.filter((i) => !i.passed)).toEqual([]);
    expect(countInstances(outcome.world)).toBeGreaterThan(1000);

    // Mêmes entrées => mêmes octets, quel que soit l'appelant
    const again = await getEngine().solver.solve(customBlueprint, catalog, {
      terrainResolution: TEST_RESOLUTION,
    });
    expect(again.terrain.heights).toEqual(outcome.world.terrain.heights);
    expect(again.instances.map((b) => [b.assetId, b.transforms])).toEqual(
      outcome.world.instances.map((b) => [b.assetId, b.transforms]),
    );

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
    expect(cancelMessages.some((m) => m.type === "complete")).toBe(false);
  }, SOLVE_TIMEOUT_MS);

  it("renvoie une erreur lisible quand le blueprint est refusé par le solveur", async () => {
    const { catalog } = await loadCatalog();
    const blueprint = getDemoBlueprint();
    const job = startSolverWorkerJob({
      blueprint: { ...blueprint, world: { ...blueprint.world, sizeM: -5 } },
      catalog,
    });
    const outcome = await job.promise;
    expect(outcome.status).toBe("error");
    if (outcome.status === "error") expect(outcome.message).toContain("world.sizeM");
  });

  it("rend StudioShell, PromptPanel et StudioPage avec les deux modes IA et les 9 étapes du solveur", async () => {
    const { blueprint, world, catalog } = await solveDemo();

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
    const pageElement = StudioPage();
    expect(pageElement).toBeTruthy();
    // La page n'embarque ni monde ni catalogue : tout est lu et calculé dans le navigateur.
    expect(Object.keys(pageElement.props as object)).toEqual(["initialBlueprint"]);

    // Avant le premier calcul, la coquille annonce l'attente au lieu d'un monde simulé.
    useStudioStore.getState().resetStudio();
    const pendingHtml = renderToStaticMarkup(
      <StudioShell initialBlueprint={blueprint} disableWebGLCanvas />,
    );
    expect(pendingHtml).toContain("studio-viewer-pending");
    expect(pendingHtml).not.toContain("mock-solver");
  }, SOLVE_TIMEOUT_MS);

  it("signale la provenance du catalogue et la réponse d'IA simulée", async () => {
    await useStudioStore.getState().ensureCatalog();
    expect(useStudioStore.getState().catalogOrigin).toBe("starter");
    expect(useStudioStore.getState().catalogNotice).toBeNull();
    expect(renderToStaticMarkup(<PromptPanel />)).toMatch(/réponse d(&#x27;|’)IA simulée/);
  });
});

describe("Studio G9 — Éditeur de blueprint et export", () => {
  beforeEach(() => {
    useStudioStore.getState().resetStudio();
  });

  it("édite le blueprint par formulaire et JSON, remonte les ContractIssue et affiche le rapport du solveur", async () => {
    const { blueprint, world, catalog } = await solveDemo();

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
    expect(world.report.warnings.length).toBeGreaterThan(0);
    for (const warning of world.report.warnings) {
      expect(issueHtml).toContain(warning.code);
    }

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
  }, SOLVE_TIMEOUT_MS);

  it("relance le solveur avec une nouvelle graine déterministe depuis le BlueprintEditor", async () => {
    const { blueprint, world, catalog } = await solveDemo();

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
      terrainResolution: TEST_RESOLUTION,
    });
    const outcome = await job.promise;
    expect(outcome.status).toBe("done");
    if (outcome.status === "done") {
      expect(outcome.world.seed).toBe(rerolledBp!.seed);
      expect(outcome.world.report.invariants.filter((i) => !i.passed)).toEqual([]);
      // Une autre graine donne un autre relief.
      expect(outcome.world.terrain.heights).not.toEqual(world.terrain.heights);
    }
  }, SOLVE_TIMEOUT_MS);

  it("exporte le monde pour Godot, Unity et Unreal via getEngine().exporters[cible] et construit un zip valide", async () => {
    const { blueprint, world, catalog } = await solveDemo();

    useStudioStore.getState().hydrateInitialData({
      blueprint,
      world,
      catalog,
    });

    const targets: ExportTarget[] = ["godot", "unity", "unreal"];
    const decoder = new TextDecoder();

    // Unreal embarque les fichiers du socle, téléchargés depuis le site : la vraie route les sert ici.
    const realFetch = globalThis.fetch;
    vi.stubGlobal("location", { origin: "http://terraloom.test" });
    vi.stubGlobal("fetch", (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin === "http://terraloom.test" && url.pathname.startsWith(`${STARTER_FILES_ROUTE}/`)) {
        return starterFileResponse(url.pathname.slice(STARTER_FILES_ROUTE.length + 1).split("/"));
      }
      return realFetch(input, init);
    }) as typeof fetch);
    try {
      for (const target of targets) {
        const result = await useStudioStore.getState().exportCurrentWorld({
          target,
          embedAssets: target === "unreal",
          autoDownload: false,
        });

        expect(result).not.toBeNull();
        expect(result!.target).toBe(target);
        expect(result!.filename).toBe(formatExportZipFilename(world, target));
        expect(result!.filename).toContain(`-${target}-seed-${world.seed}.tlw`);
        expect(result!.files.length).toBeGreaterThanOrEqual(2);
        expect(result!.zipBytes.byteLength).toBeGreaterThan(100);

        // Vérifie l'intégrité de l'archive PKZIP et des sommes CRC-32 en la relisant
        const extracted = readZipArchive(result!.zipBytes);
        expect(extracted.map((f) => f.path)).toEqual(
          result!.files.map((f) => f.path),
        );

        // Le World Package est le vrai : manifeste conforme au contrat, tampons intacts
        const manifestFile = extracted.find((f) => f.path === "world.json");
        expect(manifestFile).toBeDefined();
        const manifest = WorldPackageManifestSchema.parse(
          JSON.parse(decoder.decode(manifestFile!.data)),
        );
        expect(manifest.world.title).toBe(world.title);
        expect(manifest.world.seed).toBe(world.seed);
        const heights = extracted.find((f) => f.path === "terrain/height.r16");
        expect(heights!.data.byteLength).toBe(2 * TEST_RESOLUTION ** 2);
        expect(extracted.some((f) => f.path.startsWith("instances/chunk_"))).toBe(true);
        expect(computeCrc32(manifestFile!.data)).toBeGreaterThan(0);

        // L'archive Unreal contient les fichiers du socle, servis par la route du site.
        if (target === "unreal") expect(extracted.some((f) => f.path.startsWith("assets/"))).toBe(true);

        // Nom attendu par les importeurs : un greffon Godot ou Unity ne reconnaît que « .tlw »
        expect(result!.filename).toMatch(/^[a-z0-9._-]+\.tlw$/);
      }
    } finally {
      vi.unstubAllGlobals();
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
    expect(exportHtml).toContain("world.json");
    expect(exportHtml).toContain("LISEZMOI.txt");
  }, SOLVE_TIMEOUT_MS);

  it("écrit l'archive dans le Worker : mêmes octets que l'exporteur, archive transférée, monde intact", async () => {
    const { world } = await solveDemo();
    const before = world.terrain.heights.slice();
    const sent: string[] = [];
    let transferred: Transferable[] | undefined;
    const spyTransport: SolverTransportFactory = (onMessage) => {
      const runtime = createSolverWorkerRuntime((msg, transfer) => {
        if (msg.type === "exported") transferred = transfer;
        onMessage(msg);
      });
      return {
        send: (msg) => {
          sent.push(msg.type);
          void runtime.handleMessage(msg);
        },
        dispose: () => runtime.dispose(),
      };
    };
    const result = await exportWorldToZip(world, "godot", {
      embedAssets: false,
      autoDownload: false,
      transportFactory: spyTransport,
    });
    expect(sent).toEqual(["export"]);
    expect(transferred).toEqual([result.zipBytes.buffer]);
    const direct = await getEngine().exporters.godot.export(world, { embedAssets: false });
    expect(Buffer.compare(Buffer.from(result.zipBytes), Buffer.from(buildZipArchive(direct)))).toBe(0);
    expect(result.files).toEqual(direct.map((f) => ({ path: f.path, byteLength: f.data.byteLength })));
    expect(result.totalUncompressedBytes).toBe(direct.reduce((n, f) => n + f.data.byteLength, 0));
    expect(world.terrain.heights).toEqual(before);

    // Échec dans le Worker : message lisible. Annulation : le Worker est arrêté.
    await expect(
      exportWorldToZip({ ...world, contractsVersion: "9.0.0" as never }, "godot", {
        embedAssets: false,
        autoDownload: false,
        transportFactory: spyTransport,
      }),
    ).rejects.toThrow(/contrats|version/i);
    const controller = new AbortController();
    let disposed = false;
    const pending = exportWorldToZip(world, "godot", {
      embedAssets: false,
      autoDownload: false,
      signal: controller.signal,
      transportFactory: () => ({ send: () => {}, dispose: () => (disposed = true) }),
    });
    controller.abort();
    await expect(pending).rejects.toThrow("annulé");
    expect(disposed).toBe(true);
  }, SOLVE_TIMEOUT_MS);

  it("exporte le monde demandé (fiche d'une map), pas celui resté ouvert dans le Studio", async () => {
    const { blueprint, world, catalog } = await solveDemo();
    useStudioStore.getState().hydrateInitialData({ blueprint, world, catalog });
    const { world: other } = await createMockDataSource().getDemoWorld();
    const result = await useStudioStore.getState().exportCurrentWorld({
      target: "generic",
      autoDownload: false,
      world: { ...other, id: "autre-monde" },
    });
    expect(result!.filename).toContain("autre-monde");
    expect(await useStudioStore.getState().exportCurrentWorld({ world: null, autoDownload: false })).toBeNull();
  }, SOLVE_TIMEOUT_MS);
});
