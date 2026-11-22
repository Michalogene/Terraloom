// Contexte d'un import : options, erreur bloquante, avertissements, chronométrage.
//
// Une erreur bloquante lève `TerraloomImportException` (code stable, message, chemin du champ ou
// du fichier fautif) : l'import entier est abandonné et rien n'est construit. Un avertissement
// est consigné et l'import continue (LOD remplacé par la boîte englobante, texture par la couleur
// de secours…). L'appelant réagit au CODE, jamais au texte (codes documentés dans le README).

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;

namespace Terraloom.Importer.Core
{
    /// <summary>Erreur bloquante d'import.</summary>
    public sealed class TerraloomImportException : Exception
    {
        /// <summary>Code stable, par exemple <c>package.bad_manifest</c>.</summary>
        public string Code { get; }

        /// <summary>Élément fautif (fichier du paquet ou chemin JSON), chaîne vide si sans objet.</summary>
        public string FieldPath { get; }

        public TerraloomImportException(string code, string message, string fieldPath = "", Exception inner = null) : base(message, inner)
        {
            Code = code;
            FieldPath = fieldPath ?? "";
        }
    }

    /// <summary>Avertissement non bloquant.</summary>
    public sealed class ImportWarning
    {
        public string Code { get; }
        public string Message { get; }
        public string FieldPath { get; }

        public ImportWarning(string code, string message, string fieldPath)
        {
            Code = code;
            Message = message;
            FieldPath = fieldPath ?? "";
        }

        public override string ToString() => Code + " : " + Message;
    }

    /// <summary>Type et valeur par défaut d'une option d'import.</summary>
    public sealed class OptionSpec
    {
        public string Key { get; }
        public JsonKind Kind { get; }
        public JsonValue Default { get; }
        /// <summary>Valeurs permises (option à choix), sinon <c>null</c>.</summary>
        public string[] Choices { get; }
        public double Min { get; }
        public double Max { get; }
        public string Help { get; }
        /// <summary>Nombre entier exigé.</summary>
        public bool Integer { get; }

        public OptionSpec(string key, JsonValue def, string help, string[] choices = null, double min = double.NegativeInfinity, double max = double.PositiveInfinity, bool integer = false)
        {
            Integer = integer;
            Key = key;
            Kind = def.Kind;
            Default = def;
            Help = help;
            Choices = choices;
            Min = min;
            Max = max;
        }
    }

    /// <summary>Options d'import déclarées (clés stables, partagées par l'API, l'importeur d'assets et le menu).</summary>
    public static class ImportOptions
    {
        /// <summary>
        /// Déclaration unique des options. Une ligne par option ; les clés sont lues par
        /// <see cref="ImportContext.OptBool"/> & co. et vérifiées par le test (déclarées = lues).
        /// </summary>
        public static readonly OptionSpec[] Declared =
        {
            new OptionSpec("integrite/verifier_sha256", JsonValue.True, "contrôle le SHA-256 de chaque tampon déclaré"),
            new OptionSpec("terrain/collision", JsonValue.True, "ajoute un TerrainCollider"),
            new OptionSpec("terrain/resolution_melange", JsonValue.FromNumber(0), "côté de l'alphamap Unity (puissance de deux, 16 à 4096) ; 0 = la plus petite puissance de deux au moins égale à celle du paquet", null, 0, 4096, true),
            new OptionSpec("instances/mode", JsonValue.FromString("instancie"), "« instancie » : Graphics.RenderMeshInstanced par lot ; « objets » : un GameObject par instance avec LODGroup", new[] { "instancie", "objets" }),
            new OptionSpec("instances/collisions", JsonValue.True, "collisions des lots qui en demandent"),
            new OptionSpec("instances/groupes_teintes_max", JsonValue.FromNumber(8), "teintes d'un lot instancié regroupées en au plus N couleurs (un appel de dessin par groupe) ; 0 = teintes ignorées", null, 0, 256, true),
            new OptionSpec("lod/biais", JsonValue.FromNumber(1), "multiplie les distances de bascule des LOD (en plus de QualitySettings.lodBias)", null, 0.01, 100),
            new OptionSpec("lod/masquer_au_dela_du_dernier", JsonValue.True, "masque une instance au-delà de la distance de son dernier LOD"),
            new OptionSpec("materiaux/compression", JsonValue.True, "compresse les textures de couleur et de normales (jamais les cartes de mélange)"),
            new OptionSpec("eclairage/unites_physiques", JsonValue.FromString("auto"), "« auto » : unités physiques sous HDRP, exposition cuite sinon ; « oui » / « non » forcent le mode", new[] { "auto", "oui", "non" }),
            new OptionSpec("eclairage/appliquer_environnement", JsonValue.True, "à l'activation du monde, applique ciel, lumière ambiante et brouillard aux RenderSettings de la scène (restaurés à la désactivation)"),
            new OptionSpec("eclairage/volume_post_traitement", JsonValue.True, "crée un Volume global (URP / HDRP) : tonemapper, bloom, exposition, ciel et brouillard HDRP"),
            new OptionSpec("brouillard/mode", JsonValue.FromString("exponentiel"), "« exponentiel » (densité du paquet, en 1/m) ou « aucun »", new[] { "exponentiel", "aucun" }),
            new OptionSpec("routes/maillages", JsonValue.FromString("ponts"), "tabliers des « ponts » seulement, « toutes » les chaussées, ou « aucune »", new[] { "ponts", "toutes", "aucune" }),
            new OptionSpec("routes/chemins", JsonValue.True, "un composant TerraloomRoad (ligne centrale) par tronçon"),
            new OptionSpec("eau/maillages", JsonValue.True, "mer, lacs et rivières"),
            new OptionSpec("telechargement/autorise", JsonValue.True, "télécharge les LOD et textures référencés par URL absolue"),
            new OptionSpec("telechargement/cache", JsonValue.FromString(""), "dossier du cache des téléchargements, nommé par SHA-256 ; vide = <persistentDataPath>/terraloom_cache"),
            new OptionSpec("telechargement/delai_s", JsonValue.FromNumber(30), "délai maximal d'un téléchargement, en secondes", null, 1, 3600),
            new OptionSpec("metadonnees/manifeste_complet", JsonValue.False, "copie tout world.json dans le composant TerraloomWorld"),
        };

        private static Dictionary<string, OptionSpec> _byKey;

        public static OptionSpec Find(string key)
        {
            if (_byKey == null)
            {
                var d = new Dictionary<string, OptionSpec>(StringComparer.Ordinal);
                foreach (var spec in Declared) d.Add(spec.Key, spec);
                _byKey = d;
            }
            return _byKey.TryGetValue(key, out var s) ? s : null;
        }
    }

    /// <summary>Contexte partagé par toutes les étapes d'un import.</summary>
    public sealed class ImportContext
    {
        private readonly Dictionary<string, JsonValue> _options = new Dictionary<string, JsonValue>(StringComparer.Ordinal);
        private readonly List<ImportWarning> _warnings = new List<ImportWarning>();
        private readonly HashSet<string> _warningKeys = new HashSet<string>(StringComparer.Ordinal);
        private readonly List<KeyValuePair<string, double>> _timings = new List<KeyValuePair<string, double>>();
        private readonly Stopwatch _clock = Stopwatch.StartNew();
        private double _stageStart;

        /// <summary>
        /// Options reçues (clé -> valeur JSON). Une clé inconnue, un type ou une valeur hors de
        /// l'intervalle produit l'avertissement <c>option.unknown</c> / <c>option.invalid</c>
        /// et la valeur par défaut est gardée.
        /// </summary>
        public ImportContext(IEnumerable<KeyValuePair<string, JsonValue>> options = null)
        {
            if (options == null) return;
            foreach (var kv in options)
            {
                var spec = ImportOptions.Find(kv.Key);
                if (spec == null)
                {
                    Warn("option.unknown", "option inconnue « " + kv.Key + " » ignorée", kv.Key);
                    continue;
                }
                var v = kv.Value ?? JsonValue.Null;
                string problem = null;
                if (v.Kind != spec.Kind) problem = "type " + spec.Kind + " attendu";
                else if (spec.Choices != null && Array.IndexOf(spec.Choices, v.AsString) < 0) problem = "valeur « " + v.AsString + " » inconnue (attendu : " + string.Join(", ", spec.Choices) + ")";
                else if (v.Kind == JsonKind.Number && spec.Integer && v.AsNumber != Math.Floor(v.AsNumber)) problem = "entier attendu";
                else if (v.Kind == JsonKind.Number && (v.AsNumber < spec.Min || v.AsNumber > spec.Max)) problem = "valeur hors de [" + spec.Min.ToString(CultureInfo.InvariantCulture) + ", " + spec.Max.ToString(CultureInfo.InvariantCulture) + "]";
                if (problem != null)
                {
                    Warn("option.invalid", "option « " + kv.Key + " » : " + problem + " ; valeur par défaut gardée", kv.Key);
                    continue;
                }
                _options[kv.Key] = v;
            }
        }

        /// <summary>Options à partir d'un objet JSON (<c>{"cle": valeur}</c>).</summary>
        public static ImportContext FromJson(JsonValue options)
        {
            return new ImportContext(options != null && options.IsObject ? options.Members : null);
        }

        private JsonValue Opt(string key)
        {
            var spec = ImportOptions.Find(key) ?? throw new ArgumentException("option non déclarée « " + key + " »");
            return _options.TryGetValue(key, out var v) ? v : spec.Default;
        }

        public bool OptBool(string key) => Opt(key).AsBool;
        public double OptNumber(string key) => Opt(key).AsNumber;
        public string OptString(string key) => Opt(key).AsString;

        /// <summary>Valeur effective de chaque option déclarée (métadonnées du monde importé).</summary>
        public JsonValue EffectiveOptions()
        {
            var b = new JsonObjectBuilder();
            foreach (var spec in ImportOptions.Declared) b.Add(spec.Key, Opt(spec.Key));
            return b.Build();
        }

        public IReadOnlyList<ImportWarning> Warnings => _warnings;

        /// <summary>Consigne un avertissement (un même code pour un même chemin n'est noté qu'une fois).</summary>
        public void Warn(string code, string message, string fieldPath = "")
        {
            string key = code + "|" + (fieldPath ?? "") + "|" + message;
            if (!_warningKeys.Add(key)) return;
            _warnings.Add(new ImportWarning(code, message, fieldPath));
        }

        /// <summary>Lève l'erreur bloquante <paramref name="code"/>.</summary>
        public static TerraloomImportException Fail(string code, string message, string fieldPath = "")
        {
            return new TerraloomImportException(code, message, fieldPath);
        }

        /// <summary>Clôt l'étape précédente du chronométrage et en ouvre une nouvelle.</summary>
        public void Stage(string name)
        {
            double now = _clock.Elapsed.TotalMilliseconds;
            if (_timings.Count > 0)
            {
                var last = _timings[_timings.Count - 1];
                _timings[_timings.Count - 1] = new KeyValuePair<string, double>(last.Key, now - _stageStart);
            }
            if (name != null) _timings.Add(new KeyValuePair<string, double>(name, 0));
            _stageStart = now;
        }

        public IReadOnlyList<KeyValuePair<string, double>> Timings => _timings;
        public double ElapsedMs => _clock.Elapsed.TotalMilliseconds;
    }
}
