"""Tests des générateurs fondateurs (jalon C10) — ``python -m unittest discover -s tests``.

Sans Blender (les deux générateurs sont du Python pur) :
  - tables de paramètres : valeurs par défaut, erreurs lisibles, accord avec le validateur
    JSON Schema du registre sur une batterie de valeurs ;
  - ``geo.rock`` : sphère géodésique (effectifs exacts, surface fermée), minimum lissé, boîte
    englobante EXACTE, surface fermée et orientée, aucun pli, assise plate, mousse, graine ;
  - ``veg.tree_broadleaf`` : contraintes croisées, ordres de ramification bornés, modèle des
    tuyaux, tubes fermés au volume attendu, plan de budget (qualité puis élagage des rameaux
    terminaux), hauteur exacte, cartes de feuilles, budget de la catégorie sur un balayage ;
  - pipeline complet (normalisation, porte G1, LOD, export) et reproductibilité du ``metricsHash``.
"""

from __future__ import annotations

import math
import sys
import time
import unittest
from pathlib import Path
from typing import Any, Dict, List, Tuple

PY_ROOT = Path(__file__).resolve().parent.parent
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

from terraloom_blender import pipeline, runtime  # noqa: E402
from terraloom_blender.generators import params as gparams  # noqa: E402
from terraloom_blender.generators import registry, rock, tree_broadleaf as tree  # noqa: E402
from terraloom_blender.ops import PureBackend  # noqa: E402
from terraloom_blender.ops import mathutil as mu  # noqa: E402
from terraloom_blender.ops.core import ProgramInvalid, errors_only  # noqa: E402
from terraloom_blender.ops.mesh import Mesh  # noqa: E402
from terraloom_blender.ops.noise import Rng  # noqa: E402
from terraloom_blender.validate import STANDARD  # noqa: E402


def codes(issues: List[Any]) -> List[str]:
    return [i.code for i in errors_only(issues)]


def recipe(generator: str, params: Dict[str, Any], seed: int = 7) -> Dict[str, Any]:
    return {"recipeVersion": 1, "generatorId": generator, "generatorVersion": 1, "seed": seed, "params": params}


def run_pipeline(generator: str, params: Dict[str, Any], seed: int = 7) -> Tuple[int, Dict[str, Any], Dict[str, bytes]]:
    return runtime.run_recipe(
        recipe(generator, params, seed), use_blender=False, pipeline=pipeline.PipelineOptions(thumbnails=False)
    )


def sub_mesh(mesh: Mesh, material: int) -> Mesh:
    return Mesh(mesh.verts, [f for f, m in zip(mesh.faces, mesh.mats) if m == material])


def components(mesh: Mesh) -> List[List[int]]:
    """Composantes connexes (par sommets partagés) : listes d'indices de faces."""
    parent = list(range(len(mesh.verts)))

    def find(a: int) -> int:
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for f in mesh.faces:
        for v in f[1:]:
            ra, rb = find(f[0]), find(v)
            if ra != rb:
                parent[rb] = ra
    groups: Dict[int, List[int]] = {}
    for i, f in enumerate(mesh.faces):
        groups.setdefault(find(f[0]), []).append(i)
    return [groups[k] for k in sorted(groups)]


def max_dihedral_deg(mesh: Mesh) -> float:
    edges: Dict[Tuple[int, int], List[int]] = {}
    for i, f in enumerate(mesh.faces):
        for k in range(len(f)):
            a, b = f[k], f[(k + 1) % len(f)]
            edges.setdefault((min(a, b), max(a, b)), []).append(i)
    normals = [mu.normalize(mesh.face_newell(i)) for i in range(len(mesh.faces))]
    worst = 0.0
    for faces in edges.values():
        if len(faces) == 2:
            c = max(-1.0, min(1.0, mu.dot(normals[faces[0]], normals[faces[1]])))
            worst = max(worst, math.degrees(math.acos(c)))
    return worst


# =====================================================================================
# tables de paramètres
# =====================================================================================


class TestParams(unittest.TestCase):
    TABLES = ((rock.PARAMS, rock.params_schema), (tree.PARAMS, tree.params_schema))

    def test_defaults_fill_missing_parameters(self) -> None:
        for table, _ in self.TABLES:
            values, issues = gparams.read_params({}, table)
            self.assertEqual(issues, [])
            self.assertEqual(sorted(values), sorted(p.name for p in table))
            for p in table:
                self.assertEqual(values[p.name], p.default)
                self.assertIsInstance(values[p.name], int if p.integer else float)
                self.assertTrue(p.minimum <= p.default <= p.maximum, p.name)

    def test_errors_are_readable_and_located(self) -> None:
        values, issues = gparams.read_params({"heightM": "grand", "branchLevels": 2.5, "leafDensity": 2, "hieghtM": 3}, tree.PARAMS)
        by_path = {i.path: i for i in issues}
        self.assertEqual(by_path["params.heightM"].code, "field.type")
        self.assertIn("nombre attendu", by_path["params.heightM"].message)
        self.assertEqual(by_path["params.branchLevels"].code, "field.type")
        self.assertIn("entier attendu", by_path["params.branchLevels"].message)
        self.assertEqual(by_path["params.leafDensity"].code, "field.range")
        self.assertIn("(reçu : 2", by_path["params.leafDensity"].message)
        self.assertEqual(by_path["params.hieghtM"].code, "field.unknown")
        self.assertIn("« heightM »", by_path["params.hieghtM"].message)
        _, issues = gparams.read_params([1, 2], tree.PARAMS)
        self.assertEqual(codes(issues), ["field.type"])

    def test_booleans_and_non_finite_numbers_are_refused(self) -> None:
        for bad in (True, float("nan"), float("inf"), None, [1]):
            _, issues = gparams.read_params({"widthM": bad}, rock.PARAMS)
            self.assertEqual(codes(issues), ["field.type"], bad)

    def test_schema_agrees_with_the_registry_validator(self) -> None:
        rng = Rng(5)
        for table, schema_fn in self.TABLES:
            schema = schema_fn()
            self.assertFalse(schema["additionalProperties"])
            self.assertNotIn("required", schema)
            self.assertEqual(list(schema["properties"]), [p.name for p in table])
            for p in table:
                trials: List[Any] = [p.minimum, p.maximum, p.default, p.minimum - 1e-9, p.maximum + 1e-6, "1", None, True]
                trials += [p.minimum + (p.maximum - p.minimum) * rng.next() for _ in range(8)]
                if p.integer:
                    trials += [p.minimum + 0.5, float(p.maximum)]
                for v in trials:
                    ours = codes(gparams.read_params({p.name: v}, table)[1])
                    theirs = registry.validate_json_schema(schema, {p.name: v})
                    self.assertEqual(bool(ours), bool(theirs), (p.name, v, ours, theirs))
            self.assertTrue(registry.validate_json_schema(schema, {"inconnu": 1}))

    def test_reference_lists_every_parameter(self) -> None:
        for gen in (rock, tree):
            text = gen.reference_text()
            for p in gen.PARAMS:
                self.assertIn(f"- {p.name} :", text)


# =====================================================================================
# geo.rock
# =====================================================================================


class TestRock(unittest.TestCase):
    def test_icosahedron_is_regular_and_outward(self) -> None:
        verts, faces = rock.icosahedron()
        self.assertEqual((len(verts), len(faces)), (12, 20))
        mesh = Mesh(verts, faces)
        self.assertTrue(mesh.topology().closed_manifold)
        self.assertGreater(mesh.signed_volume(), 0.0)
        for v in verts:
            self.assertAlmostEqual(mu.length(v), 1.0, places=14)

    def test_geodesic_sphere_counts_are_exact(self) -> None:
        previous = math.inf
        for f in rock.FREQUENCY_BY_DETAIL:
            verts, tris = rock.geodesic_sphere(f)
            self.assertEqual(len(verts), 10 * f * f + 2)
            self.assertEqual(len(tris), 20 * f * f)
            mesh = Mesh(verts, tris)
            self.assertTrue(mesh.topology().closed_manifold, f)
            self.assertGreater(mesh.signed_volume(), 0.0)
            self.assertEqual(mesh.problems(), [])
            # polyèdre inscrit : tend vers la boule unité (4π/3) par défaut, en O(1/f²)
            deficit = 4.0 * math.pi / 3.0 - mesh.signed_volume()
            self.assertGreater(deficit, 0.0)
            self.assertLess(deficit, 3.0 / (f * f))
            self.assertLess(deficit, previous)
            previous = deficit
        self.assertLessEqual(20 * max(rock.FREQUENCY_BY_DETAIL) ** 2, STANDARD["maxTriangles"]["rock"])

    def test_smooth_min_is_a_lower_bound_and_exact_far_away(self) -> None:
        for a, b, k in ((1.0, 2.0, 0.5), (1.0, 1.2, 0.5), (0.7, 0.7, 0.2), (3.0, 1.0, 0.0)):
            m = rock.smooth_min(a, b, k)
            self.assertLessEqual(m, min(a, b))
            self.assertGreaterEqual(m, min(a, b) - k / 4.0)
        self.assertEqual(rock.smooth_min(1.0, 2.0, 0.5), 1.0)
        # continuité au bord du raccord
        self.assertAlmostEqual(rock.smooth_min(1.0, 1.5 - 1e-12, 0.5), 1.0, places=9)

    def test_bounds_are_exactly_the_requested_dimensions(self) -> None:
        for dims in ((1.6, 0.9, 1.2), (0.1, 0.05, 0.12), (20.0, 12.0, 20.0), (0.6, 4.0, 0.5)):
            r = rock.build({"widthM": dims[0], "heightM": dims[1], "depthM": dims[2]}, 3, PureBackend())
            lo, hi = r.mesh.bounds()
            for k in range(3):
                self.assertAlmostEqual(hi[k] - lo[k], dims[k], delta=1e-9 * max(1.0, dims[k]))
            self.assertAlmostEqual(lo[1], 0.0, delta=1e-12)
            self.assertAlmostEqual(lo[0] + hi[0], 0.0, delta=1e-9)
            self.assertAlmostEqual(lo[2] + hi[2], 0.0, delta=1e-9)

    def test_surface_is_closed_outward_and_never_folded_on_a_sweep(self) -> None:
        rng = Rng(2026)
        for k in range(24):
            params = {
                "widthM": 0.2 + 6 * rng.next(),
                "heightM": 0.2 + 3 * rng.next(),
                "depthM": 0.2 + 6 * rng.next(),
                "angularity": rng.next(),
                "roughness": rng.next(),
                "flatBase": rng.next(),
                "strata": rng.next(),
                "moss": rng.next(),
                "detail": 1 + rng.below(4),
            }
            if rock.validate(params):
                continue
            seed = rng.below(1 << 31)
            r = rock.build(params, seed, PureBackend())
            mesh = r.mesh
            topo = mesh.topology()
            self.assertTrue(topo.closed_manifold, (k, params, topo))
            self.assertGreater(mesh.signed_volume(), 0.0)
            self.assertEqual(mesh.problems(), [], params)
            self.assertEqual(mesh.triangle_count, 20 * rock.FREQUENCY_BY_DETAIL[params["detail"] - 1] ** 2)
            self.assertNotIn("rock.relief_reduced", [w.code for w in r.warnings], params)
            # surface étoilée dans l'espace unité (aucun triangle retourné vu du centre) ; la mise à
            # l'échelle par axe, linéaire de déterminant positif, garde cette injectivité
            values, _ = rock.analyze(params)
            f = rock.FREQUENCY_BY_DETAIL[params["detail"] - 1]
            dirs, tris = rock.geodesic_sphere(f)
            shape = rock.RockShape(values, seed, f)
            self.assertEqual(rock._flipped([mu.scale(u, shape.radius(u, 1.0)) for u in dirs], tris), 0, params)
            self.assertLess(max_dihedral_deg(mesh), 150.0, params)
            self.assertFalse(r.uses_blender)

    def test_star_shape_check_reduces_relief_when_needed(self) -> None:
        verts, tris = rock.geodesic_sphere(5)
        self.assertEqual(rock._flipped(verts, tris), 0)
        folded = list(verts)
        a, b, c = tris[0]
        folded[a] = mu.scale(folded[a], -1.0)  # sommet passé de l'autre côté du centre
        self.assertGreater(rock._flipped(folded, tris), 0)

    def test_flat_base_flattens_the_seat(self) -> None:
        def seat_area(flat: float) -> float:
            mesh = rock.build({"flatBase": flat, "roughness": 0.2}, 11, PureBackend()).mesh
            area = 0.0
            for i in range(len(mesh.faces)):
                n = mesh.face_newell(i)
                if n[1] < -0.999 * mu.length(n) and all(mesh.verts[v][1] < 1e-9 for v in mesh.faces[i]):
                    area += 0.5 * mu.length(n)
            return area

        self.assertGreater(seat_area(1.0), 0.3 * 1.6 * 1.2)
        self.assertLess(seat_area(0.0), seat_area(1.0) * 0.25)

    def test_moss_grows_on_upward_faces(self) -> None:
        bare = rock.build({"moss": 0.0}, 4, PureBackend())
        self.assertEqual(bare.materials, [rock.MATERIAL_ROCK])
        self.assertEqual(set(bare.mesh.mats), {0})
        mossy = rock.build({"moss": 1.0}, 4, PureBackend())
        self.assertEqual(mossy.materials, [rock.MATERIAL_ROCK, rock.MATERIAL_MOSS])
        ups = [mu.normalize(mossy.mesh.face_newell(i))[1] for i, m in enumerate(mossy.mesh.mats) if m == 1]
        self.assertGreater(len(ups), 0.15 * len(mossy.mesh.faces))
        self.assertGreater(sum(ups) / len(ups), 0.4)
        self.assertEqual(rock.build({"moss": 0.4}, 4, PureBackend()).mesh.geometry_hash(), rock.build({"moss": 0.4}, 4, PureBackend()).mesh.geometry_hash())

    def test_seed_drives_the_shape_deterministically(self) -> None:
        a = rock.build({}, 1, PureBackend()).mesh.geometry_hash()
        self.assertEqual(a, rock.build({}, 1, PureBackend()).mesh.geometry_hash())
        self.assertNotEqual(a, rock.build({}, 2, PureBackend()).mesh.geometry_hash())

    def test_invalid_parameters(self) -> None:
        self.assertEqual(codes(rock.validate({"widthM": 20, "heightM": 0.05, "depthM": 20})), ["rock.aspect"])
        self.assertEqual(codes(rock.validate({"detail": 5})), ["field.range"])
        self.assertEqual(codes(rock.validate({"widht": 2})), ["field.unknown"])
        with self.assertRaises(ProgramInvalid):
            rock.build({"angularity": 3}, 1, PureBackend())

    def test_pipeline_passes_gate_g1(self) -> None:
        for params in ({}, {"angularity": 1, "moss": 0.7, "detail": 4}, {"widthM": 0.12, "heightM": 0.06, "depthM": 0.1, "detail": 1}):
            code, rep, files = run_pipeline("geo.rock", params)
            self.assertEqual(code, 0, rep["issues"])
            self.assertTrue(rep["pipeline"]["passed"], rep["pipeline"]["failedChecks"])
            self.assertEqual(rep["pipeline"]["category"], "rock")
            self.assertIn(rep["pipeline"]["collision"]["type"], ("convex", "box"))
            self.assertIn("lod3.glb", files)


# =====================================================================================
# veg.tree_broadleaf
# =====================================================================================


def tree_params(**kw: Any) -> Dict[str, Any]:
    values, issues = tree.analyze(kw)
    assert not errors_only(issues), issues
    return values


class TestTree(unittest.TestCase):
    def test_cross_parameter_constraints(self) -> None:
        self.assertEqual(codes(tree.validate({"heightM": 3, "crownRadiusM": 2, "trunkRadiusM": 0.5})), ["tree.trunk_too_thick"])
        self.assertEqual(codes(tree.validate({"crownRadiusM": 1, "trunkRadiusM": 0.6})), ["tree.trunk_too_thick"])
        self.assertEqual(codes(tree.validate({"heightM": 4, "crownRadiusM": 6})), ["tree.crown_too_wide"])
        # bornes exactes admises
        self.assertEqual(tree.validate({"heightM": 4, "trunkRadiusM": 0.5, "crownRadiusM": 5}), [])
        msg = tree.validate({"heightM": 3, "crownRadiusM": 2, "trunkRadiusM": 0.5})[0].message
        self.assertIn("au plus 0.375 m", msg)

    def test_mock_generator_bounds_are_kept(self) -> None:
        mock = {
            "heightM": (3, 30),
            "crownRadiusM": (1, 12),
            "trunkRadiusM": (0.1, 1.5),
            "branchLevels": (1, 4),
            "leafDensity": (0, 1),
        }
        props = tree.params_schema()["properties"]
        self.assertEqual(sorted(props), sorted(mock))
        for name, (lo, hi) in mock.items():
            self.assertEqual((props[name]["minimum"], props[name]["maximum"]), (lo, hi))
        self.assertEqual(props["branchLevels"]["type"], "integer")

    def test_branch_orders_never_exceed_branch_levels(self) -> None:
        previous = 0
        for levels in (1, 2, 3, 4):
            values = tree_params(branchLevels=levels)
            crown = tree.crown_envelope(values, 9)
            sk = tree.colonize(values, 9, crown)
            self.assertLessEqual(max(sk.order), levels)
            self.assertGreaterEqual(max(sk.order), 1)
            for i, kids in enumerate(sk.children):
                if kids:
                    self.assertEqual(sk.order[kids[0]], sk.order[i])  # le premier enfant prolonge la branche
                    self.assertTrue(all(sk.order[k] == sk.order[i] + 1 for k in kids[1:]))
                    self.assertTrue(all(k > i for k in kids))
            branches = sum(max(0, len(k) - 1) for k in sk.children)
            self.assertGreaterEqual(branches, previous)
            previous = branches
            # la colonisation consomme presque tous les points d'attraction
            self.assertGreater(sk.reached, 0.5 * sk.attractors)
            self.assertLess(sk.iterations, tree.MAX_ITERATIONS)

    def test_trunk_starts_vertical_at_the_origin(self) -> None:
        values = tree_params()
        sk = tree.colonize(values, 3, tree.crown_envelope(values, 3))
        self.assertEqual(sk.pos[0], (0.0, 0.0, 0.0))
        self.assertEqual((sk.pos[1][0], sk.pos[1][2]), (0.0, 0.0))
        self.assertEqual(sk.order[0], 0)

    def test_pipe_model(self) -> None:
        sk = tree.Skeleton()
        root = sk.add((0.0, 0.0, 0.0), -1, 0)
        a = sk.add((0.0, 10.0, 0.0), root, 0)
        b = sk.add((0.0, 20.0, 0.0), a, 0)
        c = sk.add((5.0, 15.0, 0.0), a, 1)
        d = sk.add((6.0, 16.0, 0.0), c, 1)
        e = sk.add((5.0, 16.0, 1.0), c, 2)
        radii, tips = tree.pipe_radii(sk, 0.3, 100.0)
        self.assertEqual(tips, [3, 3, 1, 2, 1, 1])
        flare = 1.0 + 0.45  # empattement complet à la racine
        self.assertAlmostEqual(radii[root], 0.3 * flare, places=12)
        self.assertAlmostEqual(radii[a] ** 2, radii[b] ** 2 + radii[c] ** 2, places=12)
        self.assertAlmostEqual(radii[c] ** 2, radii[d] ** 2 + radii[e] ** 2, places=12)
        self.assertAlmostEqual(radii[b], 0.3 / math.sqrt(3.0), places=12)

    def test_tube_is_closed_and_has_the_frustum_volume(self) -> None:
        pts = [(0.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 2.0, 0.0)]
        mesh = tree.tube_mesh(pts, [0.5, 0.4, 0.3], 16, 0)
        self.assertTrue(mesh.topology().closed_manifold)
        self.assertEqual(mesh.triangle_count, tree.tube_triangles(3, 16))

        def frustum(r0: float, r1: float, h: float) -> float:  # tronc de pyramide à 16 côtés
            k = 16 * math.sin(2.0 * math.pi / 16) / 2.0
            return h * k * (r0 * r0 + r0 * r1 + r1 * r1) / 3.0

        tip = min(2.0 * 0.3, 0.5)
        expected = frustum(0.5, 0.4, 1.0) + frustum(0.4, 0.3, 1.0) + frustum(0.3, 0.0, tip)
        self.assertAlmostEqual(mesh.signed_volume(), expected, places=9)
        # coude : toujours fermé et orienté
        bent = tree.tube_mesh([(0.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.6, 1.8, 0.0)], [0.2, 0.15, 0.1], 6, 0)
        self.assertTrue(bent.topology().closed_manifold)
        self.assertGreater(bent.signed_volume(), 0.0)

    def test_wood_plan_reduces_quality_then_prunes_terminal_twigs(self) -> None:
        values = tree_params(branchLevels=4)
        crown = tree.crown_envelope(values, 5)
        sk = tree.colonize(values, 5, crown)
        pos = tree.smooth_skeleton(sk)
        radii, _ = tree.pipe_radii(sk, values["trunkRadiusM"], values["heightM"])
        chains = tree.branch_chains(sk, pos, radii)
        full = sum(tree.tube_triangles(len(c.points), tree.tube_sides(c.start_radius, 0.3, 1.0, i == 0)) for i, c in enumerate(chains))
        q, drawn = tree.plan_wood(chains, 0.3, full)
        self.assertEqual((q, all(drawn)), (1.0, True))
        q, drawn = tree.plan_wood(chains, 0.3, int(full * 0.8))
        self.assertLess(q, 1.0)
        self.assertTrue(all(drawn))
        budget = 600
        q, drawn = tree.plan_wood(chains, 0.3, budget)
        self.assertEqual(q, 0.0)
        self.assertTrue(drawn[0])  # le tronc reste toujours
        self.assertFalse(all(drawn))
        cost = sum(tree.tube_triangles(len(c.points), tree.tube_sides(c.start_radius, 0.3, q, i == 0)) for i, c in enumerate(chains) if drawn[i])
        self.assertLessEqual(cost, budget)
        for i, c in enumerate(chains):  # jamais de branche dessinée sur une mère retirée
            if drawn[i] and c.parent_chain >= 0:
                self.assertTrue(drawn[c.parent_chain], i)

    def test_default_tree(self) -> None:
        r = tree.build({}, 11, PureBackend())
        mesh = r.mesh
        self.assertEqual(r.materials, [tree.MATERIAL_BARK, tree.MATERIAL_LEAVES])
        lo, hi = mesh.bounds()
        self.assertAlmostEqual(lo[1], 0.0, delta=1e-12)
        self.assertAlmostEqual(hi[1], 12.0, delta=1e-9)
        width = max(hi[0] - lo[0], hi[2] - lo[2])
        self.assertGreater(width, 2 * 4.5 * 0.8)
        self.assertLess(width, 2 * 4.5 * 1.35)
        self.assertLessEqual(mesh.triangle_count, tree.TRIANGLE_BUDGET)
        leaves = sub_mesh(mesh, 1)
        self.assertEqual(len(leaves.faces), int(0.7 * tree.MAX_LEAF_CARDS + 0.5))
        self.assertTrue(all(len(f) == 4 for f in leaves.faces))
        wood = sub_mesh(mesh, 0)
        for comp in components(wood):  # chaque branche est un solide fermé orienté vers l'extérieur
            part = Mesh(wood.verts, [wood.faces[i] for i in comp])
            self.assertTrue(part.topology().closed_manifold)
            self.assertGreater(part.signed_volume(), 0.0)
        self.assertEqual(mesh.problems(), [])
        self.assertEqual(r.warnings, [])
        self.assertFalse(r.uses_blender)

    def test_bare_winter_tree_has_a_single_material(self) -> None:
        r = tree.build({"leafDensity": 0}, 11, PureBackend())
        self.assertEqual(r.materials, [tree.MATERIAL_BARK])
        self.assertEqual(set(r.mesh.mats), {0})
        self.assertTrue(r.mesh.topology().boundary_edges == 0)

    def test_seed_drives_the_individual_deterministically(self) -> None:
        a = tree.build({}, 1, PureBackend()).mesh.geometry_hash()
        self.assertEqual(a, tree.build({}, 1, PureBackend()).mesh.geometry_hash())
        self.assertNotEqual(a, tree.build({}, 2, PureBackend()).mesh.geometry_hash())

    def test_budget_and_shape_hold_on_a_sweep(self) -> None:
        rng = Rng(77)
        started = time.perf_counter()
        for k in range(20):
            h = 3 + 27 * rng.next()
            crown = min(1 + 11 * rng.next(), 1.25 * h)
            trunk = max(0.1, min(0.1 + 1.4 * rng.next(), h / 8, crown / 2))
            params = {"heightM": h, "crownRadiusM": crown, "trunkRadiusM": trunk, "branchLevels": 1 + rng.below(4), "leafDensity": rng.next()}
            self.assertEqual(tree.validate(params), [], params)
            r = tree.build(params, rng.below(1 << 31), PureBackend())
            mesh = r.mesh
            self.assertLessEqual(mesh.triangle_count, STANDARD["maxTriangles"]["vegetation_tree"], params)
            lo, hi = mesh.bounds()
            self.assertAlmostEqual(hi[1], h, delta=1e-9 * h)
            self.assertAlmostEqual(lo[1], 0.0, delta=1e-9)
            wood = sub_mesh(mesh, 0)
            topo = wood.topology()
            self.assertEqual((topo.boundary_edges, topo.nonmanifold_edges, topo.inconsistent_edges), (0, 0, 0), params)
            self.assertEqual(mesh.problems(), [], params)
        self.assertLess(time.perf_counter() - started, 60.0)

    def test_pipeline_passes_gate_g1_with_a_capsule(self) -> None:
        for params in ({}, {"branchLevels": 1, "leafDensity": 1, "heightM": 6, "crownRadiusM": 2.5, "trunkRadiusM": 0.2}):
            code, rep, files = run_pipeline("veg.tree_broadleaf", params)
            self.assertEqual(code, 0, rep["issues"])
            pipe = rep["pipeline"]
            self.assertTrue(pipe["passed"], pipe["failedChecks"])
            self.assertEqual(pipe["category"], "vegetation_tree")
            self.assertEqual(pipe["collision"]["type"], "capsule")
            tris = [lv["triangles"] for lv in pipe["lods"]]
            self.assertEqual(tris, sorted(tris, reverse=True))
            self.assertLess(tris[-1], tris[0])
            self.assertNotIn("collision.glb", files)

    def test_metrics_hash_is_reproducible(self) -> None:
        a = run_pipeline("veg.tree_broadleaf", {"leafDensity": 0.3}, seed=21)
        b = run_pipeline("veg.tree_broadleaf", {"leafDensity": 0.3}, seed=21)
        self.assertEqual(a[1]["pipeline"]["metricsHash"], b[1]["pipeline"]["metricsHash"])
        self.assertEqual(a[2]["lod0.glb"], b[2]["lod0.glb"])
        c = run_pipeline("veg.tree_broadleaf", {"leafDensity": 0.3}, seed=22)
        self.assertNotEqual(a[1]["pipeline"]["metricsHash"], c[1]["pipeline"]["metricsHash"])


# =====================================================================================
# registre
# =====================================================================================


class TestRegistry(unittest.TestCase):
    def test_founding_generators_are_registered(self) -> None:
        d = registry.describe()
        ids = [g["id"] for g in d["generators"]]
        self.assertEqual(ids, ["core.shape_program", "veg.tree_broadleaf", "geo.rock"])
        self.assertEqual(d["sdkVersion"], "0.3.0")
        by_id = {g["id"]: g for g in d["generators"]}
        self.assertEqual(by_id["veg.tree_broadleaf"]["entrypoint"], "generators.tree_broadleaf")
        self.assertEqual(by_id["geo.rock"]["entrypoint"], "generators.rock")
        self.assertEqual(by_id["geo.rock"]["category"], "rock")
        for gid in ("veg.tree_broadleaf", "geo.rock"):
            gen, issue = registry.find(gid, 1)
            self.assertIsNotNone(gen)
            self.assertIsNone(issue)
        _, issue = registry.find("veg.tree_broadleaf", 2)
        self.assertEqual(issue.code, "recipe.generator_version")  # type: ignore[union-attr]

    def test_runtime_refuses_invalid_parameters_before_building(self) -> None:
        code, rep, files = runtime.run_recipe(recipe("veg.tree_broadleaf", {"heightM": 40}), use_blender=False, pipeline=None)
        self.assertEqual(code, runtime.EXIT_INVALID)
        self.assertEqual([(i["path"], i["code"]) for i in rep["issues"]], [("params.heightM", "field.range")])
        self.assertIsNone(rep["build"])
        self.assertEqual(files, {})


if __name__ == "__main__":
    unittest.main()


class TestFoliageShading(unittest.TestCase):
    """Cartes de feuillage tournées vers l'extérieur du houppier, normales courbées (lot 3A)."""

    @staticmethod
    def _card(positions, tris, x: float, y: float, outward: bool) -> None:
        base = len(positions)
        positions.extend([(x, y - 0.5, -0.5), (x, y + 0.5, -0.5), (x, y + 0.5, 0.5), (x, y - 0.5, 0.5)])
        # sens direct vu depuis +X : normale +X ; « outward » selon le côté de la carte
        a, b, c, d = base, base + 1, base + 2, base + 3
        front_plus_x = [(a, b, c), (a, c, d)]
        front_minus_x = [(a, c, b), (a, d, c)]
        wants_plus = (x > 0) == outward
        tris.extend(front_plus_x if wants_plus else front_minus_x)

    def test_cards_face_out_and_normals_follow_the_crown(self) -> None:
        from terraloom_blender.normalize import TriMesh, decorate, FOLIAGE_BEND
        positions: list = []
        tris: list = []
        self._card(positions, tris, 2.0, 5.0, outward=True)
        self._card(positions, tris, -2.0, 5.0, outward=False)  # face avant tournée vers l'intérieur
        self._card(positions, tris, 0.5, 7.0, outward=True)
        mesh = TriMesh(positions, tris, [0] * len(tris), [True] * len(tris))
        normals, _ = decorate(mesh, ["foliage.broadleaf"])
        center = (0.0, 6.0, 0.0)
        for t in range(len(mesh.tris)):
            cross = mesh.tri_cross(t)
            p = mesh.positions[mesh.tris[t][0]]
            self.assertGreater(cross[0] * (p[0] - center[0]), 0.0, f"triangle {t} tourné vers l'intérieur")
            for n in normals[t]:
                self.assertAlmostEqual(math.sqrt(sum(c * c for c in n)), 1.0, places=9)
                if t < 4:  # cartes latérales : normale du côté de la carte
                    self.assertGreater(n[0] * p[0], 0.0)
        # la carte haute penche vers le haut : sa normale n'est plus horizontale
        self.assertGreater(normals[4][0][1], 0.05)
        self.assertGreater(FOLIAGE_BEND, 0.5)

    def test_foliage_welded_to_another_material_is_left_alone(self) -> None:
        from terraloom_blender.normalize import TriMesh, corner_normals, decorate
        positions = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0), (0.5, 0.5, -1.0)]
        tris = [(0, 1, 2), (0, 2, 3), (0, 4, 1)]  # la mousse (0, 1) partage ses sommets avec la roche (2)
        mesh = TriMesh(positions, list(tris), [1, 1, 0], [True, True, True])
        before = corner_normals(mesh.copy())
        normals, _ = decorate(mesh, ["ground.rock", "foliage.moss"])
        self.assertEqual(mesh.tris, tris)
        self.assertEqual(normals, before)
