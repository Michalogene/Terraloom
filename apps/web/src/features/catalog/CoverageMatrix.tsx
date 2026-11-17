"use client";

import { useMemo } from "react";
import type { BiomeRule, CatalogCoverageRow, CatalogKind } from "@terraloom/contracts";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui";
import {
  buildCoverageMatrix,
  type CoverageMatrixCell,
} from "./catalog-utils";

export interface CoverageMatrixProps {
  coverage: readonly CatalogCoverageRow[];
  biomes?: readonly Pick<BiomeRule, "id" | "title">[];
  activeCategory?: string;
  activeBiome?: string;
  activeKind?: CatalogKind;
  onSelectCell?: (selection: { category: string; biome: string | undefined }) => void;
  onSelectKind?: (kind: CatalogKind) => void;
}

function getCellToneClasses(cell: CoverageMatrixCell, isSelected: boolean): string {
  const ring = isSelected ? "ring-2 ring-sky-400" : "";
  if (cell.status === "covered") {
    return `border-emerald-500/35 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/20 ${ring}`;
  }
  if (cell.status === "candidate_only") {
    return `border-amber-500/40 bg-amber-500/12 text-amber-200 hover:bg-amber-500/20 ${ring}`;
  }
  return `border-[#1e293b] bg-[#0b0f14]/60 text-slate-500 hover:border-slate-700 hover:text-slate-300 ${ring}`;
}

/**
 * Matrice de couverture du catalogue (`catégorie × biome`) construite depuis la vue
 * `catalog_coverage`. Met en évidence les créneaux couverts, les candidats en revue
 * et les manques ciblés par la méta-tâche `meta.gap_analysis`.
 */
export function CoverageMatrix({
  coverage,
  biomes = [],
  activeCategory,
  activeBiome,
  activeKind,
  onSelectCell,
  onSelectKind,
}: CoverageMatrixProps) {
  const matrix = useMemo(
    () => buildCoverageMatrix(coverage, biomes),
    [coverage, biomes],
  );

  return (
    <Card data-testid="catalog-coverage-matrix" className="overflow-hidden">
      <CardHeader className="border-b border-[#223042] pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="emerald">Vue SQL catalog_coverage</Badge>
              <Badge variant="sky">
                {matrix.coveredCellsCount}/{matrix.totalCellsCount} créneaux couverts
              </Badge>
              {matrix.candidateOnlyCellsCount > 0 ? (
                <Badge variant="amber">
                  {matrix.candidateOnlyCellsCount} en revue
                </Badge>
              ) : null}
              <Badge variant="outline">
                {matrix.emptyCellsCount} manques (meta.gap_analysis)
              </Badge>
            </div>
            <CardTitle className="mt-2 text-lg">
              Matrice de couverture du catalogue (catégorie × biome)
            </CardTitle>
            <CardDescription>
              Répartition des assets 3D publiés et candidats par catégorie et par biome. Cliquez sur une cellule pour filtrer le catalogue.
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" />
              Publié ({matrix.totalAssetPublished})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" />
              Candidat ({matrix.totalAssetCandidates})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm border border-slate-600 bg-slate-900" />
              Créneau vide (0)
            </span>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-5 pt-5">
        <div className="overflow-x-auto">
          <table
            className="w-full min-w-[640px] border-separate border-spacing-1.5 text-left text-xs"
            data-testid="coverage-matrix-table"
          >
            <thead>
              <tr>
                <th className="rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 font-semibold text-slate-200">
                  Catégorie d&apos;asset
                </th>
                {matrix.columns.map((col) => (
                  <th
                    key={col.key}
                    data-testid={`coverage-col-${col.key}`}
                    className="rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-center font-semibold text-slate-200"
                  >
                    <div>{col.title}</div>
                    <div className="mt-0.5 font-mono text-[10px] font-normal text-slate-400">
                      {col.biomeId ?? "biome: null"}
                    </div>
                  </th>
                ))}
                <th className="rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-center font-semibold text-slate-200">
                  Total catégorie
                </th>
              </tr>
            </thead>
            <tbody>
              {matrix.rows.map((row) => {
                const isRowActive = activeCategory === row.category && !activeBiome;
                return (
                  <tr
                    key={row.category}
                    data-testid={`coverage-row-${row.category}`}
                  >
                    <th
                      scope="row"
                      className={`rounded-lg border px-3 py-2 font-medium transition-colors ${
                        isRowActive
                          ? "border-sky-400/60 bg-sky-500/15 text-sky-200"
                          : "border-[#223042] bg-[#101720] text-slate-200"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          onSelectCell?.({
                            category: row.category,
                            biome: undefined,
                          })
                        }
                        className="flex w-full items-center justify-between gap-2 text-left hover:text-white"
                      >
                        <span>{row.label}</span>
                        <span className="font-mono text-[10px] text-slate-400">
                          {row.category}
                        </span>
                      </button>
                    </th>

                    {matrix.columns.map((col) => {
                      const cell = row.cells[col.key]!;
                      const isSelected =
                        activeCategory === row.category &&
                        activeBiome === col.key;

                      return (
                        <td key={col.key} className="p-0">
                          <button
                            type="button"
                            data-testid={`coverage-cell-${row.category}-${col.key}`}
                            data-published={cell.published}
                            data-candidates={cell.candidates}
                            data-status={cell.status}
                            onClick={() =>
                              onSelectCell?.({
                                category: row.category,
                                biome: col.key,
                              })
                            }
                            className={`flex h-full w-full flex-col items-center justify-center rounded-lg border px-2.5 py-2 font-mono transition-colors ${getCellToneClasses(
                              cell,
                              isSelected,
                            )}`}
                          >
                            <span className="text-sm font-semibold">
                              {cell.published}
                            </span>
                            {cell.candidates > 0 ? (
                              <span className="text-[10px] text-amber-300">
                                +{cell.candidates} cand.
                              </span>
                            ) : cell.published === 0 ? (
                              <span className="text-[10px] text-slate-500">
                                manque
                              </span>
                            ) : (
                              <span className="text-[10px] text-emerald-300/80">
                                publié{cell.published > 1 ? "s" : ""}
                              </span>
                            )}
                          </button>
                        </td>
                      );
                    })}

                    <td
                      data-testid={`coverage-row-total-${row.category}`}
                      className="rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-center font-mono"
                    >
                      <span
                        className={
                          row.totalPublished > 0
                            ? "font-semibold text-emerald-300"
                            : "text-slate-500"
                        }
                      >
                        {row.totalPublished}
                      </span>
                      {row.totalCandidates > 0 ? (
                        <span className="ml-1.5 text-[11px] text-amber-300">
                          (+{row.totalCandidates})
                        </span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Couverture des autres genres du catalogue */}
        <div
          className="border-t border-[#223042] pt-4"
          data-testid="coverage-other-kinds"
        >
          <p className="mb-2.5 text-xs font-medium tracking-wider text-slate-400 uppercase">
            Autres genres du catalogue dans catalog_coverage
          </p>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            {matrix.otherKinds.map((entry) => {
              const isSelected = activeKind === entry.kind;
              return (
                <button
                  key={entry.kind}
                  type="button"
                  data-testid={`coverage-kind-${entry.kind}`}
                  onClick={() => onSelectKind?.(entry.kind)}
                  className={`flex items-center justify-between rounded-xl border p-3 text-left transition-colors ${
                    isSelected
                      ? "border-sky-400/60 bg-sky-500/15"
                      : "border-[#223042] bg-[#0b0f14]/80 hover:border-slate-600"
                  }`}
                >
                  <div>
                    <div className="text-xs font-semibold text-slate-100">
                      {entry.label}
                    </div>
                    <div className="font-mono text-[10px] text-slate-400">
                      {entry.kind}
                    </div>
                  </div>
                  <div className="text-right font-mono">
                    <div className="text-base font-semibold text-emerald-300">
                      {entry.published}
                    </div>
                    {entry.candidates > 0 ? (
                      <div className="text-[10px] text-amber-300">
                        +{entry.candidates} cand.
                      </div>
                    ) : (
                      <div className="text-[10px] text-slate-500">publiés</div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
