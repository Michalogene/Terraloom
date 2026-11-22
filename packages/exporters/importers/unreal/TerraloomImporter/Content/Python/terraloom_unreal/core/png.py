"""Décodeur et encodeur PNG (ISO/IEC 15948) en Python pur.

Pourquoi un décodeur à soi : les poids des cartes de mélange doivent arriver À L'OCTET (aucune
correction gamma, aucune prémultiplication) pour le contrôle de la somme des poids et l'écriture
des poids du Landscape, et le cœur se teste sans Unreal. Pris en charge : profondeurs 1, 2, 4, 8
et 16 bits, gris, gris + alpha, RVB, RVBA, palette (+ tRNS), entrelacement Adam7, CRC-32 de chaque
bloc et Adler-32 du flux zlib contrôlés. Sortie : RVBA 8 bits, lignes de HAUT en BAS ; 16 bits ->
octet de poids fort (mêmes règles que l'importeur Unity). Blocs auxiliaires ignorés.

L'encodeur (filtre 0, zlib) écrit les petites textures par défaut et les poids du Landscape.
"""

from __future__ import annotations

import struct
import zlib

from .context import TerraloomImportError

SIGNATURE = b"\x89PNG\r\n\x1a\n"
# Côté maximal accepté (le format permet 2^31 − 1 : on refuse les bombes mémoire).
MAX_SIDE = 32768
MAX_PIXELS = 1 << 28

_ADAM7 = ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2))
_CHANNELS = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}


def _bad(message: str) -> TerraloomImportError:
    return TerraloomImportError("png.invalid", "PNG invalide : " + message)


class PngImage:
    __slots__ = ("width", "height", "rgba", "source_channels")

    def __init__(self, width: int, height: int, rgba: bytearray, source_channels: int):
        self.width = width
        self.height = height
        # RVBA 8 bits, ligne 0 = haut de l'image.
        self.rgba = rgba
        # Canaux d'origine (1 gris, 2 gris + alpha, 3 RVB, 4 RVBA ; palette : 3, ou 4 avec tRNS).
        self.source_channels = source_channels


def looks_like_png(data) -> bool:
    return data is not None and len(data) >= 8 and bytes(data[:8]) == SIGNATURE


def _inflate(z: bytes) -> bytes:
    if len(z) < 6:
        raise _bad("flux zlib vide")
    if (z[0] & 0x0F) != 8 or ((z[0] << 8) | z[1]) % 31 != 0:
        raise _bad("en-tête zlib invalide")
    if z[1] & 0x20:
        raise _bad("dictionnaire zlib prédéfini non pris en charge")
    d = zlib.decompressobj(-15)
    try:
        out = d.decompress(z[2:-4]) + d.flush()
    except zlib.error as e:
        raise TerraloomImportError("png.invalid", "PNG invalide : flux deflate corrompu (" + str(e) + ")") from None
    if (zlib.adler32(out) & 0xFFFFFFFF) != struct.unpack(">I", z[-4:])[0]:
        raise _bad("Adler-32 incorrect")
    return out


def _unfilter(kind: int, cur: bytearray, prev: bytearray, bpp: int) -> None:
    n = len(cur)
    if kind == 0:
        return
    if kind == 1:
        for i in range(bpp, n):
            cur[i] = (cur[i] + cur[i - bpp]) & 255
    elif kind == 2:
        cur[:] = bytes([(a + b) & 255 for a, b in zip(cur, prev)])
    elif kind == 3:
        for i in range(n):
            left = cur[i - bpp] if i >= bpp else 0
            cur[i] = (cur[i] + ((left + prev[i]) >> 1)) & 255
    elif kind == 4:
        for i in range(n):
            if i >= bpp:
                a = cur[i - bpp]
                c = prev[i - bpp]
            else:
                a = c = 0
            b = prev[i]
            p = a + b - c
            pa = p - a if p >= a else a - p
            pb = p - b if p >= b else b - p
            pc = p - c if p >= c else c - p
            cur[i] = (cur[i] + (a if (pa <= pb and pa <= pc) else (b if pb <= pc else c))) & 255
    else:
        raise _bad("filtre de ligne " + str(kind) + " inconnu")


def _samples(line: bytearray, count: int, depth: int):
    """(valeurs 8 bits, valeurs brutes) des ``count`` premiers échantillons d'une ligne."""
    if depth == 8:
        vals = list(line[:count])
        return vals, vals
    if depth == 16:
        raw = [(line[2 * i] << 8) | line[2 * i + 1] for i in range(count)]
        return [v >> 8 for v in raw], raw
    per = 8 // depth
    mask = (1 << depth) - 1
    raw = []
    for i in range(count):
        shift = 8 - depth * (i % per + 1)
        raw.append((line[i // per] >> shift) & mask)
    return [v * 255 // mask for v in raw], raw


def _write_row(line, w, channels, depth, color_type, palette, trns, out, ox, oy, sx, width):
    if depth == 8 and sx == 1 and ox == 0 and trns is None and color_type in (0, 2, 4, 6):
        # Cas courants, par tranches (rapide).
        base = oy * width * 4
        row = out[base:base + w * 4]
        if color_type == 6:
            row[:] = line[:w * 4]
        elif color_type == 2:
            row[0::4] = line[0:w * 3:3]
            row[1::4] = line[1:w * 3:3]
            row[2::4] = line[2:w * 3:3]
            row[3::4] = b"\xff" * w
        elif color_type == 0:
            g = line[:w]
            row[0::4] = g
            row[1::4] = g
            row[2::4] = g
            row[3::4] = b"\xff" * w
        else:
            g = line[0:w * 2:2]
            row[0::4] = g
            row[1::4] = g
            row[2::4] = g
            row[3::4] = line[1:w * 2:2]
        out[base:base + w * 4] = row
        return
    vals, raw = _samples(line, w * channels, depth)
    for x in range(w):
        d = ((oy * width) + ox + x * sx) * 4
        if color_type == 0:
            g = vals[x]
            out[d] = out[d + 1] = out[d + 2] = g
            out[d + 3] = 0 if (trns is not None and len(trns) >= 2 and raw[x] == ((trns[0] << 8) | trns[1])) else 255
        elif color_type == 2:
            r, g, b = vals[3 * x], vals[3 * x + 1], vals[3 * x + 2]
            out[d], out[d + 1], out[d + 2] = r, g, b
            transparent = (
                trns is not None and len(trns) >= 6
                and raw[3 * x] == ((trns[0] << 8) | trns[1])
                and raw[3 * x + 1] == ((trns[2] << 8) | trns[3])
                and raw[3 * x + 2] == ((trns[4] << 8) | trns[5])
            )
            out[d + 3] = 0 if transparent else 255
        elif color_type == 3:
            k = raw[x]
            if k * 3 + 2 >= len(palette):
                raise _bad("indice de palette " + str(k) + " hors de la palette")
            out[d], out[d + 1], out[d + 2] = palette[3 * k], palette[3 * k + 1], palette[3 * k + 2]
            out[d + 3] = trns[k] if (trns is not None and k < len(trns)) else 255
        elif color_type == 4:
            g = vals[2 * x]
            out[d] = out[d + 1] = out[d + 2] = g
            out[d + 3] = vals[2 * x + 1]
        else:
            out[d], out[d + 1], out[d + 2], out[d + 3] = vals[4 * x], vals[4 * x + 1], vals[4 * x + 2], vals[4 * x + 3]


def decode(data, pixels: bool = True) -> PngImage:
    """Image décodée ; ``pixels=False`` contrôle toute la structure (blocs, CRC-32, flux zlib,
    Adler-32, longueur des données, filtres de ligne) sans reconstruire les pixels (``rgba`` vaut
    alors ``None``) : c'est le contrôle des textures, qu'Unreal décode lui-même."""
    data = bytes(data)
    if not looks_like_png(data):
        raise _bad("signature absente")
    o = 8
    width = height = depth = 0
    color_type = -1
    interlace = 0
    palette = None
    trns = None
    idat = []
    seen_header = seen_end = False
    n_total = len(data)
    while o + 12 <= n_total:
        n = struct.unpack_from(">I", data, o)[0]
        if n > 0x7FFFFFFF or o + 12 + n > n_total:
            raise _bad("bloc tronqué")
        kind = data[o + 4:o + 8]
        crc = struct.unpack_from(">I", data, o + 8 + n)[0]
        if (zlib.crc32(data[o + 4:o + 8 + n]) & 0xFFFFFFFF) != crc:
            raise _bad("CRC-32 incorrect (bloc " + kind.decode("latin-1") + ")")
        body = data[o + 8:o + 8 + n]
        if not seen_header and kind != b"IHDR":
            raise _bad("IHDR attendu en premier")
        if kind == b"IHDR":
            if seen_header or n != 13:
                raise _bad("IHDR invalide")
            seen_header = True
            width, height = struct.unpack_from(">II", body, 0)
            depth, color_type, compression, filtering, interlace = body[8], body[9], body[10], body[11], body[12]
            if compression != 0 or filtering != 0:
                raise _bad("méthode de compression ou de filtrage inconnue")
            if interlace > 1:
                raise _bad("entrelacement inconnu")
        elif kind == b"PLTE":
            if n % 3 != 0 or n == 0 or n > 768:
                raise _bad("palette invalide")
            palette = body
        elif kind == b"tRNS":
            trns = body
        elif kind == b"IDAT":
            idat.append(body)
        elif kind == b"IEND":
            seen_end = True
        elif 65 <= kind[0] <= 90:
            # Bloc critique inconnu (première lettre majuscule) : refusé ; auxiliaire : ignoré.
            raise _bad("bloc critique inconnu « " + kind.decode("latin-1") + " »")
        o += 12 + n
        if seen_end:
            break
    if not seen_header or not seen_end:
        raise _bad("IHDR ou IEND absent")
    if width <= 0 or height <= 0 or width > MAX_SIDE or height > MAX_SIDE or width * height > MAX_PIXELS:
        raise _bad("dimensions " + str(width) + " × " + str(height) + " refusées")
    if color_type not in _CHANNELS:
        raise _bad("type de couleur " + str(color_type) + " inconnu")
    channels = _CHANNELS[color_type]
    allowed = {0: (1, 2, 4, 8, 16), 2: (8, 16), 3: (1, 2, 4, 8), 4: (8, 16), 6: (8, 16)}[color_type]
    if depth not in allowed:
        raise _bad("profondeur " + str(depth) + " invalide pour le type de couleur " + str(color_type))
    if color_type == 3 and palette is None:
        raise _bad("palette absente")
    raw = _inflate(b"".join(idat))
    out = bytearray(width * height * 4) if pixels else None
    bpp = max(1, channels * depth // 8)
    passes = ((0, 0, 1, 1),) if interlace == 0 else _ADAM7
    pos = 0
    for (x0, y0, dx, dy) in passes:
        pw = (width - x0 + dx - 1) // dx
        ph = (height - y0 + dy - 1) // dy
        if pw <= 0 or ph <= 0:
            continue
        stride = (pw * channels * depth + 7) // 8
        need = (stride + 1) * ph
        if pos + need > len(raw):
            raise _bad("données d'image tronquées")
        prev = bytearray(stride)
        if not pixels:
            filters = raw[pos:pos + need:stride + 1]
            if any(f > 4 for f in filters):
                raise _bad("filtre de ligne " + str(max(filters)) + " inconnu")
            pos += need
            continue
        for y in range(ph):
            kind = raw[pos]
            cur = bytearray(raw[pos + 1:pos + 1 + stride])
            pos += stride + 1
            _unfilter(kind, cur, prev, bpp)
            _write_row(cur, pw, channels, depth, color_type, palette, trns, out, x0, y0 + y * dy, dx, width)
            prev = cur
    if pos != len(raw):
        raise _bad("données d'image de " + str(len(raw)) + " octets, " + str(pos) + " attendus")
    source = (4 if trns is not None else 3) if color_type == 3 else channels
    return PngImage(width, height, out, source)


def _chunk(kind: bytes, payload: bytes) -> bytes:
    return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)


def encode(width: int, height: int, channels: int, pixels, level: int = 6) -> bytes:
    """PNG 8 bits (1 gris, 2 gris + alpha, 3 RVB, 4 RVBA), lignes de haut en bas, filtre 0."""
    color_type = {1: 0, 2: 4, 3: 2, 4: 6}[channels]
    stride = width * channels
    pixels = bytes(pixels)
    if len(pixels) != stride * height:
        raise ValueError("PNG : " + str(len(pixels)) + " octets pour " + str(width) + " × " + str(height) + " × " + str(channels))
    raw = bytearray()
    for y in range(height):
        raw.append(0)
        raw += pixels[y * stride:(y + 1) * stride]
    header = struct.pack(">IIBBBBB", width, height, 8, color_type, 0, 0, 0)
    return SIGNATURE + _chunk(b"IHDR", header) + _chunk(b"IDAT", zlib.compress(bytes(raw), level)) + _chunk(b"IEND", b"")
