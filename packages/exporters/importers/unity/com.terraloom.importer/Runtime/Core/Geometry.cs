// Maillages générés par l'importeur, directement dans l'espace de Unity : boîte englobante de
// repli, mer, lacs (triangulation par oreilles), rubans des rivières et des chaussées, tabliers
// fermés des ponts.
//
// Sens des faces : dans Unity (main gauche) une face est vue de devant quand ses sommets tournent
// dans le sens horaire ; numériquement, cross(b − a, c − a) pointe alors vers l'EXTÉRIEUR (même
// formule que Mesh.RecalculateNormals). Chaque face est émise avec la normale voulue et l'ordre
// des sommets est choisi pour que ce produit vectoriel lui soit de même sens.

using System;
using System.Collections.Generic;

namespace Terraloom.Importer.Core
{
    public sealed class MeshBuilder
    {
        private readonly List<V3> _positions = new List<V3>();
        private readonly List<V3> _normals = new List<V3>();
        private readonly List<float> _uv = new List<float>();
        private readonly List<int> _indices = new List<int>();

        /// <summary>Triangle (a, b, c) orienté pour que sa face avant regarde vers <paramref name="facing"/> ; normale plate.</summary>
        public void Triangle(V3 a, V3 b, V3 c, V3 facing, float[] uvA = null, float[] uvB = null, float[] uvC = null)
        {
            var n = V3.Cross(b - a, c - a);
            if (n.Length < 1e-12f) return; // triangle dégénéré
            if (V3.Dot(n, facing) < 0)
            {
                var t = b;
                b = c;
                c = t;
                var tu = uvB;
                uvB = uvC;
                uvC = tu;
                n = -n;
            }
            var normal = n.Normalized;
            int i = _positions.Count;
            _positions.Add(a);
            _positions.Add(b);
            _positions.Add(c);
            for (int k = 0; k < 3; k++) _normals.Add(normal);
            AddUv(uvA);
            AddUv(uvB);
            AddUv(uvC);
            _indices.Add(i);
            _indices.Add(i + 1);
            _indices.Add(i + 2);
        }

        private void AddUv(float[] uv)
        {
            _uv.Add(uv == null ? 0 : uv[0]);
            _uv.Add(uv == null ? 0 : uv[1]);
        }

        /// <summary>Quadrilatère (a, b, c, d dans l'ordre du contour) orienté vers <paramref name="facing"/>.</summary>
        public void Quad(V3 a, V3 b, V3 c, V3 d, V3 facing, float[] uvA = null, float[] uvB = null, float[] uvC = null, float[] uvD = null)
        {
            Triangle(a, b, c, facing, uvA, uvB, uvC);
            Triangle(a, c, d, facing, uvA, uvC, uvD);
        }

        public bool IsEmpty => _indices.Count == 0;

        public MeshData Build(string name, string slot)
        {
            var m = new MeshData
            {
                Name = name,
                Positions = _positions.ToArray(),
                Normals = _normals.ToArray(),
                Uv = _uv.ToArray(),
            };
            m.SubMeshes.Add(new SubMeshData { Slot = slot, Material = new GltfMaterial { Name = slot }, Indices = _indices.ToArray() });
            m.ComputeBounds();
            return m;
        }
    }

    public static class Geometry
    {
        public const float DeckThicknessM = 0.4f;
        public const float RoadLiftM = 0.03f;
        private static readonly V3 Up = new V3(0, 1, 0);

        /// <summary>Boîte de min à max (espace de Unity), UV en mètres sur chaque face.</summary>
        public static MeshData Box(V3 min, V3 max, string name, string slot)
        {
            const float eps = 0.01f;
            var lo = min;
            var hi = new V3(Math.Max(max.X, min.X + eps), Math.Max(max.Y, min.Y + eps), Math.Max(max.Z, min.Z + eps));
            var b = new MeshBuilder();
            V3 P(float x, float y, float z) => new V3(x, y, z);
            float sx = hi.X - lo.X, sy = hi.Y - lo.Y, sz = hi.Z - lo.Z;
            float[] U(float u, float v) => new[] { u, v };
            // +Y, −Y
            b.Quad(P(lo.X, hi.Y, lo.Z), P(hi.X, hi.Y, lo.Z), P(hi.X, hi.Y, hi.Z), P(lo.X, hi.Y, hi.Z), Up, U(0, 0), U(sx, 0), U(sx, sz), U(0, sz));
            b.Quad(P(lo.X, lo.Y, lo.Z), P(hi.X, lo.Y, lo.Z), P(hi.X, lo.Y, hi.Z), P(lo.X, lo.Y, hi.Z), -Up, U(0, 0), U(sx, 0), U(sx, sz), U(0, sz));
            // +X, −X
            b.Quad(P(hi.X, lo.Y, lo.Z), P(hi.X, lo.Y, hi.Z), P(hi.X, hi.Y, hi.Z), P(hi.X, hi.Y, lo.Z), new V3(1, 0, 0), U(0, 0), U(sz, 0), U(sz, sy), U(0, sy));
            b.Quad(P(lo.X, lo.Y, lo.Z), P(lo.X, lo.Y, hi.Z), P(lo.X, hi.Y, hi.Z), P(lo.X, hi.Y, lo.Z), new V3(-1, 0, 0), U(0, 0), U(sz, 0), U(sz, sy), U(0, sy));
            // +Z, −Z
            b.Quad(P(lo.X, lo.Y, hi.Z), P(hi.X, lo.Y, hi.Z), P(hi.X, hi.Y, hi.Z), P(lo.X, hi.Y, hi.Z), new V3(0, 0, 1), U(0, 0), U(sx, 0), U(sx, sy), U(0, sy));
            b.Quad(P(lo.X, lo.Y, lo.Z), P(hi.X, lo.Y, lo.Z), P(hi.X, hi.Y, lo.Z), P(lo.X, hi.Y, lo.Z), new V3(0, 0, -1), U(0, 0), U(sx, 0), U(sx, sy), U(0, sy));
            return b.Build(name, slot);
        }

        /// <summary>Plan horizontal carré de côté <paramref name="size"/> centré à l'origine, à la hauteur <paramref name="y"/>.</summary>
        public static MeshData Plane(float size, float y, string name, string slot)
        {
            float h = size / 2;
            var b = new MeshBuilder();
            b.Quad(new V3(-h, y, -h), new V3(h, y, -h), new V3(h, y, h), new V3(-h, y, h), Up, new[] { -h, -h }, new[] { h, -h }, new[] { h, h }, new[] { -h, h });
            return b.Build(name, slot);
        }

        /// <summary>
        /// Triangulation par oreilles d'un polygone simple (x, z) quelconque (sens indifférent).
        /// Renvoie des triplets d'indices, ou null si le contour n'est pas triangulable (auto-intersection).
        /// </summary>
        public static int[] Triangulate(IList<double[]> polygon)
        {
            var pts = new List<int>();
            for (int i = 0; i < polygon.Count; i++)
            {
                // Sommets confondus consécutifs retirés (contour fermé répétant son premier point compris).
                var prev = polygon[pts.Count > 0 ? pts[pts.Count - 1] : (i + polygon.Count - 1) % polygon.Count];
                if (pts.Count > 0 && Math.Abs(prev[0] - polygon[i][0]) < 1e-9 && Math.Abs(prev[1] - polygon[i][1]) < 1e-9) continue;
                pts.Add(i);
            }
            if (pts.Count > 1)
            {
                var first = polygon[pts[0]];
                var last = polygon[pts[pts.Count - 1]];
                if (Math.Abs(first[0] - last[0]) < 1e-9 && Math.Abs(first[1] - last[1]) < 1e-9) pts.RemoveAt(pts.Count - 1);
            }
            if (pts.Count < 3) return null;
            double area = 0;
            for (int i = 0; i < pts.Count; i++)
            {
                var a = polygon[pts[i]];
                var b = polygon[pts[(i + 1) % pts.Count]];
                area += a[0] * b[1] - b[0] * a[1];
            }
            if (Math.Abs(area) < 1e-12) return null;
            double sign = area > 0 ? 1 : -1;
            var result = new List<int>();
            var ring = new List<int>(pts);
            int guard = 0;
            while (ring.Count > 3)
            {
                bool clipped = false;
                for (int i = 0; i < ring.Count; i++)
                {
                    int ia = ring[(i + ring.Count - 1) % ring.Count], ib = ring[i], ic = ring[(i + 1) % ring.Count];
                    var a = polygon[ia];
                    var b = polygon[ib];
                    var c = polygon[ic];
                    double cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
                    if (cross * sign <= 1e-12) continue; // sommet rentrant ou plat
                    bool inside = false;
                    for (int j = 0; j < ring.Count && !inside; j++)
                    {
                        int ip = ring[j];
                        if (ip == ia || ip == ib || ip == ic) continue;
                        inside = InTriangle(polygon[ip], a, b, c, sign);
                    }
                    if (inside) continue;
                    result.Add(ia);
                    result.Add(ib);
                    result.Add(ic);
                    ring.RemoveAt(i);
                    clipped = true;
                    break;
                }
                if (!clipped || ++guard > 4 * polygon.Count + 16) return null;
            }
            result.Add(ring[0]);
            result.Add(ring[1]);
            result.Add(ring[2]);
            // Polygone simple : la somme des aires des triangles égale l'aire du contour.
            double sum = 0;
            for (int t = 0; t < result.Count; t += 3)
            {
                var a = polygon[result[t]];
                var b = polygon[result[t + 1]];
                var c = polygon[result[t + 2]];
                sum += Math.Abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
            }
            if (Math.Abs(sum - Math.Abs(area)) > 1e-6 * Math.Max(1, Math.Abs(area))) return null;
            return result.ToArray();
        }

        private static bool InTriangle(double[] p, double[] a, double[] b, double[] c, double sign)
        {
            double d1 = ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) * sign;
            double d2 = ((c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0])) * sign;
            double d3 = ((a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0])) * sign;
            return d1 >= 0 && d2 >= 0 && d3 >= 0;
        }

        /// <summary>Surface d'un lac (polygone canonique (x, z) à la cote <paramref name="y"/>), faces vers le haut ; null si non triangulable.</summary>
        public static MeshData Lake(IList<double[]> polygon, double y, string name, string slot)
        {
            var tri = Triangulate(polygon);
            if (tri == null) return null;
            var b = new MeshBuilder();
            for (int t = 0; t < tri.Length; t += 3)
            {
                var a = Space.PlanePoint(polygon[tri[t]][0], polygon[tri[t]][1], y);
                var c1 = Space.PlanePoint(polygon[tri[t + 1]][0], polygon[tri[t + 1]][1], y);
                var c2 = Space.PlanePoint(polygon[tri[t + 2]][0], polygon[tri[t + 2]][1], y);
                b.Triangle(a, c1, c2, Up, new[] { a.X, a.Z }, new[] { c1.X, c1.Z }, new[] { c2.X, c2.Z });
            }
            return b.Build(name, slot);
        }

        /// <summary>
        /// Ruban de largeur <paramref name="width"/> le long de la ligne centrale (points canoniques),
        /// relevé de <paramref name="lift"/> ; <paramref name="thickness"/> &gt; 0 ferme un volume
        /// (tablier de pont : dessus, dessous, flancs, extrémités). UV : u en travers, v en mètres le long.
        /// </summary>
        public static MeshData Ribbon(IList<double[]> points, double width, double lift, double thickness, string name, string slot)
        {
            var centers = new List<V3>();
            foreach (var p in points)
            {
                var c = Space.Point(p[0], p[1] + lift, p[2]);
                if (centers.Count == 0 || (centers[centers.Count - 1] - c).Length > 1e-4f) centers.Add(c);
            }
            if (centers.Count < 2) return null;
            int n = centers.Count;
            var lefts = new V3[n];
            var rights = new V3[n];
            var along = new float[n];
            var sides = new V3[n];
            float half = (float)(width / 2);
            for (int i = 0; i < n; i++)
            {
                var prev = centers[Math.Max(i - 1, 0)];
                var next = centers[Math.Min(i + 1, n - 1)];
                var dir = new V3(next.X - prev.X, 0, next.Z - prev.Z);
                if (dir.Length < 1e-6f) dir = new V3(0, 0, 1);
                dir = dir.Normalized;
                // Droite de la marche vue du dessus dans Unity (main gauche) : cross(haut, avant).
                var right = V3.Cross(Up, dir).Normalized;
                sides[i] = right;
                lefts[i] = centers[i] - right * half;
                rights[i] = centers[i] + right * half;
                along[i] = i == 0 ? 0 : along[i - 1] + (centers[i] - centers[i - 1]).Length;
            }
            var b = new MeshBuilder();
            float w = (float)width;
            var down = new V3(0, -(float)thickness, 0);
            for (int i = 0; i < n - 1; i++)
            {
                b.Quad(lefts[i], rights[i], rights[i + 1], lefts[i + 1], Up, new[] { 0f, along[i] }, new[] { w, along[i] }, new[] { w, along[i + 1] }, new[] { 0f, along[i + 1] });
                if (thickness > 0)
                {
                    b.Quad(lefts[i] + down, rights[i] + down, rights[i + 1] + down, lefts[i + 1] + down, -Up, new[] { 0f, along[i] }, new[] { w, along[i] }, new[] { w, along[i + 1] }, new[] { 0f, along[i + 1] });
                    var outLeft = -(sides[i] + sides[i + 1]).Normalized;
                    var outRight = (sides[i] + sides[i + 1]).Normalized;
                    b.Quad(lefts[i], lefts[i + 1], lefts[i + 1] + down, lefts[i] + down, outLeft, Uv(lefts[i]), Uv(lefts[i + 1]), Uv(lefts[i + 1] + down), Uv(lefts[i] + down));
                    b.Quad(rights[i], rights[i + 1], rights[i + 1] + down, rights[i] + down, outRight, Uv(rights[i]), Uv(rights[i + 1]), Uv(rights[i + 1] + down), Uv(rights[i] + down));
                }
            }
            if (thickness > 0)
            {
                var back = (centers[0] - centers[1]);
                back = new V3(back.X, 0, back.Z).Normalized;
                var front = (centers[n - 1] - centers[n - 2]);
                front = new V3(front.X, 0, front.Z).Normalized;
                b.Quad(lefts[0], rights[0], rights[0] + down, lefts[0] + down, back, Uv(lefts[0]), Uv(rights[0]), Uv(rights[0] + down), Uv(lefts[0] + down));
                b.Quad(lefts[n - 1], rights[n - 1], rights[n - 1] + down, lefts[n - 1] + down, front, Uv(lefts[n - 1]), Uv(rights[n - 1]), Uv(rights[n - 1] + down), Uv(lefts[n - 1] + down));
            }
            return b.IsEmpty ? null : b.Build(name, slot);
        }

        private static float[] Uv(V3 v) => new[] { v.X + v.Z, v.Y };
    }
}
