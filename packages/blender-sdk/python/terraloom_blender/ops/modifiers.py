"""Opérations pures qui transforment une partie existante.

Chacune fournit ``execute`` (sur le maillage réel) et ``count`` (effectifs EXACTS du résultat
à partir de ceux de l'entrée) : le validateur prévoit ainsi le budget de triangles d'un
programme entier sans rien construire au-delà des primitives.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

from . import mathutil as mu
from .context import ExecContext
from .core import MAX_COORD_M, GeometryError
from .mesh import Counts, Face, Mesh, Vec3
from .noise import Fbm3, derive_seed
from .schema import Boolean, Enum, Field, Number, OpSpec, PartName, ScaleField, Vec

TARGET_FIELD = Field("target", PartName(), "partie à modifier")
PIVOT_FIELD = Field("pivot", Vec(3), "centre de la rotation et de l'échelle, en m", (0.0, 0.0, 0.0))
_AXIS = {"x": 0, "y": 1, "z": 2}


def _same(values: Dict[str, Any], c: Counts) -> Counts:
    return c


# =====================================================================================
# transform / copy
# =====================================================================================


def transform_matrix(values: Dict[str, Any]) -> mu.Affine:
    linear = mu.compose(mu.rotation_euler_deg(values["rotateDeg"]), mu.scaling(values["scale"]))
    return mu.compose(mu.translation(values["translate"]), mu.about_pivot(linear, values["pivot"]))


def exec_transform(values: Dict[str, Any], ctx: ExecContext) -> None:
    m = transform_matrix(values)
    if m != mu.IDENTITY:
        ctx.replace(values["target"], ctx.part(values["target"]).transformed(m))


def exec_copy(values: Dict[str, Any], ctx: ExecContext) -> None:
    ctx.add(values["id"], ctx.part(values["source"]).copy())


# =====================================================================================
# array / mirror
# =====================================================================================


def array_step(values: Dict[str, Any]) -> mu.Affine:
    return mu.compose(mu.translation(values["offset"]), mu.about_pivot(mu.rotation_euler_deg(values["rotateDeg"]), values["pivot"]))


def precheck_array(values: Dict[str, Any]) -> None:
    if all(c == 0.0 for c in values["offset"]) and all(c == 0.0 for c in values["rotateDeg"]):
        raise GeometryError(
            "array : ni décalage (offset) ni rotation (rotateDeg) : toutes les copies seraient superposées.",
            code="geometry.array_no_motion",
        )


def exec_array(values: Dict[str, Any], ctx: ExecContext) -> None:
    precheck_array(values)
    base = ctx.part(values["target"])
    step = array_step(values)
    out = base.copy()
    m = mu.IDENTITY
    for _ in range(1, values["count"]):
        m = mu.compose(step, m)
        out.extend(base.transformed(m))
    ctx.replace(values["target"], out)


def mirror_matrix(values: Dict[str, Any]) -> mu.Affine:
    axis = _AXIS[values["axis"]]
    s = [1.0, 1.0, 1.0]
    s[axis] = -1.0
    t = [0.0, 0.0, 0.0]
    t[axis] = 2.0 * values["offset"]
    # x' = 2·offset − x sur l'axe choisi
    return mu.compose(mu.translation(t), mu.scaling(s))


def exec_mirror(values: Dict[str, Any], ctx: ExecContext) -> None:
    base = ctx.part(values["target"])
    out = base.copy()
    out.extend(base.transformed(mirror_matrix(values)))
    ctx.replace(values["target"], out)


# =====================================================================================
# subdivide
# =====================================================================================


def subdivide_once(mesh: Mesh, smooth: bool) -> Mesh:
    """Une passe de subdivision : chaque n-gone devient n quadrangles.

    ``smooth`` = règles de Catmull–Clark (bords et arêtes non variétés : règles de bord, les
    sommets non variétés restent fixes) ; sinon subdivision linéaire, qui conserve la forme
    exacte. Ordre des nouveaux sommets : anciens, puis milieux d'arêtes dans l'ordre de
    première rencontre, puis centres de faces — entièrement déterminé par l'entrée.
    """
    verts = mesh.verts
    faces = mesh.faces
    nv = len(verts)
    face_pts: List[Vec3] = []
    for f in faces:
        sx = sy = sz = 0.0
        for i in f:
            p = verts[i]
            sx += p[0]
            sy += p[1]
            sz += p[2]
        k = float(len(f))
        face_pts.append((sx / k, sy / k, sz / k))
    edge_index: Dict[Tuple[int, int], int] = {}
    edge_faces: List[List[int]] = []
    edge_ends: List[Tuple[int, int]] = []
    for fi, f in enumerate(faces):
        n = len(f)
        for k in range(n):
            a, b = f[k], f[(k + 1) % n]
            key = (a, b) if a < b else (b, a)
            ei = edge_index.get(key)
            if ei is None:
                ei = len(edge_ends)
                edge_index[key] = ei
                edge_ends.append(key)
                edge_faces.append([])
            edge_faces[ei].append(fi)
    edge_pts: List[Vec3] = []
    for ei, (a, b) in enumerate(edge_ends):
        mid = mu.lerp(verts[a], verts[b], 0.5)
        adj = edge_faces[ei]
        if smooth and len(adj) == 2:
            f0, f1 = face_pts[adj[0]], face_pts[adj[1]]
            edge_pts.append(
                (
                    (verts[a][0] + verts[b][0] + f0[0] + f1[0]) / 4.0,
                    (verts[a][1] + verts[b][1] + f0[1] + f1[1]) / 4.0,
                    (verts[a][2] + verts[b][2] + f0[2] + f1[2]) / 4.0,
                )
            )
        else:
            edge_pts.append(mid)
    if smooth:
        # incidences par sommet, dans l'ordre des arêtes et des faces (déterministe)
        v_faces: List[List[int]] = [[] for _ in range(nv)]
        for fi, f in enumerate(faces):
            for i in f:
                v_faces[i].append(fi)
        v_edges: List[List[int]] = [[] for _ in range(nv)]
        for ei, (a, b) in enumerate(edge_ends):
            v_edges[a].append(ei)
            v_edges[b].append(ei)
        new_verts: List[Vec3] = []
        for vi in range(nv):
            p = verts[vi]
            inc = v_edges[vi]
            boundary = [ei for ei in inc if len(edge_faces[ei]) == 1]
            nonmanifold = any(len(edge_faces[ei]) > 2 for ei in inc)
            if not inc or nonmanifold or (boundary and len(boundary) != 2):
                new_verts.append(p)
                continue
            if boundary:
                a_end = [e for e in edge_ends[boundary[0]] if e != vi][0]
                b_end = [e for e in edge_ends[boundary[1]] if e != vi][0]
                qa, qb = verts[a_end], verts[b_end]
                new_verts.append(
                    (
                        (6.0 * p[0] + qa[0] + qb[0]) / 8.0,
                        (6.0 * p[1] + qa[1] + qb[1]) / 8.0,
                        (6.0 * p[2] + qa[2] + qb[2]) / 8.0,
                    )
                )
                continue
            n = float(len(v_faces[vi]))
            fx = fy = fz = 0.0
            for fi in v_faces[vi]:
                q = face_pts[fi]
                fx += q[0]
                fy += q[1]
                fz += q[2]
            rx = ry = rz = 0.0
            for ei in inc:
                a, b = edge_ends[ei]
                rx += (verts[a][0] + verts[b][0]) / 2.0
                ry += (verts[a][1] + verts[b][1]) / 2.0
                rz += (verts[a][2] + verts[b][2]) / 2.0
            ne = float(len(inc))
            fx, fy, fz = fx / n, fy / n, fz / n
            rx, ry, rz = rx / ne, ry / ne, rz / ne
            new_verts.append(
                (
                    (fx + 2.0 * rx + (n - 3.0) * p[0]) / n,
                    (fy + 2.0 * ry + (n - 3.0) * p[1]) / n,
                    (fz + 2.0 * rz + (n - 3.0) * p[2]) / n,
                )
            )
    else:
        new_verts = list(verts)
    base_e = nv
    base_f = nv + len(edge_ends)
    out_verts = new_verts + edge_pts + face_pts
    out_faces: List[Face] = []
    out_mats: List[int] = []
    out_smooth: List[bool] = []
    for fi, f in enumerate(faces):
        n = len(f)
        center = base_f + fi
        for k in range(n):
            a, b, prev = f[k], f[(k + 1) % n], f[(k - 1) % n]
            e_next = base_e + edge_index[(a, b) if a < b else (b, a)]
            e_prev = base_e + edge_index[(prev, a) if prev < a else (a, prev)]
            out_faces.append((a, e_next, center, e_prev))
            out_mats.append(mesh.mats[fi])
            out_smooth.append(mesh.smooth[fi])
    return Mesh(out_verts, out_faces, out_mats, out_smooth)


def exec_subdivide(values: Dict[str, Any], ctx: ExecContext) -> None:
    m = ctx.part(values["target"])
    for _ in range(values["levels"]):
        m = subdivide_once(m, values["smooth"])
    ctx.replace(values["target"], m)


def count_subdivide(values: Dict[str, Any], c: Counts) -> Counts:
    v, e, f, k = c
    for _ in range(values["levels"]):
        v, e, f, k = v + e + f, 2 * e + k, k, 4 * k
    return Counts(v, e, f, k)


# =====================================================================================
# displace
# =====================================================================================


def displacement_seed(seed: int, target: str, nth: int) -> int:
    """Sous-graine d'un déplacement : stable si l'on insère des opérations sans rapport."""
    return derive_seed(seed, f"displace:{target}:{nth}")


def exec_displace(values: Dict[str, Any], ctx: ExecContext) -> None:
    target = values["target"]
    nth = ctx.displacements.get(target, 0)
    ctx.displacements[target] = nth + 1
    mesh = ctx.part(target)
    fbm = Fbm3(displacement_seed(ctx.seed, target, nth), values["frequency"], values["octaves"], values["gain"])
    amp = values["amplitude"]
    direction = values["direction"]
    if direction == "normal":
        normals = mesh.vertex_normals()
    else:
        axis = [0.0, 0.0, 0.0]
        axis[_AXIS[direction]] = 1.0
        normals = [tuple(axis)] * len(mesh.verts)  # type: ignore[list-item]
    verts = []
    for p, n in zip(mesh.verts, normals):
        d = amp * fbm.sample(p)
        verts.append((p[0] + n[0] * d, p[1] + n[1] * d, p[2] + n[2] * d))
    ctx.replace(target, Mesh(verts, list(mesh.faces), list(mesh.mats), list(mesh.smooth)))


# =====================================================================================
# spécifications
# =====================================================================================

MODIFIER_OPS: List[OpSpec] = [
    OpSpec(
        "transform",
        "modify",
        "déplace, tourne et/ou met à l'échelle une partie (échelle, puis rotation autour de pivot, puis translation)",
        [
            TARGET_FIELD,
            Field("translate", Vec(3), "translation en m", (0.0, 0.0, 0.0)),
            Field("rotateDeg", Vec(3, -3600.0, 3600.0, what="rotation"), "rotation Euler XYZ en degrés (axes fixes)", (0.0, 0.0, 0.0)),
            Field("scale", ScaleField(), "échelle (nombre ou [sx, sy, sz] ; négatif = miroir)", (1.0, 1.0, 1.0)),
            PIVOT_FIELD,
        ],
        execute=exec_transform,
        count=_same,
    ),
    OpSpec(
        "copy",
        "create",
        "duplique une partie sous un nouveau nom (à transformer ensuite)",
        [
            Field("id", PartName(), "nom unique de la nouvelle partie"),
            Field("source", PartName(), "partie à dupliquer"),
        ],
        execute=exec_copy,
        count=_same,
    ),
    OpSpec(
        "array",
        "modify",
        "réseau : count exemplaires de la partie, chacun décalé de offset et tourné de rotateDeg (autour de pivot) par rapport au précédent ; rotateDeg [0, 360/count, 0] donne un réseau circulaire",
        [
            TARGET_FIELD,
            Field("count", Number(2, 64, integer=True), "nombre total d'exemplaires (original compris)"),
            Field("offset", Vec(3), "décalage entre deux exemplaires consécutifs, en m", (0.0, 0.0, 0.0)),
            Field("rotateDeg", Vec(3, -360.0, 360.0, what="rotation"), "rotation entre deux exemplaires consécutifs, en degrés", (0.0, 0.0, 0.0)),
            PIVOT_FIELD,
        ],
        execute=exec_array,
        count=lambda v, c: c.times(v["count"]),
        extra={"precheck": precheck_array},
    ),
    OpSpec(
        "mirror",
        "modify",
        "ajoute le symétrique de la partie par rapport au plan axe = offset (la partie d'origine est conservée)",
        [
            TARGET_FIELD,
            Field("axis", Enum(("x", "y", "z")), "axe normal au plan de symétrie"),
            Field("offset", Number(-MAX_COORD_M, MAX_COORD_M), "position du plan sur cet axe, en m", 0.0),
        ],
        execute=exec_mirror,
        count=lambda v, c: c.times(2),
    ),
    OpSpec(
        "subdivide",
        "modify",
        "subdivise chaque face (un n-gone devient n quadrangles) ; smooth = arrondi de Catmull–Clark, sinon forme inchangée (à combiner avec displace)",
        [
            TARGET_FIELD,
            Field("levels", Number(1, 3, integer=True), "nombre de passes (×4 faces par passe environ)", 1),
            Field("smooth", Boolean(), "arrondir (Catmull–Clark) au lieu de seulement découper", False),
        ],
        execute=exec_subdivide,
        count=count_subdivide,
    ),
    OpSpec(
        "displace",
        "modify",
        "déplace chaque sommet par un bruit fractal déterministe (graine de la recette) : rochers, écorce, terre",
        [
            TARGET_FIELD,
            Field("amplitude", Number(0.0, 10.0, exclusive_min=True), "déplacement maximal en m"),
            Field("frequency", Number(0.0, 100.0, exclusive_min=True), "fréquence du bruit en cycles par mètre (grand = détails fins)"),
            Field("octaves", Number(1, 6, integer=True), "couches de détail du bruit", 3),
            Field("gain", Number(0.0, 1.0), "atténuation d'une couche à la suivante", 0.5),
            Field("direction", Enum(("normal", "x", "y", "z")), "le long de la normale ou d'un axe", "normal"),
        ],
        execute=exec_displace,
        count=_same,
    ),
]

#: L'opération ``copy`` lit ``source`` (et non ``target``) : utilisé par le validateur.
SOURCE_FIELD_OF: Dict[str, str] = {"copy": "source"}


def input_part(op_name: str, values: Dict[str, Any]) -> Optional[str]:
    key = SOURCE_FIELD_OF.get(op_name, "target")
    v = values.get(key)
    return v if isinstance(v, str) else None
