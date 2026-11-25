/**
 * Archivage des lignes anciennes vers des fichiers statiques (ARCHITECTURE.md §4.4) : la base ne
 * garde que le travail en cours et le catalogue.
 *
 * Une UNITÉ d'archive est une tâche de production (ou méta) terminée, avec TOUTES ses soumissions,
 * leurs tâches de revue et leurs revues : c'est exactement ce que la suppression de la tâche emporte
 * en cascade (schema.sql §2). Rien n'est donc effacé qui ne soit dans le fichier.
 *
 * Ordre immuable : écrire le fichier → le RELIRE et comparer son empreinte → l'inscrire à l'index →
 * effacer les lignes. Un arrêt en route laisse au pire un fichier en double, jamais un trou.
 *
 * Ne sont jamais archivées : les tâches d'amorçage (schema.sql les recréerait), une unité dont une
 * revue court encore, un asset accepté qui n'est pas encore publié (sa recette est dans la soumission).
 */
import { gunzipSync, gzipSync } from "node:zlib";
import { IsoDateSchema, Sha256Schema, z } from "@terraloom/contracts";
import { canonical } from "../executors/canonical";
import type { SecretGuard } from "../secrets";
import { PublisherError, STORE_PATHS, compareText, sha256Hex } from "./core";
import type { EventRecord, PublisherDb, ReviewRecord, SubmissionRecord, TaskRecord } from "./db";
import { TERMINAL_STATUSES } from "./db";
import { MAX_STORE_JSON_BYTES, readJson, storeFile } from "./store";
import type { PublishStore } from "./store";

const DAY_MS = 86_400_000;

export interface ArchiveLimits {
  /** Âge minimal d'une tâche terminée. */
  taskRetentionMs: number;
  /** Âge minimal d'un événement (le classement n'en lit que 30 jours). */
  eventRetentionMs: number;
  /** Lignes lues par passage (1000 au plus, la taille de page de PostgREST). */
  maxTasks: number;
  maxEvents: number;
}

export const DEFAULT_ARCHIVE: ArchiveLimits = { taskRetentionMs: 45 * DAY_MS, eventRetentionMs: 180 * DAY_MS, maxTasks: 1000, maxEvents: 1000 };
/**
 * Planchers : le classement public compte 30 jours d'événements, et `replenish_queue` regarde les
 * méta-tâches de la dernière semaine.
 */
export const MIN_TASK_RETENTION_MS = 14 * DAY_MS;
export const MIN_EVENT_RETENTION_MS = 45 * DAY_MS;

// =====================================================================================
// Index public
// =====================================================================================

const ArchiveEntrySchema = z.object({
  path: z.string(),
  kind: z.enum(["tasks", "events"]),
  count: z.number().int().positive(),
  bytes: z.number().int().positive(),
  sha256: Sha256Schema,
  /** Plus ancienne et plus récente ligne du fichier. */
  from: IsoDateSchema,
  to: IsoDateSchema,
  archivedAt: IsoDateSchema,
});
export type ArchiveEntry = z.infer<typeof ArchiveEntrySchema>;

const ArchiveIndexSchema = z.object({
  format: z.literal("terraloom.archive-index"),
  formatVersion: z.literal(1),
  files: z.array(ArchiveEntrySchema),
});
export type ArchiveIndex = z.infer<typeof ArchiveIndexSchema>;

async function loadIndex(store: PublishStore, signal: AbortSignal): Promise<ArchiveIndex> {
  if (!(await store.exists(STORE_PATHS.archiveIndex, signal))) return { format: "terraloom.archive-index", formatVersion: 1, files: [] };
  const parsed = ArchiveIndexSchema.safeParse(await readJson(store, STORE_PATHS.archiveIndex, signal));
  // Un index illisible n'est jamais remplacé : on perdrait la liste des archives.
  if (!parsed.success) throw new PublisherError("guard", `${STORE_PATHS.archiveIndex} illisible : archivage suspendu jusqu'à sa réparation`);
  return parsed.data;
}

// =====================================================================================
// Unités
// =====================================================================================

export interface ArchiveUnit {
  task: TaskRecord;
  submissions: SubmissionRecord[];
  reviewTasks: TaskRecord[];
  reviews: ReviewRecord[];
}

const isTerminal = (status: string) => (TERMINAL_STATUSES as readonly string[]).includes(status);

/** Raison de ne pas archiver une unité ; null si elle est prête. */
export function unitBlocker(unit: ArchiveUnit, cutoffMs: number, pendingSubmissions: ReadonlySet<string>): string | null {
  if (!isTerminal(unit.task.status)) return "tâche non terminée";
  for (const s of unit.submissions) {
    if (s.status === "in_review" || s.decided_at === null) return "soumission en revue";
    if (!(Date.parse(s.decided_at) < cutoffMs)) return "soumission décidée récemment";
    if (pendingSubmissions.has(s.id)) return "asset accepté pas encore publié";
  }
  for (const t of unit.reviewTasks) if (!isTerminal(t.status)) return "revue en cours";
  return null;
}

const byId = <T extends { id: string }>(rows: readonly T[]) => [...rows].sort((a, b) => compareText(a.id, b.id));

/** Rassemble les unités de tâches terminées. */
export async function collectUnits(db: PublisherDb, tasks: readonly TaskRecord[]): Promise<ArchiveUnit[]> {
  const submissions = await db.submissionsOfTasks(tasks.map((t) => t.id));
  const submissionIds = submissions.map((s) => s.id);
  const [reviewTasks, reviews] = [await db.reviewTasksOf(submissionIds), await db.reviewsOf(submissionIds)];
  const group = <T>(rows: readonly T[], key: (row: T) => string) => {
    const out = new Map<string, T[]>();
    for (const r of rows) {
      const list = out.get(key(r));
      if (list) list.push(r);
      else out.set(key(r), [r]);
    }
    return out;
  };
  const subsOf = group(submissions, (s) => s.task_id);
  const tasksOf = group(reviewTasks, (t) => t.target_submission_id as string);
  const reviewsOf = group(reviews, (r) => r.submission_id);
  return tasks.map((task) => {
    const subs = byId(subsOf.get(task.id) ?? []);
    return {
      task,
      submissions: subs,
      reviewTasks: byId(subs.flatMap((s) => tasksOf.get(s.id) ?? [])),
      reviews: byId(subs.flatMap((s) => reviewsOf.get(s.id) ?? [])),
    };
  });
}

// =====================================================================================
// Fichiers
// =====================================================================================

/** Masque dans toute chaîne ce qui ressemble à un secret : l'archive est publique et définitive. */
export function redactDeep(value: unknown, guard: SecretGuard): unknown {
  if (typeof value === "string") return guard.redact(value);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, guard));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [guard.redact(k), redactDeep(v, guard)]));
  }
  return value;
}

interface Payload {
  kind: ArchiveEntry["kind"];
  lines: unknown[];
  from: string;
  to: string;
}

/** Écrit un fichier d'archive, le relit, puis l'inscrit à l'index. Après cela seulement, on peut effacer. */
async function commitArchive(store: PublishStore, payload: Payload, nowIso: string, guard: SecretGuard, signal: AbortSignal): Promise<ArchiveEntry> {
  const index = await loadIndex(store, signal);
  const text = payload.lines.map((l) => `${canonical(redactDeep(l, guard))}\n`).join("");
  const data = new Uint8Array(gzipSync(text, { level: 9 }));
  const sha256 = sha256Hex(data);
  const path = STORE_PATHS.archive(payload.kind, payload.to.slice(0, 7), sha256);
  await store.write([storeFile(path, data, "immutable")], `archive: ${payload.kind} (${payload.lines.length})`, signal);
  const back = await store.read(path, signal);
  if (back === null || sha256Hex(back) !== sha256 || gunzipSync(back, { maxOutputLength: MAX_STORE_JSON_BYTES }).toString("utf8") !== text) {
    throw new PublisherError("guard", `${path} relu différent de ce qui a été écrit : aucune ligne n'est effacée`);
  }
  const entry: ArchiveEntry = { path, kind: payload.kind, count: payload.lines.length, bytes: data.length, sha256, from: payload.from, to: payload.to, archivedAt: nowIso };
  const files = [...index.files.filter((f) => f.path !== path), entry].sort((a, b) => compareText(a.archivedAt, b.archivedAt) || compareText(a.path, b.path));
  await store.write([storeFile(STORE_PATHS.archiveIndex, canonical({ ...index, files }), "revalidate")], "archive: index", signal);
  return entry;
}

// =====================================================================================
// Passage complet
// =====================================================================================

export interface ArchiveOptions {
  nowMs: number;
  limits?: ArchiveLimits;
  /** Soumissions acceptées dont l'asset n'est pas encore publié. */
  pendingSubmissions: ReadonlySet<string>;
  guard: SecretGuard;
  signal: AbortSignal;
}

export interface ArchiveOutcome {
  entries: ArchiveEntry[];
  tasks: number;
  submissions: number;
  reviews: number;
  events: number;
  /** Unités gardées, par raison. */
  blocked: Record<string, number>;
}

const iso = (ms: number) => new Date(ms).toISOString();

export async function archiveOldRows(db: PublisherDb, store: PublishStore, options: ArchiveOptions): Promise<ArchiveOutcome> {
  const limits = options.limits ?? DEFAULT_ARCHIVE;
  if (limits.taskRetentionMs < MIN_TASK_RETENTION_MS || limits.eventRetentionMs < MIN_EVENT_RETENTION_MS) {
    throw new PublisherError("config", "durée de conservation trop courte : 14 jours au moins pour les tâches, 45 pour les événements");
  }
  const out: ArchiveOutcome = { entries: [], tasks: 0, submissions: 0, reviews: 0, events: 0, blocked: {} };
  const nowIso = iso(options.nowMs);

  // ---------- tâches
  const cutoffMs = options.nowMs - limits.taskRetentionMs;
  const tasks = await db.archivableTasks(iso(cutoffMs), limits.maxTasks);
  const ready: ArchiveUnit[] = [];
  for (const unit of await collectUnits(db, tasks)) {
    const blocker = unitBlocker(unit, cutoffMs, options.pendingSubmissions);
    if (blocker) out.blocked[blocker] = (out.blocked[blocker] ?? 0) + 1;
    else ready.push(unit);
  }
  if (ready.length > 0) {
    options.signal.throwIfAborted();
    const dates = ready.map((u) => u.task.completed_at as string).sort(compareText);
    const lines = ready.map((u) => ({ format: "terraloom.archive", formatVersion: 1, kind: "task", task: u.task, submissions: u.submissions, reviewTasks: u.reviewTasks, reviews: u.reviews }));
    out.entries.push(await commitArchive(store, { kind: "tasks", lines, from: dates[0] as string, to: dates[dates.length - 1] as string }, nowIso, options.guard, options.signal));
    const deleted = new Set(await db.deleteTasks(ready.map((u) => u.task.id), iso(cutoffMs)));
    out.tasks = deleted.size;
    for (const u of ready) {
      if (!deleted.has(u.task.id)) continue;
      out.submissions += u.submissions.length;
      out.reviews += u.reviews.length;
    }
  }

  // ---------- événements
  const eventCutoff = iso(options.nowMs - limits.eventRetentionMs);
  const events: EventRecord[] = await db.archivableEvents(eventCutoff, limits.maxEvents);
  if (events.length > 0) {
    options.signal.throwIfAborted();
    const dates = events.map((e) => e.created_at).sort(compareText);
    const lines = events.map((event) => ({ format: "terraloom.archive", formatVersion: 1, kind: "event", event }));
    out.entries.push(await commitArchive(store, { kind: "events", lines, from: dates[0] as string, to: dates[dates.length - 1] as string }, nowIso, options.guard, options.signal));
    out.events = await db.deleteEvents(events.map((e) => e.id), eventCutoff);
  }
  return out;
}
