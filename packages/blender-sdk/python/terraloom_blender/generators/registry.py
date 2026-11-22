"""Registre FIGÉ des générateurs et contrôle de l'enveloppe ``AssetRecipe``.

La recette ne choisit un générateur que par la clé (``generatorId``, ``generatorVersion``)
de cette table : aucun import dynamique, aucun nom de module tiré de la recette. Ajouter un
générateur = ajouter une entrée ci-dessous. Générateurs fondateurs (C10) : ``veg.tree_broadleaf``
(arbre feuillu) et ``geo.rock`` (rocher), de niveau A (paramètres seuls, Python pur).

Le module fournit aussi un validateur JSON Schema minimal (sous-ensemble portable, celui
qu'utilisent les ``paramsSchema`` du catalogue) : les générateurs simples s'en servent
directement ; pour ``core.shape_program`` il sert de contre-épreuve au validateur dédié.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from ..ops.core import LIMITS, Issue
from ..validate import STANDARD
from ..ops.schema import SLUG_RE, did_you_mean, is_number, show
from . import rock, shape_program, tree_broadleaf

#: Version de Blender épinglée (``ASSET_STANDARD.blenderVersion`` = « 4.5 LTS » ; test croisé TS).
PINNED_BLENDER = "4.5"
#: Version de ce runtime Python (``AssetValidationReport.sdkVersion``). 0.2.0 : pipeline de
#: normalisation, porte G1, LOD, vignettes et export (C9). 0.3.0 : générateurs fondateurs
#: ``veg.tree_broadleaf`` et ``geo.rock`` (C10) ; même valeur que ``BLENDER_SDK_VERSION`` du pont TS.
SDK_VERSION = "0.3.0"


@dataclass(frozen=True)
class Generator:
    id: str
    version: int
    title: str
    description: str
    category: str
    entrypoint: str
    determinism: str
    params_schema: Callable[[], Dict[str, Any]]
    validate: Callable[[Any], List[Issue]]
    build: Callable[[Any, int, Any], Any]
    reference: Callable[[], str]

    def spec(self) -> Dict[str, Any]:
        """Entrée au format ``GeneratorSpec`` des contrats (camelCase)."""
        return {
            "id": self.id,
            "version": self.version,
            "title": self.title,
            "description": self.description,
            "category": self.category,
            "paramsSchema": self.params_schema(),
            "entrypoint": self.entrypoint,
            "determinism": self.determinism,
        }


REGISTRY: Tuple[Generator, ...] = (
    Generator(
        id=shape_program.GENERATOR_ID,
        version=shape_program.GENERATOR_VERSION,
        title="Programme de formes",
        description=(
            "Arbre d'opérations sûres (primitives, extrusion, révolution, tube, réseau, miroir, subdivision, "
            "bruit de déplacement, biseau, booléen exact, sockets) interprété par le blender-sdk."
        ),
        category="prop",
        entrypoint="generators.shape_program",
        determinism="metric",
        params_schema=shape_program.params_schema,
        validate=shape_program.validate,
        build=shape_program.build,
        reference=shape_program.reference_text,
    ),
    Generator(
        id=tree_broadleaf.GENERATOR_ID,
        version=tree_broadleaf.GENERATOR_VERSION,
        title=tree_broadleaf.TITLE,
        description=tree_broadleaf.DESCRIPTION,
        category=tree_broadleaf.CATEGORY,
        entrypoint="generators.tree_broadleaf",
        determinism="metric",
        params_schema=tree_broadleaf.params_schema,
        validate=tree_broadleaf.validate,
        build=tree_broadleaf.build,
        reference=tree_broadleaf.reference_text,
    ),
    Generator(
        id=rock.GENERATOR_ID,
        version=rock.GENERATOR_VERSION,
        title=rock.TITLE,
        description=rock.DESCRIPTION,
        category=rock.CATEGORY,
        entrypoint="generators.rock",
        determinism="metric",
        params_schema=rock.params_schema,
        validate=rock.validate,
        build=rock.build,
        reference=rock.reference_text,
    ),
)


def find(generator_id: str, version: int) -> Tuple[Optional[Generator], Optional[Issue]]:
    for g in REGISTRY:
        if g.id == generator_id and g.version == version:
            return g, None
    same = [g for g in REGISTRY if g.id == generator_id]
    if same:
        versions = ", ".join(str(g.version) for g in same)
        return None, Issue(
            "generatorVersion",
            "recipe.generator_version",
            f"generatorVersion : le générateur « {generator_id} » n'existe qu'en version {versions} (reçu : {version}).",
        )
    ids = [g.id for g in REGISTRY]
    return None, Issue(
        "generatorId",
        "recipe.generator_unknown",
        f"generatorId : générateur inconnu « {generator_id} ».{did_you_mean(generator_id, ids)} Disponibles : {', '.join(ids)}.",
    )


def describe() -> Dict[str, Any]:
    """Description publique du runtime (lue par le pont TypeScript, C10, et le CLI, C17)."""
    return {
        "sdkVersion": SDK_VERSION,
        "pinnedBlenderVersion": PINNED_BLENDER,
        "limits": dict(LIMITS),
        "standard": STANDARD,
        "generators": [g.spec() for g in REGISTRY],
        "references": {g.id: g.reference() for g in REGISTRY},
    }


# =====================================================================================
# enveloppe AssetRecipe (miroir de AssetRecipeSchema)
# =====================================================================================

RECIPE_KEYS = ("recipeVersion", "generatorId", "generatorVersion", "seed", "params")


def validate_recipe(obj: Any) -> Tuple[Optional[Dict[str, Any]], List[Issue]]:
    """Contrôle de forme de la recette ; renvoie la recette normalisée ou None."""
    issues: List[Issue] = []
    if not isinstance(obj, dict):
        return None, [Issue("recipe", "field.type", f"recette : objet JSON attendu (reçu : {show(obj)}).")]
    for key in obj:
        if key not in RECIPE_KEYS:
            issues.append(
                Issue(key, "field.unknown", f"{key} : champ inconnu dans la recette.{did_you_mean(key, RECIPE_KEYS)} Champs : {', '.join(RECIPE_KEYS)}.")
            )
    for key in RECIPE_KEYS:
        if key not in obj:
            issues.append(Issue(key, "field.missing", f"{key} : champ obligatoire manquant."))
    if issues:
        return None, issues
    if obj["recipeVersion"] != 1 or isinstance(obj["recipeVersion"], bool):
        issues.append(Issue("recipeVersion", "recipe.version", f"recipeVersion : seule la version 1 existe (reçu : {show(obj['recipeVersion'])})."))
    gid = obj["generatorId"]
    if not isinstance(gid, str) or not (2 <= len(gid) <= 96) or not SLUG_RE.match(gid):
        issues.append(Issue("generatorId", "field.slug", f"generatorId : identifiant de générateur invalide {show(gid)}."))
    ver = obj["generatorVersion"]
    if not _is_int(ver) or ver < 1:
        issues.append(Issue("generatorVersion", "field.type", f"generatorVersion : entier ≥ 1 attendu (reçu : {show(ver)})."))
    seed = obj["seed"]
    if not _is_int(seed) or not (0 <= seed <= 0xFFFFFFFF):
        issues.append(Issue("seed", "field.range", f"seed : entier de 0 à 4294967295 attendu (reçu : {show(seed)})."))
    if not isinstance(obj["params"], dict):
        issues.append(Issue("params", "field.type", f"params : objet attendu (reçu : {show(obj['params'])})."))
    if issues:
        return None, issues
    return {
        "recipeVersion": 1,
        "generatorId": gid,
        "generatorVersion": int(ver),
        "seed": int(seed),
        "params": obj["params"],
    }, []


def _is_int(v: Any) -> bool:
    return is_number(v) and math.isfinite(float(v)) and float(v).is_integer()


# =====================================================================================
# validateur JSON Schema minimal
# =====================================================================================


class SchemaError(ValueError):
    """Le schéma lui-même utilise un mot-clé non pris en charge (jamais ignoré en silence)."""


_ANNOTATIONS = {"$schema", "$id", "title", "description", "default", "examples", "$comment"}
_SUPPORTED = _ANNOTATIONS | {
    "type", "const", "enum", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
    "minLength", "maxLength", "pattern", "minItems", "maxItems", "items", "prefixItems",
    "properties", "required", "additionalProperties", "anyOf", "oneOf", "allOf",
}


def _type_ok(t: str, v: Any) -> bool:
    if t == "object":
        return isinstance(v, dict)
    if t == "array":
        return isinstance(v, list)
    if t == "string":
        return isinstance(v, str)
    if t == "boolean":
        return isinstance(v, bool)
    if t == "null":
        return v is None
    if t == "number":
        return is_number(v)
    if t == "integer":
        return _is_int(v)
    raise SchemaError(f"type JSON Schema inconnu : {t}")


def _json_equal(a: Any, b: Any) -> bool:
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if is_number(a) and is_number(b):
        return float(a) == float(b)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_json_equal(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_json_equal(a[k], b[k]) for k in a)
    return type(a) is type(b) and a == b


def validate_json_schema(schema: Dict[str, Any], value: Any, path: str = "params") -> List[Issue]:
    """Valide ``value`` contre ``schema`` ; liste vide = conforme."""
    out: List[Issue] = []
    _check(schema, value, path, out)
    return out


def _check(s: Any, v: Any, path: str, out: List[Issue]) -> None:
    if s is True:
        return
    if s is False:
        out.append(Issue(path, "schema.false", f"{path} : aucune valeur n'est admise ici."))
        return
    if not isinstance(s, dict):
        raise SchemaError(f"schéma invalide en {path}")
    for key in s:
        if key not in _SUPPORTED:
            raise SchemaError(f"mot-clé JSON Schema non pris en charge : {key} (en {path})")
    if "type" in s:
        types = s["type"] if isinstance(s["type"], list) else [s["type"]]
        if not any(_type_ok(t, v) for t in types):
            out.append(Issue(path, "schema.type", f"{path} : type {' ou '.join(types)} attendu (reçu : {show(v)})."))
            return
    if "const" in s and not _json_equal(s["const"], v):
        out.append(Issue(path, "schema.const", f"{path} : {show(s['const'])} attendu (reçu : {show(v)})."))
    if "enum" in s and not any(_json_equal(e, v) for e in s["enum"]):
        out.append(Issue(path, "schema.enum", f"{path} : valeur parmi {show(s['enum'])} attendue (reçu : {show(v)})."))
    if is_number(v):
        x = float(v)
        if "minimum" in s and x < s["minimum"]:
            out.append(Issue(path, "schema.minimum", f"{path} : doit être ≥ {s['minimum']} (reçu : {show(v)})."))
        if "maximum" in s and x > s["maximum"]:
            out.append(Issue(path, "schema.maximum", f"{path} : doit être ≤ {s['maximum']} (reçu : {show(v)})."))
        if "exclusiveMinimum" in s and x <= s["exclusiveMinimum"]:
            out.append(Issue(path, "schema.minimum", f"{path} : doit être > {s['exclusiveMinimum']} (reçu : {show(v)})."))
        if "exclusiveMaximum" in s and x >= s["exclusiveMaximum"]:
            out.append(Issue(path, "schema.maximum", f"{path} : doit être < {s['exclusiveMaximum']} (reçu : {show(v)})."))
    if isinstance(v, str):
        if "minLength" in s and len(v) < s["minLength"]:
            out.append(Issue(path, "schema.length", f"{path} : au moins {s['minLength']} caractères."))
        if "maxLength" in s and len(v) > s["maxLength"]:
            out.append(Issue(path, "schema.length", f"{path} : au plus {s['maxLength']} caractères."))
        if "pattern" in s and re.search(s["pattern"], v) is None:
            out.append(Issue(path, "schema.pattern", f"{path} : format invalide (motif {s['pattern']})."))
    if isinstance(v, list):
        if "minItems" in s and len(v) < s["minItems"]:
            out.append(Issue(path, "schema.items", f"{path} : au moins {s['minItems']} éléments (reçu : {len(v)})."))
        if "maxItems" in s and len(v) > s["maxItems"]:
            out.append(Issue(path, "schema.items", f"{path} : au plus {s['maxItems']} éléments (reçu : {len(v)})."))
        prefix: Sequence[Any] = s.get("prefixItems", [])
        for i, item in enumerate(v):
            if i < len(prefix):
                _check(prefix[i], item, f"{path}[{i}]", out)
            elif "items" in s:
                _check(s["items"], item, f"{path}[{i}]", out)
    if isinstance(v, dict):
        for key in s.get("required", []):
            if key not in v:
                out.append(Issue(f"{path}.{key}", "schema.required", f"{path}.{key} : champ obligatoire manquant."))
        props: Dict[str, Any] = s.get("properties", {})
        extra = s.get("additionalProperties", True)
        for key, item in v.items():
            if key in props:
                _check(props[key], item, f"{path}.{key}", out)
            elif extra is False:
                out.append(Issue(f"{path}.{key}", "schema.additional", f"{path}.{key} : champ non autorisé.{did_you_mean(key, list(props))}"))
            elif isinstance(extra, dict):
                _check(extra, item, f"{path}.{key}", out)
    for key in ("anyOf", "oneOf"):
        if key in s:
            matches = 0
            for sub in s[key]:
                trial: List[Issue] = []
                _check(sub, v, path, trial)
                if not trial:
                    matches += 1
            if matches == 0 or (key == "oneOf" and matches > 1):
                why = "aucune des formes admises ne convient" if matches == 0 else "plusieurs formes conviennent à la fois"
                out.append(Issue(path, f"schema.{key}", f"{path} : {why} (reçu : {show(v)})."))
    for sub in s.get("allOf", []):
        _check(sub, v, path, out)
