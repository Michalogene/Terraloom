import { getRequestedDataSourceKind, resolveDataSourceKind, type DataSourceEnv } from "@/lib/data/kind";

export interface SimulatedDataBannerProps {
  env?: DataSourceEnv;
}

/**
 * Bandeau affiché sur tout le site tant que les données communautaires (tâches, classement, fiches,
 * galerie) sont simulées. Rien n'est affiché quand Supabase est branché.
 */
export function SimulatedDataBanner({ env }: SimulatedDataBannerProps = {}) {
  if (resolveDataSourceKind(env) !== "mock") return null;
  const fallback = getRequestedDataSourceKind(env) === "supabase";

  return (
    <div
      role="status"
      data-testid="simulated-data-banner"
      className="border-b border-amber-500/40 bg-amber-500/15 px-4 py-2 text-center text-xs text-amber-100"
    >
      <strong className="font-semibold">Données simulées.</strong>{" "}
      {fallback
        ? "Supabase est demandé mais ses variables publiques manquent : tâches, classement, fiches et galerie sont fictifs, rien n'est enregistré."
        : "Tâches, classement, fiches et galerie sont fictifs et rien n'est enregistré. Le solveur et les exports, eux, sont réels."}
    </div>
  );
}
