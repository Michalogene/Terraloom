"""Accès au module ``unreal`` et petites protections contre les écarts entre versions d'Unreal 5.

Chaque réglage passe par :func:`set_props` : une propriété absente de cette version du moteur (nom
changé, fonction pas encore exposée à Python) ne fait pas échouer l'import ; elle est signalée une
fois par l'avertissement ``unreal.property_missing``. Les fonctions indispensables manquantes
lèvent ``unreal.unavailable``.
"""

from __future__ import annotations

from ..core.context import TerraloomImportError

try:  # pragma: no cover - présent seulement dans l'éditeur
    import unreal  # type: ignore
except ImportError:  # pragma: no cover
    unreal = None


def require():
    """Le module ``unreal`` (dans l'éditeur), sinon l'erreur ``unreal.unavailable``."""
    if unreal is None:
        raise TerraloomImportError("unreal.unavailable", "module « unreal » introuvable : lancer l'import depuis l'éditeur Unreal (greffon Python Editor Script)")
    return unreal


def engine_version() -> str:
    ue = require()
    try:
        return str(ue.SystemLibrary.get_engine_version())
    except Exception:  # noqa: BLE001 - version inconnue, sans conséquence
        return "inconnue"


def editor_subsystem(name: str, ctx=None):
    ue = require()
    cls = getattr(ue, name, None)
    if cls is None:
        raise TerraloomImportError("unreal.unavailable", "sous-système « " + name + " » absent de cette version d'Unreal (5.3 ou plus récent attendu)")
    return ue.get_editor_subsystem(cls)


def engine_subsystem(name: str):
    ue = require()
    cls = getattr(ue, name, None)
    if cls is None:
        raise TerraloomImportError("unreal.unavailable", "sous-système « " + name + " » absent de cette version d'Unreal (5.3 ou plus récent attendu)")
    return ue.get_engine_subsystem(cls)


def enum(path: str):
    """Valeur d'énumération ``"Classe.VALEUR"`` du module ``unreal`` (``None`` si absente)."""
    ue = require()
    cls_name, _, value = path.partition(".")
    cls = getattr(ue, cls_name, None)
    return getattr(cls, value, None) if cls is not None else None


def set_props(obj, ctx, label: str, **props) -> list:
    """Règle chaque propriété (``set_editor_property``) ; renvoie les noms refusés, signalés une fois."""
    missing = []
    for name, value in props.items():
        try:
            obj.set_editor_property(name, value)
        except Exception:  # noqa: BLE001 - propriété absente ou valeur refusée par cette version
            missing.append(name)
    if missing and ctx is not None:
        ctx.warn("unreal.property_missing", label + " : propriété(s) " + ", ".join(missing) + " indisponible(s) dans cette version d'Unreal", label)
    return missing


def set_first(obj, ctx, label: str, names, value) -> bool:
    """Règle la première propriété existante parmi ``names`` (propriétés renommées entre versions)."""
    for name in names:
        try:
            obj.set_editor_property(name, value)
            return True
        except Exception:  # noqa: BLE001
            continue
    if ctx is not None:
        ctx.warn("unreal.property_missing", label + " : aucune des propriétés " + " / ".join(names) + " dans cette version d'Unreal", label)
    return False


def call(obj, method: str, ctx, label: str, *args):
    """Appelle ``obj.method(*args)`` ; méthode absente ou refusée -> ``unreal.property_missing``."""
    fn = getattr(obj, method, None)
    if fn is None:
        if ctx is not None:
            ctx.warn("unreal.property_missing", label + " : fonction « " + method + " » indisponible dans cette version d'Unreal", label)
        return None
    try:
        return fn(*args)
    except Exception as e:  # noqa: BLE001
        if ctx is not None:
            ctx.warn("unreal.property_missing", label + " : « " + method + " » a échoué (" + str(e) + ")", label)
        return None


def vec(v):
    return require().Vector(float(v[0]), float(v[1]), float(v[2]))


def linear(c, a: float = 1.0):
    return require().LinearColor(float(c[0]), float(c[1]), float(c[2]), float(a))


def color8(c):
    """``FColor`` sRGB 8 bits (arguments nommés : l'ordre positionnel de Python suit B, G, R, A)."""
    return require().Color(r=int(c[0]), g=int(c[1]), b=int(c[2]), a=255)


def rotator(r):
    """``FRotator`` depuis (pitch, yaw, roll) (arguments nommés : l'ordre positionnel est roll, pitch, yaw)."""
    return require().Rotator(roll=float(r[2]), pitch=float(r[0]), yaw=float(r[1]))
