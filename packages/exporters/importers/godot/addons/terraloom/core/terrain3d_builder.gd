@tool
extends RefCounted
## Option d'import `terrain/terrain3d` (lot R2) : terrain rendu par Terrain3D (TokisanGames, MIT), s'il est
## installé dans le projet (extension GDExtension, 1.1 ou plus). Aucune référence statique à ses classes :
## sans elle, ce script se charge quand même et l'importeur garde son propre terrain.
##
## Terrain3D n'est qu'un moteur de RENDU (ARCHITECTURE.md §1) : toutes ses données viennent du paquet.
##  - hauteurs : la carte R16 déquantifiée (image RF), posée au coin Nord-Ouest de la carte, pas = maille ;
##  - textures : une Terrain3DTextureAsset par couche, couleur + hauteur (alpha) et normale + rugosité
##    (alpha), assemblées par `Terrain3DUtil.pack_image`, répétition `uv_scale` = 2 / tilingM ;
##  - carte de contrôle : par sommet, les deux couches les plus lourdes du mélange (base, superposition)
##    et leur proportion (8 bits), codage 32 bits de Terrain3D (base << 27 | superposition << 22 | mélange << 14) ;
##  - carte de couleur : humidité des masques du relief (rive, TWI), en assombrissement (RGB) et en
##    rugosité (A, 0,5 = neutre).
## Les données de Terrain3D vivent dans des fichiers de région : ils sont écrits dans
## `<dossier>/` (option `terrain/terrain3d_dossier`, un sous-dossier par monde). Un nœud de travail les
## importe dans l'arbre puis est libéré ; la scène reçoit un nœud NEUF qui désigne ce dossier avant sa
## première entrée dans l'arbre : Terrain3D 1.1.0 plante (division par zéro) si `data_directory` change
## sur un nœud déjà entré une fois dans l'arbre (constaté avec Godot 4.7.2, D-024).

const Textures = preload("textures.gd")
## Côté d'une région de Terrain3D (pixels = sommets).
const REGION_PX := 256
## Bit « trou » de la carte de contrôle de Terrain3D.
const HOLE := 1 << 2

var ctx
var materials
var terrain


func _init(p_ctx, p_materials, p_terrain) -> void:
	ctx = p_ctx
	materials = p_materials
	terrain = p_terrain


static func available() -> bool:
	return ClassDB.class_exists("Terrain3D") and ClassDB.class_exists("Terrain3DUtil")


## Codage d'un pixel de contrôle (Terrain3DUtil.enc_base | enc_overlay | enc_blend).
static func encode_control(base: int, overlay: int, blend: int) -> int:
	return ((base & 0x1F) << 27) | ((overlay & 0x1F) << 22) | ((blend & 0xFF) << 14)


## Nœud Terrain3D, ou null (avertissement consigné) : l'importeur garde alors son terrain.
func build(t: Dictionary, splat_images: Array, masks: Array, data_dir: String) -> Node3D:
	if not available():
		ctx.warn("terrain.terrain3d_unavailable", "option terrain/terrain3d : Terrain3D n'est pas installé dans ce projet, terrain Terraloom utilisé")
		return null
	var res: int = terrain.resolution
	var spacing: float = terrain.spacing
	var half: float = terrain.size_m / 2.0
	if data_dir == "":
		ctx.warn("terrain.terrain3d_failed", "option terrain/terrain3d : aucun dossier de données (terrain/terrain3d_dossier), terrain Terraloom utilisé")
		return null
	var worker: Node3D = _new_node(spacing)
	var assets: Resource = ClassDB.instantiate("Terrain3DAssets")
	var layers: Array = t.layers
	var size := 0
	var rows := []
	for k in layers.size():
		var id := String(layers[k].materialId)
		var row := {}
		for map in ["baseColor", "normal", "orm", "height"]:
			var img: Image = materials.image_for(id, map)
			if img != null:
				row[map] = img
				size = maxi(size, img.get_width())
		rows.append(row)
	size = mini(size if size > 0 else 64, int(ctx.opt("terrain/taille_max_texture_px")))
	for k in layers.size():
		var row: Dictionary = rows[k]
		var d: Variant = materials.defs.get(String(layers[k].materialId))
		var fb: Array = d.fallback.baseColor if d != null else [0.5, 0.5, 0.5]
		var rough: float = float(d.fallback.roughness) if d != null else 0.9
		var albedo := _plain(row.get("baseColor"), size, Color(fb[0], fb[1], fb[2]).linear_to_srgb())
		var height := _plain(row.get("height"), size, Color(0.5, 0.5, 0.5))
		var normal := _plain(row.get("normal"), size, Color(0.5, 0.5, 1.0))
		var orm := _plain(row.get("orm"), size, Color(1.0, rough, 0.0))
		# couleur + hauteur (canal R de la hauteur) ; normale + rugosité (canal G de l'ORM)
		var alb_h: Image = ClassDB.class_call_static("Terrain3DUtil", "pack_image", albedo, height, null, false, false, false, 0, 0)
		var nrm_r: Image = ClassDB.class_call_static("Terrain3DUtil", "pack_image", normal, orm, null, false, false, false, 1, 0)
		for img in [alb_h, nrm_r]:
			img.generate_mipmaps()
			if materials.textures.compress:
				img.compress(Image.COMPRESS_S3TC, Image.COMPRESS_SOURCE_GENERIC)
		var ta: Resource = ClassDB.instantiate("Terrain3DTextureAsset")
		ta.set("name", String(layers[k].materialId))
		ta.set("albedo_texture", ImageTexture.create_from_image(alb_h))
		ta.set("normal_texture", ImageTexture.create_from_image(nrm_r))
		ta.set("uv_scale", clampf(2.0 / float(layers[k].tilingM), 0.001, 2.0))
		ta.set("detiling_rotation", 0.25)
		ta.set("detiling_shift", 0.25)
		assets.call("set_texture_asset", k, ta)
	worker.set("assets", assets)

	# Hauteurs, contrôle et couleur, une valeur par sommet, sur une grille alignée sur les régions de
	# Terrain3D : les pixels hors de la carte sont des TROUS (aucune région à moitié vide autour de la
	# carte). Une carte dont le bord tombe pile sur une limite de région perd sa dernière rangée de
	# sommets (2 m sur le banc) plutôt que d'ouvrir une rangée de régions pour un seul pixel.
	var region_m := REGION_PX * spacing
	var x0 := floorf(-half / region_m) * region_m
	var x1 := ceilf(half / region_m) * region_m
	if is_equal_approx(x1, half):
		x1 = half
	var px := int(round((x1 - x0) / spacing))
	var o := int(round((x0 + half) / spacing))
	var hdata := PackedFloat32Array()
	hdata.resize(px * px)
	var control := PackedByteArray()
	control.resize(px * px * 4)
	var color := PackedByteArray()
	color.resize(px * px * 4)
	var splat := _splat_reader(splat_images)
	var wet := _wetness_reader(masks, res)
	var n: int = splat.size
	var count := layers.size()
	var wetness := float(ctx.opt("terrain/humidite"))
	for y in px:
		var row := y + o
		for x in px:
			var col := x + o
			var i := y * px + x
			if row < 0 or col < 0 or row >= res or col >= res:
				control.encode_u32(i * 4, HOLE)
				color.encode_u32(i * 4, 0x80FFFFFF)
				continue
			hdata[i] = terrain.heights[row * res + col]
			var sr := clampi(floori(float(row) * float(n) / float(res - 1)), 0, n - 1)
			var sc := clampi(floori(float(col) * float(n) / float(res - 1)), 0, n - 1)
			var a := 0
			var wa := -1
			var b := 0
			var wb := -1
			for k in count:
				var v: int = splat.at(sc, sr, k)
				if v > wa:
					b = a
					wb = wa
					a = k
					wa = v
				elif v > wb:
					b = k
					wb = v
			var blend := 0
			if wb > 0 and wa + wb > 0:
				blend = int(round(255.0 * float(wb) / float(wa + wb)))
			control.encode_u32(i * 4, encode_control(a, b, blend))
			var v2: float = wet.call(col, row) * wetness
			var dark := int(round(255.0 * (1.0 - 0.45 * v2)))
			color[i * 4] = dark
			color[i * 4 + 1] = dark
			color[i * 4 + 2] = dark
			color[i * 4 + 3] = int(round(255.0 * (0.5 - 0.3 * v2)))
	var heights := Image.create_from_data(px, px, false, Image.FORMAT_RF, hdata.to_byte_array())
	var control_img := Image.create_from_data(px, px, false, Image.FORMAT_RF, control)
	var color_img := Image.create_from_data(px, px, false, Image.FORMAT_RGBA8, color)

	# Terrain3D crée ses données à son entrée dans l'arbre : le nœud de travail y entre le temps de l'import.
	var tree := Engine.get_main_loop() as SceneTree
	var holder: Node = tree.root if tree != null else null
	if holder == null:
		ctx.warn("terrain.terrain3d_failed", "option terrain/terrain3d : pas d'arbre de scène, terrain Terraloom utilisé")
		worker.free()
		return null
	holder.add_child(worker)
	var data: Object = worker.get("data")
	if data == null:
		holder.remove_child(worker)
		worker.free()
		ctx.warn("terrain.terrain3d_failed", "option terrain/terrain3d : Terrain3D n'a pas créé ses données, terrain Terraloom utilisé")
		return null
	data.call("import_images", [heights, control_img, color_img], Vector3(x0, 0.0, x0), 0.0, 1.0)
	var regions := int(data.call("get_region_count"))
	DirAccess.make_dir_recursive_absolute(data_dir)
	data.call("save_directory", data_dir)
	holder.remove_child(worker)
	worker.set("assets", null)
	worker.free()
	var node := _new_node(spacing)
	node.set("assets", assets)
	node.set("data_directory", data_dir)
	node.set_meta("terraloom_terrain3d", {"regions": regions, "texture_size": size, "data_directory": data_dir})
	return node


static func _new_node(spacing: float) -> Node3D:
	var node: Node3D = ClassDB.instantiate("Terrain3D")
	node.name = "Terrain3D"
	node.set("vertex_spacing", spacing)
	node.set("region_size", REGION_PX)
	# les textures restent dans la scène (pas de fichier d'assets à part)
	node.set("free_editor_textures", false)
	# rien au-delà des régions (pas de plan infini autour de la carte)
	var material: Object = node.get("material")
	if material != null:
		material.set("world_background", 0)
	return node


## Image prête à assembler : décompressée, RGB8 (ou unie), au côté `size`.
static func _plain(img: Variant, size: int, fill: Color) -> Image:
	var out: Image
	if img == null:
		out = Image.create(size, size, false, Image.FORMAT_RGB8)
		out.fill(fill)
		return out
	out = (img as Image).duplicate() as Image
	if out.is_compressed():
		out.decompress()
	if out.get_format() != Image.FORMAT_RGB8:
		out.convert(Image.FORMAT_RGB8)
	if out.get_width() != size or out.get_height() != size:
		out.resize(size, size, Image.INTERPOLATE_LANCZOS)
	return out


## Lecture des poids des cartes de mélange : at(col, row, k) -> poids 0..255 de la couche k.
class SplatReader:
	var size := 0
	var data: Array = []

	func at(col: int, row: int, k: int) -> int:
		var g := floori(k / 4.0)
		if g >= data.size():
			return 0
		return (data[g] as PackedByteArray)[(row * size + col) * 4 + (k % 4)]


static func _splat_reader(splat_images: Array) -> SplatReader:
	var r := SplatReader.new()
	for img in splat_images:
		var im := (img as Image).duplicate() as Image
		if im.get_format() != Image.FORMAT_RGBA8:
			im.convert(Image.FORMAT_RGBA8)
		r.size = im.get_width()
		r.data.append(im.get_data())
	return r


## Humidité 0..1 d'un sommet, d'après la rive et le TWI des masques (comme le shader du terrain).
static func _wetness_reader(masks: Array, res: int) -> Callable:
	var bank := PackedByteArray()
	var twi := PackedByteArray()
	var bank_at := -1
	var twi_at := -1
	for m in masks:
		var im := (m.image as Image).duplicate() as Image
		if im.get_format() != Image.FORMAT_RGBA8:
			im.convert(Image.FORMAT_RGBA8)
		var channels: Array = m.channels
		if channels.has("bank"):
			bank = im.get_data()
			bank_at = channels.find("bank")
		if channels.has("wetness"):
			twi = im.get_data()
			twi_at = channels.find("wetness")
	return func(col: int, row: int) -> float:
		var i := (row * res + col) * 4
		var v := 0.0
		if bank_at >= 0:
			v = maxf(v, smoothstep(0.5, 0.92, bank[i + bank_at] / 255.0))
		if twi_at >= 0:
			v = maxf(v, 0.65 * smoothstep(0.6, 0.9, twi[i + twi_at] / 255.0))
		return v
