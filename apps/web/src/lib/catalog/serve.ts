/**
 * Serveur seulement : lecture vérifiée des fichiers du catalogue de départ pour la route
 * `/catalog-files/<chemin>` (voir `files.ts`).
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { STARTER_FILES } from "@terraloom/starter-catalog";

/** Dossier des fichiers du socle, depuis `apps/web` (dossier de travail de Next en développement et à la construction). */
export const STARTER_FILES_DIR = path.join(process.cwd(), "..", "..", "packages", "starter-catalog", "files");

const CONTENT_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", glb: "model/gltf-binary" };

/** Chemins de l'index, en segments (paramètres statiques de la route). */
export function starterFileParams(): Array<{ path: string[] }> {
  return Object.keys(STARTER_FILES)
    .sort()
    .map((p) => ({ path: p.split("/") }));
}

/** Réponse pour un chemin du socle : le fichier vérifié, ou 404 (inconnu) / 500 (absent ou altéré). */
export async function starterFileResponse(segments: readonly string[], dir: string = STARTER_FILES_DIR): Promise<Response> {
  const key = segments.map((s) => decodeURIComponent(s)).join("/");
  const entry = Object.hasOwn(STARTER_FILES, key) ? STARTER_FILES[key] : undefined;
  if (!entry) return new Response("introuvable", { status: 404 });
  let data: Buffer;
  try {
    data = await readFile(path.join(dir, ...key.split("/")));
  } catch {
    return new Response("fichier du catalogue de départ absent", { status: 500 });
  }
  if (data.byteLength !== entry.bytes || createHash("sha256").update(data).digest("hex") !== entry.sha256) {
    return new Response("fichier du catalogue de départ altéré", { status: 500 });
  }
  const ext = key.slice(key.lastIndexOf(".") + 1);
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": CONTENT_TYPES[ext] ?? "application/octet-stream",
      "Content-Length": String(data.byteLength),
      "Cache-Control": "public, max-age=3600",
      ETag: `"${entry.sha256}"`,
    },
  });
}
