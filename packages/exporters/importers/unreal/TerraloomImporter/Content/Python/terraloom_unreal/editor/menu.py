"""Menu « Outils > Terraloom » de l'éditeur (enregistré au démarrage par init_unreal.py).

Les boîtes de dialogue de fichiers passent par ``tkinter`` (livré avec le Python d'Unreal sous
Windows ; sinon, un message rappelle l'appel équivalent depuis la console Python).
"""

from __future__ import annotations

from .compat import require

MENU_OWNER = "TerraloomImporter"


def _ask(kind: str):
    try:
        import tkinter
        from tkinter import filedialog
    except ImportError:
        return None
    root = tkinter.Tk()
    root.withdraw()
    try:
        if kind == "dir":
            return filedialog.askdirectory(title="Dossier du World Package (contenant world.json)") or None
        return filedialog.askopenfilename(title="Archive World Package", filetypes=[("World Package", "*.tlw"), ("Tous les fichiers", "*.*")]) or None
    finally:
        root.destroy()


def run_import(kind: str) -> None:
    ue = require()
    path = _ask(kind)
    if path is None:
        ue.EditorDialog.show_message(
            "Terraloom",
            "Choisir le paquet depuis la console Python de l'éditeur :\nimport terraloom_unreal\nterraloom_unreal.import_world(r\"C:\\chemin\\monde.tlw\")",
            ue.AppMsgType.OK,
        )
        return
    from .importer import import_world

    result = import_world(path)
    if result.ok:
        text = "Monde importé : " + str(len(result.actors)) + " acteurs.\n" + str(len(result.warnings)) + " avertissement(s) (journal de sortie).\nRapport : " + result.report_path
    else:
        text = "Import refusé :\n" + result.error_text
    ue.EditorDialog.show_message("Terraloom", text, ue.AppMsgType.OK)


def register() -> None:
    ue = require()
    menus = ue.ToolMenus.get()
    tools = menus.find_menu("LevelEditor.MainMenu.Tools")
    if tools is None:
        return
    tools.add_section("Terraloom", "Terraloom")
    for name, label, kind in (
        ("TerraloomImportFolder", "Importer un World Package (dossier)…", "dir"),
        ("TerraloomImportArchive", "Importer une archive .tlw…", "file"),
    ):
        entry = ue.ToolMenuEntry(name=name, type=ue.MultiBlockType.MENU_ENTRY, owner=ue.ToolMenuOwner(MENU_OWNER))
        entry.set_label(label)
        entry.set_tool_tip("Terraloom : importe un monde dans le niveau ouvert")
        entry.set_string_command(ue.ToolMenuStringCommandType.PYTHON, "", "import terraloom_unreal.editor.menu as m; m.run_import('" + kind + "')")
        tools.add_menu_entry("Terraloom", entry)
    menus.refresh_all_widgets()
