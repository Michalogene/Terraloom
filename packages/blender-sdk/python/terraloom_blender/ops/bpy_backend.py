"""Noyau Blender : biseau (bmesh), booléen exact (modificateur), construction de la scène.

Importé UNIQUEMENT dans Blender (``import bpy`` échoue ailleurs). Le reste de l'interpréteur
travaille sur le maillage pur de ``mesh.py`` ; ce module fait l'aller-retour vers Blender pour
les deux opérations qui en ont besoin, puis matérialise le résultat final dans la scène.

Repères : l'interpréteur travaille dans le repère de l'asset (Y en haut, façade vers −Z).
Les opérations temporaires (biseau, booléen) ne dépendent pas de l'orientation et
travaillent dans ce repère tel quel ; seule la scène finale est convertie en Z-up de
Blender, par la rotation exacte de +90° autour de X : (x, y, z) -> (x, −z, y). L'exportateur
glTF (C9) applique la rotation inverse : le GLB retrouve exactement le repère de l'asset.

Aucun identifiant d'énumération n'est supposé : chacun est lu dans ``bl_rna`` avant usage,
et une valeur absente lève une ``BackendError`` explicite (version de Blender incompatible).
"""

from __future__ import annotations

import json
import math
from typing import Any, Dict, List, Sequence, Tuple

import bmesh  # type: ignore[import-not-found]
import bpy  # type: ignore[import-not-found]

from .core import BackendError
from .mesh import Mesh, Vec3

_BOOLEAN_OPERATIONS = {"difference": "DIFFERENCE", "union": "UNION", "intersect": "INTERSECT"}
#: Rotation asset (Y-up) -> Blender (Z-up) : +90° autour de X, quaternion [x, y, z, w].
_HALF = math.sqrt(0.5)
Q_ASSET_TO_BLENDER = (_HALF, 0.0, 0.0, _HALF)


def blender_version() -> str:
    v = bpy.app.version
    return f"{v[0]}.{v[1]}.{v[2]}"


def to_blender(p: Sequence[float]) -> Vec3:
    return (p[0], -p[2], p[1])


def _enum_items(owner: Any, prop: str) -> List[str]:
    props = owner.bl_rna.properties
    if prop not in props:
        return []
    return [item.identifier for item in props[prop].enum_items]


def _require_enum(owner: Any, prop: str, value: str) -> None:
    items = _enum_items(owner, prop)
    if value not in items:
        raise BackendError(
            f"Blender {blender_version()} : la propriété {prop} n'accepte pas {value} (valeurs : {', '.join(items) or 'aucune'}).",
            code="backend.unsupported",
        )


# =====================================================================================
# conversions Mesh <-> Blender
# =====================================================================================


def write_mesh(me: Any, mesh: Mesh, *, convert: bool) -> None:
    verts = [to_blender(p) for p in mesh.verts] if convert else [tuple(p) for p in mesh.verts]
    me.from_pydata(verts, [], [list(f) for f in mesh.faces])
    if mesh.faces:
        me.polygons.foreach_set("material_index", list(mesh.mats))
        me.polygons.foreach_set("use_smooth", [bool(s) for s in mesh.smooth])
    me.update()


def _compact(verts: List[Vec3], faces: List[Tuple[int, ...]]) -> Tuple[List[Vec3], List[Tuple[int, ...]]]:
    """Retire les sommets qu'aucune face n'utilise (l'ordre des autres est conservé)."""
    used = sorted({i for f in faces for i in f})
    if len(used) == len(verts):
        return verts, faces
    remap = {old: new for new, old in enumerate(used)}
    return [verts[i] for i in used], [tuple(remap[i] for i in f) for f in faces]


def read_mesh(me: Any) -> Mesh:
    n = len(me.vertices)
    co = [0.0] * (3 * n)
    me.vertices.foreach_get("co", co)
    verts: List[Vec3] = [(co[3 * i], co[3 * i + 1], co[3 * i + 2]) for i in range(n)]
    faces = [tuple(p.vertices) for p in me.polygons]
    m = len(faces)
    mats = [0] * m
    smooth = [False] * m
    if m:
        me.polygons.foreach_get("material_index", mats)
        me.polygons.foreach_get("use_smooth", smooth)
    verts, faces = _compact(verts, faces)
    return Mesh(verts, faces, [int(x) for x in mats], [bool(x) for x in smooth])


def _bmesh_from(mesh: Mesh) -> Any:
    bm = bmesh.new()
    bv = [bm.verts.new(p) for p in mesh.verts]
    for i, f in enumerate(mesh.faces):
        try:
            face = bm.faces.new([bv[k] for k in f])
        except ValueError as e:  # face en double
            bm.free()
            raise BackendError(f"bmesh refuse la face {i} : {e}", code="backend.mesh") from e
        face.material_index = mesh.mats[i]
        face.smooth = mesh.smooth[i]
    # les faces créées par bm.faces.new n'ont pas encore de normale : le biseau et
    # calc_face_angle en dépendent
    bm.normal_update()
    return bm


def _mesh_from_bmesh(bm: Any) -> Mesh:
    bm.verts.index_update()
    verts: List[Vec3] = [(v.co.x, v.co.y, v.co.z) for v in bm.verts]
    faces = [tuple(v.index for v in f.verts) for f in bm.faces]
    mats = [f.material_index for f in bm.faces]
    smooth = [bool(f.smooth) for f in bm.faces]
    verts, faces = _compact(verts, faces)
    return Mesh(verts, faces, mats, smooth)


# =====================================================================================
# noyau
# =====================================================================================


class BlenderBackend:
    name = "blender"

    def __init__(self) -> None:
        self._dummy: List[Any] = []

    # ---------------------------------------------------------------- biseau

    def bevel(self, mesh: Mesh, width: float, segments: int, angle_deg: float) -> Mesh:
        bm = _bmesh_from(mesh)
        try:
            threshold = math.radians(angle_deg) - 1e-9
            edges = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) >= threshold]
            if not edges:
                return mesh.copy()
            try:
                bmesh.ops.bevel(
                    bm,
                    geom=edges,
                    offset=width,
                    offset_type="OFFSET",
                    segments=segments,
                    profile=0.5,
                    affect="EDGES",
                    clamp_overlap=True,
                )
            except (TypeError, ValueError) as e:
                raise BackendError(f"bmesh.ops.bevel a échoué sous Blender {blender_version()} : {e}", code="backend.bevel") from e
            return _mesh_from_bmesh(bm)
        finally:
            bm.free()

    # ---------------------------------------------------------------- booléen exact

    def _materials(self, count: int) -> List[Any]:
        while len(self._dummy) < count:
            self._dummy.append(bpy.data.materials.new(f"tl_tmp_slot_{len(self._dummy)}"))
        return self._dummy[:count]

    def _temp_object(self, name: str, mesh: Mesh, mats: List[Any]) -> Any:
        me = bpy.data.meshes.new(name)
        write_mesh(me, mesh, convert=False)
        for m in mats:
            me.materials.append(m)
        obj = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(obj)
        return obj

    def boolean(self, target: Mesh, cutter: Mesh, operation: str, material_count: int) -> Mesh:
        mats = self._materials(max(1, material_count))
        a = self._temp_object("tl_bool_target", target, mats)
        b = self._temp_object("tl_bool_cutter", cutter, mats)
        try:
            mod = a.modifiers.new(name="tl_boolean", type="BOOLEAN")
            _require_enum(mod, "operation", _BOOLEAN_OPERATIONS[operation])
            mod.operation = _BOOLEAN_OPERATIONS[operation]
            _require_enum(mod, "solver", "EXACT")
            mod.solver = "EXACT"
            mod.object = b
            props = mod.bl_rna.properties
            if "material_mode" in props:
                # faces de coupe : même indice d'emplacement que dans le cutter (tables identiques)
                _require_enum(mod, "material_mode", "INDEX")
                mod.material_mode = "INDEX"
            if "use_self" in props:
                mod.use_self = False
            if "use_hole_tolerant" in props:
                mod.use_hole_tolerant = False
            depsgraph = bpy.context.evaluated_depsgraph_get()
            evaluated = a.evaluated_get(depsgraph)
            me = evaluated.to_mesh()
            try:
                result = read_mesh(me)
            finally:
                evaluated.to_mesh_clear()
        finally:
            for obj in (a, b):
                data = obj.data
                bpy.data.objects.remove(obj, do_unlink=True)
                bpy.data.meshes.remove(data, do_unlink=True)
        return result

    def release(self) -> None:
        """Supprime les matériaux temporaires (la scène finale n'en garde aucune trace)."""
        for m in self._dummy:
            bpy.data.materials.remove(m, do_unlink=True)
        self._dummy = []


# =====================================================================================
# scène
# =====================================================================================


def reset_scene() -> None:
    """Fichier vide, unités métriques, échelle 1 : rien de l'environnement ne fuit dans l'asset."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    units = bpy.context.scene.unit_settings
    _require_enum(units, "system", "METRIC")
    units.system = "METRIC"
    units.scale_length = 1.0


def _quat_mul(a: Sequence[float], b: Sequence[float]) -> Tuple[float, float, float, float]:
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    )


def build_scene(mesh: Mesh, materials: Sequence[str], sockets: Sequence[Dict[str, Any]], meta: Dict[str, Any]) -> Any:
    """Matérialise l'asset : un objet maillé « asset » + un repère vide par socket (enfant)."""
    scene = bpy.context.scene
    mats = []
    for slot in materials:
        mat = bpy.data.materials.new(slot)
        if mat.name != slot:
            raise BackendError(f"le matériau « {slot} » existe déjà dans la scène (nommé « {mat.name} »).", code="backend.scene")
        mats.append(mat)
    me = bpy.data.meshes.new("asset")
    write_mesh(me, mesh, convert=True)
    for mat in mats:
        me.materials.append(mat)
    obj = bpy.data.objects.new("asset", me)
    scene.collection.objects.link(obj)
    obj["terraloom"] = json.dumps(meta, sort_keys=True, ensure_ascii=False)
    for s in sockets:
        empty = bpy.data.objects.new(f"socket.{s['id']}", None)
        if "ARROWS" in _enum_items(empty, "empty_display_type"):
            empty.empty_display_type = "ARROWS"
        empty.empty_display_size = 0.15
        empty.location = to_blender(s["position"])
        q = _quat_mul(Q_ASSET_TO_BLENDER, s["rotation"])
        empty.rotation_mode = "QUATERNION"
        empty.rotation_quaternion = (q[3], q[0], q[1], q[2])
        empty["terraloom_socket"] = json.dumps(s, sort_keys=True, ensure_ascii=False)
        scene.collection.objects.link(empty)
        empty.parent = obj
    return obj


def build_normalized_scene(asset: Any, meta: Dict[str, Any]) -> Any:
    """Matérialise l'asset NORMALISÉ (C9) : triangles, emplacements, lissage, couche UV « UVMap »
    et un repère vide par socket. Repère Blender Z-up, pivot au centre de la base en Z = 0,
    objet sans aucune transformation (échelle et rotation appliquées au maillage)."""
    scene = bpy.context.scene
    mesh = asset.mesh
    mats = []
    for slot in asset.materials:
        mat = bpy.data.materials.new(slot)
        if mat.name != slot:
            raise BackendError(f"le matériau « {slot} » existe déjà dans la scène (nommé « {mat.name} »).", code="backend.scene")
        mats.append(mat)
    me = bpy.data.meshes.new("asset")
    me.from_pydata([to_blender(p) for p in mesh.positions], [], [list(t) for t in mesh.tris])
    if mesh.tris:
        me.polygons.foreach_set("material_index", list(mesh.mats))
        me.polygons.foreach_set("use_smooth", [bool(s) for s in mesh.smooth])
        layer = me.uv_layers.new(name="UVMap")
        if layer is None:
            raise BackendError("Blender refuse la création de la couche UV.", code="backend.scene")
        flat: List[float] = []
        for tri_uv in asset.uv.uvs:
            for u, v in tri_uv:
                flat.extend((u, v))
        layer.data.foreach_set("uv", flat)
    me.update()
    for mat in mats:
        me.materials.append(mat)
    obj = bpy.data.objects.new("asset", me)
    scene.collection.objects.link(obj)
    obj["terraloom"] = json.dumps(meta, sort_keys=True, ensure_ascii=False)
    for s in asset.sockets:
        empty = bpy.data.objects.new(f"socket.{s['id']}", None)
        if "ARROWS" in _enum_items(empty, "empty_display_type"):
            empty.empty_display_type = "ARROWS"
        empty.empty_display_size = 0.15
        empty.location = to_blender(s["position"])
        q = _quat_mul(Q_ASSET_TO_BLENDER, s["rotation"])
        empty.rotation_mode = "QUATERNION"
        empty.rotation_quaternion = (q[3], q[0], q[1], q[2])
        empty["terraloom_socket"] = json.dumps(s, sort_keys=True, ensure_ascii=False)
        scene.collection.objects.link(empty)
        empty.parent = obj
    bpy.context.view_layer.update()
    return obj


def scene_facts(obj: Any) -> Any:
    """Faits relus pour la porte G1 : échelle d'unité de la scène, écart de la matrice monde de
    l'objet à l'identité (échelle et rotation appliquées), relus dans Blender après construction."""
    from ..validate import SceneFacts

    m = obj.matrix_world
    deviation = 0.0
    for i in range(4):
        for j in range(4):
            deviation = max(deviation, abs(m[i][j] - (1.0 if i == j else 0.0)))
    return SceneFacts(unit_scale=float(bpy.context.scene.unit_settings.scale_length), transform_deviation=deviation, source="blender")


def scene_summary() -> Dict[str, Any]:
    """Relecture de la scène construite (contrôle d'intégration, en repère Blender Z-up)."""
    out: Dict[str, Any] = {"objects": []}
    for obj in sorted(bpy.context.scene.objects, key=lambda o: o.name):
        entry: Dict[str, Any] = {"name": obj.name, "type": obj.type, "parent": obj.parent.name if obj.parent else None}
        if obj.type == "MESH":
            entry["vertices"] = len(obj.data.vertices)
            entry["polygons"] = len(obj.data.polygons)
            entry["materials"] = [m.name for m in obj.data.materials]
        else:
            entry["location"] = [round(c, 6) for c in obj.location]
            entry["rotation"] = [round(c, 6) for c in obj.rotation_quaternion]
        out["objects"].append(entry)
    return out


def save_blend(path: str) -> None:
    bpy.ops.wm.save_as_mainfile(filepath=path, check_existing=False)
