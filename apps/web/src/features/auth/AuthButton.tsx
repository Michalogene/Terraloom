"use client";

import { useEffect, useState } from "react";
import { Badge, Button } from "@/components/ui";
import { hasSupabaseEnv, resolveDataSourceKind } from "@/lib/data/kind";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  resolveAuthenticatedSession,
  signInWithGitHub,
  signOutFromSupabase,
  type AuthenticatedSessionInfo,
} from "./auth-utils";

export interface AuthButtonProps {
  initialSession?: AuthenticatedSessionInfo;
  nextPath?: string;
  compact?: boolean;
}

export function AuthButton({
  initialSession,
  nextPath = "/contribute",
  compact = false,
}: AuthButtonProps) {
  const defaultSession: AuthenticatedSessionInfo = initialSession ?? {
    mode: resolveDataSourceKind(),
    isAuthenticated: false,
    userId: null,
    email: null,
    githubHandle: null,
    avatarUrl: null,
    profile: null,
  };

  const [session, setSession] =
    useState<AuthenticatedSessionInfo>(defaultSession);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (initialSession || !hasSupabaseEnv()) {
      return;
    }
    const client = createSupabaseBrowserClient();
    if (!client) {
      return;
    }

    let cancelled = false;
    void resolveAuthenticatedSession(client).then((resolved) => {
      if (!cancelled) {
        setSession(resolved);
      }
    });

    const { data: listener } = client.auth.onAuthStateChange(() => {
      void resolveAuthenticatedSession(client).then((resolved) => {
        if (!cancelled) {
          setSession(resolved);
        }
      });
    });

    return () => {
      cancelled = true;
      listener.subscription.unsubscribe();
    };
  }, [initialSession]);

  async function handleGitHubSignIn() {
    setBusy(true);
    setStatusMessage(null);
    try {
      const client = createSupabaseBrowserClient();
      const result = await signInWithGitHub(client, { nextPath });
      if (!result.ok) {
        setStatusMessage(result.error);
      } else if (result.url && typeof window !== "undefined") {
        window.location.assign(result.url);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    setBusy(true);
    setStatusMessage(null);
    try {
      const client = createSupabaseBrowserClient();
      const result = await signOutFromSupabase(client);
      if (result.ok) {
        setSession((prev) => ({
          ...prev,
          isAuthenticated: false,
          userId: null,
          email: null,
          githubHandle: null,
          avatarUrl: null,
          profile: null,
        }));
      } else {
        setStatusMessage(result.error);
      }
    } finally {
      setBusy(false);
    }
  }

  if (session.isAuthenticated) {
    const handle = session.profile?.handle ?? session.githubHandle ?? "contributeur";
    const trustLevel = session.profile?.trust_level ?? 0;
    const reputation = session.profile?.reputation ?? 0;

    return (
      <div
        className="flex flex-wrap items-center gap-2"
        data-testid="auth-button-authenticated"
      >
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-200">
          <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
          <span className="font-mono" data-testid="auth-user-handle">
            @{handle}
          </span>
          {!compact ? (
            <Badge variant="emerald" className="ml-1">
              N{trustLevel} · {reputation} pts
            </Badge>
          ) : null}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => void handleSignOut()}
          data-testid="auth-signout-button"
        >
          Déconnexion
        </Button>
      </div>
    );
  }

  return (
    <div
      className="relative flex items-center gap-2"
      data-testid="auth-button-guest"
      data-auth-mode={session.mode}
    >
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={busy}
        onClick={() => void handleGitHubSignIn()}
        data-testid="auth-github-button"
      >
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          className="h-4 w-4 fill-current text-slate-300"
        >
          <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.09 3.29 9.4 7.86 10.92.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.05 11.05 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.39-5.27 5.67.41.36.78 1.07.78 2.16 0 1.56-.01 2.82-.01 3.2 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
        </svg>
        <span>{compact ? "GitHub" : "Connexion GitHub"}</span>
      </Button>
      {statusMessage ? (
        <span
          role="status"
          className="max-w-xs truncate rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200"
          data-testid="auth-status-message"
          title={statusMessage}
        >
          {statusMessage}
        </span>
      ) : null}
    </div>
  );
}
