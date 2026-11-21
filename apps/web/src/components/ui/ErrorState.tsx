import type { HTMLAttributes, ReactNode } from "react";
import { Button } from "./Button";

export interface ErrorStateProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  title: string;
  description?: ReactNode;
  /** Détail technique facultatif (message d'erreur, identifiant `digest`). */
  details?: string;
  /** Relance l'opération ou le rendu qui a échoué. */
  onRetry?: () => void;
  retryLabel?: string;
  /** Actions supplémentaires (lien vers l'accueil, etc.). */
  actions?: ReactNode;
  headingLevel?: "h1" | "h2" | "h3";
  compact?: boolean;
}

/**
 * État d'erreur standard, annoncé immédiatement (`role="alert"`).
 * Toujours accompagné d'une sortie : relance et/ou lien de repli.
 */
export function ErrorState({
  title,
  description,
  details,
  onRetry,
  retryLabel = "Réessayer",
  actions,
  headingLevel = "h2",
  compact = false,
  className = "",
  ...props
}: ErrorStateProps) {
  const Heading = headingLevel;
  return (
    <div
      role="alert"
      data-state="error"
      className={[
        "flex flex-col items-center justify-center rounded-xl border border-rose-500/40 bg-rose-500/[0.07] text-center",
        compact ? "gap-2 px-4 py-6" : "gap-3 px-6 py-12",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      {...props}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={compact ? "h-6 w-6 text-rose-300" : "h-8 w-8 text-rose-300"}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
      >
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.3 3.9L2.4 17.5A2 2 0 0 0 4.1 20.5h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
      </svg>
      <Heading className={compact ? "text-sm font-semibold text-rose-100" : "text-lg font-semibold text-rose-100"}>
        {title}
      </Heading>
      {description ? (
        <p className={compact ? "max-w-sm text-xs text-rose-200/80" : "max-w-md text-sm text-rose-200/80"}>
          {description}
        </p>
      ) : null}
      {details ? (
        <p className="max-w-md break-all font-mono text-[11px] text-rose-300/70">{details}</p>
      ) : null}
      {onRetry || actions ? (
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          {onRetry ? (
            <Button variant="outline" size="sm" onClick={onRetry}>
              {retryLabel}
            </Button>
          ) : null}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
