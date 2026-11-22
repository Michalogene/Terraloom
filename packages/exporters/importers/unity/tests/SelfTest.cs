// Cas unitaires du cœur, fournis par packages/exporters/test/unity.test.ts, qui confronte les
// résultats à ses implémentations de référence (unsafePathReason, decodePng, readZip, JSON.parse…).

using System;
using System.Collections.Generic;
using System.IO;
using Terraloom.Importer.Core;

namespace Terraloom.Importer.Tests
{
    internal static class SelfTest
    {
        private static JsonValue Str(string s) => s == null ? JsonValue.Null : JsonValue.FromString(s);

        private static JsonValue Error(Exception e)
        {
            string code = e is TerraloomImportException t ? t.Code : e.GetType().Name;
            return new JsonObjectBuilder().Add("ok", false).Add("code", code).Add("message", e.Message).Build();
        }

        public static JsonValue Run(JsonValue cases)
        {
            var b = new JsonObjectBuilder();
            foreach (var kv in cases.Members)
            {
                var results = new List<JsonValue>();
                foreach (var c in kv.Value.Items) results.Add(One(kv.Key, c));
                b.Add(kv.Key, Json.Array(results));
            }
            return b.Build();
        }

        private static JsonValue One(string kind, JsonValue c)
        {
            switch (kind)
            {
                case "paths":
                    return Str(PackagePath.UnsafeReason(c.AsString));
                case "urls":
                    return JsonValue.FromBool(PackagePath.IsAbsoluteUrl(c.AsString));
                case "extensions":
                    return Str(PackagePath.Extension(c.AsString));
                case "slugs":
                    return JsonValue.FromBool(ManifestCheck.IsSlug(c.AsString));
                case "json":
                    try
                    {
                        var v = JsonParser.Parse(c.AsString);
                        return new JsonObjectBuilder().Add("ok", true).Add("value", v).Build();
                    }
                    catch (JsonParseException e)
                    {
                        return new JsonObjectBuilder().Add("ok", false).Add("message", e.Message).Build();
                    }
                case "pngs":
                    try
                    {
                        var img = Png.Decode(File.ReadAllBytes(c.AsString));
                        return new JsonObjectBuilder().Add("ok", true).Add("width", img.Width).Add("height", img.Height).Add("channels", img.SourceChannels).Add("sha256", PackagePath.Sha256Hex(img.Rgba)).Build();
                    }
                    catch (TerraloomImportException e)
                    {
                        return Error(e);
                    }
                case "zips":
                    try
                    {
                        var zip = new ZipReader(File.ReadAllBytes(c.AsString));
                        var entries = new List<JsonValue>();
                        foreach (string name in zip.Names) entries.Add(new JsonObjectBuilder().Add("name", name).Add("sha256", PackagePath.Sha256Hex(zip.Read(name))).Build());
                        return new JsonObjectBuilder().Add("ok", true).Add("entries", Json.Array(entries)).Build();
                    }
                    catch (TerraloomImportException e)
                    {
                        return Error(e);
                    }
                case "glbs":
                    try
                    {
                        var mesh = Glb.Read(File.ReadAllBytes(c.AsString), Path.GetFileName(c.AsString));
                        return new JsonObjectBuilder().Add("ok", true).Add("mesh", Describe.Mesh(mesh)).Build();
                    }
                    catch (GlbException e)
                    {
                        return new JsonObjectBuilder().Add("ok", false).Add("message", e.Message).Build();
                    }
                case "triangulate":
                    {
                        var poly = new List<double[]>();
                        foreach (var p in c.Items) poly.Add(new[] { p[0].AsNumber, p[1].AsNumber });
                        var tri = Geometry.Triangulate(poly);
                        if (tri == null) return JsonValue.Null;
                        var list = new List<double>();
                        foreach (int i in tri) list.Add(i);
                        return Json.Numbers(list);
                    }
                case "tints":
                    {
                        var tints = c["tints"];
                        int n = tints.Count / 4;
                        var set = new InstanceSet { Count = n, Tints = new byte[n * 4] };
                        for (int i = 0; i < tints.Count; i++) set.Tints[i] = (byte)tints[i].AsInt;
                        Instances.GroupTints(set, c["max"].AsInt);
                        var groups = new List<JsonValue>();
                        if (set.GroupTints != null)
                            foreach (var g in set.GroupTints) groups.Add(Json.Numbers(g));
                        var assign = new List<double>();
                        if (set.TintGroup != null)
                            foreach (int g in set.TintGroup) assign.Add(g);
                        return new JsonObjectBuilder().Add("groups", Json.Array(groups)).Add("assignment", Json.Numbers(assign)).Add("maxError", set.MaxTintError).Build();
                    }
                case "lookRotation":
                    {
                        var q = LightingMath.LookRotation(new V3(c[0].AsFloat, c[1].AsFloat, c[2].AsFloat));
                        var f = q.Rotate(new V3(0, 0, 1));
                        var u = q.Rotate(new V3(0, 1, 0));
                        return new JsonObjectBuilder().Add("rotation", Json.Numbers(q.ToArray())).Add("forward", Json.Numbers(f.ToArray())).Add("up", Json.Numbers(u.ToArray())).Build();
                    }
                case "trs":
                    {
                        var rot = Space.Rotation(c[3].AsFloat, c[4].AsFloat, c[5].AsFloat, c[6].AsFloat);
                        var pos = Space.Point(c[0].AsNumber, c[1].AsNumber, c[2].AsNumber);
                        var scale = new V3(c[7].AsFloat, c[8].AsFloat, c[9].AsFloat);
                        return new JsonObjectBuilder().Add("position", Json.Numbers(pos.ToArray())).Add("rotation", Json.Numbers(rot.ToArray())).Add("matrix", Json.Numbers(Instances.Matrix(pos, rot, scale))).Build();
                    }
                case "heights":
                    {
                        var qv = c["q"];
                        var q = new ushort[qv.Count];
                        for (int i = 0; i < q.Length; i++) q[i] = (ushort)qv[i].AsInt;
                        int res = c["resolution"].AsInt, target = c["target"].AsInt;
                        var h = TerrainGrid.UnityHeights(q, res, target);
                        var list = new List<double>();
                        for (int y = 0; y < target; y++)
                            for (int x = 0; x < target; x++) list.Add(h[y, x]);
                        return Json.Numbers(list);
                    }
                case "options":
                    {
                        var ctx = ImportContext.FromJson(c);
                        return new JsonObjectBuilder().Add("effective", ctx.EffectiveOptions()).Add("warnings", Harness.Warnings(ctx)).Build();
                    }
                case "resolutions":
                    return new JsonObjectBuilder()
                        .Add("valid", TerrainGrid.IsUnityHeightmapResolution(c.AsInt))
                        .Add("heightmap", TerrainGrid.UnityHeightmapResolutionFor(c.AsInt))
                        .Add("alphamap", TerrainGrid.UnityAlphamapResolutionFor(c.AsInt))
                        .Build();
                case "candela":
                    return JsonValue.FromNumber(LightingMath.Candela(c["lumens"].AsNumber, c["type"].AsString, c.Get("angle") != null && c["angle"].IsNumber ? c["angle"].AsNumber : (double?)null));
                case "srgb":
                    return JsonValue.FromNumber(LightingMath.LinearToSrgb(c.AsNumber));
                case "tileOffset":
                    return JsonValue.FromNumber(TerrainGrid.TileOffset(c[0].AsNumber, c[1].AsNumber));
                default:
                    throw new ArgumentException("type de cas inconnu « " + kind + " »");
            }
        }
    }
}
