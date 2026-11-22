"""Résolution des URI du manifeste : fichier du paquet (chemin relatif), fichier local
(``file://``) ou URL http(s) téléchargée une fois puis mise en cache, nommée par son SHA-256 quand
le manifeste le donne (cache partagé entre toutes les cartes, ARCHITECTURE.md §5). Une empreinte
annoncée est TOUJOURS contrôlée : un fichier non conforme n'est jamais utilisé, ni écrit dans le
cache.

Téléchargement bloquant (l'import est synchrone) par ``urllib`` : redirections suivies à la main
(5 au plus, jamais de https vers http, jamais vers un autre schéma), réponse 200 exigée, délai
maximal par fichier (connexion ET lecture), mêmes règles que les importeurs Godot et Unity.
"""

from __future__ import annotations

import os
import time
import urllib.error
import urllib.parse
import urllib.request

from . import paths
from .constants import IMPORTER_VERSION

MAX_REDIRECTS = 5
USER_AGENT = "TerraloomUnrealImporter/" + IMPORTER_VERSION
_CHUNK = 1 << 16


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401 - API d'urllib
        return None


class Fetcher:
    def __init__(self, source, ctx, default_cache_dir: str):
        self._source = source
        self._ctx = ctx
        self._memo = {}
        self.allow_downloads = bool(ctx.opt("telechargement/autorise"))
        cache = str(ctx.opt("telechargement/cache") or "").strip()
        self.cache_dir = cache if cache else default_cache_dir
        self.timeout_s = float(ctx.opt("telechargement/delai_s"))
        # Fichiers lus dans le paquet, dans le cache, téléchargés, en échec.
        self.from_package = 0
        self.from_cache = 0
        self.downloaded = 0
        self.failed = 0
        # Raison du dernier échec de fetch() (chaîne vide si succès).
        self.last_error = ""
        self._opener = urllib.request.build_opener(_NoRedirect())
        self._opener.addheaders = [("User-Agent", USER_AGENT), ("Accept", "*/*")]

    def fetch(self, uri: str, expected_sha256, what: str):
        """Octets désignés par ``uri``, ou ``None`` (raison dans :attr:`last_error`) : l'appelant
        décide si l'absence est bloquante (tampon) ou se rattrape (LOD -> boîte, texture -> couleur)."""
        key = (uri, expected_sha256 or "")
        if key in self._memo:
            data, self.last_error = self._memo[key]
            return data
        self.last_error = ""
        data = None
        if not paths.is_absolute_url(uri):
            reason = paths.unsafe_reason(uri)
            if reason is not None:
                self.last_error = "chemin refusé « " + uri + " » : " + reason
            elif not self._source.has(uri):
                self.last_error = "fichier « " + uri + " » absent du paquet"
            else:
                data = self._source.read(uri, what)
                self.from_package += 1
        elif uri.lower().startswith("file://"):
            data = self._read_file_url(uri)
        elif uri.lower().startswith(("http://", "https://")):
            data = self._cached_download(uri, expected_sha256)
        else:
            self.last_error = "schéma d'URL non pris en charge : « " + uri + " »"
        if not self.last_error and expected_sha256 is not None and data is not None:
            actual = paths.sha256_hex(data)
            if actual != expected_sha256:
                self.last_error = "SHA-256 " + actual + ", " + expected_sha256 + " annoncé par le manifeste"
        if self.last_error:
            self.failed += 1
            data = None
        self._memo[key] = (data, self.last_error)
        return data

    def _read_file_url(self, uri: str):
        try:
            parsed = urllib.parse.urlparse(uri)
            local = urllib.request.url2pathname(parsed.path)
            if parsed.netloc and parsed.netloc.lower() != "localhost":
                local = "//" + parsed.netloc + local  # partage réseau UNC
        except ValueError:
            self.last_error = "URL de fichier invalide : « " + uri + " »"
            return None
        if not os.path.isfile(local):
            self.last_error = "fichier local introuvable : « " + local + " »"
            return None
        try:
            with open(local, "rb") as f:
                return f.read()
        except OSError as e:
            self.last_error = "lecture impossible de « " + local + " » (" + str(e) + ")"
            return None

    def cache_path(self, uri: str, expected_sha256) -> str:
        """« <sha256>.<ext> », ou « url-<sha256 de l'URL>.<ext> » sans empreinte annoncée."""
        name = expected_sha256 if expected_sha256 else "url-" + paths.sha256_hex(uri.encode("utf-8"))
        return os.path.join(self.cache_dir, name + "." + (paths.extension(uri) or "bin"))

    def _cached_download(self, uri: str, expected_sha256):
        cached = self.cache_path(uri, expected_sha256)
        if os.path.isfile(cached):
            try:
                with open(cached, "rb") as f:
                    data = f.read()
                if expected_sha256 is None or paths.sha256_hex(data) == expected_sha256:
                    self.from_cache += 1
                    return data
            except OSError:
                pass  # cache illisible : on retélécharge
        if not self.allow_downloads:
            self.last_error = "téléchargements désactivés (option telechargement/autorise) et « " + uri + " » absent du cache"
            return None
        data = self._http_get(uri)
        if data is None:
            return None
        if expected_sha256 is not None and paths.sha256_hex(data) != expected_sha256:
            self.last_error = "SHA-256 du téléchargement différent de celui annoncé (" + uri + ")"
            return None
        self.downloaded += 1
        self._store(cached, data)
        return data

    def _store(self, cached: str, data: bytes) -> None:
        """Écriture atomique (fichier temporaire puis renommage) ; un cache impossible à écrire
        n'empêche pas l'import."""
        tmp = cached + ".part"
        try:
            os.makedirs(self.cache_dir, exist_ok=True)
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, cached)
        except OSError as e:
            self._ctx.warn("cache.unwritable", "écriture impossible dans le cache « " + self.cache_dir + " » (" + str(e) + ")", cached)
            try:
                if os.path.exists(tmp):
                    os.remove(tmp)
            except OSError:
                pass  # fichier temporaire laissé : sans conséquence

    def _http_get(self, url: str):
        deadline = time.monotonic() + self.timeout_s
        current = url
        for _ in range(MAX_REDIRECTS + 1):
            scheme = urllib.parse.urlsplit(current).scheme.lower()
            if scheme not in ("http", "https"):
                self.last_error = "URL refusée : « " + current + " »"
                return None
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                self.last_error = "délai de " + str(self.timeout_s) + " s dépassé (" + url + ")"
                return None
            try:
                response = self._opener.open(current, timeout=remaining)
            except urllib.error.HTTPError as e:
                if e.code in (301, 302, 303, 307, 308):
                    location = e.headers.get("Location")
                    e.close()
                    if not location:
                        self.last_error = "redirection sans destination (" + current + ")"
                        return None
                    target = urllib.parse.urljoin(current, location)
                    if scheme == "https" and urllib.parse.urlsplit(target).scheme.lower() != "https":
                        self.last_error = "redirection de https vers un autre schéma refusée (" + target + ")"
                        return None
                    current = target
                    continue
                self.last_error = "HTTP " + str(e.code) + " pour « " + current + " »"
                e.close()
                return None
            except (urllib.error.URLError, OSError, ValueError) as e:
                self.last_error = "téléchargement impossible de « " + current + " » (" + str(getattr(e, "reason", e)) + ")"
                return None
            with response:
                if response.status != 200:
                    self.last_error = "HTTP " + str(response.status) + " pour « " + current + " »"
                    return None
                parts = []
                try:
                    while True:
                        if time.monotonic() > deadline:
                            self.last_error = "délai de " + str(self.timeout_s) + " s dépassé (" + url + ")"
                            return None
                        chunk = response.read(_CHUNK)
                        if not chunk:
                            break
                        parts.append(chunk)
                except OSError as e:
                    self.last_error = "lecture interrompue de « " + current + " » (" + str(e) + ")"
                    return None
                return b"".join(parts)
        self.last_error = "plus de " + str(MAX_REDIRECTS) + " redirections (" + url + ")"
        return None
