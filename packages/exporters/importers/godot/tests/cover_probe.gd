extends SceneTree
## Couvert de sol (format 2.1) : importe un paquet, remplit l'anneau de TerraloomGroundCover autour
## d'un point et décrit chaque individu posé (rapport JSON confronté aux densités du paquet par
## packages/exporters/test/godot.test.ts).
##
##   godot --headless --path <projet> -s res://terraloom_tests/cover_probe.gd -- \
##       --package <chemin> --out <rapport.json> --x <m> --z <m> [--from-x <m> --from-z <m>] \
##       [--options '{"couvert/rayon_m": 24}']
##
## Avec `--from-x/--from-z`, l'anneau est d'abord rempli autour de ce point puis déplacé : les
## tuiles quittées retournent au pool et les nouvelles en sont tirées.

const Importer = preload("res://addons/terraloom/world_importer.gd")


func _init() -> void:
	var argv := OS.get_cmdline_user_args()
	var args := {}
	var i := 0
	while i + 1 < argv.size():
		if argv[i].begins_with("--"):
			args[argv[i].substr(2)] = argv[i + 1]
		i += 2
	if not args.has("package") or not args.has("out"):
		printerr("usage : --package <chemin> --out <rapport.json> --x <m> --z <m> [--from-x <m> --from-z <m>] [--options <json>]")
		quit(2)
		return
	var options: Variant = JSON.parse_string(String(args.get("options", "{}")))
	var importer := Importer.new()
	var world := importer.import_package(String(args.package), options if options is Dictionary else {})
	var report := {"ok": world != null, "error": importer.error_text(), "warnings": importer.warnings}
	if world != null:
		get_root().add_child(world)
		var cover := world.get_node_or_null("GroundCover")
		report["cover"] = cover != null
		if cover != null:
			report["owned"] = cover.owner == world
			report["meta"] = cover.get_meta("terraloom_cover", {})
			var target := Vector3(float(args.get("x", "0")), 0.0, float(args.get("z", "0")))
			if args.has("from-x"):
				cover.fill_now(Vector3(float(args["from-x"]), 0.0, float(args.get("from-z", "0"))))
				report["before_move"] = cover.stats()
				cover.update_around(target, -1)
			else:
				cover.fill_now(target)
			report["stats"] = cover.stats()
			report["radius_m"] = cover.radius_m
			report["tile_m"] = cover.tile_m
			report["layers"] = _layers(cover.layers)
			report["instances"] = _instances(cover)
		world.queue_free()
	var f := FileAccess.open(String(args.out), FileAccess.WRITE)
	if f == null:
		printerr("écriture impossible : %s" % args.out)
		quit(3)
		return
	var stored := f.store_string(JSON.stringify(report, "", false))
	f.close()
	quit(0 if stored else 3)


func _layers(layers: Array) -> Array:
	var out: Array = []
	for l in layers:
		var assets: Array = []
		for a in l.assets:
			var mesh: Mesh = a.mesh
			var mat := mesh.surface_get_material(0)
			assets.append({
				"id": a.id,
				"surfaces": mesh.get_surface_count(),
				"shader": (mat as ShaderMaterial).shader.resource_path if mat is ShaderMaterial else "",
				"sink": a.sink,
				"scale": [a.scale_min, a.scale_max],
			})
		out.append({"channel": l.channel, "index": l.index, "density_per_m2": l.density_per_m2, "assets": assets})
	return out


func _instances(cover: Node) -> Array:
	var out: Array = []
	for child in cover.get_children():
		if not (child is MultiMeshInstance3D) or not (child as MultiMeshInstance3D).visible:
			continue
		var node := child as MultiMeshInstance3D
		var mm := node.multimesh
		var buf := mm.buffer
		for k in mm.instance_count:
			var o := k * 16
			var sx := Vector3(buf[o], buf[o + 4], buf[o + 8]).length()
			out.append({
				"key": String(node.get_meta("cover_key")),
				"p": [buf[o + 3], buf[o + 7], buf[o + 11]],
				"s": sx,
				"c": [buf[o + 12], buf[o + 13], buf[o + 14]],
				"shadow": node.cast_shadow,
				"custom": mm.use_custom_data,
			})
	return out
