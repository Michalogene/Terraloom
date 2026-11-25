"use client";

import type { ContractIssue, SolveReport } from "@terraloom/contracts";
import { Badge } from "@/components/ui";
import { SOLVER_STAGE_LABELS } from "./use-solver";

export interface IssueListProps {
  issues: readonly ContractIssue[];
  /** Remarques non bloquantes du kit de rédaction. */
  warnings?: readonly ContractIssue[];
  report?: SolveReport | null;
  title?: string;
  showValidState?: boolean;
  className?: string;
}

/**
 * Affiche les erreurs de contrat (`ContractIssue[]`) issues de la validation
 * Zod ou référentielle (`validateBlueprintReferences`), ainsi que le rapport
 * de preuve du solveur (`report.invariants` et `report.warnings`).
 */
export function IssueList({
  issues,
  warnings = [],
  report = null,
  title = "Erreurs de validation du contrat",
  showValidState = false,
  className = "",
}: IssueListProps) {
  const hasIssues = issues.length > 0;
  const hasReport = report !== null && report !== undefined;

  if (!hasIssues && warnings.length === 0 && !showValidState && !hasReport) {
    return null;
  }

  return (
    <div
      className={`space-y-3 ${className}`.trim()}
      data-testid="studio-issue-list"
    >
      {/* Section 1 : ContractIssue[] */}
      {hasIssues ? (
        <div
          className="space-y-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-100"
          data-testid="studio-contract-issues"
          role="alert"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-rose-200">
              {title} ({issues.length})
            </p>
            <Badge variant="rose">Contrat invalide</Badge>
          </div>

          <ul className="space-y-1.5">
            {issues.map((issue, idx) => (
              <li
                key={`${issue.path}-${issue.code}-${idx}`}
                data-testid="studio-contract-issue-item"
                className="flex flex-wrap items-baseline gap-1.5 rounded-md border border-rose-500/25 bg-[#0b0f14]/70 px-2.5 py-1.5"
              >
                <code
                  className="font-mono text-[11px] font-semibold text-rose-300"
                  data-testid="studio-issue-path"
                >
                  {issue.path || "racine"}
                </code>
                <span
                  className="rounded bg-rose-500/20 px-1.5 py-0.5 font-mono text-[10px] text-rose-200"
                  data-testid="studio-issue-code"
                >
                  {issue.code}
                </span>
                <span
                  className="text-slate-200"
                  data-testid="studio-issue-message"
                >
                  {issue.message}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : showValidState ? (
        <div
          className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200"
          data-testid="studio-contract-valid"
        >
          <span>
            Contrat <code className="font-mono">MapBlueprint</code> intègre et
            références du catalogue vérifiées.
          </span>
          <Badge variant="emerald">0 erreur</Badge>
        </div>
      ) : null}

      {/* Remarques du kit de rédaction : le blueprint reste utilisable */}
      {warnings.length > 0 ? (
        <div
          className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100"
          data-testid="studio-authoring-warnings"
          role="status"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-amber-200">
              Remarques sur la réponse ({warnings.length})
            </p>
            <Badge variant="amber">Non bloquant</Badge>
          </div>
          <ul className="space-y-1.5">
            {warnings.map((warning, idx) => (
              <li
                key={`${warning.path}-${warning.code}-${idx}`}
                data-testid="studio-authoring-warning-item"
                className="flex flex-wrap items-baseline gap-1.5 rounded-md border border-amber-500/25 bg-[#0b0f14]/70 px-2.5 py-1.5"
              >
                <code className="font-mono text-[11px] font-semibold text-amber-300">
                  {warning.path || "racine"}
                </code>
                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
                  {warning.code}
                </span>
                <span className="text-slate-200">{warning.message}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Section 2 : Rapport du solveur (invariants prouvés + avertissements) */}
      {hasReport ? (
        <div
          className="space-y-3 rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 text-xs"
          data-testid="studio-solver-report"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-200">
              Invariants prouvés par le solveur (
              {report.invariants.filter((inv) => inv.passed).length}/
              {report.invariants.length})
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              {report.durationMs} ms · {report.totalInstances} instances ·{" "}
              {report.totalBatches} lots
            </span>
          </div>

          <ul
            className="grid grid-cols-1 gap-1.5 sm:grid-cols-2"
            data-testid="studio-report-invariants"
          >
            {report.invariants.map((inv) => (
              <li
                key={inv.id}
                data-testid={`studio-invariant-${inv.id}`}
                data-invariant-passed={inv.passed ? "true" : "false"}
                className={`flex items-start justify-between gap-2 rounded-md border px-2.5 py-1.5 ${
                  inv.passed
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                    : "border-rose-500/40 bg-rose-500/15 text-rose-200"
                }`}
              >
                <div className="min-w-0">
                  <div className="font-mono text-[11px] font-semibold">
                    {inv.id}
                  </div>
                  {inv.detail ? (
                    <div className="mt-0.5 text-[11px] text-slate-300">
                      {inv.detail}
                    </div>
                  ) : null}
                </div>
                <Badge variant={inv.passed ? "emerald" : "rose"}>
                  {inv.passed ? "✓ OK" : "✗ Échec"}
                </Badge>
              </li>
            ))}
          </ul>

          {/* Avertissements du solveur */}
          {report.warnings.length > 0 ? (
            <div
              className="space-y-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 p-2.5 text-amber-100"
              data-testid="studio-report-warnings"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-amber-200">
                  Avertissements du solveur ({report.warnings.length})
                </span>
                <Badge variant="amber">Attention</Badge>
              </div>
              <ul className="space-y-1">
                {report.warnings.map((warning, idx) => (
                  <li
                    key={`${warning.stage}-${warning.code}-${idx}`}
                    data-testid="studio-report-warning-item"
                    className="flex flex-wrap items-baseline gap-1.5 text-[11px]"
                  >
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
                      {SOLVER_STAGE_LABELS[warning.stage] ?? warning.stage}
                    </span>
                    <code className="font-mono text-amber-300">
                      [{warning.code}]
                    </code>
                    <span className="text-slate-200">{warning.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div
              className="text-[11px] text-slate-400"
              data-testid="studio-report-no-warnings"
            >
              Aucun avertissement signalé par le solveur.
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
