@tool
extends RefCounted
## Eau (mer, lacs, rivières) et réseau routier.
##
## Les chaussées sont déjà PEINTES dans les cartes de mélange du terrain (C4–C5) : par défaut,
## seuls les PONTS (`isBridge`) reçoivent un tablier maillé, faute de quoi ils seraient invisibles
## au-dessus de l'eau. Option routes/maillages : « ponts » (défaut), « toutes », « aucune ».
## Chaque tronçon devient aussi un `Path3D` (navigation, PNJ, caméras), option routes/chemins_path3d.

const Materials = preload("materials.gd")
const WATER_SHADER := preload("../shaders/water.gdshader")

const DECK_THICKNESS_M := 0.4
const ROAD_LIFT_M := 0.03
## Rivière légèrement au-dessus de sa cote : pas de scintillement contre les berges du lit.
const RIVER_LIFT_M := 0.08

var ctx
var materials
var _water_material: ShaderMaterial
var _river_materials := {}


func _init(p_ctx, p_materials) -> void:
	ctx = p_ctx
	materials = p_materials


static func v3(a: Array) -> Vector3:
	return Vector3(float(a[0]), float(a[1]), float(a[2]))


## Eau (shaders/water.gdshader) : vert-brun foncé, plus opaque vers l'horizon, reflets bornés.
func water_material() -> ShaderMaterial:
	if _water_material == null:
		var m := ShaderMaterial.new()
		m.resource_name = "terraloom.water"
		m.shader = WATER_SHADER
		_water_material = m
	return _water_material


## Matériau d'une rivière de largeur `width` : berges peu profondes sur les bords du ruban.
func river_material(width: float) -> ShaderMaterial:
	var key := "%.3f" % width
	if not _river_materials.has(key):
		var m := ShaderMaterial.new()
		m.resource_name = "terraloom.river"
		m.shader = WATER_SHADER
		m.set_shader_parameter("ribbon_width_m", width)
		m.set_shader_parameter("bank_m", clampf(width * 0.12, 0.3, 1.5))
		_river_materials[key] = m
	return _river_materials[key]


## Ajoute le triangle (a, b, c) orienté vers le haut (sens horaire vu du dessus, convention Godot).
static func _tri_up(st: SurfaceTool, a: Vector3, b: Vector3, c: Vector3) -> void:
	var up := (b - a).cross(c - a).y < 0.0
	st.add_vertex(a)
	if up:
		st.add_vertex(b)
		st.add_vertex(c)
	else:
		st.add_vertex(c)
		st.add_vertex(b)


func build_water(manifest: Dictionary) -> Node3D:
	var root := Node3D.new()
	root.name = "Water"
	var w: Dictionary = manifest.water
	var sea: Variant = w.seaLevelM
	if sea == null:
		sea = manifest.terrain.seaLevelM
	if sea != null:
		var plane := PlaneMesh.new()
		# Mer prolongée au-delà de la carte (horizon) : trois fois sa taille.
		var size := float(manifest.world.sizeM) * 3.0
		plane.size = Vector2(size, size)
		plane.material = water_material()
		var sea_node := MeshInstance3D.new()
		sea_node.name = "Sea"
		sea_node.mesh = plane
		sea_node.position = Vector3(0.0, float(sea), 0.0)
		sea_node.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		root.add_child(sea_node)
	for lake in w.lakes:
		var node := _lake(lake)
		if node != null:
			root.add_child(node)
	for river in w.rivers:
		var node := _ribbon(river.points, float(river.widthM), RIVER_LIFT_M, 0.0, river_material(float(river.widthM)))
		node.name = String(river.id)
		node.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		node.set_meta("terraloom_river", {"widthM": river.widthM})
		root.add_child(node)
	return root


func _lake(lake: Dictionary) -> MeshInstance3D:
	var poly := PackedVector2Array()
	for p in lake.polygon:
		poly.append(Vector2(float(p[0]), float(p[1])))
	var idx := Geometry2D.triangulate_polygon(poly)
	if idx.is_empty():
		ctx.warn("water.lake_invalid", "lac « %s » : contour non triangulable (auto-intersection ?)" % lake.id)
		return null
	var y := float(lake.surfaceLevelM)
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	st.set_normal(Vector3.UP)
	for t in range(0, idx.size(), 3):
		var a := Vector3(poly[idx[t]].x, y, poly[idx[t]].y)
		var b := Vector3(poly[idx[t + 1]].x, y, poly[idx[t + 1]].y)
		var c := Vector3(poly[idx[t + 2]].x, y, poly[idx[t + 2]].y)
		_tri_up(st, a, b, c)
	st.set_material(water_material())
	var node := MeshInstance3D.new()
	node.name = String(lake.id)
	node.mesh = st.commit()
	node.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	node.set_meta("terraloom_lake", {"surfaceLevelM": y})
	return node


## Ruban de largeur `width` le long de la ligne centrale `points` (repère de Frenet horizontal) ;
## `thickness` > 0 ferme un volume (tablier de pont). UV : u en travers, v en mètres le long.
func _ribbon(points: Array, width: float, lift: float, thickness: float, material: Material) -> MeshInstance3D:
	var centers := PackedVector3Array()
	for p in points:
		var c := v3(p) + Vector3(0.0, lift, 0.0)
		if centers.is_empty() or centers[centers.size() - 1].distance_to(c) > 1e-4:
			centers.append(c)
	var node := MeshInstance3D.new()
	if centers.size() < 2:
		return node
	var lefts := PackedVector3Array()
	var rights := PackedVector3Array()
	var vs := PackedFloat32Array()
	var along := 0.0
	for i in centers.size():
		var prev := centers[maxi(i - 1, 0)]
		var next := centers[mini(i + 1, centers.size() - 1)]
		var dir := Vector3(next.x - prev.x, 0.0, next.z - prev.z)
		if dir.length() < 1e-6:
			dir = Vector3.FORWARD
		dir = dir.normalized()
		var side := Vector3(-dir.z, 0.0, dir.x) * (width * 0.5)
		lefts.append(centers[i] - side)
		rights.append(centers[i] + side)
		if i > 0:
			along += centers[i].distance_to(centers[i - 1])
		vs.append(along)
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	var down := Vector3(0.0, -thickness, 0.0)
	for i in centers.size() - 1:
		var l0 := lefts[i]
		var r0 := rights[i]
		var l1 := lefts[i + 1]
		var r1 := rights[i + 1]
		_quad(st, l0, r0, l1, r1, vs[i], vs[i + 1], width, true)
		if thickness > 0.0:
			_quad(st, l0 + down, r0 + down, l1 + down, r1 + down, vs[i], vs[i + 1], width, false)
			_side(st, l1, l0, l1 + down, l0 + down)
			_side(st, r0, r1, r0 + down, r1 + down)
	if thickness > 0.0:
		var e := centers.size() - 1
		_side(st, lefts[0], rights[0], lefts[0] + down, rights[0] + down)
		_side(st, rights[e], lefts[e], rights[e] + down, lefts[e] + down)
	st.generate_normals()
	st.generate_tangents()
	st.set_material(material)
	node.mesh = st.commit()
	return node


## Quadrilatère du ruban, face vers le haut (`up`) ou vers le bas.
static func _quad(st: SurfaceTool, l0: Vector3, r0: Vector3, l1: Vector3, r1: Vector3, v0: float, v1: float, width: float, up: bool) -> void:
	var tris := [[l0, r0, r1, Vector2(0, v0), Vector2(width, v0), Vector2(width, v1)], [l0, r1, l1, Vector2(0, v0), Vector2(width, v1), Vector2(0, v1)]]
	for t in tris:
		var a: Vector3 = t[0]
		var b: Vector3 = t[1]
		var c: Vector3 = t[2]
		var face_up := (b - a).cross(c - a).y < 0.0
		var order := [0, 1, 2] if face_up == up else [0, 2, 1]
		for k in order:
			st.set_uv(t[3 + k])
			st.add_vertex(t[k])


## Flanc vertical (a, b en haut ; c, d en bas) : face avant vue de l'extérieur quand a est à
## gauche de b pour cet observateur (sens horaire a, b, d puis a, d, c).
static func _side(st: SurfaceTool, a: Vector3, b: Vector3, c: Vector3, d: Vector3) -> void:
	for v in [a, b, d, a, d, c]:
		st.set_uv(Vector2(v.x + v.z, v.y))
		st.add_vertex(v)


func build_roads(manifest: Dictionary) -> Node3D:
	var root := Node3D.new()
	root.name = "Roads"
	var mode := String(ctx.opt("routes/maillages"))
	var paths := bool(ctx.opt("routes/chemins_path3d"))
	for s in manifest.roads.segments:
		var bridge := bool(s.isBridge)
		var seg_root := Node3D.new()
		seg_root.name = String(s.id)
		seg_root.set_meta("terraloom_road", {"from": s.from, "to": s.to, "roadClass": s.roadClass, "widthM": s.widthM, "materialId": s.materialId, "isBridge": bridge})
		if mode == "toutes" or (mode == "ponts" and bridge):
			var mat: Material = materials.material(String(s.materialId))
			if mat == null:
				mat = materials.neutral()
			var mesh := _ribbon(s.points, float(s.widthM), 0.0 if bridge else ROAD_LIFT_M, DECK_THICKNESS_M if bridge else 0.0, mat)
			mesh.name = "Deck" if bridge else "Surface"
			seg_root.add_child(mesh)
			if bridge:
				var body := StaticBody3D.new()
				body.name = "Collision"
				var shape := CollisionShape3D.new()
				shape.name = "Deck"
				if mesh.mesh != null:
					shape.shape = mesh.mesh.create_trimesh_shape()
				body.add_child(shape)
				seg_root.add_child(body)
		if paths:
			var path := Path3D.new()
			path.name = "Path"
			var curve := Curve3D.new()
			for p in s.points:
				curve.add_point(v3(p))
			path.curve = curve
			seg_root.add_child(path)
		root.add_child(seg_root)
	var nodes := Node3D.new()
	nodes.name = "Nodes"
	for n in manifest.roads.nodes:
		var marker := Marker3D.new()
		marker.name = String(n.id)
		marker.position = v3(n.position)
		marker.set_meta("terraloom_road_node", {"kind": n.kind})
		nodes.add_child(marker)
	root.add_child(nodes)
	return root
