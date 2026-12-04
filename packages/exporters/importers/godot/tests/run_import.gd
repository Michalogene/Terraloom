extends SceneTree
## Lance l'importeur Terraloom dans Godot (sans interface) et écrit un rapport JSON de la scène
## obtenue : c'est ce que packages/exporters/test/godot.test.ts confronte aux attentes calculées
## en TypeScript depuis les contrats.
##
##   godot --headless --path <projet> -s res://terraloom_tests/run_import.gd -- \
##       --package <world.json | dossier | .tlw> --out <rapport.json> \
##       [--imported res://monde.tlw] [--options '{"lod/cellule_m": 16}']
##
## `--imported` relit en plus la scène produite par le greffon d'import (`godot --import`) et
## la décrit de la même façon : les deux chemins doivent donner la même scène.

const Importer = preload("res://addons/terraloom/world_importer.gd")

const MAX_BUFFER_FLOATS := 4096


func _init() -> void:
	var args := _parse_args(OS.get_cmdline_user_args())
	var report := {"godot": Engine.get_version_info().string}
	if not args.has("package") or not args.has("out"):
		printerr("usage : --package <chemin> --out <rapport.json> [--imported res://...] [--options <json>]")
		quit(2)
		return
	var options: Variant = {}
	if args.has("options"):
		options = JSON.parse_string(String(args.options))
		if typeof(options) != TYPE_DICTIONARY:
			printerr("--options : objet JSON attendu")
			quit(2)
			return
	var importer := Importer.new()
	var world := importer.import_package(String(args.package), options)
	report["direct"] = _describe(world, importer)
	if world != null:
		world.free()
	if args.has("imported"):
		var scene: Variant = ResourceLoader.load(String(args.imported), "", ResourceLoader.CACHE_MODE_IGNORE)
		if scene is PackedScene:
			var inst := (scene as PackedScene).instantiate() as Node3D
			report["imported"] = _describe(inst, null)
			inst.free()
		else:
			report["imported"] = {"ok": false, "error": {"code": "test.not_imported", "message": "%s n'a pas été importé comme PackedScene" % args.imported, "path": ""}}
	var f := FileAccess.open(String(args.out), FileAccess.WRITE)
	if f == null:
		printerr("écriture impossible : %s" % args.out)
		quit(3)
		return
	var stored := f.store_string(JSON.stringify(report, "", false))
	f.close()
	if not stored:
		printerr("écriture incomplète : %s" % args.out)
		quit(3)
		return
	quit(0)


func _parse_args(argv: PackedStringArray) -> Dictionary:
	var out := {}
	var i := 0
	while i < argv.size():
		var a := argv[i]
		if a.begins_with("--") and i + 1 < argv.size():
			out[a.substr(2)] = argv[i + 1]
			i += 2
		else:
			i += 1
	return out


# ---------------------------------------------------------------------------------------
# description de la scène
# ---------------------------------------------------------------------------------------

static func _v(v: Vector3) -> Array:
	return [v.x, v.y, v.z]


static func _c(c: Color) -> Array:
	return [c.r, c.g, c.b, c.a]


static func _aabb(a: AABB) -> Dictionary:
	return {"min": _v(a.position), "max": _v(a.end)}


static func _xform(t: Transform3D) -> Dictionary:
	return {"origin": _v(t.origin), "x": _v(t.basis.x), "y": _v(t.basis.y), "z": _v(t.basis.z)}


## Transformation relative à `world_root` (les nœuds décrits ne sont pas dans l'arbre de scène).
static func _rel(node: Node, world_root: Node) -> Transform3D:
	var t := Transform3D.IDENTITY
	var n := node
	while n != null and n != world_root:
		if n is Node3D:
			t = (n as Node3D).transform * t
		n = n.get_parent()
	return t


static func _walk(node: Node, out: Array) -> void:
	for child in node.get_children():
		out.append(child)
		_walk(child, out)


func _describe(world: Node3D, importer) -> Dictionary:
	var d := {"ok": world != null}
	if importer != null:
		d["error"] = {"code": importer.error_code, "message": importer.error_message, "path": importer.error_path}
		d["warnings"] = importer.warnings
		d["timings_ms"] = importer.timings_ms
		d["fetch"] = importer.fetch_stats
	if world == null:
		return d
	d["name"] = String(world.name)
	d["meta"] = world.get_meta("terraloom", {})
	var nodes: Array = []
	_walk(world, nodes)
	var tree := []
	for n in nodes:
		tree.append({"path": String(world.get_path_to(n)), "class": n.get_class(), "owned": n.owner == world})
	d["tree"] = tree
	d["terrain"] = _terrain(world)
	d["batches"] = _batches(world)
	d["collisions"] = _collisions(world)
	d["lighting"] = _lighting(world)
	d["gameplay"] = _gameplay(world)
	d["water"] = _meshes(world.get_node_or_null("Water"), world)
	d["roads"] = _roads(world)
	return d


func _material(m: Material) -> Dictionary:
	if m == null:
		return {}
	var out := {"class": m.get_class(), "name": m.resource_name}
	if m.has_meta("terraloom_material_id"):
		out["id"] = m.get_meta("terraloom_material_id")
	if m is BaseMaterial3D:
		var b := m as BaseMaterial3D
		out["albedo_color"] = _c(b.albedo_color)
		out["albedo_texture"] = b.albedo_texture != null
		out["normal_texture"] = b.normal_texture != null
		out["roughness"] = b.roughness
		out["metallic"] = b.metallic
		out["vertex_color_use_as_albedo"] = b.vertex_color_use_as_albedo
		out["uv1_scale"] = _v(b.uv1_scale)
		out["transparency"] = b.transparency
		out["alpha_scissor_threshold"] = b.alpha_scissor_threshold
		out["cull_mode"] = b.cull_mode
		out["backlight_enabled"] = b.backlight_enabled
		out["backlight"] = _c(b.backlight)
		out["uv_mode"] = m.get_meta("terraloom_uv_mode", "")
		if m is ORMMaterial3D:
			out["orm_texture"] = (m as ORMMaterial3D).orm_texture != null
	elif m is ShaderMaterial:
		var sm := m as ShaderMaterial
		out["shader"] = sm.shader.resource_path if sm.shader != null else ""
	return out


## Sommets extrêmes d'une surface (repère du maillage) : le plus au Nord (z min), le plus à
## l'Est (x max), le plus haut (y max), le plus bas (y min).
static func _extremes(verts: PackedVector3Array) -> Dictionary:
	if verts.is_empty():
		return {}
	var north := verts[0]
	var east := verts[0]
	var top := verts[0]
	var bottom := verts[0]
	for v in verts:
		if v.z < north.z:
			north = v
		if v.x > east.x:
			east = v
		if v.y > top.y:
			top = v
		if v.y < bottom.y:
			bottom = v
	return {"north": _v(north), "east": _v(east), "top": _v(top), "bottom": _v(bottom)}


func _mesh(mesh: Mesh) -> Dictionary:
	if mesh == null:
		return {}
	var surfaces := []
	for s in mesh.get_surface_count():
		var arrays := mesh.surface_get_arrays(s)
		var verts: PackedVector3Array = arrays[Mesh.ARRAY_VERTEX]
		var normals: PackedVector3Array = arrays[Mesh.ARRAY_NORMAL] if arrays[Mesh.ARRAY_NORMAL] != null else PackedVector3Array()
		var indices: PackedInt32Array = arrays[Mesh.ARRAY_INDEX] if arrays[Mesh.ARRAY_INDEX] != null else PackedInt32Array()
		var name := ""
		if mesh is ArrayMesh:
			name = (mesh as ArrayMesh).surface_get_name(s)
		# Orientation géométrique du premier triangle (Godot : sens horaire vu de face).
		var geo := Vector3.ZERO
		if verts.size() >= 3:
			var i0 := indices[0] if indices.size() >= 3 else 0
			var i1 := indices[1] if indices.size() >= 3 else 1
			var i2 := indices[2] if indices.size() >= 3 else 2
			geo = (verts[i1] - verts[i0]).cross(verts[i2] - verts[i0])
		var tangents: Variant = arrays[Mesh.ARRAY_TANGENT]
		surfaces.append({
			"name": name,
			"vertices": verts.size(),
			"triangles": floori((indices.size() if indices.size() > 0 else verts.size()) / 3.0),
			"extremes": _extremes(verts),
			"first_normal": _v(normals[0]) if normals.size() > 0 else [],
			"first_triangle_cross": _v(geo),
			"has_tangents": tangents != null and (tangents as PackedFloat32Array).size() > 0,
			"material": _material(mesh.surface_get_material(s)),
		})
	return {"class": mesh.get_class(), "aabb": _aabb(mesh.get_aabb()), "surfaces": surfaces}


func _terrain(world: Node3D) -> Dictionary:
	var t := world.get_node_or_null("Terrain")
	if t == null:
		return {}
	var out := {"chunks": [], "chunk_count": t.get_meta("terraloom_chunks", 0)}
	var heights := {}
	for child in t.get_children():
		if child is MeshInstance3D:
			var mi := child as MeshInstance3D
			var verts: PackedVector3Array = mi.mesh.surface_get_arrays(0)[Mesh.ARRAY_VERTEX]
			var normals: PackedVector3Array = mi.mesh.surface_get_arrays(0)[Mesh.ARRAY_NORMAL]
			var all_up := true
			for n in normals:
				if n.y <= 0.0:
					all_up = false
			for v in verts:
				heights["%d,%d" % [roundi(v.x * 1000.0), roundi(v.z * 1000.0)]] = v.y
			var desc := _mesh(mi.mesh)
			desc["name"] = String(mi.name)
			desc["chunk"] = [mi.get_meta("terraloom_chunk").x, mi.get_meta("terraloom_chunk").y]
			desc["normals_up"] = all_up
			out.chunks.append(desc)
	# Hauteurs du maillage aux sommets de grille demandés par le test (x, z entiers en mm).
	out["vertex_heights"] = heights
	var mat: Variant = null
	if not out.chunks.is_empty():
		mat = (t.get_child(0) as MeshInstance3D).mesh.surface_get_material(0)
	if mat is ShaderMaterial:
		var sm := mat as ShaderMaterial
		var splats := []
		for g in 2:
			var tex: Variant = sm.get_shader_parameter("splat_%d" % g)
			if tex is Texture2D:
				var img := (tex as Texture2D).get_image()
				splats.append({"width": img.get_width(), "height": img.get_height(), "format": img.get_format(), "data": Array(img.get_data()) if img.get_width() <= 64 else []})
		var layers_node := t.get_node_or_null("TerrainLayers")
		out["material"] = {
			"shader": sm.shader.resource_path,
			"layer_count": sm.get_shader_parameter("layer_count"),
			"layer_tiling": Array(sm.get_shader_parameter("layer_tiling")),
			"layer_porosity": Array(sm.get_shader_parameter("layer_porosity")),
			"layer_fallback": Array(sm.get_meta("terraloom_layer_fallback", [])).map(func(v): return [v.x, v.y, v.z, v.w]),
			"layer_maps": Array(sm.get_meta("terraloom_layer_maps", [])).map(func(v): return [v.x, v.y, v.z, v.w]),
			"layer_textures": _layer_textures(layers_node),
			"layer_compressed": _layer_compressed(layers_node),
			"layers_node_material": layers_node != null and layers_node.material == sm,
			"mask_channels": [sm.get_shader_parameter("wetness_channel"), sm.get_shader_parameter("bank_channel"), sm.get_shader_parameter("curvature_channel")],
			"splats": splats,
		}
	var col := t.get_node_or_null("Collision/HeightMap") as CollisionShape3D
	if col != null:
		var hm := col.shape as HeightMapShape3D
		out["collision"] = {"width": hm.map_width, "depth": hm.map_depth, "scale": _v(col.scale), "position": _v(col.position), "data": Array(hm.map_data) if hm.map_data.size() <= 4096 else []}
	return out


## Calques des couches (nœud TerrainLayers, lot R2) : [couleur, normale, ORM, hauteur] -> côté de l'image
## (0 si absente ou vide : une image perdue à l'enregistrement de la scène se voit ici).
static func _layer_textures(node: Node) -> Array:
	var out := []
	if node == null:
		return out
	var sets: Array = [node.albedo, node.normal, node.orm, node.height]
	for k in (sets[0] as Array).size():
		var row := []
		for images in sets:
			var img: Image = images[k] if k < images.size() else null
			row.append(img.get_width() if img != null and not img.is_empty() else 0)
		out.append(row)
	return out


## Calques de la couche 0 [couleur, normale, ORM, hauteur] : compressés en VRAM (S3TC/ETC2) ou non.
static func _layer_compressed(node: Node) -> Array:
	var out := []
	if node == null:
		return out
	for images in [node.albedo, node.normal, node.orm, node.height]:
		var img: Image = images[0] if not (images as Array).is_empty() else null
		out.append(img != null and img.is_compressed())
	return out


func _batches(world: Node3D) -> Array:
	var out := []
	var inst := world.get_node_or_null("Instances")
	if inst == null:
		return out
	var nodes: Array = []
	_walk(inst, nodes)
	for n in nodes:
		if not (n is MultiMeshInstance3D):
			continue
		var mmi := n as MultiMeshInstance3D
		var mm := mmi.multimesh
		var buffer := mm.buffer
		out.append({
			"path": String(world.get_path_to(mmi)),
			"layer": String(mmi.get_parent().name),
			"asset": mmi.get_meta("terraloom_asset", ""),
			"batch": mmi.get_meta("terraloom_batch", -1),
			"lod": mmi.get_meta("terraloom_lod", -1),
			"proxy": mmi.get_meta("terraloom_proxy", false),
			"imposter": mmi.get_meta("terraloom_imposter", false),
			"transform_format": mm.transform_format,
			"instance_count": mm.instance_count,
			"use_colors": mm.use_colors,
			"buffer": Array(buffer) if buffer.size() <= MAX_BUFFER_FLOATS else [],
			"buffer_size": buffer.size(),
			"custom_aabb": _aabb(mmi.custom_aabb),
			"multimesh_custom_aabb": _aabb(mm.custom_aabb),
			"visibility_range_begin": mmi.visibility_range_begin,
			"visibility_range_end": mmi.visibility_range_end,
			"visibility_range_begin_margin": mmi.visibility_range_begin_margin,
			"visibility_range_end_margin": mmi.visibility_range_end_margin,
			"cast_shadow": mmi.cast_shadow,
			"transform": _xform(_rel(mmi, world)),
			"mesh": _mesh(mm.mesh),
		})
	return out


func _shape(s: Shape3D) -> Dictionary:
	var out := {"class": s.get_class() if s != null else ""}
	if s is BoxShape3D:
		out["size"] = _v((s as BoxShape3D).size)
	elif s is CapsuleShape3D:
		out["radius"] = (s as CapsuleShape3D).radius
		out["height"] = (s as CapsuleShape3D).height
	elif s is ConvexPolygonShape3D:
		out["points"] = (s as ConvexPolygonShape3D).points.size()
	elif s is ConcavePolygonShape3D:
		var faces := (s as ConcavePolygonShape3D).get_faces()
		out["faces"] = floori(faces.size() / 3.0)
		var lo := Vector3.INF
		var hi := -Vector3.INF
		for v in faces:
			lo = lo.min(v)
			hi = hi.max(v)
		out["faces_aabb"] = {"min": _v(lo), "max": _v(hi)} if faces.size() > 0 else {}
	return out


func _collisions(world: Node3D) -> Array:
	var out := []
	var col := world.get_node_or_null("Collisions")
	if col == null:
		return out
	for body in col.get_children():
		if not (body is StaticBody3D):
			continue
		var shapes := []
		for cs in body.get_children():
			if cs is CollisionShape3D:
				var d := _shape((cs as CollisionShape3D).shape)
				d["transform"] = _xform(_rel(cs, world))
				shapes.append(d)
		out.append({"name": String(body.name), "asset": body.get_meta("terraloom_asset", ""), "layer": body.get_meta("terraloom_layer", ""), "shapes": shapes})
	return out


func _lighting(world: Node3D) -> Dictionary:
	var l := world.get_node_or_null("Lighting")
	if l == null:
		return {}
	var out := {"meta": l.get_meta("terraloom_lighting", {})}
	var sun := l.get_node_or_null("Sun") as DirectionalLight3D
	if sun != null:
		out["sun"] = {
			"forward": _v(-sun.transform.basis.z),
			"color": _c(sun.light_color),
			"energy": sun.light_energy,
			"lux": sun.light_intensity_lux,
			"temperature": sun.light_temperature,
			"angular_distance": sun.light_angular_distance,
			"shadow": sun.shadow_enabled,
			"max_distance": sun.directional_shadow_max_distance,
			"shadow_mode": sun.directional_shadow_mode,
		}
	var bounce := l.get_node_or_null("GroundBounce") as DirectionalLight3D
	if bounce != null:
		out["bounce"] = {"forward": _v(-bounce.transform.basis.z), "color": _c(bounce.light_color), "energy": bounce.light_energy, "shadow": bounce.shadow_enabled, "specular": bounce.light_specular}
	var we := l.get_node_or_null("Environment") as WorldEnvironment
	if we != null:
		var env := we.environment
		var sky_mat: Variant = env.sky.sky_material if env.sky != null else null
		var sky := {"class": sky_mat.get_class() if sky_mat != null else ""}
		if sky_mat is PhysicalSkyMaterial:
			sky["turbidity"] = sky_mat.turbidity
			sky["ground_color"] = _c(sky_mat.ground_color)
		elif sky_mat is ProceduralSkyMaterial:
			sky["top"] = _c(sky_mat.sky_top_color)
			sky["horizon"] = _c(sky_mat.sky_horizon_color)
			sky["energy"] = sky_mat.sky_energy_multiplier
		out["environment"] = {
			"background_mode": env.background_mode,
			"sky": sky,
			"ambient_light_source": env.ambient_light_source,
			"tonemap_mode": env.tonemap_mode,
			"glow_enabled": env.glow_enabled,
			"glow_intensity": env.glow_intensity,
			"fog_enabled": env.fog_enabled,
			"fog_mode": env.fog_mode,
			"fog_density": env.fog_density,
			"fog_light_color": _c(env.fog_light_color),
			"fog_sky_affect": env.fog_sky_affect,
			"volumetric_fog_enabled": env.volumetric_fog_enabled,
			"volumetric_fog_density": env.volumetric_fog_density,
			"fog_aerial_perspective": env.fog_aerial_perspective,
			"fog_sun_scatter": env.fog_sun_scatter,
			"ssao_enabled": env.ssao_enabled,
			"ssil_enabled": env.ssil_enabled,
			"sdfgi_enabled": env.sdfgi_enabled,
			"background_intensity": env.background_intensity,
		}
		if we.camera_attributes is CameraAttributesPhysical:
			var ca := we.camera_attributes as CameraAttributesPhysical
			out["camera_attributes"] = {"aperture": ca.exposure_aperture, "shutter_speed": ca.exposure_shutter_speed, "sensitivity": ca.exposure_sensitivity}
	var fv := l.get_node_or_null("HeightFog") as FogVolume
	if fv != null:
		out["fog_volume"] = {"size": _v(fv.size), "position": _v(fv.position), "density": (fv.material as FogMaterial).density, "height_falloff": (fv.material as FogMaterial).height_falloff}
	var locals := []
	var ll := l.get_node_or_null("LocalLights")
	if ll != null:
		for light in ll.get_children():
			var d := {"class": light.get_class(), "position": _v(light.position), "forward": _v(-light.transform.basis.z), "color": _c(light.light_color), "energy": light.light_energy, "lumens": light.light_intensity_lumens, "shadow": light.shadow_enabled}
			if light is OmniLight3D:
				d["range"] = light.omni_range
			elif light is SpotLight3D:
				d["range"] = light.spot_range
				d["angle"] = light.spot_angle
			locals.append(d)
	out["local_lights"] = locals
	return out


func _gameplay(world: Node3D) -> Dictionary:
	var out := {}
	for group_name in ["SpawnPoints", "Objectives", "Pois", "Settlements"]:
		var list := []
		var g := world.get_node_or_null("Gameplay/" + group_name)
		if g != null:
			for m in g.get_children():
				var meta := {}
				for key in m.get_meta_list():
					var value: Variant = m.get_meta(key)
					meta[String(key)] = Array(value).map(func(p): return [p.x, p.y]) if value is PackedVector2Array else value
				list.append({"name": String(m.name), "class": m.get_class(), "transform": _xform(_rel(m, world)), "groups": Array(m.get_groups()).map(func(s): return String(s)), "meta": meta})
		out[group_name] = list
	return out


func _meshes(node: Node, world: Node3D) -> Array:
	var out := []
	if node == null:
		return out
	var nodes: Array = []
	_walk(node, nodes)
	for n in nodes:
		if n is MeshInstance3D:
			var d := _mesh((n as MeshInstance3D).mesh)
			d["path"] = String(world.get_path_to(n))
			d["transform"] = _xform(_rel(n, world))
			out.append(d)
	return out


func _roads(world: Node3D) -> Dictionary:
	var r := world.get_node_or_null("Roads")
	if r == null:
		return {}
	var paths := []
	var nodes: Array = []
	_walk(r, nodes)
	for n in nodes:
		if n is Path3D:
			var pts := []
			for i in (n as Path3D).curve.point_count:
				pts.append(_v((n as Path3D).curve.get_point_position(i)))
			paths.append({"path": String(world.get_path_to(n)), "points": pts})
	return {"meshes": _meshes(r, world), "paths": paths, "markers": (r.get_node("Nodes").get_child_count() if r.has_node("Nodes") else 0)}
