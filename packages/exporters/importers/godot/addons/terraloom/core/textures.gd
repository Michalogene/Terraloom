@tool
extends RefCounted
## Décodage des images du paquet et création des textures Godot.
##
## Les cartes de mélange (poids) et les ORM sont des DONNÉES : jamais de conversion sRGB, jamais
## de compression avec perte pour les poids. Les couleurs de base et d'émission sont sRGB
## (convention de MaterialDef) : Godot les linéarise à l'échantillonnage (`source_color`).
## Les cartes normales suivent la convention OpenGL (+Y), celle de Godot.

## Rôle d'une image : choisit la source de compression et interdit la compression des poids.
enum Kind { COLOR, NORMAL, DATA, WEIGHTS }

var ctx
var compress := true
var _warned_compress := false


func _init(p_ctx) -> void:
	ctx = p_ctx
	compress = bool(ctx.opt("materiaux/compression_vram"))


## Format reconnu par sa signature (pas par l'extension, qu'un CDN peut omettre).
static func sniff(bytes: PackedByteArray) -> String:
	if bytes.size() >= 8 and bytes[0] == 0x89 and bytes[1] == 0x50 and bytes[2] == 0x4E and bytes[3] == 0x47:
		return "png"
	if bytes.size() >= 3 and bytes[0] == 0xFF and bytes[1] == 0xD8 and bytes[2] == 0xFF:
		return "jpg"
	if bytes.size() >= 12 and bytes.slice(0, 4).get_string_from_ascii() == "RIFF" and bytes.slice(8, 12).get_string_from_ascii() == "WEBP":
		return "webp"
	if bytes.size() >= 12 and bytes[0] == 0xAB and bytes[1] == 0x4B and bytes[2] == 0x54 and bytes[3] == 0x58:
		return "ktx"
	if bytes.size() >= 4 and bytes.slice(0, 4).get_string_from_ascii() == "DDS ":
		return "dds"
	if bytes.size() >= 2 and bytes[0] == 0x42 and bytes[1] == 0x4D:
		return "bmp"
	return ""


## Image décodée, ou null (raison dans l'avertissement renvoyé par `last_error`).
var last_error := ""


func decode(bytes: PackedByteArray, what: String) -> Image:
	last_error = ""
	var img := Image.new()
	var err := ERR_FILE_UNRECOGNIZED
	match sniff(bytes):
		"png":
			err = img.load_png_from_buffer(bytes)
		"jpg":
			err = img.load_jpg_from_buffer(bytes)
		"webp":
			err = img.load_webp_from_buffer(bytes)
		"ktx":
			err = img.load_ktx_from_buffer(bytes)
		"dds":
			err = img.load_dds_from_buffer(bytes)
		"bmp":
			err = img.load_bmp_from_buffer(bytes)
	if err != OK or img.is_empty():
		last_error = "%s : image illisible (%s)" % [what, error_string(err)]
		return null
	return img


## Texture prête pour un matériau : mipmaps, puis compression VRAM si demandée (jamais pour
## les poids). Une compression impossible (plateforme, format) laisse l'image non compressée.
func make_texture(img: Image, kind: int) -> Texture2D:
	return ImageTexture.create_from_image(prepare_image(img, kind))


## Image prête pour le GPU (voir `make_texture`) : copie décompressée, convertie, mipmaps, compressée.
## `format` force le format avant compression (-1 : RGBA8 ou RGB8 selon la source) ; `size` > 0 la
## redimensionne au carré (les calques d'un Texture2DArray ont tous la même taille et le même format) ;
## `vram` à false la garde non compressée (cartes de hauteur : 8 bits exacts, petites).
func prepare_image(img: Image, kind: int, format := -1, size := 0, vram := true) -> Image:
	var image := img.duplicate() as Image
	if image.is_compressed():
		image.decompress()
	if kind == Kind.WEIGHTS:
		if image.get_format() != Image.FORMAT_RGBA8:
			image.convert(Image.FORMAT_RGBA8)
		return image
	if format >= 0:
		if image.get_format() != format:
			image.convert(format)
	elif image.get_format() != Image.FORMAT_RGBA8 and image.get_format() != Image.FORMAT_RGB8:
		image.convert(Image.FORMAT_RGBA8)
	if size > 0 and (image.get_width() != size or image.get_height() != size):
		image.resize(size, size, Image.INTERPOLATE_LANCZOS)
	image.generate_mipmaps(kind == Kind.NORMAL)
	if compress and vram:
		_compress(image, kind)
	return image


## Famille de compression VRAM à utiliser, ou -1 si le moteur de rendu n'en lit aucune.
##
## Les textures sont créées à l'exécution : c'est ce que le GPU sait échantillonner qui compte
## (`RenderingServer.has_os_feature`), pas les réglages d'import du projet. Ceux-ci
## (`rendering/textures/vram_compression/import_*`) valent `false` dans un projet neuf : s'y fier
## laissait toutes les textures en RGBA8 sans le dire. Ils ne servent qu'à départager quand le
## GPU lit les deux familles. En headless (`--import`, tests), le serveur factice annonce S3TC :
## la scène importée garde des textures prêtes pour un poste de bureau.
static func compress_mode() -> int:
	var s3tc := RenderingServer.has_os_feature("s3tc")
	var etc2 := RenderingServer.has_os_feature("etc2")
	var want_s3tc := bool(ProjectSettings.get_setting("rendering/textures/vram_compression/import_s3tc_bptc", false))
	var want_etc2 := bool(ProjectSettings.get_setting("rendering/textures/vram_compression/import_etc2_astc", false))
	if s3tc and (want_s3tc or not want_etc2 or not etc2):
		return Image.COMPRESS_S3TC
	if etc2:
		return Image.COMPRESS_ETC2
	return -1


func _compress(image: Image, kind: int) -> void:
	var picked := compress_mode()
	if picked < 0:
		if not _warned_compress:
			_warned_compress = true
			ctx.warn("texture.uncompressed", "aucune compression VRAM lue par ce GPU (ni S3TC ni ETC2) : textures gardées non compressées")
		return
	var mode := picked as Image.CompressMode
	var source := Image.COMPRESS_SOURCE_GENERIC
	if kind == Kind.COLOR:
		source = Image.COMPRESS_SOURCE_SRGB
	elif kind == Kind.NORMAL:
		source = Image.COMPRESS_SOURCE_NORMAL
	var err := image.compress(mode, source)
	if err != OK and not _warned_compress:
		_warned_compress = true
		ctx.warn("texture.uncompressed", "compression VRAM impossible (%s) : textures gardées non compressées" % error_string(err))


## Image unie (repli d'une couche de terrain sans carte), au format et à la taille donnés.
static func solid(size: int, color: Color) -> Image:
	var img := Image.create_empty(size, size, false, Image.FORMAT_RGBA8)
	img.fill(color)
	return img
