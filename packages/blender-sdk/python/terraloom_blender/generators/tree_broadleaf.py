"""Générateur ``veg.tree_broadleaf`` : arbre feuillu paramétrique (niveau A d'ARCHITECTURE.md §2.1).

Paramètres (mêmes noms et bornes que ``MOCK_GENERATORS`` des contrats) : hauteur, rayon du
houppier, rayon du tronc, profondeur de ramification, densité du feuillage. La graine choisit
l'individu. Construction, entièrement en Python pur (identique dans et hors de Blender) :

  1. ENVELOPPE du houppier : ellipsoïde entre la base du houppier (28 à 36 % de la hauteur)
     et le sommet, rayons horizontaux à ± 8 % du rayon demandé ; points d'attraction tirés
     dans l'ellipsoïde, plus denses vers sa surface (le feuillage est en périphérie) ;
  2. COLONISATION DE L'ESPACE (Runions, Lane et Prusinkiewicz, 2007) : le tronc monte jusqu'au
     houppier (pas D = rayon moyen du houppier / 12), puis chaque nœud attiré par des points
     (rayon d'influence 6 D) pousse d'un pas D vers leur direction moyenne, légèrement relevée ;
     un point atteint (1,8 D) disparaît. Le plus proche nœud de chaque point est tenu à jour de façon incrémentale (grilles de
     hachage), et une ramification latérale n'est permise que jusqu'à l'ordre ``branchLevels``
     (0 = tronc, 1 = charpentières…) : moins d'ordres, moins de branches et plus longues ;
  3. RAYONS par le modèle des tuyaux de Léonard de Vinci (r² d'un nœud = somme des r² de ses
     enfants), mis à l'échelle pour que le tronc ait le rayon demandé, avec un empattement ;
  4. BRANCHES : chaque chaîne (un départ puis les premiers enfants successifs) devient un tube
     fermé à rayon variable — anneaux à repère à rotation minimale (double réflexion, Wang et
     al. 2008), joints en onglet, départ caché dans la branche mère, pointe en cône ; les
     nœuds presque alignés sont fusionnés, le nombre de côtés suit le rayon ;
  5. FEUILLAGE : cartes de feuilles (quadrangles simple face, matériau double face côté moteur)
     sur les rameaux terminaux, tournées vers l'extérieur et le ciel ;
  6. BUDGET : le total reste sous ``ASSET_STANDARD.maxTriangles.vegetation_tree`` (12 000) —
     cartes d'abord bornées, puis côtés des tubes réduits, puis rameaux les plus fins retirés ;
  7. la hauteur finale (feuillage compris) est ramenée EXACTEMENT à ``heightM``.

Toutes les DÉCISIONS (points d'attraction, plus proches voisins, croissance, ordres, fusion
des nœuds, budget) n'utilisent qu'additions, produits, divisions, racines carrées et ``floor`` :
mêmes choix sur toute machine IEEE 754. Les anneaux utilisent cos/sin (positions seulement).
"""

from __future__ import annotations

import heapq
import math
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

from ..ops import mathutil as mu
from ..ops.core import Issue, ProgramInvalid, errors_only
from ..ops.mesh import Face, Mesh, Vec3
from ..ops.noise import Rng, derive_seed
from .params import Param, params_schema as _schema, read_params, reference_lines

GENERATOR_ID = "veg.tree_broadleaf"
GENERATOR_VERSION = 1
TITLE = "Arbre feuillu paramétrique"
DESCRIPTION = "Tronc et branches par colonisation de l'espace, houppier en cartes de feuilles."
CATEGORY = "vegetation_tree"

MATERIAL_BARK = "bark.rough"
MATERIAL_LEAVES = "foliage.broadleaf"

#: Budget de triangles visé (``ASSET_STANDARD.maxTriangles.vegetation_tree`` = 12 000, marge comprise).
TRIANGLE_BUDGET = 11_800
#: Cartes de feuilles au plus (à ``leafDensity`` = 1) : 2 triangles par carte.
MAX_LEAF_CARDS = 1_700
#: Recouvrement visé de la surface du houppier par les cartes à densité 1.
LEAF_COVERAGE = 1.6
#: Pas de croissance D = rayon moyen du houppier / STEP_DIVISOR.
STEP_DIVISOR = 12.0
#: Points d'attraction : ATTRACTORS_BASE + ATTRACTORS_PER_LEVEL × branchLevels.
ATTRACTORS_BASE = 350
ATTRACTORS_PER_LEVEL = 330
#: Rayons d'influence et de capture, en pas de croissance.
INFLUENCE_STEPS = 6.0
KILL_STEPS = 1.8
#: Garde-fous de la colonisation.
MAX_ITERATIONS = 220
MAX_NODES = 6_000
#: Rapports géométriques imposés entre paramètres.
MAX_TRUNK_PER_HEIGHT = 1.0 / 8.0
MAX_TRUNK_PER_CROWN = 0.5
MAX_CROWN_PER_HEIGHT = 1.25
#: Fusion des nœuds presque alignés d'une chaîne (cos 9°) et variation de rayon tolérée.
_COS_MERGE = 0.98769
_RADIUS_MERGE = 0.12

PARAMS: Tuple[Param, ...] = (
    Param("heightM", 3.0, 30.0, 12.0, "hauteur totale de l'arbre, feuillage compris, en m"),
    Param("crownRadiusM", 1.0, 12.0, 4.5, "rayon horizontal du houppier, en m"),
    Param("trunkRadiusM", 0.1, 1.5, 0.3, "rayon du tronc au-dessus de l'empattement, en m"),
    Param("branchLevels", 1, 4, 3, "profondeur de ramification : 1 = charpentières seules, 4 = jusqu'aux ramilles", integer=True),
    Param("leafDensity", 0.0, 1.0, 0.7, "densité du feuillage (0 = arbre nu d'hiver, 1 = houppier plein)"),
)


# =====================================================================================
# paramètres
# =====================================================================================


def params_schema() -> Dict[str, Any]:
    return _schema(
        "veg.tree_broadleaf v1",
        "Arbre feuillu : dimensions en m et densités 0..1 ; la graine de la recette choisit l'individu.",
        PARAMS,
    )


def analyze(params: Any) -> Tuple[Dict[str, Any], List[Issue]]:
    values, issues = read_params(params, PARAMS)
    if errors_only(issues):
        return values, issues
    h, crown, trunk = values["heightM"], values["crownRadiusM"], values["trunkRadiusM"]
    limit = min(h * MAX_TRUNK_PER_HEIGHT, crown * MAX_TRUNK_PER_CROWN)
    if trunk > limit + 1e-12:
        issues.append(
            Issue(
                "params.trunkRadiusM",
                "tree.trunk_too_thick",
                f"params.trunkRadiusM : tronc de {trunk:g} m trop épais pour un arbre de {h:g} m au houppier de {crown:g} m ; "
                f"au plus {limit:.3g} m (1/8 de la hauteur et la moitié du rayon du houppier).",
            )
        )
    if crown > h * MAX_CROWN_PER_HEIGHT + 1e-12:
        issues.append(
            Issue(
                "params.crownRadiusM",
                "tree.crown_too_wide",
                f"params.crownRadiusM : houppier de {crown:g} m de rayon trop large pour {h:g} m de haut ; "
                f"au plus {h * MAX_CROWN_PER_HEIGHT:.3g} m (1,25 fois la hauteur).",
            )
        )
    return values, issues


def validate(params: Any) -> List[Issue]:
    return analyze(params)[1]


def reference_text() -> str:
    lines = [
        f"Générateur {GENERATOR_ID} v{GENERATOR_VERSION} — {TITLE} (catégorie {CATEGORY}). Tous les paramètres sont facultatifs :",
        *reference_lines(PARAMS),
        "Contraintes : trunkRadiusM ≤ heightM / 8 et ≤ crownRadiusM / 2 ; crownRadiusM ≤ 1,25 × heightM. "
        "La hauteur finale vaut exactement heightM ; la graine change l'individu à paramètres égaux. "
        f"Emplacements matériau : {MATERIAL_BARK} (écorce), plus {MATERIAL_LEAVES} (cartes de feuilles) si leafDensity > 0.",
    ]
    return "\n".join(lines)


# =====================================================================================
# squelette par colonisation de l'espace
# =====================================================================================


@dataclass
class Crown:
    base_y: float
    center: Vec3
    radii: Vec3  # demi-axes x, y, z
    step: float  # pas de croissance D

    @property
    def mean_radius(self) -> float:
        return (self.radii[0] + self.radii[1] + self.radii[2]) / 3.0


@dataclass
class Skeleton:
    pos: List[Vec3] = field(default_factory=list)
    parent: List[int] = field(default_factory=list)
    order: List[int] = field(default_factory=list)
    children: List[List[int]] = field(default_factory=list)
    iterations: int = 0
    attractors: int = 0
    reached: int = 0

    def add(self, p: Vec3, parent: int, order: int) -> int:
        i = len(self.pos)
        self.pos.append(p)
        self.parent.append(parent)
        self.order.append(order)
        self.children.append([])
        if parent >= 0:
            self.children[parent].append(i)
        return i


def crown_envelope(values: Dict[str, Any], seed: int) -> Crown:
    rng = Rng(derive_seed(seed, "tree:crown"))
    h = values["heightM"]
    r = values["crownRadiusM"]
    base = h * (0.28 + 0.08 * rng.next())
    half = (h - base) / 2.0
    rx = r * (0.92 + 0.16 * rng.next())
    rz = r * (0.92 + 0.16 * rng.next())
    step = max(0.05, (rx + rz + half) / 3.0 / STEP_DIVISOR)
    return Crown(base, (0.0, base + half, 0.0), (rx, half, rz), step)


def _cell(p: Sequence[float], size: float) -> Tuple[int, int, int]:
    return (int(math.floor(p[0] / size)), int(math.floor(p[1] / size)), int(math.floor(p[2] / size)))


_NEIGHBOURS = tuple((i, j, k) for i in (-1, 0, 1) for j in (-1, 0, 1) for k in (-1, 0, 1))


def colonize(values: Dict[str, Any], seed: int, crown: Crown) -> Skeleton:
    levels = values["branchLevels"]
    rng = Rng(derive_seed(seed, "tree:attractors"))
    cx, cy, cz = crown.center
    ax, ay, az = crown.radii
    count = ATTRACTORS_BASE + ATTRACTORS_PER_LEVEL * levels
    points: List[Vec3] = []
    while len(points) < count:
        x, y, z = 2.0 * rng.next() - 1.0, 2.0 * rng.next() - 1.0, 2.0 * rng.next() - 1.0
        q = x * x + y * y + z * z
        if q > 1.0 or rng.next() >= 0.3 + 0.7 * q:
            continue
        points.append((cx + x * ax, cy + y * ay, cz + z * az))

    d = crown.step
    influence = INFLUENCE_STEPS * d
    influence2 = influence * influence
    kill2 = (KILL_STEPS * d) * (KILL_STEPS * d)
    dup2 = (0.25 * d) * (0.25 * d)
    grid_a: Dict[Tuple[int, int, int], List[int]] = {}
    for i, p in enumerate(points):
        grid_a.setdefault(_cell(p, influence), []).append(i)
    alive = [True] * len(points)
    best = [-1] * len(points)
    best_d2 = [influence2] * len(points)

    sk = Skeleton(attractors=len(points))

    def register(node: int) -> None:
        """Met à jour le plus proche nœud des points d'attraction voisins du nouveau nœud."""
        p = sk.pos[node]
        c = _cell(p, influence)
        for di, dj, dk in _NEIGHBOURS:
            for a in grid_a.get((c[0] + di, c[1] + dj, c[2] + dk), ()):
                if not alive[a]:
                    continue
                q = points[a]
                ex, ey, ez = q[0] - p[0], q[1] - p[1], q[2] - p[2]
                d2 = ex * ex + ey * ey + ez * ez
                if d2 < best_d2[a] or (best[a] < 0 and d2 <= influence2):
                    best[a] = node
                    best_d2[a] = d2

    # tronc : vertical sur deux pas, puis légère errance jusqu'à ce que le houppier l'attire
    trng = Rng(derive_seed(seed, "tree:trunk"))
    tip = sk.add((0.0, 0.0, 0.0), -1, 0)
    register(tip)
    while True:
        p = sk.pos[tip]
        if len(sk.pos) <= 2:
            q: Vec3 = (p[0], p[1] + d, p[2])
        else:
            w = mu.normalize((0.16 * (trng.next() - 0.5), 1.0, 0.16 * (trng.next() - 0.5)))
            q = mu.add(p, mu.scale(w, d))
        tip = sk.add(q, tip, 0)
        register(tip)
        attracted = any(best[a] == tip for a in range(len(points)))
        if (attracted and q[1] >= crown.base_y - d) or q[1] >= cy:
            break

    up = (0.0, 0.1, 0.0)
    for it in range(MAX_ITERATIONS):
        sk.iterations = it + 1
        for a in range(len(points)):
            if alive[a] and best[a] >= 0 and best_d2[a] <= kill2:
                alive[a] = False
                sk.reached += 1
        pull: Dict[int, List[float]] = {}
        for a in range(len(points)):
            if not alive[a] or best[a] < 0:
                continue
            n = best[a]
            p, q = sk.pos[n], points[a]
            v = (q[0] - p[0], q[1] - p[1], q[2] - p[2])
            ln = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
            acc = pull.setdefault(n, [0.0, 0.0, 0.0])
            acc[0] += v[0] / ln
            acc[1] += v[1] / ln
            acc[2] += v[2] / ln
        grown: List[int] = []
        for n in sorted(pull):
            acc = pull[n]
            ln = math.sqrt(acc[0] * acc[0] + acc[1] * acc[1] + acc[2] * acc[2])
            if ln < 1e-9:
                continue
            g = mu.normalize((acc[0] / ln + up[0], acc[1] / ln + up[1], acc[2] / ln + up[2]))
            order = sk.order[n] + (1 if sk.children[n] else 0)
            if order > levels:
                continue
            p = sk.pos[n]
            q = (p[0] + g[0] * d, p[1] + g[1] * d, p[2] + g[2] * d)
            if any(_dist2(q, sk.pos[c]) < dup2 for c in sk.children[n]):
                continue
            grown.append(sk.add(q, n, order))
            if len(sk.pos) >= MAX_NODES:
                break
        for n in grown:
            register(n)
        if not grown or len(sk.pos) >= MAX_NODES or not any(alive):
            break
    return sk


def _dist2(a: Sequence[float], b: Sequence[float]) -> float:
    x, y, z = a[0] - b[0], a[1] - b[1], a[2] - b[2]
    return x * x + y * y + z * z


def smooth_skeleton(sk: Skeleton) -> List[Vec3]:
    """Un lissage de Laplace (Jacobi) des nœuds intermédiaires ; racine et pied du tronc fixes."""
    out = list(sk.pos)
    for i in range(2, len(sk.pos)):
        kids = sk.children[i]
        if len(kids) != 1:
            continue
        a, b, c = sk.pos[sk.parent[i]], sk.pos[i], sk.pos[kids[0]]
        out[i] = (0.5 * b[0] + 0.25 * (a[0] + c[0]), 0.5 * b[1] + 0.25 * (a[1] + c[1]), 0.5 * b[2] + 0.25 * (a[2] + c[2]))
    return out


def pipe_radii(sk: Skeleton, trunk_radius: float, height: float) -> Tuple[List[float], List[int]]:
    """Rayons par le modèle des tuyaux et nombre d'extrémités de chaque sous-arbre."""
    n = len(sk.pos)
    tips = [0] * n
    r2 = [0.0] * n
    for i in range(n - 1, -1, -1):  # un enfant a toujours un indice plus grand que son parent
        if not sk.children[i]:
            tips[i] = 1
            r2[i] = 1.0
        else:
            tips[i] = sum(tips[c] for c in sk.children[i])
            r2[i] = sum(r2[c] for c in sk.children[i])
    s = trunk_radius / math.sqrt(r2[0])
    flare_h = min(0.25 * height, 6.0 * trunk_radius)
    radii: List[float] = []
    for i in range(n):
        r = max(0.004, s * math.sqrt(r2[i]))
        y = sk.pos[i][1]
        if y < flare_h:
            t = 1.0 - y / flare_h
            r *= 1.0 + 0.45 * t * t
        radii.append(r)
    return radii, tips


# =====================================================================================
# branches : tubes fermés à rayon variable
# =====================================================================================


@dataclass
class Chain:
    nodes: List[int]  # nœuds du squelette (le premier est le départ de la branche)
    points: List[Vec3]  # points du tube (départ dans la branche mère compris)
    radii: List[float]
    parent_chain: int
    start_radius: float


def branch_chains(sk: Skeleton, pos: Sequence[Vec3], radii: Sequence[float]) -> List[Chain]:
    chain_of = [-1] * len(pos)
    chains: List[Chain] = []
    for start in range(len(pos)):
        par = sk.parent[start]
        if par >= 0 and sk.children[par][0] == start:
            continue  # continuation d'une chaîne existante
        nodes = [start]
        while sk.children[nodes[-1]]:
            nodes.append(sk.children[nodes[-1]][0])
        idx = len(chains)
        for k in nodes:
            chain_of[k] = idx
        pts = [pos[k] for k in nodes]
        rad = [radii[k] for k in nodes]
        if par >= 0:
            pts.insert(0, pos[par])
            rad.insert(0, radii[start])
        chains.append(Chain(nodes, pts, rad, chain_of[par] if par >= 0 else -1, radii[start]))
    for c in chains:
        c.points, c.radii = _simplify(c.points, c.radii)
    return chains


def _simplify(points: List[Vec3], radii: List[float]) -> Tuple[List[Vec3], List[float]]:
    """Fusionne les points presque alignés de rayon voisin (extrémités toujours gardées)."""
    if len(points) <= 2:
        return points, radii
    kept = [0]
    for i in range(1, len(points) - 1):
        a, b, c = points[kept[-1]], points[i], points[i + 1]
        d1, d2 = mu.sub(b, a), mu.sub(c, b)
        l1, l2 = mu.length(d1), mu.length(d2)
        bend = l1 <= 1e-9 or l2 <= 1e-9 or mu.dot(d1, d2) < _COS_MERGE * l1 * l2
        taper = abs(radii[i] - radii[kept[-1]]) > _RADIUS_MERGE * radii[kept[-1]]
        if bend or taper:
            kept.append(i)
    kept.append(len(points) - 1)
    out_p = [points[k] for k in kept]
    out_r = [radii[k] for k in kept]
    # points confondus (pas nul après lissage) : retirés, extrémités gardées
    clean_p, clean_r = [out_p[0]], [out_r[0]]
    for p, r in zip(out_p[1:], out_r[1:]):
        if _dist2(p, clean_p[-1]) > 1e-12:
            clean_p.append(p)
            clean_r.append(r)
    if len(clean_p) < 2:
        return out_p[:1] + out_p[-1:], out_r[:1] + out_r[-1:]
    return clean_p, clean_r


def tube_sides(radius: float, trunk_radius: float, quality: float, is_trunk: bool) -> int:
    sides = 3 + int(9.0 * quality * min(1.0, radius / trunk_radius) + 0.5)
    if is_trunk:
        sides = max(sides, 6)
    return sides


def tube_triangles(points: int, sides: int) -> int:
    """Triangles d'un tube : côtés + disque de départ + pointe en cône."""
    return 2 * sides * (points - 1) + (sides - 2) + sides


def _reflect(v: Sequence[float], n: Sequence[float], nn: float) -> Vec3:
    k = 2.0 * mu.dot(v, n) / nn
    return (v[0] - k * n[0], v[1] - k * n[1], v[2] - k * n[2])


def tube_mesh(points: Sequence[Vec3], radii: Sequence[float], sides: int, material: int) -> Mesh:
    """Tube fermé : anneaux perpendiculaires (joints en onglet), disque de départ, pointe en cône.

    Anneau : p + r (cos θ · u + sin θ · w), w = t × u, θ croissant — quadrangles
    (a_j, a_j+1, b_j+1, b_j) orientés vers l'extérieur (même convention que ``tube``)."""
    k = len(points)
    dirs: List[Vec3] = []
    seg: List[float] = []
    for i in range(k - 1):
        v = mu.sub(points[i + 1], points[i])
        ln = mu.length(v)
        dirs.append(mu.scale(v, 1.0 / ln))
        seg.append(ln)
    tangents: List[Vec3] = [dirs[0]]
    stretch: List[Tuple[float, Vec3]] = [(0.0, (0.0, 0.0, 0.0))]
    for i in range(1, k - 1):
        a, b = dirs[i - 1], dirs[i]
        s = mu.add(a, b)
        if mu.length(s) < 1e-9:  # demi-tour : impossible après colonisation, garde-fou
            tangents.append(a)
            stretch.append((0.0, (0.0, 0.0, 0.0)))
            continue
        t = mu.normalize(s)
        hc = mu.dot(t, a)
        bend = mu.sub(b, a)
        stretch.append((1.0 / hc - 1.0 if hc > 0.2 else 4.0, mu.normalize(bend) if mu.length(bend) > 1e-12 else (0.0, 0.0, 0.0)))
        tangents.append(t)
    tangents.append(dirs[-1])
    stretch.append((0.0, (0.0, 0.0, 0.0)))

    t0 = tangents[0]
    ref: Vec3 = (0.0, 0.0, -1.0) if abs(t0[1]) > 0.9 else (0.0, 1.0, 0.0)
    u = mu.normalize(mu.sub(ref, mu.scale(t0, mu.dot(ref, t0))))
    angles = [mu.cos_sin_deg(360.0 * j / sides) for j in range(sides)]
    verts: List[Vec3] = []
    for i in range(k):
        if i > 0:
            v1 = mu.sub(points[i], points[i - 1])
            c1 = mu.dot(v1, v1)
            u_l = _reflect(u, v1, c1)
            t_l = _reflect(tangents[i - 1], v1, c1)
            v2 = mu.sub(tangents[i], t_l)
            c2 = mu.dot(v2, v2)
            u = _reflect(u_l, v2, c2) if c2 > 1e-24 else u_l
            u = mu.normalize(mu.sub(u, mu.scale(tangents[i], mu.dot(u, tangents[i]))))
        w = mu.cross(tangents[i], u)
        r = radii[i]
        st, bend = stretch[i]
        for c, s in angles:
            o = (r * (c * u[0] + s * w[0]), r * (c * u[1] + s * w[1]), r * (c * u[2] + s * w[2]))
            if st > 0.0:
                o = mu.add(o, mu.scale(bend, st * mu.dot(o, bend)))
            verts.append(mu.add(points[i], o))
    tip_len = min(2.0 * radii[-1], 0.5 * seg[-1])
    verts.append(mu.add(points[-1], mu.scale(tangents[-1], tip_len)))
    pole = len(verts) - 1
    faces: List[Face] = []
    smooth: List[bool] = []
    for i in range(k - 1):
        a0, b0 = i * sides, (i + 1) * sides
        for j in range(sides):
            j1 = (j + 1) % sides
            faces.append((a0 + j, a0 + j1, b0 + j1, b0 + j))
            smooth.append(True)
    faces.append(tuple(reversed(range(sides))))
    smooth.append(False)
    last = (k - 1) * sides
    for j in range(sides):
        faces.append((last + j, last + (j + 1) % sides, pole))
        smooth.append(True)
    return Mesh(verts, faces, [material] * len(faces), smooth)


# =====================================================================================
# feuillage
# =====================================================================================


def leaf_size(crown: Crown) -> float:
    m = crown.mean_radius
    area = 4.0 * math.pi * m * m
    return min(1.8, max(0.15, math.sqrt(LEAF_COVERAGE * area / MAX_LEAF_CARDS)))


def _unit(rng: Rng) -> Vec3:
    while True:
        v = (2.0 * rng.next() - 1.0, 2.0 * rng.next() - 1.0, 2.0 * rng.next() - 1.0)
        d2 = mu.dot(v, v)
        if 1e-4 < d2 <= 1.0:
            return mu.normalize(v)


def leaf_cards(
    sk: Skeleton, pos: Sequence[Vec3], tips: Sequence[int], crown: Crown, count: int, seed: int, material: int
) -> Tuple[Mesh, int]:
    """``count`` cartes réparties sur les rameaux terminaux ; renvoie (maillage, cartes posées)."""
    if count <= 0:
        return Mesh(), 0
    floor_y = 0.9 * crown.base_y
    candidates = [i for i in range(len(pos)) if tips[i] <= 3 and pos[i][1] >= floor_y and sk.parent[i] >= 0]
    if not candidates:
        return Mesh(), 0
    rng = Rng(derive_seed(seed, "tree:leaves"))
    for i in range(len(candidates) - 1, 0, -1):  # Fisher–Yates
        j = rng.below(i + 1)
        candidates[i], candidates[j] = candidates[j], candidates[i]
    size = leaf_size(crown)
    center = crown.center
    verts: List[Vec3] = []
    faces: List[Face] = []
    for k in range(count):
        p = pos[candidates[k % len(candidates)]]
        out = mu.sub(p, center)
        out = mu.normalize(out) if mu.length(out) > 1e-6 else (0.0, 1.0, 0.0)
        jitter = _unit(rng)
        c = mu.add(p, mu.add(mu.scale(out, 0.25 * size), mu.scale(jitter, 0.3 * size)))
        n = mu.normalize(mu.add(mu.add(mu.scale(out, 0.8), (0.0, 0.5, 0.0)), mu.scale(_unit(rng), 0.9)))
        helper = _unit(rng)
        t = mu.cross(n, helper)
        t = mu.normalize(t) if mu.length(t) > 1e-3 else mu.normalize(mu.cross(n, (1.0, 0.0, 0.0) if abs(n[0]) < 0.9 else (0.0, 0.0, 1.0)))
        b = mu.cross(n, t)
        hw = 0.5 * size * (0.85 + 0.3 * rng.next())
        hh = 0.5 * size * (0.85 + 0.3 * rng.next())
        base = len(verts)
        for su, sv in ((-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)):
            verts.append(mu.add(c, mu.add(mu.scale(t, su * hw), mu.scale(b, sv * hh))))
        faces.append((base, base + 1, base + 2, base + 3))
    return Mesh(verts, faces, [material] * len(faces), [False] * len(faces)), count


# =====================================================================================
# construction
# =====================================================================================


@dataclass
class TreePlan:
    """Bilan de construction (diagnostic et tests)."""

    nodes: int
    attractors: int
    reached: int
    iterations: int
    chains: int
    chains_drawn: int
    quality: float
    leaf_cards: int
    wood_triangles: int
    leaf_triangles: int
    leaf_size_m: float
    vertical_scale: float


def plan_wood(chains: Sequence[Chain], trunk_radius: float, budget: int) -> Tuple[float, List[bool]]:
    """Qualité des tubes (côtés) et chaînes dessinées pour tenir le budget de l'écorce."""
    quality = 1.0
    drawn = [True] * len(chains)

    def total(q: float) -> int:
        return sum(
            tube_triangles(len(c.points), tube_sides(c.start_radius, trunk_radius, q, i == 0)) for i, c in enumerate(chains) if drawn[i]
        )

    for q in (1.0, 0.75, 0.5, 0.3, 0.15, 0.0):
        quality = q
        if total(q) <= budget:
            return quality, drawn
    # retirer les rameaux les plus fins, en commençant par ceux qui ne portent aucune branche dessinée
    live_children = [0] * len(chains)
    for c in chains:
        if c.parent_chain >= 0:
            live_children[c.parent_chain] += 1
    cost = [tube_triangles(len(c.points), tube_sides(c.start_radius, trunk_radius, quality, i == 0)) for i, c in enumerate(chains)]
    current = sum(cost)
    heap = [(c.start_radius, -i, i) for i, c in enumerate(chains) if i > 0 and live_children[i] == 0]
    heapq.heapify(heap)
    while current > budget and heap:
        _, _, i = heapq.heappop(heap)
        drawn[i] = False
        current -= cost[i]
        par = chains[i].parent_chain
        if par > 0:
            live_children[par] -= 1
            if live_children[par] == 0:
                heapq.heappush(heap, (chains[par].start_radius, -par, par))
    return quality, drawn


def construct(values: Dict[str, Any], seed: int) -> Tuple[Mesh, List[str], TreePlan]:
    crown = crown_envelope(values, seed)
    sk = colonize(values, seed, crown)
    pos = smooth_skeleton(sk)
    radii, tips = pipe_radii(sk, values["trunkRadiusM"], values["heightM"])
    chains = branch_chains(sk, pos, radii)

    cards = int(values["leafDensity"] * MAX_LEAF_CARDS + 0.5)
    leaves, placed = leaf_cards(sk, pos, tips, crown, cards, seed, 1)
    leaf_tris = 2 * placed
    quality, drawn = plan_wood(chains, values["trunkRadiusM"], TRIANGLE_BUDGET - leaf_tris)

    wood = Mesh()
    for i, c in enumerate(chains):
        if drawn[i]:
            wood.extend(tube_mesh(c.points, c.radii, tube_sides(c.start_radius, values["trunkRadiusM"], quality, i == 0), 0))
    mesh = Mesh.join([wood, leaves])
    # hauteur exacte : [bas, haut] -> [0, heightM] (un anneau de branche basse peut passer sous 0)
    bottom = min(p[1] for p in mesh.verts)
    top = max(p[1] for p in mesh.verts)
    scale_y = values["heightM"] / (top - bottom)
    mesh.verts = [(p[0], (p[1] - bottom) * scale_y, p[2]) for p in mesh.verts]
    materials = [MATERIAL_BARK] + ([MATERIAL_LEAVES] if placed else [])
    plan = TreePlan(
        nodes=len(sk.pos),
        attractors=sk.attractors,
        reached=sk.reached,
        iterations=sk.iterations,
        chains=len(chains),
        chains_drawn=sum(drawn),
        quality=quality,
        leaf_cards=placed,
        wood_triangles=wood.triangle_count,
        leaf_triangles=leaves.triangle_count,
        leaf_size_m=leaf_size(crown),
        vertical_scale=scale_y,
    )
    return mesh, materials, plan


def build(params: Any, seed: int, backend: Any) -> Any:
    """Construit l'arbre (Python pur : ``backend`` n'est pas utilisé)."""
    from .shape_program import BuildResult  # import différé : évite un cycle avec le registre

    values, issues = analyze(params)
    if errors_only(issues):
        raise ProgramInvalid(issues)
    mesh, materials, plan = construct(values, seed)
    warnings: List[Issue] = []
    if plan.chains_drawn < plan.chains:
        warnings.append(
            Issue(
                "params.branchLevels",
                "tree.twigs_pruned",
                f"params.branchLevels : {plan.chains - plan.chains_drawn} rameau(x) parmi les plus fins non modélisé(s) pour tenir "
                f"le budget de {TRIANGLE_BUDGET} triangles ; réduisez branchLevels ou leafDensity pour les garder.",
                "warning",
            )
        )
    if values["leafDensity"] > 0.0 and plan.leaf_cards == 0:
        warnings.append(Issue("params.leafDensity", "tree.no_leaves", "params.leafDensity : aucun rameau terminal où poser des feuilles.", "warning"))
    return BuildResult(mesh, materials, [], plan.chains_drawn + (1 if plan.leaf_cards else 0), 1, warnings, False)


__all__ = [
    "CATEGORY",
    "DESCRIPTION",
    "GENERATOR_ID",
    "GENERATOR_VERSION",
    "MATERIAL_BARK",
    "MATERIAL_LEAVES",
    "MAX_LEAF_CARDS",
    "PARAMS",
    "TITLE",
    "TRIANGLE_BUDGET",
    "TreePlan",
    "analyze",
    "build",
    "colonize",
    "construct",
    "crown_envelope",
    "params_schema",
    "reference_text",
    "tube_mesh",
    "validate",
]
