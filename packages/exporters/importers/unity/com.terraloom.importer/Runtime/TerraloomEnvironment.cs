// Environnement d'un monde importé : ciel, lumière ambiante, brouillard et soleil de la SCÈNE.
//
// Dans Unity ces réglages appartiennent à la scène (RenderSettings), pas aux objets : un monde
// importé (préfabriqué ou objet créé à l'exécution) les applique donc à son activation et rend
// ceux d'avant à sa désactivation. Seules les valeurs différentes sont écrites (une scène déjà
// à jour n'est pas marquée modifiée). Sous HDRP, ciel et brouillard passent par le Volume global
// créé par l'import (RenderSettings n'y est pas utilisé).

using UnityEngine;
using UnityEngine.Rendering;

namespace Terraloom.Importer
{
    [ExecuteAlways]
    [DisallowMultipleComponent]
    [AddComponentMenu("Terraloom/Terraloom Environment")]
    public sealed class TerraloomEnvironment : MonoBehaviour
    {
        [Tooltip("Applique ces réglages aux RenderSettings de la scène à l'activation (option eclairage/appliquer_environnement).")]
        public bool applyToScene = true;

        public Material skybox;
        public Light sun;

        [Header("Lumière ambiante (Trilight, sRGB)")]
        public Color ambientSky = Color.gray;
        public Color ambientEquator = Color.gray;
        public Color ambientGround = Color.gray;

        [Header("Brouillard exponentiel")]
        public bool fog;
        public Color fogColor = Color.gray;
        /// <summary>Densité (1/m) : facteur exp(−densité · distance).</summary>
        public float fogDensity;

        private bool _applied;
        private Material _prevSkybox;
        private Light _prevSun;
        private AmbientMode _prevAmbientMode;
        private Color _prevSky, _prevEquator, _prevGround;
        private bool _prevFog;
        private FogMode _prevFogMode;
        private Color _prevFogColor;
        private float _prevFogDensity;

        private void OnEnable()
        {
            if (applyToScene) Apply();
        }

        private void OnDisable()
        {
            Restore();
        }

        /// <summary>Applique ciel, ambiance, brouillard et soleil aux RenderSettings de la scène active.</summary>
        public void Apply()
        {
            if (!_applied)
            {
                _prevSkybox = RenderSettings.skybox;
                _prevSun = RenderSettings.sun;
                _prevAmbientMode = RenderSettings.ambientMode;
                _prevSky = RenderSettings.ambientSkyColor;
                _prevEquator = RenderSettings.ambientEquatorColor;
                _prevGround = RenderSettings.ambientGroundColor;
                _prevFog = RenderSettings.fog;
                _prevFogMode = RenderSettings.fogMode;
                _prevFogColor = RenderSettings.fogColor;
                _prevFogDensity = RenderSettings.fogDensity;
                _applied = true;
            }
            bool skyChanged = false;
            if (skybox != null && RenderSettings.skybox != skybox)
            {
                RenderSettings.skybox = skybox;
                skyChanged = true;
            }
            if (sun != null && RenderSettings.sun != sun) RenderSettings.sun = sun;
            if (RenderSettings.ambientMode != AmbientMode.Trilight) RenderSettings.ambientMode = AmbientMode.Trilight;
            if (RenderSettings.ambientSkyColor != ambientSky) RenderSettings.ambientSkyColor = ambientSky;
            if (RenderSettings.ambientEquatorColor != ambientEquator) RenderSettings.ambientEquatorColor = ambientEquator;
            if (RenderSettings.ambientGroundColor != ambientGround) RenderSettings.ambientGroundColor = ambientGround;
            if (RenderSettings.fog != fog) RenderSettings.fog = fog;
            if (fog)
            {
                if (RenderSettings.fogMode != FogMode.Exponential) RenderSettings.fogMode = FogMode.Exponential;
                if (RenderSettings.fogColor != fogColor) RenderSettings.fogColor = fogColor;
                if (!Mathf.Approximately(RenderSettings.fogDensity, fogDensity)) RenderSettings.fogDensity = fogDensity;
            }
            if (skyChanged) DynamicGI.UpdateEnvironment();
        }

        /// <summary>Rend à la scène les réglages d'avant <see cref="Apply"/> (s'ils sont encore les nôtres).</summary>
        public void Restore()
        {
            if (!_applied) return;
            _applied = false;
            if (skybox != null && RenderSettings.skybox == skybox) RenderSettings.skybox = _prevSkybox;
            if (sun != null && RenderSettings.sun == sun) RenderSettings.sun = _prevSun;
            RenderSettings.ambientMode = _prevAmbientMode;
            RenderSettings.ambientSkyColor = _prevSky;
            RenderSettings.ambientEquatorColor = _prevEquator;
            RenderSettings.ambientGroundColor = _prevGround;
            RenderSettings.fog = _prevFog;
            RenderSettings.fogMode = _prevFogMode;
            RenderSettings.fogColor = _prevFogColor;
            RenderSettings.fogDensity = _prevFogDensity;
        }
    }
}
