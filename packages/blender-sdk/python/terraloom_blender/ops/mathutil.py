"""Algèbre 3D pure et déterministe (aucune dépendance).

Conventions (identiques aux contrats, ``WORLD_SPACE`` et repère local d'asset) :
  - main droite, +Y en haut, 1 unité = 1 mètre, façade principale vers -Z ;
  - rotations positives dans le sens direct autour de l'axe (règle de la main droite) ;
  - angles d'Euler en degrés, appliqués dans l'ordre X puis Y puis Z autour des axes FIXES
    (R = Rz · Ry · Rx) ;
  - quaternions [x, y, z, w].

Les multiples de 90° donnent des cosinus/sinus EXACTS (0, ±1) : une rotation d'un quart de
tour ne laisse jamais de résidu de 6e-17 dans la géométrie.

Une transformation affine est un tuple de 12 flottants, matrice 3 × 4 rangée par lignes :
(a, b, c, tx, d, e, f, ty, g, h, i, tz).
"""

from __future__ import annotations

import math
from typing import Sequence, Tuple

Vec2 = Tuple[float, float]
Vec3 = Tuple[float, float, float]
Affine = Tuple[float, float, float, float, float, float, float, float, float, float, float, float]

IDENTITY: Affine = (1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0)

# ---------------------------------------------------------------------------------------
# trigonométrie exacte aux quarts de tour
# ---------------------------------------------------------------------------------------

_QUARTER = ((1.0, 0.0), (0.0, 1.0), (-1.0, 0.0), (0.0, -1.0))


def cos_sin_deg(deg: float) -> Tuple[float, float]:
    """(cos, sin) d'un angle en degrés, exact pour tout multiple de 90°."""
    d = math.fmod(float(deg), 360.0)
    if d < 0.0:
        d += 360.0
    q = d / 90.0
    if q == math.floor(q):
        return _QUARTER[int(q) % 4]
    r = math.radians(d)
    return (math.cos(r), math.sin(r))


# ---------------------------------------------------------------------------------------
# vecteurs
# ---------------------------------------------------------------------------------------


def add(a: Sequence[float], b: Sequence[float]) -> Vec3:
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def sub(a: Sequence[float], b: Sequence[float]) -> Vec3:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def scale(a: Sequence[float], k: float) -> Vec3:
    return (a[0] * k, a[1] * k, a[2] * k)


def dot(a: Sequence[float], b: Sequence[float]) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def cross(a: Sequence[float], b: Sequence[float]) -> Vec3:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def length(a: Sequence[float]) -> float:
    return math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])


def normalize(a: Sequence[float]) -> Vec3:
    n = length(a)
    if n == 0.0 or not math.isfinite(n):
        raise ValueError("vecteur nul : impossible de le normaliser")
    return (a[0] / n, a[1] / n, a[2] / n)


def lerp(a: Sequence[float], b: Sequence[float], t: float) -> Vec3:
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)


# ---------------------------------------------------------------------------------------
# transformations affines
# ---------------------------------------------------------------------------------------


def translation(t: Sequence[float]) -> Affine:
    return (1.0, 0.0, 0.0, float(t[0]), 0.0, 1.0, 0.0, float(t[1]), 0.0, 0.0, 1.0, float(t[2]))


def scaling(s: Sequence[float]) -> Affine:
    return (float(s[0]), 0.0, 0.0, 0.0, 0.0, float(s[1]), 0.0, 0.0, 0.0, 0.0, float(s[2]), 0.0)


def rotation_x(deg: float) -> Affine:
    c, s = cos_sin_deg(deg)
    return (1.0, 0.0, 0.0, 0.0, 0.0, c, -s, 0.0, 0.0, s, c, 0.0)


def rotation_y(deg: float) -> Affine:
    c, s = cos_sin_deg(deg)
    return (c, 0.0, s, 0.0, 0.0, 1.0, 0.0, 0.0, -s, 0.0, c, 0.0)


def rotation_z(deg: float) -> Affine:
    c, s = cos_sin_deg(deg)
    return (c, -s, 0.0, 0.0, s, c, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0)


def compose(a: Affine, b: Affine) -> Affine:
    """a ∘ b : applique b PUIS a."""
    a0, a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11 = a
    b0, b1, b2, b3, b4, b5, b6, b7, b8, b9, b10, b11 = b
    return (
        a0 * b0 + a1 * b4 + a2 * b8,
        a0 * b1 + a1 * b5 + a2 * b9,
        a0 * b2 + a1 * b6 + a2 * b10,
        a0 * b3 + a1 * b7 + a2 * b11 + a3,
        a4 * b0 + a5 * b4 + a6 * b8,
        a4 * b1 + a5 * b5 + a6 * b9,
        a4 * b2 + a5 * b6 + a6 * b10,
        a4 * b3 + a5 * b7 + a6 * b11 + a7,
        a8 * b0 + a9 * b4 + a10 * b8,
        a8 * b1 + a9 * b5 + a10 * b9,
        a8 * b2 + a9 * b6 + a10 * b10,
        a8 * b3 + a9 * b7 + a10 * b11 + a11,
    )


def compose_all(*ms: Affine) -> Affine:
    """compose_all(A, B, C) = A ∘ B ∘ C (C appliquée en premier)."""
    out = IDENTITY
    for m in ms:
        out = compose(out, m)
    return out


def rotation_euler_deg(r: Sequence[float]) -> Affine:
    """Euler XYZ autour des axes fixes : R = Rz · Ry · Rx."""
    out = IDENTITY
    if r[0] != 0.0:
        out = rotation_x(r[0])
    if r[1] != 0.0:
        out = compose(rotation_y(r[1]), out)
    if r[2] != 0.0:
        out = compose(rotation_z(r[2]), out)
    return out


def trs(translate: Sequence[float], rotate_deg: Sequence[float], scale_xyz: Sequence[float]) -> Affine:
    """Échelle, puis rotation, puis translation."""
    return compose_all(translation(translate), rotation_euler_deg(rotate_deg), scaling(scale_xyz))


def about_pivot(m: Affine, pivot: Sequence[float]) -> Affine:
    """La transformation m appliquée autour de ``pivot`` au lieu de l'origine."""
    if pivot[0] == 0.0 and pivot[1] == 0.0 and pivot[2] == 0.0:
        return m
    return compose_all(translation(pivot), m, translation((-pivot[0], -pivot[1], -pivot[2])))


def apply_point(m: Affine, p: Sequence[float]) -> Vec3:
    x, y, z = p[0], p[1], p[2]
    return (
        m[0] * x + m[1] * y + m[2] * z + m[3],
        m[4] * x + m[5] * y + m[6] * z + m[7],
        m[8] * x + m[9] * y + m[10] * z + m[11],
    )


def apply_vector(m: Affine, v: Sequence[float]) -> Vec3:
    x, y, z = v[0], v[1], v[2]
    return (
        m[0] * x + m[1] * y + m[2] * z,
        m[4] * x + m[5] * y + m[6] * z,
        m[8] * x + m[9] * y + m[10] * z,
    )


def linear_det(m: Affine) -> float:
    a, b, c, d, e, f, g, h, i = m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]
    return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)


def power(m: Affine, k: int) -> Affine:
    """m^k (k ≥ 0) par multiplications successives (ordre fixe, donc déterministe)."""
    out = IDENTITY
    for _ in range(k):
        out = compose(m, out)
    return out


# ---------------------------------------------------------------------------------------
# quaternions
# ---------------------------------------------------------------------------------------


def _clean(v: float) -> float:
    return 0.0 if abs(v) < 1e-15 else v


def quat_from_basis(x_axis: Sequence[float], y_axis: Sequence[float], z_axis: Sequence[float]) -> Tuple[float, float, float, float]:
    """Quaternion unitaire [x, y, z, w] de la rotation dont les colonnes sont les axes donnés.

    Méthode de Shepperd (branche la plus stable). Signe canonique : w ≥ 0 (et, si w = 0,
    première composante non nulle positive), pour qu'une même rotation donne toujours les
    mêmes quatre nombres.
    """
    m00, m10, m20 = x_axis
    m01, m11, m21 = y_axis
    m02, m12, m22 = z_axis
    tr = m00 + m11 + m22
    if tr > 0.0:
        s = math.sqrt(tr + 1.0) * 2.0
        w, x, y, z = 0.25 * s, (m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s
    elif m00 > m11 and m00 > m22:
        s = math.sqrt(1.0 + m00 - m11 - m22) * 2.0
        w, x, y, z = (m21 - m12) / s, 0.25 * s, (m01 + m10) / s, (m02 + m20) / s
    elif m11 > m22:
        s = math.sqrt(1.0 + m11 - m00 - m22) * 2.0
        w, x, y, z = (m02 - m20) / s, (m01 + m10) / s, 0.25 * s, (m12 + m21) / s
    else:
        s = math.sqrt(1.0 + m22 - m00 - m11) * 2.0
        w, x, y, z = (m10 - m01) / s, (m02 + m20) / s, (m12 + m21) / s, 0.25 * s
    n = math.sqrt(x * x + y * y + z * z + w * w)
    q = [_clean(x / n), _clean(y / n), _clean(z / n), _clean(w / n)]
    lead = q[3] if q[3] != 0.0 else next((c for c in q if c != 0.0), 1.0)
    if lead < 0.0:
        q = [-c if c != 0.0 else 0.0 for c in q]
    return (q[0], q[1], q[2], q[3])


def quat_rotate(q: Sequence[float], v: Sequence[float]) -> Vec3:
    """Applique le quaternion unitaire q = [x, y, z, w] au vecteur v."""
    qx, qy, qz, qw = q
    u = (qx, qy, qz)
    t = scale(cross(u, v), 2.0)
    return add(add(v, scale(t, qw)), cross(u, t))


def quat_mul(a: Sequence[float], b: Sequence[float]) -> Tuple[float, float, float, float]:
    """a ⊗ b (applique b puis a), composantes [x, y, z, w]."""
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    )
