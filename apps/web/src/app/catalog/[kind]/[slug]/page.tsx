import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CatalogKindSchema } from "@terraloom/contracts";
import {
  CATALOG_KIND_LABELS,
  CatalogItemDetail,
  resolveCatalogEntry,
} from "@/features/catalog";
import { getDataSource } from "@/lib/data";
import { buildPageMetadata } from "@/lib/site-metadata";

/** Données vivantes : rendue à chaque visite, jamais figée (ni lue) à la compilation. */
export const dynamic = "force-dynamic";

export interface CatalogItemPageParams {
  kind: string;
  slug: string;
}

export interface CatalogItemPageProps {
  params: Promise<CatalogItemPageParams> | CatalogItemPageParams;
}

export async function generateMetadata({
  params,
}: CatalogItemPageProps): Promise<Metadata> {
  const resolvedParams = await Promise.resolve(params);
  const parsedKind = CatalogKindSchema.safeParse(resolvedParams.kind);
  if (!parsedKind.success) {
    return { title: "Entrée introuvable · Catalogue", robots: { index: false, follow: true } };
  }

  const slug = decodeURIComponent(resolvedParams.slug);
  const resolved = await resolveCatalogEntry(
    getDataSource(),
    parsedKind.data,
    slug,
  );
  if (!resolved) {
    return { title: "Entrée introuvable · Catalogue", robots: { index: false, follow: true } };
  }

  const kindLabel = CATALOG_KIND_LABELS[resolved.item.kind];
  return buildPageMetadata({
    title: `${resolved.item.title} (${kindLabel})`,
    description: `Fiche détaillée de ${resolved.item.title} (${resolved.item.slug}) dans le catalogue Terraloom : aperçu 3D, sockets, emplacements matériau et auteur.`,
    path: `/catalog/${resolved.item.kind}/${encodeURIComponent(resolved.item.slug)}`,
    type: "article",
    imageAlt: `${kindLabel} « ${resolved.item.title} » du catalogue Terraloom`,
    noIndex: resolved.item.status !== "published",
  });
}

export default async function CatalogItemPage({
  params,
}: CatalogItemPageProps) {
  const resolvedParams = await Promise.resolve(params);
  const parsedKind = CatalogKindSchema.safeParse(resolvedParams.kind);
  if (!parsedKind.success) {
    notFound();
  }

  const slug = decodeURIComponent(resolvedParams.slug);
  const resolved = await resolveCatalogEntry(
    getDataSource(),
    parsedKind.data,
    slug,
  );

  if (!resolved) {
    notFound();
  }

  return (
    <div className="tl-topo-grid">
      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <CatalogItemDetail
          item={resolved.item}
          authorProfile={resolved.authorProfile}
          snapshot={resolved.snapshot}
        />
      </div>
    </div>
  );
}
