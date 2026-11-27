"""Tests du cœur PUR de l'importeur Unreal (``python -m unittest`` dans ce dossier, sans Unreal).

Lancés par packages/exporters/test/unreal.test.ts ; les cas confrontés aux implémentations
TypeScript (paquets réels, monde de calibration) sont dans ce test-là.
"""

from __future__ import annotations

import ast
import http.server
import json
import math
import os
import random
import re
import shutil
import struct
import sys
import tempfile
import threading
import unittest
import zipfile
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN_PY = os.path.join(HERE, "..", "TerraloomImporter", "Content", "Python")
sys.path.insert(0, PLUGIN_PY)

from terraloom_unreal.core import geometry, glb, json_strict, lighting, paths, png, space, terrain  # noqa: E402
from terraloom_unreal.core.context import OPTION_SPECS, ImportContext, TerraloomImportError  # noqa: E402
from terraloom_unreal.core.fetcher import Fetcher  # noqa: E402
from terraloom_unreal.core.manifest import check  # noqa: E402
from terraloom_unreal.core.zip_reader import ZipReader  # noqa: E402

P = [[1, 0, 0], [0, 0, 1], [0, 1, 0]]


def mat_from_quat(q):
    x, y, z, w = q
    return [
        [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
        [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
        [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    ]


def matmul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)] for i in range(3)]


def random_quat(rng):
    q = [rng.gauss(0, 1) for _ in range(4)]
    n = math.sqrt(sum(c * c for c in q))
    return [c / n for c in q]


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


class SpaceTest(unittest.TestCase):
    def test_points_vectors_scale(self):
        self.assertEqual(space.point((1.0, 2.0, 3.0)), (100.0, 300.0, 200.0))
        self.assertEqual(space.vector((0.0, 0.0, -1.0)), (0.0, -1.0, 0.0))  # Nord -> −Y
        self.assertEqual(space.scale((1.0, 2.0, 3.0)), (1.0, 3.0, 2.0))

    def test_quaternion_is_the_conjugation_by_the_permutation(self):
        rng = random.Random(7)
        for _ in range(200):
            q = random_quat(rng)
            expected = matmul(matmul(P, mat_from_quat(q)), P)
            actual = mat_from_quat(space.quat(q))
            for i in range(3):
                for j in range(3):
                    self.assertAlmostEqual(actual[i][j], expected[i][j], places=12)

    def test_instance_transform_commutes_with_the_conversion(self):
        rng = random.Random(11)
        for _ in range(100):
            t = [rng.uniform(-50, 50) for _ in range(3)]
            q = random_quat(rng)
            s = [rng.uniform(0.2, 3) for _ in range(3)]
            v = [rng.uniform(-5, 5) for _ in range(3)]
            canonical = space.transform_point(t, q, s, v)
            ue = space.transform_point(space.point(t), space.quat(q), space.scale(s), space.point(v))
            for a, b in zip(ue, space.point(canonical)):
                self.assertAlmostEqual(a, b, places=8)

    def test_rotators(self):
        rng = random.Random(3)
        for _ in range(100):
            pitch, yaw = rng.uniform(-89, 89), rng.uniform(-179, 179)
            f = space.rotator_forward(pitch, yaw)
            r = space.rotate(space.quat_from_rotator(pitch, yaw, 0.0), (1.0, 0.0, 0.0))
            for a, b in zip(f, r):
                self.assertAlmostEqual(a, b, places=12)
            p2, y2, _ = space.rotator_from_direction(f)
            self.assertAlmostEqual(p2, pitch, places=9)
            self.assertAlmostEqual(y2, yaw, places=9)

    def test_actor_yaw_faces_the_canonical_direction(self):
        for yaw in (0, 30, 90, 180, -90, 271.5):
            facing = space.vector((-math.sin(math.radians(yaw)), 0.0, -math.cos(math.radians(yaw))))
            f = space.rotator_forward(0.0, space.actor_yaw(yaw))
            for a, b in zip(f, facing):
                self.assertAlmostEqual(a, b, places=12)
        self.assertEqual(space.actor_yaw(0), -90.0)  # regard au Nord = −Y
        self.assertEqual(space.actor_yaw(90), 180.0)  # regard à l'Ouest = −X

    def test_front_face_convention(self):
        # Triangle canonique main droite, face avant vers +Y (vu de dessus, sens trigonométrique).
        a, b, c = (0.0, 0.0, 0.0), (0.0, 0.0, 1.0), (1.0, 0.0, 0.0)
        n = [b[1] * 0 for _ in range(1)]
        ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
        vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
        n = (uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
        self.assertGreater(n[1], 0)
        # Même ordre après la permutation : la normale d'Unreal pointe vers le haut (+Z).
        ue = space.unreal_normal(space.point(a), space.point(b), space.point(c))
        self.assertGreater(ue[2], 0)


def assert_outward(test, mesh, center):
    for sub in mesh.submeshes:
        for t in range(0, len(sub.indices), 3):
            pa, pb, pc = (mesh.positions[i] for i in sub.indices[t:t + 3])
            n = space.unreal_normal(pa, pb, pc)
            mid = [(pa[k] + pb[k] + pc[k]) / 3 - center[k] for k in range(3)]
            test.assertGreater(dot(n, mid), 0)


def edge_counts(mesh):
    counts = {}
    key = lambda p: tuple(round(c, 4) for c in p)  # noqa: E731
    for sub in mesh.submeshes:
        for t in range(0, len(sub.indices), 3):
            tri = [key(mesh.positions[i]) for i in sub.indices[t:t + 3]]
            for e in ((tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])):
                k = tuple(sorted(e))
                counts[k] = counts.get(k, 0) + 1
    return counts


class GeometryTest(unittest.TestCase):
    def test_box_faces_outward_and_closed(self):
        m = geometry.box((-50.0, -100.0, 0.0), (50.0, 100.0, 200.0), "b", "s")
        self.assertEqual(m.triangle_count, 12)
        assert_outward(self, m, (0.0, 0.0, 100.0))
        self.assertTrue(all(v == 2 for v in edge_counts(m).values()))

    def test_lake_up_and_area(self):
        poly = [(math.cos(a) * 5 - 20, -math.sin(a) * 5 + 24) for a in (i * math.pi / 6 for i in range(12))]
        m = geometry.lake(poly, 0.25, "l", "w")
        self.assertEqual(m.triangle_count, 10)
        for t in range(0, len(m.submeshes[0].indices), 3):
            n = space.unreal_normal(*(m.positions[i] for i in m.submeshes[0].indices[t:t + 3]))
            self.assertGreater(n[2], 0)
        self.assertTrue(all(abs(p[2] - 25.0) < 1e-9 for p in m.positions))
        self.assertIsNone(geometry.lake([(0, 0), (1, 1), (1, 0), (0, 1)], 0, "x", "w"))  # papillon

    def test_triangulation_of_concave_polygons(self):
        rng = random.Random(5)
        for _ in range(30):
            k = rng.randint(5, 14)
            poly = []
            for i in range(k):
                a = 2 * math.pi * i / k
                r = rng.uniform(2, 6)
                poly.append((math.cos(a) * r, math.sin(a) * r))
            if rng.random() < 0.5:
                poly.reverse()
            tris = geometry.triangulate(poly)
            self.assertIsNotNone(tris)
            self.assertEqual(len(tris), k - 2)

    def test_bridge_deck_is_closed_and_outward(self):
        m = geometry.ribbon([(-28, 1.2, 24), (-20, 1.6, 24), (-12, 1.2, 24)], 3.0, 0.0, 0.4, "d", "r")
        self.assertTrue(all(v == 2 for v in edge_counts(m).values()))
        up = [space.unreal_normal(*(m.positions[i] for i in m.submeshes[0].indices[t:t + 3])) for t in range(0, 6, 3)]
        self.assertTrue(all(n[2] > 0 for n in up))

    def test_ribbon_top_faces_up(self):
        m = geometry.ribbon([(20, 0.2, 6), (24, 0.2, 16), (30, 0.2, 28)], 2.0, 0.0, 0.0, "r", "w")
        for t in range(0, len(m.submeshes[0].indices), 3):
            self.assertGreater(space.unreal_normal(*(m.positions[i] for i in m.submeshes[0].indices[t:t + 3]))[2], 0)

    def test_sky_dome_faces_inward(self):
        m = geometry.sky_dome(1000.0, "d", "s", 12, 6)
        for t in range(0, len(m.submeshes[0].indices), 3):
            pa, pb, pc = (m.positions[i] for i in m.submeshes[0].indices[t:t + 3])
            n = space.unreal_normal(pa, pb, pc)
            self.assertLess(dot(n, [(pa[k] + pb[k] + pc[k]) / 3 for k in range(3)]), 0)

    def test_terrain_chunks_share_borders_and_seam_rings_complete_valence(self):
        n, size = 17, 32.0
        heights = [math.sin(i * 0.37) * 3 for i in range(n * n)]
        bounds = [0, 8, 16]
        chunks = [geometry.terrain_chunk(heights, n, size, bounds[i], bounds[i + 1], bounds[j], bounds[j + 1], 1, "c", "t", "seam")
                  for j in range(2) for i in range(2)]
        cell = size / (n - 1)
        for c in chunks:
            inner = c.submeshes[0]
            self.assertEqual(len(c.submeshes), 2)
            for t in range(0, len(inner.indices), 3):
                self.assertGreater(space.unreal_normal(*(c.positions[i] for i in inner.indices[t:t + 3]))[2], 0)
            # Heights recopiées : sommet (col, ligne) à la hauteur du tableau.
            for p in c.positions:
                col = round((p[0] / 100 + size / 2) / cell)
                row = round((p[1] / 100 + size / 2) / cell)
                self.assertAlmostEqual(p[2], heights[row * n + col] * 100, places=6)
            # Tout sommet d'un triangle visible voit ses 6 triangles de la grille (anneau compris).
            valence = {}
            for sub in c.submeshes:
                for i in sub.indices:
                    valence[i] = valence.get(i, 0) + 1
            used = set(inner.indices)
            for i in used:
                p = c.positions[i]
                col = round((p[0] / 100 + size / 2) / cell)
                row = round((p[1] / 100 + size / 2) / cell)
                on_border = col in (0, n - 1) or row in (0, n - 1)
                if not on_border:
                    self.assertEqual(valence[i], 6)


class TerrainTest(unittest.TestCase):
    def test_landscape_layouts_are_valid_unreal_sizes(self):
        for n in (3, 33, 127, 129, 257, 505, 513, 1009, 1025, 2017, 2049, 4033, 4097, 8129):
            side, comps, sections, quads = terrain.landscape_layout(n)
            self.assertIn(quads, (7, 15, 31, 63, 127, 255))
            self.assertIn(sections, (1, 2))
            self.assertLessEqual(comps, 32)
            self.assertEqual(side, comps * sections * quads + 1)
            self.assertGreaterEqual(side, n)
        self.assertEqual(terrain.landscape_layout(127)[0], 127)
        self.assertEqual(terrain.landscape_layout(1009)[0], 1009)
        self.assertIsNone(terrain.landscape_layout(9000))

    def test_landscape_heights_and_weights(self):
        n = 127
        rng = random.Random(9)
        q = [rng.randint(0, 65535) for _ in range(n * n)]
        lo, hi, size = -12.5, 140.25, 512.0
        s = terrain.landscape_settings(lo, hi, size, n)
        for v in (0, 1, 32768, 65535, q[77]):
            expected = (lo + v * (hi - lo) / 65535) * 100
            self.assertAlmostEqual(terrain.landscape_height_cm(v, s), expected, places=6)
        self.assertAlmostEqual(s["scale"][0], size * 100 / (n - 1))
        self.assertEqual(terrain.resample_grid(q, n, n), q)
        ns, layers = 16, 3
        splat = bytearray()
        for _ in range(ns * ns):
            a = rng.randint(0, 255)
            b = rng.randint(0, 255 - a)
            splat += bytes((a, b, 255 - a - b))
        images = terrain.landscape_weights(splat, ns, layers, 20)
        for i in range(20 * 20):
            self.assertEqual(sum(img[i] for img in images), 255)
        # Coin nord-ouest : centre du texel (0, 0) bloqué au bord -> poids du texel (0, 0).
        self.assertEqual([img[0] for img in images], list(splat[0:3]))

    def test_r16_round_trip_and_size_check(self):
        q = list(range(0, 65536, 4097))[:9]
        data = terrain.encode_r16(q)
        self.assertEqual(list(terrain.decode_r16(data, 3)), q)
        with self.assertRaises(TerraloomImportError) as e:
            terrain.decode_r16(data[:-2], 3)
        self.assertEqual(e.exception.code, "package.bad_buffer")


def png_chunk(kind, payload):
    return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)


def filter_rows(raw_rows, bpp, kind):
    out = bytearray()
    prev = bytes(len(raw_rows[0]))
    for row in raw_rows:
        f = bytearray(len(row))
        for i in range(len(row)):
            a = row[i - bpp] if i >= bpp else 0
            b = prev[i]
            c = prev[i - bpp] if i >= bpp else 0
            if kind == 0:
                pred = 0
            elif kind == 1:
                pred = a
            elif kind == 2:
                pred = b
            elif kind == 3:
                pred = (a + b) >> 1
            else:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pred = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
            f[i] = (row[i] - pred) & 255
        out.append(kind)
        out += f
        prev = row
    return bytes(out)


def make_png(width, height, color_type, depth, rows, kind=0, extra=b""):
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color_type]
    bpp = max(1, channels * depth // 8)
    ihdr = struct.pack(">IIBBBBB", width, height, depth, color_type, 0, 0, 0)
    data = filter_rows(rows, bpp, kind)
    return png.SIGNATURE + png_chunk(b"IHDR", ihdr) + extra + png_chunk(b"IDAT", zlib.compress(data)) + png_chunk(b"IEND", b"")


class PngTest(unittest.TestCase):
    def test_all_filters_rgba_and_rgb(self):
        rng = random.Random(1)
        w, h = 7, 5
        rgba = [bytes(rng.randrange(256) for _ in range(w * 4)) for _ in range(h)]
        for kind in range(5):
            img = png.decode(make_png(w, h, 6, 8, rgba, kind))
            self.assertEqual(bytes(img.rgba), b"".join(rgba))
            self.assertEqual(img.source_channels, 4)
        rgb = [bytes(rng.randrange(256) for _ in range(w * 3)) for _ in range(h)]
        img = png.decode(make_png(w, h, 2, 8, rgb, 4))
        expected = bytearray()
        for row in rgb:
            for x in range(w):
                expected += row[3 * x:3 * x + 3] + b"\xff"
        self.assertEqual(bytes(img.rgba), bytes(expected))

    def test_low_depth_gray_and_16_bits(self):
        rows = [bytes([0b00011011]), bytes([0b11100100])]  # 4 pixels de 2 bits par ligne
        img = png.decode(make_png(4, 2, 0, 2, rows))
        self.assertEqual(list(img.rgba[0::4]), [0, 85, 170, 255, 255, 170, 85, 0])
        rows16 = [bytes([0x12, 0x34, 0xAB, 0xCD])]
        img = png.decode(make_png(2, 1, 0, 16, rows16))
        self.assertEqual(list(img.rgba[0::4]), [0x12, 0xAB])

    def test_palette_with_trns(self):
        plte = png_chunk(b"PLTE", bytes([255, 0, 0, 0, 255, 0]))
        trns = png_chunk(b"tRNS", bytes([128]))
        img = png.decode(make_png(2, 1, 3, 8, [bytes([0, 1])], 0, plte + trns))
        self.assertEqual(bytes(img.rgba), bytes([255, 0, 0, 128, 0, 255, 0, 255]))
        self.assertEqual(img.source_channels, 4)

    def test_encode_round_trip_and_structure_only(self):
        pixels = bytes(range(256)) * 3
        data = png.encode(16, 16, 3, pixels)
        img = png.decode(data)
        self.assertEqual(bytes(img.rgba[0::4]), pixels[0::3])
        shallow = png.decode(data, pixels=False)
        self.assertEqual((shallow.width, shallow.height, shallow.rgba), (16, 16, None))

    def test_corrupted_files_refused(self):
        good = png.encode(4, 4, 4, bytes(64))
        bad_crc = bytearray(good)
        bad_crc[30] ^= 1
        truncated = good[:-20]
        bad_filter = make_png(2, 2, 0, 8, [b"\x00\x00", b"\x00\x00"])
        # filtre 7 inconnu dans la 2e ligne
        raw = zlib.decompress(bad_filter[8 + 25 + 8:-12 - 4])
        forged = png.SIGNATURE + bad_filter[8:8 + 25] + png_chunk(b"IDAT", zlib.compress(raw[:3] + b"\x07" + raw[4:])) + png_chunk(b"IEND", b"")
        for data in (bytes(bad_crc), truncated, b"not a png", forged):
            with self.assertRaises(TerraloomImportError) as e:
                png.decode(data)
            self.assertEqual(e.exception.code, "png.invalid")
        with self.assertRaises(TerraloomImportError):
            png.decode(forged, pixels=False)


def forge_zip(entries, flag=0, method=None, crc_delta=0):
    buf = bytearray()
    central = bytearray()
    for name, data in entries:
        nb = name.encode("utf-8")
        comp = zlib.compressobj(6, zlib.DEFLATED, -15)
        cdata = comp.compress(data) + comp.flush()
        m = 8 if method is None else method
        crc = (zlib.crc32(data) + crc_delta) & 0xFFFFFFFF
        off = len(buf)
        buf += struct.pack("<IHHHHHIIIHH", 0x04034B50, 20, flag, m, 0, 0x21, crc, len(cdata), len(data), len(nb), 0) + nb + cdata
        central += struct.pack("<IHHHHHHIIIHHHHHII", 0x02014B50, 20, 20, flag, m, 0, 0x21, crc, len(cdata), len(data), len(nb), 0, 0, 0, 0, 0, off) + nb
    end = struct.pack("<IHHHHIIH", 0x06054B50, 0, 0, len(entries), len(entries), len(central), len(buf), 0)
    return bytes(buf + central + end)


class ZipTest(unittest.TestCase):
    def test_reads_archives_written_by_python(self):
        tmp = tempfile.mkdtemp()
        try:
            path = os.path.join(tmp, "a.zip")
            with zipfile.ZipFile(path, "w") as z:
                z.writestr("world.json", "{}", compress_type=zipfile.ZIP_DEFLATED)
                z.writestr("terrain/height.r16", b"\x00\x01" * 100, compress_type=zipfile.ZIP_STORED)
                z.writestr("empty.bin", b"", compress_type=zipfile.ZIP_DEFLATED)
            with open(path, "rb") as fh:
                r = ZipReader(fh.read())
            self.assertEqual(r.names, ["world.json", "terrain/height.r16", "empty.bin"])
            self.assertEqual(r.read("terrain/height.r16"), b"\x00\x01" * 100)
            self.assertEqual(r.read("empty.bin"), b"")
        finally:
            shutil.rmtree(tmp)

    def test_forged_archives_refused(self):
        ok = forge_zip([("a.txt", b"hello")])
        self.assertEqual(ZipReader(ok).read("a.txt"), b"hello")
        cases = [
            (forge_zip([("a.txt", b"hello")], crc_delta=1), "zip.invalid", True),
            (forge_zip([("a.txt", b"hello")], flag=1), "zip.invalid", False),
            (forge_zip([("a.txt", b"hello")], method=12), "zip.invalid", False),
            (forge_zip([("../evil.txt", b"x")]), "package.bad_path", False),
            (forge_zip([("C:/evil.txt", b"x")]), "package.bad_path", False),
            (forge_zip([("A.txt", b"x"), ("a.TXT", b"y")]), "package.bad_path", False),
            (ok[:-5], "zip.invalid", False),
        ]
        for data, code, on_read in cases:
            with self.assertRaises(TerraloomImportError) as e:
                r = ZipReader(data)
                if on_read:
                    r.read(r.names[0])
            self.assertEqual(e.exception.code, code)
        z64 = bytearray(ok)
        end = z64.rfind(b"PK\x05\x06")
        z64 = z64[:end] + struct.pack("<IIQI", 0x07064B50, 0, 0, 1) + z64[end:]
        with self.assertRaises(TerraloomImportError):
            ZipReader(bytes(z64))


class JsonTest(unittest.TestCase):
    def test_strict(self):
        self.assertEqual(json_strict.parse_text('{"a": [1, 2.5, "é", null, true]}'), {"a": [1, 2.5, "é", None, True]})
        for bad in ('{"a": 1, "a": 2}', '[NaN]', '[1e400]', '["\\ud800"]', '\ufeff{}', "[1,]", "[01]", '["\x01"]', "[" * 300 + "]" * 300, "{} x"):
            with self.assertRaises(json_strict.JsonError, msg=repr(bad[:20])):
                json_strict.parse_text(bad)
        self.assertEqual(len(json_strict.parse_text("[" * 200 + "]" * 200)), 1)
        with self.assertRaises(json_strict.JsonError):
            json_strict.parse_bytes(b"\xff{}")


class PathsTest(unittest.TestCase):
    def test_rules(self):
        self.assertIsNone(paths.unsafe_reason("assets/a.b/lod0.glb"))
        for bad in ("", "/abs", "a//b", "a/./b", "a/../b", "a\\b", "C:x", "a/b.", "a/b ", "a\x01"):
            self.assertIsNotNone(paths.unsafe_reason(bad), bad)
        self.assertIsNotNone(paths.unsafe_reason("a" * 1025))
        self.assertIsNotNone(paths.unsafe_reason("\U0001F600" * 513))  # 1026 unités UTF-16
        self.assertTrue(paths.is_absolute_url("https://x"))
        self.assertFalse(paths.is_absolute_url("C:/x"))
        self.assertEqual(paths.extension("https://x/a.PNG?v=1#f"), "png")
        self.assertIsNone(paths.extension("a/.png"))
        self.assertTrue(paths.is_slug("veg.tree_a-1"))
        self.assertFalse(paths.is_slug("Veg"))
        self.assertEqual(paths.node_name("calibration.arrow-l"), "calibration_arrow_l")
        self.assertEqual(paths.chunk_label(-3), "m3")


def make_glb(doc, binary):
    j = json.dumps(doc).encode("utf-8")
    j += b" " * ((4 - len(j) % 4) % 4)
    binary += b"\x00" * ((4 - len(binary) % 4) % 4)
    body = struct.pack("<II", len(j), 0x4E4F534A) + j + struct.pack("<II", len(binary), 0x004E4942) + binary
    return struct.pack("<III", 0x46546C67, 2, 12 + len(body)) + body


def triangle_glb(node, required=None):
    pos = struct.pack("<9f", 0, 0, 0, 0, 0, 1, 1, 0, 0)  # face avant vers +Y (main droite)
    nrm = struct.pack("<9f", 0, 1, 0, 0, 1, 0, 0, 1, 0)
    idx = struct.pack("<3H", 0, 1, 2) + b"\x00\x00"
    binary = pos + nrm + idx
    doc = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [node],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1}, "indices": 2, "material": 0}]}],
        "materials": [{"name": "slot.a", "pbrMetallicRoughness": {"baseColorFactor": [0.5, 0.25, 1, 1]}}],
        "buffers": [{"byteLength": len(binary)}],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 36}, {"buffer": 0, "byteOffset": 36, "byteLength": 36}, {"buffer": 0, "byteOffset": 72, "byteLength": 6}],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"},
            {"bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC3"},
            {"bufferView": 2, "componentType": 5123, "count": 3, "type": "SCALAR"},
        ],
    }
    if required:
        doc["extensionsRequired"] = required
    return make_glb(doc, binary)


class GlbTest(unittest.TestCase):
    def face_up(self, mesh):
        tri = [mesh.positions[i] for i in mesh.submeshes[0].indices]
        return space.unreal_normal(*tri)[2]

    def test_conversion_and_faces(self):
        m = glb.read(triangle_glb({"mesh": 0, "translation": [1, 2, 3]}), "t")
        self.assertEqual(m.positions[1], (100.0, 400.0, 200.0))  # (1, 2, 4) m -> (100, 400, 200) cm
        self.assertEqual(m.normals[0], (0.0, 0.0, 1.0))
        self.assertGreater(self.face_up(m), 0)
        self.assertEqual(m.submeshes[0].slot, "slot.a")
        self.assertEqual(m.submeshes[0].material.base_color, [0.5, 0.25, 1.0, 1.0])

    def test_mirrored_node_keeps_front_face_outward(self):
        m = glb.read(triangle_glb({"mesh": 0, "scale": [-1, 1, 1]}), "t")
        self.assertGreater(self.face_up(m), 0)
        m = glb.read(triangle_glb({"mesh": 0, "matrix": [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]}), "t")
        self.assertLess(self.face_up(m), 0)  # retourné : la face avant regarde vers le bas
        self.assertLess(m.normals[0][2], 0)

    def test_refused(self):
        for data in (triangle_glb({"mesh": 0}, ["KHR_draco_mesh_compression"]), triangle_glb({"mesh": 0})[:40], b"glTF"):
            with self.assertRaises(glb.GlbError):
                glb.read(data, "t")


class LightingTest(unittest.TestCase):
    def test_gradient_sky_illuminance_by_quadrature(self):
        z, h, e = (0.12, 0.25, 0.6), (0.6, 0.68, 0.78), 15000.0
        k = lighting.gradient_scale(z, h, e)
        n = 4000
        total = 0.0
        for i in range(n):
            mu = (i + 0.5) / n
            lum = k * (lighting.luminance(h) * (1 - mu) + lighting.luminance(z) * mu)
            total += lum * mu * 2 * math.pi / n
        self.assertAlmostEqual(total / e, 1.0, places=6)

    def test_units(self):
        self.assertAlmostEqual(lighting.candela(4 * math.pi, "point", None), 1.0)
        self.assertAlmostEqual(lighting.candela(2 * math.pi * (1 - math.cos(math.radians(20))), "spot", 40), 1.0)
        self.assertAlmostEqual(math.log2(16 / (1 / lighting.shutter_speed(14))), 14)
        s, a = lighting.mie_from_turbidity(3)
        self.assertGreater(s, lighting.UE_MIE_SCATTERING_PER_KM)
        self.assertAlmostEqual(a / s, lighting.UE_MIE_ABSORPTION_PER_KM / lighting.UE_MIE_SCATTERING_PER_KM)
        self.assertEqual(lighting.mie_from_turbidity(1)[0], lighting.UE_MIE_SCATTERING_PER_KM)
        self.assertEqual(lighting.srgb8([0, 1, 0.5]), [0, 255, 188])  # floor(0,7354 × 255,999)


class OptionsTest(unittest.TestCase):
    def test_validation(self):
        ctx = ImportContext({"inconnue/x": 1, "terrain/pas_maillage": 2.5, "ciel/mode": "nuit", "eau/maillages": False, "lod/champ_vision_deg": 200})
        codes = sorted(w.code for w in ctx.warnings)
        self.assertEqual(codes, ["option.invalid", "option.invalid", "option.invalid", "option.unknown"])
        self.assertIs(ctx.opt("eau/maillages"), False)
        self.assertEqual(ctx.opt("terrain/pas_maillage"), 1)
        keys = [s.key for s in OPTION_SPECS]
        self.assertEqual(len(keys), len(set(keys)))


class _Handler(http.server.BaseHTTPRequestHandler):
    files = {}

    def log_message(self, *args):  # silencieux
        pass

    def do_GET(self):  # noqa: N802 - API d'http.server
        path = self.path.split("?")[0]
        if path.startswith("/redirect/"):
            self.send_response(302)
            self.send_header("Location", "/" + path[len("/redirect/"):])
            self.end_headers()
            return
        if path == "/loop":
            self.send_response(302)
            self.send_header("Location", "/loop")
            self.end_headers()
            return
        data = self.files.get(path)
        if data is None:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class _Source:
    def has(self, rel):
        return False


class FetcherTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        _Handler.files = {"/a.glb": b"payload-a", "/b.png": b"payload-b"}
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = "http://127.0.0.1:" + str(cls.server.server_address[1])
        cls.tmp = tempfile.mkdtemp()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        shutil.rmtree(cls.tmp)

    def fetcher(self, **opts):
        options = {"telechargement/cache": os.path.join(self.tmp, "cache"), "telechargement/delai_s": 5}
        options.update(opts)
        ctx = ImportContext(options)
        return Fetcher(_Source(), ctx, ""), ctx

    def test_download_cache_and_integrity(self):
        sha = paths.sha256_hex(b"payload-a")
        f, _ = self.fetcher()
        self.assertEqual(f.fetch(self.base + "/a.glb", sha, "lod"), b"payload-a")
        self.assertEqual(f.downloaded, 1)
        self.assertTrue(os.path.isfile(os.path.join(self.tmp, "cache", sha + ".glb")))
        f2, _ = self.fetcher(**{"telechargement/autorise": False})
        self.assertEqual(f2.fetch(self.base + "/a.glb", sha, "lod"), b"payload-a")
        self.assertEqual((f2.from_cache, f2.downloaded), (1, 0))
        f3, _ = self.fetcher()
        self.assertIsNone(f3.fetch(self.base + "/b.png", sha, "tex"))  # empreinte fausse
        self.assertIn("SHA-256", f3.last_error)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "cache", sha + ".png")))
        self.assertEqual(f3.fetch(self.base + "/redirect/b.png", None, "tex"), b"payload-b")
        self.assertIsNone(f3.fetch(self.base + "/loop", None, "tex"))
        self.assertIn("redirections", f3.last_error)
        self.assertIsNone(f3.fetch(self.base + "/absent.png", None, "tex"))
        self.assertIn("404", f3.last_error)
        self.assertIsNone(f3.fetch("ftp://x/a.png", None, "tex"))
        self.assertEqual(f3.failed, 4)

    def test_file_url(self):
        path = os.path.join(self.tmp, "local.png")
        with open(path, "wb") as fh:
            fh.write(b"local")
        f, _ = self.fetcher()
        url = "file:///" + path.replace("\\", "/").lstrip("/")
        self.assertEqual(f.fetch(url, None, "tex"), b"local")


class ManifestTest(unittest.TestCase):
    def test_header_errors(self):
        with self.assertRaises(TerraloomImportError) as e:
            check({"format": "autre"})
        self.assertEqual((e.exception.code, e.exception.field_path), ("package.bad_manifest", "format"))
        with self.assertRaises(TerraloomImportError) as e:
            check({"format": "terraloom.world", "formatVersion": "3.0"})
        self.assertEqual(e.exception.code, "package.unsupported_version")
        with self.assertRaises(TerraloomImportError) as e:
            check({"format": "terraloom.world", "formatVersion": "2.0", "contractsVersion": "3.0.0"})
        self.assertEqual((e.exception.code, e.exception.field_path), ("package.unsupported_version", "contractsVersion"))
        with self.assertRaises(TerraloomImportError) as e:
            check([])
        self.assertEqual(e.exception.field_path, "(racine)")


class CompatibilityTest(unittest.TestCase):
    """Le greffon tourne dans le Python d'Unreal 5.3 (3.9) : syntaxe et API vérifiées."""

    def plugin_files(self):
        out = []
        for root, _, files in os.walk(PLUGIN_PY):
            out.extend(os.path.join(root, f) for f in files if f.endswith(".py"))
        return sorted(out)

    def test_python_3_9_syntax(self):
        files = self.plugin_files()
        self.assertGreater(len(files), 15)
        for path in files:
            with open(path, encoding="utf-8") as f:
                ast.parse(f.read(), filename=path, feature_version=(3, 9))

    def test_no_newer_api_and_core_is_pure(self):
        forbidden = [r"\bmatch\s+\S+\s*:\s*$", r"zip\([^)]*strict\s*=", r"\.bit_count\(", r"\bExceptionGroup\b", r"\btomllib\b",
                     r"datetime\.UTC\b", r"typing\.Self\b", r"\bkw_only\s*=", r"\bslots\s*=\s*True"]
        for path in self.plugin_files():
            with open(path, encoding="utf-8") as f:
                src = f.read()
            for pattern in forbidden:
                self.assertIsNone(re.search(pattern, src, re.M), path + " : " + pattern)
            if os.sep + "core" + os.sep in path:
                self.assertNotRegex(src, r"^\s*(import|from)\s+unreal\b", path)
                self.assertNotIn("from ..editor", src, path)


if __name__ == "__main__":
    unittest.main()
