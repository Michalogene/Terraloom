"""Vignettes normalisées (ARCHITECTURE.md §2.2, étape 9) — rendu logiciel en Python pur.

Quatre vues orthographiques, cadrées sur la boîte englobante (marge de 6 %), fond neutre :

  - ``front``          : de face, la façade (−Z) vers la caméra ;
  - ``three_quarter``  : trois-quarts avant, en surplomb de 35° environ ;
  - ``top``            : de dessus, nord (−Z) en haut de l'image ;
  - ``silhouette``     : de face, l'asset en aplat sombre à côté d'un humain de 1,8 m (aplat
    gris) posé sur la même ligne de sol : l'échelle se lit d'un coup d'œil (revue G3).

Le rendu est le même dans et hors de Blender (aucune dépendance au moteur de rendu, à la carte
graphique ou à un affichage) : tampon de profondeur, éclairage de Gouraud (lumière principale,
lumière d'appoint, contre-jour et ciel, liés à la caméra), éclairage des deux faces pour les
surfaces ouvertes, contour par discontinuité de profondeur, suréchantillonnage 2 × 2, couleurs
de secours des familles PBR, sortie PNG sRGB 8 bits (zlib de la bibliothèque standard).
Les vignettes n'entrent pas dans ``metricsHash``.
"""

from __future__ import annotations

import math
import struct
import zlib
from typing import Dict, List, Optional, Sequence, Tuple

from .lods import family_color
from .normalize import TriMesh, triangulate_polygon
from .ops import mathutil as mu
from .ops.primitives import build_box, build_sphere

Vec3 = Tuple[float, float, float]

VIEWS: Tuple[str, ...] = ("front", "three_quarter", "top", "silhouette")
DEFAULT_SIZE = 512
MIN_SIZE = 32
MAX_SIZE = 2048
SUPERSAMPLE = 2
MARGIN = 0.06
HUMAN_HEIGHT_M = 1.8

BACKGROUND = (0.80, 0.80, 0.80)  # linéaire (≈ 231 en sRGB)
SILHOUETTE_ASSET = (0.012, 0.012, 0.014)
SILHOUETTE_HUMAN = (0.22, 0.22, 0.25)
GROUND_LINE = (0.35, 0.35, 0.35)
OUTLINE_FACTOR = 0.3

#: (direction de visée, haut de l'image) dans le repère de l'asset (Y en haut, façade vers −Z).
CAMERAS: Dict[str, Tuple[Vec3, Vec3]] = {
    "front": ((0.0, 0.0, 1.0), (0.0, 1.0, 0.0)),
    "three_quarter": (mu.normalize((1.0, -0.8, 1.0)), (0.0, 1.0, 0.0)),
    "top": ((0.0, -1.0, 0.0), (0.0, 0.0, -1.0)),
    "silhouette": ((0.0, 0.0, 1.0), (0.0, 1.0, 0.0)),
}


def file_name(view: str) -> str:
    return f"thumb_{view}.png"


# =====================================================================================
# PNG
# =====================================================================================


def _chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


def encode_png(width: int, height: int, rgb: bytes) -> bytes:
    """PNG RVB 8 bits sans entrelacement, filtre « Sub » sur chaque ligne."""
    if len(rgb) != width * height * 3:
        raise ValueError("taille du tampon RVB incohérente")
    stride = width * 3
    raw = bytearray()
    for y in range(height):
        row = rgb[y * stride : (y + 1) * stride]
        raw.append(1)
        prev = bytes(3) + row[:-3]
        raw.extend(bytes((a - b) & 0xFF for a, b in zip(row, prev)))
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", header) + _chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + _chunk(b"IEND", b"")


def decode_png_size(data: bytes) -> Tuple[int, int]:
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        raise ValueError("pas un PNG")
    return struct.unpack(">II", data[16:24])


def _srgb8(c: float) -> int:
    if c <= 0.0:
        return 0
    if c >= 1.0:
        return 255
    s = 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1.0 / 2.4) - 0.055
    return int(s * 255.0 + 0.5)


# =====================================================================================
# scène
# =====================================================================================


def _tris_of(mesh_like) -> List[Tuple[Vec3, Vec3, Vec3]]:  # noqa: ANN001 - Mesh polygonal du runtime
    out = []
    for f in mesh_like.faces:
        pts = [mesh_like.verts[i] for i in f]
        for a, b, c in triangulate_polygon(pts):
            out.append((pts[a], pts[b], pts[c]))
    return out


def human_triangles(x: float, z: float) -> List[Tuple[Vec3, Vec3, Vec3]]:
    """Silhouette humaine de 1,8 m (jambes, torse, bras, cou, tête), pieds en Y = 0."""
    parts: List[Tuple[Tuple[float, float, float], Tuple[float, float, float]]] = [
        ((0.15, 0.90, 0.18), (-0.10, 0.45, 0.0)),
        ((0.15, 0.90, 0.18), (0.10, 0.45, 0.0)),
        ((0.42, 0.62, 0.22), (0.0, 1.21, 0.0)),
        ((0.10, 0.60, 0.12), (-0.27, 1.20, 0.0)),
        ((0.10, 0.60, 0.12), (0.27, 1.20, 0.0)),
        ((0.10, 0.08, 0.10), (0.0, 1.55, 0.0)),
    ]
    out: List[Tuple[Vec3, Vec3, Vec3]] = []
    for size, at in parts:
        m = build_box({"size": list(size)})
        for tri in _tris_of(m):
            out.append(tuple((p[0] + at[0] + x, p[1] + at[1], p[2] + at[2] + z) for p in tri))  # type: ignore[misc]
    head = build_sphere({"radius": 0.12, "rings": 10, "segments": 16})
    for tri in _tris_of(head):
        out.append(tuple((p[0] + x, p[1] + HUMAN_HEIGHT_M - 0.12, p[2] + z) for p in tri))  # type: ignore[misc]
    return out


class _Raster:
    """Tampons au pas du suréchantillonnage : profondeur, intensité, objet (−1 = fond)."""

    def __init__(self, size: int) -> None:
        self.n = size
        self.depth = [math.inf] * (size * size)
        self.light = [0.0] * (size * size)
        self.obj = [-1] * (size * size)

    def triangle(self, pts: Sequence[Tuple[float, float, float]], lights: Sequence[float], obj: int) -> None:
        (x0, y0, z0), (x1, y1, z1), (x2, y2, z2) = pts
        det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
        if abs(det) < 1e-12:
            return
        n = self.n
        ymin = max(0, int(math.ceil(min(y0, y1, y2) - 0.5)))
        ymax = min(n - 1, int(math.floor(max(y0, y1, y2) - 0.5)))
        if ymin > ymax:
            return
        az = ((z1 - z0) * (y2 - y0) - (z2 - z0) * (y1 - y0)) / det
        bz = ((x1 - x0) * (z2 - z0) - (x2 - x0) * (z1 - z0)) / det
        cz = z0 - az * x0 - bz * y0
        l0, l1, l2 = lights
        al = ((l1 - l0) * (y2 - y0) - (l2 - l0) * (y1 - y0)) / det
        bl = ((x1 - x0) * (l2 - l0) - (x2 - x0) * (l1 - l0)) / det
        cl = l0 - al * x0 - bl * y0
        edges = ((x0, y0, x1, y1), (x1, y1, x2, y2), (x2, y2, x0, y0))
        depth, light, objb = self.depth, self.light, self.obj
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
                    if lo_x < xl:
                        xl = lo_x
                    if hi_x > xr:
                        xr = hi_x
            if xl > xr:
                continue
            i0 = max(0, int(math.ceil(xl - 0.5)))
            i1 = min(n - 1, int(math.floor(xr - 0.5)))
            if i0 > i1:
                continue
            row = j * n
            xc = i0 + 0.5
            z = az * xc + bz * yc + cz
            for i in range(i0, i1 + 1):
                k = row + i
                if z < depth[k]:
                    depth[k] = z
                    light[k] = al * (i + 0.5) + bl * yc + cl
                    objb[k] = obj
                z += az


def _frame(points: Sequence[Tuple[float, float]], size: int) -> Tuple[float, float, float]:
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    cx, cy = (min(xs) + max(xs)) / 2.0, (min(ys) + max(ys)) / 2.0
    extent = max(max(xs) - min(xs), max(ys) - min(ys), 1e-6) * (1.0 + 2.0 * MARGIN)
    return cx, cy, size / extent


def closed_shells(mesh: TriMesh) -> List[bool]:
    """Triangles appartenant à une coquille fermée : leurs faces arrière ne sont jamais visibles
    (la caméra est hors de l'objet), on peut les écarter sans changer un seul pixel."""
    count: Dict[Tuple[int, int], int] = {}
    for a, b, c in mesh.tris:
        for x, y in ((a, b), (b, c), (c, a)):
            key = (x, y) if x < y else (y, x)
            count[key] = count.get(key, 0) + 1
    flags = [False] * len(mesh.tris)
    for comp in mesh.components():
        closed = True
        for t in comp:
            a, b, c = mesh.tris[t]
            for x, y in ((a, b), (b, c), (c, a)):
                if count[(x, y) if x < y else (y, x)] != 2:
                    closed = False
                    break
            if not closed:
                break
        if closed:
            for t in comp:
                flags[t] = True
    return flags


def render_view(
    view: str,
    mesh: TriMesh,
    normals: Sequence[Tuple[Vec3, Vec3, Vec3]],
    materials: Sequence[str],
    size: int = DEFAULT_SIZE,
    closed: Optional[Sequence[bool]] = None,
) -> bytes:
    """PNG d'une vue (``size`` × ``size`` pixels)."""
    f, up0 = CAMERAS[view]
    r = mu.normalize(mu.cross(f, up0))
    up = mu.cross(r, f)
    n = size * SUPERSAMPLE
    silhouette = view == "silhouette"
    pos = mesh.positions
    lo, hi = mesh.bounds()
    if closed is None:
        closed = closed_shells(mesh)
    extra: List[Tuple[Vec3, Vec3, Vec3]] = []
    if silhouette:
        gap = 0.25 + 0.05 * max(hi[0] - lo[0], hi[2] - lo[2])
        extra = human_triangles(lo[0] - gap - 0.32, 0.0)  # écran : droite = −X vu de face
    framing = [(mu.dot(p, r), mu.dot(p, up)) for p in pos]
    framing += [(mu.dot(p, r), mu.dot(p, up)) for tri in extra for p in tri]
    cx, cy, k = _frame(framing, n)

    def screen(p: Sequence[float]) -> Tuple[float, float, float]:
        return ((mu.dot(p, r) - cx) * k + n / 2.0, n / 2.0 - (mu.dot(p, up) - cy) * k, mu.dot(p, f))

    view_dir = (-f[0], -f[1], -f[2])  # de la surface vers la caméra
    key = mu.normalize(mu.add(mu.add(mu.scale(r, -0.45), mu.scale(up, 0.75)), mu.scale(view_dir, 0.5)))
    fill = mu.normalize(mu.add(mu.add(mu.scale(r, 0.6), mu.scale(up, 0.1)), mu.scale(view_dir, 0.6)))
    rim = mu.normalize(mu.add(mu.add(mu.scale(r, 0.2), mu.scale(up, 0.5)), mu.scale(view_dir, -0.8)))

    def shade(nrm: Vec3) -> float:
        amb = 0.22 + 0.10 * nrm[1]
        return (
            amb
            + 0.78 * max(0.0, mu.dot(nrm, key))
            + 0.22 * max(0.0, mu.dot(nrm, fill))
            + 0.18 * max(0.0, mu.dot(nrm, rim))
        )

    ras = _Raster(n)
    projected = [screen(p) for p in pos]
    white = (1.0, 1.0, 1.0)
    for t, tri in enumerate(mesh.tris):
        towards = mu.dot(mesh.tri_cross(t), view_dir) >= 0.0
        if not towards and closed[t]:
            continue  # face arrière d'une coquille fermée : toujours cachée
        pts = [projected[v] for v in tri]
        if silhouette:
            ras.triangle(pts, white, 0)
            continue
        ns = normals[t]
        lights = [shade(nrm if towards else (-nrm[0], -nrm[1], -nrm[2])) for nrm in ns]
        ras.triangle(pts, lights, mesh.mats[t])
    human_id = len(materials)
    for tri in extra:
        ras.triangle([screen(p) for p in tri], white, human_id)

    # couleur des sous-pixels (contour par discontinuité de profondeur), réduction 2 × 2, sRGB
    if silhouette:
        palette = [SILHOUETTE_ASSET] * len(materials) + [SILHOUETTE_HUMAN]
    else:
        palette = [family_color(m) for m in materials] + [SILHOUETTE_HUMAN]
    finite = [d for d in ras.depth if d != math.inf]
    depth_range = (max(finite) - min(finite)) if finite else 1.0
    threshold = 0.02 * depth_range + 1e-9
    ground_row = int(n / 2.0 - (0.0 - cy) * k) if silhouette else -10
    band = max(1, SUPERSAMPLE // 2)
    depth, light, obj = ras.depth, ras.light, ras.obj
    br, bgc, bbl = BACKGROUND
    gr, gg, gb = GROUND_LINE
    ss = SUPERSAMPLE
    norm = 1.0 / (ss * ss)
    lut: Dict[float, int] = {}

    def srgb(c: float) -> int:
        v = lut.get(c)
        if v is None:
            v = _srgb8(c)
            if len(lut) < 65536:
                lut[c] = v
        return v

    bg_bytes = bytes((srgb(br), srgb(bgc), srgb(bbl)))
    out = bytearray(size * size * 3)
    w = 0
    last = n - 1
    for y in range(size):
        rows = [y * ss + dy for dy in range(ss)]
        grounds = [abs(j - ground_row) <= band for j in rows]
        any_ground = any(grounds)
        for x in range(size):
            x0 = x * ss
            if not any_ground and all(obj[j * n + x0 + dx] < 0 for j in rows for dx in range(ss)):
                out[w : w + 3] = bg_bytes
                w += 3
                continue
            sr = sg = sb = 0.0
            for dy in range(ss):
                j = rows[dy]
                base = j * n + x0
                for dx in range(ss):
                    q = base + dx
                    o = obj[q]
                    if o < 0:
                        if grounds[dy]:
                            sr += gr
                            sg += gg
                            sb += gb
                        else:
                            sr += br
                            sg += bgc
                            sb += bbl
                        continue
                    c = palette[o]
                    if silhouette:
                        sr += c[0]
                        sg += c[1]
                        sb += c[2]
                        continue
                    s = light[q]
                    if s < 0.0:
                        s = 0.0
                    i = x0 + dx
                    if 0 < i < last and 0 < j < last:
                        d = depth[q]
                        for nb in (q - 1, q + 1, q - n, q + n):
                            if obj[nb] < 0 or abs(depth[nb] - d) > threshold:
                                s *= OUTLINE_FACTOR
                                break
                    else:
                        s *= OUTLINE_FACTOR
                    sr += c[0] * s
                    sg += c[1] * s
                    sb += c[2] * s
            out[w] = srgb(sr * norm)
            out[w + 1] = srgb(sg * norm)
            out[w + 2] = srgb(sb * norm)
            w += 3
    return encode_png(size, size, bytes(out))


def render_all(mesh: TriMesh, normals: Sequence[Tuple[Vec3, Vec3, Vec3]], materials: Sequence[str], size: int = DEFAULT_SIZE) -> Dict[str, bytes]:
    if not (MIN_SIZE <= size <= MAX_SIZE):
        raise ValueError(f"taille de vignette {size} hors de [{MIN_SIZE}, {MAX_SIZE}]")
    closed = closed_shells(mesh)
    return {view: render_view(view, mesh, normals, materials, size, closed) for view in VIEWS}


__all__ = [
    "CAMERAS",
    "DEFAULT_SIZE",
    "closed_shells",
    "HUMAN_HEIGHT_M",
    "VIEWS",
    "decode_png_size",
    "encode_png",
    "file_name",
    "human_triangles",
    "render_all",
    "render_view",
]
