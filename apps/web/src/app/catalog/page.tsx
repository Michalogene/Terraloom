import type { Metadata } from "next";
import { CatalogKindSchema, CatalogStatusSchema } from "@terraloom/contracts";
import { CatalogBrowser } from "@/features/catalog";
import { getDataSource, type CatalogItemFilter } from "@/lib/data";
import { buildPageMetadata } from "@/lib/site-metadata";

/** Données vivantes : rendue à chaque visite, jamais figée (ni lue) à la compilation. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = buildPageMetadata({
  title: "Catalogue 3D & Couverture",
  description:
    "Explorez les assets 3D modulaires, matériaux PBR, règles de biomes, kits architecturaux et la matrice de couverture du catalogue Terraloom.",
  path: "/catalog",
});

export interface CatalogPageProps {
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

export default async function CatalogPage(props?: CatalogPageProps) {
  const dataSource = getDataSource();
  const [items, coverage, snapshot, profiles, resolvedParams] =
    await Promise.all([
      dataSource.listCatalogItems(),
      dataSource.getCatalogCoverage(),
      dataSource.getCatalogSnapshot(),
      dataSource.listProfiles(),
      props?.searchParams ? props.searchParams : Promise.resolve(undefined),
    ]);

  const rawKind = firstQueryValue(resolvedParams?.kind);
  const parsedKind = rawKind ? CatalogKindSchema.safeParse(rawKind) : null;

  const rawStatus = firstQueryValue(resolvedParams?.status);
  const parsedStatus = rawStatus
    ? CatalogStatusSchema.safeParse(rawStatus)
    : null;

  const initialFilter: CatalogItemFilter = {
    kind: parsedKind?.success ? parsedKind.data : undefined,
    category: firstQueryValue(resolvedParams?.category),
    biome: firstQueryValue(resolvedParams?.biome),
    tag: firstQueryValue(resolvedParams?.tag),
    status: parsedStatus?.success ? parsedStatus.data : undefined,
    search: firstQueryValue(resolvedParams?.search),
  };

  return (
    <div className="tl-topo-grid">
      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <CatalogBrowser
          items={items}
          coverage={coverage}
          snapshot={snapshot}
          profiles={profiles}
          initialFilter={initialFilter}
        />
      </div>
    </div>
  );
}
