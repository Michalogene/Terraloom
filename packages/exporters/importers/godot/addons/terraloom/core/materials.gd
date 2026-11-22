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
##  - emissive -> emission_texture ; height ignorée (pas de parallaxe : coûteux et sans réglage
##    d'échelle dans le contrat) ;
##  - UV des assets en mètres (C9) : uv1_scale = 1 / tilingM ;
##  - teinte par instance : `vertex_color_use_as_albedo` (couleur MultiMesh, couleur linéaire).

const Textures = preload("textures.gd")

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
	var key := "%s|%d" % [d.maps.get(map), kind]
	if _textures.has(key):
		return _textures[key]
	var img := image_for(material_id, map)
	var tex: Texture2D = textures.make_texture(img, kind) if img != null else null
	_textures[key] = tex
	return tex


## Matériau Godot d'un id de la palette (mis en cache), ou null si l'id est inconnu.
func material(material_id: String) -> Material:
	if _materials.has(material_id):
		return _materials[material_id]
	var d: Variant = defs.get(material_id)
	if d == null:
		return null
	var orm := _texture(material_id, "orm", Textures.Kind.DATA)
	var m: BaseMaterial3D
	if orm != null:
		m = ORMMaterial3D.new()
	else:
		m = StandardMaterial3D.new()
	m.resource_name = material_id
	m.set_meta("terraloom_material_id", material_id)
	m.set_meta("terraloom_pbr_class", d.pbrClass)
	var scale := 1.0 / float(d.tilingM)
	m.uv1_scale = Vector3(scale, scale, 1.0)
	m.vertex_color_use_as_albedo = true
	var albedo := _texture(material_id, "baseColor", Textures.Kind.COLOR)
	if albedo != null:
		m.albedo_texture = albedo
		m.albedo_color = Color.WHITE
	else:
		m.albedo_color = srgb_color(d.fallback.baseColor)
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
	_materials[material_id] = m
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
