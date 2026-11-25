/**
 * Socle du Publisher (jalon C18, ARCHITECTURE.md §2.3 porte G4, §4.4, §7) : erreurs typées, chemins
 * publiés, empreintes, nouveaux essais et petites boucles bornées.
 *
 * Le Publisher tourne dans GitHub Actions avec la clé `service_role` du projet : c'est le seul
 * programme du dépôt qui la voit. Il n'utilise aucune IA et n'exécute aucun code de la communauté
 * (les recettes sont des données, interprétées par le blender-sdk).
 */
import { createHash } from "node:crypto";
import type { Clock } from "../loop";
import { BackendError } from "../supabase";

// =====================================================================================
// Erreurs
// =====================================================================================

export type PublisherErrorCode =
  /** Réglage absent ou invalide. */
  | "config"
  /** Stockage public (R2, Hugging Face, dossier) injoignable, refusé ou incohérent. */
  | "store"
  /** Base ou bucket Supabase : accès refusé, schéma absent, réponse non conforme. */
  | "database"
  /** Blender absent ou d'une autre version que celle épinglée. */
  | "blender"
  /** Garde-fou : l'opération demandée serait dangereuse, elle n'est pas faite. */
  | "guard";

export class PublisherError extends Error {
  override readonly name = "PublisherError";
  readonly retryable: boolean;
  constructor(
    readonly code: PublisherErrorCode,
    message: string,
    options: { retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.retryable = options.retryable ?? false;
  }
}

/** Erreur de base traduite : les conseils de `BackendError` (« terraloom login ») ne valent pas ici. */
export function databaseError(error: unknown, what: string): unknown {
  if (!(error instanceof BackendError)) return error;
  if (error.kind === "auth") {
    return new PublisherError(
      "database",
      `${what} : accès refusé par Supabase (${error.details.code ?? error.details.status ?? "?"}). La clé doit être la clé secrète du projet (service_role ou sb_secret_…) et le rôle service_role doit avoir les privilèges sur les tables (voir README).`,
      { cause: error },
    );
  }
  return new PublisherError("database", `${what} : ${error.message}`, { retryable: error.retryable, cause: error });
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// =====================================================================================
// Empreintes et chemins
// =====================================================================================

export function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Ordre par unités de code : indépendant de la langue de la machine. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Clé d'une entrée versionnée : « veg.tree.oak_a@2 ». */
export const versionKey = (id: string, version: number) => `${id}@${version}`;

/**
 * Chemin sûr d'un fichier publié : segments simples, jamais de remontée, rien à échapper dans une
 * URL ni dans une signature S3.
 */
export function isSafeStorePath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 512 &&
    /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/.test(path) &&
    !path.includes("..") &&
    !path.split("/").some((s) => s.endsWith("."))
  );
}

/** Emplacements publiés, relatifs à `CatalogSnapshot.baseUrl`. */
export const STORE_PATHS = {
  assetDir: (id: string, version: number) => `assets/${id}/v${version}`,
  /** Marqueur de publication d'un asset, écrit en DERNIER : sa présence prouve que tout le reste est là. */
  assetRecord: (id: string, version: number) => `assets/${id}/v${version}/publication.json`,
  materialDir: (id: string, version: number) => `materials/${id}/v${version}`,
  latestCatalog: "catalog/latest.json",
  catalog: (version: string) => `catalog/${version}.json`,
  state: "publisher/state.json.gz",
  archiveIndex: "archive/index.json",
  archive: (kind: "tasks" | "events", month: string, sha: string) => `archive/${kind}/${month}/${sha.slice(0, 16)}.jsonl.gz`,
} as const;

// =====================================================================================
// Nouveaux essais, parallélisme borné
// =====================================================================================

export interface RetryPolicy {
  attempts: number;
  waitMs: number;
}
export const DEFAULT_RETRY: RetryPolicy = { attempts: 4, waitMs: 2_000 };

const isRetryable = (e: unknown) => (e instanceof PublisherError || e instanceof BackendError) && e.retryable;

/** Rejoue une opération IDEMPOTENTE sur panne passagère, avec une attente doublée. */
export async function retrying<T>(clock: Clock, signal: AbortSignal, work: () => Promise<T>, policy: RetryPolicy = DEFAULT_RETRY): Promise<T> {
  let wait = policy.waitMs;
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await work();
    } catch (e) {
      if (!isRetryable(e) || attempt >= policy.attempts) throw e;
      await clock.sleep(wait, signal);
      wait *= 2;
    }
  }
}

/** Applique `worker` à chaque élément, `limit` à la fois ; la première erreur arrête les suivants. */
export async function forEachLimit<T>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  let failed = false;
  const run = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        await worker(items[index] as T, index);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  };
  // Toutes les tâches en cours sont attendues avant de rendre la main, même après une erreur.
  const results = await Promise.allSettled(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run));
  for (const r of results) if (r.status === "rejected") throw r.reason;
}

export function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
