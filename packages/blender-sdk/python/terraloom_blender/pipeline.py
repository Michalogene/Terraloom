"""Enchaînement du pipeline de normalisation (ARCHITECTURE.md §2.2) après la construction.

    construction (interpréteur, C8)
      -> 1-6 normalize   : unités, pivot, maillage, UV, matériaux, sockets
      -> scène Blender   : asset normalisé matérialisé (dans Blender seulement), relu par G1
      -> 7   lods        : LOD stricts (cartes et élagage pour la végétation, décimation sinon),
                           imposteur pour ``ASSET_STANDARD.imposterCategories``, proxys
      -> 8   collision
      -> G1  validate    : contrôles, ``passed``
      ->     metrics     : métriques et ``metricsHash``
      -> 9   thumbnails  : quatre vues PNG
      -> 10  export      : GLB par LOD, GLB de collision, ``AssetManifest``, ``AssetValidationReport``

Le pipeline ne fait aucune écriture : il renvoie le contenu de chaque fichier, que le runtime
écrit de façon atomique. Il ne lève que des ``TerraloomError`` (construction impossible).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from . import export, lods, metrics
from . import imposter as imposters
from . import textures as texmod
from . import thumbnails as vignettes
from .metrics import tidy, tidy_vec
from .normalize import NormalizedAsset, decorate, normalize
from .ops.core import Issue
from .validate import STANDARD, SceneFacts, failures, needs_imposter, run_checks

REPORT_FILE = "report.json"
MANIFEST_FILE = "manifest.json"
COLLISION_FILE = "collision.glb"


def lod_file(level: int) -> str:
    return f"lod{level}.glb"


@dataclass
class PipelineOptions:
    thumbnails: bool = True
    thumbnail_size: int = vignettes.DEFAULT_SIZE
    #: côté d'une vue de l'imposteur (px), pour les catégories qui en exigent un
    imposter_frame_px: int = int(STANDARD["imposterFramePx"])
    #: dossier des textures des emplacements (``<classe PBR>.png``) dont l'imposteur échantillonne
    #: la couleur et la découpe alpha ; None : couleurs de secours des familles PBR
    textures_dir: Optional[Path] = None


@dataclass
class PipelineOutcome:
    passed: bool
    report: Dict[str, Any]
    manifest: Dict[str, Any]
    summary: Dict[str, Any]
    #: nom de fichier -> contenu (octets), dans l'ordre d'écriture
    files: Dict[str, bytes]
    issues: List[Issue] = field(default_factory=list)
    asset: Optional[NormalizedAsset] = None


def _uv_coverage(value: Optional[float]) -> Optional[float]:
    if value is None:
        return None
    return min(1.0, max(0.0, tidy(value)))


def run(
    build: Any,
    recipe: Dict[str, Any],
    descriptor: Optional[Dict[str, Any]],
    *,
    generator_category: str,
    sdk_version: str,
    blender_version: Optional[str],
    options: PipelineOptions = PipelineOptions(),
    scene_hook: Optional[Callable[[NormalizedAsset], SceneFacts]] = None,
) -> PipelineOutcome:
    """``build`` = ``BuildResult`` de l'interpréteur (maillage, matériaux, sockets)."""
    issues: List[Issue] = []
    asset = normalize(build.mesh, build.materials, build.sockets)
    if descriptor is None:
        short = metrics.sha256_hex(metrics.canonical_json(recipe).encode("utf-8"))[:12]
        descriptor = export.default_descriptor(generator_category, recipe["generatorId"], recipe["seed"], short)
    category = descriptor["category"]
    for slot in sorted(descriptor.get("materials") or {}):
        if slot not in asset.materials:
            issues.append(
                Issue(
                    f"asset.materials.{slot}",
                    "asset.unknown_slot",
                    f"asset.materials.{slot} : l'asset n'a pas d'emplacement « {slot} » (emplacements : {', '.join(asset.materials)}).",
                    "warning",
                )
            )

    facts = scene_hook(asset) if scene_hook is not None else SceneFacts()

    # 7. LOD stricts, imposteur et proxys
    with_imposter = needs_imposter(category)
    ratios = STANDARD["lodTriangleRatios"]
    chain = lods.build_lods(
        asset.mesh,
        ratios,
        STANDARD["lodScreenHeights"],
        tolerance=STANDARD["lodRatioTolerance"],
        category=category,
        materials=asset.materials,
        # l'imposteur tient lieu de dernier niveau
        max_levels=len(ratios) - 1 if with_imposter else None,
    )
    levels: List[Dict[str, Any]] = []
    for level, res in enumerate(chain):
        if level == 0:
            normals, uv = asset.normals, asset.uv
        else:
            normals, uv = decorate(res.mesh, asset.materials)
        levels.append({"level": level, "mesh": res.mesh, "normals": normals, "uv": uv, "result": res})
    proxy = lods.proxies(asset.mesh, asset.materials)
    impostor: Optional[imposters.ImposterResult] = None
    if with_imposter:
        sampler = None
        if options.textures_dir is not None:
            found, errors = texmod.load_textures(options.textures_dir, asset.materials)
            for message in errors:
                issues.append(Issue("textures", "texture.invalid", message, "warning"))
            if found:
                sampler = texmod.material_sampler(asset.materials, found)
        impostor = imposters.render_imposter(
            asset.mesh, asset.normals, asset.materials, int(STANDARD["imposterViews"]), options.imposter_frame_px, asset.uv.uvs, sampler
        )

    # 8. collision
    edges = asset.mesh.edge_report()
    plan = lods.plan_collision(category, asset.mesh, edges.defects == 0, chain[-1].mesh)

    # G1
    checks = run_checks(asset, category, [lv["mesh"].triangle_count for lv in levels], facts, impostor is not None)
    ok = not failures(checks)
    for c in failures(checks):
        issues.append(Issue("asset", f"g1.{c['id']}", f"porte G1 — {c['id']} : {c['message']}"))

    # métriques
    lo, hi = asset.mesh.bounds()
    volume = asset.mesh.signed_volume() if edges.defects == 0 else None
    payload = metrics.hash_payload(
        triangles=asset.mesh.triangle_count,
        vertices=len(asset.mesh.positions),
        bounds=(lo, hi),
        material_slots=asset.materials,
        triangles_per_slot=asset.mesh.triangles_per_slot(len(asset.materials)),
        boundary_edges=edges.boundary,
        nonmanifold_edges=edges.nonmanifold,
        inconsistent_edges=edges.inconsistent,
        loose_vertices=asset.mesh.loose_vertices(),
        components=len(asset.mesh.components()),
        surface_area=asset.mesh.surface_area(),
        volume=volume,
        uv_coverage=asset.uv.coverage,
        sockets=asset.sockets,
    )
    digest = metrics.metrics_hash(payload)

    # 10. GLB
    files: Dict[str, bytes] = {}
    extras_base = {
        "sdkVersion": sdk_version,
        "generatorId": recipe["generatorId"],
        "generatorVersion": recipe["generatorVersion"],
        "seed": recipe["seed"],
        "metricsHash": digest,
        "assetId": descriptor["id"],
        "assetVersion": descriptor["version"],
    }
    lod_entries: List[Dict[str, Any]] = []
    lod_summary: List[Dict[str, Any]] = []
    for lv in levels:
        data, info = export.write_asset_glb(lv["mesh"], lv["normals"], lv["uv"].uvs, asset.materials, asset.sockets, dict(extras_base, lod=lv["level"]))
        name = lod_file(lv["level"])
        files[name] = data
        summary = export.glb_summary(data)
        res = lv["result"]
        lod_entries.append({"level": lv["level"], "file": name, "triangles": lv["mesh"].triangle_count, **summary})
        lod_summary.append(
            {
                "level": lv["level"],
                "file": name,
                "triangles": lv["mesh"].triangle_count,
                "targetTriangles": res.target,
                "glbVertices": info["vertices"],
                "stoppedBy": res.stopped_by,
                "maxErrorM": tidy(res.max_error),
                "maxErrorAllowedM": tidy(lods.lod_max_error(max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), lv["level"], STANDARD["lodScreenHeights"])) if lv["level"] else 0.0,
                "uvCharts": lv["uv"].charts,
                **summary,
            }
        )
    collision_file: Optional[str] = None
    if plan.mesh is not None:
        files[COLLISION_FILE] = export.write_collision_glb(plan.mesh, dict(extras_base, collision=plan.type))
        collision_file = COLLISION_FILE

    imposter_entry: Optional[Dict[str, Any]] = None
    if impostor is not None:
        files[imposters.BASE_COLOR_FILE] = impostor.base_color
        files[imposters.NORMAL_FILE] = impostor.normal
        imposter_entry = {
            "views": impostor.views,
            "columns": impostor.columns,
            "framePx": impostor.frame_px,
            "sizeM": list(impostor.size_m),
            # PNG : ni taille ni empreinte dans le manifeste (le zlib du Python embarqué de Blender
            # peut compresser autrement) ; la publication les renseigne
            "baseColor": {"file": imposters.BASE_COLOR_FILE, "bytes": None, "sha256": None},
            "normal": {"file": imposters.NORMAL_FILE, "bytes": None, "sha256": None},
        }

    # 9. vignettes
    thumbs: List[str] = []
    thumb_entries: List[Dict[str, Any]] = []
    if options.thumbnails:
        for view, png in vignettes.render_all(asset.mesh, asset.normals, asset.materials, options.thumbnail_size).items():
            name = vignettes.file_name(view)
            files[name] = png
            thumbs.append(name)
            w, h = vignettes.decode_png_size(png)
            thumb_entries.append({"view": view, "file": name, "widthPx": w, "heightPx": h, "sha256": None})

    report = {
        "passed": ok,
        "blenderVersion": blender_version or "none",
        "sdkVersion": sdk_version,
        "checks": checks,
        "metrics": {
            "triangles": asset.mesh.triangle_count,
            "vertices": len(asset.mesh.positions),
            "bounds": {"min": tidy_vec(lo), "max": tidy_vec(hi)},
            "materialSlots": len(asset.materials),
            "nonManifoldEdges": edges.defects,
            "looseVertices": asset.mesh.loose_vertices(),
            "uvCoverage": _uv_coverage(asset.uv.coverage),
        },
        "metricsHash": digest,
        "thumbnails": thumbs,
    }
    manifest = export.build_manifest(
        descriptor, recipe, asset.mesh, asset.materials, asset.sockets, lod_entries, plan, collision_file, proxy, imposter_entry, thumb_entries
    )
    files[MANIFEST_FILE] = (metrics.canonical_json(manifest) + "\n").encode("utf-8")
    files[REPORT_FILE] = (metrics.canonical_json(report) + "\n").encode("utf-8")

    summary_out = {
        "passed": ok,
        "category": category,
        "assetId": descriptor["id"],
        "metricsHash": digest,
        "metrics": payload,
        "normalization": dict(asset.stats),
        "pivotOffset": tidy_vec(asset.pivot_offset),
        "uv": {
            "charts": asset.uv.charts,
            "coverage": _uv_coverage(asset.uv.coverage),
            "texelDensityPxPerM": None if asset.uv.texel_density is None else tidy(asset.uv.texel_density, 3),
        },
        "lods": lod_summary,
        "imposter": None
        if impostor is None
        else {"views": impostor.views, "columns": impostor.columns, "framePx": impostor.frame_px, "sizeM": list(impostor.size_m)},
        "collision": {"type": plan.type, "reason": plan.reason, "hullVertices": plan.hull_vertices, "file": collision_file},
        "proxies": len(proxy),
        "scene": {"source": facts.source, "unitScale": facts.unit_scale, "transformDeviation": facts.transform_deviation},
        "failedChecks": [c["id"] for c in failures(checks)],
        "files": sorted(files),
    }
    return PipelineOutcome(ok, report, manifest, summary_out, files, issues, asset)


__all__ = ["COLLISION_FILE", "MANIFEST_FILE", "REPORT_FILE", "PipelineOptions", "PipelineOutcome", "lod_file", "run"]
