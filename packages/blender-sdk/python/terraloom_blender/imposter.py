"""Imposteur (contrat ``AssetImposterSchema``) — rendu logiciel en Python pur.

Dernier niveau de détail d'un asset lointain : un quadrilatère tourné vers la caméra (autour de
+Y) qui affiche la vue précalculée la plus proche de l'angle de vue. Le rendu est le même dans et
hors de Blender (aucune dépendance au moteur de rendu ni à la carte graphique) :

  - ``views`` vues ORTHOGRAPHIQUES horizontales ; la vue k regarde l'asset depuis l'azimut
    k × 360° / views (0° = caméra côté −Z, face avant ; 90° = caméra côté +X) ;
  - chaque vue couvre le même rectangle : largeur ``sizeM[0]`` = 2 × la plus grande distance d'un
    sommet à l'axe Y (l'asset y tient sous tous les angles), hauteur ``sizeM[1]`` = son sommet ;
  - atlas de ``columns`` colonnes ; vue k en colonne k % columns, ligne k // columns, ligne 0 en haut ;
  - baseColor RGBA sRGB : albédo (couleur de secours de la famille PBR, ou ``sampler`` quand une
    texture est fournie), alpha = couverture mesurée par suréchantillonnage 2 × 2 ; les pixels
    vides prennent l'albédo moyen de la vue (aucun liseré sombre au filtrage) ;
  - normal RGB : normale dans le repère de la vue (X à droite de l'image, Y en haut, Z vers la
    caméra), codée n × 0,5 + 0,5 (convention OpenGL) ; (0, 0, 1) hors de l'asset ;
  - faces arrière des coquilles fermées ignorées, surfaces ouvertes (cartes) vues des deux côtés ;
  - un ``sampler`` peut rejeter un fragment d'emplacement en atlas (découpe alpha d'une carte).
Les octets ne dépendent que de l'asset et des options ; ils n'entrent pas dans ``metricsHash``.
"""

from __future__ import annotations

import math
import struct
import zlib
from dataclasses import dataclass
from typing import Callable, List, Optional, Sequence, Tuple

from .lods import family_color
from .normalize import TriMesh, atlas_slots
from .ops import mathutil as mu
from .thumbnails import _srgb8, closed_shells, encode_png

Vec2 = Tuple[float, float]
Vec3 = Tuple[float, float, float]
#: (emplacement, u, v) -> (r, g, b linéaires, alpha) ; u, v dans [0, 1], v vers le haut.
Sampler = Callable[[int, float, float], Tuple[float, float, float, float]]

SUPERSAMPLE = 2
MIN_FRAME_PX = 16
MAX_FRAME_PX = 2048
MAX_VIEWS = 32
#: Colonnes de l'atlas au plus (8 vues -> 4 × 2).
MAX_COLUMNS = 4
ALPHA_CUTOFF = 0.5


@dataclass
class ImposterResult:
    base_color: bytes
    normal: bytes
    views: int
    columns: int
    frame_px: int
    size_m: Tuple[float, float]


def imposter_columns(views: int) -> int:
    return max(1, min(views, MAX_COLUMNS))


def imposter_size(mesh: TriMesh) -> Tuple[float, float]:
    """(largeur, hauteur) du quadrilatère : l'asset y tient sous tous les angles autour de +Y."""
    radius = max((math.hypot(p[0], p[2]) for p in mesh.positions), default=0.0)
    top = max((p[1] for p in mesh.positions), default=0.0)
    return (round(max(2.0 * radius, 0.01), 4), round(max(top, 0.01), 4))


def view_axes(k: int, views: int) -> Tuple[Vec3, Vec3, Vec3]:
    """(visée, droite de l'image, haut) de la vue k."""
    az = 2.0 * math.pi * k / views
    f = (-math.sin(az), 0.0, math.cos(az))
    r = mu.normalize(mu.cross(f, (0.0, 1.0, 0.0)))
    return f, r, (0.0, 1.0, 0.0)


def encode_png_rgba(width: int, height: int, rgba: bytes) -> bytes:
    """PNG RVBA 8 bits sans entrelacement, filtre « Sub » sur chaque ligne."""
    if len(rgba) != width * height * 4:
        raise ValueError("taille du tampon RVBA incohérente")

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    stride = width * 4
    raw = bytearray()
    for y in range(height):
        row = rgba[y * stride : (y + 1) * stride]
        raw.append(1)
        prev = bytes(4) + row[:-4]
        raw.extend(bytes((a - b) & 0xFF for a, b in zip(row, prev)))
    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")


class _Raster:
    """Tampons au pas du suréchantillonnage : profondeur, triangle (−1 = vide), barycentriques."""

    def __init__(self, n: int) -> None:
        self.n = n
        self.depth = [math.inf] * (n * n)
        self.tri = [-1] * (n * n)
        self.b1 = [0.0] * (n * n)
        self.b2 = [0.0] * (n * n)

    def triangle(self, pts: Sequence[Tuple[float, float, float]], t: int, discard: Optional[Callable[[float, float], bool]]) -> None:
        (x0, y0, z0), (x1, y1, z1), (x2, y2, z2) = pts
        det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
        if abs(det) < 1e-12:
            return
        n = self.n
        ymin = max(0, int(math.ceil(min(y0, y1, y2) - 0.5)))
        ymax = min(n - 1, int(math.floor(max(y0, y1, y2) - 0.5)))
        if ymin > ymax:
            return

        def plane(a0: float, a1: float, a2: float) -> Tuple[float, float, float]:
            ax = ((a1 - a0) * (y2 - y0) - (a2 - a0) * (y1 - y0)) / det
            bx = ((x1 - x0) * (a2 - a0) - (x2 - x0) * (a1 - a0)) / det
            return ax, bx, a0 - ax * x0 - bx * y0

        az, bz, cz = plane(z0, z1, z2)
        a1, b1, c1 = plane(0.0, 1.0, 0.0)
        a2, b2, c2 = plane(0.0, 0.0, 1.0)
        edges = ((x0, y0, x1, y1), (x1, y1, x2, y2), (x2, y2, x0, y0))
        depth, tri, w1, w2 = self.depth, self.tri, self.b1, self.b2
        for j in range(ymin, ymax + 1):
            yc = j + 0.5
            xl, xr = math.inf, -math.inf
            for ax, ay, bx, by in edges:
                if (ay <= yc <= by) or (by <= yc <= ay):
                    if ay == by:
                        lo_x, hi_x = (ax, bx) if ax < bx else (bx, ax)
                    else:
                        xi = ax + (yc - ay) * (bx - ax) / (by - ay)
                        lo_x = hi_x = xi
                    xl = min(xl, lo_x)
                    xr = max(xr, hi_x)
            if xl > xr:
                continue
            i0 = max(0, int(math.ceil(xl - 0.5)))
            i1 = min(n - 1, int(math.floor(xr - 0.5)))
            row = j * n
            for i in range(i0, i1 + 1):
                xc = i + 0.5
                z = az * xc + bz * yc + cz
                k = row + i
                if z < depth[k]:
                    u1 = a1 * xc + b1 * yc + c1
                    u2 = a2 * xc + b2 * yc + c2
                    if discard is not None and discard(u1, u2):
                        continue
                    depth[k] = z
                    tri[k] = t
                    w1[k] = u1
                    w2[k] = u2


def _render_view(
    k: int,
    views: int,
    mesh: TriMesh,
    normals: Sequence[Tuple[Vec3, Vec3, Vec3]],
    uvs: Optional[Sequence[Tuple[Vec2, Vec2, Vec2]]],
    albedo: Sequence[Vec3],
    atlas: frozenset,
    closed: Sequence[bool],
    size_m: Tuple[float, float],
    frame_px: int,
    sampler: Optional[Sampler],
) -> Tuple[List[Tuple[float, float, float, float]], List[Vec3]]:
    """(couleurs RVBA linéaires, normales de vue) des pixels d'une vue, ligne par ligne."""
    f, r, up = view_axes(k, views)
    toward = (-f[0], -f[1], -f[2])
    n = frame_px * SUPERSAMPLE
    w, h = size_m
    pos = mesh.positions
    projected = [((mu.dot(p, r) + w / 2.0) / w * n, (h - p[1]) / h * n, mu.dot(p, f)) for p in pos]
    ras = _Raster(n)
    for t, tri in enumerate(mesh.tris):
        facing = mu.dot(mesh.tri_cross(t), toward) >= 0.0
        if not facing and closed[t]:
            continue
        discard = None
        slot = mesh.mats[t]
        if sampler is not None and uvs is not None and slot in atlas:
            (ua, va), (ub, vb), (uc, vc) = uvs[t]

            def discard(b1: float, b2: float, ua=ua, va=va, ub=ub, vb=vb, uc=uc, vc=vc, slot=slot) -> bool:  # noqa: E731
                b0 = 1.0 - b1 - b2
                return sampler(slot, b0 * ua + b1 * ub + b2 * uc, b0 * va + b1 * vb + b2 * vc)[3] < ALPHA_CUTOFF

        ras.triangle([projected[v] for v in tri], t, discard)

    colors: List[Tuple[float, float, float, float]] = []
    view_normals: List[Vec3] = []
    ss = SUPERSAMPLE
    for y in range(frame_px):
        for x in range(frame_px):
            cr = cg = cb = 0.0
            nx = ny = nz = 0.0
            covered = 0
            for dy in range(ss):
                base = (y * ss + dy) * n + x * ss
                for dx in range(ss):
                    q = base + dx
                    t = ras.tri[q]
                    if t < 0:
                        continue
                    covered += 1
                    b1, b2 = ras.b1[q], ras.b2[q]
                    b0 = 1.0 - b1 - b2
                    n0, n1, n2 = normals[t]
                    m = (b0 * n0[0] + b1 * n1[0] + b2 * n2[0], b0 * n0[1] + b1 * n1[1] + b2 * n2[1], b0 * n0[2] + b1 * n1[2] + b2 * n2[2])
                    if mu.dot(mesh.tri_cross(t), toward) < 0.0:
                        m = (-m[0], -m[1], -m[2])  # face arrière d'une surface ouverte : éclairée de ce côté
                    nx += mu.dot(m, r)
                    ny += mu.dot(m, up)
                    nz += mu.dot(m, toward)
                    slot = mesh.mats[t]
                    if sampler is not None and uvs is not None:
                        (ua, va), (ub, vb), (uc, vc) = uvs[t]
                        c = sampler(slot, b0 * ua + b1 * ub + b2 * uc, b0 * va + b1 * vb + b2 * vc)
                        cr, cg, cb = cr + c[0], cg + c[1], cb + c[2]
                    else:
                        c3 = albedo[slot]
                        cr, cg, cb = cr + c3[0], cg + c3[1], cb + c3[2]
            if covered:
                colors.append((cr / covered, cg / covered, cb / covered, covered / (ss * ss)))
                ln = math.sqrt(nx * nx + ny * ny + nz * nz)
                view_normals.append((nx / ln, ny / ln, nz / ln) if ln > 0.0 else (0.0, 0.0, 1.0))
            else:
                colors.append((0.0, 0.0, 0.0, 0.0))
                view_normals.append((0.0, 0.0, 1.0))
    return colors, view_normals


def render_imposter(
    mesh: TriMesh,
    normals: Sequence[Tuple[Vec3, Vec3, Vec3]],
    materials: Sequence[str],
    views: int,
    frame_px: int,
    uvs: Optional[Sequence[Tuple[Vec2, Vec2, Vec2]]] = None,
    sampler: Optional[Sampler] = None,
) -> ImposterResult:
    """Atlas baseColor (RVBA) et normal (RVB) de l'imposteur de ``mesh`` (LOD0 normalisé)."""
    if not (1 <= views <= MAX_VIEWS):
        raise ValueError(f"{views} vues hors de [1, {MAX_VIEWS}]")
    if not (MIN_FRAME_PX <= frame_px <= MAX_FRAME_PX):
        raise ValueError(f"vue de {frame_px} px hors de [{MIN_FRAME_PX}, {MAX_FRAME_PX}]")
    columns = imposter_columns(views)
    rows = (views + columns - 1) // columns
    width, height = columns * frame_px, rows * frame_px
    size_m = imposter_size(mesh)
    albedo = [family_color(m) for m in materials]
    atlas = atlas_slots(materials)
    closed = closed_shells(mesh)
    rgba = bytearray(width * height * 4)
    nrm = bytearray(bytes((128, 128, 255)) * (width * height))
    for k in range(views):
        colors, view_normals = _render_view(k, views, mesh, normals, uvs, albedo, atlas, closed, size_m, frame_px, sampler)
        filled = [c for c in colors if c[3] > 0.0]
        mean = (
            (sum(c[0] for c in filled) / len(filled), sum(c[1] for c in filled) / len(filled), sum(c[2] for c in filled) / len(filled))
            if filled
            else (0.0, 0.0, 0.0)
        )
        ox, oy = (k % columns) * frame_px, (k // columns) * frame_px
        for y in range(frame_px):
            for x in range(frame_px):
                c = colors[y * frame_px + x]
                rgb = c[:3] if c[3] > 0.0 else mean
                o = ((oy + y) * width + ox + x) * 4
                rgba[o] = _srgb8(rgb[0])
                rgba[o + 1] = _srgb8(rgb[1])
                rgba[o + 2] = _srgb8(rgb[2])
                rgba[o + 3] = int(c[3] * 255.0 + 0.5)
                v = view_normals[y * frame_px + x]
                o3 = ((oy + y) * width + ox + x) * 3
                nrm[o3] = max(0, min(255, int((v[0] * 0.5 + 0.5) * 255.0 + 0.5)))
                nrm[o3 + 1] = max(0, min(255, int((v[1] * 0.5 + 0.5) * 255.0 + 0.5)))
                nrm[o3 + 2] = max(0, min(255, int((v[2] * 0.5 + 0.5) * 255.0 + 0.5)))
    return ImposterResult(encode_png_rgba(width, height, bytes(rgba)), encode_png(width, height, bytes(nrm)), views, columns, frame_px, size_m)


#: Noms des fichiers produits (``PACKAGE_PATHS.imposter`` des exporteurs suit la même forme).
BASE_COLOR_FILE = "imposter_baseColor.png"
NORMAL_FILE = "imposter_normal.png"


__all__ = [
    "BASE_COLOR_FILE",
    "ImposterResult",
    "NORMAL_FILE",
    "encode_png_rgba",
    "imposter_columns",
    "imposter_size",
    "render_imposter",
    "view_axes",
]
