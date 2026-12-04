"""Import d'un scan CC0 (glTF publié par son éditeur) -> asset Terraloom normalisé (lot 3C-1).

Dans Blender 4.5 LTS, sans interface :

    blender --background --factory-startup --python ingest.py -- <spec.json> <sortie/>

``spec.json`` (écrit par ``starter-catalog/scripts/build-files.ts``) :

    {
      "assetId": "starter.rock.boulder",
      "category": "rock",                       // ASSET_STANDARD.maxTriangles : budget du LOD0
      "source": "C:/…/boulder_01_1k.gltf",      // fichier déjà vérifié (URL + SHA-256) par l'appelant
      "objects": ["shrub_02_a"] | null,         // objets retenus, par nom (tous si null)
      "slots": [{"slot": "rock.boulder", "kind": "solid" | "foliage",
                 "baseColor": "<jpg|png>" | null, "opacity": "<jpg|png>" | null}],
      "materialSlots": {"boulder_01": 0},       // matériau de la source -> emplacement (0 sinon)
      "n0MaxBytes": 49152,                      // plafond du dernier niveau (repli N0, ARCHITECTURE.md §2.4)
      "simplifier": {"exchange": "C:/…/echange"} | null     // réduction par meshoptimizer [lot S1]
    }

Réduction [lot S1, D-034] : avec ``simplifier`` et sans emplacement de feuillage, chaque niveau est réduit
depuis la source pleine résolution par meshoptimizer (``simplifyWithAttributes`` : métrique des quadriques
étendue aux normales et aux UV, coutures d'attributs soudées, frontières de matériaux verrouillées), appelé
par l'appelant à travers un dossier d'échange (ce module ne lance aucun programme : demande ``req-NNN.tlms``
déposée, réponse ``req-NNN.tlmo`` attendue, écrite par ``build-files.ts`` qui appelle ``meshopt-lods.mjs``) : les normales et les UV du scan sont GARDÉES (celles de la source, cohérentes
avec sa carte de normales), au lieu d'être recalculées après une réduction qui les ignore. Sans ``simplifier``,
ou pour le feuillage, la réduction reste le Decimate « collapse » de Blender (lot 3C-1).

Étapes : import, objets retenus fusionnés, transformations appliquées (le glTF est en mètres),
soudure et nettoyage, puis pour chaque niveau une réduction depuis la SOURCE (Decimate « collapse »
de Blender, qui garde les UV du scan ; si le feuillage ne descend plus, des morceaux entiers en sont
élagués et les autres grossis pour garder sa couverture), normales pondérées par l'aire (WeightedNormal),
triangulation. Repère glTF (Y en haut), pivot au centre de l'emprise, base à Y = 0, le même décalage
pour tous les niveaux. LOD0 au budget de la catégorie, LOD k au plafond strict de
``lodTriangleRatios`` ; le dernier niveau maillé est réduit encore s'il dépasse ``n0MaxBytes``.

Écrit dans sortie/ : lod0.glb … (UV d'origine, mode « atlas », textures NON embarquées : le
matériau de la palette les porte, en N1 chez l'éditeur), imposter_baseColor.png et
imposter_normal.png pour ``imposterCategories``, collision.glb si la collision en demande un,
thumb_*.png et ingest.json (bilan, ``metricsHash``, niveaux, octets et SHA-256).

Les fonctions sans ``bpy`` (repère, pivot, cibles, élagage, construction des fichiers) sont
testées en Python seul (``python/tests/test_ingest.py``).
"""

from __future__ import annotations

import hashlib
import json
import math
import sys
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

if not globals().get("__package__"):  # lancé par « blender --python ingest.py »
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from terraloom_blender import export, lods, metrics  # noqa: E402
from terraloom_blender import imposter as imposters  # noqa: E402
from terraloom_blender import thumbnails as vignettes  # noqa: E402
from terraloom_blender.normalize import TriMesh  # noqa: E402
from terraloom_blender.textures import Image, _bilinear  # noqa: E402
from terraloom_blender.validate import STANDARD, needs_imposter  # noqa: E402

Vec3 = Tuple[float, float, float]
Vec2 = Tuple[float, float]

#: Version du module (entre dans le bilan, pas dans ``metricsHash``).
INGEST_VERSION = 1
#: La réduction « collapse » ne descend pas sous cette fraction de la cible demandée : au-delà, ce qui
#: reste de feuillage (cartes de deux triangles que « collapse » ne sait plus réduire) est élagué.
FOLIAGE_COLLAPSE_FLOOR = 0.5
#: Grossissement maximal d'un morceau de feuillage gardé (garde la couverture sans boules).
FOLIAGE_MAX_GROWTH = 1.6
#: Soudure des sommets confondus (m).
WELD_M = 1e-5
#: Côté maximal des textures lues pour l'imposteur (px).
SAMPLER_MAX_PX = 512
#: Poids des attributs pour meshoptimizer (normale x, y, z, u, v) [lot S1, D-034].
SIMPLIFIER_WEIGHTS = (0.5, 0.5, 0.5, 1.0, 1.0)


# =====================================================================================
# partie pure (sans bpy)
# =====================================================================================


class LodMesh:
    """Un niveau extrait : sommets (repère glTF, pivot appliqué), triangles, emplacement par
    triangle, normales et UV par coin (UV de Blender : v vers le haut)."""

    __slots__ = ("positions", "tris", "mats", "normals", "uvs")

    def __init__(self, positions: List[Vec3], tris: List[Tuple[int, int, int]], mats: List[int], normals: List[Tuple[Vec3, Vec3, Vec3]], uvs: List[Tuple[Vec2, Vec2, Vec2]]) -> None:
        self.positions = positions
        self.tris = tris
        self.mats = mats
        self.normals = normals
        self.uvs = uvs

    @property
    def triangle_count(self) -> int:
        return len(self.tris)

    def trimesh(self) -> TriMesh:
        return TriMesh(list(self.positions), list(self.tris), list(self.mats), [True] * len(self.tris))


def to_y_up(p: Sequence[float]) -> Vec3:
    """Blender (Z en haut) -> glTF (Y en haut) : (x, y, z) -> (x, z, −y)."""
    return (float(p[0]), float(p[2]), -float(p[1]))


def pivot_offset(positions: Sequence[Vec3]) -> Vec3:
    """Décalage qui pose la base à Y = 0 et centre l'emprise (boîte en X et Z) sur l'origine."""
    xs = [p[0] for p in positions]
    ys = [p[1] for p in positions]
    zs = [p[2] for p in positions]
    return (-(min(xs) + max(xs)) / 2.0, -min(ys), -(min(zs) + max(zs)) / 2.0)


def level_count(category: str) -> int:
    """Niveaux maillés : l'imposteur tient lieu du dernier pour ``imposterCategories``."""
    ratios = STANDARD["lodTriangleRatios"]
    return len(ratios) - 1 if needs_imposter(category) else len(ratios)


def lod_targets(source_triangles: int, category: str) -> List[int]:
    """Cibles de triangles : LOD0 au budget de la catégorie (ou la source si elle est plus légère),
    puis le plafond STRICT de chaque niveau (sans la tolérance ``lodRatioTolerance``)."""
    budget = int(STANDARD["maxTriangles"][category])
    lod0 = min(source_triangles, budget)
    ratios = STANDARD["lodTriangleRatios"]
    out = [lod0]
    for k in range(1, level_count(category)):
        out.append(max(4, int(math.floor(lod0 * float(ratios[k])))))
    return out


def _parts(tris: Sequence[Tuple[int, int, int]]) -> List[List[int]]:
    """Morceaux connexes (par sommet partagé), triangles dans l'ordre, morceaux par premier triangle."""
    parent: Dict[int, int] = {}

    def find(x: int) -> int:
        while parent.setdefault(x, x) != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for a, b, c in tris:
        ra, rb, rc = find(a), find(b), find(c)
        if rb != ra:
            parent[rb] = ra
        if rc != find(ra):
            parent[find(rc)] = find(ra)
    groups: Dict[int, List[int]] = {}
    for t, tri in enumerate(tris):
        groups.setdefault(find(tri[0]), []).append(t)
    return sorted(groups.values(), key=lambda g: g[0])


def _area(p: Sequence[Vec3], tri: Tuple[int, int, int]) -> float:
    a, b, c = p[tri[0]], p[tri[1]], p[tri[2]]
    u = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
    v = (c[0] - a[0], c[1] - a[1], c[2] - a[2])
    x = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
    return 0.5 * math.sqrt(x[0] * x[0] + x[1] * x[1] + x[2] * x[2])


def _part_key(p: Sequence[Vec3], tris: Sequence[Tuple[int, int, int]], part: Sequence[int]) -> int:
    """Rang déterministe d'un morceau : hachage de son centre arrondi au millimètre."""
    n = 0
    sx = sy = sz = 0.0
    for t in part:
        for v in tris[t]:
            q = p[v]
            sx += q[0]
            sy += q[1]
            sz += q[2]
            n += 1
    key = f"{round(sx / n * 1000)}:{round(sy / n * 1000)}:{round(sz / n * 1000)}"
    return int.from_bytes(hashlib.sha256(key.encode("ascii")).digest()[:8], "big")


def prune(mesh: LodMesh, target: int, slots: Sequence[bool]) -> LodMesh:
    """Élague des morceaux ENTIERS des emplacements de feuillage (``slots[i]`` vrai) jusqu'à
    ``target`` triangles, dans un ordre déterministe ; les morceaux gardés grossissent autour de leur
    centre pour garder l'aire du feuillage (au plus ``FOLIAGE_MAX_GROWTH``). Le reste est intact."""
    if mesh.triangle_count <= target:
        return mesh
    parts = _parts(mesh.tris)
    foliage = [g for g in parts if slots[mesh.mats[g[0]]]]
    fixed = sum(len(g) for g in parts if not slots[mesh.mats[g[0]]])
    budget = max(0, target - fixed)
    order = sorted(foliage, key=lambda g: (_part_key(mesh.positions, mesh.tris, g), g[0]))
    keep: List[List[int]] = []
    used = 0
    for g in order:
        if used + len(g) <= budget:
            keep.append(g)
            used += len(g)
    total_area = sum(_area(mesh.positions, mesh.tris[t]) for g in foliage for t in g)
    kept_area = sum(_area(mesh.positions, mesh.tris[t]) for g in keep for t in g)
    growth = 1.0 if kept_area <= 0.0 else min(FOLIAGE_MAX_GROWTH, math.sqrt(total_area / kept_area))
    kept_tris = sorted([t for g in parts if not slots[mesh.mats[g[0]]] for t in g] + [t for g in keep for t in g])
    grow_of: Dict[int, Vec3] = {}
    for g in keep:
        vs = sorted({v for t in g for v in mesh.tris[t]})
        c = (sum(mesh.positions[v][0] for v in vs) / len(vs), sum(mesh.positions[v][1] for v in vs) / len(vs), sum(mesh.positions[v][2] for v in vs) / len(vs))
        for v in vs:
            grow_of[v] = c
    remap: Dict[int, int] = {}
    positions: List[Vec3] = []
    tris: List[Tuple[int, int, int]] = []
    for t in kept_tris:
        out = []
        for v in mesh.tris[t]:
            if v not in remap:
                remap[v] = len(positions)
                p = mesh.positions[v]
                c = grow_of.get(v)
                positions.append(p if c is None else (c[0] + (p[0] - c[0]) * growth, c[1] + (p[1] - c[1]) * growth, c[2] + (p[2] - c[2]) * growth))
            out.append(remap[v])
        tris.append((out[0], out[1], out[2]))
    return LodMesh(positions, tris, [mesh.mats[t] for t in kept_tris], [mesh.normals[t] for t in kept_tris], [mesh.uvs[t] for t in kept_tris])


class Wedges:
    """Sommets d'attributs (« wedges ») d'un niveau : position (indice du sommet), normale, UV, emplacement."""

    __slots__ = ("vertex", "normal", "uv", "mat", "lock", "tris")

    def __init__(self) -> None:
        self.vertex: List[int] = []
        self.normal: List[Vec3] = []
        self.uv: List[Vec2] = []
        self.mat: List[int] = []
        self.lock: List[int] = []
        self.tris: List[Tuple[int, int, int]] = []


def build_wedges(mesh: LodMesh) -> Wedges:
    """Un wedge par (sommet, normale, UV, emplacement) distincts, dans l'ordre de première apparition ;
    verrouillés : les wedges d'un sommet partagé par plusieurs emplacements (frontière de matériaux)."""
    w = Wedges()
    index: Dict[Tuple[int, int, int, int, int, int, int], int] = {}
    mats_of: Dict[int, set] = {}
    for t, tri in enumerate(mesh.tris):
        m = mesh.mats[t]
        out = []
        for k in range(3):
            v = tri[k]
            n = mesh.normals[t][k]
            uv = mesh.uvs[t][k]
            key = (v, round(n[0] * 1e5), round(n[1] * 1e5), round(n[2] * 1e5), round(uv[0] * 1e6), round(uv[1] * 1e6), m)
            i = index.get(key)
            if i is None:
                i = index[key] = len(w.vertex)
                w.vertex.append(v)
                w.normal.append((float(n[0]), float(n[1]), float(n[2])))
                w.uv.append((float(uv[0]), float(uv[1])))
                w.mat.append(m)
            out.append(i)
            mats_of.setdefault(v, set()).add(m)
        w.tris.append((out[0], out[1], out[2]))
    w.lock = [1 if len(mats_of[v]) > 1 else 0 for v in w.vertex]
    return w


def simplifier_input(mesh: LodMesh, w: Wedges, targets: Sequence[int], weights: Sequence[float] = SIMPLIFIER_WEIGHTS) -> bytes:
    """Fichier d'entrée de ``meshopt-lods.mjs`` (voir ce script)."""
    import struct

    n = len(w.vertex)
    parts = [b"TLMS", struct.pack("<IIII", 1, n, len(w.tris), len(targets)), struct.pack("<5f", *weights), struct.pack("<%dI" % len(targets), *targets)]
    pos: List[float] = []
    for v in w.vertex:
        p = mesh.positions[v]
        pos.extend((p[0], p[1], p[2]))
    parts.append(struct.pack("<%df" % len(pos), *pos))
    attrs: List[float] = []
    for i in range(n):
        nn = w.normal[i]
        uv = w.uv[i]
        attrs.extend((nn[0], nn[1], nn[2], uv[0], uv[1]))
    parts.append(struct.pack("<%df" % len(attrs), *attrs))
    lock = bytes(w.lock) + b"\0" * ((-n) % 4)
    parts.append(lock)
    idx: List[int] = [i for tri in w.tris for i in tri]
    parts.append(struct.pack("<%dI" % len(idx), *idx))
    return b"".join(parts)


def simplifier_output(data: bytes) -> List[Tuple[List[Tuple[int, int, int]], float]]:
    """Niveaux lus dans le fichier de sortie : triangles (indices de wedges) et erreur relative."""
    import struct

    if data[:4] != b"TLMO":
        raise ValueError("sortie du simplificateur : signature TLMO attendue")
    (k,) = struct.unpack_from("<I", data, 4)
    o = 8
    out = []
    for _ in range(k):
        c, err = struct.unpack_from("<If", data, o)
        o += 8
        flat = struct.unpack_from("<%dI" % (3 * c), data, o)
        o += 12 * c
        out.append(([(flat[3 * i], flat[3 * i + 1], flat[3 * i + 2]) for i in range(c)], float(err)))
    return out


def level_from_wedges(mesh: LodMesh, w: Wedges, tris: Sequence[Tuple[int, int, int]]) -> LodMesh:
    """Niveau réduit : sommets de la source (positions inchangées par meshoptimizer), normales et UV des wedges,
    sommets renumérotés par premier usage."""
    remap: Dict[int, int] = {}
    positions: List[Vec3] = []
    out_tris: List[Tuple[int, int, int]] = []
    normals: List[Tuple[Vec3, Vec3, Vec3]] = []
    uvs: List[Tuple[Vec2, Vec2, Vec2]] = []
    mats: List[int] = []
    for tri in tris:
        vs = []
        for i in tri:
            v = w.vertex[i]
            j = remap.get(v)
            if j is None:
                j = remap[v] = len(positions)
                positions.append(mesh.positions[v])
            vs.append(j)
        if vs[0] == vs[1] or vs[1] == vs[2] or vs[0] == vs[2]:
            continue
        out_tris.append((vs[0], vs[1], vs[2]))
        normals.append((w.normal[tri[0]], w.normal[tri[1]], w.normal[tri[2]]))
        uvs.append((w.uv[tri[0]], w.uv[tri[1]], w.uv[tri[2]]))
        mats.append(w.mat[tri[0]])
    return LodMesh(positions, out_tris, mats, normals, uvs)


#: Attente maximale (s) de la réponse du simplificateur dans le dossier d'échange.
SIMPLIFIER_TIMEOUT_S = 600.0


def meshopt_levels(mesh: LodMesh, targets: Sequence[int], exchange: str, timeout_s: float = SIMPLIFIER_TIMEOUT_S) -> Tuple[List[LodMesh], List[float]]:
    """Niveaux réduits par meshoptimizer, à travers le dossier d'échange ``exchange`` : la demande ``req-NNN.tlms``
    (``simplifier_input``) y est déposée d'un bloc (fichier temporaire renommé), puis la réponse ``req-NNN.tlmo``
    (``simplifier_output``) est attendue (``req-NNN.err`` : échec). L'appelant (``build-files.ts``) sert les demandes ;
    aucun programme n'est lancé d'ici (garde de sécurité du blender-sdk)."""
    import time

    w = build_wedges(mesh)
    d = Path(exchange)
    d.mkdir(parents=True, exist_ok=True)
    seq = len(list(d.glob("req-*.tlms")))
    req = d / f"req-{seq:03d}.tlms"
    res = d / f"req-{seq:03d}.tlmo"
    err = d / f"req-{seq:03d}.err"
    part = d / f"req-{seq:03d}.part"
    part.write_bytes(simplifier_input(mesh, w, targets))
    part.replace(req)
    deadline = time.monotonic() + timeout_s
    while not res.exists():
        if err.exists():
            raise RuntimeError("simplificateur : " + err.read_text(encoding="utf-8", errors="replace")[-2000:])
        if time.monotonic() > deadline:
            raise RuntimeError(f"simplificateur : aucune réponse dans {exchange} après {timeout_s:.0f} s")
        time.sleep(0.02)
    levels = simplifier_output(res.read_bytes())
    return [level_from_wedges(mesh, w, tris) for tris, _ in levels], [err for _, err in levels]


def regrounded(levels: Sequence[LodMesh]) -> Tuple[List[LodMesh], Vec3]:
    """Même pivot pour tous les niveaux : celui du LOD0 (base à Y = 0, emprise centrée)."""
    off = pivot_offset(levels[0].positions)
    out = []
    for lv in levels:
        pos = [(p[0] + off[0], p[1] + off[1], p[2] + off[2]) for p in lv.positions]
        out.append(LodMesh(pos, lv.tris, lv.mats, lv.normals, lv.uvs))
    return out, off


def image_sampler(images: Sequence[Optional[Image]], fallback: Sequence[Tuple[float, float, float]]) -> imposters.Sampler:
    """Échantillonneur de l'imposteur : la couleur de base du scan de chaque emplacement, par UV."""

    def sample(slot: int, u: float, v: float) -> Tuple[float, float, float, float]:
        img = images[slot] if slot < len(images) else None
        if img is None:
            c = fallback[slot] if slot < len(fallback) else (0.5, 0.5, 0.5)
            return (c[0], c[1], c[2], 1.0)
        return _bilinear(img, u - math.floor(u), v - math.floor(v))

    return sample


def build_outputs(
    spec: Dict[str, Any],
    levels: Sequence[LodMesh],
    images: Sequence[Optional[Image]],
    *,
    blender_version: Optional[str],
    reduce_last: Optional[Callable[[int], LodMesh]] = None,
    thumbnails: bool = True,
) -> Tuple[Dict[str, bytes], Dict[str, Any]]:
    """Fichiers et bilan à partir des niveaux extraits (repère glTF, pivot appliqué).

    ``reduce_last(target)`` refait le dernier niveau plus léger quand son GLB dépasse ``n0MaxBytes``."""
    slots = [s["slot"] for s in spec["slots"]]
    modes = ["atlas"] * len(slots)
    category = spec["category"]
    max_bytes = int(spec.get("n0MaxBytes") or 0)
    lod0 = levels[0].trimesh()
    edges = lod0.edge_report()
    lo, hi = lod0.bounds()
    volume = lod0.signed_volume() if edges.defects == 0 else None
    payload = metrics.hash_payload(
        triangles=lod0.triangle_count,
        vertices=len(lod0.positions),
        bounds=(lo, hi),
        material_slots=slots,
        triangles_per_slot=lod0.triangles_per_slot(len(slots)),
        boundary_edges=edges.boundary,
        nonmanifold_edges=edges.nonmanifold,
        inconsistent_edges=edges.inconsistent,
        loose_vertices=lod0.loose_vertices(),
        components=len(lod0.components()),
        surface_area=lod0.surface_area(),
        volume=volume,
        uv_coverage=None,
        sockets=[],
    )
    digest = metrics.metrics_hash(payload)
    extras_base = {"ingestVersion": INGEST_VERSION, "metricsHash": digest, "assetId": spec["assetId"], "source": Path(spec["source"]).name}

    files: Dict[str, bytes] = {}
    entries: List[Dict[str, Any]] = []
    chain = list(levels)

    def write(level: int, lv: LodMesh) -> Tuple[bytes, Dict[str, int]]:
        return export.write_asset_glb(lv.trimesh(), lv.normals, lv.uvs, slots, [], dict(extras_base, lod=level), modes)

    for level, lv in enumerate(chain):
        data, info = write(level, lv)
        if level == len(chain) - 1 and max_bytes > 0 and len(data) > max_bytes and reduce_last is not None:
            target = lv.triangle_count
            while len(data) > max_bytes and target > 12:
                target = max(12, int(target * 0.8))
                lv = reduce_last(target)
                chain[level] = lv
                data, info = write(level, lv)
        name = f"lod{level}.glb"
        files[name] = data
        entries.append({"level": level, "file": name, "triangles": lv.triangle_count, "vertices": info["vertices"], "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})

    plan = lods.plan_collision(category, lod0, edges.defects == 0, chain[-1].trimesh())
    collision: Dict[str, Any] = {"type": plan.type, "reason": plan.reason, "file": None}
    if plan.mesh is not None:
        data = export.write_collision_glb(plan.mesh, dict(extras_base, collision=plan.type))
        files["collision.glb"] = data
        collision.update({"file": "collision.glb", "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})

    fallback = [lods.family_color(s) for s in slots]
    imposter: Optional[Dict[str, Any]] = None
    if needs_imposter(category):
        res = imposters.render_imposter(lod0, levels[0].normals, slots, int(STANDARD["imposterViews"]), int(STANDARD["imposterFramePx"]), levels[0].uvs, image_sampler(images, fallback))
        files[imposters.BASE_COLOR_FILE] = res.base_color
        files[imposters.NORMAL_FILE] = res.normal
        imposter = {"views": res.views, "columns": res.columns, "framePx": res.frame_px, "sizeM": list(res.size_m)}
        for key, name in (("baseColor", imposters.BASE_COLOR_FILE), ("normal", imposters.NORMAL_FILE)):
            imposter[key] = {"file": name, "bytes": len(files[name]), "sha256": hashlib.sha256(files[name]).hexdigest()}

    thumbs: List[str] = []
    if thumbnails:
        for view, png in vignettes.render_all(lod0, levels[0].normals, slots, int(spec.get("thumbnailSize") or 256)).items():
            name = vignettes.file_name(view)
            files[name] = png
            thumbs.append(name)

    report = {
        "ingestVersion": INGEST_VERSION,
        "blenderVersion": blender_version or "none",
        "assetId": spec["assetId"],
        "category": category,
        "source": spec.get("sourceStats", {}),
        "metricsHash": digest,
        "metrics": payload,
        "bounds": {"min": metrics.tidy_vec(lo), "max": metrics.tidy_vec(hi)},
        "pivotOffset": metrics.tidy_vec(spec.get("pivotOffset", (0.0, 0.0, 0.0))),
        "slots": slots,
        "lods": entries,
        "targets": spec.get("targets", []),
        "simplifier": "meshoptimizer" if spec.get("simplifierErrors") else "blender-collapse",
        "simplifierErrors": [round(e, 6) for e in spec.get("simplifierErrors", [])],
        "n0Level": len(entries) - 1,
        "imposter": imposter,
        "collision": collision,
        "thumbnails": thumbs,
    }
    files["ingest.json"] = (metrics.canonical_json(report) + "\n").encode("utf-8")
    return files, report


# =====================================================================================
# partie Blender
# =====================================================================================


def _bpy():  # noqa: ANN202 - import paresseux : le module se charge aussi hors de Blender
    import bpy  # type: ignore[import-not-found]

    return bpy


def load_source(spec: Dict[str, Any]) -> Any:
    """Importe la source, garde les objets demandés, les fusionne et applique leurs transformations.
    Renvoie l'objet fusionné (maillage soudé, sans élément isolé)."""
    bpy = _bpy()
    import bmesh  # type: ignore[import-not-found]

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(spec["source"]))
    wanted = spec.get("objects")
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH" and (not wanted or o.name in wanted)]
    if not meshes:
        raise ValueError(f"aucun objet maillé retenu dans {spec['source']} (demandés : {wanted})")
    for o in bpy.context.scene.objects:
        if o not in meshes:
            bpy.data.objects.remove(o, do_unlink=True)
    meshes.sort(key=lambda o: o.name)
    with bpy.context.temp_override(active_object=meshes[0], selected_editable_objects=meshes, selected_objects=meshes):
        if len(meshes) > 1:
            bpy.ops.object.join()
    obj = meshes[0]
    with bpy.context.temp_override(active_object=obj, selected_editable_objects=[obj], selected_objects=[obj]):
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    me = obj.data
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=WELD_M)
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context="VERTS")
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    me.update()
    return obj


def source_stats(obj: Any) -> Dict[str, Any]:
    me = obj.data
    return {"triangles": len(me.polygons), "vertices": len(me.vertices), "materials": [m.name if m else "" for m in me.materials]}


def _slot_of(spec: Dict[str, Any], obj: Any) -> List[int]:
    """Emplacement de chaque matériau de l'objet (table ``materialSlots``, 0 sinon)."""
    table = spec.get("materialSlots") or {}
    return [int(table.get(m.name if m else "", 0)) for m in obj.data.materials] or [0]


def extract(obj: Any, collapse_ratio: float, slot_map: Sequence[int]) -> LodMesh:
    """Maillage évalué (Decimate « collapse », normales pondérées, triangulation) en repère glTF."""
    bpy = _bpy()
    for m in list(obj.modifiers):
        obj.modifiers.remove(m)
    if collapse_ratio < 1.0:
        dec = obj.modifiers.new("terraloom_decimate", "DECIMATE")
        dec.decimate_type = "COLLAPSE"
        dec.ratio = max(1e-4, collapse_ratio)
        dec.use_collapse_triangulate = True
    wn = obj.modifiers.new("terraloom_normals", "WEIGHTED_NORMAL")
    wn.mode = "FACE_AREA"
    wn.weight = 50
    wn.keep_sharp = True
    obj.modifiers.new("terraloom_triangulate", "TRIANGULATE")
    dg = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(dg)
    me = ev.to_mesh()
    try:
        me.calc_loop_triangles()
        nv = len(me.vertices)
        co = [0.0] * (nv * 3)
        me.vertices.foreach_get("co", co)
        nt = len(me.loop_triangles)
        tv = [0] * (nt * 3)
        tl = [0] * (nt * 3)
        tm = [0] * nt
        me.loop_triangles.foreach_get("vertices", tv)
        me.loop_triangles.foreach_get("loops", tl)
        me.loop_triangles.foreach_get("material_index", tm)
        nl = len(me.loops)
        cn = [0.0] * (nl * 3)
        me.corner_normals.foreach_get("vector", cn)
        uv = [0.0] * (nl * 2)
        if me.uv_layers.active is not None:
            me.uv_layers.active.uv.foreach_get("vector", uv)
        positions = [to_y_up(co[i * 3 : i * 3 + 3]) for i in range(nv)]
        tris: List[Tuple[int, int, int]] = []
        normals: List[Tuple[Vec3, Vec3, Vec3]] = []
        uvs: List[Tuple[Vec2, Vec2, Vec2]] = []
        mats: List[int] = []
        for t in range(nt):
            tris.append((tv[t * 3], tv[t * 3 + 1], tv[t * 3 + 2]))
            ls = tl[t * 3 : t * 3 + 3]
            normals.append(tuple(to_y_up(cn[l * 3 : l * 3 + 3]) for l in ls))  # type: ignore[arg-type]
            uvs.append(tuple((uv[l * 2], uv[l * 2 + 1]) for l in ls))  # type: ignore[arg-type]
            mi = tm[t]
            mats.append(slot_map[mi] if mi < len(slot_map) else 0)
        return LodMesh(positions, tris, mats, normals, uvs)
    finally:
        ev.to_mesh_clear()
        for m in list(obj.modifiers):
            obj.modifiers.remove(m)


def reduce(obj: Any, source_tris: int, target: int, foliage: Sequence[bool], slot_map: Sequence[int]) -> LodMesh:
    """Un niveau d'au plus ``target`` triangles, réduit depuis la source."""
    if target >= source_tris:
        return extract(obj, 1.0, slot_map)
    has_foliage = any(foliage)
    ratio = target / source_tris
    mesh = extract(obj, ratio, slot_map)
    tries = 0
    while mesh.triangle_count > target and tries < 12 and ratio > FOLIAGE_COLLAPSE_FLOOR * target / source_tris:
        ratio *= 0.97 * target / mesh.triangle_count
        mesh = extract(obj, ratio, slot_map)
        tries += 1
    if mesh.triangle_count > target:
        mesh = prune(mesh, target, foliage) if has_foliage else mesh
    return mesh


def load_image(path: Optional[str], opacity: Optional[str]) -> Optional[Image]:
    """Couleur de base du scan (et sa couverture), réduite à ``SAMPLER_MAX_PX`` : octets sRGB."""
    if not path:
        return None
    bpy = _bpy()

    def read(p: str) -> Tuple[int, int, List[float]]:
        img = bpy.data.images.load(p, check_existing=False)
        w, h = img.size
        if max(w, h) > SAMPLER_MAX_PX:
            k = SAMPLER_MAX_PX / max(w, h)
            img.scale(max(1, int(w * k)), max(1, int(h * k)))
            w, h = img.size
        px = [0.0] * (w * h * 4)
        img.pixels.foreach_get(px)
        bpy.data.images.remove(img)
        return w, h, px

    w, h, color = read(path)
    alpha: Optional[List[float]] = None
    if opacity:
        aw, ah, a = read(opacity)
        alpha = a if (aw, ah) == (w, h) else None
    out = bytearray(w * h * 4)
    for y in range(h):
        src_row = (h - 1 - y) * w  # Blender : lignes de bas en haut
        for x in range(w):
            i = (src_row + x) * 4
            o = (y * w + x) * 4
            out[o] = max(0, min(255, int(color[i] * 255.0 + 0.5)))
            out[o + 1] = max(0, min(255, int(color[i + 1] * 255.0 + 0.5)))
            out[o + 2] = max(0, min(255, int(color[i + 2] * 255.0 + 0.5)))
            out[o + 3] = 255 if alpha is None else max(0, min(255, int(alpha[i] * 255.0 + 0.5)))
    return Image(w, h, 4, bytes(out))


def run(spec: Dict[str, Any], out_dir: Path) -> Dict[str, Any]:
    bpy = _bpy()
    obj = load_source(spec)
    stats = source_stats(obj)
    slot_map = _slot_of(spec, obj)
    foliage = [s.get("kind") == "foliage" for s in spec["slots"]]
    targets = lod_targets(stats["triangles"], spec["category"])
    simplifier = spec.get("simplifier")
    exchange = str(simplifier["exchange"]) if isinstance(simplifier, dict) and simplifier.get("exchange") else None
    errors: List[float] = []
    if exchange and not any(foliage):
        source = extract(obj, 1.0, slot_map)
        raw, errors = meshopt_levels(source, targets, exchange)
    else:
        source = None
        raw = [reduce(obj, stats["triangles"], t, foliage, slot_map) for t in targets]
    levels, off = regrounded(raw)

    def reduce_last(target: int) -> LodMesh:
        if source is not None:
            lv = meshopt_levels(source, [target], str(exchange))[0][0]
        else:
            lv = reduce(obj, stats["triangles"], target, foliage, slot_map)
        return LodMesh([(p[0] + off[0], p[1] + off[1], p[2] + off[2]) for p in lv.positions], lv.tris, lv.mats, lv.normals, lv.uvs)

    images = [load_image(s.get("baseColor"), s.get("opacity")) for s in spec["slots"]]
    full = dict(spec, sourceStats=stats, pivotOffset=off, targets=targets, simplifierErrors=errors)
    files, report = build_outputs(full, levels, images, blender_version=bpy.app.version_string, reduce_last=reduce_last)
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, data in files.items():
        tmp = out_dir / (name + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(out_dir / name)
    return report


def main(argv: Sequence[str]) -> int:
    args = list(argv)
    args = args[args.index("--") + 1 :] if "--" in args else args[1:]
    if len(args) != 2:
        print("usage : blender -b --factory-startup --python ingest.py -- <spec.json> <sortie/>", file=sys.stderr)
        return 2
    spec = json.loads(Path(args[0]).read_text(encoding="utf-8"))
    report = run(spec, Path(args[1]))
    print("ingest : " + json.dumps({k: report[k] for k in ("assetId", "metricsHash", "n0Level")}) + " " + " -> ".join(str(l["triangles"]) for l in report["lods"]))
    return 0


if __name__ == "__main__":
    try:
        code = main(sys.argv)
    except Exception as e:  # noqa: BLE001 - le code de sortie dit l'échec à l'appelant
        import traceback

        traceback.print_exc()
        code = 5
    sys.stdout.flush()
    if "bpy" in sys.modules:
        import os

        os._exit(code)
    sys.exit(code)
