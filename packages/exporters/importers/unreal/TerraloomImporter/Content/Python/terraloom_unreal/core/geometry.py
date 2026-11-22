"""Maillages générés par l'importeur, directement dans l'espace d'Unreal (centimètres) : boîte
englobante de repli, mer, lacs (triangulation par oreilles), rubans des rivières et des chaussées,
tabliers fermés des ponts, chunks du terrain, dôme du ciel en dégradé.

Sens des faces : la face avant d'Unreal a pour normale (c − a) × (b − a) (space.py). Chaque face
est émise avec la direction voulue et l'ordre des sommets est choisi pour que cette normale lui
soit de même sens.
"""

from __future__ import annotations

import math

from . import space
from .glb import GltfMaterial, MeshData, SubMesh

CM = space.CM
DECK_THICKNESS_M = 0.4
ROAD_LIFT_M = 0.03


def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _add(a, b):
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def _mul(a, s):
    return (a[0] * s, a[1] * s, a[2] * s)


def _dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _len(a):
    return math.sqrt(_dot(a, a))


def _norm(a):
    n = _len(a)
    return (a[0] / n, a[1] / n, a[2] / n) if n > 0 else (0.0, 0.0, 0.0)


UP = (0.0, 0.0, 1.0)
DOWN = (0.0, 0.0, -1.0)


class MeshBuilder:
    """Triangles à normales plates, un sous-maillage par emplacement."""

    def __init__(self):
        self.positions = []
        self.normals = []
        self.uvs = []
        self._slots = {}
        self._order = []

    def triangle(self, a, b, c, facing, uv_a=None, uv_b=None, uv_c=None, slot: str = "") -> None:
        """Triangle (a, b, c) orienté pour que sa face avant regarde vers ``facing``."""
        n = space.unreal_normal(a, b, c)
        if _len(n) < 1e-9:
            return  # triangle dégénéré
        if _dot(n, facing) < 0:
            b, c = c, b
            uv_b, uv_c = uv_c, uv_b
            n = (-n[0], -n[1], -n[2])
        normal = _norm(n)
        i = len(self.positions)
        self.positions.extend((a, b, c))
        self.normals.extend((normal, normal, normal))
        self.uvs.extend((uv_a or (0.0, 0.0), uv_b or (0.0, 0.0), uv_c or (0.0, 0.0)))
        if slot not in self._slots:
            self._slots[slot] = []
            self._order.append(slot)
        self._slots[slot].extend((i, i + 1, i + 2))

    def quad(self, a, b, c, d, facing, uv_a=None, uv_b=None, uv_c=None, uv_d=None, slot: str = "") -> None:
        """Quadrilatère (a, b, c, d dans l'ordre du contour) orienté vers ``facing``."""
        self.triangle(a, b, c, facing, uv_a, uv_b, uv_c, slot)
        self.triangle(a, c, d, facing, uv_a, uv_c, uv_d, slot)

    @property
    def empty(self) -> bool:
        return not self._order

    def build(self, name: str, slot: str) -> MeshData:
        m = MeshData(name)
        m.positions = list(self.positions)
        m.normals = list(self.normals)
        m.uvs = list(self.uvs)
        for s in self._order:
            material = GltfMaterial()
            material.name = s or slot
            m.submeshes.append(SubMesh(s or slot, material, list(self._slots[s])))
        m.compute_bounds()
        return m


def box(lo, hi, name: str, slot: str) -> MeshData:
    """Boîte de ``lo`` à ``hi`` (cm, espace d'Unreal), UV en mètres sur chaque face."""
    eps = 1.0
    x0, y0, z0 = lo
    x1, y1, z1 = max(hi[0], lo[0] + eps), max(hi[1], lo[1] + eps), max(hi[2], lo[2] + eps)
    sx, sy, sz = (x1 - x0) / CM, (y1 - y0) / CM, (z1 - z0) / CM
    b = MeshBuilder()
    b.quad((x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1), UP, (0, 0), (sx, 0), (sx, sy), (0, sy))
    b.quad((x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), DOWN, (0, 0), (sx, 0), (sx, sy), (0, sy))
    b.quad((x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1), (1, 0, 0), (0, sz), (sy, sz), (sy, 0), (0, 0))
    b.quad((x0, y0, z0), (x0, y1, z0), (x0, y1, z1), (x0, y0, z1), (-1, 0, 0), (0, sz), (sy, sz), (sy, 0), (0, 0))
    b.quad((x0, y1, z0), (x1, y1, z0), (x1, y1, z1), (x0, y1, z1), (0, 1, 0), (0, sz), (sx, sz), (sx, 0), (0, 0))
    b.quad((x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1), (0, -1, 0), (0, sz), (sx, sz), (sx, 0), (0, 0))
    return b.build(name, slot)


def plane(size_m: float, level_m: float, name: str, slot: str) -> MeshData:
    """Plan horizontal carré de côté ``size_m`` centré à l'origine, à l'altitude ``level_m``."""
    h = size_m / 2
    z = level_m * CM
    b = MeshBuilder()
    b.quad((-h * CM, -h * CM, z), (h * CM, -h * CM, z), (h * CM, h * CM, z), (-h * CM, h * CM, z), UP, (-h, -h), (h, -h), (h, h), (-h, h))
    return b.build(name, slot)


def triangulate(polygon):
    """Triangulation par oreilles d'un polygone simple (x, z) quelconque (sens indifférent).

    Renvoie une liste de triplets d'indices, ou ``None`` si le contour n'est pas triangulable
    (auto-intersection). Même algorithme que l'importeur Unity.
    """
    n = len(polygon)
    pts = []
    for i in range(n):
        prev = polygon[pts[-1]] if pts else polygon[(i + n - 1) % n]
        if pts and abs(prev[0] - polygon[i][0]) < 1e-9 and abs(prev[1] - polygon[i][1]) < 1e-9:
            continue
        pts.append(i)
    if len(pts) > 1:
        first, last = polygon[pts[0]], polygon[pts[-1]]
        if abs(first[0] - last[0]) < 1e-9 and abs(first[1] - last[1]) < 1e-9:
            pts.pop()
    if len(pts) < 3:
        return None
    area = 0.0
    for i in range(len(pts)):
        a = polygon[pts[i]]
        b = polygon[pts[(i + 1) % len(pts)]]
        area += a[0] * b[1] - b[0] * a[1]
    if abs(area) < 1e-12:
        return None
    sign = 1.0 if area > 0 else -1.0
    result = []
    ring = list(pts)
    guard = 0
    while len(ring) > 3:
        clipped = False
        for i in range(len(ring)):
            ia, ib, ic = ring[(i + len(ring) - 1) % len(ring)], ring[i], ring[(i + 1) % len(ring)]
            a, b, c = polygon[ia], polygon[ib], polygon[ic]
            cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
            if cross * sign <= 1e-12:
                continue  # sommet rentrant ou plat
            inside = False
            for ip in ring:
                if ip in (ia, ib, ic):
                    continue
                if _in_triangle(polygon[ip], a, b, c, sign):
                    inside = True
                    break
            if inside:
                continue
            result.append((ia, ib, ic))
            del ring[i]
            clipped = True
            break
        guard += 1
        if not clipped or guard > 4 * n + 16:
            return None
    result.append((ring[0], ring[1], ring[2]))
    # Polygone simple : la somme des aires des triangles égale l'aire du contour.
    total = 0.0
    for (ia, ib, ic) in result:
        a, b, c = polygon[ia], polygon[ib], polygon[ic]
        total += abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
    if abs(total - abs(area)) > 1e-6 * max(1.0, abs(area)):
        return None
    return result


def _in_triangle(p, a, b, c, sign) -> bool:
    d1 = ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) * sign
    d2 = ((c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0])) * sign
    d3 = ((a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0])) * sign
    return d1 >= 0 and d2 >= 0 and d3 >= 0


def lake(polygon, level_m: float, name: str, slot: str):
    """Surface d'un lac (polygone canonique (x, z) à la cote ``level_m``), faces vers le haut ;
    ``None`` si non triangulable. UV = (x, z) canoniques en mètres."""
    tris = triangulate(polygon)
    if tris is None:
        return None
    b = MeshBuilder()
    for (ia, ib, ic) in tris:
        pa, pb, pc = polygon[ia], polygon[ib], polygon[ic]
        b.triangle(
            space.point_xz(pa[0], pa[1], level_m), space.point_xz(pb[0], pb[1], level_m), space.point_xz(pc[0], pc[1], level_m),
            UP, (pa[0], pa[1]), (pb[0], pb[1]), (pc[0], pc[1]),
        )
    return b.build(name, slot)


def _side_uv(v):
    return ((v[0] + v[1]) / CM, v[2] / CM)


def ribbon(points, width_m: float, lift_m: float, thickness_m: float, name: str, slot: str):
    """Ruban de largeur ``width_m`` le long de la ligne centrale (points canoniques, m), relevé
    de ``lift_m`` ; ``thickness_m`` > 0 ferme un volume (tablier de pont : dessus, dessous,
    flancs, extrémités). UV : u en travers, v le long, en mètres. ``None`` si la ligne est vide."""
    centers = []
    for p in points:
        c = space.point((p[0], p[1] + lift_m, p[2]))
        if not centers or _len(_sub(c, centers[-1])) > 0.01:
            centers.append(c)
    if len(centers) < 2:
        return None
    n = len(centers)
    half = width_m * CM / 2
    lefts, rights, sides, along = [], [], [], []
    for i in range(n):
        prev = centers[max(i - 1, 0)]
        nxt = centers[min(i + 1, n - 1)]
        d = (nxt[0] - prev[0], nxt[1] - prev[1], 0.0)
        if _len(d) < 1e-6:
            d = (1.0, 0.0, 0.0)
        d = _norm(d)
        side = (-d[1], d[0], 0.0)
        sides.append(side)
        lefts.append(_sub(centers[i], _mul(side, half)))
        rights.append(_add(centers[i], _mul(side, half)))
        along.append(0.0 if i == 0 else along[-1] + _len(_sub(centers[i], centers[i - 1])) / CM)
    b = MeshBuilder()
    down = (0.0, 0.0, -thickness_m * CM)
    for i in range(n - 1):
        b.quad(lefts[i], rights[i], rights[i + 1], lefts[i + 1], UP, (0.0, along[i]), (width_m, along[i]), (width_m, along[i + 1]), (0.0, along[i + 1]))
        if thickness_m > 0:
            b.quad(_add(lefts[i], down), _add(rights[i], down), _add(rights[i + 1], down), _add(lefts[i + 1], down), DOWN,
                   (0.0, along[i]), (width_m, along[i]), (width_m, along[i + 1]), (0.0, along[i + 1]))
            out_right = _norm(_add(sides[i], sides[i + 1]))
            out_left = _mul(out_right, -1.0)
            for (p0, p1, out) in ((lefts[i], lefts[i + 1], out_left), (rights[i], rights[i + 1], out_right)):
                q0, q1 = _add(p0, down), _add(p1, down)
                b.quad(p0, p1, q1, q0, out, _side_uv(p0), _side_uv(p1), _side_uv(q1), _side_uv(q0))
    if thickness_m > 0:
        back = _norm((centers[0][0] - centers[1][0], centers[0][1] - centers[1][1], 0.0))
        front = _norm((centers[n - 1][0] - centers[n - 2][0], centers[n - 1][1] - centers[n - 2][1], 0.0))
        for (l, r, out) in ((lefts[0], rights[0], back), (lefts[n - 1], rights[n - 1], front)):
            ld, rd = _add(l, down), _add(r, down)
            b.quad(l, r, rd, ld, out, _side_uv(l), _side_uv(r), _side_uv(rd), _side_uv(ld))
    return None if b.empty else b.build(name, slot)


def terrain_chunk(heights, resolution: int, size_m: float, col0: int, col1: int, row0: int, row1: int, step: int,
                  name: str, slot: str, seam_slot: str) -> MeshData:
    """Maillage d'un chunk du terrain : sommets (col, ligne) de [col0, col1] × [row0, row1] tous
    les ``step`` (bornes comprises), plus un ANNEAU de recouvrement d'une maille vers les chunks
    voisins, dans le sous-maillage ``seam_slot``.

    Les normales sont recalculées par Unreal à partir des triangles qui partagent un sommet ; sans
    l'anneau, un sommet de bord ne verrait que les triangles de son chunk et l'éclairage
    montrerait les coutures. L'anneau (matériau invisible, sans collision ni ombre) donne à chaque
    sommet de bord les mêmes voisins que dans la grille entière. ``heights[ligne · res + col]`` en
    mètres, ligne 0 = bord Nord, comme ``Terrain.heights``. UV = (x, z) canoniques en mètres.
    """
    last = resolution - 1
    cell = size_m / last

    def axis(a0, a1):
        idx = list(range(a0, a1, step))
        if not idx or idx[-1] != a1:
            idx.append(a1)
        lo = [max(0, a0 - step)] if a0 > 0 else []
        hi = [min(last, a1 + step)] if a1 < last else []
        return lo + idx + hi, len(lo), len(lo) + len(idx) - 1

    cols, c_in0, c_in1 = axis(col0, col1)
    rows, r_in0, r_in1 = axis(row0, row1)
    m = MeshData(name)
    w = len(cols)
    for row in rows:
        z = -size_m / 2 + row * cell
        base = row * resolution
        for col in cols:
            x = -size_m / 2 + col * cell
            m.positions.append(space.point_xz(x, z, heights[base + col]))
    m.uvs = [(-size_m / 2 + col * cell, -size_m / 2 + row * cell) for row in rows for col in cols]
    inner, seam = [], []
    for j in range(len(rows) - 1):
        for i in range(w - 1):
            a = j * w + i            # (col i, ligne j)    nord-ouest
            b = a + 1                # (col i + 1, ligne j) nord-est
            c = a + w                # (col i, ligne j + 1) sud-ouest
            d = c + 1                # sud-est
            target = inner if (c_in0 <= i < c_in1 and r_in0 <= j < r_in1) else seam
            # X à l'Est, Y au Sud : pour (a, d, b), la normale d'Unreal (b − a) × (d − a) vaut
            # (1, 0, 0) × (1, 1, 0) = +Z (face avant vers le haut) ; de même pour (a, c, d).
            target.extend((a, d, b, a, c, d))
    material = GltfMaterial()
    material.name = slot
    m.submeshes.append(SubMesh(slot, material, inner))
    if seam:
        seam_material = GltfMaterial()
        seam_material.name = seam_slot
        m.submeshes.append(SubMesh(seam_slot, seam_material, seam))
    m.compute_bounds()
    return m


def sky_dome(radius_cm: float, name: str, slot: str, segments: int = 48, rings: int = 24) -> MeshData:
    """Sphère vue de l'INTÉRIEUR (faces vers le centre), pour un matériau de ciel."""
    b = MeshBuilder()

    def p(i, j):
        theta = math.pi * j / rings          # 0 = zénith
        phi = 2 * math.pi * i / segments
        return (radius_cm * math.sin(theta) * math.cos(phi), radius_cm * math.sin(theta) * math.sin(phi), radius_cm * math.cos(theta))

    for j in range(rings):
        for i in range(segments):
            a, bb, c, d = p(i, j), p(i + 1, j), p(i + 1, j + 1), p(i, j + 1)
            center = _mul(_add(_add(a, bb), _add(c, d)), 0.25)
            inward = _mul(center, -1.0)
            b.triangle(a, bb, c, inward)
            b.triangle(a, c, d, inward)
    return b.build(name, slot)
