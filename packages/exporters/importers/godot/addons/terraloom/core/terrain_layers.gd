@tool
extends Node
## TerrainLayers — tableaux de textures des couches du terrain (lot R2), construits au chargement.
##
## Le shader du terrain lit ses couches dans quatre Texture2DArray (couleur, normale, ORM, hauteur), un
## calque par couche. Un Texture2DArray ne s'enregistre pas dans une scène importée sans affichage
## (le serveur de rendu factice ne garde pas ses images) : ce nœud garde donc les IMAGES, prêtes
## (même taille, mipmaps, compression VRAM), et crée les tableaux à son entrée dans l'arbre, dans
## l'éditeur comme en jeu. Sans serveur de rendu réel (headless), il ne fait rien.

## Matériau du terrain (partagé par tous les chunks).
@export var material: ShaderMaterial
@export var albedo: Array[Image] = []
@export var normal: Array[Image] = []
@export var orm: Array[Image] = []
@export var height: Array[Image] = []

const PARAMS := ["albedo_array", "normal_array", "orm_array", "height_array"]


func _ready() -> void:
	apply()


## Crée les tableaux et les pose sur le matériau ; renvoie le nombre de tableaux posés.
func apply() -> int:
	if material == null or DisplayServer.get_name() == "headless":
		return 0
	var done := 0
	var sets := [albedo, normal, orm, height]
	for i in sets.size():
		var images: Array = sets[i]
		if images.is_empty():
			continue
		var arr := Texture2DArray.new()
		if arr.create_from_images(images) != OK:
			push_warning("Terraloom : tableau de textures « %s » non créé (tailles ou formats différents)" % PARAMS[i])
			continue
		material.set_shader_parameter(PARAMS[i], arr)
		done += 1
	return done
