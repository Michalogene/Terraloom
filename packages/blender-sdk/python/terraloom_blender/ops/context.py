"""Contexte d'exécution d'un programme de formes."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence

from .mesh import Mesh


class ExecContext:
    """État mutable pendant l'exécution : parties vivantes, sockets déclarés, noyau.

    ``parts`` conserve l'ordre de création (dict Python ordonné) : le maillage final est la
    concaténation des parties vivantes dans cet ordre, donc indépendant de toute table de
    hachage.
    """

    def __init__(self, seed: int, backend: Any, materials: Sequence[str]) -> None:
        self.seed = int(seed)
        self.backend = backend
        self.materials: List[str] = list(materials)
        self.parts: Dict[str, Mesh] = {}
        self.sockets: List[Dict[str, Any]] = []
        #: index de l'opération en cours et son chemin (``params.ops[i]``), pour les erreurs
        self.op_index = 0
        self.path = "params.ops"
        #: nombre de déplacements déjà appliqués par partie (sous-graines stables)
        self.displacements: Dict[str, int] = {}

    def material_index(self, pbr_class: str) -> int:
        try:
            return self.materials.index(pbr_class)
        except ValueError:
            self.materials.append(pbr_class)
            return len(self.materials) - 1

    def part(self, name: str) -> Mesh:
        return self.parts[name]

    def replace(self, name: str, mesh: Mesh) -> None:
        """Remplace une partie en gardant sa place dans l'ordre de création."""
        self.parts[name] = mesh

    def add(self, name: str, mesh: Mesh) -> None:
        self.parts[name] = mesh

    def remove(self, name: str) -> Optional[Mesh]:
        return self.parts.pop(name, None)
