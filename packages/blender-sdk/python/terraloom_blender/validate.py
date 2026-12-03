"""Porte G1 (géométrie) : contrôles de l'asset normalisé, au format ``ValidationCheck``.

Chaque contrôle donne un identifiant stable (slug), la valeur mesurée, la limite et, s'il
échoue, un message en français qui dit quoi corriger (le CLI le renvoie au LLM du contributeur
dans sa boucle de réparation). Le rapport passe si et seulement si TOUS les contrôles passent.

``STANDARD`` reproduit ``ASSET_STANDARD`` des contrats (vérifié par le test TypeScript, qui
compare ``--describe`` aux contrats) : le Python n'a pas accès au TypeScript à l'exécution.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .metrics import tidy
from .normalize import NormalizedAsset, count_degenerate, edge_report

#: Miroir d'``ASSET_STANDARD`` (packages/contracts/src/catalog.ts).
STANDARD: Dict[str, Any] = {
    "unitMeters": 1,
    "pivot": "base-center",
    "pivotToleranceM": 0.01,
    "lodTriangleRatios": [1, 0.5, 0.2, 0.06],
    "lodScreenHeights": [0.35, 0.15, 0.05, 0.015],
    "lodRatioTolerance": 1.25,
    "imposterCategories": ["vegetation_tree"],
    "imposterViews": 8,
    "imposterFramePx": 256,
    "alphaCutoffDefault": 0.5,
    "thumbnailViews": ["front", "three_quarter", "top", "silhouette"],
    "maxTriangles": {
        "building": 60000,
        "building_module": 8000,
        "vegetation_tree": 12000,
        "vegetation_bush": 3000,
        "vegetation_ground": 600,
        "rock": 12000,
        "prop": 12000,
        "infrastructure": 10000,
        "light_fixture": 3000,
        "landmark": 120000,
    },
    "maxMaterialSlots": 4,
    "texelDensityPxPerM": 512,
    "blenderVersion": "4.5 LTS",
}

#: Catégories d'asset, dans l'ordre d'``AssetCategorySchema``.
CATEGORIES: Tuple[str, ...] = tuple(STANDARD["maxTriangles"])

#: Catégories où une surface ouverte (feuille, brin d'herbe) est légitime.
OPEN_SURFACE_CATEGORIES = frozenset({"vegetation_tree", "vegetation_bush", "vegetation_ground"})

#: Écart toléré de la densité de texels mesurée.
TEXEL_DENSITY_TOLERANCE = 0.02
#: Part minimale de la surface correctement dépliée.
MIN_UV_COVERAGE = 0.99
#: Écart toléré d'un quaternion de socket à la norme 1.
QUAT_TOLERANCE = 1e-6


@dataclass(frozen=True)
class SceneFacts:
    """Ce que la porte G1 lit de la scène (Blender) ou du maillage exporté (noyau pur)."""

    unit_scale: float = 1.0
    #: plus grand écart, coefficient par coefficient, entre la matrice de l'objet et l'identité
    transform_deviation: float = 0.0
    source: str = "pure"


def check(id: str, passed: bool, value: Optional[float], limit: Optional[float], message: Optional[str]) -> Dict[str, Any]:
    def num(x: Optional[float]) -> Optional[float]:
        if x is None:
            return None
        if isinstance(x, bool):
            return float(x)
        if isinstance(x, int):
            return x
        return tidy(x) if math.isfinite(x) else None

    return {"id": id, "passed": bool(passed), "value": num(value), "limit": num(limit), "message": None if passed and message is None else message}


def triangle_budget(category: str) -> int:
    return int(STANDARD["maxTriangles"][category])


def lod_triangle_cap(lod0_triangles: int, level: int) -> int:
    """Plafond strict du LOD ``level`` (miroir de ``lodTriangleCap`` des contrats)."""
    ratios = STANDARD["lodTriangleRatios"]
    if level >= len(ratios):
        return 0
    if level == 0:
        return lod0_triangles
    return min(lod0_triangles, int(math.ceil(lod0_triangles * ratios[level] * STANDARD["lodRatioTolerance"])))


def needs_imposter(category: str) -> bool:
    return category in STANDARD["imposterCategories"]


def _socket_problems(sockets: Sequence[Dict[str, Any]]) -> List[str]:
    out: List[str] = []
    seen: Dict[str, int] = {}
    for s in sockets:
        sid = s["id"]
        if sid in seen:
            out.append(f"identifiant « {sid} » en double")
        seen[sid] = 1
        q = s["rotation"]
        norm = math.sqrt(sum(c * c for c in q))
        if not math.isfinite(norm) or abs(norm - 1.0) > QUAT_TOLERANCE:
            out.append(f"« {sid} » : quaternion de norme {norm:.6g} (1 attendu)")
    return out


def _outside_distance(p: Sequence[float], lo: Sequence[float], hi: Sequence[float]) -> float:
    d2 = 0.0
    for k in range(3):
        if p[k] < lo[k]:
            d2 += (lo[k] - p[k]) ** 2
        elif p[k] > hi[k]:
            d2 += (p[k] - hi[k]) ** 2
    return math.sqrt(d2)


def run_checks(
    asset: NormalizedAsset,
    category: str,
    lod_triangles: Sequence[int],
    scene: SceneFacts = SceneFacts(),
    has_imposter: bool = False,
) -> List[Dict[str, Any]]:
    """Tous les contrôles G1, dans un ordre stable."""
    mesh = asset.mesh
    tol = float(STANDARD["pivotToleranceM"])
    lo, hi = mesh.bounds()
    tris = mesh.triangle_count
    edges = mesh.edge_report()
    out: List[Dict[str, Any]] = []

    ok = abs(scene.unit_scale - 1.0) <= 1e-9
    out.append(check("units.meters", ok, scene.unit_scale, 1, None if ok else f"échelle d'unité {scene.unit_scale} : la scène doit être en mètres (1 unité = 1 m)."))

    ok = scene.transform_deviation <= 1e-6
    out.append(
        check(
            "scale.applied",
            ok,
            scene.transform_deviation,
            1e-6,
            None if ok else "l'objet porte encore une transformation : échelle (1, 1, 1) et rotation doivent être appliquées au maillage.",
        )
    )

    off = max(abs((lo[0] + hi[0]) / 2.0), abs((lo[2] + hi[2]) / 2.0), abs(lo[1]))
    ok = off <= tol
    out.append(check("pivot.base_center", ok, off, tol, None if ok else f"pivot décalé de {off:.4f} m du centre de la base (tolérance {tol} m)."))

    ok = tris >= 1
    out.append(check("mesh.not_empty", ok, tris, 1, None if ok else "l'asset n'a aucun triangle."))

    budget = triangle_budget(category)
    ok = tris <= budget
    out.append(
        check(
            "tri.budget",
            ok,
            tris,
            budget,
            None if ok else f"{tris} triangles pour la catégorie {category} (budget LOD0 : {budget}) ; réduisez les segments, la subdivision ou les répétitions.",
        )
    )

    slots = len(asset.materials)
    limit = int(STANDARD["maxMaterialSlots"])
    ok = 1 <= slots <= limit
    out.append(check("material.slots", ok, slots, limit, None if ok else f"{slots} emplacements matériau (1 à {limit} attendus ; 1 emplacement = 1 appel de dessin)."))

    bad = edges.nonmanifold + edges.inconsistent
    ok = bad == 0
    out.append(
        check(
            "mesh.manifold",
            ok,
            bad,
            0,
            None
            if ok
            else f"{edges.nonmanifold} arête(s) partagée(s) par plus de deux faces et {edges.inconsistent} arête(s) d'orientation incohérente ; "
            "évitez les parties qui se touchent arête contre arête sans booléen.",
        )
    )

    open_ok = category in OPEN_SURFACE_CATEGORIES
    ok = edges.boundary == 0 or open_ok
    note = None
    if edges.boundary and open_ok:
        note = f"{edges.boundary} arête(s) de bord tolérée(s) : surfaces ouvertes admises pour la végétation."
    elif not ok:
        note = f"{edges.boundary} arête(s) de bord : la catégorie {category} exige des volumes fermés (pas de plan isolé)."
    out.append(check("mesh.closed", ok, edges.boundary, None if open_ok else 0, note))

    loose = mesh.loose_vertices()
    ok = loose == 0
    out.append(check("mesh.loose_vertices", ok, loose, 0, None if ok else f"{loose} sommet(s) isolé(s)."))

    degenerate = count_degenerate(mesh)
    ok = degenerate == 0
    out.append(check("mesh.degenerate", ok, degenerate, 0, None if ok else f"{degenerate} triangle(s) dégénéré(s) irréparable(s)."))

    inward = 0
    for comp in mesh.components():
        sub = [mesh.tris[t] for t in comp]
        rep = edge_report(sub)
        if rep.defects == 0 and mesh.signed_volume(comp) < 0.0:
            inward += 1
    ok = inward == 0
    out.append(check("normals.outward", ok, inward, 0, None if ok else f"{inward} coquille(s) fermée(s) orientée(s) vers l'intérieur."))

    cov = asset.uv.coverage
    ok = cov is not None and cov >= MIN_UV_COVERAGE
    out.append(
        check(
            "uv.present",
            ok,
            cov,
            MIN_UV_COVERAGE,
            None if ok else f"seulement {0.0 if cov is None else cov:.1%} de la surface a des UV valides (densité cible, ou [0, 1] pour un atlas).",
        )
    )

    # densité de texels : surfaces en UV métriques seulement (un atlas n'a pas de densité imposée)
    target = float(STANDARD["texelDensityPxPerM"])
    dens = asset.uv.texel_density
    if dens is None and asset.uv.metric_area == 0.0:
        out.append(check("uv.texel_density", True, None, target, "aucune surface en UV métriques : seulement des emplacements en atlas."))
    else:
        ok = dens is not None and abs(dens / target - 1.0) <= TEXEL_DENSITY_TOLERANCE
        out.append(
            check(
                "uv.texel_density",
                ok,
                dens,
                target,
                None if ok else f"densité de texels {0.0 if dens is None else dens:.1f} px/m au lieu de {target:.0f} px/m (± {TEXEL_DENSITY_TOLERANCE:.0%}).",
            )
        )

    worst = 0.0
    worst_id = None
    for s in asset.sockets:
        d = _outside_distance(s["position"], lo, hi)
        if d > worst:
            worst, worst_id = d, s["id"]
    ok = worst <= tol
    out.append(
        check(
            "sockets.in_bounds",
            ok,
            worst,
            tol,
            None if ok else f"le socket « {worst_id} » est à {worst:.3f} m hors de la boîte englobante (tolérance {tol} m).",
        )
    )

    problems = _socket_problems(asset.sockets)
    ok = not problems
    out.append(check("sockets.frame", ok, len(problems), 0, None if ok else "sockets invalides : " + " ; ".join(problems[:5]) + "."))

    # LOD stricts (miroir de ``lodChainIssues`` des contrats) : 1 à 4 niveaux, chacun sous son plafond
    levels = len(lod_triangles)
    expected = len(STANDARD["lodTriangleRatios"])
    problems = []
    if not 1 <= levels <= expected:
        problems.append(f"{levels} niveau(x) (1 à {expected} attendus)")
    elif lod_triangles[0] != tris:
        problems.append(f"LOD0 de {lod_triangles[0]} triangles au lieu de {tris} (LOD0 = asset)")
    for i in range(1, min(levels, expected)):
        cap = lod_triangle_cap(lod_triangles[0], i)
        if lod_triangles[i] > cap:
            problems.append(f"LOD{i} : {lod_triangles[i]} triangles pour un plafond de {cap}")
    if needs_imposter(category) and not has_imposter:
        problems.append(f"la catégorie {category} exige un imposteur en fin de chaîne")
    ok = not problems
    out.append(
        check(
            "lod.chain",
            ok,
            levels,
            expected,
            None if ok else f"chaîne de LOD invalide ({list(lod_triangles)} triangles) : " + " ; ".join(problems) + ".",
        )
    )
    return out


def passed(checks: Sequence[Dict[str, Any]]) -> bool:
    return all(c["passed"] for c in checks)


def failures(checks: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [c for c in checks if not c["passed"]]


__all__ = [
    "CATEGORIES",
    "OPEN_SURFACE_CATEGORIES",
    "STANDARD",
    "SceneFacts",
    "check",
    "failures",
    "lod_triangle_cap",
    "needs_imposter",
    "passed",
    "run_checks",
    "triangle_budget",
]
