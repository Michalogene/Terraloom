import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { sanitizeRedirectPath } from "@/features/auth/auth-utils";
import { createSupabaseServerClient } from "@/lib/supabase/server";

function appendQueryParam(path: string, key: string, value: string): string {
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

/**
 * Traite le rappel OAuth PKCE GitHub (`/auth/callback?code=...&next=...`).
 * Échange le code d'autorisation contre une session Supabase stockée en cookies
 * puis redirige vers la cible interne nettoyée.
 */
export async function handleAuthCallbackRequest(
  request: Request,
  clientFactory: () => Promise<SupabaseClient | null> = () =>
    createSupabaseServerClient(),
): Promise<Response> {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get("code");
  const safeNext = sanitizeRedirectPath(
    requestUrl.searchParams.get("next"),
    "/contribute",
  );

  const oauthError =
    requestUrl.searchParams.get("error_description") ??
    requestUrl.searchParams.get("error");
  if (oauthError) {
    const target = appendQueryParam(safeNext, "auth_error", oauthError);
    return NextResponse.redirect(new URL(target, requestUrl.origin));
  }

  if (!code) {
    const target = appendQueryParam(safeNext, "auth_error", "missing_code");
    return NextResponse.redirect(new URL(target, requestUrl.origin));
  }

  const supabase = await clientFactory();
  if (!supabase) {
    const target = appendQueryParam(
      safeNext,
      "auth_error",
      "supabase_not_configured",
    );
    return NextResponse.redirect(new URL(target, requestUrl.origin));
  }

  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    const target = appendQueryParam(safeNext, "auth_error", error.message);
    return NextResponse.redirect(new URL(target, requestUrl.origin));
  }

  return NextResponse.redirect(new URL(safeNext, requestUrl.origin));
}

export async function GET(request: Request): Promise<Response> {
  return handleAuthCallbackRequest(request);
}
