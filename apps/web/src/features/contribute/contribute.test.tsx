import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ContributePage from "@/app/contribute/page";
import ContributeTasksPage from "@/app/contribute/tasks/page";
import LeaderboardPage from "@/app/leaderboard/page";
import { getDataSource } from "@/lib/data";
import {
  BLENDER_FREEDOM_LEVELS,
  CliSetupGuide,
  ContributeOverview,
  ContributorProfileCard,
  LeaderboardView,
  TRUST_LEVEL_SPECS,
  TaskDetailPanel,
  TaskQueueBrowser,
  VALIDATION_GATES,
  buildCliCommand,
  buildContributorProfileSummary,
  buildEnrichedTaskDetail,
  computeReviewAverageScore,
  extractTaskQueueFacets,
  filterTasks,
  isZeroAiTask,
  loadContributeWorkspaceData,
  parseTaskPayload,
} from "./index";

describe("Contribuer G11 — Protocole CLI, file de tâches en direct, détail & revues, classement et profils", () => {
  it("génère les commandes du contributor-cli avec clés locales ou mode Rejeu G2 à 0 crédit IA", async () => {
    const ds = getDataSource();
    const taskTypes = await ds.listTaskTypes();

    // Mode standard (LLM + Blender avec Anthropic local)
    const fullSpec = buildCliCommand({
      capabilities: ["llm", "blender"],
      provider: "anthropic",
      taskTypeId: "asset.create",
    });
    expect(fullSpec.requiresAiKey).toBe(true);
    expect(fullSpec.fullScript).toContain("ANTHROPIC_API_KEY");
    expect(fullSpec.fullScript).toContain("JAMAIS envoyée à Terraloom");
    expect(fullSpec.runCommand).toContain("--capabilities llm,blender");
    expect(fullSpec.runCommand).toContain("--provider anthropic");
    expect(fullSpec.runCommand).toContain("--type asset.create");

    // Mode Rejeu déterministe G2 (Blender seul, aucun crédit ni clé IA)
    const replaySpec = buildCliCommand({
      capabilities: ["blender"],
      provider: "none",
      taskTypeId: "asset.verify.replay",
      once: true,
    });
    expect(replaySpec.requiresAiKey).toBe(false);
    expect(replaySpec.fullScript).not.toContain("API_KEY=");
    expect(replaySpec.runCommand).toContain("--capabilities blender");
    expect(replaySpec.runCommand).toContain("--type asset.verify.replay");
    expect(replaySpec.runCommand).toContain("--once");

    // Vérification des 3 niveaux de liberté et des 5 portes G0..G4
    expect(BLENDER_FREEDOM_LEVELS.map((l) => l.level)).toEqual(["A", "B", "C"]);
    expect(VALIDATION_GATES.map((g) => g.gate)).toEqual([
      "G0",
      "G1",
      "G2",
      "G3",
      "G4",
    ]);

    const cliHtml = renderToStaticMarkup(
      <CliSetupGuide taskTypes={taskTypes} />,
    );
    expect(cliHtml).toContain("cli-setup-guide");
    expect(cliHtml).toContain("cli-privacy-guarantee");
    expect(cliHtml).toContain("validation-gate-G1");
    expect(cliHtml).toContain("validation-gate-G2");
    expect(cliHtml).toContain("freedom-level-A");
  });

  it("filtre la file de micro-tâches et valide les charges utiles typées par TASK_PAYLOAD_SCHEMAS", async () => {
    const ds = getDataSource();
    const data = await loadContributeWorkspaceData(ds);

    const facets = extractTaskQueueFacets(data.tasks, data.taskTypes);
    expect(facets.statusCounts.queued).toBe(5);
    expect(facets.statusCounts.leased).toBe(1);
    expect(facets.statusCounts.submitted).toBe(1);
    expect(facets.statusCounts.accepted).toBe(3);
    expect(facets.statusCounts.rejected).toBe(1);
    expect(facets.statusCounts.dead).toBe(1);
    expect(facets.zeroAiCount).toBe(1);

    // Filtrage par statut queued (trié par priorité décroissante : 300, 300, 140, 100, 100)
    const queued = filterTasks(data.tasks, data.taskTypes, {
      status: "queued",
    });
    expect(queued).toHaveLength(5);
    expect(queued[0]?.priority).toBe(300);

    // Filtrage par famille "review"
    const reviewTasks = filterTasks(data.tasks, data.taskTypes, {
      kind: "review",
    });
    expect(reviewTasks).toHaveLength(3);
    expect(
      reviewTasks.every((t) =>
        [
          "asset.review.visual",
          "asset.verify.replay",
          "logic.review",
        ].includes(t.type_id),
      ),
    ).toBe(true);

    // Filtrage 0 crédit IA (Blender seul -> tâche #5 asset.verify.replay)
    const zeroAiTasks = filterTasks(data.tasks, data.taskTypes, {
      zeroAiOnly: true,
    });
    expect(zeroAiTasks).toHaveLength(1);
    expect(zeroAiTasks[0]?.type_id).toBe("asset.verify.replay");
    expect(isZeroAiTask(zeroAiTasks[0]!)).toBe(true);

    // Filtrage par origine "meta" (tâche #7 biome.author inventée par la méta-tâche #9)
    const metaSpawned = filterTasks(data.tasks, data.taskTypes, {
      origin: "meta",
    });
    expect(metaSpawned).toHaveLength(1);
    expect(metaSpawned[0]?.title).toContain("lande atlantique");
    expect(metaSpawned[0]?.depth).toBe(1);

    // Toutes les tâches de démonstration ont un payload valide selon TASK_PAYLOAD_SCHEMAS
    for (const task of data.tasks) {
      const parsed = parseTaskPayload(task);
      expect(parsed, `Payload invalide pour ${task.id} (${task.type_id})`).not.toBeNull();
      expect(parsed?.typeId).toBe(task.type_id);
    }
  });

  it("assemble le détail complet d'une tâche avec ses soumissions, artefacts G1 et revues par les pairs", async () => {
    const ds = getDataSource();
    const data = await loadContributeWorkspaceData(ds);

    // 1. Tâche #3 ("Module de mur à colombages 3 m", submitted -> soumission #201 en revue)
    const wallTask = data.tasks.find((t) =>
      t.title.includes("Module de mur à colombages 3 m") &&
      t.type_id === "asset.create",
    );
    expect(wallTask).toBeDefined();

    const wallDetail = buildEnrichedTaskDetail(
      wallTask!.id,
      data.tasks,
      data.taskTypes,
      data.submissions,
      data.reviews,
      data.profiles,
    );
    expect(wallDetail).not.toBeNull();
    expect(wallDetail!.submissions).toHaveLength(1);
    expect(wallDetail!.submissions[0]?.contributor?.handle).toBe("nodegraph");
    expect(wallDetail!.submissions[0]?.submission.artifacts).toHaveLength(2);
    expect(wallDetail!.submissions[0]?.submission.accept_votes).toBe(1);
    expect(wallDetail!.submissions[0]?.submission.quorum).toBe(2);

    const wallHtml = renderToStaticMarkup(
      <TaskDetailPanel detail={wallDetail!} />,
    );
    expect(wallHtml).toContain("Module de mur à colombages 3 m");
    expect(wallHtml).toContain("task-payload-asset-brief");
    expect(wallHtml).toContain("wall.edge.3m");
    expect(wallHtml).toContain("artifact-item-glb");
    expect(wallHtml).toContain("artifact-item-thumbnail");
    expect(wallHtml).toContain("claude-sonnet-5-5");
    expect(wallHtml).toContain("0 clé stockée");

    // 2. Tâche #8 ("Éclairage : orage imminent", accepted -> soumission #202 + revue #301 par @mira-voxel)
    const stormTask = data.tasks.find((t) => t.type_id === "lighting.author");
    expect(stormTask).toBeDefined();

    const stormDetail = buildEnrichedTaskDetail(
      stormTask!.id,
      data.tasks,
      data.taskTypes,
      data.submissions,
      data.reviews,
      data.profiles,
    );
    expect(stormDetail).not.toBeNull();
    expect(stormDetail!.submissions).toHaveLength(1);
    expect(stormDetail!.reviews).toHaveLength(1);
    expect(stormDetail!.reviews[0]?.reviewer?.handle).toBe("mira-voxel");
    expect(stormDetail!.reviews[0]?.averageScore).toBe(4.75);
    expect(
      computeReviewAverageScore({ plausibility: 4.5, coherence: 5 }),
    ).toBe(4.75);

    const stormHtml = renderToStaticMarkup(
      <TaskDetailPanel detail={stormDetail!} />,
    );
    expect(stormHtml).toContain("Orage imminent");
    expect(stormHtml).toContain("@mira-voxel");
    expect(stormHtml).toContain("Valeurs cohérentes avec un ciel d&#x27;orage");
  });

  it("construit le classement et la fiche profil détaillée d'un contributeur", async () => {
    const ds = getDataSource();
    const data = await loadContributeWorkspaceData(ds);

    expect(TRUST_LEVEL_SPECS).toHaveLength(4);

    // Profil #1 : @mira-voxel (Mainteneur N3)
    const mira = data.profiles.find((p) => p.handle === "mira-voxel")!;
    const miraSummary = buildContributorProfileSummary(
      mira,
      data.leaderboard,
      data.tasks,
      data.submissions,
      data.reviews,
      data.catalogItems,
    );

    expect(miraSummary.leaderboardEntry?.rank).toBe(1);
    expect(miraSummary.trustSpec.level).toBe(3);
    expect(miraSummary.acceptanceRatePercent).toBe(96);
    expect(miraSummary.authoredReviews).toHaveLength(1);
    expect(miraSummary.catalogItems.length).toBeGreaterThan(0);

    const profileHtml = renderToStaticMarkup(
      <ContributorProfileCard summary={miraSummary} />,
    );
    expect(profileHtml).toContain("contributor-profile-card");
    expect(profileHtml).toContain("@mira-voxel");
    expect(profileHtml).toContain("Mainteneur (N3)");
    expect(profileHtml).toContain("1840");

    // Profil avec bail actif : @saoirse (détient le bail de la tâche #2 "Banc de village en bois")
    const saoirse = data.profiles.find((p) => p.handle === "saoirse")!;
    const saoirseSummary = buildContributorProfileSummary(
      saoirse,
      data.leaderboard,
      data.tasks,
      data.submissions,
      data.reviews,
      data.catalogItems,
    );
    expect(saoirseSummary.leasedTasks).toHaveLength(1);
    expect(saoirseSummary.leasedTasks[0]?.title).toBe("Banc de village en bois");
  });

  it("rend ContributeOverview, TaskQueueBrowser, LeaderboardView et résout les pages serveur /contribute, /contribute/tasks et /leaderboard", async () => {
    const ds = getDataSource();
    const data = await loadContributeWorkspaceData(ds);

    const overviewHtml = renderToStaticMarkup(
      <ContributeOverview
        queueStats={data.queueStats}
        taskTypes={data.taskTypes}
        tasks={data.tasks}
        submissions={data.submissions}
        reviews={data.reviews}
        leaderboard={data.leaderboard}
        profiles={data.profiles}
      />,
    );
    expect(overviewHtml).toContain("contribute-overview");
    expect(overviewHtml).toContain("contribute-task-types-section");
    expect(overviewHtml).toContain("task-type-card-asset.create");
    expect(overviewHtml).toContain("task-type-card-asset.verify.replay");

    const queueHtml = renderToStaticMarkup(
      <TaskQueueBrowser
        queueStats={data.queueStats}
        tasks={data.tasks}
        taskTypes={data.taskTypes}
        submissions={data.submissions}
        reviews={data.reviews}
        profiles={data.profiles}
        initialFilter={{ status: "queued" }}
      />,
    );
    expect(queueHtml).toContain("task-queue-browser");
    expect(queueHtml).toContain("task-detail-panel");

    const leaderboardHtml = renderToStaticMarkup(
      <LeaderboardView
        leaderboard={data.leaderboard}
        profiles={data.profiles}
        tasks={data.tasks}
        submissions={data.submissions}
        reviews={data.reviews}
        catalogItems={data.catalogItems}
        initialSelectedHandle="quentin_b"
      />,
    );
    expect(leaderboardHtml).toContain("leaderboard-view");
    expect(leaderboardHtml).toContain("leaderboard-podium");
    expect(leaderboardHtml).toContain("data-profile-handle=\"quentin_b\"");

    // Pages serveur Next.js App Router
    const contributePageEl = await ContributePage();
    expect(contributePageEl).toBeTruthy();

    const tasksPageEl = await ContributeTasksPage({
      searchParams: Promise.resolve({
        status: "submitted",
        type: "asset.create",
      }),
    });
    expect(tasksPageEl).toBeTruthy();

    const leaderboardPageEl = await LeaderboardPage({
      searchParams: Promise.resolve({ handle: "mira-voxel" }),
    });
    expect(leaderboardPageEl).toBeTruthy();
  });
});
