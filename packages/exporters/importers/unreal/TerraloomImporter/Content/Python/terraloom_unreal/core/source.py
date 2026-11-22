"""Accès en lecture à un World Package : dossier (contenant world.json), fichier world.json, ou
archive zip ``.tlw``.

Chaque chemin relatif est contrôlé (:func:`paths.unsafe_reason`) avant toute lecture ; dans un
dossier, le fichier résolu (liens symboliques et jonctions suivis) doit en plus rester SOUS la
racine du paquet.
"""

from __future__ import annotations

import os

from . import paths
from .constants import MANIFEST_NAME
from .context import TerraloomImportError, fail
from .zip_reader import ZipReader, looks_like_zip


class PackageSource:
    def __init__(self):
        self.kind = ""
        self.root = ""
        self._zip = None
        self._real_root = ""

    @staticmethod
    def open(path) -> "PackageSource":
        """Ouvre ``path`` : archive, fichier world.json, ou dossier qui le contient."""
        p = str(path or "").strip()
        if not p:
            raise fail("package.missing_file", "aucun chemin de paquet fourni")
        src = PackageSource()
        if os.path.isdir(p):
            src.kind = "dir"
            src.root = os.path.abspath(p)
            src._real_root = os.path.realpath(src.root)
            if not os.path.isfile(os.path.join(src.root, MANIFEST_NAME)):
                raise fail("package.missing_file", "« " + src.root + " » ne contient pas de " + MANIFEST_NAME, MANIFEST_NAME)
            return src
        if not os.path.isfile(p):
            raise fail("package.missing_file", "paquet introuvable : « " + p + " »")
        if os.path.basename(p) == MANIFEST_NAME:
            src.kind = "dir"
            src.root = os.path.dirname(os.path.abspath(p))
            src._real_root = os.path.realpath(src.root)
            return src
        try:
            with open(p, "rb") as f:
                data = f.read()
        except OSError as e:
            raise TerraloomImportError("package.missing_file", "lecture impossible de « " + p + " » (" + str(e) + ")") from None
        if not looks_like_zip(data):
            raise fail("zip.invalid", "« " + p + " » n'est ni un dossier, ni un world.json, ni une archive zip (signature absente)")
        src._zip = ZipReader(data)
        src.kind = "zip"
        src.root = os.path.abspath(p)
        return src

    @staticmethod
    def from_zip_bytes(data, label: str) -> "PackageSource":
        """Paquet en mémoire (archive déjà lue)."""
        if not looks_like_zip(data):
            raise fail("zip.invalid", "« " + label + " » n'est pas une archive zip (signature absente)")
        src = PackageSource()
        src._zip = ZipReader(data)
        src.kind = "zip"
        src.root = label
        return src

    def _full_path(self, rel: str):
        full = os.path.realpath(os.path.join(self.root, *rel.split("/")))
        # Défense en profondeur : le chemin relatif est déjà sûr, mais un lien pourrait sortir de la racine.
        try:
            inside = os.path.commonpath([os.path.normcase(full), os.path.normcase(self._real_root)]) == os.path.normcase(self._real_root)
        except ValueError:  # lecteurs différents sous Windows
            inside = False
        return full if inside else None

    def has(self, rel: str) -> bool:
        if paths.unsafe_reason(rel) is not None:
            return False
        if self.kind == "zip":
            return self._zip.has(rel)
        full = self._full_path(rel)
        return full is not None and os.path.isfile(full)

    def read(self, rel: str, what: str) -> bytes:
        """Octets du fichier ``rel`` ; ``package.bad_path`` ou ``package.missing_file`` sinon."""
        reason = paths.unsafe_reason(rel)
        if reason is not None:
            raise fail("package.bad_path", what + " : chemin refusé « " + str(rel) + " » : " + reason, str(rel))
        if not self.has(rel):
            raise fail("package.missing_file", what + " : fichier « " + rel + " » absent du paquet", rel)
        if self.kind == "zip":
            return self._zip.read(rel)
        try:
            with open(self._full_path(rel), "rb") as f:
                return f.read()
        except OSError as e:
            raise TerraloomImportError("package.missing_file", what + " : lecture impossible de « " + rel + " » (" + str(e) + ")", rel) from None

    def describe(self) -> str:
        return ("archive " if self.kind == "zip" else "dossier ") + self.root
