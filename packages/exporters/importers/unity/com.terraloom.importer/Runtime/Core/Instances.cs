// Lots d'instances : tampon TRS_F32_10 -> transformations de Unity, LOD, regroupement des teintes.
//
// TRS_F32_10 = position(3) + quaternion xyzw(4) + échelle(3), float32 little-endian, espace
// canonique MONDE ; transformation T · R · S (contrats). Conversion par Space.cs (z -> −z,
// quaternion (−x, −y, z, w), échelle inchangée) : avec le maillage lui-même converti par Glb.cs,
// l'instance Unity est exactement le symétrique de l'instance canonique.
//
// LOD (ARCHITECTURE.md §5). Le LOD k cède la place au suivant quand la hauteur relative à l'écran
// passe sous minScreenHeight_k, soit à la distance
//     d_k = taille × échelle_max / (2 · minScreenHeight_k · tan(champ / 2))
// (taille = plus grande dimension de la boîte de l'asset). C'est exactement la règle de
// `LODGroup` de Unity (hauteur relative = taille × échelle / (2 · distance · tan(champ / 2)),
// distance au centre de la boîte) : le mode « objets » utilise un LODGroup réglé avec ces
// hauteurs, le mode « instancié » applique la même règle par instance, à chaque caméra.
//
// TEINTES. Les Lit standard de Unity n'ont pas de couleur par instance en rendu instancié : un lot
// teinté est découpé en groupes de couleur proche (coupe médiane déterministe, au plus N groupes)
// dessinés chacun avec sa couleur moyenne ; l'écart maximal est consigné. Le mode « objets »
// applique la teinte exacte de chaque instance.

using System;
using System.Collections.Generic;

namespace Terraloom.Importer.Core
{
    public sealed class InstanceSet
    {
        public int Count;
        /// <summary>Positions, rotations (normalisées) et échelles dans l'espace de Unity.</summary>
        public V3[] Positions;
        public Q4[] Rotations;
        public V3[] Scales;
        /// <summary>Teintes RVBA8 (count × 4) ou null.</summary>
        public byte[] Tints;
        /// <summary>Groupe de teinte de chaque instance (null sans teintes).</summary>
        public int[] TintGroup;
        /// <summary>Teinte moyenne de chaque groupe, RVBA dans [0, 1] (multiplicative, linéaire).</summary>
        public float[][] GroupTints;
        /// <summary>Plus grand écart (composante, sur [0, 1]) entre une teinte et celle de son groupe.</summary>
        public float MaxTintError;
    }

    public static class Instances
    {
        /// <summary>Relit et convertit les <paramref name="count"/> transformations d'un lot.</summary>
        public static InstanceSet Read(byte[] buffer, long byteOffset, int count, long? tintsByteOffset)
        {
            float[] trs = Bytes.Float32LE(buffer, checked((int)byteOffset), count * TerraloomConstants.InstanceStride);
            var set = new InstanceSet { Count = count, Positions = new V3[count], Rotations = new Q4[count], Scales = new V3[count] };
            for (int i = 0; i < count; i++)
            {
                int o = i * TerraloomConstants.InstanceStride;
                for (int k = 0; k < TerraloomConstants.InstanceStride; k++)
                    if (float.IsNaN(trs[o + k]) || float.IsInfinity(trs[o + k]))
                        throw new TerraloomImportException("package.bad_buffer", "instance " + i + " : transformation non finie", "");
                set.Positions[i] = Space.Point(new V3(trs[o], trs[o + 1], trs[o + 2]));
                set.Rotations[i] = Space.Rotation(trs[o + 3], trs[o + 4], trs[o + 5], trs[o + 6]);
                set.Scales[i] = new V3(trs[o + 7], trs[o + 8], trs[o + 9]);
            }
            if (tintsByteOffset.HasValue) set.Tints = Bytes.Slice(buffer, checked((int)tintsByteOffset.Value), count * 4);
            return set;
        }

        /// <summary>
        /// Matrice 4 × 4 T · R · S rangée comme <c>UnityEngine.Matrix4x4</c> (colonne majeure :
        /// m[ligne + 4 · colonne]) ; même résultat que <c>Matrix4x4.TRS</c>.
        /// </summary>
        public static float[] Matrix(V3 p, Q4 q, V3 s)
        {
            float x = q.X, y = q.Y, z = q.Z, w = q.W;
            float xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
            return new[]
            {
                (1 - 2 * (yy + zz)) * s.X, 2 * (xy + wz) * s.X, 2 * (xz - wy) * s.X, 0,
                2 * (xy - wz) * s.Y, (1 - 2 * (xx + zz)) * s.Y, 2 * (yz + wx) * s.Y, 0,
                2 * (xz + wy) * s.Z, 2 * (yz - wx) * s.Z, (1 - 2 * (xx + yy)) * s.Z, 0,
                p.X, p.Y, p.Z, 1,
            };
        }

        public static V3 Apply(float[] m, V3 v)
        {
            return new V3(
                m[0] * v.X + m[4] * v.Y + m[8] * v.Z + m[12],
                m[1] * v.X + m[5] * v.Y + m[9] * v.Z + m[13],
                m[2] * v.X + m[6] * v.Y + m[10] * v.Z + m[14]);
        }

        /// <summary>Plus grande composante (en valeur absolue) d'une échelle.</summary>
        public static float MaxScale(V3 s) => Math.Max(Math.Abs(s.X), Math.Max(Math.Abs(s.Y), Math.Abs(s.Z)));

        /// <summary>
        /// Distance de bascule (m) d'un LOD de hauteur d'écran <paramref name="minScreenHeight"/> pour
        /// un champ vertical <paramref name="fovDeg"/> ; +∞ si la hauteur est nulle (LOD jamais quitté).
        /// </summary>
        public static double LodDistance(double size, double maxScale, double minScreenHeight, double fovDeg)
        {
            if (!(minScreenHeight > 0)) return double.PositiveInfinity;
            double t = Math.Tan(Math.Max(1e-3, Math.Min(179.0, fovDeg)) * Math.PI / 360.0);
            return size * maxScale / (2 * minScreenHeight * t);
        }

        /// <summary>
        /// Regroupe les teintes en au plus <paramref name="maxGroups"/> couleurs (coupe médiane :
        /// on coupe toujours le groupe dont l'étendue d'une composante est la plus grande, à la
        /// médiane de cette composante ; égalités départagées par l'ordre des instances).
        /// Déterministe ; exact dès que le lot a au plus <paramref name="maxGroups"/> teintes distinctes.
        /// </summary>
        public static void GroupTints(InstanceSet set, int maxGroups)
        {
            if (set.Tints == null || maxGroups <= 0)
            {
                set.TintGroup = null;
                set.GroupTints = null;
                set.MaxTintError = 0;
                return;
            }
            int n = set.Count;
            // Teintes distinctes (ordre de première apparition), puis coupe médiane sur elles.
            var distinct = new List<int>();
            var keyOf = new Dictionary<int, int>();
            var weight = new List<int>();
            var instanceKey = new int[n];
            for (int i = 0; i < n; i++)
            {
                int key = set.Tints[i * 4] | (set.Tints[i * 4 + 1] << 8) | (set.Tints[i * 4 + 2] << 16) | (set.Tints[i * 4 + 3] << 24);
                if (!keyOf.TryGetValue(key, out int d))
                {
                    d = distinct.Count;
                    keyOf.Add(key, d);
                    distinct.Add(key);
                    weight.Add(0);
                }
                weight[d]++;
                instanceKey[i] = d;
            }
            var boxes = new List<List<int>>();
            var all = new List<int>();
            for (int d = 0; d < distinct.Count; d++) all.Add(d);
            boxes.Add(all);
            while (boxes.Count < maxGroups)
            {
                int best = -1, bestChannel = 0, bestRange = 0;
                for (int b = 0; b < boxes.Count; b++)
                {
                    if (boxes[b].Count < 2) continue;
                    for (int c = 0; c < 4; c++)
                    {
                        int lo = 255, hi = 0;
                        foreach (int d in boxes[b])
                        {
                            int v = (distinct[d] >> (8 * c)) & 0xFF;
                            if (v < lo) lo = v;
                            if (v > hi) hi = v;
                        }
                        if (hi - lo > bestRange)
                        {
                            bestRange = hi - lo;
                            best = b;
                            bestChannel = c;
                        }
                    }
                }
                if (best < 0) break;
                var box = boxes[best];
                int channel = bestChannel;
                box.Sort((p, q) =>
                {
                    int vp = (distinct[p] >> (8 * channel)) & 0xFF, vq = (distinct[q] >> (8 * channel)) & 0xFF;
                    return vp != vq ? vp.CompareTo(vq) : p.CompareTo(q);
                });
                int half = box.Count / 2;
                boxes[best] = box.GetRange(0, half);
                boxes.Insert(best + 1, box.GetRange(half, box.Count - half));
            }
            var groupOfDistinct = new int[distinct.Count];
            set.GroupTints = new float[boxes.Count][];
            for (int b = 0; b < boxes.Count; b++)
            {
                double r = 0, g = 0, bl = 0, a = 0, total = 0;
                foreach (int d in boxes[b])
                {
                    groupOfDistinct[d] = b;
                    int w = weight[d];
                    r += (distinct[d] & 0xFF) * w;
                    g += ((distinct[d] >> 8) & 0xFF) * w;
                    bl += ((distinct[d] >> 16) & 0xFF) * w;
                    a += ((distinct[d] >> 24) & 0xFF) * w;
                    total += w;
                }
                set.GroupTints[b] = new[] { (float)(r / total / 255), (float)(g / total / 255), (float)(bl / total / 255), (float)(a / total / 255) };
            }
            set.TintGroup = new int[n];
            float err = 0;
            for (int i = 0; i < n; i++)
            {
                int gidx = groupOfDistinct[instanceKey[i]];
                set.TintGroup[i] = gidx;
                for (int c = 0; c < 4; c++) err = Math.Max(err, Math.Abs(set.Tints[i * 4 + c] / 255f - set.GroupTints[gidx][c]));
            }
            set.MaxTintError = err;
        }
    }
}
