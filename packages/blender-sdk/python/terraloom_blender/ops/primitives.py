"""Primitives du programme de formes et constructeurs géométriques partagés.

Chaque primitive est construite CENTRÉE sur l'origine (centre de sa boîte englobante, axe
de révolution = +Y), puis placée par les champs communs : ``scale``, puis ``rotateDeg``
(Euler XYZ, axes fixes), puis ``at`` (position du centre). Les faces sont orientées vers
l'extérieur ; toutes les primitives sauf ``plane`` sont des solides fermés.

Les points d'un anneau de révolution sont p(θ) = (r·cos θ, y, −r·sin θ), θ croissant : sens
direct autour de +Y. Les angles multiples de 90° sont exacts.
"""

from __future__ import annotations

from typing import Any, Dict, List, Sequence, Tuple

from . import mathutil as mu
from .context import ExecContext
from .core import MAX_SEGMENTS, MAX_SIZE_M, MIN_SIZE_M, GeometryError
from .mesh import Face, Mesh, Vec3
from .schema import Enum, Field, Number, OpSpec, PartName, PositiveVec, ScaleField, Slug, Vec

# =====================================================================================
# champs communs aux opérations de création
# =====================================================================================

ID_FIELD = Field("id", PartName(), "nom unique de la nouvelle partie (ex. « seat », « leg_fl »)")

PLACEMENT_FIELDS: List[Field] = [
    Field("material", Slug(96, "classe PBR", "« wood.planks », « stone.masonry »"), "classe PBR de l'emplacement matériau (ex. « wood.planks ») ; 4 classes au plus par asset"),
    Field("at", Vec(3), "position du centre de la forme, en m (repère de l'asset : +Y en haut, façade vers −Z)", (0.0, 0.0, 0.0)),
    Field("rotateDeg", Vec(3, -3600.0, 3600.0, what="rotation"), "rotation Euler en degrés autour de X, puis Y, puis Z (axes fixes)", (0.0, 0.0, 0.0)),
    Field("scale", ScaleField(), "échelle appliquée avant la rotation (nombre ou [sx, sy, sz])", (1.0, 1.0, 1.0)),
    Field("shading", Enum(("auto", "flat", "smooth")), "lissage des normales : auto = surfaces courbes lisses, faces planes nettes", "auto"),
]


def segments_field(name: str, doc: str, default: int, minimum: int = 3, maximum: int = MAX_SEGMENTS) -> Field:
    return Field(name, Number(minimum, maximum, integer=True), doc, default)


def place(mesh: Mesh, values: Dict[str, Any], ctx: ExecContext) -> Mesh:
    """Applique matériau, lissage et placement (échelle, rotation, translation)."""
    mesh.set_material(ctx.material_index(values["material"]))
    if values["shading"] == "flat":
        mesh.set_smooth(False)
    elif values["shading"] == "smooth":
        mesh.set_smooth(True)
    m = mu.trs(values["at"], values["rotateDeg"], values["scale"])
    return mesh if m == mu.IDENTITY else mesh.transformed(m)


def create_op(name: str, doc: str, shape_fields: List[Field], builder: Any) -> OpSpec:
    """Fabrique une opération de création : ``builder(values) -> Mesh`` centré à l'origine."""

    def execute(values: Dict[str, Any], ctx: ExecContext) -> None:
        ctx.add(values["id"], place(builder(values), values, ctx))

    return OpSpec(name, "create", doc, [ID_FIELD] + shape_fields + PLACEMENT_FIELDS, execute=execute)


# =====================================================================================
# constructeurs partagés (aussi utilisés par profiles.py)
# =====================================================================================


def ring_angles(n: int) -> List[Tuple[float, float]]:
    return [mu.cos_sin_deg(360.0 * j / n) for j in range(n)]


def revolve_profile(
    profile: Sequence[Tuple[float, float]],
    segments: int,
    *,
    closed: bool = False,
    side_smooth: bool = True,
) -> Mesh:
    """Révolution d'un profil (r, y) autour de +Y.

    Préconditions (vérifiées par l'appelant) : le polygone fermé (profil + retour par l'axe,
    ou profil seul si ``closed``) est simple et parcouru dans le sens direct dans le plan
    (r, y) ; seules les extrémités d'un profil ouvert peuvent être sur l'axe (r = 0).
    Les extrémités hors de l'axe reçoivent un disque de fermeture (n-gone plan).
    """
    n = segments
    angles = ring_angles(n)
    verts: List[Vec3] = []
    index: List[Any] = []  # par point du profil : indice du pôle (int) ou liste d'indices de l'anneau
    for r, y in profile:
        if r == 0.0:
            index.append(len(verts))
            verts.append((0.0, y, 0.0))
        else:
            ring = []
            for c, s in angles:
                ring.append(len(verts))
                verts.append((r * c, y, -r * s if s != 0.0 else 0.0))
            index.append(ring)
    faces: List[Face] = []
    smooth: List[bool] = []
    k = len(profile)
    seg_count = k if closed else k - 1
    for i in range(seg_count):
        a, b = index[i], index[(i + 1) % k]
        for j in range(n):
            j1 = (j + 1) % n
            if isinstance(a, int):
                faces.append((a, b[j1], b[j]))
            elif isinstance(b, int):
                faces.append((a[j], a[j1], b))
            else:
                faces.append((a[j], a[j1], b[j1], b[j]))
            smooth.append(side_smooth)
    if not closed:
        first, last = index[0], index[-1]
        if not isinstance(first, int):
            faces.append(tuple(reversed(first)))
            smooth.append(False)
        if not isinstance(last, int):
            faces.append(tuple(last))
            smooth.append(False)
    return Mesh(verts, faces, None, smooth)


def extrude_polygon(profile: Sequence[Tuple[float, float]], depth: float, *, smooth: bool = False) -> Mesh:
    """Extrusion d'un polygone simple du plan XY (sens direct) le long de Z, centrée en z = 0."""
    k = len(profile)
    hz = depth / 2.0
    verts: List[Vec3] = [(x, y, -hz) for x, y in profile] + [(x, y, hz) for x, y in profile]
    faces: List[Face] = [tuple(range(k, 2 * k)), tuple(reversed(range(k)))]
    sm: List[bool] = [False, False]
    for i in range(k):
        i1 = (i + 1) % k
        faces.append((i, i1, k + i1, k + i))
        sm.append(smooth)
    return Mesh(verts, faces, None, sm)


# =====================================================================================
# primitives
# =====================================================================================


def build_box(v: Dict[str, Any]) -> Mesh:
    hx, hy, hz = v["size"][0] / 2.0, v["size"][1] / 2.0, v["size"][2] / 2.0
    verts: List[Vec3] = [
        (-hx, -hy, -hz), (hx, -hy, -hz), (hx, hy, -hz), (-hx, hy, -hz),
        (-hx, -hy, hz), (hx, -hy, hz), (hx, hy, hz), (-hx, hy, hz),
    ]
    faces: List[Face] = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (3, 7, 6, 2), (0, 4, 7, 3), (1, 2, 6, 5)]
    return Mesh(verts, faces)


def build_cylinder(v: Dict[str, Any]) -> Mesh:
    r, h = v["radius"], v["height"]
    return revolve_profile([(r, -h / 2.0), (r, h / 2.0)], v["segments"])


def build_cone(v: Dict[str, Any]) -> Mesh:
    rb, rt, h = v["radiusBottom"], v["radiusTop"], v["height"]
    return revolve_profile([(rb, -h / 2.0), (rt, h / 2.0)], v["segments"])


def build_sphere(v: Dict[str, Any]) -> Mesh:
    r, m = v["radius"], v["rings"]
    profile = []
    for k in range(m + 1):
        c, s = mu.cos_sin_deg(180.0 * k / m)
        profile.append((r * s if k not in (0, m) else 0.0, -r * c))
    return revolve_profile(profile, v["segments"])


def build_torus(v: Dict[str, Any]) -> Mesh:
    big, small, sides = v["majorRadius"], v["minorRadius"], v["sides"]
    if small >= big:
        raise GeometryError(
            f"minorRadius ({small}) doit être strictement inférieur à majorRadius ({big}) : sinon le tore se recoupe.",
            code="geometry.torus_self_intersecting",
        )
    profile = []
    for k in range(sides):
        c, s = mu.cos_sin_deg(360.0 * k / sides)
        profile.append((big + small * c, small * s))
    return revolve_profile(profile, v["segments"], closed=True)


def build_prism(v: Dict[str, Any]) -> Mesh:
    hx, hy = v["size"][0] / 2.0, v["size"][1] / 2.0
    return extrude_polygon([(-hx, -hy), (hx, -hy), (0.0, hy)], v["size"][2])


def build_plane(v: Dict[str, Any]) -> Mesh:
    hx, hz = v["size"][0] / 2.0, v["size"][1] / 2.0
    return Mesh([(-hx, 0.0, -hz), (-hx, 0.0, hz), (hx, 0.0, hz), (hx, 0.0, -hz)], [(0, 1, 2, 3)])


_R = Number(MIN_SIZE_M, MAX_SIZE_M)

PRIMITIVE_OPS: List[OpSpec] = [
    create_op(
        "box",
        "pavé droit centré sur « at »",
        [Field("size", PositiveVec(), "dimensions [largeur X, hauteur Y, profondeur Z] en m")],
        build_box,
    ),
    create_op(
        "cylinder",
        "cylindre d'axe Y, fermé aux deux bouts",
        [
            Field("radius", _R, "rayon en m"),
            Field("height", _R, "hauteur en m (le long de Y)"),
            segments_field("segments", "nombre de côtés", 16),
        ],
        build_cylinder,
    ),
    create_op(
        "cone",
        "cône ou tronc de cône d'axe Y (pointe vers +Y si radiusTop = 0)",
        [
            Field("radiusBottom", _R, "rayon de la base en m"),
            Field("radiusTop", Number(0.0, MAX_SIZE_M), "rayon du sommet en m (0 = pointe)", 0.0),
            Field("height", _R, "hauteur en m"),
            segments_field("segments", "nombre de côtés", 16),
        ],
        build_cone,
    ),
    create_op(
        "sphere",
        "sphère UV (pôles sur l'axe Y) ; une échelle non uniforme donne un ellipsoïde",
        [
            Field("radius", _R, "rayon en m"),
            segments_field("segments", "méridiens", 16),
            segments_field("rings", "parallèles (bandes du pôle sud au pôle nord)", 8, minimum=2, maximum=64),
        ],
        build_sphere,
    ),
    create_op(
        "torus",
        "tore d'axe Y (anneau, cerclage de tonneau)",
        [
            Field("majorRadius", _R, "rayon du cercle central en m"),
            Field("minorRadius", _R, "rayon du tube en m (< majorRadius)"),
            segments_field("segments", "subdivisions autour de l'axe Y", 24),
            segments_field("sides", "côtés du tube", 12, maximum=64),
        ],
        build_torus,
    ),
    create_op(
        "prism",
        "prisme triangulaire (toit à deux pans) : base size[0] × size[2], faîtage parallèle à Z à la hauteur size[1]",
        [Field("size", PositiveVec(), "dimensions [largeur X, hauteur Y, longueur Z] en m")],
        build_prism,
    ),
    create_op(
        "plane",
        "rectangle horizontal d'épaisseur nulle, normale +Y (surface OUVERTE : carte de feuillage, enseigne)",
        [Field("size", PositiveVec(2, labels=("x", "z")), "dimensions [X, Z] en m")],
        build_plane,
    ),
]
