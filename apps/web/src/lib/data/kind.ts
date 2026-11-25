import { readPublicEnv } from "@/lib/public-env";
import type { DataSourceKind } from "./types";

export type DataSourceEnv = Record<string, string | undefined>;

/** Vérifie si les variables publiques de connexion à Supabase sont renseignées. */
export function hasSupabaseEnv(env: DataSourceEnv = readPublicEnv()): boolean {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  return Boolean(url && anonKey);
}

/** Lit la source de données demandée dans `NEXT_PUBLIC_DATA_SOURCE` ("mock" par défaut). */
export function getRequestedDataSourceKind(env: DataSourceEnv = readPublicEnv()): DataSourceKind {
  const raw = env.NEXT_PUBLIC_DATA_SOURCE?.trim().toLowerCase();
  return raw === "supabase" ? "supabase" : "mock";
}

/**
 * Résout le genre effectif de `DataSource` selon `NEXT_PUBLIC_DATA_SOURCE` et la
 * présence des variables Supabase (retombe proprement sur `"mock"` en leur absence).
 */
export function resolveDataSourceKind(env: DataSourceEnv = readPublicEnv()): DataSourceKind {
  return getRequestedDataSourceKind(env) === "supabase" && hasSupabaseEnv(env) ? "supabase" : "mock";
}
