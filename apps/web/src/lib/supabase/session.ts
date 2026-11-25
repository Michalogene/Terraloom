import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { readPublicEnv } from "@/lib/public-env";
import { getSupabasePublicConfig, type EnvRecord } from "./client";
import { SUPABASE_SERVER_OPTIONS } from "./server-options";

/** Vrai si un cookie de session Supabase est présent (éventuellement découpé en morceaux). */
export function hasSupabaseSessionCookie(cookies: ReadonlyArray<{ name: string }>): boolean {
  return cookies.some(({ name }) => /^sb-.+-auth-token(?:\.\d+)?$/.test(name));
}

/**
 * Rafraîchit la session avant le rendu d'une page qui la lit. Un Server Component ne peut pas écrire
 * de cookie : sans cette étape, un jeton renouvelé pendant le rendu serait perdu et le suivant refusé.
 *
 * Un visiteur non connecté ne déclenche aucun appel à Supabase ; une panne ne bloque jamais la page.
 */
export async function refreshSupabaseSession(
  request: NextRequest,
  env: EnvRecord = readPublicEnv(),
): Promise<NextResponse> {
  const config = getSupabasePublicConfig(env);
  if (!config || !hasSupabaseSessionCookie(request.cookies.getAll())) {
    return NextResponse.next();
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(config.url, config.anonKey, {
    ...SUPABASE_SERVER_OPTIONS,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet, headers) {
        // La page rendue dans cette requête doit voir les nouveaux jetons…
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        // … et le navigateur doit les garder.
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
        for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
      },
    },
  });
  try {
    await supabase.auth.getSession();
  } catch {
    // Supabase injoignable : la page se charge sans session rafraîchie.
  }
  return response;
}
