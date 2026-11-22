"""Assets d'Unreal construits depuis le plan : textures importées, maillages statiques (LOD,
collisions, Nanite) remplis par ``StaticMeshDescription``.

Maillages : une ``StaticMeshDescription`` par LOD (sommets, instances de sommet avec UV0,
triangles, un groupe de polygones par emplacement nommé), ``BuildFromStaticMeshDescriptions``,
puis réglages de construction (normales et tangentes MikkTSpace recalculées par le moteur, UV en
pleine précision — elles sont en mètres et répétées —, pas d'UV de lightmap : l'éclairage est
dynamique). LOD : ``SetLods`` fixe le nombre de LOD et leurs seuils d'écran
(``auto_compute_lod_screen_size`` faux), puis ``SetLodFromStaticMesh`` remplace chaque LOD
k ≥ 1 par le maillage du paquet, construit dans un maillage temporaire supprimé ensuite.
"""

from __future__ import annotations

import os
import tempfile

from ..core import png
from .compat import call, enum, require, set_props

CM = 100.0
# Nom d'emplacement d'une primitive glTF sans matériau (Unreal refuse un nom vide).
DEFAULT_SLOT = "terraloom.default"


def slot_name(slot: str) -> str:
    return slot or DEFAULT_SLOT


class AssetFactory:
    def __init__(self, ctx, folder: str):
        self.ue = require()
        self.ctx = ctx
        self.folder = folder
        self.tools = self.ue.AssetToolsHelpers.get_asset_tools()
        self.lib = self.ue.EditorAssetLibrary
        self.sm = self.ue.get_editor_subsystem(self.ue.StaticMeshEditorSubsystem) if hasattr(self.ue, "StaticMeshEditorSubsystem") else self.ue.EditorStaticMeshLibrary
        self._tmp = tempfile.mkdtemp(prefix="terraloom-unreal-")
        self.created = []

    def close(self) -> None:
        try:
            for name in os.listdir(self._tmp):
                os.remove(os.path.join(self._tmp, name))
            os.rmdir(self._tmp)
        except OSError:
            pass

    # -----------------------------------------------------------------------------------------
    # textures

    def import_textures(self, items, subfolder: str) -> dict:
        """Importe ``items`` = [(clé, nom d'asset, octets, extension, sorte)] en un seul lot ;
        renvoie {clé: Texture2D}. Sortes : color, emissive (sRGB) ; normal (vert retourné : le
        paquet est en convention OpenGL, Unreal en DirectX) ; orm (masques linéaires, canaux
        R occlusion, G rugosité, B métal comme dans le paquet) ; weights (poids de mélange,
        linéaires, non compressés, bords bloqués)."""
        ue = self.ue
        dest = self.folder + "/" + subfolder
        tasks = []
        for (key, name, data, ext, kind) in items:
            path = os.path.join(self._tmp, name + "." + ext)
            with open(path, "wb") as f:
                f.write(data)
            task = ue.AssetImportTask()
            set_props(task, self.ctx, "AssetImportTask", filename=path, destination_path=dest, destination_name=name,
                      automated=True, replace_existing=True, save=False)
            tasks.append((key, name, kind, task))
        if tasks:
            self.tools.import_asset_tasks([t[3] for t in tasks])
        out = {}
        for (key, name, kind, task) in tasks:
            tex = self.lib.load_asset(dest + "/" + name)
            if tex is None or not isinstance(tex, ue.Texture2D):
                self.ctx.warn("unreal.texture_import_failed", "texture « " + name + " » : import refusé par Unreal ; couleur de secours utilisée", key)
                continue
            self._texture_settings(tex, kind, name)
            out[key] = tex
            self.created.append(dest + "/" + name)
        return out

    def _texture_settings(self, tex, kind: str, label: str) -> None:
        if kind in ("color", "emissive"):
            set_props(tex, self.ctx, label, srgb=True, compression_settings=enum("TextureCompressionSettings.TC_DEFAULT"),
                      lod_group=enum("TextureGroup.TEXTUREGROUP_WORLD"))
        elif kind == "normal":
            set_props(tex, self.ctx, label, srgb=False, compression_settings=enum("TextureCompressionSettings.TC_NORMALMAP"),
                      flip_green_channel=True, lod_group=enum("TextureGroup.TEXTUREGROUP_WORLD_NORMAL_MAP"))
        elif kind == "orm":
            set_props(tex, self.ctx, label, srgb=False, compression_settings=enum("TextureCompressionSettings.TC_MASKS"),
                      lod_group=enum("TextureGroup.TEXTUREGROUP_WORLD"))
        else:  # weights
            set_props(tex, self.ctx, label, srgb=False, compression_settings=enum("TextureCompressionSettings.TC_VECTOR_DISPLACEMENTMAP"),
                      address_x=enum("TextureAddress.TA_CLAMP"), address_y=enum("TextureAddress.TA_CLAMP"),
                      lod_group=enum("TextureGroup.TEXTUREGROUP_TERRAIN_WEIGHTMAP") or enum("TextureGroup.TEXTUREGROUP_WORLD"))

    def default_textures(self) -> dict:
        """Textures neutres des paramètres des matériaux maîtres (une par type d'échantillonneur)."""
        white = png.encode(4, 4, 4, bytes([255, 255, 255, 255]) * 16)
        black = png.encode(4, 4, 4, bytes([0, 0, 0, 255]) * 16)
        flat = png.encode(4, 4, 4, bytes([128, 128, 255, 255]) * 16)
        items = [
            ("white", "T_TerraloomWhite", white, "png", "color"),
            ("black", "T_TerraloomBlack", black, "png", "color"),
            ("white_linear", "T_TerraloomWhiteMasks", white, "png", "orm"),
            ("flat_normal", "T_TerraloomFlatNormal", flat, "png", "normal"),
            ("black_weights", "T_TerraloomBlackWeights", black, "png", "weights"),
        ]
        existing = {}
        missing = []
        for item in items:
            asset = self.lib.load_asset(self.folder + "/Defaults/" + item[1]) if self.lib.does_asset_exist(self.folder + "/Defaults/" + item[1]) else None
            if asset is not None:
                existing[item[0]] = asset
            else:
                missing.append(item)
        existing.update(self.import_textures(missing, "Defaults"))
        return existing

    # -----------------------------------------------------------------------------------------
    # maillages

    def _new_static_mesh(self, folder: str, name: str):
        ue = self.ue
        path = folder + "/" + name
        if self.lib.does_asset_exist(path):
            self.lib.delete_asset(path)
        mesh = None
        try:
            mesh = self.tools.create_asset(name, folder, ue.StaticMesh, None)
        except Exception:  # noqa: BLE001 - fabrique absente : repli ci-dessous
            mesh = None
        if mesh is None:
            # Repli : copie d'un maillage du moteur, dont la géométrie est ensuite remplacée.
            mesh = self.lib.duplicate_asset("/Engine/BasicShapes/Cube", path)
        if mesh is None:
            from ..core.context import TerraloomImportError

            raise TerraloomImportError("unreal.build_failed", "création du maillage statique « " + path + " » impossible")
        self.created.append(path)
        return mesh

    def _description(self, owner, mesh_data, slots):
        ue = self.ue
        desc = ue.StaticMesh.create_static_mesh_description(owner)
        groups = {}
        for slot in slots:
            g = desc.create_polygon_group()
            desc.set_polygon_group_material_slot_name(g, slot_name(slot))
            groups[slot] = g
        n = mesh_data.vertex_count
        call(desc, "reserve_new_vertices", None, "", n)
        call(desc, "reserve_new_vertex_instances", None, "", n)
        call(desc, "reserve_new_triangles", None, "", mesh_data.triangle_count)
        instances = []
        uvs = mesh_data.uvs
        for i, p in enumerate(mesh_data.positions):
            v = desc.create_vertex()
            desc.set_vertex_position(v, ue.Vector(p[0], p[1], p[2]))
            vi = desc.create_vertex_instance(v)
            if uvs is not None:
                desc.set_vertex_instance_uv(vi, ue.Vector2D(uvs[i][0], uvs[i][1]), 0)
            instances.append(vi)
        for sub in mesh_data.submeshes:
            g = groups[sub.slot]
            idx = sub.indices
            for t in range(0, len(idx), 3):
                desc.create_triangle(g, [instances[idx[t]], instances[idx[t + 1]], instances[idx[t + 2]]])
        return desc

    def _static_materials(self, slots, materials):
        ue = self.ue
        out = []
        for slot in slots:
            sm = ue.StaticMaterial()
            set_props(sm, self.ctx, "StaticMaterial", material_interface=materials.get(slot), material_slot_name=slot_name(slot),
                      imported_material_slot_name=slot_name(slot))
            out.append(sm)
        return out

    def _build_settings(self, mesh, lod_count: int) -> None:
        for lod in range(lod_count):
            settings = call(self.sm, "get_lod_build_settings", self.ctx, "StaticMeshEditorSubsystem", mesh, lod)
            if settings is None:
                return
            set_props(settings, self.ctx, "MeshBuildSettings", recompute_normals=True, recompute_tangents=True, use_mikk_t_space=True,
                      use_full_precision_u_vs=True, generate_lightmap_u_vs=False, remove_degenerates=True)
            call(self.sm, "set_lod_build_settings", self.ctx, "StaticMeshEditorSubsystem", mesh, lod, settings)

    def static_mesh(self, folder: str, name: str, lods, slots, materials, nanite: bool = False):
        """Maillage statique de ``lods`` = [(MeshData, seuil d'écran)] (LOD 0 d'abord), un
        emplacement par nom de ``slots`` (dans cet ordre), matériaux {emplacement: matériau}."""
        mesh = self._new_static_mesh(folder, name)
        set_props(mesh, self.ctx, name, static_materials=self._static_materials(slots, materials))
        desc0 = self._description(mesh, lods[0][0], slots)
        mesh.build_from_static_mesh_descriptions([desc0], False)
        set_props(mesh, self.ctx, name, static_materials=self._static_materials(slots, materials))
        if len(lods) > 1:
            self._set_lods(mesh, folder, name, lods, slots, materials)
        self._build_settings(mesh, len(lods))
        if nanite:
            settings = call(mesh, "get_editor_property", self.ctx, name, "nanite_settings")
            if settings is not None:
                set_props(settings, self.ctx, name + ".nanite_settings", enabled=True)
                set_props(mesh, self.ctx, name, nanite_settings=settings)
        return mesh

    def _set_lods(self, mesh, folder, name, lods, slots, materials) -> None:
        ue = self.ue
        try:
            options = ue.EditorScriptingMeshReductionOptions()
            reductions = []
            for (_, screen) in lods:
                r = ue.EditorScriptingMeshReductionSettings()
                set_props(r, self.ctx, "EditorScriptingMeshReductionSettings", percent_triangles=1.0, screen_size=float(screen))
                reductions.append(r)
            set_props(options, self.ctx, "EditorScriptingMeshReductionOptions", auto_compute_lod_screen_size=False, reduction_settings=reductions)
            self.sm.set_lods(mesh, options)
            for k in range(1, len(lods)):
                tmp_name = name + "_TmpLOD" + str(k)
                tmp = self._new_static_mesh(folder, tmp_name)
                set_props(tmp, self.ctx, tmp_name, static_materials=self._static_materials(slots, materials))
                tmp.build_from_static_mesh_descriptions([self._description(tmp, lods[k][0], slots)], False)
                self.sm.set_lod_from_static_mesh(mesh, k, tmp, 0, True)
                self.lib.delete_asset(folder + "/" + tmp_name)
                self.created.remove(folder + "/" + tmp_name)
        except Exception as e:  # noqa: BLE001 - LOD indisponibles : le LOD 0 seul reste utilisable
            self.ctx.warn("unreal.lod_setup_failed", "« " + name + " » : LOD du paquet non installés (" + str(e) + ") ; LOD 0 seul", name)
            return
        sizes = call(self.sm, "get_lod_screen_sizes", None, "", mesh)
        if sizes is not None:
            expected = [float(s) for (_, s) in lods]
            if len(sizes) != len(expected) or any(abs(float(a) - b) > 1e-4 for a, b in zip(sizes, expected)):
                self.ctx.warn("unreal.lod_setup_failed", "« " + name + " » : seuils d'écran relus " + str([round(float(s), 5) for s in sizes]) + ", attendus " + str([round(s, 5) for s in expected]), name)

    # -----------------------------------------------------------------------------------------
    # collisions

    def collision(self, mesh, asset, collision_mesh=None) -> None:
        """Collision simple ou complexe du maillage d'un asset (``AssetPlan``)."""
        ue = self.ue
        kind = asset.collision_type
        label = asset.name
        try:
            call(self.sm, "remove_collisions", None, "", mesh)
            if kind == "none":
                return
            if kind == "box":
                self.sm.add_simple_collisions(mesh, ue.ScriptingCollisionShapeType.BOX)
            elif kind == "capsule":
                self.sm.add_simple_collisions(mesh, ue.ScriptingCollisionShapeType.CAPSULE)
                self._adjust_capsule(mesh, asset)
            elif kind == "convex":
                self.sm.set_convex_decomposition_collisions(mesh, 1, 32, 100000)
            else:  # trimesh : collision complexe utilisée comme simple
                self.complex_as_simple(mesh, label)
                if collision_mesh is not None:
                    set_props(mesh, self.ctx, label, complex_collision_mesh=collision_mesh)
        except Exception as e:  # noqa: BLE001
            self.ctx.warn("unreal.collision_setup_failed", "« " + label + " » : collision « " + kind + " » non créée (" + str(e) + ")", label)

    def complex_as_simple(self, mesh, label: str) -> None:
        ue = self.ue
        body = mesh.get_editor_property("body_setup")
        if body is None:
            # Pas encore de BodySetup : une collision simple temporaire le crée.
            self.sm.add_simple_collisions(mesh, ue.ScriptingCollisionShapeType.BOX)
            self.sm.remove_collisions(mesh)
            body = mesh.get_editor_property("body_setup")
        if body is None:
            raise RuntimeError("BodySetup absent")
        set_props(body, self.ctx, label + ".body_setup", collision_trace_flag=ue.CollisionTraceFlag.CTF_USE_COMPLEX_AS_SIMPLE)

    def _adjust_capsule(self, mesh, asset) -> None:
        """Rayon du contrat (10 % de la plus petite largeur, comme Godot et Unity) au lieu de la
        capsule englobante calculée par le moteur ; axe vertical (Z), centre de la boîte."""
        ue = self.ue
        try:
            body = mesh.get_editor_property("body_setup")
            geom = body.get_editor_property("agg_geom")
            elems = list(geom.get_editor_property("sphyl_elems"))
            if len(elems) != 1:
                raise RuntimeError(str(len(elems)) + " capsules")
            e = elems[0]
            e.set_editor_property("center", ue.Vector(*asset.center))
            e.set_editor_property("rotation", ue.Rotator(roll=0.0, pitch=0.0, yaw=0.0))
            e.set_editor_property("radius", float(asset.capsule_radius))
            e.set_editor_property("length", float(asset.capsule_length))
            geom.set_editor_property("sphyl_elems", [e])
            body.set_editor_property("agg_geom", geom)
        except Exception as ex:  # noqa: BLE001
            self.ctx.warn("unreal.collision_setup_failed", "« " + asset.name + " » : rayon de capsule du contrat non appliqué (" + str(ex) + ") ; capsule du moteur gardée", asset.name)

    def disable_section(self, mesh, section: int, label: str) -> None:
        """Section sans collision ni ombre (anneau de couture du terrain)."""
        call(self.sm, "enable_section_collision", self.ctx, label, mesh, False, 0, section)
        call(self.sm, "enable_section_cast_shadow", self.ctx, label, mesh, False, 0, section)

    def save(self) -> None:
        self.lib.save_directory(self.folder, only_if_is_dirty=True, recursive=True)
