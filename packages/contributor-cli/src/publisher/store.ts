/**
 * Stockage public du catalogue : interface commune, dossier local, et surcouche de répétition
 * (`--dry-run`) qui garde les écritures en mémoire.
 *
 * Contrat d'un dépôt :
 *  - `write` écrit les fichiers JSON (marqueurs, pointeurs) APRÈS tous les autres, ou tout d'un bloc :
 *    un marqueur ne peut donc pas exister sans les fichiers qu'il décrit ;
 *  - un fichier `immutable` ne change jamais de contenu : son chemin porte une version ou une empreinte ;
 *  - rien n'est jamais effacé : une map rejoue l'instantané de catalogue avec lequel elle a été créée.
 */
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PublisherError, isSafeStorePath, messageOf } from "./core";

export interface StoreFile {
  path: string;
  data: Uint8Array;
  contentType: string;
  /** immutable : cache d'un an ; revalidate : toujours revalidé (pointeurs « latest », index). */
  cache: "immutable" | "revalidate";
}

export interface PublishStore {
  readonly kind: "r2" | "huggingface" | "local" | "dry-run";
  /** Base des URI relatives du catalogue (`CatalogSnapshot.baseUrl`). */
  readonly publicBaseUrl: string;
  /** Contenu d'un fichier, ou null s'il n'existe pas. */
  read(path: string, signal: AbortSignal): Promise<Uint8Array | null>;
  exists(path: string, signal: AbortSignal): Promise<boolean>;
  write(files: readonly StoreFile[], message: string, signal: AbortSignal): Promise<void>;
}

/** Taille maximale d'un fichier d'asset ou d'une texture (celle du bucket de transit). */
export const MAX_STORE_FILE_BYTES = 20_971_520;
/** L'instantané, l'état et les archives peuvent dépasser cette limite. */
export const MAX_STORE_JSON_BYTES = 256 * 1024 * 1024;

export const CACHE_CONTROL: Readonly<Record<StoreFile["cache"], string>> = {
  immutable: "public, max-age=31536000, immutable",
  revalidate: "public, max-age=60, must-revalidate",
};

export function checkStorePath(path: string): void {
  if (!isSafeStorePath(path)) throw new PublisherError("store", `chemin publié refusé : « ${path.slice(0, 120)} »`);
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  glb: "model/gltf-binary",
  png: "image/png",
  jpg: "image/jpeg",
  json: "application/json",
  gz: "application/gzip",
};

export function contentTypeOf(path: string): string {
  return CONTENT_TYPES[path.slice(path.lastIndexOf(".") + 1)] ?? "application/octet-stream";
}

export function storeFile(path: string, data: Uint8Array | string, cache: StoreFile["cache"]): StoreFile {
  checkStorePath(path);
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const limit = /\.(?:json|gz)$/.test(path) ? MAX_STORE_JSON_BYTES : MAX_STORE_FILE_BYTES;
  if (bytes.length === 0 || bytes.length > limit) throw new PublisherError("store", `${path} : ${bytes.length} octets, de 1 à ${limit} attendus`);
  return { path, data: bytes, contentType: contentTypeOf(path), cache };
}

/** Marqueurs et pointeurs (JSON) en dernier ; l'ordre est conservé dans chaque groupe. */
export function splitMarkers(files: readonly StoreFile[]): { first: StoreFile[]; last: StoreFile[] } {
  return { first: files.filter((f) => !f.path.endsWith(".json")), last: files.filter((f) => f.path.endsWith(".json")) };
}

/** Lit un fichier JSON publié ; null s'il n'existe pas ou n'est pas du JSON. */
export async function readJson(store: PublishStore, path: string, signal: AbortSignal): Promise<unknown> {
  const data = await store.read(path, signal);
  if (data === null) return null;
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)) as unknown;
  } catch {
    return null;
  }
}

// =====================================================================================
// Dossier local
// =====================================================================================

/** Dépôt dans un dossier : répétition générale, ou site statique servi autrement. */
export function createLocalStore(root: string, publicBaseUrl: string): PublishStore {
  const at = (path: string) => {
    checkStorePath(path);
    return join(root, ...path.split("/"));
  };
  return {
    kind: "local",
    publicBaseUrl,
    async read(path) {
      const file = at(path);
      try {
        return new Uint8Array(await readFile(file));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw new PublisherError("store", `lecture de ${path} : ${messageOf(e)}`, { cause: e });
      }
    },
    async exists(path) {
      const file = at(path);
      try {
        return (await stat(file)).isFile();
      } catch {
        return false;
      }
    },
    async write(files, _message, signal) {
      const { first, last } = splitMarkers(files);
      for (const f of [...first, ...last]) {
        signal.throwIfAborted();
        const target = at(f.path);
        try {
          await mkdir(dirname(target), { recursive: true });
          await writeFile(`${target}.tmp`, f.data);
          await rename(`${target}.tmp`, target);
        } catch (e) {
          throw new PublisherError("store", `écriture de ${f.path} : ${messageOf(e)}`, { cause: e });
        }
      }
    },
  };
}

// =====================================================================================
// Répétition
// =====================================================================================

/** Lit le vrai dépôt, garde les écritures en mémoire : `--dry-run` parcourt ainsi tout le code. */
export function createDryRunStore(base: PublishStore): PublishStore & { readonly written: Map<string, StoreFile> } {
  const written = new Map<string, StoreFile>();
  return {
    kind: "dry-run",
    publicBaseUrl: base.publicBaseUrl,
    written,
    async read(path, signal) {
      const f = written.get(path);
      return f ? f.data : base.read(path, signal);
    },
    async exists(path, signal) {
      return written.has(path) || base.exists(path, signal);
    },
    async write(files) {
      for (const f of files) {
        checkStorePath(f.path);
        written.set(f.path, f);
      }
    },
  };
}
