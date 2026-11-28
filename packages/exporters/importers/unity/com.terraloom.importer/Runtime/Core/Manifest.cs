// Vue typée de world.json, construite APRÈS ManifestCheck.Check (aucun contrôle ici : chaque
// champ lu a déjà été vérifié). Coordonnées dans l'espace CANONIQUE : la conversion vers Unity
// est faite à la construction du plan (WorldPlan), par Space.

using System.Collections.Generic;

namespace Terraloom.Importer.Core
{
    public sealed class BufferDef
    {
        public string Id, Uri, Sha256;
        public long ByteLength;
    }

    public sealed class TerrainLayerDef
    {
        public string MaterialId;
        public double TilingM;
    }

    public sealed class SplatmapDef
    {
        public string Uri;
        public int[] LayerIndices;
    }

    public sealed class TerrainDef
    {
        public int Resolution, SplatResolution;
        public double SizeM, MinHeightM, MaxHeightM;
        public double? SeaLevelM;
        public string HeightmapUri;
        public List<TerrainLayerDef> Layers = new List<TerrainLayerDef>();
        public List<SplatmapDef> Splatmaps = new List<SplatmapDef>();
    }

    public sealed class LodDef
    {
        public int Level, Triangles;
        public string Uri, Sha256;
        public double MinScreenHeight;
    }

    public sealed class BindingDef
    {
        public string Slot, MaterialId;
    }

    public sealed class AssetDef
    {
        public string Id, CollisionType, CollisionUri;
        public List<LodDef> Lods = new List<LodDef>();
        public double[] BoundsMin, BoundsMax;
        public List<BindingDef> Bindings = new List<BindingDef>();
        public bool CastShadows;
    }

    public sealed class MaterialDef
    {
        public string Id, Title, PbrClass;
        public double TilingM, Roughness, Metallic;
        public double[] BaseColor;
        /// <summary>URI de chaque carte (baseColor, normal, orm, height, emissive) ou null.</summary>
        public Dictionary<string, string> Maps = new Dictionary<string, string>();
    }

    public sealed class BatchDef
    {
        public int Index, AssetIndex, ChunkX, ChunkZ, Count;
        public string Layer, Buffer;
        public long ByteOffset;
        public long? TintsByteOffset;
        public double[] BoundsMin, BoundsMax;
        public bool CastShadows, Collision;
    }

    public sealed class RiverDef
    {
        public string Id;
        public double WidthM;
        public List<double[]> Points = new List<double[]>();
    }

    public sealed class LakeDef
    {
        public string Id;
        public double SurfaceLevelM;
        public List<double[]> Polygon = new List<double[]>();
    }

    public sealed class RoadNodeDef
    {
        public string Id, Kind;
        public double[] Position;
    }

    public sealed class RoadSegmentDef
    {
        public string Id, From, To, RoadClass, MaterialId;
        public double WidthM;
        public bool IsBridge;
        public List<double[]> Points = new List<double[]>();
    }

    public sealed class SettlementDef
    {
        public string Id, Title, Kind, StyleKitId;
        public double[] Center;
        public double RadiusM;
        public int BuildingCount;
        public List<double[]> Boundary = new List<double[]>();
    }

    public sealed class PoiDef
    {
        public string Id, Title, AssetId;
        public double[] Position;
    }

    public sealed class SpawnDef
    {
        public string Id;
        public double[] Position;
        public double YawDeg;
    }

    public sealed class ObjectiveDef
    {
        public string Id, Title;
        public double[] Position;
    }

    public sealed class LocalLightDef
    {
        public string Type;
        public double[] Position, Direction, Color;
        public double Lumens, RangeM;
        public double? SpotAngleDeg;
        public bool CastShadows;
    }

    public sealed class LightingDef
    {
        public double TimeOfDay, LatitudeDeg;
        public int DayOfYear;
        public string Weather;
        public double[] SunDirection, SunColor;
        public double SunAzimuthDeg, SunElevationDeg, SunLux, SunKelvin, SunAngularDiameterDeg;
        public bool SunCastShadows;
        public string SkyModel;
        public double SkyTurbidity, SkyLux;
        public double[] GroundAlbedo, ZenithColor, HorizonColor;
        public bool FogEnabled;
        public double[] FogColor;
        public double FogDensity, FogHeightFalloff;
        public double Ev100;
        public string Tonemapper;
        public double BloomIntensity;
        public double ShadowMaxDistanceM;
        public int ShadowCascades;
        public List<LocalLightDef> LocalLights = new List<LocalLightDef>();
    }

    public sealed class WorldManifest
    {
        public JsonValue Json;
        public string ContractsVersion, GeneratorName, GeneratorVersion;
        public string Id, Title;
        public long Seed, TotalInstances;
        public double SizeM, ChunkSizeM, MinY, MaxY;
        public List<BufferDef> Buffers = new List<BufferDef>();
        public TerrainDef Terrain = new TerrainDef();
        public List<AssetDef> Assets = new List<AssetDef>();
        public List<MaterialDef> Materials = new List<MaterialDef>();
        public List<BatchDef> Batches = new List<BatchDef>();
        public double? WaterSeaLevelM;
        public List<RiverDef> Rivers = new List<RiverDef>();
        public List<LakeDef> Lakes = new List<LakeDef>();
        public List<RoadNodeDef> RoadNodes = new List<RoadNodeDef>();
        public List<RoadSegmentDef> RoadSegments = new List<RoadSegmentDef>();
        public List<SettlementDef> Settlements = new List<SettlementDef>();
        public List<PoiDef> Pois = new List<PoiDef>();
        public LightingDef Lighting = new LightingDef();
        public List<SpawnDef> SpawnPoints = new List<SpawnDef>();
        public List<ObjectiveDef> Objectives = new List<ObjectiveDef>();

        private static double[] Vec(JsonValue v)
        {
            var r = new double[v.Count];
            for (int i = 0; i < r.Length; i++) r[i] = v[i].AsNumber;
            return r;
        }

        private static List<double[]> Vecs(JsonValue v)
        {
            var r = new List<double[]>(v.Count);
            foreach (var p in v.Items) r.Add(Vec(p));
            return r;
        }

        private static string StrOrNull(JsonValue v) => v == null || v.IsNull ? null : v.AsString;

        private static double? NumOrNull(JsonValue v) => v == null || v.IsNull ? (double?)null : v.AsNumber;

        /// <summary>Contrôle (<see cref="ManifestCheck.Check"/>) puis lecture du manifeste.</summary>
        public static WorldManifest Parse(JsonValue m)
        {
            ManifestCheck.Check(m);
            var r = new WorldManifest { Json = m };
            r.ContractsVersion = m["contractsVersion"].AsString;
            r.GeneratorName = m["generator"]["name"].AsString;
            r.GeneratorVersion = m["generator"]["version"].AsString;
            var w = m["world"];
            r.Id = w["id"].AsString;
            r.Title = w["title"].AsString;
            r.Seed = w["seed"].AsLong;
            r.SizeM = w["sizeM"].AsNumber;
            r.ChunkSizeM = w["chunkSizeM"].AsNumber;
            r.MinY = w["minY"].AsNumber;
            r.MaxY = w["maxY"].AsNumber;
            r.TotalInstances = w["totalInstances"].AsLong;
            foreach (var b in m["buffers"].Items)
                r.Buffers.Add(new BufferDef { Id = b["id"].AsString, Uri = b["uri"].AsString, ByteLength = b["byteLength"].AsLong, Sha256 = StrOrNull(b["sha256"]) });

            var t = m["terrain"];
            r.Terrain.Resolution = t["resolution"].AsInt;
            r.Terrain.SizeM = t["sizeM"].AsNumber;
            r.Terrain.MinHeightM = t["minHeightM"].AsNumber;
            r.Terrain.MaxHeightM = t["maxHeightM"].AsNumber;
            r.Terrain.SeaLevelM = NumOrNull(t["seaLevelM"]);
            r.Terrain.HeightmapUri = t["heightmap"]["uri"].AsString;
            r.Terrain.SplatResolution = t["splatResolution"].AsInt;
            foreach (var l in t["layers"].Items) r.Terrain.Layers.Add(new TerrainLayerDef { MaterialId = l["materialId"].AsString, TilingM = l["tilingM"].AsNumber });
            foreach (var s in t["splatmaps"].Items)
            {
                var idx = new int[s["layerIndices"].Count];
                for (int i = 0; i < idx.Length; i++) idx[i] = s["layerIndices"][i].AsInt;
                r.Terrain.Splatmaps.Add(new SplatmapDef { Uri = s["uri"].AsString, LayerIndices = idx });
            }

            foreach (var d in m["materials"].Items)
            {
                var md = new MaterialDef
                {
                    Id = d["id"].AsString,
                    Title = d.Get("title") != null && d["title"].IsString ? d["title"].AsString : d["id"].AsString,
                    PbrClass = d["pbrClass"].AsString,
                    TilingM = d["tilingM"].AsNumber,
                    BaseColor = Vec(d["fallback"]["baseColor"]),
                    Roughness = d["fallback"]["roughness"].AsNumber,
                    Metallic = d["fallback"]["metallic"].AsNumber,
                };
                foreach (string key in TerraloomConstants.MaterialMaps) md.Maps[key] = d["maps"].Has(key) ? StrOrNull(d["maps"][key]) : null;
                r.Materials.Add(md);
            }

            foreach (var a in m["assets"].Items)
            {
                var ad = new AssetDef
                {
                    Id = a["id"].AsString,
                    CollisionType = a["collision"]["type"].AsString,
                    CollisionUri = StrOrNull(a["collision"]["uri"]),
                    BoundsMin = Vec(a["bounds"]["min"]),
                    BoundsMax = Vec(a["bounds"]["max"]),
                    CastShadows = a["castShadows"].AsBool,
                };
                foreach (var l in a["lods"].Items)
                    ad.Lods.Add(new LodDef { Level = l["level"].AsInt, Uri = l["uri"].AsString, Triangles = l["triangles"].AsInt, MinScreenHeight = l["minScreenHeight"].AsNumber, Sha256 = StrOrNull(l["sha256"]) });
                foreach (var b in a["materialBindings"].Items) ad.Bindings.Add(new BindingDef { Slot = b["slot"].AsString, MaterialId = b["materialId"].AsString });
                r.Assets.Add(ad);
            }

            int index = 0;
            foreach (var b in m["instanceBatches"].Items)
            {
                r.Batches.Add(new BatchDef
                {
                    Index = index++,
                    AssetIndex = b["assetIndex"].AsInt,
                    ChunkX = b["chunk"][0].AsInt,
                    ChunkZ = b["chunk"][1].AsInt,
                    Layer = b["layer"].AsString,
                    Count = b["count"].AsInt,
                    Buffer = b["buffer"].AsString,
                    ByteOffset = b["byteOffset"].AsLong,
                    TintsByteOffset = b["tintsByteOffset"].IsNull ? (long?)null : b["tintsByteOffset"].AsLong,
                    BoundsMin = Vec(b["bounds"]["min"]),
                    BoundsMax = Vec(b["bounds"]["max"]),
                    CastShadows = b["castShadows"].AsBool,
                    Collision = b["collision"].AsBool,
                });
            }

            var water = m["water"];
            r.WaterSeaLevelM = NumOrNull(water["seaLevelM"]);
            foreach (var rv in water["rivers"].Items) r.Rivers.Add(new RiverDef { Id = rv["id"].AsString, WidthM = rv["widthM"].AsNumber, Points = Vecs(rv["points"]) });
            foreach (var lk in water["lakes"].Items) r.Lakes.Add(new LakeDef { Id = lk["id"].AsString, SurfaceLevelM = lk["surfaceLevelM"].AsNumber, Polygon = Vecs(lk["polygon"]) });

            foreach (var n in m["roads"]["nodes"].Items) r.RoadNodes.Add(new RoadNodeDef { Id = n["id"].AsString, Kind = n["kind"].AsString, Position = Vec(n["position"]) });
            foreach (var s in m["roads"]["segments"].Items)
            {
                r.RoadSegments.Add(new RoadSegmentDef
                {
                    Id = s["id"].AsString,
                    From = s["from"].AsString,
                    To = s["to"].AsString,
                    RoadClass = s["roadClass"].AsString,
                    WidthM = s["widthM"].AsNumber,
                    Points = Vecs(s["points"]),
                    MaterialId = s["materialId"].AsString,
                    IsBridge = s["isBridge"].AsBool,
                });
            }
            foreach (var s in m["settlements"].Items)
            {
                r.Settlements.Add(new SettlementDef
                {
                    Id = s["id"].AsString,
                    Title = s["title"].AsString,
                    Kind = s["kind"].AsString,
                    StyleKitId = s.Get("styleKitId") != null && s["styleKitId"].IsString ? s["styleKitId"].AsString : null,
                    Center = Vec(s["center"]),
                    RadiusM = s["radiusM"].AsNumber,
                    Boundary = Vecs(s["boundary"]),
                    BuildingCount = s["buildingCount"].AsInt,
                });
            }
            foreach (var p in m["pois"].Items) r.Pois.Add(new PoiDef { Id = p["id"].AsString, Title = p["title"].AsString, AssetId = p["assetId"].AsString, Position = Vec(p["position"]) });

            var lg = m["lighting"];
            var L = r.Lighting;
            L.TimeOfDay = lg["time"]["timeOfDay"].AsNumber;
            L.DayOfYear = lg["time"]["dayOfYear"].AsInt;
            L.LatitudeDeg = lg["time"]["latitudeDeg"].AsNumber;
            L.Weather = lg["time"]["weather"].AsString;
            var sun = lg["sun"];
            L.SunDirection = Vec(sun["direction"]);
            L.SunAzimuthDeg = sun["azimuthDeg"].AsNumber;
            L.SunElevationDeg = sun["elevationDeg"].AsNumber;
            L.SunLux = sun["illuminanceLux"].AsNumber;
            L.SunKelvin = sun["colorTemperatureK"].AsNumber;
            L.SunColor = Vec(sun["color"]);
            L.SunAngularDiameterDeg = sun["angularDiameterDeg"].AsNumber;
            L.SunCastShadows = sun["castShadows"].AsBool;
            var sky = lg["sky"];
            L.SkyModel = sky["model"].AsString;
            L.SkyTurbidity = sky["turbidity"].AsNumber;
            L.GroundAlbedo = Vec(sky["groundAlbedo"]);
            L.ZenithColor = Vec(sky["zenithColor"]);
            L.HorizonColor = Vec(sky["horizonColor"]);
            L.SkyLux = sky["illuminanceLux"].AsNumber;
            var fog = lg["fog"];
            L.FogEnabled = fog["enabled"].AsBool;
            L.FogColor = Vec(fog["color"]);
            L.FogDensity = fog["density"].AsNumber;
            L.FogHeightFalloff = fog["heightFalloff"].AsNumber;
            L.Ev100 = lg["exposure"]["ev100"].AsNumber;
            L.Tonemapper = lg["postprocess"]["tonemapper"].AsString;
            L.BloomIntensity = lg["postprocess"]["bloomIntensity"].AsNumber;
            L.ShadowMaxDistanceM = lg["shadows"]["maxDistanceM"].AsNumber;
            L.ShadowCascades = lg["shadows"]["cascades"].AsInt;
            foreach (var ll in lg["localLights"].Items)
            {
                L.LocalLights.Add(new LocalLightDef
                {
                    Type = ll["type"].AsString,
                    Position = Vec(ll["position"]),
                    Direction = ll.Get("direction") != null && ll["direction"].IsArray ? Vec(ll["direction"]) : null,
                    Color = Vec(ll["color"]),
                    Lumens = ll["lumens"].AsNumber,
                    RangeM = ll["rangeM"].AsNumber,
                    SpotAngleDeg = ll.Get("spotAngleDeg") != null && ll["spotAngleDeg"].IsNumber ? ll["spotAngleDeg"].AsNumber : (double?)null,
                    CastShadows = ll["castShadows"].AsBool,
                });
            }

            foreach (var s in m["gameplay"]["spawnPoints"].Items) r.SpawnPoints.Add(new SpawnDef { Id = s["id"].AsString, Position = Vec(s["position"]), YawDeg = s["yawDeg"].AsNumber });
            foreach (var o in m["gameplay"]["objectives"].Items) r.Objectives.Add(new ObjectiveDef { Id = o["id"].AsString, Title = o["title"].AsString, Position = Vec(o["position"]) });
            return r;
        }

        public BufferDef FindBuffer(string id)
        {
            foreach (var b in Buffers)
                if (b.Id == id) return b;
            return null;
        }

        public MaterialDef FindMaterial(string id)
        {
            foreach (var d in Materials)
                if (d.Id == id) return d;
            return null;
        }
    }
}
