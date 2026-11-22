"""Plan d'import : tout ce que la couche Unreal doit construire, calculé SANS le module ``unreal``
(donc testable hors de l'éditeur, voir importers/unreal/tests/). Le plan est dans l'espace
d'Unreal (space.py) ; la couche éditeur (terraloom_unreal/editor/) ne fait plus que créer les
assets et les acteurs.

Étapes : ouverture du paquet, manifeste (JSON strict + contrôle champ par champ), tampons (taille,
SHA-256), terrain (hauteurs, mélange, chunks, fichiers Landscape), matériaux (textures contrôlées),
assets (GLB, boîte de repli, LOD, collisions), lots (transformations, teintes, distances de
coupure), eau, routes, éclairage, marqueurs.
"""

from __future__ import annotations

import math
import os
import sys
from array import array

from . import geometry, glb, json_strict, lighting, manifest as manifest_check, paths, png, space, terrain
from .constants import INSTANCE_STRIDE, MANIFEST_NAME, PLAYER_START_HALF_HEIGHT_CM
from .context import ImportContext, TerraloomImportError
from .fetcher import Fetcher
from .source import PackageSource

_BIG_ENDIAN = sys.byteorder == "big"

NEUTRAL_MATERIAL = "terraloom.neutral"
WATER_MATERIAL = "terraloom.water"
SEAM_MATERIAL = "terraloom.seam"
TERRAIN_MATERIAL = "terraloom.terrain"
TERRAIN_SLOT = "terraloom.terrain"
SEAM_SLOT = "terraloom.terrain_seam"
PROXY_SLOT = "terraloom.proxy"


class TexturePlan:
    __slots__ = ("key", "uri", "kind", "data", "ext", "width", "height", "sha256")

    def __init__(self, key, uri, kind, data, ext, width, height):
        self.key = key
        self.uri = uri
        # color (sRGB), normal (OpenGL, à retourner en vert pour Unreal), orm (masques linéaires),
        # emissive (sRGB), weights (poids de mélange, linéaires, jamais compressés).
        self.kind = kind
        self.data = data
        self.ext = ext
        self.width = width
        self.height = height
        self.sha256 = paths.sha256_hex(data)


class MaterialPlan:
    def __init__(self, key: str, title: str, pbr_class: str):
        self.key = key
        self.title = title
        self.pbr_class = pbr_class
        # Couleur de base LINÉAIRE (multipliée par la texture si elle existe).
        self.base_color = [0.5, 0.5, 0.5]
        self.roughness = 0.9
        self.metallic = 0.0
        # Taille monde (m) d'une répétition (UV des assets en mètres) -> UVScale = 1 / tilingM.
        self.tiling_m = 1.0
        self.base_map = None
        self.normal_map = None
        self.orm_map = None
        self.emissive_map = None
        # opaque | two_sided | water | hidden
        self.shading = "opaque"
        self.from_palette = False


class LodPlan:
    def __init__(self, level, mesh, min_screen_height, materials):
        self.level = level
        self.mesh = mesh
        self.min_screen_height = min_screen_height
        # Matériau (clé de WorldPlan.materials) de chaque sous-maillage.
        self.materials = materials
        # Seuil d'écran d'Unreal à partir duquel ce LOD s'affiche (LOD 0 : 1).
        self.screen_size = 1.0


class AssetPlan:
    def __init__(self, index: int, asset_id: str):
        self.index = index
        self.id = asset_id
        self.name = "SM_" + paths.node_name(asset_id)
        self.bounds_min = (0.0, 0.0, 0.0)
        self.bounds_max = (0.0, 0.0, 0.0)
        self.center = (0.0, 0.0, 0.0)
        # Plus grande dimension de la boîte (cm) et rayon de la sphère englobante d'Unreal (cm).
        self.size = 0.0
        self.sphere_radius = 0.0
        self.lods = []
        self.proxy = False
        self.collision_type = "none"
        self.capsule_radius = 0.0
        self.capsule_length = 0.0
        self.collision_mesh = None
        self.collision_from_glb = False
        self.cast_shadows = True
        # Emplacements (noms) dans l'ordre des matériaux statiques du maillage.
        self.slots = []


class BatchPlan:
    def __init__(self):
        self.index = 0
        self.asset = None
        self.layer = ""
        self.name = ""
        self.chunk = (0, 0)
        self.translations = []
        self.rotations = []
        self.scales = []
        self.tints = None
        self.bounds_min = (0.0, 0.0, 0.0)
        self.bounds_max = (0.0, 0.0, 0.0)
        self.cast_shadows = True
        self.collision = False
        self.max_scale = 1.0
        # Distance de coupure (cm) au-delà du dernier LOD ; 0 = jamais.
        self.cull_distance = 0.0


class WorldPlan:
    def __init__(self, ctx: ImportContext):
        self.ctx = ctx
        self.manifest = None
        self.manifest_bytes = b""
        self.source_description = ""
        self.fetcher = None
        self.world_id = ""
        self.world_name = ""
        self.terrain = {}
        self.terrain_chunks = []
        self.splat_textures = []
        self.landscape = None
        self.materials = {}
        self.material_order = []
        self.textures = {}
        self.assets = []
        self.batches = []
        self.water = []
        self.roads = []
        self.markers = []
        self.lighting = {}
        self._buffers = {}
        self._palette = {}

    # -----------------------------------------------------------------------------------------
    # entrée

    @staticmethod
    def from_path(path: str, ctx: ImportContext, default_cache_dir: str = "") -> "WorldPlan":
        source = PackageSource.open(path)
        return WorldPlan.build(source, ctx, default_cache_dir)

    @staticmethod
    def build(source: PackageSource, ctx: ImportContext, default_cache_dir: str = "") -> "WorldPlan":
        """Construit le plan d'un paquet. Erreur bloquante : :class:`TerraloomImportError`."""
        plan = WorldPlan(ctx)
        plan.source_description = source.describe()
        ctx.stage("manifeste")
        plan.manifest_bytes = source.read(MANIFEST_NAME, "manifeste")
        try:
            m = json_strict.parse_bytes(plan.manifest_bytes)
        except json_strict.JsonError as e:
            raise TerraloomImportError("package.bad_manifest", MANIFEST_NAME + " : JSON illisible : " + str(e), MANIFEST_NAME) from None
        manifest_check.check(m)
        plan.manifest = m
        plan.world_id = m["world"]["id"]
        plan.world_name = paths.node_name(plan.world_id)
        plan._palette = {d["id"]: d for d in m["materials"]}
        cache = default_cache_dir or os.path.join(os.path.expanduser("~"), ".terraloom", "cache")
        plan.fetcher = Fetcher(source, ctx, cache)
        ctx.stage("tampons")
        plan._load_buffers(source)
        ctx.stage("terrain")
        plan._build_terrain(source)
        ctx.stage("assets")
        plan._build_assets()
        ctx.stage("instances")
        plan._build_batches()
        ctx.stage("eau_routes")
        plan._build_water()
        plan._build_roads()
        ctx.stage("eclairage")
        plan.lighting = lighting.plan(m, ctx)
        if not plan.lighting["post"]["tonemapperNative"]:
            ctx.warn(
                "lighting.tonemapper_substitute",
                "tonemapper « " + plan.lighting["post"]["tonemapper"] + " » absent d'Unreal : tonemapper filmique (ACES) du moteur utilisé",
                "lighting.postprocess.tonemapper",
            )
        plan._build_markers()
        ctx.stage(None)
        return plan

    # -----------------------------------------------------------------------------------------
    # tampons

    def _load_buffers(self, source: PackageSource) -> None:
        verify = bool(self.ctx.opt("integrite/verifier_sha256"))
        for b in self.manifest["buffers"]:
            data = source.read(b["uri"], "tampon « " + b["id"] + " »")
            if len(data) != b["byteLength"]:
                raise TerraloomImportError(
                    "package.bad_buffer",
                    "tampon « " + b["id"] + " » de " + str(len(data)) + " octets, " + str(int(b["byteLength"])) + " déclarés",
                    b["uri"],
                )
            if verify and b["sha256"] is not None and paths.sha256_hex(data) != b["sha256"]:
                raise TerraloomImportError("package.bad_buffer", "tampon « " + b["id"] + " » : SHA-256 incorrect", b["uri"])
            self._buffers[b["id"]] = data

    def _package_file(self, source: PackageSource, uri: str, what: str) -> bytes:
        """Tampon déclaré de même URI s'il existe (déjà contrôlé), sinon fichier lu."""
        for b in self.manifest["buffers"]:
            if b["uri"] == uri:
                return self._buffers[b["id"]]
        return source.read(uri, what)

    # -----------------------------------------------------------------------------------------
    # terrain

    def _build_terrain(self, source: PackageSource) -> None:
        t = self.manifest["terrain"]
        world = self.manifest["world"]
        n = int(t["resolution"])
        size = float(t["sizeM"])
        lo, hi = float(t["minHeightM"]), float(t["maxHeightM"])
        q = terrain.decode_r16(self._package_file(source, t["heightmap"]["uri"], "carte de hauteur"), n)
        heights = terrain.meters(q, lo, hi)
        layers = t["layers"]
        images = []
        indices = []
        for i, s in enumerate(t["splatmaps"]):
            data = self._package_file(source, s["uri"], "carte de mélange " + str(i))
            try:
                img = png.decode(data)
            except TerraloomImportError as e:
                raise TerraloomImportError(e.code, "carte de mélange « " + s["uri"] + " » : " + e.message, s["uri"]) from None
            idx = [int(k) for k in s["layerIndices"]]
            if len(idx) > img.source_channels:
                raise TerraloomImportError(
                    "package.bad_buffer",
                    "carte de mélange « " + s["uri"] + " » à " + str(img.source_channels) + " canaux pour " + str(len(idx)) + " couches",
                    s["uri"],
                )
            images.append(img)
            indices.append(idx)
            ext = paths.extension(s["uri"]) or "png"
            tex = TexturePlan("splat:" + str(i), s["uri"], "weights", data, ext, img.width, img.height)
            self.textures[tex.key] = tex
            self.splat_textures.append({"index": i, "texture": tex.key, "layerIndices": idx})
        ns = int(t["splatResolution"])
        splat = terrain.combine_splat(images, indices, ns, len(layers))
        off = terrain.count_off_sum(splat, ns, len(layers))
        if off > 0:
            self.ctx.warn(
                "terrain.splat_renormalized",
                str(off) + " texel(s) de mélange dont la somme des poids s'écarte de 255 de plus de 1 : le matériau renormalise les poids",
                "terrain.splatmaps",
            )
        layer_plans = []
        names = []
        for k, layer in enumerate(layers):
            key = layer["materialId"]
            if key not in self._palette:
                self.ctx.warn(
                    "terrain.layer_material_missing",
                    "couche de sol " + str(k) + " : matériau « " + key + " » absent de la palette, gris neutre utilisé",
                    "terrain.layers[" + str(k) + "]",
                )
                key = NEUTRAL_MATERIAL
            layer_plans.append({"index": k, "material": self._ensure_material(key), "materialId": layer["materialId"], "tilingM": float(layer["tilingM"])})
            names.append(paths.node_name(layer["materialId"]))
        self.terrain = {
            "sizeM": size,
            "resolution": n,
            "minHeightM": lo,
            "maxHeightM": hi,
            "seaLevelM": t["seaLevelM"],
            "splatResolution": ns,
            "layers": layer_plans,
            "step": int(self.ctx.opt("terrain/pas_maillage")),
            "collision": bool(self.ctx.opt("terrain/collision")),
            "offSum": off,
        }
        if self.ctx.opt("terrain/maillage"):
            self._build_terrain_chunks(heights, n, size, float(world["chunkSizeM"]))
        if self.ctx.opt("terrain/fichiers_landscape"):
            kit = terrain.landscape_kit(q, n, splat, ns, layers, lo, hi, size, names)
            if kit["info"] is None:
                self.ctx.warn("terrain.landscape_unavailable", "aucun Landscape d'Unreal n'atteint " + str(n) + " sommets par côté : fichiers Landscape non écrits", "terrain.resolution")
            else:
                if kit["info"]["resampled"]:
                    self.ctx.warn(
                        "terrain.landscape_resampled",
                        "Landscape de " + str(kit["info"]["resolution"]) + "² sommets (côté valide d'Unreal) : hauteurs et poids rééchantillonnés depuis " + str(n) + "²",
                        "terrain.resolution",
                    )
                self.landscape = kit

    def _build_terrain_chunks(self, heights, n: int, size: float, chunk_m: float) -> None:
        last = n - 1
        step = max(1, int(self.ctx.opt("terrain/pas_maillage")))
        cell = size / last
        # Bornes des chunks sur la grille, alignées sur le pas pour que deux chunks voisins
        # partagent les mêmes sommets de bord.
        per = max(step, int(round(chunk_m / cell / step)) * step)
        bounds = list(range(0, last, per)) + [last]
        if len(bounds) >= 3 and bounds[-1] - bounds[-2] < step:
            bounds.pop(-2)
        for j in range(len(bounds) - 1):
            for i in range(len(bounds) - 1):
                c0, c1, r0, r1 = bounds[i], bounds[i + 1], bounds[j], bounds[j + 1]
                cx = int(math.floor((-size / 2 + (c0 + c1) / 2 * cell + size / 2) / chunk_m))
                cz = int(math.floor((-size / 2 + (r0 + r1) / 2 * cell + size / 2) / chunk_m))
                name = "SM_Terrain_" + paths.chunk_label(i) + "_" + paths.chunk_label(j)
                mesh = geometry.terrain_chunk(heights, n, size, c0, c1, r0, r1, step, name, TERRAIN_SLOT, SEAM_SLOT)
                self.terrain_chunks.append({"name": name, "grid": [i, j], "chunk": [cx, cz], "cols": [c0, c1], "rows": [r0, r1], "mesh": mesh})
        self._ensure_material(SEAM_MATERIAL)

    # -----------------------------------------------------------------------------------------
    # matériaux

    def _ensure_material(self, key: str) -> str:
        """Clé du matériau prête dans ``materials`` (palette ou matériaux de l'importeur)."""
        if key in self.materials:
            return key
        if key == NEUTRAL_MATERIAL:
            m = MaterialPlan(key, "Terraloom (neutre)", "terraloom.neutral")
        elif key == WATER_MATERIAL:
            m = MaterialPlan(key, "Terraloom (eau)", "terraloom.water")
            m.base_color = [0.05, 0.16, 0.22]
            m.roughness = 0.06
            m.shading = "water"
        elif key == SEAM_MATERIAL:
            m = MaterialPlan(key, "Terraloom (anneau de couture invisible)", "terraloom.seam")
            m.shading = "hidden"
        else:
            d = self._palette[key]
            m = MaterialPlan(key, d["title"], d["pbrClass"])
            f = d["fallback"]
            m.base_color = [float(c) for c in f["baseColor"]]
            m.roughness = float(f["roughness"])
            m.metallic = float(f["metallic"])
            m.tiling_m = float(d["tilingM"])
            m.from_palette = True
            m.base_map = self._texture(d, "baseColor", "color")
            m.normal_map = self._texture(d, "normal", "normal")
            m.orm_map = self._texture(d, "orm", "orm")
            m.emissive_map = self._texture(d, "emissive", "emissive")
            if m.base_map is not None:
                m.base_color = [1.0, 1.0, 1.0]
            if m.orm_map is not None:
                m.roughness = 1.0
                m.metallic = 1.0
        self.materials[key] = m
        self.material_order.append(key)
        return key

    def _texture(self, d: dict, which: str, kind: str):
        uri = d["maps"][which]
        if uri is None:
            return None
        key = uri + "|" + kind
        if key in self.textures:
            return key
        what = "texture " + which + " de « " + d["id"] + " »"
        data = self.fetcher.fetch(uri, None, what)
        if data is None:
            self.ctx.warn("material.texture_missing", what + " : " + self.fetcher.last_error + " ; couleur de secours utilisée", uri)
            return None
        width = height = 0
        ext = paths.extension(uri)
        if png.looks_like_png(data):
            try:
                img = png.decode(data, pixels=False)
            except TerraloomImportError as e:
                self.ctx.warn("material.texture_invalid", what + " : " + e.message + " ; couleur de secours utilisée", uri)
                return None
            width, height, ext = img.width, img.height, "png"
        elif len(data) > 3 and data[0] == 0xFF and data[1] == 0xD8 and data[2] == 0xFF:
            ext = "jpg"
        else:
            self.ctx.warn("material.texture_invalid", what + " : ni PNG ni JPEG ; couleur de secours utilisée", uri)
            return None
        self.textures[key] = TexturePlan(key, uri, kind, data, ext, width, height)
        return key

    def _gltf_material(self, asset_id: str, sub) -> str:
        """Matériau de repli d'un emplacement non lié : facteurs PBR du GLB."""
        key = "gltf:" + asset_id + ":" + sub.slot
        if key not in self.materials:
            g = sub.material
            m = MaterialPlan(key, asset_id + " / " + (sub.slot or "(sans nom)"), sub.slot or "gltf")
            m.base_color = [g.base_color[0], g.base_color[1], g.base_color[2]]
            m.roughness = g.roughness
            m.metallic = g.metallic
            m.shading = "two_sided" if g.double_sided else "opaque"
            self.materials[key] = m
            self.material_order.append(key)
        return key

    # -----------------------------------------------------------------------------------------
    # assets

    def _load_glb(self, uri, sha256, what, name, missing_code, missing_suffix):
        data = self.fetcher.fetch(uri, sha256, what)
        if data is None:
            self.ctx.warn(missing_code, what + " : " + self.fetcher.last_error + missing_suffix, uri)
            return None
        try:
            return glb.read(data, name)
        except glb.GlbError as e:
            self.ctx.warn("asset.glb_invalid", what + " : GLB illisible (" + str(e) + ")", uri)
            return None

    def _build_assets(self) -> None:
        fov = math.radians(float(self.ctx.opt("lod/champ_vision_deg")))
        self._tan_half_fov = math.tan(fov / 2)
        for i, a in enumerate(self.manifest["assets"]):
            plan = AssetPlan(i, a["id"])
            plan.collision_type = a["collision"]["type"]
            plan.cast_shadows = bool(a["castShadows"])
            p0 = space.point(a["bounds"]["min"])
            p1 = space.point(a["bounds"]["max"])
            plan.bounds_min = tuple(min(p0[k], p1[k]) for k in range(3))
            plan.bounds_max = tuple(max(p0[k], p1[k]) for k in range(3))
            plan.center = tuple((plan.bounds_min[k] + plan.bounds_max[k]) / 2 for k in range(3))
            ext = [plan.bounds_max[k] - plan.bounds_min[k] for k in range(3)]
            plan.size = max(ext)
            bindings = {b["slot"]: b["materialId"] for b in a["materialBindings"]}
            for lod in sorted(a["lods"], key=lambda x: x["level"]):
                what = "LOD " + str(lod["level"]) + " de « " + a["id"] + " »"
                mesh = self._load_glb(lod["uri"], lod["sha256"], what, plan.name + "_LOD" + str(lod["level"]), "asset.lod_missing", " ; LOD ignoré")
                if mesh is None:
                    continue
                mats = [self._material_for_slot(a, sub, bindings) for sub in mesh.submeshes]
                plan.lods.append(LodPlan(int(lod["level"]), mesh, float(lod["minScreenHeight"]), mats))
            if not plan.lods:
                if a["lods"]:
                    self.ctx.warn("asset.proxy", "« " + a["id"] + " » : aucun LOD utilisable, boîte englobante affichée", "assets[" + str(i) + "]")
                plan.proxy = True
                mat = NEUTRAL_MATERIAL
                for b in a["materialBindings"]:
                    if b["materialId"] in self._palette:
                        mat = b["materialId"]
                        break
                mesh = geometry.box(plan.bounds_min, plan.bounds_max, plan.name + "_Proxy", PROXY_SLOT)
                plan.lods.append(LodPlan(0, mesh, 0.0, [self._ensure_material(mat)]))
            for lod in plan.lods:
                for sub in lod.mesh.submeshes:
                    if sub.slot not in plan.slots:
                        plan.slots.append(sub.slot)
            plan.sphere_radius = plan.lods[0].mesh.sphere_radius()
            self._screen_sizes(plan)
            if plan.collision_type == "capsule":
                width = min(ext[0], ext[1])
                radius = min(max(0.1 * width, 10.0), max(width * 0.5, 0.5))
                plan.capsule_radius = radius
                plan.capsule_length = max(0.0, ext[2] - 2 * radius)
            if plan.collision_type in ("convex", "trimesh"):
                uri = a["collision"]["uri"]
                if uri is not None:
                    plan.collision_mesh = self._load_glb(uri, None, "collision de « " + a["id"] + " »", plan.name + "_Collision", "asset.collision_missing", " ; dernier LOD utilisé")
                    plan.collision_from_glb = plan.collision_mesh is not None
                if plan.collision_mesh is None:
                    plan.collision_mesh = plan.lods[-1].mesh
            self.assets.append(plan)

    def _screen_sizes(self, plan: AssetPlan) -> None:
        """Seuils d'écran d'Unreal équivalents à la règle des contrats.

        Contrat (et importeurs Godot / Unity) : le LOD k cède la place au suivant quand
        taille × échelle / (2 · d · tan(champ/2)) < minScreenHeight_k, d mesurée au centre de la
        boîte. Unreal (``ComputeBoundsScreenSize``) compare au seuil le DIAMÈTRE de la sphère
        englobante 2R / (2 · d · tan(champ/2)) : même distance de bascule avec
        ScreenSize_{k+1} = minScreenHeight_k × 2R / taille.
        """
        ratio = (2 * plan.sphere_radius / plan.size) if plan.size > 0 else 1.0
        previous = 1.0
        adjusted = False
        for k, lod in enumerate(plan.lods):
            if k == 0:
                lod.screen_size = 1.0
                continue
            s = plan.lods[k - 1].min_screen_height * ratio
            if not s < previous:
                s = previous * 0.5
                adjusted = True
            if s <= 1e-6:
                s = 1e-6
                adjusted = True
            lod.screen_size = s
            previous = s
        if adjusted:
            self.ctx.warn(
                "asset.lod_screen_sizes_adjusted",
                "« " + plan.id + " » : seuils minScreenHeight non décroissants ou nuls, seuils d'Unreal rendus strictement décroissants",
                "assets[" + str(plan.index) + "].lods",
            )

    def _material_for_slot(self, a: dict, sub, bindings: dict) -> str:
        if sub.slot in bindings:
            material_id = bindings[sub.slot]
            if material_id in self._palette:
                return self._ensure_material(material_id)
            self.ctx.warn(
                "asset.material_missing",
                "« " + a["id"] + " » : matériau « " + material_id + " » de l'emplacement « " + sub.slot + " » absent de la palette",
                "assets." + a["id"],
            )
        else:
            self.ctx.warn("asset.unbound_slot", "« " + a["id"] + " » : emplacement « " + sub.slot + " » sans liaison, matériau du GLB gardé", "assets." + a["id"])
        return self._gltf_material(a["id"], sub)

    # -----------------------------------------------------------------------------------------
    # lots

    def _build_batches(self) -> None:
        with_tints = bool(self.ctx.opt("instances/teintes"))
        hide = bool(self.ctx.opt("lod/masquer_au_dela_du_dernier"))
        for i, b in enumerate(self.manifest["instanceBatches"]):
            asset = self.assets[int(b["assetIndex"])]
            count = int(b["count"])
            data = self._buffers[b["buffer"]]
            off = int(b["byteOffset"])
            f = array("f")
            f.frombytes(bytes(data[off:off + count * INSTANCE_STRIDE * 4]))
            if _BIG_ENDIAN:
                f.byteswap()
            vals = f.tolist()
            p = BatchPlan()
            p.index = i
            p.asset = asset
            p.layer = b["layer"]
            p.chunk = (int(b["chunk"][0]), int(b["chunk"][1]))
            p.cast_shadows = bool(b["castShadows"])
            p.collision = bool(b["collision"])
            p.name = asset.name[3:] + "_" + paths.chunk_label(p.chunk[0]) + "_" + paths.chunk_label(p.chunk[1])
            max_scale = 0.0
            for k in range(count):
                o = k * INSTANCE_STRIDE
                tr = vals[o:o + INSTANCE_STRIDE]
                if not all(math.isfinite(v) for v in tr):
                    raise TerraloomImportError("package.bad_buffer", "instanceBatches[" + str(i) + "] : transformation " + str(k) + " non finie", "instanceBatches[" + str(i) + "]")
                p.translations.append(space.point(tr[0:3]))
                p.rotations.append(space.quat(tr[3:7]))
                s = space.scale(tr[7:10])
                p.scales.append(s)
                max_scale = max(max_scale, abs(s[0]), abs(s[1]), abs(s[2]))
            p.max_scale = max_scale if max_scale > 0 else 1.0
            if with_tints and b["tintsByteOffset"] is not None:
                t0 = int(b["tintsByteOffset"])
                raw = bytes(data[t0:t0 + count * 4])
                p.tints = [(raw[4 * k] / 255.0, raw[4 * k + 1] / 255.0, raw[4 * k + 2] / 255.0, raw[4 * k + 3] / 255.0) for k in range(count)]
            q0 = space.point(b["bounds"]["min"])
            q1 = space.point(b["bounds"]["max"])
            p.bounds_min = tuple(min(q0[k], q1[k]) for k in range(3))
            p.bounds_max = tuple(max(q0[k], q1[k]) for k in range(3))
            last = asset.lods[-1].min_screen_height
            if hide and last > 0 and not asset.proxy:
                # Distance (au centre) où l'instance la plus grande passe sous le dernier seuil,
                # repoussée de son rayon : jamais masquée plus tôt que la règle des contrats.
                d = asset.size * p.max_scale / (2 * last * self._tan_half_fov)
                p.cull_distance = d + asset.sphere_radius * p.max_scale
            self.batches.append(p)
        seen = {}
        for p in self.batches:
            seen[p.name] = seen.get(p.name, 0) + 1
        for p in self.batches:
            if seen[p.name] > 1:
                p.name += "_b" + str(p.index)

    # -----------------------------------------------------------------------------------------
    # eau et routes

    def _build_water(self) -> None:
        if not self.ctx.opt("eau/maillages"):
            return
        m = self.manifest
        sea = m["water"]["seaLevelM"]
        if sea is None:
            sea = m["terrain"]["seaLevelM"]
        if sea is not None:
            # Mer prolongée au-delà de la carte (horizon) : trois fois sa taille.
            mesh = geometry.plane(float(m["world"]["sizeM"]) * 3, float(sea), "SM_Water_Sea", WATER_MATERIAL)
            self.water.append({"id": "sea", "kind": "sea", "level": float(sea), "widthM": 0.0, "mesh": mesh})
        for i, lake in enumerate(m["water"]["lakes"]):
            mesh = geometry.lake(lake["polygon"], float(lake["surfaceLevelM"]), "SM_Water_" + paths.node_name(lake["id"]), WATER_MATERIAL)
            if mesh is None:
                self.ctx.warn("water.lake_invalid", "lac « " + lake["id"] + " » : contour non triangulable (auto-intersection ?)", "water.lakes[" + str(i) + "]")
                continue
            self.water.append({"id": lake["id"], "kind": "lake", "level": float(lake["surfaceLevelM"]), "widthM": 0.0, "mesh": mesh})
        for river in m["water"]["rivers"]:
            mesh = geometry.ribbon(river["points"], float(river["widthM"]), 0.0, 0.0, "SM_Water_" + paths.node_name(river["id"]), WATER_MATERIAL)
            if mesh is None:
                continue
            self.water.append({"id": river["id"], "kind": "river", "level": 0.0, "widthM": float(river["widthM"]), "mesh": mesh})
        if self.water:
            self._ensure_material(WATER_MATERIAL)

    def _build_roads(self) -> None:
        mode = self.ctx.opt("routes/maillages")
        for s in self.manifest["roads"]["segments"]:
            road = {
                "id": s["id"],
                "from": s["from"],
                "to": s["to"],
                "roadClass": s["roadClass"],
                "widthM": float(s["widthM"]),
                "isBridge": bool(s["isBridge"]),
                "materialId": s["materialId"],
                "material": None,
                "points": [list(space.point(p)) for p in s["points"]],
                "mesh": None,
            }
            if mode == "toutes" or (mode == "ponts" and s["isBridge"]):
                key = s["materialId"] if s["materialId"] in self._palette else NEUTRAL_MATERIAL
                road["material"] = self._ensure_material(key)
                suffix = "_Deck" if s["isBridge"] else "_Surface"
                road["mesh"] = geometry.ribbon(
                    s["points"], float(s["widthM"]),
                    0.0 if s["isBridge"] else geometry.ROAD_LIFT_M,
                    geometry.DECK_THICKNESS_M if s["isBridge"] else 0.0,
                    "SM_Road_" + paths.node_name(s["id"]) + suffix, road["material"],
                )
            self.roads.append(road)

    # -----------------------------------------------------------------------------------------
    # marqueurs

    def _build_markers(self) -> None:
        m = self.manifest
        player_start = bool(self.ctx.opt("gameplay/player_start"))
        for s in m["gameplay"]["spawnPoints"]:
            loc = list(space.point(s["position"]))
            lift = PLAYER_START_HALF_HEIGHT_CM if player_start else 0.0
            self.markers.append({
                "kind": "spawn_point", "id": s["id"], "title": s["id"], "detail": "",
                "location": [loc[0], loc[1], loc[2] + lift], "ground": loc,
                "yaw": space.actor_yaw(float(s["yawDeg"])), "radiusCm": 0.0, "boundary": [],
            })
        for o in m["gameplay"]["objectives"]:
            self.markers.append(self._marker("objective", o["id"], o["title"], "", o["position"]))
        for p in m["pois"]:
            self.markers.append(self._marker("poi", p["id"], p["title"], p["assetId"], p["position"]))
        for s in m["settlements"]:
            mk = self._marker("settlement", s["id"], s["title"], s["kind"], s["center"])
            mk["radiusCm"] = float(s["radiusM"]) * space.CM
            mk["boundary"] = [list(space.point_xz(b[0], b[1], s["center"][1])) for b in s["boundary"]]
            self.markers.append(mk)
        for nd in m["roads"]["nodes"]:
            self.markers.append(self._marker("road_node", nd["id"], nd["id"], nd["kind"], nd["position"]))

    @staticmethod
    def _marker(kind, ident, title, detail, position) -> dict:
        loc = list(space.point(position))
        return {"kind": kind, "id": ident, "title": title, "detail": detail, "location": loc, "ground": loc, "yaw": 0.0, "radiusCm": 0.0, "boundary": []}

    # -----------------------------------------------------------------------------------------
    # métadonnées

    def metadata(self) -> dict:
        """Format, contrats, générateur, monde, importeur, options, statistiques, avertissements."""
        from .constants import FORMAT, FORMAT_VERSION, IMPORTER_NAME, IMPORTER_VERSION

        m = self.manifest
        w = m["world"]
        meta = {
            "format": FORMAT,
            "formatVersion": FORMAT_VERSION,
            "contractsVersion": m["contractsVersion"],
            "generator": dict(m["generator"]),
            "world": {k: w[k] for k in ("id", "title", "seed", "sizeM", "chunkSizeM", "minY", "maxY", "totalInstances")},
            "importer": {"name": IMPORTER_NAME, "version": IMPORTER_VERSION},
            "source": self.source_description,
            "options": self.ctx.effective_options(),
            "stats": {
                "assets": len(self.assets),
                "batches": len(self.batches),
                "materials": len(self.materials),
                "textures": len(self.textures),
                "terrainChunks": len(self.terrain_chunks),
                "fetch": {
                    "package": self.fetcher.from_package,
                    "cache": self.fetcher.from_cache,
                    "downloaded": self.fetcher.downloaded,
                    "failed": self.fetcher.failed,
                },
            },
            "timingsMs": {name: round(ms, 3) for (name, ms) in self.ctx.timings},
            "warnings": [wn.to_json() for wn in self.ctx.warnings],
        }
        if self.ctx.opt("metadonnees/manifeste_complet"):
            meta["manifest"] = json_strict.parse_bytes(self.manifest_bytes)
        return meta


def instance_world_point(batch: BatchPlan, k: int, p) -> tuple:
    """Position Unreal (cm) du point ``p`` du maillage pour l'instance ``k`` du lot."""
    return space.transform_point(batch.translations[k], batch.rotations[k], batch.scales[k], p)
