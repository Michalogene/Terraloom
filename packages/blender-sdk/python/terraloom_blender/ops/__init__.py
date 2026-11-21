"""Opérations sûres du programme de formes (``core.shape_program``).

Table FIGÉE : le nom d'opération d'une recette n'est qu'une clé de ce dictionnaire. Aucune
opération ne lit de fichier, n'importe de module ou n'évalue de texte venant de la recette.
"""

from __future__ import annotations

from typing import Dict, List

from .blender_ops import BLENDER_OPS, PureBackend
from .modifiers import MODIFIER_OPS
from .primitives import PRIMITIVE_OPS
from .profiles import PROFILE_OPS
from .schema import OpSpec
from .sockets import SOCKET_OPS

_ALL: List[OpSpec] = PRIMITIVE_OPS + PROFILE_OPS + MODIFIER_OPS + BLENDER_OPS + SOCKET_OPS

#: Opérations par nom, dans l'ordre de la documentation.
OPS: Dict[str, OpSpec] = {spec.name: spec for spec in _ALL}
OP_NAMES = tuple(OPS)

if len(OPS) != len(_ALL):  # pragma: no cover - garde-fou de développement
    raise RuntimeError("nom d'opération en double dans la table des opérations")

__all__ = ["OPS", "OP_NAMES", "OpSpec", "PureBackend"]
