"""Tests des textures procédurales et de l'échantillonnage de l'imposteur (lot 2B).

Sans Blender : décodeur PNG (relit ce qu'écrivent les encodeurs du SDK, refuse le reste), atlas de
feuilles (déterministe, couverture, fond sans liseré), écorce (raccordable, normales OpenGL),
échantillonneur de l'imposteur (atlas bilinéaire, moyenne pour ``metric``, couleur de secours),
et option ``--textures`` du runtime de bout en bout sur un arbre.
"""

from __future__ import annotations

import contextlib
import io
import json
import struct
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

PY_ROOT = Path(__file__).resolve().parent.parent
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

from terraloom_blender import imposter, lods, runtime, textures, thumbnails  # noqa: E402


def png_chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


class TestPng(unittest.TestCase):
    def test_reads_what_the_sdk_writes(self) -> None:
        rgb = bytes((x * 7 + y * 3) % 256 for y in range(20) for x in range(20 * 3))
        img = textures.decode_png(thumbnails.encode_png(20, 20, rgb))
        self.assertEqual((img.width, img.height, img.channels, img.data), (20, 20, 3, rgb))
        rgba = bytes((x * 5 + y) % 256 for y in range(17) for x in range(18 * 4))
        img = textures.decode_png(imposter.encode_png_rgba(18, 17, rgba))
        self.assertEqual((img.width, img.height, img.channels, img.data), (18, 17, 4, rgba))

    def test_all_row_filters(self) -> None:
        # Une image 16 × 16 en niveaux de gris, une ligne par filtre (0 à 4), relue exactement.
        w, h = 16, 16
        pixels = [[(x * 13 + y * 29) % 256 for x in range(w)] for y in range(h)]
        raw = bytearray()
        prev = [0] * w
        for y in range(h):
            f = y % 5
            raw.append(f)
            row = pixels[y]
            for x in range(w):
                a = row[x - 1] if x else 0
                b = prev[x]
                c = prev[x - 1] if x else 0
                pred = [0, a, b, (a + b) >> 1, 0][f]
                if f == 4:
                    p = a + b - c
                    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                    pred = a if pa <= pb and pa <= pc else (b if pb <= pc else c)
                raw.append((row[x] - pred) & 0xFF)
            prev = row
        data = b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 0, 0, 0, 0)) + png_chunk(b"IDAT", zlib.compress(bytes(raw))) + png_chunk(b"IEND", b"")
        img = textures.decode_png(data)
        self.assertEqual(img.data, bytes(v for row in pixels for v in row))

    def test_refuses_unsupported_or_broken_files(self) -> None:
        good = thumbnails.encode_png(16, 16, bytes(16 * 16 * 3))
        with self.assertRaises(textures.PngError):
            textures.decode_png(b"pas un png")
        broken = bytearray(good)
        broken[30] ^= 0xFF  # dans IHDR : CRC faux
        with self.assertRaises(textures.PngError):
            textures.decode_png(bytes(broken))
        sixteen = b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", struct.pack(">IIBBBBB", 16, 16, 16, 2, 0, 0, 0)) + png_chunk(b"IEND", b"")
        with self.assertRaises(textures.PngError):
            textures.decode_png(sixteen)
        tiny = thumbnails.encode_png(4, 4, bytes(4 * 4 * 3))
        with self.assertRaises(textures.PngError):
            textures.decode_png(tiny)


class TestLeafAtlas(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.img = textures.leaf_atlas(128, 1)

    def test_deterministic_and_seeded(self) -> None:
        self.assertEqual(textures.leaf_atlas(128, 1).data, self.img.data)
        self.assertNotEqual(textures.leaf_atlas(128, 2).data, self.img.data)

    def test_coverage_and_layout(self) -> None:
        img = self.img
        alpha = [img.data[i] for i in range(3, len(img.data), 4)]
        coverage = sum(1 for a in alpha if a >= 128) / len(alpha)
        self.assertGreater(coverage, 0.40)
        self.assertLess(coverage, 0.80)
        # pétiole en bas au centre de l'image (V vers le haut du monde : la carte pend du rameau)
        self.assertTrue(any(img.rgba(x, 124)[3] > 128 for x in range(48, 81)))
        # coins vides
        for x, y in ((0, 0), (127, 0)):
            self.assertEqual(img.rgba(x, y)[3], 0)

    def test_transparent_pixels_carry_the_leaf_color(self) -> None:
        img = self.img
        mean = textures.mean_linear(img)
        r, g, b, a = img.rgba(0, 0)
        self.assertEqual(a, 0)
        # fond = couleur moyenne des feuilles (aucun liseré noir au filtrage)
        self.assertAlmostEqual(textures.srgb_to_linear(g), mean[1], delta=0.02)
        self.assertGreater(g, r)
        self.assertGreater(g, b)


class TestBark(unittest.TestCase):
    def test_tileable_and_opengl_normals(self) -> None:
        size = 64
        h = textures.bark_height(size, 1)
        # raccord : l'écart entre deux bords opposés n'excède pas l'écart entre voisins intérieurs
        inner = max(abs(h[y * size + x] - h[y * size + x + 1]) for y in range(size) for x in range(size - 1))
        seam = max(abs(h[y * size + size - 1] - h[y * size]) for y in range(size))
        self.assertLessEqual(seam, inner + 1e-9)
        inner_v = max(abs(h[y * size + x] - h[(y + 1) * size + x]) for y in range(size - 1) for x in range(size))
        seam_v = max(abs(h[(size - 1) * size + x] - h[x]) for x in range(size))
        self.assertLessEqual(seam_v, inner_v + 1e-9)
        color, normal = textures.bark(size, 1)
        self.assertEqual((color.channels, normal.channels), (3, 3))
        # normales unitaires orientées vers l'extérieur de la surface (Z > 0)
        for i in range(0, size * size, 97):
            nx, ny, nz = (normal.data[3 * i + c] / 255.0 * 2.0 - 1.0 for c in range(3))
            self.assertGreater(nz, 0.0)
            self.assertAlmostEqual(nx * nx + ny * ny + nz * nz, 1.0, delta=0.03)
        self.assertEqual(textures.bark(size, 1)[0].data, color.data)


class TestSampler(unittest.TestCase):
    def test_atlas_metric_and_fallback(self) -> None:
        # Atlas 16 × 16 : moitié gauche verte opaque, moitié droite transparente.
        data = bytearray()
        for _y in range(16):
            for x in range(16):
                data.extend((40, 120, 30, 255) if x < 8 else (40, 120, 30, 0))
        atlas = textures.Image(16, 16, 4, bytes(data))
        bark = textures.Image(16, 16, 3, bytes((100, 80, 60) * 256))
        sample = textures.material_sampler(["bark.rough", "foliage.broadleaf", "stone.masonry"], {"foliage.broadleaf": atlas, "bark.rough": bark})
        self.assertGreater(sample(1, 0.1, 0.5)[3], 0.99)
        self.assertLess(sample(1, 0.9, 0.5)[3], 0.01)
        self.assertAlmostEqual(sample(1, 0.1, 0.5)[1], textures.srgb_to_linear(120), places=6)
        # metric : la couleur moyenne (linéaire) de la texture, opaque
        for got, want in zip(sample(0, 0.3, 0.7), (textures.srgb_to_linear(100), textures.srgb_to_linear(80), textures.srgb_to_linear(60), 1.0)):
            self.assertAlmostEqual(got, want, places=9)
        # sans texture : couleur de secours de la famille PBR
        self.assertEqual(sample(2, 0.5, 0.5)[:3], lods.family_color("stone.masonry"))


class TestRuntimeTextures(unittest.TestCase):
    def test_imposter_samples_the_textures(self) -> None:
        recipe = {"recipeVersion": 1, "generatorId": "veg.tree_broadleaf", "generatorVersion": 1, "seed": 3,
                  "params": {"heightM": 6, "crownRadiusM": 2, "trunkRadiusM": 0.2, "branchLevels": 1, "leafDensity": 0.3}}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "recipe.json").write_text(json.dumps(recipe), encoding="utf-8")
            tex = root / "textures"
            tex.mkdir()
            # feuillage entièrement transparent : l'imposteur ne garde que le bois
            (tex / "foliage.broadleaf.png").write_bytes(imposter.encode_png_rgba(16, 16, bytes((30, 90, 20, 0) * 256)))
            outs = {}
            for name, extra in (("plain", []), ("textured", ["--textures", str(tex)])):
                with contextlib.redirect_stdout(io.StringIO()):
                    code = runtime.main(["--dry-run", str(root / "recipe.json"), str(root / name), "--no-thumbnails", *extra])
                self.assertEqual(code, runtime.EXIT_OK)
                outs[name] = (root / name / "imposter_baseColor.png").read_bytes()
            plain, textured = (textures.decode_png(outs[k]) for k in ("plain", "textured"))
            cov = lambda img: sum(1 for i in range(3, len(img.data), 4) if img.data[i] >= 128)  # noqa: E731
            self.assertLess(cov(textured), cov(plain) * 0.8)
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                code = runtime.main(["--dry-run", str(root / "recipe.json"), str(root / "bad"), "--textures", str(root / "absent")])
            self.assertEqual(code, runtime.EXIT_USAGE)


if __name__ == "__main__":
    unittest.main()
