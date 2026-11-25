import { readPublicEnv } from "@/lib/public-env";
import { createMockDataSource, MockDataSource } from "./mock-source";
import {
  createSupabaseDataSource,
  SupabaseDataSource,
} from "./supabase-source";
import type { DataSource, DataSourceKind } from "./types";

export * from "./types";
export {
  createMockDataSource,
  createSupabaseDataSource,
  MockDataSource,
  SupabaseDataSource,
};

export type DataSourceEnv = Record<string, string | undefined>;
export type DataSourceFactory = (env: DataSourceEnv) => DataSource;

const defaultSupabaseFactory: DataSourceFactory = (env) =>
  createSupabaseDataSource(env);

let supabaseFactory: DataSourceFactory | null = defaultSupabaseFactory;
let cachedSource: DataSource | null = null;
let cachedSignature: string | null = null;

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
  if (
    getRequestedDataSourceKind(env) === "supabase" &&
    hasSupabaseEnv(env) &&
    supabaseFactory !== null
  ) {
    return "supabase";
  }
  return "mock";
}

/**
 * Permet aux tests d'enregistrer une fabrique personnalisée de `DataSource` Supabase
 * ou de restaurer la fabrique `SupabaseDataSource` par défaut (`null`).
 */
export function registerSupabaseDataSourceFactory(
  factory: DataSourceFactory | null,
): void {
  supabaseFactory = factory ?? defaultSupabaseFactory;
  resetDataSourceCache();
}

/** Réinitialise le singleton mis en cache (utile lors des tests de commutation). */
export function resetDataSourceCache(): void {
  cachedSource = null;
  cachedSignature = null;
}

/** Instancie une `DataSource` selon l'environnement fourni. */
export function createDataSource(env: DataSourceEnv = readPublicEnv()): DataSource {
  if (
    getRequestedDataSourceKind(env) === "supabase" &&
    hasSupabaseEnv(env) &&
    supabaseFactory !== null
  ) {
    return supabaseFactory(env);
  }
  return createMockDataSource();
}

function computeEnvSignature(env: DataSourceEnv): string {
  const requested = getRequestedDataSourceKind(env);
  const hasSb = hasSupabaseEnv(env) ? "1" : "0";
  const hasFactory = supabaseFactory !== null ? "1" : "0";
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  return `${requested}|${hasSb}|${hasFactory}|${url}`;
}

/**
 * Point d'accès unique aux données du site Terraloom.
 *
 * Sélectionne l'implémentation selon `NEXT_PUBLIC_DATA_SOURCE` (`"mock"` ou `"supabase"`),
 * avec repli automatique sur la source simulée si l'environnement Supabase est absent.
 */
export function getDataSource(env: DataSourceEnv = readPublicEnv()): DataSource {
  const sig = computeEnvSignature(env);
  if (!cachedSource || cachedSignature !== sig) {
    cachedSource = createDataSource(env);
    cachedSignature = sig;
  }
  return cachedSource;
}
