import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readPublicEnv } from "@/lib/public-env";

/** Configuration publique minimale pour se connecter à Supabase. */
export interface SupabasePublicConfig {
  url: string;
  anonKey: string;
}

export type EnvRecord = Record<string, string | undefined>;

/**
 * Extrait les deux seules variables d'environnement autorisées sur le site :
 * `NEXT_PUBLIC_SUPABASE_URL` et `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
 *
 * Renvoie `null` si l'une des deux est absente ou vide, ce qui permet au site
 * de retomber proprement sur les données simulées.
 */
export function getSupabasePublicConfig(
  env: EnvRecord = readPublicEnv(),
): SupabasePublicConfig | null {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) {
    return null;
  }
  return { url, anonKey };
}

/**
 * Crée un client Supabase pour le navigateur (`@supabase/ssr`).
 *
 * Renvoie `null` si les variables d'environnement publiques ne sont pas définies.
 */
export function createSupabaseBrowserClient(
  env: EnvRecord = readPublicEnv(),
): SupabaseClient | null {
  const config = getSupabasePublicConfig(env);
  if (!config) {
    return null;
  }
  return createBrowserClient(config.url, config.anonKey);
}

/**
 * Crée un client Supabase navigateur ou lève une erreur explicite si
 * `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` manquent.
 */
export function requireSupabaseBrowserClient(
  env: EnvRecord = readPublicEnv(),
): SupabaseClient {
  const client = createSupabaseBrowserClient(env);
  if (!client) {
    throw new Error(
      "Configuration Supabase manquante : définissez NEXT_PUBLIC_SUPABASE_URL et NEXT_PUBLIC_SUPABASE_ANON_KEY dans .env.local.",
    );
  }
  return client;
}
