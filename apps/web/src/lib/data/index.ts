import type { SupabaseClient } from "@supabase/supabase-js";
import { readPublicEnv } from "@/lib/public-env";
import {
  getRequestedDataSourceKind,
  hasSupabaseEnv,
  resolveDataSourceKind,
  type DataSourceEnv,
} from "./kind";
import { createMockDataSource, MockDataSource } from "./mock-source";
import { createSupabaseSource, SupabaseDataSource } from "./supabase-source";
import type { DataSource } from "./types";

// Côté serveur et tests. Un composant client passe par `./browser` (et `./kind`), qui n'embarquent
// pas les deux implémentations.
export * from "./types";
export {
  createMockDataSource,
  getRequestedDataSourceKind,
  hasSupabaseEnv,
  MockDataSource,
  resolveDataSourceKind,
  SupabaseDataSource,
  type DataSourceEnv,
};

export type DataSourceFactory = (env: DataSourceEnv) => DataSource;

/**
 * Instancie la source Supabase à partir d'un client explicite ou des variables publiques.
 * Retombe proprement sur `MockDataSource` si les variables d'environnement manquent.
 */
export function createSupabaseDataSource(envOrClient?: DataSourceEnv | SupabaseClient): DataSource {
  return createSupabaseSource(envOrClient) ?? createMockDataSource();
}

const defaultSupabaseFactory: DataSourceFactory = (env) =>
  createSupabaseDataSource(env);

let supabaseFactory: DataSourceFactory = defaultSupabaseFactory;
let cachedSource: DataSource | null = null;
let cachedSignature: string | null = null;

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
  return resolveDataSourceKind(env) === "supabase" ? supabaseFactory(env) : createMockDataSource();
}

function computeEnvSignature(env: DataSourceEnv): string {
  const requested = getRequestedDataSourceKind(env);
  const hasSb = hasSupabaseEnv(env) ? "1" : "0";
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  return `${requested}|${hasSb}|${url}`;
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
