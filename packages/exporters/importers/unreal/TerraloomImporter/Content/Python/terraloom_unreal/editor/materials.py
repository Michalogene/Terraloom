"""Matériaux maîtres et instances de matériau construits par ``MaterialEditingLibrary``.

Maîtres partagés (``<dossier>/_Shared``, suffixe de version : un maître existant est réutilisé) :
  - ``M_TerraloomPBR_v1`` (et ``M_TerraloomPBRTwoSided_v1``) : couleur de base = texture sRGB ×
    facteur linéaire × teinte de l'instance (données personnalisées 0, 1, 2 du HISM, 1 par défaut),
    normale (texture, vert déjà retourné à l'import), ORM (R occlusion, G rugosité, B métal) ×
    facteurs, émissif ; UV0 (en mètres) × ``UVScale`` = 1 / tilingM ;
  - ``M_TerraloomWater_v1`` (translucide), ``M_TerraloomHidden_v1`` (masqué, opacité 0 : anneau de
    couture du terrain), ``M_TerraloomSky_v1`` (ciel en dégradé, non éclairé, « Is Sky »).
Terrain : ``M_TerraloomTerrain`` propre au monde, avec exactement ses couches : poids lus dans les
cartes de mélange (UV (x + S/2)/S, (z + S/2)/S), renormalisés par leur somme, mélange de la
couleur, de la normale et de l'ORM de chaque couche répétée tous les tilingM. Les
échantillonneurs sont partagés (``SSM_*_WorldGroupSettings``) : plus de 16 textures possibles.
"""

from __future__ import annotations

from .compat import enum, linear, require, set_props

SHARED_VERSION = "v1"


class Graph:
    """Petit constructeur de graphe de matériau (nœuds disposés en colonnes)."""

    def __init__(self, material):
        self.ue = require()
        self.mel = self.ue.MaterialEditingLibrary
        self.m = material
        self._y = 0

    def node(self, cls_name: str, x: int = -900, **props):
        cls = getattr(self.ue, cls_name)
        e = self.mel.create_material_expression(self.m, cls, x, self._y)
        self._y += 140
        for k, v in props.items():
            e.set_editor_property(k, v)
        return e

    def link(self, a, out: str, b, inp: str) -> None:
        if not self.mel.connect_material_expressions(a, out, b, inp):
            raise RuntimeError("connexion refusée : " + a.get_name() + "." + (out or "<sortie>") + " -> " + b.get_name() + "." + (inp or "<entrée>"))

    def output(self, a, out: str, prop: str) -> None:
        if not self.mel.connect_material_property(a, out, getattr(self.ue.MaterialProperty, prop)):
            raise RuntimeError("connexion refusée vers " + prop)

    def scalar(self, name: str, value: float):
        return self.node("MaterialExpressionScalarParameter", parameter_name=name, default_value=float(value))

    def vector3(self, name: str, value):
        p = self.node("MaterialExpressionVectorParameter", parameter_name=name, default_value=linear(value))
        mask = self.node("MaterialExpressionComponentMask", -700, r=True, g=True, b=True, a=False)
        self.link(p, "", mask, "")
        return mask

    def texture(self, name: str, default, sampler: str, source: str = "SSM_WRAP_WORLD_GROUP_SETTINGS"):
        return self.node(
            "MaterialExpressionTextureSampleParameter2D",
            parameter_name=name,
            texture=default,
            sampler_type=getattr(self.ue.MaterialSamplerType, sampler),
            sampler_source=getattr(self.ue.SamplerSourceMode, source),
        )

    def binary(self, cls_name: str, a, a_out: str, b, b_out: str, x: int = -500):
        e = self.node(cls_name, x)
        self.link(a, a_out, e, "A")
        self.link(b, b_out, e, "B")
        return e

    def multiply(self, a, a_out, b, b_out, x: int = -500):
        return self.binary("MaterialExpressionMultiply", a, a_out, b, b_out, x)

    def add(self, a, a_out, b, b_out, x: int = -400):
        return self.binary("MaterialExpressionAdd", a, a_out, b, b_out, x)


class MaterialFactory:
    def __init__(self, ctx, shared_folder: str, world_folder: str, defaults: dict):
        self.ue = require()
        self.ctx = ctx
        self.shared = shared_folder
        self.world = world_folder
        self.defaults = defaults
        self.tools = self.ue.AssetToolsHelpers.get_asset_tools()
        self.lib = self.ue.EditorAssetLibrary
        self.mel = self.ue.MaterialEditingLibrary
        self.created = []
        self._masters = {}

    # -----------------------------------------------------------------------------------------
    # maîtres

    def _new_material(self, folder: str, name: str):
        path = folder + "/" + name
        if self.lib.does_asset_exist(path):
            self.lib.delete_asset(path)
        mat = self.tools.create_asset(name, folder, self.ue.Material, self.ue.MaterialFactoryNew())
        self.created.append(path)
        return mat

    def master(self, shading: str):
        """Matériau maître d'une sorte : opaque, two_sided, water, hidden, sky."""
        if shading in self._masters:
            return self._masters[shading]
        names = {"opaque": "M_TerraloomPBR", "two_sided": "M_TerraloomPBRTwoSided", "water": "M_TerraloomWater", "hidden": "M_TerraloomHidden", "sky": "M_TerraloomSky"}
        name = names[shading] + "_" + SHARED_VERSION
        path = self.shared + "/" + name
        if self.lib.does_asset_exist(path):
            mat = self.lib.load_asset(path)
        else:
            mat = self._new_material(self.shared, name)
            {"opaque": self._build_pbr, "two_sided": self._build_pbr, "water": self._build_water, "hidden": self._build_hidden, "sky": self._build_sky}[shading](mat, shading)
            self.mel.recompile_material(mat)
        self._masters[shading] = mat
        return mat

    def _usage(self, mat, label: str, **extra) -> None:
        set_props(mat, self.ctx, label, used_with_instanced_static_meshes=True, used_with_static_lighting=True, **extra)

    def _build_pbr(self, mat, shading: str) -> None:
        self._usage(mat, "M_TerraloomPBR", two_sided=(shading == "two_sided"))
        g = Graph(mat)
        uv = g.node("MaterialExpressionTextureCoordinate", -1500, coordinate_index=0)
        uv_scaled = g.multiply(uv, "", g.scalar("UVScale", 1.0), "", -1300)
        base_tex = g.texture("BaseColorTexture", self.defaults["white"], "SAMPLERTYPE_COLOR")
        g.link(uv_scaled, "", base_tex, "UVs")
        base = g.multiply(base_tex, "RGB", g.vector3("BaseColorFactor", (1, 1, 1)), "")
        tint_r = g.node("MaterialExpressionPerInstanceCustomData", -900, data_index=0, const_default_value=1.0)
        tint_g = g.node("MaterialExpressionPerInstanceCustomData", -900, data_index=1, const_default_value=1.0)
        tint_b = g.node("MaterialExpressionPerInstanceCustomData", -900, data_index=2, const_default_value=1.0)
        tint_rg = g.binary("MaterialExpressionAppendVector", tint_r, "", tint_g, "", -700)
        tint = g.binary("MaterialExpressionAppendVector", tint_rg, "", tint_b, "", -600)
        g.output(g.multiply(base, "", tint, "", -300), "", "MP_BASE_COLOR")
        normal = g.texture("NormalTexture", self.defaults["flat_normal"], "SAMPLERTYPE_NORMAL")
        g.link(uv_scaled, "", normal, "UVs")
        g.output(normal, "RGB", "MP_NORMAL")
        orm = g.texture("OrmTexture", self.defaults["white_linear"], "SAMPLERTYPE_MASKS")
        g.link(uv_scaled, "", orm, "UVs")
        g.output(orm, "R", "MP_AMBIENT_OCCLUSION")
        g.output(g.multiply(orm, "G", g.scalar("RoughnessFactor", 1.0), ""), "", "MP_ROUGHNESS")
        g.output(g.multiply(orm, "B", g.scalar("MetallicFactor", 1.0), ""), "", "MP_METALLIC")
        emissive = g.texture("EmissiveTexture", self.defaults["black"], "SAMPLERTYPE_COLOR")
        g.link(uv_scaled, "", emissive, "UVs")
        g.output(g.multiply(emissive, "RGB", g.scalar("EmissiveScale", 1.0), ""), "", "MP_EMISSIVE_COLOR")

    def _build_water(self, mat, shading: str) -> None:
        self._usage(mat, "M_TerraloomWater", blend_mode=enum("BlendMode.BLEND_TRANSLUCENT"),
                    translucency_lighting_mode=enum("TranslucencyLightingMode.TLM_SURFACE_PER_PIXEL_LIGHTING"))
        g = Graph(mat)
        g.output(g.vector3("BaseColorFactor", (0.05, 0.16, 0.22)), "", "MP_BASE_COLOR")
        g.output(g.scalar("RoughnessFactor", 0.06), "", "MP_ROUGHNESS")
        g.output(g.scalar("Opacity", 0.7), "", "MP_OPACITY")

    def _build_hidden(self, mat, shading: str) -> None:
        self._usage(mat, "M_TerraloomHidden", blend_mode=enum("BlendMode.BLEND_MASKED"), shading_model=enum("MaterialShadingModel.MSM_UNLIT"))
        g = Graph(mat)
        g.output(g.node("MaterialExpressionConstant", -400, r=0.0), "", "MP_OPACITY_MASK")

    def _build_sky(self, mat, shading: str) -> None:
        set_props(mat, self.ctx, "M_TerraloomSky", shading_model=enum("MaterialShadingModel.MSM_UNLIT"), is_sky=True, two_sided=True)
        g = Graph(mat)
        # μ = sinus de l'élévation de la direction de vue (−vecteur caméra, Z = haut).
        camera = g.node("MaterialExpressionCameraVectorWS", -1500)
        cz = g.node("MaterialExpressionComponentMask", -1300, r=False, g=False, b=True, a=False)
        g.link(camera, "", cz, "")
        mu = g.multiply(cz, "", g.node("MaterialExpressionConstant", -1300, r=-1.0), "", -1100)
        sky_t = g.node("MaterialExpressionSaturate", -900)
        g.link(mu, "", sky_t, "")
        sky = g.node("MaterialExpressionLinearInterpolate", -700)
        g.link(g.vector3("HorizonRadiance", (1, 1, 1)), "", sky, "A")
        g.link(g.vector3("ZenithRadiance", (1, 1, 1)), "", sky, "B")
        g.link(sky_t, "", sky, "Alpha")
        edge = g.add(g.multiply(mu, "", g.node("MaterialExpressionConstant", -900, r=200.0), "", -800), "", g.node("MaterialExpressionConstant", -800, r=1.0), "", -700)
        edge_t = g.node("MaterialExpressionSaturate", -600)
        g.link(edge, "", edge_t, "")
        final = g.node("MaterialExpressionLinearInterpolate", -400)
        g.link(g.vector3("GroundRadiance", (0.1, 0.1, 0.1)), "", final, "A")
        g.link(sky, "", final, "B")
        g.link(edge_t, "", final, "Alpha")
        g.output(final, "", "MP_EMISSIVE_COLOR")

    # -----------------------------------------------------------------------------------------
    # terrain

    def terrain_material(self, name: str, layer_count: int):
        """Matériau de terrain propre au monde (``layer_count`` couches, 1 à 8)."""
        mat = self._new_material(self.world + "/Materials", name)
        self._usage(mat, name)
        g = Graph(mat)
        uv = g.node("MaterialExpressionTextureCoordinate", -2200, coordinate_index=0)
        splat_uv = g.binary(
            "MaterialExpressionDivide",
            g.add(uv, "", g.scalar("TerrainHalfSize", 32.0), "", -2000), "",
            g.scalar("TerrainSize", 64.0), "", -1900,
        )
        splats = []
        for s in range((layer_count + 3) // 4):
            tex = g.texture("Splat" + str(s), self.defaults["black_weights"], "SAMPLERTYPE_LINEAR_COLOR", "SSM_CLAMP_WORLD_GROUP_SETTINGS")
            g.link(splat_uv, "", tex, "UVs")
            splats.append(tex)
        acc = {"base": None, "normal": None, "ao": None, "rough": None, "metal": None, "weight": None}

        def accumulate(key, expr, out, weight):
            term = g.multiply(expr, out, weight, "", -600)
            acc[key] = term if acc[key] is None else g.add(acc[key], "", term, "", -500)

        for k in range(layer_count):
            p = "L" + str(k) + "_"
            weight = splats[k // 4]
            channel = "RGBA"[k % 4]
            w = g.node("MaterialExpressionComponentMask", -1600, r=channel == "R", g=channel == "G", b=channel == "B", a=channel == "A")
            g.link(weight, "RGBA", w, "")
            luv = g.multiply(uv, "", g.scalar(p + "UVScale", 0.25), "", -1600)
            base_tex = g.texture(p + "BaseColorTexture", self.defaults["white"], "SAMPLERTYPE_COLOR")
            g.link(luv, "", base_tex, "UVs")
            base = g.multiply(base_tex, "RGB", g.vector3(p + "BaseColorFactor", (1, 1, 1)), "", -900)
            normal = g.texture(p + "NormalTexture", self.defaults["flat_normal"], "SAMPLERTYPE_NORMAL")
            g.link(luv, "", normal, "UVs")
            orm = g.texture(p + "OrmTexture", self.defaults["white_linear"], "SAMPLERTYPE_MASKS")
            g.link(luv, "", orm, "UVs")
            rough = g.multiply(orm, "G", g.scalar(p + "RoughnessFactor", 1.0), "", -900)
            metal = g.multiply(orm, "B", g.scalar(p + "MetallicFactor", 1.0), "", -900)
            accumulate("base", base, "", w)
            accumulate("normal", normal, "RGB", w)
            accumulate("ao", orm, "R", w)
            accumulate("rough", rough, "", w)
            accumulate("metal", metal, "", w)
            acc["weight"] = w if acc["weight"] is None else g.add(acc["weight"], "", w, "", -500)
        total = g.node("MaterialExpressionMax", -300)
        g.link(acc["weight"], "", total, "A")
        g.link(g.node("MaterialExpressionConstant", -400, r=0.0001), "", total, "B")
        for key, prop in (("base", "MP_BASE_COLOR"), ("ao", "MP_AMBIENT_OCCLUSION"), ("rough", "MP_ROUGHNESS"), ("metal", "MP_METALLIC")):
            g.output(g.binary("MaterialExpressionDivide", acc[key], "", total, "", -200), "", prop)
        n = g.node("MaterialExpressionNormalize", -200)
        g.link(acc["normal"], "", n, "")
        g.output(n, "", "MP_NORMAL")
        self.mel.recompile_material(mat)
        return mat

    # -----------------------------------------------------------------------------------------
    # instances

    def instance(self, name: str, parent, scalars=None, vectors=None, textures=None):
        path = self.world + "/Materials/" + name
        if self.lib.does_asset_exist(path):
            self.lib.delete_asset(path)
        mi = self.tools.create_asset(name, self.world + "/Materials", self.ue.MaterialInstanceConstant, self.ue.MaterialInstanceConstantFactoryNew())
        self.created.append(path)
        self.mel.set_material_instance_parent(mi, parent)
        for k, v in (scalars or {}).items():
            self.mel.set_material_instance_scalar_parameter_value(mi, k, float(v))
        for k, v in (vectors or {}).items():
            self.mel.set_material_instance_vector_parameter_value(mi, k, linear(v))
        for k, v in (textures or {}).items():
            if v is not None:
                self.mel.set_material_instance_texture_parameter_value(mi, k, v)
        self.mel.update_material_instance(mi)
        return mi
