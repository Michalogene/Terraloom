"""Point d'entrée du runtime Terraloom (interpréteur de recettes ``AssetRecipe``).

Dans Blender (usage normal, mode sans interface) :

    blender --background --factory-startup --python runtime.py -- recette.json sortie/ [--save-blend] [--scene-report]

    --save-blend    enregistre aussi sortie/asset.blend
    --scene-report  ajoute à build.json le relevé de la scène construite (objets, matériaux, sockets)

Hors de Blender (Python seul, aucune dépendance) :

    python -m terraloom_blender.runtime --describe [fichier.json]   description des générateurs
    python -m terraloom_blender.runtime --validate recette.json     contrôle sans exécution
    python -m terraloom_blender.runtime --dry-run recette.json sortie/
        exécution par le noyau pur (refusée si la recette utilise biseau ou booléen)

Le runtime écrit TOUJOURS ``sortie/build.json`` (sauf erreur d'usage), même en cas d'échec :
statut, problèmes lisibles, bilan du maillage. Codes de sortie :

    0 OK · 2 usage · 3 recette invalide · 4 construction impossible · 5 erreur interne

Sécurité : la recette est une DONNÉE. Elle est lue comme JSON strict (ni NaN, ni Infinity,
ni clé en double, 1 Mio au plus), son générateur est choisi dans une table figée, et ses
opérations sont des entrées d'une autre table figée. Rien de la recette n'est jamais évalué,
importé ni utilisé comme nom d'attribut ou de fichier.
"""

from __future__ import annotations

import json
import os
import platform
import sys
import traceback
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

if not globals().get("__package__"):  # lancé par « blender --python runtime.py » : le paquet n'est pas importé
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from terraloom_blender.generators.registry import (  # noqa: E402
    PINNED_BLENDER,
    SDK_VERSION,
    describe,
    find,
    validate_recipe,
)
from terraloom_blender.ops import PureBackend  # noqa: E402
from terraloom_blender.ops.core import (  # noqa: E402
    Issue,
    ProgramInvalid,
    TerraloomError,
    cap_issues,
    errors_only,
)

EXIT_OK = 0
EXIT_USAGE = 2
EXIT_INVALID = 3
EXIT_BUILD = 4
EXIT_INTERNAL = 5

STATUS_BY_EXIT = {EXIT_OK: "ok", EXIT_INVALID: "invalid", EXIT_BUILD: "failed", EXIT_INTERNAL: "error"}

#: Taille maximale d'un fichier de recette.
MAX_RECIPE_BYTES = 1 << 20
BUILD_FILE = "build.json"
BLEND_FILE = "asset.blend"

USAGE = """\
usage :
  blender --background --factory-startup --python runtime.py -- <recette.json> <sortie/> [--save-blend] [--scene-report]
  python -m terraloom_blender.runtime --dry-run <recette.json> <sortie/>
  python -m terraloom_blender.runtime --validate <recette.json>
  python -m terraloom_blender.runtime --describe [<fichier.json>]"""


# =====================================================================================
# lecture stricte de la recette
# =====================================================================================

_JSON_MESSAGES = (
    ("Expecting value", "valeur attendue"),
    ("Expecting ',' delimiter", "virgule attendue"),
    ("Expecting ':' delimiter", "deux-points attendus"),
    ("Expecting property name enclosed in double quotes", "nom de propriété entre guillemets doubles attendu"),
    ("Extra data", "données en trop après la fin du JSON"),
    ("Unterminated string starting at", "chaîne non terminée"),
    ("Invalid control character at", "caractère de contrôle interdit dans une chaîne"),
    ("Invalid \\escape", "séquence d'échappement invalide"),
    ("Invalid \\uXXXX escape", "séquence \\uXXXX invalide"),
)


class _RecipeJsonError(ValueError):
    pass


def _reject_constant(name: str) -> Any:
    raise _RecipeJsonError(f"{name} n'est pas un nombre JSON valide")


def _no_duplicates(pairs: List[Tuple[str, Any]]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for k, v in pairs:
        if k in out:
            raise _RecipeJsonError(f"clé « {k} » en double dans un même objet")
        out[k] = v
    return out


def parse_recipe_text(text: str) -> Tuple[Any, List[Issue]]:
    """JSON strict : renvoie (objet, []) ou (None, [problème lisible])."""
    try:
        return json.loads(text, parse_constant=_reject_constant, object_pairs_hook=_no_duplicates), []
    except _RecipeJsonError as e:
        return None, [Issue("recipe", "recipe.json", f"recette : {e}.")]
    except json.JSONDecodeError as e:
        msg = e.msg
        for en, fr in _JSON_MESSAGES:
            if msg.startswith(en):
                msg = fr
                break
        return None, [Issue("recipe", "recipe.json", f"recette : JSON invalide ligne {e.lineno}, colonne {e.colno} : {msg}.")]
    except RecursionError:
        return None, [Issue("recipe", "recipe.json", "recette : JSON trop profondément imbriqué.")]


def read_recipe_file(path: Path) -> Tuple[Any, List[Issue]]:
    try:
        size = path.stat().st_size
    except OSError as e:
        return None, [Issue("recipe", "recipe.unreadable", f"recette illisible ({path.name}) : {e.strerror or e}.")]
    if size > MAX_RECIPE_BYTES:
        return None, [Issue("recipe", "recipe.too_large", f"recette de {size} octets (maximum {MAX_RECIPE_BYTES}).")]
    try:
        data = path.read_bytes()
    except OSError as e:
        return None, [Issue("recipe", "recipe.unreadable", f"recette illisible ({path.name}) : {e.strerror or e}.")]
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return None, [Issue("recipe", "recipe.encoding", "recette : le fichier doit être encodé en UTF-8.")]
    return parse_recipe_text(text)


# =====================================================================================
# exécution
# =====================================================================================


def in_blender() -> bool:
    try:
        import bpy  # type: ignore[import-not-found]  # noqa: F401
    except ImportError:
        return False
    return True


def _runtime_info(backend: str, blender: Optional[str]) -> Dict[str, Any]:
    return {
        "backend": backend,
        "blenderVersion": blender,
        "pinnedBlenderVersion": PINNED_BLENDER,
        "python": platform.python_version(),
    }


def _build_summary(result: Any) -> Dict[str, Any]:
    mesh = result.mesh
    counts = mesh.counts()
    topo = mesh.topology()
    lo, hi = mesh.bounds()
    return {
        "vertices": counts.vertices,
        "edges": counts.edges,
        "faces": counts.faces,
        "triangles": counts.triangles,
        "bounds": {"min": list(lo), "max": list(hi)},
        "volume": mesh.signed_volume(),
        "facesPerSlot": [mesh.mats.count(i) for i in range(len(result.materials))],
        "closed": topo.closed_manifold,
        "boundaryEdges": topo.boundary_edges,
        "nonManifoldEdges": topo.nonmanifold_edges,
        "materialSlots": list(result.materials),
        "sockets": list(result.sockets),
        "parts": result.parts,
        "opsExecuted": result.ops_executed,
        "usesBlender": result.uses_blender,
        "geometryHash": mesh.geometry_hash(),
    }


def run_recipe(
    recipe_obj: Any,
    *,
    use_blender: bool,
    save_blend: Optional[Path] = None,
    scene_report: bool = False,
) -> Tuple[int, Dict[str, Any]]:
    """Valide et construit une recette déjà lue. Renvoie (code de sortie, contenu de build.json)."""
    blender_ver: Optional[str] = None
    issues: List[Issue] = []
    report: Dict[str, Any] = {
        "format": "terraloom.build",
        "formatVersion": 1,
        "sdkVersion": SDK_VERSION,
        "runtime": _runtime_info("blender" if use_blender else "pure", None),
        "recipe": None,
        "issues": [],
        "build": None,
        "outputs": {"blend": None},
    }

    def finish(code: int) -> Tuple[int, Dict[str, Any]]:
        report["status"] = STATUS_BY_EXIT[code]
        report["exitCode"] = code
        report["issues"] = [i.to_json() for i in cap_issues(issues)]
        return code, report

    recipe, recipe_issues = validate_recipe(recipe_obj)
    issues.extend(recipe_issues)
    if recipe is None:
        return finish(EXIT_INVALID)
    report["recipe"] = {"generatorId": recipe["generatorId"], "generatorVersion": recipe["generatorVersion"], "seed": recipe["seed"]}
    generator, missing = find(recipe["generatorId"], recipe["generatorVersion"])
    if generator is None:
        issues.append(missing)  # type: ignore[arg-type]
        return finish(EXIT_INVALID)
    param_issues = generator.validate(recipe["params"])
    issues.extend(param_issues)
    if errors_only(param_issues):
        return finish(EXIT_INVALID)

    backend: Any
    bpy_backend: Any = None
    if use_blender:
        from terraloom_blender.ops import bpy_backend as _bpy_backend  # import différé : n'existe que dans Blender

        bpy_backend = _bpy_backend
        blender_ver = bpy_backend.blender_version()
        report["runtime"] = _runtime_info("blender", blender_ver)
        if ".".join(blender_ver.split(".")[:2]) != PINNED_BLENDER:
            issues.append(
                Issue(
                    "runtime",
                    "runtime.blender_version",
                    f"Blender {blender_ver} au lieu de la version épinglée {PINNED_BLENDER} : "
                    "le rejeu (porte G2) n'est comparable qu'entre versions identiques.",
                    "warning",
                )
            )
        bpy_backend.reset_scene()
        backend = bpy_backend.BlenderBackend()
    else:
        backend = PureBackend()

    try:
        result = generator.build(recipe["params"], recipe["seed"], backend)
    except ProgramInvalid as e:  # ne devrait pas arriver : la validation est la même
        issues.extend(e.issues)
        return finish(EXIT_INVALID)
    except TerraloomError as e:
        issues.append(e.to_issue())
        return finish(EXIT_BUILD)
    finally:
        if bpy_backend is not None:
            backend.release()

    issues.extend(w for w in result.warnings if w not in issues)
    report["build"] = _build_summary(result)
    if bpy_backend is not None:
        meta = {
            "sdkVersion": SDK_VERSION,
            "generatorId": recipe["generatorId"],
            "generatorVersion": recipe["generatorVersion"],
            "seed": recipe["seed"],
            "materialSlots": list(result.materials),
        }
        try:
            bpy_backend.build_scene(result.mesh, result.materials, result.sockets, meta)
            if scene_report:
                report["scene"] = bpy_backend.scene_summary()
            if save_blend is not None:
                bpy_backend.save_blend(str(save_blend))
                report["outputs"]["blend"] = save_blend.name
        except TerraloomError as e:
            issues.append(e.to_issue())
            return finish(EXIT_BUILD)
    return finish(EXIT_OK)


def write_json(path: Path, data: Any) -> None:
    """Écriture atomique (fichier temporaire puis renommage), JSON canonique lisible."""
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, sort_keys=True, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


# =====================================================================================
# ligne de commande
# =====================================================================================


def script_argv(argv: Sequence[str]) -> List[str]:
    """Arguments du script : ceux qui suivent « -- » (Blender), sinon ceux qui suivent argv[0]."""
    args = list(argv)
    if "--" in args:
        return args[args.index("--") + 1 :]
    return args[1:]


def _usage(message: str) -> int:
    sys.stderr.write(f"terraloom : {message}\n{USAGE}\n")
    return EXIT_USAGE


def _internal_error_report(out_dir: Optional[Path], error: BaseException) -> None:
    """Dernier rempart : un build.json minimal même après une erreur imprévue (sans trace ni chemin)."""
    if out_dir is None:
        return
    try:
        write_json(
            out_dir / BUILD_FILE,
            {
                "format": "terraloom.build",
                "formatVersion": 1,
                "sdkVersion": SDK_VERSION,
                "runtime": _runtime_info("unknown", None),
                "recipe": None,
                "issues": [Issue("runtime", "runtime.internal", f"erreur interne du runtime : {type(error).__name__}.").to_json()],
                "build": None,
                "outputs": {"blend": None},
                "status": STATUS_BY_EXIT[EXIT_INTERNAL],
                "exitCode": EXIT_INTERNAL,
            },
        )
    except OSError:
        pass


def _utf8_streams() -> None:
    """Sorties en UTF-8 quelle que soit la console (cp1252 sous Windows) : messages en français."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            try:
                reconfigure(encoding="utf-8", errors="backslashreplace")
            except (ValueError, OSError):
                pass


def main(argv: Sequence[str]) -> int:
    _utf8_streams()
    args = list(argv)
    out_dir: Optional[Path] = None
    flags = {a for a in args if a.startswith("--")}
    positional = [a for a in args if not a.startswith("--")]
    known = {"--describe", "--validate", "--dry-run", "--save-blend", "--scene-report", "--help"}
    unknown = flags - known
    if unknown:
        return _usage(f"option inconnue : {', '.join(sorted(unknown))}")
    if "--help" in flags:
        sys.stdout.write(USAGE + "\n")
        return EXIT_OK
    try:
        if "--describe" in flags:
            if len(positional) > 1:
                return _usage("--describe prend au plus un fichier de sortie")
            data = describe()
            if positional:
                write_json(Path(positional[0]), data)
            else:
                sys.stdout.write(json.dumps(data, sort_keys=True, indent=2, ensure_ascii=False) + "\n")
            return EXIT_OK
        if "--validate" in flags:
            if len(positional) != 1:
                return _usage("--validate attend exactement un fichier de recette")
            obj, issues = read_recipe_file(Path(positional[0]))
            status = EXIT_INVALID
            if not issues:
                recipe, issues = validate_recipe(obj)
                if recipe is not None:
                    generator, missing = find(recipe["generatorId"], recipe["generatorVersion"])
                    issues = [missing] if generator is None else generator.validate(recipe["params"])  # type: ignore[list-item]
                    status = EXIT_INVALID if errors_only(issues) or generator is None else EXIT_OK
            out = {"status": STATUS_BY_EXIT[status], "issues": [i.to_json() for i in cap_issues(list(issues))]}
            sys.stdout.write(json.dumps(out, sort_keys=True, indent=2, ensure_ascii=False) + "\n")
            return status
        if len(positional) != 2:
            return _usage("attendu : <recette.json> <dossier de sortie>")
        recipe_path, out_dir = Path(positional[0]), Path(positional[1])
        blender = in_blender()
        dry = "--dry-run" in flags
        if not blender and not dry:
            return _usage("Blender est requis pour construire un asset (ou --dry-run pour le noyau pur)")
        if dry and ({"--save-blend", "--scene-report"} & flags):
            return _usage("--save-blend et --scene-report demandent une scène Blender (incompatibles avec --dry-run)")
        try:
            out_dir.mkdir(parents=True, exist_ok=True)
        except OSError as e:
            return _usage(f"dossier de sortie inutilisable : {e}")
        obj, read_issues = read_recipe_file(recipe_path)
        if read_issues:
            code = EXIT_INVALID
            report: Dict[str, Any] = {
                "format": "terraloom.build",
                "formatVersion": 1,
                "sdkVersion": SDK_VERSION,
                "runtime": _runtime_info("blender" if blender and not dry else "pure", None),
                "recipe": None,
                "issues": [i.to_json() for i in read_issues],
                "build": None,
                "outputs": {"blend": None},
                "status": STATUS_BY_EXIT[code],
                "exitCode": code,
            }
        else:
            save = out_dir / BLEND_FILE if "--save-blend" in flags else None
            code, report = run_recipe(obj, use_blender=blender and not dry, save_blend=save, scene_report="--scene-report" in flags)
        write_json(out_dir / BUILD_FILE, report)
        build = report.get("build") or {}
        sys.stdout.write(
            f"terraloom : {report['status']} — {build.get('triangles', 0)} triangles, "
            f"{len(report['issues'])} problème(s) -> {out_dir / BUILD_FILE}\n"
        )
        return code
    except Exception as e:  # noqa: BLE001 - dernier rempart : jamais de trace Python brute comme résultat
        traceback.print_exc(file=sys.stderr)
        _internal_error_report(out_dir, e)
        sys.stderr.write(f"terraloom : erreur interne {type(e).__name__} : {e}\n")
        return EXIT_INTERNAL


if __name__ == "__main__":
    sys.exit(main(script_argv(sys.argv)))
