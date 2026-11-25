/**
 * Commandes du CLI : `login`, `logout`, `status`, `doctor`, `run`.
 *
 * Toutes les dépendances au monde extérieur (environnement, fichiers, réseau, navigateur,
 * Blender, terminal, Ctrl+C) sont injectées par `CliDeps` : `main.ts` fournit les vraies, les
 * tests des fausses. Chaque commande renvoie un code de sortie (voir `EXIT`).
 * Rien de ce qui est affiché ne contient de secret : la clé d'IA n'est jamais lue ici que
 * pour être masquée, et la clé publique Supabase n'est jamais recopiée.
 */
import { Command, CommanderError, InvalidArgumentError } from "commander";
import { PINNED_BLENDER_VERSION } from "@terraloom/blender-sdk";
import type { BlenderLocation } from "@terraloom/blender-sdk";
import type { Capability, ProfileRow, QueueStatsRow, TaskRow, TaskTypeId } from "@terraloom/contracts";
import {
  ConfigError,
  configPaths,
  createFileSessionStorage,
  defaultConfig,
  loadConfig,
  resolveSettings,
  saveConfig,
} from "./config";
import type { ConfigFs, ConfigPaths, ContributorConfig, ResolvedSettings, SessionStorage } from "./config";
import { LoginError, loginWithEmailCode, loginWithGitHub } from "./login";
import { executableTypes } from "./executors";
import type { ExecutorSetup, ExecutorSetupRequest } from "./executors";
import { claimableTypes, runTaskLoop, systemClock } from "./loop";
import type { Clock, LoopEvent, LoopSummary, LoopTiming, StopReason } from "./loop";
import { AiError, describeAiSettings, resolveAiSettings } from "./providers";
import type { AiProbeResult, AiSettingOverrides } from "./providers";
import { createSecretGuard, presentAiKeyNames } from "./secrets";
import type { Env, SecretGuard } from "./secrets";
import { BackendError } from "./supabase";
import type { Backend, BackendSettings, CurrentUser } from "./supabase";

export const EXIT = {
  ok: 0,
  failure: 1,
  usage: 2,
  auth: 3,
  quota: 4,
  noExecutor: 5,
  interrupted: 130,
} as const;

/** Version minimale de Node (exigée par commander 15). */
export const MIN_NODE_VERSION: readonly [number, number, number] = [22, 12, 0];

export interface CliIO {
  out(line: string): void;
  err(line: string): void;
  prompt(question: string): Promise<string>;
}

export interface CliDeps {
  env: Env;
  platform: NodeJS.Platform;
  home: string;
  /** `process.version`, ex. « v24.16.0 ». */
  nodeVersion: string;
  fs: ConfigFs;
  io: CliIO;
  clock?: Clock;
  connect(settings: BackendSettings, options: { storage: SessionStorage; flowType: "implicit" | "pkce" }): Backend;
  openUrl(url: string): Promise<void>;
  /** Localise Blender ; null s'il est absent ; lève si TERRALOOM_BLENDER est invalide. */
  findBlender(): BlenderLocation | null;
  /** Précise la version par `blender --version` (facultatif, plus lent). */
  probeBlender?(location: BlenderLocation): Promise<BlenderLocation>;
  /** Prépare les exécuteurs (IA, Blender, catalogue) au démarrage de `run`. */
  createExecutors(request: ExecutorSetupRequest): Promise<ExecutorSetup>;
  /** Vérifie la clé et le modèle d'IA sans rien générer (`doctor`). */
  probeAi?(): Promise<AiProbeResult>;
  /** Version du CLI (`client_report` des soumissions). */
  version: string;
  /** Ctrl+C. */
  signal?: AbortSignal;
  /** Réglages fins de la boucle (tests). */
  loopTiming?: Partial<LoopTiming>;
  random?(): number;
}

class UsageError extends Error {
  override readonly name = "UsageError";
  constructor(
    message: string,
    readonly exitCode: number = EXIT.usage,
  ) {
    super(message);
  }
}

// =====================================================================================
// Mise en forme
// =====================================================================================

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${String(s % 60).padStart(2, "0")} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${String(m % 60).padStart(2, "0")} min`;
}

const SOURCE_LABEL = { option: "option", env: "environnement", config: "config.json", default: "défaut" } as const;

function short(id: string): string {
  return id.slice(0, 8);
}

/** Texte d'un événement de la boucle, ou null s'il ne s'affiche pas. */
export function describeEvent(event: LoopEvent): { level: "info" | "warn" | "error"; text: string } | null {
  switch (event.type) {
    case "start":
      return { level: "info", text: `Boucle démarrée — capacités : ${event.capabilities.join(", ")} ; types : ${event.typeIds.join(", ")}. Ctrl+C pour arrêter proprement.` };
    case "claimed":
      return { level: "info", text: `▶ Tâche ${short(event.task.id)} « ${event.task.title} » (${event.task.type_id}, essai ${event.task.attempts}/${event.task.max_attempts}) — bail de ${formatDuration(event.leaseMs)}.` };
    case "idle":
      return { level: "info", text: `File vide pour vos capacités : nouvel essai dans ${formatDuration(event.sleepMs)}.` };
    case "claim_retry":
      return { level: "warn", text: `Réclamation impossible (${event.error.message}) : nouvel essai dans ${formatDuration(event.sleepMs)}.` };
    case "lease_slot_wait":
      return { level: "warn", text: `${event.message}. Nouvel essai dans ${formatDuration(event.sleepMs)}.` };
    case "skipped_repeat":
      return {
        level: "info",
        text: `Seules des tâches déjà essayées dans cette session sont accessibles (${event.taskIds.map(short).join(", ")}) : rendues, nouvel essai dans ${formatDuration(event.sleepMs)}.`,
      };
    case "heartbeat":
      return null;
    case "heartbeat_failed":
      return { level: "warn", text: `Prolongation du bail de ${short(event.taskId)} impossible (${event.error.message}) : nouvel essai dans ${formatDuration(event.retryInMs)}.` };
    case "lease_lost":
      return { level: "error", text: `Bail perdu sur ${short(event.taskId)} (${event.message}) : travail abandonné, rien n'est soumis.` };
    case "executor_log":
      return { level: "info", text: `  · ${event.message}` };
    case "execution_failed":
      return { level: "error", text: `Échec de l'exécution de ${short(event.taskId)} : ${event.message}` };
    case "executor_abandoned":
      return { level: "warn", text: `L'exécuteur de ${short(event.taskId)} n'a pas rendu la main en ${formatDuration(event.graceMs)} : abandonné.` };
    case "submit_blocked":
      return { level: "error", text: `Soumission de ${short(event.taskId)} bloquée : ${event.message}` };
    case "submit_retry":
      return { level: "warn", text: `Soumission de ${short(event.taskId)} non confirmée (${event.error.message}) : nouvel essai dans ${formatDuration(event.sleepMs)}.` };
    case "submitted":
      return { level: "info", text: `✔ Tâche ${short(event.taskId)} soumise (soumission ${short(event.submissionId)}), en attente de revue par les pairs.` };
    case "submit_rejected":
      return { level: "error", text: `Soumission de ${short(event.taskId)} refusée par le serveur : ${event.message}` };
    case "submit_uncertain":
      return { level: "warn", text: `Soumission de ${short(event.taskId)} incertaine : ${event.message}.` };
    case "released":
      return { level: "info", text: `Tâche ${short(event.taskId)} rendue à la file (${event.reason}).` };
    case "release_failed":
      return {
        level: "warn",
        text:
          event.error.kind === "no_lease"
            ? `Tâche ${short(event.taskId)} : bail déjà rendu ou expiré.`
            : `Relâche de ${short(event.taskId)} impossible (${event.error.message}) : le bail expirera de lui-même.`,
      };
    case "types_disabled":
      return {
        level: "warn",
        text: `Types retirés pour cette session (${event.typeIds.join(", ") || "aucun en cours"}) : ${event.message}${event.remaining.length ? ` Restent : ${event.remaining.join(", ")}.` : ""}`,
      };
    case "stopped":
      return null;
  }
}

const STOP_TEXT: Record<StopReason, string> = {
  aborted: "arrêt demandé",
  max_tasks: "nombre de tâches atteint",
  idle: "file vide",
  no_executor: "aucun exécuteur disponible",
  auth: "session refusée",
  daily_quota: "quota quotidien atteint",
  too_many_failures: "trop d'échecs consécutifs",
  ai_budget: "plafond de dépense d'IA atteint",
  ai_unavailable: "IA indisponible",
  blender_unavailable: "Blender indisponible",
  protocol: "réponse du serveur incompatible",
  server_error: "erreur du serveur",
};

export function exitCodeFor(reason: StopReason): number {
  switch (reason) {
    case "max_tasks":
    case "idle":
      return EXIT.ok;
    case "aborted":
      return EXIT.interrupted;
    case "no_executor":
      return EXIT.noExecutor;
    case "auth":
      return EXIT.auth;
    case "daily_quota":
    case "ai_budget":
      return EXIT.quota;
    default:
      return EXIT.failure;
  }
}

function describeSummary(s: LoopSummary): string {
  const parts = [
    `${s.submitted} soumise(s)`,
    `${s.released} rendue(s)`,
    `${s.failed} en échec`,
    ...(s.lost ? [`${s.lost} bail(s) perdu(s)`] : []),
    ...(s.uncertain ? [`${s.uncertain} incertaine(s)`] : []),
  ];
  return `Arrêt : ${STOP_TEXT[s.stopReason]}${s.message ? ` — ${s.message}` : ""}. Bilan : ${parts.join(", ")}.`;
}

// =====================================================================================
// Socle commun
// =====================================================================================

interface Context {
  deps: CliDeps;
  paths: ConfigPaths;
  config: ContributorConfig;
  guard: SecretGuard;
  clock: Clock;
  out(line: string): void;
  err(line: string): void;
}

function makeContext(deps: CliDeps, tolerateBadConfig: boolean): Context {
  const guard = createSecretGuard(deps.env);
  const paths = configPaths({ env: deps.env, platform: deps.platform, home: deps.home });
  let config: ContributorConfig;
  try {
    config = loadConfig(deps.fs, paths.config);
  } catch (e) {
    // `doctor` diagnostique lui-même une configuration illisible.
    if (!tolerateBadConfig) throw e;
    config = defaultConfig();
  }
  return {
    deps,
    paths,
    config,
    guard,
    clock: deps.clock ?? systemClock,
    out: (line) => deps.io.out(guard.redact(line)),
    err: (line) => deps.io.err(guard.redact(line)),
  };
}

function backendSettings(settings: ResolvedSettings): BackendSettings {
  if (!settings.supabaseUrl || !settings.supabaseAnonKey) {
    throw new UsageError(
      "Projet Supabase non configuré. Indiquez-le une fois avec « terraloom login --url https://<projet>.supabase.co --anon-key <clé publique> », " +
        "ou par les variables TERRALOOM_SUPABASE_URL et TERRALOOM_SUPABASE_ANON_KEY.",
    );
  }
  return { supabaseUrl: settings.supabaseUrl, supabaseAnonKey: settings.supabaseAnonKey };
}

function connect(ctx: Context, settings: ResolvedSettings, flowType: "implicit" | "pkce" = "implicit") {
  const storage = createFileSessionStorage(ctx.deps.fs, ctx.paths.session);
  return { storage, backend: ctx.deps.connect(backendSettings(settings), { storage, flowType }) };
}

async function guarded(deps: CliDeps, body: (ctx: Context) => Promise<number>, tolerateBadConfig = false): Promise<number> {
  let ctx: Context | null = null;
  try {
    ctx = makeContext(deps, tolerateBadConfig);
    return await body(ctx);
  } catch (e) {
    const print = ctx ? ctx.err : (line: string) => deps.io.err(createSecretGuard(deps.env).redact(line));
    if (e instanceof UsageError) {
      print(e.message);
      return e.exitCode;
    }
    if (e instanceof ConfigError) {
      print(e.message);
      return EXIT.usage;
    }
    if (e instanceof LoginError) {
      print(`Connexion impossible : ${e.message}`);
      return e.code === "login.aborted" ? EXIT.interrupted : EXIT.auth;
    }
    if (e instanceof BackendError) {
      print(e.message);
      return e.kind === "auth" || e.kind === "profile_missing" ? EXIT.auth : EXIT.failure;
    }
    print(`Erreur inattendue : ${e instanceof Error ? e.message : String(e)}`);
    return EXIT.failure;
  }
}

function describeProfile(p: ProfileRow): string {
  return `${p.handle} (niveau de confiance ${p.trust_level}, réputation ${p.reputation}, ${p.accepted_count} acceptée(s), ${p.review_count} revue(s))`;
}

// =====================================================================================
// login / logout
// =====================================================================================

export interface LoginOptions {
  email?: string | undefined;
  github?: boolean | undefined;
  url?: string | undefined;
  anonKey?: string | undefined;
  port?: number | undefined;
}

export function login(deps: CliDeps, options: LoginOptions = {}): Promise<number> {
  return guarded(deps, async (ctx) => {
    const settings = resolveSettings(ctx.config, deps.env, { supabaseUrl: options.url, supabaseAnonKey: options.anonKey });
    const { backend } = connect(ctx, settings, options.github ? "pkce" : "implicit");
    const say = (line: string) => ctx.out(line);
    const who = options.github
      ? await loginWithGitHub({
          auth: backend.auth,
          openUrl: deps.openUrl,
          say,
          ...(options.port !== undefined ? { port: options.port } : {}),
          ...(deps.signal ? { signal: deps.signal } : {}),
        })
      : await loginWithEmailCode({
          auth: backend.auth,
          email: options.email ?? (await deps.io.prompt("Adresse e-mail : ")),
          prompt: (q) => deps.io.prompt(q),
          say,
        });

    // Le projet n'est mémorisé qu'après une connexion réussie (jamais une adresse erronée).
    if (options.url !== undefined || options.anonKey !== undefined) {
      saveConfig(deps.fs, ctx.paths.config, {
        ...ctx.config,
        supabaseUrl: settings.supabaseUrl,
        supabaseAnonKey: settings.supabaseAnonKey,
      });
    }
    const profile = await backend.account.profile(who.userId);
    ctx.out(`Connecté${who.email ? ` (${who.email})` : ""}. Session enregistrée dans ${ctx.paths.session}.`);
    if (profile) ctx.out(`Profil : ${describeProfile(profile)}.`);
    else ctx.err("Attention : aucun profil n'est associé à ce compte (déclencheur d'inscription absent du projet ?).");
    return EXIT.ok;
  });
}

export function logout(deps: CliDeps): Promise<number> {
  return guarded(deps, async (ctx) => {
    const storage = createFileSessionStorage(deps.fs, ctx.paths.session);
    let settings: ResolvedSettings | null = null;
    try {
      settings = resolveSettings(ctx.config, deps.env);
    } catch {
      settings = null;
    }
    if (settings?.supabaseUrl && settings.supabaseAnonKey) {
      try {
        await deps.connect(backendSettings(settings), { storage, flowType: "implicit" }).account.signOut();
      } catch (e) {
        ctx.err(`Déconnexion côté serveur impossible (${e instanceof Error ? e.message : String(e)}) : la session locale est tout de même effacée.`);
      }
    }
    storage.clear();
    ctx.out("Déconnecté : session locale effacée.");
    return EXIT.ok;
  });
}

// =====================================================================================
// status
// =====================================================================================

export interface StatusReport {
  configPath: string;
  supabaseUrl: string | null;
  anonKeyConfigured: boolean;
  capabilities: Capability[];
  typeIds: TaskTypeId[] | null;
  user: CurrentUser | null;
  profile: ProfileRow | null;
  leases: Array<Pick<TaskRow, "id" | "type_id" | "title" | "lease_expires_at">>;
  submissionsLast24h: number | null;
  queue: QueueStatsRow | null;
}

export function status(deps: CliDeps, options: { json?: boolean | undefined } = {}): Promise<number> {
  return guarded(deps, async (ctx) => {
    const settings = resolveSettings(ctx.config, deps.env);
    const report: StatusReport = {
      configPath: ctx.paths.config,
      supabaseUrl: settings.supabaseUrl,
      anonKeyConfigured: settings.supabaseAnonKey !== null,
      capabilities: settings.capabilities,
      typeIds: settings.typeIds,
      user: null,
      profile: null,
      leases: [],
      submissionsLast24h: null,
      queue: null,
    };
    let code: number = EXIT.ok;
    if (settings.supabaseUrl && settings.supabaseAnonKey) {
      const { backend } = connect(ctx, settings);
      report.user = await backend.account.currentUser();
      report.queue = await backend.account.queueStats();
      if (report.user) {
        report.profile = await backend.account.profile(report.user.id);
        report.leases = (await backend.account.myLeases(report.user.id)).map((t) => ({
          id: t.id,
          type_id: t.type_id,
          title: t.title,
          lease_expires_at: t.lease_expires_at,
        }));
        report.submissionsLast24h = await backend.account.submissionsSince(report.user.id, new Date(ctx.clock.now() - 86_400_000).toISOString());
      } else code = EXIT.auth;
    } else code = EXIT.usage;

    if (options.json) {
      ctx.out(JSON.stringify(report, null, 2));
      return code;
    }
    ctx.out(`Configuration : ${report.configPath}`);
    ctx.out(`Projet Supabase : ${report.supabaseUrl ?? "non configuré"} (source : ${SOURCE_LABEL[settings.sources.supabaseUrl]})`);
    ctx.out(`Clé publique Supabase : ${report.anonKeyConfigured ? `définie (source : ${SOURCE_LABEL[settings.sources.supabaseAnonKey]})` : "absente"}`);
    ctx.out(`Capacités déclarées : ${report.capabilities.length ? report.capabilities.join(", ") : "aucune"}`);
    ctx.out(`Types de tâche : ${report.typeIds ? report.typeIds.join(", ") : "tous"}`);
    if (code === EXIT.usage) {
      ctx.out("Non configuré : lancez « terraloom login --url … --anon-key … ».");
      return code;
    }
    if (!report.user) {
      ctx.out("Session : non connecté (lancez « terraloom login »).");
    } else {
      ctx.out(`Session : connecté${report.user.email ? ` (${report.user.email})` : ""}`);
      ctx.out(`Profil : ${report.profile ? describeProfile(report.profile) : "introuvable"}`);
      ctx.out(`Soumissions des dernières 24 h : ${report.submissionsLast24h ?? "?"}`);
      if (report.leases.length === 0) ctx.out("Baux en cours : aucun");
      else {
        ctx.out(`Baux en cours : ${report.leases.length}`);
        for (const l of report.leases) {
          const left = l.lease_expires_at ? Date.parse(l.lease_expires_at) - ctx.clock.now() : Number.NaN;
          const when = Number.isFinite(left) ? (left > 0 ? `expire dans ${formatDuration(left)}` : "expiré") : "échéance inconnue";
          ctx.out(`  - ${short(l.id)} « ${l.title} » (${l.type_id}), ${when}`);
        }
      }
    }
    if (report.queue) {
      const q = report.queue;
      ctx.out(`File : ${q.queued} en attente, ${q.leased} en cours, ${q.in_review} en revue ; ${q.accepted_24h} acceptée(s) et ${q.active_contributors_24h} contributeur(s) actif(s) sur 24 h ; ${q.catalog_published} entrée(s) publiée(s).`);
    }
    return code;
  });
}

// =====================================================================================
// doctor
// =====================================================================================

export type CheckStatus = "ok" | "warn" | "fail" | "skip";

export interface DoctorCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

function nodeVersionOk(version: string): boolean {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return false;
  const v = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (let i = 0; i < 3; i++) {
    if ((v[i] as number) !== MIN_NODE_VERSION[i]) return (v[i] as number) > (MIN_NODE_VERSION[i] as number);
  }
  return true;
}

export async function runDoctorChecks(deps: CliDeps): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const add = (id: string, label: string, s: CheckStatus, detail: string) => checks.push({ id, label, status: s, detail });

  add(
    "node",
    "Node.js",
    nodeVersionOk(deps.nodeVersion) ? "ok" : "fail",
    nodeVersionOk(deps.nodeVersion) ? deps.nodeVersion : `${deps.nodeVersion} : Node ${MIN_NODE_VERSION.join(".")} ou plus récent est requis`,
  );

  const paths = configPaths({ env: deps.env, platform: deps.platform, home: deps.home });
  let config: ContributorConfig | null = null;
  try {
    config = loadConfig(deps.fs, paths.config);
    add("config", "Fichier de configuration", "ok", deps.fs.readText(paths.config) === null ? `${paths.config} (absent : réglages par défaut)` : paths.config);
  } catch (e) {
    add("config", "Fichier de configuration", "fail", (e as Error).message);
  }

  let settings: ResolvedSettings | null = null;
  if (config) {
    try {
      settings = resolveSettings(config, deps.env);
      if (settings.supabaseUrl && settings.supabaseAnonKey) {
        add("supabase", "Projet Supabase", "ok", `${settings.supabaseUrl} (clé publique : ${SOURCE_LABEL[settings.sources.supabaseAnonKey]})`);
      } else {
        add("supabase", "Projet Supabase", "fail", `${settings.supabaseUrl ? "clé publique absente" : "adresse absente"} : « terraloom login --url … --anon-key … »`);
      }
    } catch (e) {
      add("supabase", "Projet Supabase", "fail", (e as Error).message);
    }
  } else add("supabase", "Projet Supabase", "skip", "configuration illisible");

  let backend: Backend | null = null;
  let user: CurrentUser | null = null;
  if (settings?.supabaseUrl && settings.supabaseAnonKey) {
    const storage = createFileSessionStorage(deps.fs, paths.session);
    backend = deps.connect({ supabaseUrl: settings.supabaseUrl, supabaseAnonKey: settings.supabaseAnonKey }, { storage, flowType: "implicit" });
    const health = await backend.health();
    add("reachable", "Accès réseau à Supabase", health.ok ? "ok" : "fail", health.detail);
    if (!health.ok) backend = null;
  } else add("reachable", "Accès réseau à Supabase", "skip", "projet non configuré");

  if (backend) {
    try {
      const types = await backend.account.taskTypes();
      const enabled = types.known.filter((t) => t.enabled).length;
      if (types.known.length === 0 && types.unknownIds.length === 0) add("schema", "Schéma Terraloom", "fail", "table task_types vide : supabase/schema.sql a-t-il été exécuté ?");
      else
        add(
          "schema",
          "Schéma Terraloom",
          types.unknownIds.length ? "warn" : "ok",
          `${types.known.length} type(s) de tâche, ${enabled} actif(s)${types.unknownIds.length ? ` ; inconnus de ce CLI : ${types.unknownIds.join(", ")} (mettez le CLI à jour)` : ""}`,
        );
    } catch (e) {
      add("schema", "Schéma Terraloom", "fail", (e as Error).message);
    }
    try {
      user = await backend.account.currentUser();
      add("session", "Session", user ? "ok" : "warn", user ? `connecté${user.email ? ` (${user.email})` : ""}` : "non connecté : « terraloom login »");
    } catch (e) {
      add("session", "Session", "fail", (e as Error).message);
    }
    if (user) {
      try {
        const profile = await backend.account.profile(user.id);
        add("profile", "Profil de contributeur", profile ? "ok" : "fail", profile ? describeProfile(profile) : "aucun profil pour ce compte");
        const leases = await backend.account.myLeases(user.id);
        add("leases", "Baux en cours", "ok", leases.length ? `${leases.length} (voir « terraloom status »)` : "aucun");
      } catch (e) {
        add("profile", "Profil de contributeur", "fail", (e as Error).message);
      }
    } else add("profile", "Profil de contributeur", "skip", "non connecté");
  } else {
    add("schema", "Schéma Terraloom", "skip", "Supabase injoignable ou non configuré");
    add("session", "Session", "skip", "Supabase injoignable ou non configuré");
  }

  if (deps.platform !== "win32") {
    const mode = deps.fs.mode(paths.session);
    if (mode !== null) add("session_file", "Droits du fichier de session", mode & 0o077 ? "warn" : "ok", mode & 0o077 ? `${paths.session} est lisible par d'autres comptes (chmod 600)` : "privé (600)");
  }

  const declared = settings?.capabilities ?? [];
  add("capabilities", "Capacités déclarées", declared.length ? "ok" : "warn", declared.length ? declared.join(", ") : "aucune : « terraloom run --capabilities llm,vision,blender --save »");

  const usable = new Set<Capability>(declared);
  try {
    let blender = deps.findBlender();
    if (blender && deps.probeBlender) blender = await deps.probeBlender(blender);
    if (!blender || blender.pinned === false) usable.delete("blender");
    if (!blender) add("blender", "Blender", declared.includes("blender") ? "fail" : "warn", `introuvable (Blender ${PINNED_BLENDER_VERSION} LTS attendu, ou TERRALOOM_BLENDER) : capacité « blender » indisponible`);
    else if (blender.pinned === false) add("blender", "Blender", "warn", `${blender.command} — version ${blender.version}, différente de la version épinglée ${PINNED_BLENDER_VERSION} (le rejeu déterministe exige la même version : capacité « blender » inutilisable)`);
    else add("blender", "Blender", "ok", `${blender.command}${blender.version ? ` — version ${blender.version}` : " — version inconnue"}`);
  } catch (e) {
    usable.delete("blender");
    add("blender", "Blender", "fail", (e as Error).message);
  }

  const keys = presentAiKeyNames(deps.env);
  const needsAi = declared.includes("llm") || declared.includes("vision");
  add(
    "ai_keys",
    "Clés d'IA (environnement)",
    keys.length ? "ok" : needsAi ? "warn" : "skip",
    keys.length ? `présentes : ${keys.join(", ")} (valeurs jamais affichées ni envoyées à Supabase)` : "aucune variable de clé d'IA (Ollama, local, n'en demande pas)",
  );

  let aiOk = false;
  if (!needsAi) add("ai", "Fournisseur d'IA", "skip", "aucune capacité « llm » ou « vision » déclarée");
  else {
    try {
      const ai = resolveAiSettings(deps.env);
      const probe = deps.probeAi ? await deps.probeAi() : null;
      aiOk = probe === null || probe.ok;
      if (aiOk && ai.vision === false) usable.delete("vision");
      if (probe?.ok && probe.vision === false && ai.vision === null) usable.delete("vision");
      add("ai", "Fournisseur d'IA", aiOk ? "ok" : "fail", `${describeAiSettings(ai)}${probe ? ` — ${probe.detail}` : ""}`);
    } catch (e) {
      add("ai", "Fournisseur d'IA", e instanceof AiError ? "warn" : "fail", (e as Error).message);
    }
  }
  if (!aiOk) {
    usable.delete("llm");
    usable.delete("vision");
  }

  const types = executableTypes(declared.filter((c) => usable.has(c))).filter((t) => settings?.typeIds === null || settings?.typeIds === undefined || settings.typeIds.includes(t));
  add("executors", "Tâches exécutables ici", types.length ? "ok" : "warn", types.length ? types.join(", ") : "aucune : vérifiez les capacités déclarées, l'IA et Blender ci-dessus");
  return checks;
}

export function doctor(deps: CliDeps, options: { json?: boolean | undefined } = {}): Promise<number> {
  return guarded(deps, async (ctx) => {
    const checks = await runDoctorChecks(deps);
    const failed = checks.some((c) => c.status === "fail");
    if (options.json) ctx.out(JSON.stringify({ ok: !failed, checks }, null, 2));
    else {
      const mark = { ok: "✔", warn: "!", fail: "✖", skip: "–" } as const;
      for (const c of checks) ctx.out(`${mark[c.status]} ${c.label.padEnd(30)} ${c.detail}`);
      ctx.out(failed ? "\nDes vérifications échouent : corrigez-les avant « terraloom run »." : "\nTout est prêt.");
    }
    return failed ? EXIT.failure : EXIT.ok;
  }, true);
}

// =====================================================================================
// run
// =====================================================================================

export interface RunOptions {
  capabilities?: string | undefined;
  types?: string | undefined;
  maxTasks?: number | undefined;
  /** S'arrêter dès que la file est vide. */
  once?: boolean | undefined;
  /** Mémoriser capacités et types dans config.json. */
  save?: boolean | undefined;
  /** Réglages de l'IA (priment sur l'environnement ; jamais une clé). */
  ai?: AiSettingOverrides | undefined;
}

export function run(deps: CliDeps, options: RunOptions = {}): Promise<number> {
  return guarded(deps, async (ctx) => {
    const settings = resolveSettings(ctx.config, deps.env, { capabilities: options.capabilities, typeIds: options.types });
    if (options.maxTasks !== undefined && (!Number.isInteger(options.maxTasks) || options.maxTasks < 1)) {
      throw new UsageError("--max-tasks attend un entier positif.");
    }
    if (settings.capabilities.length === 0) {
      throw new UsageError("Déclarez les capacités de cette machine : « --capabilities llm,vision,blender » (ajoutez --save pour les mémoriser).");
    }
    let blender: BlenderLocation | null = null;
    if (settings.capabilities.includes("blender")) {
      blender = deps.findBlender();
      if (!blender) throw new UsageError(`Capacité « blender » déclarée mais Blender est introuvable (installez Blender ${PINNED_BLENDER_VERSION} LTS ou indiquez TERRALOOM_BLENDER).`);
    }
    const nothing = (): number => {
      ctx.err("Aucun type demandé n'est exécutable avec les capacités disponibles : rien n'est réclamé.");
      return EXIT.noExecutor;
    };
    // Contrôle sans réseau : les types demandés sont-ils à la portée des capacités déclarées ?
    if (!executableTypes(settings.capabilities).some((t) => settings.typeIds === null || settings.typeIds.includes(t))) return nothing();

    const { backend } = connect(ctx, settings);
    const user = await backend.account.currentUser();
    if (!user) throw new UsageError("Non connecté : lancez d'abord « terraloom login ».", EXIT.auth);

    if (blender && deps.probeBlender) blender = await deps.probeBlender(blender);
    const setup = await deps.createExecutors({
      env: deps.env,
      capabilities: settings.capabilities,
      ai: options.ai ?? {},
      backend,
      user,
      profile: await backend.account.profile(user.id),
      taskTypes: (await backend.account.taskTypes()).known,
      blender,
      clock: ctx.clock,
      cliVersion: deps.version,
      ...(deps.signal ? { signal: deps.signal } : {}),
    });
    for (const n of setup.notes) (n.level === "info" ? ctx.out : ctx.err)(n.text);
    const claimable = claimableTypes(setup.executors, settings.typeIds);
    if (claimable.length === 0) return nothing();
    if (settings.typeIds) {
      const missing = settings.typeIds.filter((t) => !claimable.includes(t));
      if (missing.length) ctx.err(`Hors de portée des capacités disponibles, ignorés : ${missing.join(", ")}.`);
    }

    if (options.save) {
      saveConfig(deps.fs, ctx.paths.config, { ...ctx.config, capabilities: settings.capabilities, typeIds: settings.typeIds });
      ctx.out("Capacités et types mémorisés dans la configuration.");
    }

    const summary = await runTaskLoop({
      api: backend.tasks,
      executors: setup.executors,
      capabilities: setup.capabilities,
      typeIds: settings.typeIds,
      clock: ctx.clock,
      guard: ctx.guard,
      ...(deps.signal ? { signal: deps.signal } : {}),
      ...(deps.random ? { random: deps.random } : {}),
      ...(deps.loopTiming ? { timing: deps.loopTiming } : {}),
      ...(options.maxTasks !== undefined ? { maxTasks: options.maxTasks } : {}),
      exitWhenIdle: options.once === true,
      onEvent(event) {
        const line = describeEvent(event);
        if (!line) return;
        if (line.level === "info") ctx.out(line.text);
        else ctx.err(line.text);
      },
    });
    ctx.out(describeSummary(summary));
    const spending = setup.spending?.();
    if (spending) ctx.out(spending);
    return exitCodeFor(summary.stopReason);
  });
}

// =====================================================================================
// Ligne de commande
// =====================================================================================

function positiveInt(label: string, max = Number.MAX_SAFE_INTEGER) {
  return (value: string): number => {
    const n = Number(value);
    if (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(n) || n < 1 || n > max) {
      throw new InvalidArgumentError(`${label} : entier de 1 à ${max} attendu.`);
    }
    return n;
  };
}

/**
 * Programme commander. N'appelle jamais `process.exit` : le code de sortie de la commande
 * exécutée est transmis à `onExit` (aide, version et erreurs d'usage comprises).
 */
export function createProgram(deps: CliDeps, meta: { version: string; onExit(code: number): void }): Command {
  const program = new Command("terraloom")
    .description("Outil du contributeur Terraloom : réclame des micro-tâches, les exécute avec VOTRE IA et VOTRE Blender, soumet les résultats.")
    .version(meta.version, "-v, --version", "affiche la version")
    .helpOption("-h, --help", "affiche l'aide")
    .addHelpCommand(false)
    .showHelpAfterError("(« terraloom --help » pour l'aide)")
    .exitOverride()
    .configureOutput({
      writeOut: (s) => deps.io.out(s.replace(/\n$/, "")),
      writeErr: (s) => deps.io.err(s.replace(/\n$/, "")),
    });

  program
    .command("login")
    .description("se connecter (code par e-mail, ou GitHub avec --github) et mémoriser le projet Supabase")
    .option("--email <adresse>", "adresse e-mail qui reçoit le code de connexion")
    .option("--github", "se connecter avec GitHub dans le navigateur")
    .option("--url <url>", "adresse du projet Supabase (https://<projet>.supabase.co)")
    .option("--anon-key <clé>", "clé PUBLIQUE du projet Supabase (publishable / anon)")
    .option("--port <port>", "port du retour local pour --github", positiveInt("--port", 65535))
    .action(async (o: { email?: string; github?: boolean; url?: string; anonKey?: string; port?: number }) => {
      meta.onExit(await login(deps, o));
    });

  program
    .command("logout")
    .description("effacer la session locale")
    .action(async () => {
      meta.onExit(await logout(deps));
    });

  program
    .command("status")
    .description("afficher la configuration, la session, le profil, les baux en cours et l'état de la file")
    .option("--json", "sortie JSON")
    .action(async (o: { json?: boolean }) => {
      meta.onExit(await status(deps, o));
    });

  program
    .command("doctor")
    .description("diagnostiquer l'installation (Node, Supabase, session, Blender, IA, tâches exécutables)")
    .option("--json", "sortie JSON")
    .action(async (o: { json?: boolean }) => {
      meta.onExit(await doctor(deps, o));
    });

  program
    .command("run")
    .description("réclamer et exécuter des tâches en boucle (Ctrl+C : arrêt propre, le bail en cours est rendu)")
    .option("-c, --capabilities <liste>", "capacités de cette machine : llm, vision, blender (séparées par des virgules)")
    .option("-t, --types <liste>", "types de tâche à réclamer, ou « all »")
    .option("-n, --max-tasks <n>", "s'arrêter après n tâches", positiveInt("--max-tasks"))
    .option("--once", "s'arrêter dès que la file est vide")
    .option("--save", "mémoriser capacités et types dans la configuration")
    .option("--ai-provider <nom>", "fournisseur d'IA : anthropic, openai, google ou ollama")
    .option("--model <modèle>", "modèle d'IA")
    .option("--max-usd <montant>", "plafond de dépense d'IA de la session, en dollars")
    .action(async (o: { capabilities?: string; types?: string; maxTasks?: number; once?: boolean; save?: boolean; aiProvider?: string; model?: string; maxUsd?: string }) => {
      const { aiProvider, model, maxUsd, ...rest } = o;
      meta.onExit(await run(deps, { ...rest, ai: { provider: aiProvider, model, maxUsd } }));
    });

  return program;
}

/** Analyse `argv` (sans « node » ni le script) et renvoie le code de sortie. */
export async function runCli(deps: CliDeps, argv: readonly string[], version: string): Promise<number> {
  let code: number = EXIT.ok;
  const program = createProgram(deps, { version, onExit: (c) => (code = c) });
  try {
    await program.parseAsync([...argv], { from: "user" });
  } catch (e) {
    if (e instanceof CommanderError) {
      // « --help » et « --version » demandés : succès. Aide affichée d'office (aucune commande) : usage.
      if (e.code === "commander.helpDisplayed" || e.code === "commander.version") return EXIT.ok;
      return EXIT.usage;
    }
    throw e;
  }
  if (argv.length === 0) {
    program.outputHelp();
    return EXIT.usage;
  }
  return code;
}
