"""Tests du pipeline de normalisation (jalon C9) — ``python -m unittest discover -s tests``.

Couvre, sans Blender : métriques canoniques et ``metricsHash``, normalisation (soudure,
orientation, triangulation de Delaunay contrainte, réparation des dégénérés, pivot, normales,
dépliage UV isométrique), LOD par quadriques, enveloppe convexe, proxys, collision, vignettes
(PNG décodé ici même), GLB relu octet par octet, descripteur d'asset, porte G1 et le runtime
complet en mode --dry-run (fichiers, codes de sortie, reproductibilité).

Avec Blender (ignoré proprement s'il est absent, comme dans test_ops.py) : pipeline complet sur
une recette à biseau et booléen, deux exécutions au même ``metricsHash``, même hash et mêmes
octets GLB qu'en Python pur pour un programme pur, et relecture des GLB par l'importeur glTF
officiel de Blender (une implémentation indépendante de la nôtre).
"""

from __future__ import annotations

import contextlib
import io
import json
import math
import random
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

PY_ROOT = Path(__file__).resolve().parent.parent
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))
TESTS_DIR = Path(__file__).resolve().parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

from terraloom_blender import export, imposter, lods, metrics, normalize, pipeline, runtime, thumbnails, validate  # noqa: E402
from terraloom_blender.generators import registry  # noqa: E402
from terraloom_blender.generators import shape_program as sp  # noqa: E402
from terraloom_blender.generators import tree_broadleaf  # noqa: E402
from terraloom_blender.normalize import TriMesh  # noqa: E402
from terraloom_blender.ops import PureBackend  # noqa: E402
from terraloom_blender.ops import mathutil as mu  # noqa: E402
from terraloom_blender.ops.core import GeometryError  # noqa: E402
from terraloom_blender.ops.mesh import Mesh  # noqa: E402
from test_ops import BENCH, BLENDER, INTEGRATION, RUNTIME, box, prog, recipe  # noqa: E402


# =====================================================================================
# utilitaires
# =====================================================================================


def built(params: Dict[str, Any], seed: int = 1):
    return sp.build(params, seed, PureBackend())


def normalized(params: Dict[str, Any], seed: int = 1) -> normalize.NormalizedAsset:
    r = built(params, seed)
    return normalize.normalize(r.mesh, r.materials, r.sockets)


def tri_area(p: Sequence[Sequence[float]], t: Sequence[int]) -> float:
    a, b, c = p[t[0]], p[t[1]], p[t[2]]
    u = [b[k] - a[k] for k in range(3)]
    v = [c[k] - a[k] for k in range(3)]
    n = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
    return 0.5 * math.sqrt(n[0] ** 2 + n[1] ** 2 + n[2] ** 2)


def dist(a: Sequence[float], b: Sequence[float]) -> float:
    return math.sqrt(sum((x - y) ** 2 for x, y in zip(a, b)))


def png_pixels(data: bytes) -> Tuple[int, int, List[bytes]]:
    """Décodeur PNG indépendant (RVB ou RVBA 8 bits, filtres 0 à 4) : (largeur, hauteur, lignes)."""
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    pos = 8
    width = height = 0
    bpp = 3
    idat = b""
    while pos < len(data):
        (length,) = struct.unpack(">I", data[pos : pos + 4])
        kind = data[pos + 4 : pos + 8]
        body = data[pos + 8 : pos + 8 + length]
        (crc,) = struct.unpack(">I", data[pos + 8 + length : pos + 12 + length])
        assert crc == zlib.crc32(kind + body) & 0xFFFFFFFF, kind
        if kind == b"IHDR":
            width, height, depth, ctype, _, _, interlace = struct.unpack(">IIBBBBB", body)
            assert (depth, interlace) == (8, 0) and ctype in (2, 6)
            bpp = 3 if ctype == 2 else 4
        elif kind == b"IDAT":
            idat += body
        pos += 12 + length
    raw = zlib.decompress(idat)
    stride = width * bpp
    rows: List[bytes] = []
    prev = bytearray(stride)
    for y in range(height):
        f = raw[y * (stride + 1)]
        line = bytearray(raw[y * (stride + 1) + 1 : (y + 1) * (stride + 1)])
        for i in range(stride):
            a = line[i - bpp] if i >= bpp else 0
            b = prev[i]
            c = prev[i - bpp] if i >= bpp else 0
            if f == 1:
                line[i] = (line[i] + a) & 0xFF
            elif f == 2:
                line[i] = (line[i] + b) & 0xFF
            elif f == 3:
                line[i] = (line[i] + (a + b) // 2) & 0xFF
            elif f == 4:
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 0xFF
        rows.append(bytes(line))
        prev = line
    return width, height, rows


def pixel(rows: List[bytes], x: int, y: int) -> Tuple[int, int, int]:
    r = rows[y]
    return r[3 * x], r[3 * x + 1], r[3 * x + 2]


BACKGROUND_SRGB = tuple(thumbnails._srgb8(c) for c in thumbnails.BACKGROUND)
ASSET_SRGB = tuple(thumbnails._srgb8(c) for c in thumbnails.SILHOUETTE_ASSET)
HUMAN_SRGB = tuple(thumbnails._srgb8(c) for c in thumbnails.SILHOUETTE_HUMAN)


def glb_accessor(doc: Dict[str, Any], binary: bytes, index: int) -> List[Any]:
    acc = doc["accessors"][index]
    view = doc["bufferViews"][acc["bufferView"]]
    width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[acc["type"]]
    fmt = {5126: "f", 5123: "H", 5125: "I"}[acc["componentType"]]
    size = struct.calcsize("<" + fmt)
    start = view["byteOffset"] + acc.get("byteOffset", 0)
    flat = list(struct.unpack_from(f"<{acc['count'] * width}{fmt}", binary, start))
    assert acc["count"] * width * size <= view["byteLength"]
    return flat if width == 1 else [tuple(flat[i : i + width]) for i in range(0, len(flat), width)]


DESCRIPTOR = {
    "id": "prop.bench.oak_c9",
    "version": 2,
    "title": "Banc de chêne",
    "description": "Banc de place de village, deux places assises.",
    "category": "prop",
    "tags": ["bench", "street.furniture"],
    "biomes": ["temperate.forest"],
    "styleIds": ["medieval.timber"],
    "license": "CC0-1.0",
    "author": "contributeur-c9",
    "materials": {"wood.planks": {"defaultMaterialId": "wood.oak_planks", "tintable": False}},
}

RIGID = prog(
    {"op": "box", "id": "seat", "size": [1.8, 0.08, 0.45], "at": [0.3, 0.45, 0.1], "material": "wood.planks"},
    {"op": "box", "id": "back", "size": [1.8, 0.4, 0.05], "at": [0.3, 0.7, 0.3], "rotateDeg": [-10, 0, 0], "material": "wood.planks"},
    {"op": "cylinder", "id": "bolt", "radius": 0.015, "height": 0.02, "segments": 8, "at": [-0.3, 0.495, -0.05], "material": "metal.iron"},
    {"op": "array", "target": "bolt", "count": 5, "offset": [0.3, 0, 0]},
    {"op": "sphere", "id": "knob", "radius": 0.05, "at": [1.2, 0.5, 0.1], "material": "metal.iron"},
    {"op": "socket", "id": "seat_left", "type": "spawn.npc", "role": "neutral", "at": [-0.15, 0.49, 0.1], "normal": [0, 0, -1]},
)

TREE = prog(
    {"op": "cylinder", "id": "trunk", "radius": 0.2, "height": 3, "segments": 16, "at": [0, 1.5, 0], "material": "wood.bark"},
    {"op": "sphere", "id": "crown", "radius": 1.5, "segments": 24, "rings": 12, "at": [0, 4, 0], "material": "foliage.leaves"},
    {"op": "displace", "target": "crown", "amplitude": 0.1, "frequency": 2},
)


# =====================================================================================
# métriques et metricsHash
# =====================================================================================


class TestMetrics(unittest.TestCase):
    def test_quantize_rounds_half_up_and_rejects_non_finite(self) -> None:
        self.assertEqual(metrics.quantize(0.0015, 0.001), 2)
        self.assertEqual(metrics.quantize(0.0025, 0.001), 3)  # pas d'arrondi bancaire
        self.assertEqual(metrics.quantize(-0.0015, 0.001), -1)  # demi vers +∞
        self.assertEqual(metrics.quantize(-0.0, 0.001), 0)
        for bad in (math.nan, math.inf, -math.inf):
            with self.assertRaises(ValueError):
                metrics.quantize(bad, 0.001)

    def test_canonical_json(self) -> None:
        self.assertEqual(metrics.canonical_json({"b": 1, "a": [1, {"d": None, "c": "é"}]}), '{"a":[1,{"c":"é","d":null}],"b":1}')
        with self.assertRaises(ValueError):
            metrics.canonical_json({"x": math.nan})

    def payload(self, asset: normalize.NormalizedAsset) -> Dict[str, Any]:
        lo, hi = asset.mesh.bounds()
        e = asset.mesh.edge_report()
        return metrics.hash_payload(
            triangles=asset.mesh.triangle_count, vertices=len(asset.mesh.positions), bounds=(lo, hi),
            material_slots=asset.materials, triangles_per_slot=asset.mesh.triangles_per_slot(len(asset.materials)),
            boundary_edges=e.boundary, nonmanifold_edges=e.nonmanifold, inconsistent_edges=e.inconsistent,
            loose_vertices=0, components=len(asset.mesh.components()), surface_area=asset.mesh.surface_area(),
            volume=asset.mesh.signed_volume(), uv_coverage=asset.uv.coverage, sockets=asset.sockets,
        )

    def test_payload_holds_only_integers_strings_and_null(self) -> None:
        def walk(v: Any) -> None:
            if isinstance(v, dict):
                for k, x in v.items():
                    self.assertIsInstance(k, str)
                    walk(x)
            elif isinstance(v, list):
                for x in v:
                    walk(x)
            else:
                self.assertTrue(v is None or isinstance(v, (int, str)) and not isinstance(v, bool), v)

        walk(self.payload(normalized(BENCH)))

    def test_hash_is_stable_and_sensitive(self) -> None:
        p = self.payload(normalized(BENCH))
        h = metrics.metrics_hash(p)
        self.assertRegex(h, r"^[0-9a-f]{64}$")
        shuffled = json.loads(json.dumps(p))
        shuffled = dict(reversed(list(shuffled.items())))
        self.assertEqual(metrics.metrics_hash(shuffled), h)
        moved = json.loads(json.dumps(p))
        moved["boundsMm"][1][0] += 1
        self.assertNotEqual(metrics.metrics_hash(moved), h)

    def test_hash_ignores_numeric_noise_and_translation(self) -> None:
        """Un bruit de 1e-9 m et une translation de tout le programme ne changent pas le hash."""
        # programme sans miroir (mirror reflète par rapport au plan x = 0 : décaler les « at »
        # ne serait pas une translation rigide)
        rigid = self.payload(normalized(RIGID))

        def shifted(params: Dict[str, Any], dx: float) -> Dict[str, Any]:
            out = json.loads(json.dumps(params))
            for op in out["ops"]:
                if "at" in op:
                    op["at"][0] += dx
                    op["at"][2] -= dx / 2
            return out

        for dx in (1e-9, 10.0, -123.25):
            self.assertEqual(metrics.metrics_hash(self.payload(normalized(shifted(RIGID, dx)))), metrics.metrics_hash(rigid), dx)

    def test_hash_changes_with_a_two_millimetre_change(self) -> None:
        a = self.payload(normalized(prog(box(size=[1.0, 1.0, 1.0]))))
        b = self.payload(normalized(prog(box(size=[1.0, 1.002, 1.0]))))
        self.assertNotEqual(metrics.metrics_hash(a), metrics.metrics_hash(b))


# =====================================================================================
# normalisation
# =====================================================================================


class TestNormalize(unittest.TestCase):
    def assertClosed(self, mesh: TriMesh) -> None:
        e = mesh.edge_report()
        self.assertEqual((e.boundary, e.nonmanifold, e.inconsistent), (0, 0, 0), e)
        self.assertGreater(mesh.signed_volume(), 0.0)

    def test_weld_inside_a_shell_and_across_open_borders_only(self) -> None:
        # deux plans côte à côte, sommets distincts mais confondus : la couture se referme
        verts = [(0, 0, 0), (0, 0, 1), (1, 0, 1), (1, 0, 0), (1.00005, 0, 0), (1.00005, 0, 1), (2, 0, 1), (2, 0, 0)]
        faces = [(0, 1, 2, 3), (4, 5, 6, 7)]
        table, merged = normalize.weld(verts, faces)
        self.assertEqual(merged, 2)
        self.assertEqual((table[4], table[5]), (3, 2))
        # deux cubes fermés qui se touchent par une face : aucune soudure (sinon arêtes non variétés)
        a = normalized(prog(box("a", at=[0, 0.5, 0]), box("b", at=[1, 0.5, 0])))
        self.assertEqual(a.stats["weldedVertices"], 0)
        self.assertClosed(a.mesh)
        self.assertEqual(len(a.mesh.components()), 2)

    def test_clean_face(self) -> None:
        self.assertEqual(normalize.clean_face([1, 1, 2, 3, 3, 1]), [(1, 2, 3)])
        self.assertEqual(normalize.clean_face([0, 1, 2, 0, 3, 4]), [(0, 1, 2), (0, 3, 4)])
        self.assertEqual(normalize.clean_face([5, 5, 6]), [])

    def test_orientation_is_repaired(self) -> None:
        m = sp.build(prog(box()), 1, PureBackend()).mesh
        bad = Mesh(list(m.verts), [tuple(reversed(f)) if i in (0, 3) else f for i, f in enumerate(m.faces)], list(m.mats), list(m.smooth))
        a = normalize.normalize(bad, ["wood.planks"], [])
        self.assertClosed(a.mesh)
        self.assertEqual(a.stats["flippedFaces"], 2)
        inside_out = Mesh(list(m.verts), [tuple(reversed(f)) for f in m.faces], list(m.mats), list(m.smooth))
        b = normalize.normalize(inside_out, ["wood.planks"], [])
        self.assertClosed(b.mesh)
        self.assertAlmostEqual(b.mesh.signed_volume(), 1.0, places=12)

    def test_duplicate_and_opposite_faces_are_removed(self) -> None:
        m = sp.build(prog(box()), 1, PureBackend()).mesh
        f = m.faces[0]
        dup = Mesh(list(m.verts), list(m.faces) + [f, tuple(reversed(f))], list(m.mats) + [0, 0], list(m.smooth) + [False, False])
        a = normalize.normalize(dup, ["wood.planks"], [])
        # le doublon strict disparaît ; la face d'origine et son opposée s'annulent : il reste un trou
        self.assertEqual(a.stats["duplicateFaces"], 3)
        self.assertEqual(a.mesh.edge_report().boundary, 4)

    def check_triangulation(self, poly: List[Tuple[float, float]]) -> None:
        pts = [(x, 0.0, -y) for x, y in poly]  # plan horizontal vu de dessus (normale +Y)
        tris = normalize.triangulate_polygon(pts)
        self.assertEqual(len(tris), len(poly) - 2)
        area = 0.0
        for a, b, c in tris:
            s = normalize._orient2d(poly[a], poly[b], poly[c])
            self.assertGreater(s, 0.0, (poly, tris))
            area += s / 2.0
        self.assertAlmostEqual(area, normalize._area2(poly) / 2.0, places=9)
        return tris

    def test_triangulation_convex_concave_and_collinear(self) -> None:
        n = 40
        circle = [(math.cos(2 * math.pi * k / n), math.sin(2 * math.pi * k / n)) for k in range(n)]
        self.check_triangulation(circle)
        self.check_triangulation([(0, 0), (2, 0), (2, 1), (1, 1), (1, 2), (0, 2)])  # L
        star = []
        for k in range(10):
            r = 1.0 if k % 2 == 0 else 0.4
            star.append((r * math.cos(math.pi * k / 5), r * math.sin(math.pi * k / 5)))
        self.check_triangulation(star)
        self.check_triangulation([(0, 0), (1, 0), (2, 0), (2, 1), (1, 1), (0, 1)])  # sommets alignés
        rng = random.Random(7)
        for _ in range(30):  # polygones étoilés aléatoires
            k = rng.randint(5, 30)
            angles = sorted(rng.uniform(0, 2 * math.pi) for _ in range(k))
            radii = [rng.uniform(0.3, 1.0) for _ in angles]  # étoilé autour de l'origine : polygone simple
            self.check_triangulation([(r * math.cos(a), r * math.sin(a)) for r, a in zip(radii, angles)])

    def test_triangulation_is_delaunay_for_convex_polygons(self) -> None:
        rng = random.Random(3)
        for _ in range(20):
            k = rng.randint(6, 24)
            angles = sorted(rng.uniform(0, 2 * math.pi) for _ in range(k))
            radii = [rng.uniform(0.95, 1.05) for _ in range(k)]
            poly = [(r * math.cos(a) * 2.0, r * math.sin(a)) for r, a in zip(radii, angles)]
            if any(normalize._orient2d(poly[i - 1], poly[i], poly[(i + 1) % k]) <= 0 for i in range(k)):
                continue
            tris = self.check_triangulation(poly)
            for a, b, c in tris:
                for d in range(k):
                    if d not in (a, b, c):
                        self.assertLessEqual(normalize._incircle(poly[a], poly[b], poly[c], poly[d]), 1e-9)

    def test_degenerate_triangle_is_repaired_without_opening_the_surface(self) -> None:
        # cube triangulé ; une arête (a, b) reçoit un sommet m en son milieu côté T1, et un
        # triangle plat (m, a, b) referme la surface : configuration « T » typique d'un booléen
        a0 = normalized(prog(box()))
        mesh = a0.mesh.copy()
        t1 = 0
        a, b, c = mesh.tris[t1]
        m = len(mesh.positions)
        mesh.positions.append(tuple((mesh.positions[a][k] + mesh.positions[b][k]) / 2.0 for k in range(3)))
        mesh.tris[t1] = (a, m, c)
        mesh.tris += [(m, b, c), (m, a, b)]
        mesh.mats += [0, 0]
        mesh.smooth += [False, False]
        self.assertEqual(normalize.count_degenerate(mesh), 1)
        self.assertEqual(mesh.edge_report().defects, 0)
        repaired, dropped = normalize.repair_degenerate(mesh)
        self.assertEqual((repaired, dropped), (1, 0))
        self.assertEqual(normalize.count_degenerate(mesh), 0)
        self.assertEqual(mesh.edge_report().defects, 0)
        self.assertAlmostEqual(mesh.signed_volume(), 1.0, places=12)

    def test_bench_is_normalized(self) -> None:
        r = built(BENCH, 4242)
        a = normalize.normalize(r.mesh, r.materials, r.sockets)
        self.assertClosed(a.mesh)
        lo, hi = a.mesh.bounds()
        self.assertEqual(lo[1], 0.0)
        self.assertAlmostEqual(lo[0] + hi[0], 0.0, places=12)
        self.assertAlmostEqual(lo[2] + hi[2], 0.0, places=12)
        self.assertEqual(a.mesh.triangle_count, r.mesh.counts().triangles)
        self.assertEqual(a.materials, ["wood.planks", "metal.iron"])
        self.assertEqual(normalize.count_degenerate(a.mesh), 0)
        self.assertEqual(a.mesh.loose_vertices(), 0)
        self.assertAlmostEqual(a.mesh.signed_volume(), r.mesh.signed_volume(), places=12)

    def test_pivot_moves_mesh_and_sockets_together(self) -> None:
        p = prog(box(size=[2, 1, 1], at=[5, 2, -3]), {"op": "socket", "id": "s1", "type": "t.t", "role": "neutral", "at": [6, 2.5, -3], "normal": [1, 0, 0]})
        a = normalized(p)
        self.assertEqual(a.pivot_offset, (-5.0, -1.5, 3.0))
        self.assertEqual(a.sockets[0]["position"], [1.0, 1.0, 0.0])
        self.assertEqual(a.mesh.bounds(), ((-1.0, 0.0, -0.5), (1.0, 1.0, 0.5)))

    def test_corner_normals_respect_hard_edges(self) -> None:
        a = normalized(prog({"op": "cylinder", "id": "c", "radius": 0.5, "height": 1, "segments": 24, "material": "wood.bark"}))
        mesh = a.mesh
        for t, tri in enumerate(mesh.tris):
            face = mesh.tri_cross(t)
            ln = math.sqrt(sum(c * c for c in face))
            for k, v in enumerate(tri):
                n = a.normals[t][k]
                self.assertAlmostEqual(math.sqrt(sum(c * c for c in n)), 1.0, places=12)
                if abs(face[1]) / ln > 0.99:  # couvercle : normale de face verticale
                    self.assertAlmostEqual(abs(n[1]), 1.0, places=12)
                else:  # flanc lissé : normale radiale horizontale
                    p = mesh.positions[v]
                    self.assertAlmostEqual(n[1], 0.0, places=12)
                    radial = math.hypot(p[0], p[2])
                    self.assertAlmostEqual(n[0] * p[0] / radial + n[2] * p[2] / radial, 1.0, places=9)

    def test_uv_is_isometric_unmirrored_and_world_anchored(self) -> None:
        for params in (BENCH, TREE, prog({"op": "torus", "id": "t", "majorRadius": 1, "minorRadius": 0.3, "segments": 24, "sides": 12, "material": "metal.iron"})):
            a = normalized(params)
            atlas = normalize.atlas_slots(a.materials)
            self.assertGreaterEqual(a.uv.coverage, 0.999)
            self.assertAlmostEqual(a.uv.texel_density, normalize.TEXEL_DENSITY_PX_PER_M, delta=0.5)
            for t, tri in enumerate(a.mesh.tris):
                uv = a.uv.uvs[t]
                self.assertGreater(normalize._orient2d(uv[0], uv[1], uv[2]), 0.0)  # aucun miroir
                if a.mesh.mats[t] in atlas:  # feuillage : [0, 1]², pas d'isométrie
                    self.assertTrue(all(-1e-9 <= c <= 1 + 1e-9 for q in uv for c in q), uv)
                    continue
                for k in range(3):
                    d3 = dist(a.mesh.positions[tri[k]], a.mesh.positions[tri[(k + 1) % 3]])
                    d2 = dist(uv[k], uv[(k + 1) % 3])
                    self.assertAlmostEqual(d2, d3, delta=2 * normalize.UV_SEAM_TOLERANCE_M + 1e-9)
        # dessus d'une boîte : U = X, V = −Z (nord en haut) ; façade (−Z) : U = −X, V = Y
        a = normalized(prog(box(size=[2, 1, 1])))
        for t, tri in enumerate(a.mesh.tris):
            n = a.mesh.tri_cross(t)
            for k, v in enumerate(tri):
                p = a.mesh.positions[v]
                uv = a.uv.uvs[t][k]
                if n[1] > 0.5:
                    self.assertAlmostEqual(uv[0], p[0], places=12)
                    self.assertAlmostEqual(uv[1], -p[2], places=12)
                if n[2] < -0.5:
                    self.assertAlmostEqual(uv[0], -p[0], places=12)
                    self.assertAlmostEqual(uv[1], p[1], places=12)

    def test_developable_band_is_one_chart(self) -> None:
        a = normalized(prog({"op": "cylinder", "id": "c", "radius": 0.5, "height": 2, "segments": 32, "material": "wood.bark"}))
        side = [t for t in range(a.mesh.triangle_count) if abs(a.mesh.tri_cross(t)[1]) < 1e-9]
        charts = {a.uv.chart_of[t] for t in side}
        self.assertLessEqual(len(charts), 2)  # la bande se déroule d'un seul tenant (couture à la fermeture)
        biggest = max(sum(1 for t in side if a.uv.chart_of[t] == c) for c in charts)
        self.assertGreaterEqual(biggest, len(side) - 2)

    def test_non_finite_vertex_is_refused(self) -> None:
        with self.assertRaises(GeometryError):
            normalize.normalize(Mesh([(0, 0, 0), (1, 0, 0), (math.nan, 1, 0)], [(0, 1, 2)]), ["wood.planks"], [])


# =====================================================================================
# LOD, enveloppe, proxys, collision
# =====================================================================================


class TestLods(unittest.TestCase):
    def test_sphere_decimation_keeps_a_closed_oriented_solid(self) -> None:
        a = normalized(prog({"op": "sphere", "id": "s", "radius": 1, "segments": 48, "rings": 24, "material": "stone.rock"}))
        res = lods.decimate(a.mesh, a.mesh.triangle_count // 2, 0.05)
        self.assertEqual(res.stopped_by, "target")
        self.assertLessEqual(res.mesh.triangle_count, a.mesh.triangle_count // 2)
        e = res.mesh.edge_report()
        self.assertEqual(e.defects, 0)
        self.assertEqual(normalize.count_degenerate(res.mesh), 0)
        self.assertAlmostEqual(res.mesh.signed_volume() / a.mesh.signed_volume(), 1.0, delta=0.02)
        for p in res.mesh.positions:
            self.assertAlmostEqual(math.sqrt(sum(c * c for c in (p[0], p[1] - 1.0, p[2]))), 1.0, delta=0.06)
        again = lods.decimate(a.mesh, a.mesh.triangle_count // 2, 0.05)
        self.assertEqual(again.mesh.tris, res.mesh.tris)
        self.assertEqual(again.mesh.positions, res.mesh.positions)

    def test_simple_shapes_are_not_destroyed(self) -> None:
        # un cube reste un cube : aucun niveau ne tient sous son plafond sans erreur visible, la
        # chaîne s'arrête au LOD0 au lieu de garder des niveaux trop lourds
        a = normalized(prog(box()))
        chain = lods.build_lods(a.mesh, validate.STANDARD["lodTriangleRatios"], validate.STANDARD["lodScreenHeights"])
        self.assertEqual([c.mesh.triangle_count for c in chain], [12])
        self.assertIs(chain[0].mesh, a.mesh)

    def test_open_border_and_material_frontier_survive(self) -> None:
        leaf = normalized(prog({"op": "plane", "id": "p", "size": [1, 2], "material": "foliage.leaves"}, {"op": "subdivide", "target": "p", "levels": 3}))
        res = lods.decimate(leaf.mesh, 8, 1.0)
        self.assertEqual(res.mesh.bounds(), leaf.mesh.bounds())
        self.assertAlmostEqual(res.mesh.surface_area(), 2.0, places=9)
        two = normalized(prog(box("a", size=[1, 1, 1], at=[0, 0.5, 0]), {"op": "subdivide", "target": "a", "levels": 2},
                              box("b", size=[1, 1, 1], at=[0, 1.5, 0], material="stone.masonry"), {"op": "subdivide", "target": "b", "levels": 2}))
        res = lods.decimate(two.mesh, 24, 0.5)
        self.assertEqual(sorted(set(res.mesh.mats)), [0, 1])

    def test_lod_chain_is_strict_and_error_bounded(self) -> None:
        S = validate.STANDARD
        a = normalized(prog({"op": "sphere", "id": "s", "radius": 1, "segments": 48, "rings": 24, "material": "stone.rock"}))
        chain = lods.build_lods(a.mesh, S["lodTriangleRatios"], S["lodScreenHeights"], tolerance=S["lodRatioTolerance"])
        counts = [c.mesh.triangle_count for c in chain]
        self.assertEqual(counts[0], a.mesh.triangle_count)
        self.assertGreaterEqual(len(chain), 2)
        lo, hi = a.mesh.bounds()
        size = max(hi[k] - lo[k] for k in range(3))
        for level in range(1, len(chain)):
            self.assertLessEqual(counts[level], validate.lod_triangle_cap(counts[0], level), counts)
            self.assertLessEqual(chain[level].max_error, lods.LOD_ERROR_RELAX * lods.lod_max_error(size, level, S["lodScreenHeights"]) + 1e-12)
            self.assertEqual(chain[level].mesh.edge_report().defects, 0)
        self.assertAlmostEqual(lods.lod_max_error(10.0, 1, [0.35, 0.15]), 2 * 10 / (0.35 * 1080))
        self.assertEqual(validate.lod_triangle_cap(10000, 3), 750)
        self.assertEqual(validate.lod_triangle_cap(10000, 0), 10000)

    def test_vegetation_lods_thin_cards_and_prune_twigs(self) -> None:
        S = validate.STANDARD
        values = {"heightM": 9, "crownRadiusM": 3.5, "trunkRadiusM": 0.3, "branchLevels": 3, "leafDensity": 0.7}
        mesh, materials, _ = tree_broadleaf.construct(values, 3)
        a = normalize.normalize(mesh, materials, [])
        chain = lods.build_lods(a.mesh, S["lodTriangleRatios"], S["lodScreenHeights"], tolerance=S["lodRatioTolerance"], category="vegetation_tree", materials=a.materials, max_levels=3)
        counts = [c.mesh.triangle_count for c in chain]
        self.assertEqual(len(chain), 3, counts)
        for level in (1, 2):
            self.assertLessEqual(counts[level], validate.lod_triangle_cap(counts[0], level), counts)
        atlas = normalize.atlas_slots(a.materials)
        cards = [len(normalize.atlas_cards(c.mesh, [t for t in range(c.mesh.triangle_count) if c.mesh.mats[t] in atlas])) for c in chain]
        self.assertTrue(cards[0] > cards[1] > cards[2] > 0, cards)
        # les cartes gardées sont agrandies : la surface de feuillage baisse moins vite que leur nombre
        leaf_area = [sum(c.mesh.tri_area(t) for t in range(c.mesh.triangle_count) if c.mesh.mats[t] in atlas) for c in chain]
        self.assertGreater(leaf_area[2] / leaf_area[0], 1.5 * cards[2] / cards[0])
        # même chaîne à chaque appel
        again = lods.build_lods(a.mesh, S["lodTriangleRatios"], S["lodScreenHeights"], tolerance=S["lodRatioTolerance"], category="vegetation_tree", materials=a.materials, max_levels=3)
        self.assertEqual([c.mesh.positions for c in again], [c.mesh.positions for c in chain])

    def test_convex_hull(self) -> None:
        rng = random.Random(11)
        corners = [(x, y, z) for x in (0.0, 1.0) for y in (0.0, 1.0) for z in (0.0, 1.0)]
        inside = [(rng.random(), rng.random(), rng.random()) for _ in range(500)]
        hull = lods.convex_hull(inside + corners, tolerance=1e-9)
        assert hull is not None
        self.assertEqual(len(hull.positions), 8)
        self.assertAlmostEqual(hull.volume, 1.0, places=12)
        self.assertTrue(hull.exact)
        sphere = []
        for _ in range(2000):
            v = [rng.gauss(0, 1) for _ in range(3)]
            n = math.sqrt(sum(c * c for c in v))
            sphere.append(tuple(c / n for c in v))
        hull = lods.convex_hull(sphere)
        assert hull is not None
        self.assertLessEqual(len(hull.positions), lods.HULL_MAX_VERTICES)
        tm = TriMesh(hull.positions, hull.tris, [0] * len(hull.tris), [False] * len(hull.tris))
        self.assertEqual(tm.edge_report().defects, 0)
        self.assertGreater(hull.volume, 0.8 * 4 / 3 * math.pi)
        self.assertLess(hull.volume, 4 / 3 * math.pi)
        self.assertIsNone(lods.convex_hull([(x, 0.0, z) for x in range(5) for z in range(5)]))

    def test_fit_primitive_picks_the_smallest_container(self) -> None:
        def ring(r: float, y: float, n: int = 32) -> List[Tuple[float, float, float]]:
            return [(r * math.cos(2 * math.pi * k / n), y, r * math.sin(2 * math.pi * k / n)) for k in range(n)]

        self.assertEqual(lods.fit_primitive([(x, y, z) for x in (0, 2) for y in (0, 1) for z in (0, 3)])[0], "box")
        self.assertEqual(lods.fit_primitive(ring(1, 0) + ring(1, 3))[0], "cylinder")
        self.assertEqual(lods.fit_primitive(ring(1, 0) + [(0.0, 2.0, 0.0)])[0], "cone")
        rng = random.Random(5)
        ball = []
        for _ in range(400):
            v = [rng.gauss(0, 1) for _ in range(3)]
            n = math.sqrt(sum(c * c for c in v))
            ball.append(tuple(c / n for c in v))
        self.assertEqual(lods.fit_primitive(ball)[0], "sphere")
        roof = [(x, 0.0, z) for x in (-2, 2) for z in (-3, 3)] + [(0.0, 1.5, z) for z in (-3, 3)]
        prim, size, center = lods.fit_primitive(roof)
        self.assertEqual(prim, "prism")
        for got, want in zip(size, (4.0, 1.5, 6.0)):
            self.assertAlmostEqual(got, want, places=9)
        self.assertEqual(center, (0.0, 0.75, 0.0))

    def test_tree_proxies_and_colours(self) -> None:
        a = normalized(TREE)
        px = lods.proxies(a.mesh, a.materials)
        self.assertEqual([p["primitive"] for p in px], ["cylinder", "sphere"])
        self.assertEqual(px[0]["color"], list(lods.FAMILY_COLORS["wood"]))
        self.assertEqual(px[1]["color"], list(lods.FAMILY_COLORS["foliage"]))
        self.assertAlmostEqual(px[0]["size"][0], 0.4, places=9)

    def test_collision_plans(self) -> None:
        def plan(category: str, params: Dict[str, Any]) -> lods.CollisionPlan:
            a = normalized(params)
            return lods.plan_collision(category, a.mesh, a.mesh.edge_report().defects == 0, a.mesh)

        self.assertEqual(plan("vegetation_ground", TREE).type, "none")
        self.assertEqual(plan("vegetation_tree", TREE).type, "capsule")
        self.assertEqual(plan("prop", prog(box())).type, "box")
        self.assertEqual(plan("prop", prog({"op": "torus", "id": "t", "majorRadius": 1, "minorRadius": 0.2, "segments": 24, "sides": 8, "material": "stone.rock"})).type, "trimesh")
        rock = plan("rock", prog({"op": "sphere", "id": "r", "radius": 1, "segments": 16, "rings": 8, "material": "stone.rock"}, {"op": "displace", "target": "r", "amplitude": 0.2, "frequency": 1.5}))
        self.assertEqual(rock.type, "convex")
        self.assertLessEqual(rock.hull_vertices, lods.HULL_MAX_VERTICES)


# =====================================================================================
# vignettes
# =====================================================================================


class TestThumbnails(unittest.TestCase):
    def test_png_roundtrip(self) -> None:
        rgb = bytes((x * 7 + y * 13 + c * 50) & 0xFF for y in range(5) for x in range(7) for c in range(3))
        data = thumbnails.encode_png(7, 5, rgb)
        w, h, rows = png_pixels(data)
        self.assertEqual((w, h), (7, 5))
        self.assertEqual(b"".join(rows), rgb)
        self.assertEqual(thumbnails.decode_png_size(data), (7, 5))

    def render(self, params: Dict[str, Any], view: str, size: int = 64) -> List[bytes]:
        a = normalized(params)
        w, h, rows = png_pixels(thumbnails.render_view(view, a.mesh, a.normals, a.materials, size))
        self.assertEqual((w, h), (size, size))
        return rows

    def test_views_are_framed_and_oriented(self) -> None:
        marked = prog(box("body", size=[2, 1, 2], at=[0, 0.5, 0], material="plaster.lime"),
                      box("east", size=[0.4, 0.4, 0.4], at=[1.2, 0.5, 0], material="foliage.leaves"),
                      box("north", size=[0.4, 0.4, 0.4], at=[0, 0.5, -1.2], material="brick.red"))
        front = self.render(marked, "front")
        self.assertEqual(pixel(front, 0, 0), BACKGROUND_SRGB)
        self.assertNotEqual(pixel(front, 32, 32), BACKGROUND_SRGB)

        def green(q: Tuple[int, int, int]) -> bool:
            return q[1] > q[0] + 10 and q[1] > q[2] + 10

        def red(q: Tuple[int, int, int]) -> bool:
            return q[0] > q[1] + 20 and q[0] > q[2] + 20

        def where(rows: List[bytes], test) -> List[Tuple[int, int]]:  # noqa: ANN001
            return [(x, y) for y in range(len(rows)) for x in range(len(rows)) if test(pixel(rows, x, y))]

        # de face, l'est (+X) est à GAUCHE de l'image (la caméra regarde vers +Z depuis −Z)
        east = where(front, green)
        self.assertTrue(east)
        self.assertLess(max(x for x, _ in east), 32)
        top = self.render(marked, "top")
        north = where(top, red)
        self.assertTrue(north)
        self.assertLess(max(y for _, y in north), 20)  # nord (−Z) en haut de la vue de dessus
        self.assertGreater(min(x for x, _ in where(top, green)), 32)  # est à droite vu de dessus

    def test_silhouette_shows_a_human_at_the_same_scale(self) -> None:
        tall = prog(box(size=[0.6, 1.8, 0.6], at=[0, 0.9, 0]))
        rows = self.render(tall, "silhouette", 128)
        dark = [(x, y) for y in range(128) for x in range(128) if pixel(rows, x, y) == ASSET_SRGB]
        grey = [(x, y) for y in range(128) for x in range(128) if pixel(rows, x, y) == HUMAN_SRGB]
        self.assertTrue(dark and grey)
        self.assertLessEqual(abs(min(y for _, y in dark) - min(y for _, y in grey)), 1)  # 1,8 m l'un et l'autre
        self.assertLessEqual(abs(max(y for _, y in dark) - max(y for _, y in grey)), 1)  # même ligne de sol
        self.assertGreater(min(x for x, _ in grey), max(x for x, _ in dark))  # l'humain à droite de l'asset

    def test_rendering_is_deterministic_and_handles_open_surfaces(self) -> None:
        a = normalized(TREE)
        one = thumbnails.render_all(a.mesh, a.normals, a.materials, 48)
        two = thumbnails.render_all(a.mesh, a.normals, a.materials, 48)
        self.assertEqual(list(one), list(thumbnails.VIEWS))
        self.assertEqual(one, two)
        leaf = self.render(prog({"op": "plane", "id": "p", "size": [1, 1], "material": "foliage.leaves", "rotateDeg": [90, 0, 0], "at": [0, 0.5, 0]}), "front")
        self.assertNotEqual(pixel(leaf, 32, 32), BACKGROUND_SRGB)  # plan vu de dos : éclairé des deux faces
        with self.assertRaises(ValueError):
            thumbnails.render_all(a.mesh, a.normals, a.materials, 16)


# =====================================================================================
# GLB et manifeste
# =====================================================================================


class TestExport(unittest.TestCase):
    def glb(self, params: Dict[str, Any] = BENCH) -> Tuple[normalize.NormalizedAsset, Dict[str, Any], bytes, bytes]:
        a = normalized(params, 4242)
        data, _ = export.write_asset_glb(a.mesh, a.normals, a.uv.uvs, a.materials, a.sockets, {"sdkVersion": "test"})
        doc, binary = export.read_glb(data)
        return a, doc, binary, data

    def test_glb_layout(self) -> None:
        a, doc, binary, data = self.glb()
        self.assertEqual(struct.unpack_from("<III", data, 0), (0x46546C67, 2, len(data)))
        self.assertEqual(len(data) % 4, 0)
        self.assertEqual(doc["asset"]["version"], "2.0")
        self.assertEqual([m["name"] for m in doc["materials"]], a.materials)
        self.assertEqual([m["extras"]["terraloom"]["pbrClass"] for m in doc["materials"]], a.materials)
        self.assertNotIn("textures", doc)
        self.assertNotIn("images", doc)
        prims = doc["meshes"][0]["primitives"]
        self.assertEqual([p["material"] for p in prims], [0, 1])
        for view in doc["bufferViews"]:
            self.assertEqual(view["byteOffset"] % 4, 0)
        root = doc["nodes"][0]
        self.assertEqual(root["name"], "asset")
        self.assertNotIn("matrix", root)
        self.assertNotIn("translation", root)
        socket_nodes = [doc["nodes"][i] for i in root["children"]]
        self.assertEqual([n["name"] for n in socket_nodes], ["socket.seat_left", "socket.seat_right"])
        self.assertEqual(socket_nodes[0]["rotation"], [0.0, 1.0, 0.0, 0.0])
        self.assertEqual([n["extras"]["terraloom"]["socket"] for n in socket_nodes], a.sockets)
        self.assertEqual([n["translation"] for n in socket_nodes], [s["position"] for s in a.sockets])

    def test_glb_round_trips_the_geometry(self) -> None:
        a, doc, binary, _ = self.glb()
        prims = doc["meshes"][0]["primitives"]
        pos = glb_accessor(doc, binary, prims[0]["attributes"]["POSITION"])
        nrm = glb_accessor(doc, binary, prims[0]["attributes"]["NORMAL"])
        uv = glb_accessor(doc, binary, prims[0]["attributes"]["TEXCOORD_0"])
        acc = doc["accessors"][prims[0]["attributes"]["POSITION"]]
        for k in range(3):
            self.assertEqual(acc["min"][k], min(p[k] for p in pos))
            self.assertEqual(acc["max"][k], max(p[k] for p in pos))
        for n in nrm:
            self.assertAlmostEqual(math.sqrt(sum(c * c for c in n)), 1.0, places=6)
        got = []
        for slot, p in enumerate(prims):
            idx = glb_accessor(doc, binary, p["indices"])
            self.assertEqual(len(idx) % 3, 0)
            self.assertTrue(all(0 <= i < len(pos) for i in idx))
            for i in range(0, len(idx), 3):
                got.append((slot, tuple(tuple(round(c, 5) for c in pos[j]) for j in idx[i : i + 3])))
        want = []
        for t, tri in enumerate(a.mesh.tris):
            want.append((a.mesh.mats[t], tuple(tuple(round(c, 5) for c in a.mesh.positions[v]) for v in tri)))
        self.assertEqual(sorted(got), sorted(want))
        # V inversé : la façade (−Z) a V = −Y dans le GLB
        for (x, y, z), n, (u, v) in zip(pos, nrm, uv):
            if n[2] < -0.99 and y < 0.4:  # façades des pieds (cartes ancrées au repère)
                self.assertAlmostEqual(v, -y, places=5)
                self.assertAlmostEqual(u, -x, places=5)

    def test_wide_indices_and_collision_glb(self) -> None:
        n = 22000  # triangles disjoints : 66 000 sommets, au-delà des indices 16 bits
        positions = [(float(i % 150), float(i // 150), float(k)) for i in range(n) for k in range(3)]
        tris = [(3 * i, 3 * i + 1, 3 * i + 2) for i in range(n)]
        wide = TriMesh(positions, tris, [0] * n, [False] * n)
        flat = [((0.0, 1.0, 0.0),) * 3] * n
        zero = [((0.0, 0.0),) * 3] * n
        data, info = export.write_asset_glb(wide, flat, zero, ["stone.rock"], [], {})
        doc, binary = export.read_glb(data)
        self.assertEqual(info["vertices"], 3 * n)
        prim = doc["meshes"][0]["primitives"][0]
        self.assertEqual(doc["accessors"][prim["indices"]]["componentType"], 5125)
        self.assertEqual(glb_accessor(doc, binary, prim["indices"])[-1], 3 * n - 1)
        big = normalized(prog({"op": "sphere", "id": "s", "radius": 1, "segments": 32, "rings": 16, "material": "stone.rock"}))
        hull = lods.convex_hull(big.mesh.positions)
        assert hull is not None
        col = export.write_collision_glb(TriMesh(hull.positions, hull.tris, [0] * len(hull.tris), [False] * len(hull.tris)), {"collision": "convex"})
        doc, binary = export.read_glb(col)
        self.assertEqual(doc["nodes"][0]["name"], "collision")
        prim = doc["meshes"][0]["primitives"][0]
        self.assertEqual(set(prim["attributes"]), {"POSITION"})
        self.assertEqual(len(glb_accessor(doc, binary, prim["indices"])), 3 * len(hull.tris))

    def test_descriptor_validation(self) -> None:
        d, issues = export.validate_descriptor(DESCRIPTOR)
        self.assertEqual(issues, [])
        assert d is not None
        self.assertEqual(d["version"], 2)
        d, issues = export.validate_descriptor({"id": "x.y", "title": "T", "category": "rock"})
        assert d is not None
        self.assertEqual((d["license"], d["tags"], d["author"], d["version"]), ("CC0-1.0", [], None, 1))
        bad = [
            ({**DESCRIPTOR, "id": "Bad Id"}, "asset.id"),
            ({**DESCRIPTOR, "category": "tree"}, "asset.category"),
            ({**DESCRIPTOR, "license": "GPL-3.0"}, "asset.license"),
            ({**DESCRIPTOR, "license": "CC-BY-4.0"}, "asset.license"),
            ({**DESCRIPTOR, "colour": "red"}, "asset.colour"),
            ({**DESCRIPTOR, "tags": ["ok.tag", "Not OK"]}, "asset.tags[1]"),
            ({k: v for k, v in DESCRIPTOR.items() if k != "title"}, "asset.title"),
        ]
        for obj, path in bad:
            d, issues = export.validate_descriptor(obj)
            self.assertIsNone(d)
            self.assertIn(path, [i.path for i in issues], (obj, issues))
        placement = {"footprint": {"shape": "circle", "radiusM": 1}, "alignToSlope": 0, "maxSlopeDeg": 30, "sinkDepthM": 0,
                     "scaleRange": [1.2, 0.8], "randomYaw": True, "yawSnapDeg": None, "flattenTerrain": False}
        d, issues = export.validate_descriptor({**DESCRIPTOR, "placement": placement})
        self.assertEqual([i.path for i in issues], ["asset.placement.scaleRange"])

    def test_footprint_and_placement(self) -> None:
        tree = normalized(TREE)
        fp = export.measure_footprint(tree.mesh)
        self.assertEqual(fp["shape"], "circle")
        # le tronc (rayon 0,2 m), pas le houppier ; le pivot suit la boîte englobante du houppier
        # déformé, d'où un léger décentrage du tronc couvert par l'emprise
        self.assertGreaterEqual(fp["radiusM"], 0.2)
        self.assertLess(fp["radiusM"], 0.22)
        house = normalized(prog(box(size=[6, 3, 4], at=[0, 1.5, 0])))
        self.assertEqual(export.measure_footprint(house.mesh), {"shape": "rect", "halfExtentsM": [3.0, 2.0]})
        self.assertEqual(set(export.PLACEMENT_DEFAULTS), set(validate.CATEGORIES))
        rock = normalized(prog({"op": "sphere", "id": "r", "radius": 0.5, "material": "stone.rock"}))
        self.assertAlmostEqual(export.placement_profile("rock", rock.mesh, None)["sinkDepthM"], 0.1, places=6)


# =====================================================================================
# imposteur
# =====================================================================================


def alpha_coverage(data: bytes, frame: int, k: int, columns: int) -> float:
    w, _, rows = png_pixels(data)
    ox, oy = (k % columns) * frame, (k // columns) * frame
    total = sum(rows[oy + y][4 * (ox + x) + 3] for y in range(frame) for x in range(frame))
    return total / (255.0 * frame * frame)


class TestImposter(unittest.TestCase):
    def test_atlas_layout_views_and_coverage(self) -> None:
        a = normalized(prog(box(size=[1, 2, 0.5])))
        res = imposter.render_imposter(a.mesh, a.normals, a.materials, 8, 16, a.uv.uvs)
        self.assertEqual((res.views, res.columns, res.frame_px), (8, 4, 16))
        self.assertEqual(thumbnails.decode_png_size(res.base_color), (64, 32))
        self.assertEqual(thumbnails.decode_png_size(res.normal), (64, 32))
        # quadrilatère : 2 × la plus grande distance à l'axe Y, hauteur du sommet
        self.assertEqual(res.size_m, (round(2 * math.hypot(0.5, 0.25), 4), 2.0))
        # vue 0 (de face, 1 m de large) plus couvrante que la vue 2 (de côté, 0,5 m)
        front, side = alpha_coverage(res.base_color, 16, 0, 4), alpha_coverage(res.base_color, 16, 2, 4)
        self.assertAlmostEqual(front, 1 / res.size_m[0], delta=0.08)
        self.assertAlmostEqual(side, 0.5 / res.size_m[0], delta=0.08)
        # de face, la normale de la façade pointe vers la caméra : (128, 128, 255) au centre
        _, _, rows = png_pixels(res.normal)
        self.assertEqual(pixel(rows, 8, 8), (128, 128, 255))
        again = imposter.render_imposter(a.mesh, a.normals, a.materials, 8, 16, a.uv.uvs)
        self.assertEqual((again.base_color, again.normal), (res.base_color, res.normal))

    def test_sampler_cuts_atlas_cards(self) -> None:
        a = normalized(prog({"op": "plane", "id": "p", "size": [1, 1], "rotateDeg": [90, 0, 0], "material": "foliage.leaves"}))
        self.assertEqual(normalize.atlas_slots(a.materials), frozenset({0}))
        full = imposter.render_imposter(a.mesh, a.normals, a.materials, 1, 32, a.uv.uvs)
        half = imposter.render_imposter(a.mesh, a.normals, a.materials, 1, 32, a.uv.uvs, lambda slot, u, v: (0.1, 0.3, 0.05, 1.0 if u < 0.5 else 0.0))
        cov_full, cov_half = alpha_coverage(full.base_color, 32, 0, 1), alpha_coverage(half.base_color, 32, 0, 1)
        self.assertGreater(cov_full, 0.3)
        self.assertAlmostEqual(cov_half, cov_full / 2, delta=0.05)

    def test_tree_pipeline_ends_with_an_imposter(self) -> None:
        values = {"heightM": 8, "crownRadiusM": 3, "trunkRadiusM": 0.25, "branchLevels": 2, "leafDensity": 0.5}
        recipe = {"recipeVersion": 1, "generatorId": "veg.tree_broadleaf", "generatorVersion": 1, "seed": 5, "params": values}
        build = tree_broadleaf.build(values, 5, None)
        out = pipeline.run(build, recipe, None, generator_category="vegetation_tree", sdk_version="test", blender_version=None,
                           options=pipeline.PipelineOptions(thumbnails=False, imposter_frame_px=32))
        self.assertTrue(out.passed, out.summary["failedChecks"])
        man = out.manifest
        self.assertEqual(len(man["lods"]), 3)
        for i, lod in enumerate(man["lods"]):
            self.assertLessEqual(lod["triangles"], validate.lod_triangle_cap(man["lods"][0]["triangles"], i))
        imp = man["imposter"]
        self.assertEqual((imp["kind"], imp["views"], imp["columns"], imp["framePx"], imp["minScreenHeight"]), ("billboard", 8, 4, 32, 0))
        self.assertTrue(imp["baseColor"]["uri"].endswith("/imposter_baseColor.png"))
        self.assertIn("imposter_baseColor.png", out.files)
        slots = {s["slot"]: s["uvMode"] for s in man["materialSlots"]}
        self.assertEqual(slots, {"bark.rough": "metric", "foliage.broadleaf": "atlas"})
        doc, _ = export.read_glb(out.files["lod0.glb"])
        leaves = next(m for m in doc["materials"] if m["name"] == "foliage.broadleaf")
        self.assertEqual((leaves["alphaMode"], leaves["alphaCutoff"], leaves["doubleSided"]), ("MASK", 0.5, True))


# =====================================================================================
# porte G1
# =====================================================================================


class TestG1(unittest.TestCase):
    def checks(self, params: Dict[str, Any], category: str = "prop", lods_tris: Optional[List[int]] = None, facts: validate.SceneFacts = validate.SceneFacts()) -> Dict[str, Dict[str, Any]]:
        a = normalized(params)
        tris = lods_tris if lods_tris is not None else [a.mesh.triangle_count]
        out = validate.run_checks(a, category, tris, facts)
        for c in out:
            self.assertRegex(c["id"], r"^[a-z0-9]+(?:[._-][a-z0-9]+)*$")
            if not c["passed"]:
                self.assertTrue(c["message"], c)
        return {c["id"]: c for c in out}

    def test_bench_passes_every_check(self) -> None:
        c = self.checks(BENCH)
        self.assertTrue(validate.passed(list(c.values())), [x for x in c.values() if not x["passed"]])
        self.assertEqual(len(c), 16)

    def test_budget_and_open_surfaces_depend_on_category(self) -> None:
        sphere = prog({"op": "sphere", "id": "s", "radius": 0.3, "segments": 32, "rings": 16, "material": "foliage.leaves"})
        self.assertFalse(self.checks(sphere, "vegetation_ground")["tri.budget"]["passed"])
        self.assertTrue(self.checks(sphere, "vegetation_bush")["tri.budget"]["passed"])
        leaf = prog({"op": "plane", "id": "p", "size": [1, 1], "material": "foliage.leaves"})
        self.assertFalse(self.checks(leaf, "prop")["mesh.closed"]["passed"])
        ok = self.checks(leaf, "vegetation_ground")["mesh.closed"]
        self.assertTrue(ok["passed"])
        self.assertIn("tolérée", ok["message"])

    def test_socket_scene_and_lod_failures(self) -> None:
        far = prog(box(at=[0, 0.5, 0]), {"op": "socket", "id": "s1", "type": "t.t", "role": "neutral", "at": [0, 3, 0], "normal": [0, 1, 0]})
        c = self.checks(far)["sockets.in_bounds"]
        self.assertFalse(c["passed"])
        self.assertAlmostEqual(c["value"], 2.0, places=6)
        self.assertFalse(self.checks(BENCH, facts=validate.SceneFacts(1.0, 0.5, "blender"))["scale.applied"]["passed"])
        self.assertFalse(self.checks(BENCH, facts=validate.SceneFacts(0.01, 0.0, "blender"))["units.meters"]["passed"])
        self.assertFalse(self.checks(prog(box()), lods_tris=[12, 12, 14, 4])["lod.chain"]["passed"])
        self.assertFalse(self.checks(prog(box()), lods_tris=[12, 12, 4])["lod.chain"]["passed"])
        self.assertTrue(self.checks(prog(box()), lods_tris=[12, 6, 3])["lod.chain"]["passed"])
        self.assertFalse(self.checks(prog(box()), lods_tris=[12, 6, 3, 1, 1])["lod.chain"]["passed"])
        leaf = prog({"op": "plane", "id": "p", "size": [1, 1], "material": "foliage.leaves"})
        tree = self.checks(leaf, "vegetation_tree")["lod.chain"]
        self.assertFalse(tree["passed"])
        self.assertIn("imposteur", tree["message"])
        a = normalized(leaf)
        self.assertTrue({c["id"]: c for c in validate.run_checks(a, "vegetation_tree", [a.mesh.triangle_count], validate.SceneFacts(), True)}["lod.chain"]["passed"])

    def test_standard_mirrors_the_contract_constants(self) -> None:
        # comparaison complète avec ASSET_STANDARD dans python.test.ts (--describe)
        self.assertEqual(validate.STANDARD["maxMaterialSlots"], 4)
        self.assertEqual(validate.CATEGORIES[0], "building")
        self.assertEqual(registry.describe()["standard"], validate.STANDARD)


# =====================================================================================
# runtime complet (--dry-run)
# =====================================================================================

EXPECTED_FILES = sorted(["build.json", "manifest.json", "report.json"] + [thumbnails.file_name(v) for v in thumbnails.VIEWS])


def expected_files(out: Path) -> List[str]:
    """Fichiers attendus : un GLB par LOD du manifeste (chaîne stricte, de longueur variable),
    collision.glb et l'imposteur seulement si le manifeste en référence."""
    man = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    lod_files = [f"lod{lod['level']}.glb" for lod in man["lods"]]
    imp = ["imposter_baseColor.png", "imposter_normal.png"] if man["imposter"] else []
    return sorted(EXPECTED_FILES + lod_files + imp + (["collision.glb"] if man["collision"]["uri"] else []))


REPORT_KEYS = {"passed", "blenderVersion", "sdkVersion", "checks", "metrics", "metricsHash", "thumbnails"}
METRIC_KEYS = {"triangles", "vertices", "bounds", "materialSlots", "nonManifoldEdges", "looseVertices", "uvCoverage"}
MANIFEST_KEYS = {
    "id", "version", "title", "description", "category", "tags", "biomes", "styleIds", "bounds", "lods", "collision",
    "sockets", "materialSlots", "placement", "proxy", "castShadows", "recipe", "license", "author", "imposter", "thumbnails",
}


class TestPipelineRuntime(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="tl_c9_"))

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_main(self, *args: str) -> Tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = runtime.main(list(args))
        return code, out.getvalue(), err.getvalue()

    def dry(self, content: Any, name: str = "out", *extra: str, descriptor: Any = None) -> Tuple[int, Path]:
        r = self.tmp / f"{name}.json"
        r.write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")
        size = [] if any(e.startswith("--thumbnail-size") for e in extra) else ["--thumbnail-size", "48"]
        args = ["--dry-run", str(r), str(self.tmp / name), *size, *extra]
        if descriptor is not None:
            d = self.tmp / f"{name}.asset.json"
            d.write_text(descriptor if isinstance(descriptor, str) else json.dumps(descriptor), encoding="utf-8")
            args += ["--asset", str(d)]
        code, _, _ = self.run_main(*args)
        return code, self.tmp / name

    def load(self, out: Path, name: str) -> Any:
        return json.loads((out / name).read_text(encoding="utf-8"))

    def test_full_pipeline_files_report_and_manifest(self) -> None:
        code, out = self.dry(recipe(BENCH), descriptor=DESCRIPTOR)
        self.assertEqual(code, runtime.EXIT_OK)
        self.assertEqual(sorted(p.name for p in out.iterdir()), expected_files(out))  # aucun .tmp résiduel
        rep = self.load(out, "report.json")
        self.assertEqual(set(rep), REPORT_KEYS)
        self.assertEqual(set(rep["metrics"]), METRIC_KEYS)
        self.assertTrue(rep["passed"])
        self.assertEqual(rep["blenderVersion"], "none")
        self.assertEqual(rep["sdkVersion"], registry.SDK_VERSION)
        self.assertEqual(rep["thumbnails"], [thumbnails.file_name(v) for v in thumbnails.VIEWS])
        man = self.load(out, "manifest.json")
        self.assertEqual(set(man), MANIFEST_KEYS)
        self.assertEqual((man["id"], man["version"], man["title"], man["license"], man["author"]), ("prop.bench.oak_c9", 2, "Banc de chêne", "CC0-1.0", "contributeur-c9"))
        self.assertEqual(man["recipe"], recipe(BENCH))
        self.assertEqual(man["bounds"], rep["metrics"]["bounds"])
        self.assertEqual([s["slot"] for s in man["materialSlots"]], ["wood.planks", "metal.iron"])
        self.assertEqual(man["materialSlots"][0]["defaultMaterialId"], "wood.oak_planks")
        self.assertEqual(man["materialSlots"][1]["defaultMaterialId"], None)
        for lod in man["lods"]:
            data = (out / f"lod{lod['level']}.glb").read_bytes()
            self.assertEqual(lod["uri"], f"assets/prop.bench.oak_c9/v2/lod{lod['level']}.glb")
            self.assertEqual(lod["bytes"], len(data))
            self.assertEqual(lod["sha256"], metrics.sha256_hex(data))
            self.assertEqual(lod["minScreenHeight"], validate.STANDARD["lodScreenHeights"][lod["level"]])
        self.assertEqual(man["lods"][0]["triangles"], rep["metrics"]["triangles"])
        # banc concave (vide sous l'assise : enveloppe > 1,5 × volume) -> maillage du dernier LOD
        self.assertEqual(man["collision"], {"type": "trimesh", "uri": "assets/prop.bench.oak_c9/v2/collision.glb"})
        self.assertEqual(len(man["sockets"]), 2)
        build = self.load(out, "build.json")
        self.assertEqual(build["status"], "ok")
        self.assertEqual(build["pipeline"]["metricsHash"], rep["metricsHash"])
        self.assertEqual(build["outputs"]["files"], sorted(set(expected_files(out)) - {"build.json"}))

    def test_two_runs_give_the_same_hash_and_bytes(self) -> None:
        _, a = self.dry(recipe(BENCH), "a", descriptor=DESCRIPTOR)
        _, b = self.dry(recipe(BENCH), "b", descriptor=DESCRIPTOR)
        self.assertEqual(expected_files(a), expected_files(b))
        for name in expected_files(a):
            self.assertEqual((a / name).read_bytes(), (b / name).read_bytes(), name)
        self.assertEqual(self.load(a, "report.json")["metricsHash"], self.load(b, "report.json")["metricsHash"])

    def test_g1_rejection_still_writes_the_files(self) -> None:
        code, out = self.dry(recipe(prog({"op": "plane", "id": "p", "size": [1, 1], "material": "foliage.leaves"})))
        self.assertEqual(code, runtime.EXIT_REJECTED)
        build = self.load(out, "build.json")
        self.assertEqual(build["status"], "rejected")
        self.assertIn("g1.mesh.closed", [i["code"] for i in build["issues"]])
        rep = self.load(out, "report.json")
        self.assertFalse(rep["passed"])
        self.assertTrue((out / "lod0.glb").exists() and (out / "thumb_front.png").exists())
        man = self.load(out, "manifest.json")
        self.assertTrue(man["id"].startswith("local."))
        self.assertEqual(man["category"], "prop")  # catégorie du générateur sans descripteur
        # la même feuille déclarée comme végétation passe
        code, _ = self.dry(recipe(prog({"op": "plane", "id": "p", "size": [1, 1], "material": "foliage.leaves"})), "leaf",
                           descriptor={"id": "veg.leaf.card", "title": "Feuille", "category": "vegetation_ground"})
        self.assertEqual(code, runtime.EXIT_OK)

    def test_descriptor_errors_and_options(self) -> None:
        code, out = self.dry(recipe(BENCH), "bad", descriptor={**DESCRIPTOR, "license": "GPL"})
        self.assertEqual(code, runtime.EXIT_INVALID)
        build = self.load(out, "build.json")
        self.assertEqual(build["issues"][0]["path"], "asset.license")
        self.assertEqual(sorted(p.name for p in out.iterdir()), ["build.json"])
        code, out = self.dry(recipe(BENCH), "badjson", descriptor="{\"id\": ")
        self.assertEqual(self.load(out, "build.json")["issues"][0]["code"], "asset.json")
        code, out = self.dry(recipe(BENCH), "nothumb", "--no-thumbnails")
        self.assertEqual(code, runtime.EXIT_OK)
        self.assertFalse(any(p.name.startswith("thumb_") for p in out.iterdir()))
        self.assertEqual(self.load(out, "report.json")["thumbnails"], [])
        code, out = self.dry(recipe(BENCH), "warn", descriptor={**DESCRIPTOR, "materials": {"stone.masonry": {"tintable": True}}})
        self.assertEqual(code, runtime.EXIT_OK)
        self.assertIn("asset.unknown_slot", [i["code"] for i in self.load(out, "build.json")["issues"]])
        r = self.tmp / "r.json"
        r.write_text(json.dumps(recipe(BENCH)), encoding="utf-8")
        for args in (["--thumbnail-size", "8"], ["--thumbnail-size", "abc"], ["--thumbnail-size"], ["--build-only", "--asset", "x.json"],
                     ["--asset", "a.json", "--asset=b.json"], ["--no-such-option"]):
            self.assertEqual(self.run_main("--dry-run", str(r), str(self.tmp / "u"), *args)[0], runtime.EXIT_USAGE, args)
        code, out = self.dry(recipe(BENCH), "eq", "--thumbnail-size=32")
        self.assertEqual(code, runtime.EXIT_OK)
        self.assertEqual(thumbnails.decode_png_size((out / "thumb_top.png").read_bytes()), (32, 32))

    def test_category_drives_the_triangle_budget(self) -> None:
        dense = prog({"op": "sphere", "id": "s", "radius": 0.3, "segments": 32, "rings": 16, "material": "foliage.leaves"})
        code, out = self.dry(recipe(dense), "dense", descriptor={"id": "veg.clover", "title": "Trèfle", "category": "vegetation_ground"})
        self.assertEqual(code, runtime.EXIT_REJECTED)
        failed = [c for c in self.load(out, "report.json")["checks"] if not c["passed"]]
        self.assertEqual([c["id"] for c in failed], ["tri.budget"])
        self.assertEqual(failed[0]["limit"], 600)

    def test_subprocess_entry_point_writes_the_pipeline(self) -> None:
        r = self.tmp / "recipe.json"
        r.write_text(json.dumps(recipe(BENCH)), encoding="utf-8")
        out = self.tmp / "sub"
        p = subprocess.run([sys.executable, str(RUNTIME), "--dry-run", str(r), str(out), "--thumbnail-size", "32"], cwd=str(PY_ROOT), capture_output=True, timeout=300)
        self.assertEqual(p.returncode, 0, p.stderr.decode("utf-8", "replace"))
        self.assertIn("metricsHash", p.stdout.decode("utf-8"))
        self.assertEqual(sorted(x.name for x in out.iterdir()), expected_files(out))


# =====================================================================================
# intégration Blender (ignorée proprement si Blender est absent)
# =====================================================================================

GLTF_IMPORT_SCRIPT = r'''
import bpy, json, sys
args = sys.argv[sys.argv.index("--") + 1:]
out = {}
for path in args[:-1]:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    result = bpy.ops.import_scene.gltf(filepath=path)
    objs = {}
    for o in bpy.context.scene.objects:
        e = {"type": o.type, "parent": o.parent.name if o.parent else None, "location": list(o.matrix_world.translation)}
        m3 = o.matrix_world.to_3x3()
        e["axes"] = [list(m3.col[0]), list(m3.col[1]), list(m3.col[2])]
        if o.type == "MESH":
            me = o.data
            e["vertices"] = len(me.vertices)
            e["polygons"] = len(me.polygons)
            e["loops_per_polygon"] = sorted({p.loop_total for p in me.polygons})
            e["materials"] = [m.name for m in me.materials]
            e["uv_layers"] = len(me.uv_layers)
            ws = [o.matrix_world @ v.co for v in me.vertices]
            e["min"] = [min(w[k] for w in ws) for k in range(3)]
            e["max"] = [max(w[k] for w in ws) for k in range(3)]
        objs[o.name] = e
    out[path] = {"result": sorted(result), "objects": objs}
with open(args[-1], "w", encoding="utf-8") as f:
    json.dump(out, f)
'''


@unittest.skipIf(BLENDER is None, "Blender introuvable (TERRALOOM_BLENDER, PATH, emplacements usuels) : intégration ignorée")
class TestBlenderPipeline(unittest.TestCase):
    tmp: Path
    runs: Dict[str, Any]

    @classmethod
    def run_blender(cls, name: str, content: Any, *flags: str) -> Dict[str, Any]:
        rp = cls.tmp / f"{name}.json"
        rp.write_text(json.dumps(content), encoding="utf-8")
        out = cls.tmp / name
        cmd = [BLENDER, "--background", "--factory-startup", "--python-exit-code", "5", "--python", str(RUNTIME), "--", str(rp), str(out), "--thumbnail-size", "64", *flags]
        p = subprocess.run(cmd, capture_output=True, timeout=900)
        load = lambda f: json.loads((out / f).read_text(encoding="utf-8")) if (out / f).exists() else None  # noqa: E731
        return {"code": p.returncode, "out": out, "build": load("build.json"), "report": load("report.json"), "manifest": load("manifest.json"),
                "stderr": p.stderr.decode("utf-8", "replace"), "stdout": p.stdout.decode("utf-8", "replace")}

    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = Path(tempfile.mkdtemp(prefix="tl_c9_blender_"))
        desc = cls.tmp / "desc.json"
        desc.write_text(json.dumps({"id": "prop.crate.bored", "title": "Caisse percée", "category": "prop"}), encoding="utf-8")
        cls.runs = {
            "full": cls.run_blender("full", recipe(INTEGRATION), "--asset", str(desc), "--save-blend", "--scene-report"),
            "again": cls.run_blender("again", recipe(INTEGRATION), "--asset", str(desc)),
            "pure": cls.run_blender("pure", recipe(BENCH)),
        }
        # même programme pur, hors de Blender
        out = cls.tmp / "pure_py"
        rp = cls.tmp / "pure.json"
        with contextlib.redirect_stdout(io.StringIO()):
            runtime.main(["--dry-run", str(rp), str(out), "--thumbnail-size", "64"])
        cls.pure_py = out
        # relecture des GLB par l'importeur glTF de Blender
        script = cls.tmp / "import_gltf.py"
        script.write_text(GLTF_IMPORT_SCRIPT, encoding="utf-8")
        cls.imported_json = cls.tmp / "imported.json"
        last = json.loads((cls.runs["full"]["out"] / "manifest.json").read_text(encoding="utf-8"))["lods"][-1]["level"]
        files = [str(cls.runs["full"]["out"] / "lod0.glb"), str(cls.runs["full"]["out"] / f"lod{last}.glb")]
        if (cls.runs["full"]["out"] / "collision.glb").exists():
            files.append(str(cls.runs["full"]["out"] / "collision.glb"))
        cls.import_files = files
        p = subprocess.run([BLENDER, "--background", "--factory-startup", "--python-exit-code", "5", "--python", str(script), "--", *files, str(cls.imported_json)],
                           capture_output=True, timeout=600)
        cls.import_stderr = p.stderr.decode("utf-8", "replace")
        cls.imported = json.loads(cls.imported_json.read_text(encoding="utf-8")) if cls.imported_json.exists() else None

    @classmethod
    def tearDownClass(cls) -> None:
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def ok(self, name: str) -> Dict[str, Any]:
        run = self.runs[name]
        self.assertEqual(run["code"], 0, run["stderr"][-3000:] + run["stdout"][-2000:])
        self.assertEqual(run["build"]["status"], "ok", run["build"]["issues"])
        return run

    def test_bevel_and_boolean_asset_passes_g1(self) -> None:
        run = self.ok("full")
        rep = run["report"]
        self.assertTrue(rep["passed"], [c for c in rep["checks"] if not c["passed"]])
        self.assertEqual(rep["blenderVersion"], run["build"]["runtime"]["blenderVersion"])
        pipe = run["build"]["pipeline"]
        self.assertEqual(pipe["scene"]["source"], "blender")
        self.assertEqual(pipe["scene"]["transformDeviation"], 0.0)
        self.assertEqual(pipe["scene"]["unitScale"], 1.0)
        self.assertEqual(rep["metrics"]["nonManifoldEdges"], 0)
        self.assertEqual(run["manifest"]["id"], "prop.crate.bored")
        self.assertTrue((run["out"] / "asset.blend").exists())
        objs = {o["name"]: o for o in run["build"]["scene"]["objects"]}
        self.assertEqual(set(objs), {"asset", "socket.top", "socket.left"})
        self.assertEqual(objs["asset"]["polygons"], rep["metrics"]["triangles"])
        self.assertEqual(objs["asset"]["materials"], ["wood.planks", "metal.iron"])

    def test_metrics_hash_is_reproduced(self) -> None:
        a, b = self.ok("full")["report"], self.ok("again")["report"]
        self.assertEqual(a["metricsHash"], b["metricsHash"])
        self.assertEqual(a["metrics"], b["metrics"])
        self.assertEqual(a["checks"], b["checks"])

    def test_pure_program_same_hash_and_bytes_inside_and_outside_blender(self) -> None:
        run = self.ok("pure")
        py_report = json.loads((self.pure_py / "report.json").read_text(encoding="utf-8"))
        self.assertEqual(run["report"]["metricsHash"], py_report["metricsHash"])
        # GLB et manifeste à l'octet près ; les PNG ne sont pas comparés (zlib peut différer entre
        # le Python embarqué de Blender et celui-ci)
        levels = [lod["level"] for lod in json.loads((self.pure_py / "manifest.json").read_text(encoding="utf-8"))["lods"]]
        for name in [f"lod{n}.glb" for n in levels] + ["manifest.json"]:
            self.assertEqual((run["out"] / name).read_bytes(), (self.pure_py / name).read_bytes(), name)

    def test_blender_gltf_importer_reads_our_glb(self) -> None:
        self.assertIsNotNone(self.imported, self.import_stderr[-3000:])
        run = self.ok("full")
        lods_info = {lod["file"]: lod for lod in run["build"]["pipeline"]["lods"]}
        for path in self.import_files:
            entry = self.imported[path]
            self.assertEqual(entry["result"], ["FINISHED"])
            name = Path(path).name
            if name == "collision.glb":
                col = entry["objects"]["collision"]
                self.assertEqual(col["loops_per_polygon"], [3])
                continue
            asset = entry["objects"]["asset"]
            self.assertEqual(asset["polygons"], lods_info[name]["triangles"])
            self.assertEqual(asset["vertices"], lods_info[name]["glbVertices"])
            self.assertEqual(asset["loops_per_polygon"], [3])
            self.assertEqual(asset["materials"], ["wood.planks", "metal.iron"])
            self.assertEqual(asset["uv_layers"], 1)
            if name == "lod0.glb":
                b = run["report"]["metrics"]["bounds"]
                # glTF Y-up -> Blender Z-up : (x, y, z) -> (x, −z, y), base en Z = 0
                for got, want in zip(asset["min"], (b["min"][0], -b["max"][2], b["min"][1])):
                    self.assertAlmostEqual(got, want, places=5)
                for got, want in zip(asset["max"], (b["max"][0], -b["min"][2], b["max"][1])):
                    self.assertAlmostEqual(got, want, places=5)
                sockets = {s["id"]: s for s in run["manifest"]["sockets"]}
                for sid in ("top", "left"):
                    node = entry["objects"][f"socket.{sid}"]
                    self.assertEqual(node["parent"], "asset")
                    p = sockets[sid]["position"]
                    for got, want in zip(node["location"], (p[0], -p[2], p[1])):
                        self.assertAlmostEqual(got, want, places=5)
                    # l'importeur convertit aussi les axes locaux : +Z glTF du socket (normale) = −Y local Blender
                    normal = [-c for c in node["axes"][1]]
                    n = mu.quat_rotate(sockets[sid]["rotation"], (0.0, 0.0, 1.0))
                    for got, want in zip(normal, (n[0], -n[2], n[1])):
                        self.assertAlmostEqual(got, want, places=5)


if __name__ == "__main__":
    unittest.main()
