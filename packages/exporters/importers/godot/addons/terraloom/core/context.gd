@tool
extends RefCounted
## État partagé d'un import : options, PREMIÈRE erreur bloquante, avertissements, chronométrage.
## GDScript n'a pas d'exceptions : chaque étape consulte `failed()` et s'arrête au plus tôt.

const MAX_WARNINGS := 500

var options: Dictionary = {}
var error_code := ""
var error_message := ""
var error_path := ""
var warnings: Array[Dictionary] = []
var timings_ms: Dictionary = {}
var _step_start := 0
var _warning_overflow := 0


func failed() -> bool:
	return error_code != ""


## Enregistre l'erreur bloquante (seule la première compte) et renvoie toujours false.
func fail(code: String, message: String, path: String = "") -> bool:
	if error_code == "":
		error_code = code
		error_message = message
		error_path = path
	return false


func warn(code: String, message: String, path: String = "") -> void:
	if warnings.size() >= MAX_WARNINGS:
		_warning_overflow += 1
		return
	warnings.append({"code": code, "message": message, "path": path})


func warning_overflow() -> int:
	return _warning_overflow


func opt(name: String) -> Variant:
	return options.get(name)


func begin_step() -> void:
	_step_start = Time.get_ticks_usec()


func end_step(name: String) -> void:
	timings_ms[name] = float(Time.get_ticks_usec() - _step_start) / 1000.0


func error_text() -> String:
	if error_code == "":
		return ""
	var where := (" [%s]" % error_path) if error_path != "" else ""
	return "%s : %s%s" % [error_code, error_message, where]
