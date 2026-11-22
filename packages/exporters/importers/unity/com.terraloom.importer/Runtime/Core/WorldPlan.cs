// Plan d'import : tout ce que la couche Unity doit construire, calculé SANS UnityEngine (donc
// testable hors de Unity, voir importers/unity/tests/). Le plan est dans l'espace de Unity
// (Space.cs) ; la couche Unity (Runtime/*.cs) ne fait plus que créer les objets.
//
// Étapes : ouverture du paquet, manifeste (JSON strict + contrôle champ par champ), tampons
// (taille, SHA-256), terrain (hauteurs, mélange), matériaux (textures décodées), assets (GLB, boîte
// de repli, collisions), lots (transformations, teintes), eau, routes, éclairage, marqueurs.

using System;
using System.Collections.Generic;
using System.IO;

namespace Terraloom.Importer.Core
{
    public enum TextureKind
    {
        /// <summary>Couleur sRGB (baseColor, emissive).</summary>
        Color,
        /// <summary>Normale OpenGL (+Y), linéaire.</summary>
        Normal,
        /// <summary>Masque Unity (R métal, G occlusion, B hauteur 0,5, A lissé = 1 − rugosité), linéaire, converti depuis l'ORM.</summary>
        Mask,
    }

    public sealed class TexturePlan
    {
        public string Uri, Key;
        public TextureKind Kind;
        public int Width, Height;
        /// <summary>RVBA 8 bits, ligne 0 = BAS de l'image (ordre de Texture2D) ; null si <see cref="Encoded"/>.</summary>
        public byte[] RgbaBottomUp;
        /// <summary>Image encodée (JPEG…) à décoder par Texture2D.LoadImage ; le masque est alors converti par <see cref="Textures.OrmToMask"/> côté Unity.</summary>
        public byte[] Encoded;
        public bool Linear => Kind != TextureKind.Color;
    }

    public sealed class MaterialPlan
    {
        /// <summary>Clé unique : id de la palette, ou « gltf:&lt;asset&gt;:&lt;emplacement&gt; », ou « terraloom.* ».</summary>
        public string Key, Title, PbrClass;
        /// <summary>Couleur de base LINÉAIRE (multipliée par la texture si elle existe).</summary>
        public float[] BaseColor;
        public float Roughness, Metallic;
        /// <summary>Taille monde d'une répétition de texture (UV des assets en mètres).</summary>
        public float TilingM = 1;
        public TexturePlan BaseMap, NormalMap, MaskMap, EmissiveMap;
        public bool DoubleSided, Transparent;
        public bool FromPalette;
    }

    public sealed class LodPlan
    {
        public int Level;
        public MeshData Mesh;
        public double MinScreenHeight;
        /// <summary>Matériau (clé de <see cref="WorldPlan.Materials"/>) de chaque sous-maillage.</summary>
        public string[] Materials;
    }

    public sealed class AssetPlan
    {
        public int Index;
        public string Id;
        public V3 BoundsMin, BoundsMax, Center;
        /// <summary>Plus grande dimension de la boîte (règle des LOD).</summary>
        public float Size;
        public List<LodPlan> Lods = new List<LodPlan>();
        public bool Proxy;
        public string CollisionType;
        /// <summary>Maillage de collision (convexe / concave) : GLB de collision, sinon dernier LOD.</summary>
        public MeshData CollisionMesh;
        public bool CastShadows;
    }

    public sealed class BatchPlan
    {
        public int Index;
        public AssetPlan Asset;
        public string Layer, Name;
        public int ChunkX, ChunkZ;
        public InstanceSet Instances;
        public V3 BoundsMin, BoundsMax;
        public bool CastShadows, Collision;
    }

    public sealed class WaterPlan
    {
        public string Id, Kind;
        public MeshData Mesh;
        public double Level, WidthM;
    }

    public sealed class RoadPlan
    {
        public string Id, From, To, RoadClass, MaterialKey, MaterialId;
        public double WidthM;
        public bool IsBridge;
        public V3[] Points;
        /// <summary>Tablier (pont) ou chaussée maillée, ou null.</summary>
        public MeshData Mesh;
    }

    public sealed class MarkerPlan
    {
        /// <summary>spawn_point, objective, poi, settlement, road_node.</summary>
        public string Kind;
        public string Id, Title, Detail;
        public V3 Position;
        /// <summary>Lacet de Unity (degrés, Euler Y), 0 = regard au Nord (+Z).</summary>
        public double UnityYawDeg;
        public double RadiusM;
        public V3[] Boundary;
    }

    public sealed class LocalLightPlan
    {
        public string Type;
        public V3 Position;
        public Q4 Rotation;
        public float[] ColorLinear;
        public double Range, SpotAngle, Candela, Lumens, ClassicIntensity;
        public bool CastShadows;
    }

    public sealed class LightingPlan
    {
        public LightingDef Source;
        public double ExposureNorm, Ev100;
        public V3 SunForward;
        public Q4 SunRotation;
        public double SunClassicIntensity, SunLux, SunKelvin;
        public float[] SunColorLinear;
        public bool SunShadows;
        public double AmbientLuminance;
        public double[] AmbientSkyLinear, AmbientEquatorLinear, AmbientGroundLinear;
        public double SkyExposure, AtmosphereThickness, SunSize;
        public bool FogEnabled;
        public List<LocalLightPlan> LocalLights = new List<LocalLightPlan>();
    }

    public sealed class WorldPlan
    {
        public ImportContext Context;
        public WorldManifest Manifest;
        public string SourceDescription;
        public Fetcher Fetcher;

        // terrain
        public int HeightmapResolution, AlphamapResolution;
        public float[,] Heights;
        public float[,,] Alphamap;
        public V3 TerrainPosition, TerrainSize;
        /// <summary>Matériau (clé) de chaque couche de sol, dans l'ordre du paquet.</summary>
        public string[] TerrainLayerMaterials;
        public float[] TerrainLayerTiling, TerrainLayerOffset;

        public Dictionary<string, MaterialPlan> Materials = new Dictionary<string, MaterialPlan>(StringComparer.Ordinal);
        public List<string> MaterialOrder = new List<string>();
        public List<AssetPlan> Assets = new List<AssetPlan>();
        public List<BatchPlan> Batches = new List<BatchPlan>();
        public List<WaterPlan> Water = new List<WaterPlan>();
        public List<RoadPlan> Roads = new List<RoadPlan>();
        public List<MarkerPlan> Markers = new List<MarkerPlan>();
        public LightingPlan Lighting = new LightingPlan();

        public const string NeutralMaterial = "terraloom.neutral";
        public const string WaterMaterial = "terraloom.water";

        private Dictionary<string, byte[]> _buffers;
        private Dictionary<string, TexturePlan> _textures;

        /// <summary>
        /// Construit le plan d'un paquet. Erreur bloquante : <see cref="TerraloomImportException"/>.
        /// <paramref name="defaultCacheDir"/> : cache des téléchargements si l'option est vide.
        /// </summary>
        public static WorldPlan Build(PackageSource source, ImportContext ctx, string defaultCacheDir)
        {
            var plan = new WorldPlan { Context = ctx, SourceDescription = source.Describe() };
            ctx.Stage("manifeste");
            byte[] manifestBytes = source.Read(TerraloomConstants.ManifestName, "manifeste");
            JsonValue json;
            try
            {
                json = JsonParser.ParseUtf8(manifestBytes);
            }
            catch (JsonParseException e)
            {
                throw new TerraloomImportException("package.bad_manifest", TerraloomConstants.ManifestName + " : JSON illisible : " + e.Message, TerraloomConstants.ManifestName, e);
            }
            plan.Manifest = WorldManifest.Parse(json);
            plan.Fetcher = new Fetcher(source, ctx, defaultCacheDir);
            ctx.Stage("tampons");
            plan.LoadBuffers(source);
            ctx.Stage("terrain");
            plan.BuildTerrain(source);
            ctx.Stage("assets");
            plan.BuildAssets();
            ctx.Stage("instances");
            plan.BuildBatches();
            ctx.Stage("eau_routes");
            plan.BuildWater();
            plan.BuildRoads();
            ctx.Stage("eclairage");
            plan.BuildLighting();
            plan.BuildMarkers();
            ctx.Stage(null);
            return plan;
        }

        // ---------------------------------------------------------------------------------
        // tampons

        private void LoadBuffers(PackageSource source)
        {
            bool verify = Context.OptBool("integrite/verifier_sha256");
            _buffers = new Dictionary<string, byte[]>(StringComparer.Ordinal);
            for (int i = 0; i < Manifest.Buffers.Count; i++)
            {
                var b = Manifest.Buffers[i];
                byte[] data = source.Read(b.Uri, "tampon « " + b.Id + " »");
                if (data.LongLength != b.ByteLength)
                    throw new TerraloomImportException("package.bad_buffer", "tampon « " + b.Id + " » de " + data.LongLength + " octets, " + b.ByteLength + " déclarés", b.Uri);
                if (verify && b.Sha256 != null && PackagePath.Sha256Hex(data) != b.Sha256)
                    throw new TerraloomImportException("package.bad_buffer", "tampon « " + b.Id + " » : SHA-256 incorrect", b.Uri);
                _buffers[b.Id] = data;
            }
        }

        /// <summary>Octets d'un fichier du paquet : tampon déclaré de même URI s'il existe (déjà contrôlé), sinon lu.</summary>
        private byte[] PackageFile(PackageSource source, string uri, string what)
        {
            foreach (var b in Manifest.Buffers)
                if (b.Uri == uri) return _buffers[b.Id];
            return source.Read(uri, what);
        }

        // ---------------------------------------------------------------------------------
        // terrain

        private void BuildTerrain(PackageSource source)
        {
            var t = Manifest.Terrain;
            byte[] r16 = PackageFile(source, t.HeightmapUri, "carte de hauteur");
            ushort[] q = TerrainGrid.DecodeR16(r16, t.Resolution);
            HeightmapResolution = TerrainGrid.IsUnityHeightmapResolution(t.Resolution) ? t.Resolution : TerrainGrid.UnityHeightmapResolutionFor(t.Resolution);
            if (HeightmapResolution != t.Resolution)
                Context.Warn("terrain.resampled", "carte de hauteur de " + t.Resolution + "² rééchantillonnée en " + HeightmapResolution + "² (Unity exige 2^n + 1, de 33 à 4097)", "terrain.resolution");
            Heights = TerrainGrid.UnityHeights(q, t.Resolution, HeightmapResolution);
            TerrainPosition = new V3((float)(-t.SizeM / 2), (float)t.MinHeightM, (float)(-t.SizeM / 2));
            TerrainSize = new V3((float)t.SizeM, (float)(t.MaxHeightM - t.MinHeightM), (float)t.SizeM);

            var images = new PngImage[t.Splatmaps.Count];
            var indices = new int[t.Splatmaps.Count][];
            for (int i = 0; i < images.Length; i++)
            {
                byte[] png = PackageFile(source, t.Splatmaps[i].Uri, "carte de mélange " + i);
                try
                {
                    images[i] = Png.Decode(png);
                }
                catch (TerraloomImportException e)
                {
                    throw new TerraloomImportException(e.Code, "carte de mélange « " + t.Splatmaps[i].Uri + " » : " + e.Message, t.Splatmaps[i].Uri, e);
                }
                indices[i] = t.Splatmaps[i].LayerIndices;
                if (indices[i].Length > images[i].SourceChannels)
                    throw new TerraloomImportException("package.bad_buffer", "carte de mélange « " + t.Splatmaps[i].Uri + " » à " + images[i].SourceChannels + " canaux pour " + indices[i].Length + " couches", t.Splatmaps[i].Uri);
            }
            byte[] splat = TerrainGrid.CombineSplat(images, indices, t.SplatResolution, t.Layers.Count);
            int requested = (int)Context.OptNumber("terrain/resolution_melange");
            if (requested == 0) AlphamapResolution = TerrainGrid.UnityAlphamapResolutionFor(t.SplatResolution);
            else if (TerrainGrid.IsPowerOfTwo(requested) && requested >= TerraloomConstants.UnityMinAlphamapResolution) AlphamapResolution = requested;
            else
            {
                AlphamapResolution = TerrainGrid.UnityAlphamapResolutionFor(requested);
                Context.Warn("option.invalid", "terrain/resolution_melange = " + requested + " n'est pas une puissance de deux d'au moins 16 : " + AlphamapResolution + " utilisé", "terrain/resolution_melange");
            }
            Alphamap = TerrainGrid.UnityAlphamap(splat, t.SplatResolution, t.Layers.Count, AlphamapResolution, out int renormalized);
            if (renormalized > 0)
                Context.Warn("terrain.splat_renormalized", renormalized + " texel(s) de mélange dont la somme des poids s'écarte de 255 de plus de 1 : poids renormalisés", "terrain.splatmaps");

            TerrainLayerMaterials = new string[t.Layers.Count];
            TerrainLayerTiling = new float[t.Layers.Count];
            TerrainLayerOffset = new float[t.Layers.Count];
            for (int k = 0; k < t.Layers.Count; k++)
            {
                var layer = t.Layers[k];
                string key = layer.MaterialId;
                if (Manifest.FindMaterial(layer.MaterialId) == null)
                {
                    Context.Warn("terrain.layer_material_missing", "couche de sol " + k + " : matériau « " + layer.MaterialId + " » absent de la palette, gris neutre utilisé", "terrain.layers[" + k + "]");
                    key = NeutralMaterial;
                }
                TerrainLayerMaterials[k] = EnsureMaterial(key);
                TerrainLayerTiling[k] = (float)layer.TilingM;
                TerrainLayerOffset[k] = (float)TerrainGrid.TileOffset(t.SizeM, layer.TilingM);
            }
        }

        // ---------------------------------------------------------------------------------
        // matériaux

        /// <summary>Clé du matériau prête dans <see cref="Materials"/> (palette ou matériaux de l'importeur).</summary>
        private string EnsureMaterial(string key)
        {
            if (Materials.ContainsKey(key)) return key;
            MaterialPlan m;
            if (key == NeutralMaterial)
            {
                m = new MaterialPlan { Key = key, Title = "Terraloom (neutre)", PbrClass = "terraloom.neutral", BaseColor = new[] { 0.5f, 0.5f, 0.5f }, Roughness = 0.9f, Metallic = 0 };
            }
            else if (key == WaterMaterial)
            {
                m = new MaterialPlan { Key = key, Title = "Terraloom (eau)", PbrClass = "terraloom.water", BaseColor = new[] { 0.05f, 0.16f, 0.22f }, Roughness = 0.06f, Metallic = 0, Transparent = true };
            }
            else
            {
                var d = Manifest.FindMaterial(key) ?? throw new InvalidOperationException("matériau inconnu " + key);
                m = new MaterialPlan
                {
                    Key = key,
                    Title = d.Title,
                    PbrClass = d.PbrClass,
                    BaseColor = new[] { (float)d.BaseColor[0], (float)d.BaseColor[1], (float)d.BaseColor[2] },
                    Roughness = (float)d.Roughness,
                    Metallic = (float)d.Metallic,
                    TilingM = (float)d.TilingM,
                    FromPalette = true,
                };
                m.BaseMap = Texture(d, "baseColor", TextureKind.Color);
                m.NormalMap = Texture(d, "normal", TextureKind.Normal);
                m.MaskMap = Texture(d, "orm", TextureKind.Mask);
                m.EmissiveMap = Texture(d, "emissive", TextureKind.Color);
                if (m.BaseMap != null) m.BaseColor = new[] { 1f, 1f, 1f };
            }
            Materials.Add(key, m);
            MaterialOrder.Add(key);
            return key;
        }

        private TexturePlan Texture(MaterialDef d, string map, TextureKind kind)
        {
            string uri = d.Maps[map];
            if (uri == null) return null;
            if (_textures == null) _textures = new Dictionary<string, TexturePlan>(StringComparer.Ordinal);
            string key = uri + "|" + kind;
            if (_textures.TryGetValue(key, out var known)) return known;
            string what = "texture " + map + " de « " + d.Id + " »";
            byte[] bytes = Fetcher.Fetch(uri, null, what);
            TexturePlan tex = null;
            if (bytes == null)
            {
                Context.Warn("material.texture_missing", what + " : " + Fetcher.LastError + " ; couleur de secours utilisée", uri);
            }
            else if (Png.LooksLikePng(bytes))
            {
                try
                {
                    var img = Png.Decode(bytes);
                    byte[] rgba = kind == TextureKind.Mask ? Textures.OrmToMask(img.Rgba) : kind == TextureKind.Normal ? Textures.OpaqueAlpha(img.Rgba) : img.Rgba;
                    tex = new TexturePlan { Uri = uri, Key = key, Kind = kind, Width = img.Width, Height = img.Height, RgbaBottomUp = Png.RowsBottomUp(rgba, img.Width, img.Height) };
                }
                catch (TerraloomImportException e)
                {
                    Context.Warn("material.texture_invalid", what + " : " + e.Message + " ; couleur de secours utilisée", uri);
                }
            }
            else if (Textures.LooksLikeJpeg(bytes))
            {
                tex = new TexturePlan { Uri = uri, Key = key, Kind = kind, Encoded = bytes };
            }
            else
            {
                Context.Warn("material.texture_invalid", what + " : ni PNG ni JPEG ; couleur de secours utilisée", uri);
            }
            _textures[key] = tex;
            return tex;
        }

        /// <summary>Matériau de repli d'un emplacement non lié : facteurs PBR du GLB.</summary>
        private string GltfMaterialKey(AssetDef a, SubMeshData sub)
        {
            string key = "gltf:" + a.Id + ":" + sub.Slot;
            if (!Materials.ContainsKey(key))
            {
                var g = sub.Material ?? new GltfMaterial();
                Materials.Add(key, new MaterialPlan
                {
                    Key = key,
                    Title = a.Id + " / " + (sub.Slot.Length > 0 ? sub.Slot : "(sans nom)"),
                    PbrClass = sub.Slot,
                    BaseColor = new[] { g.BaseColor[0], g.BaseColor[1], g.BaseColor[2] },
                    Roughness = g.Roughness,
                    Metallic = g.Metallic,
                    DoubleSided = g.DoubleSided,
                });
                MaterialOrder.Add(key);
            }
            return key;
        }

        // ---------------------------------------------------------------------------------
        // assets

        private MeshData LoadGlb(string uri, string sha256, string what, string name, string missingCode, string missingSuffix)
        {
            byte[] bytes = Fetcher.Fetch(uri, sha256, what);
            if (bytes == null)
            {
                Context.Warn(missingCode, what + " : " + Fetcher.LastError + missingSuffix, uri);
                return null;
            }
            try
            {
                return Glb.Read(bytes, name);
            }
            catch (GlbException e)
            {
                Context.Warn("asset.glb_invalid", what + " : GLB illisible (" + e.Message + ")", uri);
                return null;
            }
        }

        private void BuildAssets()
        {
            for (int i = 0; i < Manifest.Assets.Count; i++)
            {
                var a = Manifest.Assets[i];
                var plan = new AssetPlan { Index = i, Id = a.Id, CollisionType = a.CollisionType, CastShadows = a.CastShadows };
                plan.BoundsMin = V3.Min(Space.Point(a.BoundsMin[0], a.BoundsMin[1], a.BoundsMin[2]), Space.Point(a.BoundsMax[0], a.BoundsMax[1], a.BoundsMax[2]));
                plan.BoundsMax = V3.Max(Space.Point(a.BoundsMin[0], a.BoundsMin[1], a.BoundsMin[2]), Space.Point(a.BoundsMax[0], a.BoundsMax[1], a.BoundsMax[2]));
                plan.Center = (plan.BoundsMin + plan.BoundsMax) * 0.5f;
                var ext = plan.BoundsMax - plan.BoundsMin;
                plan.Size = Math.Max(ext.X, Math.Max(ext.Y, ext.Z));
                var bindings = new Dictionary<string, string>(StringComparer.Ordinal);
                foreach (var b in a.Bindings) bindings[b.Slot] = b.MaterialId;

                var lods = new List<LodDef>(a.Lods);
                lods.Sort((x, y) => x.Level.CompareTo(y.Level));
                foreach (var lod in lods)
                {
                    string what = "LOD " + lod.Level + " de « " + a.Id + " »";
                    var mesh = LoadGlb(lod.Uri, lod.Sha256, what, a.Id + ".lod" + lod.Level, "asset.lod_missing", " ; LOD ignoré");
                    if (mesh == null) continue;
                    var mats = new string[mesh.SubMeshes.Count];
                    for (int s = 0; s < mats.Length; s++) mats[s] = MaterialForSlot(a, mesh.SubMeshes[s], bindings);
                    plan.Lods.Add(new LodPlan { Level = lod.Level, Mesh = mesh, MinScreenHeight = lod.MinScreenHeight, Materials = mats });
                }
                if (plan.Lods.Count == 0)
                {
                    if (a.Lods.Count > 0) Context.Warn("asset.proxy", "« " + a.Id + " » : aucun LOD utilisable, boîte englobante affichée", "assets[" + i + "]");
                    plan.Proxy = true;
                    string mat = NeutralMaterial;
                    foreach (var b in a.Bindings)
                    {
                        if (Manifest.FindMaterial(b.MaterialId) != null)
                        {
                            mat = b.MaterialId;
                            break;
                        }
                    }
                    var box = Geometry.Box(plan.BoundsMin, plan.BoundsMax, a.Id + ".proxy", "proxy");
                    plan.Lods.Add(new LodPlan { Level = 0, Mesh = box, MinScreenHeight = 0, Materials = new[] { EnsureMaterial(mat) } });
                }
                if (a.CollisionType == "convex" || a.CollisionType == "trimesh")
                {
                    if (a.CollisionUri != null) plan.CollisionMesh = LoadGlb(a.CollisionUri, null, "collision de « " + a.Id + " »", a.Id + ".collision", "asset.collision_missing", " ; dernier LOD utilisé");
                    if (plan.CollisionMesh == null) plan.CollisionMesh = plan.Lods[plan.Lods.Count - 1].Mesh;
                }
                Assets.Add(plan);
            }
        }

        private string MaterialForSlot(AssetDef a, SubMeshData sub, Dictionary<string, string> bindings)
        {
            if (bindings.TryGetValue(sub.Slot, out string id))
            {
                if (Manifest.FindMaterial(id) != null) return EnsureMaterial(id);
                Context.Warn("asset.material_missing", "« " + a.Id + " » : matériau « " + id + " » de l'emplacement « " + sub.Slot + " » absent de la palette", "assets." + a.Id);
            }
            else
            {
                Context.Warn("asset.unbound_slot", "« " + a.Id + " » : emplacement « " + sub.Slot + " » sans liaison, matériau du GLB gardé", "assets." + a.Id);
            }
            return GltfMaterialKey(a, sub);
        }

        /// <summary>
        /// Rayon d'une collision « capsule » : le contrat n'en donne pas ; 10 % de la plus petite
        /// largeur de la boîte (à l'échelle), entre 10 cm et la demi-largeur (comme l'importeur Godot).
        /// </summary>
        public static float CapsuleRadius(V3 boundsSize)
        {
            float width = Math.Min(boundsSize.X, boundsSize.Z);
            return Math.Min(Math.Max(0.1f * width, 0.1f), Math.Max(width * 0.5f, 0.005f));
        }

        // ---------------------------------------------------------------------------------
        // lots

        private void BuildBatches()
        {
            int groups = (int)Context.OptNumber("instances/groupes_teintes_max");
            foreach (var b in Manifest.Batches)
            {
                var asset = Assets[b.AssetIndex];
                var set = Instances.Read(_buffers[b.Buffer], b.ByteOffset, b.Count, b.TintsByteOffset);
                Instances.GroupTints(set, groups);
                var plan = new BatchPlan
                {
                    Index = b.Index,
                    Asset = asset,
                    Layer = b.Layer,
                    ChunkX = b.ChunkX,
                    ChunkZ = b.ChunkZ,
                    Instances = set,
                    CastShadows = b.CastShadows,
                    Collision = b.Collision,
                    Name = PackagePath.NodeName(asset.Id) + "_" + PackagePath.ChunkLabel(b.ChunkX) + "_" + PackagePath.ChunkLabel(b.ChunkZ),
                };
                var p0 = Space.Point(b.BoundsMin[0], b.BoundsMin[1], b.BoundsMin[2]);
                var p1 = Space.Point(b.BoundsMax[0], b.BoundsMax[1], b.BoundsMax[2]);
                plan.BoundsMin = V3.Min(p0, p1);
                plan.BoundsMax = V3.Max(p0, p1);
                Batches.Add(plan);
            }
            // Noms uniques (deux lots d'un même asset dans un même chunk : suffixe _bN).
            var seen = new Dictionary<string, int>(StringComparer.Ordinal);
            foreach (var p in Batches) seen[p.Name] = seen.TryGetValue(p.Name, out int n) ? n + 1 : 1;
            foreach (var p in Batches)
                if (seen[p.Name] > 1) p.Name += "_b" + p.Index;
        }

        // ---------------------------------------------------------------------------------
        // eau et routes

        private void BuildWater()
        {
            if (!Context.OptBool("eau/maillages")) return;
            double? sea = Manifest.WaterSeaLevelM ?? Manifest.Terrain.SeaLevelM;
            if (sea.HasValue)
            {
                // Mer prolongée au-delà de la carte (horizon) : trois fois sa taille.
                Water.Add(new WaterPlan { Id = "Sea", Kind = "sea", Level = sea.Value, Mesh = Geometry.Plane((float)(Manifest.SizeM * 3), (float)sea.Value, "terraloom.sea", WaterMaterial) });
                EnsureMaterial(WaterMaterial);
            }
            for (int i = 0; i < Manifest.Lakes.Count; i++)
            {
                var lake = Manifest.Lakes[i];
                var mesh = Geometry.Lake(lake.Polygon, lake.SurfaceLevelM, lake.Id, WaterMaterial);
                if (mesh == null)
                {
                    Context.Warn("water.lake_invalid", "lac « " + lake.Id + " » : contour non triangulable (auto-intersection ?)", "water.lakes[" + i + "]");
                    continue;
                }
                Water.Add(new WaterPlan { Id = lake.Id, Kind = "lake", Level = lake.SurfaceLevelM, Mesh = mesh });
                EnsureMaterial(WaterMaterial);
            }
            foreach (var river in Manifest.Rivers)
            {
                var mesh = Geometry.Ribbon(river.Points, river.WidthM, 0, 0, river.Id, WaterMaterial);
                if (mesh == null) continue;
                Water.Add(new WaterPlan { Id = river.Id, Kind = "river", WidthM = river.WidthM, Mesh = mesh });
                EnsureMaterial(WaterMaterial);
            }
        }

        private void BuildRoads()
        {
            string mode = Context.OptString("routes/maillages");
            foreach (var s in Manifest.RoadSegments)
            {
                var road = new RoadPlan { Id = s.Id, From = s.From, To = s.To, RoadClass = s.RoadClass, WidthM = s.WidthM, MaterialId = s.MaterialId, IsBridge = s.IsBridge };
                road.Points = new V3[s.Points.Count];
                for (int i = 0; i < road.Points.Length; i++) road.Points[i] = Space.Point(s.Points[i][0], s.Points[i][1], s.Points[i][2]);
                if (mode == "toutes" || (mode == "ponts" && s.IsBridge))
                {
                    road.MaterialKey = EnsureMaterial(Manifest.FindMaterial(s.MaterialId) != null ? s.MaterialId : NeutralMaterial);
                    road.Mesh = Geometry.Ribbon(s.Points, s.WidthM, s.IsBridge ? 0 : Geometry.RoadLiftM, s.IsBridge ? Geometry.DeckThicknessM : 0, s.Id + (s.IsBridge ? ".deck" : ".surface"), road.MaterialKey);
                }
                Roads.Add(road);
            }
        }

        // ---------------------------------------------------------------------------------
        // éclairage et marqueurs

        private void BuildLighting()
        {
            var l = Manifest.Lighting;
            var p = Lighting;
            p.Source = l;
            p.Ev100 = l.Ev100;
            p.ExposureNorm = LightingMath.ExposureNorm(l.Ev100);
            p.SunForward = LightingMath.SunForward(l.SunDirection);
            p.SunRotation = LightingMath.LookRotation(p.SunForward);
            p.SunClassicIntensity = LightingMath.ClassicIntensity(l.SunLux, l.Ev100);
            p.SunLux = l.SunLux;
            p.SunKelvin = l.SunKelvin;
            p.SunColorLinear = new[] { (float)l.SunColor[0], (float)l.SunColor[1], (float)l.SunColor[2] };
            p.SunShadows = l.SunCastShadows;
            LightingMath.TrilightColors(l, out p.AmbientSkyLinear, out p.AmbientEquatorLinear, out p.AmbientGroundLinear, out p.AmbientLuminance);
            p.SkyExposure = LightingMath.ProceduralSkyExposure(p.AmbientLuminance);
            p.AtmosphereThickness = LightingMath.AtmosphereThickness(l.SkyTurbidity);
            p.SunSize = LightingMath.ProceduralSunSize(l.SunAngularDiameterDeg);
            p.FogEnabled = l.FogEnabled && l.FogDensity > 0 && Context.OptString("brouillard/mode") != "aucun";
            foreach (var ll in l.LocalLights)
            {
                double cd = LightingMath.Candela(ll.Lumens, ll.Type, ll.SpotAngleDeg);
                var lp = new LocalLightPlan
                {
                    Type = ll.Type,
                    Position = Space.Point(ll.Position[0], ll.Position[1], ll.Position[2]),
                    ColorLinear = new[] { (float)ll.Color[0], (float)ll.Color[1], (float)ll.Color[2] },
                    Range = ll.RangeM,
                    SpotAngle = ll.SpotAngleDeg ?? 0,
                    Candela = cd,
                    Lumens = ll.Lumens,
                    ClassicIntensity = p.ExposureNorm * cd / Math.PI,
                    CastShadows = ll.CastShadows,
                    Rotation = Q4.Identity,
                };
                if (ll.Type == "spot" && ll.Direction != null) lp.Rotation = LightingMath.LookRotation(Space.Point(ll.Direction[0], ll.Direction[1], ll.Direction[2]));
                p.LocalLights.Add(lp);
            }
        }

        private void BuildMarkers()
        {
            foreach (var s in Manifest.SpawnPoints)
                Markers.Add(new MarkerPlan { Kind = "spawn_point", Id = s.Id, Title = s.Id, Position = Space.Point(s.Position[0], s.Position[1], s.Position[2]), UnityYawDeg = Space.Yaw(s.YawDeg) });
            foreach (var o in Manifest.Objectives)
                Markers.Add(new MarkerPlan { Kind = "objective", Id = o.Id, Title = o.Title, Position = Space.Point(o.Position[0], o.Position[1], o.Position[2]) });
            foreach (var p in Manifest.Pois)
                Markers.Add(new MarkerPlan { Kind = "poi", Id = p.Id, Title = p.Title, Detail = p.AssetId, Position = Space.Point(p.Position[0], p.Position[1], p.Position[2]) });
            foreach (var s in Manifest.Settlements)
            {
                var boundary = new V3[s.Boundary.Count];
                for (int i = 0; i < boundary.Length; i++) boundary[i] = Space.PlanePoint(s.Boundary[i][0], s.Boundary[i][1], s.Center[1]);
                Markers.Add(new MarkerPlan { Kind = "settlement", Id = s.Id, Title = s.Title, Detail = s.Kind, Position = Space.Point(s.Center[0], s.Center[1], s.Center[2]), RadiusM = s.RadiusM, Boundary = boundary });
            }
            foreach (var n in Manifest.RoadNodes)
                Markers.Add(new MarkerPlan { Kind = "road_node", Id = n.Id, Title = n.Id, Detail = n.Kind, Position = Space.Point(n.Position[0], n.Position[1], n.Position[2]) });
        }

        // ---------------------------------------------------------------------------------
        // métadonnées

        /// <summary>Métadonnées du monde importé (format, contrats, générateur, monde, importeur, statistiques).</summary>
        public JsonValue Metadata()
        {
            var m = Manifest;
            var world = new JsonObjectBuilder()
                .Add("id", m.Id).Add("title", m.Title).Add("seed", m.Seed).Add("sizeM", m.SizeM).Add("chunkSizeM", m.ChunkSizeM)
                .Add("minY", m.MinY).Add("maxY", m.MaxY).Add("totalInstances", m.TotalInstances);
            var stats = new JsonObjectBuilder()
                .Add("assets", Assets.Count).Add("batches", Batches.Count).Add("materials", Materials.Count)
                .Add("fetch", new JsonObjectBuilder().Add("package", Fetcher.FromPackage).Add("cache", Fetcher.FromCache).Add("downloaded", Fetcher.Downloaded).Add("failed", Fetcher.Failed));
            var warnings = new List<JsonValue>();
            foreach (var w in Context.Warnings) warnings.Add(new JsonObjectBuilder().Add("code", w.Code).Add("message", w.Message).Add("path", w.FieldPath).Build());
            var timings = new JsonObjectBuilder();
            foreach (var t in Context.Timings) timings.Add(t.Key, Math.Round(t.Value, 3));
            return new JsonObjectBuilder()
                .Add("format", TerraloomConstants.Format)
                .Add("formatVersion", TerraloomConstants.FormatVersion)
                .Add("contractsVersion", m.ContractsVersion)
                .Add("generator", new JsonObjectBuilder().Add("name", m.GeneratorName).Add("version", m.GeneratorVersion))
                .Add("world", world)
                .Add("importer", new JsonObjectBuilder().Add("name", TerraloomConstants.ImporterName).Add("version", TerraloomConstants.ImporterVersion))
                .Add("source", SourceDescription)
                .Add("options", Context.EffectiveOptions())
                .Add("stats", stats)
                .Add("timingsMs", timings)
                .Add("warnings", Json.Array(warnings))
                .Build();
        }

        /// <summary>Raccourci : ouvre le paquet <paramref name="path"/> et construit son plan.</summary>
        public static WorldPlan FromPath(string path, ImportContext ctx, string defaultCacheDir)
        {
            var source = PackageSource.Open(path);
            return Build(source, ctx, defaultCacheDir ?? Path.Combine(Path.GetTempPath(), "terraloom_cache"));
        }
    }

    /// <summary>Petites conversions de pixels communes au cœur et à la couche Unity.</summary>
    public static class Textures
    {
        public static bool LooksLikeJpeg(byte[] data) => data != null && data.Length > 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF;

        /// <summary>
        /// ORM du contrat (R occlusion, G rugosité, B métal) -> masque de Unity (R métal, G occlusion,
        /// B hauteur neutre 0,5, A lissé = 1 − rugosité) : MaskMap HDRP et TerrainLayer, et, pour le
        /// Built-in / l'URP, MetallicGlossMap (R, A) et OcclusionMap (G) à partir de la même texture.
        /// </summary>
        public static byte[] OrmToMask(byte[] rgba)
        {
            var r = new byte[rgba.Length];
            for (int i = 0; i < rgba.Length; i += 4)
            {
                r[i] = rgba[i + 2];
                r[i + 1] = rgba[i];
                r[i + 2] = 128;
                r[i + 3] = (byte)(255 - rgba[i + 1]);
            }
            return r;
        }

        /// <summary>Alpha forcé à 255 : le décodage de normales de Unity (UnpackNormalmapRGorAG) lit x = R · A.</summary>
        public static byte[] OpaqueAlpha(byte[] rgba)
        {
            var r = (byte[])rgba.Clone();
            for (int i = 3; i < r.Length; i += 4) r[i] = 255;
            return r;
        }

        /// <summary>Pixels RVBA d'une couleur LINÉAIRE unie, encodée sRGB (couches de sol sans texture).</summary>
        public static byte[] Solid(float[] linear, int width, int height)
        {
            var srgb = LightingMath.Srgb(new double[] { linear[0], linear[1], linear[2] });
            var r = new byte[width * height * 4];
            for (int i = 0; i < r.Length; i += 4)
            {
                r[i] = (byte)Math.Round(Math.Max(0, Math.Min(1, srgb[0])) * 255);
                r[i + 1] = (byte)Math.Round(Math.Max(0, Math.Min(1, srgb[1])) * 255);
                r[i + 2] = (byte)Math.Round(Math.Max(0, Math.Min(1, srgb[2])) * 255);
                r[i + 3] = 255;
            }
            return r;
        }
    }
}
