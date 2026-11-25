import type { Metadata } from "next";
import { notFound } from "next/navigation";
import {
  SharedMapDetailView,
  blueprintOfMap,
  computeBlueprintByteSize,
} from "@/features/maps";
import { getRequestDataSource } from "@/lib/data/server";
import { buildPageMetadata } from "@/lib/site-metadata";

/** Données vivantes : rendue à chaque visite avec la session du visiteur, jamais figée (ni lue) à la compilation. */
export const dynamic = "force-dynamic";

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
  const mapRow = await (await getRequestDataSource()).getMapById(id);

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
    // Une map privée n'est visible que de son auteur (RLS) et n'est jamais indexée.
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

  // Avec la session du visiteur : l'auteur d'une map privée y accède, les autres voient une 404.
  const ds = await getRequestDataSource();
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

  const owner = await ds.getProfileById(mapRow.owner_id);
  const blueprint = blueprintOfMap(mapRow, seedOverride);

  // Aucun calcul ici : le monde est résolu dans le Web Worker du visiteur.
  return (
    <div className="tl-topo-grid">
      <SharedMapDetailView
        mapRow={mapRow}
        owner={owner}
        initialBlueprint={blueprint}
        blueprintBytes={computeBlueprintByteSize(blueprint)}
      />
    </div>
  );
}
