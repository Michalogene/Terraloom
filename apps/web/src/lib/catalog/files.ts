/**
 * Fichiers livrés avec le catalogue de départ (GLB, PNG) : URI `terraloom-starter:<chemin>` du catalogue,
 * servis par le site sous `/catalog-files/<chemin>` (route pré-rendue à la construction, voir
 * `app/catalog-files/[...path]/route.ts`). Le navigateur n'en connaît que l'adresse ; la route
 * vérifie chaque fichier contre l'index du socle (taille et SHA-256).
 */
import { STARTER_FILE_SCHEME, starterFilePath } from "@terraloom/starter-catalog";
import type { FetchBytes } from "@terraloom/exporters";

export const STARTER_FILES_ROUTE = "/catalog-files";

/** Adresse relative au site d'une URI du socle connue de l'index, sinon null. */
export function starterFileUrl(uri: string): string | null {
  const path = starterFilePath(uri.trim());
  return path === null ? null : `${STARTER_FILES_ROUTE}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** L'URI est-elle du schéma du socle (connue ou non de l'index) ? */
export const isStarterUri = (uri: string): boolean => uri.trim().startsWith(STARTER_FILE_SCHEME);

/**
 * Téléchargeur de l'exporteur pour le Studio (Web Worker) : les fichiers du socle viennent de la route
 * du site, les autres de leur adresse. Une URI du socle absente de l'index est une erreur.
 */
export const studioFetchBytes: FetchBytes = async (url, signal) => {
  let target = url;
  if (isStarterUri(url)) {
    const local = starterFileUrl(url);
    if (local === null) throw new Error(`fichier du catalogue de départ inconnu : ${url}`);
    const origin = (globalThis as { location?: { origin?: string } }).location?.origin;
    if (!origin) throw new Error("fichiers du catalogue de départ : aucune origine de site pour les servir");
    target = new URL(local, origin).href;
  }
  const response = await fetch(target, signal ? { signal } : undefined);
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
  return new Uint8Array(await response.arrayBuffer());
};
