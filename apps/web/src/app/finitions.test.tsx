import type { AnchorHTMLAttributes, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; children: ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import RouteError from "@/app/error";
import GlobalError from "@/app/global-error";
import RootLayout from "@/app/layout";
import Loading from "@/app/loading";
import { generateMetadata as generateSharedMapMetadata } from "@/app/maps/[id]/page";
import NotFound from "@/app/not-found";
import robots from "@/app/robots";
import { metadata as studioMetadata } from "@/app/studio/page";
import { EmptyState, ErrorState } from "@/components/ui";
import { CatalogBrowser } from "@/features/catalog";
import { LeaderboardView, TaskQueueBrowser, loadContributeWorkspaceData } from "@/features/contribute";
import { MapsGalleryView, loadMapsWorkspaceData } from "@/features/maps";
import {
  CANVAS_FALLBACK_MESSAGES,
  CanvasErrorBoundary,
  CanvasFallback,
  CanvasGuard,
  createContextLossSubscription,
} from "@/features/viewer/CanvasErrorBoundary";
import {
  WORLD_CANVAS_DEFAULT_CLASS,
  describeWorldForAccessibility,
} from "@/features/viewer/WorldCanvas";
import {
  attachContextLossListeners,
  describeCanvasError,
  detectWebGLSupport,
  getServerWebGLSupportSnapshot,
  getWebGLSupportSnapshot,
  resetWebGLSupportCache,
  type CanvasFactory,
} from "@/features/viewer/webgl-support";
import { SimulatedDataBanner } from "@/components/site/SimulatedDataBanner";
import { createMockDataSource, getDataSource } from "@/lib/data";
import type { DataSource } from "@/lib/data/types";
import {
  MAIN_CONTENT_ID,
  MAX_SHARE_DESCRIPTION_LENGTH,
  OG_IMAGE_PATH,
  SITE_NAME,
  SITE_VIEWPORT,
  STATIC_SITE_ROUTES,
  absoluteSiteUrl,
  buildPageMetadata,
  buildRootMetadata,
  buildSitemap,
  formatDocumentTitle,
  normalizeSitePath,
  resolveSiteUrl,
  truncateShareDescription,
} from "@/lib/site-metadata";

afterEach(() => {
  resetWebGLSupportCache();
});

describe("G14 — métadonnées de partage", () => {
  it("résout l'URL publique depuis les variables système de l'hébergeur, avec repli local", () => {
    expect(resolveSiteUrl({}).toString()).toBe("http://localhost:3000/");
    expect(resolveSiteUrl({ VERCEL_URL: "terraloom-git-abc.vercel.app" }).origin).toBe(
      "https://terraloom-git-abc.vercel.app",
    );
    expect(
      resolveSiteUrl({
        VERCEL_URL: "preview.vercel.app",
        VERCEL_PROJECT_PRODUCTION_URL: "terraloom.example.org",
      }).origin,
    ).toBe("https://terraloom.example.org");
    expect(resolveSiteUrl({ VERCEL_URL: "   " }).origin).toBe("http://localhost:3000");
    expect(absoluteSiteUrl("maps/42/", { VERCEL_URL: "t.example" })).toBe("https://t.example/maps/42");
  });

  it("normalise chemins, titres et descriptions de partage", () => {
    expect(normalizeSitePath("")).toBe("/");
    expect(normalizeSitePath("catalog/")).toBe("/catalog");
    expect(normalizeSitePath("/maps/abc//")).toBe("/maps/abc");
    expect(formatDocumentTitle("Studio")).toBe(`Studio | ${SITE_NAME}`);
    expect(formatDocumentTitle(SITE_NAME)).toBe(SITE_NAME);

    const long = "Monde ".repeat(80);
    const truncated = truncateShareDescription(long);
    expect(truncated.length).toBeLessThanOrEqual(MAX_SHARE_DESCRIPTION_LENGTH);
    expect(truncated.endsWith("…")).toBe(true);
    expect(truncateShareDescription("  court   texte ")).toBe("court texte");
  });

  it("construit Open Graph, Twitter et l'URL canonique d'une page", () => {
    const meta = buildPageMetadata({
      title: "Galerie de maps",
      description: "Maps partagées.",
      path: "/maps/",
    });
    expect(meta.title).toBe("Galerie de maps");
    expect(meta.alternates?.canonical).toBe("/maps");
    expect(meta.robots).toBeUndefined();

    const og = meta.openGraph as Record<string, unknown>;
    expect(og.title).toBe(`Galerie de maps | ${SITE_NAME}`);
    expect(og.url).toBe("/maps");
    expect(og.locale).toBe("fr_FR");
    const ogImages = og.images as Array<{ url: string; width: number; height: number }>;
    expect(ogImages[0]).toMatchObject({ url: OG_IMAGE_PATH, width: 1200, height: 630 });

    const twitter = meta.twitter as Record<string, unknown>;
    expect(twitter.card).toBe("summary_large_image");

    const hidden = buildPageMetadata({ title: "Brouillon", description: "x", path: "/maps/1", noIndex: true });
    expect(hidden.robots).toEqual({ index: false, follow: true });
  });

  it("applique metadataBase, gabarit de titre et fenêtre mobile à la racine", () => {
    const root = buildRootMetadata({ VERCEL_PROJECT_PRODUCTION_URL: "terraloom.example.org" });
    expect(String(root.metadataBase)).toBe("https://terraloom.example.org/");
    expect(root.title).toMatchObject({ template: `%s | ${SITE_NAME}` });
    expect(root.applicationName).toBe(SITE_NAME);
    expect((root.openGraph as Record<string, unknown>).siteName).toBe(SITE_NAME);

    expect(SITE_VIEWPORT.width).toBe("device-width");
    expect(SITE_VIEWPORT.initialScale).toBe(1);
    // Le zoom utilisateur n'est jamais bloqué (WCAG 1.4.4).
    expect(SITE_VIEWPORT.maximumScale).toBeUndefined();
    expect(SITE_VIEWPORT.userScalable).toBeUndefined();
  });

  it("dote les routes de métadonnées de partage, sans doublon du nom du site", async () => {
    expect(studioMetadata.alternates?.canonical).toBe("/studio");
    expect(String(studioMetadata.title)).not.toContain(SITE_NAME);

    const maps = await getDataSource().listMaps();
    const publicMap = maps.find((m) => m.is_public);
    const privateMap = maps.find((m) => !m.is_public);
    expect(publicMap).toBeDefined();

    const shared = await generateSharedMapMetadata({ params: { id: publicMap!.id } });
    expect(String(shared.title)).toContain(publicMap!.title);
    expect(String(shared.title)).not.toContain(SITE_NAME);
    expect((shared.openGraph as Record<string, unknown>).type).toBe("article");
    expect(shared.alternates?.canonical).toBe(`/maps/${encodeURIComponent(publicMap!.id)}`);
    expect(shared.robots).toBeUndefined();

    if (privateMap) {
      const privateMeta = await generateSharedMapMetadata({ params: { id: privateMap.id } });
      expect(privateMeta.robots).toEqual({ index: false, follow: true });
    }

    const missing = await generateSharedMapMetadata({ params: { id: "map-inexistante" } });
    expect(missing.title).toBe("Map introuvable");
    expect(missing.robots).toEqual({ index: false, follow: true });
  });

  it("liste routes statiques, maps publiques et entrées publiées dans le plan du site", async () => {
    const env = { VERCEL_URL: "terraloom.example.org" };
    const ds = getDataSource();
    const sitemap = await buildSitemap(ds, env);
    const urls = sitemap.map((entry) => entry.url);

    for (const route of STATIC_SITE_ROUTES) {
      expect(urls).toContain(absoluteSiteUrl(route.path, env));
    }
    const maps = await ds.listMaps();
    for (const map of maps) {
      const url = absoluteSiteUrl(`/maps/${encodeURIComponent(map.id)}`, env);
      expect(urls.includes(url)).toBe(map.is_public);
    }
    expect(urls.some((url) => url.includes("/catalog/"))).toBe(true);

    const failing = {
      listMaps: () => Promise.reject(new Error("hors ligne")),
      listCatalogItems: () => Promise.reject(new Error("hors ligne")),
    } as unknown as DataSource;
    const degraded = await buildSitemap(failing, env);
    expect(degraded).toHaveLength(STATIC_SITE_ROUTES.length);

    const robotsRules = robots();
    expect(String(robotsRules.sitemap)).toMatch(/\/sitemap\.xml$/);
  });
});

describe("G14 — accessibilité et mise en page", () => {
  it("rend un lien d'évitement vers la zone principale focalisable", () => {
    const html = renderToStaticMarkup(
      <RootLayout>
        <p>Contenu</p>
      </RootLayout>,
    );
    expect(html).toContain('<html lang="fr"');
    expect(html).toContain(`href="#${MAIN_CONTENT_ID}"`);
    expect(html).toContain("Aller au contenu principal");
    expect(html).toMatch(new RegExp(`<main[^>]*id="${MAIN_CONTENT_ID}"[^>]*tabindex="-1"`, "i"));
    // Données simulées : signalées sur toutes les pages, et seulement dans ce mode.
    expect(html).toContain('data-testid="simulated-data-banner"');
    expect(
      renderToStaticMarkup(
        <SimulatedDataBanner
          env={{
            NEXT_PUBLIC_DATA_SOURCE: "supabase",
            NEXT_PUBLIC_SUPABASE_URL: "https://exemple.supabase.co",
            NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_exemple",
          }}
        />,
      ),
    ).toBe("");
    expect(
      renderToStaticMarkup(
        <SimulatedDataBanner env={{ NEXT_PUBLIC_DATA_SOURCE: "supabase" }} />,
      ),
    ).toContain("variables publiques manquent");
    // Le lien d'évitement précède l'en-tête.
    expect(html.indexOf("Aller au contenu principal")).toBeLessThan(html.indexOf("<header"));
    // Bouton du menu mobile : état et cible annoncés.
    expect(html).toContain('aria-controls="mobile-primary-nav"');
    expect(html).toContain('aria-expanded="false"');
  });

  it("décrit un monde 3D en texte et dimensionne le viewer pour le mobile", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const a11y = describeWorldForAccessibility(world);
    expect(a11y.label).toContain(world.title);
    expect(a11y.label).toContain(String(world.seed));
    expect(a11y.summary).toContain("500 objets");
    expect(a11y.summary).toContain(`${world.bounds.sizeM} m`);
    expect(WORLD_CANVAS_DEFAULT_CLASS).toContain("h-[60vh]");
    expect(WORLD_CANVAS_DEFAULT_CLASS).toContain("sm:h-[600px]");
  });
});

describe("G14 — états vides et d'erreur", () => {
  it("annonce états vides (status) et erreurs (alert) avec une sortie", () => {
    const emptyHtml = renderToStaticMarkup(
      <EmptyState title="Rien ici" description="Élargissez les filtres." badge="Vide" action={<button>Réinitialiser</button>} />,
    );
    expect(emptyHtml).toContain('role="status"');
    expect(emptyHtml).toContain("Rien ici");
    expect(emptyHtml).toContain("Réinitialiser");

    const errorHtml = renderToStaticMarkup(
      <ErrorState title="Échec" details="digest-123" onRetry={() => {}} retryLabel="Relancer" />,
    );
    expect(errorHtml).toContain('role="alert"');
    expect(errorHtml).toContain("digest-123");
    expect(errorHtml).toContain("Relancer");
  });

  it("rend les pages d'erreur, 404 et de chargement", () => {
    const error = Object.assign(new Error("boom"), { digest: "abc123" });
    const routeErrorHtml = renderToStaticMarkup(<RouteError error={error} reset={() => {}} />);
    expect(routeErrorHtml).toContain('role="alert"');
    expect(routeErrorHtml).toContain("Référence : abc123");
    expect(routeErrorHtml).toContain("Réessayer");
    expect(routeErrorHtml).toContain('href="/"');

    const globalHtml = renderToStaticMarkup(<GlobalError error={error} reset={() => {}} />);
    expect(globalHtml).toContain('<html lang="fr"');
    expect(globalHtml).toContain("erreur critique");

    const notFoundHtml = renderToStaticMarkup(<NotFound />);
    expect(notFoundHtml).toContain("Page introuvable");
    expect(notFoundHtml).toContain('href="/maps"');

    const loadingHtml = renderToStaticMarkup(<Loading />);
    expect(loadingHtml).toContain('aria-busy="true"');
    expect(loadingHtml).toContain("Chargement de la page");
  });

  it("distingue collection vide et filtres sans résultat dans les vues communautaires", async () => {
    const ds = getDataSource();
    const mapsData = await loadMapsWorkspaceData(ds);
    const emptyGallery = renderToStaticMarkup(
      <MapsGalleryView
        initialMaps={[]}
        profiles={mapsData.profiles}
        catalog={mapsData.catalog}
        initialBlueprint={mapsData.demoBlueprint}
      />,
    );
    expect(emptyGallery).toContain('data-testid="maps-empty-state"');
    expect(emptyGallery).toContain("Aucune map n&#x27;a encore été enregistrée");
    expect(emptyGallery).toContain('href="/studio"');

    const filteredGallery = renderToStaticMarkup(
      <MapsGalleryView
        initialMaps={mapsData.maps}
        profiles={mapsData.profiles}
        catalog={mapsData.catalog}
        initialBlueprint={mapsData.demoBlueprint}
        initialFilter={{ search: "zzz-aucune-correspondance-zzz" }}
      />,
    );
    expect(filteredGallery).toContain("Aucune map ne correspond à ces critères de filtrage.");
    expect(filteredGallery).toContain("Afficher toutes les maps");

    const [coverage, snapshot, profiles] = await Promise.all([
      ds.getCatalogCoverage(),
      ds.getCatalogSnapshot(),
      ds.listProfiles(),
    ]);
    const items = await ds.listCatalogItems();
    const filteredCatalog = renderToStaticMarkup(
      <CatalogBrowser
        items={items}
        coverage={coverage}
        snapshot={snapshot}
        profiles={profiles}
        initialFilter={{ search: "zzz-aucune-correspondance-zzz" }}
      />,
    );
    expect(filteredCatalog).toContain('data-testid="catalog-empty-state"');
    expect(filteredCatalog).toContain("Aucun élément du catalogue ne correspond à ces filtres");
    expect(filteredCatalog).toContain("Afficher tout le catalogue");

    const contribute = await loadContributeWorkspaceData(ds);
    const emptyQueue = renderToStaticMarkup(
      <TaskQueueBrowser
        queueStats={contribute.queueStats}
        tasks={[]}
        taskTypes={contribute.taskTypes}
        submissions={contribute.submissions}
        reviews={contribute.reviews}
        profiles={contribute.profiles}
      />,
    );
    expect(emptyQueue).toContain('data-testid="task-queue-empty"');
    expect(emptyQueue).toContain("La file de micro-tâches est vide");

    const emptyLeaderboard = renderToStaticMarkup(
      <LeaderboardView
        leaderboard={[]}
        profiles={[]}
        tasks={[]}
        submissions={[]}
        reviews={[]}
        catalogItems={[]}
      />,
    );
    expect(emptyLeaderboard).toContain('data-testid="leaderboard-empty-state"');
    expect(emptyLeaderboard).toContain("Aucun contributeur n&#x27;est encore classé");
  });
});

describe("G14 — limites d'erreur autour du canvas", () => {
  it("sonde WebGL sans document, avec contexte, sans contexte et en cas d'exception", () => {
    expect(detectWebGLSupport()).toBe("unknown");
    expect(getServerWebGLSupportSnapshot()).toBe("unknown");
    expect(getWebGLSupportSnapshot()).toBe("unknown");

    const loseContext = vi.fn();
    const requested: string[] = [];
    const supported: CanvasFactory = {
      createElement: () => ({
        getContext: (id: string) => {
          requested.push(id);
          return id === "webgl" ? { getExtension: () => ({ loseContext }) } : null;
        },
      }),
    };
    expect(detectWebGLSupport(supported)).toBe("supported");
    expect(requested).toEqual(["webgl2", "webgl"]);
    expect(loseContext).toHaveBeenCalledOnce();

    const unsupported: CanvasFactory = {
      createElement: () => ({ getContext: () => null }),
    };
    expect(detectWebGLSupport(unsupported)).toBe("unsupported");

    const throwing: CanvasFactory = {
      createElement: () => {
        throw new Error("canvas interdit");
      },
    };
    expect(detectWebGLSupport(throwing)).toBe("unsupported");
  });

  it("écoute la perte et la restauration du contexte GPU puis se désabonne", () => {
    const listeners = new Map<string, (event: Event) => void>();
    const target = {
      addEventListener: (type: string, listener: (event: Event) => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    };
    const onLost = vi.fn();
    const onRestored = vi.fn();
    const detach = attachContextLossListeners(target, { onLost, onRestored });

    const preventDefault = vi.fn();
    listeners.get("webglcontextlost")?.({ preventDefault } as unknown as Event);
    listeners.get("webglcontextrestored")?.({} as Event);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(onLost).toHaveBeenCalledOnce();
    expect(onRestored).toHaveBeenCalledOnce();

    detach();
    expect(listeners.size).toBe(0);

    // Abonnement du garde : un seul jeu d'écouteurs à la fois, remplacé à chaque canvas recréé.
    const subscription = createContextLossSubscription();
    const onLostAgain = vi.fn();
    subscription.attach(target, onLost);
    subscription.attach(target, onLostAgain);
    expect(listeners.size).toBe(2);
    listeners.get("webglcontextlost")?.({ preventDefault } as unknown as Event);
    expect(onLostAgain).toHaveBeenCalledOnce();
    subscription.detach();
    expect(listeners.size).toBe(0);

    expect(describeCanvasError(new Error("shader invalide"))).toBe("shader invalide");
    expect(describeCanvasError("  texte  ")).toBe("texte");
    expect(describeCanvasError(42)).toBe("Erreur inconnue pendant le rendu 3D.");
  });

  it("capture une exception de scène et propose une relance, sans toucher au reste de la page", () => {
    const derived = CanvasErrorBoundary.getDerivedStateFromError("panne GPU");
    expect(derived.error).toBeInstanceOf(Error);
    expect(derived.error?.message).toBe("panne GPU");

    const onRetry = vi.fn();
    const boundary = new CanvasErrorBoundary({
      label: "Viewer 3D : Val de Brume",
      summary: "500 objets",
      onRetry,
      resetKeys: ["monde-a"],
      children: <div>scène</div>,
    });
    expect(renderToStaticMarkup(<>{boundary.render()}</>)).toContain("scène");

    boundary.state = { error: new Error("shader invalide") };
    const fallbackHtml = renderToStaticMarkup(<>{boundary.render()}</>);
    expect(fallbackHtml).toContain('data-testid="canvas-fallback"');
    expect(fallbackHtml).toContain('data-reason="error"');
    expect(fallbackHtml).toContain(CANVAS_FALLBACK_MESSAGES.error.title.replace("'", "&#x27;"));
    expect(fallbackHtml).toContain("shader invalide");
    expect(fallbackHtml).toContain(CANVAS_FALLBACK_MESSAGES.error.retryLabel);
    expect(fallbackHtml).toContain("500 objets");

    // Relance : l'erreur est oubliée et le parent reconstruit le canvas.
    const setState = vi.fn();
    boundary.setState = setState as unknown as typeof boundary.setState;
    boundary.handleRetry();
    expect(setState).toHaveBeenCalledWith({ error: null });
    expect(onRetry).toHaveBeenCalledOnce();

    // Changement de monde : l'erreur précédente est oubliée automatiquement.
    setState.mockClear();
    Object.assign(boundary, { props: { ...boundary.props, resetKeys: ["monde-b"] } });
    boundary.componentDidUpdate({ ...boundary.props, resetKeys: ["monde-a"] });
    expect(setState).toHaveBeenCalledWith({ error: null });
  });

  it("affiche un repli sans relance quand WebGL est absent et rend la scène côté serveur", () => {
    const unsupportedHtml = renderToStaticMarkup(
      <CanvasFallback reason="unsupported" label="Viewer 3D" summary="Résumé textuel" onRetry={() => {}} />,
    );
    expect(unsupportedHtml).toContain('data-reason="unsupported"');
    expect(unsupportedHtml).toContain("WebGL n&#x27;est pas disponible");
    expect(unsupportedHtml).toContain("Résumé textuel");
    expect(unsupportedHtml).not.toContain("<button");

    const lostHtml = renderToStaticMarkup(
      <CanvasFallback reason="context-lost" label="Viewer 3D" onRetry={() => {}} />,
    );
    expect(lostHtml).toContain(CANVAS_FALLBACK_MESSAGES["context-lost"].retryLabel);

    // Côté serveur, la prise en charge est « inconnue » : le canvas est rendu normalement.
    const guardedHtml = renderToStaticMarkup(
      <CanvasGuard label="Viewer 3D">
        {({ onCreated }) => <div data-has-handler={typeof onCreated === "function"}>scène 3D</div>}
      </CanvasGuard>,
    );
    expect(guardedHtml).toContain("scène 3D");
    expect(guardedHtml).toContain('data-has-handler="true"');
  });
});
