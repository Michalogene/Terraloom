/**
 * Compte rendu d'un passage : lignes de journal, résumé Markdown de GitHub Actions, JSON.
 *
 * Titres et raisons viennent en partie de la communauté : ils sont nettoyés avant d'atteindre un
 * journal (le lanceur de GitHub y cherche des COMMANDES : « ::…:: » et « ##[…] ») ou du Markdown.
 */
import type { SecretGuard } from "../secrets";
import type { ArchiveOutcome } from "./archive";
import type { Withheld } from "./snapshot";

export type StepName = "heartbeat" | "maintenance" | "load" | "build" | "textures" | "snapshot" | "sync" | "purge" | "archive";

export interface StepReport {
  name: StepName;
  status: "ok" | "failed" | "skipped";
  detail: string;
}

export interface RunReport {
  startedAt: string;
  finishedAt: string;
  dryRun: boolean;
  store: string;
  ok: boolean;
  steps: StepReport[];
  warnings: string[];
  published: string[];
  adopted: string[];
  rejected: Withheld[];
  held: Withheld[];
  withheld: Withheld[];
  pruned: Withheld[];
  catalog: { version: string; changed: boolean; counts: Record<string, number> } | null;
  purge: { listed: number; removed: number; bytes: number; complete: boolean } | null;
  archive: ArchiveOutcome | null;
}

/** Texte d'une seule ligne, sans commande pour le lanceur de GitHub Actions, secrets masqués. */
export function logSafe(text: string, guard: SecretGuard, max = 600): string {
  const line = guard
    .redact(text)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ")
    .replaceAll("##[", "# [")
    .replace(/^\s*::/, "· ");
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Annotation GitHub (« ::warning::… ») : le message est nettoyé puis échappé. */
export function annotation(level: "warning" | "error" | "notice", text: string, guard: SecretGuard): string {
  const message = logSafe(text, guard).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  return `::${level} title=Publisher::${message}`;
}

/** Texte non fiable dans du Markdown : aucune balise, aucun lien, aucune cellule de tableau. */
export function markdownSafe(text: string, guard: SecretGuard): string {
  return logSafe(text, guard)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[\\`*_{}[\]()#|!~@]/g, (c) => `&#${c.charCodeAt(0)};`)
    .replace(/:\/\//g, "&#58;//");
}

const MARK: Readonly<Record<StepReport["status"], string>> = { ok: "✔", failed: "✖", skipped: "–" };
const MAX_LIST = 50;

export function renderMarkdown(report: RunReport, guard: SecretGuard): string {
  const md = (t: string) => markdownSafe(t, guard);
  const lines = [
    `## Publisher — ${report.ok ? "réussi" : "ÉCHEC"}${report.dryRun ? " (répétition : rien n'a été écrit)" : ""}`,
    "",
    `Du ${report.startedAt} au ${report.finishedAt}, dépôt ${md(report.store)}.`,
    "",
    "| Étape | État | Détail |",
    "|---|---|---|",
    ...report.steps.map((s) => `| ${s.name} | ${MARK[s.status]} | ${md(s.detail)} |`),
    "",
  ];
  if (report.catalog) {
    lines.push(`Catalogue **${md(report.catalog.version)}** (${report.catalog.changed ? "nouveau" : "inchangé"}) : ${Object.entries(report.catalog.counts).map(([k, n]) => `${n} ${k}`).join(", ")}.`, "");
  }
  const section = (title: string, items: readonly string[]) => {
    if (items.length === 0) return;
    lines.push(`### ${title} (${items.length})`, "", ...items.slice(0, MAX_LIST).map((i) => `- ${md(i)}`));
    if (items.length > MAX_LIST) lines.push(`- … et ${items.length - MAX_LIST} de plus`);
    lines.push("");
  };
  const withReason = (items: readonly Withheld[]) => items.map((w) => `${w.key} — ${w.reason}`);
  section("Avertissements", report.warnings);
  section("Rejetés", withReason(report.rejected));
  section("Publiés", report.published);
  section("En attente", withReason(report.held));
  section("Écartés de l'instantané", withReason(report.withheld));
  section("Références retirées", withReason(report.pruned));
  return `${lines.join("\n")}\n`;
}
