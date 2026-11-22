"""Règles de chemins, URL et empreintes communes à toutes les lectures du paquet.

Mêmes règles que ``unsafePathReason`` / ``isAbsoluteUrl`` / ``uriExtension`` de
packages/exporters/src/bytes.ts (et que les importeurs Godot et Unity). Les longueurs sont
comptées en unités de code UTF-16, comme en TypeScript.
"""

from __future__ import annotations

import hashlib
import re

_FORBIDDEN = re.compile('[\\\\:*?"<>|\x00-\x1f\x7f]')
_ABSOLUTE_URL = re.compile(r"[A-Za-z][A-Za-z0-9+.\-]+:")
_EXTENSION = re.compile(r"[a-z0-9]{1,8}")
_SHA256 = re.compile(r"[0-9a-f]{64}")
_SLUG = re.compile(r"[a-z0-9]+(?:[._-][a-z0-9]+)*")


def utf16_length(s: str) -> int:
    """Longueur en unités de code UTF-16 (``String.length`` de JavaScript)."""
    return len(s) + sum(1 for c in s if ord(c) > 0xFFFF)


def unsafe_reason(path: str):
    """Raison du refus d'un chemin relatif du paquet, ou ``None`` s'il est sûr.

    Sûr = relatif, séparateur « / », aucun segment vide, « . » ou « .. », aucun caractère interdit
    sous Windows ou de contrôle, aucun segment terminé par un point ou une espace, 1024 caractères
    au plus.
    """
    if not isinstance(path, str) or len(path) == 0:
        return "chemin vide"
    if utf16_length(path) > 1024:
        return "chemin de plus de 1024 caractères"
    if path.startswith("/"):
        return "chemin absolu"
    if _FORBIDDEN.search(path):
        return "caractère interdit (\\ : * ? \" < > | ou caractère de contrôle)"
    for segment in path.split("/"):
        if segment == "":
            return "segment vide"
        if segment in (".", ".."):
            return "segment « " + segment + " »"
        if segment.endswith(".") or segment.endswith(" "):
            return "segment terminé par un point ou une espace"
    return None


def is_absolute_url(uri: str) -> bool:
    """Vrai pour une URL absolue (schéma d'au moins deux caractères : « C: » n'en est pas une)."""
    return isinstance(uri, str) and _ABSOLUTE_URL.match(uri) is not None


def extension(uri: str):
    """Extension (minuscules, sans point) du dernier segment d'une URI, requête et fragment ôtés."""
    if not isinstance(uri, str):
        return None
    clean = re.split(r"[?#]", uri, maxsplit=1)[0]
    last = clean[clean.rfind("/") + 1:]
    dot = last.rfind(".")
    if dot <= 0 or dot == len(last) - 1:
        return None
    ext = last[dot + 1:].lower()
    return ext if _EXTENSION.fullmatch(ext) else None


def is_sha256(s) -> bool:
    return isinstance(s, str) and _SHA256.fullmatch(s) is not None


def is_slug(s) -> bool:
    """``SlugSchema`` des contrats : 2 à 96 caractères, minuscules, chiffres, séparateurs . _ - isolés."""
    return isinstance(s, str) and 2 <= len(s) <= 96 and _SLUG.fullmatch(s) is not None


def sha256_hex(data) -> str:
    return hashlib.sha256(bytes(data)).hexdigest()


def node_name(identifier: str) -> str:
    """Nom lisible tiré d'un identifiant (« . », « / » et « - » remplacés par « _ »).

    Unreal refuse « . » dans un nom d'asset ; « - » est gardé lisible mais remplacé aussi, pour
    que le nom soit un identifiant valide partout (noms d'objets, étiquettes d'acteurs).
    """
    out = []
    for c in identifier or "":
        out.append(c if (c.isascii() and (c.isalnum() or c == "_")) else "_")
    return "".join(out)


def chunk_label(n: int) -> str:
    """Étiquette d'un indice de chunk (négatif écrit « m3 », comme les tampons du paquet)."""
    return "m" + str(-n) if n < 0 else str(n)
