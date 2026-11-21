"""Générateur ``core.shape_program`` (niveau B d'ARCHITECTURE.md §2.1).

Le LLM du contributeur écrit un PROGRAMME : une liste d'au plus 64 opérations sûres
(primitives, extrusion de profil, révolution, tube, réseau, miroir, subdivision, bruit de
déplacement, biseau, booléen exact, sockets). Exemple :

    {"ops": [
      {"op": "box", "id": "seat", "size": [1.8, 0.08, 0.45], "at": [0, 0.45, 0], "material": "wood.planks"},
      {"op": "box", "id": "leg", "size": [0.08, 0.41, 0.4], "at": [-0.8, 0.205, 0], "material": "wood.planks"},
      {"op": "mirror", "target": "leg", "axis": "x"},
      {"op": "socket", "id": "seat_left", "type": "spawn.npc", "role": "neutral", "at": [-0.45, 0.49, 0], "normal": [0, 0, -1]}
    ]}

Modèle d'exécution :
  - une opération de création produit une PARTIE nommée (``id``) ; une opération de
    modification agit sur ``target`` ; ``boolean`` consomme ``cutter`` ;
  - l'asset final est la réunion (sans soudure) des parties vivantes, dans l'ordre de création ;
  - les emplacements matériau sont les classes PBR citées, dans l'ordre de première apparition.

La validation (``analyze``) simule tout le programme AVANT de construire quoi que ce soit :
champs, références, cycle de vie des parties, géométrie des profils, budgets exacts de
triangles et de sommets, nombre de matériaux et de sockets. Un programme accepté ne peut
échouer à l'exécution que dans le noyau Blender (biseau, booléen), dont le résultat ne se
prévoit pas.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from ..ops import OP_NAMES, OPS
from ..ops.context import ExecContext
from ..ops.core import (
    MAX_MATERIAL_SLOTS,
    MAX_OPS,
    MAX_PARTS,
    MAX_SOCKETS,
    MAX_TRIANGLES,
    MAX_VERTICES,
    MAX_WORK_TRIANGLES,
    BudgetExceeded,
    Issue,
    ProgramInvalid,
    TerraloomError,
    errors_only,
)
from ..ops.mesh import Counts, Mesh
from ..ops.modifiers import input_part
from ..ops.primitives import PLACEMENT_FIELDS
from ..ops.schema import OpSpec, did_you_mean, show
from ..ops.sockets import socket_rotation

GENERATOR_ID = "core.shape_program"
GENERATOR_VERSION = 1

_REF_FIELDS = ("target", "source", "cutter")


# =====================================================================================
# analyse statique
# =====================================================================================


@dataclass
class _Part:
    counts: Optional[Counts]
    closed: bool
    created_at: int
    open_reason: str = ""


@dataclass
class Analysis:
    issues: List[Issue] = field(default_factory=list)
    #: opérations validées (spécification, valeurs normalisées, chemin), dans l'ordre
    ops: List[Tuple[OpSpec, Dict[str, Any], str]] = field(default_factory=list)
    #: classes PBR dans l'ordre de première apparition
    materials: List[str] = field(default_factory=list)
    uses_blender: bool = False
    #: effectifs prévus du maillage final (None si un biseau ou un booléen les rend imprévisibles)
    final_counts: Optional[Counts] = None

    @property
    def ok(self) -> bool:
        return not errors_only(self.issues)


def _scratch_counts(spec: OpSpec, values: Dict[str, Any]) -> Tuple[Counts, bool]:
    """Construit une primitive isolée pour en connaître les effectifs exacts et la fermeture."""
    ctx = ExecContext(0, None, [])
    v = dict(values)
    v["id"] = "_probe"
    spec.execute(v, ctx)  # type: ignore[misc]
    mesh = ctx.part("_probe")
    return mesh.counts(), mesh.topology().closed_manifold


def analyze(params: Any) -> Analysis:
    out = Analysis()
    issues = out.issues
    if not isinstance(params, dict):
        issues.append(Issue("params", "field.type", f"params : objet {{\"ops\": [...]}} attendu (reçu : {show(params)})."))
        return out
    for key in params:
        if key != "ops":
            issues.append(
                Issue(f"params.{key}", "field.unknown", f"params.{key} : champ inconnu ; seul « ops » est admis.{did_you_mean(key, ['ops'])}")
            )
    if "ops" not in params:
        issues.append(Issue("params.ops", "field.missing", "params.ops : liste d'opérations manquante."))
        return out
    raw_ops = params["ops"]
    if not isinstance(raw_ops, list):
        issues.append(Issue("params.ops", "field.type", f"params.ops : tableau d'opérations attendu (reçu : {show(raw_ops)})."))
        return out
    if not raw_ops:
        issues.append(Issue("params.ops", "program.empty", "params.ops : le programme est vide ; il faut au moins une forme."))
        return out
    if len(raw_ops) > MAX_OPS:
        issues.append(
            Issue(
                "params.ops",
                "program.too_many_ops",
                f"params.ops : {len(raw_ops)} opérations, le budget est de {MAX_OPS} ; utilisez array et mirror pour répéter une forme.",
            )
        )
        return out

    # ---------- 1. champs, opération par opération
    validated: List[Tuple[Optional[OpSpec], Optional[Dict[str, Any]], Dict[str, Any], str]] = []
    for i, raw in enumerate(raw_ops):
        path = f"params.ops[{i}]"
        if not isinstance(raw, dict):
            issues.append(Issue(path, "field.type", f"{path} : objet {{\"op\": …}} attendu (reçu : {show(raw)})."))
            validated.append((None, None, {}, path))
            continue
        name = raw.get("op")
        if not isinstance(name, str) or name not in OPS:
            if "op" not in raw:
                msg = f"{path}.op : nom d'opération manquant. Opérations : {', '.join(OP_NAMES)}."
                code = "field.missing"
            else:
                hint = did_you_mean(name, OP_NAMES) if isinstance(name, str) else ""
                msg = f"{path}.op : opération inconnue {show(name)}.{hint} Opérations : {', '.join(OP_NAMES)}."
                code = "op.unknown"
            issues.append(Issue(f"{path}.op", code, msg))
            validated.append((None, None, raw, path))
            continue
        spec = OPS[name]
        values, field_issues = spec.validate(raw, path)
        issues.extend(field_issues)
        validated.append((spec, values, raw, path))

    # ---------- 2. simulation du cycle de vie des parties et des budgets
    creators: Dict[str, int] = {}
    for i, (spec, _values, raw, _path) in enumerate(validated):
        if spec is not None and spec.kind == "create" and isinstance(raw.get("id"), str):
            creators.setdefault(raw["id"], i)
    parts: Dict[str, _Part] = {}
    unknown: set = set()  # parties dont la création est invalide : pas d'erreurs en cascade
    consumed: Dict[str, int] = {}
    socket_ids: Dict[str, int] = {}
    work = 0
    reported_budget = False
    final_unknown = False

    def check_ref(name: str, path: str, i: int) -> bool:
        if name in parts:
            return True
        if name in unknown:
            return False
        if name in consumed:
            issues.append(
                Issue(
                    path,
                    "op.ref_consumed",
                    f"{path} : la partie « {name} » a été consommée par le booléen de params.ops[{consumed[name]}] ; "
                    "faites-en une copie (copy) avant le booléen si vous en avez encore besoin.",
                )
            )
        elif name in creators and creators[name] > i:
            issues.append(
                Issue(
                    path,
                    "op.ref_before_creation",
                    f"{path} : la partie « {name} » n'est créée qu'en params.ops[{creators[name]}] ; déplacez cette opération après sa création.",
                )
            )
        else:
            alive = list(parts)
            hint = did_you_mean(name, alive) if alive else ""
            known = f" Parties existantes : {', '.join(alive)}." if alive else " Aucune partie n'existe encore."
            issues.append(Issue(path, "op.ref_unknown", f"{path} : partie inconnue « {name} ».{hint}{known}"))
        return False

    for i, (spec, values, raw, path) in enumerate(validated):
        if spec is None:
            continue
        if values is None:
            # opération invalide : neutraliser ses effets pour la suite de l'analyse
            if spec.kind == "create" and isinstance(raw.get("id"), str):
                if raw["id"] not in parts:
                    unknown.add(raw["id"])
            for key in _REF_FIELDS:
                name = raw.get(key)
                if isinstance(name, str) and name in parts:
                    parts[name].counts = None
                    final_unknown = True
            if spec.name == "boolean" and isinstance(raw.get("cutter"), str) and raw["cutter"] in parts:
                consumed[raw["cutter"]] = i
                del parts[raw["cutter"]]
            continue

        if spec.kind == "declare":
            sid = values["id"]
            if sid in socket_ids:
                issues.append(
                    Issue(f"{path}.id", "op.socket_duplicate", f"{path}.id : le socket « {sid} » est déjà déclaré en params.ops[{socket_ids[sid]}].")
                )
            else:
                socket_ids[sid] = i
            try:
                socket_rotation(values["normal"], values["up"])
            except TerraloomError as e:
                issues.append(Issue(f"{path}.up", e.code, f"{path}.up : {e.message}"))
            out.ops.append((spec, values, path))
            continue

        refs_ok = True
        in_name = input_part(spec.name, values)
        if in_name is not None:
            refs_ok = check_ref(in_name, f"{path}.{'source' if spec.name == 'copy' else 'target'}", i) and refs_ok
        cutter = values.get("cutter") if spec.name == "boolean" else None
        if cutter is not None:
            if cutter == values["target"]:
                issues.append(Issue(f"{path}.cutter", "op.self_reference", f"{path}.cutter : une partie ne peut pas se couper elle-même."))
                refs_ok = False
            else:
                refs_ok = check_ref(cutter, f"{path}.cutter", i) and refs_ok
        new_id = values.get("id") if spec.kind == "create" else None
        if new_id is not None:
            if new_id in parts or new_id in consumed or new_id in unknown or creators.get(new_id, i) < i:
                issues.append(
                    Issue(
                        f"{path}.id",
                        "op.id_duplicate",
                        f"{path}.id : le nom « {new_id} » est déjà pris (params.ops[{creators.get(new_id, i)}]) ; chaque partie a un nom unique.",
                    )
                )
                unknown.add(new_id)
                continue
        if not refs_ok:
            if new_id is not None:
                unknown.add(new_id)
            continue
        precheck = spec.extra.get("precheck")
        try:
            if precheck is not None:
                precheck(values)
            if spec.count is None and spec.kind == "create":
                counts, closed = _scratch_counts(spec, values)
                part = _Part(counts, closed, i, "" if closed else f"surface ouverte créée par {spec.name}")
            elif spec.kind == "create":  # copy
                src = parts[in_name]  # type: ignore[index]
                part = _Part(src.counts, src.closed, i, src.open_reason)
            else:
                part = parts[in_name]  # type: ignore[index]
        except TerraloomError as e:
            issues.append(Issue(path, e.code, f"{path} : {e.message}"))
            if new_id is not None:
                unknown.add(new_id)
            continue

        if spec.name == "boolean":
            out.uses_blender = True
            for role, name in (("target", values["target"]), ("cutter", values["cutter"])):
                p = parts[name]
                if not p.closed:
                    issues.append(
                        Issue(
                            f"{path}.{role}",
                            "op.open_operand",
                            f"{path}.{role} : « {name} » n'est pas un solide fermé ({p.open_reason}) ; un booléen exact exige deux volumes fermés.",
                        )
                    )
            part.counts = None
            del parts[values["cutter"]]
            consumed[values["cutter"]] = i
            final_unknown = True
        elif spec.blender_only:
            out.uses_blender = True
            part.counts = None
            final_unknown = True
        elif spec.kind == "modify" and part.counts is not None and spec.count is not None:
            part.counts = spec.count(values, part.counts)

        if new_id is not None:
            parts[new_id] = part
            if len(parts) > MAX_PARTS:
                issues.append(Issue(path, "budget.parts", f"{path} : plus de {MAX_PARTS} parties vivantes ; fusionnez des formes avec array, mirror ou boolean."))
        if spec.kind == "create" and spec.name != "copy":
            mat = values["material"]
            if mat not in out.materials:
                out.materials.append(mat)

        if part.counts is not None:
            work += part.counts.triangles
        known = [p.counts for p in parts.values() if p.counts is not None]
        tris = sum(c.triangles for c in known)
        verts = sum(c.vertices for c in known)
        if not reported_budget:
            if tris > MAX_TRIANGLES:
                issues.append(
                    Issue(
                        path,
                        "budget.triangles",
                        f"{path} : le modèle atteint {tris} triangles après cette opération (plafond {MAX_TRIANGLES}) ; "
                        "réduisez segments, rings, levels ou count.",
                    )
                )
                reported_budget = True
            elif verts > MAX_VERTICES:
                issues.append(Issue(path, "budget.vertices", f"{path} : {verts} sommets après cette opération (plafond {MAX_VERTICES})."))
                reported_budget = True
            elif work > MAX_WORK_TRIANGLES:
                issues.append(
                    Issue(path, "budget.work", f"{path} : travail cumulé de {work} triangles (plafond {MAX_WORK_TRIANGLES}) ; simplifiez le programme.")
                )
                reported_budget = True
        out.ops.append((spec, values, path))

    # ---------- 3. bilan global
    if len(out.materials) > MAX_MATERIAL_SLOTS:
        issues.append(
            Issue(
                "params.ops",
                "budget.materials",
                f"params.ops : {len(out.materials)} classes PBR ({', '.join(out.materials)}) ; "
                f"un asset en a {MAX_MATERIAL_SLOTS} au plus (1 emplacement = 1 appel de dessin).",
            )
        )
    if len(socket_ids) > MAX_SOCKETS:
        issues.append(Issue("params.ops", "budget.sockets", f"params.ops : {len(socket_ids)} sockets (maximum {MAX_SOCKETS})."))
    if not parts and not unknown and not errors_only(issues):
        issues.append(Issue("params.ops", "program.no_geometry", "params.ops : le programme ne laisse aucune forme (tout a été consommé ou rien n'a été créé)."))
    for name, p in parts.items():
        if not p.closed:
            issues.append(
                Issue(
                    f"params.ops[{p.created_at}]",
                    "geometry.open_surface",
                    f"params.ops[{p.created_at}] : la partie « {name} » est une surface ouverte ({p.open_reason}) ; "
                    "la porte G1 comptera ses bords comme arêtes non variétés.",
                    "warning",
                )
            )
    if not errors_only(issues) and not final_unknown and all(p.counts is not None for p in parts.values()):
        total = Counts(0, 0, 0, 0)
        for p in parts.values():
            total = total.plus(p.counts)  # type: ignore[arg-type]
        out.final_counts = total
    if not out.ok:
        out.ops = []
    return out


def validate(params: Any) -> List[Issue]:
    return analyze(params).issues


# =====================================================================================
# exécution
# =====================================================================================


@dataclass
class BuildResult:
    mesh: Mesh
    #: classes PBR des emplacements, dans l'ordre des indices de ``mesh.mats``
    materials: List[str]
    sockets: List[Dict[str, Any]]
    parts: int
    ops_executed: int
    warnings: List[Issue]
    uses_blender: bool


def _live_budget(ctx: ExecContext, path: str) -> int:
    tris = 0
    verts = 0
    for m in ctx.parts.values():
        tris += m.triangle_count
        verts += len(m.verts)
    if tris > MAX_TRIANGLES:
        raise BudgetExceeded(f"{path} : {tris} triangles après cette opération (plafond {MAX_TRIANGLES}).", path=path, code="budget.triangles")
    if verts > MAX_VERTICES:
        raise BudgetExceeded(f"{path} : {verts} sommets après cette opération (plafond {MAX_VERTICES}).", path=path, code="budget.vertices")
    return tris


def build(params: Any, seed: int, backend: Any) -> BuildResult:
    """Valide puis exécute le programme. Lève ProgramInvalid, TerraloomError (chemin renseigné)."""
    analysis = analyze(params)
    if not analysis.ok:
        raise ProgramInvalid(analysis.issues)
    ctx = ExecContext(seed, backend, analysis.materials)
    work = 0
    for i, (spec, values, path) in enumerate(analysis.ops):
        ctx.op_index = i
        ctx.path = path
        try:
            spec.execute(values, ctx)  # type: ignore[misc]
        except TerraloomError as e:
            if e.path == "params":
                e.path = path
                e.message = f"{path} : {e.message}"
                e.args = (e.message,)
            raise
        if spec.kind != "declare":
            touched = values.get("id") if spec.kind == "create" else values.get("target")
            if isinstance(touched, str) and touched in ctx.parts:
                work += ctx.part(touched).triangle_count
            _live_budget(ctx, path)
            if work > MAX_WORK_TRIANGLES:
                raise BudgetExceeded(f"{path} : travail cumulé de {work} triangles (plafond {MAX_WORK_TRIANGLES}).", path=path, code="budget.work")
    mesh = Mesh.join(ctx.parts.values())
    # emplacements réellement utilisés, dans l'ordre de première apparition du programme
    used = sorted(set(mesh.mats))
    remap = {old: new for new, old in enumerate(used)}
    mesh.mats = [remap[m] for m in mesh.mats]
    materials = [ctx.materials[m] for m in used]
    warnings = [i for i in analysis.issues if i.severity != "error"]
    degenerate = sum(1 for k in range(len(mesh.faces)) if mesh.face_area(k) <= 1e-12)
    if degenerate:
        warnings.append(
            Issue("params.ops", "geometry.degenerate_faces", f"{degenerate} face(s) d'aire nulle après le noyau Blender ; la normalisation les supprimera.", "warning")
        )
    return BuildResult(mesh, materials, list(ctx.sockets), len(ctx.parts), len(analysis.ops), warnings, analysis.uses_blender)


# =====================================================================================
# schéma et documentation
# =====================================================================================


def params_schema() -> Dict[str, Any]:
    """JSON Schema (draft 2020-12, mots-clés portables) des paramètres du générateur."""
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": "core.shape_program v1",
        "description": (
            "Programme de formes : opérations exécutées dans l'ordre. Repère de l'asset : mètres, +Y en haut, "
            "façade principale vers -Z, base posée en Y = 0 (la normalisation recentre de toute façon le pivot)."
        ),
        "type": "object",
        "additionalProperties": False,
        "required": ["ops"],
        "properties": {
            "ops": {
                "type": "array",
                "minItems": 1,
                "maxItems": MAX_OPS,
                "items": {"anyOf": [OPS[name].json_schema() for name in OP_NAMES]},
            }
        },
    }


def reference_text() -> str:
    """Aide-mémoire compact de toutes les opérations (pour le prompt du contributeur)."""
    common = [f.name for f in PLACEMENT_FIELDS]
    common_lines = OPS["box"].describe().split("\n")[1:]
    common_lines = [ln.strip() for ln in common_lines if ln.strip().split(" ", 1)[0].rstrip("?") in common]
    lines = [
        "Programme de formes core.shape_program v1 — {\"ops\": [ … ]}, au plus %d opérations exécutées dans l'ordre." % MAX_OPS,
        "Repère : mètres, +Y en haut, façade principale vers -Z, base posée en Y = 0.",
        "Une création nomme une partie (id) ; une modification agit sur « target » ; boolean consomme « cutter » ; "
        "l'asset est la réunion de toutes les parties restantes.",
        "Matériaux : « material » = classe PBR (ex. wood.planks), %d classes au plus par asset. "
        "[Blender] = opération exécutée par Blender." % MAX_MATERIAL_SLOTS,
        "",
        "Champs communs à toute création de forme (box … tube) :",
    ]
    lines.extend("    " + ln for ln in common_lines)
    lines.append("")
    lines.append("Opérations (« ? » = facultatif, suivi de sa valeur par défaut) :")
    for name in OP_NAMES:
        spec = OPS[name]
        placed = all(f in spec.fields for f in PLACEMENT_FIELDS)
        lines.append("- " + spec.describe(skip=common if placed else ()))
    return "\n".join(lines)


__all__ = [
    "GENERATOR_ID",
    "GENERATOR_VERSION",
    "Analysis",
    "BuildResult",
    "analyze",
    "build",
    "params_schema",
    "reference_text",
    "validate",
]
