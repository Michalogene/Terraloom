/**
 * Débris naturels [lot S1, ARCHITECTURE.md §0.1 et §3.1, décisions D-033 à D-036] : rochers et bois mort liés au
 * relief (érosion thermique, roche en place) et au peuplement (trouées, mortalité). La dispersion (`scatter.ts`) s'en
 * sert pour les couches qui déclarent `debris` : ce module fournit la densité de chaque origine, la taille, la pose
 * au repos et l'état de surface (mousse, altération, humidité) de chaque individu.
 *
 * Origines (`ScatterDebris.origin`) :
 *  - `scree` : densité ∝ épaisseur des éboulis (3 cm → 30 cm) ; la chute trie les blocs : la taille croît du haut du
 *    talus (raide, ≥ 38°) à son pied (≤ 20°), en part `sorting`, le reste au hasard ;
 *  - `rockfall` : aval des parois (roche en place lissée sur ≈ 16 m), là où la pente retombe sous le talus (30 → 42°),
 *    hors de la paroi elle-même ; les plus gros blocs de la couche ;
 *  - `blockfield` : substrat affleurant : bosses (relief au-dessus de sa moyenne sur ≈ 12 m) et roche peu couverte,
 *    pentes de 6 à 42°, en amas (bruit de bosquets de la couche) ;
 *  - `windthrow` : dans chaque trouée du biome, `densityPerHa` arbres tombés par hectare de trouée, couchés dans le
 *    sens d'une tempête dominante (une par monde, ± 20° par trouée, ± 12° par arbre), ramenés vers l'aval sur les
 *    pentes ; à la base, la galette de racines arrachée (tag `rootplate`) ou la souche cassée (tag `stump`) ;
 *  - `mortality` : densité ∝ fermeture du couvert d'après les arbres posés (ombre 0,35 → 0,85) × peuplement ; troncs
 *    vers l'aval sur les pentes, au hasard ailleurs.
 *
 * Pose au repos :
 *  - rocher : lacet au hasard, inclinaison aléatoire (≈ 8° éboulis et chutes, 5° ailleurs), alignement sur la pente
 *    de l'asset, enfoui de `burial` × sa hauteur (plus enfoui s'il est plus ancien) ;
 *  - tronc couché : axe le long de la direction de chute ; il repose sur l'enveloppe SUPÉRIEURE du profil du sol sous
 *    lui (neuf échantillons) : il porte sur les bosses et enjambe les creux, sans jamais traverser le sol ; puis il
 *    s'enfonce de `burial` × son diamètre (litière, bois décomposé). Rotation par sa base orthonormée (racines
 *    carrées seulement).
 *
 * État de surface (contrats 2.6.0, `INSTANCE_SURFACE_LAYOUT`) : humidité m du milieu (E1), lumière au sol ℓ, âge d :
 *  - mousse des rochers = rampe(m, 0,1 → 0,45) × (0,25 + 0,75 (1 − ℓ)) × (0,3 + 0,7 d), divisée par deux sur
 *    l'éboulis mobile (m vaut ≈ 0,2 sur une bosse d'un climat moyen, 0,5 et plus dans un fond humide) ;
 *  - mousse du bois mort = rampe(m, 0,1 → 0,45) × (0,3 + 0,7 (1 − ℓ)) × lissé(d, 0,1 → 0,7) ;
 *  - altération = d ; humidité = m.
 *
 * PUR et DÉTERMINISTE : PRNG des contrats, champs parcourus dans l'ordre des indices, aucune fonction transcendante
 * (angles par séries de Taylor, quaternions par racines carrées).
 */
import { createRng, deriveSeed, type AssetManifest, type DebrisOrigin, type Quat, type ScatterDebris } from "@terraloom/contracts";
import { Field2D } from "../core/field";
import type { Yaw } from "../urban/building-grammar";
import type { BiomeStageResult } from "./biomes";
import { cosSeries, sinSeries, type EcologyEnvironment } from "./ecology";
import { clamp, smoothstep } from "./terrain";

// =====================================================================================
// constantes
// =====================================================================================

/** Épaisseur d'éboulis (m) : aucun bloc, puis densité pleine. */
export const SCREE_DEPTH_RAMP_M: readonly [number, number] = [0.03, 0.3];
/** Pente (°) du haut du talus (petits blocs) et de son pied (gros blocs). */
export const TALUS_TOP_DEG = 38;
export const TALUS_FOOT_DEG = 20;
/** Rayon (m) de l'aval des parois et rampe de la roche lissée qui le définit. */
const ROCKFALL_REACH_M = 16;
const ROCKFALL_RAMP: readonly [number, number] = [0.02, 0.2];
/** Pente (°) sous laquelle un bloc tombé s'arrête (rampe). */
const ROCKFALL_STOP_DEG: readonly [number, number] = [30, 42];
/** Substrat affleurant : rayon (m) de la moyenne du relief, rampe de la bosse (m), rampe de la roche lissée. */
const BLOCKFIELD_TPI_RADIUS_M = 12;
const BLOCKFIELD_TPI_RAMP_M: readonly [number, number] = [-0.2, 1.2];
const BLOCKFIELD_ROCK_RAMP: readonly [number, number] = [0.03, 0.3];
const BLOCKFIELD_SLOPE_DEG: readonly [number, number] = [6, 42];
/** Fermeture du couvert (ombre des arbres posés) qui fait la mortalité (rampe). */
const MORTALITY_SHADE_RAMP: readonly [number, number] = [0.35, 0.85];
/** Écarts angulaires (radians, écart type) : tempête par trouée, arbre par arbre. */
export const STORM_GAP_SPREAD = 0.35;
export const STORM_TREE_SPREAD = 0.21;
/** Pente (°) au-delà de laquelle un arbre tombe vers l'aval (rampe) et poids de l'aval. */
const DOWNHILL_RAMP_DEG: readonly [number, number] = [8, 25];
const DOWNHILL_WEIGHT = 1.5;
/** Inclinaison aléatoire d'un rocher (radians, écart type) selon son origine. */
export const TILT_TUMBLED = 0.14;
export const TILT_SETTLED = 0.09;
/** Échantillons du profil du sol sous un tronc couché. */
const LOG_SAMPLES = 9;
/** Humidité du milieu (E1) qui fait pousser la mousse (rampe). */
export const MOSS_MOISTURE_RAMP: readonly [number, number] = [0.1, 0.45];
/** Probabilité d'une galette de racines (sinon d'une souche cassée) au pied d'un arbre tombé. */
export const ROOTPLATE_SHARE = 0.55;
export const SNAPPED_STUMP_SHARE = 0.6;

// =====================================================================================
// champs des origines
// =====================================================================================

export interface DebrisFields {
  sizeM: number;
  /** Roche en place lissée sur ≈ 16 m (aval des parois). */
  rockReach: Field2D;
  /** Relief moins sa moyenne sur ≈ 12 m (m) : > 0 sur les bosses. */
  tpi: Field2D;
  /** Fermeture du couvert d'après les arbres posés (grille du milieu), calculée à la demande. */
  shade: Field2D | null;
}

/** Champs communs aux origines minérales (calculés une fois). */
export function buildDebrisFields(heights: Field2D, biomes: BiomeStageResult): DebrisFields {
  const d = heights.spacingX;
  const rockReach = biomes.rock.blur(Math.max(1, Math.round(ROCKFALL_REACH_M / d / 2)), 2);
  const mean = heights.blur(Math.max(1, Math.round(BLOCKFIELD_TPI_RADIUS_M / d / 2)), 2);
  const tpi = heights.like();
  for (let i = 0; i < tpi.data.length; i++) tpi.data[i] = (heights.data[i] as number) - (mean.data[i] as number);
  return { sizeM: heights.extentX, rockReach, tpi, shade: null };
}

/**
 * Facteur 0..1 d'une origine en (x, z) (multiplie la densité de la couche). `windthrow` n'en a pas : ses arbres
 * tombés sont tirés trouée par trouée.
 */
export function debrisFactor(origin: DebrisOrigin, f: DebrisFields, biomes: BiomeStageResult, env: EcologyEnvironment, slopeDeg: number, x: number, z: number): number {
  switch (origin) {
    case "scree":
      return smoothstep(SCREE_DEPTH_RAMP_M[0], SCREE_DEPTH_RAMP_M[1], biomes.scree.sample(x, z));
    case "rockfall": {
      const reach = smoothstep(ROCKFALL_RAMP[0], ROCKFALL_RAMP[1], f.rockReach.sample(x, z));
      if (!(reach > 0)) return 0;
      const stop = 1 - smoothstep(ROCKFALL_STOP_DEG[0], ROCKFALL_STOP_DEG[1], slopeDeg);
      return reach * stop * (1 - smoothstep(0.25, 0.6, biomes.rock.sample(x, z)));
    }
    case "blockfield": {
      const band = smoothstep(BLOCKFIELD_SLOPE_DEG[0] - 3, BLOCKFIELD_SLOPE_DEG[0] + 3, slopeDeg) * (1 - smoothstep(BLOCKFIELD_SLOPE_DEG[1] - 3, BLOCKFIELD_SLOPE_DEG[1] + 3, slopeDeg));
      if (!(band > 0)) return 0;
      const bump = smoothstep(BLOCKFIELD_TPI_RAMP_M[0], BLOCKFIELD_TPI_RAMP_M[1], f.tpi.sample(x, z));
      const rock = smoothstep(BLOCKFIELD_ROCK_RAMP[0], BLOCKFIELD_ROCK_RAMP[1], f.rockReach.sample(x, z));
      return band * clamp(0.65 * bump + 0.35 * rock, 0, 1) * (1 - smoothstep(0.1, 0.5, biomes.scree.sample(x, z)));
    }
    case "mortality": {
      if (!f.shade) return 0;
      return smoothstep(MORTALITY_SHADE_RAMP[0], MORTALITY_SHADE_RAMP[1], f.shade.sample(x, z)) * clamp(env.stand.sample(x, z), 0, 1);
    }
    case "windthrow":
      return 0;
  }
}

/** Quantile de taille 0..1 d'un individu : position sur le talus pour les éboulis triés, hasard sinon. */
export function sizeQuantile(debris: ScatterDebris, slopeDeg: number, u: number, v: number): number {
  switch (debris.origin) {
    case "scree": {
      const t = clamp((TALUS_TOP_DEG - slopeDeg) / (TALUS_TOP_DEG - TALUS_FOOT_DEG), 0, 1);
      const sorted = clamp(t + 0.18 * (v - 0.5), 0, 1);
      return clamp(debris.sorting * sorted + (1 - debris.sorting) * u, 0, 1);
    }
    case "rockfall":
      return clamp(0.5 + 0.5 * (debris.sorting * Math.max(u, v) + (1 - debris.sorting) * u), 0, 1);
    default:
      return u;
  }
}

/** Âge (décomposition, altération) tiré dans l'intervalle de la couche. */
export function drawDecay(debris: ScatterDebris, u: number): number {
  return debris.decay[0] + (debris.decay[1] - debris.decay[0]) * u;
}

/** Part enfouie : plus un débris est ancien, plus il est enfoncé. */
export function burialShare(debris: ScatterDebris, decay: number, u: number): number {
  const [b0, b1] = debris.burial;
  const span = Math.max(1e-6, debris.decay[1] - debris.decay[0]);
  const age = clamp((decay - debris.decay[0]) / span, 0, 1);
  return b0 + (b1 - b0) * clamp(0.5 * u + 0.5 * age, 0, 1);
}

/** Bois mort ? (sinon minéral) : d'après l'origine. */
export function isWoodOrigin(origin: DebrisOrigin): boolean {
  return origin === "windthrow" || origin === "mortality";
}

/**
 * État de surface (octets RGBA de `INSTANCE_SURFACE_LAYOUT`) : mousse, altération, humidité, 0.
 * `light` : lumière au sol 0..1 ; `moisture` : humidité du milieu 0..1.
 */
export function surfaceOf(origin: DebrisOrigin, moisture: number, light: number, decay: number): [number, number, number, number] {
  let moss: number;
  if (isWoodOrigin(origin)) {
    moss = smoothstep(MOSS_MOISTURE_RAMP[0], MOSS_MOISTURE_RAMP[1], moisture) * (0.3 + 0.7 * (1 - light)) * smoothstep(0.1, 0.7, decay);
  } else {
    moss = smoothstep(MOSS_MOISTURE_RAMP[0], MOSS_MOISTURE_RAMP[1], moisture) * (0.25 + 0.75 * (1 - light)) * (0.3 + 0.7 * decay);
    if (origin === "scree") moss *= 0.5;
  }
  const byte = (v: number) => clamp(Math.round(clamp(v, 0, 1) * 255), 0, 255);
  return [byte(moss), byte(decay), byte(moisture), 0];
}

// =====================================================================================
// directions
// =====================================================================================

/** Direction unitaire tirée uniformément (rejet sur le disque). */
export function drawDirection(rng: () => number): [number, number] {
  for (let tries = 0; tries < 64; tries++) {
    const u = rng() * 2 - 1;
    const v = rng() * 2 - 1;
    const d = u * u + v * v;
    if (d > 1 || d < 1e-6) continue;
    const l = Math.sqrt(d);
    return [u / l, v / l];
  }
  return [1, 0];
}

/** Direction (dx, dz) tournée de `a` radians (séries de Taylor). */
export function rotateDir(dx: number, dz: number, a: number): [number, number] {
  const c = cosSeries(a);
  const s = sinSeries(a);
  return [dx * c - dz * s, dx * s + dz * c];
}

/** Direction de chute d'un tronc : direction voulue ramenée vers l'aval selon la pente (gradient gx, gz). */
export function fallDirection(dx: number, dz: number, gx: number, gz: number, slopeDeg: number): [number, number] {
  const g = Math.sqrt(gx * gx + gz * gz);
  const k = g > 1e-9 ? (DOWNHILL_WEIGHT * smoothstep(DOWNHILL_RAMP_DEG[0], DOWNHILL_RAMP_DEG[1], slopeDeg)) / g : 0;
  const fx = dx - gx * k;
  const fz = dz - gz * k;
  const l = Math.sqrt(fx * fx + fz * fz);
  return l > 1e-9 ? [fx / l, fz / l] : [dx, dz];
}

/** Tempête dominante du monde (direction vers laquelle les arbres tombent). */
export function stormDirection(seed: number): [number, number] {
  return drawDirection(createRng(deriveSeed(seed, "storm")));
}

/** Écart angulaire presque normal (radians) d'écart type `sigma`, borné à ± 3 σ. */
export function angleJitter(rng: () => number, sigma: number): number {
  return clamp((rng() + rng() + rng() + rng() - 2) * 1.7320508075688772, -3, 3) * sigma;
}

/** Lacet {c, s} dont l'axe local X pointe vers (dx, dz) (convention `applyYaw` : X local -> (c, −s)). */
export function yawAlong(dx: number, dz: number): Yaw {
  return { c: dx, s: -dz };
}

// =====================================================================================
// quaternions
// =====================================================================================

/** Quaternion [x, y, z, w] d'une base orthonormée directe (colonnes X', Y', Z'), méthode de Shepperd. */
export function quatFromBasis(X: readonly [number, number, number], Y: readonly [number, number, number], Z: readonly [number, number, number]): Quat {
  const m00 = X[0];
  const m10 = X[1];
  const m20 = X[2];
  const m01 = Y[0];
  const m11 = Y[1];
  const m21 = Y[2];
  const m02 = Z[0];
  const m12 = Z[1];
  const m22 = Z[2];
  const tr = m00 + m11 + m22;
  let q: Quat;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  const n = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/** Inclinaison d'angle `a` (radians, petit) autour de l'axe horizontal (ax, 0, az) unitaire. */
export function tiltQuat(ax: number, az: number, a: number): Quat {
  const s = sinSeries(a / 2);
  const c = Math.sqrt(Math.max(0, 1 - s * s));
  return [ax * s, 0, az * s, c];
}

// =====================================================================================
// tronc couché
// =====================================================================================

/** Axe long d'un asset (0 = X local, 2 = Z local), longueur, épaisseur (hauteur) et largeur (m) à l'échelle 1. */
export function elongation(asset: AssetManifest): { axis: 0 | 2; length: number; diameter: number; width: number } {
  const b = asset.bounds;
  const ex = b.max[0] - b.min[0];
  const ez = b.max[2] - b.min[2];
  const h = b.max[1] - b.min[1];
  return ex >= ez ? { axis: 0, length: ex, diameter: h, width: ez } : { axis: 2, length: ez, diameter: h, width: ex };
}

/** Un asset couché (tronc, branche) : au moins trois fois plus long que haut et que large. */
export function isLying(asset: AssetManifest): boolean {
  const e = elongation(asset);
  return e.length >= 3 * Math.max(0.05, e.diameter, e.width);
}

export interface LogRest {
  /** Cote du pivot (centre de la base), enfouissement compris. */
  y: number;
  rotation: Quat;
  /** Pente du tronc (dy par mètre horizontal). */
  pitch: number;
  /** Cote du sol aux deux bouts (pied, tête). */
  ends: [number, number];
}

/**
 * Tronc de longueur `length` couché selon (dx, dz) (unitaire) au centre (x, z) : appuyé sur l'enveloppe supérieure
 * du profil du sol, enfoncé de `sinkM`. `sample(x, z)` : cote du sol ; `lateral` : pente transversale (dy/m).
 */
export function restLog(sample: (x: number, z: number) => number, x: number, z: number, dx: number, dz: number, length: number, axis: 0 | 2, sinkM: number, lateral: number, rollAlign: number): LogRest {
  const n = LOG_SAMPLES;
  const s: number[] = [];
  const h: number[] = [];
  for (let k = 0; k < n; k++) {
    const t = -length / 2 + (length * k) / (n - 1);
    s.push(t);
    h.push(sample(x + dx * t, z + dz * t));
  }
  // enveloppe supérieure : la droite par deux échantillons qui passe au-dessus de tous, au plus près du sol
  let best = -1;
  let bestA = 0;
  let bestB = h[(n - 1) / 2] as number;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const a = ((h[j] as number) - (h[i] as number)) / ((s[j] as number) - (s[i] as number));
      const b = (h[i] as number) - a * (s[i] as number);
      let ok = true;
      let gap = 0;
      for (let k = 0; k < n; k++) {
        const above = a * (s[k] as number) + b - (h[k] as number);
        if (above < -1e-6) {
          ok = false;
          break;
        }
        gap += above;
      }
      if (ok && (best < 0 || gap < best)) {
        best = gap;
        bestA = a;
        bestB = b;
      }
    }
  // base orthonormée : axe le long du tronc, haut proche de la verticale inclinée par la pente transversale
  const al = Math.sqrt(1 + bestA * bestA);
  const A: [number, number, number] = [dx / al, bestA / al, dz / al];
  // côté horizontal (perpendiculaire à l'axe), le haut s'incline vers l'aval transversal
  const side: [number, number, number] = [-dz, 0, dx];
  const tilt = clamp(lateral * rollAlign, -0.6, 0.6);
  let Ux = -side[0] * tilt;
  let Uy = 1;
  let Uz = -side[2] * tilt;
  // orthogonalise U contre A
  const dot = Ux * A[0] + Uy * A[1] + Uz * A[2];
  Ux -= dot * A[0];
  Uy -= dot * A[1];
  Uz -= dot * A[2];
  const ul = Math.sqrt(Ux * Ux + Uy * Uy + Uz * Uz);
  const U: [number, number, number] = [Ux / ul, Uy / ul, Uz / ul];
  let rotation: Quat;
  if (axis === 0) {
    // X' = A, Y' = U, Z' = X' × Y'
    const Z: [number, number, number] = [A[1] * U[2] - A[2] * U[1], A[2] * U[0] - A[0] * U[2], A[0] * U[1] - A[1] * U[0]];
    rotation = quatFromBasis(A, U, Z);
  } else {
    // Z' = A, Y' = U, X' = Y' × Z'
    const X: [number, number, number] = [U[1] * A[2] - U[2] * A[1], U[2] * A[0] - U[0] * A[2], U[0] * A[1] - U[1] * A[0]];
    rotation = quatFromBasis(X, U, A);
  }
  return { y: bestB - sinkM, rotation, pitch: bestA, ends: [h[0] as number, h[n - 1] as number] };
}
