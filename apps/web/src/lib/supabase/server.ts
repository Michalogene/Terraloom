import { createServerClient, type CookieOptions } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { readPublicEnv } from "@/lib/public-env";
import { getSupabasePublicConfig, type EnvRecord } from "./client";
import { SUPABASE_SERVER_OPTIONS } from "./server-options";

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
  const config = getSupabasePublicConfig(options.env ?? readPublicEnv());
  if (!config) {
    return null;
  }

  let cookieStore: ServerCookieStore | null = options.cookieStore ?? null;
  if (!cookieStore) {
    try {
      cookieStore = await cookies();
    } catch (error) {
      // Signaux internes de Next.js (« cette page est dynamique ») : jamais avalés, sinon la page
      // serait figée à la compilation sans session.
      unstable_rethrow(error);
      // Hors contexte de requête (test unitaire, script) : magasin de cookies vide en lecture seule.
      cookieStore = {
        getAll: () => [],
      };
    }
  }

  return createServerClient(config.url, config.anonKey, {
    ...SUPABASE_SERVER_OPTIONS,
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
          // `src/proxy.ts`, la route /auth/callback ou le navigateur rafraîchissent la session.
        }
      },
    },
  });
}

/** Ré-export : le client universel vit dans ./universal (sans next/headers). */
export { createSupabaseUniversalClient } from "./universal";
