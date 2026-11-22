// Lot d'instances rendu par Graphics.RenderMeshInstanced (ARCHITECTURE.md §5 : un lot = un asset
// dans un chunk = un bloc recopié dans la structure d'instancing du moteur).
//
// À chaque caméra (RenderPipelineManager.beginCameraRendering pour l'URP / HDRP, Camera.onPreCull
// pour le pipeline intégré, scène et jeu compris), chaque instance reçoit son LOD par la règle de
// LODGroup : hauteur relative = taille × échelle_max × biais / (2 · distance · tan(champ / 2)),
// distance au centre de la boîte de l'instance ; LOD k tant que la hauteur relative reste au moins
// égale à minScreenHeight_k ; au-delà du dernier, l'instance est masquée (option). Les instances
// sont ensuite dessinées par paquets de 1023 au plus, un appel par (LOD, sous-maillage, groupe de
// teinte). Les transformations sont relatives au GameObject : déplacer le monde déplace les
// instances.

using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;

namespace Terraloom.Importer
{
    [Serializable]
    public sealed class TerraloomLodLevel
    {
        public Mesh mesh;
        /// <summary>Matériau de chaque sous-maillage.</summary>
        public Material[] materials = Array.Empty<Material>();
        /// <summary>Hauteur d'écran relative sous laquelle ce LOD cède la place au suivant (0 = jamais).</summary>
        public float minScreenHeight;
    }

    [ExecuteAlways]
    [DisallowMultipleComponent]
    [AddComponentMenu("Terraloom/Terraloom Instance Batch")]
    public sealed class TerraloomInstanceBatch : MonoBehaviour
    {
        public string assetId;
        public string layerName;
        public Vector2Int chunk;
        public TerraloomLodLevel[] lods = Array.Empty<TerraloomLodLevel>();
        /// <summary>Transformations des instances, dans l'espace local de ce GameObject.</summary>
        public Matrix4x4[] matrices = Array.Empty<Matrix4x4>();
        /// <summary>Plus grande dimension de la boîte de l'asset (m) et centre local de cette boîte.</summary>
        public float assetSize = 1f;
        public Vector3 assetCenter;
        /// <summary>Boîte locale du lot (culling de l'ensemble).</summary>
        public Bounds localBounds;
        public ShadowCastingMode shadowCasting = ShadowCastingMode.On;
        public bool receiveShadows = true;
        public bool cullBeyondLastLod = true;
        /// <summary>Multiplicateur des distances de LOD (option lod/biais), en plus de QualitySettings.lodBias.</summary>
        public float lodBias = 1f;
        /// <summary>Groupe de teinte de chaque instance (vide : pas de teinte).</summary>
        public int[] tintGroup = Array.Empty<int>();
        /// <summary>Teinte multiplicative LINÉAIRE de chaque groupe (RVBA dans [0, 1]).</summary>
        public Color[] groupTints = Array.Empty<Color>();
        /// <summary>Nom de la propriété de couleur des matériaux (_BaseColor ou _Color).</summary>
        public string colorProperty = "_BaseColor";

        private static readonly List<TerraloomInstanceBatch> ActiveBatches = new List<TerraloomInstanceBatch>();
        private static bool _hooked;
        private static readonly Plane[] Planes = new Plane[6];
        private static readonly Matrix4x4[] Scratch = new Matrix4x4[Core.TerraloomConstants.MaxInstancesPerDraw];

        private Vector3[] _centers;
        private float[] _scales;
        private List<int>[] _buckets;
        private Dictionary<long, MaterialPropertyBlock> _blocks;

        /// <summary>Nombre d'instances dessinées au dernier passage, par LOD (diagnostic).</summary>
        [NonSerialized] public int[] lastDrawnPerLod = Array.Empty<int>();

        public int Count => matrices == null ? 0 : matrices.Length;

        private bool Tinted => tintGroup != null && tintGroup.Length == Count && groupTints != null && groupTints.Length > 0;

        private int GroupCount => Tinted ? groupTints.Length : 1;

        private void OnEnable()
        {
            if (!ActiveBatches.Contains(this)) ActiveBatches.Add(this);
            Prepare();
            Hook();
        }

        private void OnDisable()
        {
            ActiveBatches.Remove(this);
        }

        private void OnValidate()
        {
            _centers = null;
        }

        /// <summary>À rappeler après une modification des tableaux publics par script.</summary>
        public void Prepare()
        {
            int n = Count;
            _centers = new Vector3[n];
            _scales = new float[n];
            for (int i = 0; i < n; i++)
            {
                var m = matrices[i];
                _centers[i] = m.MultiplyPoint3x4(assetCenter);
                float sx = new Vector3(m.m00, m.m10, m.m20).magnitude, sy = new Vector3(m.m01, m.m11, m.m21).magnitude, sz = new Vector3(m.m02, m.m12, m.m22).magnitude;
                _scales[i] = Mathf.Max(sx, Mathf.Max(sy, sz));
            }
            int levels = lods == null ? 0 : lods.Length;
            int groups = GroupCount;
            _buckets = new List<int>[levels * groups];
            for (int i = 0; i < _buckets.Length; i++) _buckets[i] = new List<int>();
            lastDrawnPerLod = new int[levels];
            _blocks = null;
        }

        private static void Hook()
        {
            if (_hooked) return;
            _hooked = true;
            RenderPipelineManager.beginCameraRendering += OnBeginCameraRendering;
            Camera.onPreCull += OnPreCullCamera;
        }

        private static void OnBeginCameraRendering(ScriptableRenderContext context, Camera camera)
        {
            DrawAll(camera);
        }

        private static void OnPreCullCamera(Camera camera)
        {
            // Pipeline intégré seulement (les pipelines scriptables passent par beginCameraRendering).
            if (GraphicsSettings.currentRenderPipeline != null) return;
            DrawAll(camera);
        }

        private static void DrawAll(Camera camera)
        {
            if (camera == null || camera.cameraType == CameraType.Preview) return;
            GeometryUtility.CalculateFrustumPlanes(camera, Planes);
            for (int i = 0; i < ActiveBatches.Count; i++)
            {
                var b = ActiveBatches[i];
                if (b != null && b.isActiveAndEnabled) b.Draw(camera);
            }
        }

        /// <summary>
        /// Bloc de propriétés d'un groupe de teinte pour un matériau : couleur du matériau (sRGB,
        /// ramenée en linéaire) × teinte du groupe (linéaire), réencodée en sRGB pour SetColor.
        /// </summary>
        private MaterialPropertyBlock Block(int group, Material material)
        {
            if (!Tinted || !material.HasProperty(colorProperty)) return null;
            long key = ((long)material.GetInstanceID() << 16) ^ group;
            if (_blocks == null) _blocks = new Dictionary<long, MaterialPropertyBlock>();
            if (!_blocks.TryGetValue(key, out var block))
            {
                var baseLinear = material.GetColor(colorProperty).linear;
                var tint = groupTints[group];
                var color = new Color(baseLinear.r * tint.r, baseLinear.g * tint.g, baseLinear.b * tint.b, baseLinear.a * tint.a).gamma;
                block = new MaterialPropertyBlock();
                block.SetColor(colorProperty, color);
                _blocks.Add(key, block);
            }
            return block;
        }

        /// <summary>LOD d'une instance pour une hauteur relative <paramref name="relative"/> ; −1 si masquée.</summary>
        public int LodFor(float relative)
        {
            for (int k = 0; k < lods.Length; k++)
                if (lods[k].minScreenHeight <= 0 || relative >= lods[k].minScreenHeight) return k;
            return cullBeyondLastLod ? -1 : lods.Length - 1;
        }

        private void Draw(Camera camera)
        {
            if (lods == null || lods.Length == 0 || Count == 0) return;
            if ((camera.cullingMask & (1 << gameObject.layer)) == 0) return;
            if (_centers == null || _centers.Length != Count || _buckets == null) Prepare();
            var l2w = transform.localToWorldMatrix;
            var worldBounds = UnityConvert.TransformBounds(l2w, localBounds);
            if (!GeometryUtility.TestPlanesAABB(Planes, worldBounds)) return;
            bool identity = l2w == Matrix4x4.identity;
            var lossy = transform.lossyScale;
            float rootScale = Mathf.Max(Mathf.Abs(lossy.x), Mathf.Max(Mathf.Abs(lossy.y), Mathf.Abs(lossy.z)));
            var eye = camera.transform.position;
            float bias = QualitySettings.lodBias * Mathf.Max(lodBias, 1e-3f);
            float tanHalf = Mathf.Tan(Mathf.Clamp(camera.fieldOfView, 1e-3f, 179f) * 0.5f * Mathf.Deg2Rad);
            int groups = GroupCount;
            foreach (var bucket in _buckets) bucket.Clear();
            for (int i = 0; i < Count; i++)
            {
                var c = identity ? _centers[i] : l2w.MultiplyPoint3x4(_centers[i]);
                float size = assetSize * _scales[i] * rootScale * bias;
                float relative = camera.orthographic
                    ? size / (2f * Mathf.Max(camera.orthographicSize, 1e-6f))
                    : size / (2f * Mathf.Max(Vector3.Distance(eye, c), 1e-4f) * tanHalf);
                int k = LodFor(relative);
                if (k < 0) continue;
                int g = Tinted ? Mathf.Clamp(tintGroup[i], 0, groups - 1) : 0;
                _buckets[k * groups + g].Add(i);
            }
            for (int k = 0; k < lods.Length; k++)
            {
                var level = lods[k];
                int drawn = 0;
                if (level.mesh == null) continue;
                int subMeshes = level.mesh.subMeshCount;
                for (int g = 0; g < groups; g++)
                {
                    var bucket = _buckets[k * groups + g];
                    if (bucket.Count == 0) continue;
                    drawn += bucket.Count;
                    for (int s = 0; s < subMeshes; s++)
                    {
                        var material = level.materials != null && s < level.materials.Length ? level.materials[s] : null;
                        if (material == null) continue;
                        var rp = new RenderParams(material)
                        {
                            camera = camera,
                            worldBounds = worldBounds,
                            layer = gameObject.layer,
                            shadowCastingMode = shadowCasting,
                            receiveShadows = receiveShadows,
                            matProps = Block(g, material),
                        };
                        for (int start = 0; start < bucket.Count; start += Scratch.Length)
                        {
                            int n = Math.Min(Scratch.Length, bucket.Count - start);
                            for (int j = 0; j < n; j++)
                            {
                                var m = matrices[bucket[start + j]];
                                Scratch[j] = identity ? m : l2w * m;
                            }
                            Graphics.RenderMeshInstanced(rp, level.mesh, s, Scratch, n);
                        }
                    }
                }
                if (k < lastDrawnPerLod.Length) lastDrawnPerLod[k] = drawn;
            }
        }

        private void OnDrawGizmosSelected()
        {
            Gizmos.color = new Color(0.2f, 0.8f, 1f, 0.8f);
            var b = UnityConvert.TransformBounds(transform.localToWorldMatrix, localBounds);
            Gizmos.DrawWireCube(b.center, b.size);
        }
    }
}
