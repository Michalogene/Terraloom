import type { Metadata } from "next";
import {
  LeaderboardView,
  loadContributeWorkspaceData,
} from "@/features/contribute";
import { getDataSource } from "@/lib/data";
import { buildPageMetadata } from "@/lib/site-metadata";

/** Données vivantes : rendue à chaque visite, jamais figée (ni lue) à la compilation. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = buildPageMetadata({
  title: "Classement & Profils des Contributeurs",
  description:
    "Consultez le classement communautaire Terraloom, les niveaux de confiance N0 à N3 et l'historique détaillé des soumissions et revues de chaque contributeur.",
  path: "/leaderboard",
});

export interface LeaderboardPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

function firstQueryValue(
  value: string | string[] | undefined,
): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0].trim() || undefined;
  }
  return undefined;
}

export default async function LeaderboardPage(props?: LeaderboardPageProps) {
  const dataSource = getDataSource();
  const [data, resolvedParams] = await Promise.all([
    loadContributeWorkspaceData(dataSource),
    props?.searchParams ? props.searchParams : Promise.resolve(undefined),
  ]);

  const initialSelectedHandle = firstQueryValue(resolvedParams?.handle);
  const initialSelectedContributorId = firstQueryValue(
    resolvedParams?.contributor,
  );

  return (
    <div className="tl-topo-grid">
      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <LeaderboardView
          leaderboard={data.leaderboard}
          profiles={data.profiles}
          tasks={data.tasks}
          submissions={data.submissions}
          reviews={data.reviews}
          catalogItems={data.catalogItems}
          initialSelectedHandle={initialSelectedHandle}
          initialSelectedContributorId={initialSelectedContributorId}
        />
      </div>
    </div>
  );
}
