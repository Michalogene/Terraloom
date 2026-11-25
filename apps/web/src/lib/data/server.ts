import { cache } from "react";
import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { readPublicEnv } from "@/lib/public-env";
import { createSupabaseServerClient, type ServerCookieStore } from "@/lib/supabase/server";
import { hasSupabaseSessionCookie } from "@/lib/supabase/session";
import {
  createSupabaseDataSource,
  getDataSource,
  resolveDataSourceKind,
  type DataSource,
  type DataSourceEnv,
} from "./index";

/**
 * Source de données lue AVEC la session du visiteur : la RLS lui montre ses propres lignes privées.
 * Sans session valide, c'est la source publique partagée.
 *
 * Le client porte les jetons du visiteur : il ne vit que le temps de la requête, jamais dans le
 * singleton de `getDataSource()`.
 */
export async function createSessionDataSource(
  cookieStore: ServerCookieStore,
  env: DataSourceEnv = readPublicEnv(),
): Promise<DataSource> {
  const anonymous = getDataSource(env);
  if (
    resolveDataSourceKind(env) !== "supabase" ||
    !hasSupabaseSessionCookie(cookieStore.getAll())
  ) {
    return anonymous;
  }
  try {
    const client = await createSupabaseServerClient({ env, cookieStore });
    // Signature du jeton vérifiée ici : un cookie périmé ou falsifié vaut une visite anonyme,
    // au lieu de faire refuser toutes les lectures de la page.
    const claims = client ? (await client.auth.getClaims()).data : null;
    return client && claims ? createSupabaseDataSource(client) : anonymous;
  } catch (error) {
    unstable_rethrow(error);
    return anonymous;
  }
}

/** Source de données de la requête en cours (partagée par les métadonnées et la page). */
export const getRequestDataSource = cache(async (): Promise<DataSource> => {
  if (resolveDataSourceKind() !== "supabase") return getDataSource();
  return createSessionDataSource(await cookies());
});
