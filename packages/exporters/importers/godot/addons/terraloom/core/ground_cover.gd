@tool
extends Node3D
## TerraloomGroundCover — couvert de sol 3D (lot 3B), posé à l'exécution autour de la caméra.
##
## Le paquet ne contient que des DENSITÉS (`terrain/cover_0.png`, un canal par type de couvert) :
## ce nœud pose les individus dans un anneau de tuiles carrées (`tile_m`) autour de la caméra
## active, jusqu'à `radius_m`. Chaque tuile tire ses individus par un hachage entier de
## (graine, tuile, canal, rang) : la même tuile donne toujours les mêmes individus, où que l'on
## arrive. Les tuiles qui sortent de l'anneau sont rendues au pool et réutilisées (mémoire
## bornée par le nombre de tuiles de l'anneau).
##
## Construction étalée : en jeu, les nouvelles tuiles (les plus proches d'abord) sont construites
## sous un budget de `build_budget_ms` par image ; une tuile commencée reprend à l'image suivante
## là où elle s'était arrêtée (couche, rang) et n'apparaît qu'une fois complète. Le résultat ne
## dépend pas du découpage : mêmes individus, dans le même ordre. Quand la tuile de la caméra
## n'est pas construite (premier affichage, téléportation), tout l'anneau l'est sur-le-champ ;
## `fill_now` fait de même sur appel (captures, tests).
##
## Un `MultiMeshInstance3D` par (tuile, asset), sans ombre portée, au shader du couvert
## (shaders/ground_cover.gdshader) : vent, rétroéclairage, teinte par zone et par individu,
## éclaircissement puis disparition avec la distance (rang par individu, INSTANCE_CUSTOM.r).
## Rien n'est posé dans l'éditeur (pas de caméra de jeu) ni enregistré dans la scène : les
## tuiles sont recréées à chaque exécution.

## Côté du monde (m), graine, densités (RGBA8 : canal k = COVER_CHANNELS[k]) et hauteurs.
@export var size_m := 0.0
@export var world_seed := 0
@export var density: Image
@export var heights := PackedFloat32Array()
@export var height_resolution := 0
## Couches : { channel, index (canal 0..3), density_per_m2, assets: [{ id, mesh, scale_min,
## scale_max, align, sink }] }.
@export var layers: Array = []
@export var radius_m := 72.0
@export var tile_m := 16.0
## Multiplicateur de densité (option d'import `couvert/densite`).
@export var density_scale := 1.0
## Temps de construction des tuiles accordé par image en jeu (ms).
@export var build_budget_ms := 2.0

const MASK32 := 0xFFFFFFFF

var _bytes := PackedByteArray()
var _res := 0
var _active := {}
var _pool := {}
var _queue: Array[Vector2i] = []
## Tuile en cours de construction ({} : aucune), voir `_begin`.
var _job := {}
var _last_tile := Vector2i(2147483647, 2147483647)
var _ready_data := false


func _ready() -> void:
	_prepare()


func _prepare() -> void:
	if _ready_data or density == null:
		return
	var img := density
	if img.get_format() != Image.FORMAT_RGBA8:
		img = img.duplicate() as Image
		img.convert(Image.FORMAT_RGBA8)
	_bytes = img.get_data()
	_res = img.get_width()
	_ready_data = true


func _process(_delta: float) -> void:
	if Engine.is_editor_hint():
		return
	var cam := get_viewport().get_camera_3d()
	if cam == null:
		return
	var pos := to_local(cam.global_position)
	var under := Vector2i(floori(pos.x / tile_m), floori(pos.z / tile_m))
	update_around(pos, build_budget_ms if _active.has(under) else -1.0)


## Met l'anneau à jour autour de `local_pos` et construit ses tuiles pendant au plus `budget_ms`
## (< 0 : toutes, tout de suite). Le budget est vérifié tous les 32 individus.
func update_around(local_pos: Vector3, budget_ms: float) -> void:
	_prepare()
	if not _ready_data or radius_m <= 0.0:
		return
	var tile := Vector2i(floori(local_pos.x / tile_m), floori(local_pos.z / tile_m))
	if tile != _last_tile:
		_last_tile = tile
		_retarget(local_pos)
	var deadline := -1 if budget_ms < 0.0 else Time.get_ticks_usec() + int(budget_ms * 1000.0)
	while true:
		if _job.is_empty():
			if _queue.is_empty():
				return
			var t: Vector2i = _queue.pop_front()
			if _active.has(t):
				continue
			_job = _begin(t)
		if not _advance(_job, deadline):
			return
		var nodes: Array = _job.nodes
		for n in nodes:
			(n as MultiMeshInstance3D).visible = true
		_active[_job.t] = nodes
		_job = {}
		if deadline >= 0 and Time.get_ticks_usec() >= deadline:
			return


## Construit toutes les tuiles de l'anneau autour de `local_pos` (captures, tests).
func fill_now(local_pos: Vector3) -> void:
	_last_tile = Vector2i(2147483647, 2147483647)
	update_around(local_pos, -1)


func _retarget(pos: Vector3) -> void:
	var r := int(ceil(radius_m / tile_m)) + 1
	var center := Vector2i(floori(pos.x / tile_m), floori(pos.z / tile_m))
	var wanted := {}
	var order: Array = []
	for dz in range(-r, r + 1):
		for dx in range(-r, r + 1):
			var t := center + Vector2i(dx, dz)
			var d := _tile_distance(t, pos)
			if d <= radius_m:
				wanted[t] = true
				order.append([d, t])
	for t in _active.keys():
		if not wanted.has(t):
			_release(_active[t])
			_active.erase(t)
	if not _job.is_empty() and not wanted.has(_job.t):
		_release(_job.nodes)
		_job = {}
	order.sort_custom(func(a, b): return a[0] < b[0] or (a[0] == b[0] and (a[1].y < b[1].y or (a[1].y == b[1].y and a[1].x < b[1].x))))
	_queue.clear()
	for e in order:
		if not _active.has(e[1]) and (_job.is_empty() or e[1] != _job.t):
			_queue.append(e[1])


func _tile_distance(t: Vector2i, pos: Vector3) -> float:
	var x0 := float(t.x) * tile_m
	var z0 := float(t.y) * tile_m
	var dx := maxf(maxf(x0 - pos.x, 0.0), pos.x - (x0 + tile_m))
	var dz := maxf(maxf(z0 - pos.z, 0.0), pos.z - (z0 + tile_m))
	return sqrt(dx * dx + dz * dz)


func _release(nodes: Array) -> void:
	for n in nodes:
		var mmi: MultiMeshInstance3D = n
		mmi.visible = false
		mmi.multimesh.instance_count = 0
		var key := String(mmi.get_meta("cover_key"))
		if not _pool.has(key):
			_pool[key] = []
		_pool[key].append(mmi)


func _acquire(key: String, mesh: Mesh) -> MultiMeshInstance3D:
	if _pool.has(key) and not _pool[key].is_empty():
		var reused: MultiMeshInstance3D = _pool[key].pop_back()
		reused.visible = true
		return reused
	var mm := MultiMesh.new()
	mm.transform_format = MultiMesh.TRANSFORM_3D
	mm.use_custom_data = true
	mm.mesh = mesh
	var node := MultiMeshInstance3D.new()
	node.multimesh = mm
	node.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	node.set_meta("cover_key", key)
	add_child(node)
	return node


# ---------- tirage déterministe ----------

static func _mix(x: int) -> int:
	x = x & MASK32
	x ^= x >> 16
	x = (x * 0x7feb352d) & MASK32
	x ^= x >> 15
	x = (x * 0x846ca68b) & MASK32
	x ^= x >> 16
	return x


static func _unit(h: int) -> float:
	return float(h) / 4294967296.0


## Densité 0..255 du canal `k` en (x, z) monde, bilinéaire sur les centres de texels.
func _density_at(x: float, z: float, k: int) -> float:
	var half := size_m * 0.5
	var gx := clampf((x + half) / size_m * _res - 0.5, 0.0, float(_res - 1))
	var gz := clampf((z + half) / size_m * _res - 0.5, 0.0, float(_res - 1))
	var c0 := mini(int(gx), _res - 2)
	var r0 := mini(int(gz), _res - 2)
	var u := gx - c0
	var v := gz - r0
	var i := (r0 * _res + c0) * 4 + k
	var a := float(_bytes[i])
	var b := float(_bytes[i + 4])
	var c := float(_bytes[i + _res * 4])
	var d := float(_bytes[i + _res * 4 + 4])
	return (a * (1.0 - u) + b * u) * (1.0 - v) + (c * (1.0 - u) + d * u) * v


## Densité maximale (0..255) du canal `k` sur les texels d'une tuile (et leur voisinage).
func _tile_max(x0: float, z0: float, k: int) -> int:
	var half := size_m * 0.5
	var c0 := clampi(int(floor((x0 + half) / size_m * _res)) - 1, 0, _res - 1)
	var c1 := clampi(int(floor((x0 + tile_m + half) / size_m * _res)) + 1, 0, _res - 1)
	var r0 := clampi(int(floor((z0 + half) / size_m * _res)) - 1, 0, _res - 1)
	var r1 := clampi(int(floor((z0 + tile_m + half) / size_m * _res)) + 1, 0, _res - 1)
	var m := 0
	for r in range(r0, r1 + 1):
		var base := (r * _res) * 4 + k
		for c in range(c0, c1 + 1):
			m = maxi(m, _bytes[base + c * 4])
	return m


func _height_at(x: float, z: float) -> float:
	var n := height_resolution
	var spacing := size_m / float(n - 1)
	var half := size_m * 0.5
	var gx := clampf((x + half) / spacing, 0.0, float(n - 1))
	var gz := clampf((z + half) / spacing, 0.0, float(n - 1))
	var c0 := mini(int(gx), n - 2)
	var r0 := mini(int(gz), n - 2)
	var u := gx - c0
	var v := gz - r0
	var i := r0 * n + c0
	return (heights[i] * (1.0 - u) + heights[i + 1] * u) * (1.0 - v) + (heights[i + n] * (1.0 - u) + heights[i + n + 1] * u) * v


func _normal_at(x: float, z: float) -> Vector3:
	var e := size_m / float(height_resolution - 1)
	var dx := _height_at(x + e, z) - _height_at(x - e, z)
	var dz := _height_at(x, z + e) - _height_at(x, z - e)
	return Vector3(-dx, 2.0 * e, -dz).normalized()


## Tuile à construire : couche `li` en cours (`count` < 0 : pas encore ouverte), rang `i`, et les
## nœuds des couches déjà posées (cachés jusqu'à la fin de la tuile).
func _begin(t: Vector2i) -> Dictionary:
	var x0 := float(t.x) * tile_m
	var z0 := float(t.y) * tile_m
	var half := size_m * 0.5
	var outside := x0 + tile_m <= -half or z0 + tile_m <= -half or x0 >= half or z0 >= half
	return {"t": t, "x0": x0, "z0": z0, "li": layers.size() if outside else 0, "count": -1, "i": 0, "nodes": []}


## Avance la tuile : true quand elle est complète, false si `deadline` (µs, < 0 : aucune) est passé.
func _advance(job: Dictionary, deadline: int) -> bool:
	while int(job.li) < layers.size():
		if int(job.count) < 0 and not _open_layer(job):
			job.li = int(job.li) + 1
			continue
		if not _place(job, deadline):
			return false
		_close_layer(job)
		job.li = int(job.li) + 1
		job.count = -1
	return true


## Ouvre la couche `li` de la tuile : nombre d'individus tiré, tampons par asset. false si vide.
func _open_layer(job: Dictionary) -> bool:
	var layer: Dictionary = layers[int(job.li)]
	var k := int(layer.index)
	var assets: Array = layer.assets
	if assets.is_empty():
		return false
	var t: Vector2i = job.t
	var m := _tile_max(float(job.x0), float(job.z0), k)
	if m == 0:
		return false
	var h := _mix(world_seed ^ 0x9e3779b9)
	h = _mix(h ^ (t.x & MASK32))
	h = _mix(h ^ ((t.y * 0x632be5ab) & MASK32))
	h = _mix(h ^ (k * 0x85ebca6b))
	var expected := float(layer.density_per_m2) * density_scale * (float(m) / 255.0) * tile_m * tile_m
	var count := int(floor(expected))
	if _unit(_mix(h ^ 0x27d4eb2f)) < expected - float(count):
		count += 1
	var per_asset: Array = []
	for _a in assets:
		per_asset.append(PackedFloat32Array())
	job.k = k
	job.m = m
	job.h = h
	job.count = count
	job.i = 0
	job.per_asset = per_asset
	return true


## Tire les individus de la couche ouverte, du rang `i` au dernier ; false si `deadline` est passé.
func _place(job: Dictionary, deadline: int) -> bool:
	var layer: Dictionary = layers[int(job.li)]
	var assets: Array = layer.assets
	var per_asset: Array = job.per_asset
	var k := int(job.k)
	var m := int(job.m)
	var h := int(job.h)
	var count := int(job.count)
	var x0 := float(job.x0)
	var z0 := float(job.z0)
	var half := size_m * 0.5
	var first := int(job.i)
	for i in range(first, count):
		if deadline >= 0 and i > first and (i - first) % 32 == 0 and Time.get_ticks_usec() >= deadline:
			job.i = i
			return false
		var s := _mix(h ^ ((i * 0x9e3779b1) & MASK32))
		var u := _unit(s)
		s = _mix(s + 1)
		var v := _unit(s)
		s = _mix(s + 1)
		var accept := _unit(s)
		s = _mix(s + 1)
		var x := x0 + u * tile_m
		var z := z0 + v * tile_m
		if absf(x) >= half - 0.5 or absf(z) >= half - 0.5:
			continue
		if accept * float(m) >= _density_at(x, z, k):
			continue
		var pick := int(_unit(s) * assets.size()) % assets.size()
		s = _mix(s + 1)
		var a: Dictionary = assets[pick]
		var yaw := _unit(s) * TAU
		s = _mix(s + 1)
		var sc := lerpf(float(a.scale_min), float(a.scale_max), _unit(s))
		s = _mix(s + 1)
		var rank := _unit(s)
		s = _mix(s + 1)
		var tint := _unit(s)
		s = _mix(s + 1)
		var phase := _unit(s)
		var b3 := Basis(Vector3.UP, yaw).scaled(Vector3(sc, sc, sc))
		var align := float(a.align)
		if align > 0.0:
			var n := Vector3.UP.lerp(_normal_at(x, z), align).normalized()
			if n.dot(Vector3.UP) < 0.9999:
				b3 = Basis(Quaternion(Vector3.UP, n)) * b3
		var y := _height_at(x, z) - float(a.sink) * sc
		# Le tampon est sorti du tableau le temps de l'ajout : seul détenteur, il n'est pas recopié
		# (copie à l'écriture des tableaux compacts), sans quoi chaque ajout recopierait tout.
		var buf: PackedFloat32Array = per_asset[pick]
		per_asset[pick] = PackedFloat32Array()
		buf.append_array(PackedFloat32Array([b3.x.x, b3.y.x, b3.z.x, x, b3.x.y, b3.y.y, b3.z.y, y, b3.x.z, b3.y.z, b3.z.z, z, rank, tint, phase, 0.0]))
		per_asset[pick] = buf
	job.i = count
	return true


## Couche terminée : un MultiMeshInstance3D par asset posé, caché jusqu'à la fin de la tuile.
func _close_layer(job: Dictionary) -> void:
	var layer: Dictionary = layers[int(job.li)]
	var assets: Array = layer.assets
	var per_asset: Array = job.per_asset
	var nodes: Array = job.nodes
	for j in assets.size():
		var buf: PackedFloat32Array = per_asset[j]
		var n_inst := buf.size() >> 4
		if n_inst == 0:
			continue
		var a: Dictionary = assets[j]
		var mmi := _acquire("%d|%s" % [int(job.k), a.id], a.mesh)
		mmi.visible = false
		mmi.multimesh.instance_count = n_inst
		mmi.multimesh.buffer = buf
		nodes.append(mmi)
	job.erase("per_asset")


## Relevé : tuiles actives, individus posés, mémoire des tampons d'instances et des données.
func stats() -> Dictionary:
	var instances := 0
	var nodes := 0
	for t in _active:
		for mmi in _active[t]:
			instances += (mmi as MultiMeshInstance3D).multimesh.instance_count
			nodes += 1
	var pooled := 0
	for key in _pool:
		pooled += _pool[key].size()
	return {
		"tiles": _active.size(),
		"queued": _queue.size() + (0 if _job.is_empty() else 1),
		"instances": instances,
		"multimeshes": nodes,
		"pooled": pooled,
		"instance_buffer_bytes": instances * 16 * 4,
		"data_bytes": _bytes.size() + heights.size() * 4,
	}
