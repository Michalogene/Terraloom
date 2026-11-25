/**
 * Recopie des textures PBR sur le CDN du projet.
 *
 * Les fiches de matériaux (C17) citent les adresses de Poly Haven : le catalogue publié ne doit pas
 * dépendre d'un site tiers (disponibilité, CORS, bande passante offerte). Chaque carte est
 * téléchargée depuis un hôte autorisé, contrôlée (signature, dimensions, taille) et publiée sous un
 * nom qui porte son empreinte : `materials/<id>/v<n>/<carte>.<sha>.<ext>`, donc immuable.
 * Une carte qui n'a pas pu être recopiée garde son adresse d'origine jusqu'au passage suivant.
 * Les textures sont CC0 : seules des licences redistribuables existent dans le contrat.
 */
import type { MaterialDef } from "@terraloom/contracts";
import { canonical } from "../executors/canonical";
import type { Clock } from "../loop";
import type { FetchLike } from "../supabase";
import { PublisherError, STORE_PATHS, isSafeStorePath, messageOf, retrying, sha256Hex } from "./core";
import type { RetryPolicy } from "./core";
import type { MirroredMaterial } from "./state";
import { MAX_STORE_FILE_BYTES, storeFile } from "./store";
import type { PublishStore, StoreFile } from "./store";

export const MATERIAL_MAPS = ["baseColor", "normal", "orm", "height", "emissive"] as const;

/** Hôtes dont les fichiers sont recopiés (ceux qu'accepte `materialIssues`). */
const ALLOWED_HOSTS: ReadonlySet<string> = new Set(["dl.polyhaven.org", "ambientcg.com"]);
const MAX_SIDE_PX = 8192;
const DEFAULT_TIMEOUT_MS = 120_000;

export interface ImageInfo {
  ext: "png" | "jpg";
  width: number;
  height: number;
}

/** Type et dimensions d'un PNG ou d'un JPEG, lus dans ses octets ; null pour tout autre contenu. */
export function imageInfo(data: Uint8Array): ImageInfo | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (data.length >= 33 && png.every((b, i) => data[i] === b)) {
    if (view.getUint32(12, false) !== 0x49484452) return null;
    return { ext: "png", width: view.getUint32(16, false), height: view.getUint32(20, false) };
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    let o = 2;
    while (o + 4 <= data.length) {
      if (data[o] !== 0xff) return null;
      const marker = data[o + 1] as number;
      // Octets de remplissage, puis marqueurs sans longueur.
      if (marker === 0xff) {
        o += 1;
        continue;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        o += 2;
        continue;
      }
      // Début des données ou fin d'image sans en-tête de trame : dimensions introuvables.
      if (marker === 0xda || marker === 0xd9) return null;
      const length = view.getUint16(o + 2, false);
      if (length < 2) return null;
      // SOF0 à SOF15, hors DHT (C4), JPG (C8) et DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        if (o + 9 > data.length) return null;
        return { ext: "jpg", height: view.getUint16(o + 5, false), width: view.getUint16(o + 7, false) };
      }
      o += 2 + length;
    }
  }
  return null;
}

export interface TextureMirrorDeps {
  store: PublishStore;
  clock: Clock;
  fetch?: FetchLike | undefined;
  timeoutMs?: number;
  retry?: RetryPolicy;
}

/** Téléchargement borné : hôte autorisé, aucune redirection, taille plafonnée pendant la lecture. */
export async function downloadTexture(url: string, deps: TextureMirrorDeps, signal: AbortSignal): Promise<Uint8Array> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !ALLOWED_HOSTS.has(parsed.host) || parsed.username || parsed.password) throw new PublisherError("store", `hôte non autorisé : ${parsed.host}`);
  const doFetch = deps.fetch ?? globalThis.fetch;
  return retrying(
    deps.clock,
    signal,
    async () => {
      try {
        const response = await doFetch(url, {
          headers: { accept: "image/png,image/jpeg", "user-agent": "terraloom-publisher" },
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS)]),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new PublisherError("store", `${parsed.host} : HTTP ${response.status}`, { retryable: response.status >= 500 || response.status === 429 });
        }
        if (!response.body) throw new PublisherError("store", `${parsed.host} : réponse vide`);
        const parts: Uint8Array[] = [];
        let total = 0;
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.length;
          if (total > MAX_STORE_FILE_BYTES) {
            await reader.cancel();
            throw new PublisherError("store", `${parsed.host} : fichier de plus de ${MAX_STORE_FILE_BYTES} octets`);
          }
          parts.push(value);
        }
        const out = new Uint8Array(total);
        let o = 0;
        for (const p of parts) {
          out.set(p, o);
          o += p.length;
        }
        return out;
      } catch (e) {
        signal.throwIfAborted();
        if (e instanceof PublisherError) throw e;
        throw new PublisherError("store", `${parsed.host} injoignable : ${messageOf(e)}`, { retryable: true });
      }
    },
    deps.retry ?? { attempts: 3, waitMs: 2_000 },
  );
}

export interface MirrorResult {
  mirrored: MirroredMaterial;
  files: StoreFile[];
  /** Cartes non recopiées, avec la raison. */
  problems: string[];
}

export function materialSourceSha256(def: MaterialDef): string {
  return sha256Hex(canonical(def.maps));
}

/** Recopie les cartes d'un matériau. Ne lève que pour une panne du dépôt lui-même. */
export async function mirrorMaterial(def: MaterialDef, version: number, deps: TextureMirrorDeps, signal: AbortSignal): Promise<MirrorResult> {
  const dir = STORE_PATHS.materialDir(def.id, version);
  const maps: MaterialDef["maps"] = { ...def.maps };
  const files: StoreFile[] = [];
  const problems: string[] = [];
  let complete = true;
  let resolutionPx = def.resolutionPx;
  for (const name of MATERIAL_MAPS) {
    const uri = def.maps[name];
    if (uri === null) continue;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(uri)) {
      // Adresse relative : seulement dans le dossier du matériau, et seulement si le fichier existe.
      if (!isSafeStorePath(uri) || !uri.startsWith(`materials/${def.id}/`) || !(await deps.store.exists(uri, signal))) {
        maps[name] = null;
        problems.push(`${name} : « ${uri.slice(0, 80)} » n'est pas un fichier publié de ce matériau, carte retirée`);
      }
      continue;
    }
    try {
      const data = await downloadTexture(uri, deps, signal);
      const info = imageInfo(data);
      if (!info) throw new PublisherError("store", "ni PNG ni JPEG");
      if (info.width < 1 || info.height < 1 || info.width > MAX_SIDE_PX || info.height > MAX_SIDE_PX) throw new PublisherError("store", `image de ${info.width} × ${info.height} px (${MAX_SIDE_PX} au plus)`);
      const path = `${dir}/${name}.${sha256Hex(data).slice(0, 16)}.${info.ext}`;
      files.push(storeFile(path, data, "immutable"));
      maps[name] = path;
      if (name === "baseColor") resolutionPx = Math.max(info.width, info.height);
    } catch (e) {
      signal.throwIfAborted();
      complete = false;
      problems.push(`${name} : ${messageOf(e)}`);
    }
  }
  return { mirrored: { sourceSha256: materialSourceSha256(def), maps, resolutionPx, complete }, files, problems };
}
