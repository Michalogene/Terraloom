/**
 * C15 — boucle de tâches contre un faux Supabase (sémantique SQL des quatre RPC) en temps virtuel.
 * La concurrence RÉELLE de claim_task (deux CLI sur un vrai projet) n'est pas éprouvée ici.
 */
import { describe, expect, it } from "vitest";
import { MOCK_TASK_TYPES, mockUuid } from "@terraloom/contracts/mocks";
import type { TaskRow, TaskTypeId, TaskTypeRow } from "@terraloom/contracts";
import { claimableTypes, DEFAULT_LOOP_TIMING, jsonProblem, runTaskLoop, systemClock } from "../src/loop";
import type { Clock, ExecutorRegistry, LoopEvent, LoopOptions, TaskExecutor, TaskOutcome } from "../src/loop";
import { createSecretGuard } from "../src/secrets";
import { createTaskApi } from "../src/supabase";
import { createFakeSupabase, createVirtualClock } from "./fake-supabase";
import type { FakeSupabase, VirtualClock } from "./fake-supabase";

const ME = mockUuid(105);
const OTHER = mockUuid(104);
const FAKE_ANTHROPIC_KEY = `sk-ant-api03-${"Zq7".repeat(16)}`;

const materialResult = { item: { id: "roof.slate", title: "Ardoise de toiture" } };
const modelInfo = { provider: "test", model: "faux-modele", inputTokens: 12, outputTokens: 34 };
const submitNow: TaskExecutor = async () => ({ kind: "submit", result: materialResult, modelInfo });

function typesWithLease(seconds: Partial<Record<TaskTypeId, number>>): TaskTypeRow[] {
  return MOCK_TASK_TYPES.map((t) => ({ ...t, lease_seconds: seconds[t.id] ?? t.lease_seconds }));
}

interface Setup {
  clock: VirtualClock;
  fake: FakeSupabase;
  events: LoopEvent[];
  run(options: Partial<LoopOptions>): Promise<Awaited<ReturnType<typeof runTaskLoop>>>;
  start: number;
}

function setup(opts: { trust?: number; leases?: Partial<Record<TaskTypeId, number>>; serverClock?: (c: VirtualClock) => Clock } = {}): Setup {
  const clock = createVirtualClock();
  const fake = createFakeSupabase(opts.serverClock ? opts.serverClock(clock) : clock, {
    taskTypes: typesWithLease(opts.leases ?? {}),
    profiles: [
      { id: ME, trust_level: opts.trust ?? 0 },
      { id: OTHER, trust_level: 3 },
    ],
  });
  const events: LoopEvent[] = [];
  const start = clock.now();
  return {
    clock,
    fake,
    events,
    start,
    run: (options) =>
      clock.drive(
        runTaskLoop({
          api: createTaskApi(fake.client(ME)),
          executors: { "material.define": submitNow },
          capabilities: ["llm", "vision", "blender"],
          clock,
          random: () => 0.5,
          onEvent: (e) => events.push(e),
          ...options,
        }),
      ),
  };
}

const types = (events: LoopEvent[]) => events.map((e) => e.type);
const sleepThen = (clock: Clock, ms: number, signal: AbortSignal, outcome: TaskOutcome): Promise<TaskOutcome> =>
  clock.sleep(ms, signal).then(() => {
    if (signal.aborted) throw new Error("interrompu");
    return outcome;
  });

// =====================================================================================

describe("boucle de tâches — chemin nominal", () => {
  it("réclame par priorité, exécute, soumet, puis s'arrête sur file vide (--once)", async () => {
    const s = setup();
    const low = s.fake.addTask({ type_id: "material.define", priority: 100 });
    const high = s.fake.addTask({ type_id: "material.define", priority: 300 });
    const mid = s.fake.addTask({ type_id: "material.define", priority: 200 });
    const summary = await s.run({ exitWhenIdle: true });

    expect(summary).toMatchObject({ stopReason: "idle", processed: 3, submitted: 3, released: 0, failed: 0, lost: 0, uncertain: 0 });
    expect(summary.submissions.map((x) => x.taskId)).toEqual([high.id, mid.id, low.id]);
    for (const t of [low, high, mid]) expect(s.fake.tasks.get(t.id)?.status).toBe("submitted");
    expect(s.fake.submissions.map((x) => x.contributor_id)).toEqual([ME, ME, ME]);
    expect(s.fake.submissions[0]?.model_info).toEqual(modelInfo);
    expect(s.fake.submissions[0]?.result).toEqual(materialResult);
    // Protocole exact : capacités déclarées et types explicitement listés, jamais « tous ».
    expect(s.fake.callsOf("claim_task")[0]?.args).toEqual({ p_capabilities: ["llm", "vision", "blender"], p_type_ids: ["material.define"] });
    expect(s.fake.callsOf("submit_task")[0]?.args).toEqual({
      p_task_id: high.id,
      p_result: materialResult,
      p_artifacts: [],
      p_client_report: null,
      p_model_info: modelInfo,
    });
    expect(types(s.events)[0]).toBe("start");
    expect(types(s.events).at(-1)).toBe("stopped");
    expect(s.clock.pending()).toBe(0);
  });

  it("ne réclame que les types qui ont un exécuteur, restreints à la sélection", async () => {
    expect(claimableTypes({ "material.define": submitNow, "biome.author": submitNow }, null)).toEqual(["material.define", "biome.author"]);
    expect(claimableTypes({ "material.define": submitNow, "biome.author": submitNow }, ["biome.author", "asset.create"])).toEqual(["biome.author"]);
    const s = setup();
    await s.run({ executors: { "material.define": submitNow, "biome.author": submitNow }, typeIds: ["biome.author", "asset.create"], exitWhenIdle: true });
    expect(s.fake.callsOf("claim_task")[0]?.args.p_type_ids).toEqual(["biome.author"]);
  });

  it("sans exécuteur pour la sélection, ne contacte même pas le serveur", async () => {
    const s = setup();
    s.fake.addTask({ type_id: "material.define" });
    const summary = await s.run({ executors: {}, exitWhenIdle: true });
    expect(summary.stopReason).toBe("no_executor");
    expect(s.fake.calls).toHaveLength(0);
  });

  it("s'arrête après --max-tasks tâches", async () => {
    const s = setup();
    for (let i = 0; i < 3; i++) s.fake.addTask({ type_id: "material.define" });
    const summary = await s.run({ maxTasks: 2 });
    expect(summary).toMatchObject({ stopReason: "max_tasks", processed: 2, submitted: 2 });
    expect([...s.fake.tasks.values()].filter((t) => t.status === "queued")).toHaveLength(1);
  });

  it("file vide : attente croissante plafonnée, remise à zéro après une tâche", async () => {
    const s = setup();
    const ctl = new AbortController();
    // Une tâche arrive après 4 files vides (15 + 30 + 60 + 120 s = 225 s).
    s.clock.at(s.start + 200_000, () => void s.fake.addTask({ type_id: "material.define" }));
    s.clock.at(s.start + 2_000_000, () => ctl.abort());
    await s.run({ signal: ctl.signal });
    const idle = s.events.flatMap((e) => (e.type === "idle" ? [e.sleepMs] : []));
    expect(idle.slice(0, 5)).toEqual([15_000, 30_000, 60_000, 120_000, 15_000]);
    expect(Math.max(...idle)).toBeLessThanOrEqual(DEFAULT_LOOP_TIMING.idleMaxMs);
    expect(idle).toContain(DEFAULT_LOOP_TIMING.idleMaxMs);
  });
});

// =====================================================================================

describe("boucle de tâches — bail et battements de cœur", () => {
  it("prolonge le bail pendant un long travail : il n'expire jamais et personne ne le prend", async () => {
    const s = setup({ leases: { "material.define": 60 } });
    const task = s.fake.addTask({ type_id: "material.define" });
    const thief = createTaskApi(s.fake.client(OTHER));
    const stolen: Array<TaskRow | null> = [];
    for (const t of [70_000, 130_000, 190_000]) s.clock.at(s.start + t, () => void thief.claim(["llm"], null).then((r) => stolen.push(r)));

    const summary = await s.run({
      executors: { "material.define": (ctx) => sleepThen(s.clock, 200_000, ctx.signal, { kind: "submit", result: materialResult }) },
      exitWhenIdle: true,
    });
    expect(summary).toMatchObject({ submitted: 1, lost: 0 });
    expect(stolen).toEqual([null, null, null]);
    const beats = s.fake.callsOf("heartbeat_task").map((c) => c.atMs - s.start);
    // Un tiers de la durée du bail (60 s), mesuré sur les horodatages du serveur.
    expect(beats).toEqual([20_000, 40_000, 60_000, 80_000, 100_000, 120_000, 140_000, 160_000, 180_000]);
    expect(s.fake.callsOf("heartbeat_task").every((c) => c.args.p_task_id === task.id)).toBe(true);
    const claimed = s.events.find((e) => e.type === "claimed");
    expect(claimed && claimed.type === "claimed" && claimed.leaseMs).toBe(60_000);
    // Aucun battement de cœur après la soumission.
    const submitAt = (s.fake.callsOf("submit_task")[0]?.atMs ?? 0) - s.start;
    expect(Math.max(...beats)).toBeLessThan(submitAt);
  });

  it("mesure la durée du bail sur l'horloge du serveur, même décalée d'une heure", async () => {
    const s = setup({ leases: { "material.define": 60 }, serverClock: (c) => ({ now: () => c.now() + 3_600_000, sleep: c.sleep }) });
    s.fake.addTask({ type_id: "material.define" });
    await s.run({ executors: { "material.define": (ctx) => sleepThen(s.clock, 45_000, ctx.signal, { kind: "submit", result: materialResult }) }, exitWhenIdle: true });
    const claimed = s.events.find((e) => e.type === "claimed");
    expect(claimed && claimed.type === "claimed" && claimed.leaseMs).toBe(60_000);
    // Les appels sont horodatés par le faux serveur, sur SON horloge (une heure d'avance).
    expect(s.fake.callsOf("heartbeat_task").map((c) => c.atMs - 3_600_000 - s.start)).toEqual([20_000, 40_000]);
  });

  it("borne l'intervalle des battements de cœur (5 s à 5 min)", async () => {
    const long = setup({ leases: { "material.define": 1800 } });
    long.fake.addTask({ type_id: "material.define" });
    await long.run({ executors: { "material.define": (ctx) => sleepThen(long.clock, 700_000, ctx.signal, { kind: "submit", result: materialResult }) }, exitWhenIdle: true });
    expect(long.fake.callsOf("heartbeat_task").map((c) => c.atMs - long.start)).toEqual([300_000, 600_000]);

    const short = setup({ leases: { "material.define": 6 } });
    short.fake.addTask({ type_id: "material.define" });
    await short.run({ executors: { "material.define": (ctx) => sleepThen(short.clock, 12_000, ctx.signal, { kind: "submit", result: materialResult }) }, exitWhenIdle: true });
    expect(short.fake.callsOf("heartbeat_task").map((c) => c.atMs - short.start)).toEqual([5_000, 10_000]);
  });

  it("battement de cœur en panne réseau : nouveaux essais rapprochés, travail poursuivi", async () => {
    const s = setup({ leases: { "material.define": 60 } });
    s.fake.addTask({ type_id: "material.define" });
    s.fake.inject("heartbeat_task", { kind: "network_before" }, { kind: "network_before" });
    const summary = await s.run({
      executors: { "material.define": (ctx) => sleepThen(s.clock, 50_000, ctx.signal, { kind: "submit", result: materialResult }) },
      exitWhenIdle: true,
    });
    expect(summary.submitted).toBe(1);
    // 20 s (échec) -> +5 s (échec) -> +10 s (réussi) -> +20 s.
    expect(s.fake.callsOf("heartbeat_task").map((c) => c.atMs - s.start)).toEqual([20_000, 25_000, 35_000]);
    expect(types(s.events).filter((t) => t === "heartbeat_failed")).toHaveLength(2);
  });

  it("bail perdu : l'exécution est interrompue et rien n'est soumis", async () => {
    const s = setup({ leases: { "material.define": 30 } });
    const task = s.fake.addTask({ type_id: "material.define" });
    // Les prolongations échouent (réseau) : le bail expire à 30 s et un autre contributeur le prend à 32 s.
    s.fake.inject("heartbeat_task", { kind: "network_before" }, { kind: "network_before" }, { kind: "network_before" });
    const thief = createTaskApi(s.fake.client(OTHER));
    let stolen: TaskRow | null = null;
    s.clock.at(s.start + 32_000, () => void thief.claim(["llm"], null).then((r) => (stolen = r)));
    let sawAbort = false;
    const summary = await s.run({
      executors: {
        "material.define": async (ctx) => {
          await s.clock.sleep(120_000, ctx.signal);
          sawAbort = ctx.signal.aborted;
          return { kind: "submit", result: materialResult };
        },
      },
      exitWhenIdle: true,
    });
    expect(stolen).not.toBeNull();
    expect((stolen as TaskRow | null)?.id).toBe(task.id);
    expect(sawAbort).toBe(true);
    expect(summary).toMatchObject({ lost: 1, submitted: 0, stopReason: "idle" });
    expect(s.fake.callsOf("submit_task")).toHaveLength(0);
    expect(s.fake.callsOf("release_task")).toHaveLength(0);
    expect(s.fake.tasks.get(task.id)?.lease_owner).toBe(OTHER);
    expect(types(s.events)).toContain("lease_lost");
  });

  it("session révoquée pendant le travail : arrêt « auth », sans soumission", async () => {
    const s = setup({ leases: { "material.define": 60 } });
    s.fake.addTask({ type_id: "material.define" });
    s.fake.inject("heartbeat_task", { kind: "error", code: "PGRST303", message: "JWT expired", status: 401 });
    const summary = await s.run({
      executors: { "material.define": (ctx) => sleepThen(s.clock, 120_000, ctx.signal, { kind: "submit", result: materialResult }) },
    });
    expect(summary.stopReason).toBe("auth");
    expect(summary.message).toMatch(/JWT expired/);
    expect(s.fake.callsOf("submit_task")).toHaveLength(0);
  });
});

// =====================================================================================

describe("boucle de tâches — arrêt propre (Ctrl+C)", () => {
  it("pendant l'exécution : interrompt l'exécuteur et RELÂCHE le bail sans pénalité", async () => {
    const s = setup();
    const task = s.fake.addTask({ type_id: "material.define" });
    const ctl = new AbortController();
    s.clock.at(s.start + 50_000, () => ctl.abort());
    const summary = await s.run({
      signal: ctl.signal,
      executors: { "material.define": (ctx) => sleepThen(s.clock, 600_000, ctx.signal, { kind: "submit", result: materialResult }) },
    });
    expect(summary.stopReason).toBe("aborted");
    expect(s.fake.callsOf("release_task").map((c) => [c.args.p_task_id, c.atMs - s.start])).toEqual([[task.id, 50_000]]);
    expect(s.fake.callsOf("submit_task")).toHaveLength(0);
    const after = s.fake.tasks.get(task.id) as TaskRow;
    expect(after).toMatchObject({ status: "queued", lease_owner: null, attempts: 0 });
    expect(s.clock.pending()).toBe(0);
  });

  it("pendant l'attente d'une file vide : s'arrête aussitôt", async () => {
    const s = setup();
    const ctl = new AbortController();
    s.clock.at(s.start + 5_000, () => ctl.abort());
    const summary = await s.run({ signal: ctl.signal });
    expect(summary.stopReason).toBe("aborted");
    expect(s.clock.now() - s.start).toBe(5_000);
    expect(s.fake.callsOf("claim_task")).toHaveLength(1);
    expect(s.clock.pending()).toBe(0);
  });

  it("déjà interrompu au démarrage : aucune requête", async () => {
    const s = setup();
    s.fake.addTask({ type_id: "material.define" });
    const ctl = new AbortController();
    ctl.abort();
    const summary = await s.run({ signal: ctl.signal });
    expect(summary.stopReason).toBe("aborted");
    expect(s.fake.calls).toHaveLength(0);
  });

  it("pendant la soumission : la laisse aboutir, puis s'arrête", async () => {
    const s = setup();
    s.fake.addTask({ type_id: "material.define" });
    s.fake.addTask({ type_id: "material.define" });
    s.fake.inject("submit_task", { kind: "latency", ms: 5_000 });
    const ctl = new AbortController();
    s.clock.at(s.start + 1_000, () => ctl.abort());
    const summary = await s.run({ signal: ctl.signal });
    expect(summary).toMatchObject({ stopReason: "aborted", submitted: 1 });
    expect(s.fake.callsOf("release_task")).toHaveLength(0);
    expect(s.fake.callsOf("claim_task")).toHaveLength(1);
  });

  it("un exécuteur qui ignore l'interruption est abandonné après le délai de grâce", async () => {
    const s = setup();
    const task = s.fake.addTask({ type_id: "material.define" });
    const ctl = new AbortController();
    s.clock.at(s.start + 10_000, () => ctl.abort());
    const summary = await s.run({ signal: ctl.signal, executors: { "material.define": () => new Promise<TaskOutcome>(() => undefined) } });
    expect(summary.stopReason).toBe("aborted");
    expect(types(s.events)).toContain("executor_abandoned");
    expect(s.fake.callsOf("release_task").map((c) => c.atMs - s.start)).toEqual([10_000 + DEFAULT_LOOP_TIMING.abortGraceMs]);
    expect(s.fake.tasks.get(task.id)?.status).toBe("queued");
  });
});

// =====================================================================================

describe("boucle de tâches — échecs d'exécution", () => {
  it("un exécuteur qui lève : bail rendu, tâche jamais retentée en boucle, la file continue", async () => {
    const s = setup();
    const broken = s.fake.addTask({ type_id: "material.define", priority: 500, title: "Tâche cassée" });
    const fine = s.fake.addTask({ type_id: "material.define", priority: 100 });
    // Un autre contributeur finit par prendre la tâche cassée : la nôtre devient accessible.
    s.clock.at(s.start + 20_000, () => void createTaskApi(s.fake.client(OTHER)).claim(["llm"], null));
    let brokenRuns = 0;
    const summary = await s.run({
      executors: {
        "material.define": async (ctx) => {
          if (ctx.task.id === broken.id) {
            brokenRuns++;
            throw new Error(`le générateur a échoué (clé ${FAKE_ANTHROPIC_KEY} dans le message)`);
          }
          return { kind: "submit", result: materialResult };
        },
      },
      guard: createSecretGuard({ ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY }),
      exitWhenIdle: false,
      maxTasks: 2,
    });
    expect(brokenRuns).toBe(1);
    expect(summary).toMatchObject({ stopReason: "max_tasks", failed: 1, submitted: 1 });
    expect(summary.submissions.map((x) => x.taskId)).toEqual([fine.id]);
    expect(types(s.events)).toContain("skipped_repeat");
    // Le message d'erreur est masqué avant d'être émis.
    expect(JSON.stringify(s.events)).not.toContain(FAKE_ANTHROPIC_KEY);
    const failed = s.events.find((e) => e.type === "execution_failed");
    expect(failed && failed.type === "execution_failed" && failed.message).toContain("[masqué:ANTHROPIC_API_KEY]");
  });

  it("niveau ≥ 1 : passe outre une tâche déjà essayée en tête de file, sans pénalité pour elle", async () => {
    const s = setup({ trust: 2 });
    const broken = s.fake.addTask({ type_id: "material.define", priority: 900 });
    const fine = s.fake.addTask({ type_id: "material.define", priority: 100 });
    const summary = await s.run({
      executors: {
        "material.define": async (ctx) => {
          if (ctx.task.id === broken.id) throw new Error("recette impossible");
          return { kind: "submit", result: materialResult };
        },
      },
      maxTasks: 2,
    });
    expect(summary).toMatchObject({ stopReason: "max_tasks", failed: 1, submitted: 1 });
    expect(summary.submissions.map((x) => x.taskId)).toEqual([fine.id]);
    // La tâche cassée a été gardée le temps d'atteindre la suivante, puis rendue : essais intacts.
    expect(s.fake.tasks.get(broken.id)).toMatchObject({ status: "queued", attempts: 0, lease_owner: null });
    expect(s.fake.callsOf("claim_task")).toHaveLength(3);
  });

  it("un arrêt pendant qu'une tâche déjà essayée est gardée la rend", async () => {
    const s = setup({ trust: 2 });
    const broken = s.fake.addTask({ type_id: "material.define", priority: 900 });
    s.fake.addTask({ type_id: "material.define", priority: 100 });
    const summary = await s.run({
      executors: {
        "material.define": async () => {
          // La 1re réclamation suivante passe normalement (tâche cassée gardée), la 2de est refusée.
          s.fake.inject("claim_task", { kind: "latency", ms: 0 }, { kind: "error", code: "PGRST301", message: "JWT expired", status: 401 });
          throw new Error("recette impossible");
        },
      },
    });
    expect(summary.stopReason).toBe("auth");
    expect(s.fake.tasks.get(broken.id)).toMatchObject({ status: "queued", lease_owner: null, attempts: 0 });
  });

  it("avec --once, une tâche déjà rendue seule en file termine la boucle", async () => {
    const s = setup();
    s.fake.addTask({ type_id: "material.define" });
    const summary = await s.run({ executors: { "material.define": async () => ({ kind: "release", reason: "brief impossible" }) }, exitWhenIdle: true });
    expect(summary).toMatchObject({ stopReason: "idle", released: 1, failed: 0 });
    expect(s.fake.callsOf("release_task")).toHaveLength(2);
    const released = s.events.find((e) => e.type === "released");
    expect(released && released.type === "released" && released.reason).toBe("brief impossible");
  });

  it("s'arrête après le nombre maximal d'échecs consécutifs, chaque tâche essayée une seule fois", async () => {
    // Niveau 3 : assez de baux pour garder les tâches déjà essayées et atteindre les suivantes.
    const s = setup({ trust: 3 });
    for (let i = 0; i < 8; i++) s.fake.addTask({ type_id: "material.define" });
    const ran: string[] = [];
    const summary = await s.run({
      executors: {
        "material.define": async (ctx) => {
          ran.push(ctx.task.id);
          throw new Error("Blender a planté");
        },
      },
    });
    const max = DEFAULT_LOOP_TIMING.maxConsecutiveFailures;
    expect(summary).toMatchObject({ stopReason: "too_many_failures", failed: max });
    expect(new Set(ran).size).toBe(max);
    expect(ran).toHaveLength(max);
    // Un relâchement par échec, plus ceux des tâches gardées pour passer outre (1 + 2 + … + max − 1).
    expect(s.fake.callsOf("release_task")).toHaveLength(max + (max * (max - 1)) / 2);
    expect([...s.fake.tasks.values()].every((t) => t.status === "queued" && t.attempts === 0 && t.lease_owner === null)).toBe(true);
  });

  it("une issue d'exécution invalide est un échec, bail rendu", async () => {
    const s = setup();
    s.fake.addTask({ type_id: "material.define" });
    const summary = await s.run({ executors: { "material.define": async () => ({ kind: "rien" }) as unknown as TaskOutcome }, exitWhenIdle: true });
    expect(summary.failed).toBe(1);
    expect(s.fake.callsOf("submit_task")).toHaveLength(0);
  });
});

// =====================================================================================

describe("boucle de tâches — erreurs de réclamation", () => {
  it("réseau coupé : nouveaux essais à attente croissante, puis reprise", async () => {
    const s = setup();
    s.fake.addTask({ type_id: "material.define" });
    s.fake.inject("claim_task", { kind: "network_before" }, { kind: "network_before" }, { kind: "error", code: "", message: "Service Unavailable", status: 503 });
    const summary = await s.run({ exitWhenIdle: true });
    expect(summary.submitted).toBe(1);
    expect(s.events.flatMap((e) => (e.type === "claim_retry" ? [e.sleepMs] : []))).toEqual([2_000, 4_000, 8_000]);
  });

  it("étale les attentes avec l'aléa fourni (±20 %)", async () => {
    const low = setup();
    low.fake.inject("claim_task", { kind: "network_before" });
    await low.run({ exitWhenIdle: true, random: () => 0 });
    const high = setup();
    high.fake.inject("claim_task", { kind: "network_before" });
    await high.run({ exitWhenIdle: true, random: () => 1 });
    const retry = (e: LoopEvent[]) => e.flatMap((x) => (x.type === "claim_retry" ? [x.sleepMs] : []));
    expect(retry(low.events)).toEqual([1_600]);
    expect(retry(high.events)).toEqual([2_400]);
  });

  it("non connecté (anonyme) : arrêt « auth » immédiat", async () => {
    const s = setup();
    const summary = await s.clock.drive(
      runTaskLoop({ api: createTaskApi(s.fake.client(null)), executors: { "material.define": submitNow }, capabilities: ["llm"], clock: s.clock }),
    );
    expect(summary.stopReason).toBe("auth");
    expect(summary.message).toMatch(/terraloom login/);
  });

  it("profil absent : arrêt « auth »", async () => {
    const s = setup();
    const summary = await s.clock.drive(
      runTaskLoop({ api: createTaskApi(s.fake.client(mockUuid(999))), executors: { "material.define": submitNow }, capabilities: ["llm"], clock: s.clock }),
    );
    expect(summary.stopReason).toBe("auth");
    expect(summary.message).toMatch(/[Pp]rofil/);
  });

  it("quota quotidien atteint : arrêt « daily_quota »", async () => {
    const s = setup();
    for (let i = 0; i < 25; i++) s.fake.addTask({ type_id: "material.define" });
    const summary = await s.run({});
    expect(summary).toMatchObject({ stopReason: "daily_quota", submitted: 20 });
  });

  it("tous les baux pris (exécution interrompue plus tôt) : attend que le bail orphelin expire", async () => {
    const s = setup({ leases: { "material.define": 60 } });
    const orphan = s.fake.addTask({ type_id: "material.define", priority: 50 });
    const next = s.fake.addTask({ type_id: "material.define", priority: 10 });
    // Un CLI précédent, arrêté brutalement, a laissé un bail (niveau 0 : un seul bail à la fois).
    await s.clock.drive(createTaskApi(s.fake.client(ME)).claim(["llm"], null));
    const summary = await s.run({ exitWhenIdle: true });
    const waits = s.events.flatMap((e) => (e.type === "lease_slot_wait" ? [e.sleepMs] : []));
    expect(waits).toEqual([30_000, 60_000]);
    expect(summary.submitted).toBe(2);
    expect(summary.submissions.map((x) => x.taskId)).toEqual([orphan.id, next.id]);
    expect(s.fake.tasks.get(orphan.id)?.attempts).toBe(2);
  });

  it("tâche reçue non conforme au contrat : arrêt « protocol », tentative de relâche", async () => {
    const s = setup();
    s.fake.inject("claim_task", { kind: "data", data: [{ id: mockUuid(42), type_id: "material.define", status: "leased" }] });
    const summary = await s.run({});
    expect(summary.stopReason).toBe("protocol");
    expect(s.fake.callsOf("release_task").map((c) => c.args.p_task_id)).toEqual([mockUuid(42)]);
  });

  it("type non demandé renvoyé par le serveur : rendu, arrêt « protocol »", async () => {
    const s = setup();
    const stray = s.fake.addTask({ type_id: "biome.author" });
    s.fake.inject("claim_task", { kind: "data", data: [{ ...stray, status: "leased", lease_owner: ME, lease_expires_at: "2026-11-22T09:00:00+00:00" }] });
    const summary = await s.run({});
    expect(summary.stopReason).toBe("protocol");
    expect(s.fake.callsOf("release_task")).toHaveLength(1);
  });
});

// =====================================================================================

describe("boucle de tâches — soumission", () => {
  it("panne réseau passagère : nouvel essai, une seule soumission enregistrée", async () => {
    const s = setup();
    s.fake.addTask({ type_id: "material.define" });
    s.fake.inject("submit_task", { kind: "network_before" }, { kind: "network_before" });
    const summary = await s.run({ exitWhenIdle: true });
    expect(summary.submitted).toBe(1);
    expect(s.fake.submissions).toHaveLength(1);
    expect(s.events.flatMap((e) => (e.type === "submit_retry" ? [e.sleepMs] : []))).toEqual([2_000, 4_000]);
  });

  it("réponse perdue après enregistrement : « incertaine », jamais « perdue » ni doublée", async () => {
    const s = setup();
    s.fake.addTask({ type_id: "material.define" });
    s.fake.inject("submit_task", { kind: "network_after" });
    const summary = await s.run({ exitWhenIdle: true });
    expect(summary).toMatchObject({ uncertain: 1, submitted: 0, lost: 0 });
    expect(s.fake.submissions).toHaveLength(1);
    const ev = s.events.find((e) => e.type === "submit_uncertain");
    expect(ev && ev.type === "submit_uncertain" && ev.message).toMatch(/probablement été enregistrée/);
  });

  it("panne prolongée : relâche réussie = rien d'enregistré, la tâche est refaite", async () => {
    const s = setup();
    const task = s.fake.addTask({ type_id: "material.define" });
    s.fake.inject("submit_task", { kind: "network_before" }, { kind: "network_before" }, { kind: "network_before" });
    let runs = 0;
    const summary = await s.run({
      executors: { "material.define": async () => (runs++, { kind: "submit", result: materialResult }) },
      exitWhenIdle: true,
    });
    expect(summary).toMatchObject({ uncertain: 0, released: 1, submitted: 1, failed: 0 });
    expect(runs).toBe(2);
    expect(s.fake.callsOf("submit_task")).toHaveLength(DEFAULT_LOOP_TIMING.submitAttempts + 1);
    expect(s.fake.submissions).toHaveLength(1);
    expect(s.fake.tasks.get(task.id)?.status).toBe("submitted");
  });

  it("panne prolongée ET relâche impossible : « incertaine »", async () => {
    const s = setup();
    s.fake.addTask({ type_id: "material.define" });
    s.fake.inject("submit_task", { kind: "network_before" }, { kind: "network_before" }, { kind: "network_before" });
    s.fake.inject("release_task", { kind: "network_before" });
    const summary = await s.run({ maxTasks: 1 });
    expect(summary).toMatchObject({ uncertain: 1, submitted: 0 });
    expect(types(s.events)).toEqual(expect.arrayContaining(["release_failed", "submit_uncertain"]));
  });

  it("porte G0 du serveur : résultat refusé, bail rendu, échec compté", async () => {
    const s = setup();
    const task = s.fake.addTask({ type_id: "material.define" });
    const summary = await s.run({
      executors: { "material.define": async () => ({ kind: "submit", result: { item: { id: "Pas Un Slug", title: "" } } }) },
      exitWhenIdle: true,
    });
    expect(summary).toMatchObject({ failed: 1, submitted: 0 });
    const ev = s.events.find((e) => e.type === "submit_rejected");
    expect(ev && ev.type === "submit_rejected" && ev.message).toMatch(/result\.item/);
    expect(s.fake.tasks.get(task.id)?.status).toBe("queued");
  });

  it("refuse localement ce qui n'est pas du JSON strict (rien n'est envoyé)", async () => {
    const bad: unknown[] = [Number.NaN, { a: undefined }, new Date(0), [1, , 3], () => 1, 10n];
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    bad.push(circular);
    for (const value of bad) {
      const s = setup();
      s.fake.addTask({ type_id: "material.define" });
      const summary = await s.run({
        executors: { "material.define": async () => ({ kind: "submit", result: { item: { id: "x.y", title: "t", extra: value } } }) },
        exitWhenIdle: true,
      });
      expect(summary.failed).toBe(1);
      expect(s.fake.callsOf("submit_task")).toHaveLength(0);
      expect(types(s.events)).toContain("submit_blocked");
    }
  });

  it("bloque toute soumission qui contient une clé d'IA de l'environnement", async () => {
    const s = setup();
    s.fake.addTask({ type_id: "material.define" });
    const summary = await s.run({
      guard: createSecretGuard({ ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY }),
      executors: {
        "material.define": async (ctx) => {
          ctx.log(`appel du modèle avec ${FAKE_ANTHROPIC_KEY}`);
          return { kind: "submit", result: { item: { id: "roof.slate", title: "Ardoise", note: `x-api-key: ${FAKE_ANTHROPIC_KEY}` } } };
        },
      },
      exitWhenIdle: true,
    });
    expect(summary.failed).toBe(1);
    expect(s.fake.callsOf("submit_task")).toHaveLength(0);
    const blocked = s.events.find((e) => e.type === "submit_blocked");
    expect(blocked && blocked.type === "submit_blocked" && blocked.message).toMatch(/ANTHROPIC_API_KEY.*result\.item\.note/);
    expect(JSON.stringify(s.events)).not.toContain(FAKE_ANTHROPIC_KEY);
    expect(JSON.stringify(s.fake.calls)).not.toContain(FAKE_ANTHROPIC_KEY);
  });

  it("bloque une chaîne en forme de clé d'API, même absente de l'environnement", async () => {
    const s = setup();
    s.fake.addTask({ type_id: "material.define" });
    const summary = await s.run({
      executors: { "material.define": async () => ({ kind: "submit", result: { item: { id: "a.b", title: "t" } }, clientReport: { trace: `AIza${"B".repeat(35)}` } }) },
      exitWhenIdle: true,
    });
    expect(summary.failed).toBe(1);
    expect(s.fake.callsOf("submit_task")).toHaveLength(0);
  });
});

// =====================================================================================

describe("boucle de tâches — artefacts d'une soumission non enregistrée (discard)", () => {
  /** Exécuteur dont on observe l'abandon des artefacts. */
  const withArtifacts = (result: Record<string, unknown> = materialResult, discard?: () => Promise<void>) => {
    const seen = { discarded: 0 };
    const executor: TaskExecutor = async () => ({
      kind: "submit",
      result,
      discard:
        discard ??
        (async () => {
          seen.discarded++;
        }),
    });
    return { seen, executor };
  };

  it("soumission enregistrée, ou peut-être enregistrée : jamais d'abandon", async () => {
    const ok = withArtifacts();
    const s = setup();
    s.fake.addTask({ type_id: "material.define" });
    expect(await s.run({ executors: { "material.define": ok.executor }, exitWhenIdle: true })).toMatchObject({ submitted: 1 });
    expect(ok.seen.discarded).toBe(0);
    const lost = withArtifacts();
    const u = setup();
    u.fake.addTask({ type_id: "material.define" });
    u.fake.inject("submit_task", { kind: "network_after" });
    expect(await u.run({ executors: { "material.define": lost.executor }, exitWhenIdle: true })).toMatchObject({ uncertain: 1 });
    expect(lost.seen.discarded).toBe(0);
  });

  it("refusée, bloquée, bail perdu, panne prolongée : abandon", async () => {
    const refused = withArtifacts();
    const a = setup();
    a.fake.addTask({ type_id: "material.define" });
    a.fake.inject("submit_task", { kind: "error", code: "22023", message: "G0", status: 400 });
    expect(await a.run({ executors: { "material.define": refused.executor }, maxTasks: 1 })).toMatchObject({ failed: 1 });
    expect(refused.seen.discarded).toBe(1);

    const blocked = withArtifacts({ item: { id: "x", title: FAKE_ANTHROPIC_KEY } });
    const b = setup();
    b.fake.addTask({ type_id: "material.define" });
    expect(await b.run({ executors: { "material.define": blocked.executor }, maxTasks: 1 })).toMatchObject({ failed: 1 });
    expect(blocked.seen.discarded).toBe(1);

    const leaseless = withArtifacts();
    const c = setup();
    c.fake.addTask({ type_id: "material.define" });
    c.fake.inject("submit_task", { kind: "error", code: "P0002", message: "aucun bail actif sur cette tâche", status: 404 });
    expect(await c.run({ executors: { "material.define": leaseless.executor }, maxTasks: 1 })).toMatchObject({ lost: 1 });
    expect(leaseless.seen.discarded).toBe(1);

    const down = withArtifacts();
    const d = setup();
    d.fake.addTask({ type_id: "material.define" });
    d.fake.inject("submit_task", { kind: "network_before" }, { kind: "network_before" }, { kind: "network_before" });
    expect(await d.run({ executors: { "material.define": down.executor }, maxTasks: 1 })).toMatchObject({ released: 1 });
    expect(down.seen.discarded).toBe(1);
  });

  it("arrêt pendant l'exécution d'un exécuteur qui rend quand même un résultat : abandon ; un abandon qui échoue ou se bloque ne bloque pas la boucle", async () => {
    const s = setup();
    const ctl = new AbortController();
    let discarded = 0;
    s.fake.addTask({ type_id: "material.define" });
    s.clock.at(s.start + 10_000, () => ctl.abort());
    const summary = await s.run({
      signal: ctl.signal,
      executors: {
        "material.define": async ({ signal }) => {
          await s.clock.sleep(60_000, signal);
          return { kind: "submit", result: materialResult, discard: async () => void discarded++ };
        },
      },
    });
    expect(summary.stopReason).toBe("aborted");
    expect(discarded).toBe(1);
    expect(s.fake.submissions).toHaveLength(0);
    for (const discard of [() => Promise.reject(new Error("bucket")), () => new Promise<void>(() => undefined)]) {
      const f = setup();
      f.fake.addTask({ type_id: "material.define" });
      f.fake.inject("submit_task", { kind: "error", code: "22023", message: "G0", status: 400 });
      const bad = withArtifacts(materialResult, discard);
      expect(await f.run({ executors: { "material.define": bad.executor }, maxTasks: 1 })).toMatchObject({ stopReason: "max_tasks", failed: 1 });
    }
  });
});

// =====================================================================================

describe("boucle de tâches — types devenus inexécutables", () => {
  const off = (typeIds: TaskTypeId[], cause: "ai_budget" | "ai_unavailable" | "blender_unavailable"): TaskOutcome => ({ kind: "release", reason: "indisponible", disable: { typeIds, cause, message: "cause détaillée" } });

  it("les types retirés ne sont plus réclamés, les autres continuent", async () => {
    const s = setup();
    s.fake.addTask({ type_id: "material.define", priority: 300 });
    s.fake.addTask({ type_id: "biome.author", priority: 100 });
    s.fake.addTask({ type_id: "biome.author", priority: 90 });
    const summary = await s.run({
      executors: { "material.define": async () => off(["material.define", "asset.create"], "ai_budget"), "biome.author": submitNow },
      exitWhenIdle: true,
    });
    expect(summary).toMatchObject({ stopReason: "idle", submitted: 2, released: 1, failed: 0 });
    expect(s.fake.callsOf("claim_task").map((c) => c.args.p_type_ids)).toEqual([["material.define", "biome.author"], ["biome.author"], ["biome.author"], ["biome.author"]]);
    expect(s.events.find((e) => e.type === "types_disabled")).toEqual({ type: "types_disabled", typeIds: ["material.define"], remaining: ["biome.author"], message: "cause détaillée" });
  });

  it("plus aucun type : arrêt avec la cause, bail rendu", async () => {
    for (const cause of ["ai_budget", "ai_unavailable", "blender_unavailable"] as const) {
      const s = setup();
      const task = s.fake.addTask({ type_id: "material.define" });
      expect(await s.run({ executors: { "material.define": async () => off(["material.define"], cause) } })).toMatchObject({ stopReason: cause, message: "cause détaillée", released: 1 });
      expect(s.fake.tasks.get(task.id)).toMatchObject({ status: "queued", lease_owner: null, attempts: 0 });
      expect(s.clock.pending()).toBe(0);
    }
  });
});

// =====================================================================================

describe("boucle de tâches — plusieurs contributeurs", () => {
  it("deux boucles simultanées ne reçoivent jamais la même tâche (modèle du SKIP LOCKED)", async () => {
    const clock = createVirtualClock();
    const fake = createFakeSupabase(clock, { profiles: [{ id: ME, trust_level: 3 }, { id: OTHER, trust_level: 3 }] });
    const ids = Array.from({ length: 12 }, (_, i) => fake.addTask({ type_id: "material.define", priority: i % 4 }).id);
    const ran: Record<string, string[]> = { [ME]: [], [OTHER]: [] };
    const make = (uid: string, workMs: number): ExecutorRegistry => ({
      "material.define": async (ctx) => {
        ran[uid]?.push(ctx.task.id);
        await clock.sleep(workMs, ctx.signal);
        return { kind: "submit", result: materialResult };
      },
    });
    const loop = (uid: string, workMs: number) =>
      runTaskLoop({ api: createTaskApi(fake.client(uid)), executors: make(uid, workMs), capabilities: ["llm"], clock, exitWhenIdle: true, random: () => 0.5 });
    const [a, b] = await clock.drive(Promise.all([loop(ME, 7_000), loop(OTHER, 11_000)]));
    expect(a.submitted + b.submitted).toBe(12);
    const all = [...(ran[ME] ?? []), ...(ran[OTHER] ?? [])];
    expect(new Set(all).size).toBe(12);
    expect([...all].sort()).toEqual([...ids].sort());
    expect((ran[ME] ?? []).length).toBeGreaterThan(0);
    expect((ran[OTHER] ?? []).length).toBeGreaterThan(0);
    expect(fake.submissions).toHaveLength(12);
  });
});

// =====================================================================================

describe("contrôles locaux et utilitaires", () => {
  it("jsonProblem accepte le JSON strict et nomme le premier écart", () => {
    expect(jsonProblem({ a: [1, "x", null, true, { b: -0.5 }], c: {} })).toBeNull();
    expect(jsonProblem(Object.create(null) as object)).toBeNull();
    const shared = { k: 1 };
    expect(jsonProblem({ a: shared, b: shared })).toBeNull(); // partage sans cycle
    expect(jsonProblem({ a: { b: Infinity } })).toBe("$.a.b : nombre non fini (Infinity)");
    expect(jsonProblem({ a: [0, undefined] })).toMatch(/\$\.a\[1\] : valeur non JSON/);
    expect(jsonProblem({ a: new Map() })).toMatch(/objet non littéral \(Map\)/);
    expect(jsonProblem({ [Symbol("s")]: 1 })).toMatch(/clé symbole/);
  });

  it("systemClock.sleep se termine tôt sur interruption", async () => {
    const ctl = new AbortController();
    const t0 = Date.now();
    const p = systemClock.sleep(60_000, ctl.signal);
    ctl.abort();
    await p;
    expect(Date.now() - t0).toBeLessThan(1_000);
    await systemClock.sleep(1);
  });

  it("un afficheur qui lève ne casse pas la boucle", async () => {
    const s = setup();
    s.fake.addTask({ type_id: "material.define" });
    const summary = await s.clock.drive(
      runTaskLoop({
        api: createTaskApi(s.fake.client(ME)),
        executors: { "material.define": submitNow },
        capabilities: ["llm"],
        clock: s.clock,
        exitWhenIdle: true,
        onEvent: () => {
          throw new Error("afficheur cassé");
        },
      }),
    );
    expect(summary.submitted).toBe(1);
  });
});
