@tool
extends EditorPlugin
## Greffon d'éditeur Terraloom :
##  - importeur de fichiers `.tlw` (déposés dans le projet) ;
##  - menu Projet > Outils > « Terraloom : importer un World Package… » pour un paquet situé
##    n'importe où sur le disque (dossier avec world.json, ou archive .tlw), converti en scène
##    `.scn` dans le dossier choisi par le réglage terraloom/import/dossier_scenes.

const Importer = preload("world_importer.gd")

const MENU_LABEL := "Terraloom : importer un World Package…"
const SETTING_OUTPUT := "terraloom/import/dossier_scenes"
const DEFAULT_OUTPUT := "res://terraloom_worlds"

var _import_plugin: EditorImportPlugin
var _dialog: EditorFileDialog


func _enter_tree() -> void:
	_import_plugin = preload("import_plugin.gd").new()
	add_import_plugin(_import_plugin)
	if not ProjectSettings.has_setting(SETTING_OUTPUT):
		ProjectSettings.set_setting(SETTING_OUTPUT, DEFAULT_OUTPUT)
	ProjectSettings.set_initial_value(SETTING_OUTPUT, DEFAULT_OUTPUT)
	ProjectSettings.add_property_info({"name": SETTING_OUTPUT, "type": TYPE_STRING, "hint": PROPERTY_HINT_DIR})
	add_tool_menu_item(MENU_LABEL, _open_dialog)


func _exit_tree() -> void:
	remove_tool_menu_item(MENU_LABEL)
	if _import_plugin != null:
		remove_import_plugin(_import_plugin)
		_import_plugin = null
	if _dialog != null:
		_dialog.queue_free()
		_dialog = null


func _open_dialog() -> void:
	if _dialog == null:
		_dialog = EditorFileDialog.new()
		_dialog.access = EditorFileDialog.ACCESS_FILESYSTEM
		_dialog.file_mode = EditorFileDialog.FILE_MODE_OPEN_FILE
		_dialog.title = "World Package Terraloom (world.json ou .tlw)"
		_dialog.add_filter("world.json", "Manifeste de World Package (dossier)")
		_dialog.add_filter("*.tlw", "Archive de World Package")
		_dialog.file_selected.connect(_import_selected)
		EditorInterface.get_base_control().add_child(_dialog)
	_dialog.popup_file_dialog()


func _import_selected(path: String) -> void:
	var out_dir := String(ProjectSettings.get_setting(SETTING_OUTPUT, DEFAULT_OUTPUT))
	DirAccess.make_dir_recursive_absolute(out_dir)
	var importer := Importer.new()
	var root := importer.import_package(path)
	if root == null:
		push_error("Terraloom : import de « %s » impossible — %s" % [path, importer.error_text()])
		EditorInterface.get_editor_toaster().push_toast("Terraloom : import impossible — " + importer.error_text(), EditorToaster.SEVERITY_ERROR)
		return
	var save_path := out_dir.path_join("%s.scn" % root.name)
	var err := importer.save_scene(root, save_path)
	root.free()
	if err != OK:
		push_error("Terraloom : enregistrement de « %s » impossible — %s" % [save_path, importer.error_text()])
		return
	for w in importer.warnings:
		push_warning("Terraloom : %s — %s" % [w.code, w.message])
	EditorInterface.get_resource_filesystem().scan()
	EditorInterface.open_scene_from_path(save_path)
	print("Terraloom : monde importé dans %s en %.0f ms." % [save_path, importer.timings_ms.get("total", 0.0)])
