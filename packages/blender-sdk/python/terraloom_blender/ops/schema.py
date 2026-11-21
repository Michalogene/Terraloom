"""Description typée des opérations : UNE source de vérité pour trois usages.

1. la validation champ par champ (messages en français, chemin exact, suggestion de
   correction) ;
2. le JSON Schema (draft 2020-12, sous-ensemble portable) donné au LLM du contributeur ;
3. la documentation compacte de chaque opération (prompt du CLI, C17).

Rien ici n'évalue du code : une valeur de la recette n'est jamais utilisée comme nom de
module, d'attribut ou de fonction ; elle est seulement comparée à des tables figées.
"""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from .core import MAX_COORD_M, MAX_SIZE_M, MIN_SIZE_M, Issue

#: Même expression que ``SlugSchema`` des contrats.
SLUG_RE = re.compile(r"^[a-z0-9]+(?:[._-][a-z0-9]+)*$")
SLUG_PATTERN = SLUG_RE.pattern


class _Invalid:
    __slots__ = ()

    def __repr__(self) -> str:  # pragma: no cover - diagnostic
        return "INVALID"


INVALID: Any = _Invalid()


# =====================================================================================
# utilitaires de message
# =====================================================================================


def show(value: Any, limit: int = 60) -> str:
    """Rendu court et lisible d'une valeur JSON reçue."""
    try:
        text = json.dumps(value, ensure_ascii=False, allow_nan=True)
    except (TypeError, ValueError):
        text = repr(value)
    return text if len(text) <= limit else text[: limit - 1] + "…"


def fmt_num(x: float) -> str:
    if isinstance(x, int) or (isinstance(x, float) and x.is_integer() and abs(x) < 1e15):
        return str(int(x))
    return repr(float(x))


def levenshtein(a: str, b: str) -> int:
    if a == b:
        return 0
    if not a or not b:
        return max(len(a), len(b))
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def suggest(word: str, candidates: Sequence[str]) -> Optional[str]:
    """Candidat le plus proche (casse ignorée), ou None s'il n'y en a pas de plausible."""
    w = word.lower()
    best: Optional[str] = None
    best_d = 10 ** 9
    for c in candidates:
        cl = c.lower()
        if cl == w:
            return c
        d = levenshtein(w, cl)
        if d < best_d or (d == best_d and best is not None and c < best):
            best, best_d = c, d
    if best is None:
        return None
    if best_d <= max(1, len(word) // 3):
        return best
    for c in candidates:
        if len(w) >= 3 and (c.lower().startswith(w) or w.startswith(c.lower())):
            return c
    return None


def did_you_mean(word: str, candidates: Sequence[str]) -> str:
    s = suggest(word, candidates)
    return f" Vouliez-vous dire « {s} » ?" if s else ""


def is_number(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


# =====================================================================================
# types de champ
# =====================================================================================


class FieldType:
    """Un type de champ : contrôle + normalisation, JSON Schema, description."""

    def check(self, value: Any, path: str, issues: List[Issue]) -> Any:  # pragma: no cover - abstrait
        raise NotImplementedError

    def json_schema(self) -> Dict[str, Any]:  # pragma: no cover - abstrait
        raise NotImplementedError

    def describe(self) -> str:  # pragma: no cover - abstrait
        raise NotImplementedError


def _range_text(minimum: Optional[float], maximum: Optional[float], exclusive_min: bool) -> str:
    lo = None if minimum is None else (f"> {fmt_num(minimum)}" if exclusive_min else f"≥ {fmt_num(minimum)}")
    hi = None if maximum is None else f"≤ {fmt_num(maximum)}"
    if lo and hi:
        return f"{lo} et {hi}"
    return lo or hi or ""


class Number(FieldType):
    def __init__(
        self,
        minimum: Optional[float] = None,
        maximum: Optional[float] = None,
        *,
        exclusive_min: bool = False,
        integer: bool = False,
    ) -> None:
        self.minimum = minimum
        self.maximum = maximum
        self.exclusive_min = exclusive_min
        self.integer = integer

    def check(self, value: Any, path: str, issues: List[Issue]) -> Any:
        if not is_number(value) or not math.isfinite(float(value)):
            what = "entier" if self.integer else "nombre"
            issues.append(Issue(path, "field.type", f"{path} : {what} attendu (reçu : {show(value)})."))
            return INVALID
        if self.integer:
            if isinstance(value, float) and not value.is_integer():
                issues.append(Issue(path, "field.type", f"{path} : entier attendu (reçu : {show(value)})."))
                return INVALID
            value = int(value)
        else:
            value = float(value)
        lo_bad = self.minimum is not None and (value <= self.minimum if self.exclusive_min else value < self.minimum)
        hi_bad = self.maximum is not None and value > self.maximum
        if lo_bad or hi_bad:
            issues.append(
                Issue(
                    path,
                    "field.range",
                    f"{path} : doit être {_range_text(self.minimum, self.maximum, self.exclusive_min)} (reçu : {show(value)}).",
                )
            )
            return INVALID
        return value

    def json_schema(self) -> Dict[str, Any]:
        s: Dict[str, Any] = {"type": "integer" if self.integer else "number"}
        if self.minimum is not None:
            s["exclusiveMinimum" if self.exclusive_min else "minimum"] = self.minimum
        if self.maximum is not None:
            s["maximum"] = self.maximum
        return s

    def describe(self) -> str:
        base = "entier" if self.integer else "nombre"
        r = _range_text(self.minimum, self.maximum, self.exclusive_min)
        return f"{base} {r}".strip()


class Boolean(FieldType):
    def check(self, value: Any, path: str, issues: List[Issue]) -> Any:
        if not isinstance(value, bool):
            issues.append(Issue(path, "field.type", f"{path} : booléen true/false attendu (reçu : {show(value)})."))
            return INVALID
        return value

    def json_schema(self) -> Dict[str, Any]:
        return {"type": "boolean"}

    def describe(self) -> str:
        return "booléen"


class Enum(FieldType):
    def __init__(self, values: Sequence[str]) -> None:
        self.values = tuple(values)

    def check(self, value: Any, path: str, issues: List[Issue]) -> Any:
        if not isinstance(value, str) or value not in self.values:
            hint = did_you_mean(value, self.values) if isinstance(value, str) else ""
            allowed = ", ".join(f"« {v} »" for v in self.values)
            issues.append(
                Issue(path, "field.enum", f"{path} : valeur parmi {allowed} attendue (reçu : {show(value)}).{hint}")
            )
            return INVALID
        return value

    def json_schema(self) -> Dict[str, Any]:
        return {"type": "string", "enum": list(self.values)}

    def describe(self) -> str:
        return " | ".join(f'"{v}"' for v in self.values)


class Slug(FieldType):
    """Identifiant au format des contrats (minuscules, chiffres, séparateurs . _ -)."""

    def __init__(
        self,
        max_length: int = 96,
        what: str = "identifiant",
        examples: str = "« wood.planks », « leg_front »",
        min_length: int = 2,
    ) -> None:
        self.max_length = max_length
        self.min_length = min_length
        self.what = what
        self.examples = examples

    def check(self, value: Any, path: str, issues: List[Issue]) -> Any:
        if not isinstance(value, str):
            issues.append(Issue(path, "field.type", f"{path} : {self.what} (chaîne) attendu (reçu : {show(value)})."))
            return INVALID
        if not (self.min_length <= len(value) <= self.max_length) or not SLUG_RE.match(value):
            issues.append(
                Issue(
                    path,
                    "field.slug",
                    f"{path} : {self.what} invalide {show(value)} — {self.min_length} à {self.max_length} caractères, "
                    f"minuscules, chiffres et séparateurs . _ - (ex. {self.examples}).",
                )
            )
            return INVALID
        return value

    def json_schema(self) -> Dict[str, Any]:
        return {"type": "string", "minLength": self.min_length, "maxLength": self.max_length, "pattern": SLUG_PATTERN}

    def describe(self) -> str:
        return f"{self.what} (slug)"


def PartName() -> Slug:
    """Nom de partie : interne au programme, donc 1 caractère suffit (« a », « leg_fl »)."""
    return Slug(48, "nom de partie", "« seat », « leg_front »", min_length=1)


class Vec(FieldType):
    """Vecteur de ``n`` nombres bornés ; ``nonzero_vector`` refuse le vecteur nul."""

    def __init__(
        self,
        n: int = 3,
        minimum: float = -MAX_COORD_M,
        maximum: float = MAX_COORD_M,
        *,
        nonzero_vector: bool = False,
        what: str = "vecteur",
        labels: Sequence[str] = ("x", "y", "z"),
    ) -> None:
        self.n = n
        self.minimum = minimum
        self.maximum = maximum
        self.nonzero_vector = nonzero_vector
        self.what = what
        self.labels = tuple(labels)[:n] if len(labels) >= n else tuple(str(i) for i in range(n))

    def check(self, value: Any, path: str, issues: List[Issue]) -> Any:
        if not isinstance(value, list) or len(value) != self.n:
            issues.append(
                Issue(path, "field.type", f"{path} : {self.what} de {self.n} nombres [x, y, z] attendu (reçu : {show(value)}).")
                if self.n == 3
                else Issue(path, "field.type", f"{path} : tableau de {self.n} nombres attendu (reçu : {show(value)}).")
            )
            return INVALID
        out = []
        ok = True
        for i, c in enumerate(value):
            p = f"{path}[{i}]"
            if not is_number(c) or not math.isfinite(float(c)):
                issues.append(Issue(p, "field.type", f"{p} : nombre attendu (reçu : {show(c)})."))
                ok = False
                continue
            c = float(c)
            if c < self.minimum or c > self.maximum:
                issues.append(
                    Issue(p, "field.range", f"{p} : doit être {_range_text(self.minimum, self.maximum, False)} (reçu : {show(c)}).")
                )
                ok = False
                continue
            out.append(c)
        if not ok:
            return INVALID
        if self.nonzero_vector and all(c == 0.0 for c in out):
            issues.append(Issue(path, "field.range", f"{path} : le vecteur nul n'a pas de direction."))
            return INVALID
        return tuple(out)

    def json_schema(self) -> Dict[str, Any]:
        return {
            "type": "array",
            "minItems": self.n,
            "maxItems": self.n,
            "items": {"type": "number", "minimum": self.minimum, "maximum": self.maximum},
        }

    def describe(self) -> str:
        return f"[{', '.join(self.labels)}]"


class PositiveVec(Vec):
    """Dimensions strictement positives, dans [MIN_SIZE_M, MAX_SIZE_M]."""

    def __init__(
        self,
        n: int = 3,
        minimum: float = MIN_SIZE_M,
        maximum: float = MAX_SIZE_M,
        what: str = "dimensions",
        labels: Sequence[str] = ("x", "y", "z"),
    ) -> None:
        super().__init__(n, minimum, maximum, what=what, labels=labels)

    def describe(self) -> str:
        return f"[{', '.join(self.labels)}], chacun de {fmt_num(self.minimum)} à {fmt_num(self.maximum)}"


class ScaleField(FieldType):
    """Échelle : un nombre (uniforme) ou [sx, sy, sz] ; composantes non nulles (négatif = miroir)."""

    LIMIT = 1000.0
    MIN_ABS = 0.001

    def check(self, value: Any, path: str, issues: List[Issue]) -> Any:
        comps: List[Any]
        if is_number(value):
            comps = [value, value, value]
            paths = [path, path, path]
        elif isinstance(value, list) and len(value) == 3:
            comps = list(value)
            paths = [f"{path}[{i}]" for i in range(3)]
        else:
            issues.append(Issue(path, "field.type", f"{path} : nombre ou [sx, sy, sz] attendu (reçu : {show(value)})."))
            return INVALID
        out = []
        for c, p in zip(comps, paths):
            if not is_number(c) or not math.isfinite(float(c)):
                issues.append(Issue(p, "field.type", f"{p} : nombre attendu (reçu : {show(c)})."))
                return INVALID
            c = float(c)
            if not (self.MIN_ABS <= abs(c) <= self.LIMIT):
                issues.append(
                    Issue(
                        p,
                        "field.range",
                        f"{p} : |échelle| doit être comprise entre {fmt_num(self.MIN_ABS)} et {fmt_num(self.LIMIT)} (reçu : {show(c)}).",
                    )
                )
                return INVALID
            out.append(c)
        return tuple(out)

    def json_schema(self) -> Dict[str, Any]:
        comp = {"type": "number", "minimum": -self.LIMIT, "maximum": self.LIMIT}
        return {"anyOf": [comp, {"type": "array", "minItems": 3, "maxItems": 3, "items": comp}]}

    def describe(self) -> str:
        return "nombre ou [sx, sy, sz] (négatif = miroir)"


class Points(FieldType):
    """Liste de points de dimension ``dim`` (profil 2D, chemin 3D)."""

    def __init__(self, dim: int, min_items: int, max_items: int, minimum: float = -MAX_COORD_M, maximum: float = MAX_COORD_M, what: str = "points") -> None:
        self.dim = dim
        self.min_items = min_items
        self.max_items = max_items
        self.minimum = minimum
        self.maximum = maximum
        self.what = what

    def check(self, value: Any, path: str, issues: List[Issue]) -> Any:
        if not isinstance(value, list):
            issues.append(Issue(path, "field.type", f"{path} : tableau de {self.what} attendu (reçu : {show(value)})."))
            return INVALID
        if not (self.min_items <= len(value) <= self.max_items):
            issues.append(
                Issue(
                    path,
                    "field.count",
                    f"{path} : entre {self.min_items} et {self.max_items} {self.what} attendus (reçu : {len(value)}).",
                )
            )
            return INVALID
        inner = Vec(self.dim, self.minimum, self.maximum, what="point")
        out = []
        ok = True
        for i, p in enumerate(value):
            v = inner.check(p, f"{path}[{i}]", issues)
            if v is INVALID:
                ok = False
            else:
                out.append(v)
        return tuple(out) if ok else INVALID

    def json_schema(self) -> Dict[str, Any]:
        return {
            "type": "array",
            "minItems": self.min_items,
            "maxItems": self.max_items,
            "items": Vec(self.dim, self.minimum, self.maximum).json_schema(),
        }

    def describe(self) -> str:
        coords = "[x, y]" if self.dim == 2 else "[x, y, z]"
        return f"{self.min_items} à {self.max_items} {self.what} {coords}"


class JsonPayload(FieldType):
    """Objet JSON libre mais borné (charge utile d'un socket) : profondeur, taille, nombres finis."""

    MAX_DEPTH = 4
    MAX_KEYS = 32
    MAX_ARRAY = 32
    MAX_STRING = 256
    MAX_BYTES = 2048

    def check(self, value: Any, path: str, issues: List[Issue]) -> Any:
        if value is None:
            return None
        if not isinstance(value, dict):
            issues.append(Issue(path, "field.type", f"{path} : objet JSON ou null attendu (reçu : {show(value)})."))
            return INVALID
        problem = self._walk(value, path, 1)
        if problem:
            issues.append(Issue(problem[0], "field.payload", problem[1]))
            return INVALID
        if len(json.dumps(value, ensure_ascii=False, sort_keys=True)) > self.MAX_BYTES:
            issues.append(Issue(path, "field.payload", f"{path} : charge utile trop volumineuse (> {self.MAX_BYTES} caractères)."))
            return INVALID
        return json.loads(json.dumps(value, sort_keys=True))  # copie profonde canonique

    def _walk(self, v: Any, path: str, depth: int) -> Optional[Tuple[str, str]]:
        if depth > self.MAX_DEPTH:
            return (path, f"{path} : imbrication trop profonde (> {self.MAX_DEPTH} niveaux).")
        if isinstance(v, dict):
            if len(v) > self.MAX_KEYS:
                return (path, f"{path} : trop de clés (> {self.MAX_KEYS}).")
            for k, c in v.items():
                if not isinstance(k, str) or not (1 <= len(k) <= 64):
                    return (path, f"{path} : clé invalide {show(k)} (1 à 64 caractères).")
                r = self._walk(c, f"{path}.{k}", depth + 1)
                if r:
                    return r
            return None
        if isinstance(v, list):
            if len(v) > self.MAX_ARRAY:
                return (path, f"{path} : tableau trop long (> {self.MAX_ARRAY}).")
            for i, c in enumerate(v):
                r = self._walk(c, f"{path}[{i}]", depth + 1)
                if r:
                    return r
            return None
        if isinstance(v, str):
            return None if len(v) <= self.MAX_STRING else (path, f"{path} : chaîne trop longue (> {self.MAX_STRING}).")
        if isinstance(v, bool) or v is None:
            return None
        if is_number(v):
            return None if math.isfinite(float(v)) else (path, f"{path} : nombre non fini.")
        return (path, f"{path} : valeur JSON inattendue {show(v)}.")

    def json_schema(self) -> Dict[str, Any]:
        return {"anyOf": [{"type": "object"}, {"type": "null"}]}

    def describe(self) -> str:
        return "objet JSON ou null"


# =====================================================================================
# champs et spécifications d'opération
# =====================================================================================

_REQUIRED = object()


@dataclass(frozen=True)
class Field:
    name: str
    type: FieldType
    doc: str
    default: Any = _REQUIRED

    @property
    def required(self) -> bool:
        return self.default is _REQUIRED


@dataclass
class OpSpec:
    """Une opération du programme de formes.

    kind :
      - ``create`` : crée une nouvelle partie ``id`` ;
      - ``modify`` : transforme la partie ``target`` (ou ``source`` pour ``copy``) ;
      - ``declare`` : n'agit pas sur la géométrie (socket).
    """

    name: str
    kind: str
    doc: str
    fields: List[Field]
    blender_only: bool = False
    #: (valeurs, contexte) -> Mesh ou None ; branché par le module qui implémente l'opération.
    execute: Optional[Callable[..., Any]] = None
    #: estimation exacte des effectifs, branchée par le module ; None = inconnue (noyau Blender).
    count: Optional[Callable[..., Any]] = None
    extra: Dict[str, Any] = field(default_factory=dict)

    def field_names(self) -> List[str]:
        return [f.name for f in self.fields]

    def validate(self, raw: Dict[str, Any], path: str) -> Tuple[Optional[Dict[str, Any]], List[Issue]]:
        """Contrôle champ par champ ; renvoie les valeurs normalisées (défauts compris) ou None."""
        issues: List[Issue] = []
        names = ["op"] + self.field_names()
        for key in raw:
            if key not in names:
                issues.append(
                    Issue(
                        f"{path}.{key}",
                        "field.unknown",
                        f"{path}.{key} : champ inconnu pour l'opération « {self.name} ».{did_you_mean(key, names)}"
                        f" Champs admis : {', '.join(names[1:])}.",
                    )
                )
        values: Dict[str, Any] = {}
        ok = not issues
        for f in self.fields:
            p = f"{path}.{f.name}"
            if f.name not in raw:
                if f.required:
                    issues.append(Issue(p, "field.missing", f"{p} : champ obligatoire manquant ({f.doc})."))
                    ok = False
                else:
                    values[f.name] = f.default
                continue
            if raw[f.name] is None and not f.required and f.default is None:
                values[f.name] = None  # null explicite = absent
                continue
            v = f.type.check(raw[f.name], p, issues)
            if v is INVALID:
                ok = False
            else:
                values[f.name] = v
        return (values if ok else None), issues

    def json_schema(self) -> Dict[str, Any]:
        props: Dict[str, Any] = {"op": {"const": self.name}}
        for f in self.fields:
            s = dict(f.type.json_schema())
            if not f.required and f.default is None and {"type": "null"} not in s.get("anyOf", []):
                s = {"anyOf": [s, {"type": "null"}]}
            s["description"] = f.doc
            props[f.name] = s
        return {
            "type": "object",
            "description": self.doc,
            "additionalProperties": False,
            "required": ["op"] + [f.name for f in self.fields if f.required],
            "properties": props,
        }

    def describe(self, skip: Sequence[str] = ()) -> str:
        """Aide compacte : une ligne par champ (« ? » = facultatif, suivi de sa valeur par défaut)."""
        parts = []
        for f in self.fields:
            if f.name in skip:
                continue
            opt = "" if f.required else f" = {render_default(f.default)}"
            parts.append(f"{f.name}{'' if f.required else '?'} : {f.type.describe()}{opt} — {f.doc}")
        flag = " [Blender]" if self.blender_only else ""
        return f"{self.name}{flag} — {self.doc}\n    " + "\n    ".join(parts)


def render_default(v: Any) -> str:
    """Valeur par défaut lisible : 0 plutôt que 0.0, [0, 0, 0] plutôt que (0.0, 0.0, 0.0)."""
    if isinstance(v, (tuple, list)):
        return "[" + ", ".join(render_default(c) for c in v) + "]"
    if is_number(v):
        return fmt_num(v)
    return show(v)
