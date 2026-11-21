"""Opérations exécutées par le noyau Blender : biseau et booléen exact.

Leur résultat dépend de l'arithmétique de Blender (déterminisme « metric » du générateur) ;
l'interpréteur les délègue au noyau reçu dans le contexte (``ctx.backend``). Hors de
Blender, le noyau pur lève ``BlenderRequired`` : la recette reste VALIDABLE partout, mais
ne se construit que dans Blender.
"""

from __future__ import annotations

from typing import Any, Dict, List

from .context import ExecContext
from .core import BlenderRequired
from .mesh import Mesh
from .schema import Enum, Field, Number, OpSpec, PartName


class PureBackend:
    """Noyau sans Blender : toutes les opérations pures, aucune opération Blender."""

    name = "pure"

    def bevel(self, mesh: Mesh, width: float, segments: int, angle_deg: float) -> Mesh:
        raise BlenderRequired("bevel n'est exécutable que dans Blender (noyau bmesh).", code="op.requires_blender")

    def boolean(self, target: Mesh, cutter: Mesh, operation: str, material_count: int) -> Mesh:
        raise BlenderRequired("boolean n'est exécutable que dans Blender (solveur exact).", code="op.requires_blender")


def exec_bevel(values: Dict[str, Any], ctx: ExecContext) -> None:
    t = values["target"]
    ctx.replace(t, ctx.backend.bevel(ctx.part(t), values["width"], values["segments"], values["angleDeg"]))


def exec_boolean(values: Dict[str, Any], ctx: ExecContext) -> None:
    t, c = values["target"], values["cutter"]
    result = ctx.backend.boolean(ctx.part(t), ctx.part(c), values["operation"], len(ctx.materials))
    ctx.replace(t, result)
    ctx.remove(c)


BLENDER_OPS: List[OpSpec] = [
    OpSpec(
        "bevel",
        "modify",
        "biseaute (arrondit) les arêtes vives de la partie dont l'angle entre faces dépasse angleDeg",
        [
            Field("target", PartName(), "partie à biseauter"),
            Field("width", Number(0.0, 1.0, exclusive_min=True), "largeur du biseau en m (bornée automatiquement pour éviter les recouvrements)"),
            Field("segments", Number(1, 6, integer=True), "segments du biseau (1 = chanfrein plat)", 2),
            Field("angleDeg", Number(1.0, 180.0), "seules les arêtes plus vives que cet angle sont biseautées", 30.0),
        ],
        blender_only=True,
        execute=exec_bevel,
    ),
    OpSpec(
        "boolean",
        "modify",
        "booléen exact entre deux solides fermés ; la partie cutter est CONSOMMÉE (elle disparaît) ; les faces de coupe prennent le matériau du cutter",
        [
            Field("target", PartName(), "partie modifiée"),
            Field("cutter", PartName(), "partie outil, consommée par l'opération"),
            Field("operation", Enum(("difference", "union", "intersect")), "difference = creuser, union = fusionner, intersect = garder le commun", "difference"),
        ],
        blender_only=True,
        execute=exec_boolean,
    ),
]
