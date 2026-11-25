/**
 * Purge du bucket de transit (ARCHITECTURE.md §4.4) : les fichiers d'une soumission décidée ne
 * servent plus (la publication vient de la recette), ceux que rien ne cite sont des restes
 * (tâche abandonnée, envoi interrompu).
 *
 * Sont gardés : les fichiers d'une soumission en revue, d'une soumission décidée depuis peu (un
 * relecteur peut encore les lire), d'un asset accepté mais pas encore publié (un mainteneur peut
 * vouloir comparer), et tout fichier récent ou de date inconnue.
 */
import type { IndexRow, PublisherDb, StagingFile, StagingSubmission } from "./db";

export interface PurgeLimits {
  /** Délai après la décision. */
  decidedGraceMs: number;
  /** Âge minimal d'un fichier que rien ne cite (le plus long bail, plus une large marge). */
  orphanGraceMs: number;
  /** Fichiers lus par passage. */
  maxFiles: number;
}

const HOUR_MS = 3_600_000;
export const DEFAULT_PURGE: PurgeLimits = { decidedGraceMs: 24 * HOUR_MS, orphanGraceMs: 48 * HOUR_MS, maxFiles: 50_000 };

/** Dossier d'une soumission : « <uid>/<dossier> » (les deux premiers segments). */
export function stagingFolder(path: string): string {
  return path.split("/").slice(0, 2).join("/");
}

/** Chemins cités par une soumission ; toute forme inattendue est ignorée. */
export function artifactPaths(artifacts: unknown): string[] {
  if (!Array.isArray(artifacts)) return [];
  const out: string[] = [];
  for (const a of artifacts) {
    const path: unknown = a !== null && typeof a === "object" ? (a as { path?: unknown }).path : undefined;
    if (typeof path === "string" && path.length <= 1024) out.push(path);
  }
  return out;
}

export interface PurgeInput {
  files: readonly StagingFile[];
  /** Soumissions en revue ou décidées depuis peu. */
  submissions: readonly StagingSubmission[];
  /** Chemins à garder en plus (assets acceptés, pas encore publiés). */
  keepPaths: readonly string[];
  nowMs: number;
  limits: PurgeLimits;
}

export interface PurgePlan {
  remove: StagingFile[];
  kept: number;
  bytes: number;
}

export function planPurge(input: PurgeInput): PurgePlan {
  // Un dossier entier est gardé ou non : les fichiers d'une soumission ne se séparent pas. Un chemin
  // sans dossier n'est gardé que pour lui-même.
  const keep = new Set<string>();
  for (const s of input.submissions) for (const p of artifactPaths(s.artifacts)) keep.add(stagingFolder(p));
  for (const p of input.keepPaths) keep.add(stagingFolder(p));
  const remove: StagingFile[] = [];
  let bytes = 0;
  const seen = new Set<string>();
  for (const f of input.files) {
    if (seen.has(f.path)) continue;
    seen.add(f.path);
    if (keep.has(stagingFolder(f.path))) continue;
    if (f.createdAt === null || input.nowMs - f.createdAt < input.limits.orphanGraceMs) continue;
    remove.push(f);
    bytes += f.bytes ?? 0;
  }
  return { remove, kept: seen.size - remove.length, bytes };
}

export interface PurgeOutcome extends PurgePlan {
  removed: number;
  complete: boolean;
}

/**
 * Fichiers d'abord, soumissions ensuite : une soumission arrivée entre les deux lectures est connue
 * au moment de décider.
 */
export async function purgeStaging(
  db: PublisherDb,
  options: { keepRows: readonly IndexRow[]; nowMs: number; limits?: PurgeLimits; signal: AbortSignal },
): Promise<PurgeOutcome> {
  const limits = options.limits ?? DEFAULT_PURGE;
  const listing = await db.listStaging(limits.maxFiles, options.signal);
  const submissions = await db.stagingSubmissions(new Date(options.nowMs - limits.decidedGraceMs).toISOString());
  const pending = options.keepRows.map((r) => r.source_submission_id).filter((id): id is string => id !== null);
  const keepPaths = [...(await db.submissions(pending)).values()].flatMap((s) => artifactPaths(s.artifacts));
  const plan = planPurge({ files: listing.files, submissions, keepPaths, nowMs: options.nowMs, limits });
  const removed = plan.remove.length > 0 ? await db.removeStaging(plan.remove.map((f) => f.path)) : 0;
  return { ...plan, removed, complete: listing.complete };
}
