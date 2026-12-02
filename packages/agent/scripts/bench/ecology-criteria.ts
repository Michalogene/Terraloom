/**
 * Seuils des critères d'écologie (ARCHITECTURE.md §0.1, lot E1, décision D-027).
 *
 * Pas de relevé de tiges réel distribuable dans le dépôt : les seuils viennent de la théorie des semis de
 * points et de la littérature forestière, comme le seuil de répétition provisoire (D-025) :
 *  - Clark-Evans R : 1 au hasard, 2,0 en grille carrée, 2,15 en réseau hexagonal ; les peuplements naturels
 *    publiés vont d'environ 0,5 (agrégés) à 1,6 (pin d'Alep le plus régulier) ; plantations ≥ 1,7 environ ;
 *  - « pas uniforme » : un semis naturel montre des agrégats au-delà de la distance d'inhibition, g(r) > 1
 *    entre 8 et 30 m ; un bruit bleu ou une grille n'en montrent pas (g ≤ 1) ;
 *  - « pas de grille » : orientation des plus proches voisins sans harmonique 4θ ni 6θ (vecteur moyen < 0,1 ;
 *    un réseau carré ou hexagonal approche 1) ;
 *  - clairières : part en trouée de 5 à 35 % (17,7 % dans une vieille chênaie-hêtraie de l'Ohio, méthode de
 *    Runkle ; 3 à 20 % dans les vieilles forêts tempérées), au moins trois clairières de 400 m² ;
 *  - espèce ↔ milieu : test de Mann-Whitney contre le milieu disponible, |z| ≥ 3,29 (p < 0,001 bilatéral) et
 *    effet |AUC − 0,5| ≥ 0,06 sur au moins un axe, pour chaque espèce mesurée ; et, entre deux espèces d'une
 *    même strate qui déclarent des optimums nettement différents sur un axe, les médianes mesurées sont dans
 *    le même ordre que les optimums.
 */
import type { CatalogSnapshot, ScatterEcology } from "@terraloom/contracts";
import { ECO_AXES, PAIR_RADII_M, type EcoAxis, type EcologyStats, type SpeciesStats } from "./ecology";

export const ECOLOGY_THRESHOLDS = {
  clarkEvans: [0.5, 1.6] as const,
  aggregation: { rMinM: 12, rMaxM: 40, gMin: 1.15 },
  orientationMax: 0.1,
  gapShare: [0.05, 0.35] as const,
  clearingsMin: 3,
  milieu: { zMin: 3.29, effectMin: 0.06 },
  /** Écart d'optimums (en part de la plus grande tolérance) au-delà duquel l'ordre des médianes est exigé. */
  orderGap: 0.25,
};

export interface SpeciesCheck {
  assetId: string;
  clarkEvans: boolean;
  aggregated: boolean;
  noGrid: boolean;
  milieu: boolean;
  /** Axes significatifs. */
  significant: EcoAxis[];
  /** g(r) maximal entre 8 et 30 m. */
  gMax: number;
}

export interface EcologyCheck {
  species: SpeciesCheck[];
  canopy: { gapShare: boolean; clearings: boolean };
  /** Paires d'espèces dont l'ordre des médianes contredit les optimums déclarés. */
  orderViolations: string[];
  passed: boolean;
}

/** Écologie déclarée par le catalogue pour un asset : première couche écologique qui le désigne ou le sélectionne par tags. */
export function declaredEcology(catalog: CatalogSnapshot, assetId: string): ScatterEcology | null {
  const asset = catalog.assets.find((a) => a.id === assetId);
  for (const b of catalog.biomes)
    for (const l of b.scatterLayers) {
      if (!l.ecology) continue;
      if (l.assetIds.includes(assetId)) return l.ecology;
      if (asset && l.assetTags.length > 0 && l.assetTags.every((t) => asset.tags.includes(t)) && (asset.biomes.length === 0 || asset.biomes.includes(b.id))) return l.ecology;
    }
  return null;
}

/**
 * Orientation maximale admise : 0,1, ou la valeur critique du test de Rayleigh à p = 1e-6 pour n voisins
 * (n R² < 13,8) si elle est plus grande (petits effectifs).
 */
export function orientationLimit(n: number): number {
  return Math.max(ECOLOGY_THRESHOLDS.orientationMax, Math.sqrt(13.8 / Math.max(1, n)));
}

function gMaxOf(s: SpeciesStats): number {
  const { rMinM, rMaxM } = ECOLOGY_THRESHOLDS.aggregation;
  let g = -Infinity;
  PAIR_RADII_M.forEach((r, k) => {
    const r0 = k === 0 ? 0 : (PAIR_RADII_M[k - 1] as number);
    if (r0 >= rMinM && r <= rMaxM) g = Math.max(g, s.pairCorrelation[k] as number);
  });
  return g;
}

export function checkEcology(stats: EcologyStats, catalog: CatalogSnapshot): EcologyCheck {
  const T = ECOLOGY_THRESHOLDS;
  const species: SpeciesCheck[] = stats.species.map((s) => {
    const significant = ECO_AXES.filter((a) => Math.abs(s.axes[a].z) >= T.milieu.zMin && Math.abs(s.axes[a].auc - 0.5) >= T.milieu.effectMin);
    const gMax = gMaxOf(s);
    const tree = s.stratum === "tree";
    return {
      assetId: s.assetId,
      clarkEvans: !tree || (s.clarkEvansR >= T.clarkEvans[0] && s.clarkEvansR <= T.clarkEvans[1]),
      aggregated: !tree || gMax >= T.aggregation.gMin,
      noGrid: Math.max(s.orientation4, s.orientation6) < orientationLimit(s.n),
      milieu: significant.length > 0,
      significant,
      gMax,
    };
  });
  const orderViolations: string[] = [];
  for (let i = 0; i < stats.species.length; i++)
    for (let j = i + 1; j < stats.species.length; j++) {
      const a = stats.species[i] as SpeciesStats;
      const b = stats.species[j] as SpeciesStats;
      if (a.stratum !== b.stratum) continue;
      const ea = declaredEcology(catalog, a.assetId);
      const eb = declaredEcology(catalog, b.assetId);
      if (!ea || !eb) continue;
      for (const axis of ECO_AXES) {
        const na = ea.niche[axis];
        const nb = eb.niche[axis];
        if (!na || !nb) continue;
        if (Math.abs(na.optimum - nb.optimum) < T.orderGap * Math.max(na.tolerance, nb.tolerance)) continue;
        const want = Math.sign(na.optimum - nb.optimum);
        const got = Math.sign(a.axes[axis].median - b.axes[axis].median);
        if (got !== want) orderViolations.push(`${a.assetId} / ${b.assetId} : ${axis}`);
      }
    }
  const canopy = {
    gapShare: stats.canopy.gapShare >= T.gapShare[0] && stats.canopy.gapShare <= T.gapShare[1],
    clearings: stats.canopy.clearings >= T.clearingsMin,
  };
  const passed = species.every((s) => s.clarkEvans && s.aggregated && s.noGrid && s.milieu) && canopy.gapShare && canopy.clearings && orderViolations.length === 0;
  return { species, canopy, orderViolations, passed };
}

const n = (v: number, k = 2) => (Number.isFinite(v) ? v.toFixed(k).replace(".", ",") : "—");
const AXIS_FR: Record<EcoAxis, string> = { moisture: "humidité", slopeDeg: "pente", altitude: "altitude", light: "lumière" };

export function ecologyReport(s: EcologyStats, c: EcologyCheck): string {
  const ok = (b: boolean) => (b ? "oui" : "**non**");
  const T = ECOLOGY_THRESHOLDS;
  const lines = [
    `Écologie du banc — ${n(s.areaHa, 1)} ha de terres analysées, ${s.canopy.n} arbres.`,
    "",
    "| Espèce | n | /ha | R de Clark-Evans | g max | orientation 4θ / 6θ | milieu (z, AUC) | Au seuil |",
    "|---|---|---|---|---|---|---|---|",
  ];
  for (const sp of s.species) {
    const k = c.species.find((x) => x.assetId === sp.assetId) as SpeciesCheck;
    const axes = ECO_AXES.map((a) => `${AXIS_FR[a]} ${n(sp.axes[a].z, 1)} (${n(sp.axes[a].auc)})${k.significant.includes(a) ? " ✓" : ""}`).join(" ; ");
    lines.push(
      `| ${sp.assetId} | ${sp.n} | ${n(sp.densityPerHa, 1)} | ${n(sp.clarkEvansR)} | ${n(k.gMax)} | ${n(sp.orientation4, 3)} / ${n(sp.orientation6, 3)} | ${axes} | ${ok(k.clarkEvans && k.aggregated && k.noGrid && k.milieu)} |`,
    );
  }
  lines.push(
    "",
    `Seuils : R de ${n(T.clarkEvans[0])} à ${n(T.clarkEvans[1])} (arbres) ; g max ≥ ${n(T.aggregation.gMin)} entre ${T.aggregation.rMinM} et ${T.aggregation.rMaxM} m (arbres) ; orientation < ${n(T.orientationMax)} ; milieu |z| ≥ ${n(T.milieu.zMin)} et |AUC − 0,5| ≥ ${n(T.milieu.effectMin)} sur un axe au moins.`,
    "",
    `Canopée : R ${n(s.canopy.clarkEvansR)} ; trouées ${n(100 * s.canopy.gapShare, 1)} % (${n(100 * T.gapShare[0], 0)} à ${n(100 * T.gapShare[1], 0)} %) ${ok(c.canopy.gapShare)} ; ${s.canopy.clearings} clairières ≥ 400 m² (≥ ${T.clearingsMin}) ${ok(c.canopy.clearings)}, les plus grandes : ${s.canopy.clearingAreasM2
      .slice(0, 5)
      .map((a) => `${Math.round(a)} m²`)
      .join(", ")}.`,
    `g(r) de la canopée : ${s.canopy.pairCorrelation.map((g, k) => `${PAIR_RADII_M[k]} m ${n(g)}`).join(" · ")}.`,
    `Ordre des optimums déclarés : ${c.orderViolations.length === 0 ? "respecté" : `**contredit** (${c.orderViolations.join(" ; ")})`}.`,
    "",
    `Résultat : ${c.passed ? "au seuil" : "**hors seuil**"}.`,
    "",
  );
  return lines.join("\n");
}
