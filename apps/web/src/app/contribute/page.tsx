import type { Metadata } from "next";
import { DataUnavailableNotice } from "@/components/site/DataUnavailableNotice";
import {
  ContributeOverview,
  EMPTY_CONTRIBUTE_DATA,
  loadContributeWorkspaceData,
} from "@/features/contribute";
import { getDataSource } from "@/lib/data";
import { loadOrFallback } from "@/lib/data/resilient";
import { buildPageMetadata } from "@/lib/site-metadata";

/** Données vivantes : rendue à chaque visite, jamais figée (ni lue) à la compilation. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = buildPageMetadata({
  title: "Contribuer au Catalogue 3D & Protocole CLI",
  description:
    "Découvrez le fonctionnement sans serveur d'IA de Terraloom, installez le contributor-cli avec vos clés locales ou Blender seul, et explorez les micro-tâches.",
  path: "/contribute",
});

export default async function ContributePage() {
  const dataSource = getDataSource();
  const { data, unavailable } = await loadOrFallback(
    "contribuer",
    () => loadContributeWorkspaceData(dataSource),
    EMPTY_CONTRIBUTE_DATA,
  );

  return (
    <div className="tl-topo-grid">
      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        {unavailable ? (
          <div className="mb-8">
            <DataUnavailableNotice>
              La base de contributions ne répond pas pour le moment : la file et le classement sont vides. Le guide du CLI reste valable.
            </DataUnavailableNotice>
          </div>
        ) : null}
        <ContributeOverview
          queueStats={data.queueStats}
          taskTypes={data.taskTypes}
          tasks={data.tasks}
          submissions={data.submissions}
          reviews={data.reviews}
          leaderboard={data.leaderboard}
          profiles={data.profiles}
        />
      </div>
    </div>
  );
}
