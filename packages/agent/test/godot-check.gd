extends SceneTree
## Relit la scène d'ouverture construite par `build` (test « import réel » de build.test.ts) et
## résume ce que le rendu utilisera : monde, caméra, lots, imposteurs, feuillage et sol texturés
## (sol : aperçus N0 du socle, 512 px depuis le lot 3A, ou version complète N1 de 1K à 4K quand le
## build a pu la télécharger ou la trouver en cache (lot P1) ; modèles : N2 servis par un faux GitHub
## Releases quand `starter-catalog/n2/` est construit, sinon leur repli N0, sans imposteur).


func _init() -> void:
	var s: Node = (load("res://terraloom/petit-val.tscn") as PackedScene).instantiate()
	var lots := s.find_children("*", "MultiMeshInstance3D", true, false)
	print("TERRAIN=", s.has_node("World/Terrain"), " CAMERA=", s.has_node("Camera3D"), " LOTS=", lots.size())
	var imposters := 0
	var foliage := false
	for n in lots:
		if n.get_meta("terraloom_imposter", false):
			imposters += 1
		var mesh: Mesh = (n as MultiMeshInstance3D).multimesh.mesh
		for i in mesh.get_surface_count():
			var m := mesh.surface_get_material(i)
			if m is BaseMaterial3D and m.get_meta("terraloom_uv_mode", "") == "atlas":
				var b := m as BaseMaterial3D
				# UV « atlas » : feuillage (découpe alpha, double face) ou scan de modèle (opaque, lot 3C)
				foliage = foliage or (b.transparency == BaseMaterial3D.TRANSPARENCY_ALPHA_SCISSOR and b.cull_mode == BaseMaterial3D.CULL_DISABLED and b.albedo_texture != null)
	var chunk := s.get_node("World/Terrain").get_child(0) as MeshInstance3D
	# Lot R2 : calques des couches gardés par Terrain/TerrainLayers (Texture2DArray créés au chargement) ;
	# la couche 0 doit être un vrai scan (drapeau de carte), pas un calque uni de secours.
	var mat := chunk.mesh.surface_get_material(0) as ShaderMaterial
	var layers_node := s.get_node_or_null("World/Terrain/TerrainLayers")
	var maps: PackedVector4Array = mat.get_meta("terraloom_layer_maps", PackedVector4Array())
	var img: Image = (layers_node.albedo[0] as Image) if layers_node != null and not (layers_node.albedo as Array).is_empty() else null
	var width := img.get_width() if img != null else 0
	var ground := img != null and not img.is_empty() and not maps.is_empty() and maps[0].x > 0.5 and width in [512, 1024, 2048, 4096]
	print("IMPOSTERS=", imposters, " FOLIAGE=", foliage, " GROUND=", ground, " GROUND_PX=", width)
	s.free()
	quit(0)
