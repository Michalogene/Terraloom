/**
 * Étape 1 — TERRAIN : MapBlueprint.terrain -> champ de hauteur (mètres).
 *
 * Déroulé (ARCHITECTURE.md §3.1) :
 *   1. masque de l'archétype (`plains`, `hills`, `valley`…) en coordonnées normalisées
 *      u = x / sizeM, v = z / sizeM ∈ [−½, ½], déformé à basse fréquence ;
 *   2. détail fractal (fBm déformé + bruit à crêtes) dont l'amplitude et le nombre d'octaves
 *      suivent `roughness` ;
 *   3. reliefs (`features`) posés à leur ancre cardinale, d'ampleur fixée par `magnitude` :
 *      d'abord ceux qui élèvent (pic, crête, mesa, falaise), puis ceux qui creusent (col, baie,
 *      vallée de rivière) ;
 *   4. passage en mètres dans `elevationRangeM` — linéaire, ou par morceaux autour de
 *      `seaLevelM` pour les archétypes maritimes afin de garantir une part de mer ;
 *   5. érosion par puissance du courant et diffusion de versant sur grille grossière (`erosion.ts`, lot R1),
 *      qui dessine le réseau de vallées ;
 *   6. érosion hydraulique par gouttes (Beyer, 2015), nombre de gouttes ∝ `erosion` : ravines et dépôts fins ;
 *   7. érosion thermique à talus variable (`erosion.ts`) : éboulis au pied des parois, roche en place ;
 *   8. reliefs « de surface » posés après l'érosion (cuvette de lac, clairière) ;
 *   9. bornage final dans `elevationRangeM`.
 *
 * PUR et DÉTERMINISTE : tout l'aléa vient de `createRng` / `deriveSeed`. Le chemin chaud
 * n'emploie que + − × / floor et sqrt (correctement arrondie par IEEE 754) : aucune fonction
 * transcendante, donc des hauteurs identiques au bit près dans tout moteur JavaScript.
 */
import {
  createRng,
  deriveSeed,
  type Compass,
  type MapBlueprint,
  type Qualitative,
  type SolveReport,
  type TerrainArchetype,
  type TerrainFeature,
  type Vec2,
} from "@terraloom/contracts";
import { Field2D } from "../core/field";
import { createFbm, createGradientNoise, createRidged, createWarp, type Noise2D, type Warp2D } from "../core/noise";
import { defaultStreamPowerParams, defaultThermalParams, streamPowerErosion, thermalErosion, type StreamPowerResult } from "./erosion";

/** Avertissement d'étape, tel que le porte `SolveReport.warnings`. */
export type SolverWarning = SolveReport["warnings"][number];

// =====================================================================================
// petites fonctions numériques (polynômes uniquement)
// =====================================================================================

const SQRT1_2 = 0.7071067811865476;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Hermite 3t² − 2t³ entre e0 et e1 (e0 > e1 accepté : courbe décroissante). */
export function smoothstep(e0: number, e1: number, v: number): number {
  if (e0 === e1) return v < e0 ? 0 : 1;
  const t = clamp((v - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Noyau compact C¹ (1 − t²)² pour t ∈ [0, 1), 0 au-delà. Vaut 1 au centre. */
export function bump(t: number): number {
  if (t >= 1) return 0;
  const s = 1 - t * t;
  return s * s;
}

/** Distance au carré du point p au segment [a, b] et paramètre t ∈ [0, 1] du projeté. */
function segmentDistance2(px: number, pz: number, ax: number, az: number, bx: number, bz: number, out: [number, number]): [number, number] {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let t = 0;
  if (len2 > 0) t = clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1);
  const ex = px - (ax + t * dx);
  const ez = pz - (az + t * dz);
  out[0] = ex * ex + ez * ez;
  out[1] = t;
  return out;
}

// =====================================================================================
// vocabulaire du blueprint -> nombres
// =====================================================================================

/** Échelle qualitative -> [0,2 ; 1]. */
export const QUALITATIVE_SCALE: Readonly<Record<Qualitative, number>> = {
  very_low: 0.2,
  low: 0.4,
  medium: 0.6,
  high: 0.8,
  very_high: 1,
};

/** Les huit directions, dans le sens horaire depuis le Nord. */
export const COMPASS_RING: readonly Exclude<Compass, "center">[] = [
  "north",
  "north_east",
  "east",
  "south_east",
  "south",
  "south_west",
  "west",
  "north_west",
];

/** Direction unitaire (x, z) d'une ancre ; Nord = −Z, Est = +X ; `center` -> [0, 0]. */
export function compassDirection(anchor: Compass): Vec2 {
  switch (anchor) {
    case "center":
      return [0, 0];
    case "north":
      return [0, -1];
    case "north_east":
      return [SQRT1_2, -SQRT1_2];
    case "east":
      return [1, 0];
    case "south_east":
      return [SQRT1_2, SQRT1_2];
    case "south":
      return [0, 1];
    case "south_west":
      return [-SQRT1_2, SQRT1_2];
    case "west":
      return [-1, 0];
    case "north_west":
      return [-SQRT1_2, -SQRT1_2];
  }
}

/**
 * Point monde (x, z) d'une ancre cardinale : centre de la carte, à 30 % du côté vers un point
 * cardinal, ou au centre du quadrant (25 % sur chaque axe) pour une diagonale.
 */
export function anchorPoint(anchor: Compass, sizeM: number): Vec2 {
  const [dx, dz] = compassDirection(anchor);
  if (dx === 0 || dz === 0) return [dx * 0.3 * sizeM, dz * 0.3 * sizeM];
  return [Math.sign(dx) * 0.25 * sizeM, Math.sign(dz) * 0.25 * sizeM];
}

/** Point du bord de la carte (à `inset` du bord, en fraction du côté) dans la direction donnée. */
function edgePoint(dir: Vec2, inset: number): Vec2 {
  const m = Math.max(Math.abs(dir[0]), Math.abs(dir[1]));
  const k = (0.5 - inset) / m;
  return [dir[0] * k, dir[1] * k];
}

function perp(d: Vec2): Vec2 {
  return [-d[1], d[0]];
}

// =====================================================================================
// sorties
// =====================================================================================

/** Relief du blueprint une fois placé dans le monde. */
export interface PlacedFeature {
  id: string;
  kind: TerrainFeature["kind"];
  anchor: Compass;
  /** Ampleur 0,2..1 (voir QUALITATIVE_SCALE). */
  magnitude: number;
  /** Centre monde (x, z). */
  center: Vec2;
  /** Rayon d'influence approximatif (m). */
  radiusM: number;
  /** Axe principal unitaire (crête, falaise : tangente ; rivière, baie : sens de l'écoulement). */
  axis: Vec2;
  /** Rivière : ligne monde de la source (bord d'ancre) vers l'embouchure. Sinon null. */
  path: Vec2[] | null;
}

export interface TerrainStageOptions {
  /** Sommets par côté, 2^n + 1 (n ≥ 3). */
  resolution: number;
}

export interface TerrainStageResult {
  sizeM: number;
  resolution: number;
  /** Champ de hauteur (m), même convention que `Terrain.heights`. */
  heights: Field2D;
  elevationRangeM: [number, number];
  seaLevelM: number | null;
  /** Min et max effectifs des hauteurs. */
  minHeightM: number;
  maxHeightM: number;
  features: PlacedFeature[];
  /** Nombre de gouttes d'érosion simulées. */
  erosionDroplets: number;
  /** Érosion par puissance du courant (lot R1). */
  streamPower: StreamPowerResult;
  /** Itérations d'érosion thermique effectuées (au plus `defaultThermalParams`). */
  thermalIterations: number;
  /**
   * Champs de l'érosion, même grille que `heights` (lot R1) :
   *  - `sediment` : épaisseur nette déposée par les gouttes (m), alluvions des fonds et cônes ;
   *  - `scree` : épaisseur nette déposée par le glissement thermique (m), éboulis ;
   *  - `rock` : roche en place 0..1, là où le relief dessiné dépasse le talus d'un sol.
   */
  sediment: Float32Array;
  scree: Float32Array;
  rock: Float32Array;
  warnings: SolverWarning[];
}

// =====================================================================================
// archétypes
// =====================================================================================

interface ArchetypeContext {
  warp: Warp2D;
  low: Noise2D;
  /** Axe unitaire (vallée, canyon). */
  axis: Vec2;
  /** Direction unitaire vers la mer (côte). */
  seaDir: Vec2;
  islands: { u: number; v: number; r: number; h: number }[];
}

interface ArchetypeProfile {
  /** Amplitude du détail fractal (unités normalisées). */
  detail: number;
  /** Part du bruit à crêtes dans le détail (0..1). */
  ridged: number;
  /** Force des gradins (0 = aucun). */
  terraces: number;
  /** Part de la carte sous la mer pour un archétype maritime ; null sinon. */
  seaFraction: number | null;
  /** Relief de fond en coordonnées normalisées (valeurs ~0..1). */
  base(u: number, v: number, ctx: ArchetypeContext): number;
}

function warped(u: number, v: number, ctx: ArchetypeContext): Vec2 {
  const [du, dv] = ctx.warp(u, v);
  return [u + du, v + dv];
}

const ARCHETYPES: Readonly<Record<TerrainArchetype, ArchetypeProfile>> = {
  plains: {
    detail: 0.1,
    ridged: 0,
    terraces: 0,
    seaFraction: null,
    base: (u, v, ctx) => 0.3 + 0.12 * ctx.low(u, v),
  },
  hills: {
    detail: 0.32,
    ridged: 0.15,
    terraces: 0,
    seaFraction: null,
    base: (u, v, ctx) => 0.35 + 0.18 * ctx.low(u, v),
  },
  valley: {
    detail: 0.2,
    ridged: 0.3,
    terraces: 0,
    seaFraction: null,
    base: (u, v, ctx) => {
      const [wu, wv] = warped(u, v, ctx);
      const n = perp(ctx.axis);
      const across = Math.abs(wu * n[0] + wv * n[1]);
      const along = wu * ctx.axis[0] + wv * ctx.axis[1];
      return 0.12 + 0.7 * smoothstep(0.04, 0.38, across) - 0.1 * along + 0.06 * ctx.low(u, v);
    },
  },
  plateau: {
    detail: 0.12,
    ridged: 0.1,
    terraces: 0.5,
    seaFraction: null,
    base: (u, v, ctx) => {
      const [wu, wv] = warped(u, v, ctx);
      const r = Math.sqrt(wu * wu + wv * wv);
      return 0.2 + 0.55 * smoothstep(0.44, 0.32, r) + 0.05 * ctx.low(u, v);
    },
  },
  mountains: {
    detail: 0.5,
    ridged: 0.75,
    terraces: 0,
    seaFraction: null,
    base: (u, v, ctx) => {
      const r = Math.sqrt(u * u + v * v);
      return 0.35 + 0.3 * (1 - smoothstep(0, 0.7, r)) + 0.2 * ctx.low(u, v);
    },
  },
  canyon: {
    detail: 0.1,
    ridged: 0.2,
    terraces: 0.6,
    seaFraction: null,
    base: (u, v, ctx) => {
      const [du, dv] = ctx.warp(u, v);
      const wu = u + 2 * du;
      const wv = v + 2 * dv;
      const n = perp(ctx.axis);
      const across = Math.abs(wu * n[0] + wv * n[1]);
      const along = wu * ctx.axis[0] + wv * ctx.axis[1];
      return 0.72 + 0.05 * ctx.low(u, v) - 0.06 * along - 0.5 * smoothstep(0.07, 0.025, across) - 0.12 * smoothstep(0.16, 0.07, across);
    },
  },
  coastal: {
    detail: 0.25,
    ridged: 0.2,
    terraces: 0,
    seaFraction: 0.32,
    base: (u, v, ctx) => {
      const [wu, wv] = warped(u, v, ctx);
      const inland = -(wu * ctx.seaDir[0] + wv * ctx.seaDir[1]);
      return 0.05 + 0.7 * smoothstep(-0.3, 0.35, inland) + 0.08 * ctx.low(u, v);
    },
  },
  island: {
    detail: 0.25,
    ridged: 0.25,
    terraces: 0,
    seaFraction: 0.5,
    base: (u, v, ctx) => {
      const [wu, wv] = warped(u, v, ctx);
      const r = Math.sqrt(wu * wu + wv * wv);
      return 0.05 + 0.7 * smoothstep(0.46, 0.12, r) + 0.08 * ctx.low(u, v);
    },
  },
  archipelago: {
    detail: 0.2,
    ridged: 0.2,
    terraces: 0,
    seaFraction: 0.65,
    base: (u, v, ctx) => {
      const [wu, wv] = warped(u, v, ctx);
      let best = 0;
      for (const isl of ctx.islands) {
        const du = wu - isl.u;
        const dv = wv - isl.v;
        const h = isl.h * smoothstep(isl.r, isl.r * 0.25, Math.sqrt(du * du + dv * dv));
        if (h > best) best = h;
      }
      return 0.05 + best + 0.06 * ctx.low(u, v);
    },
  },
};

/** Archétypes dont la carte est en partie sous la mer. */
export function isMaritimeArchetype(archetype: TerrainArchetype): boolean {
  return ARCHETYPES[archetype].seaFraction !== null;
}

// =====================================================================================
// placement des reliefs
// =====================================================================================

/** Ordre d'application : ce qui élève d'abord, ce qui creuse ensuite ; lac et clairière après l'érosion. */
const FEATURE_ORDER: Readonly<Record<TerrainFeature["kind"], number>> = {
  peak: 0,
  ridge: 1,
  mesa: 2,
  cliff: 3,
  pass: 4,
  bay: 5,
  river: 6,
  lake: 7,
  clearing: 8,
};
const POST_EROSION: ReadonlySet<TerrainFeature["kind"]> = new Set(["lake", "clearing"]);

/** Fraction du tracé d'une rivière occupée par son mur de tête ; la source est posée au-delà. */
export const RIVER_HEAD = 0.08;

function pickDirection(rng: () => number): Vec2 {
  return compassDirection(COMPASS_RING[Math.floor(rng() * 8) % 8] as Compass);
}

/**
 * Place chaque relief : centre (ancre + léger décalage tiré de la graine), axe, rayon ; trace
 * le lit des rivières. Coordonnées normalisées (fraction du côté).
 */
function placeFeatures(features: readonly TerrainFeature[], seed: number): PlacedFeature[] {
  return features.map((f) => {
    const rng = createRng(deriveSeed(seed, `terrain/feature/${f.id}`));
    const m = QUALITATIVE_SCALE[f.magnitude];
    const a = anchorPoint(f.anchor, 1);
    const jitter = 0.03;
    const center: Vec2 = [a[0] + (rng() * 2 - 1) * jitter, a[1] + (rng() * 2 - 1) * jitter];
    const outward: Vec2 = f.anchor === "center" ? pickDirection(rng) : compassDirection(f.anchor);
    let axis: Vec2 = perp(outward);
    let radius = 0.06 + 0.06 * m;
    let path: Vec2[] | null = null;
    switch (f.kind) {
      case "peak":
        radius = 0.06 + 0.07 * m;
        break;
      case "ridge":
        radius = 0.16 + 0.14 * m; // demi-longueur
        break;
      case "mesa":
        radius = 0.06 + 0.05 * m;
        break;
      case "cliff":
        radius = 0.2 + 0.12 * m;
        break;
      case "pass":
        radius = 0.05 + 0.04 * m;
        axis = outward;
        break;
      case "bay":
        radius = 0.07 + 0.06 * m;
        axis = [-outward[0], -outward[1]];
        break;
      case "lake":
        radius = 0.045 + 0.05 * m;
        break;
      case "clearing":
        radius = 0.03 + 0.04 * m;
        break;
      case "river": {
        // La rivière naît au bord de son ancre et traverse la carte vers le bord opposé.
        const source = edgePoint(outward, 0);
        const t = perp(outward);
        const shift = (rng() * 2 - 1) * 0.15;
        const far: Vec2 = [-source[0] + t[0] * shift, -source[1] + t[1] * shift];
        const mouth = edgePoint(far, 0);
        const meander = createGradientNoise(deriveSeed(seed, `terrain/feature/${f.id}/meander`));
        const dx = mouth[0] - source[0];
        const dz = mouth[1] - source[1];
        const len = Math.sqrt(dx * dx + dz * dz);
        const n: Vec2 = [-dz / len, dx / len];
        const amp = 0.05 + 0.03 * m;
        path = [];
        const steps = 64;
        for (let i = 0; i <= steps; i++) {
          const s = i / steps;
          const env = 4 * s * (1 - s);
          const off = amp * env * meander(s * 3.3 + 0.21, 0.37);
          path.push([clamp(source[0] + dx * s + n[0] * off, -0.5, 0.5), clamp(source[1] + dz * s + n[1] * off, -0.5, 0.5)]);
        }
        axis = [dx / len, dz / len];
        radius = 0.05 + 0.06 * m; // demi-largeur de la vallée
        break;
      }
    }
    return { id: f.id, kind: f.kind, anchor: f.anchor, magnitude: m, center, radiusM: radius, axis, path };
  });
}

// =====================================================================================
// application des reliefs sur la grille
// =====================================================================================

interface GridView {
  field: Field2D;
  /** Taille de la carte (m). */
  sizeM: number;
}

/** Itère les sommets dont la position normalisée tombe dans la boîte [u0, u1] × [v0, v1]. */
function forEachInBox(g: GridView, u0: number, v0: number, u1: number, v1: number, fn: (i: number, u: number, v: number) => void): void {
  const f = g.field;
  const last = f.cols - 1;
  const c0 = clamp(Math.floor((u0 + 0.5) * last), 0, last);
  const c1 = clamp(Math.ceil((u1 + 0.5) * last), 0, last);
  const r0 = clamp(Math.floor((v0 + 0.5) * last), 0, last);
  const r1 = clamp(Math.ceil((v1 + 0.5) * last), 0, last);
  for (let r = r0; r <= r1; r++) {
    const v = r / last - 0.5;
    for (let c = c0; c <= c1; c++) fn(r * f.cols + c, c / last - 0.5, v);
  }
}

/** Valeur du champ au point normalisé (u, v). */
function sampleNorm(g: GridView, u: number, v: number): number {
  const last = g.field.cols - 1;
  return g.field.sampleGrid((u + 0.5) * last, (v + 0.5) * last);
}

/** Reliefs appliqués AVANT l'érosion, en unités normalisées. */
function applyPreErosionFeature(g: GridView, p: PlacedFeature, profile: ArchetypeProfile, ctx: ArchetypeContext, detail: Noise2D): void {
  const d = g.field.data;
  const m = p.magnitude;
  const [cu, cv] = p.center;
  const R = p.radiusM;
  const tmp: [number, number] = [0, 0];
  switch (p.kind) {
    case "peak": {
      const a = 0.25 + 0.45 * m;
      forEachInBox(g, cu - R, cv - R, cu + R, cv + R, (i, u, v) => {
        const du = u - cu;
        const dv = v - cv;
        const w = bump(Math.sqrt(du * du + dv * dv) / R);
        if (w > 0) d[i] = (d[i] as number) + a * w * (1 + 0.15 * detail(u * 9, v * 9));
      });
      break;
    }
    case "ridge": {
      const a = 0.2 + 0.4 * m;
      const width = 0.05 + 0.05 * m;
      const [ax, az] = [cu - p.axis[0] * R, cv - p.axis[1] * R];
      const [bx, bz] = [cu + p.axis[0] * R, cv + p.axis[1] * R];
      const pad = width + 0.04;
      forEachInBox(g, Math.min(ax, bx) - pad, Math.min(az, bz) - pad, Math.max(ax, bx) + pad, Math.max(az, bz) + pad, (i, u, v) => {
        const [du, dv] = ctx.warp(u * 1.7, v * 1.7);
        segmentDistance2(u + 0.4 * du, v + 0.4 * dv, ax, az, bx, bz, tmp);
        const w = bump(Math.sqrt(tmp[0]) / width);
        if (w > 0) d[i] = (d[i] as number) + a * w * (0.8 + 0.2 * detail(u * 7, v * 7));
      });
      break;
    }
    case "mesa": {
      const top = sampleNorm(g, cu, cv) + 0.12 + 0.2 * m;
      forEachInBox(g, cu - 1.1 * R, cv - 1.1 * R, cu + 1.1 * R, cv + 1.1 * R, (i, u, v) => {
        const du = u - cu;
        const dv = v - cv;
        const w = smoothstep(R * 1.08, R * 0.9, Math.sqrt(du * du + dv * dv));
        if (w > 0) {
          const h = d[i] as number;
          d[i] = lerp(h, Math.max(h, top + 0.015 * detail(u * 11, v * 11)), w);
        }
      });
      break;
    }
    case "cliff": {
      const a = 0.12 + 0.25 * m;
      const n: Vec2 = [p.axis[1], -p.axis[0]]; // normale tournée vers l'extérieur (côté haut)
      const outward = n[0] * cu + n[1] * cv >= 0 ? n : ([-n[0], -n[1]] as Vec2);
      const k = 0.012;
      d.forEach((h, i) => {
        const col = i % g.field.cols;
        const row = (i - col) / g.field.cols;
        const u = col / (g.field.cols - 1) - 0.5;
        const v = row / (g.field.rows - 1) - 0.5;
        const sN = (u - cu) * outward[0] + (v - cv) * outward[1];
        const sT = Math.abs((u - cu) * p.axis[0] + (v - cv) * p.axis[1]);
        const along = smoothstep(R, 0.75 * R, sT);
        if (along > 0) d[i] = h + a * along * smoothstep(-k, k, sN + 0.015 * detail(u * 6, v * 6));
      });
      break;
    }
    case "pass": {
      const baseHere = profile.base(cu, cv, ctx);
      forEachInBox(g, cu - R, cv - R, cu + R, cv + R, (i, u, v) => {
        const du = u - cu;
        const dv = v - cv;
        // Selle allongée dans l'axe du passage.
        const along = du * p.axis[0] + dv * p.axis[1];
        const across = du * -p.axis[1] + dv * p.axis[0];
        const w = bump(Math.sqrt(along * along * 0.35 + across * across) / R);
        const h = d[i] as number;
        if (w > 0 && h > baseHere) d[i] = h - w * (0.4 + 0.5 * m) * (h - baseHere);
      });
      break;
    }
    case "bay": {
      const [lo] = g.field.minMax();
      const target = lo - 0.05;
      const edge = edgePoint([-p.axis[0], -p.axis[1]], -R); // au-delà du bord : la baie s'ouvre sur la mer
      forEachInBox(g, Math.min(edge[0], cu) - R, Math.min(edge[1], cv) - R, Math.max(edge[0], cu) + R, Math.max(edge[1], cv) + R, (i, u, v) => {
        segmentDistance2(u, v, edge[0], edge[1], cu, cv, tmp);
        const w = bump(Math.sqrt(tmp[0]) / R);
        const h = d[i] as number;
        if (w > 0 && h > target) d[i] = h - w * (0.7 + 0.3 * m) * (h - target);
      });
      break;
    }
    case "river": {
      // Vallée dont le plancher descend de la source vers l'embouchure : l'écoulement D8 la suit.
      const path = p.path as Vec2[];
      const [lo, hi] = g.field.minMax();
      const drop = 0.12 * Math.max(0.2, hi - lo);
      const f = g.field;
      const n = f.data.length;
      const best = new Float64Array(n).fill(Infinity);
      const along = new Float64Array(n);
      let acc = 0;
      const cum: number[] = [0];
      for (let s = 1; s < path.length; s++) {
        const a = path[s - 1] as Vec2;
        const b = path[s] as Vec2;
        const ex = b[0] - a[0];
        const ez = b[1] - a[1];
        acc += Math.sqrt(ex * ex + ez * ez);
        cum.push(acc);
      }
      for (let s = 1; s < path.length; s++) {
        const a = path[s - 1] as Vec2;
        const b = path[s] as Vec2;
        const segLen = (cum[s] as number) - (cum[s - 1] as number);
        forEachInBox(g, Math.min(a[0], b[0]) - R, Math.min(a[1], b[1]) - R, Math.max(a[0], b[0]) + R, Math.max(a[1], b[1]) + R, (i, u, v) => {
          segmentDistance2(u, v, a[0], a[1], b[0], b[1], tmp);
          if (tmp[0] < (best[i] as number)) {
            best[i] = tmp[0];
            along[i] = ((cum[s - 1] as number) + tmp[1] * segLen) / acc;
          }
        });
      }
      for (let i = 0; i < n; i++) {
        const dist2 = best[i] as number;
        if (dist2 === Infinity) continue;
        const w = bump(Math.sqrt(dist2) / R);
        if (w <= 0) continue;
        // Plancher descendant de la source à l'embouchure, relevé en « mur de tête » près de la
        // source : l'eau ne peut pas ressortir par le bord d'où elle vient.
        const s = along[i] as number;
        const floor = lo + drop * (1 - s) + drop * smoothstep(RIVER_HEAD, 0, s);
        const h = d[i] as number;
        if (h > floor) d[i] = h - w * (h - floor);
      }
      break;
    }
    case "lake":
    case "clearing":
      break;
  }
}

/** Reliefs appliqués APRÈS l'érosion, en mètres. */
function applyPostErosionFeature(heights: Field2D, p: PlacedFeature, sizeM: number, range: [number, number]): void {
  const d = heights.data;
  const [lo, hi] = range;
  const cx = p.center[0] * sizeM;
  const cz = p.center[1] * sizeM;
  const R = p.radiusM * sizeM;
  const outer = p.kind === "lake" ? 2.2 * R : R;
  const c0 = clamp(Math.floor(heights.gridX(cx - outer)), 0, heights.cols - 1);
  const c1 = clamp(Math.ceil(heights.gridX(cx + outer)), 0, heights.cols - 1);
  const r0 = clamp(Math.floor(heights.gridZ(cz - outer)), 0, heights.rows - 1);
  const r1 = clamp(Math.ceil(heights.gridZ(cz + outer)), 0, heights.rows - 1);
  if (p.kind === "lake") {
    // Cuvette fermée : anneau aplani au niveau du centre, fond parabolique, léger bourrelet.
    const level = heights.sample(cx, cz);
    const depth = clamp((0.04 + 0.06 * p.magnitude) * (hi - lo), 1.5, 40);
    for (let r = r0; r <= r1; r++) {
      const z = heights.worldZ(r);
      for (let c = c0; c <= c1; c++) {
        const x = heights.worldX(c);
        const dist = Math.sqrt((x - cx) * (x - cx) + (z - cz) * (z - cz));
        const i = r * heights.cols + c;
        let h = lerp(d[i] as number, level, smoothstep(2.2 * R, 1.25 * R, dist));
        const t = dist / R;
        if (t < 1) h -= depth * (1 - t * t);
        h += 0.15 * depth * bump(Math.abs(dist - 1.12 * R) / (0.12 * R));
        d[i] = h;
      }
    }
  } else if (p.kind === "clearing") {
    // Aplanissement vers la moyenne locale (15 % du modelé conservé).
    let sum = 0;
    let count = 0;
    for (let r = r0; r <= r1; r++) {
      const z = heights.worldZ(r);
      for (let c = c0; c <= c1; c++) {
        const x = heights.worldX(c);
        if ((x - cx) * (x - cx) + (z - cz) * (z - cz) <= R * R) {
          sum += d[r * heights.cols + c] as number;
          count++;
        }
      }
    }
    const level = count > 0 ? sum / count : heights.sample(cx, cz);
    for (let r = r0; r <= r1; r++) {
      const z = heights.worldZ(r);
      for (let c = c0; c <= c1; c++) {
        const x = heights.worldX(c);
        const dist = Math.sqrt((x - cx) * (x - cx) + (z - cz) * (z - cz));
        const i = r * heights.cols + c;
        d[i] = lerp(d[i] as number, level, 0.85 * smoothstep(R, 0.55 * R, dist));
      }
    }
  }
}

// =====================================================================================
// érosion hydraulique par gouttes
// =====================================================================================

export interface ErosionParams {
  droplets: number;
  maxLifetime: number;
  inertia: number;
  capacity: number;
  minCapacity: number;
  depositSpeed: number;
  erodeSpeed: number;
  evaporateSpeed: number;
  gravity: number;
  brushRadius: number;
}

export function defaultErosionParams(cells: number, erosion: number): ErosionParams {
  return {
    droplets: Math.round(cells * 0.45 * clamp(erosion, 0, 1)),
    maxLifetime: 30,
    inertia: 0.05,
    capacity: 4,
    minCapacity: 0.01,
    depositSpeed: 0.3,
    erodeSpeed: 0.3,
    evaporateSpeed: 0.01,
    gravity: 4,
    brushRadius: 2,
  };
}

/**
 * Érosion hydraulique par gouttes (S. Lague / H. T. Beyer). Les hauteurs sont converties en
 * « pas de grille » pour que la pente soit réelle quelle que soit la résolution. Les sommets
 * ne descendent jamais sous `floorM`. En place.
 */
export function erodeDroplets(heights: Field2D, params: ErosionParams, seed: number, floorM: number): void {
  if (params.droplets <= 0) return;
  const w = heights.cols;
  const hRows = heights.rows;
  const scale = 1 / heights.spacingX;
  const map = new Float64Array(heights.data.length);
  for (let i = 0; i < map.length; i++) map[i] = (heights.data[i] as number) * scale;
  const floor = floorM * scale;

  // Pinceau : décalages et poids normalisés (max(0, R − d)), distance calculée une seule fois.
  const R = params.brushRadius;
  const bdx: number[] = [];
  const bdz: number[] = [];
  const bw: number[] = [];
  let wsum = 0;
  for (let dz = -R; dz <= R; dz++)
    for (let dx = -R; dx <= R; dx++) {
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist < R) {
        bdx.push(dx);
        bdz.push(dz);
        bw.push(R - dist);
        wsum += R - dist;
      }
    }
  for (let k = 0; k < bw.length; k++) bw[k] = (bw[k] as number) / wsum;

  const rng = createRng(seed);
  const maxX = w - 1;
  const maxZ = hRows - 1;
  for (let drop = 0; drop < params.droplets; drop++) {
    let px = rng() * maxX;
    let pz = rng() * maxZ;
    let dirX = 0;
    let dirZ = 0;
    let speed = 1;
    let water = 1;
    let sediment = 0;
    for (let life = 0; life < params.maxLifetime; life++) {
      const nx = Math.floor(px);
      const nz = Math.floor(pz);
      const ox = px - nx;
      const oz = pz - nz;
      const i = nz * w + nx;
      const h00 = map[i] as number;
      const h10 = map[i + 1] as number;
      const h01 = map[i + w] as number;
      const h11 = map[i + w + 1] as number;
      const gx = (h10 - h00) * (1 - oz) + (h11 - h01) * oz;
      const gz = (h01 - h00) * (1 - ox) + (h11 - h10) * ox;
      const height = h00 * (1 - ox) * (1 - oz) + h10 * ox * (1 - oz) + h01 * (1 - ox) * oz + h11 * ox * oz;

      dirX = dirX * params.inertia - gx * (1 - params.inertia);
      dirZ = dirZ * params.inertia - gz * (1 - params.inertia);
      const len = Math.sqrt(dirX * dirX + dirZ * dirZ);
      if (len === 0) break;
      dirX /= len;
      dirZ /= len;
      px += dirX;
      pz += dirZ;
      if (px < 0 || px >= maxX || pz < 0 || pz >= maxZ) break;

      const qx = Math.floor(px);
      const qz = Math.floor(pz);
      const qox = px - qx;
      const qoz = pz - qz;
      const j = qz * w + qx;
      const newHeight =
        (map[j] as number) * (1 - qox) * (1 - qoz) +
        (map[j + 1] as number) * qox * (1 - qoz) +
        (map[j + w] as number) * (1 - qox) * qoz +
        (map[j + w + 1] as number) * qox * qoz;
      const dh = newHeight - height;
      const capacity = Math.max(-dh * speed * water * params.capacity, params.minCapacity);

      if (sediment > capacity || dh > 0) {
        const amount = dh > 0 ? Math.min(dh, sediment) : (sediment - capacity) * params.depositSpeed;
        sediment -= amount;
        map[i] = (map[i] as number) + amount * (1 - ox) * (1 - oz);
        map[i + 1] = (map[i + 1] as number) + amount * ox * (1 - oz);
        map[i + w] = (map[i + w] as number) + amount * (1 - ox) * oz;
        map[i + w + 1] = (map[i + w + 1] as number) + amount * ox * oz;
      } else {
        const amount = Math.min((capacity - sediment) * params.erodeSpeed, -dh);
        for (let k = 0; k < bw.length; k++) {
          const cx = nx + (bdx[k] as number);
          const cz = nz + (bdz[k] as number);
          if (cx < 0 || cx > maxX || cz < 0 || cz > maxZ) continue;
          const ci = cz * w + cx;
          const avail = (map[ci] as number) - floor;
          if (avail <= 0) continue;
          const want = amount * (bw[k] as number);
          const taken = want < avail ? want : avail;
          map[ci] = (map[ci] as number) - taken;
          sediment += taken;
        }
      }
      const s2 = speed * speed + dh * params.gravity;
      speed = s2 > 0 ? Math.sqrt(s2) : 0;
      water *= 1 - params.evaporateSpeed;
    }
  }
  const inv = heights.spacingX;
  for (let i = 0; i < map.length; i++) heights.data[i] = (map[i] as number) * inv;
}

// =====================================================================================
// étape
// =====================================================================================

export function assertTerrainResolution(resolution: number): void {
  const n = resolution - 1;
  if (!Number.isInteger(resolution) || resolution < 9 || (n & (n - 1)) !== 0)
    throw new RangeError(`résolution de terrain invalide (${resolution}) : 2^n + 1 attendu, 9 minimum`);
}

/** Quantile (0..1) d'un tableau de valeurs, par tri d'une copie. */
function quantile(data: Float32Array, q: number): number {
  const sorted = data.slice().sort();
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))] as number;
}

/**
 * Calcule le champ de hauteur du blueprint. Seuls `world.sizeM`, `terrain.*` et `seed`
 * sont lus : le résultat ne dépend de rien d'autre.
 */
export function solveTerrain(blueprint: MapBlueprint, options: TerrainStageOptions): TerrainStageResult {
  const { resolution } = options;
  assertTerrainResolution(resolution);
  const sizeM = blueprint.world.sizeM;
  const spec = blueprint.terrain;
  const seed = deriveSeed(blueprint.seed, "terrain");
  const profile = ARCHETYPES[spec.archetype];
  const warnings: SolverWarning[] = [];
  const [lo, hi] = spec.elevationRangeM;
  const range: [number, number] = [lo, hi];

  // ---- contexte de l'archétype (tirages dans un ordre fixe)
  const layoutRng = createRng(deriveSeed(seed, "layout"));
  const features = placeFeatures(spec.features, seed);
  const river = features.find((f) => f.kind === "river");
  const axis: Vec2 = river ? river.axis : pickDirection(layoutRng);
  const bay = features.find((f) => f.kind === "bay" && f.anchor !== "center");
  const high = features.find((f) => (f.kind === "peak" || f.kind === "ridge" || f.kind === "mesa" || f.kind === "cliff") && f.anchor !== "center");
  let seaDir: Vec2 = pickDirection(layoutRng);
  if (bay) seaDir = compassDirection(bay.anchor);
  else if (high) {
    const d = compassDirection(high.anchor);
    seaDir = [-d[0], -d[1]];
  }
  const islands: ArchetypeContext["islands"] = [];
  const islandCount = 4 + Math.floor(layoutRng() * 4);
  for (let tries = 0; islands.length < islandCount && tries < 200; tries++) {
    const u = (layoutRng() * 2 - 1) * 0.36;
    const v = (layoutRng() * 2 - 1) * 0.36;
    const r = 0.09 + layoutRng() * 0.08;
    const h = 0.45 + layoutRng() * 0.3;
    if (islands.every((o) => (o.u - u) * (o.u - u) + (o.v - v) * (o.v - v) >= 0.18 * 0.18)) islands.push({ u, v, r, h });
  }
  const ctx: ArchetypeContext = {
    warp: createWarp(deriveSeed(seed, "base/warp"), { amplitude: 0.07, frequency: 2.5, octaves: 3 }),
    low: createFbm(deriveSeed(seed, "base/low"), { frequency: 1.6, octaves: 3 }),
    axis,
    seaDir,
    islands,
  };

  // ---- détail fractal, en mètres-monde pour une échelle indépendante de la taille de carte
  const r = spec.roughness;
  const wavelengthM = clamp(sizeM / 2.5, 180, 2400);
  const spacing = sizeM / (resolution - 1);
  const octaves = Math.min(4 + Math.round(3 * r), resolvableOctaves(wavelengthM, spacing));
  const gain = 0.38 + 0.25 * r;
  const detailFbm = createFbm(deriveSeed(seed, "detail/base"), { octaves, gain });
  const detailWarp = createWarp(deriveSeed(seed, "detail/warp"), { amplitude: 0.35, octaves: 3, frequency: 0.6 });
  const ridged = profile.ridged > 0 ? createRidged(deriveSeed(seed, "ridged"), { octaves, gain: 0.5 + 0.1 * r }) : null;
  const detailAmp = profile.detail * (0.6 + 0.8 * r);
  const featureDetail = createFbm(deriveSeed(seed, "feature-detail"), { octaves: 3 });

  // Les composantes basse fréquence (fond d'archétype, déformation du détail) sont évaluées
  // sur une grille grossière puis interpolées : même résultat visuel, quatre fois moins de bruit.
  const coarseRes = resolution > 257 ? 257 : resolution;
  const baseGrid = Field2D.square(coarseRes, sizeM).fill((_c, _r, x, z) => profile.base(x / sizeM, z / sizeM, ctx));
  const warpX = Field2D.square(coarseRes, sizeM);
  const warpZ = Field2D.square(coarseRes, sizeM);
  warpX.fill((c, rr, x, z) => {
    const [dx, dz] = detailWarp(x / wavelengthM, z / wavelengthM);
    warpZ.data[rr * coarseRes + c] = dz;
    return dx;
  });

  const heights = Field2D.square(resolution, sizeM);
  heights.fill((_c, _r, x, z) => {
    const nx = x / wavelengthM + warpX.sample(x, z);
    const nz = z / wavelengthM + warpZ.sample(x, z);
    let det = detailFbm(nx, nz);
    if (ridged) det = (1 - profile.ridged) * det + profile.ridged * (2 * ridged(nx, nz) - 0.6);
    return baseGrid.sample(x, z) + detailAmp * det;
  });

  // ---- reliefs avant érosion
  const grid: GridView = { field: heights, sizeM };
  const ordered = features
    .map((f, i) => ({ f, i }))
    .sort((a, b) => FEATURE_ORDER[a.f.kind] - FEATURE_ORDER[b.f.kind] || a.i - b.i)
    .map((e) => e.f);
  for (const f of ordered) if (!POST_EROSION.has(f.kind)) applyPreErosionFeature(grid, f, profile, ctx, featureDetail);

  // ---- gradins (plateau, canyon)
  if (profile.terraces > 0) {
    const [a, b] = heights.minMax();
    const steps = 6;
    const span = b - a || 1;
    heights.apply((h) => {
      const t = ((h - a) / span) * steps;
      const k = Math.floor(t);
      const stepped = ((k + smoothstep(0.35, 0.65, t - k)) / steps) * span + a;
      return lerp(h, stepped, profile.terraces);
    });
  }

  // ---- passage en mètres
  const sea = spec.seaLevelM;
  if (profile.seaFraction !== null && sea !== null && lo < sea && sea < hi) {
    const [a, b] = heights.minMax();
    const q = quantile(heights.data, profile.seaFraction);
    heights.apply((h) => {
      if (h <= q) return q > a ? lo + ((h - a) / (q - a)) * (sea - lo) : sea;
      return sea + ((h - q) / (b - q)) * (hi - sea);
    });
  } else {
    heights.remap(lo, hi);
    if (profile.seaFraction !== null)
      warnings.push({
        stage: "terrain",
        code: "no-sea",
        message:
          sea === null
            ? `archétype maritime "${spec.archetype}" sans niveau de la mer : les basses terres restent émergées`
            : `niveau de la mer ${sea} m hors de l'intervalle d'altitude ]${lo}, ${hi}[ : aucune mer`,
      });
  }

  // ---- érosion : puissance du courant (réseau de vallées), gouttes (ravines, dépôts), glissement (éboulis)
  const erosion = defaultErosionParams(resolution * resolution, spec.erosion);
  const baseLevel = profile.seaFraction !== null && sea !== null && lo < sea && sea < hi ? sea : null;
  let streamPower: StreamPowerResult = { iterations: 0, resolution, maxIncisionM: 0 };
  const sediment = new Float32Array(resolution * resolution);
  let thermalIterations = 0;
  let scree: Float32Array = new Float32Array(resolution * resolution);
  let rock: Float32Array = new Float32Array(resolution * resolution);
  if (hi > lo) {
    streamPower = streamPowerErosion(heights, defaultStreamPowerParams(spec.erosion), deriveSeed(seed, "stream-power"), lo, baseLevel);
    const beforeDrops = heights.data.slice();
    erodeDroplets(heights, erosion, deriveSeed(seed, "erosion"), lo);
    for (let i = 0; i < sediment.length; i++) {
      const dep = (heights.data[i] as number) - (beforeDrops[i] as number);
      if (dep > 0) sediment[i] = dep;
    }
    const thermalParams = defaultThermalParams(spec.erosion);
    const thermal = thermalErosion(heights, thermalParams, deriveSeed(seed, "thermal"));
    thermalIterations = thermal.iterations;
    scree = thermal.deposit;
    rock = thermal.rock;
  }

  // ---- reliefs après érosion, puis bornage
  for (const f of ordered) if (POST_EROSION.has(f.kind)) applyPostErosionFeature(heights, f, sizeM, range);
  heights.apply((h) => (h < lo ? lo : h > hi ? hi : h));
  const [minH, maxH] = heights.minMax();

  // ---- reliefs en coordonnées monde
  const placed = features.map((f) => ({
    ...f,
    center: [f.center[0] * sizeM, f.center[1] * sizeM] as Vec2,
    radiusM: f.radiusM * sizeM,
    path: f.path ? f.path.map((p): Vec2 => [p[0] * sizeM, p[1] * sizeM]) : null,
  }));

  return {
    sizeM,
    resolution,
    heights,
    elevationRangeM: range,
    seaLevelM: sea,
    minHeightM: minH,
    maxHeightM: maxH,
    features: placed,
    erosionDroplets: hi > lo ? erosion.droplets : 0,
    streamPower,
    thermalIterations,
    sediment,
    scree,
    rock,
    warnings,
  };
}

/** Nombre d'octaves dont la longueur d'onde reste ≥ 3 pas de grille (au-delà : repliement de spectre). */
function resolvableOctaves(wavelengthM: number, spacingM: number): number {
  let n = 1;
  let w = wavelengthM / 2;
  while (w >= 3 * spacingM && n < 16) {
    n++;
    w /= 2;
  }
  return n;
}
