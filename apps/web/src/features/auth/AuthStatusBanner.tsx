"use client";

import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui";
import {
  getRequestedDataSourceKind,
  hasSupabaseEnv,
  resolveDataSourceKind,
  type DataSourceEnv,
} from "@/lib/data/kind";
import { AuthButton } from "./AuthButton";
import type { AuthenticatedSessionInfo } from "./auth-utils";

export interface AuthStatusBannerProps {
  env?: DataSourceEnv;
  session?: AuthenticatedSessionInfo;
  nextPath?: string;
}

/**
 * Panneau de diagnostic de la source de données (`SupabaseDataSource` vs `MockDataSource`)
 * et de l'authentification OAuth GitHub.
 */
export function AuthStatusBanner({
  env,
  session,
  nextPath = "/contribute",
}: AuthStatusBannerProps) {
  const requestedKind = getRequestedDataSourceKind(env);
  const envConfigured = hasSupabaseEnv(env);
  const effectiveKind = resolveDataSourceKind(env);
  const isFallback = requestedKind === "supabase" && !envConfigured;

  return (
    <Card data-testid="auth-status-banner">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={effectiveKind === "supabase" ? "emerald" : "sky"}>
              Source active : {effectiveKind === "supabase" ? "Supabase réel" : "Données simulées (Mock)"}
            </Badge>
            <Badge variant={envConfigured ? "emerald" : "default"}>
              {envConfigured ? "Variables .env.local détectées" : "Sans .env.local (repli automatique)"}
            </Badge>
            {isFallback ? (
              <Badge variant="amber" data-testid="auth-fallback-badge">
                Repli propre sur MockDataSource
              </Badge>
            ) : null}
          </div>
          <AuthButton initialSession={session} nextPath={nextPath} />
        </div>
        <CardTitle className="mt-2 text-base">
          Connexion GitHub &amp; lecture Supabase validée par Zod
        </CardTitle>
        <CardDescription>
          Le site lit les tables et vues publiques de{" "}
          <code className="font-mono text-xs text-slate-300">supabase/schema.sql</code>{" "}
          en validant chaque ligne par son schéma{" "}
          <code className="font-mono text-xs text-emerald-300">*RowSchema</code>.
          Aucune clé d&apos;API IA n&apos;est stockée ni transmise côté serveur.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 gap-3 text-xs text-slate-300 sm:grid-cols-3">
          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/70 p-3">
            <div className="font-mono text-[11px] text-emerald-300">
              1. Commutation sans friction
            </div>
            <p className="mt-1 text-slate-400">
              <code className="font-mono text-slate-200">
                NEXT_PUBLIC_DATA_SOURCE=supabase
              </code>{" "}
              active{" "}
              <code className="font-mono text-slate-200">SupabaseDataSource</code>.
              Sans variables Supabase, le site retombe sur les mocks.
            </p>
          </div>
          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/70 p-3">
            <div className="font-mono text-[11px] text-sky-300">
              2. OAuth GitHub PKCE
            </div>
            <p className="mt-1 text-slate-400">
              La route{" "}
              <code className="font-mono text-slate-200">/auth/callback</code>{" "}
              échange le code OAuth contre une session cookie SSR et crée le profil
              contributeur via le déclencheur SQL.
            </p>
          </div>
          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/70 p-3">
            <div className="font-mono text-[11px] text-amber-300">
              3. Sécurité RLS &amp; 0 clé serveur
            </div>
            <p className="mt-1 text-slate-400">
              Seules{" "}
              <code className="font-mono text-slate-200">
                NEXT_PUBLIC_SUPABASE_URL
              </code>{" "}
              et{" "}
              <code className="font-mono text-slate-200">
                NEXT_PUBLIC_SUPABASE_ANON_KEY
              </code>{" "}
              sont lues. Les tâches s&apos;écrivent par les 4 RPC du CLI.
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
