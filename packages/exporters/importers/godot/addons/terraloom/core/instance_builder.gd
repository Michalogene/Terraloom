@tool
extends RefCounted
## Lots d'instances -> `MultiMeshInstance3D` (un par lot et par LOD) + collisions.
##
## Le tampon TRS_F32_10 (position, quaternion xyzw, échelle ; float32 little-endian) est converti
## en bloc vers le tampon natif de MultiMesh (12 flottants par instance : base 3 × 3 en LIGNES
## puis origine, suivie de la teinte RGBA en flottants), sans aucun appel par instance au serveur
## de rendu. Transformation = T · R · S, comme dans les contrats ; aucune conversion d'axes.
##
## LOD par plages de visibilité (ARCHITECTURE.md §5). Le LOD k cède la place au suivant quand la
## hauteur relative à l'écran passe sous `minScreenHeight_k` : à la distance
##   d_k = taille × échelle_max / (2 · minScreenHeight_k · tan(champ / 2)).
## Godot mesure la distance au CENTRE de la boîte du nœud (vérifié dans Godot 4.7) : pour qu'aucune
## instance ne soit jamais montrée plus grossière que demandé, chaque borne est repoussée du rayon
## horizontal R du lot : LOD k visible pour une distance au centre dans ]d_{k−1} + R, d_k + R].
## État de surface (format 2.3, lot S1) : 4 octets par instance (mousse, altération, humidité), passés en
## données personnalisées du MultiMesh (INSTANCE_CUSTOM) ; un asset à un seul emplacement reçoit alors le matériau
## de débris (shaders/debris.gdshader) en `material_override` de ses LOD maillés.
## Cellules (lot S1) : avec `lod/cellule_m` à 0 et `lod/cellule_auto`, un lot est découpé en cellules de
## 2 × d_1 (distance de bascule du LOD1 au LOD2, bornée à 16–128 m) : sans cela, un rocher de 1,5 m d'un lot de
## 256 m garderait son LOD0 jusqu'à ≈ 180 m (le rayon du lot repousse chaque borne).
## L'imposteur, s'il existe, est le dernier niveau (`minScreenHeight` 0 : jamais masqué) ; il ne
## projette pas d'ombre (orienté vers la caméra, il en donnerait une fausse, et il n'apparaît qu'au-delà
## de la distance d'ombre usuelle).

const C = preload("constants.gd")

var ctx
var library
var _fov_tan := 0.0


func _init(p_ctx, p_library) -> void:
	ctx = p_ctx
	library = p_library
	_fov_tan = tan(deg_to_rad(clampf(float(ctx.opt("lod/champ_vision_deg")), 1.0, 179.0)) * 0.5)


static func chunk_label(n: int) -> String:
	return ("m%d" % -n) if n < 0 else str(n)


## Transformations d'un lot (count × 10 flottants) relues dans son tampon.
static func read_transforms(buffer: PackedByteArray, byte_offset: int, count: int) -> PackedFloat32Array:
	return buffer.slice(byte_offset, byte_offset + count * C.INSTANCE_STRIDE * 4).to_float32_array()


## Rotation (quaternion normalisé) de l'instance `i` d'un tampon TRS.
static func trs_rotation(trs: PackedFloat32Array, i: int) -> Quaternion:
	var o := i * C.INSTANCE_STRIDE
	var q := Quaternion(trs[o + 3], trs[o + 4], trs[o + 5], trs[o + 6])
	var n := q.length()
	return q / n if n > 0.0 else Quaternion.IDENTITY


## Transform3D (T · R · S) de l'instance `i` d'un tampon TRS.
static func trs_transform(trs: PackedFloat32Array, i: int) -> Transform3D:
	var o := i * C.INSTANCE_STRIDE
	var basis := Basis(trs_rotation(trs, i)) * Basis.from_scale(Vector3(trs[o + 7], trs[o + 8], trs[o + 9]))
	return Transform3D(basis, Vector3(trs[o], trs[o + 1], trs[o + 2]))


## Tampon natif MultiMesh (TRANSFORM_3D) : 12 flottants par instance, +4 si teintes, +4 si état de surface.
static func multimesh_buffer(trs: PackedFloat32Array, count: int, tints: PackedByteArray, surface: PackedByteArray = PackedByteArray()) -> PackedFloat32Array:
	var colors := not tints.is_empty()
	var custom := not surface.is_empty()
	var stride := 12 + (4 if colors else 0) + (4 if custom else 0)
	var out := PackedFloat32Array()
	out.resize(count * stride)
	for i in count:
		var t := trs_transform(trs, i)
		var b := t.basis
		var o := i * stride
		out[o] = b.x.x; out[o + 1] = b.y.x; out[o + 2] = b.z.x; out[o + 3] = t.origin.x
		out[o + 4] = b.x.y; out[o + 5] = b.y.y; out[o + 6] = b.z.y; out[o + 7] = t.origin.y
		out[o + 8] = b.x.z; out[o + 9] = b.y.z; out[o + 10] = b.z.z; out[o + 11] = t.origin.z
		if colors:
			var c := i * 4
			out[o + 12] = tints[c] / 255.0
			out[o + 13] = tints[c + 1] / 255.0
			out[o + 14] = tints[c + 2] / 255.0
			out[o + 15] = tints[c + 3] / 255.0
		if custom:
			var k := i * 4
			var q := o + (16 if colors else 12)
			out[q] = surface[k] / 255.0
			out[q + 1] = surface[k + 1] / 255.0
			out[q + 2] = surface[k + 2] / 255.0
			out[q + 3] = surface[k + 3] / 255.0
	return out


## Distances de bascule d_k de chaque LOD (m), échelle maximale du groupe incluse.
func lod_distances(entry: Dictionary, max_scale: float) -> PackedFloat32Array:
	var out := PackedFloat32Array()
	for lod in entry.lods:
		var s := float(lod.min_screen_height)
		out.append(INF if s <= 0.0 else float(entry.size) * max_scale / (2.0 * s * _fov_tan))
	return out


## Construit les nœuds de tous les lots sous `root` (« Instances ») et `collisions_root`.
func build(manifest: Dictionary, buffers: Dictionary, root: Node3D, collisions_root: Node3D) -> void:
	var cell := maxf(float(ctx.opt("lod/cellule_m")), 0.0)
	var with_collisions := bool(ctx.opt("instances/collisions"))
	var layers := {}
	for i in manifest.instanceBatches.size():
		var b: Dictionary = manifest.instanceBatches[i]
		var entry: Dictionary = library.entries[int(b.assetIndex)]
		var buffer: PackedByteArray = buffers[String(b.buffer)]
		var count := int(b.count)
		var trs := read_transforms(buffer, int(b.byteOffset), count)
		var tints := PackedByteArray()
		if b.tintsByteOffset != null:
			tints = buffer.slice(int(b.tintsByteOffset), int(b.tintsByteOffset) + count * 4)
		var surface := PackedByteArray()
		if b.get("surfaceByteOffset") != null:
			surface = buffer.slice(int(b.surfaceByteOffset), int(b.surfaceByteOffset) + count * 4)
		var layer := String(b.layer)
		if not layers.has(layer):
			var ln := Node3D.new()
			ln.name = layer
			root.add_child(ln)
			layers[layer] = ln
		var base_name := "%s_%s_%s" % [entry.id, chunk_label(int(b.chunk[0])), chunk_label(int(b.chunk[1]))]
		var group_cell := cell
		if cell <= 0.0 and bool(ctx.opt("lod/cellule_auto")):
			group_cell = auto_cell(entry, trs, count)
		var groups := _partition(trs, count, group_cell, entry)
		for g in groups.size():
			var group: Dictionary = groups[g]
			var name := base_name if groups.size() == 1 else "%s_c%d" % [base_name, g]
			_add_group(layers[layer], name, entry, b, group, trs, tints, i, surface)
		if with_collisions and bool(b.collision):
			_add_collisions(collisions_root, base_name, entry, trs, count, layer)


## Côté (m) des cellules automatiques d'un lot : 2 × d_1 à l'échelle maximale du lot, de 16 à 128 m ; 0 (un seul
## groupe) pour une forme de repli ou une chaîne d'un seul niveau.
func auto_cell(entry: Dictionary, trs: PackedFloat32Array, count: int) -> float:
	if bool(entry.proxy) or entry.lods.size() < 2:
		return 0.0
	var max_scale := 0.0
	for i in count:
		var o := i * C.INSTANCE_STRIDE
		max_scale = maxf(max_scale, maxf(absf(trs[o + 7]), maxf(absf(trs[o + 8]), absf(trs[o + 9]))))
	var d := lod_distances(entry, max_scale)
	var k := mini(1, d.size() - 2)
	if k < 0 or is_inf(d[k]):
		return 0.0
	return clampf(2.0 * d[k], 16.0, 128.0)


## Regroupe les instances par cellule (option lod/cellule_m, ou cellules automatiques) ; un seul groupe sinon.
func _partition(trs: PackedFloat32Array, count: int, cell: float, entry: Dictionary) -> Array[Dictionary]:
	var keys: Array = []
	var by_key := {}
	for i in count:
		var key := Vector2i.ZERO
		if cell > 0.0:
			var o := i * C.INSTANCE_STRIDE
			key = Vector2i(floori(trs[o] / cell), floori(trs[o + 2] / cell))
		if not by_key.has(key):
			by_key[key] = PackedInt32Array()
			keys.append(key)
		by_key[key].append(i)
	keys.sort_custom(func(p, q): return p.y < q.y or (p.y == q.y and p.x < q.x))
	var out: Array[Dictionary] = []
	for key in keys:
		var idx: PackedInt32Array = by_key[key]
		var aabb := AABB()
		var max_scale := 0.0
		for n in idx.size():
			var t := trs_transform(trs, idx[n])
			var box: AABB = t * (entry.bounds as AABB)
			aabb = box if n == 0 else aabb.merge(box)
			var o := idx[n] * C.INSTANCE_STRIDE
			max_scale = maxf(max_scale, maxf(absf(trs[o + 7]), maxf(absf(trs[o + 8]), absf(trs[o + 9]))))
		out.append({"indices": idx, "aabb": aabb, "max_scale": max_scale})
	return out


static func _subset(trs: PackedFloat32Array, tints: PackedByteArray, idx: PackedInt32Array, count: int, surface: PackedByteArray = PackedByteArray()) -> Array:
	if idx.size() == count:
		return [trs, tints, surface]
	var sub := PackedFloat32Array()
	sub.resize(idx.size() * C.INSTANCE_STRIDE)
	var sub_tints := PackedByteArray()
	if not tints.is_empty():
		sub_tints.resize(idx.size() * 4)
	var sub_surface := PackedByteArray()
	if not surface.is_empty():
		sub_surface.resize(idx.size() * 4)
	for n in idx.size():
		for k in C.INSTANCE_STRIDE:
			sub[n * C.INSTANCE_STRIDE + k] = trs[idx[n] * C.INSTANCE_STRIDE + k]
		if not tints.is_empty():
			for k in 4:
				sub_tints[n * 4 + k] = tints[idx[n] * 4 + k]
		if not surface.is_empty():
			for k in 4:
				sub_surface[n * 4 + k] = surface[idx[n] * 4 + k]
	return [sub, sub_tints, sub_surface]


func _add_group(parent: Node3D, name: String, entry: Dictionary, b: Dictionary, group: Dictionary, trs: PackedFloat32Array, tints: PackedByteArray, batch_index: int, surface: PackedByteArray = PackedByteArray()) -> void:
	var idx: PackedInt32Array = group.indices
	var parts := _subset(trs, tints, idx, int(b.count), surface)
	var local_trs: PackedFloat32Array = parts[0]
	var local_tints: PackedByteArray = parts[1]
	var local_surface: PackedByteArray = parts[2]
	var count := idx.size()
	var native := multimesh_buffer(local_trs, count, local_tints, local_surface)
	var debris: Material = library.debris_material(entry) if not local_surface.is_empty() and not entry.proxy else null
	var aabb: AABB = group.aabb
	var radius := Vector2(aabb.size.x, aabb.size.z).length() * 0.5
	var distances := lod_distances(entry, float(group.max_scale))
	var cull_last := bool(ctx.opt("lod/masquer_au_dela_du_dernier"))
	var margin := maxf(float(ctx.opt("lod/marge_m")), 0.0)
	var shadows := bool(b.castShadows) and bool(entry.cast_shadows)
	var lods: Array = entry.lods
	for l in lods.size():
		var mm := MultiMesh.new()
		mm.transform_format = MultiMesh.TRANSFORM_3D
		mm.use_colors = not local_tints.is_empty()
		mm.use_custom_data = not local_surface.is_empty()
		mm.mesh = lods[l].mesh
		mm.instance_count = count
		mm.buffer = native
		mm.custom_aabb = aabb
		var imposter := bool(lods[l].get("imposter", false))
		var node := MultiMeshInstance3D.new()
		if imposter:
			node.name = "%s_imposter" % name
		else:
			node.name = name if lods.size() == 1 else "%s_lod%d" % [name, lods[l].level]
		node.multimesh = mm
		if debris != null and not imposter:
			node.material_override = debris
		node.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON if shadows and not imposter else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		node.custom_aabb = aabb
		var begin := 0.0 if l == 0 else distances[l - 1] + radius
		var end := distances[l] + radius
		var is_last := l == lods.size() - 1
		if is_last and not cull_last:
			end = INF
		if not entry.proxy:
			node.visibility_range_begin = begin
			node.visibility_range_end = 0.0 if is_inf(end) else end
			# Sans fondu, une marge est une hystérésis : deux LOD voisins peuvent être masqués
			# ensemble près du seuil. Marge nulle par défaut (bascule nette, jamais de trou) ;
			# une marge demandée active le fondu enchaîné de Godot.
			if margin > 0.0:
				node.visibility_range_fade_mode = GeometryInstance3D.VISIBILITY_RANGE_FADE_SELF
				if l > 0:
					node.visibility_range_begin_margin = margin
				if not is_inf(end):
					node.visibility_range_end_margin = margin
		node.set_meta("terraloom_asset", entry.id)
		node.set_meta("terraloom_batch", batch_index)
		node.set_meta("terraloom_lod", int(lods[l].level))
		if entry.proxy:
			node.set_meta("terraloom_proxy", true)
		if imposter:
			node.set_meta("terraloom_imposter", true)
		parent.add_child(node)


func _add_collisions(parent: Node3D, name: String, entry: Dictionary, trs: PackedFloat32Array, count: int, layer: String) -> void:
	if String(entry.collision.type) == "none":
		return
	var body := StaticBody3D.new()
	body.name = name + "_collision"
	body.set_meta("terraloom_asset", entry.id)
	body.set_meta("terraloom_layer", layer)
	for i in count:
		var o := i * C.INSTANCE_STRIDE
		var s := Vector3(trs[o + 7], trs[o + 8], trs[o + 9])
		var shape: Dictionary = library.shape_for(int(entry.index), s)
		if shape.is_empty():
			return
		var cs := CollisionShape3D.new()
		cs.name = "i%d" % i
		cs.shape = shape.shape
		# Rotation et position seules : l'échelle (signe compris) est déjà dans la forme.
		var rot := Transform3D(Basis(trs_rotation(trs, i)), Vector3(trs[o], trs[o + 1], trs[o + 2]))
		cs.transform = rot * (shape.offset as Transform3D)
		body.add_child(cs)
	parent.add_child(body)
