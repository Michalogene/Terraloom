/**
 * Mémoire du Publisher entre deux passages.
 *
 * La vérité est dans les MARQUEURS publiés (`assets/<id>/v<n>/publication.json`) : l'état n'en est
 * qu'un cache (pour ne pas relire des milliers de petits fichiers) et un carnet d'échecs (pour ne
 * pas reconstruire en boucle un asset qui n'aboutit pas). Perdu ou illisible, il se reconstitue :
 * chaque marqueur est relu à la première rencontre.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import { AssetManifestSchema, AssetValidationReportSchema, IsoDateSchema, MaterialDefSchema, Sha256Schema, SlugSchema, UuidSchema, z } from "@terraloom/contracts";
import type { AssetManifest } from "@terraloom/contracts";
import { canonical } from "../executors/canonical";
import { PublisherError, STORE_PATHS, messageOf } from "./core";
import { MAX_STORE_JSON_BYTES, storeFile } from "./store";
import type { PublishStore, StoreFile } from "./store";

// =====================================================================================
// Marqueur de publication d'un asset
// =====================================================================================

export const PublicationSchema = z.object({
  format: z.literal("terraloom.publication"),
  formatVersion: z.literal(1),
  id: SlugSchema,
  version: z.number().int().positive(),
  /** Empreinte de la reconstruction de confiance. */
  metricsHash: Sha256Schema,
  /** Empreinte du JSON canonique de la recette reconstruite. */
  recipeSha256: Sha256Schema,
  sdkVersion: z.string(),
  blenderVersion: z.string(),
  builtAt: IsoDateSchema,
  submissionId: UuidSchema.nullable(),
  /** Écart d'empreinte accepté (SDK ou correctif de Blender différents, géométrie équivalente) ; null sinon. */
  drift: z.string().nullable(),
  manifest: AssetManifestSchema,
  report: AssetValidationReportSchema,
  files: z.array(z.object({ path: z.string(), bytes: z.number().int().positive(), sha256: Sha256Schema })),
});
export type Publication = z.infer<typeof PublicationSchema>;

// =====================================================================================
// État
// =====================================================================================

const PublishedAssetSchema = z.object({
  metricsHash: Sha256Schema,
  recipeSha256: Sha256Schema,
  manifest: AssetManifestSchema,
  /** La ligne du catalogue porte-t-elle déjà ce manifeste ? */
  dbSynced: z.boolean(),
});
export type PublishedAsset = z.infer<typeof PublishedAssetSchema>;

const MirroredMaterialSchema = z.object({
  /** Empreinte des adresses d'origine : une fiche modifiée est de nouveau recopiée. */
  sourceSha256: Sha256Schema,
  maps: MaterialDefSchema.shape.maps,
  resolutionPx: z.number().int().positive(),
  /** Toutes les cartes sont-elles recopiées ? */
  complete: z.boolean(),
});
export type MirroredMaterial = z.infer<typeof MirroredMaterialSchema>;

const AttemptSchema = z.object({
  attempts: z.number().int().positive(),
  lastAt: IsoDateSchema,
  /** Pas de nouvel essai avant cet instant… */
  nextAt: IsoDateSchema,
  /** …sauf si le SDK a changé depuis. */
  sdkVersion: z.string().nullable(),
  reason: z.string(),
});
export type Attempt = z.infer<typeof AttemptSchema>;

const StateSchema = z.object({
  format: z.literal("terraloom.publisher-state"),
  formatVersion: z.literal(1),
  updatedAt: IsoDateSchema,
  assets: z.record(z.string(), PublishedAssetSchema),
  materials: z.record(z.string(), MirroredMaterialSchema),
  attempts: z.record(z.string(), AttemptSchema),
});
export type PublisherState = z.infer<typeof StateSchema>;

export function emptyState(now: string): PublisherState {
  return { format: "terraloom.publisher-state", formatVersion: 1, updatedAt: now, assets: {}, materials: {}, attempts: {} };
}

export interface LoadedState {
  state: PublisherState;
  /** Pourquoi l'état est reparti de zéro ; null s'il a été relu (ou n'existait pas encore). */
  reset: string | null;
}

export async function loadState(store: PublishStore, now: string, signal: AbortSignal): Promise<LoadedState> {
  const data = await store.read(STORE_PATHS.state, signal);
  if (data === null) return { state: emptyState(now), reset: null };
  try {
    const text = gunzipSync(data, { maxOutputLength: MAX_STORE_JSON_BYTES }).toString("utf8");
    return { state: StateSchema.parse(JSON.parse(text)), reset: null };
  } catch (e) {
    return { state: emptyState(now), reset: `état illisible, reconstitué depuis les marqueurs publiés (${messageOf(e).slice(0, 120)})` };
  }
}

export function stateFile(state: PublisherState): StoreFile {
  return storeFile(STORE_PATHS.state, new Uint8Array(gzipSync(canonical(state), { level: 9 })), "revalidate");
}

// =====================================================================================
// Carnet d'essais
// =====================================================================================

const HOUR_MS = 3_600_000;
const MAX_WAIT_MS = 7 * 24 * HOUR_MS;

/** Attente avant l'essai suivant : 6 h, 12 h, 24 h… une semaine au plus. */
export const retryDelayMs = (attempts: number) => Math.min(MAX_WAIT_MS, 6 * HOUR_MS * 2 ** Math.min(attempts - 1, 10));

/** Marge : un passage planifié toutes les 6 h ne doit pas manquer une échéance de quelques minutes. */
const SCHEDULE_SLACK_MS = HOUR_MS / 2;

export function isDue(attempt: Attempt | undefined, nowMs: number, sdkVersion: string | null): boolean {
  if (!attempt) return true;
  if (sdkVersion !== null && attempt.sdkVersion !== null && attempt.sdkVersion !== sdkVersion) return true;
  return Date.parse(attempt.nextAt) - SCHEDULE_SLACK_MS <= nowMs;
}

export function recordAttempt(state: PublisherState, key: string, nowMs: number, reason: string, sdkVersion: string | null): Attempt {
  const previous = state.attempts[key];
  const sameSdk = previous !== undefined && previous.sdkVersion === sdkVersion;
  const attempts = sameSdk ? previous.attempts + 1 : 1;
  const attempt: Attempt = {
    attempts,
    lastAt: new Date(nowMs).toISOString(),
    nextAt: new Date(nowMs + retryDelayMs(attempts)).toISOString(),
    sdkVersion,
    reason: reason.slice(0, 500),
  };
  state.attempts[key] = attempt;
  return attempt;
}

export function publishedFrom(publication: Pick<Publication, "metricsHash" | "recipeSha256" | "manifest">): PublishedAsset {
  return { metricsHash: publication.metricsHash, recipeSha256: publication.recipeSha256, manifest: publication.manifest, dbSynced: false };
}

export function publicationFile(publication: Publication): StoreFile {
  const parsed = PublicationSchema.safeParse(publication);
  if (!parsed.success) throw new PublisherError("store", `marqueur de publication non conforme : ${parsed.error.issues[0]?.message ?? "?"}`);
  return storeFile(STORE_PATHS.assetRecord(publication.id, publication.version), canonical(parsed.data), "immutable");
}

export type { AssetManifest };
