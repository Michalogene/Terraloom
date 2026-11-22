"""Essai de fumée DANS l'éditeur Unreal : importe un paquet dans un niveau neuf et relève ce que le
moteur a réellement créé (acteurs, instances HISM, LOD, lumières, brouillard, exposition).

    UnrealEditor-Cmd <projet.uproject> -run=pythonscript -script="unreal_smoke.py --package <paquet> --out <relevé.json>"

Lancé par packages/exporters/test/unreal.test.ts quand un éditeur est trouvé (projet temporaire
avec le greffon) ; sinon ce test est ignoré. Le relevé est confronté au plan du cœur pur.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import traceback

import unreal  # type: ignore

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "TerraloomImporter", "Content", "Python"))

import terraloom_unreal  # noqa: E402


def v3(v):
    return [v.x, v.y, v.z]


def quat(q):
    return [q.x, q.y, q.z, q.w]


def kind_of(actor):
    for t in actor.tags:
        s = str(t)
        if s.startswith("terraloom.kind:"):
            return s[len("terraloom.kind:"):]
    return ""


def survey(result) -> dict:
    out = {"ok": result.ok, "error": result.error_text, "warnings": [w.to_json() for w in result.warnings], "engine": str(unreal.SystemLibrary.get_engine_version())}
    if not result.ok:
        return out
    sm_sub = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem)
    actors = []
    for a in result.actors:
        d = {"label": a.get_actor_label(), "class": a.get_class().get_name(), "kind": kind_of(a), "location": v3(a.get_actor_location()),
             "rotation": [a.get_actor_rotation().pitch, a.get_actor_rotation().yaw, a.get_actor_rotation().roll]}
        hism = a.get_component_by_class(unreal.HierarchicalInstancedStaticMeshComponent)
        if hism is not None:
            n = hism.get_instance_count()
            d["instances"] = []
            for i in range(n):
                tr = hism.get_instance_transform(i, True)
                d["instances"].append({"translation": v3(tr.translation), "rotation": quat(tr.rotation), "scale": v3(tr.scale3d)})
            mesh = hism.get_editor_property("static_mesh")
            d["mesh"] = {"lods": sm_sub.get_lod_count(mesh), "screenSizes": [float(s) for s in sm_sub.get_lod_screen_sizes(mesh)],
                         "bounds": [v3(mesh.get_bounding_box().min), v3(mesh.get_bounding_box().max)]}
            d["cull"] = [hism.get_editor_property("instance_start_cull_distance"), hism.get_editor_property("instance_end_cull_distance")]
        light = a.get_component_by_class(unreal.LightComponent)
        if light is not None:
            d["light"] = {"intensity": light.get_editor_property("intensity"), "forward": v3(a.get_actor_forward_vector())}
        fog = a.get_component_by_class(unreal.ExponentialHeightFogComponent)
        if fog is not None:
            d["fog"] = {"density": fog.get_editor_property("fog_density"), "falloff": fog.get_editor_property("fog_height_falloff")}
        actors.append(d)
    out["actors"] = actors
    out["metadata"] = result.metadata
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--package", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--options", default="{}")
    a = ap.parse_args(sys.argv[1:])
    try:
        unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).new_level("/Game/TerraloomSmoke/SmokeLevel")
        result = terraloom_unreal.import_world(a.package, json.loads(a.options))
        data = survey(result)
    except Exception:  # noqa: BLE001 - relevé de l'échec pour le test
        data = {"ok": False, "error": "exception : " + traceback.format_exc(), "warnings": []}
    with open(a.out, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False)
    return 0


main()
