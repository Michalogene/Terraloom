"use client";

import Link from "next/link";
import { ErrorState, buttonStyles } from "@/components/ui";

export interface RouteErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

/**
 * Limite d'erreur des routes : une exception dans une page (lecture de données,
 * rendu) affiche un message clair avec relance, sans faire tomber l'en-tête
 * ni le pied de page.
 */
export default function RouteError({ error, reset }: RouteErrorProps) {
  return (
    <div className="tl-topo-grid">
      <div className="mx-auto flex max-w-3xl flex-col px-4 py-16 sm:px-6 lg:px-8">
        <ErrorState
          headingLevel="h1"
          title="Cette page n'a pas pu s'afficher"
          description="Une erreur inattendue est survenue pendant le chargement. Vos données locales (clé d'IA, blueprint en cours) ne sont pas affectées."
          details={error.digest ? `Référence : ${error.digest}` : undefined}
          onRetry={reset}
          retryLabel="Réessayer"
          actions={
            <Link href="/" className={buttonStyles({ variant: "ghost", size: "sm" })}>
              Retour à l&apos;accueil
            </Link>
          }
        />
      </div>
    </div>
  );
}
