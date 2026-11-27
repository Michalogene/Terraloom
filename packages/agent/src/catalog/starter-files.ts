/**
 * Fichiers livrés avec le catalogue de départ (`terraloom-starter:<chemin>`), lus sur le disque et
 * vérifiés contre l'index du socle (taille et SHA-256) : aucun réseau, aucun cache nécessaire.
 * Dans le dépôt : `packages/starter-catalog/files/` ; dans le paquet autonome : `catalog/` à côté de `dist/`.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STARTER_FILES, starterFilePath } from "@terraloom/starter-catalog";
import { TerraloomError } from "../errors";
import { sha256 } from "../io/http";

/** Emplacement dans le dépôt ; le paquet autonome en donne un autre (`TerraloomConfig.starterFilesDir`). */
export const repositoryStarterFilesDir = (): string => fileURLToPath(new URL("../../../starter-catalog/files/", import.meta.url));

const REINSTALL = "Installation incomplète ou modifiée : réinstaller Terraloom.";

/** Octets vérifiés d'une URI du socle. Lève `catalog.file_missing` ou `catalog.hash_mismatch`. */
export function readStarterFile(dir: string, uri: string): Uint8Array {
  const path = starterFilePath(uri);
  if (path === null) throw new TerraloomError("catalog.file_missing", "fichier du catalogue de départ inconnu de son index", { hint: REINSTALL });
  const expected = STARTER_FILES[path] as { bytes: number; sha256: string };
  const file = join(dir, ...path.split("/"));
  let data: Uint8Array;
  try {
    // Taille contrôlée AVANT la lecture : un fichier remplacé ne peut pas faire lire n'importe quoi.
    if (statSync(file).size !== expected.bytes) throw new TerraloomError("catalog.hash_mismatch", `${path} : taille différente de celle du catalogue de départ`, { hint: REINSTALL });
    data = new Uint8Array(readFileSync(file));
  } catch (cause) {
    if (cause instanceof TerraloomError) throw cause;
    throw new TerraloomError("catalog.file_missing", `${path} : fichier du catalogue de départ introuvable`, { hint: REINSTALL, cause });
  }
  if (sha256(data) !== expected.sha256) throw new TerraloomError("catalog.hash_mismatch", `${path} : empreinte différente de celle du catalogue de départ`, { hint: REINSTALL });
  return data;
}
