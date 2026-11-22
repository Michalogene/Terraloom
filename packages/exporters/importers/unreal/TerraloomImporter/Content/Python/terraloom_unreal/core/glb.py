"""Lecteur GLB (glTF 2.0 binaire) -> maillages dans l'espace d'Unreal, sans dépendance.

Pourquoi pas l'importeur glTF d'Unreal : ses réglages (Interchange ou ancien greffon, « Force
Front X Axis », unités, normales) changent d'un projet et d'une version à l'autre, alors que les
instances du paquet doivent recevoir EXACTEMENT la conversion des maillages (space.py). Ce
lecteur couvre ce que produit le blender-sdk (C9 : un nœud par asset, une primitive par
emplacement matériau nommé par sa classe PBR, POSITION, NORMAL, TEXCOORD_0, indices 16 ou 32
bits, sockets en nœuds enfants sans maillage) et, plus largement, le glTF 2.0 statique non
compressé : hiérarchie de nœuds (matrice ou TRS, symétries comprises), primitives triangles avec
ou sans indices, vues entrelacées (byteStride), tampons ``data:`` base64, UV entières
normalisées. Refusés (:class:`GlbError` -> avertissement ``asset.glb_invalid``, l'asset retombe
sur sa boîte englobante) : extensions requises (Draco, meshopt, KHR_mesh_quantization…),
accesseurs creux, tampons externes, primitives non triangulaires, cibles de morphose, données
hors de leur tampon, indices hors limites. Mêmes règles que le lecteur de l'importeur Unity.

Conversion : positions et normales par la permutation Y <-> Z (× 100 pour les positions), UV
inchangées (glTF et Unreal ont tous deux l'origine des textures en HAUT à gauche ; les UV du
blender-sdk sont en mètres et répétées), ordre des sommets gardé (voir space.py). Les primitives
qui partagent un matériau (même nom) sont fusionnées en un sous-maillage.
"""

from __future__ import annotations

import base64
import binascii
import math
import struct
import sys
from array import array

from . import json_strict, space

MAGIC = 0x46546C67
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942
MAX_NODE_DEPTH = 64
_BIG_ENDIAN = sys.byteorder == "big"


class GlbError(ValueError):
    """GLB refusé (message en français)."""


class GltfMaterial:
    """Matériau glTF (facteurs PBR), utilisé quand l'emplacement n'est pas lié par le paquet."""

    __slots__ = ("name", "base_color", "metallic", "roughness", "double_sided")

    def __init__(self):
        self.name = ""
        # Facteur de couleur de base LINÉAIRE (glTF), RVBA.
        self.base_color = [1.0, 1.0, 1.0, 1.0]
        self.metallic = 1.0
        self.roughness = 1.0
        self.double_sided = False


class SubMesh:
    __slots__ = ("slot", "material", "indices")

    def __init__(self, slot: str, material: GltfMaterial, indices: list):
        # Nom de l'emplacement (= nom du matériau glTF ; vide si la primitive n'a pas de matériau).
        self.slot = slot
        self.material = material
        # Triangles dans l'ordre d'Unreal (face avant : (c − a) × (b − a), voir space.py).
        self.indices = indices


class MeshData:
    """Maillage prêt pour une ``StaticMeshDescription`` (espace d'Unreal, centimètres)."""

    def __init__(self, name: str = ""):
        self.name = name
        self.positions = []
        # Normales unitaires (None : à recalculer par Unreal).
        self.normals = None
        # UV0 (u, v) par sommet (None si absentes).
        self.uvs = None
        self.submeshes = []
        self.bounds_min = (0.0, 0.0, 0.0)
        self.bounds_max = (0.0, 0.0, 0.0)

    @property
    def vertex_count(self) -> int:
        return len(self.positions)

    @property
    def triangle_count(self) -> int:
        return sum(len(s.indices) // 3 for s in self.submeshes)

    def compute_bounds(self) -> None:
        if not self.positions:
            self.bounds_min = self.bounds_max = (0.0, 0.0, 0.0)
            return
        xs = [p[0] for p in self.positions]
        ys = [p[1] for p in self.positions]
        zs = [p[2] for p in self.positions]
        self.bounds_min = (min(xs), min(ys), min(zs))
        self.bounds_max = (max(xs), max(ys), max(zs))

    def sphere_radius(self) -> float:
        """Rayon de la sphère englobante d'Unreal : plus grande distance d'un sommet au centre de la boîte."""
        if not self.positions:
            return 0.0
        cx = (self.bounds_min[0] + self.bounds_max[0]) / 2
        cy = (self.bounds_min[1] + self.bounds_max[1]) / 2
        cz = (self.bounds_min[2] + self.bounds_max[2]) / 2
        r2 = 0.0
        for p in self.positions:
            d = (p[0] - cx) ** 2 + (p[1] - cy) ** 2 + (p[2] - cz) ** 2
            if d > r2:
                r2 = d
        return math.sqrt(r2)


def _u32(b, o) -> int:
    return struct.unpack_from("<I", b, o)[0]


def _parse(b: bytes):
    if b is None or len(b) < 20:
        raise GlbError("fichier trop court")
    if _u32(b, 0) != MAGIC:
        raise GlbError("signature « glTF » absente")
    if _u32(b, 4) != 2:
        raise GlbError("version " + str(_u32(b, 4)) + " (glTF 2 attendu)")
    length = _u32(b, 8)
    if length > len(b):
        raise GlbError("longueur déclarée " + str(length) + " > taille du fichier " + str(len(b)))
    o = 12
    doc = None
    binary = None
    while o + 8 <= length:
        clen = _u32(b, o)
        ctype = _u32(b, o + 4)
        if o + 8 + clen > length:
            raise GlbError("bloc tronqué")
        if ctype == CHUNK_JSON:
            if doc is not None:
                raise GlbError("deux blocs JSON")
            raw = bytes(b[o + 8:o + 8 + clen]).rstrip(b" \x00")
            try:
                doc = json_strict.parse_bytes(raw)
            except json_strict.JsonError as e:
                raise GlbError("JSON illisible : " + str(e)) from None
        elif ctype == CHUNK_BIN:
            if binary is not None:
                raise GlbError("deux blocs binaires")
            if doc is None:
                raise GlbError("bloc binaire avant le bloc JSON")
            binary = bytes(b[o + 8:o + 8 + clen])
        o += 8 + clen
    if not isinstance(doc, dict):
        raise GlbError("bloc JSON absent")
    asset = doc.get("asset")
    if not isinstance(asset, dict) or not isinstance(asset.get("version"), str) or not asset["version"].startswith("2."):
        raise GlbError("asset.version 2.x attendu")
    required = doc.get("extensionsRequired")
    if isinstance(required, list) and required:
        raise GlbError("extensions requises non prises en charge : " + ", ".join(str(r) for r in required))
    buffers = doc.get("buffers") or []
    if not isinstance(buffers, list):
        raise GlbError("buffers : tableau attendu")
    data = []
    for i, buf in enumerate(buffers):
        if not isinstance(buf, dict):
            raise GlbError("buffers[" + str(i) + "] : objet attendu")
        declared = _int(buf, "byteLength", "buffers[" + str(i) + "]")
        uri = buf.get("uri")
        if uri is None:
            if i != 0 or binary is None:
                raise GlbError("buffers[" + str(i) + "] sans URI et sans bloc binaire")
            if declared > len(binary):
                raise GlbError("buffers[0] annonce " + str(declared) + " octets, le bloc binaire en a " + str(len(binary)))
            data.append(binary)
        elif isinstance(uri, str) and uri.startswith("data:"):
            comma = uri.find(",")
            if comma < 0 or not uri[:comma].endswith(";base64"):
                raise GlbError("buffers[" + str(i) + "] : URI data: base64 attendue")
            try:
                payload = base64.b64decode(uri[comma + 1:], validate=True)
            except (binascii.Error, ValueError):
                raise GlbError("buffers[" + str(i) + "] : base64 invalide") from None
            if declared > len(payload):
                raise GlbError("buffers[" + str(i) + "] plus court que déclaré")
            data.append(payload)
        else:
            raise GlbError("buffers[" + str(i) + "] : tampon externe non pris en charge (GLB autonome attendu)")
    return doc, data


def _int(o, key: str, path: str, default: int = -1) -> int:
    v = o.get(key) if isinstance(o, dict) else None
    if v is None:
        if default >= 0:
            return default
        raise GlbError(path + "." + key + " manquant")
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != math.floor(v) or v < 0 or v > 2147483647:
        raise GlbError(path + "." + key + " : entier positif attendu")
    return int(v)


def _at(doc: dict, name: str, index: int, origin: str):
    a = doc.get(name)
    if not isinstance(a, list) or index < 0 or index >= len(a) or not isinstance(a[index], dict):
        raise GlbError(origin + " : " + name + "[" + str(index) + "] inexistant")
    return a[index]


_COMPONENT_SIZE = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
_COMPONENTS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}
_FORMAT = {5120: "b", 5121: "B", 5122: "h", 5123: "H", 5125: "I", 5126: "f"}


def _locate(doc, buffers, acc, path, comps, ctype, count):
    view_index = _int(acc, "bufferView", path)
    view = _at(doc, "bufferViews", view_index, path)
    vpath = "bufferViews[" + str(view_index) + "]"
    buffer_index = _int(view, "buffer", vpath)
    if buffer_index >= len(buffers):
        raise GlbError(vpath + " : tampon " + str(buffer_index) + " inexistant")
    buf = buffers[buffer_index]
    view_offset = _int(view, "byteOffset", vpath, 0)
    view_length = _int(view, "byteLength", vpath)
    if view_offset + view_length > len(buf):
        raise GlbError(vpath + " hors de son tampon")
    if ctype not in _COMPONENT_SIZE:
        raise GlbError("componentType " + str(ctype) + " inconnu")
    elem = comps * _COMPONENT_SIZE[ctype]
    declared_stride = _int(view, "byteStride", vpath, 0)
    stride = declared_stride if declared_stride > 0 else elem
    if stride < elem:
        raise GlbError(vpath + " : byteStride " + str(stride) + " < taille d'un élément " + str(elem))
    acc_offset = _int(acc, "byteOffset", path, 0)
    start = view_offset + acc_offset
    if count > 0 and acc_offset + (count - 1) * stride + elem > view_length:
        raise GlbError(path + " déborde de sa vue")
    return buf, start, stride, elem


def _raw_values(buf, start, stride, elem, ctype, comps, count) -> list:
    fmt = _FORMAT[ctype]
    size = _COMPONENT_SIZE[ctype]
    if stride == elem:
        arr = array(fmt)
        arr.frombytes(bytes(buf[start:start + count * elem]))
        if _BIG_ENDIAN and size > 1:
            arr.byteswap()
        return arr.tolist()
    out = []
    unpack = struct.Struct("<" + fmt * comps).unpack_from
    for i in range(count):
        out.extend(unpack(buf, start + i * stride))
    return out


def _read_floats(doc, buffers, accessor_index, expected, what) -> list:
    acc = _at(doc, "accessors", accessor_index, what)
    path = "accessors[" + str(accessor_index) + "]"
    if acc.get("sparse") is not None:
        raise GlbError(path + " : accesseur creux non pris en charge")
    comps = _COMPONENTS.get(acc.get("type") if isinstance(acc.get("type"), str) else "")
    if comps is None:
        raise GlbError("type d'accesseur « " + str(acc.get("type")) + " » inconnu")
    if comps != expected:
        raise GlbError(what + " : " + str(expected) + " composantes attendues, " + str(comps) + " trouvées")
    ctype = _int(acc, "componentType", path)
    normalized = acc.get("normalized") is True
    if ctype != 5126 and not normalized:
        raise GlbError(what + " : flottants ou entiers normalisés attendus")
    if ctype not in _COMPONENT_SIZE or ctype == 5125:
        raise GlbError(what + " : type de composante " + str(ctype) + " non pris en charge")
    count = _int(acc, "count", path)
    if acc.get("bufferView") is None:
        return [0.0] * (count * comps)  # glTF : accesseur sans vue = zéros
    buf, start, stride, elem = _locate(doc, buffers, acc, path, comps, ctype, count)
    vals = _raw_values(buf, start, stride, elem, ctype, comps, count)
    if ctype == 5121:
        vals = [v / 255.0 for v in vals]
    elif ctype == 5120:
        vals = [max(v / 127.0, -1.0) for v in vals]
    elif ctype == 5123:
        vals = [v / 65535.0 for v in vals]
    elif ctype == 5122:
        vals = [max(v / 32767.0, -1.0) for v in vals]
    else:
        for v in vals:
            if not math.isfinite(v):
                raise GlbError(what + " : valeur non finie")
    return vals


def _read_indices(doc, buffers, accessor_index, vertex_count, what) -> list:
    acc = _at(doc, "accessors", accessor_index, what)
    path = "accessors[" + str(accessor_index) + "]"
    if acc.get("sparse") is not None:
        raise GlbError(path + " : accesseur creux non pris en charge")
    if acc.get("type") != "SCALAR":
        raise GlbError(what + " : indices SCALAR attendus")
    ctype = _int(acc, "componentType", path)
    if ctype not in (5121, 5123, 5125):
        raise GlbError(what + " : indices entiers non signés attendus")
    count = _int(acc, "count", path)
    if acc.get("bufferView") is None:
        raise GlbError(what + " : indices sans vue")
    buf, start, stride, elem = _locate(doc, buffers, acc, path, 1, ctype, count)
    vals = _raw_values(buf, start, stride, elem, ctype, 1, count)
    for v in vals:
        if v >= vertex_count:
            raise GlbError(what + " : indice " + str(v) + " ≥ " + str(vertex_count) + " sommets")
    return vals


def _finite_list(v, n, path) -> list:
    if not isinstance(v, list) or len(v) != n:
        raise GlbError(path + " : " + str(n) + " nombres attendus")
    out = []
    for x in v:
        if isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x):
            raise GlbError(path + " : nombre fini attendu")
        out.append(float(x))
    return out


def _node_matrix(node: dict, path: str) -> list:
    """Matrice 4 × 4 du nœud, colonne majeure (m[ligne + 4 · colonne])."""
    m = node.get("matrix")
    if m is not None:
        return _finite_list(m, 16, path + ".matrix")
    tx, ty, tz = _finite_list(node["translation"], 3, path + ".translation") if "translation" in node else (0.0, 0.0, 0.0)
    qx, qy, qz, qw = _finite_list(node["rotation"], 4, path + ".rotation") if "rotation" in node else (0.0, 0.0, 0.0, 1.0)
    sx, sy, sz = _finite_list(node["scale"], 3, path + ".scale") if "scale" in node else (1.0, 1.0, 1.0)
    n = math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
    if not n > 0:
        raise GlbError(path + ".rotation nulle")
    qx, qy, qz, qw = qx / n, qy / n, qz / n, qw / n
    xx, yy, zz = qx * qx, qy * qy, qz * qz
    xy, xz, yz = qx * qy, qx * qz, qy * qz
    wx, wy, wz = qw * qx, qw * qy, qw * qz
    return [
        (1 - 2 * (yy + zz)) * sx, 2 * (xy + wz) * sx, 2 * (xz - wy) * sx, 0.0,
        2 * (xy - wz) * sy, (1 - 2 * (xx + zz)) * sy, 2 * (yz + wx) * sy, 0.0,
        2 * (xz + wy) * sz, 2 * (yz - wx) * sz, (1 - 2 * (xx + yy)) * sz, 0.0,
        tx, ty, tz, 1.0,
    ]


def _multiply(a: list, b: list) -> list:
    r = [0.0] * 16
    for col in range(4):
        for row in range(4):
            r[col * 4 + row] = sum(a[k * 4 + row] * b[col * 4 + k] for k in range(4))
    return r


_IDENTITY = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]


class _Accum:
    def __init__(self):
        self.positions = []
        self.normals = []
        self.uvs = []
        self.all_normals = True
        self.all_uvs = True
        self.slot_order = []
        self.slots = {}
        self.materials = {}
        self.primitives = 0


def _material_of(doc: dict, prim: dict) -> GltfMaterial:
    m = GltfMaterial()
    if prim.get("material") is None:
        return m
    mat = _at(doc, "materials", _int(prim, "material", "primitive"), "primitive")
    if isinstance(mat.get("name"), str):
        m.name = mat["name"]
    pbr = mat.get("pbrMetallicRoughness")
    if isinstance(pbr, dict):
        bc = pbr.get("baseColorFactor")
        if isinstance(bc, list) and len(bc) == 4 and all(isinstance(c, (int, float)) and not isinstance(c, bool) for c in bc):
            m.base_color = [min(1.0, max(0.0, float(c))) for c in bc]
        for key, attr in (("metallicFactor", "metallic"), ("roughnessFactor", "roughness")):
            v = pbr.get(key)
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                setattr(m, attr, min(1.0, max(0.0, float(v))))
    m.double_sided = mat.get("doubleSided") is True
    return m


def _add_mesh(doc, buffers, mesh_index: int, world: list, acc: _Accum) -> None:
    mesh = _at(doc, "meshes", mesh_index, "nœud")
    prims = mesh.get("primitives")
    if not isinstance(prims, list):
        raise GlbError("meshes[" + str(mesh_index) + "] sans primitives")
    a, b, c = world[0], world[4], world[8]
    d, e, f = world[1], world[5], world[9]
    g, h, k = world[2], world[6], world[10]
    det = a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g)
    if not abs(det) > 1e-20:
        raise GlbError("transformation de nœud dégénérée")
    # Inverse de la partie 3 × 3, rangée par lignes : n' = M⁻ᵀ n.
    inv = [
        (e * k - f * h) / det, -(b * k - c * h) / det, (b * f - c * e) / det,
        -(d * k - f * g) / det, (a * k - c * g) / det, -(a * f - c * d) / det,
        (d * h - e * g) / det, -(a * h - b * g) / det, (a * e - b * d) / det,
    ]
    flip = det < 0
    for p, prim in enumerate(prims):
        what = "meshes[" + str(mesh_index) + "].primitives[" + str(p) + "]"
        if not isinstance(prim, dict):
            raise GlbError(what + " : objet attendu")
        mode = _int(prim, "mode", what, 4)
        if mode != 4:
            raise GlbError(what + " : mode " + str(mode) + " (triangles attendus)")
        attrs = prim.get("attributes")
        if not isinstance(attrs, dict) or attrs.get("POSITION") is None:
            raise GlbError(what + " : POSITION absent")
        if prim.get("targets") is not None:
            raise GlbError(what + " : cibles de morphose non prises en charge")
        pos = _read_floats(doc, buffers, _int(attrs, "POSITION", what), 3, what + ".POSITION")
        vcount = len(pos) // 3
        nrm = _read_floats(doc, buffers, _int(attrs, "NORMAL", what), 3, what + ".NORMAL") if attrs.get("NORMAL") is not None else None
        uv = _read_floats(doc, buffers, _int(attrs, "TEXCOORD_0", what), 2, what + ".TEXCOORD_0") if attrs.get("TEXCOORD_0") is not None else None
        if nrm is not None and len(nrm) != len(pos):
            raise GlbError(what + " : NORMAL et POSITION de longueurs différentes")
        if uv is not None and len(uv) != vcount * 2:
            raise GlbError(what + " : TEXCOORD_0 et POSITION de longueurs différentes")
        if prim.get("indices") is not None:
            indices = _read_indices(doc, buffers, _int(prim, "indices", what), vcount, what + ".indices")
        else:
            indices = list(range(vcount))
        if len(indices) % 3 != 0:
            raise GlbError(what + " : " + str(len(indices)) + " indices (multiple de 3 attendu)")
        base = len(acc.positions)
        w = world
        for i in range(vcount):
            x, y, z = pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]
            acc.positions.append((
                w[0] * x + w[4] * y + w[8] * z + w[12],
                w[1] * x + w[5] * y + w[9] * z + w[13],
                w[2] * x + w[6] * y + w[10] * z + w[14],
            ))
        if nrm is not None:
            for i in range(vcount):
                nx, ny, nz = nrm[3 * i], nrm[3 * i + 1], nrm[3 * i + 2]
                tx = inv[0] * nx + inv[3] * ny + inv[6] * nz
                ty = inv[1] * nx + inv[4] * ny + inv[7] * nz
                tz = inv[2] * nx + inv[5] * ny + inv[8] * nz
                ln = math.sqrt(tx * tx + ty * ty + tz * tz)
                acc.normals.append((tx / ln, ty / ln, tz / ln) if ln > 0 else (0.0, 1.0, 0.0))
        else:
            acc.all_normals = False
            acc.normals.extend([(0.0, 1.0, 0.0)] * vcount)
        if uv is not None:
            acc.uvs.extend((uv[2 * i], uv[2 * i + 1]) for i in range(vcount))
        else:
            acc.all_uvs = False
            acc.uvs.extend([(0.0, 0.0)] * vcount)
        material = _material_of(doc, prim)
        slot = material.name
        if slot not in acc.slots:
            acc.slots[slot] = []
            acc.slot_order.append(slot)
            acc.materials[slot] = material
        target = acc.slots[slot]
        for t in range(0, len(indices), 3):
            i0, i1, i2 = indices[t], indices[t + 1], indices[t + 2]
            if flip:
                i1, i2 = i2, i1
            target.extend((base + i0, base + i1, base + i2))
        acc.primitives += 1


def _visit(doc, buffers, index: int, parent: list, acc: _Accum, visiting: set, depth: int) -> None:
    if depth > MAX_NODE_DEPTH:
        raise GlbError("hiérarchie de nœuds de plus de " + str(MAX_NODE_DEPTH) + " niveaux")
    if index in visiting:
        raise GlbError("nœud " + str(index) + " visité deux fois (cycle ou nœud partagé)")
    visiting.add(index)
    node = _at(doc, "nodes", index, "scène")
    path = "nodes[" + str(index) + "]"
    world = _multiply(parent, _node_matrix(node, path))
    if node.get("mesh") is not None:
        _add_mesh(doc, buffers, _int(node, "mesh", path), world, acc)
    children = node.get("children")
    if isinstance(children, list):
        for c in children:
            if isinstance(c, bool) or not isinstance(c, int):
                raise GlbError(path + ".children : indices entiers attendus")
            _visit(doc, buffers, c, world, acc, visiting, depth + 1)


def read(data, name: str) -> MeshData:
    """Lit un GLB et renvoie son maillage (toutes les primitives de la scène, transformations
    appliquées) dans l'espace d'Unreal."""
    doc, buffers = _parse(bytes(data))
    nodes = doc.get("nodes")
    roots = []
    scenes = doc.get("scenes")
    if isinstance(scenes, list) and scenes:
        scene_index = _int(doc, "scene", "(racine)") if doc.get("scene") is not None else 0
        scene = _at(doc, "scenes", scene_index, "scene")
        for n in scene.get("nodes") or []:
            if isinstance(n, bool) or not isinstance(n, int):
                raise GlbError("scenes[" + str(scene_index) + "].nodes : indices entiers attendus")
            roots.append(n)
    elif isinstance(nodes, list):
        children = set()
        for n in nodes:
            if isinstance(n, dict) and isinstance(n.get("children"), list):
                children.update(c for c in n["children"] if isinstance(c, int))
        roots = [i for i in range(len(nodes)) if i not in children]
    acc = _Accum()
    visiting = set()
    for r in roots:
        _visit(doc, buffers, r, _IDENTITY, acc, visiting, 0)
    if acc.primitives == 0:
        raise GlbError("aucun maillage dans la scène")
    mesh = MeshData(name)
    mesh.positions = [space.point(p) for p in acc.positions]
    if acc.all_normals:
        mesh.normals = [space.vector(n) for n in acc.normals]
    if acc.all_uvs:
        mesh.uvs = list(acc.uvs)
    for slot in acc.slot_order:
        mesh.submeshes.append(SubMesh(slot, acc.materials[slot], acc.slots[slot]))
    mesh.compute_bounds()
    return mesh
