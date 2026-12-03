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
        self.assertEqual(ingest.lod_targets(66122, "rock"), [12000, 6000, 2400, 720])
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


#: Réducteur meshoptimizer du socle (lot S1) et Node : la chaîne externe est éprouvée s'ils sont là.
SIMPLIFIER_SCRIPT = HERE.parent.parent.parent / "starter-catalog" / "scripts" / "meshopt-lods.mjs"
MESHOPT = HERE.parent.parent.parent / "node_modules" / "meshoptimizer"


def _node() -> str | None:
    import shutil

    return shutil.which("node")


def _serve(exchange: Path, stop: "threading.Event") -> None:
    """Sert les demandes du dossier d'échange comme ``build-files.ts`` : node meshopt-lods.mjs <demande> <réponse>."""
    import subprocess

    done = set()
    while not stop.is_set():
        for req in sorted(exchange.glob("req-*.tlms")):
            if req.name in done:
                continue
            done.add(req.name)
            tmp = req.with_suffix(".tlmo.part")
            r = subprocess.run([str(_node()), str(SIMPLIFIER_SCRIPT), str(req), str(tmp)], capture_output=True, text=True)
            if r.returncode != 0:
                req.with_suffix(".err").write_text(r.stderr, encoding="utf-8")
            else:
                tmp.replace(req.with_suffix(".tlmo"))
        stop.wait(0.02)


def _meshopt(src, targets):
    """``ingest.meshopt_levels`` avec un serveur de demandes dans un fil (dossier temporaire)."""
    import tempfile
    import threading

    with tempfile.TemporaryDirectory(prefix="terraloom-echange-") as tmp:
        stop = threading.Event()
        t = threading.Thread(target=_serve, args=(Path(tmp), stop), daemon=True)
        t.start()
        try:
            return ingest.meshopt_levels(src, targets, tmp, timeout_s=120)
        finally:
            stop.set()
            t.join()


class Simplifier(unittest.TestCase):
    """Réduction par meshoptimizer (lot S1) : wedges, fichiers d'échange, niveaux reconstruits."""

    def test_wedges_split_seams_only(self) -> None:
        src = uv_sphere(8, 16, 1.0)
        w = ingest.build_wedges(src)
        # la couture (u = 0 et u = 1) dédouble ses sommets ; ailleurs un wedge par sommet utilisé
        used = {v for t in src.tris for v in t}
        self.assertEqual(len(w.vertex), len(used))
        self.assertEqual(len(w.tris), len(src.tris))
        self.assertEqual(sum(w.lock), 0)
        # deux emplacements qui se touchent : les sommets de la frontière sont verrouillés
        mats = [0 if i < len(src.tris) // 2 else 1 for i in range(len(src.tris))]
        w2 = ingest.build_wedges(ingest.LodMesh(src.positions, src.tris, mats, src.normals, src.uvs))
        self.assertGreater(sum(w2.lock), 0)

    def test_exchange_round_trip(self) -> None:
        import struct

        src = uv_sphere(8, 16, 1.0)
        w = ingest.build_wedges(src)
        data = ingest.simplifier_input(src, w, [100, 40])
        self.assertEqual(data[:4], b"TLMS")
        n, t, k = struct.unpack_from("<III", data, 8)
        self.assertEqual((n, t, k), (len(w.vertex), len(w.tris), 2))
        # sortie simulée : le premier niveau garde les 10 premiers triangles
        tris = w.tris[:10]
        out = b"TLMO" + struct.pack("<I", 1) + struct.pack("<If", 10, 0.25) + struct.pack("<30I", *[i for tri in tris for i in tri])
        levels = ingest.simplifier_output(out)
        self.assertEqual(len(levels), 1)
        self.assertAlmostEqual(levels[0][1], 0.25, places=6)
        lv = ingest.level_from_wedges(src, w, levels[0][0])
        self.assertEqual(lv.triangle_count, 10)
        # normales et UV des wedges, sommets de la source
        for t, tri in enumerate(lv.tris):
            for k2 in range(3):
                p = lv.positions[tri[k2]]
                self.assertAlmostEqual(sum(c * c for c in p), 1.0, places=9)
                self.assertEqual(lv.normals[t][k2], w.normal[tris[t][k2]])

    @unittest.skipIf(_node() is None or not SIMPLIFIER_SCRIPT.exists() or not MESHOPT.exists(), "Node ou meshoptimizer absent : réduction externe ignorée")
    def test_meshoptimizer_levels_strict_and_attributes_kept(self) -> None:
        src = uv_sphere(32, 64, 1.0)
        targets = [len(src.tris), 1500, 600, 180]
        levels, errors = _meshopt(src, targets)
        self.assertEqual(levels[0].triangle_count, len(src.tris))
        for lv, target in zip(levels, targets):
            self.assertLessEqual(lv.triangle_count, target)
            # sans limite d'erreur, la sphère lisse descend un peu sous les petites cibles (144 pour 180)
            self.assertGreaterEqual(lv.triangle_count, 0.75 * target)
        self.assertEqual(errors[0], 0.0)
        self.assertTrue(all(errors[i] <= errors[i + 1] for i in range(len(errors) - 1)))
        # attributs gardés : chaque normale est celle de la sphère au sommet (positions inchangées)
        for lv in levels[1:]:
            for t, tri in enumerate(lv.tris):
                for k2 in range(3):
                    p = lv.positions[tri[k2]]
                    n = lv.normals[t][k2]
                    self.assertAlmostEqual(p[0] * n[0] + p[1] * n[1] + p[2] * n[2], 1.0, places=4)
        # déterministe
        again, _ = _meshopt(src, targets)
        self.assertEqual([lv.tris for lv in again], [lv.tris for lv in levels])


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
