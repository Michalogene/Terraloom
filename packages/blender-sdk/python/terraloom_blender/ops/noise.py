"""Aléa déterministe : portage EXACT du PRNG des contrats + bruit de gradient 3D.

``Rng`` reproduit bit à bit ``createRng`` (mulberry32) de ``@terraloom/contracts`` et
``derive_seed`` reproduit ``deriveSeed`` (FNV-1a sur les unités de code UTF-16) : une même
graine donne la même suite en TypeScript et en Python (test croisé dans test_ops.py).

Le bruit ne dépend ni de Blender ni de ``random`` : seules des additions, multiplications et
``math.floor`` sur des doubles IEEE 754, donc les mêmes valeurs sur toute machine.
"""

from __future__ import annotations

import math
from typing import List, Sequence

_M32 = 0xFFFFFFFF


def _imul(a: int, b: int) -> int:
    return (a * b) & _M32


class Rng:
    """mulberry32, identique à ``createRng`` des contrats. ``next()`` ∈ [0, 1)."""

    __slots__ = ("_a",)

    def __init__(self, seed: int) -> None:
        self._a = int(seed) & _M32

    def next_u32(self) -> int:
        self._a = (self._a + 0x6D2B79F5) & _M32
        t = self._a
        t = _imul(t ^ (t >> 15), t | 1)
        t ^= (t + _imul(t ^ (t >> 7), t | 61)) & _M32
        return (t ^ (t >> 14)) & _M32

    def next(self) -> float:
        return self.next_u32() / 4294967296.0

    def below(self, n: int) -> int:
        """Entier uniforme dans [0, n) (même définition que ``Math.floor(rng() * n)``)."""
        return int(math.floor(self.next() * n))


def derive_seed(seed: int, label: str) -> int:
    """Sous-graine stable (FNV-1a), identique à ``deriveSeed`` des contrats."""
    h = (0x811C9DC5 ^ (int(seed) & _M32)) & _M32
    data = label.encode("utf-16-le")
    for i in range(0, len(data), 2):
        h ^= data[i] | (data[i + 1] << 8)
        h = (h * 0x01000193) & _M32
    return h


# ---------------------------------------------------------------------------------------
# bruit de gradient (Perlin amélioré, 2002) à table de permutation tirée de la graine
# ---------------------------------------------------------------------------------------

_GRADIENTS = (
    (1.0, 1.0, 0.0), (-1.0, 1.0, 0.0), (1.0, -1.0, 0.0), (-1.0, -1.0, 0.0),
    (1.0, 0.0, 1.0), (-1.0, 0.0, 1.0), (1.0, 0.0, -1.0), (-1.0, 0.0, -1.0),
    (0.0, 1.0, 1.0), (0.0, -1.0, 1.0), (0.0, 1.0, -1.0), (0.0, -1.0, -1.0),
    (1.0, 1.0, 0.0), (0.0, -1.0, 1.0), (-1.0, 1.0, 0.0), (0.0, -1.0, -1.0),
)


def _fade(t: float) -> float:
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0)


class GradientNoise3:
    """Bruit de gradient 3D continu (C²), valeurs dans [-1, 1] environ, période 256."""

    __slots__ = ("_perm", "_offset")

    def __init__(self, seed: int) -> None:
        rng = Rng(seed)
        perm: List[int] = list(range(256))
        for i in range(255, 0, -1):  # Fisher–Yates
            j = rng.below(i + 1)
            perm[i], perm[j] = perm[j], perm[i]
        self._perm = perm + perm
        # décalage du réseau : évite que l'origine (souvent le pivot) soit toujours un zéro
        self._offset = (rng.next() * 256.0, rng.next() * 256.0, rng.next() * 256.0)

    def _grad(self, h: int, x: float, y: float, z: float) -> float:
        g = _GRADIENTS[h & 15]
        return g[0] * x + g[1] * y + g[2] * z

    def sample(self, x: float, y: float, z: float) -> float:
        x += self._offset[0]
        y += self._offset[1]
        z += self._offset[2]
        fx, fy, fz = math.floor(x), math.floor(y), math.floor(z)
        xi, yi, zi = int(fx) & 255, int(fy) & 255, int(fz) & 255
        x -= fx
        y -= fy
        z -= fz
        u, v, w = _fade(x), _fade(y), _fade(z)
        p = self._perm
        a = p[xi] + yi
        aa = p[a] + zi
        ab = p[a + 1] + zi
        b = p[xi + 1] + yi
        ba = p[b] + zi
        bb = p[b + 1] + zi
        g = self._grad
        x1, y1, z1 = x - 1.0, y - 1.0, z - 1.0
        l000 = g(p[aa], x, y, z)
        l100 = g(p[ba], x1, y, z)
        l010 = g(p[ab], x, y1, z)
        l110 = g(p[bb], x1, y1, z)
        l001 = g(p[aa + 1], x, y, z1)
        l101 = g(p[ba + 1], x1, y, z1)
        l011 = g(p[ab + 1], x, y1, z1)
        l111 = g(p[bb + 1], x1, y1, z1)
        x00 = l000 + u * (l100 - l000)
        x10 = l010 + u * (l110 - l010)
        x01 = l001 + u * (l101 - l001)
        x11 = l011 + u * (l111 - l011)
        y0 = x00 + v * (x10 - x00)
        y1_ = x01 + v * (x11 - x01)
        return y0 + w * (y1_ - y0)


class Fbm3:
    """Somme fractale normalisée par la somme des amplitudes, écrêtée à [-1, 1].

    Le bruit de base dépasse à peine 1 en valeur absolue (extrema rarissimes, ≈ 1,04) :
    l'écrêtage ne touche pratiquement jamais la forme mais GARANTIT |valeur| ≤ 1, donc un
    déplacement jamais supérieur à l'amplitude demandée.
    """

    __slots__ = ("_layers", "_norm", "_frequency")

    def __init__(self, seed: int, frequency: float, octaves: int, gain: float, lacunarity: float = 2.0) -> None:
        self._frequency = float(frequency)
        layers = []
        amp, freq, total = 1.0, 1.0, 0.0
        for o in range(octaves):
            layers.append((GradientNoise3(derive_seed(seed, f"octave:{o}")), freq, amp))
            total += amp
            amp *= gain
            freq *= lacunarity
        self._layers = tuple(layers)
        self._norm = 1.0 / total

    def sample(self, p: Sequence[float]) -> float:
        f0 = self._frequency
        acc = 0.0
        for noise, freq, amp in self._layers:
            k = f0 * freq
            acc += amp * noise.sample(p[0] * k, p[1] * k, p[2] * k)
        v = acc * self._norm
        return 1.0 if v > 1.0 else (-1.0 if v < -1.0 else v)
