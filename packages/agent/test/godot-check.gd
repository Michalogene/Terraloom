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
	var tex: Variant = (chunk.mesh.surface_get_material(0) as ShaderMaterial).get_shader_parameter("albedo_0")
	var width := (tex as Texture2D).get_width() if tex is Texture2D else 0
	var ground := tex is Texture2D and (tex as Texture2D).get_image() != null and width in [512, 1024, 2048, 4096]
	print("IMPOSTERS=", imposters, " FOLIAGE=", foliage, " GROUND=", ground, " GROUND_PX=", width)
	s.free()
	quit(0)
