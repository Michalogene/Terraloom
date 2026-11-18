/**
 * OccupancyIndex — ARCHITECTURE.md §3.2 : toute pose d'objet passe par `tryInsert`.
 *
 * Deux sortes d'entrées partagent une même grille de hachage spatial :
 *  - les **emprises** (bâtiments, arbres, rochers…) : deux emprises ne se chevauchent jamais ;
 *  - les **masques** (routes, eau, parcelles, zones réservées) : inscrits d'abord, ils peuvent
 *    se recouvrir entre eux (carrefours, ponts) ; une emprise évite les couches demandées.
 *
 * Le test de chevauchement est exact (formes convexes arrondies, voir geometry.ts) et
 * conservateur : un contact compte comme un chevauchement.
 *
 * DÉTERMINISTE : identifiants croissants, résultats de requête triés par identifiant,
 * aucune itération sur un Map/Set. PUR : aucune E/S, aucune API Node.
 */
import { pointShapeDistance, shapesIntersect, type Aabb2, type Shape2D } from "./geometry";

/** Couches de l'index. `footprint` désigne les emprises d'objets. */
export const OCCUPANCY_LAYERS = {
  footprint: 1,
  road: 2,
  water: 4,
  parcel: 8,
  reserved: 16,
} as const;
export type OccupancyLayer = keyof typeof OCCUPANCY_LAYERS;
export type MaskLayer = Exclude<OccupancyLayer, "footprint">;

/** Masques évités par défaut par une emprise : routes, eau et zones réservées (pas les parcelles). */
export const DEFAULT_AVOID: number = OCCUPANCY_LAYERS.road | OCCUPANCY_LAYERS.water | OCCUPANCY_LAYERS.reserved;
/** Toutes les couches. */
export const ALL_LAYERS: number = 31;

/** Combine des noms de couches en masque de bits. */
export function layerBits(...layers: OccupancyLayer[]): number {
  let bits = 0;
  for (const l of layers) bits |= OCCUPANCY_LAYERS[l];
  return bits;
}

export interface OccupancyEntry {
  readonly id: number;
  readonly layer: OccupancyLayer;
  readonly shape: Shape2D;
  /** Donnée libre de l'appelant (index d'instance, de parcelle…). */
  readonly data: number;
}

export interface OccupancyIndexOptions {
  /** Côté de la map (m) ; l'index couvre [−sizeM/2, +sizeM/2] en X et Z. */
  sizeM: number;
  /** Côté d'une cellule de hachage (m). Défaut : 8 m, ou moins pour garder ≤ 1024 cellules par côté. */
  cellSizeM?: number;
}

export interface InsertOptions {
  /** Couches de masques à éviter (bits de `OCCUPANCY_LAYERS`). Défaut : `DEFAULT_AVOID`. */
  avoid?: number;
  /** Distance libre minimale (m) à respecter autour de la forme. Défaut : 0. */
  clearanceM?: number;
  /** Donnée libre rattachée à l'entrée. Défaut : 0. */
  data?: number;
}

export interface QueryOptions {
  /** Couches recherchées (bits). Défaut : toutes. */
  layers?: number;
  /** Dilatation (m) de la forme cherchée. Défaut : 0. */
  clearanceM?: number;
}

export class OccupancyIndex {
  readonly sizeM: number;
  readonly cellSizeM: number;
  /** Cellules par côté. */
  readonly cells: number;

  private readonly half: number;
  private readonly grid: (number[] | undefined)[];
  private readonly entries: (OccupancyEntry | undefined)[] = [];
  /** Marques de visite par entrée (déduplication des requêtes sans Set). */
  private stamps = new Uint32Array(64);
  private stamp = 0;
  private liveFootprints = 0;
  private liveMasks = 0;

  constructor(options: OccupancyIndexOptions) {
    const { sizeM } = options;
    if (!(sizeM > 0) || !Number.isFinite(sizeM)) throw new RangeError(`OccupancyIndex : sizeM invalide (${sizeM})`);
    const wanted = options.cellSizeM ?? Math.max(8, sizeM / 1024);
    if (!(wanted > 0) || !Number.isFinite(wanted)) throw new RangeError(`OccupancyIndex : cellSizeM invalide (${wanted})`);
    this.sizeM = sizeM;
    this.half = sizeM / 2;
    this.cells = Math.max(1, Math.ceil(sizeM / wanted));
    this.cellSizeM = sizeM / this.cells;
    this.grid = new Array<number[] | undefined>(this.cells * this.cells);
  }

  /** Nombre d'emprises présentes. */
  get footprintCount(): number {
    return this.liveFootprints;
  }

  /** Nombre de masques présents. */
  get maskCount(): number {
    return this.liveMasks;
  }

  /** Entrée par identifiant (undefined si retirée ou inconnue). */
  get(id: number): OccupancyEntry | undefined {
    return this.entries[id];
  }

  /** Toutes les entrées présentes des couches demandées, par identifiant croissant. */
  list(layers: number = ALL_LAYERS): OccupancyEntry[] {
    const out: OccupancyEntry[] = [];
    for (const e of this.entries) if (e && (OCCUPANCY_LAYERS[e.layer] & layers) !== 0) out.push(e);
    return out;
  }

  /** Inscrit un masque (route, eau, parcelle, zone réservée). Ne peut pas échouer. */
  addMask(layer: MaskLayer, shape: Shape2D, data = 0): number {
    return this.store(layer, shape, data);
  }

  /**
   * Pose une emprise si elle ne chevauche aucune autre emprise ni aucun masque des couches
   * `avoid` (en tenant compte de `clearanceM`). Renvoie son identifiant, ou null si refusée.
   */
  tryInsert(shape: Shape2D, options: InsertOptions = {}): number | null {
    if (!this.canInsert(shape, options)) return null;
    return this.store("footprint", shape, options.data ?? 0);
  }

  /** `tryInsert` sans effet : la pose serait-elle acceptée ? */
  canInsert(shape: Shape2D, options: InsertOptions = {}): boolean {
    const layers = OCCUPANCY_LAYERS.footprint | ((options.avoid ?? DEFAULT_AVOID) & ~OCCUPANCY_LAYERS.footprint);
    return this.firstHit(shape, layers, options.clearanceM ?? 0) === null;
  }

  /** Retire une entrée. Renvoie false si elle n'existait pas. */
  remove(id: number): boolean {
    const e = this.entries[id];
    if (!e) return false;
    const [c0, r0, c1, r1] = this.cellRange(e.shape.bounds, 0);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bucket = this.grid[r * this.cells + c];
        if (!bucket) continue;
        const at = bucket.indexOf(id);
        if (at >= 0) bucket.splice(at, 1);
      }
    }
    this.entries[id] = undefined;
    if (e.layer === "footprint") this.liveFootprints--;
    else this.liveMasks--;
    return true;
  }

  /** Entrées des couches demandées qui chevauchent `shape` (dilatée de `clearanceM`), par identifiant croissant. */
  query(shape: Shape2D, options: QueryOptions = {}): OccupancyEntry[] {
    const layers = options.layers ?? ALL_LAYERS;
    const clearance = options.clearanceM ?? 0;
    const out: OccupancyEntry[] = [];
    this.visit(shape.bounds, clearance, (e) => {
      if ((OCCUPANCY_LAYERS[e.layer] & layers) !== 0 && shapesIntersect(shape, e.shape, clearance)) out.push(e);
      return false;
    });
    out.sort((a, b) => a.id - b.id);
    return out;
  }

  /** Entrées des couches demandées qui contiennent le point (x, z), par identifiant croissant. */
  queryPoint(x: number, z: number, layers: number = ALL_LAYERS): OccupancyEntry[] {
    const out: OccupancyEntry[] = [];
    const box: Aabb2 = { minX: x, minZ: z, maxX: x, maxZ: z };
    this.visit(box, 0, (e) => {
      if ((OCCUPANCY_LAYERS[e.layer] & layers) !== 0 && pointShapeDistance(e.shape, x, z) === 0) out.push(e);
      return false;
    });
    out.sort((a, b) => a.id - b.id);
    return out;
  }

  /** Bits des couches présentes au point (x, z). */
  maskAt(x: number, z: number, layers: number = ALL_LAYERS): number {
    let bits = 0;
    for (const e of this.queryPoint(x, z, layers)) bits |= OCCUPANCY_LAYERS[e.layer];
    return bits;
  }

  /**
   * Rasterise les couches demandées sur une grille de `resolution`² sommets, convention du
   * terrain des contrats : `out[row * resolution + col]`, x = −sizeM/2 + col·sizeM/(resolution−1).
   * Chaque texel reçoit l'union des bits des entrées qui contiennent son sommet.
   */
  rasterize(layers: number, resolution: number): Uint8Array {
    if (!Number.isInteger(resolution) || resolution < 2) throw new RangeError(`rasterize : résolution invalide (${resolution})`);
    const out = new Uint8Array(resolution * resolution);
    const step = this.sizeM / (resolution - 1);
    const last = resolution - 1;
    for (const e of this.entries) {
      if (!e) continue;
      const bit = OCCUPANCY_LAYERS[e.layer];
      if ((bit & layers) === 0) continue;
      const b = e.shape.bounds;
      const c0 = Math.max(0, Math.ceil((b.minX + this.half) / step));
      const c1 = Math.min(last, Math.floor((b.maxX + this.half) / step));
      const r0 = Math.max(0, Math.ceil((b.minZ + this.half) / step));
      const r1 = Math.min(last, Math.floor((b.maxZ + this.half) / step));
      for (let r = r0; r <= r1; r++) {
        const z = -this.half + r * step;
        for (let c = c0; c <= c1; c++) {
          const i = r * resolution + c;
          if (((out[i] as number) & bit) !== 0) continue;
          if (pointShapeDistance(e.shape, -this.half + c * step, z) === 0) out[i] = (out[i] as number) | bit;
        }
      }
    }
    return out;
  }

  // -------------------------------------------------------------------------------------

  private store(layer: OccupancyLayer, shape: Shape2D, data: number): number {
    const id = this.entries.length;
    const entry: OccupancyEntry = { id, layer, shape, data };
    this.entries.push(entry);
    if (id >= this.stamps.length) {
      const grown = new Uint32Array(this.stamps.length * 2);
      grown.set(this.stamps);
      this.stamps = grown;
    }
    const [c0, r0, c1, r1] = this.cellRange(shape.bounds, 0);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const k = r * this.cells + c;
        const bucket = this.grid[k];
        if (bucket) bucket.push(id);
        else this.grid[k] = [id];
      }
    }
    if (layer === "footprint") this.liveFootprints++;
    else this.liveMasks++;
    return id;
  }

  private firstHit(shape: Shape2D, layers: number, clearance: number): OccupancyEntry | null {
    let hit: OccupancyEntry | null = null;
    this.visit(shape.bounds, clearance, (e) => {
      if ((OCCUPANCY_LAYERS[e.layer] & layers) !== 0 && shapesIntersect(shape, e.shape, clearance)) {
        hit = e;
        return true;
      }
      return false;
    });
    return hit;
  }

  /** Visite une fois chaque entrée des cellules couvertes par la boîte dilatée ; `fn` renvoie true pour arrêter. */
  private visit(bounds: Aabb2, margin: number, fn: (e: OccupancyEntry) => boolean): void {
    this.stamp = (this.stamp + 1) >>> 0;
    if (this.stamp === 0) {
      this.stamps.fill(0);
      this.stamp = 1;
    }
    const mark = this.stamp;
    const [c0, r0, c1, r1] = this.cellRange(bounds, margin);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bucket = this.grid[r * this.cells + c];
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const id = bucket[k] as number;
          if (this.stamps[id] === mark) continue;
          this.stamps[id] = mark;
          if (fn(this.entries[id] as OccupancyEntry)) return;
        }
      }
    }
  }

  /**
   * Cellules [c0, r0, c1, r1] couvertes par la boîte dilatée. Les indices sont bornés à la
   * grille : une forme hors de la map tombe dans les cellules de bord, ce qui reste correct
   * car le bornage est monotone (deux intervalles qui se recouvrent se recouvrent encore).
   */
  private cellRange(b: Aabb2, margin: number): [number, number, number, number] {
    const n = this.cells - 1;
    const cs = this.cellSizeM;
    const h = this.half;
    const clamp = (v: number) => (v < 0 ? 0 : v > n ? n : v);
    return [
      clamp(Math.floor((b.minX - margin - GRID_SLACK + h) / cs)),
      clamp(Math.floor((b.minZ - margin - GRID_SLACK + h) / cs)),
      clamp(Math.floor((b.maxX + margin + GRID_SLACK + h) / cs)),
      clamp(Math.floor((b.maxZ + margin + GRID_SLACK + h) / cs)),
    ];
  }
}

/** Marge (m) ajoutée aux boîtes pour couvrir la tolérance de contact de `shapesIntersect`. */
const GRID_SLACK = 1e-6;
