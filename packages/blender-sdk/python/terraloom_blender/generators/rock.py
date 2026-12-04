"""Générateur ``geo.rock`` : rocher paramétrique (niveau A d'ARCHITECTURE.md §2.1).

Le LLM du contributeur ne donne que des dimensions et des curseurs 0..1 ; la forme vient de
la graine. Construction, entièrement en Python pur (identique dans et hors de Blender) :

  1. sphère géodésique de classe I (icosaèdre dont chaque face est découpée en f² triangles,
     sommets partagés entre faces) : surface fermée, variété, aux triangles presque égaux ;
  2. chaque sommet de direction u est placé à la distance r(u) d'une fonction RADIALE
     strictement positive, ce qui garde la surface étoilée par rapport au centre :
       - taille de facettes : minimum lissé (polynomial) de la sphère unité et de plans de
         coupe tirés de la graine — un polyèdre convexe ciselé quand ``angularity`` vaut 1,
         un galet quand elle vaut 0 ;
       - relief : bruit fractal de gradient sur la sphère (``roughness``) et strates
         inclinées en dents de scie (``strata``) ;
       - assise : plan de coupe horizontal sous le centre (``flatBase``), appliqué APRÈS le
         bruit pour rester plat ;
  3. contrôle d'injectivité : aucun triangle ne doit se retourner vu du centre ; sinon
     l'amplitude du relief est divisée par deux (au plus cinq fois) ;
  4. mise à l'échelle par axe : la boîte englobante vaut EXACTEMENT largeur × hauteur ×
     profondeur, base en Y = 0, centrée en X et Z ;
  5. mousse (``moss``) : les faces tournées vers le ciel, modulées par un bruit, passent dans
     un second emplacement matériau.

Les décisions (plans, couches de bruit, mousse) ne reposent que sur des additions, produits,
divisions, racines carrées et ``floor`` : mêmes valeurs sur toute machine IEEE 754.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Sequence, Tuple

from ..ops import mathutil as mu
from ..ops.core import GeometryError, Issue, ProgramInvalid, errors_only
from ..ops.mesh import Face, Mesh, Vec3
from ..ops.noise import Fbm3, Rng, derive_seed
from .params import Param, params_schema as _schema, read_params, reference_lines

GENERATOR_ID = "geo.rock"
GENERATOR_VERSION = 1
TITLE = "Rocher paramétrique"
DESCRIPTION = (
    "Galet, rocher ou bloc ciselé : sphère géodésique déformée par une fonction radiale (plans de "
    "coupe, bruit fractal, strates, assise plate), boîte englobante aux dimensions exactes, mousse facultative."
)
CATEGORY = "rock"

MATERIAL_ROCK = "ground.rock"
MATERIAL_MOSS = "foliage.moss"

#: Fréquence géodésique par niveau de détail : 20 f² triangles (500, 1 280, 2 420, 3 920),
#: toujours sous le budget de la catégorie (``ASSET_STANDARD.maxTriangles.rock`` = 12 000 depuis les contrats 2.6.0).
FREQUENCY_BY_DETAIL = (5, 8, 11, 14)
#: Rapport maximal entre la plus grande et la plus petite dimension.
MAX_ASPECT = 12.0
#: Tentatives d'atténuation du relief si un triangle se retourne.
MAX_RELIEF_RETRIES = 5

PARAMS: Tuple[Param, ...] = (
    Param("widthM", 0.1, 20.0, 1.6, "largeur (axe X) de la boîte englobante, en m"),
    Param("heightM", 0.05, 12.0, 0.9, "hauteur (axe Y) de la boîte englobante, en m"),
    Param("depthM", 0.1, 20.0, 1.2, "profondeur (axe Z) de la boîte englobante, en m"),
    Param("angularity", 0.0, 1.0, 0.55, "0 = galet arrondi, 1 = bloc ciselé à facettes vives"),
    Param("roughness", 0.0, 1.0, 0.35, "relief de surface (bosses, creux)"),
    Param("flatBase", 0.0, 1.0, 0.35, "aplatissement de l'assise (0 = rond dessous, 1 = posé à plat)"),
    Param("strata", 0.0, 1.0, 0.0, "strates sédimentaires inclinées (0 = aucune)"),
    Param("moss", 0.0, 1.0, 0.0, "mousse sur les faces tournées vers le ciel (second matériau ; 0 = aucune)"),
    Param("detail", 1, 4, 3, "finesse du maillage : 500, 1 280, 2 420 ou 3 920 triangles", integer=True),
)


# =====================================================================================
# paramètres
# =====================================================================================


def params_schema() -> Dict[str, Any]:
    return _schema(
        "geo.rock v1",
        "Rocher : dimensions exactes de la boîte englobante (m) et curseurs de forme 0..1 ; la graine de la recette choisit la forme.",
        PARAMS,
    )


def analyze(params: Any) -> Tuple[Dict[str, Any], List[Issue]]:
    values, issues = read_params(params, PARAMS)
    if not errors_only(issues):
        dims = (values["widthM"], values["heightM"], values["depthM"])
        ratio = max(dims) / min(dims)
        if ratio > MAX_ASPECT:
            issues.append(
                Issue(
                    "params",
                    "rock.aspect",
                    f"params : la plus grande dimension vaut {ratio:.1f} fois la plus petite (au plus {MAX_ASPECT:g}) ; "
                    "un rocher plus élancé se modélise avec le programme de formes.",
                )
            )
    return values, issues


def validate(params: Any) -> List[Issue]:
    return analyze(params)[1]


def reference_text() -> str:
    lines = [
        f"Générateur {GENERATOR_ID} v{GENERATOR_VERSION} — {TITLE} (catégorie {CATEGORY}). Tous les paramètres sont facultatifs :",
        *reference_lines(PARAMS),
        f"La boîte englobante vaut exactement widthM × heightM × depthM (rapport des dimensions ≤ {MAX_ASPECT:g}). "
        "La graine change la forme à paramètres égaux. "
        f"Emplacements matériau : {MATERIAL_ROCK}, plus {MATERIAL_MOSS} si moss > 0.",
    ]
    return "\n".join(lines)


# =====================================================================================
# sphère géodésique
# =====================================================================================


def icosahedron() -> Tuple[List[Vec3], List[Face]]:
    """Icosaèdre régulier inscrit dans la sphère unité, faces orientées vers l'extérieur."""
    phi = (1.0 + math.sqrt(5.0)) / 2.0
    raw = [
        (-1.0, phi, 0.0), (1.0, phi, 0.0), (-1.0, -phi, 0.0), (1.0, -phi, 0.0),
        (0.0, -1.0, phi), (0.0, 1.0, phi), (0.0, -1.0, -phi), (0.0, 1.0, -phi),
        (phi, 0.0, -1.0), (phi, 0.0, 1.0), (-phi, 0.0, -1.0), (-phi, 0.0, 1.0),
    ]
    verts = [mu.normalize(v) for v in raw]
    faces: List[Face] = [
        (0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11),
        (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8),
        (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9),
        (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1),
    ]
    out: List[Face] = []
    for a, b, c in faces:
        n = mu.cross(mu.sub(verts[b], verts[a]), mu.sub(verts[c], verts[a]))
        centroid = mu.add(mu.add(verts[a], verts[b]), verts[c])
        out.append((a, b, c) if mu.dot(n, centroid) > 0.0 else (a, c, b))
    return verts, out


def geodesic_sphere(frequency: int) -> Tuple[List[Vec3], List[Face]]:
    """Sphère géodésique de classe I : 10 f² + 2 sommets unitaires, 20 f² triangles.

    Un point d'une face (A, B, C) a des poids entiers (wA, wB, wC) de somme f ; sa clé est
    l'ensemble trié des couples (sommet de l'icosaèdre, poids non nul) : un point d'arête ou
    de coin a la même clé dans toutes les faces qui le partagent, et n'est calculé qu'une fois.
    """
    f = int(frequency)
    base, faces = icosahedron()
    verts: List[Vec3] = []
    index: Dict[Tuple[Tuple[int, int], ...], int] = {}

    def vertex(a: int, b: int, c: int, wa: int, wb: int, wc: int) -> int:
        key = tuple(sorted((v, w) for v, w in ((a, wa), (b, wb), (c, wc)) if w > 0))
        found = index.get(key)
        if found is not None:
            return found
        p = (0.0, 0.0, 0.0)
        for v, w in key:
            p = mu.add(p, mu.scale(base[v], float(w)))
        index[key] = len(verts)
        verts.append(mu.normalize(p))
        return index[key]

    tris: List[Face] = []
    for a, b, c in faces:
        grid: Dict[Tuple[int, int], int] = {}
        for i in range(f + 1):
            for j in range(f + 1 - i):
                grid[(i, j)] = vertex(a, b, c, f - i - j, i, j)
        for i in range(f):
            for j in range(f - i):
                tris.append((grid[(i, j)], grid[(i + 1, j)], grid[(i, j + 1)]))
                if i + j < f - 1:
                    tris.append((grid[(i + 1, j)], grid[(i + 1, j + 1)], grid[(i, j + 1)]))
    return verts, tris


# =====================================================================================
# fonction radiale
# =====================================================================================


def smooth_min(a: float, b: float, k: float) -> float:
    """Minimum lissé polynomial (raccord C¹ de largeur k) ; min exact si k ≤ 0."""
    if k <= 0.0:
        return a if a < b else b
    h = k - abs(a - b)
    if h <= 0.0:
        return a if a < b else b
    h /= k
    return (a if a < b else b) - h * h * k * 0.25


def _random_unit(rng: Rng) -> Vec3:
    while True:
        v = (2.0 * rng.next() - 1.0, 2.0 * rng.next() - 1.0, 2.0 * rng.next() - 1.0)
        d2 = mu.dot(v, v)
        if 1e-4 < d2 <= 1.0:
            return mu.normalize(v)


def _saw(x: float) -> float:
    """Dent de scie symétrique (triangle) de période 1, valeurs dans [0, 1]."""
    return abs(2.0 * (x - math.floor(x)) - 1.0)


class RockShape:
    """Fonction radiale r(u) d'un rocher, tirée de la graine et des paramètres."""

    def __init__(self, values: Dict[str, Any], seed: int, frequency: int) -> None:
        ang = values["angularity"]
        rng = Rng(derive_seed(seed, "rock:planes"))
        count = 5 + rng.below(4) + int(6.0 * ang + 0.5)
        self.planes: List[Tuple[Vec3, float]] = []
        for _ in range(count):
            n = _random_unit(rng)
            d = 1.0 - ang * (0.12 + 0.3 * rng.next())
            self.planes.append((n, d))
        self.k_facets = 0.01 + 0.25 * (1.0 - ang) * (1.0 - ang)
        self.base_d = 1.0 - 0.65 * values["flatBase"]
        self.k_base = 0.03
        self.amplitude = 0.03 + 0.17 * values["roughness"]
        octaves = 1
        freq = 1.3
        while freq * 2.0 <= 0.35 * frequency and octaves < 5:
            freq *= 2.0
            octaves += 1
        self.noise = Fbm3(derive_seed(seed, "rock:noise"), 1.3, octaves, 0.5)
        srng = Rng(derive_seed(seed, "rock:strata"))
        self.strata = 0.06 * values["strata"]
        self.strata_axis = mu.normalize((0.35 * (2.0 * srng.next() - 1.0), 1.0, 0.35 * (2.0 * srng.next() - 1.0)))
        self.strata_bands = 3.0 + 4.0 * srng.next()
        self.strata_phase = srng.next()

    def radius(self, u: Vec3, relief: float) -> float:
        r = 1.0
        for n, d in self.planes:
            c = n[0] * u[0] + n[1] * u[1] + n[2] * u[2]
            if c > 1e-9:
                r = smooth_min(r, d / c, self.k_facets)
        bump = self.amplitude * self.noise.sample(u)
        if self.strata > 0.0:
            s = self.strata_axis
            h = s[0] * u[0] + s[1] * u[1] + s[2] * u[2]
            bump += self.strata * (_saw(h * self.strata_bands + self.strata_phase) - 0.5)
        r *= 1.0 + relief * bump
        if u[1] < -1e-9:
            r = smooth_min(r, self.base_d / -u[1], self.k_base)
        return r


def _flipped(verts: Sequence[Vec3], tris: Sequence[Face]) -> int:
    """Triangles retournés vu du centre (la surface étoilée doit les voir tous de face)."""
    bad = 0
    for a, b, c in tris:
        pa, pb, pc = verts[a], verts[b], verts[c]
        n = mu.cross(mu.sub(pb, pa), mu.sub(pc, pa))
        if mu.dot(n, mu.add(mu.add(pa, pb), pc)) <= 0.0:
            bad += 1
    return bad


# =====================================================================================
# construction
# =====================================================================================


def build(params: Any, seed: int, backend: Any) -> Any:
    """Construit le rocher (Python pur : ``backend`` n'est pas utilisé)."""
    from .shape_program import BuildResult  # import différé : évite un cycle avec le registre

    values, issues = analyze(params)
    if errors_only(issues):
        raise ProgramInvalid(issues)
    f = FREQUENCY_BY_DETAIL[values["detail"] - 1]
    dirs, tris = geodesic_sphere(f)
    shape = RockShape(values, seed, f)
    relief = 1.0
    warnings: List[Issue] = []
    unit: List[Vec3] = []
    for attempt in range(MAX_RELIEF_RETRIES + 1):
        unit = [mu.scale(u, shape.radius(u, relief)) for u in dirs]
        if not _flipped(unit, tris):
            break
        relief = 0.0 if attempt == MAX_RELIEF_RETRIES - 1 else relief * 0.5
    else:  # pragma: no cover - un polyèdre convexe lissé, sans relief, est toujours étoilé
        raise GeometryError("rocher : surface non étoilée même sans relief.", code="geometry.rock_folded")
    if relief < 1.0:
        warnings.append(
            Issue(
                "params.roughness",
                "rock.relief_reduced",
                f"params.roughness : relief ramené à {relief:.0%} de la valeur demandée pour qu'aucune face ne se retourne.",
                "warning",
            )
        )

    # boîte englobante exacte : largeur × hauteur × profondeur, base en Y = 0, centrée en X et Z
    lo = [min(p[k] for p in unit) for k in range(3)]
    hi = [max(p[k] for p in unit) for k in range(3)]
    dims = (values["widthM"], values["heightM"], values["depthM"])
    scale = [dims[k] / (hi[k] - lo[k]) for k in range(3)]
    center = ((lo[0] + hi[0]) / 2.0, lo[1], (lo[2] + hi[2]) / 2.0)
    verts: List[Vec3] = [
        ((p[0] - center[0]) * scale[0], (p[1] - center[1]) * scale[1], (p[2] - center[2]) * scale[2]) for p in unit
    ]

    mats = [0] * len(tris)
    materials = [MATERIAL_ROCK]
    if values["moss"] > 0.0:
        mesh = Mesh(verts, list(tris))
        moss_noise = Fbm3(derive_seed(seed, "rock:moss"), 3.0 / max(dims), 2, 0.5)
        threshold = 1.0 - 0.6 * values["moss"]
        mossy = 0
        for i, (a, b, c) in enumerate(tris):
            n = mesh.face_newell(i)
            ln = mu.length(n)
            if ln <= 0.0:
                continue
            centroid = mu.scale(mu.add(mu.add(verts[a], verts[b]), verts[c]), 1.0 / 3.0)
            if n[1] / ln - threshold + 0.35 * moss_noise.sample(centroid) > 0.0:
                mats[i] = 1
                mossy += 1
        if mossy:
            materials.append(MATERIAL_MOSS)
        else:
            warnings.append(
                Issue("params.moss", "rock.no_moss", "params.moss : aucune face assez tournée vers le ciel ; le rocher reste sans mousse.", "warning")
            )
    mesh = Mesh(verts, list(tris), mats, [True] * len(tris))
    return BuildResult(mesh, materials, [], 1, 1, warnings, False)


__all__ = [
    "CATEGORY",
    "DESCRIPTION",
    "FREQUENCY_BY_DETAIL",
    "GENERATOR_ID",
    "GENERATOR_VERSION",
    "MATERIAL_MOSS",
    "MATERIAL_ROCK",
    "PARAMS",
    "RockShape",
    "TITLE",
    "analyze",
    "build",
    "geodesic_sphere",
    "icosahedron",
    "params_schema",
    "reference_text",
    "smooth_min",
    "validate",
]
