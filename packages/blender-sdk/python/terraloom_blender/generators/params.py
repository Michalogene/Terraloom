"""Paramètres numériques des générateurs paramétriques (niveau A d'ARCHITECTURE.md §2.1).

Un générateur de niveau A déclare une TABLE figée de paramètres (nom, bornes, valeur par
défaut, explication). La table donne à la fois :
  - le JSON Schema publié dans ``GeneratorSpec.paramsSchema`` (mots-clés portables, aucun
    champ obligatoire : chaque paramètre a une valeur par défaut) ;
  - le contrôle des paramètres d'une recette, avec les mêmes messages que le programme de
    formes (chemin exact ``params.<nom>``, valeur reçue, suggestion pour un nom mal orthographié) ;
  - l'aide-mémoire destiné au prompt du contributeur.

Aucun nom venant de la recette n'est utilisé autrement que comme clé de cette table.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Sequence, Tuple

from ..ops.core import Issue
from ..ops.schema import INVALID, Number, did_you_mean, fmt_num, show


@dataclass(frozen=True)
class Param:
    name: str
    minimum: float
    maximum: float
    default: float
    doc: str
    integer: bool = False

    @property
    def field(self) -> Number:
        return Number(self.minimum, self.maximum, integer=self.integer)

    def json_schema(self) -> Dict[str, Any]:
        s = self.field.json_schema()
        s["default"] = int(self.default) if self.integer else float(self.default)
        s["description"] = self.doc
        return s


def params_schema(title: str, description: str, table: Sequence[Param]) -> Dict[str, Any]:
    """JSON Schema (draft 2020-12, mots-clés portables) d'une table de paramètres."""
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": title,
        "description": description,
        "type": "object",
        "additionalProperties": False,
        "properties": {p.name: p.json_schema() for p in table},
    }


def read_params(params: Any, table: Sequence[Param]) -> Tuple[Dict[str, Any], List[Issue]]:
    """Contrôle les paramètres et complète les absents par leur valeur par défaut.

    Renvoie (valeurs, problèmes) ; les valeurs ne sont utilisables que s'il n'y a aucun problème.
    """
    issues: List[Issue] = []
    if not isinstance(params, dict):
        issues.append(Issue("params", "field.type", f"params : objet de paramètres attendu (reçu : {show(params)})."))
        return {}, issues
    names = [p.name for p in table]
    for key in params:
        if key not in names:
            issues.append(
                Issue(
                    f"params.{key}",
                    "field.unknown",
                    f"params.{key} : paramètre inconnu.{did_you_mean(str(key), names)} Paramètres : {', '.join(names)}.",
                )
            )
    values: Dict[str, Any] = {}
    for p in table:
        if p.name not in params:
            values[p.name] = int(p.default) if p.integer else float(p.default)
            continue
        v = p.field.check(params[p.name], f"params.{p.name}", issues)
        if v is not INVALID:
            values[p.name] = v
    return values, issues


def reference_lines(table: Sequence[Param]) -> List[str]:
    """Une ligne par paramètre : « - nom : nombre de a à b (défaut d) — explication »."""
    out = []
    for p in table:
        out.append(f"- {p.name} : {p.field.describe()} (défaut {fmt_num(p.default)}) — {p.doc}")
    return out


__all__ = ["Param", "params_schema", "read_params", "reference_lines"]
