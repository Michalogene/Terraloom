import type { HTMLAttributes } from "react";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  elevated?: boolean;
}

/** Conteneur de carte du système visuel Terraloom. */
export function Card({ elevated = false, className = "", ...props }: CardProps) {
  return (
    <div
      className={[
        "rounded-xl border",
        elevated
          ? "bg-[#151f2b] border-[#31445c]"
          : "bg-[#101720]/95 border-[#223042]",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      {...props}
    />
  );
}

/** En-tête de carte. */
export function CardHeader({ className = "", ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={["flex flex-col gap-1.5 p-5 pb-0", className].filter(Boolean).join(" ")} {...props} />;
}

/** Titre principal d'une carte. */
export function CardTitle({ className = "", ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <h3 className={["text-base font-semibold tracking-tight text-slate-100", className].filter(Boolean).join(" ")} {...props} />;
}

/** Description secondaire d'une carte. */
export function CardDescription({ className = "", ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={["text-sm leading-relaxed text-slate-400", className].filter(Boolean).join(" ")} {...props} />;
}

/** Corps principal d'une carte. */
export function CardContent({ className = "", ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={["p-5", className].filter(Boolean).join(" ")} {...props} />;
}

/** Pied de carte pour actions ou métadonnées. */
export function CardFooter({ className = "", ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={["flex items-center justify-between gap-3 border-t border-[#223042] px-5 py-3.5 text-xs text-slate-400", className]
        .filter(Boolean)
        .join(" ")}
      {...props}
    />
  );
}
