@tool
class_name TerraloomWorldImporter
extends RefCounted
## Importeur de World Package Terraloom (format terraloom.world 1.0, contrats 1.x) pour Godot 4.
##
## Utilisable dans l'éditeur (greffon d'import `.tlw`, menu Projet > Outils) ET à l'exécution
## (aucune API d'éditeur ici) :
##
##   var importer := TerraloomWorldImporter.new()
##   var world := importer.import_package("user://maps/val-de-brume.tlw")
##   if world == null:
##       push_error(importer.error_text())
##   else:
##       add_child(world)
##
## Scène produite (espace canonique = espace de Godot : main droite, +Y, mètres, Nord = −Z) :
##   <monde> (Node3D, métadonnée « terraloom »)
##     Terrain/chunk_X_Z (MeshInstance3D, shader de mélange)  Terrain/Collision (HeightMapShape3D)
##     Instances/<couche>/<asset>_X_Z[_lodN] (MultiMeshInstance3D)   Collisions/<couche>/...
##     Water/ (mer, lacs, rivières)   Roads/<tronçon>/ (tablier des ponts, Path3D)
##     Lighting/Sun (DirectionalLight3D)  Lighting/Environment (WorldEnvironment)  Lighting/LocalLights/
##     Gameplay/SpawnPoints|Objectives|Pois|Settlements (Marker3D, groupes terraloom_*)

const C = preload("core/constants.gd")
const Context = preload("core/context.gd")
const Source = preload("core/package_source.gd")
const ManifestCheck = preload("core/manifest_check.gd")
const Fetcher = preload("core/fetcher.gd")
const Materials = preload("core/materials.gd")
const Textures = preload("core/textures.gd")
const Terrain = preload("core/terrain_builder.gd")
const Assets = preload("core/asset_library.gd")
const Instances = preload("core/instance_builder.gd")
const Lighting = preload("core/lighting_builder.gd")
const Water = preload("core/water_builder.gd")
const Gameplay = preload("core/gameplay_builder.gd")

## Options d'import : nom -> [valeur par défaut, indice d'inspecteur, chaîne d'indice].
const OPTIONS := {
	"integrite/verifier_sha256": [true, PROPERTY_HINT_NONE, ""],
	"terrain/pas_maillage": [1, PROPERTY_HINT_RANGE, "1,16,1"],
	"terrain/collision": [true, PROPERTY_HINT_NONE, ""],
	"terrain/taille_max_texture_px": [1024, PROPERTY_HINT_RANGE, "64,4096,1"],
	"instances/collisions": [true, PROPERTY_HINT_NONE, ""],
	"lod/champ_vision_deg": [75.0, PROPERTY_HINT_RANGE, "10,150,0.1"],
	"lod/cellule_m": [0.0, PROPERTY_HINT_RANGE, "0,1024,1,or_greater"],
	"lod/masquer_au_dela_du_dernier": [true, PROPERTY_HINT_NONE, ""],
	"lod/marge_m": [0.0, PROPERTY_HINT_RANGE, "0,100,0.1"],
	"materiaux/compression_vram": [true, PROPERTY_HINT_NONE, ""],
	"eclairage/unites_physiques": ["auto", PROPERTY_HINT_ENUM, "auto,oui,non"],
	"eclairage/ombres_douces": [true, PROPERTY_HINT_NONE, ""],
	"brouillard/mode": ["exponentiel", PROPERTY_HINT_ENUM, "exponentiel,volumetrique,aucun"],
	"brouillard/longueur_volumetrique_m": [256.0, PROPERTY_HINT_RANGE, "1,4096,1"],
	"routes/maillages": ["ponts", PROPERTY_HINT_ENUM, "ponts,toutes,aucune"],
	"routes/chemins_path3d": [true, PROPERTY_HINT_NONE, ""],
	"eau/maillages": [true, PROPERTY_HINT_NONE, ""],
	"telechargement/autorise": [true, PROPERTY_HINT_NONE, ""],
	"telechargement/cache": ["user://terraloom_cache", PROPERTY_HINT_NONE, ""],
	"telechargement/delai_s": [30.0, PROPERTY_HINT_RANGE, "1,600,1"],
	"metadonnees/manifeste_complet": [false, PROPERTY_HINT_NONE, ""],
}

var error_code := ""
var error_message := ""
var error_path := ""
var warnings: Array[Dictionary] = []
var timings_ms: Dictionary = {}
## Fichiers lus dans le paquet / en cache / téléchargés / en échec.
var fetch_stats: Dictionary = {}


static func default_options() -> Dictionary:
	var out := {}
	for name in OPTIONS:
		out[name] = OPTIONS[name][0]
	return out


func error_text() -> String:
	if error_code == "":
		return ""
	return "%s : %s%s" % [error_code, error_message, (" [%s]" % error_path) if error_path != "" else ""]


## Importe le paquet `path` (archive .tlw, world.json, ou dossier) et renvoie la racine du monde,
## ou null (voir `error_code`, `error_message`, `error_path`).
func import_package(path: String, options: Dictionary = {}) -> Node3D:
	var ctx := Context.new()
	ctx.options = default_options()
	for key in options:
		if OPTIONS.has(key):
			ctx.options[key] = options[key]
		else:
			ctx.warn("option.unknown", "option d'import inconnue « %s » ignorée" % key)
	var source := Source.new()
	var root: Node3D = null
	var t0 := Time.get_ticks_usec()
	if source.open(path, ctx):
		root = _build(source, ctx)
	source.close()
	timings_ms = ctx.timings_ms
	timings_ms["total"] = float(Time.get_ticks_usec() - t0) / 1000.0
	warnings = ctx.warnings
	error_code = ctx.error_code
	error_message = ctx.error_message
	error_path = ctx.error_path
	if ctx.failed():
		if root != null:
			root.free()
		return null
	return root


## Importe puis enregistre la scène (`.scn` binaire compressé ou `.tscn`). Renvoie un code Error.
func import_to_scene(path: String, save_path: String, options: Dictionary = {}) -> Error:
	var root := import_package(path, options)
	if root == null:
		return ERR_INVALID_DATA
	var err := save_scene(root, save_path)
	root.free()
	return err


## Enregistre une scène importée. Sans interface (moteur de rendu factice : `godot --headless
## --import`, intégration continue), Godot ne sait pas relire les images d'un Texture2DArray pour
## l'enregistrer : les textures de sol du terrain sont alors retirées de la scène (couleurs de
## secours des couches) avec l'avertissement `terrain.textures_not_saved`, plutôt que d'écrire une
## ressource qui échouerait au chargement. Dans l'éditeur, elles sont enregistrées normalement.
func save_scene(root: Node3D, save_path: String) -> Error:
	if DisplayServer.get_name() == "headless":
		_drop_terrain_texture_arrays(root)
	var scene := PackedScene.new()
	var err := scene.pack(root)
	if err != OK:
		error_code = "scene.pack_failed"
		error_message = "empaquetage de la scène impossible (%s)" % error_string(err)
		return err
	var flags := ResourceSaver.FLAG_COMPRESS if save_path.get_extension() == "scn" else ResourceSaver.FLAG_NONE
	err = ResourceSaver.save(scene, save_path, flags)
	if err != OK:
		error_code = "scene.save_failed"
		error_message = "enregistrement de « %s » impossible (%s)" % [save_path, error_string(err)]
	return err


func _drop_terrain_texture_arrays(root: Node3D) -> void:
	var terrain := root.get_node_or_null("Terrain")
	if terrain == null:
		return
	var dropped := false
	for child in terrain.get_children():
		if not (child is MeshInstance3D):
			continue
		var mat := (child as MeshInstance3D).mesh.surface_get_material(0) as ShaderMaterial
		if mat == null:
			continue
		for pair in [["layer_albedo", "has_albedo_array"], ["layer_normal", "has_normal_array"], ["layer_orm", "has_orm_array"]]:
			if mat.get_shader_parameter(pair[0]) != null:
				mat.set_shader_parameter(pair[0], null)
				mat.set_shader_parameter(pair[1], false)
				dropped = true
	if dropped:
		warnings.append({"code": "terrain.textures_not_saved", "message": "enregistrement sans interface : textures de sol du terrain remplacées par les couleurs de secours (réimporter depuis l'éditeur pour les garder)", "path": "terrain.layers"})


func _parse_manifest(source, ctx) -> Variant:
	var bytes: PackedByteArray = source.read(C.MANIFEST_NAME, ctx, "manifeste")
	if ctx.failed():
		return null
	var text := bytes.get_string_from_utf8()
	if text.is_empty() and not bytes.is_empty():
		ctx.fail("package.bad_manifest", "%s n'est pas du texte UTF-8 valide" % C.MANIFEST_NAME, C.MANIFEST_NAME)
		return null
	var json := JSON.new()
	var err := json.parse(text)
	if err != OK:
		ctx.fail("package.bad_manifest", "%s : JSON invalide ligne %d (%s)" % [C.MANIFEST_NAME, json.get_error_line(), json.get_error_message()], C.MANIFEST_NAME)
		return null
	return json.data


## Tampons déclarés : taille et SHA-256 contrôlés (le paquet n'est pas digne de confiance).
func _read_buffers(manifest: Dictionary, source, ctx) -> Dictionary:
	var by_id := {}
	var verify := bool(ctx.opt("integrite/verifier_sha256"))
	for b in manifest.buffers:
		var data: PackedByteArray = source.read(String(b.uri), ctx, "tampon « %s »" % b.id)
		if ctx.failed():
			return {}
		if data.size() != int(b.byteLength):
			ctx.fail("package.bad_buffer", "tampon « %s » de %d octets, %d déclarés" % [b.id, data.size(), int(b.byteLength)], String(b.uri))
			return {}
		if verify and b.sha256 != null and Source.sha256_hex(data) != String(b.sha256):
			ctx.fail("package.bad_buffer", "tampon « %s » : SHA-256 incorrect" % b.id, String(b.uri))
			return {}
		by_id[String(b.id)] = data
	return by_id


func _bytes_for_uri(uri: String, manifest: Dictionary, buffers: Dictionary, source, ctx, what: String) -> PackedByteArray:
	for b in manifest.buffers:
		if String(b.uri) == uri:
			return buffers[String(b.id)]
	return source.read(uri, ctx, what)


## Cartes de mélange ramenées à la convention du shader : image g, canal c = couche 4g + c.
func _splat_images(t: Dictionary, manifest: Dictionary, buffers: Dictionary, source, ctx) -> Array:
	var n := int(t.splatResolution)
	var count: int = t.layers.size()
	var decoded := []
	for i in t.splatmaps.size():
		var map: Dictionary = t.splatmaps[i]
		var bytes := _bytes_for_uri(String(map.uri), manifest, buffers, source, ctx, "carte de mélange %d" % i)
		if ctx.failed():
			return []
		var img := Image.new()
		if Textures.sniff(bytes) != "png" or img.load_png_from_buffer(bytes) != OK:
			ctx.fail("png.invalid", "carte de mélange %d : PNG illisible" % i, String(map.uri))
			return []
		if img.get_width() != n or img.get_height() != n:
			ctx.fail("package.bad_buffer", "carte de mélange %d × %d, %d² attendue" % [img.get_width(), img.get_height(), n], String(map.uri))
			return []
		var channels := 4 if img.get_format() == Image.FORMAT_RGBA8 else (3 if img.get_format() == Image.FORMAT_RGB8 else (2 if img.get_format() == Image.FORMAT_LA8 else 1))
		if channels < map.layerIndices.size():
			ctx.fail("package.bad_buffer", "carte de mélange à %d canaux pour %d couches" % [channels, map.layerIndices.size()], String(map.uri))
			return []
		decoded.append({"image": img, "indices": map.layerIndices, "channels": channels})
	var groups := ceili(count / 4.0)
	var standard := decoded.size() == groups
	for g in decoded.size():
		var idx: Array = decoded[g].indices
		for c in idx.size():
			if int(idx[c]) != g * 4 + c:
				standard = false
		if decoded[g].channels != 4 and idx.size() == 4:
			standard = false
	var out := []
	if standard:
		for g in decoded.size():
			var img: Image = decoded[g].image
			if img.get_format() != Image.FORMAT_RGBA8:
				img.convert(Image.FORMAT_RGBA8)
				# Canaux sans couche : poids nul (la conversion met l'alpha à 255).
				_zero_channels(img, (decoded[g].indices as Array).size())
			out.append(img)
		return out
	ctx.warn("terrain.splat_remapped", "cartes de mélange réordonnées (ordre des couches non standard)")
	for g in groups:
		out.append(Image.create_empty(n, n, false, Image.FORMAT_RGBA8))
	var targets := []
	for g in groups:
		targets.append(out[g].get_data())
	for d in decoded:
		var img: Image = d.image
		if img.get_format() != Image.FORMAT_RGBA8:
			img.convert(Image.FORMAT_RGBA8)
		var src := img.get_data()
		var idx: Array = d.indices
		for c in idx.size():
			var k := int(idx[c])
			var dst: PackedByteArray = targets[k >> 2]
			var dc := k % 4
			for p in n * n:
				dst[p * 4 + dc] = src[p * 4 + c]
			targets[k >> 2] = dst
	for g in groups:
		out[g] = Image.create_from_data(n, n, false, Image.FORMAT_RGBA8, targets[g])
	return out


static func _zero_channels(img: Image, used: int) -> void:
	if used >= 4:
		return
	var data := img.get_data()
	for p in range(0, data.size(), 4):
		for c in range(used, 4):
			data[p + c] = 0
	img.set_data(img.get_width(), img.get_height(), false, Image.FORMAT_RGBA8, data)


static func _node(name: String) -> Node3D:
	var n := Node3D.new()
	n.name = name
	return n


static func _set_owner(node: Node, owner: Node) -> void:
	for child in node.get_children():
		child.owner = owner
		_set_owner(child, owner)


func _build(source, ctx) -> Node3D:
	ctx.begin_step()
	var manifest: Variant = _parse_manifest(source, ctx)
	if ctx.failed():
		return null
	var checker := ManifestCheck.new()
	if not checker.check(manifest, ctx):
		return null
	ctx.end_step("manifest")

	ctx.begin_step()
	var buffers := _read_buffers(manifest, source, ctx)
	if ctx.failed():
		return null
	ctx.end_step("buffers")

	var root := Node3D.new()
	root.name = String(manifest.world.id).validate_node_name()
	var fetcher := Fetcher.new(source, ctx)
	var materials := Materials.new(ctx, fetcher, manifest)

	ctx.begin_step()
	var t: Dictionary = manifest.terrain
	var terrain := Terrain.new(ctx, materials)
	var height_bytes := _bytes_for_uri(String(t.heightmap.uri), manifest, buffers, source, ctx, "carte de hauteur")
	if ctx.failed() or not terrain.decode_heights(t, height_bytes):
		root.free()
		return null
	var splats := _splat_images(t, manifest, buffers, source, ctx)
	if ctx.failed():
		root.free()
		return null
	root.add_child(terrain.build(t, manifest.world, splats))
	ctx.end_step("terrain")

	ctx.begin_step()
	var library := Assets.new(ctx, fetcher, materials)
	library.build_all(manifest)
	ctx.end_step("assets")

	ctx.begin_step()
	var instances := _node("Instances")
	var collisions := _node("Collisions")
	Instances.new(ctx, library).build(manifest, buffers, instances, collisions)
	root.add_child(instances)
	if collisions.get_child_count() > 0:
		root.add_child(collisions)
	else:
		collisions.free()
	ctx.end_step("instances")

	ctx.begin_step()
	var water := Water.new(ctx, materials)
	if bool(ctx.opt("eau/maillages")):
		root.add_child(water.build_water(manifest))
	root.add_child(water.build_roads(manifest))
	root.add_child(Lighting.new(ctx).build(manifest))
	root.add_child(Gameplay.new().build(manifest))
	ctx.end_step("scene")

	_set_owner(root, root)
	var info := {
		"format": manifest.format,
		"formatVersion": manifest.formatVersion,
		"contractsVersion": manifest.contractsVersion,
		"generator": manifest.generator,
		"world": manifest.world,
		"importer": {"name": C.IMPORTER_NAME, "version": C.IMPORTER_VERSION, "godot": Engine.get_version_info().string},
		"source": source.describe(),
		"terrain": {"resolution": t.resolution, "sizeM": t.sizeM, "minHeightM": t.minHeightM, "maxHeightM": t.maxHeightM, "seaLevelM": t.seaLevelM},
		"warnings": ctx.warnings.size() + ctx.warning_overflow(),
		"fetch": fetcher.stats,
	}
	root.set_meta("terraloom", info)
	if bool(ctx.opt("metadonnees/manifeste_complet")):
		root.set_meta("terraloom_manifest", manifest)
	fetch_stats = fetcher.stats
	return root
