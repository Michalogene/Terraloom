/**
 * Grammaire de bâtiments — ARCHITECTURE.md §3.1, étape 6 : « modules assemblés par leurs
 * sockets (mur ↔ mur, mur ↔ toit) ».
 *
 * CONVENTIONS (documentées pour les auteurs de kits, `StyleKit` des contrats) :
 *  - Repère local d'un bâtiment : façade principale vers −Z (comme les préfabriqués du
 *    catalogue), +Y en haut, base à Y = 0, origine au centre de l'emprise.
 *  - Emprise : polygone rectiligne sur la grille `moduleWidthM` (rectangle, L ou U), parcouru
 *    à aire signée positive dans le repère (x, z) ; la première arête est la façade avant
 *    (z = −profondeur/2, parcourue vers +X).
 *  - Modules de façade (`wall`, `door`, `window`) : largeur = k × `moduleWidthM` (bornes X de
 *    l'asset), pivot au centre de la base, face extérieure vers −Z local. Sur une arête de
 *    direction d, le module est tourné pour que son +X local suive d et son −Z regarde dehors.
 *  - `foundation` et `roof` : même largeur que le module de façade qu'ils portent ou coiffent ;
 *    les fondations sont posées à Y = 0, les étages au-dessus, le toit sur le dernier étage.
 *  - `corner` : posé au sommet de l'emprise (pivot = sommet), lacet multiple de 90°.
 *  - Un socket est STRUCTUREL sauf s'il est d'un type réservé (`MARKER_SOCKET_TYPES`). Sa
 *    normale sortante (+Z du socket) doit être alignée sur un axe ; elle désigne l'emplacement
 *    voisin qu'il doit rejoindre : ±d -> module adjacent ou coin, ±Y -> étage voisin, toit ou
 *    fondation. Deux sockets s'apparient s'ils coïncident (≤ 1 cm), ont des normales opposées,
 *    le même type et des rôles compatibles (plug ↔ receptacle, neutral ↔ neutral).
 *
 * L'assemblage est une résolution de contraintes exacte : chaque emplacement reçoit un
 * module (et un lacet pour les coins) tel que TOUS ses sockets structurels trouvent leur
 * partenaire chez les voisins ; un socket qui pointe vers le vide invalide le module. La
 * recherche en profondeur, ordonnée par un tirage déterministe, est bornée ; un échec renvoie
 * null (le solveur se rabat alors sur les préfabriqués du kit).
 *
 * PUR et DÉTERMINISTE : aucune E/S, aucun aléa hors du `rng` fourni, aucune fonction
 * transcendante (rotations par multiples de 90° en entiers exacts, quaternions par demi-angle).
 */
import type { AssetManifest, CatalogSnapshot, Quat, Socket, StyleKit, Vec2, Vec3 } from "@terraloom/contracts";

// =====================================================================================
// constantes
// =====================================================================================

/** Types de sockets réservés (marqueurs) : jamais tenus de s'apparier. */
export const MARKER_SOCKET_TYPES: readonly string[] = ["ground.anchor", "light.point", "light.spot", "spawn.npc", "fx.smoke", "door.entry"];

/** Tolérance (m) de coïncidence de deux sockets appariés. */
export const SOCKET_TOLERANCE_M = 0.01;

/** Rôles de modules d'un kit. */
export const MODULE_ROLES = ["wall", "door", "window", "corner", "roof", "foundation"] as const;
export type ModuleRole = (typeof MODULE_ROLES)[number];

/** Nombre maximal d'essais de pose par assemblage (borne de la recherche). */
export const ASSEMBLY_BUDGET = 6000;

// =====================================================================================
// lacet en (cos, sin) — convention de `rotateYaw` / `quatFromYawDeg`
// =====================================================================================

/** Lacet représenté par (cos, sin) : x' = x·c + z·s, z' = −x·s + z·c. */
export interface Yaw {
  c: number;
  s: number;
}

export const YAW_IDENTITY: Yaw = { c: 1, s: 0 };

/** Les quatre lacets multiples de 90° (0°, 90°, 180°, 270°), en entiers exacts. */
export const YAW90: readonly Yaw[] = [
  { c: 1, s: 0 },
  { c: 0, s: 1 },
  { c: -1, s: 0 },
  { c: 0, s: -1 },
];

/** Composition de deux lacets (somme des angles). */
export function composeYaw(a: Yaw, b: Yaw): Yaw {
  return { c: a.c * b.c - a.s * b.s, s: a.s * b.c + a.c * b.s };
}

/** Applique le lacet au vecteur (x, z). */
export function applyYaw(y: Yaw, x: number, z: number): Vec2 {
  return [x * y.c + z * y.s, -x * y.s + z * y.c];
}

/** Lacet qui tourne l'avant d'un objet (−Z local) vers la direction unitaire (fx, fz). */
export function yawFacing(fx: number, fz: number): Yaw {
  // rotateYaw(0, −1) = (−s, −c) = (fx, fz)
  return { c: -fz, s: -fx };
}

/** Quaternion [x, y, z, w] du lacet, par demi-angle (racines carrées seulement). */
export function quatFromYaw(y: Yaw): Quat {
  const n = Math.sqrt(y.c * y.c + y.s * y.s) || 1;
  const c = y.c / n;
  const s = y.s / n;
  if (s === 0 && c < 0) return [0, 1, 0, 0];
  const ch = Math.sqrt(Math.max(0, (1 + c) / 2));
  const sh = Math.sqrt(Math.max(0, (1 - c) / 2));
  return [0, s < 0 ? -sh : sh, 0, ch];
}

/** Rotation d'un vecteur par un quaternion unitaire [x, y, z, w]. */
export function rotateByQuat(q: Quat, v: Vec3): Vec3 {
  const [qx, qy, qz, qw] = q;
  // t = 2 · (q.xyz × v) ; v' = v + w·t + q.xyz × t
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [v[0] + qw * tx + (qy * tz - qz * ty), v[1] + qw * ty + (qz * tx - qx * tz), v[2] + qw * tz + (qx * ty - qy * tx)];
}

// =====================================================================================
// sockets
// =====================================================================================

export interface StructuralSocket {
  id: string;
  type: string;
  role: Socket["role"];
  /** Position locale (m). */
  position: Vec3;
  /** Normale sortante locale, exactement alignée sur un axe (composantes −1, 0, 1). */
  normal: Vec3;
}

export function isMarkerSocket(type: string): boolean {
  return MARKER_SOCKET_TYPES.includes(type);
}

export function rolesCompatible(a: Socket["role"], b: Socket["role"]): boolean {
  return (a === "neutral" && b === "neutral") || (a === "plug" && b === "receptacle") || (a === "receptacle" && b === "plug");
}

/** Normale sortante (+Z du socket) alignée sur un axe, ou null si elle est oblique. */
export function axisNormal(rotation: Quat): Vec3 | null {
  const n = rotateByQuat(rotation, [0, 0, 1]);
  const out: Vec3 = [0, 0, 0];
  let axes = 0;
  for (let k = 0; k < 3; k++) {
    const v = n[k] as number;
    if (v > 0.999) {
      out[k] = 1;
      axes++;
    } else if (v < -0.999) {
      out[k] = -1;
      axes++;
    } else if (Math.abs(v) > 1e-3) return null;
  }
  return axes === 1 ? out : null;
}

/** Deux sockets placés (repère commun) s'apparient-ils ? */
export function socketsMate(
  a: { type: string; role: Socket["role"]; position: Vec3; normal: Vec3 },
  b: { type: string; role: Socket["role"]; position: Vec3; normal: Vec3 },
): boolean {
  if (a.type !== b.type || !rolesCompatible(a.role, b.role)) return false;
  if (a.normal[0] + b.normal[0] !== 0 || a.normal[1] + b.normal[1] !== 0 || a.normal[2] + b.normal[2] !== 0) return false;
  const dx = a.position[0] - b.position[0];
  const dy = a.position[1] - b.position[1];
  const dz = a.position[2] - b.position[2];
  return dx * dx + dy * dy + dz * dz <= SOCKET_TOLERANCE_M * SOCKET_TOLERANCE_M;
}

// =====================================================================================
// analyse d'un kit
// =====================================================================================

export interface KitModule {
  asset: AssetManifest;
  role: ModuleRole;
  /** Largeur en pas de grille (façade, toit, fondation) ; 0 pour un coin. */
  units: number;
  heightM: number;
  sockets: StructuralSocket[];
  /** Socket `door.entry` éventuel. */
  doorMarker: Vec3 | null;
}

export interface PrefabInfo {
  asset: AssetManifest;
  /** Demi-côtés de l'emprise (x, z) en mètres (cercle : carré englobant). */
  halfX: number;
  halfZ: number;
  /** Porte en repère local (socket `door.entry`, sinon milieu de la façade −Z). */
  door: Vec3;
  /** Pente maximale (°) tolérée par l'asset. */
  maxSlopeDeg: number;
}

export interface KitAnalysis {
  kit: StyleKit;
  moduleWidthM: number;
  modules: Record<ModuleRole, KitModule[]>;
  prefabs: PrefabInfo[];
  props: AssetManifest[];
  /** Hauteur des fondations (m) : cote de pose du rez-de-chaussée. 0 sans fondations. */
  foundationHeightM: number;
  /** Le kit sait-il assembler un bâtiment ? (essai sur l'emprise la plus simple). */
  assemblable: boolean;
  /** Problèmes relevés (modules ignorés, assemblage impossible…). */
  issues: string[];
}

function moduleInfo(asset: AssetManifest, role: ModuleRole, M: number, issues: string[]): KitModule | null {
  const widthM = asset.bounds.max[0] - asset.bounds.min[0];
  let units = 0;
  if (role !== "corner") {
    const u = Math.round(widthM / M);
    if (u < 1 || Math.abs(widthM - u * M) > 1e-3 * Math.max(1, M)) {
      issues.push(`module « ${asset.id} » (${role}) : largeur ${widthM} m hors de la grille de ${M} m`);
      return null;
    }
    units = u;
  }
  const sockets: StructuralSocket[] = [];
  let doorMarker: Vec3 | null = null;
  for (const s of asset.sockets) {
    if (isMarkerSocket(s.type)) {
      if (s.type === "door.entry" && !doorMarker) doorMarker = [s.position[0], s.position[1], s.position[2]];
      continue;
    }
    const normal = axisNormal(s.rotation);
    if (!normal) {
      issues.push(`module « ${asset.id} » : socket « ${s.id} » à normale oblique`);
      return null;
    }
    sockets.push({ id: s.id, type: s.type, role: s.role, position: [s.position[0], s.position[1], s.position[2]], normal });
  }
  return { asset, role, units, heightM: asset.bounds.max[1] - asset.bounds.min[1], sockets, doorMarker };
}

/** Informations d'un préfabriqué (bâtiment monobloc). */
export function prefabInfo(asset: AssetManifest): PrefabInfo {
  const f = asset.placement.footprint;
  const halfX = f.shape === "rect" ? f.halfExtentsM[0] : f.radiusM;
  const halfZ = f.shape === "rect" ? f.halfExtentsM[1] : f.radiusM;
  const marker = asset.sockets.find((s) => s.type === "door.entry");
  const door: Vec3 = marker ? [marker.position[0], marker.position[1], marker.position[2]] : [0, 0, -halfZ];
  return { asset, halfX, halfZ, door, maxSlopeDeg: asset.placement.maxSlopeDeg };
}

const BUILDING_CATEGORIES: readonly string[] = ["building", "landmark"];

/** Résout et contrôle les modules, préfabriqués et accessoires d'un kit. */
export function analyzeKit(kit: StyleKit, catalog: CatalogSnapshot): KitAnalysis {
  const issues: string[] = [];
  const byId = new Map<string, AssetManifest>();
  for (const a of catalog.assets) byId.set(a.id, a);
  const M = kit.moduleWidthM;
  const modules = { wall: [], door: [], window: [], corner: [], roof: [], foundation: [] } as Record<ModuleRole, KitModule[]>;
  for (const role of MODULE_ROLES) {
    const seen = new Set<string>();
    for (const id of kit.modules[role]) {
      if (seen.has(id)) continue;
      seen.add(id);
      const a = byId.get(id);
      if (!a) {
        issues.push(`module « ${id} » (${role}) absent du catalogue`);
        continue;
      }
      const m = moduleInfo(a, role, M, issues);
      if (m) modules[role].push(m);
    }
  }
  const prefabs: PrefabInfo[] = [];
  for (const id of kit.prefabs) {
    const a = byId.get(id);
    if (!a) {
      issues.push(`préfabriqué « ${id} » absent du catalogue`);
      continue;
    }
    if (!BUILDING_CATEGORIES.includes(a.category)) {
      issues.push(`préfabriqué « ${id} » : catégorie « ${a.category} » ignorée`);
      continue;
    }
    if (!prefabs.some((p) => p.asset.id === id)) prefabs.push(prefabInfo(a));
  }
  const props: AssetManifest[] = [];
  for (const id of kit.props) {
    const a = byId.get(id);
    if (!a) {
      issues.push(`accessoire « ${id} » absent du catalogue`);
      continue;
    }
    if (!props.some((p) => p.id === id)) props.push(a);
  }
  // cote des fondations : la plus fréquente (puis la plus basse) parmi les fondations
  let foundationHeightM = 0;
  if (modules.foundation.length > 0) {
    const heights = modules.foundation.map((m) => {
      let top = -Infinity;
      for (const s of m.sockets) if (s.normal[1] === 1 && s.position[1] > top) top = s.position[1];
      return top > -Infinity ? top : m.asset.bounds.max[1];
    });
    let best = heights[0] as number;
    let bestCount = 0;
    for (const h of heights) {
      let count = 0;
      for (const k of heights) if (Math.abs(k - h) <= SOCKET_TOLERANCE_M) count++;
      if (count > bestCount || (count === bestCount && h < best)) {
        best = h;
        bestCount = count;
      }
    }
    foundationHeightM = best;
  }
  const analysis: KitAnalysis = { kit, moduleWidthM: M, modules, prefabs, props, foundationHeightM, assemblable: false, issues };
  const facade = modules.wall.length + modules.window.length;
  if (modules.door.length > 0 && facade > 0) {
    // essai : la plus petite emprise rectangulaire admise par les largeurs disponibles
    const probe = createSeqRng(0x9e3779b9);
    const floors = Math.max(1, Math.round(kit.floors[0]));
    for (let w = 1; w <= 6 && !analysis.assemblable; w++)
      for (let d = 1; d <= 6 && !analysis.assemblable; d++) {
        const fp = footprintPolygon("rect", w, d, false, 0, 0);
        if (assembleBuilding(analysis, fp, floors, probe, ASSEMBLY_BUDGET)) analysis.assemblable = true;
      }
    if (!analysis.assemblable) issues.push("aucun assemblage valide : sockets incompatibles ou rôles manquants");
  } else if (facade > 0 || modules.door.length > 0 || modules.roof.length > 0) {
    issues.push("modules incomplets : il faut au moins une porte et un mur ou une fenêtre");
  }
  return analysis;
}

/** Petit générateur congruentiel pour l'essai d'assemblage du kit (indépendant de la graine). */
function createSeqRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
    return a / 4294967296;
  };
}

// =====================================================================================
// emprises
// =====================================================================================

export type FootprintShape = StyleKit["footprints"][number]["shape"];

export interface FootprintPlan {
  shape: FootprintShape;
  widthUnits: number;
  depthUnits: number;
  /** Sommets en pas de grille, centrés, aire signée > 0 dans le repère (x, z) ; arête 0 = façade avant. */
  polygon: Vec2[];
}

/**
 * Polygone d'emprise (en pas de grille) : rectangle W × D, L (coin arrière retiré, `mirror` à
 * gauche) ou U (encoche arrière). `cutW` × `cutD` = taille de l'entaille (bornée).
 */
export function footprintPolygon(shape: FootprintShape, W: number, D: number, mirror: boolean, cutW: number, cutD: number): FootprintPlan {
  const hx = W / 2;
  const hz = D / 2;
  if (shape === "l_shape" && W >= 2 && D >= 2) {
    const a = Math.min(W - 1, Math.max(1, cutW));
    const b = Math.min(D - 1, Math.max(1, cutD));
    const polygon: Vec2[] = mirror
      ? [
          [-hx, -hz],
          [hx, -hz],
          [hx, hz],
          [-hx + a, hz],
          [-hx + a, hz - b],
          [-hx, hz - b],
        ]
      : [
          [-hx, -hz],
          [hx, -hz],
          [hx, hz - b],
          [hx - a, hz - b],
          [hx - a, hz],
          [-hx, hz],
        ];
    return { shape, widthUnits: W, depthUnits: D, polygon };
  }
  if (shape === "u_shape" && W >= 3 && D >= 2) {
    const a = Math.min(W - 2, Math.max(1, cutW));
    const b = Math.min(D - 1, Math.max(1, cutD));
    const left = Math.floor((W - a) / 2);
    const x0 = -hx + left;
    const polygon: Vec2[] = [
      [-hx, -hz],
      [hx, -hz],
      [hx, hz],
      [x0 + a, hz],
      [x0 + a, hz - b],
      [x0, hz - b],
      [x0, hz],
      [-hx, hz],
    ];
    return { shape, widthUnits: W, depthUnits: D, polygon };
  }
  return {
    shape: "rect",
    widthUnits: W,
    depthUnits: D,
    polygon: [
      [-hx, -hz],
      [hx, -hz],
      [hx, hz],
      [-hx, hz],
    ],
  };
}

/** Tire une emprise du kit (pondérée par `weight`) dont la taille tient dans maxW × maxD pas. */
export function pickFootprint(kit: StyleKit, rng: () => number, maxW: number, maxD: number): FootprintPlan | null {
  const options: { shape: FootprintShape; w0: number; w1: number; d0: number; d1: number; weight: number }[] = [];
  for (const f of kit.footprints) {
    const w0 = Math.max(1, Math.ceil(f.widthModules[0] - 1e-9));
    const d0 = Math.max(1, Math.ceil(f.depthModules[0] - 1e-9));
    const w1 = Math.min(Math.floor(maxW + 1e-9), Math.floor(f.widthModules[1] + 1e-9));
    const d1 = Math.min(Math.floor(maxD + 1e-9), Math.floor(f.depthModules[1] + 1e-9));
    if (w1 < w0 || d1 < d0) continue;
    options.push({ shape: f.shape, w0, w1, d0, d1, weight: f.weight });
  }
  if (options.length === 0) return null;
  let total = 0;
  for (const o of options) total += o.weight;
  let pick = rng() * total;
  let chosen = options[options.length - 1] as (typeof options)[number];
  for (const o of options) {
    pick -= o.weight;
    if (pick < 0) {
      chosen = o;
      break;
    }
  }
  const W = chosen.w0 + Math.min(chosen.w1 - chosen.w0, Math.floor(rng() * (chosen.w1 - chosen.w0 + 1)));
  const D = chosen.d0 + Math.min(chosen.d1 - chosen.d0, Math.floor(rng() * (chosen.d1 - chosen.d0 + 1)));
  const mirror = rng() < 0.5;
  const cutW = 1 + Math.floor(rng() * Math.max(1, Math.floor(W / 2)));
  const cutD = 1 + Math.floor(rng() * Math.max(1, Math.floor(D / 2)));
  return footprintPolygon(chosen.shape, W, D, mirror, cutW, cutD);
}

// =====================================================================================
// assemblage
// =====================================================================================

export interface ModulePlacement {
  module: KitModule;
  /** Position locale du pivot (repère du bâtiment, m). */
  position: Vec3;
  /** Lacet local (multiple de 90°, entiers exacts). */
  yaw: Yaw;
  /** Étage (−1 : fondations ; `floors` : toit). */
  level: number;
}

export interface Assembly {
  footprint: FootprintPlan;
  floors: number;
  placements: ModulePlacement[];
  /** Porte (repère du bâtiment). */
  door: Vec3;
  /** Boîte englobante locale (x, z) de tous les modules. */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  heightM: number;
  /** Nombre de paires de sockets appariées. */
  pairs: number;
}

type LevelKind = "foundation" | "floor" | "roof";

interface Level {
  kind: LevelKind;
  /** Étage du contrat (−1 fondations, 0.. étages, F toit). */
  index: number;
  y: number;
}

interface Slot {
  facade: boolean;
  level: number;
  /** Façade : arête et rang de travée ; coin : sommet. */
  edge: number;
  span: number;
  vertex: number;
  /** Position locale du pivot et lacet imposé (façade). */
  position: Vec3;
  yaw: Yaw | null;
  units: number;
  pool: KitModule[];
  door: boolean;
  /** Voisins statiques : droite/sortant, gauche/entrant, dessus, dessous. */
  right: number;
  left: number;
  up: number;
  down: number;
  /** Façade : direction de l'arête. Coin : directions entrante et sortante. */
  dir: Vec2;
  dirOut: Vec2;
}

interface PlacedSocket {
  type: string;
  role: Socket["role"];
  position: Vec3;
  normal: Vec3;
  /** Emplacement voisin visé. */
  target: number;
}

const NONE = -1;

/** Découpe une longueur entière en largeurs disponibles (tirage déterministe), ou null. */
export function partitionLength(length: number, widths: readonly number[], rng: () => number): number[] | null {
  const ok = new Uint8Array(length + 1);
  ok[0] = 1;
  for (let l = 1; l <= length; l++) for (const w of widths) if (w <= l && ok[l - w]) ok[l] = 1;
  if (!ok[length]) return null;
  const out: number[] = [];
  let rest = length;
  while (rest > 0) {
    const choices = widths.filter((w) => w <= rest && ok[rest - w]);
    const w = choices[Math.floor(rng() * choices.length) % choices.length] as number;
    out.push(w);
    rest -= w;
  }
  return out;
}

function unitsOf(pool: readonly KitModule[]): number[] {
  const out: number[] = [];
  for (const m of pool) if (!out.includes(m.units)) out.push(m.units);
  return out.sort((a, b) => a - b);
}

function intersect(a: readonly number[], b: readonly number[]): number[] {
  return a.filter((x) => b.includes(x));
}

function shuffled<T>(items: readonly T[], rng: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1)) % (i + 1);
    const t = out[i] as T;
    out[i] = out[j] as T;
    out[j] = t;
  }
  return out;
}

/**
 * Assemble un bâtiment modulaire de `floors` étages sur l'emprise donnée. Renvoie null si
 * aucune combinaison de modules ne satisfait tous les sockets dans le budget de recherche.
 */
export function assembleBuilding(kitA: KitAnalysis, footprint: FootprintPlan, floors: number, rng: () => number, budget = ASSEMBLY_BUDGET): Assembly | null {
  const M = kitA.moduleWidthM;
  const fh = kitA.kit.floorHeightM;
  const mods = kitA.modules;
  if (mods.door.length === 0 || mods.wall.length + mods.window.length === 0 || floors < 1) return null;
  const facadePool = [...mods.wall, ...mods.window];
  const hasFoundation = mods.foundation.length > 0;
  const hasRoof = mods.roof.length > 0;
  const hasCorners = mods.corner.length > 0;
  const yBase = hasFoundation ? kitA.foundationHeightM : 0;

  const levels: Level[] = [];
  if (hasFoundation) levels.push({ kind: "foundation", index: -1, y: 0 });
  for (let f = 0; f < floors; f++) levels.push({ kind: "floor", index: f, y: yBase + f * fh });
  if (hasRoof) levels.push({ kind: "roof", index: floors, y: yBase + floors * fh });

  // largeurs admissibles pour une colonne complète (fondation, étages, toit)
  let stack = unitsOf(facadePool);
  if (hasFoundation) stack = intersect(stack, unitsOf(mods.foundation));
  if (hasRoof) stack = intersect(stack, unitsOf(mods.roof));
  let doorWidths = unitsOf(mods.door);
  if (hasFoundation) doorWidths = intersect(doorWidths, unitsOf(mods.foundation));
  if (hasRoof) doorWidths = intersect(doorWidths, unitsOf(mods.roof));
  if (floors > 1) doorWidths = intersect(doorWidths, unitsOf(facadePool));
  if (stack.length === 0 || doorWidths.length === 0) return null;

  // travées de chaque arête (identiques à tous les niveaux)
  const poly = footprint.polygon;
  const nV = poly.length;
  const spans: number[][] = [];
  let doorSpan = -1;
  for (let e = 0; e < nV; e++) {
    const a = poly[e] as Vec2;
    const b = poly[(e + 1) % nV] as Vec2;
    const len = Math.round(Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]));
    if (e === 0) {
      let best: number[] | null = null;
      let bestScore = Infinity;
      for (const wd of doorWidths) {
        if (wd > len) continue;
        for (let left = 0; left + wd <= len; left++) {
          const l = left === 0 ? [] : partitionLength(left, stack, rng);
          const r = len - left - wd === 0 ? [] : partitionLength(len - left - wd, stack, rng);
          if (!l || !r) continue;
          const score = Math.abs(left + wd / 2 - len / 2);
          if (score < bestScore) {
            bestScore = score;
            best = [...l, wd, ...r];
            doorSpan = l.length;
          }
        }
      }
      if (!best) return null;
      spans.push(best);
    } else {
      const p = partitionLength(len, stack, rng);
      if (!p) return null;
      spans.push(p);
    }
  }

  // emplacements
  const slots: Slot[] = [];
  const facadeIndex: number[][][] = levels.map(() => spans.map((sp) => sp.map(() => NONE)));
  const cornerIndex: number[][] = levels.map(() => new Array<number>(nV).fill(NONE));
  const dirs: Vec2[] = [];
  for (let e = 0; e < nV; e++) {
    const a = poly[e] as Vec2;
    const b = poly[(e + 1) % nV] as Vec2;
    const dx = Math.sign(b[0] - a[0]);
    const dz = Math.sign(b[1] - a[1]);
    dirs.push([dx, dz]);
  }
  levels.forEach((lv, li) => {
    for (let e = 0; e < nV; e++) {
      if (hasCorners && lv.kind === "floor") {
        const v = poly[e] as Vec2;
        cornerIndex[li]![e] = slots.length;
        slots.push({
          facade: false,
          level: li,
          edge: e,
          span: -1,
          vertex: e,
          position: [v[0] * M, lv.y, v[1] * M],
          yaw: null,
          units: 0,
          pool: mods.corner,
          door: false,
          right: NONE,
          left: NONE,
          up: NONE,
          down: NONE,
          dir: dirs[(e + nV - 1) % nV] as Vec2,
          dirOut: dirs[e] as Vec2,
        });
      }
      const a = poly[e] as Vec2;
      const d = dirs[e] as Vec2;
      let t = 0;
      (spans[e] as number[]).forEach((w, j) => {
        const isDoor = lv.kind === "floor" && lv.index === 0 && e === 0 && j === doorSpan;
        const pool =
          lv.kind === "foundation"
            ? mods.foundation
            : lv.kind === "roof"
              ? mods.roof
              : isDoor
                ? mods.door
                : facadePool;
        facadeIndex[li]![e]![j] = slots.length;
        const cx = (a[0] + d[0] * (t + w / 2)) * M;
        const cz = (a[1] + d[1] * (t + w / 2)) * M;
        slots.push({
          facade: true,
          level: li,
          edge: e,
          span: j,
          vertex: -1,
          position: [cx, lv.y, cz],
          // +X local suit d : c = dx, s = −dz
          yaw: { c: d[0], s: -d[1] === 0 ? 0 : -d[1] },
          units: w,
          pool: pool.filter((m) => m.units === w),
          door: isDoor,
          right: NONE,
          left: NONE,
          up: NONE,
          down: NONE,
          dir: d,
          dirOut: d,
        });
        t += w;
      });
    }
  });
  // voisins statiques
  for (const s of slots) {
    const li = s.level;
    if (s.facade) {
      const row = facadeIndex[li]![s.edge] as number[];
      s.right = s.span + 1 < row.length ? (row[s.span + 1] as number) : (cornerIndex[li]![(s.edge + 1) % nV] as number);
      s.left = s.span > 0 ? (row[s.span - 1] as number) : (cornerIndex[li]![s.edge] as number);
      s.up = li + 1 < levels.length ? (facadeIndex[li + 1]![s.edge]![s.span] as number) : NONE;
      s.down = li > 0 ? (facadeIndex[li - 1]![s.edge]![s.span] as number) : NONE;
    } else {
      const prevEdge = (s.vertex + nV - 1) % nV;
      const prevRow = facadeIndex[li]![prevEdge] as number[];
      s.left = prevRow[prevRow.length - 1] as number;
      s.right = facadeIndex[li]![s.vertex]![0] as number;
      s.up = li + 1 < levels.length ? (cornerIndex[li + 1]![s.vertex] as number) : NONE;
      s.down = li > 0 ? (cornerIndex[li - 1]![s.vertex] as number) : NONE;
    }
  }

  /** Emplacement visé par un socket de normale n posé dans l'emplacement s. */
  const resolve = (s: Slot, n: Vec3): number => {
    if (n[1] === 1) return s.up;
    if (n[1] === -1) return s.down;
    if (s.facade) {
      if (n[0] === s.dir[0] && n[2] === s.dir[1]) return s.right;
      if (n[0] === -s.dir[0] && n[2] === -s.dir[1]) return s.left;
      return NONE;
    }
    if (n[0] === -s.dir[0] && n[2] === -s.dir[1]) return s.left;
    if (n[0] === s.dirOut[0] && n[2] === s.dirOut[1]) return s.right;
    return NONE;
  };

  const placedModule: (KitModule | null)[] = slots.map(() => null);
  const placedYaw: (Yaw | null)[] = slots.map(() => null);
  const placedSockets: (PlacedSocket[] | null)[] = slots.map(() => null);

  const transformSockets = (s: Slot, m: KitModule, yaw: Yaw): PlacedSocket[] | null => {
    const out: PlacedSocket[] = [];
    for (const k of m.sockets) {
      const [px, pz] = applyYaw(yaw, k.position[0], k.position[2]);
      const [nx, nz] = applyYaw(yaw, k.normal[0], k.normal[2]);
      const normal: Vec3 = [nx === 0 ? 0 : nx, k.normal[1], nz === 0 ? 0 : nz];
      const target = resolve(s, normal);
      if (target === NONE) return null;
      out.push({ type: k.type, role: k.role, position: [s.position[0] + px, s.position[1] + k.position[1], s.position[2] + pz], normal, target });
    }
    return out;
  };

  /** Interface entre l'emplacement i (sockets `mine`) et le voisin posé j : appariement parfait ? */
  const interfaceOk = (i: number, mine: PlacedSocket[], j: number): boolean => {
    const theirs = placedSockets[j] as PlacedSocket[];
    const a = mine.filter((p) => p.target === j);
    const b = theirs.filter((p) => p.target === i);
    if (a.length !== b.length) return false;
    const used = new Uint8Array(b.length);
    for (const p of a) {
      let hit = -1;
      for (let k = 0; k < b.length; k++)
        if (!used[k] && socketsMate(p, b[k] as PlacedSocket)) {
          hit = k;
          break;
        }
      if (hit < 0) return false;
      used[hit] = 1;
    }
    return true;
  };

  // ordre de candidats (fixé une fois par emplacement, tirage déterministe)
  const candidates: { m: KitModule; yaw: Yaw }[][] = slots.map((s) => {
    if (!s.facade) {
      const out: { m: KitModule; yaw: Yaw }[] = [];
      for (const m of shuffled(s.pool, rng)) for (const y of YAW90) out.push({ m, yaw: y });
      return out;
    }
    const yaw = s.yaw as Yaw;
    const lv = levels[s.level] as Level;
    if (lv.kind === "floor" && !s.door) {
      const windows = shuffled(s.pool.filter((m) => m.role === "window"), rng);
      const walls = shuffled(s.pool.filter((m) => m.role === "wall"), rng);
      const first = rng() < 0.55 ? windows : walls;
      const second = first === windows ? walls : windows;
      return [...first, ...second].map((m) => ({ m, yaw }));
    }
    return shuffled(s.pool, rng).map((m) => ({ m, yaw }));
  });

  let attempts = 0;
  const neighborsOf = (s: Slot): number[] => [s.right, s.left, s.up, s.down];
  const solve = (i: number): boolean => {
    if (i === slots.length) return true;
    const s = slots[i] as Slot;
    for (const cand of candidates[i] as { m: KitModule; yaw: Yaw }[]) {
      if (++attempts > budget) return false;
      const mine = transformSockets(s, cand.m, cand.yaw);
      if (!mine) continue;
      let ok = true;
      for (const j of neighborsOf(s)) {
        if (j === NONE || placedSockets[j] === null) continue;
        if (!interfaceOk(i, mine, j)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      placedModule[i] = cand.m;
      placedYaw[i] = cand.yaw;
      placedSockets[i] = mine;
      if (solve(i + 1)) return true;
      placedModule[i] = null;
      placedYaw[i] = null;
      placedSockets[i] = null;
      if (attempts > budget) return false;
    }
    return false;
  };
  if (!solve(0)) return null;

  const placements: ModulePlacement[] = slots.map((s, i) => ({
    module: placedModule[i] as KitModule,
    position: [s.position[0], s.position[1], s.position[2]],
    yaw: placedYaw[i] as Yaw,
    level: (levels[s.level] as Level).index,
  }));
  // contrôle indépendant : aucun socket structurel orphelin
  if (findUnpairedSockets(placements.map((p) => ({ module: p.module, position: p.position, yaw: p.yaw }))).length > 0) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let top = 0;
  let pairs = 0;
  let door: Vec3 = [0, yBase, -footprint.depthUnits * M * 0.5];
  placements.forEach((p) => {
    const b = p.module.asset.bounds;
    for (const [lx, lz] of [
      [b.min[0], b.min[2]],
      [b.max[0], b.min[2]],
      [b.max[0], b.max[2]],
      [b.min[0], b.max[2]],
    ] as Vec2[]) {
      const [x, z] = applyYaw(p.yaw, lx, lz);
      minX = Math.min(minX, p.position[0] + x);
      maxX = Math.max(maxX, p.position[0] + x);
      minZ = Math.min(minZ, p.position[2] + z);
      maxZ = Math.max(maxZ, p.position[2] + z);
    }
    top = Math.max(top, p.position[1] + b.max[1]);
    pairs += p.module.sockets.length;
    if (p.module.role === "door" && p.level === 0) {
      const local: Vec3 = p.module.doorMarker ?? [0, 0, b.min[2]];
      const [x, z] = applyYaw(p.yaw, local[0], local[2]);
      door = [p.position[0] + x, p.position[1] + local[1], p.position[2] + z];
    }
  });
  return { footprint, floors, placements, door, minX, maxX, minZ, maxZ, heightM: top, pairs: pairs / 2 };
}

// =====================================================================================
// contrôle d'appariement (indépendant de la recherche)
// =====================================================================================

export interface SocketCheckInput {
  module: KitModule;
  position: Vec3;
  yaw: Yaw;
}

export interface UnpairedSocket {
  placement: number;
  socketId: string;
  reason: "no_partner" | "ambiguous";
}

/**
 * Sockets structurels sans partenaire unique dans un ensemble de modules posés (repère commun).
 * Ne dépend que de la géométrie : sert de preuve à la recherche et d'oracle aux tests.
 */
export function findUnpairedSockets(placements: readonly SocketCheckInput[]): UnpairedSocket[] {
  const all: { placement: number; id: string; type: string; role: Socket["role"]; position: Vec3; normal: Vec3 }[] = [];
  placements.forEach((p, k) => {
    for (const s of p.module.sockets) {
      const [px, pz] = applyYaw(p.yaw, s.position[0], s.position[2]);
      const [nx, nz] = applyYaw(p.yaw, s.normal[0], s.normal[2]);
      all.push({
        placement: k,
        id: s.id,
        type: s.type,
        role: s.role,
        position: [p.position[0] + px, p.position[1] + s.position[1], p.position[2] + pz],
        normal: [nx === 0 ? 0 : nx, s.normal[1], nz === 0 ? 0 : nz],
      });
    }
  });
  // tri spatial pour éviter le quadratique sur les grands bâtiments
  const order = all.map((_x, i) => i).sort((a, b) => (all[a] as (typeof all)[number]).position[0] - (all[b] as (typeof all)[number]).position[0] || a - b);
  const out: UnpairedSocket[] = [];
  for (let oi = 0; oi < order.length; oi++) {
    const i = order[oi] as number;
    const a = all[i] as (typeof all)[number];
    let partners = 0;
    for (let oj = oi - 1; oj >= 0; oj--) {
      const b = all[order[oj] as number] as (typeof all)[number];
      if (a.position[0] - b.position[0] > SOCKET_TOLERANCE_M) break;
      if (b.placement !== a.placement && socketsMate(a, b)) partners++;
    }
    for (let oj = oi + 1; oj < order.length; oj++) {
      const b = all[order[oj] as number] as (typeof all)[number];
      if (b.position[0] - a.position[0] > SOCKET_TOLERANCE_M) break;
      if (b.placement !== a.placement && socketsMate(a, b)) partners++;
    }
    if (partners !== 1) out.push({ placement: a.placement, socketId: a.id, reason: partners === 0 ? "no_partner" : "ambiguous" });
  }
  out.sort((p, q) => p.placement - q.placement || (p.socketId < q.socketId ? -1 : p.socketId > q.socketId ? 1 : 0));
  return out;
}
