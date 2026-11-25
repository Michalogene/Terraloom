import type { MetadataRoute } from "next";
import { getDataSource } from "@/lib/data";
import { buildSitemap } from "@/lib/site-metadata";

/** Données vivantes : plan construit à chaque demande, jamais figé (ni lu) à la compilation. */
export const dynamic = "force-dynamic";

/** Plan du site : routes statiques, maps publiques, entrées publiées du catalogue. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return buildSitemap(getDataSource());
}
