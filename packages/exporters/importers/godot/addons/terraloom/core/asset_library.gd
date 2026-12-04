@tool
extends RefCounted
## Assets du paquet : maillages par LOD (GLB 2.0 du blender-sdk), imposteur, liaisons de
## matériaux, formes de repli, formes de collision.
##
## Les GLB sont en Y-up, mètres, pivot à la base, façade vers −Z (C8–C9) : c'est l'espace de
## Godot, l'importeur glTF intégré ne convertit rien. Chaque primitive porte le nom de son
## emplacement matériau (`materialBindings[].slot`) : il est remplacé par le matériau de la
## palette lié par le solveur, dans le mode UV de l'emplacement (`uvMode`). Les tangentes sont
## calculées (cartes normales). L'imposteur (`imposter`, quadrilatère tourné autour de +Y, voir
## shaders/imposter.gdshader) devient le dernier niveau, après le dernier LOD maillé.
## Un asset sans maillage lisible est rendu par ses formes `proxy` (couleurs linéaires du
## contrat), à défaut par sa boîte englobante avec la couleur de son premier matériau.

const C = preload("constants.gd")
const Materials = preload("materials.gd")
const Textures = preload("textures.gd")
const IMPOSTER_SHADER := preload("../shaders/imposter.gdshader")
## Seuil de découpe de l'atlas de l'imposteur (ASSET_STANDARD.alphaCutoffDefault).
const IMPOSTER_ALPHA_CUTOFF := 0.5

var ctx
var fetcher
var materials
## Par index d'asset : { id, lods: [{ level, mesh, min_screen_height, imposter }], proxy, size,
## bounds, collision }. Le dernier élément de `lods` peut être l'imposteur (`imposter` vrai).
var entries: Array[Dictionary] = []
var _shapes := {}
var _collision_meshes := {}
var _proxy_materials := {}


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
		bindings[String(b.slot)] = {"id": String(b.materialId), "uv": String(b.get("uvMode", "metric"))}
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
		entry.lods.append({"level": int(lod.level), "mesh": mesh, "min_screen_height": float(lod.minScreenHeight), "imposter": false})
	if entry.lods.is_empty():
		if not a.lods.is_empty():
			ctx.warn("asset.proxy", "« %s » : aucun LOD utilisable, formes de repli affichées" % a.id, "assets[%d]" % index)
		entry.proxy = true
		var shapes: Array = a.get("proxy", [])
		var mesh := _proxy_shapes_mesh(shapes, String(a.id)) if not shapes.is_empty() else _proxy_mesh(bounds, bindings, String(a.id))
		entry.lods.append({"level": 0, "mesh": mesh, "min_screen_height": 0.0, "imposter": false})
	elif a.get("imposter") != null:
		var imp := _imposter(a.imposter, String(a.id), int(entry.lods[entry.lods.size() - 1].level) + 1)
		if not imp.is_empty():
			entry.lods.append(imp)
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
	var uv_normals := {}
	for pair in instances:
		var mesh: Mesh = pair[1]
		var xform := _relative_transform(pair[0], scene)
		for s in mesh.get_surface_count():
			if mesh.surface_get_primitive_type(s) != Mesh.PRIMITIVE_TRIANGLES:
				continue
			var slot := _surface_slot(mesh, s)
			var fmt := 0
			if mesh is ArrayMesh:
				fmt = (mesh as ArrayMesh).surface_get_format(s)
			var complete: bool = (fmt & Mesh.ARRAY_FORMAT_TEX_UV) != 0 and (fmt & Mesh.ARRAY_FORMAT_NORMAL) != 0
			uv_normals[slot] = complete if not uv_normals.has(slot) else (bool(uv_normals[slot]) and complete)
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
		# Tangentes pour les cartes normales (le GLB du blender-sdk n'en porte pas) : seulement
		# avec des UV et des normales, sinon SurfaceTool refuse.
		if bind_materials and bool(uv_normals[slot]):
			st.generate_tangents()
		st.commit(out)
		var surface := out.get_surface_count() - 1
		out.surface_set_name(surface, slot)
		if bind_materials:
			out.surface_set_material(surface, _material_for_slot(slot, bindings, source_materials[slot], asset_id))
	return out


func _material_for_slot(slot: String, bindings: Dictionary, source: Material, asset_id: String) -> Material:
	if bindings.has(slot):
		var m: Material = materials.material(bindings[slot].id, bindings[slot].uv)
		if m != null:
			return m
		ctx.warn("asset.material_missing", "« %s » : matériau « %s » de l'emplacement « %s » absent de la palette" % [asset_id, bindings[slot].id, slot])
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
		mat = materials.material(bindings[slots[0]].id, bindings[slots[0]].uv)
	mesh.surface_set_name(0, "proxy")
	mesh.surface_set_material(0, mat if mat != null else materials.neutral())
	return mesh


## Formes de repli du contrat (`PackageAsset.proxy`) : une surface par forme, centrée sur
## `offset`, à la couleur LINÉAIRE de la forme (convertie en sRGB pour `albedo_color`).
func _proxy_shapes_mesh(shapes: Array, asset_id: String) -> ArrayMesh:
	var mesh := ArrayMesh.new()
	mesh.resource_name = asset_id + ".proxy"
	for i in shapes.size():
		var p: Dictionary = shapes[i]
		var size := Vector3(float(p.size[0]), float(p.size[1]), float(p.size[2])).max(Vector3(0.01, 0.01, 0.01))
		var offset := Vector3(float(p.offset[0]), float(p.offset[1]), float(p.offset[2]))
		var prim: PrimitiveMesh = null
		var basis := Basis.IDENTITY
		match String(p.primitive):
			"box":
				var box := BoxMesh.new()
				box.size = size
				prim = box
			"cylinder", "cone":
				var cyl := CylinderMesh.new()
				cyl.bottom_radius = 0.5
				cyl.top_radius = 0.0 if String(p.primitive) == "cone" else 0.5
				cyl.height = 1.0
				cyl.radial_segments = 24
				prim = cyl
				basis = Basis.from_scale(size)
			"sphere":
				var sphere := SphereMesh.new()
				sphere.radius = 0.5
				sphere.height = 1.0
				sphere.radial_segments = 24
				sphere.rings = 12
				prim = sphere
				basis = Basis.from_scale(size)
			"prism":
				# Prisme de Godot : triangle dans le plan XY, profondeur selon Z (faîtage parallèle à Z).
				var prism := PrismMesh.new()
				prism.size = size
				prim = prism
		if prim == null:
			continue
		var st := SurfaceTool.new()
		st.append_from(prim, 0, Transform3D(basis, offset))
		st.commit(mesh)
		var surface := mesh.get_surface_count() - 1
		mesh.surface_set_name(surface, "proxy_%d" % i)
		mesh.surface_set_material(surface, _proxy_material(p.color))
	return mesh


func _proxy_material(color: Array) -> Material:
	var key := "%.4f|%.4f|%.4f" % [float(color[0]), float(color[1]), float(color[2])]
	if _proxy_materials.has(key):
		return _proxy_materials[key]
	var m := StandardMaterial3D.new()
	m.resource_name = "terraloom.proxy"
	m.albedo_color = Materials.srgb_color(color)
	m.roughness = 0.9
	m.vertex_color_use_as_albedo = true
	_proxy_materials[key] = m
	return m


## Imposteur : atlas baseColor (et normales de vue, facultatives) sur un quadrilatère que le
## shader tourne vers la caméra autour de +Y. {} si l'atlas est illisible (avertissement) : la
## chaîne s'arrête alors au dernier LOD maillé.
func _imposter(imp: Dictionary, asset_id: String, level: int) -> Dictionary:
	var what := "imposteur de « %s »" % asset_id
	var albedo := _imposter_texture(imp.baseColor, what + " (baseColor)", Textures.Kind.COLOR)
	if albedo == null:
		return {}
	var normal: Texture2D = null
	if imp.get("normal") != null:
		normal = _imposter_texture(imp.normal, what + " (normales)", Textures.Kind.NORMAL)
	var views := int(imp.views)
	var columns := int(imp.columns)
	var rows := int(ceil(float(views) / float(columns)))
	var w := float(imp.sizeM[0])
	var h := float(imp.sizeM[1])
	var mat := ShaderMaterial.new()
	mat.resource_name = asset_id + ".imposter"
	mat.shader = IMPOSTER_SHADER
	mat.set_shader_parameter("atlas_albedo", albedo)
	mat.set_shader_parameter("has_normal", normal != null)
	if normal != null:
		mat.set_shader_parameter("atlas_normal", normal)
	mat.set_shader_parameter("views", views)
	mat.set_shader_parameter("columns", columns)
	mat.set_shader_parameter("rows", rows)
	mat.set_shader_parameter("alpha_cutoff", IMPOSTER_ALPHA_CUTOFF)
	# Quadrilatère dans le plan XY : largeur w centrée sur le pivot, de Y = 0 à Y = h ; UV (0, 0) en
	# haut à gauche de la vue. Le shader remplace X par l'axe « droite » de la vue courante.
	var verts := PackedVector3Array([Vector3(-w * 0.5, h, 0.0), Vector3(w * 0.5, h, 0.0), Vector3(w * 0.5, 0.0, 0.0), Vector3(-w * 0.5, 0.0, 0.0)])
	var uvs := PackedVector2Array([Vector2(0.0, 0.0), Vector2(1.0, 0.0), Vector2(1.0, 1.0), Vector2(0.0, 1.0)])
	var normals := PackedVector3Array([Vector3.BACK, Vector3.BACK, Vector3.BACK, Vector3.BACK])
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = verts
	arrays[Mesh.ARRAY_NORMAL] = normals
	arrays[Mesh.ARRAY_TEX_UV] = uvs
	arrays[Mesh.ARRAY_INDEX] = PackedInt32Array([0, 1, 2, 0, 2, 3])
	var mesh := ArrayMesh.new()
	mesh.resource_name = asset_id + ".imposter"
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	mesh.surface_set_name(0, "imposter")
	mesh.surface_set_material(0, mat)
	# Boîte qui couvre toutes les orientations du quadrilatère.
	mesh.custom_aabb = AABB(Vector3(-w * 0.5, 0.0, -w * 0.5), Vector3(w, h, w))
	return {"level": level, "mesh": mesh, "min_screen_height": float(imp.minScreenHeight), "imposter": true}


func _imposter_texture(map: Dictionary, what: String, kind: int) -> Texture2D:
	var bytes: PackedByteArray = fetcher.fetch(String(map.uri), map.get("sha256"), what)
	if bytes.is_empty():
		ctx.warn("asset.imposter_missing", "%s : %s" % [what, fetcher.last_error], String(map.uri))
		return null
	var img: Image = materials.textures.decode(bytes, what)
	if img == null:
		ctx.warn("asset.imposter_missing", materials.textures.last_error, String(map.uri))
		return null
	return materials.textures.make_texture(img, kind)


## Matériau de débris (lot S1) d'un asset à un seul emplacement lié, ou null : il lit l'état de surface par
## instance (mousse, altération, humidité) ; les assets à plusieurs emplacements gardent leurs matériaux.
func debris_material(entry: Dictionary) -> Material:
	var bindings: Dictionary = entry.bindings
	if bindings.size() != 1:
		return null
	var b: Dictionary = bindings.values()[0]
	return materials.debris_material(String(b.id), String(b.uv))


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
		for lod in entry.lods:
			if not bool(lod.get("imposter", false)):
				mesh = lod.mesh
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
