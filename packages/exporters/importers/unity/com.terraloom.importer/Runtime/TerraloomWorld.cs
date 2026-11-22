// Composant racine d'un monde importé : identité du paquet, métadonnées et avertissements de l'import.

using System;
using UnityEngine;

namespace Terraloom.Importer
{
    [Serializable]
    public sealed class TerraloomImportWarning
    {
        public string code;
        public string message;
        public string path;
    }

    /// <summary>Racine d'un World Package importé (format terraloom.world).</summary>
    [DisallowMultipleComponent]
    [AddComponentMenu("Terraloom/Terraloom World")]
    public sealed class TerraloomWorld : MonoBehaviour
    {
        [Header("Monde")]
        public string worldId;
        public string title;
        /// <summary>Graine (entier non signé 32 bits du paquet).</summary>
        public long seed;
        public float sizeM;
        public float chunkSizeM;
        public float minY;
        public float maxY;
        public long totalInstances;

        [Header("Provenance")]
        public string format;
        public string contractsVersion;
        public string generatorName;
        public string generatorVersion;
        public string importerVersion;
        public string renderPipeline;
        /// <summary>Vrai si l'éclairage a été importé en unités physiques (HDRP).</summary>
        public bool physicalLightUnits;
        public float ev100;

        [Header("Ombres recommandées (réglages de qualité du projet, jamais modifiés par l'import)")]
        public float shadowMaxDistanceM;
        public int shadowCascades;

        [Header("Import")]
        public TerraloomImportWarning[] warnings = Array.Empty<TerraloomImportWarning>();
        /// <summary>Métadonnées complètes de l'import (JSON : options, statistiques, durées).</summary>
        [TextArea(2, 12)] public string metadataJson;
        /// <summary>world.json complet si l'option metadonnees/manifeste_complet est vraie.</summary>
        [TextArea(2, 12)] public string manifestJson;

        /// <summary>
        /// Applique aux réglages de qualité ACTIFS la distance d'ombre et le nombre de cascades du
        /// paquet (pipeline intégré). À appeler explicitement : l'import ne modifie jamais les
        /// réglages du projet. Sous l'URP et HDRP, ces réglages sont dans l'asset du pipeline.
        /// </summary>
        public void ApplyShadowQualitySettings()
        {
            if (shadowMaxDistanceM > 0) QualitySettings.shadowDistance = shadowMaxDistanceM;
            if (shadowCascades == 1 || shadowCascades == 2 || shadowCascades == 4) QualitySettings.shadowCascades = shadowCascades;
            else if (shadowCascades == 3) QualitySettings.shadowCascades = 4;
        }
    }
}
