/**
 * Boucle de tâches du contributeur (ARCHITECTURE.md §4.1) :
 *
 *   claim_task ──► exécuteur (IA + Blender, en local) ──► submit_task
 *        │              │  heartbeat_task périodique pendant l'exécution
 *        │              └─ échec, refus, Ctrl+C ──► release_task (sans pénalité)
 *        └─ file vide : attente croissante, puis nouvel essai
 *
 * Garanties :
 *  - une seule tâche à la fois par processus ; seuls les types qui ont un exécuteur sont réclamés ;
 *  - le bail est prolongé à intervalle régulier (un tiers de sa durée, mesurée sur les horloges
 *    du SERVEUR : `lease_expires_at - updated_at`, donc insensible au décalage d'horloge) ;
 *  - bail perdu (`heartbeat_task` refusé) : l'exécution est interrompue et rien n'est soumis ;
 *  - Ctrl+C pendant l'exécution : l'exécuteur est interrompu et le bail est RELÂCHÉ ; un Ctrl+C
 *    pendant la soumission la laisse se terminer ;
 *  - aucune soumission ne part si elle n'est pas du JSON strict ou si elle contient un secret
 *    de l'environnement (garde de secrets.ts) ;
 *  - une soumission dont la réponse s'est perdue n'est jamais présentée comme réussie ni comme
 *    perdue : elle est signalée « incertaine » ;
 *  - une tâche déjà rendue pendant la session n'est pas retentée en boucle ;
 *  - un type devenu inexécutable (plafond de dépense d'IA atteint, clé refusée, Blender disparu)
 *    n'est plus réclamé ; quand il n'en reste aucun, la boucle s'arrête avec cette cause ;
 *  - les artefacts d'une soumission qui n'a certainement pas été enregistrée sont supprimés.
 * La boucle ne lit ni l'environnement ni l'horloge système directement : tout est injecté
 * (`Clock`, `TaskApi`, exécuteurs), ce qui la rend testable en temps virtuel.
 */
import { TASK_TYPE_IDS } from "@terraloom/contracts";
import type { ArtifactRef, Capability, ModelInfo, SubmitTaskArgs, TaskRow, TaskTypeId } from "@terraloom/contracts";
import { createSecretGuard } from "./secrets";
import type { SecretGuard } from "./secrets";
import { BackendError } from "./supabase";
import type { TaskApi } from "./supabase";

// =====================================================================================
// Horloge
// =====================================================================================

export interface Clock {
  /** Millisecondes depuis l'époque Unix. */
  now(): number;
  /** Attend `ms` millisecondes ; se termine aussitôt (sans erreur) si `signal` est interrompu. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep(ms, signal) {
    return new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, ms));
      signal?.addEventListener("abort", done, { once: true });
    });
  },
};

// =====================================================================================
// Exécuteurs (fournis par le jalon C17)
// =====================================================================================

export interface TaskExecutionContext {
  task: TaskRow;
  /** Interrompu sur Ctrl+C, bail perdu ou session révoquée : l'exécuteur doit s'arrêter au plus vite. */
  signal: AbortSignal;
  /** Message de progression (masqué par la garde de secrets avant affichage). */
  log(message: string): void;
  /** Échéance estimée du bail, sur l'horloge du CLI (ms depuis l'époque). */
  leaseDeadline(): number;
}

export type TaskOutcome =
  | {
      kind: "submit";
      result: Record<string, unknown>;
      artifacts?: ArtifactRef[];
      clientReport?: Record<string, unknown> | null;
      modelInfo?: ModelInfo | null;
      /**
       * Appelé si la soumission n'a certainement PAS été enregistrée (bloquée, refusée, bail
       * perdu, arrêt) : l'exécuteur y supprime les artefacts qu'il avait déposés.
       */
      discard?: () => Promise<void>;
    }
  | { kind: "release"; reason: string; disable?: TypeDisabling };

/** Types devenus inexécutables jusqu'à la fin de la session (plafond d'IA atteint, clé refusée…). */
export interface TypeDisabling {
  typeIds: readonly TaskTypeId[];
  cause: "ai_budget" | "ai_unavailable" | "blender_unavailable";
  message: string;
}

export type TaskExecutor = (context: TaskExecutionContext) => Promise<TaskOutcome>;
export type ExecutorRegistry = Partial<Record<TaskTypeId, TaskExecutor>>;

/** Types réclamables : ceux qui ont un exécuteur, restreints à la sélection (null = tous). */
export function claimableTypes(executors: ExecutorRegistry, selection: readonly TaskTypeId[] | null): TaskTypeId[] {
  return TASK_TYPE_IDS.filter((t) => typeof executors[t] === "function" && (selection === null || selection.includes(t)));
}

// =====================================================================================
// Réglages, événements, bilan
// =====================================================================================

export interface LoopTiming {
  /** Attente après une file vide ; doublée à chaque file vide, plafonnée. */
  idleInitialMs: number;
  idleMaxMs: number;
  /** Attente après une erreur réseau ou serveur transitoire ; doublée, plafonnée. */
  retryInitialMs: number;
  retryMaxMs: number;
  /** Attente quand tous les baux autorisés sont pris (autre instance, exécution interrompue). */
  leaseSlotInitialMs: number;
  /** Fraction de la durée du bail entre deux battements de cœur. */
  heartbeatFraction: number;
  heartbeatMinMs: number;
  heartbeatMaxMs: number;
  /** Premier nouvel essai après un battement de cœur échoué (doublé, plafonné à l'intervalle normal). */
  heartbeatRetryMs: number;
  /** Durée de bail supposée si la tâche reçue ne permet pas de la calculer. */
  fallbackLeaseMs: number;
  /** Délai maximal accordé à `release_task`. */
  releaseTimeoutMs: number;
  /** Délai accordé à un exécuteur interrompu pour rendre la main. */
  abortGraceMs: number;
  /** Essais de `submit_task` sur erreur transitoire. */
  submitAttempts: number;
  /** Échecs consécutifs (exécution, soumission refusée, bail perdu) avant l'arrêt de la boucle. */
  maxConsecutiveFailures: number;
}

export const DEFAULT_LOOP_TIMING: Readonly<LoopTiming> = {
  idleInitialMs: 15_000,
  idleMaxMs: 300_000,
  retryInitialMs: 2_000,
  retryMaxMs: 120_000,
  leaseSlotInitialMs: 30_000,
  heartbeatFraction: 1 / 3,
  heartbeatMinMs: 5_000,
  heartbeatMaxMs: 300_000,
  heartbeatRetryMs: 5_000,
  fallbackLeaseMs: 60_000,
  releaseTimeoutMs: 15_000,
  abortGraceMs: 30_000,
  submitAttempts: 3,
  maxConsecutiveFailures: 5,
};

export type StopReason =
  /** Arrêt demandé (Ctrl+C). */
  | "aborted"
  /** Nombre de tâches demandé atteint. */
  | "max_tasks"
  /** File vide et `exitWhenIdle`. */
  | "idle"
  /** Aucun type réclamable : aucun exécuteur pour la sélection. */
  | "no_executor"
  /** Session absente, expirée ou révoquée. */
  | "auth"
  | "daily_quota"
  | "too_many_failures"
  /** Plus aucun type exécutable : plafond de dépense d'IA, fournisseur d'IA ou Blender indisponible. */
  | "ai_budget"
  | "ai_unavailable"
  | "blender_unavailable"
  /** Réponse du serveur incompatible avec cette version du CLI. */
  | "protocol"
  | "server_error";

export interface LoopSummary {
  stopReason: StopReason;
  message: string | null;
  /** Tâches menées à une issue (soumise, rendue, échouée, perdue, incertaine). */
  processed: number;
  submitted: number;
  released: number;
  failed: number;
  lost: number;
  uncertain: number;
  submissions: Array<{ taskId: string; submissionId: string }>;
}

export type LoopEvent =
  | { type: "start"; capabilities: Capability[]; typeIds: TaskTypeId[] }
  | { type: "claimed"; task: TaskRow; leaseMs: number }
  | { type: "idle"; sleepMs: number }
  | { type: "claim_retry"; error: BackendError; sleepMs: number }
  | { type: "lease_slot_wait"; message: string; sleepMs: number }
  /** Seules des tâches déjà essayées dans la session restent accessibles : elles sont rendues, puis attente. */
  | { type: "skipped_repeat"; taskIds: string[]; sleepMs: number }
  | { type: "heartbeat"; taskId: string; expiresAt: string }
  | { type: "heartbeat_failed"; taskId: string; error: BackendError; retryInMs: number }
  | { type: "lease_lost"; taskId: string; message: string }
  | { type: "executor_log"; taskId: string; message: string }
  | { type: "execution_failed"; taskId: string; message: string }
  | { type: "executor_abandoned"; taskId: string; graceMs: number }
  | { type: "submit_blocked"; taskId: string; message: string }
  | { type: "submit_retry"; taskId: string; error: BackendError; sleepMs: number }
  | { type: "submitted"; taskId: string; submissionId: string }
  | { type: "submit_rejected"; taskId: string; message: string }
  | { type: "submit_uncertain"; taskId: string; message: string }
  | { type: "released"; taskId: string; reason: string }
  | { type: "release_failed"; taskId: string; reason: string; error: BackendError }
  | { type: "types_disabled"; typeIds: TaskTypeId[]; remaining: TaskTypeId[]; message: string }
  | { type: "stopped"; summary: LoopSummary };

export interface LoopOptions {
  api: TaskApi;
  executors: ExecutorRegistry;
  /** Capacités déclarées à `claim_task`. */
  capabilities: readonly Capability[];
  /** Types voulus (null ou absent = tous ceux qui ont un exécuteur). */
  typeIds?: readonly TaskTypeId[] | null;
  /** Ctrl+C : interrompt l'exécution en cours, relâche le bail, puis arrête la boucle. */
  signal?: AbortSignal;
  clock?: Clock;
  /** Garde de secrets (par défaut : formes de clés seulement, sans valeurs d'environnement). */
  guard?: SecretGuard;
  onEvent?(event: LoopEvent): void;
  /** Source d'aléa pour l'étalement des attentes (0..1). Défaut : Math.random. */
  random?(): number;
  /** S'arrêter après ce nombre de tâches menées à une issue. */
  maxTasks?: number;
  /** S'arrêter dès que la file est vide au lieu d'attendre. */
  exitWhenIdle?: boolean;
  timing?: Partial<LoopTiming>;
}

// =====================================================================================
// Contrôles avant envoi
// =====================================================================================

/**
 * Premier écart au JSON strict, ou null. `JSON.stringify` transformerait silencieusement NaN en
 * null, supprimerait les `undefined`, aplatirait une Date : on refuse plutôt que d'altérer.
 */
export function jsonProblem(value: unknown, path = "$"): string | null {
  const stack: Array<{ v: unknown; path: string; exit?: object }> = [{ v: value, path }];
  const active = new Set<object>();
  while (stack.length) {
    const item = stack.pop() as { v: unknown; path: string; exit?: object };
    if (item.exit) {
      active.delete(item.exit);
      continue;
    }
    const { v, path: at } = item;
    if (v === null || typeof v === "string" || typeof v === "boolean") continue;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) return `${at} : nombre non fini (${String(v)})`;
      continue;
    }
    if (typeof v !== "object") return `${at} : valeur non JSON (${typeof v})`;
    if (active.has(v)) return `${at} : référence circulaire`;
    if (Array.isArray(v)) {
      active.add(v);
      stack.push({ v: null, path: at, exit: v });
      for (let i = v.length - 1; i >= 0; i--) {
        if (!(i in v)) return `${at}[${i}] : case vide`;
        stack.push({ v: v[i], path: `${at}[${i}]` });
      }
      continue;
    }
    const proto = Object.getPrototypeOf(v) as unknown;
    if (proto !== Object.prototype && proto !== null) return `${at} : objet non littéral (${(v as object).constructor?.name ?? "?"})`;
    active.add(v);
    stack.push({ v: null, path: at, exit: v });
    const keys = Object.keys(v);
    if (Object.getOwnPropertySymbols(v).length) return `${at} : clé symbole`;
    for (let i = keys.length - 1; i >= 0; i--) {
      const k = keys[i] as string;
      const child = (v as Record<string, unknown>)[k];
      if (child === undefined) return `${at}.${k} : valeur undefined`;
      stack.push({ v: child, path: `${at}.${k}` });
    }
  }
  return null;
}

function asBackendError(e: unknown): BackendError {
  if (e instanceof BackendError) return e;
  return new BackendError("server", e instanceof Error ? e.message : String(e));
}

// =====================================================================================
// Boucle
// =====================================================================================

type TaskEnd = "submitted" | "released" | "requeued" | "failed" | "lost" | "uncertain" | "aborted" | "auth";

export async function runTaskLoop(options: LoopOptions): Promise<LoopSummary> {
  const t: LoopTiming = { ...DEFAULT_LOOP_TIMING, ...options.timing };
  const { api } = options;
  const clock = options.clock ?? systemClock;
  const signal = options.signal ?? new AbortController().signal;
  const guard = options.guard ?? createSecretGuard({});
  const random = options.random ?? Math.random;
  const capabilities = [...options.capabilities];
  let typeIds = claimableTypes(options.executors, options.typeIds ?? null);
  /** Retrait de types demandé par l'exécuteur de la tâche en cours, traité après elle. */
  let disabling: TypeDisabling | null = null;

  const summary: LoopSummary = {
    stopReason: "aborted",
    message: null,
    processed: 0,
    submitted: 0,
    released: 0,
    failed: 0,
    lost: 0,
    uncertain: 0,
    submissions: [],
  };

  const emit = (event: LoopEvent) => {
    try {
      options.onEvent?.(event);
    } catch {
      // Un afficheur défaillant ne doit jamais casser la boucle.
    }
  };
  const safe = (text: string) => guard.redact(text);
  const errorText = (e: unknown) => safe(e instanceof Error ? e.message || e.name : String(e));
  const jitter = (ms: number) => Math.max(0, Math.round(ms * (0.8 + 0.4 * Math.min(1, Math.max(0, random())))));
  const finish = (reason: StopReason, message: string | null = null): LoopSummary => {
    summary.stopReason = reason;
    summary.message = message === null ? null : safe(message);
    emit({ type: "stopped", summary });
    return summary;
  };

  /** Promesse bornée dans le temps (horloge injectée), sans minuterie résiduelle. */
  async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
    const cancel = new AbortController();
    // Si le délai gagne, un rejet tardif de `promise` ne doit pas rester non traité.
    promise.catch(() => undefined);
    const timeout = clock.sleep(ms, cancel.signal).then(() => {
      if (!cancel.signal.aborted) throw new BackendError("network", `${what} : délai de ${Math.round(ms / 1000)} s dépassé`);
      return undefined as never;
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      cancel.abort();
    }
  }

  async function release(taskId: string, reason: string): Promise<boolean> {
    try {
      await withTimeout(api.release(taskId), t.releaseTimeoutMs, "release_task");
      emit({ type: "released", taskId, reason: safe(reason) });
      return true;
    } catch (e) {
      emit({ type: "release_failed", taskId, reason: safe(reason), error: asBackendError(e) });
      return false;
    }
  }

  async function discard(outcome: TaskOutcome): Promise<void> {
    if (outcome.kind !== "submit" || !outcome.discard) return;
    try {
      await withTimeout(outcome.discard(), t.releaseTimeoutMs, "suppression des artefacts");
    } catch {
      // Le Publisher purge le bucket de transit : un orphelin n'est pas une erreur.
    }
  }

  function leaseDuration(task: TaskRow): number {
    const ms = Date.parse(task.lease_expires_at ?? "") - Date.parse(task.updated_at);
    return Number.isFinite(ms) && ms > 0 ? ms : t.fallbackLeaseMs;
  }

  async function processTask(task: TaskRow): Promise<TaskEnd> {
    const executor = options.executors[task.type_id] as TaskExecutor;
    const leaseMs = leaseDuration(task);
    const lease = { deadline: clock.now() + leaseMs };
    emit({ type: "claimed", task, leaseMs });

    // ---- interruption de l'exécution : Ctrl+C, bail perdu, session révoquée ----
    const taskCtl = new AbortController();
    let cause: "shutdown" | "lease_lost" | "auth" | null = null;
    const interrupt = (why: "shutdown" | "lease_lost" | "auth") => {
      if (cause) return;
      cause = why;
      taskCtl.abort(new Error(why));
    };
    const onShutdown = () => interrupt("shutdown");
    signal.addEventListener("abort", onShutdown, { once: true });
    if (signal.aborted) onShutdown();

    // ---- battements de cœur ----
    const hbStop = new AbortController();
    const interval = Math.min(t.heartbeatMaxMs, Math.max(t.heartbeatMinMs, leaseMs * t.heartbeatFraction));
    const heartbeats = (async () => {
      let wait = interval;
      let failures = 0;
      for (;;) {
        await clock.sleep(wait, hbStop.signal);
        if (hbStop.signal.aborted) return;
        const startedAt = clock.now();
        try {
          const expiresAt = await api.heartbeat(task.id);
          lease.deadline = startedAt + leaseMs;
          failures = 0;
          wait = interval;
          emit({ type: "heartbeat", taskId: task.id, expiresAt });
        } catch (e) {
          const err = asBackendError(e);
          if (err.kind === "no_lease") {
            emit({ type: "lease_lost", taskId: task.id, message: safe(err.message) });
            interrupt("lease_lost");
            return;
          }
          if (err.kind === "auth") {
            interrupt("auth");
            summary.message = safe(err.message);
            return;
          }
          // Réseau ou serveur : le bail court encore (submit_task ne vérifie que le titulaire),
          // on insiste plus souvent sans interrompre le travail.
          failures++;
          wait = err.retryable ? Math.min(interval, t.heartbeatRetryMs * 2 ** (failures - 1)) : interval;
          emit({ type: "heartbeat_failed", taskId: task.id, error: err, retryInMs: wait });
        }
      }
    })();

    // ---- exécution ----
    type Settled = { ok: true; outcome: TaskOutcome } | { ok: false; error: unknown } | { abandoned: true };
    let settled: Settled;
    const graceCancel = new AbortController();
    try {
      const run: Promise<Settled> = Promise.resolve()
        .then(() =>
          executor({
            task,
            signal: taskCtl.signal,
            log: (message) => emit({ type: "executor_log", taskId: task.id, message: safe(String(message)) }),
            leaseDeadline: () => lease.deadline,
          }),
        )
        .then(
          (outcome): Settled => ({ ok: true, outcome }),
          (error: unknown): Settled => ({ ok: false, error }),
        );
      // Un exécuteur interrompu qui ne rend pas la main est abandonné après un délai de grâce.
      const abandoned = new Promise<Settled>((resolve) => {
        const onAbort = () => {
          void clock.sleep(t.abortGraceMs, graceCancel.signal).then(() => {
            if (!graceCancel.signal.aborted) resolve({ abandoned: true });
          });
        };
        if (taskCtl.signal.aborted) onAbort();
        else taskCtl.signal.addEventListener("abort", onAbort, { once: true });
        graceCancel.signal.addEventListener("abort", () => taskCtl.signal.removeEventListener("abort", onAbort), { once: true });
      });
      settled = await Promise.race([run, abandoned]);
    } finally {
      graceCancel.abort();
      signal.removeEventListener("abort", onShutdown);
    }

    // Plus aucun battement de cœur ne doit croiser la soumission ou la relâche.
    hbStop.abort();
    await heartbeats;

    if ("abandoned" in settled) emit({ type: "executor_abandoned", taskId: task.id, graceMs: t.abortGraceMs });
    if (cause !== null && "ok" in settled && settled.ok && settled.outcome) await discard(settled.outcome);
    if (cause === "lease_lost") return "lost";
    if (cause === "auth") return "auth";
    if (cause === "shutdown") {
      await release(task.id, "arrêt demandé");
      return "aborted";
    }
    if ("abandoned" in settled) {
      await release(task.id, "exécuteur bloqué");
      return "failed";
    }
    if (!settled.ok) {
      const message = errorText(settled.error);
      emit({ type: "execution_failed", taskId: task.id, message });
      await release(task.id, `échec de l'exécution : ${message}`);
      return "failed";
    }
    const outcome = settled.outcome;
    if (outcome === null || typeof outcome !== "object" || (outcome.kind !== "submit" && outcome.kind !== "release")) {
      emit({ type: "execution_failed", taskId: task.id, message: "l'exécuteur n'a rendu ni résultat ni refus" });
      await release(task.id, "issue d'exécution invalide");
      return "failed";
    }
    if (outcome.kind === "release") {
      disabling = outcome.disable ?? null;
      await release(task.id, outcome.reason || "rendue par l'exécuteur");
      return "released";
    }

    // ---- contrôles locaux avant envoi ----
    const args: SubmitTaskArgs = {
      p_task_id: task.id,
      p_result: outcome.result,
      p_artifacts: outcome.artifacts ?? [],
      p_client_report: outcome.clientReport ?? null,
      p_model_info: outcome.modelInfo ?? null,
    };
    const shapeIssue =
      outcome.result === null || typeof outcome.result !== "object" || Array.isArray(outcome.result)
        ? "result doit être un objet JSON"
        : jsonProblem({ result: args.p_result, artifacts: args.p_artifacts, clientReport: args.p_client_report, modelInfo: args.p_model_info });
    const leak = shapeIssue ? null : guard.findLeak({ result: args.p_result, artifacts: args.p_artifacts, clientReport: args.p_client_report, modelInfo: args.p_model_info });
    if (shapeIssue || leak) {
      const message = shapeIssue
        ? `résultat non conforme au JSON strict (${shapeIssue})`
        : `le résultat contient un secret (${(leak as { source: string }).source}, à ${(leak as { path: string }).path}) : envoi bloqué`;
      emit({ type: "submit_blocked", taskId: task.id, message });
      await discard(outcome);
      await release(task.id, "soumission bloquée localement");
      return "failed";
    }

    // ---- soumission ----
    let ambiguous = false;
    let wait = t.retryInitialMs;
    for (let attempt = 1; ; attempt++) {
      try {
        const submissionId = await api.submit(args);
        emit({ type: "submitted", taskId: task.id, submissionId });
        summary.submissions.push({ taskId: task.id, submissionId });
        return "submitted";
      } catch (e) {
        const err = asBackendError(e);
        if (err.retryable) {
          ambiguous = true;
          if (attempt >= t.submitAttempts || signal.aborted) {
            // Si la relâche réussit, le bail était encore à nous : rien n'a été enregistré, la tâche
            // retourne simplement en file. Sinon on ne peut pas savoir.
            if (await release(task.id, `soumission impossible (${safe(err.message)})`)) {
              await discard(outcome);
              return "requeued";
            }
            emit({
              type: "submit_uncertain",
              taskId: task.id,
              message: `la soumission n'a pas pu être confirmée (${safe(err.message)}) ; si elle n'a pas été enregistrée, le bail expirera de lui-même`,
            });
            return "uncertain";
          }
          const sleepMs = jitter(wait);
          emit({ type: "submit_retry", taskId: task.id, error: err, sleepMs });
          wait = Math.min(wait * 2, t.retryMaxMs);
          await clock.sleep(sleepMs, signal);
          continue;
        }
        if (err.kind === "no_lease") {
          if (ambiguous) {
            emit({
              type: "submit_uncertain",
              taskId: task.id,
              message: "le serveur ne reconnaît plus le bail après une réponse perdue : la soumission a très probablement été enregistrée",
            });
            return "uncertain";
          }
          emit({ type: "lease_lost", taskId: task.id, message: safe(err.message) });
          await discard(outcome);
          return "lost";
        }
        if (err.kind === "auth") {
          summary.message = safe(err.message);
          return "auth";
        }
        if (!ambiguous) await discard(outcome);
        emit({ type: "submit_rejected", taskId: task.id, message: safe(err.message) });
        await release(task.id, "soumission refusée par le serveur");
        return "failed";
      }
    }
  }

  // ---------------------------------------------------------------------------------
  if (typeIds.length === 0) {
    return finish("no_executor", "aucun exécuteur disponible pour les types de tâche demandés");
  }
  emit({ type: "start", capabilities, typeIds });

  let idleMs = t.idleInitialMs;
  let retryMs = t.retryInitialMs;
  let slotMs = t.leaseSlotInitialMs;
  let consecutiveFailures = 0;
  /** Tâches rendues ou échouées dans cette session : jamais réexécutées par cette boucle. */
  const declined = new Set<string>();
  /**
   * `claim_task` ne sait pas exclure une tâche : il resservirait sans fin la tâche déjà essayée
   * en tête de file. On en GARDE donc le bail le temps de réclamer la suivante (dans la limite
   * des baux autorisés par le niveau de confiance), puis on le rend, sans pénalité.
   */
  const held: string[] = [];
  const releaseHeld = async (): Promise<string[]> => {
    const ids = held.splice(0, held.length);
    for (const id of ids) await release(id, "déjà essayée dans cette session");
    return ids;
  };
  const stop = async (reason: StopReason, message: string | null = null) => {
    await releaseHeld();
    return finish(reason, message);
  };
  const idleWait = async (skipped: string[]) => {
    const sleepMs = jitter(idleMs);
    emit(skipped.length ? { type: "skipped_repeat", taskIds: skipped, sleepMs } : { type: "idle", sleepMs });
    idleMs = Math.min(idleMs * 2, t.idleMaxMs);
    await clock.sleep(sleepMs, signal);
  };

  for (;;) {
    if (signal.aborted) return stop("aborted");
    if (options.maxTasks !== undefined && summary.processed >= options.maxTasks) return stop("max_tasks");

    let task: TaskRow | null;
    try {
      task = await api.claim(capabilities, typeIds);
    } catch (e) {
      const err = asBackendError(e);
      if (err.retryable) {
        const sleepMs = jitter(retryMs);
        emit({ type: "claim_retry", error: err, sleepMs });
        retryMs = Math.min(retryMs * 2, t.retryMaxMs);
        await clock.sleep(sleepMs, signal);
        continue;
      }
      switch (err.kind) {
        case "too_many_leases": {
          if (held.length) {
            // Nos propres baux de tâches déjà essayées occupent les places : rien d'autre d'accessible.
            const skipped = await releaseHeld();
            if (options.exitWhenIdle) return finish("idle");
            await idleWait(skipped);
            continue;
          }
          const sleepMs = jitter(slotMs);
          emit({
            type: "lease_slot_wait",
            message: `${safe(err.message)} — une autre instance ou une exécution interrompue détient un bail ; il expirera de lui-même`,
            sleepMs,
          });
          slotMs = Math.min(slotMs * 2, t.idleMaxMs);
          await clock.sleep(sleepMs, signal);
          continue;
        }
        case "daily_quota":
          return stop("daily_quota", err.message);
        case "auth":
        case "profile_missing":
          return stop("auth", err.message);
        case "protocol":
          if (err.details.taskId) await release(err.details.taskId, "tâche reçue non conforme");
          return stop("protocol", err.message);
        default:
          return stop("server_error", err.message);
      }
    }
    retryMs = t.retryInitialMs;
    slotMs = t.leaseSlotInitialMs;

    if (task === null) {
      const skipped = await releaseHeld();
      if (options.exitWhenIdle) return finish("idle");
      await idleWait(skipped);
      continue;
    }

    if (!typeIds.includes(task.type_id) || !task.required_capabilities.every((c) => capabilities.includes(c))) {
      await release(task.id, "type ou capacités non demandés");
      return stop("protocol", `le serveur a attribué une tâche « ${task.type_id} » hors de la demande`);
    }
    if (declined.has(task.id)) {
      held.push(task.id);
      continue;
    }
    await releaseHeld();
    idleMs = t.idleInitialMs;

    disabling = null;
    const end = await processTask(task);
    summary.processed++;
    switch (end) {
      case "submitted":
        summary.submitted++;
        consecutiveFailures = 0;
        break;
      case "released":
        summary.released++;
        declined.add(task.id);
        break;
      case "requeued":
        summary.released++;
        break;
      case "failed":
        summary.failed++;
        declined.add(task.id);
        consecutiveFailures++;
        break;
      case "lost":
        summary.lost++;
        consecutiveFailures++;
        break;
      case "uncertain":
        summary.uncertain++;
        break;
      case "aborted":
        return finish("aborted");
      case "auth":
        return finish("auth", summary.message ?? "session refusée par le serveur");
    }
    const off = disabling as TypeDisabling | null;
    if (off !== null) {
      const removed = typeIds.filter((id) => off.typeIds.includes(id));
      typeIds = typeIds.filter((id) => !removed.includes(id));
      emit({ type: "types_disabled", typeIds: removed, remaining: [...typeIds], message: safe(off.message) });
      if (typeIds.length === 0) return finish(off.cause, off.message);
    }
    if (consecutiveFailures >= t.maxConsecutiveFailures) {
      return finish("too_many_failures", `${consecutiveFailures} échecs consécutifs : vérifiez la configuration (terraloom doctor)`);
    }
  }
}
