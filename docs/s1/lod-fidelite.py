"""Fidélité des LOD (lot S1, D-034) : meshoptimizer (attributs pondérés) contre le Decimate « collapse » de Blender,
aux mêmes cibles de triangles, mesurée contre le LOD0 (= la source pleine résolution pour les assets choisis).

    python docs/s1/lod-fidelite.py <dossier des GLB meshoptimizer> <dossier des GLB Blender> <asset> [<asset> ...]

Pour chaque niveau k ≥ 1 : 60 000 points tirés sur la surface du LOD0 (aire, graine fixe) ; leur point le plus proche
sur le niveau réduit (approché par un semis dense de ce niveau, 400 000 points, arbre k-d) donne :
  - l'écart géométrique (mm) ;
  - l'écart d'UV converti en texels d'une texture 2K (2048 px) : le glissement de texture qu'on verrait ;
  - l'écart angulaire des normales interpolées (°) : l'éclairage et la carte de normales du scan.
Moyenne et 95e centile. Outil d'analyse (numpy, scipy), hors du blender-sdk.
"""

import json
import struct
import sys

import numpy as np
from scipy.spatial import cKDTree


def read_glb(path):
    data = open(path, "rb").read()
    length = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + length])
    off = 20 + length
    blen = struct.unpack_from("<I", data, off)[0]
    binary = data[off + 8: off + 8 + blen]
    pos, nrm, uv, idx = [], [], [], []
    base = 0

    def arr(i, comp):
        a = doc["accessors"][i]
        v = doc["bufferViews"][a["bufferView"]]
        o = v.get("byteOffset", 0) + a.get("byteOffset", 0)
        fmt = {5126: "f", 5125: "I", 5123: "H"}[a["componentType"]]
        return np.array(struct.unpack_from("<%d%s" % (a["count"] * comp, fmt), binary, o)).reshape(a["count"], comp) if comp > 1 else np.array(struct.unpack_from("<%d%s" % (a["count"], fmt), binary, o))

    for mesh in doc["meshes"]:
        for p in mesh["primitives"]:
            P = arr(p["attributes"]["POSITION"], 3)
            N = arr(p["attributes"]["NORMAL"], 3)
            T = arr(p["attributes"]["TEXCOORD_0"], 2)
            I = arr(p["indices"], 1)
            pos.append(P); nrm.append(N); uv.append(T); idx.append(I + base)
            base += len(P)
    return np.vstack(pos), np.vstack(nrm), np.vstack(uv), np.concatenate(idx).reshape(-1, 3)


def sample(mesh, n, rng):
    P, N, T, I = mesh
    a, b, c = P[I[:, 0]], P[I[:, 1]], P[I[:, 2]]
    area = 0.5 * np.linalg.norm(np.cross(b - a, c - a), axis=1)
    tri = rng.choice(len(I), size=n, p=area / area.sum())
    r1, r2 = rng.random(n), rng.random(n)
    s = np.sqrt(r1)
    w0, w1, w2 = 1 - s, s * (1 - r2), s * r2
    W = np.stack([w0, w1, w2], 1)[:, :, None]
    t = I[tri]
    pts = (P[t] * W).sum(1)
    nn = (N[t] * W).sum(1)
    nn /= np.linalg.norm(nn, axis=1, keepdims=True)
    uu = (T[t] * W).sum(1)
    return pts, nn, uu


def compare(ref, lod, rng):
    sp, sn, su = sample(ref, 60000, rng)
    lp, ln, lu = sample(lod, 400000, rng)
    d, j = cKDTree(lp).query(sp)
    du = np.linalg.norm(su - lu[j], axis=1) * 2048
    ang = np.degrees(np.arccos(np.clip((sn * ln[j]).sum(1), -1, 1)))
    q = lambda v: (float(np.mean(v)), float(np.percentile(v, 95)))
    return q(d * 1000), q(du), q(ang)


def main():
    mo, bl, assets = sys.argv[1], sys.argv[2], sys.argv[3:]
    print("| Asset | LOD | triangles (mo / bl) | écart mm moy / 95 % (mo) | (bl) | UV texels 2K moy / 95 % (mo) | (bl) | normale ° moy / 95 % (mo) | (bl) |")
    print("|---|---|---|---|---|---|---|---|---|")
    for a in assets:
        ref = read_glb(f"{mo}/{a}.lod0.glb")
        for k in (1, 2, 3):
            m = read_glb(f"{mo}/{a}.lod{k}.glb")
            b = read_glb(f"{bl}/{a}.lod{k}.glb")
            rm = compare(ref, m, np.random.default_rng(7))
            rb = compare(ref, b, np.random.default_rng(7))
            f = lambda t: f"{t[0]:.2f} / {t[1]:.2f}"
            print(f"| {a} | {k} | {len(m[3])} / {len(b[3])} | {f(rm[0])} | {f(rb[0])} | {f(rm[1])} | {f(rb[1])} | {f(rm[2])} | {f(rb[2])} |")


if __name__ == "__main__":
    main()
