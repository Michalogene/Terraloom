"""LOD, formes proxy et collision (ARCHITECTURE.md §2.2, étapes 7 et 8) — Python pur.

LOD STRICTS : jusqu'à quatre niveaux (ratios ``ASSET_STANDARD.lodTriangleRatios`` 1 / 0,5 / 0,2 /
0,06) ; le niveau n compte au plus ``lod_triangle_cap`` triangles (ratio × ``lodRatioTolerance``).
La décimation vise d'abord la cible à l'erreur nominale (2 px), puis, si le plafond n'est pas
atteint, continue jusqu'au plafond avec une erreur au plus ``LOD_ERROR_RELAX`` fois plus grande.
Un niveau qui ne tient toujours pas sous son plafond TERMINE la chaîne : un asset déjà simple
(un cube) a moins de niveaux, jamais un niveau trop lourd. Deux stratégies :

  - VÉGÉTATION (arbres, buissons, herbe) : la décimation ne peut rien sur des cartes de feuilles
    (chaque sommet est un sommet de bord, donc figé) ; on garde un sous-ensemble emboîté de cartes
    (ordre de hachage fixe : LOD2 ⊂ LOD1), agrandies autour de leur centre pour garder la
    couverture (facteur √(cartes / gardées), au plus ``MAX_CARD_SCALE``) ; le bois est décimé, puis
    ses plus petites coquilles (rameaux fins, cachés par le feuillage) sont retirées jusqu'à la
    cible, jamais la plus grande (le tronc). Une catégorie à imposteur s'arrête à trois niveaux
    maillés : l'imposteur tient lieu de quatrième ;
  - AUTRES : chaque niveau tiré du précédent par contraction d'arêtes guidée par les quadriques
    d'erreur (Garland & Heckbert 1997) :
  - quadrique de chaque sommet = somme des plans de ses triangles, plus des plans de contrainte
    perpendiculaires le long des bords ouverts et des frontières de matériau (poids élevé) : la
    silhouette d'une feuille et la limite bois/pierre ne s'érodent pas ;
  - position optimale (système 3 × 3) si elle est bien conditionnée, sinon le meilleur des deux
    extrémités et du milieu ; un sommet de bord ou de frontière ne quitte pas sa place ;
  - contraction refusée si elle rompt la variété (condition de lien), pince un bord, crée une
    face en double, retourne ou écrase un triangle voisin ;
  - arrêt au nombre de triangles visé, ou dès que l'erreur dépasserait ce qu'on verrait à
    l'écran : 2 px à 1080 lignes quand l'asset occupe la hauteur d'écran où ce LOD prend le
    relais (``ASSET_STANDARD.lodScreenHeights``). Un asset déjà simple garde donc ses formes
    (un cube reste un cube) au lieu d'être réduit à n'importe quel prix.
Ordre de traitement entièrement déterminé (coût, puis indices) : même résultat partout.

Proxy : pour chaque coquille (ou chaque emplacement matériau si l'asset a plus de huit
coquilles), la plus petite primitive du contrat (boîte, cylindre, cône, ellipsoïde, prisme)
centrée sur la boîte englobante qui contient tous ses sommets. Couleur de secours tirée de la
famille de la classe PBR.

Collision : aucune pour l'herbe et les buissons ; capsule (dimensions déduites de l'emprise et de
la hauteur, comme dans le catalogue simulé) pour un arbre ; sinon enveloppe convexe (quickhull,
64 sommets au plus, arrêtée à 1 cm près), remplacée par la boîte englobante si l'enveloppe la
remplit presque, ou par le maillage du dernier LOD si l'objet est très concave (pont, cour).
"""

from __future__ import annotations

import heapq
import math
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from .normalize import TriMesh, atlas_cards, compact, pbr_family

Vec3 = Tuple[float, float, float]
Tri = Tuple[int, int, int]

#: Agrandissement maximal (linéaire) d'une carte de feuilles conservée dans un LOD.
MAX_CARD_SCALE = 2.0
#: Catégories traitées par la stratégie de la végétation.
VEGETATION_CATEGORIES = frozenset({"vegetation_tree", "vegetation_bush", "vegetation_ground"})

#: Hauteur d'écran de référence (lignes) et erreur tolérée (px) pour arrêter la décimation.
REFERENCE_SCREEN_PX = 1080
LOD_PIXEL_ERROR = 2.0
#: Erreur admise (multiple de l'erreur nominale) pour atteindre un plafond strict.
LOD_ERROR_RELAX = 4.0
#: Poids des plans de contrainte (bords, frontières de matériau).
BOUNDARY_WEIGHT = 1000.0
#: Cosinus minimal entre la normale d'un triangle avant et après une contraction.
MIN_NORMAL_COS = 0.2
#: Collision : sommets maximum et précision de l'enveloppe convexe.
HULL_MAX_VERTICES = 64
HULL_TOLERANCE_M = 0.01
#: Rapports de volume qui choisissent la boîte ou le maillage de collision.
BOX_FILL_RATIO = 0.9
CONCAVE_RATIO = 1.5
MAX_PROXIES = 8


# =====================================================================================
# quadriques
# =====================================================================================

Quadric = List[float]  # a², ab, ac, ad, b², bc, bd, c², cd, d²


def _plane_quadric(n: Vec3, d: float, w: float = 1.0) -> Quadric:
    a, b, c = n
    return [w * a * a, w * a * b, w * a * c, w * a * d, w * b * b, w * b * c, w * b * d, w * c * c, w * c * d, w * d * d]


def _qadd(q: Quadric, r: Quadric) -> None:
    for i in range(10):
        q[i] += r[i]


def _qeval(q: Quadric, x: float, y: float, z: float) -> float:
    v = (
        q[0] * x * x + 2.0 * q[1] * x * y + 2.0 * q[2] * x * z + 2.0 * q[3] * x
        + q[4] * y * y + 2.0 * q[5] * y * z + 2.0 * q[6] * y
        + q[7] * z * z + 2.0 * q[8] * z + q[9]
    )
    return v if v > 0.0 else 0.0


def _qsolve(q: Quadric, scale: float) -> Optional[Vec3]:
    a00, a01, a02, a11, a12, a22 = q[0], q[1], q[2], q[4], q[5], q[7]
    b0, b1, b2 = -q[3], -q[6], -q[8]
    c00 = a11 * a22 - a12 * a12
    c01 = a02 * a12 - a01 * a22
    c02 = a01 * a12 - a02 * a11
    det = a00 * c00 + a01 * c01 + a02 * c02
    norm = max(abs(a00), abs(a11), abs(a22), 1e-300)
    if abs(det) <= 1e-9 * norm ** 3:
        return None
    c11 = a00 * a22 - a02 * a02
    c12 = a01 * a02 - a00 * a12
    c22 = a00 * a11 - a01 * a01
    x = (c00 * b0 + c01 * b1 + c02 * b2) / det
    y = (c01 * b0 + c11 * b1 + c12 * b2) / det
    z = (c02 * b0 + c12 * b1 + c22 * b2) / det
    if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(z)):
        return None
    return (x, y, z)


def _normal(p: Sequence[Vec3], a: int, b: int, c: int) -> Tuple[Vec3, float]:
    pa, pb, pc = p[a], p[b], p[c]
    ux, uy, uz = pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]
    vx, vy, vz = pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]
    nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
    ln = math.sqrt(nx * nx + ny * ny + nz * nz)
    if ln == 0.0:
        return (0.0, 0.0, 0.0), 0.0
    return (nx / ln, ny / ln, nz / ln), 0.5 * ln


def _normal_at(pa: Vec3, pb: Vec3, pc: Vec3) -> Tuple[Vec3, float]:
    ux, uy, uz = pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]
    vx, vy, vz = pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]
    nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
    ln = math.sqrt(nx * nx + ny * ny + nz * nz)
    if ln == 0.0:
        return (0.0, 0.0, 0.0), 0.0
    return (nx / ln, ny / ln, nz / ln), 0.5 * ln


# =====================================================================================
# décimation
# =====================================================================================


@dataclass
class DecimationResult:
    mesh: TriMesh
    target: int
    collapses: int
    max_error: float
    stopped_by: str  # "target" | "error" | "exhausted"


def decimate(mesh: TriMesh, target: int, max_error: float) -> DecimationResult:
    """Réduit ``mesh`` (sans le modifier) vers ``target`` triangles, erreur ≤ ``max_error`` m."""
    pos: List[Vec3] = list(mesh.positions)
    tris: List[Optional[List[int]]] = [list(t) for t in mesh.tris]
    mats = list(mesh.mats)
    smooth = list(mesh.smooth)
    n = len(pos)
    alive_tris = len(tris)
    if alive_tris <= target:
        return DecimationResult(mesh.copy(), target, 0, 0.0, "target")

    vt: List[Set[int]] = [set() for _ in range(n)]
    for ti, t in enumerate(tris):
        for v in t:  # type: ignore[union-attr]
            vt[v].add(ti)

    # quadriques et sommets contraints (bords ouverts, frontières de matériau)
    Q: List[Quadric] = [[0.0] * 10 for _ in range(n)]
    normals: List[Vec3] = []
    for ti, t in enumerate(mesh.tris):
        nrm, area = _normal(pos, t[0], t[1], t[2])
        normals.append(nrm)
        if area > 0.0:
            pq = _plane_quadric(nrm, -(nrm[0] * pos[t[0]][0] + nrm[1] * pos[t[0]][1] + nrm[2] * pos[t[0]][2]))
            for v in t:
                _qadd(Q[v], pq)
    edge_tris: Dict[Tuple[int, int], List[int]] = {}
    for ti, t in enumerate(mesh.tris):
        for k in range(3):
            a, b = t[k], t[(k + 1) % 3]
            edge_tris.setdefault((a, b) if a < b else (b, a), []).append(ti)
    pinned = [False] * n
    feature_adj: List[Set[int]] = [set() for _ in range(n)]  # arêtes vives (bord, frontière de matériau)
    for (a, b), users in edge_tris.items():
        feature = len(users) != 2 or mats[users[0]] != mats[users[1]]
        if not feature:
            continue
        feature_adj[a].add(b)
        feature_adj[b].add(a)
        pinned[a] = pinned[b] = True
        for ti in users:
            nrm = normals[ti]
            pa, pb = pos[a], pos[b]
            e = (pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2])
            m = (e[1] * nrm[2] - e[2] * nrm[1], e[2] * nrm[0] - e[0] * nrm[2], e[0] * nrm[1] - e[1] * nrm[0])
            ln = math.sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2])
            if ln == 0.0:
                continue
            m = (m[0] / ln, m[1] / ln, m[2] / ln)
            pq = _plane_quadric(m, -(m[0] * pa[0] + m[1] * pa[1] + m[2] * pa[2]), BOUNDARY_WEIGHT)
            _qadd(Q[a], pq)
            _qadd(Q[b], pq)

    lo, hi = mesh.bounds()
    scale = max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-6)
    stamp = [0] * n
    alive_v = [True] * n
    heap: List[Tuple[float, int, int, int, int, float, float, float]] = []

    def neighbours(v: int) -> Set[int]:
        out: Set[int] = set()
        for ti in vt[v]:
            out.update(tris[ti])  # type: ignore[arg-type]
        out.discard(v)
        return out

    def candidate(u: int, v: int) -> Optional[Tuple[float, Vec3]]:
        q = [Q[u][i] + Q[v][i] for i in range(10)]
        pu, pv = pos[u], pos[v]
        if pinned[u] and pinned[v]:
            if v not in feature_adj[u]:
                return None  # contracter deux sommets de bord par l'intérieur pincerait le bord
            options = [pu, pv]
        elif pinned[u]:
            options = [pu]
        elif pinned[v]:
            options = [pv]
        else:
            mid = ((pu[0] + pv[0]) / 2.0, (pu[1] + pv[1]) / 2.0, (pu[2] + pv[2]) / 2.0)
            options = [pu, pv, mid]
            opt = _qsolve(q, scale)
            if opt is not None:
                el = math.sqrt((pu[0] - pv[0]) ** 2 + (pu[1] - pv[1]) ** 2 + (pu[2] - pv[2]) ** 2)
                dm = math.sqrt((opt[0] - mid[0]) ** 2 + (opt[1] - mid[1]) ** 2 + (opt[2] - mid[2]) ** 2)
                if dm <= el:
                    options.insert(0, opt)
        best: Optional[Tuple[float, Vec3]] = None
        for p in options:
            c = _qeval(q, p[0], p[1], p[2])
            if best is None or c < best[0]:
                best = (c, p)
        return best

    def push(u: int, v: int) -> None:
        if u > v:
            u, v = v, u
        cand = candidate(u, v)
        if cand is None:
            return
        cost, p = cand
        heapq.heappush(heap, (cost, u, v, stamp[u], stamp[v], p[0], p[1], p[2]))

    for (a, b) in sorted(edge_tris):
        push(a, b)

    max_cost = max_error * max_error
    collapses = 0
    worst = 0.0
    stopped = "exhausted"
    while heap:
        if alive_tris <= target:
            stopped = "target"
            break
        cost, u, v, su, sv, px, py, pz = heapq.heappop(heap)
        if not (alive_v[u] and alive_v[v]) or stamp[u] != su or stamp[v] != sv:
            continue
        if cost > max_cost:
            stopped = "error"
            break
        shared = vt[u] & vt[v]
        if not shared:
            continue
        # condition de lien : les voisins communs sont exactement les sommets opposés de l'arête
        common = neighbours(u) & neighbours(v)
        if len(common) != len(shared):
            continue
        newp = (px, py, pz)
        ok = True
        for w, other in ((u, v), (v, u)):
            for ti in vt[w]:
                if ti in shared:
                    continue
                t = tris[ti]
                assert t is not None
                before = _normal_at(pos[t[0]], pos[t[1]], pos[t[2]])[0]
                pts = [newp if x == w else pos[x] for x in t]
                after, area = _normal_at(pts[0], pts[1], pts[2])
                if area <= 1e-14 * scale * scale or before[0] * after[0] + before[1] * after[1] + before[2] * after[2] < MIN_NORMAL_COS:
                    ok = False
                    break
            if not ok:
                break
        if not ok:
            continue
        # face en double après contraction : un triangle (v, x, y) alors que (u, x, y) existe
        u_sets = {frozenset(tris[ti]) for ti in vt[u] if ti not in shared}  # type: ignore[arg-type]
        for ti in vt[v]:
            if ti in shared:
                continue
            t = tris[ti]
            assert t is not None
            if frozenset(u if x == v else x for x in t) in u_sets:
                ok = False
                break
        if not ok:
            continue
        # contraction : v disparaît au profit de u
        for ti in sorted(shared):
            t = tris[ti]
            assert t is not None
            for x in t:
                vt[x].discard(ti)
            tris[ti] = None
            alive_tris -= 1
        for ti in sorted(vt[v]):
            t = tris[ti]
            assert t is not None
            tris[ti] = [u if x == v else x for x in t]
            vt[u].add(ti)
        vt[v] = set()
        alive_v[v] = False
        pos[u] = newp
        _qadd(Q[u], Q[v])
        pinned[u] = pinned[u] or pinned[v]
        for x in sorted(feature_adj[v]):
            feature_adj[x].discard(v)
            if x != u:
                feature_adj[x].add(u)
                feature_adj[u].add(x)
        feature_adj[v] = set()
        feature_adj[u].discard(u)
        # seules les arêtes de u changent de coût ; la validité des autres est revérifiée au dépilage
        stamp[u] += 1
        collapses += 1
        worst = max(worst, math.sqrt(cost))
        for w in sorted(neighbours(u)):
            push(u, w)
    else:
        stopped = "target" if alive_tris <= target else "exhausted"

    keep = [i for i, t in enumerate(tris) if t is not None]
    out = TriMesh(pos, [tuple(tris[i]) for i in keep], [mats[i] for i in keep], [smooth[i] for i in keep])  # type: ignore[misc]
    compact(out)
    return DecimationResult(out, target, collapses, worst, stopped)


def lod_max_error(size_m: float, level: int, screen_heights: Sequence[float]) -> float:
    """Erreur géométrique tolérée pour le LOD ``level`` ≥ 1 : LOD_PIXEL_ERROR pixels quand l'asset
    occupe la hauteur d'écran où ce LOD prend le relais."""
    return LOD_PIXEL_ERROR * size_m / (screen_heights[level - 1] * REFERENCE_SCREEN_PX)


def lod_cap(base: int, ratio: float, tolerance: float) -> int:
    """Plafond strict d'un niveau (miroir de ``lodTriangleCap`` des contrats)."""
    return min(base, int(math.ceil(base * ratio * tolerance)))


def submesh(mesh: TriMesh, tris: Sequence[int]) -> TriMesh:
    """Maillage des triangles ``tris`` (dans cet ordre) ; sommets renumérotés par premier usage."""
    remap: Dict[int, int] = {}
    pos: List[Vec3] = []
    out: List[Tri] = []
    for t in tris:
        new = []
        for v in mesh.tris[t]:
            i = remap.get(v)
            if i is None:
                i = remap[v] = len(pos)
                pos.append(mesh.positions[v])
            new.append(i)
        out.append((new[0], new[1], new[2]))
    return TriMesh(pos, out, [mesh.mats[t] for t in tris], [mesh.smooth[t] for t in tris])


def join(meshes: Sequence[TriMesh]) -> TriMesh:
    pos: List[Vec3] = []
    tris: List[Tri] = []
    mats: List[int] = []
    smooth: List[bool] = []
    for m in meshes:
        off = len(pos)
        pos.extend(m.positions)
        tris.extend((a + off, b + off, c + off) for a, b, c in m.tris)
        mats.extend(m.mats)
        smooth.extend(m.smooth)
    return TriMesh(pos, tris, mats, smooth)


def _card_order(count: int) -> List[int]:
    """Ordre fixe et sans biais spatial des cartes (hachage entier de Knuth, puis indice)."""
    return sorted(range(count), key=lambda i: (((i + 1) * 2654435761) & 0xFFFFFFFF, i))


def _scaled_cards(mesh: TriMesh, cards: Sequence[Sequence[int]], keep: Sequence[int], factor: float) -> TriMesh:
    """Cartes ``keep`` (indices dans ``cards``), agrandies de ``factor`` autour du centre de leur boîte."""
    parts: List[TriMesh] = []
    for k in sorted(keep):
        part = submesh(mesh, cards[k])
        if factor != 1.0:
            lo, hi = part.bounds()
            c = ((lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0, (lo[2] + hi[2]) / 2.0)
            part.positions = [(c[0] + (x - c[0]) * factor, c[1] + (y - c[1]) * factor, c[2] + (z - c[2]) * factor) for x, y, z in part.positions]
        parts.append(part)
    return join(parts)


def _prune_shells(mesh: TriMesh, target: int) -> TriMesh:
    """Retire les plus petites coquilles (aire croissante, puis indice) jusqu'à ``target``
    triangles, en gardant toujours la plus grande."""
    comps = mesh.components()
    if len(comps) <= 1 or mesh.triangle_count <= target:
        return mesh
    areas = [sum(mesh.tri_area(t) for t in comp) for comp in comps]
    biggest = max(range(len(comps)), key=lambda i: (areas[i], -i))
    order = sorted((i for i in range(len(comps)) if i != biggest), key=lambda i: (areas[i], i))
    dropped: Set[int] = set()
    count = mesh.triangle_count
    for i in order:
        if count <= target:
            break
        dropped.add(i)
        count -= len(comps[i])
    keep = sorted(t for i, comp in enumerate(comps) if i not in dropped for t in comp)
    return submesh(mesh, keep)


def build_vegetation_lods(
    mesh: TriMesh,
    atlas: frozenset,
    ratios: Sequence[float],
    screen_heights: Sequence[float],
    tolerance: float,
    max_levels: int,
) -> List[DecimationResult]:
    """Chaîne de la végétation : sous-ensembles de cartes agrandies + bois décimé puis élagué."""
    base = mesh.triangle_count
    out = [DecimationResult(mesh, base, 0, 0.0, "target")]
    lo, hi = mesh.bounds()
    size = max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2])
    atlas_tris = [t for t in range(len(mesh.tris)) if mesh.mats[t] in atlas]
    cards = atlas_cards(mesh, atlas_tris)
    wood = submesh(mesh, [t for t in range(len(mesh.tris)) if mesh.mats[t] not in atlas])
    order = _card_order(len(cards))
    wood_base = wood.triangle_count
    for level in range(1, min(len(ratios), max_levels)):
        ratio = ratios[level]
        cap = lod_cap(base, ratio, tolerance)
        kept = max(1, int(math.floor(len(cards) * ratio + 0.5))) if cards else 0
        factor = min(MAX_CARD_SCALE, math.sqrt(len(cards) / kept)) if kept else 1.0
        leaves = _scaled_cards(mesh, cards, order[:kept], factor)
        wood_target = max(1, int(math.floor(wood_base * ratio + 0.5))) if wood_base else 0
        res = decimate(wood, wood_target, lod_max_error(size, level, screen_heights) * LOD_ERROR_RELAX) if wood_base else DecimationResult(wood, 0, 0, 0.0, "target")
        trimmed = _prune_shells(res.mesh, max(wood_target, cap - leaves.triangle_count))
        lod = join([trimmed, leaves])
        if lod.triangle_count > cap:
            break
        stopped = res.stopped_by if trimmed.triangle_count == res.mesh.triangle_count else "pruned"
        out.append(DecimationResult(lod, int(math.floor(base * ratio + 0.5)), res.collapses, res.max_error, stopped))
        wood = trimmed
    return out


def build_lods(
    mesh: TriMesh,
    ratios: Sequence[float],
    screen_heights: Sequence[float],
    *,
    tolerance: float = 1.25,
    category: Optional[str] = None,
    materials: Sequence[str] = (),
    max_levels: Optional[int] = None,
) -> List[DecimationResult]:
    """Chaîne de LOD stricte : LOD0 = ``mesh`` ; chaque niveau suivant sous son plafond, sinon la
    chaîne s'arrête (voir l'en-tête du module). ``max_levels`` borne le nombre de niveaux maillés."""
    from .normalize import atlas_slots

    limit = len(ratios) if max_levels is None else max(1, min(len(ratios), max_levels))
    if category in VEGETATION_CATEGORIES:
        return build_vegetation_lods(mesh, atlas_slots(materials), ratios, screen_heights, tolerance, limit)
    lo, hi = mesh.bounds()
    size = max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2])
    base = mesh.triangle_count
    out = [DecimationResult(mesh, base, 0, 0.0, "target")]
    for level in range(1, limit):
        target = max(1, int(math.floor(base * ratios[level] + 0.5)))
        err = lod_max_error(size, level, screen_heights)
        cap = lod_cap(base, ratios[level], tolerance)
        res = decimate(out[-1].mesh, target, err)
        if res.mesh.triangle_count > cap:
            more = decimate(res.mesh, cap, err * LOD_ERROR_RELAX)
            res = DecimationResult(more.mesh, target, res.collapses + more.collapses, max(res.max_error, more.max_error), "relaxed" if more.mesh.triangle_count <= cap else more.stopped_by)
        if res.mesh.triangle_count > cap:
            break
        out.append(res)
    return out


# =====================================================================================
# proxy
# =====================================================================================

#: Couleurs de secours (RVB linéaire) par famille de classe PBR (premier segment du slug).
FAMILY_COLORS: Dict[str, Tuple[float, float, float]] = {
    "wood": (0.33, 0.21, 0.12),
    "bark": (0.17, 0.12, 0.08),
    "timber": (0.33, 0.21, 0.12),
    "stone": (0.45, 0.43, 0.40),
    "rock": (0.42, 0.40, 0.37),
    "brick": (0.42, 0.16, 0.10),
    "plaster": (0.78, 0.74, 0.66),
    "concrete": (0.55, 0.54, 0.52),
    "metal": (0.30, 0.30, 0.32),
    "iron": (0.08, 0.08, 0.09),
    "gold": (0.85, 0.62, 0.20),
    "glass": (0.60, 0.70, 0.75),
    "foliage": (0.10, 0.24, 0.05),
    "leaves": (0.10, 0.24, 0.05),
    "grass": (0.16, 0.32, 0.07),
    "plant": (0.12, 0.28, 0.06),
    "moss": (0.14, 0.26, 0.06),
    "thatch": (0.55, 0.43, 0.20),
    "roof": (0.36, 0.18, 0.12),
    "tile": (0.40, 0.20, 0.13),
    "fabric": (0.50, 0.40, 0.32),
    "cloth": (0.50, 0.40, 0.32),
    "ground": (0.30, 0.24, 0.16),
    "soil": (0.28, 0.20, 0.13),
    "sand": (0.70, 0.62, 0.45),
    "snow": (0.90, 0.92, 0.95),
    "water": (0.10, 0.25, 0.35),
    "emissive": (1.00, 0.72, 0.36),
    "light": (1.00, 0.72, 0.36),
}
DEFAULT_COLOR = (0.50, 0.50, 0.50)

#: Familles dont la teinte peut varier par instance (végétation).
TINTABLE_FAMILIES = frozenset({"foliage", "leaves", "grass", "plant", "moss"})


def family_color(pbr_class: str) -> Tuple[float, float, float]:
    return FAMILY_COLORS.get(pbr_family(pbr_class), DEFAULT_COLOR)


_FIT_TOLERANCE = 1e-6


def fit_primitive(points: Sequence[Vec3]) -> Tuple[str, Vec3, Vec3]:
    """(primitive, taille, centre) de la plus petite primitive contenant tous les points.

    Toutes sont centrées sur la boîte englobante ; cylindre et cône à section circulaire
    (diamètre size.x = size.z, axe Y), cône pointe vers +Y, ellipsoïde homothétique de la boîte,
    prisme à faîtage parallèle à Z."""
    xs = [q[0] for q in points]
    ys = [q[1] for q in points]
    zs = [q[2] for q in points]
    x0, x1, y0, y1, z0, z1 = min(xs), max(xs), min(ys), max(ys), min(zs), max(zs)
    cx, cy, cz = (x0 + x1) / 2.0, (y0 + y1) / 2.0, (z0 + z1) / 2.0
    hx, hy, hz = max((x1 - x0) / 2.0, 1e-4), max((y1 - y0) / 2.0, 1e-4), max((z1 - z0) / 2.0, 1e-4)
    h = 2.0 * hy
    center = (cx, cy, cz)
    options: List[Tuple[float, str, Vec3]] = [(8.0 * hx * hy * hz, "box", (2.0 * hx, 2.0 * hy, 2.0 * hz))]
    radial = [math.hypot(q[0] - cx, q[2] - cz) for q in points]
    r = max(radial)
    if r > 0.0:
        options.append((math.pi * r * r * h, "cylinder", (2.0 * r, h, 2.0 * r)))
    # cône : à la hauteur y, rayon admis r_c × (y1 − y) / h
    rc = 0.0
    cone_ok = True
    for q, rad in zip(points, radial):
        room = (y1 - q[1]) / h
        if room <= _FIT_TOLERANCE:
            if rad > 1e-4:
                cone_ok = False
                break
            continue
        rc = max(rc, rad / room)
    if cone_ok and rc > 0.0:
        options.append((math.pi * rc * rc * h / 3.0, "cone", (2.0 * rc, h, 2.0 * rc)))
    k = max(math.sqrt(((q[0] - cx) / hx) ** 2 + ((q[1] - cy) / hy) ** 2 + ((q[2] - cz) / hz) ** 2) for q in points)
    options.append((4.0 / 3.0 * math.pi * k ** 3 * hx * hy * hz, "sphere", (2.0 * k * hx, 2.0 * k * hy, 2.0 * k * hz)))
    # prisme : à la hauteur y, demi-largeur admise w × (y1 − y) / h
    w = 0.0
    prism_ok = True
    for q in points:
        room = (y1 - q[1]) / h
        dx = abs(q[0] - cx)
        if room <= _FIT_TOLERANCE:
            if dx > 1e-4:
                prism_ok = False
                break
            continue
        w = max(w, dx / room)
    if prism_ok and w > 0.0:
        options.append((2.0 * w * h * 2.0 * hz / 2.0, "prism", (2.0 * w, h, 2.0 * hz)))
    options.sort(key=lambda o: o[0])  # tri stable : à volume égal, l'ordre ci-dessus départage
    _, prim, size = options[0]
    return prim, size, center


def proxies(mesh: TriMesh, materials: Sequence[str]) -> List[Dict[str, Any]]:
    """Formes proxy (``ProxyShape``), au plus ``MAX_PROXIES``."""
    comps = mesh.components()
    groups: List[Tuple[int, List[int]]] = []  # (emplacement dominant, triangles)
    if len(comps) <= MAX_PROXIES:
        for comp in comps:
            counts: Dict[int, int] = {}
            for t in comp:
                counts[mesh.mats[t]] = counts.get(mesh.mats[t], 0) + 1
            slot = min(counts, key=lambda m: (-counts[m], m))
            groups.append((slot, comp))
    else:
        by_slot: Dict[int, List[int]] = {}
        for t, m in enumerate(mesh.mats):
            by_slot.setdefault(m, []).append(t)
        groups = [(m, by_slot[m]) for m in sorted(by_slot)]
    out: List[Dict[str, Any]] = []
    for slot, ts in groups[:MAX_PROXIES]:
        pts = [mesh.positions[v] for v in sorted({v for t in ts for v in mesh.tris[t]})]
        prim, size, center = fit_primitive(pts)
        out.append({"primitive": prim, "size": list(size), "offset": list(center), "color": list(family_color(materials[slot]))})
    return out


# =====================================================================================
# enveloppe convexe (quickhull glouton, arrêt anticipé)
# =====================================================================================


@dataclass
class Hull:
    positions: List[Vec3]
    tris: List[Tri]
    volume: float
    exact: bool  # True si l'enveloppe complète a été atteinte (aucun point au-delà de la tolérance)


def convex_hull(points: Sequence[Vec3], max_vertices: int = HULL_MAX_VERTICES, tolerance: float = HULL_TOLERANCE_M) -> Optional[Hull]:
    """Enveloppe convexe intérieure à ``tolerance`` près (ou bornée à ``max_vertices``) ;
    None si les points sont coplanaires (pas de volume)."""
    pts = list(points)
    if len(pts) < 4:
        return None
    span = max(max(p[k] for p in pts) - min(p[k] for p in pts) for k in range(3))
    eps = 1e-9 * (span + 1.0)

    def sub(a: Vec3, b: Vec3) -> Vec3:
        return (a[0] - b[0], a[1] - b[1], a[2] - b[2])

    def cross(a: Vec3, b: Vec3) -> Vec3:
        return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])

    def dot(a: Vec3, b: Vec3) -> float:
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

    # tétraèdre initial
    ext = []
    for k in range(3):
        ext.append(min(range(len(pts)), key=lambda i: (pts[i][k], i)))
        ext.append(max(range(len(pts)), key=lambda i: (pts[i][k], -i)))
    best = (-1.0, 0, 0)
    for i in ext:
        for j in ext:
            d = dot(sub(pts[i], pts[j]), sub(pts[i], pts[j]))
            if d > best[0]:
                best = (d, i, j)
    if best[0] <= eps * eps:
        return None
    i0, i1 = best[1], best[2]
    line = sub(pts[i1], pts[i0])
    i2, d2 = -1, eps
    for i, p in enumerate(pts):
        d = math.sqrt(dot(cross(line, sub(p, pts[i0])), cross(line, sub(p, pts[i0])))) / math.sqrt(dot(line, line))
        if d > d2:
            i2, d2 = i, d
    if i2 < 0:
        return None
    nrm = cross(sub(pts[i1], pts[i0]), sub(pts[i2], pts[i0]))
    nl = math.sqrt(dot(nrm, nrm))
    i3, d3 = -1, eps
    for i, p in enumerate(pts):
        d = abs(dot(nrm, sub(p, pts[i0]))) / nl
        if d > d3:
            i3, d3 = i, d
    if i3 < 0:
        return None

    faces: Dict[int, Dict[str, Any]] = {}
    edge_owner: Dict[Tuple[int, int], int] = {}
    use: Dict[int, int] = {}
    next_id = [0]

    def make_face(a: int, b: int, c: int) -> int:
        n = cross(sub(pts[b], pts[a]), sub(pts[c], pts[a]))
        ln = math.sqrt(dot(n, n))
        n = (n[0] / ln, n[1] / ln, n[2] / ln) if ln > 0.0 else (0.0, 0.0, 0.0)
        fid = next_id[0]
        next_id[0] += 1
        faces[fid] = {"v": (a, b, c), "n": n, "d": dot(n, pts[a]), "out": [], "far": -1, "fd": 0.0}
        for e in ((a, b), (b, c), (c, a)):
            edge_owner[e] = fid
        for v in (a, b, c):
            use[v] = use.get(v, 0) + 1
        return fid

    def kill_face(fid: int) -> None:
        a, b, c = faces[fid]["v"]
        for e in ((a, b), (b, c), (c, a)):
            if edge_owner.get(e) == fid:
                del edge_owner[e]
        for v in (a, b, c):
            use[v] -= 1
            if use[v] == 0:
                del use[v]
        del faces[fid]

    def dist(fid: int, p: Vec3) -> float:
        f = faces[fid]
        return dot(f["n"], p) - f["d"]

    simplex = (i0, i1, i2, i3)
    centroid = tuple(sum(pts[i][k] for i in simplex) / 4.0 for k in range(3))
    for a, b, c in ((i0, i1, i2), (i0, i2, i3), (i0, i3, i1), (i1, i3, i2)):
        n = cross(sub(pts[b], pts[a]), sub(pts[c], pts[a]))
        if dot(n, sub(centroid, pts[a])) > 0.0:  # type: ignore[arg-type]
            b, c = c, b
        make_face(a, b, c)

    def assign(candidates: Sequence[int], new_faces: Sequence[int]) -> None:
        for i in candidates:
            p = pts[i]
            best_f, best_d = -1, eps
            for fid in new_faces:
                d = dist(fid, p)
                if d > best_d:
                    best_f, best_d = fid, d
            if best_f >= 0:
                f = faces[best_f]
                f["out"].append(i)
                if best_d > f["fd"]:
                    f["fd"], f["far"] = best_d, i

    others = [i for i in range(len(pts)) if i not in simplex]
    assign(others, sorted(faces))
    heap = [(-f["fd"], fid) for fid, f in faces.items() if f["out"]]
    heapq.heapify(heap)
    exact = True
    while heap:
        neg, fid = heapq.heappop(heap)
        f = faces.get(fid)
        if f is None or not f["out"] or -neg != f["fd"]:
            continue
        if f["fd"] <= tolerance:
            exact = False  # points restants à moins de la tolérance : enveloppe intérieure assumée
            break
        if len(use) >= max_vertices:
            exact = False
            break
        eye = f["far"]
        p = pts[eye]
        visible = []
        stack = [fid]
        seen = {fid}
        while stack:
            g = stack.pop()
            visible.append(g)
            a, b, c = faces[g]["v"]
            for x, y in ((a, b), (b, c), (c, a)):
                h = edge_owner.get((y, x))
                if h is not None and h not in seen and dist(h, p) > eps:
                    seen.add(h)
                    stack.append(h)
        vis = set(visible)
        horizon: List[Tuple[int, int]] = []
        for g in sorted(visible):
            a, b, c = faces[g]["v"]
            for x, y in ((a, b), (b, c), (c, a)):
                h = edge_owner.get((y, x))
                if h is None or h not in vis:
                    horizon.append((x, y))
        orphans: List[int] = []
        for g in sorted(visible):
            orphans.extend(i for i in faces[g]["out"] if i != eye)
            kill_face(g)
        new_faces = [make_face(x, y, eye) for x, y in horizon]
        assign(orphans, new_faces)
        for g in new_faces:
            if faces[g]["out"]:
                heapq.heappush(heap, (-faces[g]["fd"], g))
    else:
        exact = True
    used = sorted(use)
    remap = {old: new for new, old in enumerate(used)}
    hull_tris = [tuple(remap[v] for v in faces[fid]["v"]) for fid in sorted(faces)]
    positions = [pts[i] for i in used]
    vol = 0.0
    for a, b, c in hull_tris:
        vol += dot(positions[a], cross(positions[b], positions[c]))
    return Hull(positions, hull_tris, vol / 6.0, exact)  # type: ignore[arg-type]


# =====================================================================================
# collision
# =====================================================================================


@dataclass
class CollisionPlan:
    type: str  # "none" | "box" | "capsule" | "convex" | "trimesh"
    mesh: Optional[TriMesh]
    reason: str
    hull_vertices: int = 0


def plan_collision(category: str, mesh: TriMesh, closed: bool, last_lod: TriMesh) -> CollisionPlan:
    if category in ("vegetation_ground", "vegetation_bush"):
        return CollisionPlan("none", None, "végétation traversable")
    if category == "vegetation_tree":
        return CollisionPlan("capsule", None, "tronc : capsule de l'emprise sur toute la hauteur")
    lo, hi = mesh.bounds()
    box_volume = (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2])
    hull = convex_hull(mesh.positions)
    if hull is None or hull.volume <= 0.0 or box_volume <= 0.0:
        return CollisionPlan("box", None, "géométrie sans volume : boîte englobante")
    if hull.volume >= BOX_FILL_RATIO * box_volume:
        return CollisionPlan("box", None, f"l'enveloppe remplit {hull.volume / box_volume:.0%} de la boîte", len(hull.positions))
    volume = mesh.signed_volume() if closed else 0.0
    if closed and volume > 0.0 and hull.volume > CONCAVE_RATIO * volume:
        return CollisionPlan("trimesh", last_lod, f"objet concave (enveloppe = {hull.volume / volume:.1f} × volume) : maillage du dernier LOD", len(hull.positions))
    hull_mesh = TriMesh(list(hull.positions), list(hull.tris), [0] * len(hull.tris), [False] * len(hull.tris))
    return CollisionPlan("convex", hull_mesh, f"enveloppe convexe de {len(hull.positions)} sommets", len(hull.positions))


__all__ = [
    "CollisionPlan",
    "DecimationResult",
    "FAMILY_COLORS",
    "Hull",
    "TINTABLE_FAMILIES",
    "build_lods",
    "convex_hull",
    "decimate",
    "family_color",
    "fit_primitive",
    "lod_max_error",
    "pbr_family",
    "build_vegetation_lods",
    "join",
    "lod_cap",
    "submesh",
    "plan_collision",
    "proxies",
]
