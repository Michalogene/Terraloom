/**
 * Field2D — grille de flottants posée sur le plan XZ (hauteurs, humidité, aptitude…).
 *
 * Convention identique à `Terrain` des contrats : `data[row * cols + col]`, col -> +X,
 * row -> +Z, x = originX + col · extentX / (cols − 1). Pour un champ créé par
 * `Field2D.square(resolution, sizeM)`, `sample` et `slopeDeg` donnent au bit près les mêmes
 * valeurs que `sampleTerrainHeight` et `sampleTerrainSlopeDeg` (mêmes opérations flottantes).
 *
 * PUR : aucune E/S, aucun aléa, aucune API Node.
 */
import type { Vec2 } from "@terraloom/contracts";

/** Radians -> degrés, avec la même suite d'opérations que les helpers des contrats (bit à bit). */
function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

export interface Field2DPlacement {
  /** x du sommet col = 0 (m). Défaut : 0. */
  originX?: number;
  /** z du sommet row = 0 (m). Défaut : 0. */
  originZ?: number;
  /** Largeur couverte en X, du premier au dernier sommet (m). Défaut : cols − 1. */
  extentX?: number;
  /** Profondeur couverte en Z (m). Défaut : rows − 1. */
  extentZ?: number;
}

export class Field2D {
  readonly cols: number;
  readonly rows: number;
  readonly data: Float32Array;
  readonly originX: number;
  readonly originZ: number;
  readonly extentX: number;
  readonly extentZ: number;
  /** Espacement des sommets (m). */
  readonly spacingX: number;
  readonly spacingZ: number;

  constructor(cols: number, rows: number, placement: Field2DPlacement = {}, data?: Float32Array) {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 2)
      throw new RangeError(`Field2D : dimensions invalides (${cols} × ${rows}), 2 × 2 minimum`);
    if (data && data.length !== cols * rows) throw new RangeError(`Field2D : data.length ${data.length} ≠ ${cols} × ${rows}`);
    this.cols = cols;
    this.rows = rows;
    this.data = data ?? new Float32Array(cols * rows);
    this.originX = placement.originX ?? 0;
    this.originZ = placement.originZ ?? 0;
    this.extentX = placement.extentX ?? cols - 1;
    this.extentZ = placement.extentZ ?? rows - 1;
    if (!(this.extentX > 0) || !(this.extentZ > 0)) throw new RangeError("Field2D : étendue non positive");
    this.spacingX = this.extentX / (cols - 1);
    this.spacingZ = this.extentZ / (rows - 1);
  }

  /** Champ carré centré sur l'origine couvrant [−sizeM/2, +sizeM/2]², comme `Terrain`. */
  static square(resolution: number, sizeM: number, data?: Float32Array): Field2D {
    return new Field2D(resolution, resolution, { originX: -sizeM / 2, originZ: -sizeM / 2, extentX: sizeM, extentZ: sizeM }, data);
  }

  /** Même géométrie, données neuves (copiées si `copy`). */
  like(copy = false): Field2D {
    return new Field2D(this.cols, this.rows, this.placement(), copy ? this.data.slice() : undefined);
  }

  clone(): Field2D {
    return this.like(true);
  }

  placement(): Required<Field2DPlacement> {
    return { originX: this.originX, originZ: this.originZ, extentX: this.extentX, extentZ: this.extentZ };
  }

  // ------------------------------------------------------------------ accès aux sommets

  index(col: number, row: number): number {
    return row * this.cols + col;
  }

  get(col: number, row: number): number {
    return this.data[row * this.cols + col] as number;
  }

  set(col: number, row: number, value: number): void {
    this.data[row * this.cols + col] = value;
  }

  /** Valeur au sommet le plus proche à l'intérieur de la grille (indices bornés). */
  getClamped(col: number, row: number): number {
    const c = col < 0 ? 0 : col >= this.cols ? this.cols - 1 : col;
    const r = row < 0 ? 0 : row >= this.rows ? this.rows - 1 : row;
    return this.data[r * this.cols + c] as number;
  }

  /** Position monde (x) de la colonne. */
  worldX(col: number): number {
    return this.originX + (col / (this.cols - 1)) * this.extentX;
  }

  /** Position monde (z) de la ligne. */
  worldZ(row: number): number {
    return this.originZ + (row / (this.rows - 1)) * this.extentZ;
  }

  /** Colonne fractionnaire du point monde x (non bornée). */
  gridX(x: number): number {
    return ((x - this.originX) / this.extentX) * (this.cols - 1);
  }

  /** Ligne fractionnaire du point monde z (non bornée). */
  gridZ(z: number): number {
    return ((z - this.originZ) / this.extentZ) * (this.rows - 1);
  }

  // ------------------------------------------------------------------ échantillonnage

  /** Interpolation bilinéaire aux coordonnées de grille fractionnaires, bornée aux bords. */
  sampleGrid(gx: number, gz: number): number {
    const lastC = this.cols - 1;
    const lastR = this.rows - 1;
    const fx = Math.min(lastC, Math.max(0, gx));
    const fz = Math.min(lastR, Math.max(0, gz));
    const x0 = Math.min(lastC - 1, Math.floor(fx));
    const z0 = Math.min(lastR - 1, Math.floor(fz));
    const tx = fx - x0;
    const tz = fz - z0;
    const d = this.data;
    const i = z0 * this.cols + x0;
    const h00 = d[i] as number;
    const h10 = d[i + 1] as number;
    const h01 = d[i + this.cols] as number;
    const h11 = d[i + this.cols + 1] as number;
    return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
  }

  /** Interpolation bilinéaire au point monde (x, z), bornée aux bords. */
  sample(x: number, z: number): number {
    return this.sampleGrid(this.gridX(x), this.gridZ(z));
  }

  /**
   * Gradient [∂f/∂x, ∂f/∂z] au point monde, par différences centrées d'un pas de grille
   * sur l'échantillonnage bilinéaire (comme `sampleTerrainSlopeDeg`).
   */
  gradient(x: number, z: number): Vec2 {
    const dx = this.spacingX;
    const dz = this.spacingZ;
    return [
      (this.sample(x + dx, z) - this.sample(x - dx, z)) / (2 * dx),
      (this.sample(x, z + dz) - this.sample(x, z - dz)) / (2 * dz),
    ];
  }

  /** Pente en degrés au point monde (identique à `sampleTerrainSlopeDeg` pour un champ carré). */
  slopeDeg(x: number, z: number): number {
    const [gx, gz] = this.gradient(x, z);
    return toDeg(Math.atan(Math.hypot(gx, gz)));
  }

  /**
   * Gradient au sommet (col, row) : différences centrées à l'intérieur, décentrées au bord.
   * Écrit dans `out` s'il est fourni (évite les allocations dans les boucles chaudes).
   */
  gradientAt(col: number, row: number, out: [number, number] = [0, 0]): [number, number] {
    const d = this.data;
    const w = this.cols;
    const cL = col > 0 ? col - 1 : col;
    const cR = col < w - 1 ? col + 1 : col;
    const rU = row > 0 ? row - 1 : row;
    const rD = row < this.rows - 1 ? row + 1 : row;
    out[0] = ((d[row * w + cR] as number) - (d[row * w + cL] as number)) / ((cR - cL) * this.spacingX);
    out[1] = ((d[rD * w + col] as number) - (d[rU * w + col] as number)) / ((rD - rU) * this.spacingZ);
    return out;
  }

  /** Pente en degrés au sommet (col, row). */
  slopeDegAt(col: number, row: number): number {
    const g = this.gradientAt(col, row);
    return toDeg(Math.atan(Math.hypot(g[0], g[1])));
  }

  /** Champ des pentes (degrés) aux sommets. */
  slopeField(): Field2D {
    const out = this.like();
    const g: [number, number] = [0, 0];
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        this.gradientAt(c, r, g);
        out.data[r * this.cols + c] = toDeg(Math.atan(Math.hypot(g[0], g[1])));
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ transformations

  /** Remplit chaque sommet avec fn(col, row, x, z). Renvoie this. */
  fill(fn: (col: number, row: number, x: number, z: number) => number): this {
    for (let r = 0; r < this.rows; r++) {
      const z = this.worldZ(r);
      for (let c = 0; c < this.cols; c++) this.data[r * this.cols + c] = fn(c, r, this.worldX(c), z);
    }
    return this;
  }

  /** Applique fn(valeur, index) à chaque sommet, en place. Renvoie this. */
  apply(fn: (value: number, index: number) => number): this {
    const d = this.data;
    for (let i = 0; i < d.length; i++) d[i] = fn(d[i] as number, i);
    return this;
  }

  /** [min, max] des valeurs. */
  minMax(): [number, number] {
    const d = this.data;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < d.length; i++) {
      const v = d[i] as number;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return [lo, hi];
  }

  /** Ramène linéairement les valeurs dans [lo, hi] (champ constant -> lo). En place. */
  remap(lo: number, hi: number): this {
    const [a, b] = this.minMax();
    const span = b - a;
    const d = this.data;
    for (let i = 0; i < d.length; i++) d[i] = span > 0 ? lo + (((d[i] as number) - a) / span) * (hi - lo) : lo;
    return this;
  }

  /**
   * Flou en boîte séparable de rayon `radius` sommets (fenêtre 2·radius + 1, bords répliqués).
   * Renvoie un nouveau champ ; `passes` = 3 approche un flou gaussien.
   */
  blur(radius: number, passes = 1): Field2D {
    if (!Number.isInteger(radius) || radius < 0) throw new RangeError(`blur : rayon invalide (${radius})`);
    const src = this.clone();
    if (radius === 0) return src;
    const w = this.cols;
    const h = this.rows;
    const tmp = new Float64Array(Math.max(w, h));
    const win = 2 * radius + 1;
    for (let p = 0; p < passes; p++) {
      const d = src.data;
      // horizontal
      for (let r = 0; r < h; r++) {
        let acc = 0;
        for (let k = -radius; k <= radius; k++) acc += d[r * w + clampIndex(k, w)] as number;
        for (let c = 0; c < w; c++) {
          tmp[c] = acc / win;
          acc += (d[r * w + clampIndex(c + radius + 1, w)] as number) - (d[r * w + clampIndex(c - radius, w)] as number);
        }
        for (let c = 0; c < w; c++) d[r * w + c] = tmp[c] as number;
      }
      // vertical
      for (let c = 0; c < w; c++) {
        let acc = 0;
        for (let k = -radius; k <= radius; k++) acc += d[clampIndex(k, h) * w + c] as number;
        for (let r = 0; r < h; r++) {
          tmp[r] = acc / win;
          acc += (d[clampIndex(r + radius + 1, h) * w + c] as number) - (d[clampIndex(r - radius, h) * w + c] as number);
        }
        for (let r = 0; r < h; r++) d[r * w + c] = tmp[r] as number;
      }
    }
    return src;
  }
}

function clampIndex(i: number, n: number): number {
  return i < 0 ? 0 : i >= n ? n - 1 : i;
}
