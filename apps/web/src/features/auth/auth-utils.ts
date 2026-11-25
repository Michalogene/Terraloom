import { readPublicEnv } from "@/lib/public-env";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ProfileRowSchema, type ProfileRow } from "@terraloom/contracts";
import { hasSupabaseEnv, resolveDataSourceKind, type DataSourceEnv } from "@/lib/data/kind";

/** Résumé de l'état de session de l'utilisateur courant. */
export interface AuthenticatedSessionInfo {
  mode: "supabase" | "mock";
  isAuthenticated: boolean;
  userId: string | null;
  email: string | null;
  githubHandle: string | null;
  avatarUrl: string | null;
  profile: ProfileRow | null;
}

/** Résultat d'une demande de connexion OAuth GitHub. */
export interface GitHubSignInResult {
  ok: boolean;
  url: string | null;
  redirectTo: string;
  error: string | null;
}

/**
 * Nettoie un chemin de redirection post-authentification pour interdire
 * toute redirection ouverte vers un domaine externe (`//evil.com`, `https://...`).
 */
export function sanitizeRedirectPath(
  nextPath: string | null | undefined,
  fallback = "/contribute",
): string {
  if (!nextPath) return fallback;
  const trimmed = nextPath.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\r\n\t]/.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

/**
 * Construit l'URL de rappel `/auth/callback?next=...` transmise à Supabase Auth
 * lors du flux PKCE GitHub.
 */
export function buildGitHubOAuthCallbackUrl(
  origin: string,
  nextPath = "/contribute",
): string {
  const cleanOrigin = origin.trim().replace(/\/+$/, "") || "http://localhost:3000";
  const safeNext = sanitizeRedirectPath(nextPath, "/contribute");
  return `${cleanOrigin}/auth/callback?next=${encodeURIComponent(safeNext)}`;
}

/**
 * Déclenche la connexion OAuth GitHub auprès de Supabase Auth.
 */
export async function signInWithGitHub(
  client: SupabaseClient | null,
  options: { origin?: string; nextPath?: string } = {},
): Promise<GitHubSignInResult> {
  const origin =
    options.origin ??
    (typeof window !== "undefined" ? window.location.origin : "http://localhost:3000");
  const redirectTo = buildGitHubOAuthCallbackUrl(
    origin,
    options.nextPath ?? "/contribute",
  );

  if (!client) {
    return {
      ok: false,
      url: null,
      redirectTo,
      error:
        "Connexion Supabase inactive : renseignez NEXT_PUBLIC_SUPABASE_URL et NEXT_PUBLIC_SUPABASE_ANON_KEY dans .env.local.",
    };
  }

  const { data, error } = await client.auth.signInWithOAuth({
    provider: "github",
    options: {
      redirectTo,
    },
  });

  if (error) {
    return {
      ok: false,
      url: null,
      redirectTo,
      error: error.message,
    };
  }

  return {
    ok: true,
    url: data?.url ?? null,
    redirectTo,
    error: null,
  };
}

/**
 * Déconnecte la session Supabase active.
 */
export async function signOutFromSupabase(
  client: SupabaseClient | null,
): Promise<{ ok: boolean; error: string | null }> {
  if (!client) {
    return { ok: true, error: null };
  }
  const { error } = await client.auth.signOut();
  if (error) {
    return { ok: false, error: error.message };
  }
  return { ok: true, error: null };
}

/**
 * Interroge Supabase Auth et la table `public.profiles` (validée par `ProfileRowSchema`)
 * pour construire l'état de session de l'utilisateur courant.
 */
export async function resolveAuthenticatedSession(
  client: SupabaseClient | null,
  env: DataSourceEnv = readPublicEnv(),
): Promise<AuthenticatedSessionInfo> {
  const mode = resolveDataSourceKind(env);
  if (!client || !hasSupabaseEnv(env)) {
    return {
      mode,
      isAuthenticated: false,
      userId: null,
      email: null,
      githubHandle: null,
      avatarUrl: null,
      profile: null,
    };
  }

  const { data: userData, error: userError } = await client.auth.getUser();
  const user = userData?.user;
  if (userError || !user) {
    return {
      mode: "supabase",
      isAuthenticated: false,
      userId: null,
      email: null,
      githubHandle: null,
      avatarUrl: null,
      profile: null,
    };
  }

  let validatedProfile: ProfileRow | null = null;
  const { data: profileData } = await client
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .maybeSingle();

  if (profileData) {
    const parsed = ProfileRowSchema.safeParse(profileData);
    if (parsed.success) {
      validatedProfile = parsed.data;
    }
  }

  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  const metaHandle =
    typeof meta.user_name === "string"
      ? meta.user_name
      : typeof meta.preferred_username === "string"
        ? meta.preferred_username
        : null;
  const metaAvatar =
    typeof meta.avatar_url === "string" ? meta.avatar_url : null;

  return {
    mode: "supabase",
    isAuthenticated: true,
    userId: user.id,
    email: user.email ?? null,
    githubHandle: validatedProfile?.handle ?? metaHandle,
    avatarUrl: validatedProfile?.avatar_url ?? metaAvatar,
    profile: validatedProfile,
  };
}
