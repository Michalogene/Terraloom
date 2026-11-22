@tool
extends RefCounted
## Accès en lecture à un World Package : dossier (contenant world.json) ou archive zip `.tlw`.
## Un paquet venu d'ailleurs n'est pas digne de confiance : chaque chemin relatif est contrôlé
## (mêmes règles que `unsafePathReason` de packages/exporters/src/bytes.ts) avant toute lecture.

const C = preload("constants.gd")

const FORBIDDEN_CHARS := "\\:*?\"<>|"

## "dir" ou "zip".
var kind := ""
## Dossier racine du paquet (sans barre finale) ou chemin de l'archive.
var root := ""
var _zip: ZIPReader = null
var _zip_names: Dictionary = {}


## Raison du refus d'un chemin relatif, ou "" s'il est sûr.
static func unsafe_path_reason(path: String) -> String:
	if path.is_empty():
		return "chemin vide"
	if path.length() > 1024:
		return "chemin de plus de 1024 caractères"
	if path.begins_with("/"):
		return "chemin absolu"
	for i in path.length():
		var code := path.unicode_at(i)
		if code < 32 or code == 127 or FORBIDDEN_CHARS.contains(path[i]):
			return "caractère interdit (\\ : * ? \" < > | ou caractère de contrôle)"
	for segment in path.split("/", true):
		if segment == "":
			return "segment vide"
		if segment == "." or segment == "..":
			return "segment « %s »" % segment
		if segment.ends_with(".") or segment.ends_with(" "):
			return "segment terminé par un point ou une espace"
	return ""


## Vrai pour une URL absolue (schéma d'au moins deux lettres : « C: » n'en est pas une).
static func is_absolute_url(uri: String) -> bool:
	if uri.length() < 3:
		return false
	var colon := uri.find(":")
	if colon < 2:
		return false
	for i in colon:
		var c := uri[i]
		var letter := (c >= "a" and c <= "z") or (c >= "A" and c <= "Z")
		if i == 0 and not letter:
			return false
		if not (letter or (c >= "0" and c <= "9") or c == "+" or c == "." or c == "-"):
			return false
	return true


static func looks_like_zip(path: String) -> bool:
	var f := FileAccess.open(path, FileAccess.READ)
	if f == null or f.get_length() < 4:
		return false
	var head := f.get_buffer(4)
	return head[0] == 0x50 and head[1] == 0x4B and head[2] == 0x03 and head[3] == 0x04


## Ouvre `path` : archive `.tlw`/`.zip`, fichier world.json, ou dossier qui le contient.
func open(path: String, ctx) -> bool:
	var p := path.strip_edges().replace("\\", "/")
	if p.is_empty():
		return ctx.fail("package.missing_file", "aucun chemin de paquet fourni")
	if DirAccess.dir_exists_absolute(p):
		kind = "dir"
		root = p.trim_suffix("/")
		if not FileAccess.file_exists(root.path_join(C.MANIFEST_NAME)):
			return ctx.fail("package.missing_file", "« %s » ne contient pas de %s" % [root, C.MANIFEST_NAME], C.MANIFEST_NAME)
		return true
	if not FileAccess.file_exists(p):
		return ctx.fail("package.missing_file", "paquet introuvable : « %s »" % p)
	if p.get_file() == C.MANIFEST_NAME:
		kind = "dir"
		root = p.get_base_dir()
		return true
	if not looks_like_zip(p):
		return ctx.fail("zip.invalid", "« %s » n'est ni un dossier, ni un world.json, ni une archive zip (signature absente)" % p)
	_zip = ZIPReader.new()
	var err := _zip.open(p)
	if err != OK:
		_zip = null
		return ctx.fail("zip.invalid", "archive illisible « %s » (%s)" % [p, error_string(err)])
	kind = "zip"
	root = p
	for name in _zip.get_files():
		var key := String(name)
		if key.ends_with("/"):
			continue
		var reason := unsafe_path_reason(key)
		if reason != "":
			return ctx.fail("package.bad_path", "entrée d'archive refusée « %s » : %s" % [key, reason], key)
		var folded := key.to_lower()
		if _zip_names.has(folded):
			return ctx.fail("package.bad_path", "entrée en double (à la casse près) : « %s »" % key, key)
		_zip_names[folded] = key
	return true


func close() -> void:
	if _zip != null:
		_zip.close()
		_zip = null


func has(rel: String) -> bool:
	if unsafe_path_reason(rel) != "":
		return false
	if kind == "zip":
		return _zip_names.get(rel.to_lower(), "") == rel
	return FileAccess.file_exists(root.path_join(rel))


## Octets du fichier `rel`. Échec (`package.bad_path` / `package.missing_file`) consigné dans `ctx`.
func read(rel: String, ctx, what: String) -> PackedByteArray:
	var reason := unsafe_path_reason(rel)
	if reason != "":
		ctx.fail("package.bad_path", "chemin refusé « %s » : %s" % [rel, reason], rel)
		return PackedByteArray()
	if not has(rel):
		ctx.fail("package.missing_file", "%s : fichier « %s » absent du paquet" % [what, rel], rel)
		return PackedByteArray()
	if kind == "zip":
		return _zip.read_file(rel)
	var bytes := FileAccess.get_file_as_bytes(root.path_join(rel))
	var err := FileAccess.get_open_error()
	if err != OK:
		ctx.fail("package.missing_file", "%s : lecture impossible de « %s » (%s)" % [what, rel, error_string(err)], rel)
	return bytes


func describe() -> String:
	return ("archive " if kind == "zip" else "dossier ") + root


## SHA-256 hexadécimal (minuscules) d'un tampon.
static func sha256_hex(bytes: PackedByteArray) -> String:
	if bytes.is_empty():
		return C.SHA256_EMPTY
	var h := HashingContext.new()
	h.start(HashingContext.HASH_SHA256)
	h.update(bytes)
	return h.finish().hex_encode()
