import { loadCatalog } from "@/lib/catalog/loader";
import { getDataSource, type DataSource } from "@/lib/data";
import { getDemoBlueprint } from "@/lib/demo-blueprint";
import { enrichMapRows, extractMapGalleryFacets, type MapsCatalogSummary } from "./maps-utils";

/** Charge l'ensemble des données nécessaires à la galerie de maps via `DataSource`. */
export async function loadMapsWorkspaceData(ds: DataSource = getDataSource()) {
  const [maps, profiles, { catalog: snapshot }] = await Promise.all([
    ds.listMaps(),
    ds.listProfiles(),
    loadCatalog(),
  ]);
  const catalog: MapsCatalogSummary = {
    version: snapshot.version,
    biomes: snapshot.biomes.map(({ id, title }) => ({ id, title })),
  };

  const entries = enrichMapRows(maps, profiles);
  const facets = extractMapGalleryFacets(entries);

  return {
    maps,
    profiles,
    catalog,
    demoBlueprint: getDemoBlueprint(),
    entries,
    facets,
  };
}
