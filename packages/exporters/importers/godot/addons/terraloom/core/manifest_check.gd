@tool
extends RefCounted
## Contrôle structurel de world.json : tout ce que l'importeur lit est vérifié (type, bornes,
## références croisées) avant la moindre construction, avec le chemin exact du champ fautif.
## C'est le sous-ensemble de `WorldPackageManifestSchema` (contrats) dont dépend l'import ;
## le paquet entier est validé par le schéma Zod à l'export et à la relecture TypeScript.

const C = preload("constants.gd")
const Source = preload("package_source.gd")

var _ctx


func _bad(path: String, message: String) -> bool:
	return _ctx.fail("package.bad_manifest", "%s : %s" % [path, message], path)


func _is_num(v: Variant) -> bool:
	return (typeof(v) == TYPE_FLOAT or typeof(v) == TYPE_INT) and is_finite(float(v))


func _num(o: Dictionary, key: String, path: String, lo: float = -INF, hi: float = INF) -> bool:
	var v: Variant = o.get(key)
	if not _is_num(v):
		return _bad(path + "." + key, "nombre fini attendu")
	if float(v) < lo or float(v) > hi:
		return _bad(path + "." + key, "valeur %s hors de [%s, %s]" % [v, lo, hi])
	return true


func _num_or_null(o: Dictionary, key: String, path: String) -> bool:
	if not o.has(key):
		return _bad(path + "." + key, "champ manquant (nombre ou null attendu)")
	return o[key] == null or _num(o, key, path)


func _int(o: Dictionary, key: String, path: String, lo: float = -INF, hi: float = INF) -> bool:
	if not _num(o, key, path, lo, hi):
		return false
	var f := float(o[key])
	if f != floorf(f):
		return _bad(path + "." + key, "entier attendu (reçu %s)" % o[key])
	return true


func _str(o: Dictionary, key: String, path: String, non_empty: bool = true) -> bool:
	var v: Variant = o.get(key)
	if typeof(v) != TYPE_STRING:
		return _bad(path + "." + key, "chaîne attendue")
	if non_empty and String(v).is_empty():
		return _bad(path + "." + key, "chaîne vide")
	return true


func _str_or_null(o: Dictionary, key: String, path: String) -> bool:
	if not o.has(key):
		return _bad(path + "." + key, "champ manquant (chaîne ou null attendue)")
	return o[key] == null or _str(o, key, path)


func _slug(o: Dictionary, key: String, path: String) -> bool:
	if not _str(o, key, path):
		return false
	var s := String(o[key])
	if s.length() < 2 or s.length() > 96:
		return _bad(path + "." + key, "slug de 2 à 96 caractères attendu")
	var prev_sep := true
	for i in s.length():
		var c := s[i]
		var alnum := (c >= "a" and c <= "z") or (c >= "0" and c <= "9")
		var sep := c == "." or c == "_" or c == "-"
		if not (alnum or sep) or (sep and prev_sep):
			return _bad(path + "." + key, "slug invalide « %s » (minuscules, chiffres, . _ -)" % s)
		prev_sep = sep
	if prev_sep:
		return _bad(path + "." + key, "slug invalide « %s »" % s)
	return true


func _bool(o: Dictionary, key: String, path: String) -> bool:
	if typeof(o.get(key)) != TYPE_BOOL:
		return _bad(path + "." + key, "booléen attendu")
	return true


func _obj(o: Variant, path: String) -> bool:
	if typeof(o) != TYPE_DICTIONARY:
		return _bad(path, "objet attendu")
	return true


func _arr(o: Dictionary, key: String, path: String) -> bool:
	if typeof(o.get(key)) != TYPE_ARRAY:
		return _bad(path + "." + key, "tableau attendu")
	return true


func _tuple(v: Variant, n: int, path: String, lo: float = -INF, hi: float = INF) -> bool:
	if typeof(v) != TYPE_ARRAY or (v as Array).size() != n:
		return _bad(path, "tableau de %d nombres attendu" % n)
	for i in n:
		if not _is_num(v[i]) or float(v[i]) < lo or float(v[i]) > hi:
			return _bad("%s[%d]" % [path, i], "nombre fini dans [%s, %s] attendu" % [lo, hi])
	return true


func _enum(o: Dictionary, key: String, path: String, allowed: Array) -> bool:
	if not _str(o, key, path):
		return false
	if not allowed.has(String(o[key])):
		return _bad(path + "." + key, "« %s » inconnu (attendu : %s)" % [o[key], ", ".join(PackedStringArray(allowed))])
	return true


func _sha(o: Dictionary, key: String, path: String) -> bool:
	if not o.has(key):
		return _bad(path + "." + key, "champ manquant (SHA-256 ou null)")
	if o[key] == null:
		return true
	if typeof(o[key]) != TYPE_STRING:
		return _bad(path + "." + key, "SHA-256 hexadécimal attendu")
	var s := String(o[key])
	if s.length() != 64:
		return _bad(path + "." + key, "SHA-256 de 64 caractères attendu")
	for i in 64:
		var c := s[i]
		if not ((c >= "0" and c <= "9") or (c >= "a" and c <= "f")):
			return _bad(path + "." + key, "SHA-256 hexadécimal minuscule attendu")
	return true


func _aabb(v: Variant, path: String) -> bool:
	if not _obj(v, path):
		return false
	if not (_tuple(v.get("min"), 3, path + ".min") and _tuple(v.get("max"), 3, path + ".max")):
		return false
	for i in 3:
		if float(v.min[i]) > float(v.max[i]):
			return _bad(path, "min[%d] > max[%d]" % [i, i])
	return true


func _relative_or_url(o: Dictionary, key: String, path: String) -> bool:
	if not _str(o, key, path):
		return false
	var uri := String(o[key])
	if Source.is_absolute_url(uri):
		return true
	var reason := Source.unsafe_path_reason(uri)
	if reason != "":
		return _ctx.fail("package.bad_path", "%s.%s : chemin refusé « %s » : %s" % [path, key, uri, reason], path + "." + key)
	return true


## Vrai si le manifeste est utilisable ; sinon l'erreur est consignée dans `ctx`.
func check(m: Variant, ctx) -> bool:
	_ctx = ctx
	if not _obj(m, "(racine)"):
		return false
	if m.get("format") != C.FORMAT:
		return _bad("format", "« %s » attendu (reçu « %s »)" % [C.FORMAT, m.get("format")])
	if not C.READABLE_FORMAT_VERSIONS.has(m.get("formatVersion")):
		return _ctx.fail("package.unsupported_version", "formatVersion « %s » non pris en charge (cet importeur lit « %s »)" % [m.get("formatVersion"), ", ".join(C.READABLE_FORMAT_VERSIONS)], "formatVersion")
	if not _str(m, "contractsVersion", "(racine)"):
		return false
	var major := String(m.contractsVersion).get_slice(".", 0)
	if not major.is_valid_int() or int(major) != C.CONTRACTS_MAJOR:
		return _ctx.fail("package.unsupported_version", "contrats %s : cet importeur lit les contrats %d.x" % [m.contractsVersion, C.CONTRACTS_MAJOR], "contractsVersion")
	if not (_obj(m.get("generator"), "generator") and _str(m.generator, "name", "generator") and _str(m.generator, "version", "generator")):
		return false
	var space: Variant = m.get("space")
	if not _obj(space, "space"):
		return false
	if space.get("handedness") != "right" or space.get("up") != "+Y" or space.get("north") != "-Z" or space.get("unit") != "meter":
		return _bad("space", "espace canonique attendu (main droite, +Y, Nord −Z, mètres)")
	return _check_world(m) and _check_buffers(m) and _check_terrain(m) and _check_materials(m) and _check_assets(m) \
		and _check_cover(m) and _check_masks(m) and _check_batches(m) and _check_water(m) and _check_roads(m) and _check_places(m) and _check_lighting(m) and _check_gameplay(m)


func _check_world(m: Dictionary) -> bool:
	var w: Variant = m.get("world")
	return _obj(w, "world") and _slug(w, "id", "world") and _str(w, "title", "world", false) and _int(w, "seed", "world", 0, 4294967295.0) \
		and _num(w, "sizeM", "world", 1e-6) and _num(w, "chunkSizeM", "world", 1e-6) and _num(w, "minY", "world") and _num(w, "maxY", "world") \
		and _int(w, "totalInstances", "world", 0)


func _check_buffers(m: Dictionary) -> bool:
	if not _arr(m, "buffers", "(racine)"):
		return false
	var seen := {}
	for i in m.buffers.size():
		var b: Variant = m.buffers[i]
		var p := "buffers[%d]" % i
		if not (_obj(b, p) and _slug(b, "id", p) and _str(b, "uri", p) and _int(b, "byteLength", p, 0) and _sha(b, "sha256", p)):
			return false
		var reason := Source.unsafe_path_reason(String(b.uri))
		if reason != "":
			return _ctx.fail("package.bad_path", "%s.uri : chemin refusé « %s » : %s" % [p, b.uri, reason], p + ".uri")
		if seen.has(b.id):
			return _bad(p + ".id", "id de tampon en double « %s »" % b.id)
		seen[b.id] = true
	return true


func _check_terrain(m: Dictionary) -> bool:
	var t: Variant = m.get("terrain")
	var p := "terrain"
	if not (_obj(t, p) and _int(t, "resolution", p, 3, 16385) and _num(t, "sizeM", p, 1e-6) and _num(t, "minHeightM", p) and _num(t, "maxHeightM", p) \
		and _num_or_null(t, "seaLevelM", p) and _int(t, "splatResolution", p, 2, 32768)):
		return false
	if not (float(t.maxHeightM) > float(t.minHeightM)):
		return _bad(p + ".maxHeightM", "doit dépasser minHeightM")
	if not (_obj(t.get("heightmap"), p + ".heightmap") and _str(t.heightmap, "uri", p + ".heightmap")):
		return false
	if t.heightmap.get("encoding") != C.HEIGHTMAP_ENCODING:
		return _bad(p + ".heightmap.encoding", "« %s » attendu" % C.HEIGHTMAP_ENCODING)
	if not _arr(t, "layers", p):
		return false
	var n: int = t.layers.size()
	if n < 1 or n > C.MAX_TERRAIN_LAYERS:
		return _bad(p + ".layers", "%d couches (1 à %d attendues)" % [n, C.MAX_TERRAIN_LAYERS])
	for i in n:
		var l: Variant = t.layers[i]
		var lp := "%s.layers[%d]" % [p, i]
		if not (_obj(l, lp) and _slug(l, "materialId", lp) and _num(l, "tilingM", lp, 1e-6)):
			return false
	if not _arr(t, "splatmaps", p):
		return false
	var covered := []
	covered.resize(n)
	covered.fill(0)
	for i in t.splatmaps.size():
		var s: Variant = t.splatmaps[i]
		var sp := "%s.splatmaps[%d]" % [p, i]
		if not (_obj(s, sp) and _str(s, "uri", sp) and _arr(s, "layerIndices", sp)):
			return false
		if s.layerIndices.size() > 4:
			return _bad(sp + ".layerIndices", "4 couches au plus par image")
		for c in s.layerIndices.size():
			var k: Variant = s.layerIndices[c]
			if not _is_num(k) or float(k) != floorf(float(k)) or int(k) < 0 or int(k) >= n:
				return _bad("%s.layerIndices[%d]" % [sp, c], "indice de couche dans [0, %d] attendu" % (n - 1))
			covered[int(k)] += 1
	for k in n:
		if covered[k] != 1:
			return _bad(p + ".splatmaps", "la couche %d apparaît dans %d carte(s) de mélange (exactement 1 attendue)" % [k, covered[k]])
	return true


## Couvert de sol (format 2.1, facultatif) : canaux connus et uniques, assets du paquet, placement.
func _check_cover(m: Dictionary) -> bool:
	var c: Variant = m.terrain.get("cover")
	if c == null:
		return true
	var p := "terrain.cover"
	if not (_obj(c, p) and _str(c, "uri", p) and _int(c, "resolution", p, 2, 32768) and _arr(c, "layers", p)):
		return false
	if c.layers.size() > C.COVER_CHANNELS.size():
		return _bad(p + ".layers", "%d couches au plus" % C.COVER_CHANNELS.size())
	var ids := {}
	for asset in m.assets:
		ids[String(asset.id)] = true
	var seen := {}
	for i in c.layers.size():
		var l: Variant = c.layers[i]
		var lp := "%s.layers[%d]" % [p, i]
		if not (_obj(l, lp) and _enum(l, "channel", lp, C.COVER_CHANNELS) and _num(l, "densityPerM2", lp, 1e-9, C.COVER_MAX_DENSITY_PER_M2) and _arr(l, "assets", lp)):
			return false
		if seen.has(l.channel):
			return _bad(lp + ".channel", "canal « %s » en double" % l.channel)
		seen[l.channel] = true
		if l.assets.is_empty() or l.assets.size() > 4:
			return _bad(lp + ".assets", "1 à 4 assets attendus")
		for j in l.assets.size():
			var a: Variant = l.assets[j]
			var ap := "%s.assets[%d]" % [lp, j]
			if not (_obj(a, ap) and _slug(a, "id", ap) and _tuple(a.get("scaleRange"), 2, ap + ".scaleRange", 0) and _num(a, "alignToSlope", ap, 0, 1) and _num(a, "sinkDepthM", ap, 0)):
				return false
			if not ids.has(String(a.id)):
				return _bad(ap + ".id", "asset « %s » absent de assets" % a.id)
	return true


## Masques du relief (format 2.2, facultatifs) : grille de la carte de hauteur, chaque canal exactement une fois.
func _check_masks(m: Dictionary) -> bool:
	var k: Variant = m.terrain.get("masks")
	if k == null:
		return true
	var p := "terrain.masks"
	if not (_obj(k, p) and _int(k, "resolution", p, 2, 32768) and _arr(k, "maps", p)):
		return false
	if int(k.resolution) != int(m.terrain.resolution):
		return _bad(p + ".resolution", "masques de %d², %d² attendus (grille de la carte de hauteur)" % [int(k.resolution), int(m.terrain.resolution)])
	if k.maps.is_empty() or k.maps.size() > 2:
		return _bad(p + ".maps", "1 ou 2 images attendues")
	var seen := {}
	for i in k.maps.size():
		var map: Variant = k.maps[i]
		var mp := "%s.maps[%d]" % [p, i]
		if not (_obj(map, mp) and _str(map, "uri", mp) and _arr(map, "channels", mp)):
			return false
		if map.channels.is_empty() or map.channels.size() > 4:
			return _bad(mp + ".channels", "1 à 4 canaux attendus")
		for ch in map.channels:
			if not C.TERRAIN_MASK_CHANNELS.has(ch):
				return _bad(mp + ".channels", "canal de masque inconnu « %s »" % ch)
			if seen.has(ch):
				return _bad(mp + ".channels", "canal « %s » en double" % ch)
			seen[ch] = true
	return true


func _check_materials(m: Dictionary) -> bool:
	if not _arr(m, "materials", "(racine)"):
		return false
	for i in m.materials.size():
		var d: Variant = m.materials[i]
		var p := "materials[%d]" % i
		if not (_obj(d, p) and _slug(d, "id", p) and _slug(d, "pbrClass", p) and _num(d, "tilingM", p, 1e-6) and _obj(d.get("maps"), p + ".maps")):
			return false
		for key in C.MATERIAL_MAPS:
			if not d.maps.has(key):
				if C.OPTIONAL_MATERIAL_MAPS.has(key):
					continue
				return _bad("%s.maps.%s" % [p, key], "champ manquant (URI ou null)")
			if d.maps[key] != null and not _relative_or_url(d.maps, key, p + ".maps"):
				return false
		var f: Variant = d.get("fallback")
		if not (_obj(f, p + ".fallback") and _tuple(f.get("baseColor"), 3, p + ".fallback.baseColor", 0, 1) \
			and _num(f, "roughness", p + ".fallback", 0, 1) and _num(f, "metallic", p + ".fallback", 0, 1)):
			return false
		if not (_enum(d, "alphaMode", p, C.ALPHA_MODES) and _num(d, "alphaCutoff", p, 0, 1) and _bool(d, "doubleSided", p) \
			and _num(d, "translucency", p, 0, 1)):
			return false
	return true


func _imposter_map(v: Variant, path: String) -> bool:
	return _obj(v, path) and _relative_or_url(v, "uri", path) and _sha(v, "sha256", path)


func _check_imposter(a: Dictionary, p: String) -> bool:
	if not a.has("imposter"):
		return _bad(p + ".imposter", "champ manquant (imposteur ou null)")
	var im: Variant = a.imposter
	if im == null:
		return true
	var ip := p + ".imposter"
	if not (_obj(im, ip) and _enum(im, "kind", ip, C.IMPOSTER_KINDS) and _int(im, "views", ip, 1, C.IMPOSTER_MAX_VIEWS) \
		and _int(im, "columns", ip, 1, C.IMPOSTER_MAX_VIEWS) \
		and _int(im, "framePx", ip, C.IMPOSTER_MIN_FRAME_PX, C.IMPOSTER_MAX_FRAME_PX) and _tuple(im.get("sizeM"), 2, ip + ".sizeM", 1e-6) \
		and _num(im, "minScreenHeight", ip, 0, 1) and _imposter_map(im.get("baseColor"), ip + ".baseColor")):
		return false
	if not im.has("normal"):
		return _bad(ip + ".normal", "champ manquant (carte ou null)")
	return im.normal == null or _imposter_map(im.normal, ip + ".normal")


func _check_proxy(a: Dictionary, p: String) -> bool:
	if not _arr(a, "proxy", p):
		return false
	if a.proxy.size() > C.MAX_PROXIES:
		return _bad(p + ".proxy", "%d formes (au plus %d)" % [a.proxy.size(), C.MAX_PROXIES])
	for k in a.proxy.size():
		var s: Variant = a.proxy[k]
		var sp := "%s.proxy[%d]" % [p, k]
		if not (_obj(s, sp) and _enum(s, "primitive", sp, C.PROXY_PRIMITIVES) and _tuple(s.get("size"), 3, sp + ".size", 0) \
			and _tuple(s.get("offset"), 3, sp + ".offset") and _tuple(s.get("color"), 3, sp + ".color", 0, 1)):
			return false
	return true


func _check_assets(m: Dictionary) -> bool:
	if not _arr(m, "assets", "(racine)"):
		return false
	for i in m.assets.size():
		var a: Variant = m.assets[i]
		var p := "assets[%d]" % i
		if not (_obj(a, p) and _slug(a, "id", p) and _arr(a, "lods", p) and _aabb(a.get("bounds"), p + ".bounds") and _bool(a, "castShadows", p) \
			and _arr(a, "materialBindings", p)):
			return false
		for l in a.lods.size():
			var lod: Variant = a.lods[l]
			var lp := "%s.lods[%d]" % [p, l]
			if not (_obj(lod, lp) and _int(lod, "level", lp, 0) and _relative_or_url(lod, "uri", lp) and _int(lod, "triangles", lp, 0) \
				and _num(lod, "minScreenHeight", lp, 0, 1) and _sha(lod, "sha256", lp)):
				return false
		var col: Variant = a.get("collision")
		if not (_obj(col, p + ".collision") and _enum(col, "type", p + ".collision", C.COLLISION_TYPES)):
			return false
		if not col.has("uri"):
			return _bad(p + ".collision.uri", "champ manquant (URI ou null)")
		if col.uri != null and not _relative_or_url(col, "uri", p + ".collision"):
			return false
		for b in a.materialBindings.size():
			var mb: Variant = a.materialBindings[b]
			var bp := "%s.materialBindings[%d]" % [p, b]
			if not (_obj(mb, bp) and _slug(mb, "slot", bp) and _slug(mb, "materialId", bp) and _enum(mb, "uvMode", bp, C.UV_MODES)):
				return false
		if not (_check_imposter(a, p) and _check_proxy(a, p)):
			return false
	return true


func _check_batches(m: Dictionary) -> bool:
	if not _arr(m, "instanceBatches", "(racine)"):
		return false
	var buffers := {}
	for b in m.buffers:
		buffers[b.id] = b
	var total := 0
	for i in m.instanceBatches.size():
		var b: Variant = m.instanceBatches[i]
		var p := "instanceBatches[%d]" % i
		if not (_obj(b, p) and _int(b, "assetIndex", p, 0, m.assets.size() - 1) and _tuple(b.get("chunk"), 2, p + ".chunk") \
			and _enum(b, "layer", p, C.INSTANCE_LAYERS) and _int(b, "count", p, 1) and _slug(b, "buffer", p) and _int(b, "byteOffset", p, 0) \
			and _aabb(b.get("bounds"), p + ".bounds") and _bool(b, "castShadows", p) and _bool(b, "collision", p)):
			return false
		if b.get("layout") != C.INSTANCE_LAYOUT:
			return _bad(p + ".layout", "« %s » attendu" % C.INSTANCE_LAYOUT)
		if not buffers.has(b.buffer):
			return _bad(p + ".buffer", "tampon « %s » non déclaré" % b.buffer)
		var length := int(buffers[b.buffer].byteLength)
		var transform_bytes := int(b.count) * C.INSTANCE_STRIDE * 4
		if int(b.byteOffset) % 4 != 0 or int(b.byteOffset) + transform_bytes > length:
			return _ctx.fail("package.bad_buffer", "%s : transforms [%d, +%d[ hors du tampon « %s » (%d octets) ou non alignés" % [p, b.byteOffset, transform_bytes, b.buffer, length], p)
		if not b.has("tintsByteOffset"):
			return _bad(p + ".tintsByteOffset", "champ manquant (entier ou null)")
		if b.tintsByteOffset != null:
			if not _int(b, "tintsByteOffset", p, 0):
				return false
			if int(b.tintsByteOffset) + int(b.count) * 4 > length:
				return _ctx.fail("package.bad_buffer", "%s : teintes hors du tampon « %s »" % [p, b.buffer], p)
		# état de surface par instance (format 2.3, facultatif)
		if b.get("surfaceByteOffset") != null:
			if not _int(b, "surfaceByteOffset", p, 0):
				return false
			if int(b.surfaceByteOffset) + int(b.count) * 4 > length:
				return _ctx.fail("package.bad_buffer", "%s : état de surface hors du tampon « %s »" % [p, b.buffer], p)
		total += int(b.count)
	if total != int(m.world.totalInstances):
		return _bad("world.totalInstances", "%d instances dans les lots, %d annoncées" % [total, m.world.totalInstances])
	return true


func _points(v: Variant, path: String, dims: int, min_count: int) -> bool:
	if typeof(v) != TYPE_ARRAY or (v as Array).size() < min_count:
		return _bad(path, "au moins %d points attendus" % min_count)
	for i in v.size():
		if not _tuple(v[i], dims, "%s[%d]" % [path, i]):
			return false
	return true


func _check_water(m: Dictionary) -> bool:
	var w: Variant = m.get("water")
	if not (_obj(w, "water") and _num_or_null(w, "seaLevelM", "water") and _arr(w, "rivers", "water") and _arr(w, "lakes", "water")):
		return false
	for i in w.rivers.size():
		var r: Variant = w.rivers[i]
		var p := "water.rivers[%d]" % i
		if not (_obj(r, p) and _slug(r, "id", p) and _num(r, "widthM", p, 1e-6) and _points(r.get("points"), p + ".points", 3, 2)):
			return false
	for i in w.lakes.size():
		var l: Variant = w.lakes[i]
		var p := "water.lakes[%d]" % i
		if not (_obj(l, p) and _slug(l, "id", p) and _num(l, "surfaceLevelM", p) and _points(l.get("polygon"), p + ".polygon", 2, 3)):
			return false
	return true


func _check_roads(m: Dictionary) -> bool:
	var r: Variant = m.get("roads")
	if not (_obj(r, "roads") and _arr(r, "nodes", "roads") and _arr(r, "segments", "roads")):
		return false
	for i in r.nodes.size():
		var n: Variant = r.nodes[i]
		var p := "roads.nodes[%d]" % i
		if not (_obj(n, p) and _slug(n, "id", p) and _enum(n, "kind", p, C.ROAD_NODE_KINDS) and _tuple(n.get("position"), 3, p + ".position")):
			return false
	for i in r.segments.size():
		var s: Variant = r.segments[i]
		var p := "roads.segments[%d]" % i
		if not (_obj(s, p) and _slug(s, "id", p) and _slug(s, "from", p) and _slug(s, "to", p) and _str(s, "roadClass", p) and _num(s, "widthM", p, 1e-6) \
			and _points(s.get("points"), p + ".points", 3, 2) and _slug(s, "materialId", p) and _bool(s, "isBridge", p)):
			return false
	return true


func _check_places(m: Dictionary) -> bool:
	if not (_arr(m, "settlements", "(racine)") and _arr(m, "pois", "(racine)")):
		return false
	for i in m.settlements.size():
		var s: Variant = m.settlements[i]
		var p := "settlements[%d]" % i
		if not (_obj(s, p) and _slug(s, "id", p) and _str(s, "title", p, false) and _str(s, "kind", p) and _tuple(s.get("center"), 3, p + ".center") \
			and _num(s, "radiusM", p, 1e-6) and _points(s.get("boundary"), p + ".boundary", 2, 3) and _int(s, "buildingCount", p, 0)):
			return false
	for i in m.pois.size():
		var o: Variant = m.pois[i]
		var p := "pois[%d]" % i
		if not (_obj(o, p) and _slug(o, "id", p) and _str(o, "title", p, false) and _slug(o, "assetId", p) and _tuple(o.get("position"), 3, p + ".position")):
			return false
	return true


func _check_lighting(m: Dictionary) -> bool:
	var l: Variant = m.get("lighting")
	if not _obj(l, "lighting"):
		return false
	var s: Variant = l.get("sun")
	var p := "lighting.sun"
	if not (_obj(s, p) and _tuple(s.get("direction"), 3, p + ".direction") and _num(s, "illuminanceLux", p, 0) and _num(s, "colorTemperatureK", p, 1e-6) \
		and _tuple(s.get("color"), 3, p + ".color", 0, 1) and _num(s, "angularDiameterDeg", p, 1e-6) and _bool(s, "castShadows", p)):
		return false
	var dir := Vector3(s.direction[0], s.direction[1], s.direction[2])
	if absf(dir.length() - 1.0) > 1e-3:
		return _bad(p + ".direction", "vecteur unitaire attendu (norme %s)" % dir.length())
	var sky: Variant = l.get("sky")
	p = "lighting.sky"
	if not (_obj(sky, p) and _enum(sky, "model", p, C.SKY_MODELS) and _num(sky, "turbidity", p, 1, 12) and _tuple(sky.get("groundAlbedo"), 3, p + ".groundAlbedo", 0, 1) \
		and _tuple(sky.get("zenithColor"), 3, p + ".zenithColor", 0, 1) and _tuple(sky.get("horizonColor"), 3, p + ".horizonColor", 0, 1) and _num(sky, "illuminanceLux", p, 0)):
		return false
	var fog: Variant = l.get("fog")
	p = "lighting.fog"
	if not (_obj(fog, p) and _bool(fog, "enabled", p) and _tuple(fog.get("color"), 3, p + ".color", 0, 1) and _num(fog, "density", p, 0) and _num(fog, "heightFalloff", p, 0)):
		return false
	if not (_obj(l.get("exposure"), "lighting.exposure") and _num(l.exposure, "ev100", "lighting.exposure")):
		return false
	var post: Variant = l.get("postprocess")
	if not (_obj(post, "lighting.postprocess") and _enum(post, "tonemapper", "lighting.postprocess", C.TONEMAPPERS) and _num(post, "bloomIntensity", "lighting.postprocess", 0, 1)):
		return false
	var sh: Variant = l.get("shadows")
	if not (_obj(sh, "lighting.shadows") and _num(sh, "maxDistanceM", "lighting.shadows", 1e-6) and _int(sh, "cascades", "lighting.shadows", 1, 4)):
		return false
	if not _arr(l, "localLights", "lighting"):
		return false
	for i in l.localLights.size():
		var ll: Variant = l.localLights[i]
		p = "lighting.localLights[%d]" % i
		if not (_obj(ll, p) and _enum(ll, "type", p, C.LOCAL_LIGHT_TYPES) and _tuple(ll.get("position"), 3, p + ".position") and _tuple(ll.get("color"), 3, p + ".color", 0, 1) \
			and _num(ll, "lumens", p, 0) and _num(ll, "rangeM", p, 1e-6) and _bool(ll, "castShadows", p)):
			return false
		if ll.type == "spot":
			if not (_tuple(ll.get("direction"), 3, p + ".direction") and _num(ll, "spotAngleDeg", p, 1, 179)):
				return false
	return true


func _check_gameplay(m: Dictionary) -> bool:
	var g: Variant = m.get("gameplay")
	if not (_obj(g, "gameplay") and _arr(g, "spawnPoints", "gameplay") and _arr(g, "objectives", "gameplay")):
		return false
	for i in g.spawnPoints.size():
		var s: Variant = g.spawnPoints[i]
		var p := "gameplay.spawnPoints[%d]" % i
		if not (_obj(s, p) and _slug(s, "id", p) and _tuple(s.get("position"), 3, p + ".position") and _num(s, "yawDeg", p)):
			return false
	for i in g.objectives.size():
		var o: Variant = g.objectives[i]
		var p := "gameplay.objectives[%d]" % i
		if not (_obj(o, p) and _slug(o, "id", p) and _str(o, "title", p, false) and _tuple(o.get("position"), 3, p + ".position")):
			return false
	return true
