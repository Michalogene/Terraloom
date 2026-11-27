"""Textures procédurales du catalogue de départ et échantillonnage des textures pour l'imposteur.

Python pur, déterministe (PRNG des contrats, aucune dépendance) :

  - ``leaf_atlas`` : carte de feuillage RGBA (sRGB, alpha = couverture), un rameau de feuilles
    caduques sur fond transparent, à poser telle quelle sur une carte en UV ``atlas`` ([0, 1]²,
    V vers le haut du monde : le pétiole du rameau en bas de l'image). Les pixels transparents
    portent la couleur moyenne des feuilles (aucun liseré sombre au filtrage ni aux mipmaps) ;
  - ``bark`` : écorce fissurée raccordable (baseColor sRGB et normale OpenGL), pour des UV ``metric`` ;
  - ``decode_png`` : PNG 8 bits non entrelacé (gris, gris + alpha, RGB, RGBA) ;
  - ``material_sampler`` : ``Sampler`` de l'imposteur (``imposter.render_imposter``) à partir des
    textures des emplacements. Un emplacement en atlas est échantillonné (bilinéaire, bords
    serrés, couleur et alpha) ; un emplacement ``metric`` texturé rend la couleur moyenne de sa
    texture (l'imposteur est vu de loin) ; sans texture, la couleur de secours de la famille PBR.

Ligne de commande :

    python -m terraloom_blender.textures leaf-atlas <sortie.png> [--size 512] [--seed 1]
    python -m terraloom_blender.textures bark <baseColor.png> <normal.png> [--size 512] [--seed 1]
"""

from __future__ import annotations

import math
import struct
import sys
import zlib
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Dict, List, Optional, Sequence, Tuple

from .lods import family_color
from .normalize import uv_mode
from .ops.noise import Rng, derive_seed
from .thumbnails import _srgb8, encode_png

Color3 = Tuple[float, float, float]
Sampler = Callable[[int, float, float], Tuple[float, float, float, float]]

#: Côté maximal d'une texture lue (protège la mémoire : un PNG est une donnée reçue).
MAX_TEXTURE_PX = 4096
MIN_TEXTURE_PX = 16
MAX_PNG_BYTES = 64 << 20


@dataclass(frozen=True)
class Image:
    """Image 8 bits par canal, lignes de haut en bas, canaux entrelacés (1 à 4)."""

    width: int
    height: int
    channels: int
    data: bytes

    def rgba(self, x: int, y: int) -> Tuple[int, int, int, int]:
        o = (y * self.width + x) * self.channels
        d = self.data
        if self.channels == 4:
            return d[o], d[o + 1], d[o + 2], d[o + 3]
        if self.channels == 3:
            return d[o], d[o + 1], d[o + 2], 255
        if self.channels == 2:
            return d[o], d[o], d[o], d[o + 1]
        return d[o], d[o], d[o], 255


# =====================================================================================
# PNG
# =====================================================================================


class PngError(ValueError):
    pass


_CHANNELS = {0: 1, 2: 3, 4: 2, 6: 4}


def _paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    return b if pb <= pc else c


def decode_png(data: bytes) -> Image:
    """PNG 8 bits non entrelacé ; lève ``PngError`` sinon (palette, 16 bits, entrelacé, corrompu)."""
    if len(data) > MAX_PNG_BYTES:
        raise PngError("fichier trop gros")
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise PngError("signature PNG absente")
    o = 8
    width = height = channels = 0
    idat = bytearray()
    seen_header = False
    while o + 8 <= len(data):
        length, kind = struct.unpack(">I4s", data[o : o + 8])
        body = data[o + 8 : o + 8 + length]
        if len(body) != length or o + 12 + length > len(data):
            raise PngError("bloc tronqué")
        if zlib.crc32(kind + body) & 0xFFFFFFFF != struct.unpack(">I", data[o + 8 + length : o + 12 + length])[0]:
            raise PngError(f"CRC du bloc {kind!r} incorrect")
        o += 12 + length
        if kind == b"IHDR":
            width, height, depth, ctype, _comp, _filt, interlace = struct.unpack(">IIBBBBB", body)
            if depth != 8 or ctype not in _CHANNELS or interlace != 0:
                raise PngError("seuls les PNG 8 bits non entrelacés (gris, RGB, avec ou sans alpha) sont lus")
            if not (MIN_TEXTURE_PX <= width <= MAX_TEXTURE_PX and MIN_TEXTURE_PX <= height <= MAX_TEXTURE_PX):
                raise PngError(f"taille {width} × {height} hors de [{MIN_TEXTURE_PX}, {MAX_TEXTURE_PX}]")
            channels = _CHANNELS[ctype]
            seen_header = True
        elif kind == b"IDAT":
            idat.extend(body)
        elif kind == b"IEND":
            break
    if not seen_header:
        raise PngError("en-tête IHDR absent")
    stride = width * channels
    expected = (stride + 1) * height
    try:
        inflater = zlib.decompressobj()
        raw = inflater.decompress(bytes(idat), expected + 1)
    except zlib.error as e:
        raise PngError(f"données compressées illisibles ({e})") from None
    if len(raw) != expected:
        raise PngError("taille des données décompressées incohérente")
    out = bytearray(stride * height)
    prev = bytearray(stride)
    bpp = channels
    for y in range(height):
        f = raw[y * (stride + 1)]
        line = bytearray(raw[y * (stride + 1) + 1 : (y + 1) * (stride + 1)])
        if f == 1:
            for i in range(bpp, stride):
                line[i] = (line[i] + line[i - bpp]) & 0xFF
        elif f == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 0xFF
        elif f == 3:
            for i in range(stride):
                left = line[i - bpp] if i >= bpp else 0
                line[i] = (line[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif f == 4:
            for i in range(stride):
                left = line[i - bpp] if i >= bpp else 0
                up_left = prev[i - bpp] if i >= bpp else 0
                line[i] = (line[i] + _paeth(left, prev[i], up_left)) & 0xFF
        elif f != 0:
            raise PngError(f"filtre de ligne inconnu ({f})")
        out[y * stride : (y + 1) * stride] = line
        prev = line
    return Image(width, height, channels, bytes(out))


def encode_png_rgba(width: int, height: int, rgba: bytes) -> bytes:
    from .imposter import encode_png_rgba as _encode  # import différé : imposter importe ce module

    return _encode(width, height, rgba)


# =====================================================================================
# couleurs
# =====================================================================================


def srgb_to_linear(c8: int) -> float:
    c = c8 / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


_LINEAR = [srgb_to_linear(i) for i in range(256)]


def _mix(a: Color3, b: Color3, t: float) -> Color3:
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)


def _smoothstep(e0: float, e1: float, x: float) -> float:
    t = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
    return t * t * (3.0 - 2.0 * t)


# =====================================================================================
# bruit périodique (raccordable)
# =====================================================================================


class PeriodicNoise:
    """Bruit de valeur 2D à interpolation quintique, périodique de période (px, py) cellules."""

    def __init__(self, seed: int, px: int, py: int) -> None:
        rng = Rng(seed)
        self.px, self.py = px, py
        self.v = [rng.next() * 2.0 - 1.0 for _ in range(px * py)]

    def at(self, x: float, y: float) -> float:
        """x, y en cellules (une période = px, py)."""
        xi, yi = math.floor(x), math.floor(y)
        fx, fy = x - xi, y - yi
        ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0)
        uy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0)
        px, py, v = self.px, self.py, self.v
        x0, x1 = int(xi) % px, (int(xi) + 1) % px
        y0, y1 = int(yi) % py, (int(yi) + 1) % py
        a, b = v[y0 * px + x0], v[y0 * px + x1]
        c, d = v[y1 * px + x0], v[y1 * px + x1]
        return (a + (b - a) * ux) + ((c + (d - c) * ux) - (a + (b - a) * ux)) * uy


# =====================================================================================
# atlas de feuilles
# =====================================================================================

#: Palette des feuilles (linéaire) : du vert sombre de l'ombre au vert clair des pousses.
LEAF_DARK: Color3 = (0.030, 0.075, 0.012)
LEAF_MID: Color3 = (0.070, 0.150, 0.025)
LEAF_LIGHT: Color3 = (0.150, 0.250, 0.040)
STEM: Color3 = (0.085, 0.060, 0.035)
LEAF_SUPERSAMPLE = 3


@dataclass
class _Leaf:
    bx: float  # base (pétiole), en px
    by: float
    dx: float  # direction de la nervure (unitaire, image : y vers le bas)
    dy: float
    length: float
    width: float
    lobes: float
    lobe_depth: float
    color: Color3
    tip: Color3


def _leaf_halfwidth(s: float, leaf: _Leaf) -> float:
    """Demi-largeur relative à la position s ∈ [0, 1] le long de la nervure (feuille ovale lobée)."""
    if s <= 0.0 or s >= 1.0:
        return 0.0
    base = math.sin(math.pi * (s ** 0.8)) ** 0.85
    lobe = 1.0 - leaf.lobe_depth * (0.5 - 0.5 * math.cos(2.0 * math.pi * leaf.lobes * s))
    return 0.5 * leaf.width * base * lobe


def _plan_leaves(size: int, rng: Rng) -> Tuple[List[Tuple[float, float]], List[_Leaf]]:
    """Tige principale (polyligne, du bas vers le haut) et feuilles disposées en alternance."""
    s = float(size)
    stem: List[Tuple[float, float]] = []
    bend = (rng.next() - 0.5) * 0.08 * s
    for i in range(17):
        t = i / 16.0
        stem.append((0.5 * s + bend * math.sin(math.pi * t) + 0.02 * s * math.sin(3.1 * t + 1.0), s * (0.985 - 0.70 * t)))
    leaves: List[_Leaf] = []
    count = 17
    for k in range(count):
        t = 0.10 + 0.86 * k / (count - 1)
        i = min(15, int(t * 16))
        (x0, y0), (x1, y1) = stem[i], stem[i + 1]
        f = t * 16 - i
        bx, by = x0 + (x1 - x0) * f, y0 + (y1 - y0) * f
        side = -1.0 if k % 2 == 0 else 1.0
        last = k == count - 1
        angle = 0.0 if last else side * math.radians(48.0 + 26.0 * rng.next() + 16.0 * (1.0 - t))
        # direction de la tige (vers le haut de l'image) tournée de « angle »
        sx, sy = x1 - x0, y1 - y0
        ln = math.hypot(sx, sy) or 1.0
        sx, sy = sx / ln, sy / ln
        ca, sa = math.cos(angle), math.sin(angle)
        dx, dy = sx * ca - sy * sa, sx * sa + sy * ca
        length = s * (0.36 + 0.10 * rng.next()) * (0.82 + 0.22 * math.sin(math.pi * t)) * (0.62 if last else 1.0)
        shade = rng.next()
        color = _mix(LEAF_DARK, LEAF_MID, 0.35 + 0.65 * shade)
        tip = _mix(color, LEAF_LIGHT, 0.25 + 0.35 * rng.next())
        leaves.append(_Leaf(bx, by, dx, dy, length, length * (0.58 + 0.10 * rng.next()), 3.5 + rng.below(3), 0.08 + 0.08 * rng.next(), color, tip))
    return stem, leaves


def leaf_atlas(size: int = 512, seed: int = 1) -> Image:
    """Carte de feuillage RGBA sRGB de ``size`` px de côté (voir l'en-tête du module)."""
    if not (64 <= size <= MAX_TEXTURE_PX):
        raise ValueError(f"taille {size} hors de [64, {MAX_TEXTURE_PX}]")
    rng = Rng(derive_seed(seed, "texture:leaf_atlas"))
    stem, leaves = _plan_leaves(size, rng)
    ss = LEAF_SUPERSAMPLE
    n = size * ss
    # tampon suréchantillonné : couleur linéaire et couverture
    col: List[Optional[Color3]] = [None] * (n * n)
    # tige : segments épais, plus fins vers le haut
    for i in range(len(stem) - 1):
        (x0, y0), (x1, y1) = stem[i], stem[i + 1]
        w0 = (0.012 - 0.008 * i / (len(stem) - 1)) * size
        _stroke(col, n, ss, x0, y0, x1, y1, w0, STEM)
    for leaf in leaves:
        # pétiole
        px, py = leaf.bx + leaf.dx * 0.10 * leaf.length, leaf.by + leaf.dy * 0.10 * leaf.length
        _stroke(col, n, ss, leaf.bx, leaf.by, px, py, 0.004 * size, STEM)
        _fill_leaf(col, n, ss, leaf, px, py)
    # réduction : couleur moyenne des échantillons couverts, alpha = couverture
    rgba = bytearray(size * size * 4)
    acc_r = acc_g = acc_b = 0.0
    covered_px = 0
    linear: List[Optional[Tuple[float, float, float, float]]] = [None] * (size * size)
    for y in range(size):
        for x in range(size):
            r = g = b = 0.0
            c = 0
            for sy in range(ss):
                row = (y * ss + sy) * n + x * ss
                for sx in range(ss):
                    v = col[row + sx]
                    if v is not None:
                        r += v[0]
                        g += v[1]
                        b += v[2]
                        c += 1
            if c:
                a = c / (ss * ss)
                linear[y * size + x] = (r / c, g / c, b / c, a)
                if a >= 0.5:
                    acc_r, acc_g, acc_b = acc_r + r / c, acc_g + g / c, acc_b + b / c
                    covered_px += 1
    mean = (acc_r / covered_px, acc_g / covered_px, acc_b / covered_px) if covered_px else LEAF_MID
    for i, v in enumerate(linear):
        o = i * 4
        if v is None:
            rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3] = _srgb8(mean[0]), _srgb8(mean[1]), _srgb8(mean[2]), 0
        else:
            # bord : mélange avec la moyenne, pour un filtrage sans liseré
            t = v[3]
            rgb = _mix(mean, (v[0], v[1], v[2]), t)
            rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3] = _srgb8(rgb[0]), _srgb8(rgb[1]), _srgb8(rgb[2]), int(t * 255.0 + 0.5)
    return Image(size, size, 4, bytes(rgba))


def _stroke(col: List[Optional[Color3]], n: int, ss: int, x0: float, y0: float, x1: float, y1: float, width: float, color: Color3) -> None:
    """Segment épais (capsule) en px de l'image finale."""
    r = max(width * 0.5, 0.5) * ss
    ax, ay, bx, by = x0 * ss, y0 * ss, x1 * ss, y1 * ss
    lo_x, hi_x = int(max(0, math.floor(min(ax, bx) - r))), int(min(n - 1, math.ceil(max(ax, bx) + r)))
    lo_y, hi_y = int(max(0, math.floor(min(ay, by) - r))), int(min(n - 1, math.ceil(max(ay, by) + r)))
    vx, vy = bx - ax, by - ay
    vv = vx * vx + vy * vy or 1.0
    r2 = r * r
    for j in range(lo_y, hi_y + 1):
        yc = j + 0.5
        for i in range(lo_x, hi_x + 1):
            xc = i + 0.5
            t = min(1.0, max(0.0, ((xc - ax) * vx + (yc - ay) * vy) / vv))
            ex, ey = xc - (ax + vx * t), yc - (ay + vy * t)
            if ex * ex + ey * ey <= r2:
                col[j * n + i] = color


def _fill_leaf(col: List[Optional[Color3]], n: int, ss: int, leaf: _Leaf, px: float, py: float) -> None:
    """Limbe de la feuille, depuis le bout du pétiole (px, py) ; nervures plus claires."""
    length = leaf.length * 0.9
    dx, dy = leaf.dx, leaf.dy
    nx, ny = -dy, dx
    half = 0.5 * leaf.width
    corners = [(px + dx * a + nx * b, py + dy * a + ny * b) for a in (0.0, length) for b in (-half, half)]
    lo_x = int(max(0, math.floor(min(c[0] for c in corners) * ss)))
    hi_x = int(min(n - 1, math.ceil(max(c[0] for c in corners) * ss)))
    lo_y = int(max(0, math.floor(min(c[1] for c in corners) * ss)))
    hi_y = int(min(n - 1, math.ceil(max(c[1] for c in corners) * ss)))
    for j in range(lo_y, hi_y + 1):
        yc = (j + 0.5) / ss - py
        for i in range(lo_x, hi_x + 1):
            xc = (i + 0.5) / ss - px
            along = xc * dx + yc * dy
            across = xc * nx + yc * ny
            s = along / length
            hw = _leaf_halfwidth(s, leaf)
            if hw <= 0.0 or abs(across) > hw:
                continue
            q = abs(across) / max(hw, 1e-6)  # 0 sur la nervure, 1 au bord
            c = _mix(leaf.color, leaf.tip, s ** 1.5)
            # nervure centrale et secondaires, un peu plus claires ; bord légèrement plus sombre
            midrib = 1.0 - _smoothstep(0.0, 0.06, q)
            vein_phase = (s * 7.0 - q * 1.6) % 1.0
            vein = (1.0 - _smoothstep(0.0, 0.08, min(vein_phase, 1.0 - vein_phase))) * (1.0 - q) * 0.6
            light = 1.0 + 0.55 * midrib + 0.25 * vein - 0.25 * _smoothstep(0.75, 1.0, q)
            col[j * n + i] = (c[0] * light, c[1] * light, c[2] * light)


# =====================================================================================
# écorce
# =====================================================================================

BARK_PLATE: Color3 = (0.125, 0.090, 0.058)
BARK_CRACK: Color3 = (0.022, 0.016, 0.012)
BARK_LICHEN: Color3 = (0.120, 0.125, 0.085)
#: Bandes de plaques sur une répétition de texture (``tilingM`` de l'écorce).
BARK_BANDS = 7


def bark_height(size: int, seed: int) -> List[float]:
    """Relief de l'écorce dans [0, 1] (0 = fond des fissures), raccordable, lignes de haut en bas.

    Fissures surtout verticales : ``BARK_BANDS`` bandes dont l'axe ondule lentement le long de V
    (bruit périodique 1D par bande) ; la hauteur est la distance à la fissure la plus proche
    (plaques bombées), coupée de loin en loin par des fissures transversales, puis grainée."""
    rng_seed = derive_seed(seed, "texture:bark")
    bands = BARK_BANDS
    wobble = [PeriodicNoise(derive_seed(rng_seed, f"band:{k}"), 1, 5) for k in range(bands)]
    width = [PeriodicNoise(derive_seed(rng_seed, f"width:{k}"), 1, 7) for k in range(bands)]
    bridges = [PeriodicNoise(derive_seed(rng_seed, f"bridge:{k}"), 1, 11) for k in range(bands)]
    streak = PeriodicNoise(derive_seed(rng_seed, "streak"), 96, 6)
    fine = PeriodicNoise(derive_seed(rng_seed, "fine"), 64, 64)
    centers = [[(k + 0.5 + 0.38 * wobble[k].at(0.0, (y / size) * 5.0)) / bands for k in range(bands)] for y in range(size)]
    widths = [[0.50 + 0.18 * width[k].at(0.0, (y / size) * 7.0) for k in range(bands)] for y in range(size)]
    # profondeur de chaque fissure : elle se referme par endroits (plaques reliées, motif entrelacé)
    depths = [[_smoothstep(-0.55, -0.05, bridges[k].at(0.0, (y / size) * 11.0)) for k in range(bands)] for y in range(size)]
    h: List[float] = [0.0] * (size * size)
    for y in range(size):
        v = y / size
        row_c, row_w, row_d = centers[y], widths[y], depths[y]
        for x in range(size):
            u = x / size
            best, wk, kk = 1.0, 0.1, 0
            for k in range(bands):
                d = abs(u - row_c[k])
                d = min(d, 1.0 - d) * bands  # en largeurs de bande, raccordable
                if d < best:
                    best, wk, kk = d, row_w[k], k
            ridge = 1.0 - row_d[kk] * (1.0 - _smoothstep(0.0, wk, best))
            plate = math.sqrt(min(1.0, best / 0.5))
            grain = 0.5 + 0.5 * (0.65 * streak.at(u * 96.0, v * 6.0) + 0.35 * fine.at(u * 64.0, v * 64.0))
            h[y * size + x] = min(1.0, max(0.0, ridge * (0.40 + 0.40 * plate + 0.20 * grain)))
    return h


def bark(size: int = 512, seed: int = 1) -> Tuple[Image, Image]:
    """(baseColor RGB sRGB, normale RGB OpenGL) d'une écorce fissurée raccordable."""
    if not (64 <= size <= MAX_TEXTURE_PX):
        raise ValueError(f"taille {size} hors de [64, {MAX_TEXTURE_PX}]")
    h = bark_height(size, seed)
    tint = PeriodicNoise(derive_seed(seed, "texture:bark:tint"), 6, 6)
    color = bytearray(size * size * 3)
    normal = bytearray(size * size * 3)
    strength = 6.0
    for y in range(size):
        for x in range(size):
            i = y * size + x
            c = _mix(BARK_CRACK, BARK_PLATE, h[i])
            c = _mix(c, BARK_LICHEN, 0.25 * h[i] * (0.5 + 0.5 * tint.at(x / size * 6.0, y / size * 6.0)))
            o = i * 3
            color[o], color[o + 1], color[o + 2] = _srgb8(c[0]), _srgb8(c[1]), _srgb8(c[2])
            # gradient raccordable ; V monte quand y descend (OpenGL : vert = haut de la texture)
            dhdu = (h[y * size + (x + 1) % size] - h[y * size + (x - 1) % size]) * 0.5 * size / 64.0
            dhdv = -(h[((y + 1) % size) * size + x] - h[((y - 1) % size) * size + x]) * 0.5 * size / 64.0
            nx, ny, nz = -strength * dhdu, -strength * dhdv, 1.0
            ln = math.sqrt(nx * nx + ny * ny + nz * nz)
            normal[o] = int((nx / ln * 0.5 + 0.5) * 255.0 + 0.5)
            normal[o + 1] = int((ny / ln * 0.5 + 0.5) * 255.0 + 0.5)
            normal[o + 2] = int((nz / ln * 0.5 + 0.5) * 255.0 + 0.5)
    return Image(size, size, 3, bytes(color)), Image(size, size, 3, bytes(normal))


def encode_image(img: Image) -> bytes:
    if img.channels == 4:
        return encode_png_rgba(img.width, img.height, img.data)
    if img.channels == 3:
        return encode_png(img.width, img.height, img.data)
    raise ValueError("seules les images RGB et RGBA s'écrivent")


# =====================================================================================
# échantillonnage pour l'imposteur
# =====================================================================================


def mean_linear(img: Image, alpha_weighted: bool = True) -> Color3:
    r = g = b = w = 0.0
    step = max(1, (img.width * img.height) // 65536)
    for i in range(0, img.width * img.height, step):
        x, y = i % img.width, i // img.width
        cr, cg, cb, ca = img.rgba(x, y)
        a = ca / 255.0 if alpha_weighted else 1.0
        r, g, b, w = r + _LINEAR[cr] * a, g + _LINEAR[cg] * a, b + _LINEAR[cb] * a, w + a
    return (r / w, g / w, b / w) if w > 0.0 else (0.5, 0.5, 0.5)


def _bilinear(img: Image, u: float, v: float) -> Tuple[float, float, float, float]:
    """u, v ∈ [0, 1], v vers le haut ; bords serrés ; couleur linéaire, alpha 0..1."""
    x = min(max(u, 0.0), 1.0) * img.width - 0.5
    y = (1.0 - min(max(v, 0.0), 1.0)) * img.height - 0.5
    x0, y0 = int(math.floor(x)), int(math.floor(y))
    fx, fy = x - x0, y - y0
    w, h = img.width, img.height
    xa, xb = min(max(x0, 0), w - 1), min(max(x0 + 1, 0), w - 1)
    ya, yb = min(max(y0, 0), h - 1), min(max(y0 + 1, 0), h - 1)
    out = [0.0, 0.0, 0.0, 0.0]
    for (px, py, wt) in ((xa, ya, (1 - fx) * (1 - fy)), (xb, ya, fx * (1 - fy)), (xa, yb, (1 - fx) * fy), (xb, yb, fx * fy)):
        r, g, b, a = img.rgba(px, py)
        out[0] += _LINEAR[r] * wt
        out[1] += _LINEAR[g] * wt
        out[2] += _LINEAR[b] * wt
        out[3] += a / 255.0 * wt
    return out[0], out[1], out[2], out[3]


def material_sampler(materials: Sequence[str], textures: Dict[str, Image]) -> Sampler:
    """``Sampler`` de l'imposteur pour les emplacements ``materials`` (classes PBR) et leurs textures."""
    atlas: Dict[int, Image] = {}
    flat: Dict[int, Tuple[float, float, float, float]] = {}
    for slot, pbr in enumerate(materials):
        img = textures.get(pbr)
        if img is not None and uv_mode(pbr) == "atlas":
            atlas[slot] = img
        elif img is not None:
            m = mean_linear(img, alpha_weighted=False)
            flat[slot] = (m[0], m[1], m[2], 1.0)
        else:
            c = family_color(pbr)
            flat[slot] = (c[0], c[1], c[2], 1.0)

    def sample(slot: int, u: float, v: float) -> Tuple[float, float, float, float]:
        img = atlas.get(slot)
        if img is not None:
            return _bilinear(img, u, v)
        return flat.get(slot, (0.5, 0.5, 0.5, 1.0))

    return sample


def load_textures(directory: Path, materials: Sequence[str]) -> Tuple[Dict[str, Image], List[str]]:
    """Textures ``<dossier>/<classe PBR>.png`` des emplacements présents ; (textures, erreurs lisibles)."""
    out: Dict[str, Image] = {}
    errors: List[str] = []
    for pbr in sorted(set(materials)):
        path = directory / f"{pbr}.png"
        if not path.is_file():
            continue
        try:
            data = path.read_bytes()
            out[pbr] = decode_png(data)
        except (OSError, PngError) as e:
            errors.append(f"texture {pbr}.png illisible : {e}")
    return out, errors


# =====================================================================================
# ligne de commande
# =====================================================================================


def _main(argv: Sequence[str]) -> int:
    args = list(argv)
    size, seed = 512, 1
    pos: List[str] = []
    i = 0
    while i < len(args):
        if args[i] in ("--size", "--seed") and i + 1 < len(args) and args[i + 1].isdigit():
            if args[i] == "--size":
                size = int(args[i + 1])
            else:
                seed = int(args[i + 1])
            i += 2
            continue
        pos.append(args[i])
        i += 1
    if len(pos) == 2 and pos[0] == "leaf-atlas":
        Path(pos[1]).write_bytes(encode_image(leaf_atlas(size, seed)))
        return 0
    if len(pos) == 3 and pos[0] == "bark":
        color, normal = bark(size, seed)
        Path(pos[1]).write_bytes(encode_image(color))
        Path(pos[2]).write_bytes(encode_image(normal))
        return 0
    sys.stderr.write(__doc__.split("Ligne de commande :", 1)[1] if __doc__ else "usage\n")
    return 2


if __name__ == "__main__":
    sys.exit(_main(sys.argv[1:]))


__all__ = [
    "Image",
    "PeriodicNoise",
    "PngError",
    "bark",
    "bark_height",
    "decode_png",
    "encode_image",
    "leaf_atlas",
    "load_textures",
    "material_sampler",
    "mean_linear",
    "srgb_to_linear",
]
