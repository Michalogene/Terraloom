r"""Importeur Unreal Engine 5 du World Package Terraloom.

    import terraloom_unreal
    result = terraloom_unreal.import_world(r"C:\cartes\val-de-brume.tlw", {"instances/collisions": True})
    if not result.ok:
        print(result.error_text)

``terraloom_unreal.core`` (pur, testable sans Unreal) calcule le plan d'import ;
``terraloom_unreal.editor`` le construit dans l'éditeur. Voir importers/unreal/README.md.
"""

from .core.constants import IMPORTER_NAME, IMPORTER_VERSION

__all__ = ["IMPORTER_NAME", "IMPORTER_VERSION", "import_world", "plan_world"]


def import_world(path, options=None):
    """Importe le paquet ``path`` dans le niveau ouvert de l'éditeur (renvoie un ``ImportResult``)."""
    from .editor.importer import import_world as _import

    return _import(path, options)


def plan_world(path, options=None, cache_dir=""):
    """Plan d'import (sans Unreal) : erreurs et avertissements, tout ce qui serait construit."""
    from .core.context import ImportContext
    from .core.plan import WorldPlan

    return WorldPlan.from_path(path, ImportContext(options), cache_dir)
