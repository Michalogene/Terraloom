import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState, buttonStyles } from "@/components/ui";

export const metadata: Metadata = {
  title: "Page introuvable",
  description: "Cette page n'existe pas ou n'est plus disponible sur Terraloom.",
  robots: { index: false, follow: true },
};

/** Page 404 : lien cassé, map supprimée ou devenue privée, entrée du catalogue retirée. */
export default function NotFound() {
  return (
    <div className="tl-topo-grid">
      <div className="mx-auto flex max-w-3xl flex-col px-4 py-16 sm:px-6 lg:px-8">
        <EmptyState
          headingLevel="h1"
          badge="Erreur 404"
          badgeVariant="sky"
          title="Page introuvable"
          description="Le lien est peut-être erroné, ou la map ou l'entrée du catalogue a été retirée ou rendue privée."
          action={
            <>
              <Link href="/" className={buttonStyles({ variant: "primary", size: "sm" })}>
                Retour à l&apos;accueil
              </Link>
              <Link href="/maps" className={buttonStyles({ variant: "outline", size: "sm" })}>
                Parcourir les maps
              </Link>
              <Link href="/catalog" className={buttonStyles({ variant: "ghost", size: "sm" })}>
                Ouvrir le catalogue
              </Link>
            </>
          }
        />
      </div>
    </div>
  );
}
