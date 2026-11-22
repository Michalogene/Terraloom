// Importeur d'assets des archives `.tlw` déposées dans le projet : la scène du monde devient un
// préfabriqué (objet principal) et chaque maillage, matériau, texture, TerrainData, TerrainLayer
// et profil de Volume un sous-asset. Les options d'import apparaissent dans l'inspecteur.

using System.Collections.Generic;
using System.IO;
using UnityEditor.AssetImporters;
using UnityEngine;

namespace Terraloom.Importer.EditorTools
{
    [ScriptedImporter(1, "tlw")]
    public sealed class TlwScriptedImporter : ScriptedImporter
    {
        public enum InstancesMode
        {
            instancie,
            objets,
        }

        public enum PhysicalUnits
        {
            auto,
            oui,
            non,
        }

        public enum BrouillardMode
        {
            exponentiel,
            aucun,
        }

        public enum RoadMeshes
        {
            ponts,
            toutes,
            aucune,
        }

        [Header("Intégrité")]
        [TerraloomOption("integrite/verifier_sha256"), Tooltip("Contrôle le SHA-256 de chaque tampon déclaré.")]
        public bool verifierSha256 = true;

        [Header("Terrain")]
        [TerraloomOption("terrain/collision"), Tooltip("Ajoute un TerrainCollider.")]
        public bool terrainCollision = true;
        [TerraloomOption("terrain/resolution_melange"), Tooltip("Côté de l'alphamap (puissance de deux, 16 à 4096) ; 0 = automatique.")]
        public int resolutionMelange;

        [Header("Instances et LOD")]
        [TerraloomOption("instances/mode"), Tooltip("instancie : Graphics.RenderMeshInstanced par lot ; objets : un GameObject par instance avec LODGroup.")]
        public InstancesMode modeInstances = InstancesMode.instancie;
        [TerraloomOption("instances/collisions"), Tooltip("Collisions des lots qui en demandent.")]
        public bool collisionsInstances = true;
        [TerraloomOption("instances/groupes_teintes_max"), Tooltip("Teintes d'un lot instancié regroupées en au plus N couleurs ; 0 = teintes ignorées.")]
        public int groupesTeintesMax = 8;
        [TerraloomOption("lod/biais"), Tooltip("Multiplie les distances de bascule des LOD (en plus de QualitySettings.lodBias).")]
        public float biaisLod = 1f;
        [TerraloomOption("lod/masquer_au_dela_du_dernier"), Tooltip("Masque une instance au-delà de la distance de son dernier LOD.")]
        public bool masquerAuDelaDuDernierLod = true;

        [Header("Matériaux")]
        [TerraloomOption("materiaux/compression"), Tooltip("Compresse les textures de couleur et de normales (jamais les cartes de mélange).")]
        public bool compressionTextures = true;

        [Header("Éclairage")]
        [TerraloomOption("eclairage/unites_physiques"), Tooltip("auto : unités physiques sous HDRP ; oui / non forcent le mode.")]
        public PhysicalUnits unitesPhysiques = PhysicalUnits.auto;
        [TerraloomOption("eclairage/appliquer_environnement"), Tooltip("Ciel, ambiance et brouillard appliqués à la scène qui instancie le monde.")]
        public bool appliquerEnvironnement = true;
        [TerraloomOption("eclairage/volume_post_traitement"), Tooltip("Volume global URP / HDRP (tonemapper, bloom ; exposition, ciel et brouillard sous HDRP).")]
        public bool volumePostTraitement = true;
        [TerraloomOption("brouillard/mode")]
        public BrouillardMode brouillard = BrouillardMode.exponentiel;

        [Header("Routes et eau")]
        [TerraloomOption("routes/maillages"), Tooltip("Tabliers des ponts seulement, toutes les chaussées, ou aucune (elles sont peintes dans le terrain).")]
        public RoadMeshes maillagesRoutes = RoadMeshes.ponts;
        [TerraloomOption("routes/chemins"), Tooltip("Un composant TerraloomRoad (ligne centrale) par tronçon.")]
        public bool cheminsRoutes = true;
        [TerraloomOption("eau/maillages"), Tooltip("Mer, lacs et rivières.")]
        public bool maillagesEau = true;

        [Header("Téléchargements")]
        [TerraloomOption("telechargement/autorise"), Tooltip("Télécharge les LOD et textures référencés par URL absolue.")]
        public bool telechargementAutorise = true;
        [TerraloomOption("telechargement/cache"), Tooltip("Dossier du cache, vide = <persistentDataPath>/terraloom_cache.")]
        public string cacheTelechargements = "";
        [TerraloomOption("telechargement/delai_s"), Tooltip("Délai maximal d'un téléchargement (s).")]
        public float delaiTelechargement = 30f;

        [Header("Métadonnées")]
        [TerraloomOption("metadonnees/manifeste_complet"), Tooltip("Copie tout world.json dans le composant TerraloomWorld.")]
        public bool manifesteComplet;

        private sealed class ContextSink : ITerraloomAssetSink
        {
            private readonly AssetImportContext _ctx;
            private readonly HashSet<string> _keys = new HashSet<string>();

            public ContextSink(AssetImportContext ctx)
            {
                _ctx = ctx;
            }

            public void Add(string key, Object asset)
            {
                string unique = key;
                for (int n = 2; !_keys.Add(unique); n++) unique = key + "#" + n;
                _ctx.AddObjectToAsset(unique, asset);
            }
        }

        public override void OnImportAsset(AssetImportContext ctx)
        {
            byte[] bytes = File.ReadAllBytes(ctx.assetPath);
            var result = TerraloomWorldImporter.ImportBytes(bytes, ctx.assetPath, TerraloomOptionAttribute.Collect(this), new ContextSink(ctx), false);
            foreach (var w in result.Warnings) ctx.LogImportWarning("Terraloom " + w.Code + " : " + w.Message + (w.FieldPath.Length > 0 ? " (" + w.FieldPath + ")" : ""));
            if (!result.Ok)
            {
                ctx.LogImportError("Terraloom : import de « " + ctx.assetPath + " » refusé : " + result.ErrorText);
                var placeholder = new GameObject(Path.GetFileNameWithoutExtension(ctx.assetPath) + " (import refusé)");
                ctx.AddObjectToAsset("world", placeholder);
                ctx.SetMainObject(placeholder);
                return;
            }
            ctx.AddObjectToAsset("world", result.Root);
            ctx.SetMainObject(result.Root);
            Debug.Log("Terraloom : « " + ctx.assetPath + " » importé (" + result.Warnings.Count + " avertissement(s)).");
        }
    }
}
