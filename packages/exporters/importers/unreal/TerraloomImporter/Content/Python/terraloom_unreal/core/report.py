"""Description JSON d'un plan d'import (banc d'essai, rapport d'import de l'éditeur).

Tout est dans l'espace d'Unreal (cm). Les « extrêmes » d'un maillage sont ses points les plus au
Nord (−Y), au Sud (+Y), à l'Est (+X), à l'Ouest (−X), en haut (+Z) et en bas (−Z).
"""

from __future__ import annotations

from . import space

# Au-delà, les positions des sommets du terrain ne sont pas recopiées dans le rapport.
MAX_TERRAIN_VERTICES_IN_REPORT = 6000


def _extremes(points) -> dict:
    if not points:
        return {}
    return {
        "north": list(min(points, key=lambda p: p[1])),
        "south": list(max(points, key=lambda p: p[1])),
        "east": list(max(points, key=lambda p: p[0])),
        "west": list(min(points, key=lambda p: p[0])),
        "top": list(max(points, key=lambda p: p[2])),
        "bottom": list(min(points, key=lambda p: p[2])),
    }


def _sub_points(mesh, sub) -> list:
    return [mesh.positions[i] for i in sorted(set(sub.indices))]


def _face_stats(mesh, sub) -> dict:
    agree = up = total = 0
    for t in range(0, len(sub.indices), 3):
        ia, ib, ic = sub.indices[t], sub.indices[t + 1], sub.indices[t + 2]
        n = space.unreal_normal(mesh.positions[ia], mesh.positions[ib], mesh.positions[ic])
        if n[0] == 0 and n[1] == 0 and n[2] == 0:
            continue
        total += 1
        if n[2] > 0:
            up += 1
        if mesh.normals is not None:
            v = [sum(mesh.normals[i][k] for i in (ia, ib, ic)) for k in range(3)]
            if n[0] * v[0] + n[1] * v[1] + n[2] * v[2] > 0:
                agree += 1
    return {
        "frontAgreement": (agree / total if total else 1.0) if mesh.normals is not None else None,
        "upFraction": up / total if total else 0.0,
    }


def mesh_desc(mesh) -> dict:
    subs = []
    for sub in mesh.submeshes:
        d = {"slot": sub.slot, "triangles": len(sub.indices) // 3, "extremes": _extremes(_sub_points(mesh, sub))}
        d.update(_face_stats(mesh, sub))
        d["gltfBaseColor"] = list(sub.material.base_color) if sub.material is not None else None
        subs.append(d)
    uv_v = [uv[1] for uv in mesh.uvs] if mesh.uvs else None
    return {
        "name": mesh.name,
        "vertices": mesh.vertex_count,
        "triangles": mesh.triangle_count,
        "hasNormals": mesh.normals is not None,
        "hasUv": mesh.uvs is not None,
        "uvVRange": [min(uv_v), max(uv_v)] if uv_v else None,
        "boundsMin": list(mesh.bounds_min),
        "boundsMax": list(mesh.bounds_max),
        "sphereRadius": mesh.sphere_radius(),
        "extremes": _extremes(mesh.positions),
        "subMeshes": subs,
    }


def _texture_desc(plan, key):
    if key is None:
        return None
    t = plan.textures[key]
    return {"key": t.key, "uri": t.uri, "kind": t.kind, "ext": t.ext, "width": t.width, "height": t.height, "sha256": t.sha256, "bytes": len(t.data)}


def describe(plan) -> dict:
    """Plan entier, sérialisable en JSON."""
    out = {"meta": plan.metadata()}
    t = plan.terrain
    chunks = []
    total_vertices = sum(c["mesh"].vertex_count for c in plan.terrain_chunks)
    for c in plan.terrain_chunks:
        d = {k: c[k] for k in ("name", "grid", "chunk", "cols", "rows")}
        d["mesh"] = mesh_desc(c["mesh"])
        if total_vertices <= MAX_TERRAIN_VERTICES_IN_REPORT:
            d["positions"] = [list(p) for p in c["mesh"].positions]
            d["uvs"] = [list(uv) for uv in c["mesh"].uvs]
        chunks.append(d)
    out["terrain"] = {
        "sizeM": t["sizeM"],
        "resolution": t["resolution"],
        "minHeightM": t["minHeightM"],
        "maxHeightM": t["maxHeightM"],
        "splatResolution": t["splatResolution"],
        "step": t["step"],
        "collision": t["collision"],
        "offSum": t["offSum"],
        "layers": t["layers"],
        "splatmaps": [{"index": s["index"], "layerIndices": s["layerIndices"], "texture": _texture_desc(plan, s["texture"])} for s in plan.splat_textures],
        "chunks": chunks,
        "landscape": None if plan.landscape is None else dict(plan.landscape["info"], files=sorted(plan.landscape["files"])),
    }
    out["materials"] = []
    for key in plan.material_order:
        m = plan.materials[key]
        out["materials"].append({
            "key": m.key, "title": m.title, "pbrClass": m.pbr_class, "baseColor": m.base_color, "roughness": m.roughness,
            "metallic": m.metallic, "tilingM": m.tiling_m, "shading": m.shading, "fromPalette": m.from_palette,
            "baseMap": _texture_desc(plan, m.base_map), "normalMap": _texture_desc(plan, m.normal_map),
            "ormMap": _texture_desc(plan, m.orm_map), "emissiveMap": _texture_desc(plan, m.emissive_map),
        })
    out["assets"] = []
    for a in plan.assets:
        out["assets"].append({
            "index": a.index, "id": a.id, "name": a.name, "size": a.size, "sphereRadius": a.sphere_radius,
            "center": list(a.center), "boundsMin": list(a.bounds_min), "boundsMax": list(a.bounds_max), "proxy": a.proxy,
            "castShadows": a.cast_shadows, "collisionType": a.collision_type, "capsuleRadius": a.capsule_radius,
            "capsuleLength": a.capsule_length, "collisionFromGlb": a.collision_from_glb, "slots": a.slots,
            "collisionMesh": None if a.collision_mesh is None else {"name": a.collision_mesh.name, "vertices": a.collision_mesh.vertex_count, "triangles": a.collision_mesh.triangle_count},
            "lods": [{"level": l.level, "minScreenHeight": l.min_screen_height, "screenSize": l.screen_size, "materials": l.materials, "mesh": mesh_desc(l.mesh)} for l in a.lods],
        })
    out["batches"] = []
    for b in plan.batches:
        lod0 = b.asset.lods[0].mesh
        instances = []
        for k in range(len(b.translations)):
            inst = {"translation": list(b.translations[k]), "rotation": list(b.rotations[k]), "scale": list(b.scales[k])}
            inst["worldSubMeshes"] = [
                {"slot": sub.slot, "extremes": _extremes([space.transform_point(b.translations[k], b.rotations[k], b.scales[k], p) for p in _sub_points(lod0, sub)])}
                for sub in lod0.submeshes
            ]
            if b.tints is not None:
                inst["tint"] = list(b.tints[k])
            instances.append(inst)
        out["batches"].append({
            "index": b.index, "name": b.name, "asset": b.asset.id, "layer": b.layer, "chunk": list(b.chunk), "count": len(b.translations),
            "castShadows": b.cast_shadows, "collision": b.collision, "proxy": b.asset.proxy, "boundsMin": list(b.bounds_min),
            "boundsMax": list(b.bounds_max), "maxScale": b.max_scale, "cullDistance": b.cull_distance, "instances": instances,
        })
    out["water"] = [{"id": w["id"], "kind": w["kind"], "level": w["level"], "widthM": w["widthM"], "mesh": mesh_desc(w["mesh"])} for w in plan.water]
    out["roads"] = []
    for r in plan.roads:
        d = {k: r[k] for k in ("id", "from", "to", "roadClass", "widthM", "isBridge", "materialId", "material", "points")}
        d["mesh"] = None if r["mesh"] is None else mesh_desc(r["mesh"])
        out["roads"].append(d)
    out["lighting"] = plan.lighting
    out["markers"] = [dict(m, forward=list(space.rotator_forward(0.0, m["yaw"]))) for m in plan.markers]
    return out
