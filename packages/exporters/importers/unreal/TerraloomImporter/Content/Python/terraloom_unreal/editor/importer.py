"""Import d'un World Package dans le niveau ouvert de l'éditeur Unreal.

1. Le plan est calculé par le cœur pur (aucun appel à ``unreal`` : erreurs bloquantes AVANT toute
   création).
2. Les assets sont créés dans ``<destination/dossier>/<id du monde>/`` (textures, matériaux,
   maillages) ; les maîtres partagés dans ``<destination/dossier>/_Shared/``.
3. Les acteurs sont placés dans le niveau, rangés dans le dossier d'acteurs
   ``Terraloom/<id du monde>/…`` et étiquetés ``terraloom``, ``terraloom.world:<id>``,
   ``terraloom.kind:<sorte>``, ``terraloom.id:<id>`` (recherche par
   ``GameplayStatics.GetAllActorsWithTag`` à l'exécution).
4. Un rapport JSON (métadonnées, options, statistiques, durées, avertissements) est écrit dans
   ``<projet>/Saved/Terraloom/<id>/import_report.json``.

Une exception pendant la construction détruit les acteurs créés et supprime les assets créés
(code ``unreal.build_failed``). Le niveau n'est pas enregistré automatiquement.
"""

from __future__ import annotations

import json
import os
import traceback

from ..core import paths
from ..core.context import ImportContext, TerraloomImportError
from ..core.plan import TERRAIN_MATERIAL, WorldPlan
from .assets import AssetFactory
from .compat import call, color8, enum, linear, require, rotator, set_first, set_props, vec
from .materials import MaterialFactory

CM = 100.0


class ImportResult:
    def __init__(self):
        self.ok = False
        self.error_code = ""
        self.error_message = ""
        self.error_path = ""
        self.warnings = []
        self.report_path = ""
        self.actors = []
        self.metadata = {}

    @property
    def error_text(self) -> str:
        return "" if self.ok else self.error_code + " : " + self.error_message + (" (" + self.error_path + ")" if self.error_path else "")


def _saved_dir(ue) -> str:
    try:
        return os.path.abspath(str(ue.Paths.project_saved_dir()))
    except Exception:  # noqa: BLE001
        return os.path.join(os.path.expanduser("~"), ".terraloom")


def import_world(path: str, options=None) -> ImportResult:
    """Importe le paquet ``path`` (dossier, world.json ou archive .tlw) dans le niveau ouvert."""
    result = ImportResult()
    ctx = ImportContext(options)
    try:
        ue = require()
        saved = _saved_dir(ue)
        plan = WorldPlan.from_path(path, ctx, os.path.join(saved, "Terraloom", "cache"))
        builder = WorldBuilder(plan, ctx, saved)
        with ue.ScopedSlowTask(builder.steps(), "Import Terraloom : " + plan.world_id) as task:
            task.make_dialog(True)
            builder.task = task
            try:
                builder.build()
            except Exception as e:  # noqa: BLE001 - tout est défait puis signalé
                builder.rollback()
                if isinstance(e, TerraloomImportError):
                    raise
                raise TerraloomImportError("unreal.build_failed", "construction interrompue : " + str(e) + "\n" + traceback.format_exc()) from None
        result.ok = True
        result.actors = builder.actors
        result.metadata = builder.metadata
        result.report_path = builder.report_path
    except TerraloomImportError as e:
        result.error_code, result.error_message, result.error_path = e.code, e.message, e.field_path
    result.warnings = list(ctx.warnings)
    _log(result)
    return result


def _log(result: ImportResult) -> None:
    try:
        ue = require()
    except TerraloomImportError:
        return
    for w in result.warnings:
        ue.log_warning("[Terraloom] " + str(w))
    if result.ok:
        ue.log("[Terraloom] import terminé : " + str(len(result.actors)) + " acteurs, rapport " + result.report_path)
    else:
        ue.log_error("[Terraloom] import refusé : " + result.error_text)


class Cancelled(TerraloomImportError):
    def __init__(self):
        super().__init__("unreal.cancelled", "import annulé par l'utilisateur")


class WorldBuilder:
    def __init__(self, plan: WorldPlan, ctx: ImportContext, saved_dir: str):
        self.ue = require()
        self.plan = plan
        self.ctx = ctx
        self.task = None
        self.saved_dir = saved_dir
        base = str(ctx.opt("destination/dossier")).rstrip("/")
        if not base.startswith("/Game"):
            ctx.warn("option.invalid", "destination/dossier « " + base + " » hors de /Game : /Game/Terraloom utilisé", "destination/dossier")
            base = "/Game/Terraloom"
        self.base = base
        self.folder = base + "/" + plan.world_name
        self.shared = base + "/_Shared"
        self.outliner = "Terraloom/" + plan.world_name
        self.actors = []
        self.metadata = {}
        self.report_path = ""
        self.actor_sub = self.ue.get_editor_subsystem(self.ue.EditorActorSubsystem)
        self.subobjects = self.ue.get_engine_subsystem(self.ue.SubobjectDataSubsystem) if hasattr(self.ue, "SubobjectDataSubsystem") else None
        self.assets = None
        self.mats = None
        self.mi = {}
        self.tex = {}

    def steps(self) -> int:
        p = self.plan
        return 8 + len(p.assets) + len(p.batches) + len(p.terrain_chunks)

    def _progress(self, text: str) -> None:
        if self.task is not None:
            self.task.enter_progress_frame(1, text)
            if self.task.should_cancel():
                raise Cancelled()

    # -----------------------------------------------------------------------------------------

    def build(self) -> None:
        lib = self.ue.EditorAssetLibrary
        self._progress("préparation")
        self._remove_previous()
        if lib.does_directory_exist(self.folder) and not self.ctx.opt("destination/remplacer"):
            raise TerraloomImportError("unreal.destination_exists", "« " + self.folder + " » existe déjà (option destination/remplacer fausse)", self.folder)
        self.assets = AssetFactory(self.ctx, self.folder)
        shared_assets = AssetFactory(self.ctx, self.shared)
        try:
            self._progress("textures")
            defaults = shared_assets.default_textures()
            self.mats = MaterialFactory(self.ctx, self.shared, self.folder, defaults)
            self._textures()
            self._progress("matériaux")
            self._materials()
            self._terrain()
            self._meshes_and_batches()
            self._progress("eau et routes")
            self._water_and_roads()
            self._progress("éclairage")
            self._lighting()
            self._progress("marqueurs")
            self._markers()
            self._progress("enregistrement")
            self._landscape_files()
            if self.ctx.opt("destination/enregistrer"):
                self.assets.save()
                shared_assets.save()
            self._report()
        finally:
            self.assets.close()
            shared_assets.close()

    def rollback(self) -> None:
        for actor in self.actors:
            try:
                self.actor_sub.destroy_actor(actor)
            except Exception:  # noqa: BLE001
                pass
        self.actors = []
        lib = self.ue.EditorAssetLibrary
        for factory in (self.assets, self.mats):
            if factory is None:
                continue
            for path in reversed(factory.created):
                try:
                    if lib.does_asset_exist(path):
                        lib.delete_asset(path)
                except Exception:  # noqa: BLE001
                    pass

    def _remove_previous(self) -> None:
        """Acteurs et assets d'un import précédent du même monde (option destination/remplacer)."""
        if not self.ctx.opt("destination/remplacer"):
            return
        tag = "terraloom.world:" + self.plan.world_id
        for actor in self.actor_sub.get_all_level_actors():
            try:
                if any(str(t) == tag for t in actor.tags):
                    self.actor_sub.destroy_actor(actor)
            except Exception:  # noqa: BLE001
                continue
        lib = self.ue.EditorAssetLibrary
        if lib.does_directory_exist(self.folder):
            lib.delete_directory(self.folder)

    # -----------------------------------------------------------------------------------------
    # acteurs

    def _spawn(self, cls, label: str, folder: str, kind: str, ident: str, location=(0.0, 0.0, 0.0), rot=(0.0, 0.0, 0.0)):
        actor = self.actor_sub.spawn_actor_from_class(cls, vec(location), rotator(rot))
        if actor is None:
            raise TerraloomImportError("unreal.build_failed", "création de l'acteur « " + label + " » refusée par l'éditeur")
        self.actors.append(actor)
        actor.set_actor_label(label)
        call(actor, "set_folder_path", self.ctx, "Actor", self.outliner + ("/" + folder if folder else ""))
        tags = ["terraloom", "terraloom.world:" + self.plan.world_id, "terraloom.kind:" + kind, "terraloom.id:" + ident]
        set_props(actor, self.ctx, label, tags=[self.ue.Name(t) for t in tags])
        return actor

    def _add_component(self, actor, cls):
        """Composant ajouté à un acteur du niveau (``SubobjectDataSubsystem``)."""
        ue = self.ue
        if self.subobjects is None:
            raise TerraloomImportError("unreal.unavailable", "SubobjectDataSubsystem absent : Unreal 5.3 ou plus récent attendu")
        handles = self.subobjects.k2_gather_subobject_data_for_instance(actor)
        params = ue.AddNewSubobjectParams(parent_handle=handles[0], new_class=cls, blueprint_context=None)
        handle, reason = self.subobjects.add_new_subobject(params)
        data = ue.SubobjectDataBlueprintFunctionLibrary.get_data(handle)
        comp = ue.SubobjectDataBlueprintFunctionLibrary.get_object(data)
        if comp is None:
            raise TerraloomImportError("unreal.build_failed", "ajout d'un composant " + cls.__name__ + " refusé (" + str(reason) + ")")
        return comp

    def _mesh_actor(self, mesh, label, folder, kind, ident, collision: bool, shadows: bool = True):
        actor = self._spawn(self.ue.StaticMeshActor, label, folder, kind, ident)
        comp = actor.static_mesh_component
        comp.set_static_mesh(mesh)
        set_props(comp, self.ctx, label, cast_shadow=shadows)
        if collision:
            comp.set_collision_profile_name("BlockAll")
        else:
            comp.set_collision_enabled(self.ue.CollisionEnabled.NO_COLLISION)
        return actor

    # -----------------------------------------------------------------------------------------
    # textures et matériaux

    def _textures(self) -> None:
        items = []
        for key, t in self.plan.textures.items():
            name = "T_" + paths.node_name(key.split("|")[0].rsplit(".", 1)[0]) + "_" + t.kind
            items.append((key, name[:96], t.data, t.ext, t.kind))
        self.tex = self.assets.import_textures(items, "Textures")

    def _materials(self) -> None:
        for key in self.plan.material_order:
            m = self.plan.materials[key]
            parent = self.mats.master(m.shading)
            name = "MI_" + paths.node_name(key)
            if m.shading == "hidden":
                self.mi[key] = parent
                continue
            scalars = {"UVScale": 1.0 / m.tiling_m, "RoughnessFactor": m.roughness, "MetallicFactor": m.metallic}
            vectors = {"BaseColorFactor": m.base_color}
            textures = {
                "BaseColorTexture": self.tex.get(m.base_map),
                "NormalTexture": self.tex.get(m.normal_map),
                "OrmTexture": self.tex.get(m.orm_map),
                "EmissiveTexture": self.tex.get(m.emissive_map),
            }
            if m.base_map is not None and m.base_map not in self.tex:
                vectors["BaseColorFactor"] = self._fallback_color(key)
            if m.orm_map is not None and m.orm_map not in self.tex:
                scalars["RoughnessFactor"], scalars["MetallicFactor"] = self._fallback_rm(key)
            if m.shading == "water":
                scalars = {"RoughnessFactor": m.roughness}
                textures = {}
            self.mi[key] = self.mats.instance(name, parent, scalars, vectors, textures)

    def _palette(self, key):
        for d in self.plan.manifest["materials"]:
            if d["id"] == key:
                return d
        return None

    def _fallback_color(self, key):
        d = self._palette(key)
        return d["fallback"]["baseColor"] if d else (0.5, 0.5, 0.5)

    def _fallback_rm(self, key):
        d = self._palette(key)
        return (d["fallback"]["roughness"], d["fallback"]["metallic"]) if d else (0.9, 0.0)

    # -----------------------------------------------------------------------------------------
    # terrain

    def _terrain(self) -> None:
        p = self.plan
        t = p.terrain
        if not p.terrain_chunks:
            return
        layers = t["layers"]
        mat = self.mats.terrain_material("M_TerraloomTerrain_" + p.world_name, len(layers))
        scalars = {"TerrainSize": t["sizeM"], "TerrainHalfSize": t["sizeM"] / 2}
        vectors = {}
        textures = {}
        for s in p.splat_textures:
            textures["Splat" + str(s["index"])] = self.tex.get(s["texture"])
        for layer in layers:
            k = layer["index"]
            m = p.materials[layer["material"]]
            pre = "L" + str(k) + "_"
            scalars[pre + "UVScale"] = 1.0 / layer["tilingM"]
            base_ok = m.base_map in self.tex
            orm_ok = m.orm_map in self.tex
            vectors[pre + "BaseColorFactor"] = m.base_color if (m.base_map is None or base_ok) else self._fallback_color(layer["material"])
            rough, metal = (m.roughness, m.metallic) if (m.orm_map is None or orm_ok) else self._fallback_rm(layer["material"])
            scalars[pre + "RoughnessFactor"] = rough
            scalars[pre + "MetallicFactor"] = metal
            textures[pre + "BaseColorTexture"] = self.tex.get(m.base_map)
            textures[pre + "NormalTexture"] = self.tex.get(m.normal_map)
            textures[pre + "OrmTexture"] = self.tex.get(m.orm_map)
        mi = self.mats.instance("MI_" + paths.node_name(TERRAIN_MATERIAL), mat, scalars, vectors, textures)
        hidden = self.mats.master("hidden")
        for c in p.terrain_chunks:
            self._progress("terrain " + c["name"])
            mesh_data = c["mesh"]
            slots = [s.slot for s in mesh_data.submeshes]
            materials = {slots[0]: mi}
            if len(slots) > 1:
                materials[slots[1]] = hidden
            mesh = self.assets.static_mesh(self.folder + "/Terrain", c["name"], [(mesh_data, 1.0)], slots, materials)
            if t["collision"]:
                self.assets.complex_as_simple(mesh, c["name"])
            if len(slots) > 1:
                self.assets.disable_section(mesh, 1, c["name"])
            label = "Terrain_" + paths.chunk_label(c["grid"][0]) + "_" + paths.chunk_label(c["grid"][1])
            self._mesh_actor(mesh, label, "Terrain", "terrain", label, t["collision"])

    # -----------------------------------------------------------------------------------------
    # assets et lots

    def _meshes_and_batches(self) -> None:
        p = self.plan
        nanite = bool(self.ctx.opt("maillages/nanite"))
        meshes = {}
        for a in p.assets:
            self._progress("maillage " + a.id)
            materials = {}
            for lod in a.lods:
                for sub, key in zip(lod.mesh.submeshes, lod.materials):
                    materials.setdefault(sub.slot, self.mi.get(key))
            lods = [(lod.mesh, lod.screen_size) for lod in a.lods]
            mesh = self.assets.static_mesh(self.folder + "/Meshes", a.name, lods, a.slots, materials, nanite)
            collision_mesh = None
            if a.collision_type == "trimesh" and a.collision_from_glb:
                collision_mesh = self.assets.static_mesh(self.folder + "/Meshes", a.name + "_Collision", [(a.collision_mesh, 1.0)],
                                                         [s.slot for s in a.collision_mesh.submeshes], {})
            self.assets.collision(mesh, a, collision_mesh)
            meshes[a.index] = mesh
        with_collisions = bool(self.ctx.opt("instances/collisions"))
        ue = self.ue
        for b in p.batches:
            self._progress("lot " + b.name)
            actor = self._spawn(ue.Actor, b.name, "Instances/" + b.layer, "batch", b.name)
            comp = self._add_component(actor, ue.HierarchicalInstancedStaticMeshComponent)
            comp.set_static_mesh(meshes[b.asset.index])
            set_props(comp, self.ctx, b.name, cast_shadow=b.cast_shadows and b.asset.cast_shadows)
            call(comp, "set_mobility", self.ctx, b.name, ue.ComponentMobility.STATIC)
            if b.collision and with_collisions and b.asset.collision_type != "none":
                comp.set_collision_profile_name("BlockAll")
            else:
                comp.set_collision_enabled(ue.CollisionEnabled.NO_COLLISION)
            transforms = []
            for k in range(len(b.translations)):
                tr = ue.Transform()
                tr.set_editor_property("translation", vec(b.translations[k]))
                tr.set_editor_property("rotation", ue.Quat(*b.rotations[k]))
                tr.set_editor_property("scale3d", vec(b.scales[k]))
                transforms.append(tr)
            if b.tints is not None:
                comp.set_num_custom_data_floats(4)
            comp.add_instances(transforms, False, False)
            if b.tints is not None:
                for k, tint in enumerate(b.tints):
                    for c in range(4):
                        comp.set_custom_data_value(k, c, float(tint[c]), False)
                call(comp, "mark_render_state_dirty", None, "")
            if b.cull_distance > 0:
                comp.set_cull_distances(0, int(round(b.cull_distance)))

    # -----------------------------------------------------------------------------------------
    # eau, routes

    def _water_and_roads(self) -> None:
        p = self.plan
        for w in p.water:
            mesh = self.assets.static_mesh(self.folder + "/Water", w["mesh"].name, [(w["mesh"], 1.0)], [s.slot for s in w["mesh"].submeshes],
                                           {s.slot: self.mi.get("terraloom.water") for s in w["mesh"].submeshes})
            self._mesh_actor(mesh, "Water_" + paths.node_name(w["id"]), "Water", "water_" + w["kind"], w["id"], False, False)
        for r in p.roads:
            if r["mesh"] is not None:
                slots = [s.slot for s in r["mesh"].submeshes]
                mesh = self.assets.static_mesh(self.folder + "/Roads", r["mesh"].name, [(r["mesh"], 1.0)], slots, {s: self.mi.get(r["material"]) for s in slots})
                self.assets.complex_as_simple(mesh, r["mesh"].name)
                self._mesh_actor(mesh, "Road_" + paths.node_name(r["id"]) + ("_Deck" if r["isBridge"] else "_Surface"), "Roads", "road_mesh", r["id"], True)
            if self.ctx.opt("routes/splines"):
                actor = self._spawn(self.ue.Actor, "Road_" + paths.node_name(r["id"]), "Roads", "road", r["id"])
                spline = self._add_component(actor, self.ue.SplineComponent)
                spline.clear_spline_points(False)
                for pt in r["points"]:
                    spline.add_spline_point(vec(pt), self.ue.SplineCoordinateSpace.WORLD, False)
                for i in range(len(r["points"])):
                    spline.set_spline_point_type(i, self.ue.SplinePointType.LINEAR, False)
                spline.update_spline()
                extra = ["terraloom.road_class:" + r["roadClass"], "terraloom.width_m:" + repr(r["widthM"]), "terraloom.bridge:" + ("1" if r["isBridge"] else "0")]
                set_props(actor, self.ctx, "Road", tags=list(actor.tags) + [self.ue.Name(t) for t in extra])

    # -----------------------------------------------------------------------------------------
    # éclairage

    def _lighting(self) -> None:
        ue = self.ue
        L = self.plan.lighting
        sun = L["sun"]
        actor = self._spawn(ue.DirectionalLight, "Sun", "Lighting", "sun", "sun", (0.0, 0.0, 1000.0), sun["rotation"])
        comp = actor.get_component_by_class(ue.DirectionalLightComponent)
        call(comp, "set_mobility", self.ctx, "Sun", ue.ComponentMobility.MOVABLE)
        comp.set_intensity(float(sun["lux"]))
        comp.set_light_color(linear(sun["color"]), True)
        set_props(comp, self.ctx, "Sun", use_temperature=sun["useTemperature"], temperature=float(sun["kelvin"]),
                  light_source_angle=float(sun["sourceAngleDeg"]), atmosphere_sun_light=True, cast_shadows=sun["castShadows"],
                  dynamic_shadow_distance_movable_light=float(sun["shadowDistance"]), dynamic_shadow_cascades=int(sun["cascades"]))
        sky = L["sky"]
        if sky["mode"] == "atmosphere":
            atmo = self._spawn(ue.SkyAtmosphere, "SkyAtmosphere", "Lighting", "sky", "sky_atmosphere")
            ac = atmo.get_component_by_class(ue.SkyAtmosphereComponent)
            set_props(ac, self.ctx, "SkyAtmosphere", ground_albedo=color8(sky["groundAlbedoSrgb8"]),
                      mie_scattering_scale=float(sky["mieScatteringScale"]), mie_absorption_scale=float(sky["mieAbsorptionScale"]))
        elif sky["mode"] == "degrade":
            from ..core import geometry

            radius = max(500000.0, min(10000000.0, 50.0 * self.plan.terrain["sizeM"] * CM))
            dome = geometry.sky_dome(radius, "SM_SkyDome", "terraloom.sky")
            mi = self.mats.instance("MI_TerraloomSky", self.mats.master("sky"), vectors={
                "ZenithRadiance": sky["zenithRadiance"], "HorizonRadiance": sky["horizonRadiance"], "GroundRadiance": sky["groundRadiance"]})
            mesh = self.assets.static_mesh(self.folder + "/Sky", "SM_SkyDome", [(dome, 1.0)], ["terraloom.sky"], {"terraloom.sky": mi})
            call(self.assets.sm, "remove_collisions", None, "", mesh)
            self._mesh_actor(mesh, "SkyDome", "Lighting", "sky", "sky_dome", False, False)
        if sky["mode"] != "aucun":
            light = self._spawn(ue.SkyLight, "SkyLight", "Lighting", "sky_light", "sky_light")
            sc = light.get_component_by_class(ue.SkyLightComponent)
            call(sc, "set_mobility", self.ctx, "SkyLight", ue.ComponentMobility.MOVABLE)
            set_props(sc, self.ctx, "SkyLight", real_time_capture=True, source_type=enum("SkyLightSourceType.SLS_CAPTURED_SCENE"), intensity=1.0)
        fog = L["fog"]
        if fog["enabled"]:
            fa = self._spawn(ue.ExponentialHeightFog, "HeightFog", "Lighting", "fog", "fog", (0.0, 0.0, fog["heightCm"]))
            fc = fa.get_component_by_class(ue.ExponentialHeightFogComponent)
            set_props(fc, self.ctx, "HeightFog", fog_density=float(fog["density"]), fog_height_falloff=float(fog["heightFalloff"]),
                      fog_max_opacity=1.0, start_distance=0.0)
            set_first(fc, self.ctx, "HeightFog", ("fog_inscattering_luminance", "fog_inscattering_color"), linear(fog["inscatteringLuminance"]))
            if fog["volumetric"]:
                set_props(fc, self.ctx, "HeightFog", volumetric_fog=True, volumetric_fog_albedo=color8(fog["albedoSrgb8"]))
        if self.ctx.opt("eclairage/post_traitement"):
            ppv = self._spawn(ue.PostProcessVolume, "PostProcess", "Lighting", "post_process", "post_process")
            set_props(ppv, self.ctx, "PostProcessVolume", unbound=True)
            s = ppv.get_editor_property("settings")
            set_props(s, self.ctx, "PostProcessSettings", override_bloom_intensity=True, bloom_intensity=float(L["post"]["bloomIntensity"]))
            if self.ctx.opt("eclairage/exposition_fixe"):
                cam = L["camera"]
                set_props(s, self.ctx, "PostProcessSettings",
                          override_auto_exposure_method=True, auto_exposure_method=enum("AutoExposureMethod.AEM_MANUAL"),
                          override_auto_exposure_bias=True, auto_exposure_bias=0.0,
                          override_auto_exposure_apply_physical_camera_exposure=True, auto_exposure_apply_physical_camera_exposure=True,
                          override_camera_iso=True, camera_iso=float(cam["iso"]),
                          override_camera_shutter_speed=True, camera_shutter_speed=float(cam["shutterSpeed"]),
                          override_depth_of_field_fstop=True, depth_of_field_fstop=float(cam["aperture"]))
            set_props(ppv, self.ctx, "PostProcessVolume", settings=s)
        for ll in L["localLights"]:
            cls = ue.SpotLight if ll["type"] == "spot" else ue.PointLight
            a = self._spawn(cls, "Light_" + str(ll["index"]) + "_" + ll["type"], "Lighting/LocalLights", "local_light", "light_" + str(ll["index"]), ll["location"], ll["rotation"])
            comp = a.get_component_by_class(ue.SpotLightComponent if ll["type"] == "spot" else ue.PointLightComponent)
            call(comp, "set_mobility", self.ctx, "LocalLight", ue.ComponentMobility.MOVABLE)
            set_props(comp, self.ctx, "LocalLight", intensity_units=enum("LightUnits.CANDELAS"), use_inverse_squared_falloff=True,
                      cast_shadows=ll["castShadows"], use_temperature=False)
            comp.set_intensity(float(ll["candela"]))
            comp.set_attenuation_radius(float(ll["attenuationRadius"]))
            comp.set_light_color(linear(ll["color"]), True)
            if ll["type"] == "spot":
                comp.set_outer_cone_angle(float(ll["outerConeAngle"]))
                comp.set_inner_cone_angle(float(ll["innerConeAngle"]))

    # -----------------------------------------------------------------------------------------
    # marqueurs

    def _markers(self) -> None:
        ue = self.ue
        folders = {"spawn_point": "Gameplay/SpawnPoints", "objective": "Gameplay/Objectives", "poi": "Gameplay/Pois",
                   "settlement": "Gameplay/Settlements", "road_node": "Roads/Nodes"}
        player_start = bool(self.ctx.opt("gameplay/player_start"))
        for m in self.plan.markers:
            cls = ue.PlayerStart if (m["kind"] == "spawn_point" and player_start) else ue.TargetPoint
            actor = self._spawn(cls, paths.node_name(m["id"]), folders[m["kind"]], m["kind"], m["id"], m["location"], (0.0, m["yaw"], 0.0))
            if cls is ue.PlayerStart:
                set_props(actor, self.ctx, "PlayerStart", player_start_tag=ue.Name(m["id"]))
            extra = []
            if m["detail"]:
                extra.append("terraloom.detail:" + m["detail"])
            if m["radiusCm"] > 0:
                extra.append("terraloom.radius_m:" + repr(m["radiusCm"] / CM))
            if extra:
                set_props(actor, self.ctx, m["id"], tags=list(actor.tags) + [ue.Name(t) for t in extra])

    # -----------------------------------------------------------------------------------------
    # fichiers

    def _world_saved_dir(self) -> str:
        return os.path.join(self.saved_dir, "Terraloom", self.plan.world_name)

    def _landscape_files(self) -> None:
        kit = self.plan.landscape
        if kit is None:
            return
        out = os.path.join(self._world_saved_dir(), "landscape")
        os.makedirs(out, exist_ok=True)
        for name, data in kit["files"].items():
            with open(os.path.join(out, name), "wb") as f:
                f.write(data)
        with open(os.path.join(out, "landscape.json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump(kit["info"], f, ensure_ascii=False, indent=2)
        self.ue.log("[Terraloom] fichiers Landscape écrits dans " + out + " (Landscape > Import from File, réglages dans landscape.json)")

    def _report(self) -> None:
        meta = self.plan.metadata()
        meta["unreal"] = {"engineVersion": _engine(self.ue), "contentFolder": self.folder, "actors": len(self.actors)}
        out = self._world_saved_dir()
        os.makedirs(out, exist_ok=True)
        self.report_path = os.path.join(out, "import_report.json")
        meta["warnings"] = [w.to_json() for w in self.ctx.warnings]
        with open(self.report_path, "w", encoding="utf-8", newline="\n") as f:
            json.dump(meta, f, ensure_ascii=False, indent=2)
        self.metadata = meta


def _engine(ue) -> str:
    try:
        return str(ue.SystemLibrary.get_engine_version())
    except Exception:  # noqa: BLE001
        return "inconnue"
