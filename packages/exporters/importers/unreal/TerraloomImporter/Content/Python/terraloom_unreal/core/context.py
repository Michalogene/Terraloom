"""Contexte d'un import : options, erreur bloquante, avertissements, chronométrage.

Une erreur bloquante lève :class:`TerraloomImportError` (code stable, message, chemin du champ ou
du fichier fautif) : l'import entier est abandonné et rien n'est construit. Un avertissement est
consigné et l'import continue (LOD remplacé par la boîte englobante, texture par la couleur de
secours…). L'appelant réagit au CODE, jamais au texte (codes documentés dans le README).
"""

from __future__ import annotations

import math
import time


class TerraloomImportError(Exception):
    """Erreur bloquante d'import."""

    def __init__(self, code: str, message: str, field_path: str = ""):
        super().__init__(message)
        self.code = code
        self.message = message
        self.field_path = field_path or ""

    def __str__(self) -> str:
        return self.code + " : " + self.message


def fail(code: str, message: str, field_path: str = "") -> TerraloomImportError:
    """Erreur bloquante ``code`` (à lever par l'appelant : ``raise fail(...)``)."""
    return TerraloomImportError(code, message, field_path)


class ImportWarning:
    """Avertissement non bloquant."""

    __slots__ = ("code", "message", "path")

    def __init__(self, code: str, message: str, path: str = ""):
        self.code = code
        self.message = message
        self.path = path or ""

    def to_json(self) -> dict:
        return {"code": self.code, "message": self.message, "path": self.path}

    def __str__(self) -> str:
        return self.code + " : " + self.message


class OptionSpec:
    """Type et valeur par défaut d'une option d'import."""

    __slots__ = ("key", "default", "help", "choices", "minimum", "maximum", "integer")

    def __init__(self, key, default, help_text, choices=None, minimum=-math.inf, maximum=math.inf, integer=False):
        self.key = key
        self.default = default
        self.help = help_text
        self.choices = tuple(choices) if choices else None
        self.minimum = minimum
        self.maximum = maximum
        self.integer = integer

    @property
    def kind(self) -> str:
        if isinstance(self.default, bool):
            return "bool"
        if isinstance(self.default, (int, float)):
            return "number"
        return "string"


# Déclaration unique des options (clés stables, communes à l'API, au menu et au banc d'essai).
# Une ligne par option ; les clés lues par ``ctx.opt("…")`` sont vérifiées par le test (déclarées = lues).
OPTION_SPECS = (
    OptionSpec("integrite/verifier_sha256", True, "contrôle le SHA-256 de chaque tampon déclaré"),
    OptionSpec("destination/dossier", "/Game/Terraloom", "dossier de contenu des assets créés (sous-dossier <id du monde>)"),
    OptionSpec("destination/remplacer", True, "remplace les assets et acteurs d'un import précédent du même monde"),
    OptionSpec("destination/enregistrer", True, "enregistre les assets créés (le niveau reste à enregistrer par l'utilisateur)"),
    OptionSpec("terrain/maillage", True, "terrain en maillages statiques, un par chunk"),
    OptionSpec("terrain/pas_maillage", 1, "un sommet de terrain sur N dans les maillages (allège l'affichage et la collision)", None, 1, 64, True),
    OptionSpec("terrain/collision", True, "collision des maillages de terrain (complexe utilisée comme simple)"),
    OptionSpec("terrain/fichiers_landscape", False, "écrit hauteurs R16, poids des couches et réglages pour Landscape > Import from File (lent sur une grande carte)"),
    OptionSpec("instances/collisions", True, "collisions des lots qui en demandent"),
    OptionSpec("instances/teintes", True, "teintes par instance (données personnalisées 0 à 3 lues par le matériau)"),
    OptionSpec("lod/champ_vision_deg", 58.7155, "champ vertical de référence de la distance de masquage (90° horizontaux en 16:9)", None, 1, 179),
    OptionSpec("lod/masquer_au_dela_du_dernier", True, "masque une instance au-delà de la distance de son dernier LOD (distance de coupure du lot)"),
    OptionSpec("maillages/nanite", False, "active Nanite sur les maillages des assets (les LOD du paquet sont alors ignorés par le moteur)"),
    OptionSpec("eclairage/exposition_fixe", True, "exposition manuelle EV100 du paquet (caméra physique f/4, ISO 100) dans le volume de post-traitement"),
    OptionSpec("eclairage/post_traitement", True, "volume de post-traitement global : exposition, bloom"),
    OptionSpec("eclairage/temperature_couleur", True, "lumières en kelvins ; faux = couleur linéaire équivalente du paquet"),
    OptionSpec("ciel/mode", "auto", "« auto » : SkyAtmosphere (modèle physique) ou dôme en dégradé ; « atmosphere », « degrade » ou « aucun » forcent le mode", ("auto", "atmosphere", "degrade", "aucun")),
    OptionSpec("brouillard/mode", "exponentiel", "« exponentiel » (ExponentialHeightFog), « volumetrique » (brouillard volumétrique en plus) ou « aucun »", ("exponentiel", "volumetrique", "aucun")),
    OptionSpec("routes/maillages", "ponts", "tabliers des « ponts » seulement, « toutes » les chaussées, ou « aucune »", ("ponts", "toutes", "aucune")),
    OptionSpec("routes/splines", True, "une spline (ligne centrale) par tronçon"),
    OptionSpec("eau/maillages", True, "mer, lacs et rivières"),
    OptionSpec("gameplay/player_start", True, "un PlayerStart par point d'apparition (sinon un TargetPoint)"),
    OptionSpec("telechargement/autorise", True, "télécharge les LOD et textures référencés par URL absolue"),
    OptionSpec("telechargement/cache", "", "dossier du cache des téléchargements, nommé par SHA-256 ; vide = <projet>/Saved/Terraloom/cache"),
    OptionSpec("telechargement/delai_s", 30, "délai maximal d'un téléchargement, en secondes", None, 1, 3600),
    OptionSpec("metadonnees/manifeste_complet", False, "copie tout world.json dans le rapport d'import"),
)

_BY_KEY = {spec.key: spec for spec in OPTION_SPECS}


def find_option(key: str):
    return _BY_KEY.get(key)


def _kind_of(value) -> str:
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, (int, float)):
        return "number"
    if isinstance(value, str):
        return "string"
    return type(value).__name__


def _fmt(n) -> str:
    if isinstance(n, float) and math.isinf(n):
        return "inf" if n > 0 else "-inf"
    if isinstance(n, float) and n == int(n):
        return str(int(n))
    return repr(n)


class ImportContext:
    """Contexte partagé par toutes les étapes d'un import."""

    def __init__(self, options=None):
        self._options = {}
        self.warnings = []
        self._warning_keys = set()
        self.timings = []
        self._t0 = time.perf_counter()
        self._stage_start = self._t0
        if not options:
            return
        if not isinstance(options, dict):
            self.warn("option.invalid", "options : objet { clé: valeur } attendu ; valeurs par défaut gardées", "")
            return
        for key in sorted(options):
            self._accept(key, options[key])

    def _accept(self, key, value) -> None:
        spec = find_option(key) if isinstance(key, str) else None
        if spec is None:
            self.warn("option.unknown", "option inconnue « " + str(key) + " » ignorée", str(key))
            return
        problem = None
        kind = _kind_of(value)
        if kind != spec.kind:
            problem = "type " + spec.kind + " attendu (reçu " + kind + ")"
        elif spec.choices is not None and value not in spec.choices:
            problem = "valeur « " + str(value) + " » inconnue (attendu : " + ", ".join(spec.choices) + ")"
        elif kind == "number" and not math.isfinite(value):
            problem = "nombre fini attendu"
        elif kind == "number" and spec.integer and value != math.floor(value):
            problem = "entier attendu"
        elif kind == "number" and (value < spec.minimum or value > spec.maximum):
            problem = "valeur hors de [" + _fmt(spec.minimum) + ", " + _fmt(spec.maximum) + "]"
        if problem is not None:
            self.warn("option.invalid", "option « " + key + " » : " + problem + " ; valeur par défaut gardée", key)
            return
        self._options[key] = int(value) if (kind == "number" and spec.integer) else value

    def opt(self, key: str):
        """Valeur effective de l'option déclarée ``key``."""
        spec = find_option(key)
        if spec is None:
            raise KeyError("option non déclarée « " + key + " »")
        return self._options.get(key, spec.default)

    def effective_options(self) -> dict:
        return {spec.key: self.opt(spec.key) for spec in OPTION_SPECS}

    def warn(self, code: str, message: str, path: str = "") -> None:
        """Consigne un avertissement (un même code, chemin et message n'est noté qu'une fois)."""
        key = (code, path or "", message)
        if key in self._warning_keys:
            return
        self._warning_keys.add(key)
        self.warnings.append(ImportWarning(code, message, path))

    def stage(self, name) -> None:
        """Clôt l'étape précédente du chronométrage et en ouvre une nouvelle (``None`` : clôture)."""
        now = time.perf_counter()
        if self.timings:
            last = self.timings[-1]
            self.timings[-1] = (last[0], (now - self._stage_start) * 1000.0)
        if name is not None:
            self.timings.append((name, 0.0))
        self._stage_start = now

    @property
    def elapsed_ms(self) -> float:
        return (time.perf_counter() - self._t0) * 1000.0
