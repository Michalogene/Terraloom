/**
 * Bruits procéduraux 2D déterministes : bruit de valeur, bruit de gradient (Perlin amélioré),
 * fBm, bruit à crêtes (multifractal de Musgrave) et déformation de domaine.
 *
 * Tout l'aléa vient de `createRng` / `deriveSeed` des contrats : chaque graine tire une table
 * de permutation et une table de valeurs. Le chemin chaud n'emploie que +, −, ×, /, floor et
 * abs — aucune fonction transcendante — donc les résultats sont identiques au bit près sur
 * tout moteur JavaScript conforme IEEE 754 (Web Worker du navigateur comme Node).
 *
 * Coordonnées en « unités de bruit » : un réseau entier de pas 1. Multipliez les coordonnées
 * monde par une fréquence (ou utilisez l'option `frequency`) avant l'appel.
 */
import { createRng, deriveSeed } from "@terraloom/contracts";

/** Fonction de bruit 2D. */
export type Noise2D = (x: number, z: number) => number;

const TABLE_BITS = 11;
const TABLE_SIZE = 1 << TABLE_BITS; // 2048
const TABLE_MASK = TABLE_SIZE - 1;

/**
 * 16 gradients unitaires tous les 22,5°, écrits en littéraux exacts (pas de Math.cos à
 * l'exécution). Le premier quadrant est tourné de 90° par (x, z) -> (−z, x), opération exacte.
 */
const GRADIENTS: Float64Array = (() => {
  const C = 0.9238795325112867; // cos 22,5°
  const S = 0.3826834323650898; // sin 22,5°
  const R = 0.7071067811865476; // cos 45°
  const quadrant: [number, number][] = [
    [1, 0],
    [C, S],
    [R, R],
    [S, C],
  ];
  const out = new Float64Array(32);
  for (let q = 0; q < 4; q++) {
    for (let k = 0; k < 4; k++) {
      let [x, z] = quadrant[k] as [number, number];
      for (let t = 0; t < q; t++) [x, z] = [-z, x];
      out[2 * (q * 4 + k)] = x;
      out[2 * (q * 4 + k) + 1] = z;
    }
  }
  return out;
})();

/** √2 : ramène l'amplitude théorique du bruit de gradient 2D (±√½) à ±1. */
const GRADIENT_SCALE = 1.4142135623730951;

/** Tables tirées d'une graine : permutation de [0, 2048) et valeurs uniformes dans [−1, 1). */
interface LatticeTables {
  perm: Uint16Array;
  values: Float64Array;
}

function buildTables(seed: number): LatticeTables {
  const rng = createRng(seed >>> 0);
  const perm = new Uint16Array(TABLE_SIZE);
  for (let i = 0; i < TABLE_SIZE; i++) perm[i] = i;
  // Fisher–Yates : ordre de tirage fixe, donc table identique pour une graine donnée.
  for (let i = TABLE_SIZE - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = perm[i] as number;
    perm[i] = perm[j] as number;
    perm[j] = t;
  }
  const values = new Float64Array(TABLE_SIZE);
  for (let i = 0; i < TABLE_SIZE; i++) values[i] = rng() * 2 - 1;
  return { perm, values };
}

/**
 * Hachage d'un sommet du réseau -> [0, 2048). Les bits hauts des coordonnées décalent chaque
 * bloc de 2048 × 2048 cellules, ce qui supprime la périodicité visible de la permutation.
 */
function latticeHash(perm: Uint16Array, ix: number, iz: number): number {
  const block = perm[((perm[(ix >> TABLE_BITS) & TABLE_MASK] as number) + (iz >> TABLE_BITS)) & TABLE_MASK] as number;
  const fine = perm[((perm[ix & TABLE_MASK] as number) + (iz & TABLE_MASK)) & TABLE_MASK] as number;
  return perm[(fine + block) & TABLE_MASK] as number;
}

/** Lissage quintique 6t⁵ − 15t⁴ + 10t³ (dérivées première et seconde nulles aux sommets). */
function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Bruit de valeur : valeurs aléatoires aux sommets, interpolation quintique. Sortie dans [−1, 1]. */
export function createValueNoise(seed: number): Noise2D {
  const { perm, values } = buildTables(seed);
  return (x, z) => {
    const fx0 = Math.floor(x);
    const fz0 = Math.floor(z);
    const ix = fx0 | 0;
    const iz = fz0 | 0;
    const u = fade(x - fx0);
    const v = fade(z - fz0);
    const a = values[latticeHash(perm, ix, iz)] as number;
    const b = values[latticeHash(perm, ix + 1, iz)] as number;
    const c = values[latticeHash(perm, ix, iz + 1)] as number;
    const d = values[latticeHash(perm, ix + 1, iz + 1)] as number;
    const top = a + (b - a) * u;
    const bottom = c + (d - c) * u;
    return top + (bottom - top) * v;
  };
}

/** Bruit de gradient (Perlin amélioré, 16 directions). Nul sur les sommets du réseau. Sortie dans [−1, 1]. */
export function createGradientNoise(seed: number): Noise2D {
  const { perm } = buildTables(seed);
  const g = GRADIENTS;
  return (x, z) => {
    const fx0 = Math.floor(x);
    const fz0 = Math.floor(z);
    const ix = fx0 | 0;
    const iz = fz0 | 0;
    const dx = x - fx0;
    const dz = z - fz0;
    const h00 = (latticeHash(perm, ix, iz) & 15) << 1;
    const h10 = (latticeHash(perm, ix + 1, iz) & 15) << 1;
    const h01 = (latticeHash(perm, ix, iz + 1) & 15) << 1;
    const h11 = (latticeHash(perm, ix + 1, iz + 1) & 15) << 1;
    const n00 = (g[h00] as number) * dx + (g[h00 + 1] as number) * dz;
    const n10 = (g[h10] as number) * (dx - 1) + (g[h10 + 1] as number) * dz;
    const n01 = (g[h01] as number) * dx + (g[h01 + 1] as number) * (dz - 1);
    const n11 = (g[h11] as number) * (dx - 1) + (g[h11 + 1] as number) * (dz - 1);
    const u = fade(dx);
    const v = fade(dz);
    const top = n00 + (n10 - n00) * u;
    const bottom = n01 + (n11 - n01) * u;
    const n = (top + (bottom - top) * v) * GRADIENT_SCALE;
    return n > 1 ? 1 : n < -1 ? -1 : n;
  };
}

export type NoiseBasis = "gradient" | "value";

export interface FractalOptions {
  /** Nombre d'octaves (1 à 16). Défaut : 5. */
  octaves?: number;
  /** Multiplicateur de fréquence entre octaves. Défaut : 2. */
  lacunarity?: number;
  /** Multiplicateur d'amplitude entre octaves (persistance). Défaut : 0,5. */
  gain?: number;
  /** Fréquence de la première octave (cycles par unité de coordonnée). Défaut : 1. */
  frequency?: number;
  /** Bruit de base. Défaut : "gradient". */
  basis?: NoiseBasis;
}

interface ResolvedFractal {
  octaves: number;
  lacunarity: number;
  gain: number;
  frequency: number;
  layers: Noise2D[];
  /** Somme des amplitudes, pour normaliser. */
  norm: number;
}

function resolveFractal(seed: number, label: string, o: FractalOptions): ResolvedFractal {
  const octaves = o.octaves ?? 5;
  if (!Number.isInteger(octaves) || octaves < 1 || octaves > 16) throw new RangeError(`octaves invalide (${octaves}), 1 à 16`);
  const lacunarity = o.lacunarity ?? 2;
  const gain = o.gain ?? 0.5;
  const frequency = o.frequency ?? 1;
  for (const [k, v] of [
    ["lacunarity", lacunarity],
    ["gain", gain],
    ["frequency", frequency],
  ] as const)
    if (!(v > 0) || !Number.isFinite(v)) throw new RangeError(`${k} invalide (${v})`);
  const make = (o.basis ?? "gradient") === "value" ? createValueNoise : createGradientNoise;
  const layers: Noise2D[] = [];
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < octaves; i++) {
    // Une graine par octave : les octaves ne sont pas corrélées et ne s'alignent pas à l'origine.
    layers.push(make(deriveSeed(seed, `${label}/octave/${i}`)));
    norm += amp;
    amp *= gain;
  }
  return { octaves, lacunarity, gain, frequency, layers, norm };
}

/** Mouvement brownien fractionnaire : somme d'octaves normalisée. Sortie dans [−1, 1]. */
export function createFbm(seed: number, options: FractalOptions = {}): Noise2D {
  const f = resolveFractal(seed, "fbm", options);
  return (x, z) => {
    let sum = 0;
    let amp = 1;
    let freq = f.frequency;
    for (let i = 0; i < f.octaves; i++) {
      sum += amp * (f.layers[i] as Noise2D)(x * freq, z * freq);
      amp *= f.gain;
      freq *= f.lacunarity;
    }
    return sum / f.norm;
  };
}

export interface RidgedOptions extends FractalOptions {
  /** Rétroaction des crêtes d'une octave sur la suivante (≥ 0). Défaut : 2. */
  ridgeGain?: number;
}

/**
 * Bruit à crêtes (multifractal de Musgrave) : crêtes vives là où le bruit de base s'annule,
 * détail concentré sur les crêtes. Sortie dans [0, 1].
 */
export function createRidged(seed: number, options: RidgedOptions = {}): Noise2D {
  const f = resolveFractal(seed, "ridged", options);
  const ridgeGain = options.ridgeGain ?? 2;
  if (!(ridgeGain >= 0) || !Number.isFinite(ridgeGain)) throw new RangeError(`ridgeGain invalide (${ridgeGain})`);
  return (x, z) => {
    let sum = 0;
    let amp = 1;
    let freq = f.frequency;
    let weight = 1;
    for (let i = 0; i < f.octaves; i++) {
      let n = 1 - Math.abs((f.layers[i] as Noise2D)(x * freq, z * freq));
      n *= n;
      n *= weight;
      weight = n * ridgeGain;
      if (weight > 1) weight = 1;
      sum += n * amp;
      amp *= f.gain;
      freq *= f.lacunarity;
    }
    return sum / f.norm;
  };
}

export interface WarpOptions extends FractalOptions {
  /** Amplitude du déplacement, en unités de coordonnée. */
  amplitude: number;
}

/** Champ de déplacement : (x, z) -> [dx, dz], chaque composante dans [−amplitude, amplitude]. */
export type Warp2D = (x: number, z: number) => [number, number];

/** Champ de déplacement par deux fBm indépendants. */
export function createWarp(seed: number, options: WarpOptions): Warp2D {
  const { amplitude } = options;
  if (!(amplitude >= 0) || !Number.isFinite(amplitude)) throw new RangeError(`amplitude invalide (${amplitude})`);
  const wx = createFbm(deriveSeed(seed, "warp/x"), options);
  const wz = createFbm(deriveSeed(seed, "warp/z"), options);
  return (x, z) => [amplitude * wx(x, z), amplitude * wz(x, z)];
}

/** Déformation de domaine : `base` échantillonné en (x, z) + déplacement fractal. */
export function createDomainWarp(seed: number, base: Noise2D, options: WarpOptions): Noise2D {
  const warp = createWarp(seed, options);
  return (x, z) => {
    const [dx, dz] = warp(x, z);
    return base(x + dx, z + dz);
  };
}
