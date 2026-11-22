@tool
extends RefCounted
## Résolution des URI du manifeste : fichier du paquet (chemin relatif), fichier local
## (`file://`) ou URL distante http(s) téléchargée une fois puis mise en cache, par SHA-256
## quand le manifeste le donne (cache partagé entre toutes les cartes, ARCHITECTURE.md §5).
## Une empreinte annoncée est TOUJOURS contrôlée : un fichier non conforme n'est jamais utilisé.

const Source = preload("package_source.gd")

const MAX_REDIRECTS := 5
const USER_AGENT := "TerraloomGodotImporter/0.1"

var source
var ctx
var allow_downloads := true
var cache_dir := "user://terraloom_cache"
var timeout_s := 30.0
## Statistiques (rapport d'import) : fichiers lus dans le paquet, en cache, téléchargés.
var stats := {"package": 0, "cache": 0, "downloaded": 0, "failed": 0}
var _memo := {}
var last_error := ""


func _init(p_source, p_ctx) -> void:
	source = p_source
	ctx = p_ctx
	allow_downloads = bool(ctx.opt("telechargement/autorise"))
	cache_dir = String(ctx.opt("telechargement/cache"))
	timeout_s = float(ctx.opt("telechargement/delai_s"))


## Octets désignés par `uri`, ou tableau vide (raison dans `last_error`) : l'appelant décide si
## l'absence est bloquante (tampon) ou se rattrape (LOD -> boîte englobante, texture -> couleur).
func fetch(uri: String, expected_sha256: Variant, what: String) -> PackedByteArray:
	last_error = ""
	var key := uri + "|" + str(expected_sha256)
	if _memo.has(key):
		return _memo[key]
	var bytes := PackedByteArray()
	if not Source.is_absolute_url(uri):
		var reason := Source.unsafe_path_reason(uri)
		if reason != "":
			last_error = "chemin refusé « %s » : %s" % [uri, reason]
		elif not source.has(uri):
			last_error = "fichier « %s » absent du paquet" % uri
		else:
			bytes = source.read(uri, ctx, what)
			stats.package += 1
	elif uri.to_lower().begins_with("file://"):
		bytes = _read_file_url(uri)
	elif uri.to_lower().begins_with("http://") or uri.to_lower().begins_with("https://"):
		bytes = _cached_download(uri, expected_sha256)
	else:
		last_error = "schéma d'URL non pris en charge : « %s »" % uri
	if last_error == "" and expected_sha256 != null:
		var actual := Source.sha256_hex(bytes)
		if actual != String(expected_sha256):
			last_error = "SHA-256 %s, %s annoncé par le manifeste" % [actual, expected_sha256]
			bytes = PackedByteArray()
	if last_error != "":
		stats.failed += 1
		bytes = PackedByteArray()
	_memo[key] = bytes
	return bytes


func _read_file_url(uri: String) -> PackedByteArray:
	var path := uri.substr(7).uri_decode()
	# file:///C:/x -> C:/x (Windows) ; file:///home/x -> /home/x
	if path.length() > 3 and path[0] == "/" and path[2] == ":":
		path = path.substr(1)
	if not FileAccess.file_exists(path):
		last_error = "fichier local introuvable : « %s »" % path
		return PackedByteArray()
	return FileAccess.get_file_as_bytes(path)


func _cache_path(uri: String, expected_sha256: Variant) -> String:
	var key := String(expected_sha256) if expected_sha256 != null else "url-" + Source.sha256_hex(uri.to_utf8_buffer())
	var ext := uri.get_slice("?", 0).get_slice("#", 0).get_file().get_extension().to_lower()
	if ext.is_empty() or ext.length() > 8:
		ext = "bin"
	return cache_dir.path_join("%s.%s" % [key, ext])


func _cached_download(uri: String, expected_sha256: Variant) -> PackedByteArray:
	var cached := _cache_path(uri, expected_sha256)
	if FileAccess.file_exists(cached):
		var data := FileAccess.get_file_as_bytes(cached)
		if expected_sha256 == null or Source.sha256_hex(data) == String(expected_sha256):
			stats.cache += 1
			return data
	if not allow_downloads:
		last_error = "téléchargements désactivés (option telechargement/autorise) et « %s » absent du cache" % uri
		return PackedByteArray()
	var bytes := _http_get(uri)
	if last_error != "":
		return PackedByteArray()
	if expected_sha256 != null and Source.sha256_hex(bytes) != String(expected_sha256):
		last_error = "SHA-256 du téléchargement différent de celui annoncé (%s)" % uri
		return PackedByteArray()
	stats.downloaded += 1
	_store_in_cache(cached, bytes)
	return bytes


## Écriture atomique dans le cache (fichier temporaire puis renommage). Un cache impossible à
## écrire n'empêche pas l'import : le fichier sera simplement retéléchargé la prochaine fois.
func _store_in_cache(cached: String, bytes: PackedByteArray) -> void:
	if DirAccess.make_dir_recursive_absolute(cache_dir) != OK:
		ctx.warn("cache.unwritable", "cache « %s » impossible à créer" % cache_dir)
		return
	var tmp := cached + ".part"
	var f := FileAccess.open(tmp, FileAccess.WRITE)
	if f == null or not f.store_buffer(bytes):
		ctx.warn("cache.unwritable", "écriture impossible dans le cache : « %s »" % tmp)
		return
	f.close()
	if FileAccess.file_exists(cached):
		var _removed := DirAccess.remove_absolute(cached)
	if DirAccess.rename_absolute(tmp, cached) != OK:
		ctx.warn("cache.unwritable", "renommage impossible dans le cache : « %s »" % cached)


func _deadline_passed(deadline: int) -> bool:
	return Time.get_ticks_msec() > deadline


## GET bloquant (l'import est synchrone), redirections suivies, réponse 200 exigée.
func _http_get(url: String, redirects: int = 0) -> PackedByteArray:
	var scheme_end := url.find("://")
	var scheme := url.substr(0, scheme_end).to_lower()
	var rest := url.substr(scheme_end + 3)
	var slash := rest.find("/")
	var authority := rest if slash < 0 else rest.substr(0, slash)
	var path := "/" if slash < 0 else rest.substr(slash)
	var host := authority
	var port := 443 if scheme == "https" else 80
	var colon := authority.rfind(":")
	if colon > 0 and authority.substr(colon + 1).is_valid_int():
		host = authority.substr(0, colon)
		port = int(authority.substr(colon + 1))
	var client := HTTPClient.new()
	var tls: TLSOptions = TLSOptions.client() if scheme == "https" else null
	var err := client.connect_to_host(host, port, tls)
	if err != OK:
		last_error = "connexion impossible à %s:%d (%s)" % [host, port, error_string(err)]
		return PackedByteArray()
	var deadline := Time.get_ticks_msec() + int(timeout_s * 1000.0)
	while client.get_status() == HTTPClient.STATUS_CONNECTING or client.get_status() == HTTPClient.STATUS_RESOLVING:
		client.poll()
		if _deadline_passed(deadline):
			last_error = "délai dépassé à la connexion à %s" % host
			return PackedByteArray()
		OS.delay_msec(1)
	if client.get_status() != HTTPClient.STATUS_CONNECTED:
		last_error = "connexion refusée par %s:%d (état %d)" % [host, port, client.get_status()]
		return PackedByteArray()
	err = client.request(HTTPClient.METHOD_GET, path, ["User-Agent: " + USER_AGENT, "Accept: */*"])
	if err != OK:
		last_error = "requête impossible vers %s (%s)" % [url, error_string(err)]
		return PackedByteArray()
	while client.get_status() == HTTPClient.STATUS_REQUESTING:
		client.poll()
		if _deadline_passed(deadline):
			last_error = "délai dépassé en attente de %s" % url
			return PackedByteArray()
		OS.delay_msec(1)
	if not client.has_response():
		last_error = "aucune réponse de %s (état %d)" % [url, client.get_status()]
		return PackedByteArray()
	var code := client.get_response_code()
	var headers := client.get_response_headers_as_dictionary()
	if code in [301, 302, 303, 307, 308]:
		var location := ""
		for k in headers.keys():
			if String(k).to_lower() == "location":
				location = String(headers[k])
		client.close()
		if location.is_empty() or redirects >= MAX_REDIRECTS:
			last_error = "redirection invalide ou trop nombreuses depuis %s" % url
			return PackedByteArray()
		if location.begins_with("/"):
			location = "%s://%s%s" % [scheme, authority, location]
		if not (location.to_lower().begins_with("http://") or location.to_lower().begins_with("https://")):
			last_error = "redirection vers un schéma refusé : %s" % location
			return PackedByteArray()
		return _http_get(location, redirects + 1)
	var body := PackedByteArray()
	while client.get_status() == HTTPClient.STATUS_BODY:
		client.poll()
		var chunk := client.read_response_body_chunk()
		if chunk.is_empty():
			if _deadline_passed(deadline):
				last_error = "délai dépassé pendant le téléchargement de %s" % url
				return PackedByteArray()
			OS.delay_msec(1)
		else:
			body.append_array(chunk)
	client.close()
	if code != 200:
		last_error = "HTTP %d pour %s" % [code, url]
		return PackedByteArray()
	return body
