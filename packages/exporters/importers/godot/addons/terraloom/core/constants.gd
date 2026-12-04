@tool
extends RefCounted
## Constantes du format World Package (miroir de packages/contracts/src/package.ts et world.ts).
## Vérifiées contre les contrats par packages/exporters/test/godot.test.ts.

const IMPORTER_NAME := "terraloom-godot-importer"
const IMPORTER_VERSION := "0.5.0"

const FORMAT := "terraloom.world"
const FORMAT_VERSION := "2.3"
## Versions lisibles : une version mineure n'ajoute que des champs facultatifs (2.1 : couvert de sol ; 2.2 : masques du relief ;
## 2.3 : état de surface par instance).
const READABLE_FORMAT_VERSIONS: Array[String] = ["2.0", "2.1", "2.2", "2.3"]
const MANIFEST_NAME := "world.json"
## Version majeure des contrats acceptée (CONTRACTS_VERSION "2.x.y").
const CONTRACTS_MAJOR := 2

const INSTANCE_LAYOUT := "TRS_F32_10"
## Flottants par instance : position(3) + quaternion xyzw(4) + échelle(3).
const INSTANCE_STRIDE := 10
const INSTANCE_LAYERS: Array[String] = ["building", "vegetation", "rock", "prop", "infrastructure"]
const COLLISION_TYPES: Array[String] = ["none", "box", "capsule", "convex", "trimesh"]
const HEIGHTMAP_ENCODING := "r16-le"
const R16_MAX := 65535
const MAX_TERRAIN_LAYERS := 8
const MATERIAL_MAPS: Array[String] = ["baseColor", "normal", "orm", "height", "emissive", "opacity"]
## Cartes facultatives (contrats 2.2.0) : absentes d'un manifeste plus ancien.
const OPTIONAL_MATERIAL_MAPS: Array[String] = ["opacity"]
## Canaux du couvert de sol, dans l'ordre RGBA de terrain/cover_0.png (COVER_CHANNELS).
const COVER_CHANNELS: Array[String] = ["grass", "fern", "debris", "moss"]
const COVER_MAX_DENSITY_PER_M2 := 64
## Masques du relief (format 2.2), dans l'ordre de TERRAIN_MASK_CHANNELS ; terrain/masks_N.png porte les canaux 4N..4N+3.
const TERRAIN_MASK_CHANNELS: Array[String] = ["flow", "wetness", "sediment", "scree", "slope", "curvature", "rock", "bank"]
## Codage des masques (TERRAIN_MASK_ENCODING) : rive mouillée jusqu'à 8 m de l'eau libre.
const MASK_BANK_FADE_M := 8
const ALPHA_MODES: Array[String] = ["opaque", "mask"]
const UV_MODES: Array[String] = ["metric", "atlas"]
const PROXY_PRIMITIVES: Array[String] = ["box", "cylinder", "cone", "sphere", "prism"]
const IMPOSTER_KINDS: Array[String] = ["billboard"]
## Bornes de AssetImposterSchema (packages/contracts/src/catalog.ts).
const IMPOSTER_MAX_VIEWS := 32
const IMPOSTER_MIN_FRAME_PX := 16
const IMPOSTER_MAX_FRAME_PX := 2048
const MAX_PROXIES := 8

const SKY_MODELS: Array[String] = ["physical", "gradient"]
const TONEMAPPERS: Array[String] = ["aces", "agx", "neutral"]
const LOCAL_LIGHT_TYPES: Array[String] = ["point", "spot"]
const ROAD_NODE_KINDS: Array[String] = ["junction", "settlement", "poi", "map_edge"]

## SHA-256 du contenu vide (HashingContext refuse un tampon vide).
const SHA256_EMPTY := "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

## Groupes posés sur les nœuds de gameplay (persistants dans la scène).
const GROUP_SPAWN := "terraloom_spawn_point"
const GROUP_OBJECTIVE := "terraloom_objective"
const GROUP_POI := "terraloom_poi"
const GROUP_SETTLEMENT := "terraloom_settlement"
