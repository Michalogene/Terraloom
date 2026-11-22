// Banc d'essai du cœur C# de l'importeur Unity (Runtime/Core, sans UnityEngine).
//
// Compilé avec les sources du cœur en UN SEUL assemblage (référence netstandard 2.1, C# 9 : la
// surface d'API et le langage de Unity) puis lancé par `dotnet`, par
// packages/exporters/test/unity.test.ts. Deux modes :
//
//   --package <paquet> --out <rapport.json> [--options <json>] [--cache <dossier>] [--full]
//       construit le plan d'import (WorldPlan) et le décrit en JSON : terrain, matériaux, assets
//       (maillages convertis : extrémités, sens des faces), lots (matrices de Unity), eau, routes,
//       éclairage, marqueurs, avertissements ; ou l'erreur bloquante (code, message, chemin).
//   --selftest <cas.json> --out <résultats.json>
//       cas unitaires fournis par le test TypeScript (chemins, URL, JSON, PNG, zip, GLB,
//       triangulation, teintes, matrices, LookRotation) ; les résultats sont confrontés aux
//       implémentations TypeScript de référence.
//
// Code de sortie : 0 si le rapport est écrit (même pour un import refusé : c'est un résultat), 2
// pour un usage incorrect, 3 pour une exception inattendue (bogue du banc ou du cœur).

using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Terraloom.Importer.Core;

namespace Terraloom.Importer.Tests
{
    public static class Harness
    {
        public static int Main(string[] args)
        {
            var opts = new Dictionary<string, string>(StringComparer.Ordinal);
            bool full = false;
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--full")
                {
                    full = true;
                    continue;
                }
                if (!args[i].StartsWith("--", StringComparison.Ordinal) || i + 1 >= args.Length) return Usage("argument inattendu « " + args[i] + " »");
                opts[args[i].Substring(2)] = args[++i];
            }
            if (!opts.TryGetValue("out", out string outPath)) return Usage("--out manquant");
            try
            {
                JsonValue report;
                if (opts.TryGetValue("selftest", out string cases)) report = SelfTest.Run(JsonParser.ParseUtf8(File.ReadAllBytes(cases)));
                else if (opts.TryGetValue("package", out string package))
                {
                    opts.TryGetValue("options", out string options);
                    opts.TryGetValue("cache", out string cache);
                    report = Import(package, options, cache, full);
                }
                else return Usage("--package ou --selftest attendu");
                File.WriteAllText(outPath, JsonWriter.Write(report, true), new UTF8Encoding(false));
                return 0;
            }
            catch (Exception e)
            {
                Console.Error.WriteLine("exception inattendue : " + e);
                return 3;
            }
        }

        private static int Usage(string message)
        {
            Console.Error.WriteLine("Harness : " + message);
            Console.Error.WriteLine("usage : --package <paquet> --out <rapport.json> [--options <json>] [--cache <dossier>] [--full] | --selftest <cas.json> --out <résultats.json>");
            return 2;
        }

        // ---------------------------------------------------------------------------------

        private static JsonValue Import(string package, string optionsJson, string cache, bool full)
        {
            var ctx = ImportContext.FromJson(string.IsNullOrEmpty(optionsJson) ? null : JsonParser.Parse(optionsJson));
            WorldPlan plan;
            try
            {
                plan = WorldPlan.FromPath(package, ctx, cache ?? Path.Combine(Path.GetTempPath(), "terraloom_cache_harness"));
            }
            catch (TerraloomImportException e)
            {
                return new JsonObjectBuilder()
                    .Add("ok", false)
                    .Add("error", new JsonObjectBuilder().Add("code", e.Code).Add("message", e.Message).Add("path", e.FieldPath))
                    .Add("warnings", Warnings(ctx))
                    .Build();
            }
            return Describe.Plan(plan, full);
        }

        internal static JsonValue Warnings(ImportContext ctx)
        {
            var list = new List<JsonValue>();
            foreach (var w in ctx.Warnings) list.Add(new JsonObjectBuilder().Add("code", w.Code).Add("message", w.Message).Add("path", w.FieldPath).Build());
            return Json.Array(list);
        }
    }

    /// <summary>Description JSON d'un plan d'import.</summary>
    internal static class Describe
    {
        private static JsonValue V(V3 v) => Json.Numbers(new[] { v.X, v.Y, v.Z });
        private static JsonValue Q(Q4 q) => Json.Numbers(new[] { q.X, q.Y, q.Z, q.W });
        private static JsonValue D(double[] a) => a == null ? JsonValue.Null : Json.Numbers(a);
        private static JsonValue F(float[] a) => a == null ? JsonValue.Null : Json.Numbers(a);

        public static JsonValue Plan(WorldPlan plan, bool full)
        {
            var b = new JsonObjectBuilder()
                .Add("ok", true)
                .Add("error", JsonValue.Null)
                .Add("warnings", Harness.Warnings(plan.Context))
                .Add("meta", plan.Metadata())
                .Add("fetch", new JsonObjectBuilder().Add("package", plan.Fetcher.FromPackage).Add("cache", plan.Fetcher.FromCache).Add("downloaded", plan.Fetcher.Downloaded).Add("failed", plan.Fetcher.Failed))
                .Add("terrain", Terrain(plan, full))
                .Add("materials", Materials(plan))
                .Add("assets", Assets(plan))
                .Add("batches", Batches(plan))
                .Add("water", Water(plan))
                .Add("roads", Roads(plan))
                .Add("lighting", Lighting(plan))
                .Add("markers", Markers(plan));
            return b.Build();
        }

        private static JsonValue Terrain(WorldPlan plan, bool full)
        {
            int n = plan.HeightmapResolution, m = plan.AlphamapResolution, layers = plan.TerrainLayerMaterials.Length;
            var b = new JsonObjectBuilder()
                .Add("heightmapResolution", n)
                .Add("alphamapResolution", m)
                .Add("position", V(plan.TerrainPosition))
                .Add("size", V(plan.TerrainSize));
            bool small = full || (long)n * n + (long)m * m * layers <= 200000;
            if (small)
            {
                var h = new List<double>(n * n);
                for (int y = 0; y < n; y++)
                    for (int x = 0; x < n; x++) h.Add(plan.Heights[y, x]);
                b.Add("heights", Json.Numbers(h));
                var a = new List<double>(m * m * layers);
                for (int y = 0; y < m; y++)
                    for (int x = 0; x < m; x++)
                        for (int k = 0; k < layers; k++) a.Add(plan.Alphamap[y, x, k]);
                b.Add("alphamap", Json.Numbers(a));
            }
            double maxSumError = 0;
            for (int y = 0; y < m; y++)
                for (int x = 0; x < m; x++)
                {
                    double s = 0;
                    for (int k = 0; k < layers; k++) s += plan.Alphamap[y, x, k];
                    maxSumError = Math.Max(maxSumError, Math.Abs(s - 1));
                }
            b.Add("alphamapMaxSumError", maxSumError);
            var list = new List<JsonValue>();
            for (int k = 0; k < layers; k++)
                list.Add(new JsonObjectBuilder().Add("material", plan.TerrainLayerMaterials[k]).Add("tilingM", plan.TerrainLayerTiling[k]).Add("tileOffset", plan.TerrainLayerOffset[k]).Build());
            b.Add("layers", Json.Array(list));
            return b.Build();
        }

        private static JsonValue Texture(TexturePlan t)
        {
            if (t == null) return JsonValue.Null;
            var b = new JsonObjectBuilder().Add("uri", t.Uri).Add("kind", t.Kind.ToString()).Add("linear", t.Linear).Add("encoded", t.Encoded != null);
            if (t.RgbaBottomUp != null)
            {
                b.Add("width", t.Width).Add("height", t.Height);
                // Premier pixel de la PREMIÈRE ligne de l'image (haut, UV glTF (0, 0)) et du bas : ordre des lignes.
                int top = (t.Height - 1) * t.Width * 4;
                b.Add("topLeft", Json.Numbers(new double[] { t.RgbaBottomUp[top], t.RgbaBottomUp[top + 1], t.RgbaBottomUp[top + 2], t.RgbaBottomUp[top + 3] }));
                b.Add("bottomLeft", Json.Numbers(new double[] { t.RgbaBottomUp[0], t.RgbaBottomUp[1], t.RgbaBottomUp[2], t.RgbaBottomUp[3] }));
                b.Add("sha256", PackagePath.Sha256Hex(t.RgbaBottomUp));
            }
            return b.Build();
        }

        private static JsonValue Materials(WorldPlan plan)
        {
            var list = new List<JsonValue>();
            foreach (string key in plan.MaterialOrder)
            {
                var m = plan.Materials[key];
                list.Add(new JsonObjectBuilder()
                    .Add("key", m.Key).Add("title", m.Title).Add("pbrClass", m.PbrClass)
                    .Add("baseColor", F(m.BaseColor)).Add("roughness", m.Roughness).Add("metallic", m.Metallic).Add("tilingM", m.TilingM)
                    .Add("doubleSided", m.DoubleSided).Add("transparent", m.Transparent).Add("fromPalette", m.FromPalette)
                    .Add("baseMap", Texture(m.BaseMap)).Add("normalMap", Texture(m.NormalMap)).Add("maskMap", Texture(m.MaskMap)).Add("emissiveMap", Texture(m.EmissiveMap))
                    .Build());
            }
            return Json.Array(list);
        }

        /// <summary>Extrémités d'un ensemble de sommets (Unity : Nord = +Z, Est = +X, haut = +Y).</summary>
        private static JsonValue Extremes(V3[] positions, IEnumerable<int> indices)
        {
            V3 north = default, east = default, top = default, bottom = default, south = default, west = default;
            bool first = true;
            foreach (int i in indices)
            {
                var p = positions[i];
                if (first)
                {
                    north = east = top = bottom = south = west = p;
                    first = false;
                    continue;
                }
                if (p.Z > north.Z) north = p;
                if (p.Z < south.Z) south = p;
                if (p.X > east.X) east = p;
                if (p.X < west.X) west = p;
                if (p.Y > top.Y) top = p;
                if (p.Y < bottom.Y) bottom = p;
            }
            return new JsonObjectBuilder().Add("north", V(north)).Add("south", V(south)).Add("east", V(east)).Add("west", V(west)).Add("top", V(top)).Add("bottom", V(bottom)).Build();
        }

        /// <summary>Part des triangles dont la face avant (cross(b − a, c − a), règle de Unity) va dans le sens de la normale des sommets.</summary>
        private static double FrontAgreement(MeshData mesh, int[] idx)
        {
            if (mesh.Normals == null || idx.Length == 0) return double.NaN;
            int agree = 0, total = 0;
            for (int t = 0; t < idx.Length; t += 3)
            {
                var a = mesh.Positions[idx[t]];
                var b = mesh.Positions[idx[t + 1]];
                var c = mesh.Positions[idx[t + 2]];
                var n = V3.Cross(b - a, c - a);
                if (n.Length < 1e-9f) continue;
                var avg = mesh.Normals[idx[t]] + mesh.Normals[idx[t + 1]] + mesh.Normals[idx[t + 2]];
                total++;
                if (V3.Dot(n, avg) > 0) agree++;
            }
            return total == 0 ? double.NaN : agree / (double)total;
        }

        /// <summary>Part des triangles dont la face avant (règle de Unity) regarde vers +Y.</summary>
        private static double UpFraction(MeshData mesh, int[] idx)
        {
            int up = 0, total = 0;
            for (int t = 0; t < idx.Length; t += 3)
            {
                var n = V3.Cross(mesh.Positions[idx[t + 1]] - mesh.Positions[idx[t]], mesh.Positions[idx[t + 2]] - mesh.Positions[idx[t]]);
                if (n.Length < 1e-9f) continue;
                total++;
                if (n.Y > 0) up++;
            }
            return total == 0 ? 0 : up / (double)total;
        }

        public static JsonValue Mesh(MeshData mesh)
        {
            if (mesh == null) return JsonValue.Null;
            var subs = new List<JsonValue>();
            int allTriangles = 0;
            foreach (var s in mesh.SubMeshes)
            {
                double agreement = FrontAgreement(mesh, s.Indices);
                subs.Add(new JsonObjectBuilder()
                    .Add("slot", s.Slot)
                    .Add("triangles", s.Indices.Length / 3)
                    .Add("frontAgreement", double.IsNaN(agreement) ? JsonValue.Null : JsonValue.FromNumber(agreement))
                    .Add("upFraction", UpFraction(mesh, s.Indices))
                    .Add("gltfBaseColor", F(s.Material?.BaseColor))
                    .Add("extremes", Extremes(mesh.Positions, s.Indices))
                    .Build());
                allTriangles += s.Indices.Length / 3;
            }
            var all = new List<int>();
            for (int i = 0; i < mesh.Positions.Length; i++) all.Add(i);
            double minV = double.PositiveInfinity, maxV = double.NegativeInfinity;
            if (mesh.Uv != null)
                for (int i = 1; i < mesh.Uv.Length; i += 2)
                {
                    minV = Math.Min(minV, mesh.Uv[i]);
                    maxV = Math.Max(maxV, mesh.Uv[i]);
                }
            return new JsonObjectBuilder()
                .Add("name", mesh.Name)
                .Add("vertices", mesh.VertexCount)
                .Add("triangles", allTriangles)
                .Add("hasNormals", mesh.Normals != null)
                .Add("hasUv", mesh.Uv != null)
                .Add("uvVRange", mesh.Uv == null || mesh.Uv.Length == 0 ? JsonValue.Null : Json.Numbers(new[] { minV, maxV }))
                .Add("boundsMin", V(mesh.BoundsMin))
                .Add("boundsMax", V(mesh.BoundsMax))
                .Add("extremes", Extremes(mesh.Positions, all))
                .Add("subMeshes", Json.Array(subs))
                .Build();
        }

        private static JsonValue Assets(WorldPlan plan)
        {
            var list = new List<JsonValue>();
            foreach (var a in plan.Assets)
            {
                var lods = new List<JsonValue>();
                foreach (var l in a.Lods)
                    lods.Add(new JsonObjectBuilder().Add("level", l.Level).Add("minScreenHeight", l.MinScreenHeight).Add("materials", Json.Strings(l.Materials)).Add("mesh", Mesh(l.Mesh)).Build());
                list.Add(new JsonObjectBuilder()
                    .Add("index", a.Index).Add("id", a.Id).Add("size", a.Size).Add("center", V(a.Center)).Add("boundsMin", V(a.BoundsMin)).Add("boundsMax", V(a.BoundsMax))
                    .Add("proxy", a.Proxy).Add("castShadows", a.CastShadows).Add("collisionType", a.CollisionType)
                    .Add("capsuleRadius", WorldPlan.CapsuleRadius(a.BoundsMax - a.BoundsMin))
                    .Add("collisionMesh", a.CollisionMesh == null ? JsonValue.Null : new JsonObjectBuilder().Add("vertices", a.CollisionMesh.VertexCount).Add("triangles", a.CollisionMesh.TriangleCount).Add("name", a.CollisionMesh.Name).Build())
                    .Add("lods", Json.Array(lods))
                    .Build());
            }
            return Json.Array(list);
        }

        private static JsonValue Batches(WorldPlan plan)
        {
            var list = new List<JsonValue>();
            foreach (var b in plan.Batches)
            {
                var set = b.Instances;
                var inst = new List<JsonValue>();
                var lod0 = b.Asset.Lods[0].Mesh;
                for (int i = 0; i < set.Count; i++)
                {
                    float[] m = Instances.Matrix(set.Positions[i], set.Rotations[i], set.Scales[i]);
                    // Extrémités MONDE de chaque sous-maillage du LOD 0 (matrice de Unity appliquée aux sommets convertis).
                    var subs = new List<JsonValue>();
                    foreach (var s in lod0.SubMeshes)
                    {
                        var world = new V3[lod0.Positions.Length];
                        for (int v = 0; v < world.Length; v++) world[v] = Instances.Apply(m, lod0.Positions[v]);
                        subs.Add(new JsonObjectBuilder().Add("slot", s.Slot).Add("extremes", Extremes(world, s.Indices)).Build());
                    }
                    var ib = new JsonObjectBuilder()
                        .Add("position", V(set.Positions[i])).Add("rotation", Q(set.Rotations[i])).Add("scale", V(set.Scales[i]))
                        .Add("matrix", F(m))
                        .Add("worldSubMeshes", Json.Array(subs));
                    if (set.Tints != null) ib.Add("tint", Json.Numbers(new double[] { set.Tints[i * 4], set.Tints[i * 4 + 1], set.Tints[i * 4 + 2], set.Tints[i * 4 + 3] }));
                    if (set.TintGroup != null) ib.Add("tintGroup", set.TintGroup[i]);
                    inst.Add(ib.Build());
                }
                var groups = new List<JsonValue>();
                if (set.GroupTints != null)
                    foreach (var g in set.GroupTints) groups.Add(F(g));
                list.Add(new JsonObjectBuilder()
                    .Add("index", b.Index).Add("name", b.Name).Add("asset", b.Asset.Id).Add("assetIndex", b.Asset.Index).Add("layer", b.Layer)
                    .Add("chunk", Json.Numbers(new double[] { b.ChunkX, b.ChunkZ })).Add("count", set.Count)
                    .Add("castShadows", b.CastShadows).Add("collision", b.Collision).Add("proxy", b.Asset.Proxy)
                    .Add("boundsMin", V(b.BoundsMin)).Add("boundsMax", V(b.BoundsMax))
                    .Add("groupTints", set.GroupTints == null ? JsonValue.Null : Json.Array(groups))
                    .Add("maxTintError", set.MaxTintError)
                    .Add("instances", Json.Array(inst))
                    .Build());
            }
            return Json.Array(list);
        }

        private static JsonValue Water(WorldPlan plan)
        {
            var list = new List<JsonValue>();
            foreach (var w in plan.Water)
                list.Add(new JsonObjectBuilder().Add("id", w.Id).Add("kind", w.Kind).Add("level", w.Level).Add("widthM", w.WidthM).Add("mesh", Mesh(w.Mesh)).Build());
            return Json.Array(list);
        }

        private static JsonValue Roads(WorldPlan plan)
        {
            var list = new List<JsonValue>();
            foreach (var r in plan.Roads)
            {
                var pts = new List<JsonValue>();
                foreach (var p in r.Points) pts.Add(V(p));
                list.Add(new JsonObjectBuilder()
                    .Add("id", r.Id).Add("from", r.From).Add("to", r.To).Add("roadClass", r.RoadClass).Add("widthM", r.WidthM).Add("isBridge", r.IsBridge)
                    .Add("material", r.MaterialKey == null ? JsonValue.Null : JsonValue.FromString(r.MaterialKey))
                    .Add("points", Json.Array(pts)).Add("mesh", Mesh(r.Mesh))
                    .Build());
            }
            return Json.Array(list);
        }

        private static JsonValue Lighting(WorldPlan plan)
        {
            var l = plan.Lighting;
            var locals = new List<JsonValue>();
            foreach (var ll in l.LocalLights)
            {
                var fwd = ll.Rotation.Rotate(new V3(0, 0, 1));
                locals.Add(new JsonObjectBuilder()
                    .Add("type", ll.Type).Add("position", V(ll.Position)).Add("rotation", Q(ll.Rotation)).Add("forward", V(fwd))
                    .Add("color", F(ll.ColorLinear)).Add("range", ll.Range).Add("spotAngle", ll.SpotAngle).Add("candela", ll.Candela)
                    .Add("lumens", ll.Lumens).Add("classicIntensity", ll.ClassicIntensity).Add("castShadows", ll.CastShadows)
                    .Build());
            }
            var sunFwd = l.SunRotation.Rotate(new V3(0, 0, 1));
            return new JsonObjectBuilder()
                .Add("ev100", l.Ev100).Add("exposureNorm", l.ExposureNorm)
                .Add("sun", new JsonObjectBuilder()
                    .Add("forward", V(l.SunForward)).Add("rotation", Q(l.SunRotation)).Add("rotatedForward", V(sunFwd))
                    .Add("classicIntensity", l.SunClassicIntensity).Add("lux", l.SunLux).Add("kelvin", l.SunKelvin).Add("color", F(l.SunColorLinear)).Add("shadows", l.SunShadows))
                .Add("ambient", new JsonObjectBuilder()
                    .Add("luminance", l.AmbientLuminance).Add("sky", D(l.AmbientSkyLinear)).Add("equator", D(l.AmbientEquatorLinear)).Add("ground", D(l.AmbientGroundLinear)))
                .Add("sky", new JsonObjectBuilder().Add("model", l.Source.SkyModel).Add("exposure", l.SkyExposure).Add("atmosphereThickness", l.AtmosphereThickness).Add("sunSize", l.SunSize))
                .Add("fog", new JsonObjectBuilder().Add("enabled", l.FogEnabled).Add("density", l.Source.FogDensity).Add("color", D(l.Source.FogColor)))
                .Add("localLights", Json.Array(locals))
                .Build();
        }

        private static JsonValue Markers(WorldPlan plan)
        {
            var list = new List<JsonValue>();
            foreach (var m in plan.Markers)
            {
                var forward = Space.UnityYawQuaternion(m.UnityYawDeg).Rotate(new V3(0, 0, 1));
                list.Add(new JsonObjectBuilder()
                    .Add("kind", m.Kind).Add("id", m.Id).Add("title", m.Title).Add("detail", m.Detail == null ? JsonValue.Null : JsonValue.FromString(m.Detail))
                    .Add("position", V(m.Position)).Add("unityYawDeg", m.UnityYawDeg).Add("forward", V(forward)).Add("radiusM", m.RadiusM)
                    .Build());
            }
            return Json.Array(list);
        }
    }
}
