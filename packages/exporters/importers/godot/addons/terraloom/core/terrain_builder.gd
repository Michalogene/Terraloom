@tool
extends RefCounted
## Terrain : hauteurs R16 -> un maillage par chunk (ARCHITECTURE.md §5) + HeightMapShape3D.
##
## Conventions (contrats, `Terrain`) : `q[row * resolution + col]`, col -> +X (Ouest -> Est),
## row -> +Z (Nord -> Sud), x = −sizeM/2 + col × pas ; h = minHeightM + q × (max − min) / 65535.
## L'espace canonique est celui de Godot (main droite, +Y, mètres) : aucune conversion d'axes.

const C = preload("constants.gd")
const Textures = preload("textures.gd")
const TERRAIN_SHADER = preload("../shaders/terrain.gdshader")
## Couches texturables (voir shaders/terrain.gdshader : 14 échantillonneurs au plus).
const TEXTURED_LAYERS := 4

var ctx
var materials
## Hauteurs déquantifiées (m), resolution².
var heights := PackedFloat32Array()
var resolution := 0
var size_m := 0.0
var spacing := 0.0
var _half := 0.0
var _layer_textures := {}


func _init(p_ctx, p_materials) -> void:
	ctx = p_ctx
	materials = p_materials


## Décode le R16 ; false (erreur consignée) si la taille ne correspond pas.
func decode_heights(t: Dictionary, bytes: PackedByteArray) -> bool:
	resolution = int(t.resolution)
	size_m = float(t.sizeM)
	spacing = size_m / float(resolution - 1)
	_half = size_m / 2.0
	var count := resolution * resolution
	if bytes.size() != count * 2:
		return ctx.fail("package.bad_buffer", "carte de hauteur de %d octets, %d attendus (%d² × 2)" % [bytes.size(), count * 2, resolution], String(t.heightmap.uri))
	var lo := float(t.minHeightM)
	var span := float(t.maxHeightM) - lo
	heights.resize(count)
	for i in count:
		# Même calcul que decodeR16 (exporters/src/r16.ts), arrondi en float32 à l'écriture.
		heights[i] = lo + float(bytes.decode_u16(i * 2)) * span / float(C.R16_MAX)
	return true


func height_at_index(row: int, col: int) -> float:
	return heights[clampi(row, 0, resolution - 1) * resolution + clampi(col, 0, resolution - 1)]


## Hauteur bilinéaire en (x, z) monde (pour poser les marqueurs, tests).
func sample(x: float, z: float) -> float:
	var gx := clampf((x + _half) / spacing, 0.0, float(resolution - 1))
	var gz := clampf((z + _half) / spacing, 0.0, float(resolution - 1))
	var c0 := mini(int(floor(gx)), resolution - 2)
	var r0 := mini(int(floor(gz)), resolution - 2)
	var fx := gx - c0
	var fz := gz - r0
	var a := lerpf(height_at_index(r0, c0), height_at_index(r0, c0 + 1), fx)
	var b := lerpf(height_at_index(r0 + 1, c0), height_at_index(r0 + 1, c0 + 1), fx)
	return lerpf(a, b, fz)


## Normale au sommet (différences centrées sur la grille entière : continue entre chunks).
func _normal(row: int, col: int, step: int) -> Vector3:
	var c_lo := maxi(col - step, 0)
	var c_hi := mini(col + step, resolution - 1)
	var r_lo := maxi(row - step, 0)
	var r_hi := mini(row + step, resolution - 1)
	var dx := (height_at_index(row, c_hi) - height_at_index(row, c_lo)) / (float(c_hi - c_lo) * spacing)
	var dz := (height_at_index(r_hi, col) - height_at_index(r_lo, col)) / (float(r_hi - r_lo) * spacing)
	return Vector3(-dx, 1.0, -dz).normalized()


## Indices de grille d'un chunk le long d'un axe : de `first` à `last` inclus, par pas `step`,
## le dernier indice toujours présent (raccord exact avec le chunk voisin).
static func _axis(first: int, last: int, step: int) -> PackedInt32Array:
	var out := PackedInt32Array()
	var i := first
	while i < last:
		out.append(i)
		i += step
	out.append(last)
	return out


func _chunk_mesh(rows: PackedInt32Array, cols: PackedInt32Array, step: int, material: Material) -> ArrayMesh:
	var nr := rows.size()
	var nc := cols.size()
	var verts := PackedVector3Array()
	var normals := PackedVector3Array()
	var uvs := PackedVector2Array()
	verts.resize(nr * nc)
	normals.resize(nr * nc)
	uvs.resize(nr * nc)
	for i in nr:
		var row := rows[i]
		var z := -_half + float(row) * spacing
		for j in nc:
			var col := cols[j]
			var x := -_half + float(col) * spacing
			var k := i * nc + j
			verts[k] = Vector3(x, heights[row * resolution + col], z)
			normals[k] = _normal(row, col, step)
			uvs[k] = Vector2(float(col) / float(resolution - 1), float(row) / float(resolution - 1))
	var indices := PackedInt32Array()
	indices.resize((nr - 1) * (nc - 1) * 6)
	var n := 0
	for i in nr - 1:
		for j in nc - 1:
			var a := i * nc + j
			var b := a + 1
			var c := a + nc
			var d := c + 1
			# Godot : faces avant dans le sens HORAIRE vu de face (ici, vu du dessus).
			# Diagonale alternée en damier : pas de biais d'orientation sur les pentes.
			if (i + j) % 2 == 0:
				indices[n] = a; indices[n + 1] = b; indices[n + 2] = d
				indices[n + 3] = a; indices[n + 4] = d; indices[n + 5] = c
			else:
				indices[n] = a; indices[n + 1] = b; indices[n + 2] = c
				indices[n + 3] = b; indices[n + 4] = d; indices[n + 5] = c
			n += 6
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = verts
	arrays[Mesh.ARRAY_NORMAL] = normals
	arrays[Mesh.ARRAY_TEX_UV] = uvs
	arrays[Mesh.ARRAY_INDEX] = indices
	# Tangentes MikkTSpace calculées par Godot : cohérentes avec sa convention de cartes normales.
	var st := SurfaceTool.new()
	st.create_from_arrays(arrays, Mesh.PRIMITIVE_TRIANGLES)
	st.generate_tangents()
	st.set_material(material)
	var mesh := st.commit()
	return mesh


## Matériau du terrain : shader de mélange, cartes de poids exactes, couches du manifeste.
func build_material(t: Dictionary, splat_images: Array, masks: Array = []) -> ShaderMaterial:
	var mat := ShaderMaterial.new()
	mat.shader = TERRAIN_SHADER
	mat.resource_name = "terraloom.terrain"
	var layers: Array = t.layers
	var count := layers.size()
	mat.set_shader_parameter("layer_count", count)
	var tiling := PackedFloat32Array()
	var fallback := PackedVector4Array()
	var metallic := PackedFloat32Array()
	var maps := PackedVector4Array()
	tiling.resize(8)
	fallback.resize(8)
	metallic.resize(8)
	maps.resize(8)
	tiling.fill(1.0)
	var images := {"baseColor": [], "normal": [], "orm": []}
	for k in count:
		var id := String(layers[k].materialId)
		tiling[k] = float(layers[k].tilingM)
		var d: Variant = materials.defs.get(id)
		var flags := Vector4.ZERO
		if d == null:
			ctx.warn("terrain.layer_material_missing", "couche %d : matériau « %s » absent de la palette, gris utilisé" % [k, id], "terrain.layers[%d]" % k)
			fallback[k] = Vector4(0.5, 0.5, 0.5, 0.9)
			for map in images:
				images[map].append(null)
		else:
			var col: Array = d.fallback.baseColor
			fallback[k] = Vector4(col[0], col[1], col[2], d.fallback.roughness)
			metallic[k] = float(d.fallback.metallic)
			for map in images:
				var img: Image = materials.image_for(id, map)
				images[map].append(img)
			flags = Vector4(1.0 if images.baseColor[k] != null else 0.0, 1.0 if images.normal[k] != null else 0.0, 1.0 if images.orm[k] != null else 0.0, 0.0)
		maps[k] = flags
	mat.set_shader_parameter("layer_tiling", tiling)
	mat.set_shader_parameter("layer_fallback", fallback)
	mat.set_shader_parameter("layer_metallic", metallic)
	var kinds := {"baseColor": Textures.Kind.COLOR, "normal": Textures.Kind.NORMAL, "orm": Textures.Kind.DATA}
	var params := {"baseColor": "albedo_%d", "normal": "normal_%d", "orm": "orm_%d"}
	for k in count:
		var flags: Vector4 = maps[k]
		for map in images:
			var img: Image = images[map][k]
			if img == null:
				continue
			if k >= TEXTURED_LAYERS:
				ctx.warn("terrain.layer_texture_limit", "couche %d : seules les %d premières couches sont texturées, couleur de secours utilisée" % [k, TEXTURED_LAYERS], "terrain.layers[%d]" % k)
				flags = Vector4.ZERO
				break
			var tex := _layer_texture(img, kinds[map])
			mat.set_shader_parameter(params[map] % k, tex)
		maps[k] = flags
	mat.set_shader_parameter("layer_maps", maps)
	for g in splat_images.size():
		if g < 2:
			mat.set_shader_parameter("splat_%d" % g, materials.textures.make_texture(splat_images[g], Textures.Kind.WEIGHTS))
	# Masques du relief (format 2.2) : le shader ne lit que la rive (sol mouillé) ; le reste est exposé
	# sur le nœud Terrain (méta « terraloom_masks ») pour le mélange des sols.
	mat.set_shader_parameter("mask_resolution", float(resolution))
	mat.set_shader_parameter("wet_banks", 0.0)
	for m in masks:
		var at: int = (m.channels as Array).find("bank")
		if at >= 0:
			mat.set_shader_parameter("bank_mask", mask_texture(m.image))
			mat.set_shader_parameter("bank_channel", at)
			mat.set_shader_parameter("wet_banks", 1.0)
	return mat


## Texture d'une image de masques : données linéaires exactes, sans compression ni mipmaps (un masque n'est pas une couleur).
func mask_texture(img: Image) -> Texture2D:
	var key := "mask|%d" % img.get_instance_id()
	if not _layer_textures.has(key):
		_layer_textures[key] = materials.textures.make_texture(img, Textures.Kind.WEIGHTS)
	return _layer_textures[key]


## Texture 2D d'une carte de couche (une texture par carte : enregistrable même en import sans
## affichage, contrairement à un Texture2DArray), réduite à terrain/taille_max_texture_px.
func _layer_texture(img: Image, kind: int) -> Texture2D:
	var key := "%d|%d" % [img.get_instance_id(), kind]
	if _layer_textures.has(key):
		return _layer_textures[key]
	var limit := int(ctx.opt("terrain/taille_max_texture_px"))
	var im := img
	if img.get_width() > limit or img.get_height() > limit:
		im = img.duplicate() as Image
		if im.is_compressed():
			im.decompress()
		im.resize(mini(limit, img.get_width()), mini(limit, img.get_height()), Image.INTERPOLATE_LANCZOS)
	var tex: Texture2D = materials.textures.make_texture(im, kind)
	_layer_textures[key] = tex
	return tex


## Nœud « Terrain » : un MeshInstance3D par chunk, plus la collision.
func build(t: Dictionary, world: Dictionary, splat_images: Array, masks: Array = []) -> Node3D:
	var root := Node3D.new()
	root.name = "Terrain"
	var step := clampi(int(ctx.opt("terrain/pas_maillage")), 1, 64)
	var last := resolution - 1
	if step > last:
		step = last
	var material := build_material(t, splat_images, masks)
	if not masks.is_empty():
		var exposed := []
		for m in masks:
			exposed.append({"channels": m.channels, "texture": mask_texture(m.image)})
		root.set_meta("terraloom_masks", {"resolution": resolution, "maps": exposed})
	var chunk_m := float(world.chunkSizeM)
	var cells := maxi(1, int(round(chunk_m / spacing)))
	# Les chunks du terrain suivent la grille des chunks d'instances : cx = floor((x + size/2) / chunk).
	var starts := PackedInt32Array()
	var s := 0
	while s < last:
		starts.append(s)
		s += cells
	var chunk_count := 0
	for ci in starts.size():
		var r0 := starts[ci]
		var r1 := mini(r0 + cells, last)
		for cj in starts.size():
			var c0 := starts[cj]
			var c1 := mini(c0 + cells, last)
			var mi := MeshInstance3D.new()
			mi.name = "chunk_%d_%d" % [cj, ci]
			mi.mesh = _chunk_mesh(_axis(r0, r1, step), _axis(c0, c1, step), step, material)
			mi.set_meta("terraloom_chunk", Vector2i(cj, ci))
			root.add_child(mi)
			chunk_count += 1
	root.set_meta("terraloom_chunks", chunk_count)
	if bool(ctx.opt("terrain/collision")):
		root.add_child(_collision())
	return root


## HeightMapShape3D unique : données divisées par le pas puis nœud mis à l'échelle UNIFORME du pas
## (les moteurs physiques gèrent mal les échelles non uniformes) ; la forme est centrée, comme la carte.
func _collision() -> StaticBody3D:
	var body := StaticBody3D.new()
	body.name = "Collision"
	var shape := HeightMapShape3D.new()
	shape.map_width = resolution
	shape.map_depth = resolution
	var data := PackedFloat32Array()
	data.resize(heights.size())
	var inv := 1.0 / spacing
	for i in heights.size():
		data[i] = heights[i] * inv
	shape.map_data = data
	var cs := CollisionShape3D.new()
	cs.name = "HeightMap"
	cs.shape = shape
	cs.scale = Vector3(spacing, spacing, spacing)
	body.add_child(cs)
	return body
