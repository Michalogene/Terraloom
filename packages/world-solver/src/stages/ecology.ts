/**
 * Écologie des espèces [lot E1, ARCHITECTURE.md §0.1 et §3.1, décisions D-027 à D-030] : le milieu, la niche,
 * le peuplement (trouées, clairières, lisières) et le recrutement par dispersion des graines. La dispersion
 * (`scatter.ts`) s'en sert pour les couches qui déclarent une `ecology`.
 *
 * Milieu, sur une grille de cellules de `ENV_CELL_M` (au moins) :
 *  - humidité 0..1 = ½ humidité du climat local (biomes) + ½ TWI ramené à 0..1 (6 → 13) ;
 *  - pente (°) ;
 *  - altitude relative 0..1 = ½ position dans la carte + ½ position topographique (écart à la moyenne sur
 *    ≈ 100 m, ramené par un dixième de la dénivelée) ;
 *  - exposition 0..1 : éclairement direct d'un soleil de saison de végétation (midi, déclinaison + 12°) sur le
 *    versant, ⅓ de diffus ;
 *  - peuplement P 0..1 : 1 en forêt, 0 dans les trouées (modèle booléen de disques aux bords irréguliers, part
 *    de surface `stand.gapShare`), dans les clairières du blueprint, sur la roche à nu et dans l'eau ;
 *  - fermeture du couvert : P lissé sur ≈ 12 m. La lumière du sol de canopée vaut exposition × (1 − 0,75 ×
 *    fermeture) : sombre sous la futaie, claire en lisière et dans les trouées. Pour la strate arbustive, la
 *    fermeture est l'ombre des houppiers réellement posés.
 *
 * Aptitude d'une espèce : produit, sur les axes déclarés, d'une cloche (1 − t²)², t = (v − optimum) / tolérance.
 *
 * PUR et DÉTERMINISTE : PRNG et bruit des contrats, boucles dans l'ordre des indices, aucune fonction
 * transcendante hors du TWI (déjà calculé par les biomes) ; gaussiennes par somme de quatre uniformes.
 */
import { deriveSeed, createRng, type BiomeRule, type MapBlueprint, type NicheAxis, type ScatterEcology, type Vec2 } from "@terraloom/contracts";
import { Field2D } from "../core/field";
import { createFbm, type Noise2D } from "../core/noise";
import type { BiomeStageResult } from "./biomes";
import { negLog1m } from "./scatter";
import { clamp, smoothstep } from "./terrain";

/** Pas minimal de la grille du milieu (m). */
export const ENV_CELL_M = 4;
/** Rayon de la fermeture du couvert (m). */
export const CLOSURE_RADIUS_M = 16;
/** Atténuation de la lumière sous un couvert fermé. */
export const CLOSURE_SHADE = 0.75;
/** Rampe du TWI vers l'humidité 0..1. */
const TWI_RAMP: readonly [number, number] = [6, 13];
/** Rayon de la position topographique (m). */
const TPI_RADIUS_M = 96;
/** Déclinaison ajoutée au soleil de midi pour la saison de végétation (°). */
const SEASON_DECLINATION_DEG = 12;
/** Irrégularité du bord des trouées (part du rayon) et longueur d'onde du bruit (m). */
const GAP_EDGE_NOISE = 0.35;
const GAP_NOISE_WAVELENGTH_M = 22;
/** Roche à nu qui interdit la canopée (rampe). */
const ROCK_RAMP: readonly [number, number] = [0.3, 0.7];
/** Distance à l'eau libre en deçà de laquelle le couvert s'ouvre (rampe, m). */
const WATER_RAMP_M: readonly [number, number] = [2, 9];

/** Côté (en cellules) de la grille du milieu d'une carte de `sizeM` mètres. */
export function envResolution(sizeM: number): number {
  return Math.max(16, Math.min(1024, Math.round(sizeM / ENV_CELL_M)));
}

/** Cloche de niche (1 − t²)², nulle au-delà de la tolérance. */
export function nicheBell(v: number, axis: NicheAxis): number {
  const t = (v - axis.optimum) / axis.tolerance;
  if (t <= -1 || t >= 1) return 0;
  const u = 1 - t * t;
  return u * u;
}

export interface EcologyEnvironment {
  sizeM: number;
  n: number;
  cell: number;
  moisture: Field2D;
  slope: Field2D;
  altitude: Field2D;
  exposure: Field2D;
  /** Peuplement possible 0..1 (trouées, clairières, roche, eau). */
  stand: Field2D;
  /** Lumière du sol pour la canopée (exposition × ouverture du peuplement). */
  canopyLight: Field2D;
  /** Trouées tirées par biome (indice du biome, centre, rayon nominal), dans l'ordre du tirage [lot S1 : chablis]. */
  gaps: { biome: number; x: number; z: number; r: number }[];
}

export interface EcologyEnvironmentInput {
  blueprint: MapBlueprint;
  heights: Field2D;
  biomes: BiomeStageResult;
  /** Clairières du blueprint (centre monde, rayon m). */
  clearings: readonly { center: Vec2; radiusM: number }[];
  /** Ouvertures humaines 0..1 par cellule de la grille (chaussées, agglomérations), ou null. */
  openings: Float32Array | null;
  seed: number;
}

function gridField(n: number, sizeM: number): Field2D {
  const cell = sizeM / n;
  const half = sizeM / 2;
  return new Field2D(n, n, { originX: -half + cell / 2, originZ: -half + cell / 2, extentX: sizeM - cell, extentZ: sizeM - cell });
}

/** Trouées d'un biome : disques d'un modèle booléen dont la couverture vaut `gapShare`. */
function drawGaps(rule: BiomeRule, sizeM: number, seed: number): { x: number; z: number; r: number }[] {
  const st = rule.stand;
  if (!st || st.gapShare <= 0) return [];
  const [r0, r1] = st.gapRadiusM;
  const er2 = (r0 * r0 + r0 * r1 + r1 * r1) / 3;
  // couverture 1 − exp(−λ π E[r²]) = gapShare ; les bords irréguliers gardent la même aire moyenne
  const lambda = negLog1m(st.gapShare) / (Math.PI * er2);
  const rng = createRng(deriveSeed(seed, `gaps/${rule.id}`));
  const count = Math.floor(lambda * sizeM * sizeM + rng());
  const half = sizeM / 2;
  const out: { x: number; z: number; r: number }[] = [];
  for (let k = 0; k < count; k++) out.push({ x: -half + rng() * sizeM, z: -half + rng() * sizeM, r: r0 + (r1 - r0) * rng() });
  return out;
}

export function buildEcologyEnvironment(input: EcologyEnvironmentInput): EcologyEnvironment {
  const { blueprint, heights, biomes } = input;
  const S = heights.extentX;
  const half = S / 2;
  const n = envResolution(S);
  const cell = S / n;
  const moisture = gridField(n, S);
  const slope = gridField(n, S);
  const altitude = gridField(n, S);
  const exposure = gridField(n, S);
  const stand = gridField(n, S);
  const height = gridField(n, S);

  const [hMin, hMax] = heights.minMax();
  const span = Math.max(1, hMax - hMin);
  const lat = blueprint.lighting.latitudeDeg;
  const elevDeg = clamp(90 - Math.abs(lat) + SEASON_DECLINATION_DEG, 5, 90);
  // sin et cos de la hauteur du soleil par série de Taylor (degrés entiers ou non : déterministe)
  const e = (elevDeg * Math.PI) / 180;
  const sy = sinSeries(e);
  const sh = cosSeries(e) * (lat >= 0 ? 1 : -1); // soleil vers +Z (Sud) dans l'hémisphère Nord
  const twi = biomes.twi;
  for (let r = 0; r < n; r++) {
    const z = -half + (r + 0.5) * cell;
    for (let c = 0; c < n; c++) {
      const x = -half + (c + 0.5) * cell;
      const i = r * n + c;
      const h = heights.sample(x, z);
      height.data[i] = h;
      const m = biomes.moisture.sample(x, z);
      const w = twi ? smoothstep(TWI_RAMP[0], TWI_RAMP[1], twi.sample(x, z)) : m;
      moisture.data[i] = clamp(0.5 * m + 0.5 * w, 0, 1);
      const [gx, gz] = heights.gradient(x, z);
      slope.data[i] = heights.slopeDeg(x, z);
      const nl = Math.sqrt(1 + gx * gx + gz * gz);
      const cos = Math.max(0, (sy - gz * sh) / nl);
      exposure.data[i] = clamp(0.35 + 0.65 * (cos / sy), 0, 1);
    }
  }
  // altitude relative : carte entière et position topographique
  const tpiRadius = Math.max(1, Math.round(TPI_RADIUS_M / cell / 2));
  const mean = height.blur(tpiRadius, 2);
  const tpiScale = Math.max(5, 0.1 * span);
  for (let i = 0; i < n * n; i++) {
    const h = height.data[i] as number;
    const tpi = clamp(0.5 + (h - (mean.data[i] as number)) / (2 * tpiScale), 0, 1);
    altitude.data[i] = 0.5 * ((h - hMin) / span) + 0.5 * tpi;
  }

  // peuplement : trouées des biomes, clairières du blueprint, roche, eau
  const B = biomes.biomeIds.length;
  const gapNoise: Noise2D = createFbm(deriveSeed(input.seed, "gaps/edge"), { frequency: 1 / GAP_NOISE_WAVELENGTH_M, octaves: 2, gain: 0.5 });
  const open = new Float32Array(n * n); // ouverture 0..1 (max des trouées pondérées par le biome)
  const disk = (x: number, z: number, R: number, weightOf: (i: number) => number) => {
    const reach = R * (1 + GAP_EDGE_NOISE) + cell;
    const c0 = clamp(Math.floor((x - reach + half) / cell), 0, n - 1);
    const c1 = clamp(Math.floor((x + reach + half) / cell), 0, n - 1);
    const r0 = clamp(Math.floor((z - reach + half) / cell), 0, n - 1);
    const r1 = clamp(Math.floor((z + reach + half) / cell), 0, n - 1);
    for (let r = r0; r <= r1; r++) {
      const cz = -half + (r + 0.5) * cell;
      for (let c = c0; c <= c1; c++) {
        const cx = -half + (c + 0.5) * cell;
        const d = Math.sqrt((cx - x) * (cx - x) + (cz - z) * (cz - z));
        const edge = R * (1 + GAP_EDGE_NOISE * gapNoise(cx, cz));
        const v = (1 - smoothstep(0.7 * edge, edge, d)) * weightOf(r * n + c);
        const i = r * n + c;
        if (v > (open[i] as number)) open[i] = v;
      }
    }
  };
  const gaps: EcologyEnvironment["gaps"] = [];
  biomes.biomes.forEach((pb, b) => {
    for (const gp of drawGaps(pb.rule, S, input.seed)) {
      gaps.push({ biome: b, x: gp.x, z: gp.z, r: gp.r });
      disk(gp.x, gp.z, gp.r, (i) => {
        const r = Math.floor(i / n);
        const c = i - r * n;
        // poids doux du biome au centre de la cellule (texels du splat)
        const sn = biomes.splatResolution;
        const tc = clamp(Math.floor(((c + 0.5) / n) * sn), 0, sn - 1);
        const tr = clamp(Math.floor(((r + 0.5) / n) * sn), 0, sn - 1);
        return biomes.biomeWeights[(tr * sn + tc) * B + b] as number;
      });
    }
  });
  for (const cl of input.clearings) disk(cl.center[0], cl.center[1], cl.radiusM, () => 1);
  for (let r = 0; r < n; r++) {
    const z = -half + (r + 0.5) * cell;
    for (let c = 0; c < n; c++) {
      const x = -half + (c + 0.5) * cell;
      const i = r * n + c;
      const rock = 1 - smoothstep(ROCK_RAMP[0], ROCK_RAMP[1], biomes.rock.sample(x, z));
      const water = smoothstep(WATER_RAMP_M[0], WATER_RAMP_M[1], biomes.waterDistance.sample(x, z));
      const human = input.openings ? (input.openings[i] as number) : 1;
      stand.data[i] = (1 - (open[i] as number)) * rock * water * human;
    }
  }
  const closure = stand.blur(Math.max(1, Math.round(CLOSURE_RADIUS_M / cell / 2)), 2);
  const canopyLight = gridField(n, S);
  for (let i = 0; i < n * n; i++) canopyLight.data[i] = (exposure.data[i] as number) * (1 - CLOSURE_SHADE * clamp(closure.data[i] as number, 0, 1));
  return { sizeM: S, n, cell, moisture, slope, altitude, exposure, stand, canopyLight, gaps };
}

/** Lumière de la strate arbustive : exposition × (1 − atténuation × ombre des houppiers posés). */
export function shrubLight(env: EcologyEnvironment, shade: Float32Array): Field2D {
  const out = gridField(env.n, env.sizeM);
  for (let i = 0; i < env.n * env.n; i++) out.data[i] = (env.exposure.data[i] as number) * (1 - CLOSURE_SHADE * clamp(shade[i] as number, 0, 1));
  return out;
}

/** Aptitude 0..1 d'une espèce en (x, z) sous une lumière donnée. */
export function suitability(eco: ScatterEcology, env: EcologyEnvironment, light: Field2D, x: number, z: number): number {
  const nc = eco.niche;
  let s = 1;
  if (nc.moisture) s *= nicheBell(env.moisture.sample(x, z), nc.moisture);
  if (s > 0 && nc.slopeDeg) s *= nicheBell(env.slope.sample(x, z), nc.slopeDeg);
  if (s > 0 && nc.altitude) s *= nicheBell(env.altitude.sample(x, z), nc.altitude);
  if (s > 0 && nc.light) s *= nicheBell(light.sample(x, z), nc.light);
  return s;
}

/** Facteur de peuplement d'une strate : la canopée suit P, la strate arbustive pousse aussi dans les trouées. */
export function standFactor(eco: ScatterEcology, env: EcologyEnvironment, x: number, z: number): number {
  return eco.stratum === "canopy" ? clamp(env.stand.sample(x, z), 0, 1) : 1;
}

/** Variable presque normale centrée réduite : somme de quatre uniformes (Irwin-Hall), sans transcendante. */
export function gauss(rng: () => number): number {
  return (rng() + rng() + rng() + rng() - 2) * 1.7320508075688772;
}

export function sinSeries(x: number): number {
  let term = x;
  let sum = x;
  for (let k = 1; k < 12; k++) {
    term *= (-x * x) / ((2 * k) * (2 * k + 1));
    sum += term;
  }
  return sum;
}
export function cosSeries(x: number): number {
  let term = 1;
  let sum = 1;
  for (let k = 1; k < 12; k++) {
    term *= (-x * x) / ((2 * k - 1) * (2 * k));
    sum += term;
  }
  return sum;
}
