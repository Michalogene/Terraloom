// Construction de la hiérarchie Unity à partir du plan d'import (WorldPlan, déjà converti dans
// l'espace de Unity) :
//
//   <id du monde>            TerraloomWorld (métadonnées, avertissements)
//     Terrain                Terrain + TerrainCollider (TerrainData, TerrainLayer par couche)
//     Instances/<couche>/    TerraloomInstanceBatch par lot (mode « instancie »)
//                            ou un GameObject par instance avec LODGroup (mode « objets »)
//     Collisions/<lot>       un enfant par instance : BoxCollider / CapsuleCollider / MeshCollider
//     Water/                 Sea, un maillage par lac et par rivière
//     Roads/<tronçon>        TerraloomRoad (+ Deck : tablier maillé et MeshCollider des ponts) ; Roads/Nodes
//     Lighting/              Sun, LocalLights/, Environment (TerraloomEnvironment), PostProcessVolume
//     Gameplay/              SpawnPoints/, Objectives/, Pois/, Settlements/ : TerraloomMarker

using System;
using System.Collections.Generic;
using System.Reflection;
using Terraloom.Importer.Core;
using UnityEngine;
using UnityEngine.Rendering;

namespace Terraloom.Importer
{
    internal sealed class WorldBuilder
    {
        private readonly WorldPlan _plan;
        private readonly ImportContext _ctx;
        private readonly ITerraloomAssetSink _sink;
        private readonly TerraloomRenderPipeline _pipeline;
        private readonly MeshFactory _meshes;
        private readonly MaterialFactory _materials;
        private readonly bool _physical;
        private readonly bool _liveInScene;

        /// <summary>Objets créés (maillages, matériaux, textures…), détruits si la construction échoue.</summary>
        public readonly List<UnityEngine.Object> Created = new List<UnityEngine.Object>();
        public GameObject Root { get; private set; }

        /// <param name="liveInScene">Vrai si le monde est créé dans la scène ouverte (API, menu) : son
        /// environnement est appliqué tout de suite ; faux pour l'importeur d'assets (le préfabriqué
        /// l'appliquera une fois posé dans une scène).</param>
        public WorldBuilder(WorldPlan plan, ITerraloomAssetSink sink, bool liveInScene)
        {
            _liveInScene = liveInScene;
            _plan = plan;
            _ctx = plan.Context;
            _sink = sink;
            _pipeline = UnityConvert.DetectPipeline();
            string mode = _ctx.OptString("eclairage/unites_physiques");
            _physical = mode == "oui" || (mode == "auto" && _pipeline == TerraloomRenderPipeline.HighDefinition);
            _meshes = new MeshFactory(sink, Created);
            _materials = new MaterialFactory(plan, sink, Created, _pipeline);
        }

        private static GameObject Child(Transform parent, string name)
        {
            var go = new GameObject(name);
            go.transform.SetParent(parent, false);
            return go;
        }

        private static Transform Group(Transform parent, string name)
        {
            var existing = parent.Find(name);
            return existing != null ? existing : Child(parent, name).transform;
        }

        private void Register(string key, UnityEngine.Object o)
        {
            Created.Add(o);
            _sink.Add(key, o);
        }

        public GameObject Build()
        {
            var m = _plan.Manifest;
            Root = new GameObject(m.Id);
            _ctx.Stage("unity_terrain");
            BuildTerrain();
            _ctx.Stage("unity_instances");
            BuildInstances();
            _ctx.Stage("unity_eau_routes");
            BuildWater();
            BuildRoads();
            _ctx.Stage("unity_eclairage");
            BuildLighting();
            BuildGameplay();
            _ctx.Stage(null);
            var world = Root.AddComponent<TerraloomWorld>();
            world.worldId = m.Id;
            world.title = m.Title;
            world.seed = m.Seed;
            world.sizeM = (float)m.SizeM;
            world.chunkSizeM = (float)m.ChunkSizeM;
            world.minY = (float)m.MinY;
            world.maxY = (float)m.MaxY;
            world.totalInstances = m.TotalInstances;
            world.format = TerraloomConstants.Format + " " + TerraloomConstants.FormatVersion;
            world.contractsVersion = m.ContractsVersion;
            world.generatorName = m.GeneratorName;
            world.generatorVersion = m.GeneratorVersion;
            world.importerVersion = TerraloomConstants.ImporterName + " " + TerraloomConstants.ImporterVersion;
            world.renderPipeline = _pipeline.ToString();
            world.physicalLightUnits = _physical;
            world.ev100 = (float)m.Lighting.Ev100;
            world.shadowMaxDistanceM = (float)m.Lighting.ShadowMaxDistanceM;
            world.shadowCascades = m.Lighting.ShadowCascades;
            var warnings = new List<TerraloomImportWarning>();
            foreach (var w in _ctx.Warnings) warnings.Add(new TerraloomImportWarning { code = w.Code, message = w.Message, path = w.FieldPath });
            world.warnings = warnings.ToArray();
            world.metadataJson = JsonWriter.Write(_plan.Metadata(), true);
            if (_ctx.OptBool("metadonnees/manifeste_complet")) world.manifestJson = JsonWriter.Write(m.Json, true);
            return Root;
        }

        // ---------------------------------------------------------------------------------
        // terrain

        private void BuildTerrain()
        {
            var t = _plan.Manifest.Terrain;
            var data = new TerrainData { name = _plan.Manifest.Id + ".terrain" };
            // Résolution AVANT la taille : changer la résolution réinitialise la carte de hauteur.
            data.heightmapResolution = _plan.HeightmapResolution;
            data.size = UnityConvert.V(_plan.TerrainSize);
            data.SetHeights(0, 0, _plan.Heights);
            var layers = new TerrainLayer[_plan.TerrainLayerMaterials.Length];
            for (int k = 0; k < layers.Length; k++)
            {
                var p = _materials.PlanOf(_plan.TerrainLayerMaterials[k]);
                var layer = new TerrainLayer { name = p.Key + ".layer" + k };
                layer.diffuseTexture = _materials.Texture(p.BaseMap) ?? _materials.Solid(p.Key, p.BaseColor);
                layer.normalMapTexture = _materials.Texture(p.NormalMap);
                layer.maskMapTexture = _materials.Texture(p.MaskMap);
                layer.normalScale = 1f;
                layer.metallic = p.MaskMap != null ? 1f : p.Metallic;
                layer.smoothness = p.MaskMap != null ? 1f : 1f - p.Roughness;
                layer.tileSize = new Vector2(_plan.TerrainLayerTiling[k], _plan.TerrainLayerTiling[k]);
                layer.tileOffset = new Vector2(_plan.TerrainLayerOffset[k], _plan.TerrainLayerOffset[k]);
                layers[k] = layer;
                Register("terrain/layer" + k, layer);
            }
            data.terrainLayers = layers;
            data.alphamapResolution = _plan.AlphamapResolution;
            data.SetAlphamaps(0, 0, _plan.Alphamap);
            Register("terrain/data", data);
            var go = Terrain.CreateTerrainGameObject(data);
            go.name = "Terrain";
            go.transform.SetParent(Root.transform, false);
            go.transform.localPosition = UnityConvert.V(_plan.TerrainPosition);
            var terrain = go.GetComponent<Terrain>();
            terrain.drawInstanced = true;
            var shader = MaterialFactory.FindTerrainShader(_pipeline);
            if (shader != null)
            {
                var mat = new Material(shader) { name = _plan.Manifest.Id + ".terrain_material" };
                terrain.materialTemplate = mat;
                Register("terrain/material", mat);
            }
            if (!_ctx.OptBool("terrain/collision"))
            {
                var collider = go.GetComponent<TerrainCollider>();
                if (collider != null) UnityEngine.Object.DestroyImmediate(collider);
            }
        }

        // ---------------------------------------------------------------------------------
        // instances et collisions

        private TerraloomLodLevel[] Lods(AssetPlan asset)
        {
            var result = new TerraloomLodLevel[asset.Lods.Count];
            for (int k = 0; k < result.Length; k++)
            {
                var l = asset.Lods[k];
                var mats = new Material[l.Materials.Length];
                for (int s = 0; s < mats.Length; s++) mats[s] = _materials.Get(l.Materials[s]);
                result[k] = new TerraloomLodLevel
                {
                    mesh = _meshes.Get(l.Mesh, "mesh/" + asset.Id + "/lod" + l.Level),
                    materials = mats,
                    minScreenHeight = (float)l.MinScreenHeight,
                };
            }
            return result;
        }

        private void BuildInstances()
        {
            var root = Child(Root.transform, "Instances").transform;
            Transform collisions = null;
            bool objects = _ctx.OptString("instances/mode") == "objets";
            bool cull = _ctx.OptBool("lod/masquer_au_dela_du_dernier");
            float bias = (float)_ctx.OptNumber("lod/biais");
            bool withCollisions = _ctx.OptBool("instances/collisions");
            foreach (var b in _plan.Batches)
            {
                var layer = Group(root, b.Layer);
                var lods = Lods(b.Asset);
                var set = b.Instances;
                if (objects)
                {
                    BuildObjects(layer, b, lods, cull, bias, withCollisions);
                    continue;
                }
                var go = Child(layer, b.Name);
                var batch = go.AddComponent<TerraloomInstanceBatch>();
                batch.assetId = b.Asset.Id;
                batch.layerName = b.Layer;
                batch.chunk = new Vector2Int(b.ChunkX, b.ChunkZ);
                batch.lods = lods;
                batch.assetSize = Mathf.Max(b.Asset.Size, 1e-3f);
                batch.assetCenter = UnityConvert.V(b.Asset.Center);
                var bounds = UnityConvert.BoundsOf(b.BoundsMin, b.BoundsMax);
                bounds.Expand(0.01f);
                batch.localBounds = bounds;
                batch.shadowCasting = b.CastShadows ? ShadowCastingMode.On : ShadowCastingMode.Off;
                batch.cullBeyondLastLod = cull;
                batch.lodBias = bias;
                batch.colorProperty = _materials.ColorProperty;
                var matrices = new Matrix4x4[set.Count];
                for (int i = 0; i < set.Count; i++) matrices[i] = Matrix4x4.TRS(UnityConvert.V(set.Positions[i]), UnityConvert.Q(set.Rotations[i]), UnityConvert.V(set.Scales[i]));
                batch.matrices = matrices;
                if (set.TintGroup != null)
                {
                    batch.tintGroup = set.TintGroup;
                    var tints = new Color[set.GroupTints.Length];
                    for (int g = 0; g < tints.Length; g++) tints[g] = new Color(set.GroupTints[g][0], set.GroupTints[g][1], set.GroupTints[g][2], set.GroupTints[g][3]);
                    batch.groupTints = tints;
                    if (set.MaxTintError > 0.02f)
                        _ctx.Warn("instances.tints_grouped", "lot « " + b.Name + " » : teintes regroupées en " + tints.Length + " couleurs (écart maximal " + Math.Round(set.MaxTintError * 255) + " / 255 ; option instances/groupes_teintes_max)", "instanceBatches[" + b.Index + "]");
                }
                batch.Prepare();
                if (withCollisions && b.Collision && b.Asset.CollisionType != "none")
                {
                    if (collisions == null) collisions = Child(Root.transform, "Collisions").transform;
                    var holder = Child(collisions, b.Name + "_collision").transform;
                    for (int i = 0; i < set.Count; i++)
                    {
                        var c = Child(holder, b.Asset.Id + "_" + i);
                        Place(c.transform, set, i);
                        AddCollider(c, b.Asset);
                    }
                }
            }
        }

        private static void Place(Transform t, InstanceSet set, int i)
        {
            t.localPosition = UnityConvert.V(set.Positions[i]);
            t.localRotation = UnityConvert.Q(set.Rotations[i]);
            t.localScale = UnityConvert.V(set.Scales[i]);
        }

        /// <summary>Mode « objets » : un GameObject par instance, LODGroup réglé avec les hauteurs du paquet, teinte exacte.</summary>
        private void BuildObjects(Transform layer, BatchPlan b, TerraloomLodLevel[] lods, bool cull, float bias, bool withCollisions)
        {
            var holder = Child(layer, b.Name).transform;
            var set = b.Instances;
            for (int i = 0; i < set.Count; i++)
            {
                var go = Child(holder, b.Asset.Id + "_" + i);
                Place(go.transform, set, i);
                var renderers = new List<Renderer>[lods.Length];
                for (int k = 0; k < lods.Length; k++)
                {
                    var target = lods.Length == 1 ? go : Child(go.transform, "LOD" + k);
                    var filter = target.AddComponent<MeshFilter>();
                    filter.sharedMesh = lods[k].mesh;
                    var renderer = target.AddComponent<MeshRenderer>();
                    renderer.sharedMaterials = lods[k].materials;
                    renderer.shadowCastingMode = b.CastShadows ? ShadowCastingMode.On : ShadowCastingMode.Off;
                    if (set.Tints != null) TintRenderer(renderer, set.Tints, i);
                    renderers[k] = new List<Renderer> { renderer };
                }
                bool needsGroup = lods.Length > 1 || (cull && lods[lods.Length - 1].minScreenHeight > 0);
                if (needsGroup)
                {
                    var group = go.AddComponent<LODGroup>();
                    var levels = new LOD[lods.Length];
                    float previous = 1f;
                    for (int k = 0; k < lods.Length; k++)
                    {
                        // Hauteurs strictement décroissantes dans ]0, 1[ (exigence de LODGroup) ; biais : distances × biais.
                        float h = lods[k].minScreenHeight / Mathf.Max(bias, 1e-3f);
                        if (k == lods.Length - 1 && !cull) h = 1e-5f;
                        h = Mathf.Clamp(Mathf.Min(h, previous - 1e-4f), 1e-5f, 0.9999f);
                        levels[k] = new LOD(h, renderers[k].ToArray());
                        previous = h;
                    }
                    group.SetLODs(levels);
                    group.localReferencePoint = UnityConvert.V(b.Asset.Center);
                    group.size = Mathf.Max(b.Asset.Size, 1e-3f);
                }
                if (withCollisions && b.Collision && b.Asset.CollisionType != "none") AddCollider(go, b.Asset);
            }
        }

        private void TintRenderer(Renderer renderer, byte[] tints, int i)
        {
            var mats = renderer.sharedMaterials;
            var tint = new Color(tints[i * 4] / 255f, tints[i * 4 + 1] / 255f, tints[i * 4 + 2] / 255f, tints[i * 4 + 3] / 255f);
            for (int s = 0; s < mats.Length; s++)
            {
                if (mats[s] == null || !mats[s].HasProperty(_materials.ColorProperty)) continue;
                var baseLinear = mats[s].GetColor(_materials.ColorProperty).linear;
                var block = new MaterialPropertyBlock();
                block.SetColor(_materials.ColorProperty, new Color(baseLinear.r * tint.r, baseLinear.g * tint.g, baseLinear.b * tint.b, baseLinear.a * tint.a).gamma);
                renderer.SetPropertyBlock(block, s);
            }
        }

        /// <summary>Collision d'un asset sur <paramref name="go"/> (l'échelle de l'instance est portée par la transformation).</summary>
        private void AddCollider(GameObject go, AssetPlan asset)
        {
            var center = UnityConvert.V(asset.Center);
            var size = UnityConvert.V(asset.BoundsMax - asset.BoundsMin);
            switch (asset.CollisionType)
            {
                case "box":
                    {
                        var c = go.AddComponent<BoxCollider>();
                        c.center = center;
                        c.size = Vector3.Max(size, new Vector3(0.01f, 0.01f, 0.01f));
                        break;
                    }
                case "capsule":
                    {
                        var c = go.AddComponent<CapsuleCollider>();
                        c.direction = 1;
                        c.center = center;
                        c.radius = WorldPlan.CapsuleRadius(asset.BoundsMax - asset.BoundsMin);
                        c.height = Mathf.Max(size.y, 2f * c.radius);
                        break;
                    }
                case "convex":
                case "trimesh":
                    {
                        var mesh = _meshes.Get(asset.CollisionMesh, "mesh/" + asset.Id + "/collision");
                        if (mesh == null)
                        {
                            var box = go.AddComponent<BoxCollider>();
                            box.center = center;
                            box.size = size;
                            break;
                        }
                        var c = go.AddComponent<MeshCollider>();
                        c.sharedMesh = mesh;
                        c.convex = asset.CollisionType == "convex";
                        break;
                    }
            }
        }

        // ---------------------------------------------------------------------------------
        // eau, routes

        private GameObject MeshObject(Transform parent, string name, MeshData data, string key, string materialKey, bool shadows)
        {
            var go = Child(parent, name);
            go.AddComponent<MeshFilter>().sharedMesh = _meshes.Get(data, key);
            var r = go.AddComponent<MeshRenderer>();
            r.sharedMaterial = _materials.Get(materialKey);
            r.shadowCastingMode = shadows ? ShadowCastingMode.On : ShadowCastingMode.Off;
            return go;
        }

        private void BuildWater()
        {
            if (_plan.Water.Count == 0) return;
            var root = Child(Root.transform, "Water").transform;
            foreach (var w in _plan.Water) MeshObject(root, w.Id, w.Mesh, "mesh/water/" + w.Id, WorldPlan.WaterMaterial, false);
        }

        private void BuildRoads()
        {
            var root = Child(Root.transform, "Roads").transform;
            bool paths = _ctx.OptBool("routes/chemins");
            foreach (var r in _plan.Roads)
            {
                var seg = Child(root, r.Id);
                if (paths || r.Mesh != null)
                {
                    var road = seg.AddComponent<TerraloomRoad>();
                    road.id = r.Id;
                    road.fromNode = r.From;
                    road.toNode = r.To;
                    road.roadClass = r.RoadClass;
                    road.materialId = r.MaterialId;
                    road.widthM = (float)r.WidthM;
                    road.isBridge = r.IsBridge;
                    road.points = paths ? Array.ConvertAll(r.Points, p => UnityConvert.V(p)) : Array.Empty<Vector3>();
                }
                if (r.Mesh != null)
                {
                    var deck = MeshObject(seg.transform, r.IsBridge ? "Deck" : "Surface", r.Mesh, "mesh/road/" + r.Id, r.MaterialKey, r.IsBridge);
                    if (r.IsBridge) deck.AddComponent<MeshCollider>().sharedMesh = deck.GetComponent<MeshFilter>().sharedMesh;
                }
            }
        }

        // ---------------------------------------------------------------------------------
        // éclairage

        private void BuildLighting()
        {
            var l = _plan.Lighting;
            var src = l.Source;
            var root = Child(Root.transform, "Lighting").transform;
            var sunGo = Child(root, "Sun");
            sunGo.transform.localRotation = UnityConvert.Q(l.SunRotation);
            var sun = sunGo.AddComponent<Light>();
            sun.type = LightType.Directional;
            sun.shadows = l.SunShadows ? LightShadows.Soft : LightShadows.None;
            ApplyColor(sun, l.SunColorLinear, l.SunKelvin);
            if (_physical) SetPhysicalIntensity(sun, (float)l.SunLux, "Lux");
            else sun.intensity = ClassicIntensity(l.SunClassicIntensity);

            var locals = Child(root, "LocalLights").transform;
            for (int i = 0; i < l.LocalLights.Count; i++)
            {
                var ll = l.LocalLights[i];
                var go = Child(locals, ll.Type + "_" + i);
                go.transform.localPosition = UnityConvert.V(ll.Position);
                go.transform.localRotation = UnityConvert.Q(ll.Rotation);
                var light = go.AddComponent<Light>();
                light.type = ll.Type == "spot" ? LightType.Spot : LightType.Point;
                light.range = (float)ll.Range;
                if (ll.Type == "spot") light.spotAngle = (float)ll.SpotAngle;
                light.shadows = ll.CastShadows ? LightShadows.Soft : LightShadows.None;
                light.color = UnityConvert.Srgb(ll.ColorLinear);
                if (_physical) SetPhysicalIntensity(light, (float)ll.Lumens, "Lumen");
                else light.intensity = ClassicIntensity(ll.ClassicIntensity);
            }

            // Objet inactif pendant le réglage : OnEnable ne doit pas appliquer des valeurs par défaut.
            var envGo = Child(root, "Environment");
            envGo.SetActive(false);
            var env = envGo.AddComponent<TerraloomEnvironment>();
            env.applyToScene = _ctx.OptBool("eclairage/appliquer_environnement") && _pipeline != TerraloomRenderPipeline.HighDefinition;
            env.sun = sun;
            env.ambientSky = Ambient(l.AmbientSkyLinear, "ciel");
            env.ambientEquator = Ambient(l.AmbientEquatorLinear, "horizon");
            env.ambientGround = Ambient(l.AmbientGroundLinear, "sol");
            env.fog = l.FogEnabled;
            env.fogColor = UnityConvert.Srgb(src.FogColor);
            env.fogDensity = (float)src.FogDensity;
            var skyShader = Shader.Find("Skybox/Procedural");
            if (skyShader != null && _pipeline != TerraloomRenderPipeline.HighDefinition)
            {
                var sky = new Material(skyShader) { name = _plan.Manifest.Id + ".sky" };
                SetFloat(sky, "_SunDisk", 2f);
                SetFloat(sky, "_SunSize", (float)l.SunSize);
                SetFloat(sky, "_SunSizeConvergence", 5f);
                SetFloat(sky, "_AtmosphereThickness", (float)l.AtmosphereThickness);
                SetFloat(sky, "_Exposure", (float)l.SkyExposure);
                if (sky.HasProperty("_GroundColor")) sky.SetColor("_GroundColor", UnityConvert.Srgb(src.GroundAlbedo));
                if (src.SkyModel == "gradient")
                {
                    if (sky.HasProperty("_SkyTint")) sky.SetColor("_SkyTint", UnityConvert.Srgb(src.ZenithColor));
                    _ctx.Warn("lighting.sky_fallback", "ciel « gradient » approché par Skybox/Procedural (teinte du zénith)", "lighting.sky.model");
                }
                env.skybox = sky;
                Register("lighting/sky", sky);
            }
            else if (_pipeline != TerraloomRenderPipeline.HighDefinition)
            {
                _ctx.Warn("lighting.sky_fallback", "shader Skybox/Procedural introuvable : ciel de la scène inchangé", "lighting.sky");
            }
            if (_liveInScene) envGo.SetActive(true);
            else
            {
                // Importeur d'assets : rien n'est appliqué à la scène ouverte pendant l'import ; l'objet
                // est réactivé dans le préfabriqué (OnEnable s'exécutera dans la scène qui l'instancie).
                bool apply = env.applyToScene;
                env.applyToScene = false;
                envGo.SetActive(true);
                env.applyToScene = apply;
            }
            if (_ctx.OptBool("eclairage/volume_post_traitement")) BuildVolume(root);
        }

        private Color Ambient(double[] linear, string what)
        {
            var srgb = LightingMath.SrgbClamped(linear, out double overflow);
            if (overflow > 1.0001)
                _ctx.Warn("lighting.ambient_clamped", "lumière ambiante (" + what + ") plus forte que 1 en valeur de pixel (×" + Math.Round(overflow, 2) + ") : bornée (exposition EV100 trop basse pour le ciel du paquet)", "lighting.sky.illuminanceLux");
            return new Color(srgb[0], srgb[1], srgb[2], 1f);
        }

        /// <summary>
        /// Intensité classique : multipliée par la couleur LINÉAIRE si GraphicsSettings.lightsUseLinearIntensity
        /// (URP, HDRP), sinon par la couleur sRGB puis linéarisée par Unity (Built-in par défaut) : on
        /// encode alors l'intensité par la courbe sRGB (approché quand couleur × intensité dépasse 1).
        /// </summary>
        private static float ClassicIntensity(double linearIntensity)
        {
            if (GraphicsSettings.lightsUseLinearIntensity || QualitySettings.activeColorSpace != ColorSpace.Linear) return (float)linearIntensity;
            return (float)LightingMath.LinearToSrgb(linearIntensity);
        }

        private static void ApplyColor(Light light, float[] linear, double kelvin)
        {
            if (GraphicsSettings.lightsUseLinearIntensity && GraphicsSettings.lightsUseColorTemperature)
            {
                light.useColorTemperature = true;
                light.colorTemperature = (float)kelvin;
                light.color = Color.white;
            }
            else
            {
                light.color = UnityConvert.Srgb(linear);
            }
        }

        /// <summary>
        /// Unités physiques (HDRP) : Light.lightUnit (Unity 2023.1 et plus) ou
        /// HDAdditionalLightData.SetIntensity(valeur, LightUnit) (HDRP antérieur), par réflexion.
        /// </summary>
        private void SetPhysicalIntensity(Light light, float value, string unit)
        {
            var prop = typeof(Light).GetProperty("lightUnit", BindingFlags.Public | BindingFlags.Instance);
            if (prop != null && prop.CanWrite && prop.PropertyType.IsEnum && Enum.IsDefined(prop.PropertyType, unit))
            {
                prop.SetValue(light, Enum.Parse(prop.PropertyType, unit));
                light.intensity = value;
                return;
            }
            var data = UnityConvert.FindType("UnityEngine.Rendering.HighDefinition.HDAdditionalLightData");
            var unitType = UnityConvert.FindType("UnityEngine.Rendering.HighDefinition.LightUnit") ?? UnityConvert.FindType("UnityEngine.Rendering.LightUnit");
            if (data != null && unitType != null && Enum.IsDefined(unitType, unit))
            {
                // Pas de « ?? » : GetComponent peut rendre un faux null de Unity dans l'éditeur.
                var component = light.GetComponent(data);
                if (component == null) component = light.gameObject.AddComponent(data);
                var set = data.GetMethod("SetIntensity", BindingFlags.Public | BindingFlags.Instance, null, new[] { typeof(float), unitType }, null);
                if (set != null)
                {
                    try
                    {
                        set.Invoke(component, new[] { (object)value, Enum.Parse(unitType, unit) });
                        return;
                    }
                    catch (TargetInvocationException)
                    {
                        // repli ci-dessous
                    }
                }
            }
            light.intensity = value;
            _ctx.Warn("lighting.physical_units_unavailable", "unités physiques demandées mais ni Light.lightUnit ni HDAdditionalLightData : " + value + " " + unit + " recopié dans Light.intensity", "lighting");
        }

        private static void SetFloat(Material m, string prop, float v)
        {
            if (m.HasProperty(prop)) m.SetFloat(prop, v);
        }

        /// <summary>
        /// Volume global (URP, HDRP) par réflexion — aucune dépendance de compilation aux paquets des
        /// pipelines : tonemapper, bloom ; sous HDRP en plus exposition fixe EV100, ciel physique et
        /// brouillard (libre parcours moyen = 1 / densité).
        /// </summary>
        private void BuildVolume(Transform root)
        {
            var volumeType = UnityConvert.FindType("UnityEngine.Rendering.Volume");
            var profileType = UnityConvert.FindType("UnityEngine.Rendering.VolumeProfile");
            if (volumeType == null || profileType == null)
            {
                if (_plan.Lighting.Source.BloomIntensity > 0 || _plan.Lighting.Source.Tonemapper != "neutral")
                    _ctx.Warn("lighting.volume_unavailable", "pipeline intégré : tonemapper « " + _plan.Lighting.Source.Tonemapper + " » et bloom non appliqués (pas de Volume ; utiliser le paquet Post Processing)", "lighting.postprocess");
                return;
            }
            var go = Child(root, "PostProcessVolume");
            var volume = go.AddComponent(volumeType);
            UnityConvert.SetMember(volume, "isGlobal", true);
            UnityConvert.SetMember(volume, "priority", 1f);
            var profile = ScriptableObject.CreateInstance(profileType);
            profile.name = _plan.Manifest.Id + ".volume";
            Register("volume/profile", profile);
            if (!UnityConvert.SetMember(volume, "sharedProfile", profile))
            {
                _ctx.Warn("lighting.volume_partial", "Volume.sharedProfile introuvable : post-traitement non appliqué", "lighting.postprocess");
                return;
            }
            var src = _plan.Lighting.Source;
            bool hdrp = _pipeline == TerraloomRenderPipeline.HighDefinition;
            string ns = hdrp ? "UnityEngine.Rendering.HighDefinition." : "UnityEngine.Rendering.Universal.";
            var tonemap = FindEnumName(ns + "TonemappingMode", "AgX") != null;
            Override(profile, profileType, ns + "Tonemapping", ("mode", LightingMath.UnityTonemapper(src.Tonemapper, tonemap)));
            if (!tonemap && src.Tonemapper == "agx")
                _ctx.Warn("lighting.tonemapper_substitute", "tonemapper AgX absent de ce pipeline : ACES utilisé", "lighting.postprocess.tonemapper");
            if (src.BloomIntensity > 0) Override(profile, profileType, ns + "Bloom", ("intensity", (float)src.BloomIntensity));
            if (hdrp)
            {
                Override(profile, profileType, ns + "Exposure", ("mode", "Fixed"), ("fixedExposure", (float)src.Ev100));
                var skyType = FindEnumName(ns + "SkyType", "PhysicallyBased");
                if (skyType != null) Override(profile, profileType, ns + "VisualEnvironment", ("skyType", skyType));
                Override(profile, profileType, ns + "PhysicallyBasedSky");
                if (_plan.Lighting.FogEnabled)
                {
                    var fog = new List<(string, object)> { ("enabled", true), ("meanFreePath", (float)(1.0 / src.FogDensity)), ("baseHeight", (float)_plan.Manifest.MinY) };
                    if (src.FogHeightFalloff > 0) fog.Add(("maximumHeight", (float)(_plan.Manifest.MinY + 1.0 / src.FogHeightFalloff)));
                    Override(profile, profileType, ns + "Fog", fog.ToArray());
                }
            }
        }

        private static object FindEnumName(string typeName, string name)
        {
            var t = UnityConvert.FindType(typeName);
            return t != null && t.IsEnum && Enum.IsDefined(t, name) ? Enum.Parse(t, name) : null;
        }

        /// <summary>Ajoute la composante <paramref name="componentType"/> au profil et règle ses paramètres (overrideState + value).</summary>
        private void Override(ScriptableObject profile, Type profileType, string componentType, params (string, object)[] parameters)
        {
            var type = UnityConvert.FindType(componentType);
            var add = profileType.GetMethod("Add", BindingFlags.Public | BindingFlags.Instance, null, new[] { typeof(Type), typeof(bool) }, null);
            if (type == null || add == null)
            {
                _ctx.Warn("lighting.volume_partial", "composante de Volume « " + componentType + " » indisponible", "lighting.postprocess");
                return;
            }
            ScriptableObject component;
            try
            {
                component = add.Invoke(profile, new object[] { type, false }) as ScriptableObject;
            }
            catch (TargetInvocationException e)
            {
                _ctx.Warn("lighting.volume_partial", "ajout de « " + componentType + " » au Volume impossible (" + e.InnerException?.Message + ")", "lighting.postprocess");
                return;
            }
            if (component == null) return;
            component.name = componentType.Substring(componentType.LastIndexOf('.') + 1);
            Register("volume/" + component.name, component);
            foreach (var (name, value) in parameters)
            {
                var parameter = UnityConvert.GetMember(component, name);
                if (parameter == null || !UnityConvert.SetMember(parameter, "value", value) || !UnityConvert.SetMember(parameter, "overrideState", true))
                    _ctx.Warn("lighting.volume_partial", "paramètre « " + component.name + "." + name + " » du Volume non réglé", "lighting.postprocess");
            }
        }

        // ---------------------------------------------------------------------------------
        // gameplay

        private void BuildGameplay()
        {
            var root = Child(Root.transform, "Gameplay").transform;
            foreach (var m in _plan.Markers)
            {
                Transform parent;
                TerraloomMarkerKind kind;
                switch (m.Kind)
                {
                    case "spawn_point": parent = Group(root, "SpawnPoints"); kind = TerraloomMarkerKind.SpawnPoint; break;
                    case "objective": parent = Group(root, "Objectives"); kind = TerraloomMarkerKind.Objective; break;
                    case "poi": parent = Group(root, "Pois"); kind = TerraloomMarkerKind.Poi; break;
                    case "settlement": parent = Group(root, "Settlements"); kind = TerraloomMarkerKind.Settlement; break;
                    default: parent = Group(Group(Root.transform, "Roads"), "Nodes"); kind = TerraloomMarkerKind.RoadNode; break;
                }
                var go = Child(parent, m.Id);
                go.transform.localPosition = UnityConvert.V(m.Position);
                go.transform.localRotation = UnityConvert.Q(Core.Space.UnityYawQuaternion(m.UnityYawDeg));
                var marker = go.AddComponent<TerraloomMarker>();
                marker.kind = kind;
                marker.id = m.Id;
                marker.title = m.Title;
                marker.detail = m.Detail;
                marker.radiusM = (float)m.RadiusM;
                if (m.Boundary != null)
                {
                    var local = new Vector3[m.Boundary.Length];
                    for (int i = 0; i < local.Length; i++) local[i] = UnityConvert.V(m.Boundary[i] - m.Position);
                    marker.boundary = local;
                }
            }
        }
    }
}
