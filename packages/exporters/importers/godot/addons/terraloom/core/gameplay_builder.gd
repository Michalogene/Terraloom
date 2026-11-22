@tool
extends RefCounted
## Points d'apparition, objectifs, lieux (POI) et agglomérations -> `Marker3D` groupés.
##
## Lacet : rotation autour de +Y, sens trigonométrique vu du dessus, 0° = regard vers −Z (Nord)
## (`quatFromYawDeg` des contrats). C'est l'avant natif de Godot (−Z) : rotation.y = lacet.
## Les groupes (persistants) permettent au jeu de retrouver ces nœuds sans connaître la scène :
##   get_tree().get_nodes_in_group("terraloom_spawn_point")

const C = preload("constants.gd")


static func v3(a: Array) -> Vector3:
	return Vector3(float(a[0]), float(a[1]), float(a[2]))


static func _marker(id: String, position: Vector3, group: String) -> Marker3D:
	var m := Marker3D.new()
	m.name = id
	m.position = position
	m.add_to_group(group, true)
	m.set_meta("terraloom_id", id)
	return m


func build(manifest: Dictionary) -> Node3D:
	var root := Node3D.new()
	root.name = "Gameplay"
	var spawns := Node3D.new()
	spawns.name = "SpawnPoints"
	for s in manifest.gameplay.spawnPoints:
		var m := _marker(String(s.id), v3(s.position), C.GROUP_SPAWN)
		m.rotation = Vector3(0.0, deg_to_rad(float(s.yawDeg)), 0.0)
		m.set_meta("terraloom_yaw_deg", float(s.yawDeg))
		spawns.add_child(m)
	root.add_child(spawns)
	var objectives := Node3D.new()
	objectives.name = "Objectives"
	for o in manifest.gameplay.objectives:
		var m := _marker(String(o.id), v3(o.position), C.GROUP_OBJECTIVE)
		m.set_meta("terraloom_title", String(o.title))
		objectives.add_child(m)
	root.add_child(objectives)
	var pois := Node3D.new()
	pois.name = "Pois"
	for p in manifest.pois:
		var m := _marker(String(p.id), v3(p.position), C.GROUP_POI)
		m.set_meta("terraloom_title", String(p.title))
		m.set_meta("terraloom_asset", String(p.assetId))
		pois.add_child(m)
	root.add_child(pois)
	var settlements := Node3D.new()
	settlements.name = "Settlements"
	for s in manifest.settlements:
		var m := _marker(String(s.id), v3(s.center), C.GROUP_SETTLEMENT)
		var boundary := PackedVector2Array()
		for b in s.boundary:
			boundary.append(Vector2(float(b[0]), float(b[1])))
		m.set_meta("terraloom_title", String(s.title))
		m.set_meta("terraloom_kind", String(s.kind))
		m.set_meta("terraloom_style_kit", String(s.get("styleKitId", "")))
		m.set_meta("terraloom_radius_m", float(s.radiusM))
		m.set_meta("terraloom_boundary", boundary)
		m.set_meta("terraloom_building_count", int(s.buildingCount))
		settlements.add_child(m)
	root.add_child(settlements)
	return root
