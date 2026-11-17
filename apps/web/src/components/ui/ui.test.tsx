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

import { MOCK_QUEUE_STATS } from "@terraloom/contracts/mocks";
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

  it("présente les deux boucles et les statistiques MOCK_QUEUE_STATS sur la page d'accueil", () => {
    const homeHtml = renderToStaticMarkup(<HomePage />);

    expect(homeHtml).toContain("Boucle de contribution");
    expect(homeHtml).toContain("Boucle de génération");
    expect(homeHtml).toContain("Val de Brume");

    const expectedStats = [
      MOCK_QUEUE_STATS.queued,
      MOCK_QUEUE_STATS.leased,
      MOCK_QUEUE_STATS.in_review,
      MOCK_QUEUE_STATS.accepted_24h,
      MOCK_QUEUE_STATS.active_contributors_24h,
      MOCK_QUEUE_STATS.catalog_published,
    ];
    for (const value of expectedStats) {
      expect(homeHtml).toContain(String(value));
    }
  });
});
