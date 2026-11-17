import { Badge, type BadgeVariant } from "./Badge";

export interface SectionHeadingProps {
  eyebrow?: string;
  title: string;
  description?: string;
  badgeVariant?: BadgeVariant;
  className?: string;
}

/** En-tête normalisé de section de page. */
export function SectionHeading({
  eyebrow,
  title,
  description,
  badgeVariant = "sky",
  className = "",
}: SectionHeadingProps) {
  return (
    <div className={["max-w-3xl space-y-2.5", className].filter(Boolean).join(" ")}>
      {eyebrow ? <Badge variant={badgeVariant}>{eyebrow}</Badge> : null}
      <h2 className="text-2xl font-semibold tracking-tight text-slate-50 sm:text-3xl">{title}</h2>
      {description ? <p className="text-sm leading-relaxed text-slate-300 sm:text-base">{description}</p> : null}
    </div>
  );
}
