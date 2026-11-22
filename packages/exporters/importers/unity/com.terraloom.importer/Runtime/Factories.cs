// Fabriques Unity : maillages, textures et matériaux du plan d'import (mis en cache, déclarés au
// puits d'assets pour que l'importeur d'assets ou le menu les enregistre).
//
// Matériaux : shader Lit du pipeline actif (Built-in « Standard », URP « Universal Render
// Pipeline/Lit », HDRP « HDRP/Lit »), propriétés détectées par HasProperty plutôt que supposées :
//   couleur      _BaseColor (URP, HDRP) ou _Color (Built-in), sRGB de la couleur LINÉAIRE du contrat
//   couleur (tex) _BaseMap / _BaseColorMap / _MainTex ; répétition 1 / tilingM (UV des assets en m)
//   normale      _BumpMap (+ _NORMALMAP) ou _NormalMap (HDRP), OpenGL +Y comme Unity
//   ORM          converti en masque Unity (R métal, G occlusion, A lissé) : _MaskMap (HDRP), sinon
//                _MetallicGlossMap (R, A) + _OcclusionMap (G) avec la même texture
//   sans ORM     _Metallic, _Smoothness / _Glossiness = 1 − rugosité
//   émission     _EmissionMap (+ _EMISSION) ou _EmissiveColorMap (HDRP)
// GPU instancing activé (exigé par Graphics.RenderMeshInstanced).

using System;
using System.Collections.Generic;
using System.Reflection;
using Terraloom.Importer.Core;
using UnityEngine;
using UnityEngine.Rendering;

namespace Terraloom.Importer
{
    internal sealed class MeshFactory
    {
        private readonly ITerraloomAssetSink _sink;
        private readonly List<UnityEngine.Object> _created;
        private readonly Dictionary<MeshData, Mesh> _meshes = new Dictionary<MeshData, Mesh>();

        public MeshFactory(ITerraloomAssetSink sink, List<UnityEngine.Object> created)
        {
            _sink = sink;
            _created = created;
        }

        public Mesh Get(MeshData d, string key)
        {
            if (d == null) return null;
            if (_meshes.TryGetValue(d, out var known)) return known;
            var mesh = new Mesh { name = d.Name };
            int n = d.VertexCount;
            if (n > 65535) mesh.indexFormat = IndexFormat.UInt32;
            var v = new Vector3[n];
            for (int i = 0; i < n; i++) v[i] = UnityConvert.V(d.Positions[i]);
            mesh.vertices = v;
            if (d.Normals != null)
            {
                var nr = new Vector3[n];
                for (int i = 0; i < n; i++) nr[i] = UnityConvert.V(d.Normals[i]);
                mesh.normals = nr;
            }
            if (d.Uv != null)
            {
                var uv = new Vector2[n];
                for (int i = 0; i < n; i++) uv[i] = new Vector2(d.Uv[i * 2], d.Uv[i * 2 + 1]);
                mesh.uv = uv;
            }
            mesh.subMeshCount = Math.Max(1, d.SubMeshes.Count);
            for (int s = 0; s < d.SubMeshes.Count; s++) mesh.SetTriangles(d.SubMeshes[s].Indices, s, false);
            mesh.RecalculateBounds();
            if (d.Normals == null) mesh.RecalculateNormals();
            if (d.Uv != null) mesh.RecalculateTangents();
            mesh.UploadMeshData(false);
            _meshes.Add(d, mesh);
            _created.Add(mesh);
            _sink.Add(key, mesh);
            return mesh;
        }
    }

    internal sealed class MaterialFactory
    {
        private readonly WorldPlan _plan;
        private readonly ITerraloomAssetSink _sink;
        private readonly List<UnityEngine.Object> _created;
        private readonly ImportContext _ctx;
        private readonly bool _compress;
        private readonly Dictionary<string, Material> _materials = new Dictionary<string, Material>(StringComparer.Ordinal);
        private readonly Dictionary<string, Texture2D> _textures = new Dictionary<string, Texture2D>(StringComparer.Ordinal);
        private readonly Shader _lit;

        public TerraloomRenderPipeline Pipeline { get; }

        /// <summary>Propriété de couleur du shader Lit (_BaseColor ou _Color), pour les teintes.</summary>
        public string ColorProperty { get; }

        public MaterialFactory(WorldPlan plan, ITerraloomAssetSink sink, List<UnityEngine.Object> created, TerraloomRenderPipeline pipeline)
        {
            _plan = plan;
            _sink = sink;
            _created = created;
            _ctx = plan.Context;
            _compress = _ctx.OptBool("materiaux/compression");
            Pipeline = pipeline;
            _lit = FindLitShader(pipeline);
            if (_lit == null)
                throw new TerraloomImportException("unity.shader_missing", "shader Lit introuvable pour le pipeline " + pipeline + " (dans un lecteur : l'ajouter aux « Always Included Shaders » des réglages graphiques)");
            var probe = new Material(_lit);
            ColorProperty = probe.HasProperty("_BaseColor") ? "_BaseColor" : "_Color";
            Destroy(probe);
        }

        private static void Destroy(UnityEngine.Object o)
        {
            if (o == null) return;
            if (Application.isPlaying) UnityEngine.Object.Destroy(o);
            else UnityEngine.Object.DestroyImmediate(o);
        }

        /// <summary>Shader Lit du pipeline : par nom, sinon le shader par défaut annoncé par l'asset du pipeline (réflexion).</summary>
        public static Shader FindLitShader(TerraloomRenderPipeline pipeline)
        {
            string[] names;
            switch (pipeline)
            {
                case TerraloomRenderPipeline.HighDefinition: names = new[] { "HDRP/Lit" }; break;
                case TerraloomRenderPipeline.Universal: names = new[] { "Universal Render Pipeline/Lit" }; break;
                case TerraloomRenderPipeline.BuiltIn: names = new[] { "Standard" }; break;
                default: names = new[] { "Universal Render Pipeline/Lit", "HDRP/Lit", "Standard" }; break;
            }
            foreach (string n in names)
            {
                var s = Shader.Find(n);
                if (s != null) return s;
            }
            var asset = GraphicsSettings.currentRenderPipeline;
            if (asset != null)
            {
                if (UnityConvert.GetMember(asset, "defaultShader") is Shader shader) return shader;
                if (UnityConvert.GetMember(asset, "defaultMaterial") is Material material && material.shader != null) return material.shader;
            }
            return null;
        }

        /// <summary>Shader de terrain du pipeline, ou null (Unity prend alors son matériau de terrain par défaut).</summary>
        public static Shader FindTerrainShader(TerraloomRenderPipeline pipeline)
        {
            switch (pipeline)
            {
                case TerraloomRenderPipeline.HighDefinition: return Shader.Find("HDRP/TerrainLit");
                case TerraloomRenderPipeline.Universal: return Shader.Find("Universal Render Pipeline/Terrain/Lit");
                case TerraloomRenderPipeline.BuiltIn: return Shader.Find("Nature/Terrain/Standard");
                default: return null;
            }
        }

        // ---------- textures ----------

        public Texture2D Texture(TexturePlan t)
        {
            if (t == null) return null;
            if (_textures.TryGetValue(t.Key, out var known)) return known;
            byte[] data;
            int w, h;
            if (t.RgbaBottomUp != null)
            {
                data = t.RgbaBottomUp;
                w = t.Width;
                h = t.Height;
            }
            else
            {
                var tmp = new Texture2D(2, 2, TextureFormat.RGBA32, false);
                if (!tmp.LoadImage(t.Encoded, false))
                {
                    Destroy(tmp);
                    _ctx.Warn("material.texture_invalid", "texture « " + t.Uri + " » illisible par Texture2D.LoadImage ; couleur de secours utilisée", t.Uri);
                    _textures[t.Key] = null;
                    return null;
                }
                w = tmp.width;
                h = tmp.height;
                var px = tmp.GetPixels32();
                Destroy(tmp);
                data = new byte[w * h * 4];
                for (int i = 0; i < px.Length; i++)
                {
                    data[i * 4] = px[i].r;
                    data[i * 4 + 1] = px[i].g;
                    data[i * 4 + 2] = px[i].b;
                    data[i * 4 + 3] = px[i].a;
                }
                if (t.Kind == TextureKind.Mask) data = Textures.OrmToMask(data);
                else if (t.Kind == TextureKind.Normal) data = Textures.OpaqueAlpha(data);
            }
            var tex = new Texture2D(w, h, TextureFormat.RGBA32, true, t.Linear)
            {
                name = t.Uri + (t.Kind == TextureKind.Color ? "" : " (" + t.Kind + ")"),
                wrapMode = TextureWrapMode.Repeat,
                filterMode = FilterMode.Trilinear,
                anisoLevel = 4,
            };
            tex.SetPixelData(data, 0);
            tex.Apply(true, false);
            if (_compress)
            {
                if (w % 4 == 0 && h % 4 == 0) tex.Compress(true);
                else _ctx.Warn("texture.uncompressed", "texture « " + t.Uri + " » de " + w + " × " + h + " px (côtés non multiples de 4) laissée non compressée", t.Uri);
            }
            _textures[t.Key] = tex;
            _created.Add(tex);
            _sink.Add("texture/" + t.Key, tex);
            return tex;
        }

        /// <summary>Texture unie (couche de sol sans texture : TerrainLayer exige une texture de couleur).</summary>
        public Texture2D Solid(string key, float[] linear)
        {
            if (_textures.TryGetValue("solid|" + key, out var known)) return known;
            var tex = new Texture2D(4, 4, TextureFormat.RGBA32, true, false) { name = key + " (couleur unie)", wrapMode = TextureWrapMode.Repeat };
            tex.SetPixelData(Textures.Solid(linear, 4, 4), 0);
            tex.Apply(true, false);
            _textures["solid|" + key] = tex;
            _created.Add(tex);
            _sink.Add("texture/solid|" + key, tex);
            return tex;
        }

        // ---------- matériaux ----------

        public MaterialPlan PlanOf(string key) => _plan.Materials.TryGetValue(key, out var p) ? p : null;

        public Material Get(string key)
        {
            if (key == null) return null;
            if (_materials.TryGetValue(key, out var known)) return known;
            var p = PlanOf(key) ?? throw new InvalidOperationException("matériau absent du plan : " + key);
            var m = new Material(_lit) { name = p.Key, enableInstancing = true };
            float alpha = p.Transparent ? 0.82f : 1f;
            SetColor(m, "_BaseColor", UnityConvert.Srgb(p.BaseColor, alpha));
            SetColor(m, "_Color", UnityConvert.Srgb(p.BaseColor, alpha));
            var scale = new Vector2(1f / Mathf.Max(p.TilingM, 1e-4f), 1f / Mathf.Max(p.TilingM, 1e-4f));
            foreach (string prop in new[] { "_BaseMap", "_BaseColorMap", "_MainTex" })
                if (m.HasProperty(prop)) m.SetTextureScale(prop, scale);
            var baseMap = Texture(p.BaseMap);
            if (baseMap != null) SetTexture(m, baseMap, "_BaseMap", "_BaseColorMap", "_MainTex");
            var normal = Texture(p.NormalMap);
            if (normal != null && SetTexture(m, normal, "_NormalMap", "_BumpMap"))
            {
                m.EnableKeyword("_NORMALMAP");
                if (m.HasProperty("_NormalMap")) m.EnableKeyword("_NORMALMAP_TANGENT_SPACE");
                SetFloat(m, "_BumpScale", 1f);
                SetFloat(m, "_NormalScale", 1f);
            }
            var mask = Texture(p.MaskMap);
            if (mask != null)
            {
                if (m.HasProperty("_MaskMap"))
                {
                    m.SetTexture("_MaskMap", mask);
                    m.EnableKeyword("_MASKMAP");
                    SetFloat(m, "_MetallicRemapMin", 0f);
                    SetFloat(m, "_MetallicRemapMax", 1f);
                    SetFloat(m, "_SmoothnessRemapMin", 0f);
                    SetFloat(m, "_SmoothnessRemapMax", 1f);
                    SetFloat(m, "_AORemapMin", 0f);
                    SetFloat(m, "_AORemapMax", 1f);
                    SetFloat(m, "_Metallic", 1f);
                    SetFloat(m, "_Smoothness", 1f);
                }
                else
                {
                    SetTexture(m, mask, "_MetallicGlossMap");
                    m.EnableKeyword("_METALLICGLOSSMAP");
                    m.EnableKeyword("_METALLICSPECGLOSSMAP");
                    SetFloat(m, "_SmoothnessTextureChannel", 0f);
                    SetFloat(m, "_GlossMapScale", 1f);
                    SetFloat(m, "_Smoothness", 1f);
                    if (SetTexture(m, mask, "_OcclusionMap"))
                    {
                        m.EnableKeyword("_OCCLUSIONMAP");
                        SetFloat(m, "_OcclusionStrength", 1f);
                    }
                }
            }
            else
            {
                SetFloat(m, "_Metallic", p.Metallic);
                SetFloat(m, "_Smoothness", 1f - p.Roughness);
                SetFloat(m, "_Glossiness", 1f - p.Roughness);
            }
            var emissive = Texture(p.EmissiveMap);
            if (emissive != null)
            {
                if (SetTexture(m, emissive, "_EmissiveColorMap", "_EmissionMap"))
                {
                    SetColor(m, "_EmissionColor", Color.white);
                    SetColor(m, "_EmissiveColor", Color.white);
                    m.EnableKeyword("_EMISSION");
                    m.globalIlluminationFlags = MaterialGlobalIlluminationFlags.RealtimeEmissive;
                }
            }
            if (p.DoubleSided)
            {
                SetFloat(m, "_Cull", (float)CullMode.Off);
                SetFloat(m, "_CullMode", (float)CullMode.Off);
                if (m.HasProperty("_DoubleSidedEnable"))
                {
                    m.SetFloat("_DoubleSidedEnable", 1f);
                    m.EnableKeyword("_DOUBLESIDED_ON");
                }
            }
            if (p.Transparent) MakeTransparent(m);
            ValidateHdrp(m);
            _materials.Add(key, m);
            _created.Add(m);
            _sink.Add("material/" + key, m);
            return m;
        }

        private static void MakeTransparent(Material m)
        {
            if (m.HasProperty("_Surface"))
            {
                // URP Lit : surface transparente, mélange alpha.
                m.SetFloat("_Surface", 1f);
                SetFloat(m, "_Blend", 0f);
                SetFloat(m, "_SrcBlend", (float)BlendMode.SrcAlpha);
                SetFloat(m, "_DstBlend", (float)BlendMode.OneMinusSrcAlpha);
                SetFloat(m, "_ZWrite", 0f);
                m.EnableKeyword("_SURFACE_TYPE_TRANSPARENT");
                m.renderQueue = (int)RenderQueue.Transparent;
            }
            else if (m.HasProperty("_Mode"))
            {
                // Built-in Standard : mode « Transparent » (prémultiplié).
                m.SetFloat("_Mode", 3f);
                SetFloat(m, "_SrcBlend", (float)BlendMode.One);
                SetFloat(m, "_DstBlend", (float)BlendMode.OneMinusSrcAlpha);
                SetFloat(m, "_ZWrite", 0f);
                m.EnableKeyword("_ALPHAPREMULTIPLY_ON");
                m.renderQueue = (int)RenderQueue.Transparent;
            }
            else if (m.HasProperty("_SurfaceType"))
            {
                m.SetFloat("_SurfaceType", 1f);
            }
        }

        /// <summary>HDRP : les mots-clés d'un matériau créé par script sont posés par HDMaterial.ValidateMaterial (réflexion).</summary>
        private static void ValidateHdrp(Material m)
        {
            var type = UnityConvert.FindType("UnityEngine.Rendering.HighDefinition.HDMaterial");
            var method = type?.GetMethod("ValidateMaterial", BindingFlags.Public | BindingFlags.Static, null, new[] { typeof(Material) }, null);
            if (method == null) return;
            try
            {
                method.Invoke(null, new object[] { m });
            }
            catch (TargetInvocationException)
            {
                // Matériau laissé tel quel : propriétés déjà posées.
            }
        }

        private static void SetColor(Material m, string prop, Color c)
        {
            if (m.HasProperty(prop)) m.SetColor(prop, c);
        }

        private static void SetFloat(Material m, string prop, float v)
        {
            if (m.HasProperty(prop)) m.SetFloat(prop, v);
        }

        /// <summary>Pose la texture sur la première propriété existante ; faux si aucune n'existe.</summary>
        private static bool SetTexture(Material m, Texture tex, params string[] props)
        {
            foreach (string p in props)
            {
                if (!m.HasProperty(p)) continue;
                m.SetTexture(p, tex);
                return true;
            }
            return false;
        }
    }
}
