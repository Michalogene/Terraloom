"""Métriques canoniques d'un asset et ``metricsHash`` (porte G2, rejeu sans confiance).

Le ``metricsHash`` d'``AssetValidationReport`` doit sortir IDENTIQUE de toute machine qui rejoue
la recette avec la même version de Blender et du SDK. Il ne porte donc pas sur des octets (qui
varient d'une plateforme à l'autre) mais sur des MÉTRIQUES ARRONDIES de l'asset normalisé :

  - chaque grandeur réelle est quantifiée en un ENTIER de quanta (1 mm pour les longueurs,
    1 cm² pour les aires, 1 cm³ pour les volumes, 1e-3 pour les rapports, 1e-4 pour les
    composantes de quaternion), par arrondi au plus proche, demi vers +∞ (``floor(x/q + 1/2)``,
    sans l'arrondi bancaire de ``round``) : le JSON ne contient que des entiers et des chaînes,
    il ne dépend d'aucun formatage de flottant ;
  - le JSON canonique trie les clés, n'a aucune espace, est encodé en UTF-8 (caractères non
    ASCII tels quels) : n'importe quel langage le reproduit à l'octet près ;
  - ``format`` et ``version`` entrent dans le hash : changer la définition des métriques change
    le hash, explicitement.

Une perturbation numérique de l'ordre de 1e-9 m (différence de plateforme dans le noyau
Blender) ne change un quantum de 1 mm que si la valeur tombe à moins de 1e-9 m d'une frontière
d'arrondi : probabilité de l'ordre de 1e-6 par grandeur.

Les LOD, la collision et les vignettes n'entrent PAS dans le hash : ils dérivent de LOD0 par des
algorithmes du SDK et ne disent rien de plus sur la reconstruction de la recette.
"""

from __future__ import annotations

import hashlib
import json
import math
from typing import Any, Dict, List, Optional, Sequence

METRICS_FORMAT = "terraloom.metrics"
METRICS_VERSION = 1

LENGTH_QUANTUM_M = 1e-3
AREA_QUANTUM_M2 = 1e-4
VOLUME_QUANTUM_M3 = 1e-6
RATIO_QUANTUM = 1e-3
ROTATION_QUANTUM = 1e-4

#: Arrondi des flottants écrits dans les rapports lisibles (1 µm) : supprime le bruit 1e-17.
REPORT_DECIMALS = 6


def quantize(x: float, quantum: float) -> int:
    """Nombre entier de quanta le plus proche (demi vers +∞) ; refuse NaN et ±∞."""
    if not math.isfinite(x):
        raise ValueError(f"métrique non finie : {x!r}")
    return int(math.floor(x / quantum + 0.5))


def tidy(x: float, decimals: int = REPORT_DECIMALS) -> float:
    """Flottant arrondi pour un rapport lisible (−0 ramené à 0)."""
    v = round(float(x), decimals)
    return 0.0 if v == 0.0 else v


def tidy_vec(v: Sequence[float], decimals: int = REPORT_DECIMALS) -> List[float]:
    return [tidy(c, decimals) for c in v]


def canonical_json(obj: Any) -> str:
    """JSON canonique : clés triées, aucune espace, UTF-8 sans échappement, NaN refusé."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def hash_payload(
    *,
    triangles: int,
    vertices: int,
    bounds: Sequence[Sequence[float]],
    material_slots: Sequence[str],
    triangles_per_slot: Sequence[int],
    boundary_edges: int,
    nonmanifold_edges: int,
    inconsistent_edges: int,
    loose_vertices: int,
    components: int,
    surface_area: float,
    volume: Optional[float],
    uv_coverage: Optional[float],
    sockets: Sequence[Dict[str, Any]],
) -> Dict[str, Any]:
    """Métriques canoniques quantifiées (entiers et chaînes uniquement)."""
    lo, hi = bounds
    return {
        "format": METRICS_FORMAT,
        "version": METRICS_VERSION,
        "triangles": int(triangles),
        "vertices": int(vertices),
        "boundsMm": [[quantize(c, LENGTH_QUANTUM_M) for c in lo], [quantize(c, LENGTH_QUANTUM_M) for c in hi]],
        "materialSlots": list(material_slots),
        "trianglesPerSlot": [int(n) for n in triangles_per_slot],
        "edges": {
            "boundary": int(boundary_edges),
            "nonManifold": int(nonmanifold_edges),
            "inconsistent": int(inconsistent_edges),
        },
        "looseVertices": int(loose_vertices),
        "components": int(components),
        "surfaceAreaCm2": quantize(surface_area, AREA_QUANTUM_M2),
        "volumeCm3": None if volume is None else quantize(volume, VOLUME_QUANTUM_M3),
        "uvCoveragePermille": None if uv_coverage is None else quantize(uv_coverage, RATIO_QUANTUM),
        "sockets": [
            {
                "id": s["id"],
                "type": s["type"],
                "role": s["role"],
                "positionMm": [quantize(c, LENGTH_QUANTUM_M) for c in s["position"]],
                "rotation": [quantize(c, ROTATION_QUANTUM) for c in s["rotation"]],
            }
            for s in sockets
        ],
    }


def metrics_hash(payload: Dict[str, Any]) -> str:
    """SHA-256 hexadécimal du JSON canonique des métriques quantifiées."""
    return sha256_hex(canonical_json(payload).encode("utf-8"))


__all__ = [
    "METRICS_FORMAT",
    "METRICS_VERSION",
    "canonical_json",
    "hash_payload",
    "metrics_hash",
    "quantize",
    "sha256_hex",
    "tidy",
    "tidy_vec",
]
