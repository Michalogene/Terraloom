"""Opérations à profil : extrusion, révolution (tour de potier) et tube le long d'un chemin.

Toute donnée géométrique est vérifiée AVANT construction : un profil auto-intersecté, un
profil qui pince l'axe ou un coude de tube trop serré est refusé avec un message qui dit
quoi corriger. Les solides produits sont fermés, variétés et orientés vers l'extérieur
quel que soit le sens de parcours donné par le LLM (le sens est rétabli automatiquement).
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Sequence, Tuple

from . import mathutil as mu
from .core import MAX_POINTS, MAX_SIZE_M, MIN_SIZE_M, GeometryError
from .mesh import Face, Mesh, Vec3
from .primitives import create_op, extrude_polygon, revolve_profile, segments_field
from .schema import Boolean, Field, Number, OpSpec, Points, fmt_num

Pt = Tuple[float, float]

# =====================================================================================
# géométrie plane
# =====================================================================================


def signed_area(pts: Sequence[Pt]) -> float:
    a = 0.0
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        a += x0 * y1 - x1 * y0
    return a / 2.0


def _orient(a: Pt, b: Pt, c: Pt) -> float:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _on_segment(a: Pt, b: Pt, p: Pt, eps: float) -> bool:
    return (
        min(a[0], b[0]) - eps <= p[0] <= max(a[0], b[0]) + eps
        and min(a[1], b[1]) - eps <= p[1] <= max(a[1], b[1]) + eps
    )


def segments_touch(a: Pt, b: Pt, c: Pt, d: Pt, eps: float) -> bool:
    """Vrai si les segments [a, b] et [c, d] se coupent ou se touchent (tolérance ``eps``)."""
    la = math.hypot(b[0] - a[0], b[1] - a[1])
    lc = math.hypot(d[0] - c[0], d[1] - c[1])
    tol_ab = eps * max(la, 1e-12)
    tol_cd = eps * max(lc, 1e-12)
    o1, o2 = _orient(a, b, c), _orient(a, b, d)
    o3, o4 = _orient(c, d, a), _orient(c, d, b)
    s1 = 0 if abs(o1) <= tol_ab else (1 if o1 > 0 else -1)
    s2 = 0 if abs(o2) <= tol_ab else (1 if o2 > 0 else -1)
    s3 = 0 if abs(o3) <= tol_cd else (1 if o3 > 0 else -1)
    s4 = 0 if abs(o4) <= tol_cd else (1 if o4 > 0 else -1)
    if s1 * s2 < 0 and s3 * s4 < 0:
        return True
    return (
        (s1 == 0 and _on_segment(a, b, c, eps))
        or (s2 == 0 and _on_segment(a, b, d, eps))
        or (s3 == 0 and _on_segment(c, d, a, eps))
        or (s4 == 0 and _on_segment(c, d, b, eps))
    )


def check_simple_polygon(pts: Sequence[Pt], what: str, labels: Sequence[str]) -> None:
    """Lève GeometryError si le polygone fermé n'est pas simple et d'aire non nulle.

    ``labels[i]`` nomme le sommet i dans les messages (ex. « profile[3] », « axe »).
    """
    n = len(pts)
    extent = max(max(abs(p[0]) for p in pts), max(abs(p[1]) for p in pts), 1e-9)
    eps = 1e-9 * extent
    for i in range(n):
        a, b = pts[i], pts[(i + 1) % n]
        if math.hypot(b[0] - a[0], b[1] - a[1]) <= eps:
            raise GeometryError(
                f"{what} : les points {labels[i]} et {labels[(i + 1) % n]} sont confondus ; supprimez le doublon.",
                code="geometry.duplicate_point",
            )
    if abs(signed_area(pts)) <= eps * extent:
        raise GeometryError(f"{what} : surface nulle (points alignés) ; le profil doit enclore une aire.", code="geometry.degenerate_profile")
    for i in range(n):
        a, b = pts[i], pts[(i + 1) % n]
        prev = pts[(i - 1) % n]
        # demi-tour sur place : deux côtés consécutifs superposés
        e0 = (a[0] - prev[0], a[1] - prev[1])
        e1 = (b[0] - a[0], b[1] - a[1])
        crs = e0[0] * e1[1] - e0[1] * e1[0]
        if abs(crs) <= eps * (math.hypot(*e0) + math.hypot(*e1)) and e0[0] * e1[0] + e0[1] * e1[1] < 0.0:
            raise GeometryError(
                f"{what} : le contour revient sur lui-même en {labels[i]} (pointe d'épaisseur nulle).",
                code="geometry.profile_self_intersecting",
            )
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue  # côtés adjacents par la fermeture
            c, d = pts[j], pts[(j + 1) % n]
            if segments_touch(a, b, c, d, 1e-9):
                raise GeometryError(
                    f"{what} : le côté {labels[i]}→{labels[(i + 1) % n]} croise ou touche le côté "
                    f"{labels[j]}→{labels[(j + 1) % n]} ; un profil ne doit jamais se recouper.",
                    code="geometry.profile_self_intersecting",
                )


def _strip_closing_point(pts: Sequence[Pt]) -> List[Pt]:
    """Un contour qui répète son premier point à la fin est accepté (fermeture explicite)."""
    out = list(pts)
    if len(out) >= 4 and out[0] == out[-1]:
        out.pop()
    return out


# =====================================================================================
# extrusion
# =====================================================================================


def build_extrude(v: Dict[str, Any]) -> Mesh:
    pts = _strip_closing_point(v["profile"])
    if len(pts) < 3:
        raise GeometryError("profile : au moins 3 points distincts sont nécessaires.", code="geometry.degenerate_profile")
    check_simple_polygon(pts, "profile", [f"profile[{i}]" for i in range(len(pts))])
    if signed_area(pts) < 0.0:
        pts.reverse()
    return extrude_polygon(pts, v["depth"])


# =====================================================================================
# révolution
# =====================================================================================


def prepare_revolve_profile(raw: Sequence[Pt], closed: bool) -> List[Pt]:
    """Valide un profil (r, y) et le renvoie dans le sens direct ; lève GeometryError sinon."""
    pts = list(raw)
    if closed:
        pts = _strip_closing_point(pts)
    for i, (r, _y) in enumerate(pts):
        if r < 0.0:
            raise GeometryError(
                f"profile[{i}] : le rayon (première coordonnée) doit être ≥ 0 (reçu : {fmt_num(r)}) ; "
                "le profil est tracé dans le demi-plan (rayon, hauteur).",
                code="geometry.negative_radius",
            )
    labels = [f"profile[{i}]" for i in range(len(pts))]
    if closed:
        if len(pts) < 3:
            raise GeometryError("profile : un profil fermé demande au moins 3 points.", code="geometry.degenerate_profile")
        for i, (r, _y) in enumerate(pts):
            if r == 0.0:
                raise GeometryError(
                    f"profile[{i}] : un profil fermé ne doit pas toucher l'axe (rayon > 0 partout) ; "
                    "utilisez closed = false pour un solide plein.",
                    code="geometry.profile_touches_axis",
                )
        check_simple_polygon(pts, "profile", labels)
        if signed_area(pts) < 0.0:
            pts.reverse()
        return pts
    for i in range(1, len(pts) - 1):
        if pts[i][0] == 0.0:
            raise GeometryError(
                f"profile[{i}] : seuls le premier et le dernier point peuvent être sur l'axe (rayon 0) ; "
                "un point intérieur sur l'axe pincerait le solide.",
                code="geometry.profile_touches_axis",
            )
    poly = list(pts)
    plabels = list(labels)
    if pts[-1][0] > 0.0:
        poly.append((0.0, pts[-1][1]))
        plabels.append("axe (fin)")
    if pts[0][0] > 0.0 and not (pts[-1][0] > 0.0 and pts[-1][1] == pts[0][1]):
        poly.append((0.0, pts[0][1]))
        plabels.append("axe (début)")
    check_simple_polygon(poly, "profile fermé par l'axe", plabels)
    if signed_area(poly) < 0.0:
        pts.reverse()
    return pts


def build_revolve(v: Dict[str, Any]) -> Mesh:
    pts = prepare_revolve_profile(v["profile"], v["closed"])
    return revolve_profile(pts, v["segments"], closed=v["closed"])


# =====================================================================================
# tube
# =====================================================================================

#: Coude maximal entre deux segments consécutifs d'un tube (au-delà, le joint se replie).
MAX_TUBE_TURN_DEG = 120.0


def _reflect(v: Sequence[float], n: Sequence[float], nn: float) -> Vec3:
    k = 2.0 * mu.dot(n, v) / nn
    return (v[0] - k * n[0], v[1] - k * n[1], v[2] - k * n[2])


def build_tube(v: Dict[str, Any]) -> Mesh:
    path: List[Vec3] = [tuple(p) for p in v["path"]]  # type: ignore[misc]
    k = len(path)
    r0 = v["radius"]
    r1 = r0 if v["radiusEnd"] is None else v["radiusEnd"]
    n = v["segments"]
    seg_len: List[float] = []
    dirs: List[Vec3] = []
    for i in range(k - 1):
        d = mu.sub(path[i + 1], path[i])
        ln = mu.length(d)
        if ln <= 1e-6:
            raise GeometryError(f"path[{i}] et path[{i + 1}] sont confondus ; supprimez le doublon.", code="geometry.duplicate_point")
        seg_len.append(ln)
        dirs.append(mu.scale(d, 1.0 / ln))
    total = sum(seg_len)
    cum = [0.0]
    for ln in seg_len:
        cum.append(cum[-1] + ln)
    radii = [r0 + (r1 - r0) * (c / total) for c in cum]
    tangents: List[Vec3] = [dirs[0]]
    half_cos: List[float] = [1.0]
    bends: List[Vec3] = [(0.0, 0.0, 0.0)]
    cos_limit = math.cos(math.radians(MAX_TUBE_TURN_DEG))
    for i in range(1, k - 1):
        a, b = dirs[i - 1], dirs[i]
        c = mu.dot(a, b)
        if c < cos_limit - 1e-12:
            turn = math.degrees(math.acos(max(-1.0, min(1.0, c))))
            raise GeometryError(
                f"path[{i}] : coude de {turn:.0f}° (maximum {MAX_TUBE_TURN_DEG:.0f}°) ; ajoutez des points intermédiaires.",
                code="geometry.tube_turn_too_sharp",
            )
        t = mu.normalize(mu.add(a, b))
        hc = mu.dot(t, a)  # cos(θ/2)
        # le joint en onglet déborde de r·tan(θ/2) de chaque côté : il doit tenir dans les segments voisins
        if c < 1.0 - 1e-12:
            tan_half = math.sqrt(max(0.0, (1.0 - c) / (1.0 + c)))
            overhang = radii[i] * tan_half
            room = 0.5 * min(seg_len[i - 1], seg_len[i])
            if overhang > room + 1e-9:
                raise GeometryError(
                    f"path[{i}] : coude trop serré pour un rayon de {fmt_num(radii[i])} m "
                    f"(l'onglet déborde de {overhang:.3f} m, place disponible {room:.3f} m) ; "
                    "allongez les segments voisins ou réduisez le rayon.",
                    code="geometry.tube_turn_too_sharp",
                )
            bend = mu.normalize(mu.sub(b, a))
        else:
            bend = (0.0, 0.0, 0.0)
        tangents.append(t)
        half_cos.append(hc)
        bends.append(bend)
    tangents.append(dirs[-1])
    half_cos.append(1.0)
    bends.append((0.0, 0.0, 0.0))
    # repère initial : perpendiculaire au départ, tourné vers le haut (ou vers l'avant si vertical)
    t0 = tangents[0]
    ref: Vec3 = (0.0, 1.0, 0.0) if abs(t0[1]) < 0.9 else (0.0, 0.0, -1.0)
    u = mu.normalize(mu.sub(ref, mu.scale(t0, mu.dot(ref, t0))))
    frames: List[Tuple[Vec3, Vec3]] = []
    for i in range(k):
        if i > 0:
            # double réflexion (Wang et al. 2008) : repère à rotation minimale
            v1 = mu.sub(path[i], path[i - 1])
            c1 = mu.dot(v1, v1)
            u_l = _reflect(u, v1, c1)
            t_l = _reflect(tangents[i - 1], v1, c1)
            v2 = mu.sub(tangents[i], t_l)
            c2 = mu.dot(v2, v2)
            u = _reflect(u_l, v2, c2) if c2 > 1e-24 else u_l
            u = mu.normalize(mu.sub(u, mu.scale(tangents[i], mu.dot(u, tangents[i]))))
        w = mu.cross(tangents[i], u)
        frames.append((u, w))
    angles = [mu.cos_sin_deg(360.0 * j / n) for j in range(n)]
    verts: List[Vec3] = []
    for i in range(k):
        u, w = frames[i]
        r = radii[i]
        stretch = 1.0 / half_cos[i] - 1.0
        b = bends[i]
        for c, s in angles:
            o = mu.add(mu.scale(u, r * c), mu.scale(w, r * s))
            if stretch > 0.0:
                o = mu.add(o, mu.scale(b, stretch * mu.dot(o, b)))
            verts.append(mu.add(path[i], o))
    faces: List[Face] = []
    smooth: List[bool] = []
    for i in range(k - 1):
        a0, b0 = i * n, (i + 1) * n
        for j in range(n):
            j1 = (j + 1) % n
            faces.append((a0 + j, a0 + j1, b0 + j1, b0 + j))
            smooth.append(True)
    faces.append(tuple(reversed(range(n))))
    smooth.append(False)
    faces.append(tuple(range((k - 1) * n, k * n)))
    smooth.append(False)
    return Mesh(verts, faces, None, smooth)


# =====================================================================================
# spécifications
# =====================================================================================

_LEN = Number(MIN_SIZE_M, MAX_SIZE_M)

PROFILE_OPS: List[OpSpec] = [
    create_op(
        "extrude",
        "extrusion d'un contour plan : le profil [x, y] est tracé dans le plan XY de la partie, "
        "puis épaissi le long de Z (de −depth/2 à +depth/2)",
        [
            Field("profile", Points(2, 3, MAX_POINTS, what="points"), "contour fermé [[x, y], …] en m, sans croisement (sens indifférent)"),
            Field("depth", _LEN, "épaisseur de l'extrusion en m (le long de Z)"),
        ],
        build_extrude,
    ),
    create_op(
        "revolve",
        "révolution d'un profil autour de l'axe Y de la partie (vase, colonne, pied de lampe)",
        [
            Field(
                "profile",
                Points(2, 2, MAX_POINTS, what="points"),
                "points [rayon ≥ 0, y] en m ; une extrémité de rayon 0 ferme en pointe, sinon un disque ferme le solide",
            ),
            segments_field("segments", "subdivisions autour de l'axe", 24),
            Field("closed", Boolean(), "true : le profil est une boucle fermée qui ne touche pas l'axe (anneau, bague)", False),
        ],
        build_revolve,
    ),
    create_op(
        "tube",
        "tube de section circulaire le long d'un chemin (branche, tuyau, corde, crochet), fermé aux deux bouts",
        [
            Field("path", Points(3, 2, MAX_POINTS, what="points"), "chemin [[x, y, z], …] en m ; coudes ≤ 120°"),
            Field("radius", _LEN, "rayon au départ en m"),
            Field("radiusEnd", Number(MIN_SIZE_M, MAX_SIZE_M), "rayon à l'arrivée en m (variation linéaire ; absent = constant)", None),
            segments_field("segments", "côtés de la section", 12, maximum=64),
        ],
        build_tube,
    ),
]
