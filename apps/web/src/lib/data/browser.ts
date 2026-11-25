import { resolveDataSourceKind } from "./kind";
import type { DataSource } from "./types";

let pending: Promise<DataSource> | null = null;

/**
 * Source de données des composants client. Chaque implémentation est chargée à la demande : les
 * données simulées n'entrent dans la page que si le site les utilise, et jamais avec Supabase.
 */
export function loadDataSource(): Promise<DataSource> {
  pending ??= create().catch((error: unknown) => {
    // Échec de chargement du fragment (réseau) : la prochaine action réessaie.
    pending = null;
    throw error;
  });
  return pending;
}

async function create(): Promise<DataSource> {
  if (resolveDataSourceKind() === "supabase") {
    const { createSupabaseSource } = await import("./supabase-source");
    const source = createSupabaseSource();
    if (source) return source;
  }
  const { createMockDataSource } = await import("./mock-source");
  return createMockDataSource();
}
