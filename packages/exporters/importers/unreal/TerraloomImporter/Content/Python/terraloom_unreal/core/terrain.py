"""Terrain du paquet -> maillages de terrain et fichiers d'import d'un Landscape.

HAUTEURS. R16 little-endian, ligne 0 = bord NORD, colonne 0 = bord OUEST, valeur normalisée
q / 65535 sur [minHeightM, maxHeightM] (même calcul que ``decodeR16``). Dans Unreal (space.py),
la colonne avance vers +X (Est) et la ligne vers +Y (Sud) : l'image du R16 se lit telle quelle,
sans retournement.

MÉLANGE. Le texel (col, ligne) du paquet couvre la cellule [col/N, (col+1)/N] (convention de C3,
centre en (col + ½)/N). Le matériau de terrain échantillonne les cartes de mélange avec les UV
(x + S/2)/S, (z + S/2)/S : le centre du texel tombe exactement au centre de sa cellule, sans
rééchantillonnage.

LANDSCAPE. Unreal ne sait pas créer de Landscape depuis Python ; le cœur prépare les fichiers de
« Landscape > Import from File » : côté N = composants × sections × quads + 1 (le plus petit côté
valide au moins égal à celui du paquet, à défaut de l'égalité), hauteurs rééchantillonnées
(bilinéaire, sommets alignés), une image de poids 8 bits par couche (somme exactement 255), et
les réglages d'échelle et de position qui rendent les mêmes altitudes :
    h_cm = Z_landscape + (v − 32768) × échelleZ / 128
    échelleZ = 12800 × (max − min) / 65535,  Z_landscape = 100 · min + 32768 × échelleZ / 128
de sorte que v = q donne h = min + q × (max − min) / 65535, comme le R16 du paquet.
"""

from __future__ import annotations

import sys
from array import array

from . import png
from .constants import (
    LANDSCAPE_HEIGHT_ZERO,
    LANDSCAPE_MAX_COMPONENTS,
    LANDSCAPE_MAX_SIDE,
    LANDSCAPE_QUADS_PER_SECTION,
    LANDSCAPE_SECTIONS_PER_COMPONENT,
    R16_MAX,
)
from .context import TerraloomImportError

_BIG_ENDIAN = sys.byteorder == "big"


def decode_r16(data, resolution: int) -> array:
    """Valeurs R16 du paquet (q[ligne · res + col], ligne 0 = Nord)."""
    count = resolution * resolution
    if len(data) != count * 2:
        raise TerraloomImportError(
            "package.bad_buffer",
            "carte de hauteur de " + str(len(data)) + " octets, " + str(count * 2) + " attendus (" + str(resolution) + "² × 2)",
            "terrain.heightmap",
        )
    q = array("H")
    q.frombytes(bytes(data))
    if _BIG_ENDIAN:
        q.byteswap()
    return q


def encode_r16(q) -> bytes:
    a = array("H", q)
    if _BIG_ENDIAN:
        a.byteswap()
    return a.tobytes()


def meters(q, min_m: float, max_m: float) -> list:
    """Hauteurs en mètres, comme ``decodeR16`` : min + q × (max − min) / 65535."""
    span = (max_m - min_m) / R16_MAX
    return [min_m + v * span for v in q]


def combine_splat(images, layer_indices, splat_resolution: int, layer_count: int) -> bytearray:
    """Poids du paquet ``splat[(ligne · N + col) · L + k]`` (0..255, ligne 0 = Nord), depuis les
    images RVBA des cartes de mélange (canal c de l'image i = couche layer_indices[i][c])."""
    n = splat_resolution
    splat = bytearray(n * n * layer_count)
    for i, img in enumerate(images):
        if img.width != n or img.height != n:
            raise TerraloomImportError(
                "package.bad_buffer",
                "carte de mélange " + str(i) + " de " + str(img.width) + " × " + str(img.height) + " px, " + str(n) + " × " + str(n) + " attendus",
                "terrain.splatmaps[" + str(i) + "]",
            )
        for c, k in enumerate(layer_indices[i]):
            splat[k::layer_count] = img.rgba[c::4]
    return splat


def count_off_sum(splat, n: int, layer_count: int) -> int:
    """Texels dont la somme des poids s'écarte de 255 de plus de 1 (tolérance d'arrondi de C3)."""
    bad = 0
    for p in range(n * n):
        s = sum(splat[p * layer_count:(p + 1) * layer_count])
        if s < 254 or s > 256:
            bad += 1
    return bad


# ---------------------------------------------------------------------------------------------
# Landscape


def landscape_layout(n: int):
    """(côté, composants par côté, sections par composant, quads par section) du plus petit
    Landscape valide d'au moins ``n`` sommets par côté (égalité si possible ; à côté égal, le
    moins de composants). ``None`` si aucun ne convient (plus de 8161 sommets)."""
    best = None
    for q in LANDSCAPE_QUADS_PER_SECTION:
        for s in LANDSCAPE_SECTIONS_PER_COMPONENT:
            per = q * s
            comps = max(1, -(-(n - 1) // per))
            if comps > LANDSCAPE_MAX_COMPONENTS:
                continue
            side = comps * per + 1
            if side > LANDSCAPE_MAX_SIDE:
                continue
            key = (side, comps)
            if best is None or key < best[0]:
                best = (key, (side, comps, s, q))
    return None if best is None else best[1]


def resample_grid(q, n: int, m: int) -> list:
    """Grille n² -> m², bilinéaire, sommets d'angle alignés (valeurs arrondies à l'entier)."""
    if m == n:
        return list(q)
    out = [0] * (m * m)
    scale = (n - 1) / (m - 1)
    for y in range(m):
        fy = min(n - 1.0, y * scale)
        r0 = min(int(fy), n - 2)
        ty = fy - r0
        for x in range(m):
            fx = min(n - 1.0, x * scale)
            c0 = min(int(fx), n - 2)
            tx = fx - c0
            i = r0 * n + c0
            v = (q[i] * (1 - tx) + q[i + 1] * tx) * (1 - ty) + (q[i + n] * (1 - tx) + q[i + n + 1] * tx) * ty
            out[y * m + x] = min(R16_MAX, max(0, int(round(v))))
    return out


def _quantize_255(weights) -> list:
    """Poids réels positifs -> entiers 0..255 de somme exactement 255 (plus grands restes,
    égalités départagées par l'indice de couche)."""
    total = sum(weights)
    if total <= 0:
        return [255] + [0] * (len(weights) - 1)
    scaled = [w * 255.0 / total for w in weights]
    base = [int(s) for s in scaled]
    rest = 255 - sum(base)
    order = sorted(range(len(weights)), key=lambda k: (-(scaled[k] - base[k]), k))
    for k in order[:rest]:
        base[k] += 1
    return base


def landscape_weights(splat, n: int, layer_count: int, m: int) -> list:
    """Une image de poids m × m par couche (bytearray, ligne 0 = Nord) : valeur au sommet (i, j)
    du Landscape = poids du paquet interpolé en (i/(m−1)) · n − ½ (centres des texels du paquet au
    centre de leurs cellules), renormalisé puis quantifié à une somme de 255."""
    images = [bytearray(m * m) for _ in range(layer_count)]
    empty = [1.0] + [0.0] * (layer_count - 1)
    normalized = []
    for p in range(n * n):
        w = splat[p * layer_count:(p + 1) * layer_count]
        s = sum(w)
        normalized.append(empty if s == 0 else [v / s for v in w])

    def texel(c, r):
        return normalized[r * n + c]

    for y in range(m):
        v = 0.5 if m == 1 else y / (m - 1)
        fr = min(n - 1.0, max(0.0, v * n - 0.5))
        r0 = min(int(fr), max(0, n - 2))
        r1 = min(r0 + 1, n - 1)
        ty = fr - r0
        for x in range(m):
            u = 0.5 if m == 1 else x / (m - 1)
            fc = min(n - 1.0, max(0.0, u * n - 0.5))
            c0 = min(int(fc), max(0, n - 2))
            c1 = min(c0 + 1, n - 1)
            tx = fc - c0
            a, b, c, d = texel(c0, r0), texel(c1, r0), texel(c0, r1), texel(c1, r1)
            w = [(a[k] * (1 - tx) + b[k] * tx) * (1 - ty) + (c[k] * (1 - tx) + d[k] * tx) * ty for k in range(layer_count)]
            qw = _quantize_255(w)
            for k in range(layer_count):
                images[k][y * m + x] = qw[k]
    return images


def landscape_settings(min_m: float, max_m: float, size_m: float, side: int) -> dict:
    """Échelle (cm) et position du Landscape qui reproduisent les altitudes du R16."""
    z_scale = 12800.0 * (max_m - min_m) / R16_MAX
    return {
        "scale": [size_m * 100.0 / (side - 1), size_m * 100.0 / (side - 1), z_scale],
        "location": [-size_m * 50.0, -size_m * 50.0, 100.0 * min_m + LANDSCAPE_HEIGHT_ZERO * z_scale / 128.0],
    }


def landscape_height_cm(v: int, settings: dict) -> float:
    """Altitude Unreal (cm) de la valeur 16 bits ``v`` d'un Landscape réglé par ``settings``."""
    return settings["location"][2] + (v - LANDSCAPE_HEIGHT_ZERO) * settings["scale"][2] / 128.0


def landscape_kit(q, resolution: int, splat, splat_resolution: int, layers, min_m: float, max_m: float, size_m: float,
                  layer_names) -> dict:
    """Fichiers et réglages de « Landscape > Import from File » (chemins relatifs -> octets), plus
    ``landscape.json`` ; ``kit["info"]`` résume le tout."""
    layout = landscape_layout(resolution)
    if layout is None:
        return {"files": {}, "info": None}
    side, comps, sections, quads = layout
    grid = resample_grid(q, resolution, side)
    weights = landscape_weights(splat, splat_resolution, len(layers), side)
    settings = landscape_settings(min_m, max_m, size_m, side)
    files = {"height.r16": encode_r16(grid)}
    layer_info = []
    for k, layer in enumerate(layers):
        fname = "weight_" + str(k) + "_" + layer_names[k] + ".png"
        files[fname] = png.encode(side, side, 1, weights[k])
        layer_info.append({"index": k, "layerName": layer_names[k], "materialId": layer["materialId"], "tilingM": layer["tilingM"], "file": fname})
    info = {
        "resolution": side,
        "packageResolution": resolution,
        "resampled": side != resolution,
        "componentsPerSide": comps,
        "sectionsPerComponent": sections,
        "quadsPerSection": quads,
        "scale": settings["scale"],
        "location": settings["location"],
        "heightmap": "height.r16",
        "layers": layer_info,
    }
    return {"files": files, "info": info}
