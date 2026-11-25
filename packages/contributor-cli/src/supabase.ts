/**
 * Accès à Supabase : les quatre RPC du protocole de tâches (supabase/schema.sql §7), quelques
 * lectures pour `status` et `doctor`, et la classification des erreurs.
 *
 * Le CLI n'écrit JAMAIS directement dans une table : toute écriture passe par `claim_task`,
 * `heartbeat_task`, `release_task` et `submit_task` (security definer, RLS partout).
 * Les réponses sont confrontées aux schémas des contrats (`TaskRowSchema`…), miroirs exacts du SQL.
 */
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CatalogItemRowSchema,
  IsoDateSchema,
  ProfileRowSchema,
  QueueStatsRowSchema,
  RPC,
  SubmissionRowSchema,
  TaskRowSchema,
  TaskTypeRowSchema,
  UuidSchema,
  z,
} from "@terraloom/contracts";
import type {
  Capability,
  CatalogItemRow,
  CatalogKind,
  ClaimTaskArgs,
  HeartbeatTaskArgs,
  ProfileRow,
  QueueStatsRow,
  ReleaseTaskArgs,
  SubmissionRow,
  SubmitTaskArgs,
  TaskRow,
  TaskTypeId,
  TaskTypeRow,
} from "@terraloom/contracts";
import type { SessionStorage } from "./config";

// =====================================================================================
// Erreurs
// =====================================================================================

export type BackendErrorKind =
  /** Réseau injoignable, délai dépassé : réessayable. */
  | "network"
  /** Erreur transitoire du serveur (5xx, conflit de sérialisation…) : réessayable. */
  | "server_busy"
  /** Session absente, expirée ou refusée : il faut `terraloom login`. */
  | "auth"
  /** Le compte n'a pas de profil (déclencheur d'inscription absent ?). */
  | "profile_missing"
  /** La tâche n'a pas (ou plus) de bail actif à notre nom. */
  | "no_lease"
  /** Trop de baux simultanés pour le niveau de confiance. */
  | "too_many_leases"
  /** Quota quotidien de soumissions atteint. */
  | "daily_quota"
  /** Porte G0 du serveur : le résultat est mal formé. */
  | "invalid_result"
  /** Réponse inattendue : schéma non déployé, version incompatible… */
  | "protocol"
  /** Toute autre erreur du serveur, non réessayable. */
  | "server";

const RETRYABLE: ReadonlySet<BackendErrorKind> = new Set(["network", "server_busy"]);

export class BackendError extends Error {
  override readonly name = "BackendError";
  readonly retryable: boolean;
  constructor(
    readonly kind: BackendErrorKind,
    message: string,
    readonly details: { code?: string | undefined; status?: number | undefined; taskId?: string | undefined } = {},
  ) {
    super(message);
    this.retryable = RETRYABLE.has(kind);
  }
}

/** Forme d'erreur renvoyée par PostgREST (et par supabase-js en cas d'échec réseau : status 0, code ""). */
export interface PostgrestLikeError {
  message: string;
  code?: string | null | undefined;
  details?: string | null | undefined;
  hint?: string | null | undefined;
}

/** Traduit une erreur PostgREST / Postgres en `BackendError` typée. */
export function classifyError(error: PostgrestLikeError, status?: number): BackendError {
  const code = error.code ?? "";
  const message = error.message || "erreur inconnue";
  const d = { code: code || undefined, status };
  if (status === 0 || (!code && /fetch|network|ECONN|ENOTFOUND|EAI_AGAIN|timeout|aborted|socket/i.test(message))) {
    return new BackendError("network", `Supabase injoignable : ${message}`, d);
  }
  if (code === "28000" || code === "42501" || /^PGRST30[0-3]$/.test(code) || status === 401) {
    return new BackendError("auth", `Authentification refusée : ${message}. Lancez « terraloom login ».`, d);
  }
  if (code === "P0002") {
    return /profil/i.test(message)
      ? new BackendError("profile_missing", `Profil introuvable : ${message}`, d)
      : new BackendError("no_lease", message, d);
  }
  if (code === "P0001") {
    if (/quota/i.test(message)) return new BackendError("daily_quota", message, d);
    if (/trop de t[âa]ches/i.test(message)) return new BackendError("too_many_leases", message, d);
    return new BackendError("server", message, d);
  }
  if (code === "22023" || code === "22P02") return new BackendError("invalid_result", message, d);
  if (code === "PGRST202" || code === "PGRST205" || code === "42883" || code === "42P01") {
    return new BackendError("protocol", `Schéma Supabase absent ou incompatible : ${message}`, d);
  }
  if (
    code === "40001" ||
    code === "40P01" ||
    code === "57014" ||
    code === "53300" ||
    /^PGRST00[0-3]$/.test(code) ||
    (status !== undefined && (status >= 500 || status === 429 || status === 408))
  ) {
    return new BackendError("server_busy", `Serveur momentanément indisponible : ${message}`, d);
  }
  return new BackendError("server", message, d);
}

// =====================================================================================
// RPC du protocole de tâches
// =====================================================================================

export interface RpcResult {
  data: unknown;
  error: PostgrestLikeError | null;
  status?: number | undefined;
}

/** Le strict nécessaire d'un client Supabase pour le protocole de tâches (remplaçable par un faux). */
export interface RpcClient {
  rpc(fn: string, args: Record<string, unknown>): Promise<RpcResult>;
}

export function rpcClientFrom(client: SupabaseClient): RpcClient {
  return {
    async rpc(fn, args) {
      const r = await client.rpc(fn, args);
      return { data: r.data as unknown, error: r.error, status: r.status };
    },
  };
}

export interface TaskApi {
  /**
   * Réclame la meilleure tâche disponible ; null si la file est vide pour ce contributeur.
   * `excludeTaskIds` : tâches à ne pas resservir (MAX_EXCLUDED_TASKS au plus).
   */
  claim(capabilities: readonly Capability[], typeIds: readonly TaskTypeId[] | null, excludeTaskIds?: readonly string[]): Promise<TaskRow | null>;
  /** Prolonge le bail ; renvoie la nouvelle échéance (horodatage ISO du serveur). */
  heartbeat(taskId: string): Promise<string>;
  /** Rend la tâche à la file, sans pénalité. */
  release(taskId: string): Promise<void>;
  /** Soumet le résultat ; renvoie l'id de la soumission (ou de la revue). */
  submit(args: SubmitTaskArgs): Promise<string>;
}

function extractTaskId(row: unknown): string | undefined {
  if (row && typeof row === "object" && "id" in row) {
    const id = (row as { id: unknown }).id;
    if (UuidSchema.safeParse(id).success) return id as string;
  }
  return undefined;
}

export function createTaskApi(client: RpcClient): TaskApi {
  async function call(fn: string, args: object): Promise<unknown> {
    let r: RpcResult;
    try {
      r = await client.rpc(fn, args as Record<string, unknown>);
    } catch (e) {
      // supabase-js ne lève pas en temps normal ; un faux client ou un `fetch` défaillant peut le faire.
      throw classifyError({ message: e instanceof Error ? `${e.name}: ${e.message}` : String(e), code: "" }, 0);
    }
    if (r.error) throw classifyError(r.error, r.status);
    return r.data;
  }

  return {
    async claim(capabilities, typeIds, excludeTaskIds = []) {
      const args: ClaimTaskArgs = {
        p_capabilities: [...capabilities],
        p_type_ids: typeIds === null ? null : [...typeIds],
        ...(excludeTaskIds.length > 0 ? { p_exclude_task_ids: [...excludeTaskIds] } : {}),
      };
      const data = await call(RPC.claimTask, args);
      const rows = data === null ? [] : Array.isArray(data) ? data : [data];
      if (rows.length === 0) return null;
      if (rows.length > 1) throw new BackendError("protocol", `claim_task a renvoyé ${rows.length} lignes (0 ou 1 attendue).`);
      const parsed = TaskRowSchema.safeParse(rows[0]);
      if (!parsed.success) {
        const where = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} : ${i.message}`).join(" ; ");
        throw new BackendError("protocol", `Tâche reçue non conforme au contrat (${where}).`, { taskId: extractTaskId(rows[0]) });
      }
      const task = parsed.data;
      if (task.status !== "leased" || task.lease_expires_at === null || !Number.isFinite(Date.parse(task.lease_expires_at))) {
        throw new BackendError("protocol", "Tâche reçue sans bail valide.", { taskId: task.id });
      }
      return task;
    },
    async heartbeat(taskId) {
      const args: HeartbeatTaskArgs = { p_task_id: taskId };
      const data = await call(RPC.heartbeatTask, args);
      const parsed = IsoDateSchema.safeParse(data);
      if (!parsed.success || !Number.isFinite(Date.parse(parsed.data))) {
        throw new BackendError("protocol", "heartbeat_task a renvoyé une échéance illisible.", { taskId });
      }
      return parsed.data;
    },
    async release(taskId) {
      const args: ReleaseTaskArgs = { p_task_id: taskId };
      await call(RPC.releaseTask, args);
    },
    async submit(args) {
      const data = await call(RPC.submitTask, args);
      const parsed = UuidSchema.safeParse(data);
      if (!parsed.success) throw new BackendError("protocol", "submit_task n'a pas renvoyé d'identifiant.", { taskId: args.p_task_id });
      return parsed.data;
    },
  };
}

// =====================================================================================
// Authentification (sous-ensemble de supabase-js utilisé par le CLI)
// =====================================================================================

export interface AuthLikeError {
  message: string;
  name?: string | undefined;
  status?: number | undefined;
  code?: string | undefined;
}
export interface AuthUserLike {
  id: string;
  email?: string | undefined;
}
export interface AuthSessionLike {
  user: AuthUserLike;
  /** Échéance du jeton d'accès, en secondes Unix. */
  expires_at?: number | undefined;
}
export interface AuthSessionResult {
  data: { session: AuthSessionLike | null; user: AuthUserLike | null };
  error: AuthLikeError | null;
}

export type OtpVerification =
  | { email: string; token: string; type: "email" }
  | { token_hash: string; type: "email" | "magiclink" | "signup" };

export interface AuthClient {
  signInWithOtp(credentials: { email: string; options: { shouldCreateUser: boolean } }): Promise<{ error: AuthLikeError | null }>;
  verifyOtp(params: OtpVerification): Promise<AuthSessionResult>;
  signInWithOAuth(credentials: {
    provider: "github";
    options: { redirectTo: string; skipBrowserRedirect: boolean };
  }): Promise<{ data: { url: string | null }; error: AuthLikeError | null }>;
  exchangeCodeForSession(code: string): Promise<AuthSessionResult>;
  getUser(): Promise<{ data: { user: AuthUserLike | null }; error: AuthLikeError | null }>;
  signOut(options: { scope: "local" }): Promise<{ error: AuthLikeError | null }>;
}

// =====================================================================================
// Lectures pour `status` et `doctor`
// =====================================================================================

export interface CurrentUser {
  id: string;
  email: string | null;
}

export interface TaskTypesReport {
  known: TaskTypeRow[];
  /** Types présents en base mais inconnus de cette version du CLI (ou non conformes). */
  unknownIds: string[];
}

export interface AccountApi {
  /** Utilisateur de la session, vérifié par le serveur ; null si non connecté. */
  currentUser(): Promise<CurrentUser | null>;
  profile(userId: string): Promise<ProfileRow | null>;
  /** Baux actifs détenus par ce contributeur (toutes machines confondues). */
  myLeases(userId: string): Promise<TaskRow[]>;
  /** Nombre de soumissions depuis l'instant donné. */
  submissionsSince(userId: string, sinceIso: string): Promise<number>;
  queueStats(): Promise<QueueStatsRow | null>;
  taskTypes(): Promise<TaskTypesReport>;
  /** Ferme la session locale (les jetons sont effacés du disque). */
  signOut(): Promise<void>;
}

function isSessionMissing(error: AuthLikeError): boolean {
  return error.name === "AuthSessionMissingError" || error.status === 401 || error.status === 403 || error.code === "session_not_found" || error.code === "bad_jwt";
}

function authErrorToBackend(error: AuthLikeError): BackendError {
  if (error.name === "AuthRetryableFetchError" || error.status === 0) {
    return new BackendError("network", `Supabase Auth injoignable : ${error.message}`, { status: error.status });
  }
  if (error.status !== undefined && error.status >= 500) {
    return new BackendError("server_busy", `Supabase Auth indisponible : ${error.message}`, { status: error.status });
  }
  return new BackendError("auth", error.message, { status: error.status, code: error.code });
}

function parseRows<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }, data: unknown, what: string): T[] {
  if (!Array.isArray(data)) throw new BackendError("protocol", `${what} : tableau attendu.`);
  return data.map((row, i) => {
    const r = schema.safeParse(row);
    if (!r.success) throw new BackendError("protocol", `${what} : ligne ${i} non conforme au contrat.`);
    return r.data;
  });
}

export function createAccountApi(client: SupabaseClient, auth: AuthClient): AccountApi {
  return {
    async currentUser() {
      const { data, error } = await auth.getUser();
      if (error) {
        if (isSessionMissing(error)) return null;
        throw authErrorToBackend(error);
      }
      return data.user ? { id: data.user.id, email: data.user.email ?? null } : null;
    },
    async profile(userId) {
      const r = await client.from("profiles").select("*").eq("id", userId).maybeSingle();
      if (r.error) throw classifyError(r.error, r.status);
      if (r.data === null) return null;
      const parsed = ProfileRowSchema.safeParse(r.data);
      if (!parsed.success) throw new BackendError("protocol", "Profil non conforme au contrat.");
      return parsed.data;
    },
    async myLeases(userId) {
      const r = await client
        .from("tasks")
        .select("*")
        .eq("status", "leased")
        .eq("lease_owner", userId)
        .order("lease_expires_at", { ascending: true });
      if (r.error) throw classifyError(r.error, r.status);
      return parseRows(TaskRowSchema, r.data, "tasks");
    },
    async submissionsSince(userId, sinceIso) {
      const r = await client
        .from("submissions")
        .select("id", { count: "exact", head: true })
        .eq("contributor_id", userId)
        .gte("created_at", sinceIso);
      if (r.error) throw classifyError(r.error, r.status);
      return r.count ?? 0;
    },
    async queueStats() {
      const r = await client.from("queue_stats").select("*").maybeSingle();
      if (r.error) throw classifyError(r.error, r.status);
      if (r.data === null) return null;
      const parsed = QueueStatsRowSchema.safeParse(r.data);
      if (!parsed.success) throw new BackendError("protocol", "queue_stats non conforme au contrat.");
      return parsed.data;
    },
    async taskTypes() {
      const r = await client.from("task_types").select("*").order("id", { ascending: true });
      if (r.error) throw classifyError(r.error, r.status);
      if (!Array.isArray(r.data)) throw new BackendError("protocol", "task_types : tableau attendu.");
      const known: TaskTypeRow[] = [];
      const unknownIds: string[] = [];
      for (const row of r.data as unknown[]) {
        const parsed = TaskTypeRowSchema.safeParse(row);
        if (parsed.success) known.push(parsed.data);
        else unknownIds.push(String((row as { id?: unknown } | null)?.id ?? "?"));
      }
      return { known, unknownIds };
    },
    async signOut() {
      const { error } = await auth.signOut({ scope: "local" });
      // Une session déjà invalide côté serveur n'empêche pas d'effacer la session locale.
      if (error && !isSessionMissing(error)) throw authErrorToBackend(error);
    },
  };
}

// =====================================================================================
// Contenu lu par les exécuteurs (jalon C17)
// =====================================================================================

/** Ligne légère du catalogue (sans `data`). */
export const CatalogIndexRowSchema = CatalogItemRowSchema.pick({
  kind: true,
  slug: true,
  version: true,
  status: true,
  title: true,
  category: true,
  tags: true,
  biomes: true,
});
export type CatalogIndexRow = z.infer<typeof CatalogIndexRowSchema>;

export interface ContentApi {
  submission(id: string): Promise<SubmissionRow | null>;
  task(id: string): Promise<TaskRow | null>;
  /** Entrées non dépréciées du catalogue, sans leurs données, triées par genre, identifiant, version. */
  catalogIndex(kinds: readonly CatalogKind[]): Promise<CatalogIndexRow[]>;
  /** Entrées complètes d'un genre, pour des identifiants précis (toutes versions non dépréciées). */
  catalogItems(kind: CatalogKind, slugs: readonly string[]): Promise<CatalogItemRow[]>;
}

const PAGE_SIZE = 1000;
/** Garde-fou : nombre maximal de lignes lues dans une table. */
const MAX_ROWS = 50_000;
/** Identifiants par requête (l'adresse d'une requête PostgREST reste courte). */
const SLUGS_PER_QUERY = 50;

export function createContentApi(client: SupabaseClient): ContentApi {
  async function one<T>(table: string, schema: z.ZodType<T>, id: string): Promise<T | null> {
    const r = await client.from(table).select("*").eq("id", id).maybeSingle();
    if (r.error) throw classifyError(r.error, r.status);
    if (r.data === null) return null;
    const parsed = schema.safeParse(r.data);
    if (!parsed.success) throw new BackendError("protocol", `${table} : ligne non conforme au contrat.`);
    return parsed.data;
  }
  return {
    submission: (id) => one("submissions", SubmissionRowSchema, id),
    task: (id) => one("tasks", TaskRowSchema, id),
    async catalogIndex(kinds) {
      const out: CatalogIndexRow[] = [];
      if (kinds.length === 0) return out;
      for (let from = 0; from < MAX_ROWS; from += PAGE_SIZE) {
        const r = await client
          .from("catalog_items")
          .select("kind,slug,version,status,title,category,tags,biomes")
          .in("kind", [...kinds])
          .neq("status", "deprecated")
          .order("kind", { ascending: true })
          .order("slug", { ascending: true })
          .order("version", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (r.error) throw classifyError(r.error, r.status);
        const rows = parseRows(CatalogIndexRowSchema, r.data, "catalog_items");
        out.push(...rows);
        if (rows.length < PAGE_SIZE) return out;
      }
      throw new BackendError("protocol", `catalog_items : plus de ${MAX_ROWS} lignes.`);
    },
    async catalogItems(kind, slugs) {
      const out: CatalogItemRow[] = [];
      const wanted = [...new Set(slugs)].sort();
      for (let i = 0; i < wanted.length; i += SLUGS_PER_QUERY) {
        const r = await client
          .from("catalog_items")
          .select("*")
          .eq("kind", kind)
          .neq("status", "deprecated")
          .in("slug", wanted.slice(i, i + SLUGS_PER_QUERY))
          .order("slug", { ascending: true })
          .order("version", { ascending: true });
        if (r.error) throw classifyError(r.error, r.status);
        out.push(...parseRows(CatalogItemRowSchema, r.data, "catalog_items"));
      }
      return out;
    },
  };
}

// =====================================================================================
// Transit des artefacts (bucket `staging`, supabase/schema.sql §10)
// =====================================================================================

export const STAGING_BUCKET = "staging";
/** Taille maximale d'un fichier du bucket (`file_size_limit` du schéma). */
export const MAX_ARTIFACT_BYTES = 20_971_520;

export interface ArtifactStorage {
  /** Dépose un fichier (jamais d'écrasement). */
  upload(path: string, data: Uint8Array, contentType: string): Promise<void>;
  /** Contenu d'un fichier, ou null s'il n'existe pas. */
  download(path: string): Promise<Uint8Array | null>;
  remove(paths: readonly string[]): Promise<void>;
}

/** Chemin sûr du bucket : segments simples, jamais de remontée ni de caractère à échapper. */
export function isSafeArtifactPath(path: string): boolean {
  return path.length <= 512 && /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/.test(path) && !path.includes("..");
}

interface StorageLikeError {
  message: string;
  status?: number | undefined;
  statusCode?: string | undefined;
}

function classifyStorageError(error: StorageLikeError): BackendError {
  // Supabase Storage répond souvent 400 avec le vrai code dans `statusCode` (« 404 », « 403 »…).
  const code = Number(error.statusCode ?? Number.NaN);
  const status = Number.isInteger(code) ? code : error.status;
  const d = { code: error.statusCode, status };
  const message = `Stockage : ${error.message}`;
  if (status === undefined) return new BackendError("network", message, d);
  if (status === 401 || status === 403) return new BackendError("auth", `${message}. Lancez « terraloom login ».`, d);
  if (status >= 500 || status === 429 || status === 408) return new BackendError("server_busy", message, d);
  return new BackendError("server", message, d);
}

export function createArtifactStorage(client: SupabaseClient): ArtifactStorage {
  const bucket = () => client.storage.from(STAGING_BUCKET);
  const check = (path: string) => {
    if (!isSafeArtifactPath(path)) throw new BackendError("protocol", "Chemin d'artefact invalide.");
  };
  return {
    async upload(path, data, contentType) {
      check(path);
      if (data.length === 0 || data.length > MAX_ARTIFACT_BYTES) {
        throw new BackendError("server", `Artefact de ${data.length} octets : de 1 à ${MAX_ARTIFACT_BYTES} attendus.`);
      }
      const { error } = await bucket().upload(path, new Blob([new Uint8Array(data)], { type: contentType }), { contentType, upsert: false });
      if (error) throw classifyStorageError(error);
    },
    async download(path) {
      check(path);
      const { data, error } = await bucket().download(path);
      if (error) {
        const e = classifyStorageError(error);
        if (e.details.status === 404) return null;
        throw e;
      }
      if (data.size > MAX_ARTIFACT_BYTES) throw new BackendError("protocol", `Artefact de ${data.size} octets : plus que la limite du bucket.`);
      return new Uint8Array(await data.arrayBuffer());
    },
    async remove(paths) {
      for (const p of paths) check(p);
      if (paths.length === 0) return;
      const { error } = await bucket().remove([...paths]);
      if (error) throw classifyStorageError(error);
    },
  };
}

// =====================================================================================
// Client réel
// =====================================================================================

export type FetchLike = typeof fetch;

/** Délai maximal par requête HTTP (une requête bloquée ne doit jamais figer la boucle). */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
/** Les fichiers (20 Mo au plus) ont un délai plus long que les requêtes JSON. */
export const STORAGE_TIMEOUT_FACTOR = 10;

export function fetchWithTimeout(base: FetchLike, timeoutMs: number): FetchLike {
  return (input, init) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return base(input, { ...init, signal });
  };
}

export interface BackendSettings {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

export interface BackendOptions {
  storage: SessionStorage;
  /** "pkce" pour la connexion GitHub (échange de code), "implicit" sinon. */
  flowType?: "implicit" | "pkce";
  fetch?: FetchLike;
  timeoutMs?: number;
}

export interface HealthResult {
  ok: boolean;
  status: number;
  detail: string;
}

export interface Backend {
  auth: AuthClient;
  tasks: TaskApi;
  account: AccountApi;
  content: ContentApi;
  storage: ArtifactStorage;
  /** Ping de Supabase Auth (`/auth/v1/health`). */
  health(): Promise<HealthResult>;
}

export const CLI_CLIENT_INFO = "terraloom-contributor-cli";

export function createBackend(settings: BackendSettings, options: BackendOptions): Backend {
  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const baseFetch = options.fetch ?? globalThis.fetch;
  const jsonFetch = fetchWithTimeout(baseFetch, timeoutMs);
  const fileFetch = fetchWithTimeout(baseFetch, timeoutMs * STORAGE_TIMEOUT_FACTOR);
  const timedFetch: FetchLike = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return (url.startsWith(`${settings.supabaseUrl}/storage/v1/`) ? fileFetch : jsonFetch)(input, init);
  };
  const client = createClient(settings.supabaseUrl, settings.supabaseAnonKey, {
    auth: {
      storage: options.storage,
      persistSession: true,
      // Pas de minuterie de rafraîchissement : supabase-js rafraîchit le jeton à la demande,
      // avant chaque requête, ce qui laisse le processus libre de se terminer.
      autoRefreshToken: false,
      detectSessionInUrl: false,
      flowType: options.flowType ?? "implicit",
    },
    global: { fetch: timedFetch, headers: { "X-Client-Info": CLI_CLIENT_INFO } },
  });
  const auth: AuthClient = client.auth;
  return {
    auth,
    tasks: createTaskApi(rpcClientFrom(client)),
    account: createAccountApi(client, auth),
    content: createContentApi(client),
    storage: createArtifactStorage(client),
    async health() {
      try {
        const res = await timedFetch(`${settings.supabaseUrl}/auth/v1/health`, {
          headers: { apikey: settings.supabaseAnonKey },
        });
        return { ok: res.ok, status: res.status, detail: res.ok ? "Supabase Auth répond" : `HTTP ${res.status} ${res.statusText}`.trim() };
      } catch (e) {
        return { ok: false, status: 0, detail: `injoignable (${e instanceof Error ? e.message : String(e)})` };
      }
    },
  };
}
