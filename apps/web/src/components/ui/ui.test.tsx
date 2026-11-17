import type { AnchorHTMLAttributes, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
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

import HomePage from "@/app/page";
import { Footer } from "@/components/site/Footer";
import { Header } from "@/components/site/Header";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  SectionHeading,
  StatCard,
} from "@/components/ui";
import { getDataSource } from "@/lib/data";

describe("socle d'interface G1", () => {
  it("rend les composants UI de base sans erreur", () => {
    const html = renderToStaticMarkup(
      <div>
        <SectionHeading eyebrow="Aperçu" title="Titre de section" description="Description" />
        <Card>
          <CardHeader>
            <Badge variant="emerald">Validé</Badge>
            <CardTitle>Carte</CardTitle>
            <CardDescription>Détail de carte</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="primary">Action</Button>
          </CardContent>
          <CardFooter>Pied</CardFooter>
        </Card>
        <dl>
          <StatCard label="Instances" value={500} detail="En lots" accent="sky" />
        </dl>
      </div>,
    );

    expect(html).toContain("Titre de section");
    expect(html).toContain("Validé");
    expect(html).toContain("Action");
    expect(html).toContain("500");
  });

  it("affiche les cinq liens de navigation requis dans l'en-tête et le pied de page", () => {
    const headerHtml = renderToStaticMarkup(<Header />);
    const footerHtml = renderToStaticMarkup(<Footer />);

    for (const label of ["Accueil", "Studio", "Catalogue", "Contribuer", "Maps"]) {
      expect(headerHtml).toContain(label);
      expect(footerHtml).toContain(label);
    }

    expect(headerHtml).toContain('href="/"');
    expect(headerHtml).toContain('href="/studio"');
    expect(headerHtml).toContain('href="/catalog"');
    expect(headerHtml).toContain('href="/contribute"');
    expect(headerHtml).toContain('href="/maps"');
  });

  it("présente les deux boucles et les statistiques de file via getDataSource() sur la page d'accueil", async () => {
    const homeElement = await HomePage();
    const homeHtml = renderToStaticMarkup(homeElement);
    const queueStats = await getDataSource().getQueueStats();

    expect(homeHtml).toContain("Boucle de contribution");
    expect(homeHtml).toContain("Boucle de génération");
    expect(homeHtml).toContain("Val de Brume");

    const expectedStats = [
      queueStats.queued,
      queueStats.leased,
      queueStats.in_review,
      queueStats.accepted_24h,
      queueStats.active_contributors_24h,
      queueStats.catalog_published,
    ];
    for (const value of expectedStats) {
      expect(homeHtml).toContain(String(value));
    }
  });
});
