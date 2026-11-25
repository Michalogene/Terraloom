import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { readPublicEnv } from "@/lib/public-env";
import {
  createSupabaseBrowserClient,
  getSupabasePublicConfig,
  type EnvRecord,
} from "./client";
import { SUPABASE_SERVER_OPTIONS } from "./server-options";

/**
 * Crée un client Supabase universel (navigateur avec cookies SSR ou client léger sans état).
 * Utilisé par `SupabaseDataSource` lorsqu'aucun client explicite ne lui est injecté.
 *
 * Ce module n'importe pas `next/headers` : il peut donc être inclus dans des composants
 * client (via `@/lib/data`) sans casser `next build`. Le client serveur relié aux cookies
 * de la requête reste dans `./server`, réservé aux routes et composants serveur.
 */
export function createSupabaseUniversalClient(
  env: EnvRecord = readPublicEnv(),
): SupabaseClient | null {
  if (typeof window !== "undefined") {
    return createSupabaseBrowserClient(env);
  }
  const config = getSupabasePublicConfig(env);
  if (!config) {
    return null;
  }
  return createClient(config.url, config.anonKey, {
    ...SUPABASE_SERVER_OPTIONS,
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
