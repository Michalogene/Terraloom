import type { MetadataRoute } from "next";
import { absoluteSiteUrl, resolveSiteUrl } from "@/lib/site-metadata";

/** Règles d'exploration : tout le site public, sauf la route technique OAuth. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/auth/"] }],
    sitemap: absoluteSiteUrl("/sitemap.xml"),
    host: resolveSiteUrl().origin,
  };
}
