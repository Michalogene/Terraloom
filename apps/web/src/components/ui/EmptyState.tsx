import type { HTMLAttributes, ReactNode } from "react";
import { Badge, type BadgeVariant } from "./Badge";

export interface EmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  /** Message principal, toujours visible et annoncé aux lecteurs d'écran. */
  title: string;
  /** Explication ou piste pour sortir de l'état vide. */
  description?: ReactNode;
  /** Pastille courte au-dessus du titre (ex. « Aucune entrée correspondante »). */
  badge?: string;
  badgeVariant?: BadgeVariant;
  /** Action proposée (bouton de réinitialisation, lien…). */
  action?: ReactNode;
  /** Niveau de titre adapté à la hiérarchie de la page. */
  headingLevel?: "h1" | "h2" | "h3" | "h4";
  /** Variante compacte pour les colonnes étroites. */
  compact?: boolean;
}

/**
 * État vide standard : liste filtrée sans résultat, collection encore vide, etc.
 *
 * Annoncé poliment (`role="status"`) pour que le changement de résultat soit
 * perçu par les technologies d'assistance après un filtrage.
 */
export function EmptyState({
  title,
  description,
  badge,
  badgeVariant = "amber",
  action,
  headingLevel = "h3",
  compact = false,
  className = "",
  ...props
}: EmptyStateProps) {
  const Heading = headingLevel;
  return (
    <div
      role="status"
      data-state="empty"
      className={[
        "flex flex-col items-center justify-center rounded-xl border border-dashed border-[#31445c] bg-[#101720]/80 text-center",
        compact ? "gap-2 px-4 py-8" : "gap-3 px-6 py-14",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      {...props}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={compact ? "h-6 w-6 text-slate-500" : "h-8 w-8 text-slate-500"}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
      >
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 17l5-6 4 4 3-3 6 5M3 20h18M15 7a2 2 0 1 0 0-.01" />
      </svg>
      {badge ? <Badge variant={badgeVariant}>{badge}</Badge> : null}
      <Heading
        className={
          compact
            ? "text-sm font-semibold text-slate-100"
            : "text-lg font-semibold text-slate-100"
        }
      >
        {title}
      </Heading>
      {description ? (
        <p className={compact ? "max-w-sm text-xs text-slate-400" : "max-w-md text-sm text-slate-400"}>
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{action}</div> : null}
    </div>
  );
}
