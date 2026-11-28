// Contrôle structurel de world.json : tout ce que l'importeur lit est vérifié (type, bornes,
// références croisées) avant la moindre construction, avec le chemin exact du champ fautif.
// C'est le sous-ensemble de `WorldPackageManifestSchema` (contrats) dont dépend l'import, mêmes
// règles et mêmes chemins que l'importeur Godot (core/manifest_check.gd) ; le paquet entier est
// validé par le schéma Zod à l'export et à la relecture TypeScript.

using System;
using System.Collections.Generic;
using System.Globalization;

namespace Terraloom.Importer.Core
{
    public static class ManifestCheck
    {
        private static TerraloomImportException Bad(string path, string message)
        {
            return new TerraloomImportException("package.bad_manifest", path + " : " + message, path);
        }

        private static string F(double d) => double.IsInfinity(d) ? (d > 0 ? "inf" : "-inf") : d.ToString("R", CultureInfo.InvariantCulture);

        private static bool IsFinite(JsonValue v) => v != null && v.IsNumber && !double.IsNaN(v.AsNumber) && !double.IsInfinity(v.AsNumber);

        private static void Obj(JsonValue v, string path)
        {
            if (v == null || !v.IsObject) throw Bad(path, "objet attendu");
        }

        private static IReadOnlyList<JsonValue> Arr(JsonValue o, string key, string path)
        {
            var v = o.Get(key);
            if (v == null || !v.IsArray) throw Bad(Join(path, key), "tableau attendu");
            return v.Items;
        }

        private static string Join(string path, string key) => path == "(racine)" ? key : path + "." + key;

        private static double Num(JsonValue o, string key, string path, double lo = double.NegativeInfinity, double hi = double.PositiveInfinity)
        {
            var v = o.Get(key);
            if (!IsFinite(v)) throw Bad(Join(path, key), "nombre fini attendu");
            double d = v.AsNumber;
            if (d < lo || d > hi) throw Bad(Join(path, key), "valeur " + F(d) + " hors de [" + F(lo) + ", " + F(hi) + "]");
            return d;
        }

        private static void NumOrNull(JsonValue o, string key, string path)
        {
            if (!o.Has(key)) throw Bad(Join(path, key), "champ manquant (nombre ou null attendu)");
            if (!o.Get(key).IsNull) Num(o, key, path);
        }

        private static long Int(JsonValue o, string key, string path, double lo = double.NegativeInfinity, double hi = double.PositiveInfinity)
        {
            double d = Num(o, key, path, lo, hi);
            if (d != Math.Floor(d)) throw Bad(Join(path, key), "entier attendu (reçu " + F(d) + ")");
            return (long)d;
        }

        private static string Str(JsonValue o, string key, string path, bool nonEmpty = true)
        {
            var v = o.Get(key);
            if (v == null || !v.IsString) throw Bad(Join(path, key), "chaîne attendue");
            if (nonEmpty && v.AsString.Length == 0) throw Bad(Join(path, key), "chaîne vide");
            return v.AsString;
        }

        /// <summary>Vrai si <paramref name="s"/> respecte SlugSchema (minuscules, chiffres, séparateurs . _ - isolés).</summary>
        public static bool IsSlug(string s)
        {
            if (s == null || s.Length < 2 || s.Length > 96) return false;
            bool prevSep = true;
            foreach (char c in s)
            {
                bool alnum = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
                bool sep = c == '.' || c == '_' || c == '-';
                if (!(alnum || sep) || (sep && prevSep)) return false;
                prevSep = sep;
            }
            return !prevSep;
        }

        private static string Slug(JsonValue o, string key, string path)
        {
            string s = Str(o, key, path);
            if (s.Length < 2 || s.Length > 96) throw Bad(Join(path, key), "slug de 2 à 96 caractères attendu");
            if (!IsSlug(s)) throw Bad(Join(path, key), "slug invalide « " + s + " » (minuscules, chiffres, . _ -)");
            return s;
        }

        private static void Bool(JsonValue o, string key, string path)
        {
            var v = o.Get(key);
            if (v == null || !v.IsBool) throw Bad(Join(path, key), "booléen attendu");
        }

        private static void Tuple(JsonValue v, int n, string path, double lo = double.NegativeInfinity, double hi = double.PositiveInfinity)
        {
            if (v == null || !v.IsArray || v.Count != n) throw Bad(path, "tableau de " + n + " nombres attendu");
            for (int i = 0; i < n; i++)
            {
                var x = v.Items[i];
                if (!IsFinite(x) || x.AsNumber < lo || x.AsNumber > hi) throw Bad(path + "[" + i + "]", "nombre fini dans [" + F(lo) + ", " + F(hi) + "] attendu");
            }
        }

        private static string OneOf(JsonValue o, string key, string path, string[] allowed)
        {
            string s = Str(o, key, path);
            if (Array.IndexOf(allowed, s) < 0) throw Bad(Join(path, key), "« " + s + " » inconnu (attendu : " + string.Join(", ", allowed) + ")");
            return s;
        }

        private static void Sha(JsonValue o, string key, string path)
        {
            if (!o.Has(key)) throw Bad(Join(path, key), "champ manquant (SHA-256 ou null)");
            var v = o.Get(key);
            if (v.IsNull) return;
            if (!v.IsString) throw Bad(Join(path, key), "SHA-256 hexadécimal attendu");
            if (v.AsString.Length != 64) throw Bad(Join(path, key), "SHA-256 de 64 caractères attendu");
            if (!PackagePath.IsSha256(v.AsString)) throw Bad(Join(path, key), "SHA-256 hexadécimal minuscule attendu");
        }

        private static void Aabb(JsonValue v, string path)
        {
            Obj(v, path);
            Tuple(v.Get("min"), 3, path + ".min");
            Tuple(v.Get("max"), 3, path + ".max");
            for (int i = 0; i < 3; i++)
                if (v["min"][i].AsNumber > v["max"][i].AsNumber) throw Bad(path, "min[" + i + "] > max[" + i + "]");
        }

        private static void RelativeOrUrl(JsonValue o, string key, string path)
        {
            string uri = Str(o, key, path);
            if (PackagePath.IsAbsoluteUrl(uri)) return;
            string reason = PackagePath.UnsafeReason(uri);
            if (reason != null) throw new TerraloomImportException("package.bad_path", Join(path, key) + " : chemin refusé « " + uri + " » : " + reason, Join(path, key));
        }

        private static void Points(JsonValue v, string path, int dims, int minCount)
        {
            if (v == null || !v.IsArray || v.Count < minCount) throw Bad(path, "au moins " + minCount + " points attendus");
            for (int i = 0; i < v.Count; i++) Tuple(v.Items[i], dims, path + "[" + i + "]");
        }

        /// <summary>Lève l'erreur du premier champ non conforme ; ne renvoie rien si le manifeste est utilisable.</summary>
        public static void Check(JsonValue m)
        {
            Obj(m, "(racine)");
            var format = m.Get("format");
            if (format == null || !format.IsString || format.AsString != TerraloomConstants.Format)
                throw Bad("format", "« " + TerraloomConstants.Format + " » attendu (reçu « " + Describe(format) + " »)");
            var version = m.Get("formatVersion");
            if (version == null || !version.IsString || System.Array.IndexOf(TerraloomConstants.ReadableFormatVersions, version.AsString) < 0)
                throw new TerraloomImportException("package.unsupported_version", "formatVersion « " + Describe(version) + " » non pris en charge (cet importeur lit « " + TerraloomConstants.FormatVersion + " »)", "formatVersion");
            string contracts = Str(m, "contractsVersion", "(racine)");
            string major = contracts.Split('.')[0];
            if (!int.TryParse(major, NumberStyles.None, CultureInfo.InvariantCulture, out int majorValue) || majorValue != TerraloomConstants.ContractsMajor)
                throw new TerraloomImportException("package.unsupported_version", "contrats " + contracts + " : cet importeur lit les contrats " + TerraloomConstants.ContractsMajor + ".x", "contractsVersion");
            var gen = m.Get("generator");
            Obj(gen, "generator");
            Str(gen, "name", "generator");
            Str(gen, "version", "generator");
            var space = m.Get("space");
            Obj(space, "space");
            if (!IsString(space.Get("handedness"), "right") || !IsString(space.Get("up"), "+Y") || !IsString(space.Get("north"), "-Z") || !IsString(space.Get("unit"), "meter"))
                throw Bad("space", "espace canonique attendu (main droite, +Y, Nord −Z, mètres)");
            CheckWorld(m);
            CheckBuffers(m);
            CheckTerrain(m);
            CheckMaterials(m);
            CheckAssets(m);
            CheckBatches(m);
            CheckWater(m);
            CheckRoads(m);
            CheckPlaces(m);
            CheckLighting(m);
            CheckGameplay(m);
        }

        private static bool IsString(JsonValue v, string expected) => v != null && v.IsString && v.AsString == expected;

        private static string Describe(JsonValue v) => v == null ? "(absent)" : v.IsString ? v.AsString : v.ToString();

        private static void CheckWorld(JsonValue m)
        {
            var w = m.Get("world");
            Obj(w, "world");
            Slug(w, "id", "world");
            Str(w, "title", "world", false);
            Int(w, "seed", "world", 0, 4294967295.0);
            Num(w, "sizeM", "world", 1e-6);
            Num(w, "chunkSizeM", "world", 1e-6);
            Num(w, "minY", "world");
            Num(w, "maxY", "world");
            Int(w, "totalInstances", "world", 0);
        }

        private static void CheckBuffers(JsonValue m)
        {
            var buffers = Arr(m, "buffers", "(racine)");
            var seen = new HashSet<string>(StringComparer.Ordinal);
            for (int i = 0; i < buffers.Count; i++)
            {
                var b = buffers[i];
                string p = "buffers[" + i + "]";
                Obj(b, p);
                string id = Slug(b, "id", p);
                string uri = Str(b, "uri", p);
                Int(b, "byteLength", p, 0);
                Sha(b, "sha256", p);
                string reason = PackagePath.UnsafeReason(uri);
                if (reason != null) throw new TerraloomImportException("package.bad_path", p + ".uri : chemin refusé « " + uri + " » : " + reason, p + ".uri");
                if (!seen.Add(id)) throw Bad(p + ".id", "id de tampon en double « " + id + " »");
            }
        }

        private static void CheckTerrain(JsonValue m)
        {
            var t = m.Get("terrain");
            const string p = "terrain";
            Obj(t, p);
            Int(t, "resolution", p, 3, 16385);
            Num(t, "sizeM", p, 1e-6);
            double lo = Num(t, "minHeightM", p);
            double hi = Num(t, "maxHeightM", p);
            NumOrNull(t, "seaLevelM", p);
            Int(t, "splatResolution", p, 2, 32768);
            if (!(hi > lo)) throw Bad(p + ".maxHeightM", "doit dépasser minHeightM");
            var hm = t.Get("heightmap");
            Obj(hm, p + ".heightmap");
            Str(hm, "uri", p + ".heightmap");
            if (!IsString(hm.Get("encoding"), TerraloomConstants.HeightmapEncoding)) throw Bad(p + ".heightmap.encoding", "« " + TerraloomConstants.HeightmapEncoding + " » attendu");
            var layers = Arr(t, "layers", p);
            int n = layers.Count;
            if (n < 1 || n > TerraloomConstants.MaxTerrainLayers) throw Bad(p + ".layers", n + " couches (1 à " + TerraloomConstants.MaxTerrainLayers + " attendues)");
            for (int i = 0; i < n; i++)
            {
                string lp = p + ".layers[" + i + "]";
                Obj(layers[i], lp);
                Slug(layers[i], "materialId", lp);
                Num(layers[i], "tilingM", lp, 1e-6);
            }
            var splats = Arr(t, "splatmaps", p);
            var covered = new int[n];
            for (int i = 0; i < splats.Count; i++)
            {
                var s = splats[i];
                string sp = p + ".splatmaps[" + i + "]";
                Obj(s, sp);
                Str(s, "uri", sp);
                var idx = Arr(s, "layerIndices", sp);
                if (idx.Count > 4) throw Bad(sp + ".layerIndices", "4 couches au plus par image");
                for (int c = 0; c < idx.Count; c++)
                {
                    var k = idx[c];
                    if (!IsFinite(k) || k.AsNumber != Math.Floor(k.AsNumber) || k.AsNumber < 0 || k.AsNumber >= n)
                        throw Bad(sp + ".layerIndices[" + c + "]", "indice de couche dans [0, " + (n - 1) + "] attendu");
                    covered[(int)k.AsNumber]++;
                }
            }
            for (int k = 0; k < n; k++)
                if (covered[k] != 1) throw Bad(p + ".splatmaps", "la couche " + k + " apparaît dans " + covered[k] + " carte(s) de mélange (exactement 1 attendue)");
        }

        private static void CheckMaterials(JsonValue m)
        {
            var mats = Arr(m, "materials", "(racine)");
            for (int i = 0; i < mats.Count; i++)
            {
                var d = mats[i];
                string p = "materials[" + i + "]";
                Obj(d, p);
                Slug(d, "id", p);
                Slug(d, "pbrClass", p);
                Num(d, "tilingM", p, 1e-6);
                var maps = d.Get("maps");
                Obj(maps, p + ".maps");
                foreach (string key in TerraloomConstants.MaterialMaps)
                {
                    if (!maps.Has(key))
                    {
                        if (System.Array.IndexOf(TerraloomConstants.OptionalMaterialMaps, key) >= 0) continue;
                        throw Bad(p + ".maps." + key, "champ manquant (URI ou null)");
                    }
                    if (!maps.Get(key).IsNull) RelativeOrUrl(maps, key, p + ".maps");
                }
                var f = d.Get("fallback");
                Obj(f, p + ".fallback");
                Tuple(f.Get("baseColor"), 3, p + ".fallback.baseColor", 0, 1);
                Num(f, "roughness", p + ".fallback", 0, 1);
                Num(f, "metallic", p + ".fallback", 0, 1);
                OneOf(d, "alphaMode", p, TerraloomConstants.AlphaModes);
                Num(d, "alphaCutoff", p, 0, 1);
                Bool(d, "doubleSided", p);
                Num(d, "translucency", p, 0, 1);
            }
        }

        /// <summary>Imposteur (AssetImposterSchema) : vérifié, pas encore affiché par cet importeur.</summary>
        private static void CheckImposter(JsonValue a, string p)
        {
            if (!a.Has("imposter")) throw Bad(p + ".imposter", "champ manquant (imposteur ou null)");
            var im = a.Get("imposter");
            if (im.IsNull) return;
            string ip = p + ".imposter";
            Obj(im, ip);
            OneOf(im, "kind", ip, TerraloomConstants.ImposterKinds);
            Int(im, "views", ip, 1, TerraloomConstants.ImposterMaxViews);
            Int(im, "columns", ip, 1, TerraloomConstants.ImposterMaxViews);
            Int(im, "framePx", ip, TerraloomConstants.ImposterMinFramePx, TerraloomConstants.ImposterMaxFramePx);
            Tuple(im.Get("sizeM"), 2, ip + ".sizeM", 1e-6);
            Num(im, "minScreenHeight", ip, 0, 1);
            foreach (string key in new[] { "baseColor", "normal" })
            {
                if (!im.Has(key)) throw Bad(ip + "." + key, "champ manquant (carte ou null)");
                var map = im.Get(key);
                if (map.IsNull && key == "normal") continue;
                Obj(map, ip + "." + key);
                RelativeOrUrl(map, "uri", ip + "." + key);
                Sha(map, "sha256", ip + "." + key);
            }
        }

        private static void CheckProxy(JsonValue a, string p)
        {
            var shapes = Arr(a, "proxy", p);
            if (shapes.Count > TerraloomConstants.MaxProxies)
                throw Bad(p + ".proxy", shapes.Count + " formes (au plus " + TerraloomConstants.MaxProxies + ")");
            for (int k = 0; k < shapes.Count; k++)
            {
                string sp = p + ".proxy[" + k + "]";
                Obj(shapes[k], sp);
                OneOf(shapes[k], "primitive", sp, TerraloomConstants.ProxyPrimitives);
                Tuple(shapes[k].Get("size"), 3, sp + ".size", 0);
                Tuple(shapes[k].Get("offset"), 3, sp + ".offset");
                Tuple(shapes[k].Get("color"), 3, sp + ".color", 0, 1);
            }
        }

        private static void CheckAssets(JsonValue m)
        {
            var assets = Arr(m, "assets", "(racine)");
            for (int i = 0; i < assets.Count; i++)
            {
                var a = assets[i];
                string p = "assets[" + i + "]";
                Obj(a, p);
                Slug(a, "id", p);
                var lods = Arr(a, "lods", p);
                Aabb(a.Get("bounds"), p + ".bounds");
                Bool(a, "castShadows", p);
                var bindings = Arr(a, "materialBindings", p);
                for (int l = 0; l < lods.Count; l++)
                {
                    var lod = lods[l];
                    string lp = p + ".lods[" + l + "]";
                    Obj(lod, lp);
                    Int(lod, "level", lp, 0);
                    RelativeOrUrl(lod, "uri", lp);
                    Int(lod, "triangles", lp, 0);
                    Num(lod, "minScreenHeight", lp, 0, 1);
                    Sha(lod, "sha256", lp);
                }
                var col = a.Get("collision");
                Obj(col, p + ".collision");
                OneOf(col, "type", p + ".collision", TerraloomConstants.CollisionTypes);
                if (!col.Has("uri")) throw Bad(p + ".collision.uri", "champ manquant (URI ou null)");
                if (!col.Get("uri").IsNull) RelativeOrUrl(col, "uri", p + ".collision");
                for (int b = 0; b < bindings.Count; b++)
                {
                    string bp = p + ".materialBindings[" + b + "]";
                    Obj(bindings[b], bp);
                    Slug(bindings[b], "slot", bp);
                    Slug(bindings[b], "materialId", bp);
                    OneOf(bindings[b], "uvMode", bp, TerraloomConstants.UvModes);
                }
                CheckImposter(a, p);
                CheckProxy(a, p);
            }
        }

        private static void CheckBatches(JsonValue m)
        {
            var batches = Arr(m, "instanceBatches", "(racine)");
            var lengths = new Dictionary<string, long>(StringComparer.Ordinal);
            foreach (var b in m["buffers"].Items) lengths[b["id"].AsString] = b["byteLength"].AsLong;
            int assetCount = m["assets"].Count;
            long total = 0;
            for (int i = 0; i < batches.Count; i++)
            {
                var b = batches[i];
                string p = "instanceBatches[" + i + "]";
                Obj(b, p);
                Int(b, "assetIndex", p, 0, assetCount - 1);
                Tuple(b.Get("chunk"), 2, p + ".chunk");
                OneOf(b, "layer", p, TerraloomConstants.InstanceLayers);
                long count = Int(b, "count", p, 1);
                string buffer = Slug(b, "buffer", p);
                long offset = Int(b, "byteOffset", p, 0);
                Aabb(b.Get("bounds"), p + ".bounds");
                Bool(b, "castShadows", p);
                Bool(b, "collision", p);
                for (int c = 0; c < 2; c++)
                {
                    double v = b["chunk"][c].AsNumber;
                    if (v != Math.Floor(v) || Math.Abs(v) > int.MaxValue) throw Bad(p + ".chunk[" + c + "]", "entier attendu");
                }
                if (!IsString(b.Get("layout"), TerraloomConstants.InstanceLayout)) throw Bad(p + ".layout", "« " + TerraloomConstants.InstanceLayout + " » attendu");
                if (!lengths.TryGetValue(buffer, out long length)) throw Bad(p + ".buffer", "tampon « " + buffer + " » non déclaré");
                long transformBytes = count * TerraloomConstants.InstanceStride * 4;
                if (offset % 4 != 0 || offset + transformBytes > length)
                    throw new TerraloomImportException("package.bad_buffer", p + " : transforms [" + offset + ", +" + transformBytes + "[ hors du tampon « " + buffer + " » (" + length + " octets) ou non alignés", p);
                if (!b.Has("tintsByteOffset")) throw Bad(p + ".tintsByteOffset", "champ manquant (entier ou null)");
                if (!b.Get("tintsByteOffset").IsNull)
                {
                    long tints = Int(b, "tintsByteOffset", p, 0);
                    if (tints + count * 4 > length) throw new TerraloomImportException("package.bad_buffer", p + " : teintes hors du tampon « " + buffer + " »", p);
                }
                total += count;
            }
            long announced = m["world"]["totalInstances"].AsLong;
            if (total != announced) throw Bad("world.totalInstances", total + " instances dans les lots, " + announced + " annoncées");
        }

        private static void CheckWater(JsonValue m)
        {
            var w = m.Get("water");
            Obj(w, "water");
            NumOrNull(w, "seaLevelM", "water");
            var rivers = Arr(w, "rivers", "water");
            var lakes = Arr(w, "lakes", "water");
            for (int i = 0; i < rivers.Count; i++)
            {
                string p = "water.rivers[" + i + "]";
                Obj(rivers[i], p);
                Slug(rivers[i], "id", p);
                Num(rivers[i], "widthM", p, 1e-6);
                Points(rivers[i].Get("points"), p + ".points", 3, 2);
            }
            for (int i = 0; i < lakes.Count; i++)
            {
                string p = "water.lakes[" + i + "]";
                Obj(lakes[i], p);
                Slug(lakes[i], "id", p);
                Num(lakes[i], "surfaceLevelM", p);
                Points(lakes[i].Get("polygon"), p + ".polygon", 2, 3);
            }
        }

        private static void CheckRoads(JsonValue m)
        {
            var r = m.Get("roads");
            Obj(r, "roads");
            var nodes = Arr(r, "nodes", "roads");
            var segments = Arr(r, "segments", "roads");
            for (int i = 0; i < nodes.Count; i++)
            {
                string p = "roads.nodes[" + i + "]";
                Obj(nodes[i], p);
                Slug(nodes[i], "id", p);
                OneOf(nodes[i], "kind", p, TerraloomConstants.RoadNodeKinds);
                Tuple(nodes[i].Get("position"), 3, p + ".position");
            }
            for (int i = 0; i < segments.Count; i++)
            {
                var s = segments[i];
                string p = "roads.segments[" + i + "]";
                Obj(s, p);
                Slug(s, "id", p);
                Slug(s, "from", p);
                Slug(s, "to", p);
                Str(s, "roadClass", p);
                Num(s, "widthM", p, 1e-6);
                Points(s.Get("points"), p + ".points", 3, 2);
                Slug(s, "materialId", p);
                Bool(s, "isBridge", p);
            }
        }

        private static void CheckPlaces(JsonValue m)
        {
            var settlements = Arr(m, "settlements", "(racine)");
            var pois = Arr(m, "pois", "(racine)");
            for (int i = 0; i < settlements.Count; i++)
            {
                var s = settlements[i];
                string p = "settlements[" + i + "]";
                Obj(s, p);
                Slug(s, "id", p);
                Str(s, "title", p, false);
                Str(s, "kind", p);
                Tuple(s.Get("center"), 3, p + ".center");
                Num(s, "radiusM", p, 1e-6);
                Points(s.Get("boundary"), p + ".boundary", 2, 3);
                Int(s, "buildingCount", p, 0);
            }
            for (int i = 0; i < pois.Count; i++)
            {
                var o = pois[i];
                string p = "pois[" + i + "]";
                Obj(o, p);
                Slug(o, "id", p);
                Str(o, "title", p, false);
                Slug(o, "assetId", p);
                Tuple(o.Get("position"), 3, p + ".position");
            }
        }

        private static void CheckLighting(JsonValue m)
        {
            var l = m.Get("lighting");
            Obj(l, "lighting");
            var time = l.Get("time");
            Obj(time, "lighting.time");
            Num(time, "timeOfDay", "lighting.time", 0, 24);
            Int(time, "dayOfYear", "lighting.time", 1, 365);
            Num(time, "latitudeDeg", "lighting.time");
            Str(time, "weather", "lighting.time");
            var s = l.Get("sun");
            string p = "lighting.sun";
            Obj(s, p);
            Tuple(s.Get("direction"), 3, p + ".direction");
            Num(s, "azimuthDeg", p);
            Num(s, "elevationDeg", p);
            Num(s, "illuminanceLux", p, 0);
            Num(s, "colorTemperatureK", p, 1e-6);
            Tuple(s.Get("color"), 3, p + ".color", 0, 1);
            Num(s, "angularDiameterDeg", p, 1e-6);
            Bool(s, "castShadows", p);
            var dir = s["direction"];
            double norm = Math.Sqrt(dir[0].AsNumber * dir[0].AsNumber + dir[1].AsNumber * dir[1].AsNumber + dir[2].AsNumber * dir[2].AsNumber);
            if (Math.Abs(norm - 1) > 1e-3) throw Bad(p + ".direction", "vecteur unitaire attendu (norme " + F(norm) + ")");
            var sky = l.Get("sky");
            p = "lighting.sky";
            Obj(sky, p);
            OneOf(sky, "model", p, TerraloomConstants.SkyModels);
            Num(sky, "turbidity", p, 1, 12);
            Tuple(sky.Get("groundAlbedo"), 3, p + ".groundAlbedo", 0, 1);
            Tuple(sky.Get("zenithColor"), 3, p + ".zenithColor", 0, 1);
            Tuple(sky.Get("horizonColor"), 3, p + ".horizonColor", 0, 1);
            Num(sky, "illuminanceLux", p, 0);
            var fog = l.Get("fog");
            p = "lighting.fog";
            Obj(fog, p);
            Bool(fog, "enabled", p);
            Tuple(fog.Get("color"), 3, p + ".color", 0, 1);
            Num(fog, "density", p, 0);
            Num(fog, "heightFalloff", p, 0);
            Obj(l.Get("exposure"), "lighting.exposure");
            Num(l["exposure"], "ev100", "lighting.exposure");
            var post = l.Get("postprocess");
            Obj(post, "lighting.postprocess");
            OneOf(post, "tonemapper", "lighting.postprocess", TerraloomConstants.Tonemappers);
            Num(post, "bloomIntensity", "lighting.postprocess", 0, 1);
            var sh = l.Get("shadows");
            Obj(sh, "lighting.shadows");
            Num(sh, "maxDistanceM", "lighting.shadows", 1e-6);
            Int(sh, "cascades", "lighting.shadows", 1, 4);
            var locals = Arr(l, "localLights", "lighting");
            for (int i = 0; i < locals.Count; i++)
            {
                var ll = locals[i];
                p = "lighting.localLights[" + i + "]";
                Obj(ll, p);
                string type = OneOf(ll, "type", p, TerraloomConstants.LocalLightTypes);
                Tuple(ll.Get("position"), 3, p + ".position");
                Tuple(ll.Get("color"), 3, p + ".color", 0, 1);
                Num(ll, "lumens", p, 0);
                Num(ll, "rangeM", p, 1e-6);
                Bool(ll, "castShadows", p);
                if (type == "spot")
                {
                    Tuple(ll.Get("direction"), 3, p + ".direction");
                    Num(ll, "spotAngleDeg", p, 1, 179);
                    var d = ll["direction"];
                    double dn = Math.Sqrt(d[0].AsNumber * d[0].AsNumber + d[1].AsNumber * d[1].AsNumber + d[2].AsNumber * d[2].AsNumber);
                    if (!(dn > 1e-9)) throw Bad(p + ".direction", "direction non nulle attendue");
                }
            }
        }

        private static void CheckGameplay(JsonValue m)
        {
            var g = m.Get("gameplay");
            Obj(g, "gameplay");
            var spawns = Arr(g, "spawnPoints", "gameplay");
            var objectives = Arr(g, "objectives", "gameplay");
            for (int i = 0; i < spawns.Count; i++)
            {
                string p = "gameplay.spawnPoints[" + i + "]";
                Obj(spawns[i], p);
                Slug(spawns[i], "id", p);
                Tuple(spawns[i].Get("position"), 3, p + ".position");
                Num(spawns[i], "yawDeg", p);
            }
            for (int i = 0; i < objectives.Count; i++)
            {
                string p = "gameplay.objectives[" + i + "]";
                Obj(objectives[i], p);
                Slug(objectives[i], "id", p);
                Str(objectives[i], "title", p, false);
                Tuple(objectives[i].Get("position"), 3, p + ".position");
            }
        }
    }
}
