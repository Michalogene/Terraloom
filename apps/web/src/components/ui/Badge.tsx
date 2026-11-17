import type { HTMLAttributes } from "react";

export type BadgeVariant = "default" | "emerald" | "amber" | "sky" | "rose" | "outline";

const VARIANT_CLASSES: Record<BadgeVariant, string> = {
  default: "bg-slate-800/90 text-slate-200 border-slate-700",
  emerald: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
  amber: "bg-amber-500/15 text-amber-300 border-amber-500/35",
  sky: "bg-sky-500/15 text-sky-300 border-sky-500/35",
  rose: "bg-rose-500/15 text-rose-300 border-rose-500/35",
  outline: "bg-transparent text-slate-300 border-[#31445c]",
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

/** Pastille compacte pour indiquer un statut, une boucle ou une catégorie. */
export function Badge({ variant = "default", className = "", ...props }: BadgeProps) {
  return (
    <span
      className={[
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-wide",
        VARIANT_CLASSES[variant],
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      {...props}
    />
  );
}
