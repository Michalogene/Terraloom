/**
 * Seuils des critères de relief (ARCHITECTURE.md §0.1, lot R1, décision D-010), calés sur des MNT réels.
 *
 * La référence (`test/bench/relief-reference.json`) ne contient que des statistiques : les MNT eux-mêmes
 * (swissALTI3D, swisstopo, pas de 2 m) ne sont pas distribués. Seuils :
 *  - pentes : distance de Wasserstein entre l'histogramme du banc et l'histogramme médian des tuiles de la même
 *    classe de relief (dénivelée de la tuile dans `RELIEF_CLASS_M`), au plus la plus grande distance d'une
 *    tuile de cette classe à la médiane des autres (« pas plus atypique que la plus atypique des vraies ») ;
 *  - drainage : densité dans l'intervalle des tuiles de la classe ;
 *  - artefacts de grille : `nyquistRatio` et `axisExcess` au plus le maximum de toutes les tuiles (ces rapports
 *    ne dépendent pas de la dénivelée).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { medianHistogram, slopeWasserstein, type ReliefStats } from "./relief";

export const RELIEF_REFERENCE_PATH = fileURLToPath(new URL("../../test/bench/relief-reference.json", import.meta.url));

/** Classe de relief du banc (dénivelée par km², m) : celle de son blueprint, 40 à 230 m. */
export const RELIEF_CLASS_M: readonly [number, number] = [150, 300];

export interface ReliefTile {
  name: string;
  id: string;
  source: string;
  sha256: string;
  stats: ReliefStats;
}

export interface ReliefReference {
  version: 1;
  dataset: string;
  licence: string;
  tiles: ReliefTile[];
}

const round = (v: number, k = 6) => Math.round(v * 10 ** k) / 10 ** k;

export function writeReference(tiles: ReliefTile[]): string {
  const ref: ReliefReference = {
    version: 1,
    dataset: "swissALTI3D, pas de 2 m (swisstopo, Office fédéral de topographie)",
    licence: "Données géographiques ouvertes de swisstopo (OGD) : usage libre avec mention de la source. Non distribuées : statistiques seulement.",
    tiles: tiles.map((t) => ({ ...t, stats: { ...t.stats, slope: { ...t.stats.slope, histogram: t.stats.slope.histogram.map((v) => round(v)) } } })),
  };
  writeFileSync(RELIEF_REFERENCE_PATH, `${JSON.stringify(ref, (_k, v: unknown) => (typeof v === "number" ? round(v) : v), 1)}\n`);
  return RELIEF_REFERENCE_PATH;
}

export function loadReference(): ReliefReference {
  return JSON.parse(readFileSync(RELIEF_REFERENCE_PATH, "utf8")) as ReliefReference;
}

export const RELIEF_REFERENCE: ReliefReference = loadReference();

export interface ReliefThresholds {
  classTiles: string[];
  medianHistogram: number[];
  slopeW1MaxDeg: number;
  drainageRangePerKm: [number, number];
  nyquistRatioMax: number;
  axisExcessMax: number;
}

export function reliefThresholds(ref: ReliefReference): ReliefThresholds {
  const inClass = ref.tiles.filter((t) => t.stats.reliefM >= RELIEF_CLASS_M[0] && t.stats.reliefM <= RELIEF_CLASS_M[1]);
  if (inClass.length < 3) throw new Error("référence de relief : moins de trois tuiles dans la classe du banc");
  const loo = inClass.map((t) => slopeWasserstein(t.stats.slope.histogram, medianHistogram(inClass.filter((o) => o !== t).map((o) => o.stats.slope.histogram))));
  const dd = inClass.map((t) => t.stats.drainage.densityPerKm);
  return {
    classTiles: inClass.map((t) => t.name),
    medianHistogram: medianHistogram(inClass.map((t) => t.stats.slope.histogram)),
    slopeW1MaxDeg: Math.max(...loo),
    drainageRangePerKm: [Math.min(...dd), Math.max(...dd)],
    nyquistRatioMax: Math.max(...ref.tiles.map((t) => t.stats.grid.nyquistRatio)),
    axisExcessMax: Math.max(...ref.tiles.map((t) => t.stats.grid.axisExcess)),
  };
}

export interface ReliefCheck {
  thresholds: ReliefThresholds;
  slopeW1Deg: number;
  passed: { slope: boolean; drainage: boolean; nyquist: boolean; axis: boolean };
}

export function checkRelief(stats: ReliefStats, ref: ReliefReference): ReliefCheck {
  const th = reliefThresholds(ref);
  const w1 = slopeWasserstein(stats.slope.histogram, th.medianHistogram);
  const dd = stats.drainage.densityPerKm;
  return {
    thresholds: th,
    slopeW1Deg: w1,
    passed: {
      slope: w1 <= th.slopeW1MaxDeg,
      drainage: dd >= th.drainageRangePerKm[0] && dd <= th.drainageRangePerKm[1],
      nyquist: stats.grid.nyquistRatio <= th.nyquistRatioMax,
      axis: stats.grid.axisExcess <= th.axisExcessMax,
    },
  };
}

const n = (v: number, k = 2) => v.toFixed(k).replace(".", ",");
export function reliefReport(s: ReliefStats, c: ReliefCheck): string {
  const ok = (b: boolean) => (b ? "oui" : "**non**");
  const th = c.thresholds;
  return [
    `Relief du banc (pentes et drainage au pas de ${n(s.spacingM, 0)} m, grille au pas natif) — classe de référence : ${th.classTiles.join(", ")}.`,
    "",
    "| Critère | Mesure | Seuil | Au seuil |",
    "|---|---|---|---|",
    `| Pentes : distance de Wasserstein à la médiane réelle | ${n(c.slopeW1Deg)}° (moyenne ${n(s.slope.meanDeg, 1)}°, p10 ${n(s.slope.p10Deg, 1)}°, p90 ${n(s.slope.p90Deg, 1)}°, replats ${n(100 * s.slope.flatShare, 1)} %, > 35° ${n(100 * s.slope.steepShare, 1)} %) | ≤ ${n(th.slopeW1MaxDeg)}° | ${ok(c.passed.slope)} |`,
    `| Densité de drainage (chenaux ≥ ${s.drainage.thresholdM2 / 10_000} ha) | ${n(s.drainage.densityPerKm)} km/km² | ${n(th.drainageRangePerKm[0])} à ${n(th.drainageRangePerKm[1])} | ${ok(c.passed.drainage)} |`,
    `| Laplacien : remontée à la fréquence de la maille | ${n(s.grid.nyquistRatio, 3)} | ≤ ${n(th.nyquistRatioMax, 3)} | ${ok(c.passed.nyquist)} |`,
    `| Laplacien : énergie dans les axes de la grille | ${n(s.grid.axisExcess, 3)} | ≤ ${n(th.axisExcessMax, 3)} | ${ok(c.passed.axis)} |`,
    "",
  ].join("\n");
}
