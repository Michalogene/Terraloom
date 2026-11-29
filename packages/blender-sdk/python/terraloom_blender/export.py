"""Export (ARCHITECTURE.md §2.2, étape 10) : GLB, ``AssetManifest`` — Python pur.

GLB (glTF 2.0 binaire), écrit directement depuis l'asset normalisé (repère de l'asset = repère
glTF : Y en haut, mètres, base en Y = 0, façade vers −Z) :
  - un nœud racine « asset » (aucune transformation) portant un maillage à une primitive par
    emplacement matériau, dans l'ordre des emplacements ;
  - attributs POSITION (avec min/max), NORMAL et TEXCOORD_0 ; sommets dupliqués seulement là où
    la normale ou l'UV diffère (arête vive, couture de carte UV) ; indices 16 ou 32 bits ;
  - un matériau par emplacement, nommé EXACTEMENT par sa classe PBR (``MaterialSlot.slot``), sans
    aucune texture : couleur de secours de la famille, double face si l'emplacement a des bords
    ouverts ; ``extras.terraloom.pbrClass`` et ``extras.terraloom.uvMode`` ; un emplacement en
    atlas (feuillage) est en ``alphaMode`` MASK (seuil ``ASSET_STANDARD.alphaCutoffDefault``) et
    double face ;
  - un nœud enfant « socket.<id> » par socket (translation, rotation [x, y, z, w]) avec le socket
    complet dans ``extras.terraloom.socket`` ;
  - UV métriques : 1 unité = 1 m de surface, V inversé à l'écriture (glTF a son origine en haut à
    gauche) ; l'assemblage applique l'échelle 1 / ``MaterialDef.tilingM``. UV d'atlas : [0, 1]²,
    écrites (u, 1 − v), sans répétition.
Les octets ne dépendent que de l'asset (ordre d'insertion fixe, aucune date) : deux exports du
même asset sur la même machine sont identiques.

Manifeste : les champs descriptifs viennent du descripteur d'asset (``--asset``, écrit par le CLI
du contributeur à partir de la tâche) ; tout le reste est mesuré : bornes, LOD (URI, triangles,
octets, SHA-256), collision, sockets, emplacements, profil de placement, proxys, recette.
"""

from __future__ import annotations

import json
import math
import struct
import sys
from array import array
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .generators.registry import validate_json_schema
from .lods import TINTABLE_FAMILIES, CollisionPlan, family_color, pbr_family
from .metrics import sha256_hex, tidy, tidy_vec
from .normalize import TriMesh, uv_mode
from .ops.core import Issue
from .validate import CATEGORIES, STANDARD

Vec3 = Tuple[float, float, float]

GLB_MAGIC = 0x46546C67
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942
ARRAY_BUFFER = 34962
ELEMENT_ARRAY_BUFFER = 34963
FLOAT = 5126
UNSIGNED_SHORT = 5123
UNSIGNED_INT = 5125

#: ``LicenseSchema`` des contrats : le contenu du catalogue est dans le domaine public.
LICENSES = ("CC0-1.0",)
SLUG_PATTERN = r"^[a-z0-9]+(?:[._-][a-z0-9]+)*$"


# =====================================================================================
# GLB
# =====================================================================================


def _f32(values: Sequence[float]) -> bytes:
    a = array("f", values)
    if sys.byteorder != "little":  # pragma: no cover - plateformes gros-boutistes
        a.byteswap()
    return a.tobytes()


def _uint(values: Sequence[int], wide: bool) -> bytes:
    a = array("I" if wide else "H", values)
    if a.itemsize != (4 if wide else 2):  # pragma: no cover - « I » de 8 octets sur une plateforme exotique
        a = array("L" if wide else "H", values)
    if sys.byteorder != "little":  # pragma: no cover
        a.byteswap()
    return a.tobytes()


def _round32(x: float) -> float:
    return struct.unpack("<f", struct.pack("<f", x))[0]


class _Builder:
    def __init__(self) -> None:
        self.bin = bytearray()
        self.views: List[Dict[str, Any]] = []
        self.accessors: List[Dict[str, Any]] = []

    def view(self, data: bytes, target: Optional[int]) -> int:
        while len(self.bin) % 4:
            self.bin.append(0)
        entry: Dict[str, Any] = {"buffer": 0, "byteOffset": len(self.bin), "byteLength": len(data)}
        if target is not None:
            entry["target"] = target
        self.bin.extend(data)
        self.views.append(entry)
        return len(self.views) - 1

    def accessor(self, view: int, component: int, count: int, kind: str, lo: Optional[List[float]] = None, hi: Optional[List[float]] = None) -> int:
        entry: Dict[str, Any] = {"bufferView": view, "componentType": component, "count": count, "type": kind}
        if lo is not None and hi is not None:
            entry["min"] = lo
            entry["max"] = hi
        self.accessors.append(entry)
        return len(self.accessors) - 1


def _pack_glb(doc: Dict[str, Any], binary: bytes) -> bytes:
    js = json.dumps(doc, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    js += b" " * ((4 - len(js) % 4) % 4)
    bn = bytes(binary) + b"\x00" * ((4 - len(binary) % 4) % 4)
    total = 12 + 8 + len(js) + (8 + len(bn) if bn else 0)
    out = struct.pack("<III", GLB_MAGIC, 2, total) + struct.pack("<II", len(js), CHUNK_JSON) + js
    if bn:
        out += struct.pack("<II", len(bn), CHUNK_BIN) + bn
    return out


def _socket_nodes(sockets: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    nodes = []
    for s in sockets:
        nodes.append(
            {
                "name": f"socket.{s['id']}",
                "translation": [float(c) for c in s["position"]],
                "rotation": [float(c) for c in s["rotation"]],
                "extras": {"terraloom": {"socket": s}},
            }
        )
    return nodes


def write_asset_glb(
    mesh: TriMesh,
    normals: Sequence[Tuple[Vec3, Vec3, Vec3]],
    uvs: Sequence[Tuple[Tuple[float, float], Tuple[float, float], Tuple[float, float]]],
    materials: Sequence[str],
    sockets: Sequence[Dict[str, Any]],
    extras: Dict[str, Any],
    uv_modes: Optional[Sequence[str]] = None,
) -> Tuple[bytes, Dict[str, int]]:
    """GLB d'un niveau de détail. Renvoie (octets, bilan : sommets et triangles exportés).

    ``uv_modes`` (un par emplacement) remplace le mode d'UV déduit de la classe PBR : un scan importé
    (``ingest``) garde ses UV d'origine, en atlas, quelle que soit sa famille. La découpe alpha reste
    réservée au feuillage."""
    key_index: Dict[Tuple[int, Tuple[float, ...]], int] = {}
    positions: List[float] = []
    normal_data: List[float] = []
    uv_data: List[float] = []
    per_slot: List[List[int]] = [[] for _ in materials]
    masked = [uv_mode(m) == "atlas" for m in materials]
    atlas = [mode == "atlas" for mode in uv_modes] if uv_modes is not None else masked
    for t, tri in enumerate(mesh.tris):
        flip = atlas[mesh.mats[t]]
        for k in range(3):
            v = tri[k]
            n = normals[t][k]
            u = uvs[t][k]
            attrs = (_round32(n[0]), _round32(n[1]), _round32(n[2]), _round32(u[0]), _round32(1.0 - u[1] if flip else -u[1]))
            key = (v, attrs)
            idx = key_index.get(key)
            if idx is None:
                idx = len(key_index)
                key_index[key] = idx
                p = mesh.positions[v]
                positions.extend((p[0], p[1], p[2]))
                normal_data.extend(attrs[:3])
                uv_data.extend(attrs[3:])
            per_slot[mesh.mats[t]].append(idx)
    count = len(key_index)
    wide = count > 65535
    b = _Builder()
    pos32 = [_round32(x) for x in positions]
    lo = [min(pos32[k::3]) for k in range(3)] if count else [0.0, 0.0, 0.0]
    hi = [max(pos32[k::3]) for k in range(3)] if count else [0.0, 0.0, 0.0]
    a_pos = b.accessor(b.view(_f32(positions), ARRAY_BUFFER), FLOAT, count, "VEC3", lo, hi)
    a_nrm = b.accessor(b.view(_f32(normal_data), ARRAY_BUFFER), FLOAT, count, "VEC3")
    a_uv = b.accessor(b.view(_f32(uv_data), ARRAY_BUFFER), FLOAT, count, "VEC2")
    open_slots = _open_slots(mesh, len(materials))
    gl_materials = []
    primitives = []
    for slot, name in enumerate(materials):
        color = family_color(name)
        entry: Dict[str, Any] = {
            "name": name,
            "pbrMetallicRoughness": {
                "baseColorFactor": [color[0], color[1], color[2], 1.0],
                "metallicFactor": 1.0 if pbr_family(name) in ("metal", "iron", "gold") else 0.0,
                "roughnessFactor": 0.4 if pbr_family(name) in ("metal", "iron", "gold", "glass") else 0.85,
            },
            "doubleSided": bool(open_slots[slot] or masked[slot]),
            "extras": {"terraloom": {"pbrClass": name, "uvMode": "atlas" if atlas[slot] else "metric"}},
        }
        if masked[slot]:
            entry["alphaMode"] = "MASK"
            entry["alphaCutoff"] = STANDARD["alphaCutoffDefault"]
        gl_materials.append(entry)
        idx = per_slot[slot]
        if not idx:
            continue
        a_idx = b.accessor(b.view(_uint(idx, wide), ELEMENT_ARRAY_BUFFER), UNSIGNED_INT if wide else UNSIGNED_SHORT, len(idx), "SCALAR")
        primitives.append({"attributes": {"POSITION": a_pos, "NORMAL": a_nrm, "TEXCOORD_0": a_uv}, "indices": a_idx, "material": slot, "mode": 4})
    nodes: List[Dict[str, Any]] = [{"name": "asset", "mesh": 0, "extras": {"terraloom": extras}}]
    socket_nodes = _socket_nodes(sockets)
    if socket_nodes:
        nodes[0]["children"] = list(range(1, 1 + len(socket_nodes)))
        nodes.extend(socket_nodes)
    doc = {
        "asset": {"version": "2.0", "generator": f"terraloom-blender-sdk {extras.get('sdkVersion', '')}".strip()},
        "scene": 0,
        "scenes": [{"name": "asset", "nodes": [0]}],
        "nodes": nodes,
        "meshes": [{"name": "asset", "primitives": primitives}],
        "materials": gl_materials,
        "accessors": b.accessors,
        "bufferViews": b.views,
        "buffers": [{"byteLength": len(b.bin) + (4 - len(b.bin) % 4) % 4}],
    }
    return _pack_glb(doc, bytes(b.bin)), {"vertices": count, "triangles": len(mesh.tris)}


def _open_slots(mesh: TriMesh, slots: int) -> List[bool]:
    count: Dict[Tuple[int, int], int] = {}
    for a, bb, c in mesh.tris:
        for x, y in ((a, bb), (bb, c), (c, a)):
            key = (x, y) if x < y else (y, x)
            count[key] = count.get(key, 0) + 1
    out = [False] * slots
    for t, (a, bb, c) in enumerate(mesh.tris):
        if out[mesh.mats[t]]:
            continue
        for x, y in ((a, bb), (bb, c), (c, a)):
            if count[(x, y) if x < y else (y, x)] == 1:
                out[mesh.mats[t]] = True
                break
    return out


def write_collision_glb(mesh: TriMesh, extras: Dict[str, Any]) -> bytes:
    """GLB de collision : positions et indices seulement, nœud « collision », sans matériau."""
    b = _Builder()
    flat = [c for p in mesh.positions for c in p]
    pos32 = [_round32(x) for x in flat]
    count = len(mesh.positions)
    lo = [min(pos32[k::3]) for k in range(3)]
    hi = [max(pos32[k::3]) for k in range(3)]
    wide = count > 65535
    a_pos = b.accessor(b.view(_f32(flat), ARRAY_BUFFER), FLOAT, count, "VEC3", lo, hi)
    idx = [v for t in mesh.tris for v in t]
    a_idx = b.accessor(b.view(_uint(idx, wide), ELEMENT_ARRAY_BUFFER), UNSIGNED_INT if wide else UNSIGNED_SHORT, len(idx), "SCALAR")
    doc = {
        "asset": {"version": "2.0", "generator": f"terraloom-blender-sdk {extras.get('sdkVersion', '')}".strip()},
        "scene": 0,
        "scenes": [{"name": "collision", "nodes": [0]}],
        "nodes": [{"name": "collision", "mesh": 0, "extras": {"terraloom": extras}}],
        "meshes": [{"name": "collision", "primitives": [{"attributes": {"POSITION": a_pos}, "indices": a_idx, "mode": 4}]}],
        "accessors": b.accessors,
        "bufferViews": b.views,
        "buffers": [{"byteLength": len(b.bin) + (4 - len(b.bin) % 4) % 4}],
    }
    return _pack_glb(doc, bytes(b.bin))


def read_glb(data: bytes) -> Tuple[Dict[str, Any], bytes]:
    """Relecture minimale (tests, contrôles) : (document JSON, tampon binaire)."""
    magic, version, total = struct.unpack_from("<III", data, 0)
    if magic != GLB_MAGIC or version != 2 or total != len(data):
        raise ValueError("en-tête GLB invalide")
    length, kind = struct.unpack_from("<II", data, 12)
    if kind != CHUNK_JSON:
        raise ValueError("premier bloc GLB non JSON")
    doc = json.loads(data[20 : 20 + length].decode("utf-8"))
    off = 20 + length
    binary = b""
    if off < total:
        blen, bkind = struct.unpack_from("<II", data, off)
        if bkind != CHUNK_BIN:
            raise ValueError("second bloc GLB non binaire")
        binary = data[off + 8 : off + 8 + blen]
    return doc, binary


# =====================================================================================
# descripteur d'asset (--asset) et manifeste
# =====================================================================================

_SLUG = {"type": "string", "minLength": 2, "maxLength": 96, "pattern": SLUG_PATTERN}
_RANGE = {"type": "array", "minItems": 2, "maxItems": 2, "items": {"type": "number"}}

PLACEMENT_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["footprint", "alignToSlope", "maxSlopeDeg", "sinkDepthM", "scaleRange", "randomYaw", "yawSnapDeg", "flattenTerrain"],
    "properties": {
        "footprint": {
            "anyOf": [
                {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["shape", "radiusM"],
                    "properties": {"shape": {"const": "circle"}, "radiusM": {"type": "number", "exclusiveMinimum": 0}},
                },
                {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["shape", "halfExtentsM"],
                    "properties": {
                        "shape": {"const": "rect"},
                        "halfExtentsM": {"type": "array", "minItems": 2, "maxItems": 2, "items": {"type": "number"}},
                    },
                },
            ]
        },
        "alignToSlope": {"type": "number", "minimum": 0, "maximum": 1},
        "maxSlopeDeg": {"type": "number", "minimum": 0, "maximum": 90},
        "sinkDepthM": {"type": "number", "minimum": 0},
        "scaleRange": _RANGE,
        "randomYaw": {"type": "boolean"},
        "yawSnapDeg": {"type": ["number", "null"], "exclusiveMinimum": 0},
        "flattenTerrain": {"type": "boolean"},
    },
}

DESCRIPTOR_SCHEMA: Dict[str, Any] = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "Descripteur d'asset Terraloom (--asset)",
    "type": "object",
    "additionalProperties": False,
    "required": ["id", "title", "category"],
    "properties": {
        "id": _SLUG,
        "version": {"type": "integer", "minimum": 1},
        "title": {"type": "string", "minLength": 1},
        "description": {"type": "string"},
        "category": {"enum": list(CATEGORIES)},
        "tags": {"type": "array", "items": _SLUG},
        "biomes": {"type": "array", "items": _SLUG},
        "styleIds": {"type": "array", "items": _SLUG},
        "license": {"enum": list(LICENSES)},
        "author": {"type": ["string", "null"]},
        "castShadows": {"type": "boolean"},
        "placement": PLACEMENT_SCHEMA,
        "materials": {
            "type": "object",
            "additionalProperties": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "defaultMaterialId": {"anyOf": [_SLUG, {"type": "null"}]},
                    "tintable": {"type": "boolean"},
                },
            },
        },
    },
}


def validate_descriptor(obj: Any) -> Tuple[Optional[Dict[str, Any]], List[Issue]]:
    """Contrôle du descripteur ; renvoie (descripteur complété des valeurs par défaut, problèmes)."""
    issues = validate_json_schema(DESCRIPTOR_SCHEMA, obj, "asset")
    if not issues and isinstance(obj, dict):
        for key in ("scaleRange",):
            rng = (obj.get("placement") or {}).get(key)
            if rng is not None and rng[0] > rng[1]:
                issues.append(Issue(f"asset.placement.{key}", "schema.range", f"asset.placement.{key} : intervalle [min, max] avec min ≤ max attendu."))
        for slot in (obj.get("materials") or {}):
            if not isinstance(slot, str) or len(slot) < 2:
                issues.append(Issue(f"asset.materials.{slot}", "field.slug", f"asset.materials : clé d'emplacement invalide {slot!r}."))
    if issues:
        return None, issues
    d = dict(obj)
    d.setdefault("version", 1)
    d.setdefault("description", "")
    d.setdefault("tags", [])
    d.setdefault("biomes", [])
    d.setdefault("styleIds", [])
    d.setdefault("license", "CC0-1.0")
    d.setdefault("author", None)
    d.setdefault("materials", {})
    return d, []


def default_descriptor(category: str, generator_id: str, seed: int, short_hash: str) -> Dict[str, Any]:
    """Descripteur neutre quand le runtime est lancé sans ``--asset`` (essais locaux)."""
    return {
        "id": f"local.{generator_id}.{short_hash}",
        "version": 1,
        "title": f"{generator_id} (graine {seed})",
        "description": "",
        "category": category,
        "tags": [],
        "biomes": [],
        "styleIds": [],
        "license": "CC0-1.0",
        "author": None,
        "materials": {},
    }


#: Profil de placement par défaut de chaque catégorie (sans l'emprise, mesurée).
PLACEMENT_DEFAULTS: Dict[str, Dict[str, Any]] = {
    "building": {"alignToSlope": 0, "maxSlopeDeg": 20, "sinkDepthM": 0.3, "scaleRange": [1, 1], "randomYaw": False, "yawSnapDeg": 90, "flattenTerrain": True},
    "building_module": {"alignToSlope": 0, "maxSlopeDeg": 20, "sinkDepthM": 0, "scaleRange": [1, 1], "randomYaw": False, "yawSnapDeg": 90, "flattenTerrain": False},
    "vegetation_tree": {"alignToSlope": 0, "maxSlopeDeg": 35, "sinkDepthM": 0.15, "scaleRange": [0.75, 1.3], "randomYaw": True, "yawSnapDeg": None, "flattenTerrain": False},
    "vegetation_bush": {"alignToSlope": 0.3, "maxSlopeDeg": 40, "sinkDepthM": 0.1, "scaleRange": [0.7, 1.25], "randomYaw": True, "yawSnapDeg": None, "flattenTerrain": False},
    "vegetation_ground": {"alignToSlope": 0.8, "maxSlopeDeg": 50, "sinkDepthM": 0.02, "scaleRange": [0.7, 1.4], "randomYaw": True, "yawSnapDeg": None, "flattenTerrain": False},
    "rock": {"alignToSlope": 1, "maxSlopeDeg": 60, "sinkDepthM": 0.0, "scaleRange": [0.7, 1.5], "randomYaw": True, "yawSnapDeg": None, "flattenTerrain": False},
    "prop": {"alignToSlope": 0, "maxSlopeDeg": 20, "sinkDepthM": 0, "scaleRange": [1, 1], "randomYaw": True, "yawSnapDeg": None, "flattenTerrain": False},
    "infrastructure": {"alignToSlope": 0, "maxSlopeDeg": 15, "sinkDepthM": 0.1, "scaleRange": [1, 1], "randomYaw": False, "yawSnapDeg": None, "flattenTerrain": True},
    "light_fixture": {"alignToSlope": 0, "maxSlopeDeg": 20, "sinkDepthM": 0.05, "scaleRange": [1, 1], "randomYaw": False, "yawSnapDeg": None, "flattenTerrain": False},
    "landmark": {"alignToSlope": 0, "maxSlopeDeg": 15, "sinkDepthM": 0.3, "scaleRange": [1, 1], "randomYaw": False, "yawSnapDeg": 90, "flattenTerrain": True},
}

#: Bande basse (part de la hauteur, au moins 0,25 m) qui définit l'emprise au sol.
FOOTPRINT_BAND_RATIO = 0.1
FOOTPRINT_BAND_MIN_M = 0.25
#: Enfoncement d'un rocher : part de sa hauteur (au plus 0,3 m).
ROCK_SINK_RATIO = 0.1


def measure_footprint(mesh: TriMesh) -> Dict[str, Any]:
    """Emprise au sol centrée sur le pivot : cercle ou rectangle de la bande basse de l'asset
    (le tronc d'un arbre, les murs d'une maison, l'assise d'un rocher), le plus petit des deux."""
    lo, hi = mesh.bounds()
    height = hi[1] - lo[1]
    band = lo[1] + max(FOOTPRINT_BAND_MIN_M, FOOTPRINT_BAND_RATIO * height)
    pts = [p for p in mesh.positions if p[1] <= band]
    # les arêtes qui traversent le haut de la bande comptent aussi (tronc sans sommet intermédiaire)
    for a, b, c in mesh.tris:
        for x, y in ((a, b), (b, c), (c, a)):
            pa, pb = mesh.positions[x], mesh.positions[y]
            if (pa[1] - band) * (pb[1] - band) < 0.0:
                t = (band - pa[1]) / (pb[1] - pa[1])
                pts.append((pa[0] + t * (pb[0] - pa[0]), band, pa[2] + t * (pb[2] - pa[2])))
    if not pts:
        pts = list(mesh.positions)
    hx = max(max(abs(p[0]) for p in pts), 0.01)
    hz = max(max(abs(p[2]) for p in pts), 0.01)
    r = max(max(math.hypot(p[0], p[2]) for p in pts), 0.01)
    if math.pi * r * r <= 4.0 * hx * hz:
        return {"shape": "circle", "radiusM": tidy(r, 4)}
    return {"shape": "rect", "halfExtentsM": [tidy(hx, 4), tidy(hz, 4)]}


def placement_profile(category: str, mesh: TriMesh, override: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    if override is not None:
        return json.loads(json.dumps(override))
    prof: Dict[str, Any] = dict(PLACEMENT_DEFAULTS[category])
    prof["scaleRange"] = list(prof["scaleRange"])
    if category == "rock":
        lo, hi = mesh.bounds()
        prof["sinkDepthM"] = tidy(min(0.3, ROCK_SINK_RATIO * (hi[1] - lo[1])), 4)
    return {"footprint": measure_footprint(mesh), **prof}


def lod_uri(asset_id: str, version: int, file: str) -> str:
    """URI relative à ``CatalogSnapshot.baseUrl`` (ex. « assets/veg.tree.oak_a/v1/lod0.glb »)."""
    return f"assets/{asset_id}/v{version}/{file}"


def build_manifest(
    descriptor: Dict[str, Any],
    recipe: Dict[str, Any],
    mesh: TriMesh,
    materials: Sequence[str],
    sockets: Sequence[Dict[str, Any]],
    lods: Sequence[Dict[str, Any]],
    collision: CollisionPlan,
    collision_file: Optional[str],
    proxy: Sequence[Dict[str, Any]],
    imposter: Optional[Dict[str, Any]] = None,
    thumbnails: Sequence[Dict[str, Any]] = (),
) -> Dict[str, Any]:
    """``AssetManifest``. ``imposter`` : {views, columns, framePx, sizeM, baseColor, normal} où
    baseColor et normal sont {file, bytes, sha256} ; ``thumbnails`` : {view, file, widthPx, heightPx, sha256}."""
    category = descriptor["category"]
    lo, hi = mesh.bounds()
    slot_opts = descriptor.get("materials") or {}
    slots = []
    for name in materials:
        opt = slot_opts.get(name, {})
        slots.append(
            {
                "slot": name,
                "pbrClass": name,
                "uvMode": uv_mode(name),
                "defaultMaterialId": opt.get("defaultMaterialId"),
                "tintable": bool(opt.get("tintable", pbr_family(name) in TINTABLE_FAMILIES)),
            }
        )
    aid, ver = descriptor["id"], descriptor["version"]

    def imposter_map(m: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        return None if m is None else {"uri": lod_uri(aid, ver, m["file"]), "bytes": m["bytes"], "sha256": m["sha256"]}

    return {
        "id": aid,
        "version": ver,
        "title": descriptor["title"],
        "description": descriptor["description"],
        "category": category,
        "tags": list(descriptor["tags"]),
        "biomes": list(descriptor["biomes"]),
        "styleIds": list(descriptor["styleIds"]),
        "bounds": {"min": tidy_vec(lo), "max": tidy_vec(hi)},
        "lods": [
            {
                "level": lod["level"],
                "uri": lod_uri(aid, ver, lod["file"]),
                "triangles": lod["triangles"],
                "minScreenHeight": STANDARD["lodScreenHeights"][lod["level"]],
                "bytes": lod["bytes"],
                "sha256": lod["sha256"],
            }
            for lod in lods
        ],
        "imposter": None
        if imposter is None
        else {
            "kind": "billboard",
            "views": imposter["views"],
            "columns": imposter["columns"],
            "framePx": imposter["framePx"],
            "sizeM": [tidy(imposter["sizeM"][0], 4), tidy(imposter["sizeM"][1], 4)],
            "baseColor": imposter_map(imposter["baseColor"]),
            "normal": imposter_map(imposter.get("normal")),
            "minScreenHeight": 0,
        },
        "collision": {"type": collision.type, "uri": lod_uri(aid, ver, collision_file) if collision_file else None},
        "sockets": [dict(s, position=tidy_vec(s["position"]), rotation=[float(c) for c in s["rotation"]]) for s in sockets],
        "materialSlots": slots,
        "placement": placement_profile(category, mesh, descriptor.get("placement")),
        "proxy": [
            {"primitive": p["primitive"], "size": tidy_vec(p["size"], 4), "offset": tidy_vec(p["offset"], 4), "color": [tidy(c, 4) for c in p["color"]]}
            for p in proxy
        ],
        "thumbnails": [
            {"view": t["view"], "uri": lod_uri(aid, ver, t["file"]), "widthPx": t["widthPx"], "heightPx": t["heightPx"], "sha256": t["sha256"]}
            for t in thumbnails
        ],
        "castShadows": bool(descriptor.get("castShadows", category != "vegetation_ground")),
        "recipe": recipe,
        "license": descriptor["license"],
        "author": descriptor["author"],
    }


def glb_summary(data: bytes) -> Dict[str, Any]:
    return {"bytes": len(data), "sha256": sha256_hex(data)}


__all__ = [
    "DESCRIPTOR_SCHEMA",
    "PLACEMENT_DEFAULTS",
    "build_manifest",
    "default_descriptor",
    "glb_summary",
    "lod_uri",
    "measure_footprint",
    "placement_profile",
    "read_glb",
    "validate_descriptor",
    "write_asset_glb",
    "write_collision_glb",
]
