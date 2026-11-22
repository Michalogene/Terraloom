@tool
extends RefCounted
## Assets du paquet : maillages par LOD (GLB 2.0 du blender-sdk), liaisons de matériaux,
## boîte englobante de repli, formes de collision.
##
## Les GLB sont en Y-up, mètres, pivot à la base, façade vers −Z (C8–C9) : c'est l'espace de
## Godot, l'importeur glTF intégré ne convertit rien. Chaque primitive porte le nom de son
## emplacement matériau (`materialBindings[].slot`) : il est remplacé par le matériau de la
## palette lié par le solveur. Un asset sans maillage lisible est rendu par sa boîte englobante
## (`bounds`), avec la couleur de son premier matériau : `PackageAsset` n'a pas de `proxy`.

const C = preload("constants.gd")

var ctx
var fetcher
var materials
## Par index d'asset : { id, lods: [{ level, mesh, min_screen_height }], proxy, size, bounds, collision }.
var entries: Array[Dictionary] = []
var _shapes := {}
var _collision_meshes := {}


func _init(p_ctx, p_fetcher, p_materials) -> void:
	ctx = p_ctx
	fetcher = p_fetcher
	materials = p_materials


static func aabb_of(bounds: Dictionary) -> AABB:
	var lo := Vector3(bounds.min[0], bounds.min[1], bounds.min[2])
	var hi := Vector3(bounds.max[0], bounds.max[1], bounds.max[2])
	return AABB(lo, hi - lo)


func build_all(manifest: Dictionary) -> void:
	for i in manifest.assets.size():
		entries.append(_build(manifest.assets[i], i))


func _build(a: Dictionary, index: int) -> Dictionary:
	var bounds := aabb_of(a.bounds)
	var bindings := {}
	for b in a.materialBindings:
		bindings[String(b.slot)] = String(b.materialId)
	var entry := {
		"id": String(a.id),
		"index": index,
		"lods": [],
		"proxy": false,
		"bounds": bounds,
		"size": maxf(bounds.size.x, maxf(bounds.size.y, bounds.size.z)),
		"cast_shadows": bool(a.castShadows),
		"collision": a.collision,
		"bindings": bindings,
	}
	var lods: Array = a.lods.duplicate()
	lods.sort_custom(func(x, y): return int(x.level) < int(y.level))
	for lod in lods:
		var what := "LOD %d de « %s »" % [int(lod.level), a.id]
		var bytes: PackedByteArray = fetcher.fetch(String(lod.uri), lod.sha256, what)
		if bytes.is_empty():
			ctx.warn("asset.lod_missing", "%s : %s" % [what, fetcher.last_error], String(lod.uri))
			continue
		var mesh := _load_glb(bytes, what, bindings, String(a.id), true)
		if mesh == null:
			continue
		entry.lods.append({"level": int(lod.level), "mesh": mesh, "min_screen_height": float(lod.minScreenHeight)})
	if entry.lods.is_empty():
		if not a.lods.is_empty():
			ctx.warn("asset.proxy", "« %s » : aucun LOD utilisable, boîte englobante affichée" % a.id, "assets[%d]" % index)
		entry.proxy = true
		entry.lods.append({"level": 0, "mesh": _proxy_mesh(bounds, bindings, String(a.id)), "min_screen_height": 0.0})
	return entry


## Transformation d'un nœud relativement à `root` (la scène générée n'est pas dans l'arbre).
static func _relative_transform(node: Node, root: Node) -> Transform3D:
	var t := Transform3D.IDENTITY
	var n := node
	while n != null and n != root:
		if n is Node3D:
			t = (n as Node3D).transform * t
		n = n.get_parent()
	return t


## Nœuds porteurs de maillage et leur maillage. Dans l'éditeur, GLTFDocument produit des
## ImporterMeshInstance3D (maillages d'import) ; à l'exécution, des MeshInstance3D.
static func _collect_meshes(node: Node, out: Array) -> void:
	if node is MeshInstance3D and (node as MeshInstance3D).mesh != null:
		out.append([node, (node as MeshInstance3D).mesh])
	elif node is ImporterMeshInstance3D and (node as ImporterMeshInstance3D).mesh != null:
		out.append([node, (node as ImporterMeshInstance3D).mesh.get_mesh()])
	for child in node.get_children():
		_collect_meshes(child, out)


static func _surface_slot(mesh: Mesh, surface: int) -> String:
	var mat := mesh.surface_get_material(surface)
	if mat != null and mat.resource_name != "":
		return mat.resource_name
	if mesh is ArrayMesh:
		return (mesh as ArrayMesh).surface_get_name(surface)
	return ""


## GLB -> un seul ArrayMesh (toutes les primitives, transformations des nœuds appliquées),
## une surface par emplacement, matériaux remplacés selon les liaisons (`bind_materials`, faux
## pour un maillage de collision). null si illisible.
func _load_glb(bytes: PackedByteArray, what: String, bindings: Dictionary, asset_id: String, bind_materials: bool) -> ArrayMesh:
	var doc := GLTFDocument.new()
	var state := GLTFState.new()
	var err := doc.append_from_buffer(bytes, "", state)
	if err != OK:
		ctx.warn("asset.glb_invalid", "%s : GLB illisible (%s)" % [what, error_string(err)])
		return null
	var scene := doc.generate_scene(state)
	if scene == null:
		ctx.warn("asset.glb_invalid", "%s : scène glTF vide" % what)
		return null
	var instances: Array = []
	_collect_meshes(scene, instances)
	if instances.is_empty():
		scene.free()
		ctx.warn("asset.glb_invalid", "%s : aucun maillage dans le GLB" % what)
		return null
	# Regroupement par emplacement, dans l'ordre de première apparition (déterministe).
	var order: Array[String] = []
	var tools := {}
	var source_materials := {}
	for pair in instances:
		var mesh: Mesh = pair[1]
		var xform := _relative_transform(pair[0], scene)
		for s in mesh.get_surface_count():
			if mesh.surface_get_primitive_type(s) != Mesh.PRIMITIVE_TRIANGLES:
				continue
			var slot := _surface_slot(mesh, s)
			if not tools.has(slot):
				var st := SurfaceTool.new()
				tools[slot] = st
				order.append(slot)
				source_materials[slot] = mesh.surface_get_material(s)
			(tools[slot] as SurfaceTool).append_from(mesh, s, xform)
	scene.free()
	var out := ArrayMesh.new()
	out.resource_name = asset_id
	for slot in order:
		var st: SurfaceTool = tools[slot]
		st.commit(out)
		var surface := out.get_surface_count() - 1
		out.surface_set_name(surface, slot)
		if bind_materials:
			out.surface_set_material(surface, _material_for_slot(slot, bindings, source_materials[slot], asset_id))
	return out


func _material_for_slot(slot: String, bindings: Dictionary, source: Material, asset_id: String) -> Material:
	if bindings.has(slot):
		var m: Material = materials.material(bindings[slot])
		if m != null:
			return m
		ctx.warn("asset.material_missing", "« %s » : matériau « %s » de l'emplacement « %s » absent de la palette" % [asset_id, bindings[slot], slot])
	else:
		ctx.warn("asset.unbound_slot", "« %s » : emplacement « %s » sans liaison, matériau du GLB gardé" % [asset_id, slot])
	if source is BaseMaterial3D:
		var copy := (source as BaseMaterial3D).duplicate() as BaseMaterial3D
		copy.vertex_color_use_as_albedo = true
		return copy
	return source if source != null else materials.neutral()


func _proxy_mesh(bounds: AABB, bindings: Dictionary, asset_id: String) -> ArrayMesh:
	var box := BoxMesh.new()
	box.size = bounds.size.max(Vector3(0.01, 0.01, 0.01))
	var st := SurfaceTool.new()
	st.append_from(box, 0, Transform3D(Basis.IDENTITY, bounds.get_center()))
	var mesh := ArrayMesh.new()
	mesh.resource_name = asset_id + ".proxy"
	st.commit(mesh)
	var mat: Material = null
	var slots := bindings.keys()
	slots.sort()
	if not slots.is_empty():
		mat = materials.material(bindings[slots[0]])
	mesh.surface_set_name(0, "proxy")
	mesh.surface_set_material(0, mat if mat != null else materials.neutral())
	return mesh


## Maillage de collision d'un asset : GLB de collision, sinon dernier LOD.
func _collision_mesh(entry: Dictionary) -> Mesh:
	var index: int = entry.index
	if _collision_meshes.has(index):
		return _collision_meshes[index]
	var mesh: Mesh = null
	var uri: Variant = entry.collision.get("uri")
	if uri != null:
		var what := "collision de « %s »" % entry.id
		var bytes: PackedByteArray = fetcher.fetch(String(uri), null, what)
		if bytes.is_empty():
			ctx.warn("asset.collision_missing", "%s : %s ; dernier LOD utilisé" % [what, fetcher.last_error], String(uri))
		else:
			mesh = _load_glb(bytes, what, {}, String(entry.id) + ".collision", false)
	if mesh == null:
		mesh = entry.lods[entry.lods.size() - 1].mesh
	_collision_meshes[index] = mesh
	return mesh


## Forme de collision d'un asset à l'échelle `s` (cuite dans la forme : les moteurs physiques
## ne prennent pas d'échelle non uniforme), et son décalage local. {} si l'asset n'en a pas.
func shape_for(index: int, s: Vector3) -> Dictionary:
	var entry: Dictionary = entries[index]
	var type := String(entry.collision.type)
	if type == "none":
		return {}
	var a := s.abs()
	var key := "%d|%.4f|%.4f|%.4f" % [index, a.x, a.y, a.z]
	if _shapes.has(key):
		return _shapes[key]
	var bounds: AABB = entry.bounds
	var center := bounds.get_center() * s
	var result := {}
	match type:
		"box":
			var box := BoxShape3D.new()
			box.size = (bounds.size * a).max(Vector3(0.01, 0.01, 0.01))
			result = {"shape": box, "offset": Transform3D(Basis.IDENTITY, center)}
		"capsule":
			# Le contrat ne donne pas le rayon (C9) : 10 % de la plus petite largeur, entre 10 cm
			# et la demi-largeur ; hauteur de la boîte, axe vertical.
			var width := minf(bounds.size.x * a.x, bounds.size.z * a.z)
			var radius := minf(maxf(0.1 * width, 0.1), maxf(width * 0.5, 0.01))
			var cap := CapsuleShape3D.new()
			cap.radius = radius
			cap.height = maxf(bounds.size.y * a.y, 2.0 * radius)
			result = {"shape": cap, "offset": Transform3D(Basis.IDENTITY, center)}
		"convex":
			var hull := _collision_mesh(entry).create_convex_shape(true, false) as ConvexPolygonShape3D
			var points := PackedVector3Array()
			for p in hull.points:
				points.append(p * s)
			var convex := ConvexPolygonShape3D.new()
			convex.points = points
			result = {"shape": convex, "offset": Transform3D.IDENTITY}
		"trimesh":
			var faces := _collision_mesh(entry).get_faces()
			var scaled := PackedVector3Array()
			scaled.resize(faces.size())
			for i in faces.size():
				scaled[i] = faces[i] * s
			var tri := ConcavePolygonShape3D.new()
			tri.set_faces(scaled)
			result = {"shape": tri, "offset": Transform3D.IDENTITY}
	_shapes[key] = result
	return result
