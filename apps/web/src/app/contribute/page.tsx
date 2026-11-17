import type { Metadata } from "next";
import {
  ContributeOverview,
  loadContributeWorkspaceData,
} from "@/features/contribute";
import { getDataSource } from "@/lib/data";

export const metadata: Metadata = {
  title: "Contribuer au Catalogue 3D & Protocole CLI",
  description:
    "Découvrez le fonctionnement sans serveur d'IA de Terraloom, installez le contributor-cli avec vos clés locales ou Blender seul, et explorez les micro-tâches.",
};

export default async function ContributePage() {
  const dataSource = getDataSource();
  const data = await loadContributeWorkspaceData(dataSource);

  return (
    <div className="tl-topo-grid">
      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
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
