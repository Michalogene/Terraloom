/**
 * Faux Supabase pour les tests de la boucle : reproduit, au niveau des RPC, la sémantique de
 * supabase/schema.sql §7 (claim_task, heartbeat_task, release_task, submit_task) et le format
 * d'erreur de PostgREST ({ code, message, details, hint } + statut HTTP).
 *
 * Il s'appuie sur une horloge VIRTUELLE : les baux expirent en temps simulé, et les tests de
 * plusieurs minutes de travail s'exécutent en quelques millisecondes.
 *
 * Simplifications assumées (sans effet sur le comportement observé par le CLI) : pas de revues
 * engendrées ni de dépouillement, pas de réalimentation de la file, quotas codés comme en SQL.
 */
import { MOCK_TASK_TYPES, mockUuid } from "@terraloom/contracts/mocks";
import type { Capability, TaskRow, TaskTypeId, TaskTypeRow } from "@terraloom/contracts";
import type { RpcClient, RpcResult } from "../src/supabase";
import type { Clock } from "../src/loop";

// =====================================================================================
// Horloge virtuelle
// =====================================================================================

export interface VirtualClock extends Clock {
  /**
   * Exécute `work` jusqu'à son terme en faisant avancer le temps virtuel : chaque fois que plus
   * rien ne peut progresser (micro-tâches épuisées), l'échéance la plus proche est déclenchée.
   */
  drive<T>(work: Promise<T>, options?: { maxSteps?: number }): Promise<T>;
  /** Programme `fn` à l'instant virtuel `atMs`. */
  at(atMs: number, fn: () => void): void;
  /** Échéances en attente (pour vérifier qu'aucune minuterie ne fuit). */
  pending(): number;
  /** Durées demandées à `sleep`, dans l'ordre. */
  readonly sleeps: number[];
}

export function createVirtualClock(startMs = Date.parse("2026-11-22T08:00:00.000Z")): VirtualClock {
  let now = startMs;
  let seq = 0;
  const timers: Array<{ due: number; seq: number; fire(): void }> = [];
  const sleeps: number[] = [];
  const remove = (t: { seq: number }) => {
    const i = timers.findIndex((x) => x.seq === t.seq);
    if (i >= 0) timers.splice(i, 1);
  };
  const schedule = (due: number, fire: () => void) => {
    const t = { due, seq: seq++, fire };
    timers.push(t);
    return t;
  };
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    sleeps,
    now: () => now,
    sleep(ms, signal) {
      sleeps.push(ms);
      return new Promise<void>((resolve) => {
        if (signal?.aborted) return resolve();
        const t = schedule(now + Math.max(0, ms), () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        });
        const onAbort = () => {
          remove(t);
          resolve();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
    at(atMs, fn) {
      schedule(atMs, fn);
    },
    pending: () => timers.length,
    async drive(work, options = {}) {
      const maxSteps = options.maxSteps ?? 100_000;
      let done = false;
      work.then(
        () => (done = true),
        () => (done = true),
      );
      for (let step = 0; !done; step++) {
        if (step > maxSteps) throw new Error("horloge virtuelle : trop d'étapes (boucle infinie ?)");
        await tick();
        if (done) break;
        if (timers.length === 0) {
          // Rien de programmé : laisser une chance aux E/S réelles (rares dans ces tests).
          await new Promise((r) => setTimeout(r, 1));
          continue;
        }
        timers.sort((a, b) => a.due - b.due || a.seq - b.seq);
        const next = timers.shift() as { due: number; fire(): void };
        now = Math.max(now, next.due);
        next.fire();
      }
      return work;
    },
  };
}

// =====================================================================================
// Faux Supabase
// =====================================================================================

export interface FakeProfile {
  id: string;
  trust_level: number;
}

export interface FakeSubmission {
  id: string;
  task_id: string;
  contributor_id: string;
  result: Record<string, unknown>;
  artifacts: unknown[];
  client_report: unknown;
  model_info: unknown;
  created_at_ms: number;
}

export interface RpcCall {
  uid: string | null;
  fn: string;
  args: Record<string, unknown>;
  atMs: number;
}

export type Fault =
  /** La requête n'atteint pas le serveur. */
  | { kind: "network_before" }
  /** Le serveur exécute la requête mais la réponse se perd. */
  | { kind: "network_after" }
  /** Le serveur répond par cette erreur sans rien exécuter. */
  | { kind: "error"; code: string; message: string; status: number }
  /** Le serveur répond après ce délai (temps virtuel). */
  | { kind: "latency"; ms: number }
  /** Le serveur renvoie ces données telles quelles, sans rien exécuter (réponse non conforme). */
  | { kind: "data"; data: unknown };

const ERR = {
  anon: { code: "42501", message: "permission denied for function", status: 401 },
  noProfile: { code: "P0002", message: "profil introuvable", status: 404 },
  tooMany: { code: "P0001", message: "trop de tâches en cours : terminez ou relâchez-en une", status: 400 },
  quota: { code: "P0001", message: "quota quotidien atteint", status: 400 },
  noLease: { code: "P0002", message: "aucun bail actif sur cette tâche", status: 404 },
} as const;

const SLUG = /^[a-z0-9]+([._-][a-z0-9]+)*$/;

export const maxConcurrentLeases = (trust: number) => (trust === 0 ? 1 : trust === 1 ? 2 : trust === 2 ? 4 : 8);
export const maxDailySubmissions = (trust: number) => (trust === 0 ? 20 : trust === 1 ? 80 : trust === 2 ? 300 : 2000);

/** Horodatage au format renvoyé par PostgREST pour un timestamptz. */
export const pgTime = (ms: number) => new Date(ms).toISOString().replace("Z", "+00:00");

export interface FakeSupabase {
  readonly tasks: Map<string, TaskRow>;
  readonly submissions: FakeSubmission[];
  readonly calls: RpcCall[];
  /** Client RPC authentifié comme `uid` (null = anonyme). */
  client(uid: string | null): RpcClient;
  /** Défauts injectés : le prochain appel de `fn` (par n'importe qui) subit `fault`. */
  inject(fn: string, ...faults: Fault[]): void;
  addProfile(profile: FakeProfile): void;
  addTask(task: Partial<TaskRow> & Pick<TaskRow, "type_id">): TaskRow;
  callsOf(fn: string): RpcCall[];
}

export function createFakeSupabase(clock: Clock, options: { taskTypes?: TaskTypeRow[]; profiles?: FakeProfile[] } = {}): FakeSupabase {
  const types = new Map((options.taskTypes ?? MOCK_TASK_TYPES).map((t) => [t.id, t]));
  const profiles = new Map((options.profiles ?? []).map((p) => [p.id, p]));
  const tasks = new Map<string, TaskRow>();
  const submissions: FakeSubmission[] = [];
  const calls: RpcCall[] = [];
  const faults = new Map<string, Fault[]>();
  let serial = 1;

  const fail = (e: { code: string; message: string; status: number }): RpcResult => ({
    data: null,
    error: { code: e.code, message: e.message, details: null, hint: null },
    status: e.status,
  });
  const ok = (data: unknown): RpcResult => ({ data, error: null, status: 200 });
  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

  function expireLeases() {
    const now = clock.now();
    for (const t of tasks.values()) {
      if (t.status === "leased" && t.lease_expires_at !== null && Date.parse(t.lease_expires_at) < now) {
        const dead = t.attempts >= t.max_attempts;
        t.status = dead ? "dead" : "queued";
        t.completed_at = dead ? pgTime(now) : null;
        t.lease_owner = null;
        t.lease_expires_at = null;
        t.updated_at = pgTime(now);
      }
    }
  }

  function leaseOf(uid: string, taskId: unknown): TaskRow | null {
    const t = typeof taskId === "string" ? tasks.get(taskId) : undefined;
    return t && t.status === "leased" && t.lease_owner === uid ? t : null;
  }

  const handlers: Record<string, (uid: string, args: Record<string, unknown>) => RpcResult> = {
    claim_task(uid, args) {
      const profile = profiles.get(uid);
      if (!profile) return fail(ERR.noProfile);
      expireLeases();
      const now = clock.now();
      const leased = [...tasks.values()].filter((t) => t.status === "leased" && t.lease_owner === uid).length;
      if (leased >= maxConcurrentLeases(profile.trust_level)) return fail(ERR.tooMany);
      const daily = submissions.filter((s) => s.contributor_id === uid && s.created_at_ms > now - 86_400_000).length;
      if (daily >= maxDailySubmissions(profile.trust_level)) return fail(ERR.quota);
      const caps = (args.p_capabilities as Capability[] | null) ?? [];
      const typeIds = args.p_type_ids as TaskTypeId[] | null;
      const excluded = (args.p_exclude_task_ids as string[] | null | undefined) ?? [];
      if (excluded.length > 100) return { data: null, error: { code: "22023", message: "trop de tâches exclues (100 au plus)", details: null, hint: null }, status: 400 } as unknown as RpcResult;
      const candidates = [...tasks.values()]
        .filter((t) => {
          const type = types.get(t.type_id);
          return (
            t.status === "queued" &&
            type !== undefined &&
            type.enabled &&
            type.min_trust_level <= profile.trust_level &&
            t.required_capabilities.every((c) => caps.includes(c)) &&
            (typeIds === null || typeIds.includes(t.type_id)) &&
            !excluded.includes(t.id) &&
            !submissions.some((s) => s.task_id === t.id && s.contributor_id === uid)
          );
        })
        .sort((a, b) => b.priority - a.priority || Date.parse(a.created_at) - Date.parse(b.created_at));
      const task = candidates[0];
      if (!task) return ok([]);
      const lease = (types.get(task.type_id) as TaskTypeRow).lease_seconds;
      task.status = "leased";
      task.lease_owner = uid;
      task.lease_expires_at = pgTime(now + lease * 1000);
      task.attempts += 1;
      task.updated_at = pgTime(now);
      return ok([clone(task)]);
    },
    heartbeat_task(uid, args) {
      // Comme en SQL : pas d'expiration ici, seul compte le titulaire du bail.
      const t = leaseOf(uid, args.p_task_id);
      if (!t) return fail(ERR.noLease);
      const now = clock.now();
      t.lease_expires_at = pgTime(now + (types.get(t.type_id) as TaskTypeRow).lease_seconds * 1000);
      t.updated_at = pgTime(now);
      return ok(t.lease_expires_at);
    },
    release_task(uid, args) {
      const t = leaseOf(uid, args.p_task_id);
      if (!t) return fail(ERR.noLease);
      t.status = "queued";
      t.lease_owner = null;
      t.lease_expires_at = null;
      t.attempts = Math.max(t.attempts - 1, 0);
      t.updated_at = pgTime(clock.now());
      return ok(null);
    },
    submit_task(uid, args) {
      const t = leaseOf(uid, args.p_task_id);
      if (!t) return fail(ERR.noLease);
      const type = types.get(t.type_id) as TaskTypeRow;
      const result = args.p_result as Record<string, unknown> | null;
      const bad = (message: string) => fail({ code: "22023", message, status: 400 });
      if (result === null || typeof result !== "object" || Array.isArray(result)) return bad("result doit être un objet JSON");
      if (JSON.stringify(result).length > 262_144) return bad("result trop volumineux (256 Ko max)");
      const artifacts = (args.p_artifacts as unknown[] | null) ?? [];
      if (!Array.isArray(artifacts)) return bad("artifacts doit être un tableau JSON");
      const now = clock.now();
      if (type.kind === "review") {
        if (result.verdict !== "accept" && result.verdict !== "reject") return bad('result.verdict doit valoir "accept" ou "reject"');
        t.status = "accepted";
        t.lease_owner = null;
        t.lease_expires_at = null;
        t.completed_at = pgTime(now);
        t.updated_at = pgTime(now);
        return ok(mockUuid(900_000 + serial++));
      }
      if (type.produces_kind !== null) {
        const item = result.item as Record<string, unknown> | undefined;
        if (!item || typeof item !== "object" || typeof item.id !== "string" || !SLUG.test(item.id) || typeof item.title !== "string" || item.title.length < 1) {
          return bad("result.item doit être un objet avec un id (slug) et un title");
        }
      }
      if (t.type_id === "meta.gap_analysis" && !Array.isArray(result.proposals)) return bad("result.proposals doit être un tableau");
      const id = mockUuid(800_000 + serial++);
      submissions.push({
        id,
        task_id: t.id,
        contributor_id: uid,
        result: clone(result),
        artifacts: clone(artifacts),
        client_report: clone(args.p_client_report ?? null),
        model_info: clone(args.p_model_info ?? null),
        created_at_ms: now,
      });
      t.status = "submitted";
      t.lease_owner = null;
      t.lease_expires_at = null;
      t.updated_at = pgTime(now);
      return ok(id);
    },
  };

  return {
    tasks,
    submissions,
    calls,
    client(uid) {
      return {
        async rpc(fn, args) {
          calls.push({ uid, fn, args: clone(args), atMs: clock.now() });
          const queue = faults.get(fn);
          const fault = queue?.shift();
          if (fault?.kind === "network_before") return { data: null, error: { message: "TypeError: fetch failed", code: "", details: "", hint: "" }, status: 0 };
          if (fault?.kind === "error") return fail(fault);
          if (fault?.kind === "data") return ok(clone(fault.data));
          if (fault?.kind === "latency") await clock.sleep(fault.ms);
          const handler = handlers[fn];
          const res: RpcResult =
            uid === null ? fail(ERR.anon) : handler ? handler(uid, args) : fail({ code: "PGRST202", message: `Could not find the function public.${fn}`, status: 404 });
          if (fault?.kind === "network_after") return { data: null, error: { message: "TypeError: fetch failed", code: "", details: "", hint: "" }, status: 0 };
          return clone(res);
        },
      };
    },
    inject(fn, ...list) {
      faults.set(fn, [...(faults.get(fn) ?? []), ...list]);
    },
    addProfile(profile) {
      profiles.set(profile.id, profile);
    },
    addTask(partial) {
      const now = clock.now();
      const n = serial++;
      const type = types.get(partial.type_id);
      const task: TaskRow = {
        id: mockUuid(500_000 + n),
        status: "queued",
        title: `Tâche ${n}`,
        priority: 100,
        payload: {},
        dedupe_key: null,
        parent_task_id: null,
        origin: "seed",
        depth: 0,
        required_capabilities: type?.capabilities ?? [],
        attempts: 0,
        max_attempts: type?.max_attempts ?? 3,
        lease_owner: null,
        lease_expires_at: null,
        target_submission_id: null,
        created_by: null,
        created_at: pgTime(now + n),
        updated_at: pgTime(now + n),
        completed_at: null,
        ...partial,
      };
      tasks.set(task.id, task);
      return clone(task);
    },
    callsOf(fn) {
      return calls.filter((c) => c.fn === fn);
    },
  };
}
