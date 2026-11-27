/**
 * Fichiers livrés avec le socle (GLB, PNG) : `packages/starter-catalog/files/`, recopiés dans le paquet
 * autonome. Ils sont désignés par des URI absolues d'un schéma réservé, `terraloom-starter:<chemin>`,
 * indépendantes de `CatalogSnapshot.baseUrl` : un catalogue publié complété par le socle garde ses
 * propres fichiers sur son CDN et ceux du socle en local.
 *
 * L'index (`STARTER_FILES`, généré par `scripts/build-files.ts`) donne la taille et le SHA-256 de chaque
 * fichier ; il entre dans l'empreinte du catalogue. Ce module ne lit rien : c'est le chargeur de l'agent
 * qui lit le disque et vérifie chaque octet contre l'index, sans réseau.
 */
import { STARTER_BUILT_ASSETS, STARTER_FILE_INDEX } from "./files.generated";

/** Schéma réservé aux fichiers du socle. Un catalogue publié ne peut pas l'employer (le chargeur les retire). */
export const STARTER_FILE_SCHEME = "terraloom-starter:";

export interface StarterFile {
  bytes: number;
  sha256: string;
}

/** Chemin relatif à `files/` -> taille et empreinte. */
export const STARTER_FILES: Readonly<Record<string, StarterFile>> = STARTER_FILE_INDEX;

export { STARTER_BUILT_ASSETS };

/** URI d'un fichier du socle. */
export const starterFileUri = (path: string): string => `${STARTER_FILE_SCHEME}${path}`;

/** L'URI désigne-t-elle un fichier du socle (connu ou non) ? */
export const isStarterFileUri = (uri: string): boolean => uri.startsWith(STARTER_FILE_SCHEME);

/**
 * Chemin relatif d'une URI du socle, s'il figure dans l'index ; sinon null. Le chemin indexé est sûr
 * (segments sans « .. », sans barre oblique inverse) : il a été écrit par le script de construction.
 */
export function starterFilePath(uri: string): string | null {
  if (!isStarterFileUri(uri)) return null;
  const path = uri.slice(STARTER_FILE_SCHEME.length);
  return Object.hasOwn(STARTER_FILES, path) ? path : null;
}

/** Taille et empreinte d'une URI du socle, ou null. */
export function starterFile(uri: string): StarterFile | null {
  const path = starterFilePath(uri);
  return path === null ? null : (STARTER_FILES[path] as StarterFile);
}
