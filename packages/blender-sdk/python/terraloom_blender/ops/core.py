"""Vocabulaire commun de l'interpréteur : problèmes signalés, erreurs typées, limites.

Aucune dépendance (ni Blender, ni pip) : ce module est importé partout, y compris par
les tests unitaires lancés avec ``python -m unittest`` hors de Blender.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Sequence

# =====================================================================================
# limites (le « budget d'opérations » d'un programme de formes)
# =====================================================================================

#: Nombre maximal d'opérations par programme (= ``maxItems`` du générateur des contrats).
MAX_OPS = 64
#: Nombre maximal de parties vivantes simultanément.
MAX_PARTS = 48
#: Plafond dur de triangles du maillage final ET de tout état intermédiaire.
#: Supérieur au plus gros budget de catégorie (landmark : 120 000) ; la porte G1 (C9)
#: applique ensuite le budget de la catégorie de l'asset.
MAX_TRIANGLES = 200_000
#: Plafond dur de sommets de tout état intermédiaire.
MAX_VERTICES = 200_000
#: Travail cumulé (somme des triangles produits par chaque opération) : borne le temps
#: d'exécution d'un programme pathologique qui resterait sous MAX_TRIANGLES à chaque pas.
MAX_WORK_TRIANGLES = 2_000_000
#: Emplacements matériau maximum (= ``ASSET_STANDARD.maxMaterialSlots`` des contrats).
MAX_MATERIAL_SLOTS = 4
#: Sockets déclarés maximum.
MAX_SOCKETS = 32
#: Coordonnée absolue maximale (m) d'une position, d'un point de profil ou de chemin.
MAX_COORD_M = 1000.0
#: Dimension maximale (m) d'une primitive.
MAX_SIZE_M = 500.0
#: Dimension minimale (m) d'une primitive (1 mm).
MIN_SIZE_M = 0.001
#: Segments maximum d'une primitive de révolution.
MAX_SEGMENTS = 128
#: Points maximum d'un profil ou d'un chemin.
MAX_POINTS = 256
#: Nombre maximal de problèmes rapportés (les suivants sont résumés en un seul).
MAX_ISSUES = 50

LIMITS: Dict[str, float] = {
    "maxOps": MAX_OPS,
    "maxParts": MAX_PARTS,
    "maxTriangles": MAX_TRIANGLES,
    "maxVertices": MAX_VERTICES,
    "maxWorkTriangles": MAX_WORK_TRIANGLES,
    "maxMaterialSlots": MAX_MATERIAL_SLOTS,
    "maxSockets": MAX_SOCKETS,
    "maxCoordM": MAX_COORD_M,
    "maxSizeM": MAX_SIZE_M,
    "minSizeM": MIN_SIZE_M,
    "maxSegments": MAX_SEGMENTS,
    "maxPoints": MAX_POINTS,
}


# =====================================================================================
# problèmes
# =====================================================================================


@dataclass(frozen=True)
class Issue:
    """Problème lisible, au format de ``ContractIssue`` des contrats (+ gravité).

    ``path`` suit la notation des contrats : ``params.ops[3].size[1]``.
    """

    path: str
    code: str
    message: str
    severity: str = "error"  # "error" | "warning"

    def to_json(self) -> Dict[str, str]:
        return {"path": self.path, "code": self.code, "message": self.message, "severity": self.severity}


def errors_only(issues: Sequence[Issue]) -> List[Issue]:
    return [i for i in issues if i.severity == "error"]


def cap_issues(issues: List[Issue]) -> List[Issue]:
    """Borne la liste à MAX_ISSUES (les erreurs d'abord, ordre stable)."""
    ordered = [i for i in issues if i.severity == "error"] + [i for i in issues if i.severity != "error"]
    if len(ordered) <= MAX_ISSUES:
        return ordered
    rest = len(ordered) - (MAX_ISSUES - 1)
    return ordered[: MAX_ISSUES - 1] + [
        Issue("params", "issues.truncated", f"{rest} autres problèmes non affichés : corrigez d'abord ceux-ci.")
    ]


# =====================================================================================
# erreurs typées
# =====================================================================================


class TerraloomError(Exception):
    """Racine des erreurs de l'interpréteur (jamais une exception Python brute vers l'appelant)."""

    code = "error"

    def __init__(self, message: str, path: str = "params", code: str = "") -> None:
        super().__init__(message)
        self.message = message
        self.path = path
        if code:
            self.code = code

    def to_issue(self) -> Issue:
        return Issue(self.path, self.code, self.message)


class ProgramInvalid(TerraloomError):
    """La recette ou ses paramètres sont refusés AVANT toute exécution (porte G0 locale)."""

    code = "program.invalid"

    def __init__(self, issues: Sequence[Issue]) -> None:
        errs = errors_only(issues)
        first = errs[0].message if errs else "programme invalide"
        super().__init__(first)
        self.issues = list(issues)


class GeometryError(TerraloomError):
    """Une donnée géométrique est inconstructible (profil auto-intersecté, coude trop serré…)."""

    code = "geometry.invalid"


class BudgetExceeded(TerraloomError):
    """Le budget de triangles, de sommets ou de travail est dépassé pendant l'exécution."""

    code = "budget.exceeded"


class BlenderRequired(TerraloomError):
    """Opération qui n'existe que dans le noyau Blender (biseau, booléen exact)."""

    code = "op.requires_blender"


class BackendError(TerraloomError):
    """Le noyau Blender a échoué ou ne propose pas la fonction attendue."""

    code = "backend.failed"
