"""Banc d'essai du cœur PUR de l'importeur Unreal (aucun module ``unreal``), piloté par
packages/exporters/test/unreal.test.ts.

    python -I harness.py --package <paquet> --out <rapport.json> [--options <json>] [--cache <dossier>]
        plan d'import du paquet, décrit par core/report.py (ou l'erreur bloquante)
    python -I harness.py --selftest <cas.json> --out <résultats.json>
        cas unitaires confrontés aux implémentations TypeScript (chemins, JSON, PNG, zip, GLB,
        triangulation, Landscape, conversions d'espace)
    python -I harness.py --landscape <paquet> --out-dir <dossier> [--options <json>]
        écrit les fichiers Landscape du paquet (comme la couche éditeur)

Lancé avec ``-I`` : le dossier du greffon est ajouté explicitement au chemin d'import.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "TerraloomImporter", "Content", "Python"))

from terraloom_unreal.core import geometry, glb, json_strict, paths, png, report, space, terrain  # noqa: E402
from terraloom_unreal.core.context import ImportContext, TerraloomImportError  # noqa: E402
from terraloom_unreal.core.plan import WorldPlan  # noqa: E402
from terraloom_unreal.core.source import PackageSource  # noqa: E402
from terraloom_unreal.core.zip_reader import ZipReader  # noqa: E402


def _error(e: TerraloomImportError) -> dict:
    return {"code": e.code, "message": e.message, "path": e.field_path}


def plan_report(package: str, options: dict, cache: str) -> dict:
    ctx = ImportContext(options)
    try:
        plan = WorldPlan.from_path(package, ctx, cache)
    except TerraloomImportError as e:
        return {"ok": False, "error": _error(e), "warnings": [w.to_json() for w in ctx.warnings]}
    out = report.describe(plan)
    out["ok"] = True
    out["error"] = None
    out["warnings"] = [w.to_json() for w in ctx.warnings]
    out["fetch"] = out["meta"]["stats"]["fetch"]
    return out


def _try(fn):
    try:
        return {"ok": True, "value": fn()}
    except TerraloomImportError as e:
        return {"ok": False, "error": _error(e)}
    except (json_strict.JsonError, glb.GlbError, ValueError) as e:
        return {"ok": False, "error": {"code": type(e).__name__, "message": str(e), "path": ""}}


def selftest(cases: dict) -> dict:
    out = {}
    out["paths"] = [
        {"reason": paths.unsafe_reason(p), "absolute": paths.is_absolute_url(p), "extension": paths.extension(p), "slug": paths.is_slug(p)}
        for p in cases.get("paths", [])
    ]
    out["json"] = [_try(lambda t=t: json_strict.parse_text(t)) for t in cases.get("json", [])]

    def decode_png(b64):
        img = png.decode(base64.b64decode(b64))
        return {"width": img.width, "height": img.height, "channels": img.source_channels, "rgba": base64.b64encode(bytes(img.rgba)).decode("ascii")}

    out["png"] = [_try(lambda b=b: decode_png(b)) for b in cases.get("png", [])]
    out["pngStructure"] = [_try(lambda b=b: (lambda i: [i.width, i.height])(png.decode(base64.b64decode(b), pixels=False))) for b in cases.get("png", [])]

    def read_zip(b64):
        z = ZipReader(base64.b64decode(b64))
        return {name: paths.sha256_hex(z.read(name)) for name in z.names}

    out["zip"] = [_try(lambda b=b: read_zip(b)) for b in cases.get("zip", [])]
    out["glb"] = [_try(lambda b=b: report.mesh_desc(glb.read(base64.b64decode(b), "case"))) for b in cases.get("glb", [])]
    out["triangulate"] = [geometry.triangulate(poly) for poly in cases.get("polygons", [])]
    out["landscape"] = [terrain.landscape_layout(n) for n in cases.get("landscape", [])]
    out["quat"] = [list(space.quat(q)) for q in cases.get("quat", [])]
    out["actorYaw"] = [space.actor_yaw(y) for y in cases.get("yaw", [])]
    out["point"] = [list(space.point(p)) for p in cases.get("points", [])]
    return out


def write_landscape(package: str, out_dir: str, options: dict) -> dict:
    opts = dict(options)
    opts["terrain/fichiers_landscape"] = True
    ctx = ImportContext(opts)
    plan = WorldPlan.build(PackageSource.open(package), ctx, os.path.join(out_dir, "cache"))
    if plan.landscape is None:
        return {"ok": False, "warnings": [w.to_json() for w in ctx.warnings]}
    os.makedirs(out_dir, exist_ok=True)
    for name, data in plan.landscape["files"].items():
        with open(os.path.join(out_dir, name), "wb") as f:
            f.write(data)
    with open(os.path.join(out_dir, "landscape.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(plan.landscape["info"], f, ensure_ascii=False, indent=2)
    return {"ok": True, "info": plan.landscape["info"], "warnings": [w.to_json() for w in ctx.warnings]}


def main(argv) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--package")
    ap.add_argument("--selftest")
    ap.add_argument("--landscape")
    ap.add_argument("--out")
    ap.add_argument("--out-dir")
    ap.add_argument("--options", default="{}")
    ap.add_argument("--cache", default="")
    a = ap.parse_args(argv)
    options = json.loads(a.options)
    if a.selftest:
        with open(a.selftest, encoding="utf-8") as f:
            result = selftest(json.load(f))
    elif a.landscape:
        result = write_landscape(a.landscape, a.out_dir, options)
    elif a.package is not None:
        result = plan_report(a.package, options, a.cache or os.path.join(HERE, ".cache"))
    else:
        ap.error("--package, --selftest ou --landscape attendu")
        return 2
    text = json.dumps(result, ensure_ascii=False, allow_nan=False)
    if a.out:
        with open(a.out, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
