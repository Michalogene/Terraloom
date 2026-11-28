"""Contrôle structurel de world.json : tout ce que l'importeur lit est vérifié (type, bornes,
références croisées) avant la moindre construction, avec le chemin exact du champ fautif.

C'est le sous-ensemble de ``WorldPackageManifestSchema`` (contrats) dont dépend l'import, avec les
mêmes règles et les mêmes chemins que les importeurs Godot (core/manifest_check.gd) et Unity
(Runtime/Core/ManifestCheck.cs) ; le paquet entier est validé par le schéma Zod à l'export et à
la relecture TypeScript. Après :func:`check`, le manifeste (un ``dict``) se lit sans précaution.
"""

from __future__ import annotations

import math

from . import paths
from .constants import (
    ALPHA_MODES,
    COLLISION_TYPES,
    CONTRACTS_MAJOR,
    FORMAT,
    FORMAT_VERSION,
    READABLE_FORMAT_VERSIONS,
    HEIGHTMAP_ENCODING,
    IMPOSTER_KINDS,
    IMPOSTER_MAX_FRAME_PX,
    IMPOSTER_MAX_VIEWS,
    IMPOSTER_MIN_FRAME_PX,
    INSTANCE_LAYERS,
    INSTANCE_LAYOUT,
    INSTANCE_STRIDE,
    LOCAL_LIGHT_TYPES,
    MATERIAL_MAPS,
    OPTIONAL_MATERIAL_MAPS,
    MAX_PROXIES,
    MAX_TERRAIN_LAYERS,
    PROXY_PRIMITIVES,
    ROAD_NODE_KINDS,
    SKY_MODELS,
    TONEMAPPERS,
    UV_MODES,
)
from .context import TerraloomImportError

_INF = math.inf
_MAX_FLOAT = 1.7976931348623157e308


def _bad(path: str, message: str) -> TerraloomImportError:
    return TerraloomImportError("package.bad_manifest", path + " : " + message, path)


def _f(d) -> str:
    if isinstance(d, float) and math.isinf(d):
        return "inf" if d > 0 else "-inf"
    if isinstance(d, float) and d.is_integer() and abs(d) < 1e16:
        return str(int(d))
    return repr(d)


def is_number(v) -> bool:
    """Nombre JSON fini (les booléens, sous-classe d'``int`` en Python, n'en sont pas)."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return False
    if isinstance(v, float):
        return math.isfinite(v)
    return abs(v) <= _MAX_FLOAT


def _join(path: str, key: str) -> str:
    return key if path == "(racine)" else path + "." + key


def _obj(v, path: str) -> None:
    if not isinstance(v, dict):
        raise _bad(path, "objet attendu")


def _arr(o: dict, key: str, path: str) -> list:
    v = o.get(key)
    if not isinstance(v, list):
        raise _bad(_join(path, key), "tableau attendu")
    return v


def _num(o: dict, key: str, path: str, lo=-_INF, hi=_INF) -> float:
    v = o.get(key)
    if not is_number(v):
        raise _bad(_join(path, key), "nombre fini attendu")
    if v < lo or v > hi:
        raise _bad(_join(path, key), "valeur " + _f(v) + " hors de [" + _f(lo) + ", " + _f(hi) + "]")
    return v


def _num_or_null(o: dict, key: str, path: str) -> None:
    if key not in o:
        raise _bad(_join(path, key), "champ manquant (nombre ou null attendu)")
    if o[key] is not None:
        _num(o, key, path)


def _int(o: dict, key: str, path: str, lo=-_INF, hi=_INF) -> int:
    d = _num(o, key, path, lo, hi)
    if d != math.floor(d):
        raise _bad(_join(path, key), "entier attendu (reçu " + _f(d) + ")")
    return int(d)


def _str(o: dict, key: str, path: str, non_empty: bool = True) -> str:
    v = o.get(key)
    if not isinstance(v, str):
        raise _bad(_join(path, key), "chaîne attendue")
    if non_empty and len(v) == 0:
        raise _bad(_join(path, key), "chaîne vide")
    return v


def _slug(o: dict, key: str, path: str) -> str:
    s = _str(o, key, path)
    if len(s) < 2 or len(s) > 96:
        raise _bad(_join(path, key), "slug de 2 à 96 caractères attendu")
    if not paths.is_slug(s):
        raise _bad(_join(path, key), "slug invalide « " + s + " » (minuscules, chiffres, . _ -)")
    return s


def _bool(o: dict, key: str, path: str) -> None:
    if not isinstance(o.get(key), bool):
        raise _bad(_join(path, key), "booléen attendu")


def _tuple(v, n: int, path: str, lo=-_INF, hi=_INF) -> None:
    if not isinstance(v, list) or len(v) != n:
        raise _bad(path, "tableau de " + str(n) + " nombres attendu")
    for i, x in enumerate(v):
        if not is_number(x) or x < lo or x > hi:
            raise _bad(path + "[" + str(i) + "]", "nombre fini dans [" + _f(lo) + ", " + _f(hi) + "] attendu")


def _one_of(o: dict, key: str, path: str, allowed) -> str:
    s = _str(o, key, path)
    if s not in allowed:
        raise _bad(_join(path, key), "« " + s + " » inconnu (attendu : " + ", ".join(allowed) + ")")
    return s


def _sha(o: dict, key: str, path: str) -> None:
    if key not in o:
        raise _bad(_join(path, key), "champ manquant (SHA-256 ou null)")
    v = o[key]
    if v is None:
        return
    if not isinstance(v, str):
        raise _bad(_join(path, key), "SHA-256 hexadécimal attendu")
    if len(v) != 64:
        raise _bad(_join(path, key), "SHA-256 de 64 caractères attendu")
    if not paths.is_sha256(v):
        raise _bad(_join(path, key), "SHA-256 hexadécimal minuscule attendu")


def _aabb(v, path: str) -> None:
    _obj(v, path)
    _tuple(v.get("min"), 3, path + ".min")
    _tuple(v.get("max"), 3, path + ".max")
    for i in range(3):
        if v["min"][i] > v["max"][i]:
            raise _bad(path, "min[" + str(i) + "] > max[" + str(i) + "]")


def _relative_or_url(o: dict, key: str, path: str) -> None:
    uri = _str(o, key, path)
    if paths.is_absolute_url(uri):
        return
    reason = paths.unsafe_reason(uri)
    if reason is not None:
        raise TerraloomImportError("package.bad_path", _join(path, key) + " : chemin refusé « " + uri + " » : " + reason, _join(path, key))


def _points(v, path: str, dims: int, min_count: int) -> None:
    if not isinstance(v, list) or len(v) < min_count:
        raise _bad(path, "au moins " + str(min_count) + " points attendus")
    for i, p in enumerate(v):
        _tuple(p, dims, path + "[" + str(i) + "]")


def _describe(v) -> str:
    if v is None:
        return "(absent)"
    return v if isinstance(v, str) else repr(v)


def check(m) -> None:
    """Lève l'erreur du premier champ non conforme ; ne renvoie rien si le manifeste est utilisable."""
    _obj(m, "(racine)")
    fmt = m.get("format")
    if fmt != FORMAT or not isinstance(fmt, str):
        raise _bad("format", "« " + FORMAT + " » attendu (reçu « " + _describe(fmt) + " »)")
    version = m.get("formatVersion")
    if not isinstance(version, str) or version not in READABLE_FORMAT_VERSIONS:
        raise TerraloomImportError(
            "package.unsupported_version",
            "formatVersion « " + _describe(version) + " » non pris en charge (cet importeur lit « " + FORMAT_VERSION + " »)",
            "formatVersion",
        )
    contracts = _str(m, "contractsVersion", "(racine)")
    major = contracts.split(".")[0]
    if not (major.isascii() and major.isdigit()) or int(major) != CONTRACTS_MAJOR:
        raise TerraloomImportError(
            "package.unsupported_version",
            "contrats " + contracts + " : cet importeur lit les contrats " + str(CONTRACTS_MAJOR) + ".x",
            "contractsVersion",
        )
    gen = m.get("generator")
    _obj(gen, "generator")
    _str(gen, "name", "generator")
    _str(gen, "version", "generator")
    space = m.get("space")
    _obj(space, "space")
    if space.get("handedness") != "right" or space.get("up") != "+Y" or space.get("north") != "-Z" or space.get("unit") != "meter":
        raise _bad("space", "espace canonique attendu (main droite, +Y, Nord −Z, mètres)")
    _check_world(m)
    _check_buffers(m)
    _check_terrain(m)
    _check_materials(m)
    _check_assets(m)
    _check_batches(m)
    _check_water(m)
    _check_roads(m)
    _check_places(m)
    _check_lighting(m)
    _check_gameplay(m)


def _check_world(m: dict) -> None:
    w = m.get("world")
    _obj(w, "world")
    _slug(w, "id", "world")
    _str(w, "title", "world", False)
    _int(w, "seed", "world", 0, 4294967295)
    _num(w, "sizeM", "world", 1e-6)
    _num(w, "chunkSizeM", "world", 1e-6)
    _num(w, "minY", "world")
    _num(w, "maxY", "world")
    _int(w, "totalInstances", "world", 0)


def _check_buffers(m: dict) -> None:
    buffers = _arr(m, "buffers", "(racine)")
    seen = set()
    for i, b in enumerate(buffers):
        p = "buffers[" + str(i) + "]"
        _obj(b, p)
        ident = _slug(b, "id", p)
        uri = _str(b, "uri", p)
        _int(b, "byteLength", p, 0)
        _sha(b, "sha256", p)
        reason = paths.unsafe_reason(uri)
        if reason is not None:
            raise TerraloomImportError("package.bad_path", p + ".uri : chemin refusé « " + uri + " » : " + reason, p + ".uri")
        if ident in seen:
            raise _bad(p + ".id", "id de tampon en double « " + ident + " »")
        seen.add(ident)


def _check_terrain(m: dict) -> None:
    t = m.get("terrain")
    p = "terrain"
    _obj(t, p)
    _int(t, "resolution", p, 3, 16385)
    _num(t, "sizeM", p, 1e-6)
    lo = _num(t, "minHeightM", p)
    hi = _num(t, "maxHeightM", p)
    _num_or_null(t, "seaLevelM", p)
    _int(t, "splatResolution", p, 2, 32768)
    if not hi > lo:
        raise _bad(p + ".maxHeightM", "doit dépasser minHeightM")
    hm = t.get("heightmap")
    _obj(hm, p + ".heightmap")
    _str(hm, "uri", p + ".heightmap")
    if hm.get("encoding") != HEIGHTMAP_ENCODING:
        raise _bad(p + ".heightmap.encoding", "« " + HEIGHTMAP_ENCODING + " » attendu")
    layers = _arr(t, "layers", p)
    n = len(layers)
    if n < 1 or n > MAX_TERRAIN_LAYERS:
        raise _bad(p + ".layers", str(n) + " couches (1 à " + str(MAX_TERRAIN_LAYERS) + " attendues)")
    for i, layer in enumerate(layers):
        lp = p + ".layers[" + str(i) + "]"
        _obj(layer, lp)
        _slug(layer, "materialId", lp)
        _num(layer, "tilingM", lp, 1e-6)
    splats = _arr(t, "splatmaps", p)
    covered = [0] * n
    for i, s in enumerate(splats):
        sp = p + ".splatmaps[" + str(i) + "]"
        _obj(s, sp)
        _str(s, "uri", sp)
        idx = _arr(s, "layerIndices", sp)
        if len(idx) > 4:
            raise _bad(sp + ".layerIndices", "4 couches au plus par image")
        for c, k in enumerate(idx):
            if not is_number(k) or k != math.floor(k) or k < 0 or k >= n:
                raise _bad(sp + ".layerIndices[" + str(c) + "]", "indice de couche dans [0, " + str(n - 1) + "] attendu")
            covered[int(k)] += 1
    for k in range(n):
        if covered[k] != 1:
            raise _bad(p + ".splatmaps", "la couche " + str(k) + " apparaît dans " + str(covered[k]) + " carte(s) de mélange (exactement 1 attendue)")


def _check_materials(m: dict) -> None:
    for i, d in enumerate(_arr(m, "materials", "(racine)")):
        p = "materials[" + str(i) + "]"
        _obj(d, p)
        _slug(d, "id", p)
        _slug(d, "pbrClass", p)
        _num(d, "tilingM", p, 1e-6)
        maps = d.get("maps")
        _obj(maps, p + ".maps")
        for key in MATERIAL_MAPS:
            if key not in maps:
                if key in OPTIONAL_MATERIAL_MAPS:
                    continue
                raise _bad(p + ".maps." + key, "champ manquant (URI ou null)")
            if maps[key] is not None:
                _relative_or_url(maps, key, p + ".maps")
        f = d.get("fallback")
        _obj(f, p + ".fallback")
        _tuple(f.get("baseColor"), 3, p + ".fallback.baseColor", 0, 1)
        _num(f, "roughness", p + ".fallback", 0, 1)
        _num(f, "metallic", p + ".fallback", 0, 1)
        _one_of(d, "alphaMode", p, ALPHA_MODES)
        _num(d, "alphaCutoff", p, 0, 1)
        _bool(d, "doubleSided", p)
        _num(d, "translucency", p, 0, 1)


def _check_imposter(a: dict, p: str) -> None:
    """Imposteur (``AssetImposterSchema``) : vérifié, pas encore affiché par cet importeur."""
    if "imposter" not in a:
        raise _bad(p + ".imposter", "champ manquant (imposteur ou null)")
    im = a["imposter"]
    if im is None:
        return
    ip = p + ".imposter"
    _obj(im, ip)
    _one_of(im, "kind", ip, IMPOSTER_KINDS)
    _int(im, "views", ip, 1, IMPOSTER_MAX_VIEWS)
    _int(im, "columns", ip, 1, IMPOSTER_MAX_VIEWS)
    _int(im, "framePx", ip, IMPOSTER_MIN_FRAME_PX, IMPOSTER_MAX_FRAME_PX)
    _tuple(im.get("sizeM"), 2, ip + ".sizeM", 1e-6)
    _num(im, "minScreenHeight", ip, 0, 1)
    for key in ("baseColor", "normal"):
        if key not in im:
            raise _bad(ip + "." + key, "champ manquant (carte ou null)")
        mp = im[key]
        if mp is None and key == "normal":
            continue
        _obj(mp, ip + "." + key)
        _relative_or_url(mp, "uri", ip + "." + key)
        _sha(mp, "sha256", ip + "." + key)


def _check_proxy(a: dict, p: str) -> None:
    shapes = _arr(a, "proxy", p)
    if len(shapes) > MAX_PROXIES:
        raise _bad(p + ".proxy", str(len(shapes)) + " formes (au plus " + str(MAX_PROXIES) + ")")
    for k, s in enumerate(shapes):
        sp = p + ".proxy[" + str(k) + "]"
        _obj(s, sp)
        _one_of(s, "primitive", sp, PROXY_PRIMITIVES)
        _tuple(s.get("size"), 3, sp + ".size", 0)
        _tuple(s.get("offset"), 3, sp + ".offset")
        _tuple(s.get("color"), 3, sp + ".color", 0, 1)


def _check_assets(m: dict) -> None:
    for i, a in enumerate(_arr(m, "assets", "(racine)")):
        p = "assets[" + str(i) + "]"
        _obj(a, p)
        _slug(a, "id", p)
        lods = _arr(a, "lods", p)
        _aabb(a.get("bounds"), p + ".bounds")
        _bool(a, "castShadows", p)
        bindings = _arr(a, "materialBindings", p)
        for l, lod in enumerate(lods):
            lp = p + ".lods[" + str(l) + "]"
            _obj(lod, lp)
            _int(lod, "level", lp, 0)
            _relative_or_url(lod, "uri", lp)
            _int(lod, "triangles", lp, 0)
            _num(lod, "minScreenHeight", lp, 0, 1)
            _sha(lod, "sha256", lp)
        col = a.get("collision")
        _obj(col, p + ".collision")
        _one_of(col, "type", p + ".collision", COLLISION_TYPES)
        if "uri" not in col:
            raise _bad(p + ".collision.uri", "champ manquant (URI ou null)")
        if col["uri"] is not None:
            _relative_or_url(col, "uri", p + ".collision")
        for b, binding in enumerate(bindings):
            bp = p + ".materialBindings[" + str(b) + "]"
            _obj(binding, bp)
            _slug(binding, "slot", bp)
            _slug(binding, "materialId", bp)
            _one_of(binding, "uvMode", bp, UV_MODES)
        _check_imposter(a, p)
        _check_proxy(a, p)


def _check_batches(m: dict) -> None:
    batches = _arr(m, "instanceBatches", "(racine)")
    lengths = {b["id"]: b["byteLength"] for b in m["buffers"]}
    asset_count = len(m["assets"])
    total = 0
    for i, b in enumerate(batches):
        p = "instanceBatches[" + str(i) + "]"
        _obj(b, p)
        _int(b, "assetIndex", p, 0, asset_count - 1)
        _tuple(b.get("chunk"), 2, p + ".chunk")
        _one_of(b, "layer", p, INSTANCE_LAYERS)
        count = _int(b, "count", p, 1)
        buffer = _slug(b, "buffer", p)
        offset = _int(b, "byteOffset", p, 0)
        _aabb(b.get("bounds"), p + ".bounds")
        _bool(b, "castShadows", p)
        _bool(b, "collision", p)
        for c in range(2):
            v = b["chunk"][c]
            if v != math.floor(v) or abs(v) > 2147483647:
                raise _bad(p + ".chunk[" + str(c) + "]", "entier attendu")
        if b.get("layout") != INSTANCE_LAYOUT:
            raise _bad(p + ".layout", "« " + INSTANCE_LAYOUT + " » attendu")
        if buffer not in lengths:
            raise _bad(p + ".buffer", "tampon « " + buffer + " » non déclaré")
        length = lengths[buffer]
        transform_bytes = count * INSTANCE_STRIDE * 4
        if offset % 4 != 0 or offset + transform_bytes > length:
            raise TerraloomImportError(
                "package.bad_buffer",
                p + " : transforms [" + str(offset) + ", +" + str(transform_bytes) + "[ hors du tampon « " + buffer + " » (" + str(int(length)) + " octets) ou non alignés",
                p,
            )
        if "tintsByteOffset" not in b:
            raise _bad(p + ".tintsByteOffset", "champ manquant (entier ou null)")
        if b["tintsByteOffset"] is not None:
            tints = _int(b, "tintsByteOffset", p, 0)
            if tints + count * 4 > length:
                raise TerraloomImportError("package.bad_buffer", p + " : teintes hors du tampon « " + buffer + " »", p)
        total += count
    announced = int(m["world"]["totalInstances"])
    if total != announced:
        raise _bad("world.totalInstances", str(total) + " instances dans les lots, " + str(announced) + " annoncées")


def _check_water(m: dict) -> None:
    w = m.get("water")
    _obj(w, "water")
    _num_or_null(w, "seaLevelM", "water")
    rivers = _arr(w, "rivers", "water")
    lakes = _arr(w, "lakes", "water")
    for i, r in enumerate(rivers):
        p = "water.rivers[" + str(i) + "]"
        _obj(r, p)
        _slug(r, "id", p)
        _num(r, "widthM", p, 1e-6)
        _points(r.get("points"), p + ".points", 3, 2)
    for i, lake in enumerate(lakes):
        p = "water.lakes[" + str(i) + "]"
        _obj(lake, p)
        _slug(lake, "id", p)
        _num(lake, "surfaceLevelM", p)
        _points(lake.get("polygon"), p + ".polygon", 2, 3)


def _check_roads(m: dict) -> None:
    r = m.get("roads")
    _obj(r, "roads")
    nodes = _arr(r, "nodes", "roads")
    segments = _arr(r, "segments", "roads")
    for i, node in enumerate(nodes):
        p = "roads.nodes[" + str(i) + "]"
        _obj(node, p)
        _slug(node, "id", p)
        _one_of(node, "kind", p, ROAD_NODE_KINDS)
        _tuple(node.get("position"), 3, p + ".position")
    for i, s in enumerate(segments):
        p = "roads.segments[" + str(i) + "]"
        _obj(s, p)
        _slug(s, "id", p)
        _slug(s, "from", p)
        _slug(s, "to", p)
        _str(s, "roadClass", p)
        _num(s, "widthM", p, 1e-6)
        _points(s.get("points"), p + ".points", 3, 2)
        _slug(s, "materialId", p)
        _bool(s, "isBridge", p)


def _check_places(m: dict) -> None:
    for i, s in enumerate(_arr(m, "settlements", "(racine)")):
        p = "settlements[" + str(i) + "]"
        _obj(s, p)
        _slug(s, "id", p)
        _str(s, "title", p, False)
        _str(s, "kind", p)
        _tuple(s.get("center"), 3, p + ".center")
        _num(s, "radiusM", p, 1e-6)
        _points(s.get("boundary"), p + ".boundary", 2, 3)
        _int(s, "buildingCount", p, 0)
    for i, o in enumerate(_arr(m, "pois", "(racine)")):
        p = "pois[" + str(i) + "]"
        _obj(o, p)
        _slug(o, "id", p)
        _str(o, "title", p, False)
        _slug(o, "assetId", p)
        _tuple(o.get("position"), 3, p + ".position")


def _norm3(v) -> float:
    return math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])


def _check_lighting(m: dict) -> None:
    lighting = m.get("lighting")
    _obj(lighting, "lighting")
    time = lighting.get("time")
    _obj(time, "lighting.time")
    _num(time, "timeOfDay", "lighting.time", 0, 24)
    _int(time, "dayOfYear", "lighting.time", 1, 365)
    _num(time, "latitudeDeg", "lighting.time")
    _str(time, "weather", "lighting.time")
    s = lighting.get("sun")
    p = "lighting.sun"
    _obj(s, p)
    _tuple(s.get("direction"), 3, p + ".direction")
    _num(s, "azimuthDeg", p)
    _num(s, "elevationDeg", p)
    _num(s, "illuminanceLux", p, 0)
    _num(s, "colorTemperatureK", p, 1e-6)
    _tuple(s.get("color"), 3, p + ".color", 0, 1)
    _num(s, "angularDiameterDeg", p, 1e-6)
    _bool(s, "castShadows", p)
    norm = _norm3(s["direction"])
    if abs(norm - 1) > 1e-3:
        raise _bad(p + ".direction", "vecteur unitaire attendu (norme " + _f(norm) + ")")
    sky = lighting.get("sky")
    p = "lighting.sky"
    _obj(sky, p)
    _one_of(sky, "model", p, SKY_MODELS)
    _num(sky, "turbidity", p, 1, 12)
    _tuple(sky.get("groundAlbedo"), 3, p + ".groundAlbedo", 0, 1)
    _tuple(sky.get("zenithColor"), 3, p + ".zenithColor", 0, 1)
    _tuple(sky.get("horizonColor"), 3, p + ".horizonColor", 0, 1)
    _num(sky, "illuminanceLux", p, 0)
    fog = lighting.get("fog")
    p = "lighting.fog"
    _obj(fog, p)
    _bool(fog, "enabled", p)
    _tuple(fog.get("color"), 3, p + ".color", 0, 1)
    _num(fog, "density", p, 0)
    _num(fog, "heightFalloff", p, 0)
    _obj(lighting.get("exposure"), "lighting.exposure")
    _num(lighting["exposure"], "ev100", "lighting.exposure")
    post = lighting.get("postprocess")
    _obj(post, "lighting.postprocess")
    _one_of(post, "tonemapper", "lighting.postprocess", TONEMAPPERS)
    _num(post, "bloomIntensity", "lighting.postprocess", 0, 1)
    sh = lighting.get("shadows")
    _obj(sh, "lighting.shadows")
    _num(sh, "maxDistanceM", "lighting.shadows", 1e-6)
    _int(sh, "cascades", "lighting.shadows", 1, 4)
    for i, ll in enumerate(_arr(lighting, "localLights", "lighting")):
        p = "lighting.localLights[" + str(i) + "]"
        _obj(ll, p)
        kind = _one_of(ll, "type", p, LOCAL_LIGHT_TYPES)
        _tuple(ll.get("position"), 3, p + ".position")
        _tuple(ll.get("color"), 3, p + ".color", 0, 1)
        _num(ll, "lumens", p, 0)
        _num(ll, "rangeM", p, 1e-6)
        _bool(ll, "castShadows", p)
        if kind == "spot":
            _tuple(ll.get("direction"), 3, p + ".direction")
            _num(ll, "spotAngleDeg", p, 1, 179)
            if not _norm3(ll["direction"]) > 1e-9:
                raise _bad(p + ".direction", "direction non nulle attendue")


def _check_gameplay(m: dict) -> None:
    g = m.get("gameplay")
    _obj(g, "gameplay")
    spawns = _arr(g, "spawnPoints", "gameplay")
    objectives = _arr(g, "objectives", "gameplay")
    for i, s in enumerate(spawns):
        p = "gameplay.spawnPoints[" + str(i) + "]"
        _obj(s, p)
        _slug(s, "id", p)
        _tuple(s.get("position"), 3, p + ".position")
        _num(s, "yawDeg", p)
    for i, o in enumerate(objectives):
        p = "gameplay.objectives[" + str(i) + "]"
        _obj(o, p)
        _slug(o, "id", p)
        _str(o, "title", p, False)
        _tuple(o.get("position"), 3, p + ".position")

