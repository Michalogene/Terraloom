"""Constantes du format World Package (miroir de packages/contracts/src/package.ts et world.ts)
et de l'espace d'Unreal.

Vérifiées contre les contrats par packages/exporters/test/unreal.test.ts : ne pas reformuler les
déclarations (une par ligne, ``NOM = valeur`` : chaîne, entier, flottant ou tuple de chaînes).
"""

IMPORTER_NAME = "terraloom-unreal-importer"
IMPORTER_VERSION = "0.2.0"

FORMAT = "terraloom.world"
FORMAT_VERSION = "2.3"
# Versions lisibles : une version mineure n'ajoute que des champs facultatifs (2.1 : couvert de sol, ignoré ici).
READABLE_FORMAT_VERSIONS = ("2.0", "2.1", "2.2", "2.3")
MANIFEST_NAME = "world.json"
# Version majeure des contrats acceptée (CONTRACTS_VERSION « 2.x.y »).
CONTRACTS_MAJOR = 2

INSTANCE_LAYOUT = "TRS_F32_10"
# Flottants par instance : position(3) + quaternion xyzw(4) + échelle(3).
INSTANCE_STRIDE = 10
INSTANCE_LAYERS = ("building", "vegetation", "rock", "prop", "infrastructure")
COLLISION_TYPES = ("none", "box", "capsule", "convex", "trimesh")
HEIGHTMAP_ENCODING = "r16-le"
R16_MAX = 65535
MAX_TERRAIN_LAYERS = 8
MATERIAL_MAPS = ("baseColor", "normal", "orm", "height", "emissive", "opacity")
# Cartes facultatives (contrats 2.2.0) : absentes d'un manifeste plus ancien.
OPTIONAL_MATERIAL_MAPS = ("opacity",)
ALPHA_MODES = ("opaque", "mask")
UV_MODES = ("metric", "atlas")
PROXY_PRIMITIVES = ("box", "cylinder", "cone", "sphere", "prism")
IMPOSTER_KINDS = ("billboard",)
# Bornes d'AssetImposterSchema (packages/contracts/src/catalog.ts).
IMPOSTER_MAX_VIEWS = 32
IMPOSTER_MIN_FRAME_PX = 16
IMPOSTER_MAX_FRAME_PX = 2048
MAX_PROXIES = 8

SKY_MODELS = ("physical", "gradient")
TONEMAPPERS = ("aces", "agx", "neutral")
LOCAL_LIGHT_TYPES = ("point", "spot")
ROAD_NODE_KINDS = ("junction", "settlement", "poi", "map_edge")

# SHA-256 du contenu vide.
SHA256_EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

# Espace d'Unreal : centimètres (1 m = 100 unités).
UNREAL_UNITS_PER_METER = 100
# Version d'Unreal Engine visée (Python 3.9 jusqu'à 5.3, 3.11 ensuite).
MIN_UNREAL_VERSION = "5.3"
# Version minimale du Python embarqué (Unreal 5.3).
MIN_PYTHON = (3, 9)

# Landscape : côté = composants × sections par composant × quads par section + 1.
LANDSCAPE_QUADS_PER_SECTION = (7, 15, 31, 63, 127, 255)
LANDSCAPE_SECTIONS_PER_COMPONENT = (1, 2)
LANDSCAPE_MAX_COMPONENTS = 32
# Côté maximal retenu (255 quads × 32 composants + 1, limite de l'outil Landscape d'Unreal).
LANDSCAPE_MAX_SIDE = 8161
# Valeur 16 bits d'une hauteur nulle du Landscape (h_cm = (v − 32768) × échelle Z / 128).
LANDSCAPE_HEIGHT_ZERO = 32768

# Demi-hauteur de la capsule d'un PlayerStart (cm) : le point d'apparition est relevé d'autant.
PLAYER_START_HALF_HEIGHT_CM = 92.0
