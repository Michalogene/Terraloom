// Lecteur GLB (glTF 2.0 binaire) -> maillages dans l'espace de Unity, sans dépendance.
//
// Unity n'a pas d'importeur glTF intégré ; ce lecteur couvre ce que produit le blender-sdk (C9 :
// un nœud par asset, une primitive par emplacement matériau nommé par sa classe PBR, POSITION,
// NORMAL, TEXCOORD_0, indices 16 ou 32 bits, sockets en nœuds enfants sans maillage) et, plus
// largement, le glTF 2.0 statique non compressé : hiérarchie de nœuds (matrice ou TRS, symétries
// comprises), primitives triangles avec ou sans indices, vues entrelacées (byteStride), tampons
// en `data:` base64, UV entières normalisées. Refusés avec un message (avertissement
// `asset.glb_invalid` : l'asset retombe sur sa boîte englobante) : extensions requises (Draco,
// meshopt, KHR_mesh_quantization…), accesseurs creux, tampons externes, primitives non
// triangulaires, données hors de leur tampon, indices hors limites.
//
// Conversion (Space.cs) : z -> −z sur positions et normales, ordre des triangles inversé,
// UV (u, v) -> (u, −v). −v et non 1 − v : la texture de Unity a son origine en bas, celle de glTF
// en haut ; la ligne de l'image lue en v est la même pour −v à un entier près, donc pour toute
// texture RÉPÉTÉE quelle que soit l'échelle 1 / tilingM des UV (les UV du blender-sdk sont en
// mètres, C9), alors que 1 − v la décalerait de 1 / tilingM. Les primitives qui partagent un
// matériau (même nom) sont fusionnées en un sous-maillage.

using System;
using System.Collections.Generic;
using System.Globalization;

namespace Terraloom.Importer.Core
{
    /// <summary>Matériau glTF (facteurs PBR), utilisé quand l'emplacement n'est pas lié par le paquet.</summary>
    public sealed class GltfMaterial
    {
        public string Name = "";
        /// <summary>Facteur de couleur de base LINÉAIRE (glTF), RVBA.</summary>
        public float[] BaseColor = { 1, 1, 1, 1 };
        public float Metallic = 1, Roughness = 1;
        public bool DoubleSided;
    }

    public sealed class SubMeshData
    {
        /// <summary>Nom de l'emplacement (= nom du matériau glTF ; vide si la primitive n'a pas de matériau).</summary>
        public string Slot;
        public GltfMaterial Material;
        /// <summary>Triangles dans l'ordre de Unity (face avant en sens horaire).</summary>
        public int[] Indices;
    }

    /// <summary>Maillage prêt pour <c>UnityEngine.Mesh</c> (espace de Unity).</summary>
    public sealed class MeshData
    {
        public string Name = "";
        public V3[] Positions;
        /// <summary>Normales (null : à recalculer).</summary>
        public V3[] Normals;
        /// <summary>UV0, deux flottants par sommet (null si absentes).</summary>
        public float[] Uv;
        public List<SubMeshData> SubMeshes = new List<SubMeshData>();
        public V3 BoundsMin, BoundsMax;

        public int VertexCount => Positions.Length;

        public int TriangleCount
        {
            get
            {
                int t = 0;
                foreach (var s in SubMeshes) t += s.Indices.Length / 3;
                return t;
            }
        }

        public void ComputeBounds()
        {
            if (Positions.Length == 0)
            {
                BoundsMin = BoundsMax = new V3(0, 0, 0);
                return;
            }
            var lo = Positions[0];
            var hi = Positions[0];
            foreach (var p in Positions)
            {
                lo = V3.Min(lo, p);
                hi = V3.Max(hi, p);
            }
            BoundsMin = lo;
            BoundsMax = hi;
        }
    }

    public sealed class GlbException : Exception
    {
        public GlbException(string message) : base(message)
        {
        }
    }

    public static class Glb
    {
        private const uint Magic = 0x46546C67;
        private const uint ChunkJson = 0x4E4F534A;
        private const uint ChunkBin = 0x004E4942;
        private const int MaxNodeDepth = 64;

        private sealed class Doc
        {
            public JsonValue Json;
            public byte[][] Buffers;
        }

        /// <summary>Lit un GLB et renvoie son maillage (toutes les primitives de la scène, transformations appliquées).</summary>
        public static MeshData Read(byte[] glb, string name)
        {
            var doc = Parse(glb);
            return Flatten(doc, name);
        }

        private static Doc Parse(byte[] b)
        {
            if (b == null || b.Length < 20) throw new GlbException("fichier trop court");
            if (Bytes.U32LE(b, 0) != Magic) throw new GlbException("signature « glTF » absente");
            if (Bytes.U32LE(b, 4) != 2) throw new GlbException("version " + Bytes.U32LE(b, 4) + " (glTF 2 attendu)");
            uint length = Bytes.U32LE(b, 8);
            if (length > b.Length) throw new GlbException("longueur déclarée " + length + " > taille du fichier " + b.Length);
            int o = 12;
            JsonValue json = null;
            byte[] bin = null;
            while (o + 8 <= length)
            {
                uint clen = Bytes.U32LE(b, o);
                uint ctype = Bytes.U32LE(b, o + 4);
                if (o + 8L + clen > length) throw new GlbException("bloc tronqué");
                if (ctype == ChunkJson)
                {
                    if (json != null) throw new GlbException("deux blocs JSON");
                    try
                    {
                        json = JsonParser.ParseUtf8(Bytes.Slice(b, o + 8, (int)clen).TrimTrailingPadding());
                    }
                    catch (JsonParseException e)
                    {
                        throw new GlbException("JSON illisible : " + e.Message);
                    }
                }
                else if (ctype == ChunkBin)
                {
                    if (bin != null) throw new GlbException("deux blocs binaires");
                    if (json == null) throw new GlbException("bloc binaire avant le bloc JSON");
                    bin = Bytes.Slice(b, o + 8, (int)clen);
                }
                o += 8 + (int)clen;
            }
            if (json == null || !json.IsObject) throw new GlbException("bloc JSON absent");
            var asset = json.Get("asset");
            if (asset == null || asset.Get("version") == null || !asset["version"].IsString || !asset["version"].AsString.StartsWith("2.", StringComparison.Ordinal))
                throw new GlbException("asset.version 2.x attendu");
            var required = json.Get("extensionsRequired");
            if (required != null && required.IsArray && required.Count > 0)
            {
                var names = new List<string>();
                foreach (var r in required.Items) names.Add(r.IsString ? r.AsString : r.ToString());
                throw new GlbException("extensions requises non prises en charge : " + string.Join(", ", names));
            }
            var buffers = json.Get("buffers");
            var data = new byte[buffers == null ? 0 : buffers.Count][];
            for (int i = 0; i < data.Length; i++)
            {
                var buf = buffers[i];
                long declared = Num(buf, "byteLength", "buffers[" + i + "]");
                var uri = buf.Get("uri");
                if (uri == null)
                {
                    if (i != 0 || bin == null) throw new GlbException("buffers[" + i + "] sans URI et sans bloc binaire");
                    if (declared > bin.Length) throw new GlbException("buffers[0] annonce " + declared + " octets, le bloc binaire en a " + bin.Length);
                    data[i] = bin;
                }
                else if (uri.IsString && uri.AsString.StartsWith("data:", StringComparison.Ordinal))
                {
                    string s = uri.AsString;
                    int comma = s.IndexOf(',');
                    if (comma < 0 || !s.Substring(0, comma).EndsWith(";base64", StringComparison.Ordinal)) throw new GlbException("buffers[" + i + "] : URI data: base64 attendue");
                    try
                    {
                        data[i] = Convert.FromBase64String(s.Substring(comma + 1));
                    }
                    catch (FormatException)
                    {
                        throw new GlbException("buffers[" + i + "] : base64 invalide");
                    }
                    if (declared > data[i].Length) throw new GlbException("buffers[" + i + "] plus court que déclaré");
                }
                else
                {
                    throw new GlbException("buffers[" + i + "] : tampon externe non pris en charge (GLB autonome attendu)");
                }
            }
            return new Doc { Json = json, Buffers = data };
        }

        private static byte[] TrimTrailingPadding(this byte[] json)
        {
            int n = json.Length;
            while (n > 0 && (json[n - 1] == 0x20 || json[n - 1] == 0)) n--;
            return n == json.Length ? json : Bytes.Slice(json, 0, n);
        }

        private static long Num(JsonValue o, string key, string path, long def = -1)
        {
            var v = o?.Get(key);
            if (v == null)
            {
                if (def >= 0) return def;
                throw new GlbException(path + "." + key + " manquant");
            }
            if (!v.IsNumber || v.AsNumber != Math.Floor(v.AsNumber) || v.AsNumber < 0 || v.AsNumber > int.MaxValue) throw new GlbException(path + "." + key + " : entier positif attendu");
            return (long)v.AsNumber;
        }

        private static JsonValue At(JsonValue doc, string array, long index, string from)
        {
            var a = doc.Get(array);
            if (a == null || !a.IsArray || index < 0 || index >= a.Count) throw new GlbException(from + " : " + array + "[" + index + "] inexistant");
            return a[(int)index];
        }

        // ---------- accesseurs ----------

        private static int ComponentSize(long type)
        {
            switch (type)
            {
                case 5120: case 5121: return 1;
                case 5122: case 5123: return 2;
                case 5125: case 5126: return 4;
                default: throw new GlbException("componentType " + type + " inconnu");
            }
        }

        private static int Components(string type)
        {
            switch (type)
            {
                case "SCALAR": return 1;
                case "VEC2": return 2;
                case "VEC3": return 3;
                case "VEC4": return 4;
                case "MAT2": return 4;
                case "MAT3": return 9;
                case "MAT4": return 16;
                default: throw new GlbException("type d'accesseur « " + type + " » inconnu");
            }
        }

        /// <summary>Accesseur lu en flottants (normalisation glTF des entiers si `normalized`).</summary>
        private static float[] ReadFloats(Doc doc, long accessorIndex, int expectedComponents, string what)
        {
            var acc = At(doc.Json, "accessors", accessorIndex, what);
            string path = "accessors[" + accessorIndex + "]";
            if (acc.Get("sparse") != null) throw new GlbException(path + " : accesseur creux non pris en charge");
            int comps = Components(acc.Get("type") != null && acc["type"].IsString ? acc["type"].AsString : "");
            if (comps != expectedComponents) throw new GlbException(what + " : " + expectedComponents + " composantes attendues, " + comps + " trouvées");
            long ctype = Num(acc, "componentType", path);
            bool normalized = acc.Get("normalized") != null && acc["normalized"].IsBool && acc["normalized"].AsBool;
            if (ctype != 5126 && !normalized) throw new GlbException(what + " : flottants ou entiers normalisés attendus");
            long count = Num(acc, "count", path);
            var result = new float[count * comps];
            if (acc.Get("bufferView") == null) return result; // glTF : accesseur sans vue = zéros
            Locate(doc, acc, path, comps, ctype, count, out byte[] buffer, out long start, out int stride);
            int cs = ComponentSize(ctype);
            for (long i = 0; i < count; i++)
            {
                long o = start + i * stride;
                for (int c = 0; c < comps; c++)
                {
                    int p = (int)(o + c * cs);
                    float v;
                    switch (ctype)
                    {
                        case 5126: v = BitConverter.IsLittleEndian ? BitConverter.ToSingle(buffer, p) : BitConverter.ToSingle(new[] { buffer[p + 3], buffer[p + 2], buffer[p + 1], buffer[p] }, 0); break;
                        case 5121: v = buffer[p] / 255f; break;
                        case 5120: v = Math.Max((sbyte)buffer[p] / 127f, -1f); break;
                        case 5123: v = Bytes.U16LE(buffer, p) / 65535f; break;
                        case 5122: v = Math.Max((short)Bytes.U16LE(buffer, p) / 32767f, -1f); break;
                        default: throw new GlbException(what + " : type de composante " + ctype + " non pris en charge");
                    }
                    if (float.IsNaN(v) || float.IsInfinity(v)) throw new GlbException(what + " : valeur non finie");
                    result[i * comps + c] = v;
                }
            }
            return result;
        }

        private static int[] ReadIndices(Doc doc, long accessorIndex, int vertexCount, string what)
        {
            var acc = At(doc.Json, "accessors", accessorIndex, what);
            string path = "accessors[" + accessorIndex + "]";
            if (acc.Get("sparse") != null) throw new GlbException(path + " : accesseur creux non pris en charge");
            if (!(acc.Get("type") != null && acc["type"].IsString && acc["type"].AsString == "SCALAR")) throw new GlbException(what + " : indices SCALAR attendus");
            long ctype = Num(acc, "componentType", path);
            if (ctype != 5121 && ctype != 5123 && ctype != 5125) throw new GlbException(what + " : indices entiers non signés attendus");
            long count = Num(acc, "count", path);
            var result = new int[count];
            if (acc.Get("bufferView") == null) throw new GlbException(what + " : indices sans vue");
            Locate(doc, acc, path, 1, ctype, count, out byte[] buffer, out long start, out int stride);
            for (long i = 0; i < count; i++)
            {
                int p = (int)(start + i * stride);
                long v = ctype == 5121 ? buffer[p] : ctype == 5123 ? Bytes.U16LE(buffer, p) : Bytes.U32LE(buffer, p);
                if (v >= vertexCount) throw new GlbException(what + " : indice " + v + " ≥ " + vertexCount + " sommets");
                result[i] = (int)v;
            }
            return result;
        }

        private static void Locate(Doc doc, JsonValue acc, string path, int comps, long ctype, long count, out byte[] buffer, out long start, out int stride)
        {
            long viewIndex = Num(acc, "bufferView", path);
            var view = At(doc.Json, "bufferViews", viewIndex, path);
            string vpath = "bufferViews[" + viewIndex + "]";
            long bufferIndex = Num(view, "buffer", vpath);
            if (bufferIndex >= doc.Buffers.Length) throw new GlbException(vpath + " : tampon " + bufferIndex + " inexistant");
            buffer = doc.Buffers[bufferIndex];
            long viewOffset = Num(view, "byteOffset", vpath, 0);
            long viewLength = Num(view, "byteLength", vpath);
            if (viewOffset + viewLength > buffer.Length) throw new GlbException(vpath + " hors de son tampon");
            int elem = comps * ComponentSize(ctype);
            long declaredStride = Num(view, "byteStride", vpath, 0);
            stride = declaredStride > 0 ? (int)declaredStride : elem;
            if (stride < elem) throw new GlbException(vpath + " : byteStride " + stride + " < taille d'un élément " + elem);
            long accOffset = Num(acc, "byteOffset", path, 0);
            start = viewOffset + accOffset;
            if (count > 0 && accOffset + (count - 1) * stride + elem > viewLength) throw new GlbException(path + " déborde de sa vue");
        }

        // ---------- scène ----------

        private static double[] NodeMatrix(JsonValue node, string path)
        {
            var m = node.Get("matrix");
            if (m != null)
            {
                if (!m.IsArray || m.Count != 16) throw new GlbException(path + ".matrix : 16 nombres attendus");
                var r = new double[16];
                for (int i = 0; i < 16; i++) r[i] = m[i].AsNumber; // colonne majeure
                return r;
            }
            double tx = 0, ty = 0, tz = 0, qx = 0, qy = 0, qz = 0, qw = 1, sx = 1, sy = 1, sz = 1;
            var t = node.Get("translation");
            if (t != null)
            {
                if (!t.IsArray || t.Count != 3) throw new GlbException(path + ".translation invalide");
                tx = t[0].AsNumber; ty = t[1].AsNumber; tz = t[2].AsNumber;
            }
            var q = node.Get("rotation");
            if (q != null)
            {
                if (!q.IsArray || q.Count != 4) throw new GlbException(path + ".rotation invalide");
                qx = q[0].AsNumber; qy = q[1].AsNumber; qz = q[2].AsNumber; qw = q[3].AsNumber;
                double n = Math.Sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
                if (!(n > 0)) throw new GlbException(path + ".rotation nulle");
                qx /= n; qy /= n; qz /= n; qw /= n;
            }
            var s = node.Get("scale");
            if (s != null)
            {
                if (!s.IsArray || s.Count != 3) throw new GlbException(path + ".scale invalide");
                sx = s[0].AsNumber; sy = s[1].AsNumber; sz = s[2].AsNumber;
            }
            // R (colonnes) × S, puis translation.
            double xx = qx * qx, yy = qy * qy, zz = qz * qz, xy = qx * qy, xz = qx * qz, yz = qy * qz, wx = qw * qx, wy = qw * qy, wz = qw * qz;
            return new[]
            {
                (1 - 2 * (yy + zz)) * sx, 2 * (xy + wz) * sx, 2 * (xz - wy) * sx, 0,
                2 * (xy - wz) * sy, (1 - 2 * (xx + zz)) * sy, 2 * (yz + wx) * sy, 0,
                2 * (xz + wy) * sz, 2 * (yz - wx) * sz, (1 - 2 * (xx + yy)) * sz, 0,
                tx, ty, tz, 1,
            };
        }

        private static double[] Multiply(double[] a, double[] b)
        {
            var r = new double[16];
            for (int col = 0; col < 4; col++)
                for (int row = 0; row < 4; row++)
                {
                    double s = 0;
                    for (int k = 0; k < 4; k++) s += a[k * 4 + row] * b[col * 4 + k];
                    r[col * 4 + row] = s;
                }
            return r;
        }

        private static readonly double[] IdentityMatrix = { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 };

        private sealed class Accum
        {
            public readonly List<V3> Positions = new List<V3>();
            public readonly List<V3> Normals = new List<V3>();
            public readonly List<float> Uv = new List<float>();
            public bool AllNormals = true, AllUv = true;
            public readonly List<string> SlotOrder = new List<string>();
            public readonly Dictionary<string, List<int>> Slots = new Dictionary<string, List<int>>(StringComparer.Ordinal);
            public readonly Dictionary<string, GltfMaterial> Materials = new Dictionary<string, GltfMaterial>(StringComparer.Ordinal);
            public int Primitives;
        }

        private static MeshData Flatten(Doc doc, string name)
        {
            var json = doc.Json;
            var nodes = json.Get("nodes");
            var roots = new List<long>();
            var scenes = json.Get("scenes");
            if (scenes != null && scenes.IsArray && scenes.Count > 0)
            {
                long sceneIndex = json.Get("scene") != null ? Num(json, "scene", "(racine)") : 0;
                var scene = At(json, "scenes", sceneIndex, "scene");
                var list = scene.Get("nodes");
                if (list != null)
                    foreach (var n in list.Items) roots.Add((long)n.AsNumber);
            }
            else if (nodes != null)
            {
                var children = new HashSet<long>();
                foreach (var n in nodes.Items)
                {
                    var ch = n.Get("children");
                    if (ch != null)
                        foreach (var c in ch.Items) children.Add((long)c.AsNumber);
                }
                for (long i = 0; i < nodes.Count; i++)
                    if (!children.Contains(i)) roots.Add(i);
            }
            var acc = new Accum();
            var visiting = new HashSet<long>();
            foreach (long r in roots) Visit(doc, r, IdentityMatrix, acc, visiting, 0);
            if (acc.Primitives == 0) throw new GlbException("aucun maillage dans la scène");

            var mesh = new MeshData { Name = name };
            int count = acc.Positions.Count;
            mesh.Positions = new V3[count];
            for (int i = 0; i < count; i++) mesh.Positions[i] = Space.Point(acc.Positions[i]);
            if (acc.AllNormals)
            {
                mesh.Normals = new V3[count];
                for (int i = 0; i < count; i++) mesh.Normals[i] = Space.Point(acc.Normals[i]);
            }
            if (acc.AllUv)
            {
                mesh.Uv = new float[count * 2];
                for (int i = 0; i < count; i++)
                {
                    mesh.Uv[i * 2] = acc.Uv[i * 2];
                    mesh.Uv[i * 2 + 1] = -acc.Uv[i * 2 + 1];
                }
            }
            foreach (string slot in acc.SlotOrder)
            {
                var tri = acc.Slots[slot];
                var idx = new int[tri.Count];
                for (int t = 0; t < tri.Count; t += 3)
                {
                    // Symétrie z -> −z : la face avant change de sens, on permute b et c.
                    idx[t] = tri[t];
                    idx[t + 1] = tri[t + 2];
                    idx[t + 2] = tri[t + 1];
                }
                mesh.SubMeshes.Add(new SubMeshData { Slot = slot, Material = acc.Materials[slot], Indices = idx });
            }
            mesh.ComputeBounds();
            return mesh;
        }

        private static void Visit(Doc doc, long index, double[] parent, Accum acc, HashSet<long> visiting, int depth)
        {
            if (depth > MaxNodeDepth) throw new GlbException("hiérarchie de nœuds de plus de " + MaxNodeDepth + " niveaux");
            if (!visiting.Add(index)) throw new GlbException("nœud " + index + " visité deux fois (cycle ou nœud partagé)");
            var node = At(doc.Json, "nodes", index, "scène");
            string path = "nodes[" + index + "]";
            var world = Multiply(parent, NodeMatrix(node, path));
            if (node.Get("mesh") != null) AddMesh(doc, Num(node, "mesh", path), world, acc);
            var children = node.Get("children");
            if (children != null)
                foreach (var c in children.Items) Visit(doc, (long)c.AsNumber, world, acc, visiting, depth + 1);
        }

        private static GltfMaterial MaterialOf(Doc doc, JsonValue prim)
        {
            var m = new GltfMaterial();
            if (prim.Get("material") == null) return m;
            var mat = At(doc.Json, "materials", Num(prim, "material", "primitive"), "primitive");
            if (mat.Get("name") != null && mat["name"].IsString) m.Name = mat["name"].AsString;
            var pbr = mat.Get("pbrMetallicRoughness");
            if (pbr != null && pbr.IsObject)
            {
                var bc = pbr.Get("baseColorFactor");
                if (bc != null && bc.IsArray && bc.Count == 4)
                    for (int i = 0; i < 4; i++) m.BaseColor[i] = Math.Max(0f, Math.Min(1f, bc[i].AsFloat));
                if (pbr.Get("metallicFactor") != null && pbr["metallicFactor"].IsNumber) m.Metallic = Math.Max(0f, Math.Min(1f, pbr["metallicFactor"].AsFloat));
                if (pbr.Get("roughnessFactor") != null && pbr["roughnessFactor"].IsNumber) m.Roughness = Math.Max(0f, Math.Min(1f, pbr["roughnessFactor"].AsFloat));
            }
            m.DoubleSided = mat.Get("doubleSided") != null && mat["doubleSided"].IsBool && mat["doubleSided"].AsBool;
            return m;
        }

        private static void AddMesh(Doc doc, long meshIndex, double[] world, Accum acc)
        {
            var mesh = At(doc.Json, "meshes", meshIndex, "nœud");
            var prims = mesh.Get("primitives");
            if (prims == null || !prims.IsArray) throw new GlbException("meshes[" + meshIndex + "] sans primitives");
            // Matrice des normales : inverse transposée de la partie 3 × 3 ; déterminant négatif -> faces retournées.
            double a = world[0], b = world[4], c = world[8], d = world[1], e = world[5], f = world[9], g = world[2], h = world[6], k = world[10];
            double det = a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g);
            if (!(Math.Abs(det) > 1e-20)) throw new GlbException("transformation de nœud dégénérée");
            double[] nm =
            {
                (e * k - f * h) / det, -(b * k - c * h) / det, (b * f - c * e) / det,
                -(d * k - f * g) / det, (a * k - c * g) / det, -(a * f - c * d) / det,
                (d * h - e * g) / det, -(a * h - b * g) / det, (a * e - b * d) / det,
            };
            bool flip = det < 0;
            for (int p = 0; p < prims.Count; p++)
            {
                var prim = prims[p];
                string what = "meshes[" + meshIndex + "].primitives[" + p + "]";
                long mode = Num(prim, "mode", what, 4);
                if (mode != 4) throw new GlbException(what + " : mode " + mode + " (triangles attendus)");
                var attrs = prim.Get("attributes");
                if (attrs == null || attrs.Get("POSITION") == null) throw new GlbException(what + " : POSITION absent");
                if (prim.Get("targets") != null) throw new GlbException(what + " : cibles de morphose non prises en charge");
                float[] pos = ReadFloats(doc, Num(attrs, "POSITION", what), 3, what + ".POSITION");
                int vcount = pos.Length / 3;
                float[] nrm = attrs.Get("NORMAL") != null ? ReadFloats(doc, Num(attrs, "NORMAL", what), 3, what + ".NORMAL") : null;
                float[] uv = attrs.Get("TEXCOORD_0") != null ? ReadFloats(doc, Num(attrs, "TEXCOORD_0", what), 2, what + ".TEXCOORD_0") : null;
                if (nrm != null && nrm.Length != pos.Length) throw new GlbException(what + " : NORMAL et POSITION de longueurs différentes");
                if (uv != null && uv.Length != vcount * 2) throw new GlbException(what + " : TEXCOORD_0 et POSITION de longueurs différentes");
                int[] indices;
                if (prim.Get("indices") != null) indices = ReadIndices(doc, Num(prim, "indices", what), vcount, what + ".indices");
                else
                {
                    indices = new int[vcount];
                    for (int i = 0; i < vcount; i++) indices[i] = i;
                }
                if (indices.Length % 3 != 0) throw new GlbException(what + " : " + indices.Length + " indices (multiple de 3 attendu)");
                int baseIndex = acc.Positions.Count;
                for (int i = 0; i < vcount; i++)
                {
                    double x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
                    acc.Positions.Add(new V3(
                        (float)(world[0] * x + world[4] * y + world[8] * z + world[12]),
                        (float)(world[1] * x + world[5] * y + world[9] * z + world[13]),
                        (float)(world[2] * x + world[6] * y + world[10] * z + world[14])));
                    if (nrm != null)
                    {
                        double nx = nrm[i * 3], ny = nrm[i * 3 + 1], nz = nrm[i * 3 + 2];
                        // (inverse)ᵀ appliquée : n' = M⁻ᵀ n ; nm est rangée en lignes de M⁻¹.
                        var n = new V3(
                            (float)(nm[0] * nx + nm[3] * ny + nm[6] * nz),
                            (float)(nm[1] * nx + nm[4] * ny + nm[7] * nz),
                            (float)(nm[2] * nx + nm[5] * ny + nm[8] * nz));
                        acc.Normals.Add(n.Normalized);
                    }
                    if (uv != null)
                    {
                        acc.Uv.Add(uv[i * 2]);
                        acc.Uv.Add(uv[i * 2 + 1]);
                    }
                }
                if (nrm == null) acc.AllNormals = false;
                if (uv == null)
                {
                    acc.AllUv = false;
                    for (int i = 0; i < vcount; i++)
                    {
                        acc.Uv.Add(0);
                        acc.Uv.Add(0);
                    }
                }
                if (nrm == null)
                    for (int i = 0; i < vcount; i++) acc.Normals.Add(new V3(0, 1, 0));
                var material = MaterialOf(doc, prim);
                string slot = material.Name;
                if (!acc.Slots.TryGetValue(slot, out var list))
                {
                    list = new List<int>();
                    acc.Slots.Add(slot, list);
                    acc.SlotOrder.Add(slot);
                    acc.Materials.Add(slot, material);
                }
                for (int t = 0; t < indices.Length; t += 3)
                {
                    list.Add(baseIndex + indices[t]);
                    list.Add(baseIndex + (flip ? indices[t + 2] : indices[t + 1]));
                    list.Add(baseIndex + (flip ? indices[t + 1] : indices[t + 2]));
                }
                acc.Primitives++;
            }
        }

        /// <summary>Description courte (journal) d'un maillage.</summary>
        public static string Describe(MeshData m)
        {
            return string.Format(CultureInfo.InvariantCulture, "{0} sommets, {1} triangles, {2} emplacement(s)", m.VertexCount, m.TriangleCount, m.SubMeshes.Count);
        }
    }
}
