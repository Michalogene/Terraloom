"""Tests de l'import des scans CC0 (``ingest.py``, lot 3C-1) — ``python -m unittest discover -s tests``.

Sans Blender : repère glTF, pivot, cibles des LOD par catégorie, élagage déterministe du feuillage,
construction des fichiers (GLB en UV « atlas », repli N0 sous son plafond, collision, ``metricsHash``).
Avec Blender (ignoré proprement s'il est absent) : un scan synthétique (sphère UV de 3 200 triangles,
posée de travers et décalée) passe toute la chaîne deux fois, aux mêmes octets.
"""

from __future__ import annotations

import json
import math
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import List, Tuple

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from terraloom_blender import export, ingest  # noqa: E402
from terraloom_blender.normalize import TriMesh  # noqa: E402
from terraloom_blender.validate import STANDARD  # noqa: E402
from test_ops import BLENDER  # noqa: E402

INGEST = HERE.parent / "terraloom_blender" / "ingest.py"


def uv_sphere(rings: int, segments: int, radius: float, center=(0.0, 0.0, 0.0)) -> ingest.LodMesh:
    """Sphère UV (repère glTF), normales et UV par coin, un emplacement."""
    pos: List[Tuple[float, float, float]] = []
    uv: List[Tuple[float, float]] = []
    for r in range(rings + 1):
        th = math.pi * r / rings
        for s in range(segments + 1):
            ph = 2 * math.pi * s / segments
            pos.append((center[0] + radius * math.sin(th) * math.cos(ph), center[1] + radius * math.cos(th), center[2] + radius * math.sin(th) * math.sin(ph)))
            uv.append((s / segments, 1 - r / rings))
    tris = []
    normals = []
    uvs = []
    row = segments + 1
    for r in range(rings):
        for s in range(segments):
            a, b, c, d = r * row + s, r * row + s + 1, (r + 1) * row + s, (r + 1) * row + s + 1
            for t in ((a, c, b), (b, c, d)):
                if len({pos[i] for i in t}) < 3:
                    continue
                tris.append(t)
                normals.append(tuple(tuple((p - q) / radius for p, q in zip(pos[i], center)) for i in t))
                uvs.append(tuple(uv[i] for i in t))
    return ingest.LodMesh(pos, tris, [0] * len(tris), normals, uvs)  # type: ignore[arg-type]


class Pure(unittest.TestCase):
    def test_axes_and_pivot(self) -> None:
        self.assertEqual(ingest.to_y_up((1.0, 2.0, 3.0)), (1.0, 3.0, -2.0))
        off = ingest.pivot_offset([(1.0, 2.0, -1.0), (3.0, 5.0, 1.0)])
        self.assertEqual(off, (-2.0, -2.0, 0.0))

    def test_targets_follow_budgets_and_strict_ratios(self) -> None:
        self.assertEqual(ingest.lod_targets(66122, "rock"), [4000, 2000, 800, 240])
        self.assertEqual(ingest.lod_targets(1500, "rock"), [1500, 750, 300, 90])
        tree = ingest.lod_targets(50000, "vegetation_tree")
        self.assertEqual(len(tree), len(STANDARD["lodTriangleRatios"]) - 1)  # l'imposteur tient lieu du dernier
        self.assertEqual(tree[0], STANDARD["maxTriangles"]["vegetation_tree"])
        for cat in ("rock", "prop", "vegetation_bush"):
            t = ingest.lod_targets(10 ** 6, cat)
            for k in range(1, len(t)):
                cap = math.ceil(t[0] * STANDARD["lodTriangleRatios"][k] * STANDARD["lodRatioTolerance"])
                self.assertLessEqual(t[k], cap)

    def test_prune_is_deterministic_and_keeps_coverage(self) -> None:
        cards = []
        for i in range(40):
            cards.append(uv_sphere(2, 3, 0.1, (i * 0.5, 1.0, 0.0)))
        tris, pos, nrm, uvs = [], [], [], []
        for c in cards:
            base = len(pos)
            pos += c.positions
            tris += [(a + base, b + base, d + base) for a, b, d in c.tris]
            nrm += c.normals
            uvs += c.uvs
        mesh = ingest.LodMesh(pos, tris, [0] * len(tris), nrm, uvs)
        per = len(cards[0].tris)
        a = ingest.prune(mesh, per * 10, [True])
        b = ingest.prune(mesh, per * 10, [True])
        self.assertEqual(a.tris, b.tris)
        self.assertEqual(a.positions, b.positions)
        self.assertLessEqual(a.triangle_count, per * 10)
        area = lambda m: sum(ingest._area(m.positions, t) for t in m.tris)  # noqa: E731
        # 10 morceaux sur 40, grossis au plus de FOLIAGE_MAX_GROWTH : l'aire ne s'effondre pas
        self.assertGreater(area(a), area(mesh) * 0.25 * 1.5 ** 2 * 0.9)
        # un emplacement non feuillage n'est jamais élagué
        self.assertEqual(ingest.prune(mesh, 10, [False]).triangle_count, mesh.triangle_count)

    def test_build_outputs(self) -> None:
        levels = [uv_sphere(20, 40, 1.0, (0.0, 1.0, 0.0)), uv_sphere(14, 28, 1.0, (0.0, 1.0, 0.0)), uv_sphere(9, 18, 1.0, (0.0, 1.0, 0.0)), uv_sphere(30, 60, 1.0, (0.0, 1.0, 0.0))]
        spec = {"assetId": "essai.rocher", "category": "rock", "source": "x.gltf", "slots": [{"slot": "rock.essai", "kind": "solid"}], "n0MaxBytes": 20000}
        asked: List[int] = []

        def reduce_last(target: int) -> ingest.LodMesh:
            asked.append(target)
            rings = max(3, int(math.sqrt(target / 2)))
            return uv_sphere(rings, rings * 2, 1.0, (0.0, 1.0, 0.0))

        files, report = ingest.build_outputs(spec, levels, [None], blender_version=None, reduce_last=reduce_last, thumbnails=False)
        self.assertEqual(sorted(f for f in files if f.endswith(".glb")), ["collision.glb", "lod0.glb", "lod1.glb", "lod2.glb", "lod3.glb"])
        self.assertLessEqual(len(files["lod3.glb"]), 20000)  # repli N0 sous son plafond
        self.assertTrue(asked)  # le dernier niveau, trop lourd, a été refait plus léger
        self.assertEqual(report["n0Level"], 3)
        self.assertEqual(report["collision"]["type"], "convex")
        self.assertRegex(report["metricsHash"], r"^[0-9a-f]{64}$")
        doc, _ = export.read_glb(files["lod0.glb"])
        self.assertEqual([(m["name"], m["extras"]["terraloom"]["uvMode"]) for m in doc["materials"]], [("rock.essai", "atlas")])
        self.assertNotIn("alphaMode", doc["materials"][0])  # pas de découpe hors feuillage
        files2, report2 = ingest.build_outputs(spec, levels, [None], blender_version=None, reduce_last=reduce_last, thumbnails=False)
        self.assertEqual(report2["metricsHash"], report["metricsHash"])
        self.assertEqual(files2["lod0.glb"], files["lod0.glb"])


@unittest.skipIf(BLENDER is None, "Blender introuvable (TERRALOOM_BLENDER, PATH, emplacements usuels) : intégration ignorée")
class InBlender(unittest.TestCase):
    def test_synthetic_scan_end_to_end(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # scan synthétique : sphère décalée et posée de travers (le pivot doit être recalculé)
            src = uv_sphere(40, 80, 0.8, (3.0, 2.5, -1.0))
            mesh = TriMesh(src.positions, src.tris, src.mats, [True] * len(src.tris))
            data, _ = export.write_asset_glb(mesh, src.normals, src.uvs, ["rock.essai"], [], {}, ["atlas"])
            (root / "scan.glb").write_bytes(data)
            spec = {"assetId": "essai.rocher", "category": "rock", "source": str(root / "scan.glb"), "objects": None, "slots": [{"slot": "rock.essai", "kind": "solid", "baseColor": None, "opacity": None}], "materialSlots": {}, "n0MaxBytes": 49152}
            (root / "spec.json").write_text(json.dumps(spec), encoding="utf-8")
            outs = []
            for k in range(2):
                out = root / f"out{k}"
                r = subprocess.run([BLENDER, "--background", "--factory-startup", "--python", str(INGEST), "--", str(root / "spec.json"), str(out)], capture_output=True, text=True, timeout=600)
                self.assertEqual(r.returncode, 0, r.stdout[-2000:] + r.stderr[-2000:])
                outs.append(out)
            report = json.loads((outs[0] / "ingest.json").read_text(encoding="utf-8"))
            # la soudure (1e-5 m) referme les pôles : quelques triangles dégénérés disparaissent
            self.assertLessEqual(report["source"]["triangles"], len(src.tris))
            self.assertGreaterEqual(report["source"]["triangles"], len(src.tris) - 4)
            targets = ingest.lod_targets(report["source"]["triangles"], "rock")
            self.assertEqual(report["targets"], targets)
            for lv, target in zip(report["lods"], targets):
                self.assertLessEqual(lv["triangles"], target)
                self.assertGreater(lv["triangles"], 0)
            lo, hi = report["bounds"]["min"], report["bounds"]["max"]
            self.assertAlmostEqual(lo[1], 0.0, places=4)  # base à Y = 0
            self.assertAlmostEqual(lo[0] + hi[0], 0.0, places=4)  # emprise centrée
            self.assertAlmostEqual(lo[2] + hi[2], 0.0, places=4)
            self.assertAlmostEqual(hi[1], 1.6, delta=0.02)  # mètres conservés
            self.assertLessEqual(report["lods"][-1]["bytes"], 49152)
            # reproductible : même métrique, mêmes octets
            report2 = json.loads((outs[1] / "ingest.json").read_text(encoding="utf-8"))
            self.assertEqual(report2["metricsHash"], report["metricsHash"])
            for lv in report["lods"]:
                self.assertEqual((outs[0] / lv["file"]).read_bytes(), (outs[1] / lv["file"]).read_bytes())


if __name__ == "__main__":
    unittest.main()
