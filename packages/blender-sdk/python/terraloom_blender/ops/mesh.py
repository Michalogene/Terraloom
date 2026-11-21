"""Noyau de maillage pur (aucune dépendance) : la géométrie de travail de l'interpréteur.

Un ``Mesh`` est une liste de sommets (repère local d'asset : Y en haut, mètres) et de faces
polygonales (n-gones, n ≥ 3) orientées dans le sens direct vu de l'extérieur : la normale de
Newell pointe vers l'extérieur du solide. Chaque face porte un indice d'emplacement matériau
(table du programme) et un drapeau de lissage.

Toutes les primitives et opérations pures produisent des surfaces fermées, variétés et
orientées vers l'extérieur (vérifié par les tests : chaque arête est partagée par exactement
deux faces, parcourue une fois dans chaque sens, et le volume signé est positif). Seul le
plan est volontairement ouvert.
"""

from __future__ import annotations

import hashlib
import math
import struct
from typing import Dict, Iterable, List, NamedTuple, Optional, Sequence, Tuple

from . import mathutil as mu

Vec3 = Tuple[float, float, float]
Face = Tuple[int, ...]


class Counts(NamedTuple):
    """Effectifs exacts d'un maillage : sommets, arêtes, faces, coins (somme des degrés des faces)."""

    vertices: int
    edges: int
    faces: int
    corners: int

    @property
    def triangles(self) -> int:
        """Triangles après triangulation (une face à n côtés -> n - 2 triangles)."""
        return self.corners - 2 * self.faces

    def times(self, k: int) -> "Counts":
        return Counts(self.vertices * k, self.edges * k, self.faces * k, self.corners * k)

    def plus(self, other: "Counts") -> "Counts":
        return Counts(
            self.vertices + other.vertices,
            self.edges + other.edges,
            self.faces + other.faces,
            self.corners + other.corners,
        )


class Topology(NamedTuple):
    edges: int
    boundary_edges: int
    nonmanifold_edges: int
    inconsistent_edges: int

    @property
    def closed_manifold(self) -> bool:
        return self.boundary_edges == 0 and self.nonmanifold_edges == 0 and self.inconsistent_edges == 0


class Mesh:
    __slots__ = ("verts", "faces", "mats", "smooth")

    def __init__(
        self,
        verts: Optional[List[Vec3]] = None,
        faces: Optional[List[Face]] = None,
        mats: Optional[List[int]] = None,
        smooth: Optional[List[bool]] = None,
    ) -> None:
        self.verts: List[Vec3] = verts if verts is not None else []
        self.faces: List[Face] = faces if faces is not None else []
        n = len(self.faces)
        self.mats: List[int] = mats if mats is not None else [0] * n
        self.smooth: List[bool] = smooth if smooth is not None else [False] * n
        if len(self.mats) != n or len(self.smooth) != n:
            raise ValueError("mats et smooth doivent avoir une entrée par face")

    # ------------------------------------------------------------------ construction

    def copy(self) -> "Mesh":
        return Mesh(list(self.verts), list(self.faces), list(self.mats), list(self.smooth))

    def extend(self, other: "Mesh") -> None:
        """Ajoute les sommets et faces de ``other`` (coquille disjointe, aucune soudure)."""
        base = len(self.verts)
        self.verts.extend(other.verts)
        if base == 0:
            self.faces.extend(other.faces)
        else:
            self.faces.extend(tuple(i + base for i in f) for f in other.faces)
        self.mats.extend(other.mats)
        self.smooth.extend(other.smooth)

    @staticmethod
    def join(meshes: Iterable["Mesh"]) -> "Mesh":
        out = Mesh()
        for m in meshes:
            out.extend(m)
        return out

    def transformed(self, m: mu.Affine) -> "Mesh":
        """Image par une transformation affine ; une symétrie (det < 0) retourne les faces
        pour que les normales restent sortantes."""
        verts = [mu.apply_point(m, v) for v in self.verts]
        if mu.linear_det(m) < 0.0:
            faces = [_reverse(f) for f in self.faces]
        else:
            faces = list(self.faces)
        return Mesh(verts, faces, list(self.mats), list(self.smooth))

    def flipped(self) -> "Mesh":
        return Mesh(list(self.verts), [_reverse(f) for f in self.faces], list(self.mats), list(self.smooth))

    def set_material(self, index: int) -> None:
        self.mats = [index] * len(self.faces)

    def set_smooth(self, flag: bool) -> None:
        self.smooth = [flag] * len(self.faces)

    # ------------------------------------------------------------------ mesures

    def counts(self) -> Counts:
        edges = set()
        corners = 0
        for f in self.faces:
            n = len(f)
            corners += n
            for k in range(n):
                a, b = f[k], f[(k + 1) % n]
                edges.add((a, b) if a < b else (b, a))
        return Counts(len(self.verts), len(edges), len(self.faces), corners)

    @property
    def triangle_count(self) -> int:
        return sum(len(f) for f in self.faces) - 2 * len(self.faces)

    def bounds(self) -> Tuple[Vec3, Vec3]:
        if not self.verts:
            return ((0.0, 0.0, 0.0), (0.0, 0.0, 0.0))
        xs = [v[0] for v in self.verts]
        ys = [v[1] for v in self.verts]
        zs = [v[2] for v in self.verts]
        return ((min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs)))

    def face_newell(self, i: int) -> Vec3:
        """Normale de Newell non normalisée (sa norme vaut deux fois l'aire de la face)."""
        f = self.faces[i]
        v = self.verts
        nx = ny = nz = 0.0
        n = len(f)
        for k in range(n):
            a = v[f[k]]
            b = v[f[(k + 1) % n]]
            nx += (a[1] - b[1]) * (a[2] + b[2])
            ny += (a[2] - b[2]) * (a[0] + b[0])
            nz += (a[0] - b[0]) * (a[1] + b[1])
        return (nx, ny, nz)

    def face_area(self, i: int) -> float:
        return 0.5 * mu.length(self.face_newell(i))

    def surface_area(self) -> float:
        return sum(self.face_area(i) for i in range(len(self.faces)))

    def signed_volume(self) -> float:
        """Volume signé (théorème de flux, éventail de chaque face) : > 0 si orienté vers l'extérieur."""
        v = self.verts
        total = 0.0
        for f in self.faces:
            p0 = v[f[0]]
            for k in range(1, len(f) - 1):
                total += mu.dot(p0, mu.cross(v[f[k]], v[f[k + 1]]))
        return total / 6.0

    def vertex_normals(self) -> List[Vec3]:
        """Normales de sommet pondérées par l'aire (somme des normales de Newell des faces)."""
        acc = [[0.0, 0.0, 0.0] for _ in self.verts]
        for i, f in enumerate(self.faces):
            n = self.face_newell(i)
            for vi in f:
                a = acc[vi]
                a[0] += n[0]
                a[1] += n[1]
                a[2] += n[2]
        out: List[Vec3] = []
        for a in acc:
            ln = math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])
            out.append((a[0] / ln, a[1] / ln, a[2] / ln) if ln > 0.0 else (0.0, 0.0, 0.0))
        return out

    def topology(self) -> Topology:
        """Bilan des arêtes : bord (1 face), non variété (> 2 faces), orientation incohérente."""
        directed: Dict[Tuple[int, int], int] = {}
        for f in self.faces:
            n = len(f)
            for k in range(n):
                e = (f[k], f[(k + 1) % n])
                directed[e] = directed.get(e, 0) + 1
        undirected: Dict[Tuple[int, int], Tuple[int, int]] = {}
        for (a, b), c in directed.items():
            key = (a, b) if a < b else (b, a)
            fwd, bwd = undirected.get(key, (0, 0))
            if a < b:
                fwd += c
            else:
                bwd += c
            undirected[key] = (fwd, bwd)
        boundary = nonmanifold = inconsistent = 0
        for fwd, bwd in undirected.values():
            total = fwd + bwd
            if total == 1:
                boundary += 1
            elif total > 2:
                nonmanifold += 1
            elif fwd != 1 or bwd != 1:
                inconsistent += 1
        return Topology(len(undirected), boundary, nonmanifold, inconsistent)

    def problems(self, min_area: float = 1e-12) -> List[str]:
        """Défauts structurels (vide si le maillage est sain). Utilisé par les tests et en garde-fou."""
        out: List[str] = []
        nv = len(self.verts)
        for vi, p in enumerate(self.verts):
            if not (math.isfinite(p[0]) and math.isfinite(p[1]) and math.isfinite(p[2])):
                out.append(f"sommet {vi} non fini")
        for i, f in enumerate(self.faces):
            if len(f) < 3:
                out.append(f"face {i} à moins de 3 sommets")
                continue
            if len(set(f)) != len(f):
                out.append(f"face {i} avec un sommet répété")
            if any(k < 0 or k >= nv for k in f):
                out.append(f"face {i} hors des sommets")
                continue
            if self.face_area(i) <= min_area:
                out.append(f"face {i} d'aire nulle")
        return out

    def geometry_hash(self, quantum: float = 1e-5) -> str:
        """SHA-256 d'une forme canonique quantifiée (10 µm) : diagnostic de reproductibilité."""
        h = hashlib.sha256()
        h.update(struct.pack("<II", len(self.verts), len(self.faces)))
        inv = 1.0 / quantum
        for p in self.verts:
            h.update(struct.pack("<qqq", int(round(p[0] * inv)), int(round(p[1] * inv)), int(round(p[2] * inv))))
        for f, m, s in zip(self.faces, self.mats, self.smooth):
            h.update(struct.pack("<HB?", len(f), m, s))
            h.update(struct.pack(f"<{len(f)}I", *f))
        return h.hexdigest()


def _reverse(f: Sequence[int]) -> Face:
    """Inverse le sens de parcours en gardant le premier sommet (même éventail de triangulation)."""
    return (f[0],) + tuple(reversed(f[1:]))
