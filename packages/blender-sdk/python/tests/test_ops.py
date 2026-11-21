"""Tests du runtime Python (jalon C8) — ``python -m unittest discover -s tests`` depuis python/.

Les parties pures (algèbre, aléa, maillage, opérations, validation, schéma, runtime en mode
--dry-run, sécurité) se testent sans Blender. Le test d'intégration lance un vrai Blender en
mode sans interface s'il est trouvé (variable TERRALOOM_BLENDER, PATH, emplacements usuels),
sinon il est ignoré proprement ; TERRALOOM_SKIP_BLENDER=1 l'ignore volontairement.
"""

from __future__ import annotations

import ast
import contextlib
import glob
import io
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Dict, List, Optional

PY_ROOT = Path(__file__).resolve().parent.parent
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

from terraloom_blender import runtime  # noqa: E402
from terraloom_blender.generators import registry  # noqa: E402
from terraloom_blender.generators import shape_program as sp  # noqa: E402
from terraloom_blender.ops import OP_NAMES, OPS, PureBackend  # noqa: E402
from terraloom_blender.ops import mathutil as mu  # noqa: E402
from terraloom_blender.ops import noise  # noqa: E402
from terraloom_blender.ops.core import (  # noqa: E402
    MAX_OPS,
    MAX_TRIANGLES,
    BlenderRequired,
    Issue,
    ProgramInvalid,
)
from terraloom_blender.ops.mesh import Mesh  # noqa: E402
from terraloom_blender.ops.modifiers import subdivide_once  # noqa: E402
from terraloom_blender.ops.sockets import socket_rotation  # noqa: E402

PKG_DIR = PY_ROOT / "terraloom_blender"
RUNTIME = PKG_DIR / "runtime.py"


# =====================================================================================
# utilitaires
# =====================================================================================


def prog(*ops: Dict[str, Any]) -> Dict[str, Any]:
    return {"ops": list(ops)}


def recipe(params: Dict[str, Any], seed: int = 4242) -> Dict[str, Any]:
    return {"recipeVersion": 1, "generatorId": "core.shape_program", "generatorVersion": 1, "seed": seed, "params": params}


def build(params: Dict[str, Any], seed: int = 1):
    return sp.build(params, seed, PureBackend())


def only(op: Dict[str, Any]) -> Mesh:
    return build(prog(op)).mesh


def codes(issues: List[Issue], severity: str = "error") -> List[str]:
    return [i.code for i in issues if i.severity == severity]


def box(id: str = "b", size=(1.0, 1.0, 1.0), **kw: Any) -> Dict[str, Any]:
    d = {"op": "box", "id": id, "size": list(size), "material": "wood.planks"}
    d.update(kw)
    return d


def polygon_area(n: int, r: float) -> float:
    return 0.5 * n * r * r * math.sin(2.0 * math.pi / n)


class SolidAssertions(unittest.TestCase):
    def assertSolid(self, mesh: Mesh, msg: str = "") -> None:
        self.assertEqual(mesh.problems(), [], msg)
        topo = mesh.topology()
        self.assertTrue(topo.closed_manifold, f"{msg} {topo}")
        self.assertGreater(mesh.signed_volume(), 0.0, msg)

    def assertRel(self, a: float, b: float, rel: float = 1e-9, msg: str = "") -> None:
        self.assertLessEqual(abs(a - b), rel * max(abs(a), abs(b), 1e-300), f"{msg} {a} != {b}")


# Valeurs de référence calculées avec createRng / deriveSeed de @terraloom/contracts (TypeScript).
TS_RNG = {
    0: [0.26642920868471265, 0.0003297457005828619, 0.2232720274478197],
    1: [0.6270739405881613, 0.002735721180215478, 0.5274470399599522],
    4242: [0.5467061335220933, 0.27860878920182586, 0.9312369171530008],
    4294967295: [0.8964226141106337, 0.189478256739676, 0.7156526781618595],
}
TS_DERIVE = [(0, "", 2166136261), (4242, "displace:3", 411587439), (4294967295, "op:0", 1984327007), (123, "abc", 1544699258)]


# =====================================================================================
# algèbre
# =====================================================================================


class TestMath(unittest.TestCase):
    def test_quarter_turns_are_exact(self) -> None:
        for deg, expected in [(0, (1.0, 0.0)), (90, (0.0, 1.0)), (180, (-1.0, 0.0)), (270, (0.0, -1.0)), (360, (1.0, 0.0)),
                              (-90, (0.0, -1.0)), (450, (0.0, 1.0)), (-720, (1.0, 0.0)), (3600, (1.0, 0.0))]:
            self.assertEqual(mu.cos_sin_deg(deg), expected, deg)
        c, s = mu.cos_sin_deg(30)
        self.assertAlmostEqual(c, math.sqrt(3) / 2, places=15)
        self.assertAlmostEqual(s, 0.5, places=15)

    def test_rotation_directions_follow_right_hand_rule(self) -> None:
        self.assertEqual(mu.apply_point(mu.rotation_y(90), (1, 0, 0)), (0.0, 0.0, -1.0))
        self.assertEqual(mu.apply_point(mu.rotation_x(90), (0, 1, 0)), (0.0, 0.0, 1.0))
        self.assertEqual(mu.apply_point(mu.rotation_z(90), (1, 0, 0)), (0.0, 1.0, 0.0))

    def test_euler_order_is_x_then_y_then_z(self) -> None:
        p = (0.3, -1.2, 2.5)
        r = (20.0, -35.0, 110.0)
        expected = mu.apply_point(mu.rotation_z(r[2]), mu.apply_point(mu.rotation_y(r[1]), mu.apply_point(mu.rotation_x(r[0]), p)))
        got = mu.apply_point(mu.rotation_euler_deg(r), p)
        for a, b in zip(got, expected):
            self.assertAlmostEqual(a, b, places=12)

    def test_trs_scales_then_rotates_then_translates(self) -> None:
        m = mu.trs((1, 2, 3), (0, 90, 0), (2, 1, 1))
        self.assertEqual(mu.apply_point(m, (1, 0, 0)), (1.0, 2.0, 1.0))

    def test_mirror_has_negative_determinant(self) -> None:
        self.assertEqual(mu.linear_det(mu.scaling((-1, 1, 1))), -1.0)
        self.assertGreater(mu.linear_det(mu.rotation_euler_deg((10, 20, 30))), 0.0)

    def test_quaternion_from_basis_reproduces_axes(self) -> None:
        rng = noise.Rng(99)
        for _ in range(300):
            r = (rng.next() * 720 - 360, rng.next() * 720 - 360, rng.next() * 720 - 360)
            m = mu.rotation_euler_deg(r)
            axes = [mu.apply_vector(m, e) for e in ((1, 0, 0), (0, 1, 0), (0, 0, 1))]
            q = mu.quat_from_basis(*axes)
            self.assertAlmostEqual(sum(c * c for c in q), 1.0, places=12)
            self.assertGreaterEqual(q[3], 0.0)
            for e, axis in zip(((1, 0, 0), (0, 1, 0), (0, 0, 1)), axes):
                for a, b in zip(mu.quat_rotate(q, e), axis):
                    self.assertAlmostEqual(a, b, places=10)

    def test_quaternion_product_composes_rotations(self) -> None:
        qa = mu.quat_from_basis(*[mu.apply_vector(mu.rotation_x(90), e) for e in ((1, 0, 0), (0, 1, 0), (0, 0, 1))])
        qb = mu.quat_from_basis(*[mu.apply_vector(mu.rotation_y(90), e) for e in ((1, 0, 0), (0, 1, 0), (0, 0, 1))])
        v = (0.2, 0.7, -0.4)
        a = mu.quat_rotate(mu.quat_mul(qa, qb), v)
        b = mu.quat_rotate(qa, mu.quat_rotate(qb, v))
        for x, y in zip(a, b):
            self.assertAlmostEqual(x, y, places=12)


# =====================================================================================
# aléa
# =====================================================================================


class TestNoise(unittest.TestCase):
    def test_rng_matches_contracts_typescript(self) -> None:
        for seed, expected in TS_RNG.items():
            r = noise.Rng(seed)
            self.assertEqual([r.next(), r.next(), r.next()], expected, seed)

    def test_derive_seed_matches_contracts_typescript(self) -> None:
        for seed, label, expected in TS_DERIVE:
            self.assertEqual(noise.derive_seed(seed, label), expected, (seed, label))

    def test_derive_seed_uses_utf16_code_units(self) -> None:
        # « é » est une unité UTF-16, « 😀 » en est deux : même définition que charCodeAt
        self.assertNotEqual(noise.derive_seed(1, "é"), noise.derive_seed(1, "e"))
        self.assertEqual(len("😀".encode("utf-16-le")), 4)
        noise.derive_seed(1, "😀")  # ne lève pas

    def test_gradient_noise_is_deterministic_and_seeded(self) -> None:
        a, b, c = noise.GradientNoise3(7), noise.GradientNoise3(7), noise.GradientNoise3(8)
        pts = [(i * 0.37, i * -0.11, i * 0.53) for i in range(50)]
        self.assertEqual([a.sample(*p) for p in pts], [b.sample(*p) for p in pts])
        self.assertNotEqual([a.sample(*p) for p in pts], [c.sample(*p) for p in pts])

    def test_fbm_is_bounded_and_continuous(self) -> None:
        f = noise.Fbm3(3, 2.0, 5, 0.6)
        rng = noise.Rng(5)
        for _ in range(4000):
            p = (rng.next() * 20 - 10, rng.next() * 20 - 10, rng.next() * 20 - 10)
            v = f.sample(p)
            self.assertLessEqual(abs(v), 1.0)
            w = f.sample((p[0] + 1e-6, p[1], p[2]))
            self.assertLess(abs(v - w), 1e-3)


# =====================================================================================
# primitives
# =====================================================================================


class TestPrimitives(SolidAssertions):
    def test_box_is_exact(self) -> None:
        m = only(box(size=(2, 3, 4)))
        self.assertSolid(m)
        self.assertEqual(m.signed_volume(), 24.0)
        self.assertEqual(m.bounds(), ((-1.0, -1.5, -2.0), (1.0, 1.5, 2.0)))
        self.assertEqual(m.counts().triangles, 12)

    def test_every_solid_primitive_is_closed_and_outward(self) -> None:
        cases = [
            {"op": "cylinder", "radius": 0.5, "height": 2, "segments": 3},
            {"op": "cylinder", "radius": 0.5, "height": 2, "segments": 128},
            {"op": "cone", "radiusBottom": 1, "height": 2, "segments": 5},
            {"op": "cone", "radiusBottom": 1, "radiusTop": 0.4, "height": 2},
            {"op": "sphere", "radius": 1, "segments": 3, "rings": 2},
            {"op": "sphere", "radius": 1, "segments": 33, "rings": 17},
            {"op": "torus", "majorRadius": 1, "minorRadius": 0.3},
            {"op": "torus", "majorRadius": 1, "minorRadius": 0.99, "segments": 3, "sides": 3},
            {"op": "prism", "size": [2, 1, 3]},
        ]
        for c in cases:
            m = only(dict(c, id="p", material="stone.masonry"))
            self.assertSolid(m, str(c))

    def test_cylinder_and_cone_volumes_are_exact_polyhedra(self) -> None:
        for n in (3, 4, 7, 16, 100):
            m = only({"op": "cylinder", "id": "c", "radius": 0.4, "height": 1.5, "segments": n, "material": "metal.iron"})
            self.assertRel(m.signed_volume(), polygon_area(n, 0.4) * 1.5, 1e-12, f"n={n}")
            f = only({"op": "cone", "id": "c", "radiusBottom": 0.6, "radiusTop": 0.2, "height": 2, "segments": n, "material": "metal.iron"})
            a1, a2 = polygon_area(n, 0.6), polygon_area(n, 0.2)
            self.assertRel(f.signed_volume(), 2.0 / 3.0 * (a1 + a2 + math.sqrt(a1 * a2)), 1e-12, f"tronc n={n}")
            p = only({"op": "cone", "id": "c", "radiusBottom": 0.6, "height": 2, "segments": n, "material": "metal.iron"})
            self.assertRel(p.signed_volume(), a1 * 2.0 / 3.0, 1e-12, f"cône n={n}")

    def test_sphere_and_torus_converge_to_analytic_volumes(self) -> None:
        s = only({"op": "sphere", "id": "s", "radius": 2, "segments": 64, "rings": 32, "material": "stone.masonry"})
        self.assertLess(abs(s.signed_volume() / (4.0 / 3.0 * math.pi * 8.0) - 1.0), 0.01)
        t = only({"op": "torus", "id": "t", "majorRadius": 1, "minorRadius": 0.25, "segments": 64, "sides": 32, "material": "metal.iron"})
        self.assertLess(abs(t.signed_volume() / (2.0 * math.pi ** 2 * 1.0 * 0.0625) - 1.0), 0.01)

    def test_sphere_poles_and_equator_are_exact(self) -> None:
        m = only({"op": "sphere", "id": "s", "radius": 1, "segments": 4, "rings": 2, "material": "stone.masonry"})
        self.assertEqual(sorted(m.verts), sorted([(0.0, -1.0, 0.0), (0.0, 1.0, 0.0), (1.0, 0.0, 0.0), (0.0, 0.0, -1.0), (-1.0, 0.0, 0.0), (0.0, 0.0, 1.0)]))

    def test_prism_matches_proxy_convention(self) -> None:
        m = only({"op": "prism", "id": "roof", "size": [4, 2, 6], "material": "roof.slate"})
        self.assertEqual(m.signed_volume(), 4 * 2 / 2 * 6)
        self.assertEqual(m.bounds(), ((-2.0, -1.0, -3.0), (2.0, 1.0, 3.0)))
        top = [v for v in m.verts if v[1] == 1.0]
        self.assertEqual({v[0] for v in top}, {0.0})  # faîtage parallèle à Z

    def test_plane_is_open_and_flagged(self) -> None:
        p = prog({"op": "plane", "id": "leaf", "size": [1, 2], "material": "foliage.leaves"})
        m = build(p).mesh
        self.assertEqual(m.topology().boundary_edges, 4)
        self.assertGreater(m.face_newell(0)[1], 0.0)
        self.assertEqual(codes(sp.validate(p), "warning"), ["geometry.open_surface"])

    def test_placement_scale_rotate_translate(self) -> None:
        m = only(box(size=(2, 1, 1), at=[10, 0, 0], rotateDeg=[0, 90, 0]))
        lo, hi = m.bounds()
        self.assertEqual((lo, hi), ((9.5, -0.5, -1.0), (10.5, 0.5, 1.0)))  # exact : quart de tour sans résidu

    def test_negative_scale_keeps_faces_outward(self) -> None:
        m = only({"op": "cone", "id": "c", "radiusBottom": 1, "height": 1, "material": "x.y", "scale": [-1, 2, 1]})
        self.assertSolid(m)

    def test_shading_defaults_and_overrides(self) -> None:
        cyl = only({"op": "cylinder", "id": "c", "radius": 1, "height": 1, "segments": 8, "material": "m.a"})
        self.assertEqual(sum(cyl.smooth), 8)  # côtés lisses, couvercles nets
        flat = only({"op": "sphere", "id": "s", "radius": 1, "material": "m.a", "shading": "flat"})
        self.assertFalse(any(flat.smooth))
        smooth = only(box(shading="smooth"))
        self.assertTrue(all(smooth.smooth))

    def test_torus_minor_radius_must_be_smaller(self) -> None:
        issues = sp.validate(prog({"op": "torus", "id": "t", "majorRadius": 1, "minorRadius": 1, "material": "m.a"}))
        self.assertEqual(codes(issues), ["geometry.torus_self_intersecting"])


# =====================================================================================
# profils
# =====================================================================================

L_PROFILE = [[0, 0], [1, 0], [1, 0.2], [0.2, 0.2], [0.2, 1], [0, 1]]


class TestProfiles(SolidAssertions):
    def ex(self, profile: Any, depth: float = 0.1) -> Dict[str, Any]:
        return {"op": "extrude", "id": "e", "profile": profile, "depth": depth, "material": "wood.planks"}

    def test_concave_extrusion_volume_is_exact(self) -> None:
        m = only(self.ex(L_PROFILE))
        self.assertSolid(m)
        self.assertRel(m.signed_volume(), 0.36 * 0.1, 1e-12)

    def test_clockwise_profile_and_closing_point_are_accepted(self) -> None:
        cw = list(reversed(L_PROFILE))
        a = only(self.ex(cw))
        self.assertSolid(a)
        b = only(self.ex(L_PROFILE + [L_PROFILE[0]]))
        self.assertEqual(b.counts(), only(self.ex(L_PROFILE)).counts())

    def test_invalid_profiles_are_rejected_with_reason(self) -> None:
        cases = {
            "geometry.profile_self_intersecting": [[0, 0], [2, 2], [2, 0], [0, 1]],  # nœud papillon
            "geometry.duplicate_point": [[0, 0], [1, 0], [1, 0], [0, 1]],
            "geometry.degenerate_profile": [[0, 0], [1, 0], [2, 0]],
        }
        for code, profile in cases.items():
            issues = sp.validate(prog(self.ex(profile)))
            self.assertEqual(codes(issues), [code], profile)
            self.assertTrue(issues[0].path.startswith("params.ops[0]"))
        spike = [[0, 0], [2, 0], [1, 0], [1, 1]]  # aller-retour sur le même côté
        self.assertEqual(codes(sp.validate(prog(self.ex(spike)))), ["geometry.profile_self_intersecting"])

    def rev(self, profile: Any, closed: bool = False, segments: int = 24) -> Dict[str, Any]:
        return {"op": "revolve", "id": "r", "profile": profile, "segments": segments, "closed": closed, "material": "ceramic.glazed"}

    def test_revolve_variants_are_solid(self) -> None:
        vase = [[0, 0], [0.2, 0], [0.25, 0.3], [0.1, 0.5], [0.12, 0.6], [0, 0.6]]
        self.assertSolid(only(self.rev(vase)))
        self.assertSolid(only(self.rev(list(reversed(vase)))))  # sens inversé : rétabli
        self.assertSolid(only(self.rev([[0.2, 0], [0.3, 1]])))  # deux disques de fermeture
        self.assertSolid(only(self.rev([[0, 0], [0.3, 1]])))  # pointe en bas
        ring = [[1.0, -0.1], [1.2, -0.1], [1.2, 0.1], [1.0, 0.1]]
        m = only(self.rev(ring, closed=True, segments=64))
        self.assertSolid(m)
        # Pappus : aire 0,04 × 2π × 1,1, à la facettisation près
        self.assertLess(abs(m.signed_volume() / (0.04 * 2 * math.pi * 1.1) - 1.0), 0.005)

    def test_revolve_cylinder_equals_cylinder(self) -> None:
        a = only(self.rev([[0.5, -1], [0.5, 1]], segments=16))
        b = only({"op": "cylinder", "id": "r", "radius": 0.5, "height": 2, "segments": 16, "material": "ceramic.glazed"})
        self.assertEqual(a.verts, b.verts)
        self.assertEqual(a.faces, b.faces)

    def test_invalid_revolve_profiles(self) -> None:
        self.assertEqual(codes(sp.validate(prog(self.rev([[0, 0], [-0.1, 1]])))), ["geometry.negative_radius"])
        self.assertEqual(codes(sp.validate(prog(self.rev([[0, 0], [0.5, 0.5], [0, 1], [0.5, 1.5], [0, 2]])))), ["geometry.profile_touches_axis"])
        self.assertEqual(codes(sp.validate(prog(self.rev([[0, 0], [0.5, 1], [0, 1]], closed=True)))), ["geometry.profile_touches_axis"])
        self.assertEqual(codes(sp.validate(prog(self.rev([[0.5, 0], [0.5, 1], [0.6, 0]])))), ["geometry.profile_self_intersecting"])
        self.assertEqual(codes(sp.validate(prog(self.rev([[0, 0], [0, 1]])))), ["geometry.degenerate_profile"])

    def tube(self, path: Any, radius: float = 0.1, **kw: Any) -> Dict[str, Any]:
        d = {"op": "tube", "id": "t", "path": path, "radius": radius, "segments": 8, "material": "metal.iron"}
        d.update(kw)
        return d

    def test_straight_and_mitered_tubes_have_exact_volume(self) -> None:
        a8 = polygon_area(8, 0.1)
        straight = only(self.tube([[0, 0, 0], [0, 2, 0]]))
        self.assertSolid(straight)
        self.assertRel(straight.signed_volume(), a8 * 2.0, 1e-12)
        bent_path = [[0, 0, 0], [0, 1, 0], [0.6, 1.8, 0], [1.6, 1.8, 0]]
        bent = only(self.tube(bent_path))
        self.assertSolid(bent)
        length = 1.0 + 1.0 + 1.0
        # un onglet exact conserve le volume « aire × longueur de l'axe »
        self.assertRel(bent.signed_volume(), a8 * length, 1e-9)

    def test_non_planar_and_tapered_tubes_are_solid(self) -> None:
        helix = [[math.cos(t / 3.0), t * 0.1, math.sin(t / 3.0)] for t in range(20)]
        self.assertSolid(only(self.tube(helix, radius=0.05, radiusEnd=0.01)))
        self.assertSolid(only(self.tube([[0, 0, 0], [0, 0, -1], [0, 1, -1]], radius=0.2)))

    def test_tube_limits(self) -> None:
        sharp = self.tube([[0, 0, 0], [1, 0, 0], [0, 0.2, 0]])
        self.assertEqual(codes(sp.validate(prog(sharp))), ["geometry.tube_turn_too_sharp"])
        tight = self.tube([[0, 0, 0], [0.1, 0, 0], [0.1, 0.1, 0]], radius=0.3)
        self.assertEqual(codes(sp.validate(prog(tight))), ["geometry.tube_turn_too_sharp"])
        dup = self.tube([[0, 0, 0], [0, 0, 0], [1, 0, 0]])
        self.assertEqual(codes(sp.validate(prog(dup))), ["geometry.duplicate_point"])


# =====================================================================================
# modificateurs
# =====================================================================================


class TestModifiers(SolidAssertions):
    def test_transform_about_pivot(self) -> None:
        m = build(prog(box(at=[1, 0, 0]), {"op": "transform", "target": "b", "rotateDeg": [0, 180, 0], "pivot": [1, 0, 0], "translate": [0, 5, 0]})).mesh
        self.assertEqual(m.bounds(), ((0.5, 4.5, -0.5), (1.5, 5.5, 0.5)))

    def test_copy_is_independent(self) -> None:
        r = build(prog(box(), {"op": "copy", "id": "b2", "source": "b"}, {"op": "transform", "target": "b2", "translate": [3, 0, 0]}))
        self.assertEqual(r.parts, 2)
        self.assertEqual(r.mesh.bounds(), ((-0.5, -0.5, -0.5), (3.5, 0.5, 0.5)))

    def test_linear_and_circular_arrays(self) -> None:
        r = build(prog(box(size=(0.5, 0.5, 0.5)), {"op": "array", "target": "b", "count": 5, "offset": [1, 0, 0]}))
        self.assertEqual(len(r.mesh.verts), 40)
        self.assertEqual(r.mesh.bounds(), ((-0.25, -0.25, -0.25), (4.25, 0.25, 0.25)))
        ring = build(prog(box(size=(0.2, 0.2, 0.2), at=[2, 0, 0]), {"op": "array", "target": "b", "count": 4, "rotateDeg": [0, 90, 0]})).mesh
        lo, hi = ring.bounds()
        self.assertEqual((lo, hi), ((-2.1, -0.1, -2.1), (2.1, 0.1, 2.1)))
        self.assertSolid(ring)

    def test_array_without_motion_is_rejected(self) -> None:
        self.assertEqual(codes(sp.validate(prog(box(), {"op": "array", "target": "b", "count": 3}))), ["geometry.array_no_motion"])

    def test_mirror_adds_an_outward_copy(self) -> None:
        m = build(prog(box(at=[1, 0, 0]), {"op": "mirror", "target": "b", "axis": "x"})).mesh
        self.assertSolid(m)
        self.assertEqual(m.signed_volume(), 2.0)
        self.assertEqual(m.bounds(), ((-1.5, -0.5, -0.5), (1.5, 0.5, 0.5)))
        m2 = build(prog(box(at=[0, 1, 0]), {"op": "mirror", "target": "b", "axis": "y", "offset": 3})).mesh
        self.assertEqual(m2.bounds()[1][1], 5.5)

    def test_linear_subdivision_keeps_shape(self) -> None:
        for op in (box(size=(1, 2, 3)), {"op": "cylinder", "id": "b", "radius": 1, "height": 1, "segments": 7, "material": "m.a"}):
            base = only(op)
            p = prog(op, {"op": "subdivide", "target": "b", "levels": 2})
            m = build(p).mesh
            self.assertSolid(m)
            self.assertRel(m.signed_volume(), base.signed_volume(), 1e-9)
            self.assertEqual(m.counts(), sp.analyze(p).final_counts)

    def test_catmull_clark_on_a_cube(self) -> None:
        m = subdivide_once(only(box()), True)
        self.assertEqual(m.counts().vertices, 26)
        self.assertSolid(m)
        corner = 5.0 / 18.0  # (F + 2R) / 3 pour un sommet de valence 3
        self.assertIn((round(corner, 12),) * 3, [tuple(round(c, 12) for c in v) for v in m.verts])
        deep = build(prog(box(), {"op": "subdivide", "target": "b", "levels": 3, "smooth": True})).mesh
        self.assertSolid(deep)
        self.assertLess(deep.signed_volume(), 1.0)
        lo, hi = deep.bounds()
        self.assertTrue(all(-0.5 < c < 0.5 for c in lo + hi))

    def test_catmull_clark_boundary_rule(self) -> None:
        m = build(prog({"op": "plane", "id": "p", "size": [2, 2], "material": "m.a"}, {"op": "subdivide", "target": "p", "smooth": True})).mesh
        self.assertEqual(m.topology().boundary_edges, 8)
        # coin de bord : (6P + a + b) / 8, avec a et b ses voisins le long du bord
        self.assertIn((-0.75, 0.0, -0.75), m.verts)

    def test_displace_is_deterministic_bounded_and_seeded(self) -> None:
        base = [{"op": "sphere", "id": "rock", "radius": 1, "segments": 16, "rings": 8, "material": "stone.granite"},
                {"op": "subdivide", "target": "rock", "levels": 1},
                {"op": "displace", "target": "rock", "amplitude": 0.2, "frequency": 1.5}]
        a, b, c = build(prog(*base), 7).mesh, build(prog(*base), 7).mesh, build(prog(*base), 8).mesh
        self.assertEqual(a.verts, b.verts)
        self.assertNotEqual(a.verts, c.verts)
        self.assertSolid(a)
        ref = build(prog(*base[:2])).mesh
        moved = [mu.length(mu.sub(p, q)) for p, q in zip(a.verts, ref.verts)]
        self.assertLessEqual(max(moved), 0.2 + 1e-12)
        self.assertGreater(max(moved), 0.02)

    def test_displace_seed_ignores_unrelated_operations(self) -> None:
        core = [{"op": "sphere", "id": "rock", "radius": 1, "material": "stone.granite"},
                {"op": "displace", "target": "rock", "amplitude": 0.1, "frequency": 2}]
        a = build(prog(*core), 3).mesh
        b = build(prog(box("other", at=[5, 0, 0]), *core), 3).mesh
        self.assertEqual(a.verts, b.verts[8:])
        twice = build(prog(*core, {"op": "displace", "target": "rock", "amplitude": 0.1, "frequency": 2}), 3).mesh
        self.assertNotEqual(twice.verts, a.verts)  # le second déplacement a sa propre sous-graine

    def test_displace_along_axis(self) -> None:
        m = build(prog(box(), {"op": "subdivide", "target": "b", "levels": 2}, {"op": "displace", "target": "b", "amplitude": 0.05, "frequency": 3, "direction": "y"})).mesh
        ref = build(prog(box(), {"op": "subdivide", "target": "b", "levels": 2})).mesh
        for p, q in zip(m.verts, ref.verts):
            self.assertEqual((p[0], p[2]), (q[0], q[2]))


# =====================================================================================
# sockets
# =====================================================================================


class TestSockets(unittest.TestCase):
    def test_axis_aligned_frames(self) -> None:
        q = socket_rotation((-1, 0, 0), None)
        self.assertEqual([round(c, 15) for c in mu.quat_rotate(q, (0, 0, 1))], [-1.0, 0.0, 0.0])
        self.assertEqual([round(c, 15) for c in mu.quat_rotate(q, (0, 1, 0))], [0.0, 1.0, 0.0])
        self.assertEqual(socket_rotation((0, 0, 1), None), [0.0, 0.0, 0.0, 1.0])
        top = socket_rotation((0, 1, 0), None)
        self.assertEqual([round(c, 15) for c in mu.quat_rotate(top, (0, 1, 0))], [0.0, 0.0, -1.0])

    def test_sockets_are_declared_in_order(self) -> None:
        r = build(prog(box(), {"op": "socket", "id": "sa", "type": "spawn.npc", "role": "neutral", "at": [0, 0.5, 0], "normal": [0, 0, -1], "payload": {"pose": "sit"}},
                       {"op": "socket", "id": "sb", "type": "light.point", "role": "neutral", "at": [0, 1, 0], "normal": [0, 1, 0], "up": [1, 0, 0]}))
        self.assertEqual([s["id"] for s in r.sockets], ["sa", "sb"])
        self.assertEqual(r.sockets[0]["payload"], {"pose": "sit"})
        self.assertEqual(set(r.sockets[0]), {"id", "type", "role", "position", "rotation", "payload"})


# =====================================================================================
# validation
# =====================================================================================


class TestValidation(unittest.TestCase):
    def expect(self, params: Any, code: str, path: Optional[str] = None, contains: Optional[str] = None) -> Issue:
        issues = sp.validate(params)
        errs = [i for i in issues if i.severity == "error"]
        self.assertTrue(errs, f"aucune erreur pour {params}")
        match = [i for i in errs if i.code == code]
        self.assertTrue(match, f"{code} attendu, reçu {[(i.code, i.path) for i in errs]}")
        if path is not None:
            self.assertEqual(match[0].path, path)
        if contains is not None:
            self.assertIn(contains, match[0].message)
        return match[0]

    def test_program_envelope(self) -> None:
        self.expect([], "field.type", "params")
        self.expect({"ops": [box()], "materials": []}, "field.unknown", "params.materials")
        self.expect({}, "field.missing", "params.ops")
        self.expect({"ops": {}}, "field.type", "params.ops")
        self.expect({"ops": []}, "program.empty")
        self.expect({"ops": [box(f"b{i}") for i in range(MAX_OPS + 1)]}, "program.too_many_ops")
        self.expect(prog("box"), "field.type", "params.ops[0]")

    def test_operation_names(self) -> None:
        self.expect(prog({"id": "x"}), "field.missing", "params.ops[0].op")
        self.expect(prog({"op": "cilinder", "id": "c"}), "op.unknown", "params.ops[0].op", "« cylinder »")
        self.expect(prog({"op": "__import__('os').system('echo')"}), "op.unknown")

    def test_fields(self) -> None:
        self.expect(prog({"op": "cylinder", "id": "c", "radius": 1, "height": 1, "segmnets": 8, "material": "m.a"}), "field.unknown", "params.ops[0].segmnets", "« segments »")
        self.expect(prog({"op": "box", "id": "b", "material": "m.a"}), "field.missing", "params.ops[0].size")
        self.expect(prog(box(size=[1, "2", 1])), "field.type", "params.ops[0].size[1]")
        self.expect(prog(box(size=[1, 1])), "field.type", "params.ops[0].size")
        self.expect(prog(box(size=[1, 0, 1])), "field.range", "params.ops[0].size[1]")
        self.expect(prog({"op": "cylinder", "id": "c", "radius": -1, "height": 1, "material": "m.a"}), "field.range", "params.ops[0].radius")
        self.expect(prog({"op": "cylinder", "id": "c", "radius": 1, "height": 1, "segments": 3.5, "material": "m.a"}), "field.type", "params.ops[0].segments")
        self.expect(prog({"op": "cylinder", "id": "c", "radius": 1, "height": 1, "segments": True, "material": "m.a"}), "field.type")
        self.expect(prog(box(shading="smoth")), "field.enum", "params.ops[0].shading", "« smooth »")
        self.expect(prog(box(id="Seat")), "field.slug", "params.ops[0].id")
        self.expect(prog(box(material="Wood Planks")), "field.slug", "params.ops[0].material")
        self.expect(prog(box(scale=0)), "field.range", "params.ops[0].scale")
        self.expect(prog(box(at=[0, float("nan"), 0])), "field.type", "params.ops[0].at[1]")

    def test_integer_valued_floats_are_accepted(self) -> None:
        self.assertEqual(codes(sp.validate(prog({"op": "cylinder", "id": "c", "radius": 1, "height": 1, "segments": 8.0, "material": "m.a"}))), [])

    def test_part_lifecycle(self) -> None:
        self.expect(prog(box(), box()), "op.id_duplicate", "params.ops[1].id")
        self.expect(prog(box(), {"op": "transform", "target": "bb", "translate": [1, 0, 0]}), "op.ref_unknown", "params.ops[1].target", "« b »")
        self.expect(prog({"op": "transform", "target": "b", "translate": [1, 0, 0]}, box()), "op.ref_before_creation", "params.ops[0].target")
        cut = prog(box(), box("hole", size=(0.2, 2, 0.2)), {"op": "boolean", "target": "b", "cutter": "hole"}, {"op": "transform", "target": "hole", "translate": [1, 0, 0]})
        self.expect(cut, "op.ref_consumed", "params.ops[3].target", "params.ops[2]")
        self.expect(prog(box(), {"op": "boolean", "target": "b", "cutter": "b"}), "op.self_reference", "params.ops[1].cutter")
        self.expect(prog(box(), {"op": "plane", "id": "p", "size": [1, 1], "material": "m.a"}, {"op": "boolean", "target": "b", "cutter": "p"}), "op.open_operand", "params.ops[2].cutter")
        self.expect(prog({"op": "copy", "id": "c", "source": "nothing"}), "op.ref_unknown", "params.ops[0].source")

    def test_no_cascade_after_an_invalid_creation(self) -> None:
        issues = sp.validate(prog({"op": "box", "id": "b", "size": [1, -1, 1], "material": "m.a"}, {"op": "mirror", "target": "b", "axis": "x"}))
        self.assertEqual(codes(issues), ["field.range"])

    def test_budgets(self) -> None:
        heavy = prog({"op": "sphere", "id": "s", "radius": 1, "segments": 128, "rings": 64, "material": "m.a"}, {"op": "array", "target": "s", "count": 64, "offset": [3, 0, 0]})
        self.expect(heavy, "budget.triangles", "params.ops[1]", str(MAX_TRIANGLES))
        work = [{"op": "sphere", "id": "s", "radius": 1, "segments": 128, "rings": 64, "material": "m.a"}, {"op": "subdivide", "target": "s"}]
        work += [{"op": "transform", "target": "s", "translate": [0.01, 0, 0]}] * 40
        self.expect(prog(*work), "budget.work")
        self.expect(prog(*[box(f"b{i}") for i in range(49)]), "budget.parts")
        mats = prog(*[box(f"b{i}", material=f"mat.m{i}") for i in range(5)])
        self.expect(mats, "budget.materials", "params.ops", "mat.m4")
        socks = [box()] + [{"op": "socket", "id": f"s{i:02d}", "type": "t.t", "role": "neutral", "at": [0, 0, 0], "normal": [0, 0, 1]} for i in range(33)]
        self.expect(prog(*socks), "budget.sockets")

    def test_sockets_validation(self) -> None:
        s = {"op": "socket", "id": "s1", "type": "t.t", "role": "neutral", "at": [0, 0, 0], "normal": [0, 0, 1]}
        self.expect(prog(box(), s, s), "op.socket_duplicate", "params.ops[2].id")
        self.expect(prog(box(), dict(s, up=[0, 0, 2])), "geometry.socket_frame", "params.ops[1].up")
        self.expect(prog(box(), dict(s, normal=[0, 0, 0])), "field.range", "params.ops[1].normal")
        self.expect(prog(box(), dict(s, role="male")), "field.enum", "params.ops[1].role")
        self.expect(prog(box(), dict(s, payload={"a": {"b": {"c": {"d": {"e": 1}}}}})), "field.payload")
        self.expect(prog(box(), dict(s, payload=[1, 2])), "field.type", "params.ops[1].payload")
        self.assertEqual(codes(sp.validate(prog(box(), dict(s, up=None, payload=None)))), [])

    def test_program_must_leave_geometry(self) -> None:
        self.expect(prog({"op": "socket", "id": "s1", "type": "t.t", "role": "neutral", "at": [0, 0, 0], "normal": [0, 0, 1]}), "program.no_geometry")

    def test_messages_are_french_and_start_with_their_path(self) -> None:
        broken = [
            prog(box(size=[1, "x", 1])), prog({"op": "boxx", "id": "b"}), prog(box(), box()),
            prog(box(), {"op": "mirror", "target": "c", "axis": "w"}), {"ops": 3}, prog(box(rotateDeg=[1e9, 0, 0])),
        ]
        english = ("expected", "must be", "invalid literal", "Traceback", "object has no", "KeyError", "TypeError")
        for p in broken:
            for i in sp.validate(p):
                self.assertTrue(i.message.startswith(i.path), i)
                for word in english:
                    self.assertNotIn(word, i.message)

    def test_analysis_predicts_exact_counts(self) -> None:
        p = prog(
            box(), {"op": "mirror", "target": "b", "axis": "x", "offset": 2},
            {"op": "sphere", "id": "s", "radius": 0.5, "segments": 9, "rings": 5, "material": "m.b"},
            {"op": "subdivide", "target": "s", "levels": 2, "smooth": True},
            {"op": "array", "target": "s", "count": 3, "offset": [0, 2, 0]},
            {"op": "copy", "id": "s2", "source": "s"},
            {"op": "tube", "id": "t", "path": [[0, 0, 0], [0, 1, 0], [1, 2, 0]], "radius": 0.1, "material": "m.c"},
            {"op": "revolve", "id": "r", "profile": [[0, 0], [0.3, 0.1], [0.2, 0.5]], "material": "m.c"},
        )
        a = sp.analyze(p)
        self.assertTrue(a.ok, a.issues)
        self.assertEqual(build(p).mesh.counts(), a.final_counts)
        self.assertEqual(a.materials, ["wood.planks", "m.b", "m.c"])

    def test_blender_operations_make_counts_unknown(self) -> None:
        a = sp.analyze(prog(box(), {"op": "bevel", "target": "b", "width": 0.1}))
        self.assertTrue(a.ok)
        self.assertTrue(a.uses_blender)
        self.assertIsNone(a.final_counts)


# =====================================================================================
# schéma JSON
# =====================================================================================


def _walk(schema: Any, visit: Any) -> None:
    if isinstance(schema, dict):
        visit(schema)
        for v in schema.values():
            _walk(v, visit)
    elif isinstance(schema, list):
        for v in schema:
            _walk(v, visit)


def random_program(rng: noise.Rng) -> Dict[str, Any]:
    """Programme aléatoire VALIDE (pur) : créations puis modifications sur des parties existantes."""
    ops: List[Dict[str, Any]] = []
    names: List[str] = []
    mats = ["wood.planks", "stone.masonry", "metal.iron"]

    def u(a: float, b: float) -> float:
        return a + (b - a) * rng.next()

    def place(d: Dict[str, Any]) -> Dict[str, Any]:
        d["material"] = mats[rng.below(3)]
        if rng.next() < 0.5:
            d["at"] = [u(-3, 3), u(0, 3), u(-3, 3)]
        if rng.next() < 0.4:
            d["rotateDeg"] = [u(-180, 180), u(-180, 180), u(-180, 180)]
        if rng.next() < 0.3:
            d["scale"] = [u(0.5, 2) * (1 if rng.next() < 0.8 else -1) for _ in range(3)]
        return d

    for k in range(1 + rng.below(5)):
        name = f"p{k}"
        kind = rng.below(8)
        if kind == 0:
            d = {"op": "box", "size": [u(0.1, 2), u(0.1, 2), u(0.1, 2)]}
        elif kind == 1:
            d = {"op": "cylinder", "radius": u(0.05, 1), "height": u(0.1, 2), "segments": 3 + rng.below(20)}
        elif kind == 2:
            d = {"op": "cone", "radiusBottom": u(0.05, 1), "radiusTop": u(0, 0.5), "height": u(0.1, 2), "segments": 3 + rng.below(20)}
        elif kind == 3:
            d = {"op": "sphere", "radius": u(0.1, 1), "segments": 3 + rng.below(16), "rings": 2 + rng.below(10)}
        elif kind == 4:
            big = u(0.5, 2)
            d = {"op": "torus", "majorRadius": big, "minorRadius": u(0.05, 0.9) * big, "segments": 3 + rng.below(20), "sides": 3 + rng.below(10)}
        elif kind == 5:
            d = {"op": "prism", "size": [u(0.1, 2), u(0.1, 2), u(0.1, 2)]}
        elif kind == 6:
            n = 3 + rng.below(10)
            radii = [u(0.3, 1.0) for _ in range(n)]
            d = {"op": "extrude", "profile": [[r * math.cos(2 * math.pi * i / n), r * math.sin(2 * math.pi * i / n)] for i, r in enumerate(radii)], "depth": u(0.05, 1)}
        else:
            ys = sorted(u(0, 2) for _ in range(2 + rng.below(5)))
            prof = [[0.0, ys[0] - 0.1]] + [[u(0.1, 0.6), y] for y in ys] + [[0.0, ys[-1] + 0.1]]
            d = {"op": "revolve", "profile": prof, "segments": 3 + rng.below(20)}
        d["id"] = name
        ops.append(place(d))
        names.append(name)
    for _ in range(rng.below(6)):
        t = names[rng.below(len(names))]
        kind = rng.below(6)
        if kind == 0:
            ops.append({"op": "transform", "target": t, "translate": [u(-1, 1), u(-1, 1), u(-1, 1)], "rotateDeg": [u(-90, 90), 0, 0]})
        elif kind == 1:
            ops.append({"op": "array", "target": t, "count": 2 + rng.below(3), "offset": [u(0.5, 2), 0, 0]})
        elif kind == 2:
            ops.append({"op": "mirror", "target": t, "axis": "xyz"[rng.below(3)], "offset": u(-1, 1)})
        elif kind == 3:
            ops.append({"op": "subdivide", "target": t, "levels": 1, "smooth": rng.next() < 0.5})
        elif kind == 4:
            ops.append({"op": "displace", "target": t, "amplitude": u(0.001, 0.05), "frequency": u(0.5, 4)})
        else:
            name = f"c{len(names)}"
            ops.append({"op": "copy", "id": name, "source": t})
            names.append(name)
    return {"ops": ops}


class TestSchema(SolidAssertions):
    ALLOWED = {"$schema", "title", "description", "type", "additionalProperties", "required", "properties", "items",
               "minItems", "maxItems", "anyOf", "const", "enum", "minimum", "maximum", "exclusiveMinimum", "minLength",
               "maxLength", "pattern"}

    def test_schema_uses_only_portable_keywords(self) -> None:
        keys = set()

        def visit(s: Dict[str, Any]) -> None:
            props = s.get("properties")
            for k in s:
                keys.add(k)
            if isinstance(props, dict):  # les noms de champs ne sont pas des mots-clés
                keys.difference_update(k for k in props if k not in self.ALLOWED)

        _walk(sp.params_schema(), visit)
        fieldnames = {f.name for spec in OPS.values() for f in spec.fields} | {"op", "ops"}
        self.assertLessEqual(keys - fieldnames, self.ALLOWED)
        self.assertNotIn("prefixItems", keys)
        self.assertNotIn("oneOf", keys)

    def test_each_operation_schema_lists_its_fields(self) -> None:
        anyof = sp.params_schema()["properties"]["ops"]["items"]["anyOf"]
        self.assertEqual([s["properties"]["op"]["const"] for s in anyof], list(OP_NAMES))
        for s in anyof:
            spec = OPS[s["properties"]["op"]["const"]]
            self.assertEqual(set(s["properties"]), {"op"} | set(spec.field_names()))
            self.assertEqual(s["required"], ["op"] + [f.name for f in spec.fields if f.required])
            self.assertFalse(s["additionalProperties"])

    def test_random_valid_programs_pass_both_validators_and_build_solids(self) -> None:
        rng = noise.Rng(2026)
        schema = sp.params_schema()
        for k in range(120):
            p = random_program(rng)
            a = sp.analyze(p)
            self.assertTrue(a.ok, (k, [i.to_json() for i in a.issues], p))
            self.assertEqual(registry.validate_json_schema(schema, p), [], (k, p))
            r = build(p, k)
            self.assertEqual(r.mesh.counts(), a.final_counts, k)
            self.assertEqual(r.mesh.problems(), [], k)
            self.assertTrue(r.mesh.topology().closed_manifold, (k, p))

    def test_structural_errors_are_caught_by_both_validators(self) -> None:
        schema = sp.params_schema()
        broken = [
            {"ops": []}, {"ops": [box(size=[1, 1])]}, {"ops": [box(size=[1, -1, 1])]}, {"ops": [{"op": "box"}]},
            {"ops": [box(extra=1)]}, {"ops": [{"op": "nope"}]}, {"ops": [box()], "x": 1},
            {"ops": [box(shading="glossy")]}, {"ops": [box(id="X")]},
        ]
        for p in broken:
            self.assertTrue(registry.validate_json_schema(schema, p), p)
            self.assertFalse(sp.analyze(p).ok, p)

    def test_mini_validator_refuses_unknown_keywords(self) -> None:
        with self.assertRaises(registry.SchemaError):
            registry.validate_json_schema({"type": "object", "patternProperties": {}}, {})
        self.assertEqual(registry.validate_json_schema({"type": "integer"}, 3.0), [])
        self.assertTrue(registry.validate_json_schema({"type": "integer"}, True))
        self.assertTrue(registry.validate_json_schema({"oneOf": [{"type": "number"}, {"minimum": 0}]}, 1))

    def test_reference_text_documents_every_operation(self) -> None:
        text = sp.reference_text()
        for name in OP_NAMES:
            self.assertIn(f"- {name}", text)
        self.assertLess(len(text), 12000)


# =====================================================================================
# construction
# =====================================================================================


BENCH = prog(
    {"op": "box", "id": "seat", "size": [1.8, 0.08, 0.45], "at": [0, 0.45, 0], "material": "wood.planks"},
    {"op": "box", "id": "leg", "size": [0.08, 0.41, 0.4], "at": [-0.8, 0.205, 0], "material": "wood.planks"},
    {"op": "mirror", "target": "leg", "axis": "x"},
    {"op": "box", "id": "back", "size": [1.8, 0.4, 0.05], "at": [0, 0.7, 0.2], "rotateDeg": [-10, 0, 0], "material": "wood.planks"},
    {"op": "cylinder", "id": "bolt", "radius": 0.015, "height": 0.02, "segments": 8, "at": [-0.6, 0.495, -0.15], "material": "metal.iron"},
    {"op": "array", "target": "bolt", "count": 5, "offset": [0.3, 0, 0]},
    {"op": "socket", "id": "seat_left", "type": "spawn.npc", "role": "neutral", "at": [-0.45, 0.49, 0], "normal": [0, 0, -1]},
    {"op": "socket", "id": "seat_right", "type": "spawn.npc", "role": "neutral", "at": [0.45, 0.49, 0], "normal": [0, 0, -1]},
)


class TestBuild(SolidAssertions):
    def test_build_is_deterministic(self) -> None:
        a, b = build(BENCH, 4242), build(BENCH, 4242)
        self.assertEqual(a.mesh.geometry_hash(), b.mesh.geometry_hash())
        self.assertEqual(a.mesh.verts, b.mesh.verts)
        self.assertEqual(a.sockets, b.sockets)
        self.assertEqual(build(BENCH, 1).mesh.geometry_hash(), a.mesh.geometry_hash())  # aucun aléa sans displace

    def test_material_slots_follow_first_appearance(self) -> None:
        r = build(BENCH)
        self.assertEqual(r.materials, ["wood.planks", "metal.iron"])
        self.assertEqual(r.mesh.mats.count(1), 5 * 10)
        self.assertEqual(r.parts, 4)
        self.assertEqual(r.ops_executed, 8)

    def test_blender_operation_under_pure_backend(self) -> None:
        with self.assertRaises(BlenderRequired) as ctx:
            build(prog(box(), {"op": "bevel", "target": "b", "width": 0.05}))
        self.assertEqual(ctx.exception.path, "params.ops[1]")
        self.assertTrue(ctx.exception.message.startswith("params.ops[1]"))

    def test_invalid_program_raises_with_issues(self) -> None:
        with self.assertRaises(ProgramInvalid) as ctx:
            build(prog(box(size=[0, 1, 1])))
        self.assertEqual(ctx.exception.issues[0].code, "field.range")

    def test_geometry_hash_is_insensitive_to_float_noise(self) -> None:
        m = only(box())
        n = Mesh([(x + 1e-9, y, z) for x, y, z in m.verts], list(m.faces), list(m.mats), list(m.smooth))
        self.assertEqual(m.geometry_hash(), n.geometry_hash())


# =====================================================================================
# runtime (ligne de commande, sans Blender)
# =====================================================================================


class TestRuntime(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="tl_c8_"))

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write(self, name: str, content: Any) -> Path:
        p = self.tmp / name
        if isinstance(content, bytes):
            p.write_bytes(content)
        else:
            p.write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")
        return p

    def run_main(self, *args: str):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = runtime.main(list(args))
        return code, out.getvalue(), err.getvalue()

    def dry(self, content: Any):
        r = self.write("recipe.json", content)
        out = self.tmp / "out"
        code, stdout, _ = self.run_main("--dry-run", "--build-only", str(r), str(out))  # interpréteur seul (le pipeline : test_metrics.py)
        report = json.loads((out / "build.json").read_text(encoding="utf-8"))
        self.assertEqual(report["exitCode"], code)
        self.assertEqual([p.name for p in out.iterdir()], ["build.json"])  # aucun .tmp résiduel
        return code, report

    def test_dry_run_ok(self) -> None:
        code, rep = self.dry(recipe(BENCH))
        self.assertEqual(code, runtime.EXIT_OK)
        self.assertEqual(rep["status"], "ok")
        self.assertEqual(rep["recipe"], {"generatorId": "core.shape_program", "generatorVersion": 1, "seed": 4242})
        b = rep["build"]
        self.assertEqual(b["materialSlots"], ["wood.planks", "metal.iron"])
        self.assertEqual(len(b["sockets"]), 2)
        self.assertTrue(b["closed"])
        self.assertEqual(b["facesPerSlot"], [24, 50])
        self.assertEqual(b["triangles"], build(BENCH).mesh.counts().triangles)
        self.assertEqual(rep["runtime"]["backend"], "pure")
        self.assertEqual(rep["issues"], [])

    def test_dry_run_is_reproducible(self) -> None:
        _, a = self.dry(recipe(BENCH))
        _, b = self.dry(recipe(BENCH))
        self.assertEqual(a, b)

    def test_invalid_json_is_reported_in_french(self) -> None:
        code, rep = self.dry('{"recipeVersion": 1,, }')
        self.assertEqual(code, runtime.EXIT_INVALID)
        self.assertIn("ligne 1, colonne 21", rep["issues"][0]["message"])
        self.assertIn("nom de propriété", rep["issues"][0]["message"])
        self.assertEqual(self.dry('{"seed": NaN}')[1]["issues"][0]["code"], "recipe.json")
        self.assertIn("en double", self.dry('{"seed": 1, "seed": 2}')[1]["issues"][0]["message"])
        self.assertEqual(self.dry(b"\xff\xfe{}")[1]["issues"][0]["code"], "recipe.encoding")
        self.assertEqual(self.dry("[" * 100000 + "]" * 100000)[0], runtime.EXIT_INVALID)

    def test_utf8_bom_is_accepted(self) -> None:
        self.assertEqual(self.dry(b"\xef\xbb\xbf" + json.dumps(recipe(BENCH)).encode())[0], runtime.EXIT_OK)

    def test_oversized_recipe(self) -> None:
        code, rep = self.dry(" " * (runtime.MAX_RECIPE_BYTES + 1))
        self.assertEqual(code, runtime.EXIT_INVALID)
        self.assertEqual(rep["issues"][0]["code"], "recipe.too_large")

    def test_recipe_envelope(self) -> None:
        good = recipe(BENCH)
        cases = [
            (dict(good, seed=-1), "seed"), (dict(good, seed=2 ** 32), "seed"), (dict(good, seed=1.5), "seed"), (dict(good, seed=True), "seed"),
            (dict(good, recipeVersion=2), "recipeVersion"), (dict(good, generatorVersion=0), "generatorVersion"),
            ({k: v for k, v in good.items() if k != "params"}, "params"), (dict(good, extra=1), "extra"),
            (dict(good, params=[]), "params"), (dict(good, generatorId="Core Shape"), "generatorId"),
        ]
        for content, path in cases:
            code, rep = self.dry(content)
            self.assertEqual(code, runtime.EXIT_INVALID, content)
            self.assertIn(path, [i["path"] for i in rep["issues"]], (content, rep["issues"]))
        code, rep = self.dry(dict(good, generatorId="core.shape_programm"))
        self.assertEqual(rep["issues"][0]["code"], "recipe.generator_unknown")
        self.assertIn("« core.shape_program »", rep["issues"][0]["message"])
        code, rep = self.dry(dict(good, generatorVersion=2))
        self.assertEqual(rep["issues"][0]["code"], "recipe.generator_version")

    def test_mock_replay_recipe_with_empty_program(self) -> None:
        # la recette de rejeu des données simulées des contrats (params.ops vide)
        code, rep = self.dry({"recipeVersion": 1, "generatorId": "core.shape_program", "generatorVersion": 1, "seed": 4242, "params": {"ops": []}})
        self.assertEqual(code, runtime.EXIT_INVALID)
        self.assertEqual(rep["issues"][0]["code"], "program.empty")

    def test_blender_operation_in_dry_run(self) -> None:
        code, rep = self.dry(recipe(prog(box(), {"op": "boolean", "target": "b", "cutter": "b2"}, )))
        self.assertEqual(code, runtime.EXIT_INVALID)  # b2 inconnue : refusé avant toute exécution
        code, rep = self.dry(recipe(prog(box(), box("b2", at=[0.5, 0, 0]), {"op": "boolean", "target": "b", "cutter": "b2"})))
        self.assertEqual(code, runtime.EXIT_BUILD)
        self.assertEqual(rep["status"], "failed")
        self.assertEqual(rep["issues"][0]["code"], "op.requires_blender")
        self.assertEqual(rep["issues"][0]["path"], "params.ops[2]")

    def test_warnings_do_not_fail(self) -> None:
        code, rep = self.dry(recipe(prog({"op": "plane", "id": "leaf", "size": [1, 1], "material": "foliage.leaves"})))
        self.assertEqual(code, runtime.EXIT_OK)
        self.assertEqual([i["severity"] for i in rep["issues"]], ["warning"])

    def test_usage_errors(self) -> None:
        self.assertEqual(self.run_main()[0], runtime.EXIT_USAGE)
        self.assertEqual(self.run_main("--bogus")[0], runtime.EXIT_USAGE)
        r = self.write("recipe.json", recipe(BENCH))
        code, _, err = self.run_main(str(r), str(self.tmp / "o"))
        self.assertEqual(code, runtime.EXIT_USAGE)  # hors de Blender sans --dry-run
        self.assertIn("Blender est requis", err)
        self.assertEqual(self.run_main("--dry-run", "--save-blend", str(r), str(self.tmp / "o"))[0], runtime.EXIT_USAGE)
        self.assertEqual(self.run_main("--help")[0], runtime.EXIT_OK)

    def test_missing_recipe_file(self) -> None:
        out = self.tmp / "out"
        code, _, _ = self.run_main("--dry-run", str(self.tmp / "absent.json"), str(out))
        self.assertEqual(code, runtime.EXIT_INVALID)
        rep = json.loads((out / "build.json").read_text(encoding="utf-8"))
        self.assertEqual(rep["issues"][0]["code"], "recipe.unreadable")

    def test_validate_mode(self) -> None:
        good = self.write("good.json", recipe(BENCH))
        code, out, _ = self.run_main("--validate", str(good))
        self.assertEqual((code, json.loads(out)["status"]), (runtime.EXIT_OK, "ok"))
        bad = self.write("bad.json", recipe(prog(box(size=[1, 1]))))
        code, out, _ = self.run_main("--validate", str(bad))
        self.assertEqual((code, json.loads(out)["status"]), (runtime.EXIT_INVALID, "invalid"))

    def test_describe_mode(self) -> None:
        code, out, _ = self.run_main("--describe")
        self.assertEqual(code, runtime.EXIT_OK)
        d = json.loads(out)
        self.assertEqual(d["pinnedBlenderVersion"], "4.5")
        self.assertEqual(d["limits"]["maxMaterialSlots"], 4)
        g = d["generators"][0]
        self.assertEqual((g["id"], g["version"], g["category"], g["entrypoint"], g["determinism"]),
                         ("core.shape_program", 1, "prop", "generators.shape_program", "metric"))
        self.assertEqual(g["paramsSchema"]["properties"]["ops"]["maxItems"], 64)
        f = self.tmp / "describe.json"
        self.assertEqual(self.run_main("--describe", str(f))[0], runtime.EXIT_OK)
        self.assertEqual(json.loads(f.read_text(encoding="utf-8")), d)

    def test_script_argv(self) -> None:
        self.assertEqual(runtime.script_argv(["blender", "--background", "--python", "r.py", "--", "a", "b"]), ["a", "b"])
        self.assertEqual(runtime.script_argv(["runtime.py", "--describe"]), ["--describe"])

    def test_subprocess_entry_point(self) -> None:
        """``python -m terraloom_blender.runtime`` et ``python runtime.py`` (chemin direct, comme Blender)."""
        r = self.write("recipe.json", recipe(BENCH))
        env = dict(os.environ, PYTHONIOENCODING="")
        for argv in ([sys.executable, "-m", "terraloom_blender.runtime"], [sys.executable, str(RUNTIME)]):
            out = self.tmp / f"out_{len(argv)}"
            p = subprocess.run(argv + ["--dry-run", str(r), str(out)], cwd=str(PY_ROOT), env=env, capture_output=True, timeout=120)
            self.assertEqual(p.returncode, 0, p.stderr.decode("utf-8", "replace"))
            self.assertIn("terraloom : ok", p.stdout.decode("utf-8"))
            self.assertEqual(json.loads((out / "build.json").read_text(encoding="utf-8"))["status"], "ok")


# =====================================================================================
# sécurité : aucune évaluation de code venant de la recette
# =====================================================================================

FORBIDDEN_CALLS = {"eval", "exec", "compile", "__import__", "breakpoint", "input", "execfile", "vars", "locals"}
FORBIDDEN_MODULES = {"importlib", "pickle", "marshal", "shelve", "subprocess", "ctypes", "socket", "urllib", "http", "runpy", "code", "codeop"}
FORBIDDEN_ATTRS = {("os", "system"), ("os", "popen"), ("os", "execv"), ("os", "execl"), ("os", "spawnl"), ("os", "startfile")}


class TestSecurity(unittest.TestCase):
    def sources(self) -> List[Path]:
        files = sorted(PKG_DIR.rglob("*.py"))
        self.assertGreaterEqual(len(files), 14)
        return files

    def test_no_dynamic_code_paths(self) -> None:
        for path in self.sources():
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
            for node in ast.walk(tree):
                where = f"{path.name}:{getattr(node, 'lineno', '?')}"
                if isinstance(node, ast.Call):
                    fn = node.func
                    if isinstance(fn, ast.Name):
                        self.assertNotIn(fn.id, FORBIDDEN_CALLS, where)
                        if fn.id in ("getattr", "setattr", "delattr", "hasattr"):
                            self.assertIsInstance(node.args[1], ast.Constant, f"{where} : nom d'attribut dynamique")
                    if isinstance(fn, ast.Attribute) and isinstance(fn.value, ast.Name):
                        self.assertNotIn((fn.value.id, fn.attr), FORBIDDEN_ATTRS, where)
                if isinstance(node, ast.Import):
                    for alias in node.names:
                        self.assertNotIn(alias.name.split(".")[0], FORBIDDEN_MODULES, where)
                if isinstance(node, ast.ImportFrom) and node.module:
                    self.assertNotIn(node.module.split(".")[0], FORBIDDEN_MODULES, where)

    def test_code_in_recipe_strings_is_only_data(self) -> None:
        marker = Path(tempfile.gettempdir()) / "terraloom_c8_pwned"
        if marker.exists():
            marker.unlink()
        payload = f"__import__('pathlib').Path(r'{marker}').touch()"
        attempts = [
            prog({"op": payload}),
            prog(box(id=payload)),
            prog(box(material=payload)),
            prog(box(), {"op": "socket", "id": "s1", "type": "t.t", "role": "neutral", "at": [0, 0, 0], "normal": [0, 0, 1], "payload": {"code": payload}}),
            {"ops": [box()], payload: 1},
        ]
        for p in attempts:
            sp.analyze(p)
            try:
                build(p)
            except ProgramInvalid:
                pass
        generator, issue = registry.find(payload, 1)
        self.assertIsNone(generator)
        self.assertEqual(issue.code, "recipe.generator_unknown")
        self.assertFalse(marker.exists())

    def test_python_311_compatible_syntax(self) -> None:
        """Blender 4.5 LTS embarque Python 3.11 : aucune syntaxe plus récente (PEP 695, f-strings PEP 701)."""
        for path in self.sources():
            src = path.read_text(encoding="utf-8")
            ast.parse(src, filename=str(path), feature_version=(3, 11))


# =====================================================================================
# intégration Blender (ignorée proprement si Blender est absent)
# =====================================================================================


def find_blender() -> Optional[str]:
    if os.environ.get("TERRALOOM_SKIP_BLENDER") == "1":
        return None
    env = os.environ.get("TERRALOOM_BLENDER")
    if env:
        return env if Path(env).exists() else None
    found = shutil.which("blender")
    if found:
        return found
    candidates: List[str] = []
    if sys.platform == "win32":
        for base in (os.environ.get("ProgramFiles", r"C:\Program Files"), os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")):
            candidates += glob.glob(os.path.join(base, "Blender Foundation", "Blender*", "blender.exe"))
    elif sys.platform == "darwin":
        candidates += ["/Applications/Blender.app/Contents/MacOS/Blender"]
    else:
        candidates += ["/usr/bin/blender", "/usr/local/bin/blender", "/snap/bin/blender"]
    existing = [c for c in candidates if Path(c).exists()]
    if not existing:
        return None
    pinned = [c for c in existing if registry.PINNED_BLENDER in c]
    return (pinned or sorted(existing))[-1]


BLENDER = find_blender()

INTEGRATION = prog(
    {"op": "box", "id": "body", "size": [1, 0.6, 0.8], "at": [0, 0.3, 0], "material": "wood.planks"},
    {"op": "bevel", "target": "body", "width": 0.05, "segments": 2},
    {"op": "cylinder", "id": "hole", "radius": 0.2, "height": 2, "segments": 24, "at": [0, 0.3, 0], "rotateDeg": [90, 0, 0], "material": "metal.iron"},
    {"op": "boolean", "target": "body", "cutter": "hole", "operation": "difference"},
    {"op": "sphere", "id": "knob", "radius": 0.1, "at": [0, 0.7, 0], "material": "metal.iron"},
    {"op": "subdivide", "target": "knob"},
    {"op": "displace", "target": "knob", "amplitude": 0.01, "frequency": 8},
    {"op": "socket", "id": "top", "type": "stack", "role": "plug", "at": [0, 0.6, 0], "normal": [0, 1, 0]},
    {"op": "socket", "id": "left", "type": "wall.edge.3m", "role": "receptacle", "at": [-0.5, 0.3, 0.1], "normal": [-1, 0, 0]},
)


@unittest.skipIf(BLENDER is None, "Blender introuvable (TERRALOOM_BLENDER, PATH, emplacements usuels) : intégration ignorée")
class TestBlenderIntegration(SolidAssertions):
    tmp: Path
    runs: Dict[str, Any]

    @classmethod
    def run_blender(cls, name: str, content: Any, *flags: str) -> Dict[str, Any]:
        rp = cls.tmp / f"{name}.json"
        rp.write_text(json.dumps(content), encoding="utf-8")
        out = cls.tmp / name
        cmd = [BLENDER, "--background", "--factory-startup", "--python-exit-code", "5", "--python", str(RUNTIME), "--", str(rp), str(out), "--build-only", *flags]
        p = subprocess.run(cmd, capture_output=True, timeout=600)
        report = json.loads((out / "build.json").read_text(encoding="utf-8")) if (out / "build.json").exists() else None
        return {"code": p.returncode, "report": report, "out": out, "stderr": p.stderr.decode("utf-8", "replace"), "stdout": p.stdout.decode("utf-8", "replace")}

    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = Path(tempfile.mkdtemp(prefix="tl_c8_blender_"))
        cls.runs = {
            "full": cls.run_blender("full", recipe(INTEGRATION), "--scene-report", "--save-blend"),
            "again": cls.run_blender("again", recipe(INTEGRATION)),
            "pure": cls.run_blender("pure", recipe(BENCH)),
            "invalid": cls.run_blender("invalid", recipe(prog(box(size=[1, 1])))),
        }

    @classmethod
    def tearDownClass(cls) -> None:
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def ok(self, name: str) -> Dict[str, Any]:
        run = self.runs[name]
        self.assertEqual(run["code"], 0, run["stderr"][-2000:] + run["stdout"][-2000:])
        self.assertEqual(run["report"]["status"], "ok", run["report"]["issues"])
        return run["report"]

    def test_full_recipe_builds_a_closed_solid(self) -> None:
        rep = self.ok("full")
        b = rep["build"]
        self.assertTrue(b["usesBlender"])
        self.assertTrue(b["closed"], b)
        self.assertEqual(b["nonManifoldEdges"], 0)
        self.assertEqual(b["materialSlots"], ["wood.planks", "metal.iron"])
        # boîte 0,48 − biseau − trou traversant (24-gone × 0,8 m) + bouton : le trou est bien creusé
        hole = polygon_area(24, 0.2) * 0.8
        self.assertLess(b["volume"], 0.48 - hole + 0.006)
        self.assertGreater(b["volume"], 0.48 - hole - 0.02)
        self.assertGreater(b["facesPerSlot"][0], 6 + 12)  # bois : faces d'origine + bandes de biseau
        self.assertGreaterEqual(b["facesPerSlot"][1], 24)  # métal : parois du trou (matériau du cutter) + bouton
        self.assertEqual(rep["runtime"]["backend"], "blender")
        self.assertTrue(rep["runtime"]["blenderVersion"])
        version_warning = [i for i in rep["issues"] if i["code"] == "runtime.blender_version"]
        self.assertEqual(bool(version_warning), not rep["runtime"]["blenderVersion"].startswith(registry.PINNED_BLENDER + "."))
        self.assertTrue((self.runs["full"]["out"] / "asset.blend").exists())

    def test_scene_holds_mesh_materials_and_socket_empties(self) -> None:
        rep = self.ok("full")
        objs = {o["name"]: o for o in rep["scene"]["objects"]}
        self.assertEqual(set(objs), {"asset", "socket.top", "socket.left"})
        asset = objs["asset"]
        self.assertEqual(asset["materials"], ["wood.planks", "metal.iron"])
        self.assertEqual(asset["polygons"], rep["build"]["faces"])
        left = objs["socket.left"]
        self.assertEqual(left["parent"], "asset")
        # asset (x, y, z) = (-0.5, 0.3, 0.1)  ->  Blender Z-up (x, -z, y)
        self.assertEqual([round(c, 5) for c in left["location"]], [-0.5, -0.1, 0.3])
        # +Z du socket (normale [-1, 0, 0] en Y-up) doit pointer vers -X dans Blender aussi
        w, x, y, z = left["rotation"]
        n = mu.quat_rotate((x, y, z, w), (0.0, 0.0, 1.0))
        self.assertEqual([round(c, 5) + 0.0 for c in n], [-1.0, 0.0, 0.0])
        up = mu.quat_rotate((x, y, z, w), (0.0, 1.0, 0.0))
        self.assertEqual([round(c, 5) + 0.0 for c in up], [0.0, 0.0, 1.0])  # +Y asset = +Z Blender

    def test_two_blender_runs_are_identical(self) -> None:
        a, b = self.ok("full")["build"], self.ok("again")["build"]
        self.assertEqual(a["geometryHash"], b["geometryHash"])
        self.assertEqual(a, b)

    def test_pure_program_gives_the_same_mesh_inside_and_outside_blender(self) -> None:
        rep = self.ok("pure")
        local = build(BENCH, 4242)
        self.assertFalse(rep["build"]["usesBlender"])
        self.assertEqual(rep["build"]["geometryHash"], local.mesh.geometry_hash())
        self.assertEqual(rep["build"]["sockets"], json.loads(json.dumps(local.sockets)))

    def test_invalid_recipe_exits_3_with_report(self) -> None:
        run = self.runs["invalid"]
        self.assertEqual(run["code"], runtime.EXIT_INVALID, run["stderr"][-2000:])
        self.assertEqual(run["report"]["status"], "invalid")
        self.assertEqual(run["report"]["issues"][0]["path"], "params.ops[0].size")


if __name__ == "__main__":
    unittest.main()
