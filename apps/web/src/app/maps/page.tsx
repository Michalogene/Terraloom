import type { Metadata } from "next";
import { TerrainArchetypeSchema, type TerrainArchetype } from "@terraloom/contracts";
import {
  MapsGalleryView,
  loadMapsWorkspaceData,
  type MapGalleryFilter,
} from "@/features/maps";
import { getDataSource } from "@/lib/data";
import { buildPageMetadata } from "@/lib/site-metadata";

export const metadata: Metadata = buildPageMetadata({
  title: "Galerie de maps",
  description:
    "Explorez, aimez et partagez des maps 3D déterministes. Seul le MapBlueprint (quelques Ko) est stocké ; le monde est recalculé à l'identique dans votre navigateur.",
  path: "/maps",
});

export interface MapsPageSearchParams {
  q?: string;
  archetype?: string;
  biome?: string;
  visibility?: string;
  sort?: string;
}

export interface MapsPageProps {
  searchParams?: Promise<MapsPageSearchParams> | MapsPageSearchParams;
}

export default async function MapsPage({ searchParams }: MapsPageProps = {}) {
  const resolvedParams = searchParams
    ? await Promise.resolve(searchParams)
    : {};
  const data = await loadMapsWorkspaceData(getDataSource());

  const parsedArchetype = resolvedParams.archetype
    ? TerrainArchetypeSchema.safeParse(resolvedParams.archetype)
    : null;
  const archetypeFilter: TerrainArchetype | "all" =
    parsedArchetype && parsedArchetype.success ? parsedArchetype.data : "all";

  const visibilityFilter: "all" | "public" | "private" =
    resolvedParams.visibility === "public" ||
    resolvedParams.visibility === "private"
      ? resolvedParams.visibility
      : "all";

  const sortFilter: "popular" | "recent" | "size" =
    resolvedParams.sort === "recent" || resolvedParams.sort === "size"
      ? resolvedParams.sort
      : "popular";

  const initialFilter: MapGalleryFilter = {
    search: resolvedParams.q,
    archetype: archetypeFilter,
    biomeId: resolvedParams.biome ?? "all",
    visibility: visibilityFilter,
    sortBy: sortFilter,
  };

  return (
    <div className="tl-topo-grid">
      <MapsGalleryView
        initialMaps={data.maps}
        profiles={data.profiles}
        catalog={data.catalog}
        initialBlueprint={data.demoBlueprint}
        initialFilter={initialFilter}
      />
    </div>
  );
}
