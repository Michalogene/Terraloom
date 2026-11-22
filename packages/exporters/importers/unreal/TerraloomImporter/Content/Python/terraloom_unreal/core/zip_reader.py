"""Lecture d'une archive zip ``.tlw`` (méthodes « stored » et « deflate »).

Lecteur dédié plutôt que ``zipfile`` : mêmes règles que ``readZip`` de
packages/exporters/src/zip.ts et que l'importeur Unity, car une archive venue d'ailleurs n'est
pas digne de confiance. Refusés : ZIP64, multi-volumes, chiffrement, méthode inconnue, nom non
UTF-8 valide, chemin dangereux (« zip slip » : absolu, « .. », caractère interdit), doublon à la
casse près (après normalisation NFC), données hors de l'archive, taille ou CRC-32 incorrects,
contenu décompressé de plus de 2 Gio. Les entrées sont décompressées à la demande et contrôlées
à chaque lecture.
"""

from __future__ import annotations

import struct
import unicodedata
import zlib

from . import paths
from .context import TerraloomImportError

SIG_LOCAL = 0x04034B50
SIG_CENTRAL = 0x02014B50
SIG_END = 0x06054B50
SIG_ZIP64_LOCATOR = 0x07064B50
MAX_U32 = 0xFFFFFFFF
FLAG_ENCRYPTED = 1
METHOD_STORE = 0
METHOD_DEFLATE = 8
# Plafond du contenu décompressé (somme des tailles déclarées).
MAX_UNCOMPRESSED_BYTES = 1 << 31


def _bad(message: str, path: str = "") -> TerraloomImportError:
    return TerraloomImportError("zip.invalid", "zip invalide : " + message, path)


def looks_like_zip(head) -> bool:
    """Vrai si les octets commencent comme une archive zip (en-tête local ou archive vide)."""
    if head is None or len(head) < 4:
        return False
    sig = struct.unpack_from("<I", head, 0)[0]
    return sig in (SIG_LOCAL, SIG_END)


class _Entry:
    __slots__ = ("name", "method", "crc", "csize", "usize", "local_offset")


class ZipReader:
    def __init__(self, data):
        self._b = memoryview(bytes(data))
        b = self._b
        n = len(b)
        if n < 22:
            raise _bad("fichier trop court")
        end = -1
        o = n - 22
        stop = max(0, n - 22 - 0xFFFF)
        while o >= stop:
            if struct.unpack_from("<I", b, o)[0] == SIG_END and o + 22 + struct.unpack_from("<H", b, o + 20)[0] == n:
                end = o
                break
            o -= 1
        if end < 0:
            raise _bad("fin du répertoire central introuvable")
        if end >= 20 and struct.unpack_from("<I", b, end - 20)[0] == SIG_ZIP64_LOCATOR:
            raise _bad("ZIP64 non pris en charge")
        disk, cd_disk, on_disk, count, cd_size, cd_offset = struct.unpack_from("<HHHHII", b, end + 4)
        if disk != 0 or cd_disk != 0 or on_disk != count:
            raise _bad("archive multi-volumes non prise en charge")
        if count == 0xFFFF or cd_size == MAX_U32 or cd_offset == MAX_U32:
            raise _bad("ZIP64 non pris en charge")
        if cd_offset + cd_size > end:
            raise _bad("répertoire central hors de l'archive")
        self._cd_offset = cd_offset
        self._entries = {}
        self.names = []
        folded = set()
        declared_total = 0
        o = cd_offset
        for i in range(count):
            if o + 46 > end or struct.unpack_from("<I", b, o)[0] != SIG_CENTRAL:
                raise _bad("entrée " + str(i) + " du répertoire central illisible")
            flags, method = struct.unpack_from("<HH", b, o + 8)
            crc, csize, usize, name_len, extra_len, comment_len = struct.unpack_from("<IIIHHH", b, o + 16)
            local_offset = struct.unpack_from("<I", b, o + 42)[0]
            if o + 46 + name_len + extra_len + comment_len > end:
                raise _bad("entrée " + str(i) + " du répertoire central tronquée")
            try:
                name = bytes(b[o + 46:o + 46 + name_len]).decode("utf-8", "strict")
            except UnicodeDecodeError:
                raise _bad("nom de fichier " + str(i) + " illisible (UTF-8 attendu)") from None
            o += 46 + name_len + extra_len + comment_len
            if csize == MAX_U32 or usize == MAX_U32 or local_offset == MAX_U32:
                raise _bad("ZIP64 non pris en charge", name)
            if name.endswith("/"):
                if usize != 0:
                    raise _bad("dossier de taille non nulle", name)
                continue
            reason = paths.unsafe_reason(name)
            if reason is not None:
                raise TerraloomImportError("package.bad_path", "entrée d'archive refusée « " + name + " » : " + reason, name)
            key = unicodedata.normalize("NFC", name).lower()
            if key in folded:
                raise TerraloomImportError("package.bad_path", "entrée en double (à la casse près) : « " + name + " »", name)
            folded.add(key)
            if flags & FLAG_ENCRYPTED:
                raise _bad("fichier chiffré", name)
            if method not in (METHOD_STORE, METHOD_DEFLATE):
                raise _bad("méthode de compression " + str(method) + " non prise en charge", name)
            declared_total += usize
            if declared_total > MAX_UNCOMPRESSED_BYTES:
                raise _bad("contenu décompressé de plus de " + str(MAX_UNCOMPRESSED_BYTES) + " octets", name)
            if method == METHOD_STORE and csize != usize:
                raise _bad("taille stockée incohérente", name)
            e = _Entry()
            e.name, e.method, e.crc, e.csize, e.usize, e.local_offset = name, method, crc, csize, usize, local_offset
            self._data_start(e)  # contrôle de l'en-tête local dès l'ouverture
            self._entries[name] = e
            self.names.append(name)
        if o != cd_offset + cd_size:
            raise _bad("taille du répertoire central incohérente")

    def _data_start(self, e: _Entry) -> int:
        b = self._b
        lo = e.local_offset
        if lo + 30 > self._cd_offset or struct.unpack_from("<I", b, lo)[0] != SIG_LOCAL:
            raise _bad("en-tête local introuvable", e.name)
        local_name, local_extra = struct.unpack_from("<HH", b, lo + 26)
        start = lo + 30 + local_name + local_extra
        if start + e.csize > self._cd_offset:
            raise _bad("données hors de l'archive", e.name)
        return start

    def has(self, name: str) -> bool:
        return isinstance(name, str) and name in self._entries

    def read(self, name: str) -> bytes:
        """Contenu décompressé et contrôlé (taille, CRC-32) de l'entrée ``name``."""
        e = self._entries.get(name)
        if e is None:
            raise TerraloomImportError("package.missing_file", "« " + str(name) + " » absent de l'archive", str(name))
        start = self._data_start(e)
        raw = self._b[start:start + e.csize]
        if e.method == METHOD_STORE:
            data = bytes(raw)
        else:
            d = zlib.decompressobj(-15)
            try:
                # max_length = 0 signifie « sans limite » pour zlib : entrée vide traitée à part.
                data = d.decompress(raw, e.usize) if e.usize > 0 else d.decompress(raw)
                if len(data) == e.usize and (d.unconsumed_tail or d.decompress(b"", 1)):
                    raise _bad("flux deflate plus long que la taille déclarée", e.name)
            except zlib.error:
                raise _bad("flux deflate corrompu", e.name) from None
        if len(data) != e.usize:
            raise _bad("taille décompressée " + str(len(data)) + ", " + str(e.usize) + " déclarée", e.name)
        if (zlib.crc32(data) & 0xFFFFFFFF) != e.crc:
            raise _bad("CRC-32 incorrect", e.name)
        return data
