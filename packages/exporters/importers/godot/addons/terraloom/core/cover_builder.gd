@tool
extends RefCounted
## Couvert de sol (format 2.1, `terrain.cover`) -> nœud « GroundCover » (script ground_cover.gd,
## TerraloomGroundCover). Prépare à l'import tout ce qu'il faut à l'exécution : densités, hauteurs,
## et par asset un maillage dont les surfaces portent le shader du couvert, réglé d'après le
## matériau de la palette (textures, découpe alpha, rétroéclairage `translucency`, rugosité).
## Un asset sans maillage (formes de repli seulement) n'est pas posé : avertissement.

const C = preload("constants.gd")
const GroundCover = preload("ground_cover.gd")
const SHADER := preload("../shaders/ground_cover.gdshader")

## Vent au sommet du maillage (m) par canal : les herbes et les fougères bougent, pas le reste.
const WIND := {"grass": 0.07, "fern": 0.045, "debris": 0.0, "moss": 0.0}
## Côté d'une tuile (m) et rayon au-delà duquel la densité est réduite (m).
const TILE_M := 16.0
const DENSE_M := 25.0

var ctx
var _materials := {}


func _init(p_ctx) -> void:
	ctx = p_ctx


func build(manifest: Dictionary, density: Image, library, terrain) -> Node3D:
	var c: Dictionary = manifest.terrain.cover
	var radius := float(ctx.opt("couvert/rayon_m"))
	var entries := {}
	for e in library.entries:
		entries[String(e.id)] = e
	var layers: Array = []
	for l in c.layers:
		var channel := String(l.channel)
		var assets: Array = []
		for a in l.assets:
			var e: Variant = entries.get(String(a.id))
			if e == null or bool(e.proxy) or e.lods.is_empty():
				ctx.warn("cover.asset_proxy", "couvert « %s » : « %s » n'a pas de maillage, il n'est pas posé" % [channel, a.id])
				continue
			var mesh := _cover_mesh(e.lods[0].mesh, channel, radius)
			assets.append({
				"id": String(a.id),
				"mesh": mesh,
				"scale_min": float(a.scaleRange[0]),
				"scale_max": float(a.scaleRange[1]),
				"align": float(a.alignToSlope),
				"sink": float(a.sinkDepthM),
			})
		if assets.is_empty():
			continue
		layers.append({"channel": channel, "index": C.COVER_CHANNELS.find(channel), "density_per_m2": float(l.densityPerM2), "assets": assets})
	var node := GroundCover.new()
	node.name = "GroundCover"
	node.size_m = float(manifest.terrain.sizeM)
	node.world_seed = int(manifest.world.seed)
	node.density = density
	node.heights = terrain.heights
	node.height_resolution = int(terrain.resolution)
	node.layers = layers
	node.radius_m = radius
	node.tile_m = TILE_M
	node.density_scale = float(ctx.opt("couvert/densite"))
	node.set_meta("terraloom_cover", {"resolution": int(c.resolution), "channels": layers.map(func(x): return x.channel)})
	return node


## Copie du maillage dont chaque surface porte le shader du couvert.
func _cover_mesh(source: Mesh, channel: String, radius: float) -> ArrayMesh:
	var out := ArrayMesh.new()
	out.resource_name = source.resource_name + ".cover"
	var height := maxf(source.get_aabb().size.y, 0.02)
	for s in source.get_surface_count():
		out.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, source.surface_get_arrays(s))
		out.surface_set_name(s, (source as ArrayMesh).surface_get_name(s) if source is ArrayMesh else "cover")
		out.surface_set_material(s, _shader_material(source.surface_get_material(s), channel, height, radius))
	return out


func _shader_material(base: Material, channel: String, height: float, radius: float) -> ShaderMaterial:
	var key := "%s|%s|%.3f" % [base.resource_name if base != null else "", channel, height]
	if _materials.has(key):
		return _materials[key]
	var m := ShaderMaterial.new()
	m.shader = SHADER
	m.resource_name = (base.resource_name if base != null else "terraloom") + ".cover"
	if base is BaseMaterial3D:
		var b := base as BaseMaterial3D
		m.set_shader_parameter("has_albedo", b.albedo_texture != null)
		if b.albedo_texture != null:
			m.set_shader_parameter("albedo_texture", b.albedo_texture)
		m.set_shader_parameter("fallback_color", b.albedo_color)
		m.set_shader_parameter("alpha_mask", b.transparency == BaseMaterial3D.TRANSPARENCY_ALPHA_SCISSOR)
		m.set_shader_parameter("alpha_cutoff", b.alpha_scissor_threshold)
		m.set_shader_parameter("translucency", b.backlight.r if b.backlight_enabled else 0.0)
		m.set_shader_parameter("roughness", b.roughness)
		if b is ORMMaterial3D and (b as ORMMaterial3D).orm_texture != null:
			m.set_shader_parameter("has_orm", true)
			m.set_shader_parameter("orm_texture", (b as ORMMaterial3D).orm_texture)
	m.set_shader_parameter("wind_strength", float(WIND.get(channel, 0.0)))
	m.set_shader_parameter("bend_height", height)
	m.set_shader_parameter("dense_m", minf(DENSE_M, radius * 0.5))
	m.set_shader_parameter("radius_m", radius)
	_materials[key] = m
	return m
