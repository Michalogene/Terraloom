"""Déclaration des sockets (connecteurs) d'un asset.

Un socket est exprimé dans le repère de l'asset (Y en haut, façade vers −Z), au format de
``SocketSchema`` des contrats. Le LLM ne donne pas de quaternion : il donne la normale
sortante (+Z du socket) et, au besoin, la direction « haut » (+Y du socket) ; la rotation
est calculée ici, exacte pour les directions alignées sur les axes.
"""

from __future__ import annotations

from typing import Any, Dict, List

from . import mathutil as mu
from .context import ExecContext
from .core import GeometryError
from .schema import Enum, Field, JsonPayload, OpSpec, Slug, Vec

#: « Haut » par défaut d'un socket dont la normale est verticale : vers la façade (−Z).
VERTICAL_DEFAULT_UP = (0.0, 0.0, -1.0)


def socket_rotation(normal: Any, up: Any) -> List[float]:
    """Quaternion [x, y, z, w] du repère (X = Y × Z, Y = haut, Z = normale sortante)."""
    z = mu.normalize(normal)
    if up is None:
        up = (0.0, 1.0, 0.0) if abs(z[1]) < 0.999 else VERTICAL_DEFAULT_UP
    u = mu.normalize(up)
    y_raw = mu.sub(u, mu.scale(z, mu.dot(u, z)))
    if mu.length(y_raw) < 1e-6:
        raise GeometryError("socket : « up » est parallèle à « normal » ; il doit lui être transversal.", code="geometry.socket_frame")
    y = mu.normalize(y_raw)
    x = mu.cross(y, z)
    return list(mu.quat_from_basis(x, y, z))


def build_socket(values: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": values["id"],
        "type": values["type"],
        "role": values["role"],
        "position": [float(c) for c in values["at"]],
        "rotation": socket_rotation(values["normal"], values["up"]),
        "payload": values["payload"],
    }


def exec_socket(values: Dict[str, Any], ctx: ExecContext) -> None:
    ctx.sockets.append(build_socket(values))


SOCKET_OPS: List[OpSpec] = [
    OpSpec(
        "socket",
        "declare",
        "déclare un connecteur (ex. « wall.edge.3m », « spawn.npc », « light.point ») dans le repère de l'asset ; n'ajoute aucune géométrie",
        [
            Field("id", Slug(96, "identifiant de socket", "« edge_left », « seat_1 »"), "identifiant unique du socket (ex. « edge_left »)"),
            Field("type", Slug(96, "type de socket", "« wall.edge.3m », « spawn.npc »"), "type : deux sockets se connectent s'ils ont le même type"),
            Field("role", Enum(("plug", "receptacle", "neutral")), "plug ↔ receptacle, ou neutral ↔ neutral"),
            Field("at", Vec(3), "position en m"),
            Field("normal", Vec(3, -1000.0, 1000.0, nonzero_vector=True, what="direction"), "direction sortante (+Z du socket), ex. [-1, 0, 0] pour le bord gauche"),
            Field("up", Vec(3, -1000.0, 1000.0, nonzero_vector=True, what="direction"), "direction « haut » du socket (+Y) ; absent = +Y, ou −Z si la normale est verticale", None),
            Field("payload", JsonPayload(), "données propres au type (ex. { \"lumens\": 400 } pour « light.point »)", None),
        ],
        execute=exec_socket,
    ),
]
