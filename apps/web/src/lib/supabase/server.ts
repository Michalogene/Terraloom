import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import {
  createSupabaseBrowserClient,
  getSupabasePublicConfig,
  type EnvRecord,
} from "./client";

/** Interface minimale d'un magasin de cookies serveur (compatible Next.js `cookies()`). */
export interface ServerCookieStore {
  getAll(): Array<{ name: string; value: string }>;
  set?(name: string, value: string, options?: CookieOptions): void;
}

export interface CreateServerSupabaseOptions {
  env?: EnvRecord;
  cookieStore?: ServerCookieStore;
}

/**
 * Crée un client Supabase côté serveur (`@supabase/ssr`) relié aux cookies de la requête Next.js.
 *
 * Renvoie `null` si `NEXT_PUBLIC_SUPABASE_URL` ou `NEXT_PUBLIC_SUPABASE_ANON_KEY` est absente.
 */
export async function createSupabaseServerClient(
  options: CreateServerSupabaseOptions = {},
): Promise<SupabaseClient | null> {
  const config = getSupabasePublicConfig(options.env ?? process.env);
  if (!config) {
    return null;
  }

  let cookieStore: ServerCookieStore | null = options.cookieStore ?? null;
  if (!cookieStore) {
    try {
      cookieStore = await cookies();
    } catch {
      // Hors contexte de requête Next.js (ex. génération statique ou test unitaire) :
      // on retombe sur un magasin de cookies vide en lecture seule.
      cookieStore = {
        getAll: () => [],
      };
    }
  }

  return createServerClient(config.url, config.anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        if (typeof cookieStore.set !== "function") {
          return;
        }
        try {
          for (const { name, value, options: cookieOpts } of cookiesToSet) {
            cookieStore.set(name, value, cookieOpts);
          }
        } catch {
          // Appelé depuis un Server Component où l'écriture de cookies n'est pas permise :
          // la route /auth/callback ou le navigateur gère le rafraîchissement de session.
        }
      },
    },
  });
}

/**
 * Crée un client Supabase universel (navigateur avec cookies SSR ou client léger sans état).
 * Utilisé par `SupabaseDataSource` lorsqu'aucun client explicite ne lui est injecté.
 */
export function createSupabaseUniversalClient(
  env: EnvRecord = process.env,
): SupabaseClient | null {
  if (typeof window !== "undefined") {
    return createSupabaseBrowserClient(env);
  }
  const config = getSupabasePublicConfig(env);
  if (!config) {
    return null;
  }
  return createClient(config.url, config.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
