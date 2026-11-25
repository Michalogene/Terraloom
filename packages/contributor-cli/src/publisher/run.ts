/**
 * Un passage du Publisher (GitHub Actions, jalon C18) :
 *
 *   heartbeat  requête légère : le projet Supabase gratuit ne se met pas en pause
 *   maintenance `run_maintenance` : baux expirés, dépouillements bloqués, file réalimentée
 *   load       état, instantané précédent, index du catalogue
 *   build      porte G4 : reconstruction de confiance des assets acceptés, mise en ligne
 *   textures   recopie des cartes PBR
 *   snapshot   `CatalogSnapshot` : catalog/<version>.json (immuable) puis catalog/latest.json
 *   sync       la base suit : manifestes reconstruits, entrées candidates → publiées
 *   purge      bucket de transit
 *   archive    lignes anciennes → fichiers statiques
 *
 * Chaque étape est isolée : une panne n'empêche pas les suivantes, sauf celles qui en dépendent
 * (rien n'est jamais effacé si le catalogue n'a pas pu être publié). Un passage interrompu ou rejoué
 * converge : fichiers versionnés, marqueurs écrits en dernier, écritures en base conditionnelles.
 * L'unicité du passage est garantie par `concurrency` dans le workflow.
 */
import { CatalogSnapshotSchema, MaterialDefSchema } from "@terraloom/contracts";
import type { CatalogSnapshot, GeneratorSpec, JsonRecord, MaterialDef } from "@terraloom/contracts";
import { canonical } from "../executors/canonical";
import { materialIssues } from "../executors/material";
import type { Clock } from "../loop";
import type { SecretGuard } from "../secrets";
import type { FetchLike } from "../supabase";
import { archiveOldRows } from "./archive";
import type { ArchiveLimits } from "./archive";
import { rebuildAsset, rebuildRequest } from "./build";
import type { TrustedBuilder } from "./build";
import { PublisherError, STORE_PATHS, compareText, databaseError, forEachLimit, messageOf, retrying, versionKey } from "./core";
import type { RetryPolicy } from "./core";
import type { IndexRow, PublisherDb } from "./db";
import { purgeStaging } from "./purge";
import type { PurgeLimits } from "./purge";
import { logSafe } from "./report";
import type { RunReport, StepName } from "./report";
import { assembleSnapshot, shrinkIssues, snapshotCounts } from "./snapshot";
import type { SnapshotResult } from "./snapshot";
import { PublicationSchema, isDue, loadState, publishedFrom, recordAttempt, stateFile } from "./state";
import type { PublisherState } from "./state";
import { readJson, storeFile } from "./store";
import type { PublishStore, StoreFile } from "./store";
import { MATERIAL_MAPS, materialSourceSha256, mirrorMaterial } from "./textures";

export interface PublisherDeps {
  db: PublisherDb;
  store: PublishStore;
  /** Blender ; lève une `PublisherError` « blender » s'il est absent ou d'une autre version. */
  builder: () => Promise<TrustedBuilder>;
  clock: Clock;
  guard: SecretGuard;
  log: (line: string) => void;
  signal: AbortSignal;
  /** Téléchargement des textures. */
  fetch?: FetchLike | undefined;
  retry?: RetryPolicy;
}

export interface PublisherOptions {
  dryRun?: boolean;
  /** Reconstructions par passage et en parallèle. */
  maxBuilds?: number;
  concurrency?: number;
  /** Durée au-delà de laquelle aucune reconstruction ne commence plus. */
  buildBudgetMs?: number;
  /** Assets par mise en ligne groupée (un commit sur Hugging Face). */
  flushEvery?: number;
  maxMaterials?: number;
  /** Accepte un instantané qui perd plus de la moitié d'une collection. */
  allowShrink?: boolean;
  skip?: readonly StepName[];
  purge?: PurgeLimits;
  archive?: ArchiveLimits;
}

export const DEFAULT_MAX_BUILDS = 200;
export const DEFAULT_BUILD_BUDGET_MS = 60 * 60_000;
/** Au-delà de ces deux seuils, des rejets en masse sont une panne du Publisher, pas des fraudes. */
const REJECTION_BREAKER_COUNT = 3;
const REJECTION_BREAKER_RATIO = 0.25;
const ADOPTION_CONCURRENCY = 8;

const attemptKey = (row: Pick<IndexRow, "kind" | "slug" | "version">) => `${row.kind}:${versionKey(row.slug, row.version)}`;

interface Loaded {
  state: PublisherState;
  rows: IndexRow[];
  previous: CatalogSnapshot | null;
}

/** Lignes d'un genre regroupées par identifiant, versions décroissantes. */
function groupBySlug(rows: readonly IndexRow[], kind: IndexRow["kind"]): IndexRow[][] {
  const out = new Map<string, IndexRow[]>();
  for (const r of rows) {
    if (r.kind !== kind) continue;
    const list = out.get(r.slug);
    if (list) list.push(r);
    else out.set(r.slug, [r]);
  }
  return [...out.entries()].sort((a, b) => compareText(a[0], b[0])).map(([, list]) => list.sort((a, b) => b.version - a.version));
}

/** Lignes d'assets dont le sort n'est pas réglé : ni publiées, ni remplacées par une version publiée. */
export function unsettledAssets(rows: readonly IndexRow[], state: PublisherState, requireSync: boolean): IndexRow[] {
  const out: IndexRow[] = [];
  for (const list of groupBySlug(rows, "asset")) {
    for (const row of list) {
      const published = state.assets[versionKey(row.slug, row.version)];
      if (published && (!requireSync || published.dbSynced)) break;
      out.push(row);
    }
  }
  return out;
}

export async function runPublisher(deps: PublisherDeps, options: PublisherOptions = {}): Promise<RunReport> {
  const { clock, guard, signal } = deps;
  const nowIso = () => new Date(clock.now()).toISOString();
  const log = (line: string) => deps.log(logSafe(line, guard));
  const report: RunReport = {
    startedAt: nowIso(),
    finishedAt: "",
    dryRun: options.dryRun ?? false,
    store: deps.store.kind,
    ok: true,
    steps: [],
    warnings: [],
    published: [],
    adopted: [],
    rejected: [],
    held: [],
    withheld: [],
    pruned: [],
    catalog: null,
    purge: null,
    archive: null,
  };
  const warn = (text: string) => {
    report.warnings.push(logSafe(text, guard));
    log(`attention : ${text}`);
  };

  /** Requête IDEMPOTENTE à la base, rejouée sur panne passagère. */
  const query = async <T>(what: string, work: () => Promise<T>): Promise<T> => {
    try {
      return await retrying(clock, signal, work, deps.retry);
    } catch (e) {
      throw databaseError(e, what);
    }
  };

  /** Exécute une étape ; son échec est consigné, jamais propagé (sauf interruption). */
  async function step(name: StepName, needs: boolean, work: () => Promise<string>): Promise<boolean> {
    if (options.skip?.includes(name)) {
      report.steps.push({ name, status: "skipped", detail: "désactivée" });
      return true;
    }
    if (!needs) {
      report.steps.push({ name, status: "skipped", detail: "une étape dont elle dépend a échoué" });
      return false;
    }
    log(`étape ${name}…`);
    try {
      const detail = await work();
      report.steps.push({ name, status: "ok", detail: logSafe(detail, guard) });
      log(`étape ${name} : ${detail}`);
      return true;
    } catch (e) {
      const detail = logSafe(signal.aborted ? "interrompue" : messageOf(e), guard);
      report.steps.push({ name, status: "failed", detail });
      report.ok = false;
      log(`étape ${name} : ÉCHEC — ${detail}`);
      return false;
    }
  }

  // ------------------------------------------------------------------ battement de cœur
  await step("heartbeat", true, async () => {
    const stats = await query("battement de cœur", () => deps.db.heartbeat());
    return stats ? `file : ${stats.queued} en attente, ${stats.leased} en cours, ${stats.in_review} en revue ; ${stats.catalog_published} entrées publiées` : "base joignable";
  });

  // ------------------------------------------------------------------ ménage de la base
  // Rejouable sans danger ; sans pg_cron, c'est le seul appel régulier de `maintenance()`.
  await step("maintenance", true, async () => {
    await query("ménage de la base", () => deps.db.maintenance());
    return "baux expirés, dépouillements et file à jour";
  });

  // ------------------------------------------------------------------ chargement
  let loaded: Loaded | null = null;
  await step("load", true, async () => {
    const { state, reset } = await loadState(deps.store, nowIso(), signal);
    if (reset) warn(reset);
    const raw = await readJson(deps.store, STORE_PATHS.latestCatalog, signal);
    const parsed = raw === null ? null : CatalogSnapshotSchema.safeParse(raw);
    const unreadable = raw === null ? await deps.store.exists(STORE_PATHS.latestCatalog, signal) : !parsed?.success;
    if (unreadable && !options.allowShrink) {
      throw new PublisherError("guard", `${STORE_PATHS.latestCatalog} existe mais n'est pas un instantané lisible : rien n'est remplacé (relancer avec --allow-shrink après vérification)`);
    }
    const index = await query("lecture du catalogue", () => deps.db.catalogIndex());
    for (const id of index.malformed) warn(`ligne de catalogue ${id} illisible : ignorée`);
    loaded = { state, rows: index.rows, previous: parsed?.success ? parsed.data : null };
    return `${index.rows.length} entrées au catalogue, ${Object.keys(state.assets).length} assets déjà publiés, instantané ${loaded.previous?.version ?? "absent"}`;
  });
  const data = loaded as Loaded | null;
  const saveState = async () => {
    if (!data) return;
    data.state.updatedAt = nowIso();
    await deps.store.write([stateFile(data.state)], "publisher: état", signal);
  };

  // ------------------------------------------------------------------ porte G4
  let generators: GeneratorSpec[] | null = null;
  /** Lignes en conflit avec un marqueur publié (par identifiant de ligne). */
  const conflicts = new Map<string, string>();
  await step("build", data !== null, async () => {
    const { state, rows } = data as Loaded;
    await adoptMarkers(state, rows);
    const builder = await deps.builder();
    const description = await builder.describe(signal);
    generators = description.generators;
    const detail = await buildAssets(builder, description.sdkVersion, state, rows);
    await saveState();
    return detail;
  });

  /** Assets déjà publiés que l'état ne connaît pas (état perdu, passage interrompu) : marqueurs relus. */
  async function adoptMarkers(state: PublisherState, rows: readonly IndexRow[]): Promise<void> {
    const unknown: IndexRow[] = [];
    for (const list of groupBySlug(rows, "asset")) {
      for (const row of list) {
        if (state.assets[versionKey(row.slug, row.version)]) break;
        unknown.push(row);
      }
    }
    await forEachLimit(unknown, ADOPTION_CONCURRENCY, async (row) => {
      const path = STORE_PATHS.assetRecord(row.slug, row.version);
      let raw: unknown;
      try {
        raw = await readJson(deps.store, path, signal);
        if (raw === null) {
          if (await deps.store.exists(path, signal)) conflicts.set(row.id, "marqueur de publication illisible");
          return;
        }
      } catch (e) {
        // Identifiant qui ne peut pas être un chemin publié : la reconstruction le rejettera.
        if (e instanceof PublisherError && e.code === "store" && !e.retryable && /chemin publié refusé/.test(e.message)) return;
        throw e;
      }
      const parsed = PublicationSchema.safeParse(raw);
      const p = parsed.success ? parsed.data : null;
      const matches = p !== null && p.id === row.slug && p.version === row.version && (row.content_hash === null || p.metricsHash === row.content_hash || p.drift !== null);
      if (!p || !matches) {
        conflicts.set(row.id, "un autre contenu est déjà publié sous cette version : jamais écrasé");
        return;
      }
      state.assets[versionKey(row.slug, row.version)] = publishedFrom(p);
      report.adopted.push(versionKey(row.slug, row.version));
    });
  }

  async function buildAssets(builder: TrustedBuilder, sdkVersion: string, state: PublisherState, rows: readonly IndexRow[]): Promise<string> {
    const started = clock.now();
    const queue: IndexRow[] = [];
    let waiting = 0;
    for (const list of groupBySlug(rows, "asset")) {
      for (const row of list) {
        if (state.assets[versionKey(row.slug, row.version)]) break;
        const conflict = conflicts.get(row.id);
        if (conflict) {
          report.held.push({ key: attemptKey(row), reason: conflict });
          continue;
        }
        const attempt = state.attempts[attemptKey(row)];
        if (!isDue(attempt, started, sdkVersion)) {
          // En attente d'un nouvel essai : une version plus ancienne peut être publiée entre-temps.
          report.held.push({ key: attemptKey(row), reason: `${attempt?.reason ?? ""} (nouvel essai après ${attempt?.nextAt ?? "?"})` });
          waiting++;
          continue;
        }
        queue.push(row);
        break;
      }
    }
    queue.sort((a, b) => compareText(a.created_at, b.created_at) || compareText(a.id, b.id));
    const todo = queue.slice(0, options.maxBuilds ?? DEFAULT_MAX_BUILDS);

    const [fiches, submissions, handles] = [
      await query("lecture des fiches", () => deps.db.catalogData(todo.map((r) => r.id))),
      await query("lecture des soumissions", () => deps.db.submissions(todo.map((r) => r.source_submission_id).filter((x): x is string => x !== null))),
      await query("lecture des auteurs", () => deps.db.handles(todo.map((r) => r.author_id).filter((x): x is string => x !== null))),
    ];

    const pending: Array<{ key: string; attempt: string; files: StoreFile[]; commit: () => void }> = [];
    const rejections: Array<{ row: IndexRow; reason: string }> = [];
    let evaluated = 0;
    let postponed = queue.length - todo.length;
    let uploads: Promise<void> = Promise.resolve();

    /** Met en ligne les assets prêts ; un à la fois, dans l'ordre d'arrivée. */
    const flush = (force: boolean): Promise<void> => {
      uploads = uploads.then(async () => {
        if (pending.length === 0 || (!force && pending.length < (options.flushEvery ?? 12))) return;
        const batch = pending.splice(0);
        await deps.store.write(batch.flatMap((b) => b.files), `assets: ${batch.length} reconstruits`, signal);
        // L'état n'apprend une publication qu'une fois ses fichiers en ligne.
        for (const b of batch) {
          b.commit();
          delete state.attempts[b.attempt];
          report.published.push(b.key);
          log(`publié : ${b.key}`);
        }
      });
      return uploads;
    };

    const hold = (row: IndexRow, reason: string) => {
      const a = recordAttempt(state, attemptKey(row), clock.now(), reason, sdkVersion);
      report.held.push({ key: attemptKey(row), reason: `${reason} (essai ${a.attempts})` });
      log(`en attente : ${attemptKey(row)} — ${reason}`);
    };

    let failure: unknown = null;
    try {
      await forEachLimit(todo, options.concurrency ?? 2, async (row) => {
        signal.throwIfAborted();
        if (clock.now() - started > (options.buildBudgetMs ?? DEFAULT_BUILD_BUDGET_MS)) {
          postponed++;
          return;
        }
        const submission = row.source_submission_id === null ? null : (submissions.get(row.source_submission_id) ?? null);
        const author = row.author_id === null ? null : (handles.get(row.author_id) ?? null);
        const r = rebuildRequest(row, fiches.get(row.id), submission, author, guard);
        evaluated++;
        if (!r.ok) {
          if (r.kind === "rejected") rejections.push({ row, reason: r.reason });
          else hold(row, r.reason);
          return;
        }
        const outcome = await rebuildAsset(builder, r.request, nowIso(), signal);
        if (outcome.kind === "held") return hold(row, outcome.reason);
        if (outcome.kind === "rejected") {
          rejections.push({ row, reason: outcome.reason });
          return;
        }
        const key = versionKey(row.slug, row.version);
        if (outcome.publication.drift) warn(`${key} : ${outcome.publication.drift}`);
        pending.push({
          key,
          attempt: attemptKey(row),
          files: outcome.files,
          commit: () => {
            state.assets[key] = publishedFrom(outcome.publication);
          },
        });
        await flush(false);
      });
    } catch (e) {
      failure = e;
    }
    // Ce qui est prêt est mis en ligne même si Blender vient de tomber en panne.
    if (!signal.aborted) {
      try {
        await flush(true);
      } catch (e) {
        failure ??= e;
      }
    }

    // ---- rejets prouvés, sous disjoncteur
    const tooMany = rejections.length > REJECTION_BREAKER_COUNT && rejections.length > evaluated * REJECTION_BREAKER_RATIO;
    if (tooMany) {
      for (const { row, reason } of rejections) hold(row, `rejet suspendu : ${reason}`);
    } else {
      for (const { row, reason } of rejections) {
        await query("retrait d'une entrée", () => deps.db.updateCatalog(row.id, { status: "deprecated" }));
        row.status = "deprecated";
        delete state.attempts[attemptKey(row)];
        report.rejected.push({ key: attemptKey(row), reason });
        log(`rejeté : ${attemptKey(row)} — ${reason}`);
      }
    }
    if (failure || tooMany) await saveState();
    if (failure) throw failure;
    if (tooMany) throw new PublisherError("guard", `${rejections.length} rejets sur ${evaluated} assets examinés : panne probable du Publisher, aucune entrée n'est retirée`);
    return `${report.published.length} publiés, ${report.adopted.length} relus, ${report.rejected.length} rejetés, ${report.held.length} en attente (dont ${waiting} pas encore à réessayer), ${postponed} reportés au prochain passage`;
  }

  // ------------------------------------------------------------------ textures
  const contents = new Map<string, JsonRecord>();
  let contentsLoaded = false;
  const loadContents = async () => {
    if (contentsLoaded || !data) return;
    const ids = data.rows.filter((r) => r.kind !== "asset" && r.kind !== "generator").map((r) => r.id);
    for (const [id, d] of await query("lecture des règles et matériaux", () => deps.db.catalogData(ids))) contents.set(id, d);
    contentsLoaded = true;
  };
  await step("textures", data !== null, async () => {
    const { state, rows } = data as Loaded;
    await loadContents();
    const targets: Array<{ row: IndexRow; def: MaterialDef }> = [];
    let ready = 0;
    for (const list of groupBySlug(rows, "material")) {
      for (const row of list) {
        const parsed = MaterialDefSchema.safeParse(contents.get(row.id));
        if (!parsed.success || parsed.data.id !== row.slug || materialIssues(parsed.data).length > 0) continue;
        const def = parsed.data;
        if (MATERIAL_MAPS.every((m) => def.maps[m] === null)) break;
        const known = state.materials[versionKey(row.slug, row.version)];
        const current = known?.sourceSha256 === materialSourceSha256(def);
        if (current && known.complete) ready++;
        else if (!current || isDue(state.attempts[attemptKey(row)], clock.now(), null)) targets.push({ row, def });
        break;
      }
    }
    const todo = targets.slice(0, options.maxMaterials ?? 40);
    const files: StoreFile[] = [];
    const commits: Array<() => void> = [];
    const flush = async () => {
      if (files.length > 0) await deps.store.write(files.splice(0), "materials: textures", signal);
      for (const commit of commits.splice(0)) commit();
    };
    let complete = 0;
    for (const { row, def } of todo) {
      signal.throwIfAborted();
      const r = await mirrorMaterial(def, row.version, { store: deps.store, clock, fetch: deps.fetch, ...(deps.retry ? { retry: deps.retry } : {}) }, signal);
      files.push(...r.files);
      for (const p of r.problems) warn(`${attemptKey(row)} : ${p}`);
      if (r.mirrored.complete) complete++;
      commits.push(() => {
        state.materials[versionKey(row.slug, row.version)] = r.mirrored;
        if (r.mirrored.complete) delete state.attempts[attemptKey(row)];
        else recordAttempt(state, attemptKey(row), clock.now(), r.problems.join(" ; "), null);
      });
      if (files.length >= 24) await flush();
    }
    await flush();
    if (todo.length > 0) await saveState();
    return `${complete} matériaux recopiés, ${todo.length - complete} incomplets, ${ready} déjà en ligne, ${targets.length - todo.length} reportés`;
  });

  // ------------------------------------------------------------------ instantané
  let assembled: SnapshotResult | null = null;
  const snapshotOk = await step("snapshot", data !== null, async () => {
    const { state, rows, previous } = data as Loaded;
    await loadContents();
    const result = assembleSnapshot({
      rows: rows.filter((r) => r.status !== "deprecated"),
      data: contents,
      assets: state.assets,
      materials: state.materials,
      generators,
      previous,
      baseUrl: deps.store.publicBaseUrl,
      now: nowIso(),
      guard,
    });
    report.withheld = result.withheld;
    report.pruned = result.pruned;
    const { snapshot } = result;
    const shrink = shrinkIssues(previous, snapshot);
    if (shrink.length > 0) {
      const text = `l'instantané perdrait plus de la moitié de : ${shrink.join(" ; ")}`;
      if (!options.allowShrink) throw new PublisherError("guard", `${text}. Rien n'est publié (relancer avec --allow-shrink si c'est voulu)`);
      warn(text);
    }
    const changed = snapshot.version !== previous?.version;
    report.catalog = { version: snapshot.version, changed, counts: snapshotCounts(snapshot) };
    if (changed) {
      const json = canonical(snapshot);
      // L'instantané versionné d'abord : « latest » ne désigne jamais une version introuvable.
      await deps.store.write([storeFile(STORE_PATHS.catalog(snapshot.version), json, "immutable"), storeFile(STORE_PATHS.latestCatalog, json, "revalidate")], `catalogue ${snapshot.version}`, signal);
    }
    assembled = result;
    return `${snapshot.version} (${changed ? "publié" : "inchangé"}), ${Object.values(report.catalog.counts).reduce((a, b) => a + b, 0)} entrées, ${result.withheld.length} écartées`;
  });

  // ------------------------------------------------------------------ base
  const syncOk = await step("sync", data !== null && snapshotOk && assembled !== null, async () => {
    const { state, rows } = data as Loaded;
    const included = (assembled as SnapshotResult | null)?.includedRowIds ?? new Set<string>();
    let synced = 0;
    let promoted = 0;
    let moved = 0;
    for (const row of rows) {
      if (!included.has(row.id)) continue;
      const asset = row.kind === "asset" ? state.assets[versionKey(row.slug, row.version)] : undefined;
      const needsData = asset !== undefined && !asset.dbSynced;
      if (!needsData && row.status === "published") continue;
      const done = await query("mise à jour du catalogue", () =>
        deps.db.updateCatalog(row.id, {
          ...(needsData ? { data: asset.manifest as unknown as JsonRecord, content_hash: asset.metricsHash } : {}),
          ...(row.status === "candidate" ? { status: "published", published_at: nowIso() } : {}),
        }),
      );
      if (!done) {
        moved++;
        continue;
      }
      if (needsData) {
        asset.dbSynced = true;
        synced++;
      }
      if (row.status === "candidate") promoted++;
    }
    if (synced > 0) await saveState();
    return `${synced} manifestes mis à jour, ${promoted} entrées candidates publiées${moved ? `, ${moved} modifiées entre-temps` : ""}`;
  });

  // ------------------------------------------------------------------ ménage
  await step("purge", data !== null && snapshotOk && syncOk, async () => {
    const { state, rows } = data as Loaded;
    const keepRows = unsettledAssets(rows.filter((r) => r.status !== "deprecated"), state, false);
    const r = await query("purge du bucket de transit", () => purgeStaging(deps.db, { keepRows, nowMs: clock.now(), signal, ...(options.purge ? { limits: options.purge } : {}) }));
    report.purge = { listed: r.kept + r.remove.length, removed: r.removed, bytes: r.bytes, complete: r.complete };
    if (!r.complete) warn("bucket de transit trop fourni pour un seul passage : le reste sera lu au suivant");
    return `${r.removed} fichiers retirés (${Math.round(r.bytes / 1e5) / 10} Mo), ${r.kept} gardés`;
  });

  await step("archive", data !== null && snapshotOk && syncOk, async () => {
    const { state, rows } = data as Loaded;
    const pendingSubmissions = new Set(
      unsettledAssets(rows.filter((r) => r.status !== "deprecated"), state, true)
        .map((r) => r.source_submission_id)
        .filter((id): id is string => id !== null),
    );
    try {
      const r = await archiveOldRows(deps.db, deps.store, { nowMs: clock.now(), pendingSubmissions, guard, signal, ...(options.archive ? { limits: options.archive } : {}) });
      report.archive = r;
      const blocked = Object.entries(r.blocked).map(([why, n]) => `${n} × ${why}`);
      return `${r.tasks} tâches, ${r.submissions} soumissions, ${r.reviews} revues et ${r.events} événements archivés${blocked.length ? ` ; gardées : ${blocked.join(", ")}` : ""}`;
    } catch (e) {
      throw databaseError(e, "archivage");
    }
  });

  report.finishedAt = nowIso();
  return report;
}
