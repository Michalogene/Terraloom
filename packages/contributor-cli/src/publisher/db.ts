/**
 * Accès du Publisher à Supabase avec la clé secrète du projet (RLS contournée) : lectures paginées,
 * trois écritures (`catalog_items`, suppression de tâches et d'événements ARCHIVÉS) et le ménage du
 * bucket de transit.
 *
 * Les lignes de la communauté ne passent par aucun schéma strict à la lecture : `submit_task` ne
 * contrôle que leur forme générale (porte G0 du SQL), une seule ligne extravagante ne doit ni
 * bloquer la publication des autres ni faire échouer le ménage. Chaque usage valide ce qu'il lit.
 */
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CatalogKindSchema, CatalogStatusSchema, IsoDateSchema, JsonRecordSchema, MAINTENANCE_RPC, QueueStatsRowSchema, SubmissionStatusSchema, TaskStatusSchema, UuidSchema, z } from "@terraloom/contracts";
import type { CatalogStatus, JsonRecord, QueueStatsRow } from "@terraloom/contracts";
import { BackendError, DEFAULT_REQUEST_TIMEOUT_MS, STAGING_BUCKET, STORAGE_TIMEOUT_FACTOR, classifyError, fetchWithTimeout } from "../supabase";
import type { FetchLike } from "../supabase";
import { chunks } from "./core";

// =====================================================================================
// Lignes
// =====================================================================================

/** Ligne de catalogue sans ses données (`data` n'est lu que pour les entrées à traiter). */
export const IndexRowSchema = z.object({
  id: UuidSchema,
  kind: CatalogKindSchema,
  slug: z.string(),
  version: z.number().int().positive(),
  status: CatalogStatusSchema,
  title: z.string(),
  category: z.string().nullable(),
  tags: z.array(z.string()),
  biomes: z.array(z.string()),
  content_hash: z.string().nullable(),
  source_submission_id: UuidSchema.nullable(),
  author_id: UuidSchema.nullable(),
  created_at: IsoDateSchema,
  published_at: IsoDateSchema.nullable(),
});
export type IndexRow = z.infer<typeof IndexRowSchema>;

const SubmissionSchema = z.looseObject({
  id: UuidSchema,
  task_id: UuidSchema,
  contributor_id: UuidSchema,
  status: SubmissionStatusSchema,
  result: JsonRecordSchema,
  decided_at: IsoDateSchema.nullable(),
});
/** Soumission complète (toutes ses colonnes sont gardées pour l'archive). */
export type SubmissionRecord = z.infer<typeof SubmissionSchema>;

const StagingSubmissionSchema = z.object({
  id: UuidSchema,
  status: SubmissionStatusSchema,
  artifacts: z.unknown(),
  decided_at: IsoDateSchema.nullable(),
});
export type StagingSubmission = z.infer<typeof StagingSubmissionSchema>;

const TaskSchema = z.looseObject({
  id: UuidSchema,
  type_id: z.string(),
  status: TaskStatusSchema,
  origin: z.string(),
  target_submission_id: UuidSchema.nullable(),
  completed_at: IsoDateSchema.nullable(),
});
export type TaskRecord = z.infer<typeof TaskSchema>;

const ReviewSchema = z.looseObject({ id: UuidSchema, submission_id: UuidSchema, task_id: UuidSchema });
export type ReviewRecord = z.infer<typeof ReviewSchema>;

const EventSchema = z.looseObject({ id: z.number().int(), created_at: IsoDateSchema });
export type EventRecord = z.infer<typeof EventSchema>;

export interface CatalogIndex {
  rows: IndexRow[];
  /** Lignes illisibles (identifiants quand ils sont lisibles) : signalées, jamais publiées. */
  malformed: string[];
}

export interface CatalogPatch {
  status?: CatalogStatus;
  published_at?: string;
  data?: JsonRecord;
  content_hash?: string;
}

export interface StagingFile {
  path: string;
  bytes: number | null;
  /** Instant de dépôt (ms) ; null si inconnu. */
  createdAt: number | null;
}

export interface StagingListing {
  files: StagingFile[];
  /** Faux si la limite de lecture a été atteinte : le reste sera vu au passage suivant. */
  complete: boolean;
}

export interface PublisherDb {
  /** Requête légère : garde le projet actif (ARCHITECTURE.md §4.4) et donne l'état de la file. */
  heartbeat(): Promise<QueueStatsRow | null>;
  /** Ménage de la base (`run_maintenance`) : baux expirés, dépouillements bloqués, réalimentation. */
  maintenance(): Promise<void>;
  /** Entrées candidates et publiées du catalogue. */
  catalogIndex(): Promise<CatalogIndex>;
  /** `data` d'entrées précises. */
  catalogData(ids: readonly string[]): Promise<Map<string, JsonRecord>>;
  /** Pseudos vérifiés des auteurs. */
  handles(profileIds: readonly string[]): Promise<Map<string, string>>;
  submissions(ids: readonly string[]): Promise<Map<string, SubmissionRecord>>;
  /** Modifie une entrée encore candidate ou publiée ; faux si elle a changé d'état entre-temps. */
  updateCatalog(id: string, patch: CatalogPatch): Promise<boolean>;

  /** Soumissions en revue, ou décidées depuis `decidedSince`. */
  stagingSubmissions(decidedSince: string): Promise<StagingSubmission[]>;
  listStaging(maxFiles: number, signal: AbortSignal): Promise<StagingListing>;
  removeStaging(paths: readonly string[]): Promise<number>;

  /** Tâches de production ou méta terminées avant `cutoff`, des plus anciennes aux plus récentes. */
  archivableTasks(cutoff: string, limit: number): Promise<TaskRecord[]>;
  submissionsOfTasks(taskIds: readonly string[]): Promise<SubmissionRecord[]>;
  reviewTasksOf(submissionIds: readonly string[]): Promise<TaskRecord[]>;
  reviewsOf(submissionIds: readonly string[]): Promise<ReviewRecord[]>;
  /** Supprime des tâches toujours terminées ; soumissions, revues et tâches de revue suivent en cascade. */
  deleteTasks(taskIds: readonly string[], cutoff: string): Promise<string[]>;
  archivableEvents(cutoff: string, limit: number): Promise<EventRecord[]>;
  deleteEvents(ids: readonly number[], cutoff: string): Promise<number>;
}

// =====================================================================================
// Client réel
// =====================================================================================

const PAGE_SIZE = 1000;
/** Garde-fou : nombre maximal de lignes lues par requête logique. */
const MAX_ROWS = 200_000;
/** Identifiants par requête : l'adresse d'une requête PostgREST reste courte. */
const IDS_PER_QUERY = 50;
const STAGING_PAGE = 1000;
const REMOVE_BATCH = 100;

export const TERMINAL_STATUSES = ["accepted", "dead"] as const;
const LIVE_CATALOG_STATUSES = ["candidate", "published"] as const;

interface PageResult {
  data: unknown;
  error: { message: string; code?: string | null } | null;
  status: number;
}

function rowsOf<T>(schema: z.ZodType<T>, data: unknown, what: string): T[] {
  if (!Array.isArray(data)) throw new BackendError("protocol", `${what} : tableau attendu.`);
  return data.map((row) => {
    const r = schema.safeParse(row);
    if (!r.success) throw new BackendError("protocol", `${what} : ligne non conforme (${r.error.issues[0]?.path.join(".") ?? "?"}).`);
    return r.data;
  });
}

/** Une page triée par identifiant ; `after` = dernier identifiant de la page précédente. */
type FetchPage = (after: string | null, size: number) => PromiseLike<PageResult>;

/**
 * Lit toutes les pages par identifiant croissant (« keyset ») : une ligne ajoutée ou retirée pendant
 * la lecture ne décale pas les autres, contrairement à un décalage numérique.
 */
async function pages(what: string, fetchPage: FetchPage): Promise<unknown[]> {
  const out: unknown[] = [];
  let after: string | null = null;
  while (out.length < MAX_ROWS) {
    const r: PageResult = await fetchPage(after, PAGE_SIZE);
    if (r.error) throw classifyError(r.error, r.status);
    if (!Array.isArray(r.data)) throw new BackendError("protocol", `${what} : tableau attendu.`);
    const rows = r.data as unknown[];
    out.push(...rows);
    if (rows.length < PAGE_SIZE) return out;
    const last: unknown = (rows[rows.length - 1] as { id?: unknown } | null)?.id;
    if (typeof last !== "string") throw new BackendError("protocol", `${what} : ligne sans identifiant.`);
    after = last;
  }
  throw new BackendError("protocol", `${what} : plus de ${MAX_ROWS} lignes.`);
}

/** Une seule page, de `limit` lignes au plus (borné par la taille de page de PostgREST). */
async function firstPage(what: string, limit: number, fetchPage: (size: number) => PromiseLike<PageResult>): Promise<unknown[]> {
  const r = await fetchPage(Math.min(limit, PAGE_SIZE));
  if (r.error) throw classifyError(r.error, r.status);
  if (!Array.isArray(r.data)) throw new BackendError("protocol", `${what} : tableau attendu.`);
  return r.data as unknown[];
}

interface StorageLikeError {
  message: string;
  status?: number | undefined;
  statusCode?: string | undefined;
}

function storageError(error: StorageLikeError): BackendError {
  const code = Number(error.statusCode ?? Number.NaN);
  const status = Number.isInteger(code) ? code : error.status;
  const d = { code: error.statusCode, status };
  const message = `bucket ${STAGING_BUCKET} : ${error.message}`;
  if (status === undefined) return new BackendError("network", message, d);
  if (status === 401 || status === 403) return new BackendError("auth", message, d);
  if (status >= 500 || status === 429 || status === 408) return new BackendError("server_busy", message, d);
  return new BackendError("server", message, d);
}

export interface PublisherDbOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
}

export function createPublisherClient(url: string, serviceKey: string, options: PublisherDbOptions = {}): SupabaseClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS * 2;
  const base = options.fetch ?? globalThis.fetch;
  const json = fetchWithTimeout(base, timeoutMs);
  const files = fetchWithTimeout(base, timeoutMs * STORAGE_TIMEOUT_FACTOR);
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    // Les nouveaux essais sont décidés ici (`retrying`), avec l'horloge et l'interruption du Publisher.
    db: { retry: false },
    global: {
      fetch: (input, init) => ((typeof input === "string" ? input : input instanceof URL ? input.href : input.url).startsWith(`${url}/storage/v1/`) ? files : json)(input, init),
      headers: { "X-Client-Info": "terraloom-publisher" },
    },
  });
}

export function createPublisherDb(client: SupabaseClient): PublisherDb {
  const bucket = () => client.storage.from(STAGING_BUCKET);

  /** `select` par paquets d'identifiants, chaque paquet paginé (un identifiant peut avoir plusieurs lignes). */
  async function byIds<T>(table: string, columns: string, column: string, ids: readonly string[], schema: z.ZodType<T>): Promise<T[]> {
    const out: T[] = [];
    for (const part of chunks([...new Set(ids)].sort(), IDS_PER_QUERY)) {
      const rows = await pages(table, (after, size) => {
        const q = client.from(table).select(columns).in(column, part);
        return (after === null ? q : q.gt("id", after)).order("id", { ascending: true }).limit(size);
      });
      out.push(...rowsOf(schema, rows, table));
    }
    return out;
  }

  return {
    async heartbeat() {
      const r = await client.from("queue_stats").select("*").maybeSingle();
      if (r.error) throw classifyError(r.error, r.status);
      const parsed = QueueStatsRowSchema.safeParse(r.data);
      return parsed.success ? parsed.data : null;
    },
    async maintenance() {
      const r = await client.rpc(MAINTENANCE_RPC);
      if (r.error) throw classifyError(r.error, r.status);
    },
    async catalogIndex() {
      const rows: IndexRow[] = [];
      const malformed: string[] = [];
      const raw = await pages("catalog_items", (after, size) => {
        const q = client
          .from("catalog_items")
          .select("id,kind,slug,version,status,title,category,tags,biomes,content_hash,source_submission_id,author_id,created_at,published_at")
          .in("status", [...LIVE_CATALOG_STATUSES]);
        return (after === null ? q : q.gt("id", after)).order("id", { ascending: true }).limit(size);
      });
      for (const row of raw) {
        const parsed = IndexRowSchema.safeParse(row);
        if (parsed.success) rows.push(parsed.data);
        else malformed.push(String((row as { id?: unknown } | null)?.id ?? "?"));
      }
      return { rows, malformed };
    },
    async catalogData(ids) {
      const rows = await byIds("catalog_items", "id,data", "id", ids, z.object({ id: UuidSchema, data: JsonRecordSchema }));
      return new Map(rows.map((r) => [r.id, r.data]));
    },
    async handles(profileIds) {
      const rows = await byIds("profiles", "id,handle", "id", profileIds, z.object({ id: UuidSchema, handle: z.string() }));
      return new Map(rows.map((r) => [r.id, r.handle]));
    },
    async submissions(ids) {
      const rows = await byIds("submissions", "*", "id", ids, SubmissionSchema);
      return new Map(rows.map((r) => [r.id, r]));
    },
    async updateCatalog(id, patch) {
      const r = await client.from("catalog_items").update(patch).eq("id", id).in("status", [...LIVE_CATALOG_STATUSES]).select("id");
      if (r.error) throw classifyError(r.error, r.status);
      return Array.isArray(r.data) && r.data.length === 1;
    },

    async stagingSubmissions(decidedSince) {
      const columns = "id,status,artifacts,decided_at";
      const live = await pages("submissions", (after, size) => {
        const q = client.from("submissions").select(columns).eq("status", "in_review");
        return (after === null ? q : q.gt("id", after)).order("id", { ascending: true }).limit(size);
      });
      const recent = await pages("submissions", (after, size) => {
        const q = client.from("submissions").select(columns).neq("status", "in_review").gte("decided_at", decidedSince);
        return (after === null ? q : q.gt("id", after)).order("id", { ascending: true }).limit(size);
      });
      return rowsOf(StagingSubmissionSchema, [...live, ...recent], "submissions");
    },
    async listStaging(maxFiles, signal) {
      const files: StagingFile[] = [];
      const folders: string[] = [""];
      while (folders.length > 0) {
        const folder = folders.pop() as string;
        for (let offset = 0; ; offset += STAGING_PAGE) {
          signal.throwIfAborted();
          if (files.length >= maxFiles) return { files, complete: false };
          const { data, error } = await bucket().list(folder, { limit: STAGING_PAGE, offset, sortBy: { column: "name", order: "asc" } });
          if (error) throw storageError(error);
          for (const entry of data) {
            const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
            if (entry.id === null) {
              folders.push(path);
              continue;
            }
            const size: unknown = (entry.metadata as { size?: unknown } | null)?.size;
            const at = entry.created_at ? Date.parse(entry.created_at) : Number.NaN;
            files.push({ path, bytes: typeof size === "number" ? size : null, createdAt: Number.isFinite(at) ? at : null });
          }
          if (data.length < STAGING_PAGE) break;
        }
      }
      return { files, complete: true };
    },
    async removeStaging(paths) {
      let removed = 0;
      for (const part of chunks(paths, REMOVE_BATCH)) {
        const { data, error } = await bucket().remove([...part]);
        if (error) throw storageError(error);
        removed += data.length;
      }
      return removed;
    },

    async archivableTasks(cutoff, limit) {
      const rows = await firstPage("tasks", limit, (size) =>
        client
          .from("tasks")
          .select("*")
          .in("status", [...TERMINAL_STATUSES])
          .lt("completed_at", cutoff)
          // Une tâche d'amorçage effacée renaîtrait au prochain passage de schema.sql (rejouable).
          .neq("origin", "seed")
          // Une tâche de revue n'est archivée qu'avec la soumission qu'elle juge.
          .is("target_submission_id", null)
          .order("completed_at", { ascending: true })
          .order("id", { ascending: true })
          .limit(size),
      );
      return rowsOf(TaskSchema, rows, "tasks");
    },
    submissionsOfTasks: (taskIds) => byIds("submissions", "*", "task_id", taskIds, SubmissionSchema),
    reviewTasksOf: (submissionIds) => byIds("tasks", "*", "target_submission_id", submissionIds, TaskSchema),
    reviewsOf: (submissionIds) => byIds("reviews", "*", "submission_id", submissionIds, ReviewSchema),
    async deleteTasks(taskIds, cutoff) {
      const deleted: string[] = [];
      for (const part of chunks(taskIds, IDS_PER_QUERY)) {
        const r = await client
          .from("tasks")
          .delete()
          .in("id", [...part])
          .in("status", [...TERMINAL_STATUSES])
          .lt("completed_at", cutoff)
          .select("id");
        if (r.error) throw classifyError(r.error, r.status);
        deleted.push(...rowsOf(z.object({ id: UuidSchema }), r.data, "tasks").map((x) => x.id));
      }
      return deleted;
    },
    async archivableEvents(cutoff, limit) {
      const rows = await firstPage("contribution_events", limit, (size) => client.from("contribution_events").select("*").lt("created_at", cutoff).order("id", { ascending: true }).limit(size));
      return rowsOf(EventSchema, rows, "contribution_events");
    },
    async deleteEvents(ids, cutoff) {
      let deleted = 0;
      for (const part of chunks(ids, IDS_PER_QUERY * 4)) {
        const r = await client
          .from("contribution_events")
          .delete()
          .in("id", [...part])
          .lt("created_at", cutoff)
          .select("id");
        if (r.error) throw classifyError(r.error, r.status);
        deleted += Array.isArray(r.data) ? r.data.length : 0;
      }
      return deleted;
    },
  };
}

/** Lectures réelles, écritures ignorées (`--dry-run`). */
export function createDryRunDb(db: PublisherDb): PublisherDb {
  return {
    ...db,
    maintenance: async () => undefined,
    updateCatalog: async () => true,
    removeStaging: async (paths) => paths.length,
    deleteTasks: async (ids) => [...ids],
    deleteEvents: async (ids) => ids.length,
  };
}
