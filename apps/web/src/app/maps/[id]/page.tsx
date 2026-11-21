import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  SharedMapDetailView,
  reconstructWorldFromMap,
} from "@/features/maps";
import { getDataSource } from "@/lib/data";
import { buildPageMetadata } from "@/lib/site-metadata";

export interface SharedMapPageParams {
  id: string;
}

export interface SharedMapPageSearchParams {
  seed?: string;
}

export interface SharedMapPageProps {
  params: Promise<SharedMapPageParams> | SharedMapPageParams;
  searchParams?:
    | Promise<SharedMapPageSearchParams>
    | SharedMapPageSearchParams;
}

export async function generateMetadata({
  params,
}: SharedMapPageProps): Promise<Metadata> {
  const resolvedParams = await Promise.resolve(params);
  const id = decodeURIComponent(resolvedParams.id);
  const mapRow = await getDataSource().getMapById(id);

  if (!mapRow) {
    return {
      title: "Map introuvable",
      robots: { index: false, follow: true },
    };
  }

  return buildPageMetadata({
    title: `${mapRow.title} (seed ${mapRow.seed})`,
    description:
      mapRow.description ||
      `Monde 3D déterministe recalculé à l'identique depuis son MapBlueprint (seed ${mapRow.seed}).`,
    path: `/maps/${encodeURIComponent(mapRow.id)}`,
    type: "article",
    imageAlt: `Map Terraloom « ${mapRow.title} », recalculée à l'identique depuis son blueprint`,
    // Une map privée reste accessible par son lien mais n'est pas indexée.
    noIndex: !mapRow.is_public,
  });
}

export default async function SharedMapPage({
  params,
  searchParams,
}: SharedMapPageProps) {
  const resolvedParams = await Promise.resolve(params);
  const resolvedSearch = searchParams
    ? await Promise.resolve(searchParams)
    : {};

  const ds = getDataSource();
  const id = decodeURIComponent(resolvedParams.id);
  const mapRow = await ds.getMapById(id);

  if (!mapRow) {
    notFound();
  }

  const seedOverrideRaw = resolvedSearch.seed
    ? Number(resolvedSearch.seed)
    : undefined;
  const seedOverride =
    typeof seedOverrideRaw === "number" &&
    Number.isFinite(seedOverrideRaw) &&
    seedOverrideRaw >= 0
      ? Math.trunc(seedOverrideRaw)
      : undefined;

  const [owner, reconstructed] = await Promise.all([
    ds.getProfileById(mapRow.owner_id),
    reconstructWorldFromMap(mapRow, { seedOverride }),
  ]);

  return (
    <div className="tl-topo-grid">
      <SharedMapDetailView
        mapRow={reconstructed.row}
        owner={owner}
        initialBlueprint={reconstructed.blueprint}
        initialWorld={reconstructed.world}
        catalog={reconstructed.catalog}
        reproducibilityKey={reconstructed.reproducibilityKey}
        blueprintBytes={reconstructed.blueprintBytes}
      />
    </div>
  );
}
