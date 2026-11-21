"use client";

import "./globals.css";

export interface GlobalErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

/**
 * Dernier filet de sécurité : remplace la mise en page racine si elle-même
 * échoue. Doit donc fournir ses propres balises `<html>` et `<body>`.
 */
export default function GlobalError({ error, reset }: GlobalErrorProps) {
  return (
    <html lang="fr">
      <body className="flex min-h-screen items-center justify-center bg-[#0b0f14] px-4 text-[#e6edf3] antialiased">
        <main
          role="alert"
          className="w-full max-w-lg rounded-xl border border-rose-500/40 bg-rose-500/[0.07] p-8 text-center"
        >
          <p className="font-mono text-xs uppercase tracking-widest text-rose-300">Terraloom</p>
          <h1 className="mt-2 text-xl font-semibold text-rose-100">
            Le site a rencontré une erreur critique
          </h1>
          <p className="mt-2 text-sm text-rose-200/80">
            Rechargez la page. Si le problème persiste, revenez un peu plus tard.
          </p>
          {error.digest ? (
            <p className="mt-3 break-all font-mono text-[11px] text-rose-300/70">
              Référence : {error.digest}
            </p>
          ) : null}
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={reset}
              className="inline-flex h-10 items-center rounded-lg border border-[#31445c] bg-[#101720] px-4 text-sm font-medium text-slate-100 hover:bg-[#151f2b]"
            >
              Réessayer
            </button>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- la mise en page racine (et donc le routeur) a échoué : rechargement complet voulu. */}
            <a
              href="/"
              className="inline-flex h-10 items-center rounded-lg px-4 text-sm font-medium text-slate-300 hover:text-white"
            >
              Retour à l&apos;accueil
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
