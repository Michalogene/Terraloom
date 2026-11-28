@tool
extends EditorImportPlugin
## Importe les archives `.tlw` déposées dans le projet comme scènes (PackedScene) : glisser le
## fichier dans une scène l'instancie. Options d'import : voir TerraloomWorldImporter.OPTIONS.

const Importer = preload("world_importer.gd")

const PRESETS := ["Par défaut", "Aperçu rapide (sans collisions, terrain allégé)"]


func _get_importer_name() -> String:
	return "terraloom.world_package"


func _get_visible_name() -> String:
	return "Monde Terraloom"


func _get_recognized_extensions() -> PackedStringArray:
	return PackedStringArray(["tlw"])


func _get_save_extension() -> String:
	return "scn"


func _get_resource_type() -> String:
	return "PackedScene"


func _get_priority() -> float:
	return 1.0


func _get_import_order() -> int:
	# Après les ressources ordinaires (textures, scènes) : rien n'en dépend dans le projet.
	return 200


func _get_format_version() -> int:
	return 1


func _can_import_threaded() -> bool:
	# GLTFDocument et la création de ressources de rendu restent sur le fil principal.
	return false


func _get_preset_count() -> int:
	return PRESETS.size()


func _get_preset_name(preset_index: int) -> String:
	return PRESETS[preset_index]


func _get_import_options(_path: String, preset_index: int) -> Array[Dictionary]:
	var out: Array[Dictionary] = []
	for name in Importer.OPTIONS:
		var spec: Array = Importer.OPTIONS[name]
		var value: Variant = spec[0]
		if preset_index == 1:
			match name:
				"terrain/pas_maillage":
					value = 4
				"terrain/collision", "instances/collisions":
					value = false
		out.append({"name": name, "default_value": value, "property_hint": spec[1], "hint_string": spec[2]})
	return out


func _get_option_visibility(_path: String, option_name: StringName, options: Dictionary) -> bool:
	if option_name == &"brouillard/longueur_volumetrique_m":
		return options.get("brouillard/mode", "") in ["volumetrique", "auto"]
	return true


func _import(source_file: String, save_path: String, options: Dictionary, _platform_variants: Array[String], _gen_files: Array[String]) -> Error:
	var importer := Importer.new()
	var err := importer.import_to_scene(source_file, "%s.%s" % [save_path, _get_save_extension()], options)
	if err != OK:
		push_error("Terraloom : import de « %s » impossible — %s" % [source_file, importer.error_text()])
		return err
	for w in importer.warnings:
		push_warning("Terraloom (%s) : %s — %s" % [source_file.get_file(), w.code, w.message])
	print("Terraloom : « %s » importé en %.0f ms (%d avertissement(s))." % [source_file.get_file(), importer.timings_ms.get("total", 0.0), importer.warnings.size()])
	return OK
