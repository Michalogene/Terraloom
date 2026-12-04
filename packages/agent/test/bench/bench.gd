extends SceneTree
## Banc de référence (ARCHITECTURE.md §0.1, lot P1), lancé par `agent/scripts/bench.ts` :
##   godot --path <projet> --resolution 1920x1080 -s res://terraloom_bench/bench.gd -- --out <dossier>
##
## Importe le monde avec l'importeur Terraloom (options par défaut : qualité « eleve »), puis pour chaque
## prise de vue de `plan.json` : éclairage de son heure (reconstruit par le constructeur d'éclairage de
## l'importeur), caméra, couvert rempli autour d'elle, chauffe, mesure du temps GPU et CPU du rendu image
## par image (RenderingServer, vsync coupée), capture. Pour les prises 4 et 8, vue orthographique de
## l'albédo du terrain seul (rendu sans éclairage, sans instances ni couvert), recadrée en n × n et écrite
## en niveaux de gris bruts pour la mesure de répétition. Relève aussi la densité de texels des couches.

const Importer = preload("res://addons/terraloom/world_importer.gd")
const Lighting = preload("res://addons/terraloom/core/lighting_builder.gd")
const Context = preload("res://addons/terraloom/core/context.gd")

var _out := ""
var _plan: Dictionary = {}
var _world: Node3D
var _cam: Camera3D
var _rid: RID
var _results: Dictionary = {}
var _shot := -1
var _phase := ""
var _frame := 0
var _gpu := PackedFloat64Array()
var _cpu := PackedFloat64Array()
var _env_saved: Environment
var _rep := {}


func _init() -> void:
	var argv := OS.get_cmdline_user_args()
	_out = argv[argv.find("--out") + 1] if argv.has("--out") else OS.get_user_data_dir()
	_plan = JSON.parse_string(FileAccess.get_file_as_string("res://terraloom_bench/plan.json"))
	DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_DISABLED)
	Engine.max_fps = 0
	var importer := Importer.new()
	var t0 := Time.get_ticks_msec()
	_world = importer.import_package(String(_plan.tlw))
	if _world == null:
		printerr("import : ", importer.error_text())
		quit(1)
		return
	print("banc : monde importé en %d ms, %d avertissement(s)" % [Time.get_ticks_msec() - t0, importer.warnings.size()])
	get_root().add_child(_world)
	_cam = Camera3D.new()
	_cam.far = 4000.0
	_cam.near = 0.05
	_world.add_child(_cam)
	_cam.make_current()
	_rid = get_root().get_viewport_rid()
	RenderingServer.viewport_set_measure_render_time(_rid, true)
	_results = {
		"godot": Engine.get_version_info().string,
		"adapter": RenderingServer.get_video_adapter_name(),
		"api": "%s %s" % [RenderingServer.get_current_rendering_driver_name(), RenderingServer.get_video_adapter_api_version()],
		"viewport": [0, 0],
		"videoMemMB": 0,
		"texelDensity": _texel_density(),
		"shots": [],
	}
	print("banc : ", _results.adapter, " | ", _results.api)
	# La première prise de vue est préparée à la première image : pendant `_init`, la scène n'est pas
	# encore dans l'arbre (transformations globales indisponibles).


## Densité de texels : côté des calques du terrain réellement chargés (nœud TerrainLayers, lot R2) et
## répétition de chaque couche ; 0 pour une carte absente (calque uni de secours).
func _texel_density() -> Array:
	var out := []
	var terrain := _world.get_node("Terrain")
	var chunk := terrain.get_child(0) as MeshInstance3D
	var mat := chunk.mesh.surface_get_material(0) as ShaderMaterial
	var tiling: PackedFloat32Array = mat.get_shader_parameter("layer_tiling")
	var maps: PackedVector4Array = mat.get_meta("terraloom_layer_maps", PackedVector4Array())
	var node := terrain.get_node("TerrainLayers")
	var layers: Array = (_plan.lighting.values()[0] as Dictionary).terrain.layers
	for k in int(mat.get_shader_parameter("layer_count")):
		var flags: Vector4 = maps[k] if k < maps.size() else Vector4.ZERO
		var px := {}
		var sets := {"albedo": [node.albedo, flags.x], "normal": [node.normal, flags.y], "orm": [node.orm, flags.z]}
		for map in sets:
			var images: Array = sets[map][0]
			px[map] = (images[k] as Image).get_width() if k < images.size() and float(sets[map][1]) > 0.5 else 0
		out.append({"layer": k, "materialId": String(layers[k].materialId) if k < layers.size() else "", "tilingM": tiling[k], "baseColorPx": px.albedo, "normalPx": px.normal, "ormPx": px.orm})
	return out


func _v3(a: Array) -> Vector3:
	return Vector3(float(a[0]), float(a[1]), float(a[2]))


func _set_lighting(time_key: String) -> void:
	var old := _world.get_node_or_null("Lighting")
	if old != null:
		_world.remove_child(old)
		old.free()
	var ctx := Context.new()
	ctx.options = Importer.default_options()
	var node: Node3D = Lighting.new(ctx).build(_plan.lighting[time_key])
	_world.add_child(node)


func _set_visible(names: Array, on: bool) -> void:
	for n in names:
		var node := _world.get_node_or_null(n) as Node3D
		if node != null:
			node.visible = on


func _next_shot() -> void:
	_shot += 1
	if _shot >= _plan.shots.size():
		_results.videoMemMB = RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_VIDEO_MEM_USED) / 1048576.0
		var f := FileAccess.open(_out.path_join("results.json"), FileAccess.WRITE)
		f.store_string(JSON.stringify(_results, "  "))
		f.close()
		print("banc : terminé")
		quit(0)
		return
	var s: Dictionary = _plan.shots[_shot]
	_set_lighting(String(s.time))
	_set_visible(["Instances", "GroundCover", "Water", "Roads"], true)
	get_root().debug_draw = Viewport.DEBUG_DRAW_DISABLED
	_cam.projection = Camera3D.PROJECTION_PERSPECTIVE
	_cam.fov = float(s.fov)
	_cam.look_at_from_position(_v3(s.eye), _v3(s.target), Vector3.UP)
	var cover := _world.get_node_or_null("GroundCover")
	if cover != null and cover.has_method("fill_now"):
		cover.fill_now(cover.to_local(_cam.global_position))
	_gpu = PackedFloat64Array()
	_cpu = PackedFloat64Array()
	_rep = {}
	_frame = 0
	_phase = "warm"
	print("banc : %d. %s" % [int(s.index), String(s.id)])


func _process(_delta: float) -> bool:
	if _shot < 0:
		_next_shot()
		return false
	if _shot >= _plan.shots.size():
		return false
	var s: Dictionary = _plan.shots[_shot]
	_frame += 1
	match _phase:
		"warm":
			if _frame >= int(_plan.warmup):
				_phase = "measure"
				_frame = 0
		"measure":
			_gpu.append(RenderingServer.viewport_get_measured_render_time_gpu(_rid))
			_cpu.append(RenderingServer.viewport_get_measured_render_time_cpu(_rid))
			if _frame >= int(_plan.frames):
				var capture := "%d-%s.jpg" % [int(s.index), String(s.id)]
				var shot_img := get_root().get_texture().get_image()
				_results.viewport = [shot_img.get_width(), shot_img.get_height()]
				shot_img.save_jpg(_out.path_join(capture), 0.95)
				_results.shots.append({
					"index": int(s.index),
					"id": String(s.id),
					"gpuMs": _gpu,
					"cpuMs": _cpu,
					"drawCalls": RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_DRAW_CALLS_IN_FRAME),
					"primitives": RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_PRIMITIVES_IN_FRAME),
					"capture": capture,
					"repetition": null,
				})
				if float(s.patchM) > 0.0:
					_begin_repetition(s)
				else:
					_next_shot()
		"repetition":
			if _frame >= 8:
				_end_repetition(s)
				_next_shot()
	return false


## Vue orthographique de l'albédo du terrain, nord en haut, centrée sur la cible de la prise de vue.
func _begin_repetition(s: Dictionary) -> void:
	_set_visible(["Instances", "GroundCover", "Water", "Roads"], false)
	var env_node := _world.get_node("Lighting/Environment") as WorldEnvironment
	_env_saved = env_node.environment
	var flat := Environment.new()
	flat.background_mode = Environment.BG_COLOR
	flat.background_color = Color.BLACK
	flat.tonemap_mode = Environment.TONE_MAPPER_LINEAR
	env_node.environment = flat
	get_root().debug_draw = Viewport.DEBUG_DRAW_UNSHADED
	var h := int(_results.viewport[1])
	var n := 1024 if h >= 1024 else 512
	var patch := float(s.patchM)
	_cam.projection = Camera3D.PROJECTION_ORTHOGONAL
	_cam.size = patch * float(h) / float(n)
	var target := _v3(s.target)
	var top := float(_world.get_meta("terraloom").terrain.maxHeightM) + 200.0
	_cam.look_at_from_position(Vector3(target.x, top, target.z), Vector3(target.x, target.y, target.z), Vector3(0, 0, -1))
	_rep = {"n": n, "patch": patch}
	_phase = "repetition"
	_frame = 0


func _end_repetition(s: Dictionary) -> void:
	var img := get_root().get_texture().get_image()
	var n := int(_rep.n)
	var x0 := (img.get_width() - n) / 2
	var y0 := (img.get_height() - n) / 2
	var crop := img.get_region(Rect2i(x0, y0, n, n))
	var name := "%d-%s.albedo" % [int(s.index), String(s.id)]
	crop.save_png(_out.path_join(name + ".png"))
	crop.convert(Image.FORMAT_L8)
	var f := FileAccess.open(_out.path_join(name + ".bin"), FileAccess.WRITE)
	f.store_buffer(crop.get_data())
	f.close()
	_results.shots[-1].repetition = {"file": name + ".bin", "sizePx": n, "metersPerPx": float(_rep.patch) / float(n), "png": name + ".png"}
	(_world.get_node("Lighting/Environment") as WorldEnvironment).environment = _env_saved
	get_root().debug_draw = Viewport.DEBUG_DRAW_DISABLED
