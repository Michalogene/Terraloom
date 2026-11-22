// Menu Tools > Terraloom : import d'un World Package situé n'importe où sur le disque (dossier ou
// archive), sans le copier dans Assets/ (Unity importerait inutilement ses PNG et GLB).
// Le monde est créé dans la scène ouverte, ses assets enregistrés dans
// Assets/TerraloomWorlds/<id>/<id>.assets.asset et la hiérarchie en préfabriqué <id>.prefab.

using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Terraloom.Importer.EditorTools
{
    public static class TerraloomImportMenu
    {
        private const string MenuRoot = "Tools/Terraloom/";
        public const string DefaultFolder = "Assets/TerraloomWorlds";

        private sealed class CollectingSink : ITerraloomAssetSink
        {
            public readonly List<Object> Items = new List<Object>();

            public void Add(string key, Object asset)
            {
                if (asset != null && !Items.Contains(asset)) Items.Add(asset);
            }
        }

        [MenuItem(MenuRoot + "Importer un World Package (dossier)…")]
        private static void ImportFolder()
        {
            string path = EditorUtility.OpenFolderPanel("World Package Terraloom (dossier contenant world.json)", "", "");
            if (!string.IsNullOrEmpty(path)) ImportIntoProject(path);
        }

        [MenuItem(MenuRoot + "Importer une archive .tlw…")]
        private static void ImportArchive()
        {
            string path = EditorUtility.OpenFilePanel("Archive Terraloom", "", "tlw");
            if (!string.IsNullOrEmpty(path)) ImportIntoProject(path);
        }

        [MenuItem(MenuRoot + "Appliquer les ombres du monde sélectionné aux réglages de qualité")]
        private static void ApplyShadows()
        {
            var world = Selection.activeGameObject != null ? Selection.activeGameObject.GetComponentInParent<TerraloomWorld>() : null;
            if (world == null)
            {
                EditorUtility.DisplayDialog("Terraloom", "Sélectionner un monde importé (composant TerraloomWorld).", "OK");
                return;
            }
            world.ApplyShadowQualitySettings();
            Debug.Log("Terraloom : distance d'ombre " + world.shadowMaxDistanceM + " m, " + world.shadowCascades + " cascade(s) appliquées aux réglages de qualité actifs.");
        }

        private static void EnsureFolder(string folder)
        {
            string[] parts = folder.Split('/');
            string current = parts[0];
            for (int i = 1; i < parts.Length; i++)
            {
                string next = current + "/" + parts[i];
                if (!AssetDatabase.IsValidFolder(next)) AssetDatabase.CreateFolder(current, parts[i]);
                current = next;
            }
        }

        /// <summary>
        /// Importe <paramref name="packagePath"/> dans la scène ouverte et enregistre ses assets et son
        /// préfabriqué sous <paramref name="folder"/> (Assets/TerraloomWorlds/&lt;id&gt; par défaut).
        /// Renvoie la racine du monde, ou null (erreur affichée).
        /// </summary>
        public static GameObject ImportIntoProject(string packagePath, string folder = null, IDictionary<string, object> options = null)
        {
            var sink = new CollectingSink();
            TerraloomImportResult result;
            try
            {
                EditorUtility.DisplayProgressBar("Terraloom", "Import de « " + Path.GetFileName(packagePath.TrimEnd('/', '\\')) + " »…", 0.3f);
                result = TerraloomWorldImporter.Import(packagePath, options, sink);
            }
            finally
            {
                EditorUtility.ClearProgressBar();
            }
            foreach (var w in result.Warnings) Debug.LogWarning("Terraloom " + w.Code + " : " + w.Message + (w.FieldPath.Length > 0 ? " (" + w.FieldPath + ")" : ""));
            if (!result.Ok)
            {
                Debug.LogError("Terraloom : import refusé : " + result.ErrorText);
                EditorUtility.DisplayDialog("Terraloom : import refusé", result.ErrorText, "OK");
                return null;
            }
            var root = result.Root;
            string target = folder ?? DefaultFolder + "/" + root.name;
            EnsureFolder(target);
            var container = ScriptableObject.CreateInstance<TerraloomWorldAssets>();
            container.name = root.name + ".assets";
            container.worldId = root.name;
            container.source = packagePath;
            container.importerVersion = Core.TerraloomConstants.ImporterVersion;
            string assetsPath = AssetDatabase.GenerateUniqueAssetPath(target + "/" + root.name + ".assets.asset");
            AssetDatabase.CreateAsset(container, assetsPath);
            foreach (var o in sink.Items) AssetDatabase.AddObjectToAsset(o, assetsPath);
            AssetDatabase.SaveAssets();
            string prefabPath = AssetDatabase.GenerateUniqueAssetPath(target + "/" + root.name + ".prefab");
            PrefabUtility.SaveAsPrefabAssetAndConnect(root, prefabPath, InteractionMode.UserAction);
            Undo.RegisterCreatedObjectUndo(root, "Import Terraloom");
            Selection.activeGameObject = root;
            EditorSceneManager.MarkSceneDirty(root.scene);
            Debug.Log("Terraloom : « " + packagePath + " » importé dans la scène ; assets : " + assetsPath + " ; préfabriqué : " + prefabPath + " (" + result.Warnings.Count + " avertissement(s)).");
            return root;
        }
    }
}
