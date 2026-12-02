/**
 * Mesures d'écologie du banc (lot E1) : contrôles sur des semis dont la réponse est connue.
 */
import { describe, expect, it } from "vitest";
import { createRng } from "@terraloom/contracts";
import { PAIR_RADII_M, mannWhitney, patternStats } from "../scripts/bench/ecology";
import { ECOLOGY_THRESHOLDS, orientationLimit } from "../scripts/bench/ecology-criteria";

const S = 400;

function lattice(step: number, hex: boolean): { xs: Float64Array; zs: Float64Array } {
  const xs: number[] = [];
  const zs: number[] = [];
  const dz = hex ? (step * Math.sqrt(3)) / 2 : step;
  let row = 0;
  for (let z = -S / 2 + step / 2; z < S / 2; z += dz, row++)
    for (let x = -S / 2 + step / 2 + (hex && row % 2 ? step / 2 : 0); x < S / 2; x += step) {
      xs.push(x);
      zs.push(z);
    }
  return { xs: Float64Array.from(xs), zs: Float64Array.from(zs) };
}

function poisson(n: number, seed: number): { xs: Float64Array; zs: Float64Array } {
  const rng = createRng(seed);
  return { xs: Float64Array.from({ length: n }, () => -S / 2 + rng() * S), zs: Float64Array.from({ length: n }, () => -S / 2 + rng() * S) };
}

/** Semis agrégé (Thomas) : semenciers au hasard, descendants à ± 4 m. */
function thomas(parents: number, perParent: number, seed: number): { xs: Float64Array; zs: Float64Array } {
  const rng = createRng(seed);
  const xs: number[] = [];
  const zs: number[] = [];
  for (let p = 0; p < parents; p++) {
    const px = -S / 2 + 20 + rng() * (S - 40);
    const pz = -S / 2 + 20 + rng() * (S - 40);
    for (let k = 0; k < perParent; k++) {
      xs.push(px + (rng() + rng() + rng() - 1.5) * 8);
      zs.push(pz + (rng() + rng() + rng() - 1.5) * 8);
    }
  }
  return { xs: Float64Array.from(xs), zs: Float64Array.from(zs) };
}

describe("banc — mesures d'écologie", () => {
  it("Clark-Evans : ≈ 2 en grille carrée, ≈ 2,15 en réseau hexagonal, ≈ 1 au hasard, < 1 agrégé", () => {
    const sq = lattice(8, false);
    const hx = lattice(8, true);
    expect(patternStats(sq.xs, sq.zs, S * S, S).clarkEvansR).toBeGreaterThan(1.85);
    expect(patternStats(hx.xs, hx.zs, S * S, S).clarkEvansR).toBeGreaterThan(2.0);
    const r = patternStats(...Object.values(poisson(2000, 7)) as [Float64Array, Float64Array], S * S, S);
    expect(Math.abs(r.clarkEvansR - 1)).toBeLessThan(0.06);
    const t = thomas(60, 20, 3);
    expect(patternStats(t.xs, t.zs, S * S, S).clarkEvansR).toBeLessThan(0.7);
  });

  it("orientation des voisins : une grille la concentre, le hasard non", () => {
    const sq = lattice(8, false);
    const hx = lattice(8, true);
    // grille carrée légèrement perturbée : le plus proche voisin reste sur un axe
    const rng = createRng(5);
    const jx = sq.xs.map((v) => v + (rng() - 0.5) * 0.5);
    const jz = sq.zs.map((v) => v + (rng() - 0.5) * 0.5);
    expect(patternStats(jx, jz, S * S, S).orientation4).toBeGreaterThan(0.8);
    const hj = { xs: hx.xs.map((v) => v + (rng() - 0.5) * 0.5), zs: hx.zs.map((v) => v + (rng() - 0.5) * 0.5) };
    expect(patternStats(hj.xs, hj.zs, S * S, S).orientation6).toBeGreaterThan(0.8);
    const p = poisson(2000, 9);
    const st = patternStats(p.xs, p.zs, S * S, S);
    expect(Math.max(st.orientation4, st.orientation6)).toBeLessThan(orientationLimit(2000));
  });

  it("corrélation de paires : ≈ 1 au hasard, > 1 aux échelles des agrégats, z de K positif", () => {
    const p = poisson(3000, 11);
    const sp = patternStats(p.xs, p.zs, S * S, S);
    const k10 = PAIR_RADII_M.indexOf(10);
    for (let k = k10; k < PAIR_RADII_M.length; k++) expect(Math.abs((sp.pairCorrelation[k] as number) - 1)).toBeLessThan(0.15);
    const t = thomas(60, 20, 13);
    const st = patternStats(t.xs, t.zs, S * S, S);
    expect(st.pairCorrelation[PAIR_RADII_M.indexOf(4)]).toBeGreaterThan(ECOLOGY_THRESHOLDS.aggregation.gMin * 3);
    expect(st.kZ[PAIR_RADII_M.indexOf(10)]).toBeGreaterThan(10);
  });

  it("Mann-Whitney : AUC et z connus", () => {
    expect(mannWhitney([1, 2, 3], [4, 5, 6])).toEqual({ auc: 0, z: expect.any(Number) });
    expect(mannWhitney([4, 5, 6], [1, 2, 3]).auc).toBe(1);
    const same = mannWhitney([1, 2, 3, 4], [1, 2, 3, 4]);
    expect(same.auc).toBe(0.5);
    expect(same.z).toBe(0);
    const rng = createRng(1);
    const a = Array.from({ length: 400 }, () => rng() + 0.2);
    const b = Array.from({ length: 400 }, () => rng());
    const t = mannWhitney(a, b);
    expect(t.auc).toBeGreaterThan(0.6);
    expect(t.z).toBeGreaterThan(ECOLOGY_THRESHOLDS.milieu.zMin);
  });
});
