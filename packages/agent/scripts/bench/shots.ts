/**
 * Les huit prises de vue fixes du banc de référence (ARCHITECTURE.md §0.1, lot P1).
 *
 * Une prise de vue est écrite RELATIVEMENT AU SOL (x, z et hauteur au-dessus du terrain) : quand un lot
 * change le relief (R1), la caméra suit le sol au lieu de finir sous terre. Elles sont choisies une fois
 * par `pickShots` sur le monde du banc, puis verrouillées dans `test/bench/shots.json` ; `checkShots`
 * vérifie à chaque `verify` que chacune montre toujours ce qu'elle promet (une clairière reste une
 * clairière, une berge reste au bord du ruisseau). Si un lot les invalide, on les choisit de nouveau
 * (`bench.ts --pick`) et on le consigne par une décision.
 */
import { readInstance, sampleTerrainHeight, sampleTerrainSlopeDeg, SlugSchema, z, type Vec3, type WorldSolution } from "@terraloom/contracts";
import { sha256Hex } from "@terraloom/world-solver";

const PointSchema = z.strictObject({ x: z.number(), z: z.number(), aboveGroundM: z.number() });

export const BenchShotSchema = z.strictObject({
  index: z.number().int().min(1).max(8),
  id: SlugSchema,
  title: z.string().min(1),
  /** Heure locale du soleil pour cette prise de vue (le reste du monde est identique). */
  timeOfDay: z.number().min(0).max(24),
  /** Champ vertical de la caméra (Godot : `Camera3D.fov`, garde la hauteur). */
  fovDeg: z.number().min(10).max(120),
  eye: PointSchema,
  target: PointSchema,
  /** Vue orthographique de l'albédo du sol pour la mesure de répétition : côté du carré (m), centré sur la cible. */
  repetition: z.strictObject({ patchM: z.number().positive() }).nullable(),
});
export type BenchShot = z.infer<typeof BenchShotSchema>;

export const BenchShotsSchema = z.strictObject({
  benchVersion: z.literal(1),
  blueprintId: SlugSchema,
  shots: z.array(BenchShotSchema).length(8),
});
export type BenchShots = z.infer<typeof BenchShotsSchema>;

/** Ordre et heures des huit prises de vue (§0.1). */
export const SHOT_PLAN = [
  { index: 1, id: "clairiere-midi", title: "Clairière à midi", timeOfDay: 12.5 },
  { index: 2, id: "sous-bois-contre-jour", title: "Sous-bois à contre-jour", timeOfDay: 17.5 },
  { index: 3, id: "lisiere-matin", title: "Lisière le matin", timeOfDay: 8 },
  { index: 4, id: "sol-rasant-1m", title: "Sol en vue rasante à 1 m", timeOfDay: 12.5 },
  { index: 5, id: "pente-eboulis", title: "Pente d'éboulis", timeOfDay: 15 },
  { index: 6, id: "berge-ruisseau", title: "Berge de ruisseau", timeOfDay: 12.5 },
  { index: 7, id: "crete-vallee", title: "Vue longue crête-vallée", timeOfDay: 15 },
  { index: 8, id: "aerienne-300m", title: "Vue aérienne à 300 m", timeOfDay: 12.5 },
] as const;

export const BENCH_FOV_DEG = 55;
/** Côtés des vues orthographiques de répétition : ce que montre la vue rasante, et l'empreinte de la vue aérienne. */
export const NEAR_PATCH_M = 8;
export const AERIAL_PATCH_M = 230;
const EYE_M = 1.7;
/** Distance minimale entre les yeux de la clairière (1) et de la lisière (3) : deux lieux distincts (D-017, lot E1). */
export const DISTINCT_EYES_M = 80;

// ---------- lecture du monde ----------

interface Pt {
  x: number;
  z: number;
}

/** Index des positions d'instances par cellules carrées (requêtes de voisinage déterministes). */
class PointGrid {
  private readonly cells = new Map<string, Pt[]>();
  constructor(
    readonly points: readonly Pt[],
    private readonly cell: number,
  ) {
    for (const p of points) {
      const k = this.key(Math.floor(p.x / cell), Math.floor(p.z / cell));
      const list = this.cells.get(k);
      if (list) list.push(p);
      else this.cells.set(k, [p]);
    }
  }
  private key(i: number, j: number): string {
    return `${i},${j}`;
  }
  private around(x: number, z: number, r: number, visit: (p: Pt) => void): void {
    const r0 = Math.ceil(r / this.cell);
    const ci = Math.floor(x / this.cell);
    const cj = Math.floor(z / this.cell);
    for (let j = cj - r0; j <= cj + r0; j++) for (let i = ci - r0; i <= ci + r0; i++) for (const p of this.cells.get(this.key(i, j)) ?? []) visit(p);
  }
  count(x: number, z: number, r: number): number {
    let n = 0;
    this.around(x, z, r, (p) => {
      if (Math.hypot(p.x - x, p.z - z) <= r) n++;
    });
    return n;
  }
  /** Distance au point le plus proche, bornée à `max`. */
  nearest(x: number, z: number, max: number): number {
    let best = max;
    this.around(x, z, max, (p) => {
      best = Math.min(best, Math.hypot(p.x - x, p.z - z));
    });
    return best;
  }
  centroid(x: number, z: number, r: number): Pt | null {
    let sx = 0;
    let sz = 0;
    let n = 0;
    this.around(x, z, r, (p) => {
      if (Math.hypot(p.x - x, p.z - z) <= r) {
        sx += p.x;
        sz += p.z;
        n++;
      }
    });
    return n === 0 ? null : { x: sx / n, z: sz / n };
  }
}

function distToPolyline(x: number, z: number, pts: readonly Vec3[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, , az] = pts[i] as Vec3;
    const [bx, , bz] = pts[i + 1] as Vec3;
    const dx = bx - ax;
    const dz = bz - az;
    const l2 = dx * dx + dz * dz;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    best = Math.min(best, Math.hypot(x - (ax + t * dx), z - (az + t * dz)));
  }
  return best;
}

/** Ce que le choix et les contrôles lisent du monde résolu. */
export class BenchScene {
  readonly trees: PointGrid;
  readonly all: PointGrid;
  readonly half: number;
  constructor(readonly world: WorldSolution) {
    const trees: Pt[] = [];
    const all: Pt[] = [];
    for (const b of world.instances) {
      const tree = world.palette.assets[b.assetId]?.category === "vegetation_tree";
      for (let i = 0; i < b.count; i++) {
        const [x, , z] = readInstance(b, i).position;
        all.push({ x, z });
        if (tree) trees.push({ x, z });
      }
    }
    this.trees = new PointGrid(trees, 10);
    this.all = new PointGrid(all, 10);
    this.half = world.terrain.sizeM / 2;
  }
  ground(x: number, z: number): number {
    return sampleTerrainHeight(this.world.terrain, x, z);
  }
  slope(x: number, z: number): number {
    return sampleTerrainSlopeDeg(this.world.terrain, x, z);
  }
  /** Pente moyenne sur un disque (9 échantillons). */
  meanSlope(x: number, z: number, r: number): number {
    let s = this.slope(x, z);
    for (let k = 0; k < 8; k++) s += this.slope(x + r * Math.cos((k * Math.PI) / 4), z + r * Math.sin((k * Math.PI) / 4));
    return s / 9;
  }
  /** Distance à l'eau (lignes centrales des rivières, moins leur demi-largeur). */
  waterDistance(x: number, z: number): number {
    let best = Infinity;
    for (const r of this.world.water.rivers) best = Math.min(best, distToPolyline(x, z, r.points) - r.widthM / 2);
    return best;
  }
  roadDistance(x: number, z: number): number {
    let best = Infinity;
    for (const s of this.world.roads.segments) best = Math.min(best, distToPolyline(x, z, s.points) - s.widthM / 2);
    return best;
  }
  settlementDistance(x: number, z: number): number {
    let best = Infinity;
    for (const s of this.world.settlements) best = Math.min(best, Math.hypot(x - s.center[0], z - s.center[2]) - s.radiusM);
    return best;
  }
  inside(x: number, z: number, margin: number): boolean {
    return Math.abs(x) <= this.half - margin && Math.abs(z) <= this.half - margin;
  }
  /** Loin des routes, du hameau et de l'eau : un point « de nature ». */
  wild(x: number, z: number, water = 20): boolean {
    return this.inside(x, z, 40) && this.roadDistance(x, z) > 12 && this.settlementDistance(x, z) > 40 && this.waterDistance(x, z) > water;
  }
}

// ---------- choix (une fois, puis verrouillé) ----------

/** Direction horizontale (x, z) unitaire du sol vers le soleil. */
export type SunHeading = Pt;

function* grid(half: number, step: number): Generator<Pt> {
  for (let z = -half + step; z < half; z += step) for (let x = -half + step; x < half; x += step) yield { x, z };
}

function best<T>(items: Iterable<T>, score: (t: T) => number | null): T | null {
  let out: T | null = null;
  let top = -Infinity;
  for (const t of items) {
    const s = score(t);
    if (s !== null && s > top) {
      top = s;
      out = t;
    }
  }
  return out;
}

const round = (v: number): number => Math.round(v * 100) / 100;
const point = (x: number, z: number, aboveGroundM: number) => ({ x: round(x), z: round(z), aboveGroundM: round(aboveGroundM) });
const DIRS = Array.from({ length: 16 }, (_, k) => ({ x: Math.sin((k * Math.PI) / 8), z: -Math.cos((k * Math.PI) / 8) }));

/** Hauteur au-dessus du sol de la cible pour un angle de visée donné depuis l'œil. */
function aimAbove(s: BenchScene, eye: Pt & { above: number }, target: Pt, pitchDeg: number): number {
  const d = Math.hypot(target.x - eye.x, target.z - eye.z);
  return s.ground(eye.x, eye.z) + eye.above + d * Math.tan((pitchDeg * Math.PI) / 180) - s.ground(target.x, target.z);
}

/**
 * Choisit les huit prises de vue sur le monde du banc. `sun` : direction horizontale du soleil à l'heure de
 * chaque prise de vue (par index), lue dans l'éclairage résolu à cette heure.
 */
export function pickShots(world: WorldSolution, sun: Readonly<Record<number, SunHeading>>): BenchShots {
  const s = new BenchScene(world);
  const plan = (i: number) => SHOT_PLAN[i - 1] as (typeof SHOT_PLAN)[number];
  const out: BenchShot[] = [];
  const push = (i: number, eye: BenchShot["eye"], target: BenchShot["target"], repetition: BenchShot["repetition"] = null) =>
    out.push({ ...plan(i), fovDeg: BENCH_FOV_DEG, eye, target, repetition });
  const fail = (what: string): never => {
    throw new Error(`banc : aucune position pour « ${what} » dans ce monde`);
  };

  // 1. clairière : le point le plus loin de tout arbre, encerclé de forêt
  const c = best(grid(s.half, 8), (p) => (s.wild(p.x, p.z) && s.slope(p.x, p.z) < 12 && s.trees.count(p.x, p.z, 70) >= 25 ? s.trees.nearest(p.x, p.z, 60) : null)) ?? fail("clairière");
  const wall = s.trees.centroid(c.x, c.z, 70) ?? fail("clairière");
  const cd = Math.hypot(wall.x - c.x, wall.z - c.z) || 1;
  const ct = { x: c.x + ((wall.x - c.x) / cd) * 30, z: c.z + ((wall.z - c.z) / cd) * 30 };
  push(1, point(c.x, c.z, EYE_M), point(ct.x, ct.z, aimAbove(s, { ...c, above: EYE_M }, ct, 6)));

  // 2. sous-bois : la plus forte densité d'arbres, regard vers le soleil bas (contre-jour)
  const u = best(grid(s.half, 6), (p) => (s.wild(p.x, p.z) && s.slope(p.x, p.z) < 20 && s.trees.nearest(p.x, p.z, 10) >= 2.5 ? s.trees.count(p.x, p.z, 20) : null)) ?? fail("sous-bois");
  const h2 = sun[2] ?? fail("soleil de la prise 2");
  const ut = { x: u.x + h2.x * 25, z: u.z + h2.z * 25 };
  push(2, point(u.x, u.z, EYE_M), point(ut.x, ut.z, aimAbove(s, { ...u, above: EYE_M }, ut, 6)));

  // 3. lisière : un point dégagé face à un mur d'arbres à 25 m, soleil du matin dans le dos
  const h3 = sun[3] ?? fail("soleil de la prise 3");
  const edges: Array<Pt & { d: Pt }> = [];
  for (const p of grid(s.half, 8)) {
    if (!s.wild(p.x, p.z) || s.slope(p.x, p.z) > 12 || s.trees.nearest(p.x, p.z, 20) < 12) continue;
    if (Math.hypot(p.x - c.x, p.z - c.z) < DISTINCT_EYES_M) continue;
    for (const d of DIRS) if (s.trees.count(p.x + d.x * 25, p.z + d.z * 25, 10) >= 5) edges.push({ ...p, d });
  }
  const e = best(edges, (p) => -(p.d.x * h3.x + p.d.z * h3.z) + 0.001 * s.trees.count(p.x + p.d.x * 25, p.z + p.d.z * 25, 10)) ?? fail("lisière");
  const et = { x: e.x + e.d.x * 25, z: e.z + e.d.z * 25 };
  push(3, point(e.x, e.z, EYE_M), point(et.x, et.z, aimAbove(s, { ...e, above: EYE_M }, et, 4)));

  // 4. sol rasant : terrain plat sous couvert clairsemé, rien à moins de 4 m ; regard vers le nord (sol éclairé de face à midi)
  const g = best(grid(s.half, 6), (p) => {
    const t = { x: p.x, z: p.z - 3 };
    if (!s.wild(p.x, p.z) || s.meanSlope(p.x, p.z, 4) > 6 || s.all.nearest(p.x, p.z, 6) < 4 || s.all.nearest(t.x, t.z, 6) < 4) return null;
    const n = s.trees.count(p.x, p.z, 30);
    return n >= 4 ? -Math.abs(n - 10) : null;
  }) ?? fail("sol rasant");
  push(4, point(g.x, g.z, 1), point(g.x, g.z - 3, 0), { patchM: NEAR_PATCH_M });

  // 5. éboulis : la pente moyenne la plus forte, vue depuis un replat à 40–90 m en aval
  const r = best(grid(s.half, 8), (p) => (s.inside(p.x, p.z, 90) && s.roadDistance(p.x, p.z) > 20 && s.waterDistance(p.x, p.z) > 10 ? s.meanSlope(p.x, p.z, 15) : null)) ?? fail("éboulis");
  const gx = s.ground(r.x + 2, r.z) - s.ground(r.x - 2, r.z);
  const gz = s.ground(r.x, r.z + 2) - s.ground(r.x, r.z - 2);
  const gl = Math.hypot(gx, gz) || 1;
  let foot: Pt | null = null;
  for (let d = 40; d <= 90 && !foot; d += 5) {
    const q = { x: r.x - (gx / gl) * d, z: r.z - (gz / gl) * d };
    if (s.inside(q.x, q.z, 40) && s.slope(q.x, q.z) < 25 && s.waterDistance(q.x, q.z) > 3 && s.all.nearest(q.x, q.z, 4) >= 2) foot = q;
  }
  if (!foot) fail("pied de l'éboulis");
  const f5 = foot as Pt;
  push(5, point(f5.x, f5.z, EYE_M), point(r.x, r.z, 0));

  // 6. berge : au bord du ruisseau principal, hors du hameau, regard vers l'aval
  const river = [...world.water.rivers].sort((a, b) => b.widthM - a.widthM || a.id.localeCompare(b.id))[0] ?? fail("ruisseau");
  const banks: Array<Pt & { i: number }> = [];
  const pts = river.points;
  for (let i = Math.floor(pts.length * 0.2); i < Math.floor(pts.length * 0.8) - 8; i++) {
    const [ax, , az] = pts[i - 1] as Vec3;
    const [bx, , bz] = pts[i + 1] as Vec3;
    const tl = Math.hypot(bx - ax, bz - az) || 1;
    const [px, , pz] = pts[i] as Vec3;
    for (const side of [1, -1]) {
      const q = { x: px + (side * -(bz - az) / tl) * (river.widthM / 2 + 3), z: pz + (side * (bx - ax) / tl) * (river.widthM / 2 + 3), i };
      if (s.inside(q.x, q.z, 40) && s.slope(q.x, q.z) < 15 && s.all.nearest(q.x, q.z, 3) >= 2 && s.settlementDistance(q.x, q.z) > 60 && s.roadDistance(q.x, q.z) > 15) banks.push(q);
    }
  }
  const b = best(banks, (q) => s.trees.count(q.x, q.z, 40)) ?? fail("berge");
  const [wx, wy, wz] = pts[b.i + 8] as Vec3;
  push(6, point(b.x, b.z, 1.6), point(wx, wz, wy - s.ground(wx, wz)));

  // 7. crête : le point le plus haut du tiers nord, dégagé, regard vers le milieu du ruisseau
  const [vx, , vz] = pts[Math.floor(pts.length / 2)] as Vec3;
  const k = best(grid(s.half, 8), (p) => (p.z < -s.half / 3 && s.inside(p.x, p.z, 40) && s.trees.nearest(p.x, p.z, 8) >= 6 && s.slope(p.x, p.z) < 25 ? s.ground(p.x, p.z) : null)) ?? fail("crête");
  push(7, point(k.x, k.z, EYE_M), point(vx, vz, 0));

  // 8. aérienne : 300 m au-dessus du sol, au sud, regard vers le centre de la carte
  push(8, point(0, s.half * 0.74, 300), point(0, 0, 0), { patchM: AERIAL_PATCH_M });

  return BenchShotsSchema.parse({ benchVersion: 1, blueprintId: world.blueprintId, shots: out });
}

// ---------- contrôles (à chaque verify) ----------

/** Ce que chaque prise de vue doit montrer : liste des écarts (vide = conforme). */
export function checkShots(world: WorldSolution, shots: BenchShots): string[] {
  const s = new BenchScene(world);
  const issues: string[] = [];
  const expect = (shot: BenchShot, ok: boolean, what: string) => {
    if (!ok) issues.push(`${shot.index}. ${shot.title} : ${what}`);
  };
  const range = world.terrain.maxHeightM - world.terrain.minHeightM;
  for (const shot of shots.shots) {
    const e = shot.eye;
    const t = shot.target;
    expect(shot, s.inside(e.x, e.z, 0) && s.inside(t.x, t.z, 0), "hors de la carte");
    expect(shot, e.aboveGroundM >= 0.5, "œil au ras du sol ou dessous");
    switch (shot.id) {
      case "clairiere-midi":
        expect(shot, s.trees.nearest(e.x, e.z, 60) >= 12, "un arbre à moins de 12 m de l'œil");
        expect(shot, s.trees.count(e.x, e.z, 70) >= 25, "moins de 25 arbres à 70 m : pas une clairière en forêt");
        break;
      case "sous-bois-contre-jour":
        expect(shot, s.trees.count(e.x, e.z, 20) >= 8, "moins de 8 arbres à 20 m : pas un sous-bois");
        expect(shot, s.trees.nearest(e.x, e.z, 10) >= 1.5, "œil dans un tronc");
        break;
      case "lisiere-matin": {
        expect(shot, s.trees.nearest(e.x, e.z, 20) >= 10, "l'œil est sous les arbres");
        const c = shots.shots.find((o) => o.id === "clairiere-midi");
        if (c) expect(shot, Math.hypot(e.x - c.eye.x, e.z - c.eye.z) >= DISTINCT_EYES_M, `à moins de ${DISTINCT_EYES_M} m de l'œil de la clairière`);
        expect(shot, s.trees.count(t.x, t.z, 12) >= 4, "pas de mur d'arbres devant");
        break;
      }
      case "sol-rasant-1m":
        expect(shot, e.aboveGroundM <= 1.2 && s.meanSlope(e.x, e.z, 4) <= 10, "pas une vue rasante d'un sol plat");
        expect(shot, s.all.nearest(t.x, t.z, 4) >= 2, "un objet au premier plan");
        break;
      case "pente-eboulis":
        expect(shot, s.meanSlope(t.x, t.z, 15) >= 30, "pente moyenne sous 30°");
        break;
      case "berge-ruisseau": {
        const w = s.waterDistance(e.x, e.z);
        expect(shot, w >= 0.5 && w <= 8, `à ${w.toFixed(1)} m de l'eau`);
        break;
      }
      case "crete-vallee":
        expect(shot, s.ground(e.x, e.z) >= world.terrain.minHeightM + 0.6 * range, "œil sous les 60 % du relief");
        expect(shot, s.ground(e.x, e.z) - s.ground(t.x, t.z) >= 60, "moins de 60 m de dénivelé vers la vallée");
        break;
      case "aerienne-300m":
        expect(shot, Math.abs(e.aboveGroundM - 300) < 1, "pas à 300 m");
        break;
      default:
        issues.push(`${shot.index}. ${shot.id} : prise de vue inconnue`);
    }
  }
  return issues;
}

// ---------- résolution et empreinte ----------

export interface ResolvedShot extends BenchShot {
  eyeM: Vec3;
  targetM: Vec3;
}

/** Positions absolues (m) sur le monde actuel. */
export function resolveShots(world: WorldSolution, shots: BenchShots): ResolvedShot[] {
  const s = new BenchScene(world);
  const abs = (p: BenchShot["eye"]): Vec3 => [p.x, s.ground(p.x, p.z) + p.aboveGroundM, p.z];
  return shots.shots.map((shot) => ({ ...shot, eyeM: abs(shot.eye), targetM: abs(shot.target) }));
}

/** Empreinte du contenu du monde (relief, mélange des sols, couvert, instances, eau), hors éclairage et dates. */
export function worldFingerprint(world: WorldSolution): string {
  const t = world.terrain;
  const parts: Uint8Array[] = [
    new Uint8Array(t.heights.buffer, t.heights.byteOffset, t.heights.byteLength),
    t.splat,
    t.biomeMap,
    t.cover?.density ?? new Uint8Array(0),
    new TextEncoder().encode(JSON.stringify({ layers: t.layers, water: world.water, roads: world.roads, settlements: world.settlements })),
  ];
  for (const b of world.instances) {
    parts.push(new TextEncoder().encode(`${b.assetId}|${b.chunk.join(",")}|${b.count}`));
    parts.push(new Uint8Array(b.transforms.buffer, b.transforms.byteOffset, b.transforms.byteLength));
    if (b.tints) parts.push(b.tints);
  }
  const all = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.byteLength;
  }
  return sha256Hex(all);
}
