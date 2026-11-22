extends SceneTree
## Aperçu RENDU d'un World Package (fenêtre, vrai moteur de rendu) enregistré en PNG : sert à la
## validation visuelle du monde de calibration (README, « Validation manuelle »).
##
##   godot --path <projet> --resolution 1280x720 -s res://terraloom_tests/render_preview.gd -- \
##       --package <chemin> --out <image.png> [--eye x,y,z] [--target x,y,z] [--fov 60] \
##       [--frames 30] [--options '{"eclairage/unites_physiques": "oui"}']
##
## Sans --eye, la caméra se place au-dessus du coin sud-ouest et regarde le centre : le Nord est
## en haut de l'image et l'Est à droite.

const Importer = preload("res://addons/terraloom/world_importer.gd")

var _frames := 0
var _wait := 30
var _out := ""


static func _vec(text: String, fallback: Vector3) -> Vector3:
	var p := text.split(",")
	if p.size() != 3:
		return fallback
	return Vector3(float(p[0]), float(p[1]), float(p[2]))


func _init() -> void:
	var argv := OS.get_cmdline_user_args()
	var args := {}
	var i := 0
	while i + 1 < argv.size():
		if argv[i].begins_with("--"):
			args[argv[i].substr(2)] = argv[i + 1]
		i += 2
	if not args.has("package") or not args.has("out"):
		printerr("usage : --package <chemin> --out <image.png> [--eye x,y,z] [--target x,y,z] [--fov deg] [--frames n] [--options json]")
		quit(2)
		return
	_out = String(args.out)
	_wait = int(args.get("frames", "30"))
	var options: Variant = JSON.parse_string(String(args.get("options", "{}")))
	var importer := Importer.new()
	var world := importer.import_package(String(args.package), options if options is Dictionary else {})
	if world == null:
		printerr(importer.error_text())
		quit(1)
		return
	for w in importer.warnings:
		print("avertissement : %s — %s" % [w.code, w.message])
	var size := float(world.get_meta("terraloom").world.sizeM)
	var eye := _vec(String(args.get("eye", "")), Vector3(-0.15 * size, 0.55 * size, 0.85 * size))
	var target := _vec(String(args.get("target", "")), Vector3(0.0, 0.0, -0.05 * size))
	var cam := Camera3D.new()
	cam.fov = float(args.get("fov", "60"))
	cam.far = size * 4.0
	world.add_child(cam)
	cam.look_at_from_position(eye, target, Vector3.UP)
	get_root().add_child(world)
	cam.make_current()


func _process(_delta: float) -> bool:
	_frames += 1
	if _frames == _wait:
		var img := get_root().get_texture().get_image()
		var err := img.save_png(_out)
		print("aperçu : %s (%s)" % [_out, error_string(err)])
		quit(0 if err == OK else 1)
	return false
