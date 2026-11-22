"""Lancé par l'éditeur Unreal au démarrage pour chaque greffon activé qui a un dossier
Content/Python : enregistre le menu « Outils > Terraloom »."""

try:
    import unreal  # noqa: F401
except ImportError:  # hors de l'éditeur : rien à faire
    unreal = None

if unreal is not None:
    try:
        from terraloom_unreal.editor import menu

        menu.register()
    except Exception as error:  # noqa: BLE001 - un menu manquant ne doit pas bloquer l'éditeur
        unreal.log_warning("[Terraloom] menu non enregistré : " + str(error))
