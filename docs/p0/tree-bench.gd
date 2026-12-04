extends SceneTree
## Essai P0 « plafond des arbres » : coût GPU d'une forêt de chênes (LOD0 réel du catalogue) quand on
## multiplie le budget de triangles par k (k copies tournées superposées = proxy de triangles ET de
## surdessin du feuillage). Fenêtre réelle, vsync coupée, temps GPU mesuré par le RenderingServer.
##   godot --path <projet> --resolution 1920x1080 -s res://tree-bench.gd -- --out <dossier>

var _out := ""
var _env_nodes: Array[Node] = []
var _lod: Array[Mesh] = []  # [LOD0, LOD1]
var _configs: Array = []
var _ci := -1
var _frame := 0
var _gpu_sum := 0.0
var _cpu_sum := 0.0
var _last := 0
var _wall_sum := 0.0
var _holder: Node3D
var _cam: Camera3D
const WARM := 90
const MEASURE := 240


static func tris(m: Mesh) -> int:
	var t := 0
	for s in m.get_surface_count():
		var a := m.surface_get_arrays(s)
		var idx: Variant = a[Mesh.ARRAY_INDEX]
		t += (idx.size() if idx != null else (a[Mesh.ARRAY_VERTEX] as PackedVector3Array).size()) / 3
	return t


func _init() -> void:
	var argv := OS.get_cmdline_user_args()
	_out = argv[argv.find("--out") + 1] if argv.has("--out") else "user://"
	DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_DISABLED)
	Engine.max_fps = 0
	var s: Node = (load("res://terraloom/petit-val.tscn") as PackedScene).instantiate()
	var best := {}
	for n in s.find_children("*", "MultiMeshInstance3D", true, false):
		var key := str(n.get_meta("terraloom_asset", n.name))
		if key.find("oak") < 0:
			continue
		var m: Mesh = (n as MultiMeshInstance3D).multimesh.mesh
		best[tris(m)] = m
	var counts := best.keys()
	counts.sort()
	counts.reverse()
	print("LOD du chêne trouvés (triangles) : ", counts)
	_lod = [best[counts[0]], best[counts[1]] if counts.size() > 1 else best[counts[0]]]
	for n in s.find_children("*", "WorldEnvironment", true, false) + s.find_children("*", "DirectionalLight3D", true, false):
		_env_nodes.append(n.duplicate())
	s.free()
	var root3d := Node3D.new()
	get_root().add_child(root3d)
	for n in _env_nodes:
		root3d.add_child(n)
	var ground := MeshInstance3D.new()
	var pm := PlaneMesh.new()
	pm.size = Vector2(600, 600)
	ground.mesh = pm
	var gm := StandardMaterial3D.new()
	gm.albedo_color = Color(0.22, 0.2, 0.14)
	ground.material_override = gm
	root3d.add_child(ground)
	_cam = Camera3D.new()
	_cam.fov = 70
	_cam.far = 2000
	root3d.add_child(_cam)
	_cam.look_at_from_position(Vector3(0, 1.7, 0), Vector3(0, 6, -40), Vector3.UP)
	_cam.make_current()
	_holder = Node3D.new()
	root3d.add_child(_holder)
	RenderingServer.viewport_set_measure_render_time(get_root().get_viewport_rid(), true)
	print("GPU : ", RenderingServer.get_video_adapter_name(), " | ", RenderingServer.get_video_adapter_api_version())
	# name, rayon LOD0 (m), k (multiplicateur de budget LOD0), rayon total (m), espacement (m)
	_configs = [
		["A_tout_LOD0_k1", 120.0, 1, 120.0, 8.0],
		["A_tout_LOD0_k3", 120.0, 3, 120.0, 8.0],
		["A_tout_LOD0_k6", 120.0, 6, 120.0, 8.0],
		["B_LOD0_40m_k1_puis_LOD1", 40.0, 1, 120.0, 8.0],
		["B_LOD0_40m_k3_puis_LOD1", 40.0, 3, 120.0, 8.0],
		["B_LOD0_40m_k6_puis_LOD1", 40.0, 6, 120.0, 8.0],
		["C_vide", 0.0, 0, 0.0, 8.0],
	]
	_next()


func _mmi(mesh: Mesh, xs: Array[Transform3D]) -> void:
	if xs.is_empty():
		return
	var mm := MultiMesh.new()
	mm.transform_format = MultiMesh.TRANSFORM_3D
	mm.mesh = mesh
	mm.instance_count = xs.size()
	for i in xs.size():
		mm.set_instance_transform(i, xs[i])
	var node := MultiMeshInstance3D.new()
	node.multimesh = mm
	_holder.add_child(node)


func _next() -> void:
	for c in _holder.get_children():
		c.free()
	_ci += 1
	if _ci >= _configs.size():
		quit(0)
		return
	var cfg: Array = _configs[_ci]
	var r0: float = cfg[1]
	var k: int = cfg[2]
	var rt: float = cfg[3]
	var sp: float = cfg[4]
	var near: Array[Array] = []
	for j in max(k, 1):
		near.append([])
	var far: Array[Transform3D] = []
	var n := int(rt / sp)
	var h := 0
	var tri_total := 0
	for gx in range(-n, n + 1):
		for gz in range(-n, n + 1):
			h = (gx * 73856093) ^ (gz * 19349663)
			var p := Vector3(gx * sp + float(h % 97) / 97.0 * 3.0, 0, gz * sp + float((h >> 8) % 89) / 89.0 * 3.0)
			var d := Vector2(p.x, p.z).length()
			if d > rt or d < 3.0:
				continue
			var yaw := float(h % 360) * PI / 180.0
			if d <= r0:
				for j in k:
					var b := Basis(Vector3.UP, yaw + TAU * j / k).scaled(Vector3.ONE * (0.97 + 0.03 * j))
					(near[j] as Array).append(Transform3D(b, p))
					tri_total += tris(_lod[0]) if j == 0 else 0
				tri_total += tris(_lod[0]) * (k - 1)
			else:
				far.append(Transform3D(Basis(Vector3.UP, yaw), p))
	tri_total += far.size() * tris(_lod[1])
	var n_near := 0
	for j in k:
		var xs: Array[Transform3D] = []
		xs.assign(near[j])
		n_near = xs.size()
		_mmi(_lod[0], xs)
	_mmi(_lod[1], far)
	print("%s : %d arbres en LOD0 (x%d), %d en LOD1, ~%.1f M triangles soumis" % [cfg[0], n_near, k, far.size(), tri_total / 1e6])
	_frame = 0
	_gpu_sum = 0.0
	_cpu_sum = 0.0
	_wall_sum = 0.0


func _process(_d: float) -> bool:
	_frame += 1
	var now := Time.get_ticks_usec()
	if _frame > WARM:
		var vp := get_root().get_viewport_rid()
		_gpu_sum += RenderingServer.viewport_get_measured_render_time_gpu(vp)
		_cpu_sum += RenderingServer.viewport_get_measured_render_time_cpu(vp)
		_wall_sum += (now - _last) / 1000.0
	_last = now
	if _frame == WARM + MEASURE:
		var cfg: Array = _configs[_ci]
		print("RÉSULTAT %s : GPU %.2f ms | CPU rendu %.2f ms | image %.2f ms (%.0f i/s)" % [cfg[0], _gpu_sum / MEASURE, _cpu_sum / MEASURE, _wall_sum / MEASURE, 1000.0 / (_wall_sum / MEASURE)])
		get_root().get_texture().get_image().save_png("%s/%s.png" % [_out, cfg[0]])
		_next()
	return false
