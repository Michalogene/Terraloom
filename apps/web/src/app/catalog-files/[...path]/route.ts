/**
 * Fichiers du catalogue de départ (`packages/starter-catalog/files/`), servis sous `/catalog-files/<chemin>`.
 * Seuls les chemins de l'index du socle existent (pré-rendus à la construction) ; chaque fichier est
 * vérifié contre sa taille et son SHA-256 avant d'être servi (`lib/catalog/serve.ts`).
 */
import { starterFileParams, starterFileResponse } from "@/lib/catalog/serve";

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams(): Array<{ path: string[] }> {
  return starterFileParams();
}

export async function GET(_request: Request, context: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await context.params;
  return starterFileResponse(path);
}
