/**
 * Erreurs typées de l'exporteur et du lecteur de World Package (jalon C11).
 *
 * Toute erreur levée par `@terraloom/exporters` hérite de `WorldPackageError` et porte un `code`
 * stable : l'appelant (site, CLI) réagit au code, jamais au texte. `path` désigne l'élément
 * fautif (chemin de fichier du paquet, ou chemin dans la `WorldSolution` / le manifeste).
 *
 * Une annulation (`ExportOptions.signal`) n'est PAS une `WorldPackageError` : elle lève la même
 * `AbortError` que le solveur, pour que l'appelant la traite d'une seule façon.
 */

export type WorldPackageErrorCode =
  /** La solution à exporter est incohérente (tailles de tampons, nombres non finis, asset absent de la palette…). */
  | "solution.invalid"
  /** La solution vient d'une version majeure des contrats que cet exporteur ne sait pas écrire. */
  | "solution.contracts_mismatch"
  /** Un fichier d'asset ou de texture n'a pas pu être téléchargé pour être embarqué. */
  | "asset.fetch_failed"
  /** Le fichier téléchargé ne correspond pas au SHA-256 déclaré par le catalogue. */
  | "asset.hash_mismatch"
  /** `embedAssets: true` sans moyen de télécharger (pas de `fetch` dans l'environnement). */
  | "asset.no_fetcher"
  /** Le paquet dépasse une limite du format (zip sans ZIP64, image PNG, tampon de 4 Gio…). */
  | "package.too_large"
  /** Chemin de fichier refusé (absolu, `..`, antislash, caractère de contrôle, doublon). */
  | "package.bad_path"
  /** Fichier attendu absent du paquet relu. */
  | "package.missing_file"
  /** Manifeste illisible ou non conforme à `WorldPackageManifestSchema`. */
  | "package.bad_manifest"
  /** Tampon dont la taille, l'empreinte ou le contenu ne correspond pas au manifeste. */
  | "package.bad_buffer"
  /** Archive zip corrompue ou utilisant une fonction non prise en charge. */
  | "zip.invalid"
  /** Image PNG corrompue ou utilisant une fonction non prise en charge. */
  | "png.invalid";

export class WorldPackageError extends Error {
  readonly code: WorldPackageErrorCode;
  /** Élément fautif (fichier du paquet ou chemin JSON), `null` si sans objet. */
  readonly path: string | null;

  constructor(code: WorldPackageErrorCode, message: string, path: string | null = null, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
    this.path = path;
  }
}

/** Lève l'`AbortError` du signal (ou une `AbortError` standard) si l'export a été annulé. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
}
