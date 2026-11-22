"""Espace canonique (contrats, glTF) -> espace d'Unreal.

Canonique (``WORLD_SPACE``) : main droite, +Y haut, mètres, Nord = −Z, Est = +X.
Unreal : main gauche, +Z haut, centimètres.

La conversion est la PERMUTATION Y <-> Z suivie d'un facteur 100 (ARCHITECTURE.md §5), c'est-à-dire
la matrice M = 100 · P avec P = [[1,0,0],[0,0,1],[0,1,0]] (déterminant −1 : la permutation change
la main du repère). C'est aussi la conversion de l'importeur glTF d'Unreal (GLTFCore,
``ConvertVec3`` : (x, z, y)) ; ici les GLB sont lus par le cœur (glb.py) avec EXACTEMENT la même
matrice que les instances, ce qui garantit la cohérence maillage / transformation quel que soit
le réglage de l'importeur glTF du projet.

Conséquences (vérifiées par les tests sur la flèche de calibration) :
  - Est = +X, Sud = +Y, haut = +Z ; le Nord est −Y (vue de dessus d'Unreal : X vers le haut de
    l'écran, Y vers la droite, donc le Nord à GAUCHE) ;
  - point (x, y, z) m -> (100 x, 100 z, 100 y) cm ; vecteur (x, y, z) -> (x, z, y) ;
  - quaternion (x, y, z, w) -> (−x, −z, −y, w) : l'axe est permuté et, la main changeant, l'angle
    change de signe (P R(a, θ) P = R(P a, −θ)) ;
  - échelle locale (sx, sy, sz) -> (sx, sz, sy) (P S P = diag(sx, sz, sy)) ;
  - lacet canonique θ (sens trigonométrique vu de +Y, 0 = regard au Nord) : un acteur Unreal
    regarde son +X ; son lacet (degrés, rotation autour de +Z) vaut ψ = −90° − θ ;
  - triangles : la face avant d'Unreal est celle dont la normale vaut (c − a) × (b − a)
    (``FPlane(P2, P1, P0)`` des outils de maillage du moteur), soit l'opposé du produit
    (b − a) × (c − a) des repères main droite ; la permutation retournant ce produit, l'ordre des
    sommets glTF est GARDÉ tel quel (comme le fait l'importeur FBX d'Unreal après sa symétrie).
"""

from __future__ import annotations

import math

from .constants import UNREAL_UNITS_PER_METER

CM = float(UNREAL_UNITS_PER_METER)


def point(p) -> tuple:
    """Point canonique (m) -> point Unreal (cm)."""
    return (p[0] * CM, p[2] * CM, p[1] * CM)


def point_xz(x: float, z: float, y: float) -> tuple:
    """Point canonique (x, z) à l'altitude y (m) -> point Unreal (cm)."""
    return (x * CM, z * CM, y * CM)


def vector(v) -> tuple:
    """Vecteur canonique (sans unité) -> vecteur Unreal."""
    return (v[0], v[2], v[1])


def quat(q) -> tuple:
    """Quaternion canonique [x, y, z, w] -> quaternion Unreal (X, Y, Z, W), normalisé."""
    x, y, z, w = -q[0], -q[2], -q[1], q[3]
    n = math.sqrt(x * x + y * y + z * z + w * w)
    if not n > 0:
        return (0.0, 0.0, 0.0, 1.0)
    return (x / n, y / n, z / n, w / n)


def scale(s) -> tuple:
    """Échelle locale canonique -> échelle Unreal (axes Y et Z échangés)."""
    return (s[0], s[2], s[1])


def normalize_deg(a: float) -> float:
    """Angle ramené dans ]−180, 180]."""
    a = math.fmod(a, 360.0)
    if a <= -180.0:
        a += 360.0
    elif a > 180.0:
        a -= 360.0
    return a


def actor_yaw(yaw_deg: float) -> float:
    """Lacet Unreal d'un acteur (avant = +X) qui regarde dans la direction du lacet canonique."""
    return normalize_deg(-90.0 - yaw_deg)


def rotate(q, v) -> tuple:
    """Rotation du vecteur ``v`` par le quaternion unitaire ``q`` (x, y, z, w), toute main confondue."""
    x, y, z, w = q
    vx, vy, vz = v
    tx = 2.0 * (y * vz - z * vy)
    ty = 2.0 * (z * vx - x * vz)
    tz = 2.0 * (x * vy - y * vx)
    return (vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx))


def transform_point(translation, rotation, scale3, p) -> tuple:
    """T · R · S appliqué au point ``p`` (convention de ``FTransform::TransformPosition``)."""
    s = (p[0] * scale3[0], p[1] * scale3[1], p[2] * scale3[2])
    r = rotate(rotation, s)
    return (r[0] + translation[0], r[1] + translation[1], r[2] + translation[2])


def rotator_from_direction(d) -> tuple:
    """(pitch, yaw, roll) Unreal dont l'axe +X pointe vers le vecteur Unreal ``d``.

    Vecteur avant d'un rotateur : (cos P cos Y, cos P sin Y, sin P) (``FRotator::Vector``).
    """
    x, y, z = d
    n = math.sqrt(x * x + y * y + z * z)
    if not n > 0:
        return (0.0, 0.0, 0.0)
    x, y, z = x / n, y / n, z / n
    pitch = math.degrees(math.atan2(z, math.sqrt(x * x + y * y)))
    yaw = math.degrees(math.atan2(y, x)) if (abs(x) > 1e-12 or abs(y) > 1e-12) else 0.0
    return (pitch, normalize_deg(yaw), 0.0)


def rotator_forward(pitch: float, yaw: float) -> tuple:
    """Vecteur avant (+X) d'un rotateur Unreal (``FRotator::Vector``)."""
    p = math.radians(pitch)
    yw = math.radians(yaw)
    return (math.cos(p) * math.cos(yw), math.cos(p) * math.sin(yw), math.sin(p))


def quat_from_rotator(pitch: float, yaw: float, roll: float) -> tuple:
    """Quaternion (X, Y, Z, W) d'un rotateur Unreal (``FRotator::Quaternion``)."""
    sp, cp = math.sin(math.radians(pitch) / 2), math.cos(math.radians(pitch) / 2)
    sy, cy = math.sin(math.radians(yaw) / 2), math.cos(math.radians(yaw) / 2)
    sr, cr = math.sin(math.radians(roll) / 2), math.cos(math.radians(roll) / 2)
    return (
        cr * sp * sy - sr * cp * cy,
        -cr * sp * cy - sr * cp * sy,
        cr * cp * sy - sr * sp * cy,
        cr * cp * cy + sr * sp * sy,
    )


def unreal_normal(a, b, c) -> tuple:
    """Normale (non normalisée) de la face AVANT d'un triangle selon Unreal : (c − a) × (b − a)."""
    ux, uy, uz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
    vx, vy, vz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
    return (uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
