// API d'import d'un World Package, utilisable dans l'éditeur ET à l'exécution (aucune API
// d'éditeur) : un jeu peut charger une carte depuis le disque au lancement.
//
//   var result = TerraloomWorldImporter.Import(Path.Combine(Application.persistentDataPath, "cartes/val-de-brume.tlw"));
//   if (!result.Ok) Debug.LogError(result.ErrorText);
//   else foreach (var spawn in TerraloomMarker.FindAll(TerraloomMarkerKind.SpawnPoint)) Debug.Log(spawn.id);

using System;
using System.Collections.Generic;
using System.IO;
using Terraloom.Importer.Core;
using UnityEngine;

namespace Terraloom.Importer
{
    /// <summary>Résultat d'un import : la racine du monde, ou l'erreur bloquante ; les avertissements dans les deux cas.</summary>
    public sealed class TerraloomImportResult
    {
        public GameObject Root { get; internal set; }
        /// <summary>Code stable de l'erreur bloquante (README), vide si l'import a réussi.</summary>
        public string ErrorCode { get; internal set; } = "";
        public string ErrorMessage { get; internal set; } = "";
        /// <summary>Fichier du paquet ou chemin JSON fautif.</summary>
        public string ErrorPath { get; internal set; } = "";
        public IReadOnlyList<ImportWarning> Warnings { get; internal set; } = Array.Empty<ImportWarning>();
        /// <summary>Durées des étapes (ms).</summary>
        public IReadOnlyList<KeyValuePair<string, double>> TimingsMs { get; internal set; } = Array.Empty<KeyValuePair<string, double>>();

        public bool Ok => Root != null;

        public string ErrorText => Ok ? "" : ErrorCode + " : " + ErrorMessage + (ErrorPath.Length > 0 ? " (" + ErrorPath + ")" : "");
    }

    public static class TerraloomWorldImporter
    {
        private sealed class NullSink : ITerraloomAssetSink
        {
            public void Add(string key, UnityEngine.Object asset)
            {
            }
        }

        /// <summary>Cache des téléchargements par défaut : &lt;persistentDataPath&gt;/terraloom_cache.</summary>
        public static string DefaultCacheDir => Path.Combine(Application.persistentDataPath, "terraloom_cache");

        /// <summary>
        /// Importe le paquet <paramref name="path"/> (dossier contenant world.json, fichier world.json ou
        /// archive .tlw) dans la scène active. Options : clés de <see cref="ImportOptions.Declared"/>
        /// (bool, nombre ou chaîne), par exemple <c>{"instances/mode": "objets"}</c>.
        /// </summary>
        public static TerraloomImportResult Import(string path, IDictionary<string, object> options = null, ITerraloomAssetSink sink = null)
        {
            var ctx = Context(options);
            PackageSource source;
            try
            {
                source = PackageSource.Open(path);
            }
            catch (TerraloomImportException e)
            {
                return Failure(e, ctx);
            }
            return Build(source, ctx, sink, true);
        }

        /// <summary>Importe une archive .tlw déjà en mémoire (<paramref name="label"/> : nom pour les messages).</summary>
        public static TerraloomImportResult ImportBytes(byte[] tlw, string label, IDictionary<string, object> options = null, ITerraloomAssetSink sink = null, bool liveInScene = true)
        {
            var ctx = Context(options);
            PackageSource source;
            try
            {
                source = PackageSource.FromZipBytes(tlw, label);
            }
            catch (TerraloomImportException e)
            {
                return Failure(e, ctx);
            }
            return Build(source, ctx, sink, liveInScene);
        }

        private static ImportContext Context(IDictionary<string, object> options)
        {
            var list = new List<KeyValuePair<string, JsonValue>>();
            if (options != null)
            {
                var keys = new List<string>(options.Keys);
                keys.Sort(StringComparer.Ordinal);
                foreach (string k in keys) list.Add(new KeyValuePair<string, JsonValue>(k, UnityConvert.OptionValue(options[k])));
            }
            return new ImportContext(list);
        }

        private static TerraloomImportResult Failure(TerraloomImportException e, ImportContext ctx)
        {
            return new TerraloomImportResult { ErrorCode = e.Code, ErrorMessage = e.Message, ErrorPath = e.FieldPath, Warnings = ctx.Warnings, TimingsMs = ctx.Timings };
        }

        private static void Destroy(UnityEngine.Object o)
        {
            if (o == null) return;
            if (Application.isPlaying) UnityEngine.Object.Destroy(o);
            else UnityEngine.Object.DestroyImmediate(o);
        }

        internal static TerraloomImportResult Build(PackageSource source, ImportContext ctx, ITerraloomAssetSink sink, bool liveInScene)
        {
            WorldPlan plan;
            try
            {
                plan = WorldPlan.Build(source, ctx, DefaultCacheDir);
            }
            catch (TerraloomImportException e)
            {
                return Failure(e, ctx);
            }
            WorldBuilder builder = null;
            try
            {
                builder = new WorldBuilder(plan, sink ?? new NullSink(), liveInScene);
                var root = builder.Build();
                return new TerraloomImportResult { Root = root, Warnings = ctx.Warnings, TimingsMs = ctx.Timings };
            }
            catch (Exception e) when (!(e is OutOfMemoryException))
            {
                if (builder != null)
                {
                    Destroy(builder.Root);
                    foreach (var o in builder.Created) Destroy(o);
                }
                var error = e as TerraloomImportException ?? new TerraloomImportException("unity.build_failed", "construction de la scène impossible : " + e.GetType().Name + " : " + e.Message, "", e);
                return Failure(error, ctx);
            }
        }
    }
}
