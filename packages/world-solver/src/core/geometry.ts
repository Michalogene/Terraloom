/**
 * Géométrie 2D du plan XZ (vue du dessus), en mètres, espace monde canonique des contrats :
 * +X = Est, +Z = Sud, lacet autour de +Y (convention de `quatFromYawDeg`).
 *
 * Toute emprise est une **forme convexe arrondie** : un noyau convexe (point, segment ou
 * polygone convexe) dilaté d'un rayon. Disque = point + r, capsule = segment + r,
 * rectangle orienté = polygone à 4 sommets + 0. Une seule routine de distance couvre
 * donc toutes les paires de formes, ce qui garde le test de chevauchement exact et unique.
 *
 * PUR : aucune E/S, aucun aléa, aucune API Node.
 */
import type { Footprint, Vec2 } from "@terraloom/contracts";

/** Tolérance (m) : deux formes plus proches que cela sont considérées comme se touchant. */
export const GEOMETRY_EPSILON = 1e-9;

/** Boîte englobante alignée sur les axes, dans le plan XZ. */
export interface Aabb2 {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

/**
 * Forme convexe arrondie. `verts` = sommets du noyau (x0, z0, x1, z1, …), 1 à N sommets,
 * polygones en ordre anti-horaire dans le repère (x, z). `bounds` inclut le rayon.
 */
export interface Shape2D {
  readonly kind: "disk" | "capsule" | "rect" | "polygon";
  readonly verts: Float64Array;
  readonly radius: number;
  readonly bounds: Aabb2;
}

// ---------------------------------------------------------------------------------------
// trigonométrie en degrés, exacte sur les multiples de 90°
// ---------------------------------------------------------------------------------------

/**
 * [cos, sin] d'un angle en degrés. Les multiples de 90° renvoient des valeurs exactes
 * (0, ±1), ce qui garde les modules architecturaux alignés au bit près.
 */
export function cosSinDeg(deg: number): [number, number] {
  const q = deg / 90;
  if (Number.isInteger(q)) {
    switch (((q % 4) + 4) % 4) {
      case 0:
        return [1, 0];
      case 1:
        return [0, 1];
      case 2:
        return [-1, 0];
      default:
        return [0, -1];
    }
  }
  const r = (deg * Math.PI) / 180;
  return [Math.cos(r), Math.sin(r)];
}

/**
 * Tourne le vecteur local (lx, lz) d'un lacet `yawDeg` autour de +Y, exactement comme le
 * quaternion `quatFromYawDeg(yawDeg)` des contrats : x = lx·cos + lz·sin, z = −lx·sin + lz·cos.
 */
export function rotateYaw(lx: number, lz: number, yawDeg: number): Vec2 {
  const [c, s] = cosSinDeg(yawDeg);
  return [lx * c + lz * s, -lx * s + lz * c];
}

// ---------------------------------------------------------------------------------------
// prédicats et distances élémentaires
// ---------------------------------------------------------------------------------------

/** Produit vectoriel 2D (b − a) × (c − a). > 0 : c à gauche de ab dans le repère (x, z). */
export function cross(ax: number, az: number, bx: number, bz: number, cx: number, cz: number): number {
  return (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
}

/** Distance du point p au segment [a, b] (segment dégénéré accepté). */
export function pointSegmentDistance(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let t = 0;
  if (len2 > 0) {
    t = ((px - ax) * dx + (pz - az) * dz) / len2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function onSegment(ax: number, az: number, bx: number, bz: number, px: number, pz: number): boolean {
  return Math.min(ax, bx) <= px && px <= Math.max(ax, bx) && Math.min(az, bz) <= pz && pz <= Math.max(az, bz);
}

/** Les segments fermés [a, b] et [c, d] se coupent-ils (contact et colinéarité compris) ? */
export function segmentsIntersect(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): boolean {
  // Boîtes englobantes disjointes : pas de contact. Sans ce test, deux segments presque colinéaires et
  // éloignés passent le test des signes (produits vectoriels de l'ordre de l'erreur d'arrondi, de signes
  // opposés) et sont déclarés sécants.
  if (Math.max(ax, bx) < Math.min(cx, dx) || Math.max(cx, dx) < Math.min(ax, bx) || Math.max(az, bz) < Math.min(cz, dz) || Math.max(cz, dz) < Math.min(az, bz)) return false;
  const d1 = cross(cx, cz, dx, dz, ax, az);
  const d2 = cross(cx, cz, dx, dz, bx, bz);
  const d3 = cross(ax, az, bx, bz, cx, cz);
  const d4 = cross(ax, az, bx, bz, dx, dz);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  if (d1 === 0 && onSegment(cx, cz, dx, dz, ax, az)) return true;
  if (d2 === 0 && onSegment(cx, cz, dx, dz, bx, bz)) return true;
  if (d3 === 0 && onSegment(ax, az, bx, bz, cx, cz)) return true;
  if (d4 === 0 && onSegment(ax, az, bx, bz, dx, dz)) return true;
  return false;
}

/** Distance entre les segments fermés [a, b] et [c, d] (segments dégénérés acceptés). */
export function segmentSegmentDistance(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): number {
  if (segmentsIntersect(ax, az, bx, bz, cx, cz, dx, dz)) return 0;
  return Math.min(
    pointSegmentDistance(ax, az, cx, cz, dx, dz),
    pointSegmentDistance(bx, bz, cx, cz, dx, dz),
    pointSegmentDistance(cx, cz, ax, az, bx, bz),
    pointSegmentDistance(dx, dz, ax, az, bx, bz),
  );
}

// ---------------------------------------------------------------------------------------
// constructeurs de formes
// ---------------------------------------------------------------------------------------

function assertFinite(label: string, ...values: number[]): void {
  for (const v of values) if (!Number.isFinite(v)) throw new RangeError(`${label} : valeur non finie (${v})`);
}

function makeShape(kind: Shape2D["kind"], verts: Float64Array, radius: number): Shape2D {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < verts.length; i += 2) {
    const x = verts[i] as number;
    const z = verts[i + 1] as number;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { kind, verts, radius, bounds: { minX: minX - radius, minZ: minZ - radius, maxX: maxX + radius, maxZ: maxZ + radius } };
}

/** Disque de centre (cx, cz) et de rayon r ≥ 0 (r = 0 : point). */
export function disk(cx: number, cz: number, radius: number): Shape2D {
  assertFinite("disk", cx, cz, radius);
  if (radius < 0) throw new RangeError(`disk : rayon négatif (${radius})`);
  return makeShape("disk", Float64Array.of(cx, cz), radius);
}

/** Capsule : segment [a, b] dilaté de r (tronçon de route, de rivière, de mur). */
export function capsule(ax: number, az: number, bx: number, bz: number, radius: number): Shape2D {
  assertFinite("capsule", ax, az, bx, bz, radius);
  if (radius < 0) throw new RangeError(`capsule : rayon négatif (${radius})`);
  return makeShape("capsule", Float64Array.of(ax, az, bx, bz), radius);
}

/**
 * Rectangle orienté de centre (cx, cz), demi-côtés (hx, hz) selon ses axes locaux X et Z,
 * tourné du lacet `yawDeg` autour de +Y (même convention que `quatFromYawDeg`).
 */
export function orientedRect(cx: number, cz: number, hx: number, hz: number, yawDeg = 0): Shape2D {
  assertFinite("orientedRect", cx, cz, hx, hz, yawDeg);
  if (hx < 0 || hz < 0) throw new RangeError(`orientedRect : demi-côté négatif (${hx}, ${hz})`);
  const [c, s] = cosSinDeg(yawDeg);
  // Axes locaux en monde : X local -> (c, -s), Z local -> (s, c).
  const ux = hx * c;
  const uz = -hx * s;
  const vx = hz * s;
  const vz = hz * c;
  // Rectangle dégénéré : on garde un noyau point ou segment (jamais un « polygone » plat,
  // dont le test d'appartenance serait faux le long de la droite porteuse).
  if (hx === 0 && hz === 0) return makeShape("rect", Float64Array.of(cx, cz), 0);
  if (hx === 0) return makeShape("rect", Float64Array.of(cx - vx, cz - vz, cx + vx, cz + vz), 0);
  if (hz === 0) return makeShape("rect", Float64Array.of(cx - ux, cz - uz, cx + ux, cz + uz), 0);
  // (−u−v), (+u−v), (+u+v), (−u+v) : anti-horaire dans le repère (x, z) car cross(u, v) = hx·hz ≥ 0.
  const verts = Float64Array.of(
    cx - ux - vx,
    cz - uz - vz,
    cx + ux - vx,
    cz + uz - vz,
    cx + ux + vx,
    cz + uz + vz,
    cx - ux + vx,
    cz - uz + vz,
  );
  return makeShape("rect", verts, 0);
}

/**
 * Polygone convexe (≥ 3 sommets non alignés), dilaté de `radius`. L'ordre des sommets est
 * libre ; il est normalisé en anti-horaire. Lève une RangeError si le polygone n'est pas
 * convexe : découper d'abord un polygone concave avec `triangulate`.
 */
export function convexPolygon(points: readonly Vec2[], radius = 0): Shape2D {
  if (points.length < 3) throw new RangeError("convexPolygon : au moins 3 sommets");
  for (const [x, z] of points) assertFinite("convexPolygon", x, z);
  assertFinite("convexPolygon", radius);
  if (radius < 0) throw new RangeError(`convexPolygon : rayon négatif (${radius})`);
  const pts = dedupeClosing(points);
  const area = signedArea(pts);
  if (area === 0) throw new RangeError("convexPolygon : polygone d'aire nulle");
  const ordered = area > 0 ? pts : pts.slice().reverse();
  const n = ordered.length;
  for (let i = 0; i < n; i++) {
    const a = ordered[i] as Vec2;
    const b = ordered[(i + 1) % n] as Vec2;
    const c = ordered[(i + 2) % n] as Vec2;
    if (cross(a[0], a[1], b[0], b[1], c[0], c[1]) < 0) throw new RangeError("convexPolygon : polygone non convexe");
  }
  const verts = new Float64Array(n * 2);
  ordered.forEach(([x, z], i) => {
    verts[2 * i] = x;
    verts[2 * i + 1] = z;
  });
  return makeShape("polygon", verts, radius);
}

/** Emprise d'un asset du catalogue posée en (x, z), tournée de `yawDeg`, mise à l'échelle uniforme `scale`. */
export function footprintShape(footprint: Footprint, x: number, z: number, yawDeg = 0, scale = 1): Shape2D {
  if (!(scale > 0)) throw new RangeError(`footprintShape : échelle invalide (${scale})`);
  if (footprint.shape === "circle") return disk(x, z, footprint.radiusM * scale);
  return orientedRect(x, z, footprint.halfExtentsM[0] * scale, footprint.halfExtentsM[1] * scale, yawDeg);
}

// ---------------------------------------------------------------------------------------
// requêtes sur les formes
// ---------------------------------------------------------------------------------------

function vertexCount(s: Shape2D): number {
  return s.verts.length >> 1;
}

/** Le point est-il dans le noyau convexe (bord compris) ? Faux pour un noyau point/segment. */
function coreContains(s: Shape2D, px: number, pz: number): boolean {
  const n = vertexCount(s);
  if (n < 3) return false;
  const v = s.verts;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if (cross(v[2 * i] as number, v[2 * i + 1] as number, v[2 * j] as number, v[2 * j + 1] as number, px, pz) < 0) return false;
  }
  return true;
}

/** Distance du point au noyau (0 à l'intérieur). */
function pointCoreDistance(s: Shape2D, px: number, pz: number): number {
  if (coreContains(s, px, pz)) return 0;
  const v = s.verts;
  const n = vertexCount(s);
  if (n === 1) return Math.hypot(px - (v[0] as number), pz - (v[1] as number));
  let best = Infinity;
  const edges = n === 2 ? 1 : n;
  for (let i = 0; i < edges; i++) {
    const j = (i + 1) % n;
    const d = pointSegmentDistance(px, pz, v[2 * i] as number, v[2 * i + 1] as number, v[2 * j] as number, v[2 * j + 1] as number);
    if (d < best) best = d;
  }
  return best;
}

/** Distance signée-positive du point à la forme : 0 si le point est dedans. */
export function pointShapeDistance(s: Shape2D, px: number, pz: number): number {
  return Math.max(0, pointCoreDistance(s, px, pz) - s.radius);
}

/** Le point est-il dans la forme (bord compris) ? */
export function shapeContainsPoint(s: Shape2D, px: number, pz: number): boolean {
  return pointCoreDistance(s, px, pz) <= s.radius;
}

/** Distance entre les deux noyaux convexes (0 s'ils se touchent ou s'interpénètrent). */
function coreDistance(a: Shape2D, b: Shape2D): number {
  const na = vertexCount(a);
  const nb = vertexCount(b);
  const va = a.verts;
  const vb = b.verts;
  const ea = na <= 2 ? 1 : na;
  const eb = nb <= 2 ? 1 : nb;
  let best = Infinity;
  for (let i = 0; i < ea; i++) {
    const i2 = (i + 1) % na;
    const ax = va[2 * i] as number;
    const az = va[2 * i + 1] as number;
    const bx = va[2 * i2] as number;
    const bz = va[2 * i2 + 1] as number;
    for (let j = 0; j < eb; j++) {
      const j2 = (j + 1) % nb;
      const d = segmentSegmentDistance(ax, az, bx, bz, vb[2 * j] as number, vb[2 * j + 1] as number, vb[2 * j2] as number, vb[2 * j2 + 1] as number);
      if (d < best) {
        best = d;
        if (best === 0) return 0;
      }
    }
  }
  // Aucun bord ne se croise : l'un des noyaux peut encore contenir entièrement l'autre.
  if (coreContains(a, vb[0] as number, vb[1] as number) || coreContains(b, va[0] as number, va[1] as number)) return 0;
  return best;
}

/** Distance entre deux formes (0 si elles se touchent ou se chevauchent). */
export function shapeDistance(a: Shape2D, b: Shape2D): number {
  return Math.max(0, coreDistance(a, b) - a.radius - b.radius);
}

/** Les boîtes, dilatées de `margin`, se recouvrent-elles ? */
export function aabbOverlap(a: Aabb2, b: Aabb2, margin = 0): boolean {
  return a.minX - margin <= b.maxX && b.minX - margin <= a.maxX && a.minZ - margin <= b.maxZ && b.minZ - margin <= a.maxZ;
}

/**
 * Les formes se chevauchent-elles, ou sont-elles à moins de `clearanceM` l'une de l'autre ?
 * Le contact compte comme chevauchement (à `GEOMETRY_EPSILON` près) : le test est conservateur.
 */
export function shapesIntersect(a: Shape2D, b: Shape2D, clearanceM = 0): boolean {
  const reach = clearanceM + GEOMETRY_EPSILON;
  if (!aabbOverlap(a.bounds, b.bounds, reach)) return false;
  return coreDistance(a, b) < a.radius + b.radius + reach;
}

// ---------------------------------------------------------------------------------------
// polygones et polylignes quelconques
// ---------------------------------------------------------------------------------------

function dedupeClosing(points: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push([p[0], p[1]]);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (out.length > 1 && first && last && first[0] === last[0] && first[1] === last[1]) out.pop();
  return out;
}

/** Aire signée (formule du lacet) : > 0 pour un ordre anti-horaire dans le repère (x, z). */
export function signedArea(points: readonly Vec2[]): number {
  let a = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const p = points[i] as Vec2;
    const q = points[(i + 1) % n] as Vec2;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Point dans un polygone simple quelconque (règle pair-impair ; bord compris). */
export function pointInPolygon(points: readonly Vec2[], px: number, pz: number): boolean {
  const n = points.length;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = points[i] as Vec2;
    const b = points[j] as Vec2;
    if (pointSegmentDistance(px, pz, a[0], a[1], b[0], b[1]) === 0) return true;
    if (a[1] > pz !== b[1] > pz && px < ((b[0] - a[0]) * (pz - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Enveloppe convexe (chaîne monotone d'Andrew), anti-horaire, sans sommet aligné. */
export function convexHull(points: readonly Vec2[]): Vec2[] {
  const pts = points
    .map((p): Vec2 => [p[0], p[1]])
    .sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  if (pts.length < 3) return pts;
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2) {
      const a = lower[lower.length - 2] as Vec2;
      const b = lower[lower.length - 1] as Vec2;
      if (cross(a[0], a[1], b[0], b[1], p[0], p[1]) > 0) break;
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i] as Vec2;
    while (upper.length >= 2) {
      const a = upper[upper.length - 2] as Vec2;
      const b = upper[upper.length - 1] as Vec2;
      if (cross(a[0], a[1], b[0], b[1], p[0], p[1]) > 0) break;
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Triangulation par oreilles d'un polygone simple (concave accepté, sans trou).
 * Renvoie des triangles anti-horaires ; leur union est exactement le polygone. Sert à
 * inscrire un lac ou une parcelle concave dans l'index d'occupation.
 */
export function triangulate(points: readonly Vec2[]): [Vec2, Vec2, Vec2][] {
  const pts = dedupeClosing(points);
  if (pts.length < 3) return [];
  const ccw = signedArea(pts) >= 0 ? pts : pts.slice().reverse();
  const idx = ccw.map((_, i) => i);
  const tris: [Vec2, Vec2, Vec2][] = [];
  let guard = 0;
  while (idx.length > 3 && guard < 4 * ccw.length * ccw.length) {
    guard++;
    let clipped = false;
    for (let k = 0; k < idx.length; k++) {
      const ia = idx[(k + idx.length - 1) % idx.length] as number;
      const ib = idx[k] as number;
      const ic = idx[(k + 1) % idx.length] as number;
      const a = ccw[ia] as Vec2;
      const b = ccw[ib] as Vec2;
      const c = ccw[ic] as Vec2;
      const turn = cross(a[0], a[1], b[0], b[1], c[0], c[1]);
      if (turn < 0) continue; // sommet réflexe
      if (turn === 0) {
        // sommet aligné : on le retire sans produire de triangle dégénéré
        idx.splice(k, 1);
        clipped = true;
        break;
      }
      let ear = true;
      for (const m of idx) {
        if (m === ia || m === ib || m === ic) continue;
        const p = ccw[m] as Vec2;
        if (
          cross(a[0], a[1], b[0], b[1], p[0], p[1]) >= 0 &&
          cross(b[0], b[1], c[0], c[1], p[0], p[1]) >= 0 &&
          cross(c[0], c[1], a[0], a[1], p[0], p[1]) >= 0
        ) {
          ear = false;
          break;
        }
      }
      if (!ear) continue;
      tris.push([a, b, c]);
      idx.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) break; // polygone non simple : on s'arrête plutôt que de boucler
  }
  if (idx.length === 3) {
    const a = ccw[idx[0] as number] as Vec2;
    const b = ccw[idx[1] as number] as Vec2;
    const c = ccw[idx[2] as number] as Vec2;
    if (cross(a[0], a[1], b[0], b[1], c[0], c[1]) > 0) tris.push([a, b, c]);
  }
  return tris;
}

/** Longueur d'une polyligne (x, z). */
export function polylineLength(points: readonly Vec2[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Vec2;
    const b = points[i] as Vec2;
    len += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return len;
}

/** Distance du point à une polyligne (x, z). */
export function pointPolylineDistance(points: readonly Vec2[], px: number, pz: number): number {
  if (points.length === 0) return Infinity;
  if (points.length === 1) {
    const p = points[0] as Vec2;
    return Math.hypot(px - p[0], pz - p[1]);
  }
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Vec2;
    const b = points[i] as Vec2;
    const d = pointSegmentDistance(px, pz, a[0], a[1], b[0], b[1]);
    if (d < best) best = d;
  }
  return best;
}

/** Capsules couvrant une polyligne de demi-largeur `radius` (une par segment). */
export function polylineCapsules(points: readonly Vec2[], radius: number): Shape2D[] {
  if (points.length === 1) {
    const p = points[0] as Vec2;
    return [disk(p[0], p[1], radius)];
  }
  const out: Shape2D[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Vec2;
    const b = points[i] as Vec2;
    out.push(capsule(a[0], a[1], b[0], b[1], radius));
  }
  return out;
}
