import { Card } from "./Card";

export type StatAccent = "default" | "emerald" | "amber" | "sky";

const ACCENT_BORDER: Record<StatAccent, string> = {
  default: "border-[#223042]",
  emerald: "border-emerald-500/35",
  amber: "border-amber-500/35",
  sky: "border-sky-500/35",
};

const ACCENT_VALUE: Record<StatAccent, string> = {
  default: "text-slate-100",
  emerald: "text-emerald-300",
  amber: "text-amber-300",
  sky: "text-sky-300",
};

export interface StatCardProps {
  label: string;
  value: string | number;
  detail?: string;
  accent?: StatAccent;
  className?: string;
}

/** Tuile de métrique chiffrée pour tableaux de bord et aperçus. */
export function StatCard({ label, value, detail, accent = "default", className = "" }: StatCardProps) {
  return (
    <Card className={["p-4", ACCENT_BORDER[accent], className].filter(Boolean).join(" ")}>
      <dt className="text-xs font-medium uppercase tracking-wider text-slate-400">{label}</dt>
      <dd className={["mt-1.5 font-mono text-2xl font-semibold tabular-nums", ACCENT_VALUE[accent]].join(" ")}>
        {value}
      </dd>
      {detail ? <p className="mt-1 text-xs text-slate-400">{detail}</p> : null}
    </Card>
  );
}
