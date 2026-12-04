@tool
extends RefCounted
## `MaterialDef` -> `ORMMaterial3D` (ARCHITECTURE.md §5 : « Matériaux : ORMMaterial3D ») quand le
## matériau a une carte ORM ; sinon `StandardMaterial3D` (un ORMMaterial3D sans texture ORM
## n'enregistre pas sa rugosité : elle revient à 1 au rechargement de la scène, Godot 4.7).
##
##  - baseColor sRGB -> albedo_texture ; sans texture, `fallback.baseColor` (linéaire, converti
##    en sRGB pour `albedo_color`, que Godot linéarise) ;
##  - normal OpenGL (+Y) -> normal_texture (convention native de Godot) ;
##  - ORM (R occlusion, G rugosité, B métal) -> orm_texture, rugosité et métal à 1 (multiplicateurs) ;
##  - opacity (contrats 2.2.0, facultative) -> alpha de albedo_texture (canal R de la carte) ;
##  - emissive -> emission_texture ; height ignorée (pas de parallaxe : coûteux et sans réglage
##    d'échelle dans le contrat) ;
##  - UV selon l'emplacement (`materialBindings[].uvMode`) : « metric » (UV en mètres, C9)
##    applique uv1_scale = 1 / tilingM, « atlas » aucune échelle : un matériau par (id, mode) ;
##  - `alphaMode` « mask » : découpe alpha (alpha scissor) au seuil `alphaCutoff`, seulement avec
##    une texture baseColor (sans elle, le secours reste opaque, comme le dit le contrat) ;
##  - `doubleSided` : faces arrière rendues (cartes de feuillage) ; `translucency` : rétroéclairage
##    (backlight) gris de cette intensité, multiplié par l'albédo ;
##  - teinte par instance : `vertex_color_use_as_albedo` (couleur MultiMesh, couleur linéaire).

const Textures = preload("textures.gd")
const DEBRIS_SHADER := preload("../shaders/debris.gdshader")
## Scan de mousse du couvert (lot 3B) : couleur de la mousse des débris s'il est dans la palette.
const MOSS_MATERIAL_ID := "foliage.moss.green"

var ctx
var fetcher
var textures
## MaterialDef par id (manifeste).
var defs := {}
var _materials := {}
var _textures := {}
var _images := {}


func _init(p_ctx, p_fetcher, manifest: Dictionary) -> void:
	ctx = p_ctx
	fetcher = p_fetcher
	textures = Textures.new(p_ctx)
	for d in manifest.materials:
		defs[d.id] = d


static func linear_color(c: Array, alpha: float = 1.0) -> Color:
	return Color(float(c[0]), float(c[1]), float(c[2]), alpha)


## Couleur sRGB (ce qu'attendent `albedo_color` et `light_color`) d'une couleur linéaire du contrat.
static func srgb_color(c: Array, alpha: float = 1.0) -> Color:
	var s := linear_color(c).linear_to_srgb()
	s.a = alpha
	return s


## Image d'une carte du matériau, ou null (carte absente ou illisible : avertissement).
func image_for(material_id: String, map: String) -> Image:
	var d: Variant = defs.get(material_id)
	if d == null or d.maps.get(map) == null:
		return null
	var uri := String(d.maps[map])
	if _images.has(uri):
		return _images[uri]
	var what := "texture %s de « %s »" % [map, material_id]
	var bytes: PackedByteArray = fetcher.fetch(uri, null, what)
	var img: Image = null
	if bytes.is_empty():
		ctx.warn("material.texture_missing", "%s : %s ; couleur de secours utilisée" % [what, fetcher.last_error], uri)
	else:
		img = textures.decode(bytes, what)
		if img == null:
			ctx.warn("material.texture_invalid", textures.last_error, uri)
	_images[uri] = img
	return img


func _texture(material_id: String, map: String, kind: int) -> Texture2D:
	var d: Variant = defs.get(material_id)
	# Couverture publiée à part (contrats 2.2.0, `maps.opacity`) : elle remplace l'alpha de baseColor.
	var opacity_uri: Variant = d.maps.get("opacity") if map == "baseColor" else null
	var key := "%s|%s|%d" % [d.maps.get(map), opacity_uri, kind]
	if _textures.has(key):
		return _textures[key]
	var img := image_for(material_id, map)
	if img != null and opacity_uri != null:
		var cover := image_for(material_id, "opacity")
		if cover != null:
			img = with_opacity(img, cover)
	var tex: Texture2D = textures.make_texture(img, kind) if img != null else null
	_textures[key] = tex
	return tex


## Copie RGBA8 de `color` dont l'alpha est le canal rouge de `opacity` (mis à la taille de `color`).
static func with_opacity(color: Image, opacity: Image) -> Image:
	var out := color.duplicate() as Image
	if out.is_compressed():
		out.decompress()
	out.convert(Image.FORMAT_RGBA8)
	var a := opacity.duplicate() as Image
	if a.is_compressed():
		a.decompress()
	a.convert(Image.FORMAT_RGBA8)
	if a.get_width() != out.get_width() or a.get_height() != out.get_height():
		a.resize(out.get_width(), out.get_height(), Image.INTERPOLATE_BILINEAR)
	var dst := out.get_data()
	var src := a.get_data()
	for i in range(0, dst.size(), 4):
		dst[i + 3] = src[i]
	return Image.create_from_data(out.get_width(), out.get_height(), false, Image.FORMAT_RGBA8, dst)


## Matériau Godot d'un id de la palette pour un mode UV (mis en cache), ou null si l'id est inconnu.
func material(material_id: String, uv_mode: String = "metric") -> Material:
	var key := "%s|%s" % [material_id, uv_mode]
	if _materials.has(key):
		return _materials[key]
	var d: Variant = defs.get(material_id)
	if d == null:
		return null
	var orm := _texture(material_id, "orm", Textures.Kind.DATA)
	var m: BaseMaterial3D
	if orm != null:
		m = ORMMaterial3D.new()
	else:
		m = StandardMaterial3D.new()
	m.resource_name = material_id if uv_mode == "metric" else "%s.%s" % [material_id, uv_mode]
	m.set_meta("terraloom_material_id", material_id)
	m.set_meta("terraloom_pbr_class", d.pbrClass)
	m.set_meta("terraloom_uv_mode", uv_mode)
	var scale := 1.0 / float(d.tilingM) if uv_mode == "metric" else 1.0
	m.uv1_scale = Vector3(scale, scale, 1.0)
	m.vertex_color_use_as_albedo = true
	var albedo := _texture(material_id, "baseColor", Textures.Kind.COLOR)
	if albedo != null:
		m.albedo_texture = albedo
		m.albedo_color = Color.WHITE
		if String(d.get("alphaMode", "opaque")) == "mask":
			m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA_SCISSOR
			m.alpha_scissor_threshold = float(d.get("alphaCutoff", 0.5))
	else:
		m.albedo_color = srgb_color(d.fallback.baseColor)
	if bool(d.get("doubleSided", false)):
		m.cull_mode = BaseMaterial3D.CULL_DISABLED
	var translucency := float(d.get("translucency", 0.0))
	if translucency > 0.0:
		m.backlight_enabled = true
		m.backlight = Color(translucency, translucency, translucency)
	if orm != null:
		(m as ORMMaterial3D).orm_texture = orm
		m.ao_enabled = true
		m.roughness = 1.0
		m.metallic = 1.0
	else:
		m.roughness = float(d.fallback.roughness)
		m.metallic = float(d.fallback.metallic)
	var normal := _texture(material_id, "normal", Textures.Kind.NORMAL)
	if normal != null:
		m.normal_enabled = true
		m.normal_texture = normal
	var emissive := _texture(material_id, "emissive", Textures.Kind.COLOR)
	if emissive != null:
		m.emission_enabled = true
		m.emission = Color.WHITE
		m.emission_texture = emissive
	_materials[key] = m
	return m


## Matériau de débris (lot S1, shaders/debris.gdshader) d'un id de la palette : mêmes textures que `material`,
## plus l'état de surface par instance (mousse, altération, humidité). null si l'id est inconnu.
func debris_material(material_id: String, uv_mode: String = "atlas") -> Material:
	var key := "debris|%s|%s" % [material_id, uv_mode]
	if _materials.has(key):
		return _materials[key]
	var d: Variant = defs.get(material_id)
	if d == null:
		return null
	var m := ShaderMaterial.new()
	m.shader = DEBRIS_SHADER
	m.resource_name = "%s.debris" % material_id
	m.set_meta("terraloom_material_id", material_id)
	m.set_meta("terraloom_pbr_class", d.pbrClass)
	var scale := 1.0 / float(d.tilingM) if uv_mode == "metric" else 1.0
	m.set_shader_parameter("uv_scale", Vector2(scale, scale))
	m.set_shader_parameter("is_wood", String(d.pbrClass).begins_with("bark"))
	m.set_shader_parameter("fallback_albedo", srgb_color(d.fallback.baseColor))
	m.set_shader_parameter("fallback_roughness", float(d.fallback.roughness))
	var albedo := _texture(material_id, "baseColor", Textures.Kind.COLOR)
	m.set_shader_parameter("has_albedo", albedo != null)
	if albedo != null:
		m.set_shader_parameter("albedo_tex", albedo)
	var normal := _texture(material_id, "normal", Textures.Kind.NORMAL)
	m.set_shader_parameter("has_normal", normal != null)
	if normal != null:
		m.set_shader_parameter("normal_tex", normal)
	var orm := _texture(material_id, "orm", Textures.Kind.DATA)
	m.set_shader_parameter("has_orm", orm != null)
	if orm != null:
		m.set_shader_parameter("orm_tex", orm)
	var moss: Texture2D = null
	if defs.has(MOSS_MATERIAL_ID):
		moss = _texture(MOSS_MATERIAL_ID, "baseColor", Textures.Kind.COLOR)
		m.set_shader_parameter("moss_color", srgb_color(defs[MOSS_MATERIAL_ID].fallback.baseColor))
	m.set_shader_parameter("has_moss_tex", moss != null)
	if moss != null:
		m.set_shader_parameter("moss_tex", moss)
	_materials[key] = m
	return m


## Matériau neutre d'un asset sans liaison (gris moyen), partagé.
func neutral() -> Material:
	if _materials.has("__neutral"):
		return _materials["__neutral"]
	var m := StandardMaterial3D.new()
	m.resource_name = "terraloom.neutral"
	m.albedo_color = srgb_color([0.5, 0.5, 0.5])
	m.roughness = 0.9
	m.vertex_color_use_as_albedo = true
	_materials["__neutral"] = m
	return m
