"""JSON strict pour un paquet venu d'ailleurs (même sévérité que les importeurs Godot et Unity).

Refusés : UTF-8 invalide, marque d'ordre d'octets, clé en double dans un objet, NaN / Infinity,
nombre qui déborde en infini (« 1e400 »), substitut UTF-16 isolé (« \\ud800 »), plus de
``MAX_DEPTH`` niveaux d'imbrication. Le reste (virgule finale, zéros de tête, caractère de
contrôle dans une chaîne, texte après le document) est déjà refusé par le module ``json``.
"""

from __future__ import annotations

import json
import math
import re

MAX_DEPTH = 256

# Chaînes (sautées d'un bloc) et crochets : le comptage de profondeur se fait AVANT ``json.loads``,
# dont la récursion déborderait sur un document très imbriqué.
_TOKENS = re.compile(r'"(?:[^"\\]|\\.)*"|[\[\]{}]', re.S)


class JsonError(ValueError):
    """Document JSON refusé (message en français)."""


def _no_duplicates(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise JsonError("clé en double « " + key + " »")
        obj[key] = value
    return obj


def _no_constant(name):
    raise JsonError("constante non standard « " + name + " »")


def _check_depth(text: str) -> None:
    depth = 0
    for m in _TOKENS.finditer(text):
        t = m.group(0)
        if t in "[{":
            depth += 1
            if depth > MAX_DEPTH:
                raise JsonError("plus de " + str(MAX_DEPTH) + " niveaux d'imbrication")
        elif t in "]}":
            depth -= 1


def _check_values(value, path: str) -> None:
    stack = [(value, path)]
    while stack:
        v, p = stack.pop()
        if isinstance(v, float):
            if not math.isfinite(v):
                raise JsonError(p + " : nombre hors de la plage des flottants")
        elif isinstance(v, str):
            _check_string(v, p)
        elif isinstance(v, dict):
            for k, x in v.items():
                _check_string(k, p + " (clé)")
                stack.append((x, p + "." + k))
        elif isinstance(v, list):
            for i, x in enumerate(v):
                stack.append((x, p + "[" + str(i) + "]"))


def _check_string(s: str, path: str) -> None:
    try:
        s.encode("utf-8")
    except UnicodeEncodeError:
        raise JsonError(path + " : substitut UTF-16 isolé") from None


def parse_text(text: str):
    """Document JSON strict à partir d'un texte ; :class:`JsonError` sinon."""
    if text.startswith("﻿"):
        raise JsonError("marque d'ordre d'octets (BOM) en tête du document")
    _check_depth(text)
    try:
        value = json.loads(text, object_pairs_hook=_no_duplicates, parse_constant=_no_constant)
    except JsonError:
        raise
    except RecursionError:
        raise JsonError("imbrication trop profonde") from None
    except ValueError as e:
        raise JsonError(str(e)) from None
    _check_values(value, "$")
    return value


def parse_bytes(data: bytes):
    """Document JSON strict à partir d'octets UTF-8."""
    try:
        text = bytes(data).decode("utf-8", "strict")
    except UnicodeDecodeError as e:
        raise JsonError("UTF-8 invalide (octet " + str(e.start) + ")") from None
    return parse_text(text)
