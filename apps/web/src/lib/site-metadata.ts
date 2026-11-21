import type { Metadata, MetadataRoute, Viewport } from "next";
import type { DataSource } from "@/lib/data/types";

/**
 * Métadonnées de partage du site Terraloom (Open Graph, Twitter, URL canonique).
 *
 * Aucune variable d'environnement supplémentaire n'est requise dans `.env.local` :
 * l'URL publique est déduite des variables système fournies par l'hébergeur
 * (`VERCEL_PROJECT_PRODUCTION_URL`, puis `VERCEL_URL`), avec repli sur
 * `http://localhost:3000` en développement.
 */

export const SITE_NAME = "Terraloom";
export const SITE_TAGLINE = "Mondes 3D jouables et catalogue communautaire";
export const SITE_DESCRIPTION =
  "Assemblez des mondes 3D déterministes dans votre navigateur à partir d'un catalogue ouvert enrichi par la communauté, puis exportez vers Godot, Unity et Unreal.";
export const SITE_LOCALE = "fr_FR";
export const SITE_THEME_COLOR = "#0b0f14";
export const SITE_DEFAULT_URL = "http://localhost:3000";

/** Taille recommandée des images Open Graph (1,91:1). */
export const OG_IMAGE_SIZE = { width: 1200, height: 630 } as const;
/** Route de l'image Open Graph générée par `app/opengraph-image.tsx`. */
export const OG_IMAGE_PATH = "/opengraph-image";
export const OG_IMAGE_ALT =
  "Terraloom — mondes 3D déterministes générés dans le navigateur depuis un catalogue communautaire";

/** Longueur maximale d'une description de partage (au-delà, les réseaux tronquent). */
export const MAX_SHARE_DESCRIPTION_LENGTH = 200;

/** Séparateur du gabarit de titre (`%s | Terraloom`). */
export const TITLE_SEPARATOR = " | ";

/** Identifiant de la zone de contenu principal, cible du lien d'évitement (`app/layout.tsx`). */
export const MAIN_CONTENT_ID = "contenu-principal";

type SiteEnv = Readonly<Record<string, string | undefined>>;

function parseHostUrl(raw: string | undefined): URL | null {
  const value = raw?.trim();
  if (!value) return null;
  const withProtocol = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withProtocol);
    return new URL(url.origin);
  } catch {
    return null;
  }
}

/**
 * Résout l'URL publique du site, utilisée comme `metadataBase` pour rendre
 * absolues les URL Open Graph, canoniques et du plan du site.
 */
export function resolveSiteUrl(env: SiteEnv = process.env): URL {
  return (
    parseHostUrl(env.VERCEL_PROJECT_PRODUCTION_URL) ??
    parseHostUrl(env.VERCEL_URL) ??
    new URL(SITE_DEFAULT_URL)
  );
}

/** Normalise un chemin interne : commence par `/`, sans `/` final (sauf la racine). */
export function normalizeSitePath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed || trimmed === "/") return "/";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.replace(/\/+$/, "") || "/";
}

/** Construit l'URL absolue d'un chemin du site. */
export function absoluteSiteUrl(path: string, env: SiteEnv = process.env): string {
  return new URL(normalizeSitePath(path), resolveSiteUrl(env)).toString();
}

/** Titre complet tel qu'affiché par le navigateur et les aperçus de partage. */
export function formatDocumentTitle(title: string): string {
  const clean = title.trim();
  if (!clean || clean === SITE_NAME) return SITE_NAME;
  return `${clean}${TITLE_SEPARATOR}${SITE_NAME}`;
}

/**
 * Raccourcit une description sur une frontière de mot, en ajoutant « … »,
 * pour qu'elle tienne dans les aperçus de partage.
 */
export function truncateShareDescription(
  text: string,
  maxLength: number = MAX_SHARE_DESCRIPTION_LENGTH,
): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  const slice = normalized.slice(0, Math.max(1, maxLength - 1));
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > maxLength * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[\s,;:.!?—-]+$/, "")}…`;
}

export interface PageMetadataInput {
  /** Titre court de la page (sans le nom du site : le gabarit l'ajoute). */
  title: string;
  description: string;
  /** Chemin canonique de la page, ex. `/maps/123`. */
  path: string;
  /** `article` pour une ressource partagée (map, entrée du catalogue). */
  type?: "website" | "article";
  /** Texte alternatif de l'image de partage. */
  imageAlt?: string;
  /** Exclut la page des moteurs de recherche (map privée, page introuvable). */
  noIndex?: boolean;
}

/** Métadonnées complètes d'une page : titre, description, canonique, Open Graph et Twitter. */
export function buildPageMetadata({
  title,
  description,
  path,
  type = "website",
  imageAlt = OG_IMAGE_ALT,
  noIndex = false,
}: PageMetadataInput): Metadata {
  const canonical = normalizeSitePath(path);
  const shareTitle = formatDocumentTitle(title);
  const shareDescription = truncateShareDescription(description);

  return {
    title,
    description: shareDescription,
    alternates: { canonical },
    openGraph: {
      type,
      siteName: SITE_NAME,
      locale: SITE_LOCALE,
      url: canonical,
      title: shareTitle,
      description: shareDescription,
      images: [
        {
          url: OG_IMAGE_PATH,
          width: OG_IMAGE_SIZE.width,
          height: OG_IMAGE_SIZE.height,
          alt: imageAlt,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: shareTitle,
      description: shareDescription,
      images: [{ url: OG_IMAGE_PATH, alt: imageAlt }],
    },
    ...(noIndex ? { robots: { index: false, follow: true } } : {}),
  };
}

/** Métadonnées racines du site, appliquées par `app/layout.tsx` et héritées par toutes les pages. */
export function buildRootMetadata(env: SiteEnv = process.env): Metadata {
  const page = buildPageMetadata({
    title: SITE_NAME,
    description: SITE_DESCRIPTION,
    path: "/",
  });

  return {
    ...page,
    metadataBase: resolveSiteUrl(env),
    title: {
      default: `${SITE_NAME} — ${SITE_TAGLINE}`,
      template: `%s${TITLE_SEPARATOR}${SITE_NAME}`,
    },
    applicationName: SITE_NAME,
    keywords: [
      "monde 3D",
      "génération procédurale",
      "solveur déterministe",
      "catalogue d'assets",
      "Godot",
      "Unity",
      "Unreal",
      "Three.js",
      "open source",
    ],
    creator: `Communauté ${SITE_NAME}`,
    formatDetection: { telephone: false, email: false, address: false },
    openGraph: {
      ...page.openGraph,
      title: `${SITE_NAME} — ${SITE_TAGLINE}`,
    },
    twitter: {
      ...page.twitter,
      title: `${SITE_NAME} — ${SITE_TAGLINE}`,
    },
  };
}

/** Fenêtre d'affichage : adaptée au mobile, zoom utilisateur autorisé (accessibilité). */
export const SITE_VIEWPORT: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "dark",
  themeColor: SITE_THEME_COLOR,
};

/** Routes statiques indexables du site, pour `app/sitemap.ts`. */
export const STATIC_SITE_ROUTES: ReadonlyArray<{
  path: string;
  changeFrequency: "daily" | "weekly" | "monthly";
  priority: number;
}> = [
  { path: "/", changeFrequency: "weekly", priority: 1 },
  { path: "/studio", changeFrequency: "weekly", priority: 0.9 },
  { path: "/catalog", changeFrequency: "daily", priority: 0.8 },
  { path: "/maps", changeFrequency: "daily", priority: 0.8 },
  { path: "/contribute", changeFrequency: "monthly", priority: 0.7 },
  { path: "/contribute/tasks", changeFrequency: "daily", priority: 0.6 },
  { path: "/leaderboard", changeFrequency: "daily", priority: 0.5 },
];

/**
 * Construit le plan du site : routes statiques, maps publiques et entrées
 * publiées du catalogue. Une source de données indisponible ne casse jamais
 * le plan : seules les routes statiques sont alors listées.
 */
export async function buildSitemap(
  dataSource: DataSource,
  env: SiteEnv = process.env,
): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = STATIC_SITE_ROUTES.map((route) => ({
    url: absoluteSiteUrl(route.path, env),
    changeFrequency: route.changeFrequency,
    priority: route.priority,
  }));

  const [maps, catalogItems] = await Promise.all([
    dataSource.listMaps({ onlyPublic: true }).catch(() => []),
    dataSource.listCatalogItems({ status: "published" }).catch(() => []),
  ]);

  for (const map of maps) {
    if (!map.is_public) continue;
    entries.push({
      url: absoluteSiteUrl(`/maps/${encodeURIComponent(map.id)}`, env),
      lastModified: map.updated_at,
      changeFrequency: "monthly",
      priority: 0.6,
    });
  }

  for (const item of catalogItems) {
    if (item.status !== "published") continue;
    entries.push({
      url: absoluteSiteUrl(`/catalog/${item.kind}/${encodeURIComponent(item.slug)}`, env),
      lastModified: item.published_at ?? item.created_at,
      changeFrequency: "monthly",
      priority: 0.5,
    });
  }

  return entries;
}
