"""Normalisation d'un asset construit (ARCHITECTURE.md §2.2, étapes 1 à 6) — Python pur.

Entrée : le maillage polygonal de l'interpréteur (repère de l'asset, Y en haut, mètres), ses
classes PBR et ses sockets. Sortie : un ``NormalizedAsset`` triangulé, soudé, orienté, posé sur
son pivot, avec normales et UV par coin. Tout est déterministe et identique dans et hors de
Blender : la normalisation ne dépend que du maillage reçu.

 1. Unités : le maillage est déjà en mètres et sans transformation d'objet (l'interpréteur écrit
    des coordonnées absolues) ; la scène Blender est relue par la porte G1.
 2. Pivot : translation qui met le centre de la boîte englobante en X = Z = 0 et sa base en
    Y = 0 (Z = 0 dans Blender) ; les sockets suivent la même translation.
 3. Maillage :
      - soudure des sommets distants de moins de 0,1 mm, au sein d'une même coquille connexe,
        ou entre deux sommets de bord (refermer une fissure) — jamais entre deux coquilles
        fermées qui se touchent, ce qui créerait des arêtes non variétés ;
      - faces nettoyées (sommets consécutifs confondus retirés, face pincée scindée), faces en
        double ou exactement opposées retirées ;
      - orientation : cohérente par propagation dans chaque coquille, puis retournée si la
        coquille fermée a un volume négatif (normales vers l'extérieur) ;
      - triangulation de chaque n-gone dans son plan : bande en zigzag (polygone convexe) ou
        découpage par oreilles (concave), puis bascules de Lawson jusqu'à la triangulation de
        Delaunay contrainte du polygone ;
      - faces dégénérées (hauteur < 1 µm) supprimées en scindant le triangle voisin au sommet
        aligné : la surface reste fermée, aucune fissure n'apparaît ;
      - sommets isolés retirés.
 4. UV, selon le mode de l'emplacement (``MaterialSlot.uvMode``, déduit de la classe PBR) :
    - ``atlas`` (feuillage) : mêmes cartes isométriques que ci-dessous (une carte de feuilles plane
      donne une seule carte UV), puis chacune est tournée dans le rectangle englobant d'aire
      minimale (axes pris le long de ses arêtes) et étirée sur [0, 1]², sans miroir, V tourné
      vers le haut du monde autant que possible ;
    - ``metric`` (tout le reste) : dépliage ISOMÉTRIQUE par cartes. Chaque triangle est posé à plat sans déformation
    (densité de texels exactement constante : 1 unité UV = 1 m, soit 512 px/m pour une texture
    de 512 px par unité) ; une carte croît par les arêtes douces (angle ≤ 46°, même matériau)
    tant que le dépliage reste cohérent à moins d'un demi-texel ; l'origine et les axes de
    chaque carte sont ancrés au repère de l'asset (U horizontal, V vers le haut sur une paroi ;
    X et −Z sur un dessus), et U × V = normale : aucune carte n'est en miroir.
 5. Matériaux : un emplacement par classe PBR, nommé par la classe (fait par l'interpréteur).
 6. Normales par coin : normale de face pour une face plate, moyenne pondérée par l'aire des
    faces lisses voisines à moins de 60° pour une face lisse (pas de lissage à travers une
    arête vive).
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .metrics import tidy_vec
from .ops import mathutil as mu
from .ops.core import GeometryError
from .ops.mesh import Mesh

Vec2 = Tuple[float, float]
Vec3 = Tuple[float, float, float]
Tri = Tuple[int, int, int]

#: Distance de soudure des sommets (m).
WELD_DISTANCE_M = 1e-4
#: Hauteur sous laquelle un triangle est dégénéré (m).
DEGENERATE_HEIGHT_M = 1e-6
#: Angle maximal entre faces lisses voisines dont les normales sont moyennées.
AUTO_SMOOTH_DEG = 60.0
#: Familles de classes PBR dépliées en atlas (cartes à découpe alpha), comme dans les contrats.
ATLAS_FAMILIES = frozenset({"foliage"})


def pbr_family(pbr_class: str) -> str:
    """Premier segment d'une classe PBR (« foliage.broadleaf » -> « foliage »)."""
    return pbr_class.split(".", 1)[0].split("_", 1)[0].split("-", 1)[0]


def uv_mode(pbr_class: str) -> str:
    """``MaterialSlot.uvMode`` d'un emplacement : « atlas » pour le feuillage, sinon « metric »."""
    return "atlas" if pbr_family(pbr_class) in ATLAS_FAMILIES else "metric"


def atlas_slots(materials: Sequence[str]) -> frozenset:
    return frozenset(i for i, m in enumerate(materials) if uv_mode(m) == "atlas")


#: Densité de texels cible (``ASSET_STANDARD.texelDensityPxPerM``) et échelle UV : 1 unité = 1 m.
TEXEL_DENSITY_PX_PER_M = 512
UV_METERS_PER_UNIT = 1.0
#: Écart de dépliage toléré à l'intérieur d'une carte UV : un demi-texel.
UV_SEAM_TOLERANCE_M = 0.5 / TEXEL_DENSITY_PX_PER_M
#: Angle maximal entre deux triangles d'une même carte UV.
UV_CHART_ANGLE_DEG = 46.0
#: Écart relatif de densité au-delà duquel un triangle ne compte pas comme correctement déplié.
UV_DENSITY_TOLERANCE = 0.05

_COS_SMOOTH = math.cos(math.radians(AUTO_SMOOTH_DEG))
_COS_CHART = math.cos(math.radians(UV_CHART_ANGLE_DEG))


# =====================================================================================
# maillage triangulé
# =====================================================================================


@dataclass(frozen=True)
class EdgeReport:
    edges: int
    boundary: int
    nonmanifold: int
    inconsistent: int

    @property
    def defects(self) -> int:
        """Arêtes qui ne sont pas partagées par exactement deux faces de sens opposés."""
        return self.boundary + self.nonmanifold + self.inconsistent


class TriMesh:
    """Maillage de triangles orientés (sens direct vu de l'extérieur), un matériau et un
    drapeau de lissage par triangle. Repère de l'asset : Y en haut, mètres."""

    __slots__ = ("positions", "tris", "mats", "smooth")

    def __init__(self, positions: List[Vec3], tris: List[Tri], mats: List[int], smooth: List[bool]) -> None:
        if len(mats) != len(tris) or len(smooth) != len(tris):
            raise ValueError("mats et smooth doivent avoir une entrée par triangle")
        self.positions = positions
        self.tris = tris
        self.mats = mats
        self.smooth = smooth

    def copy(self) -> "TriMesh":
        return TriMesh(list(self.positions), list(self.tris), list(self.mats), list(self.smooth))

    @property
    def triangle_count(self) -> int:
        return len(self.tris)

    def bounds(self) -> Tuple[Vec3, Vec3]:
        if not self.positions:
            return ((0.0, 0.0, 0.0), (0.0, 0.0, 0.0))
        xs = [p[0] for p in self.positions]
        ys = [p[1] for p in self.positions]
        zs = [p[2] for p in self.positions]
        return ((min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs)))

    def tri_cross(self, t: int) -> Vec3:
        """Produit vectoriel (b − a) × (c − a) : direction de la normale, norme = 2 × aire."""
        a, b, c = self.tris[t]
        p = self.positions
        return mu.cross(mu.sub(p[b], p[a]), mu.sub(p[c], p[a]))

    def tri_area(self, t: int) -> float:
        return 0.5 * mu.length(self.tri_cross(t))

    def surface_area(self) -> float:
        return sum(self.tri_area(t) for t in range(len(self.tris)))

    def signed_volume(self, tris: Optional[Sequence[int]] = None) -> float:
        p = self.positions
        total = 0.0
        for t in range(len(self.tris)) if tris is None else tris:
            a, b, c = self.tris[t]
            total += mu.dot(p[a], mu.cross(p[b], p[c]))
        return total / 6.0

    def edge_report(self) -> EdgeReport:
        return edge_report(self.tris)

    def used_vertices(self) -> int:
        return len({v for t in self.tris for v in t})

    def loose_vertices(self) -> int:
        return len(self.positions) - self.used_vertices()

    def components(self) -> List[List[int]]:
        """Coquilles connexes (triangles reliés par un sommet), triées par plus petit indice."""
        return [sorted(c) for c in _face_components(len(self.positions), self.tris)]

    def triangles_per_slot(self, slots: int) -> List[int]:
        out = [0] * slots
        for m in self.mats:
            out[m] += 1
        return out


def edge_report(faces: Sequence[Sequence[int]]) -> EdgeReport:
    directed: Dict[Tuple[int, int], int] = {}
    for f in faces:
        n = len(f)
        for k in range(n):
            e = (f[k], f[(k + 1) % n])
            directed[e] = directed.get(e, 0) + 1
    undirected: Dict[Tuple[int, int], List[int]] = {}
    for (a, b), c in directed.items():
        key = (a, b) if a < b else (b, a)
        slot = undirected.setdefault(key, [0, 0])
        slot[0 if a < b else 1] += c
    boundary = nonmanifold = inconsistent = 0
    for fwd, bwd in undirected.values():
        total = fwd + bwd
        if total == 1:
            boundary += 1
        elif total > 2:
            nonmanifold += 1
        elif fwd != 1 or bwd != 1:
            inconsistent += 1
    return EdgeReport(len(undirected), boundary, nonmanifold, inconsistent)


def _face_components(n_verts: int, faces: Sequence[Sequence[int]]) -> List[List[int]]:
    """Composantes connexes des faces (deux faces sont reliées si elles partagent un sommet)."""
    parent = list(range(n_verts))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for f in faces:
        r0 = find(f[0])
        for v in f[1:]:
            r = find(v)
            if r != r0:
                if r < r0:
                    parent[r0] = r
                    r0 = r
                else:
                    parent[r] = r0
    groups: Dict[int, List[int]] = {}
    for i, f in enumerate(faces):
        groups.setdefault(find(f[0]), []).append(i)
    return [groups[k] for k in sorted(groups, key=lambda r: groups[r][0])]


# =====================================================================================
# 3a. soudure et nettoyage des faces
# =====================================================================================


def _vertex_roots(n_verts: int, faces: Sequence[Sequence[int]]) -> List[int]:
    comp = [-1] * n_verts
    for ci, group in enumerate(_face_components(n_verts, faces)):
        for fi in group:
            for v in faces[fi]:
                comp[v] = ci
    return comp


def _boundary_vertices(faces: Sequence[Sequence[int]]) -> List[bool]:
    count: Dict[Tuple[int, int], int] = {}
    for f in faces:
        n = len(f)
        for k in range(n):
            a, b = f[k], f[(k + 1) % n]
            key = (a, b) if a < b else (b, a)
            count[key] = count.get(key, 0) + 1
    n_max = 1 + max((max(f) for f in faces), default=-1)
    flags = [False] * n_max
    for (a, b), c in count.items():
        if c == 1:
            flags[a] = flags[b] = True
    return flags


def weld(verts: Sequence[Vec3], faces: Sequence[Sequence[int]], distance: float = WELD_DISTANCE_M) -> Tuple[List[int], int]:
    """Table de remplacement des sommets soudés (représentant = plus petit indice du groupe).

    Deux sommets à moins de ``distance`` sont soudés s'ils appartiennent à la même coquille,
    ou s'ils sont tous deux sur un bord. Renvoie (table, nombre de sommets fusionnés)."""
    n = len(verts)
    comp = _vertex_roots(n, faces)
    boundary = _boundary_vertices(faces)
    boundary += [False] * (n - len(boundary))
    parent = list(range(n))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    inv = 1.0 / distance
    d2 = distance * distance
    grid: Dict[Tuple[int, int, int], List[int]] = {}
    for i, p in enumerate(verts):
        if comp[i] < 0:
            continue  # sommet isolé : retiré plus loin, jamais soudé
        cx, cy, cz = int(math.floor(p[0] * inv)), int(math.floor(p[1] * inv)), int(math.floor(p[2] * inv))
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    for j in grid.get((cx + dx, cy + dy, cz + dz), ()):
                        if comp[j] != comp[i] and not (boundary[i] and boundary[j]):
                            continue
                        q = verts[j]
                        ex, ey, ez = p[0] - q[0], p[1] - q[1], p[2] - q[2]
                        if ex * ex + ey * ey + ez * ez <= d2:
                            ri, rj = find(i), find(j)
                            if ri != rj:
                                if ri < rj:
                                    parent[rj] = ri
                                else:
                                    parent[ri] = rj
        grid.setdefault((cx, cy, cz), []).append(i)
    table = [find(i) for i in range(n)]
    merged = sum(1 for i in range(n) if table[i] != i)
    return table, merged


def clean_face(f: Sequence[int]) -> List[Tuple[int, ...]]:
    """Retire les sommets consécutifs confondus et scinde une face pincée (sommet répété)."""
    out: List[int] = []
    for v in f:
        if not out or out[-1] != v:
            out.append(v)
    while len(out) > 1 and out[0] == out[-1]:
        out.pop()
    if len(out) < 3:
        return []
    seen: Dict[int, int] = {}
    for j, v in enumerate(out):
        if v in seen:
            i = seen[v]
            return clean_face(out[i:j]) + clean_face(out[:i] + out[j:])
        seen[v] = j
    return [tuple(out)]


def _canonical_cycle(f: Sequence[int]) -> Tuple[int, ...]:
    k = min(range(len(f)), key=lambda i: f[i])
    return tuple(f[k:]) + tuple(f[:k])


def _remove_duplicate_faces(faces: List[Tuple[int, ...]], mats: List[int], smooth: List[bool]) -> int:
    """Retire les faces en double (même cycle) et les paires de faces exactement opposées
    (une paroi d'épaisseur nulle n'a pas d'intérieur). Modifie les listes ; renvoie le nombre retiré."""
    same: Dict[Tuple[int, ...], List[int]] = {}
    for i, f in enumerate(faces):
        same.setdefault(_canonical_cycle(f), []).append(i)
    drop = set()
    for key, idx in same.items():
        drop.update(idx[1:])  # doublons stricts : on garde le premier
    for key, idx in same.items():
        if idx[0] in drop:
            continue
        rev = _canonical_cycle(tuple(reversed(key)))
        other = same.get(rev)
        if other is not None and rev != key and other[0] not in drop:
            drop.add(idx[0])
            drop.add(other[0])
    if not drop:
        return 0
    keep = [i for i in range(len(faces)) if i not in drop]
    faces[:] = [faces[i] for i in keep]
    mats[:] = [mats[i] for i in keep]
    smooth[:] = [smooth[i] for i in keep]
    return len(drop)


# =====================================================================================
# 3b. orientation
# =====================================================================================


def _reverse(f: Sequence[int]) -> Tuple[int, ...]:
    return (f[0],) + tuple(reversed(f[1:]))


def orient_faces(verts: Sequence[Vec3], faces: List[Tuple[int, ...]]) -> int:
    """Rend l'orientation cohérente dans chaque coquille puis sortante si elle est fermée.

    Modifie ``faces`` ; renvoie le nombre de faces retournées."""
    edge_faces: Dict[Tuple[int, int], List[Tuple[int, bool]]] = {}
    for i, f in enumerate(faces):
        n = len(f)
        for k in range(n):
            a, b = f[k], f[(k + 1) % n]
            key = (a, b) if a < b else (b, a)
            edge_faces.setdefault(key, []).append((i, a < b))
    flip = [False] * len(faces)
    seen = [False] * len(faces)
    for comp in _face_components(len(verts), faces):
        for start in comp:
            if seen[start]:
                continue
            seen[start] = True
            queue = deque([start])
            while queue:
                i = queue.popleft()
                f = faces[i]
                n = len(f)
                for k in range(n):
                    a, b = f[k], f[(k + 1) % n]
                    key = (a, b) if a < b else (b, a)
                    users = edge_faces[key]
                    if len(users) != 2:
                        continue
                    j, fwd_j = users[0] if users[1][0] == i else users[1]
                    if j == i or seen[j]:
                        continue
                    fwd_i = (a < b) != flip[i]  # sens de parcours effectif de i sur l'arête
                    # j doit parcourir l'arête en sens inverse de i
                    flip[j] = fwd_j == fwd_i
                    seen[j] = True
                    queue.append(j)
        # coquille fermée à volume négatif : retournée en bloc
        closed = True
        for i in comp:
            f = faces[i]
            n = len(f)
            for k in range(n):
                a, b = f[k], f[(k + 1) % n]
                if len(edge_faces[(a, b) if a < b else (b, a)]) != 2:
                    closed = False
                    break
            if not closed:
                break
        if closed:
            vol = 0.0
            for i in comp:
                f = _reverse(faces[i]) if flip[i] else faces[i]
                p0 = verts[f[0]]
                for k in range(1, len(f) - 1):
                    vol += mu.dot(p0, mu.cross(verts[f[k]], verts[f[k + 1]]))
            if vol < 0.0:
                for i in comp:
                    flip[i] = not flip[i]
    flipped = 0
    for i in range(len(faces)):
        if flip[i]:
            faces[i] = _reverse(faces[i])
            flipped += 1
    return flipped


# =====================================================================================
# 3c. triangulation (Delaunay contrainte du polygone)
# =====================================================================================


def _orient2d(a: Vec2, b: Vec2, c: Vec2) -> float:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _incircle(a: Vec2, b: Vec2, c: Vec2, d: Vec2) -> float:
    """> 0 si d est strictement dans le cercle circonscrit du triangle direct (a, b, c)."""
    adx, ady = a[0] - d[0], a[1] - d[1]
    bdx, bdy = b[0] - d[0], b[1] - d[1]
    cdx, cdy = c[0] - d[0], c[1] - d[1]
    return (
        (adx * adx + ady * ady) * (bdx * cdy - cdx * bdy)
        - (bdx * bdx + bdy * bdy) * (adx * cdy - cdx * ady)
        + (cdx * cdx + cdy * cdy) * (adx * bdy - bdx * ady)
    )


def project_polygon(points: Sequence[Vec3]) -> List[Vec2]:
    """Projection dans le plan de Newell du polygone : base (u, v) avec u × v = normale,
    donc un polygone direct vu de l'extérieur reste direct dans le plan."""
    nx = ny = nz = 0.0
    k = len(points)
    for i in range(k):
        a, b = points[i], points[(i + 1) % k]
        nx += (a[1] - b[1]) * (a[2] + b[2])
        ny += (a[2] - b[2]) * (a[0] + b[0])
        nz += (a[0] - b[0]) * (a[1] + b[1])
    ln = math.sqrt(nx * nx + ny * ny + nz * nz)
    if ln == 0.0:
        n = (0.0, 1.0, 0.0)
    else:
        n = (nx / ln, ny / ln, nz / ln)
    helper = (1.0, 0.0, 0.0) if abs(n[0]) < 0.9 else (0.0, 1.0, 0.0)
    u = mu.normalize(mu.cross(n, helper))
    v = mu.cross(n, u)
    o = points[0]
    return [(mu.dot(mu.sub(p, o), u), mu.dot(mu.sub(p, o), v)) for p in points]


def _area2(poly: Sequence[Vec2]) -> float:
    s = 0.0
    k = len(poly)
    for i in range(k):
        a, b = poly[i], poly[(i + 1) % k]
        s += a[0] * b[1] - b[0] * a[1]
    return s


def _strip(k: int) -> List[Tri]:
    """Bande en zigzag d'un polygone convexe direct 0..k-1 (meilleurs angles qu'un éventail)."""
    out: List[Tri] = []
    i, j = 0, k - 1
    left = True
    while j - i > 1:
        if left:
            out.append((i, i + 1, j))
            i += 1
        else:
            out.append((i, j - 1, j))
            j -= 1
        left = not left
    return out


def _point_in_triangle(p: Vec2, a: Vec2, b: Vec2, c: Vec2, eps: float) -> bool:
    """Intérieur fermé (bord compris) du triangle direct (a, b, c)."""
    return _orient2d(a, b, p) >= -eps and _orient2d(b, c, p) >= -eps and _orient2d(c, a, p) >= -eps


def _ear_clip(poly: Sequence[Vec2], eps: float) -> List[Tri]:
    """Découpage par oreilles d'un polygone simple direct ; termine toujours (repli sur le
    sommet le plus convexe si aucune oreille stricte n'existe, cas numériquement dégénéré)."""
    idx = list(range(len(poly)))
    out: List[Tri] = []

    def convex(i: int) -> float:
        k = len(idx)
        return _orient2d(poly[idx[(i - 1) % k]], poly[idx[i]], poly[idx[(i + 1) % k]])

    start = 0
    while len(idx) > 3:
        k = len(idx)
        reflex = [idx[i] for i in range(k) if convex(i) <= eps]
        found = -1
        for step in range(k):
            i = (start + step) % k
            if convex(i) <= eps:
                continue
            a, b, c = idx[(i - 1) % k], idx[i], idx[(i + 1) % k]
            if any(r not in (a, b, c) and _point_in_triangle(poly[r], poly[a], poly[b], poly[c], eps) for r in reflex):
                continue
            found = i
            break
        if found < 0:
            found = max(range(k), key=lambda i: (convex(i), -i))
        a, b, c = idx[(found - 1) % k], idx[found], idx[(found + 1) % k]
        out.append((a, b, c))
        del idx[found]
        start = found % len(idx)
    out.append((idx[0], idx[1], idx[2]))
    return out


def _lawson(poly: Sequence[Vec2], tris: List[Tri]) -> List[Tri]:
    """Bascules de Lawson sur les diagonales intérieures jusqu'à Delaunay (contrainte par le bord)."""
    tris = [tuple(t) for t in tris]  # type: ignore[misc]
    owner: Dict[Tuple[int, int], int] = {}
    for ti, (a, b, c) in enumerate(tris):
        owner[(a, b)] = ti
        owner[(b, c)] = ti
        owner[(c, a)] = ti
    stack = [e for e in owner if e[0] < e[1] and (e[1], e[0]) in owner]
    stack.sort()
    scale = max((max(abs(p[0]), abs(p[1])) for p in poly), default=1.0) or 1.0
    eps_in = 1e-12 * scale ** 4
    eps_or = 1e-12 * scale ** 2
    guard = 4 * len(poly) * len(poly) + 16
    while stack and guard > 0:
        guard -= 1
        a, b = stack.pop()
        t1 = owner.get((a, b))
        t2 = owner.get((b, a))
        if t1 is None or t2 is None:
            continue
        c = next(v for v in tris[t1] if v != a and v != b)
        d = next(v for v in tris[t2] if v != a and v != b)
        # t1 = (a, b, c) et t2 = (b, a, d) dans le sens direct : quadrilatère (a, d, b, c)
        pa, pb, pc, pd = poly[a], poly[b], poly[c], poly[d]
        if _incircle(pa, pb, pc, pd) <= eps_in:
            continue
        if _orient2d(pa, pd, pc) <= eps_or or _orient2d(pd, pb, pc) <= eps_or:
            continue  # quadrilatère non convexe : bascule impossible
        for e in ((a, b), (b, c), (c, a)):
            owner.pop(e, None)
        for e in ((b, a), (a, d), (d, b)):
            owner.pop(e, None)
        tris[t1] = (a, d, c)
        tris[t2] = (d, b, c)
        for ti, (x, y, z) in ((t1, tris[t1]), (t2, tris[t2])):
            owner[(x, y)] = ti
            owner[(y, z)] = ti
            owner[(z, x)] = ti
        for e in ((a, d), (d, b), (b, c), (c, a)):
            stack.append(e if e[0] < e[1] else (e[1], e[0]))
    return tris  # type: ignore[return-value]


def triangulate_polygon(points: Sequence[Vec3]) -> List[Tri]:
    """Triangulation d'un polygone 3D (indices locaux), dans son sens de parcours."""
    k = len(points)
    if k == 3:
        return [(0, 1, 2)]
    poly = project_polygon(points)
    area = _area2(poly)
    scale = max((max(abs(p[0]), abs(p[1])) for p in poly), default=0.0)
    if scale == 0.0 or abs(area) <= 1e-18 * scale * scale:
        return _strip(k)  # polygone dégénéré : triangles d'aire nulle, réparés ensuite
    reversed_order = area < 0.0  # polygone gauche ou mal projeté : traité dans l'autre sens
    order = list(range(k))
    if reversed_order:
        order = [0] + list(range(k - 1, 0, -1))
        poly = [poly[i] for i in order]
    eps = 1e-12 * scale * scale
    if all(_orient2d(poly[i - 1], poly[i], poly[(i + 1) % k]) > eps for i in range(k)):
        tris = _strip(k)
    else:
        tris = _ear_clip(poly, eps)
    tris = _lawson(poly, tris)
    if reversed_order:
        return [(order[a], order[c], order[b]) for a, b, c in tris]
    return [(a, b, c) for a, b, c in tris]


# =====================================================================================
# 3d. triangles dégénérés
# =====================================================================================


def _apex(p: Sequence[Vec3], tri: Sequence[int], height: float) -> Optional[int]:
    """Indice local (0..2) du sommet opposé à la plus longue arête si le triangle est
    dégénéré (hauteur sur cette arête < ``height``), sinon None."""
    a, b, c = p[tri[0]], p[tri[1]], p[tri[2]]
    ab = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
    bc = (c[0] - b[0], c[1] - b[1], c[2] - b[2])
    ca = (a[0] - c[0], a[1] - c[1], a[2] - c[2])
    l_bc = bc[0] * bc[0] + bc[1] * bc[1] + bc[2] * bc[2]  # opposée au sommet 0
    l_ca = ca[0] * ca[0] + ca[1] * ca[1] + ca[2] * ca[2]  # opposée au sommet 1
    l_ab = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2]  # opposée au sommet 2
    k, longest = 0, l_bc
    if l_ca > longest:
        k, longest = 1, l_ca
    if l_ab > longest:
        k, longest = 2, l_ab
    if longest <= 0.0:
        return k
    cx = ab[1] * ca[2] - ab[2] * ca[1]
    cy = ab[2] * ca[0] - ab[0] * ca[2]
    cz = ab[0] * ca[1] - ab[1] * ca[0]
    h = math.sqrt(cx * cx + cy * cy + cz * cz) / math.sqrt(longest)  # 2 × aire / base
    return k if h < height else None


def repair_degenerate(mesh: TriMesh, height: float = DEGENERATE_HEIGHT_M) -> Tuple[int, int]:
    """Supprime les triangles dégénérés en scindant le voisin de leur plus longue arête au
    sommet aligné (réparation d'un « T »). Renvoie (triangles réparés, triangles abandonnés)."""
    tris: List[Optional[Tri]] = list(mesh.tris)
    mats = list(mesh.mats)
    smooth = list(mesh.smooth)
    owner: Dict[Tuple[int, int], int] = {}
    for ti, (a, b, c) in enumerate(mesh.tris):
        owner[(a, b)] = ti
        owner[(b, c)] = ti
        owner[(c, a)] = ti
    repaired = dropped = 0
    pos = mesh.positions
    queue = deque(range(len(tris)))
    guard = 8 * len(tris) + 16

    def is_degenerate(ti: int) -> Optional[int]:
        return _apex(pos, tris[ti], height)  # type: ignore[arg-type]

    def unregister(ti: int) -> None:
        a, b, c = tris[ti]  # type: ignore[misc]
        for e in ((a, b), (b, c), (c, a)):
            if owner.get(e) == ti:
                del owner[e]

    def register(ti: int) -> None:
        a, b, c = tris[ti]  # type: ignore[misc]
        owner[(a, b)] = ti
        owner[(b, c)] = ti
        owner[(c, a)] = ti

    while queue and guard > 0:
        guard -= 1
        ti = queue.popleft()
        if tris[ti] is None:
            continue
        k = is_degenerate(ti)
        if k is None:
            continue
        tri = tris[ti]
        apex = tri[k]  # type: ignore[index]
        a, b = tri[(k + 1) % 3], tri[(k + 2) % 3]  # type: ignore[index]
        # triangle (apex, a, b) : arête longue a -> b, voisin = propriétaire de b -> a
        nb = owner.get((b, a))
        unregister(ti)
        tris[ti] = None
        if nb is None or tris[nb] is None or apex in tris[nb]:  # type: ignore[operator]
            dropped += 1
            continue
        n_tri = tris[nb]
        d = next(v for v in n_tri if v != a and v != b)  # type: ignore[union-attr]
        unregister(nb)
        tris[nb] = (b, apex, d)
        register(nb)
        tris.append((apex, a, d))
        mats.append(mats[nb])
        smooth.append(smooth[nb])
        register(len(tris) - 1)
        queue.append(nb)
        queue.append(len(tris) - 1)
        repaired += 1
    keep = [i for i, t in enumerate(tris) if t is not None]
    mesh.tris = [tris[i] for i in keep]  # type: ignore[misc]
    mesh.mats = [mats[i] for i in keep]
    mesh.smooth = [smooth[i] for i in keep]
    return repaired, dropped


def count_degenerate(mesh: TriMesh, height: float = DEGENERATE_HEIGHT_M) -> int:
    return sum(1 for tri in mesh.tris if _apex(mesh.positions, tri, height) is not None)


def compact(mesh: TriMesh) -> int:
    """Retire les sommets qu'aucun triangle n'utilise (ordre conservé). Renvoie leur nombre."""
    used = sorted({v for t in mesh.tris for v in t})
    removed = len(mesh.positions) - len(used)
    if removed:
        remap = {old: new for new, old in enumerate(used)}
        mesh.positions = [mesh.positions[i] for i in used]
        mesh.tris = [(remap[a], remap[b], remap[c]) for a, b, c in mesh.tris]
    return removed


# =====================================================================================
# 6. normales par coin
# =====================================================================================


def _corner_angles(p: Sequence[Vec3], tri: Sequence[int]) -> Tuple[float, float, float]:
    """Angles intérieurs (radians) du triangle à ses trois sommets."""
    out = []
    for k in range(3):
        o, a, b = p[tri[k]], p[tri[(k + 1) % 3]], p[tri[(k + 2) % 3]]
        u = (a[0] - o[0], a[1] - o[1], a[2] - o[2])
        v = (b[0] - o[0], b[1] - o[1], b[2] - o[2])
        lu = math.sqrt(u[0] * u[0] + u[1] * u[1] + u[2] * u[2])
        lv = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
        if lu == 0.0 or lv == 0.0:
            out.append(0.0)
            continue
        c = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (lu * lv)
        out.append(math.acos(max(-1.0, min(1.0, c))))
    return (out[0], out[1], out[2])


def corner_normals(mesh: TriMesh) -> List[Tuple[Vec3, Vec3, Vec3]]:
    """Normales par coin. Face lisse : moyenne des normales des faces lisses voisines à moins de
    AUTO_SMOOTH_DEG, pondérée par l'angle au sommet (Thürmer et Wüthrich) : le résultat ne dépend
    pas de la façon dont un quadrilatère a été coupé en deux triangles."""
    p = mesh.positions
    units: List[Vec3] = []
    for t in range(len(mesh.tris)):
        c = mesh.tri_cross(t)
        ln = mu.length(c)
        units.append((c[0] / ln, c[1] / ln, c[2] / ln) if ln > 0.0 else (0.0, 1.0, 0.0))
    angles = [_corner_angles(p, tri) if mesh.smooth[t] else (0.0, 0.0, 0.0) for t, tri in enumerate(mesh.tris)]
    incident: List[List[Tuple[int, int]]] = [[] for _ in p]
    for t, tri in enumerate(mesh.tris):
        if mesh.smooth[t]:
            for k, v in enumerate(tri):
                incident[v].append((t, k))
    out: List[Tuple[Vec3, Vec3, Vec3]] = []
    for t, tri in enumerate(mesh.tris):
        n_t = units[t]
        if not mesh.smooth[t]:
            out.append((n_t, n_t, n_t))
            continue
        corners: List[Vec3] = []
        for v in tri:
            sx = sy = sz = 0.0
            for g, k in incident[v]:
                ng = units[g]
                if g == t or mu.dot(ng, n_t) >= _COS_SMOOTH:
                    w = angles[g][k]
                    sx += ng[0] * w
                    sy += ng[1] * w
                    sz += ng[2] * w
            ln = math.sqrt(sx * sx + sy * sy + sz * sz)
            corners.append((sx / ln, sy / ln, sz / ln) if ln > 0.0 else n_t)
        out.append((corners[0], corners[1], corners[2]))
    return out


# =====================================================================================
# 4. UV : dépliage isométrique par cartes
# =====================================================================================


def _chart_frame(n: Vec3) -> Tuple[Vec3, Vec3]:
    """Axes (U, V) d'une carte de normale n, ancrés au repère de l'asset, avec U × V = n."""
    if abs(n[1]) < 0.999:
        u = mu.normalize(mu.cross((0.0, 1.0, 0.0), n))  # horizontal, vers la droite vu de face
    else:
        u = (1.0, 0.0, 0.0)
        u = mu.normalize(mu.sub(u, mu.scale(n, mu.dot(u, n))))
    v = mu.cross(n, u)
    return u, v


@dataclass
class UvLayout:
    uvs: List[Tuple[Vec2, Vec2, Vec2]]
    chart_of: List[int]
    charts: int
    coverage: Optional[float]
    #: densité mesurée sur les seules surfaces en UV métriques (None s'il n'y en a pas)
    texel_density: Optional[float]
    #: aire (m²) des surfaces en UV métriques
    metric_area: float = 0.0


def atlas_cards(mesh: TriMesh, tris: Sequence[int]) -> List[List[int]]:
    """Composantes connexes (par sommets partagés) d'un ensemble de triangles, dans l'ordre du
    premier triangle de chacune ; chaque liste est triée."""
    parent: Dict[int, int] = {}

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for t in tris:
        for v in mesh.tris[t]:
            parent.setdefault(v, v)
    for t in tris:
        a, b, c = mesh.tris[t]
        ra = find(a)
        for v in (b, c):
            rv = find(v)
            if rv != ra:
                if rv < ra:
                    ra, rv = rv, ra
                parent[rv] = ra
    groups: Dict[int, List[int]] = {}
    order: List[int] = []
    for t in sorted(tris):
        r = find(mesh.tris[t][0])
        if r not in groups:
            groups[r] = []
            order.append(r)
        groups[r].append(t)
    return [groups[r] for r in order]


#: Arêtes examinées au plus par carte pour trouver le rectangle englobant d'aire minimale.
_ATLAS_MAX_AXES = 64


def _fit_atlas_chart(mesh: TriMesh, tris: Sequence[int], uvs: List[Optional[List[Vec2]]]) -> None:
    """Recadre une carte UV (isométrique, sans miroir) sur [0, 1]² : rotation dans le rectangle
    englobant d'aire minimale, V vers le haut du monde, puis étirement."""
    pts = [q for t in tris for q in uvs[t]]  # type: ignore[union-attr]
    best: Optional[Tuple[float, Vec2]] = None
    seen = 0
    for t in tris:
        q = uvs[t]
        assert q is not None
        for k in range(3):
            if seen >= _ATLAS_MAX_AXES:
                break
            dx, dy = q[(k + 1) % 3][0] - q[k][0], q[(k + 1) % 3][1] - q[k][1]
            ln = math.sqrt(dx * dx + dy * dy)
            if ln <= 1e-12:
                continue
            seen += 1
            d = (dx / ln, dy / ln)
            a = [x * d[0] + y * d[1] for x, y in pts]
            b = [-x * d[1] + y * d[0] for x, y in pts]
            area = (max(a) - min(a)) * (max(b) - min(b))
            if best is None or area < best[0] * (1.0 - 1e-9):
                best = (area, d)
    d = best[1] if best is not None else (1.0, 0.0)
    # direction 3D de l'axe V = rotation de d de +90° dans le plan UV, lue sur le premier triangle
    t0 = tris[0]
    q0, q1, q2 = uvs[t0]  # type: ignore[misc]
    P = [mesh.positions[v] for v in mesh.tris[t0]]
    e1, e2 = (q1[0] - q0[0], q1[1] - q0[1]), (q2[0] - q0[0], q2[1] - q0[1])
    det = e1[0] * e2[1] - e1[1] * e2[0]
    perp = (-d[1], d[0])
    if abs(det) > 1e-18:
        alpha = (perp[0] * e2[1] - perp[1] * e2[0]) / det
        beta = (e1[0] * perp[1] - e1[1] * perp[0]) / det
        up = alpha * (P[1][1] - P[0][1]) + beta * (P[2][1] - P[0][1])
        if up < 0.0:
            d = (-d[0], -d[1])  # demi-tour : reste une rotation, donc sans miroir
    a = [x * d[0] + y * d[1] for x, y in pts]
    b = [-x * d[1] + y * d[0] for x, y in pts]
    a0, a1, b0, b1 = min(a), max(a), min(b), max(b)
    da, db = a1 - a0, b1 - b0
    for t in tris:
        q = uvs[t]
        assert q is not None
        uvs[t] = [
            (
                ((x * d[0] + y * d[1]) - a0) / da if da > 1e-12 else 0.5,
                ((-x * d[1] + y * d[0]) - b0) / db if db > 1e-12 else 0.5,
            )
            for x, y in q
        ]


def unwrap(mesh: TriMesh, atlas: frozenset = frozenset()) -> UvLayout:
    """UV par coin. ``atlas`` : emplacements dépliés en atlas (voir le point 4 en tête du module)."""
    p = mesh.positions
    T = len(mesh.tris)
    units: List[Optional[Vec3]] = []
    for t in range(T):
        c = mesh.tri_cross(t)
        ln = mu.length(c)
        units.append((c[0] / ln, c[1] / ln, c[2] / ln) if ln > 0.0 else None)
    owner: Dict[Tuple[int, int], List[int]] = {}
    for t, (a, b, c) in enumerate(mesh.tris):
        for e in ((a, b), (b, c), (c, a)):
            owner.setdefault(e, []).append(t)
    undirected: Dict[Tuple[int, int], int] = {}
    for (a, b), users in owner.items():
        key = (a, b) if a < b else (b, a)
        undirected[key] = undirected.get(key, 0) + len(users)

    def neighbour(a: int, b: int, t: int) -> Optional[int]:
        """Triangle qui parcourt b -> a, si l'arête est variété et cohérente."""
        if undirected.get((a, b) if a < b else (b, a)) != 2:
            return None
        users = owner.get((b, a))
        if not users or len(users) != 1 or users[0] == t:
            return None
        return users[0]

    uvs: List[Optional[List[Vec2]]] = [None] * T
    chart_of = [-1] * T
    charts = 0
    is_atlas = [mesh.mats[t] in atlas for t in range(T)]
    tol2 = UV_SEAM_TOLERANCE_M * UV_SEAM_TOLERANCE_M
    for seed in range(T):
        if chart_of[seed] != -1:
            continue
        cid = charts
        charts += 1
        chart_of[seed] = cid
        n = units[seed]
        tri = mesh.tris[seed]
        if n is None:  # triangle d'aire nulle : coordonnées planes arbitraires mais finies
            uvs[seed] = [(p[v][0], -p[v][2]) for v in tri]
            continue
        u_ax, v_ax = _chart_frame(n)
        placed: Dict[int, Vec2] = {}
        corner: List[Vec2] = []
        for v in tri:
            q = (mu.dot(p[v], u_ax) / UV_METERS_PER_UNIT, mu.dot(p[v], v_ax) / UV_METERS_PER_UNIT)
            placed[v] = q
            corner.append(q)
        uvs[seed] = corner
        queue = deque([seed])
        while queue:
            t = queue.popleft()
            ta = mesh.tris[t]
            nt = units[t]
            for k in range(3):
                a, b = ta[k], ta[(k + 1) % 3]
                g = neighbour(a, b, t)
                if g is None or chart_of[g] != -1 or mesh.mats[g] != mesh.mats[t]:
                    continue
                ng = units[g]
                if ng is None or nt is None or mu.dot(ng, nt) < _COS_CHART:
                    continue
                tg = mesh.tris[g]
                c = next(v for v in tg if v != a and v != b)
                # g parcourt b -> a -> c : c est à gauche de b -> a dans le plan UV
                pb, pa, pc = p[b], p[a], p[c]
                e = mu.sub(pa, pb)
                L = mu.length(e)
                if L == 0.0:
                    continue
                s = mu.dot(mu.sub(pc, pb), e) / L  # abscisse le long de b -> a
                h2 = mu.dot(mu.sub(pc, pb), mu.sub(pc, pb)) - s * s
                h = math.sqrt(h2) if h2 > 0.0 else 0.0
                ub, ua = placed[b], placed[a]
                ex, ey = ua[0] - ub[0], ua[1] - ub[1]
                el = math.sqrt(ex * ex + ey * ey)
                if el == 0.0:
                    continue
                ex, ey = ex / el, ey / el
                uc = (ub[0] + ex * s + (-ey) * h, ub[1] + ey * s + ex * h)
                prev = placed.get(c)
                if prev is not None:
                    dx, dy = prev[0] - uc[0], prev[1] - uc[1]
                    if dx * dx + dy * dy > tol2:
                        continue  # fermer ce cycle déformerait la carte : g ira dans une autre
                    uc = prev
                else:
                    placed[c] = uc
                chart_of[g] = cid
                uvs[g] = [placed[v] if v != c else uc for v in tg]
                queue.append(g)

    # atlas : chaque carte (un seul emplacement par carte) recadrée sur [0, 1]²
    if atlas:
        members: Dict[int, List[int]] = {}
        for t in range(T):
            if is_atlas[t]:
                members.setdefault(chart_of[t], []).append(t)
        for cid in sorted(members):
            _fit_atlas_chart(mesh, members[cid], uvs)

    # bilan : couverture (aire correctement dépliée) et densité de texels mesurée (UV métriques)
    total = good = uv_total = metric = 0.0
    final: List[Tuple[Vec2, Vec2, Vec2]] = []
    for t in range(T):
        tri_uv = uvs[t]
        assert tri_uv is not None
        final.append((tri_uv[0], tri_uv[1], tri_uv[2]))
        area = mesh.tri_area(t)
        total += area
        if is_atlas[t]:
            # atlas : dans [0, 1]², sans retournement
            inside = all(-1e-9 <= c <= 1.0 + 1e-9 for q in tri_uv for c in q)
            if area > 0.0 and inside and _orient2d(tri_uv[0], tri_uv[1], tri_uv[2]) > 0.0:
                good += area
            continue
        uv_area = 0.5 * _orient2d(tri_uv[0], tri_uv[1], tri_uv[2]) * UV_METERS_PER_UNIT * UV_METERS_PER_UNIT
        metric += area
        uv_total += max(uv_area, 0.0)
        if area > 0.0 and uv_area > 0.0 and abs(math.sqrt(uv_area / area) - 1.0) <= UV_DENSITY_TOLERANCE:
            good += area
    coverage = (good / total) if total > 0.0 else None
    density = (TEXEL_DENSITY_PX_PER_M * math.sqrt(uv_total / metric)) if metric > 0.0 else None
    return UvLayout(final, chart_of, charts, coverage, density, metric)


# =====================================================================================
# enchaînement
# =====================================================================================


@dataclass
class NormalizedAsset:
    mesh: TriMesh
    normals: List[Tuple[Vec3, Vec3, Vec3]]
    uv: UvLayout
    materials: List[str]
    sockets: List[Dict[str, Any]]
    pivot_offset: Vec3
    stats: Dict[str, int] = field(default_factory=dict)


#: Part de la normale de l'enveloppe du houppier dans la normale d'une carte de feuillage (le reste :
#: la normale propre de la carte, tournée vers l'extérieur).
FOLIAGE_BEND = 0.7


def _foliage_hull(mesh: TriMesh, tris: Sequence[int]) -> Tuple[Vec3, Vec3]:
    """Centre et demi-axes (bornés) de l'enveloppe ellipsoïdale des triangles de feuillage."""
    vs = sorted({v for t in tris for v in mesh.tris[t]})
    pts = [mesh.positions[v] for v in vs]
    lo = [min(p[k] for p in pts) for k in range(3)]
    hi = [max(p[k] for p in pts) for k in range(3)]
    center = ((lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0, (lo[2] + hi[2]) / 2.0)
    axes = tuple(max((hi[k] - lo[k]) / 2.0, 1e-3) for k in range(3))
    return center, axes  # type: ignore[return-value]


def _hull_normal(p: Vec3, center: Vec3, axes: Vec3) -> Vec3:
    d = ((p[0] - center[0]) / (axes[0] * axes[0]), (p[1] - center[1]) / (axes[1] * axes[1]), (p[2] - center[2]) / (axes[2] * axes[2]))
    ln = math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2])
    return (d[0] / ln, d[1] / ln, d[2] / ln) if ln > 1e-12 else (0.0, 1.0, 0.0)


def free_foliage_cards(mesh: TriMesh, materials: Sequence[str]) -> List[List[int]]:
    """Cartes de feuillage LIBRES : composantes en atlas dont aucun sommet n'est partagé avec un autre
    matériau (une plaque de mousse soudée à un rocher n'en est pas une)."""
    atlas = atlas_slots(materials)
    tris = [t for t in range(len(mesh.tris)) if mesh.mats[t] in atlas]
    if not tris:
        return []
    others = {v for t in range(len(mesh.tris)) if mesh.mats[t] not in atlas for v in mesh.tris[t]}
    return [card for card in atlas_cards(mesh, tris) if not any(v in others for t in card for v in mesh.tris[t])]


def orient_foliage_cards(mesh: TriMesh, materials: Sequence[str]) -> int:
    """Retourne (sens des sommets) chaque carte de feuillage dont la face avant regarde l'intérieur du
    houppier : un moteur éclaire la face avant d'une carte double face avec sa normale et la face
    arrière avec la normale opposée ; tournée vers l'extérieur, la face vue de loin reçoit le soleil.
    Modifie ``mesh`` sur place ; renvoie le nombre de cartes retournées."""
    cards = free_foliage_cards(mesh, materials)
    if not cards:
        return 0
    center, axes = _foliage_hull(mesh, [t for card in cards for t in card])
    flipped = 0
    for card in cards:
        facing = 0.0
        for t in card:
            a, b, c = mesh.tris[t]
            centroid = tuple((mesh.positions[a][k] + mesh.positions[b][k] + mesh.positions[c][k]) / 3.0 for k in range(3))
            facing += mu.dot(mesh.tri_cross(t), _hull_normal(centroid, center, axes))  # type: ignore[arg-type]
        if facing < 0.0:
            for t in card:
                a, b, c = mesh.tris[t]
                mesh.tris[t] = (a, c, b)
            flipped += 1
    return flipped


def bend_foliage_normals(mesh: TriMesh, materials: Sequence[str], normals: List[Tuple[Vec3, Vec3, Vec3]]) -> None:
    """Normales des cartes de feuillage courbées vers l'enveloppe du houppier (FOLIAGE_BEND) : le
    houppier s'éclaire comme un volume, côté soleil clair et côté ombre sombre, au lieu d'un semis de
    cartes éclairées au hasard. Modifie ``normals`` sur place."""
    tris = [t for card in free_foliage_cards(mesh, materials) for t in card]
    if not tris:
        return
    center, axes = _foliage_hull(mesh, tris)
    for t in tris:
        corners = []
        for k, v in enumerate(mesh.tris[t]):
            n = normals[t][k]
            h = _hull_normal(mesh.positions[v], center, axes)
            if mu.dot(n, h) < 0.0:
                n = (-n[0], -n[1], -n[2])
            m = tuple((1.0 - FOLIAGE_BEND) * n[i] + FOLIAGE_BEND * h[i] for i in range(3))
            ln = math.sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2])
            corners.append((m[0] / ln, m[1] / ln, m[2] / ln) if ln > 1e-12 else h)
        normals[t] = (corners[0], corners[1], corners[2])


def decorate(mesh: TriMesh, materials: Sequence[str] = ()) -> Tuple[List[Tuple[Vec3, Vec3, Vec3]], UvLayout]:
    """Normales et UV d'un maillage déjà normalisé (sert aussi aux LOD) ; ``materials`` donne le
    mode d'UV de chaque emplacement. Les cartes de feuillage sont d'abord tournées vers l'extérieur du
    houppier (``mesh`` est modifié sur place), puis leurs normales courbées."""
    orient_foliage_cards(mesh, materials)
    normals = corner_normals(mesh)
    bend_foliage_normals(mesh, materials, normals)
    return normals, unwrap(mesh, atlas_slots(materials))


def normalize(mesh: Mesh, materials: Sequence[str], sockets: Sequence[Dict[str, Any]]) -> NormalizedAsset:
    """Étapes 1 à 6 sur le maillage de l'interpréteur. Lève GeometryError si rien ne reste."""
    for i, v in enumerate(mesh.verts):
        if not (math.isfinite(v[0]) and math.isfinite(v[1]) and math.isfinite(v[2])):
            raise GeometryError(f"normalisation : le sommet {i} n'a pas de coordonnées finies.", code="normalize.non_finite")
    verts: List[Vec3] = [tuple(v) for v in mesh.verts]  # type: ignore[misc]
    stats: Dict[str, int] = {"inputVertices": len(verts), "inputFaces": len(mesh.faces)}

    # 3a. soudure et nettoyage
    table, merged = weld(verts, mesh.faces)
    stats["weldedVertices"] = merged
    faces: List[Tuple[int, ...]] = []
    mats: List[int] = []
    smooth: List[bool] = []
    dropped_faces = 0
    for f, m, s in zip(mesh.faces, mesh.mats, mesh.smooth):
        pieces = clean_face([table[v] for v in f])
        if not pieces:
            dropped_faces += 1
        for piece in pieces:
            faces.append(piece)
            mats.append(m)
            smooth.append(s)
    stats["collapsedFaces"] = dropped_faces
    stats["duplicateFaces"] = _remove_duplicate_faces(faces, mats, smooth)

    # 3b. orientation
    stats["flippedFaces"] = orient_faces(verts, faces)

    # 3c. triangulation
    tris: List[Tri] = []
    tri_mats: List[int] = []
    tri_smooth: List[bool] = []
    ngons = 0
    for f, m, s in zip(faces, mats, smooth):
        if len(f) > 3:
            ngons += 1
        for a, b, c in triangulate_polygon([verts[i] for i in f]):
            tris.append((f[a], f[b], f[c]))
            tri_mats.append(m)
            tri_smooth.append(s)
    stats["triangulatedPolygons"] = ngons
    tm = TriMesh(verts, tris, tri_mats, tri_smooth)

    # 3d. dégénérés, sommets isolés
    repaired, dropped = repair_degenerate(tm)
    stats["repairedDegenerate"] = repaired
    stats["droppedDegenerate"] = dropped
    stats["looseVerticesRemoved"] = compact(tm)
    if not tm.tris:
        raise GeometryError("normalisation : aucune face non dégénérée ne subsiste.", code="normalize.empty")

    # 5. emplacements réellement utilisés (une face dégénérée retirée peut vider un emplacement)
    used = sorted(set(tm.mats))
    remap = {old: new for new, old in enumerate(used)}
    tm.mats = [remap[m] for m in tm.mats]
    kept_materials = [materials[m] for m in used]
    stats["droppedSlots"] = len(materials) - len(kept_materials)

    # 2. pivot : centre de la base en (0, 0, 0)
    lo, hi = tm.bounds()
    offset: Vec3 = (-(lo[0] + hi[0]) / 2.0, -lo[1], -(lo[2] + hi[2]) / 2.0)
    if offset != (0.0, 0.0, 0.0):
        ox, oy, oz = offset
        tm.positions = [(x + ox, y + oy, z + oz) for x, y, z in tm.positions]
    moved = []
    for s in sockets:
        q = dict(s)
        pos = s["position"]
        # arrondie au micromètre une fois pour toutes : GLB, manifeste et rapport portent les mêmes nombres
        q["position"] = tidy_vec([pos[0] + offset[0], pos[1] + offset[1], pos[2] + offset[2]])
        q["rotation"] = list(s["rotation"])
        moved.append(q)

    # 4 et 6. UV et normales
    normals, uv = decorate(tm, kept_materials)
    stats["uvCharts"] = uv.charts
    return NormalizedAsset(tm, normals, uv, kept_materials, moved, offset, stats)


__all__ = [
    "ATLAS_FAMILIES",
    "AUTO_SMOOTH_DEG",
    "FOLIAGE_BEND",
    "bend_foliage_normals",
    "free_foliage_cards",
    "orient_foliage_cards",
    "DEGENERATE_HEIGHT_M",
    "EdgeReport",
    "NormalizedAsset",
    "TEXEL_DENSITY_PX_PER_M",
    "TriMesh",
    "UvLayout",
    "atlas_cards",
    "atlas_slots",
    "WELD_DISTANCE_M",
    "clean_face",
    "compact",
    "corner_normals",
    "count_degenerate",
    "decorate",
    "edge_report",
    "normalize",
    "orient_faces",
    "pbr_family",
    "repair_degenerate",
    "triangulate_polygon",
    "unwrap",
    "uv_mode",
    "weld",
]
