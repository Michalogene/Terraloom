// JSON strict (RFC 8259) pour world.json et les en-têtes glTF : lecture et écriture.
// Unity n'a pas d'analyseur JSON général (JsonUtility ne lit ni dictionnaires ni null) et le
// cœur de l'importeur ne dépend d'aucun paquet : analyseur écrit ici, sans réflexion.
//  - objets : ordre des clés conservé, clé en double REFUSÉE (ambiguïté exploitable) ;
//  - nombres : double IEEE 754, grammaire JSON exacte (pas de NaN, pas d'Infinity, pas de « +1 ») ;
//  - chaînes : UTF-8 validé en amont, échappements \uXXXX avec paires de substitution ;
//  - profondeur maximale 256 (un document hostile ne fait pas déborder la pile).

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace Terraloom.Importer.Core
{
    public enum JsonKind
    {
        Null,
        Bool,
        Number,
        String,
        Array,
        Object,
    }

    /// <summary>Valeur JSON immuable.</summary>
    public sealed class JsonValue
    {
        public static readonly JsonValue Null = new JsonValue(JsonKind.Null);
        public static readonly JsonValue True = new JsonValue(JsonKind.Bool) { _bool = true };
        public static readonly JsonValue False = new JsonValue(JsonKind.Bool) { _bool = false };

        public JsonKind Kind { get; }
        private bool _bool;
        private double _number;
        private string _string;
        private List<JsonValue> _items;
        private List<KeyValuePair<string, JsonValue>> _members;
        private Dictionary<string, JsonValue> _index;

        private JsonValue(JsonKind kind)
        {
            Kind = kind;
        }

        public static JsonValue FromBool(bool b) => b ? True : False;

        public static JsonValue FromNumber(double d)
        {
            if (double.IsNaN(d) || double.IsInfinity(d)) throw new ArgumentException("JSON ne représente pas les nombres non finis");
            return new JsonValue(JsonKind.Number) { _number = d };
        }

        public static JsonValue FromString(string s) => s == null ? Null : new JsonValue(JsonKind.String) { _string = s };

        public static JsonValue FromArray(IEnumerable<JsonValue> items)
        {
            var v = new JsonValue(JsonKind.Array) { _items = new List<JsonValue>() };
            foreach (var item in items) v._items.Add(item ?? Null);
            return v;
        }

        /// <summary>Objet à partir de paires ordonnées ; une clé en double lève une exception.</summary>
        public static JsonValue FromMembers(IEnumerable<KeyValuePair<string, JsonValue>> members)
        {
            var v = new JsonValue(JsonKind.Object) { _members = new List<KeyValuePair<string, JsonValue>>(), _index = new Dictionary<string, JsonValue>(StringComparer.Ordinal) };
            foreach (var m in members)
            {
                if (v._index.ContainsKey(m.Key)) throw new ArgumentException("clé en double « " + m.Key + " »");
                var value = m.Value ?? Null;
                v._members.Add(new KeyValuePair<string, JsonValue>(m.Key, value));
                v._index.Add(m.Key, value);
            }
            return v;
        }

        public bool IsNull => Kind == JsonKind.Null;
        public bool IsNumber => Kind == JsonKind.Number;
        public bool IsString => Kind == JsonKind.String;
        public bool IsBool => Kind == JsonKind.Bool;
        public bool IsArray => Kind == JsonKind.Array;
        public bool IsObject => Kind == JsonKind.Object;

        public bool AsBool => Kind == JsonKind.Bool ? _bool : throw new InvalidOperationException("booléen attendu");
        public double AsNumber => Kind == JsonKind.Number ? _number : throw new InvalidOperationException("nombre attendu");
        public string AsString => Kind == JsonKind.String ? _string : throw new InvalidOperationException("chaîne attendue");
        public float AsFloat => (float)AsNumber;
        public int AsInt => checked((int)AsNumber);
        public long AsLong => checked((long)AsNumber);

        /// <summary>Éléments d'un tableau (vide pour toute autre valeur).</summary>
        public IReadOnlyList<JsonValue> Items => _items ?? (IReadOnlyList<JsonValue>)Array.Empty<JsonValue>();

        /// <summary>Membres d'un objet, dans l'ordre du document (vide pour toute autre valeur).</summary>
        public IReadOnlyList<KeyValuePair<string, JsonValue>> Members =>
            _members ?? (IReadOnlyList<KeyValuePair<string, JsonValue>>)Array.Empty<KeyValuePair<string, JsonValue>>();

        public int Count => Kind == JsonKind.Array ? _items.Count : Kind == JsonKind.Object ? _members.Count : 0;

        public bool Has(string key) => _index != null && _index.ContainsKey(key);

        /// <summary>Membre <paramref name="key"/> d'un objet, ou <c>null</c> (C#) s'il est absent.</summary>
        public JsonValue Get(string key)
        {
            if (_index == null) return null;
            return _index.TryGetValue(key, out var v) ? v : null;
        }

        public JsonValue this[string key] => Get(key) ?? throw new KeyNotFoundException(key);
        public JsonValue this[int index] => Items[index];

        public override string ToString() => JsonWriter.Write(this, false);
    }

    /// <summary>Erreur de syntaxe JSON, avec la position (octet ou caractère) fautive.</summary>
    public sealed class JsonParseException : Exception
    {
        public int Position { get; }

        public JsonParseException(string message, int position) : base(message + " (position " + position + ")")
        {
            Position = position;
        }
    }

    /// <summary>Analyseur JSON strict.</summary>
    public static class JsonParser
    {
        public const int MaxDepth = 256;

        /// <summary>Décode un document UTF-8 (BOM toléré) ; séquence UTF-8 invalide refusée.</summary>
        public static JsonValue ParseUtf8(byte[] bytes)
        {
            if (bytes == null) throw new ArgumentNullException(nameof(bytes));
            int start = bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF ? 3 : 0;
            string text;
            try
            {
                text = new UTF8Encoding(false, true).GetString(bytes, start, bytes.Length - start);
            }
            catch (DecoderFallbackException e)
            {
                throw new JsonParseException("UTF-8 invalide : " + e.Message, e.Index);
            }
            return Parse(text);
        }

        public static JsonValue Parse(string text)
        {
            if (text == null) throw new ArgumentNullException(nameof(text));
            var p = new Cursor(text);
            p.SkipWhitespace();
            var value = p.ReadValue(0);
            p.SkipWhitespace();
            if (!p.AtEnd) throw new JsonParseException("contenu après la valeur JSON", p.Pos);
            return value;
        }

        private sealed class Cursor
        {
            private readonly string _s;
            public int Pos;

            public Cursor(string s)
            {
                _s = s;
            }

            public bool AtEnd => Pos >= _s.Length;

            public void SkipWhitespace()
            {
                while (Pos < _s.Length)
                {
                    char c = _s[Pos];
                    if (c == ' ' || c == '\t' || c == '\n' || c == '\r') Pos++;
                    else break;
                }
            }

            private JsonParseException Error(string message) => new JsonParseException(message, Pos);

            public JsonValue ReadValue(int depth)
            {
                if (depth > MaxDepth) throw Error("imbrication de plus de " + MaxDepth + " niveaux");
                if (AtEnd) throw Error("fin du document inattendue");
                char c = _s[Pos];
                switch (c)
                {
                    case '{':
                        return ReadObject(depth);
                    case '[':
                        return ReadArray(depth);
                    case '"':
                        return JsonValue.FromString(ReadString());
                    case 't':
                        Expect("true");
                        return JsonValue.True;
                    case 'f':
                        Expect("false");
                        return JsonValue.False;
                    case 'n':
                        Expect("null");
                        return JsonValue.Null;
                    default:
                        if (c == '-' || (c >= '0' && c <= '9')) return ReadNumber();
                        throw Error("caractère inattendu « " + c + " »");
                }
            }

            private void Expect(string word)
            {
                if (string.CompareOrdinal(_s, Pos, word, 0, word.Length) != 0) throw Error("« " + word + " » attendu");
                Pos += word.Length;
            }

            private JsonValue ReadObject(int depth)
            {
                Pos++; // {
                var members = new List<KeyValuePair<string, JsonValue>>();
                var seen = new HashSet<string>(StringComparer.Ordinal);
                SkipWhitespace();
                if (!AtEnd && _s[Pos] == '}')
                {
                    Pos++;
                    return JsonValue.FromMembers(members);
                }
                while (true)
                {
                    SkipWhitespace();
                    if (AtEnd || _s[Pos] != '"') throw Error("clé (chaîne) attendue");
                    int keyPos = Pos;
                    string key = ReadString();
                    if (!seen.Add(key)) throw new JsonParseException("clé en double « " + key + " »", keyPos);
                    SkipWhitespace();
                    if (AtEnd || _s[Pos] != ':') throw Error("« : » attendu");
                    Pos++;
                    SkipWhitespace();
                    var value = ReadValue(depth + 1);
                    members.Add(new KeyValuePair<string, JsonValue>(key, value));
                    SkipWhitespace();
                    if (AtEnd) throw Error("objet non fermé");
                    if (_s[Pos] == ',')
                    {
                        Pos++;
                        continue;
                    }
                    if (_s[Pos] == '}')
                    {
                        Pos++;
                        return JsonValue.FromMembers(members);
                    }
                    throw Error("« , » ou « } » attendu");
                }
            }

            private JsonValue ReadArray(int depth)
            {
                Pos++; // [
                var items = new List<JsonValue>();
                SkipWhitespace();
                if (!AtEnd && _s[Pos] == ']')
                {
                    Pos++;
                    return JsonValue.FromArray(items);
                }
                while (true)
                {
                    SkipWhitespace();
                    items.Add(ReadValue(depth + 1));
                    SkipWhitespace();
                    if (AtEnd) throw Error("tableau non fermé");
                    if (_s[Pos] == ',')
                    {
                        Pos++;
                        continue;
                    }
                    if (_s[Pos] == ']')
                    {
                        Pos++;
                        return JsonValue.FromArray(items);
                    }
                    throw Error("« , » ou « ] » attendu");
                }
            }

            private string ReadString()
            {
                Pos++; // "
                var sb = new StringBuilder();
                while (true)
                {
                    if (AtEnd) throw Error("chaîne non fermée");
                    char c = _s[Pos++];
                    if (c == '"') return sb.ToString();
                    if (c < 0x20) throw new JsonParseException("caractère de contrôle non échappé dans une chaîne", Pos - 1);
                    if (c != '\\')
                    {
                        sb.Append(c);
                        continue;
                    }
                    if (AtEnd) throw Error("échappement incomplet");
                    char e = _s[Pos++];
                    switch (e)
                    {
                        case '"': sb.Append('"'); break;
                        case '\\': sb.Append('\\'); break;
                        case '/': sb.Append('/'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'u':
                            {
                                char u = ReadHex4();
                                if (char.IsHighSurrogate(u))
                                {
                                    if (Pos + 6 > _s.Length || _s[Pos] != '\\' || _s[Pos + 1] != 'u') throw Error("paire de substitution incomplète");
                                    Pos += 2;
                                    char low = ReadHex4();
                                    if (!char.IsLowSurrogate(low)) throw Error("paire de substitution invalide");
                                    sb.Append(u).Append(low);
                                }
                                else if (char.IsLowSurrogate(u))
                                {
                                    throw Error("substitut bas isolé");
                                }
                                else
                                {
                                    sb.Append(u);
                                }
                                break;
                            }
                        default:
                            throw new JsonParseException("échappement inconnu « \\" + e + " »", Pos - 1);
                    }
                }
            }

            private char ReadHex4()
            {
                if (Pos + 4 > _s.Length) throw Error("échappement \\u incomplet");
                int v = 0;
                for (int i = 0; i < 4; i++)
                {
                    char h = _s[Pos++];
                    int d = h >= '0' && h <= '9' ? h - '0' : h >= 'a' && h <= 'f' ? h - 'a' + 10 : h >= 'A' && h <= 'F' ? h - 'A' + 10 : -1;
                    if (d < 0) throw new JsonParseException("chiffre hexadécimal attendu", Pos - 1);
                    v = (v << 4) | d;
                }
                return (char)v;
            }

            private JsonValue ReadNumber()
            {
                int start = Pos;
                if (_s[Pos] == '-') Pos++;
                if (AtEnd) throw Error("nombre incomplet");
                if (_s[Pos] == '0')
                {
                    Pos++;
                }
                else if (_s[Pos] >= '1' && _s[Pos] <= '9')
                {
                    while (!AtEnd && _s[Pos] >= '0' && _s[Pos] <= '9') Pos++;
                }
                else
                {
                    throw Error("chiffre attendu");
                }
                if (!AtEnd && _s[Pos] == '.')
                {
                    Pos++;
                    if (AtEnd || _s[Pos] < '0' || _s[Pos] > '9') throw Error("chiffre attendu après « . »");
                    while (!AtEnd && _s[Pos] >= '0' && _s[Pos] <= '9') Pos++;
                }
                if (!AtEnd && (_s[Pos] == 'e' || _s[Pos] == 'E'))
                {
                    Pos++;
                    if (!AtEnd && (_s[Pos] == '+' || _s[Pos] == '-')) Pos++;
                    if (AtEnd || _s[Pos] < '0' || _s[Pos] > '9') throw Error("exposant incomplet");
                    while (!AtEnd && _s[Pos] >= '0' && _s[Pos] <= '9') Pos++;
                }
                double d;
                try
                {
                    d = double.Parse(_s.Substring(start, Pos - start), NumberStyles.Float, CultureInfo.InvariantCulture);
                }
                catch (OverflowException)
                {
                    // Mono (Unity) lève ici ; .NET Core rend l'infini, refusé ci-dessous.
                    d = double.PositiveInfinity;
                }
                if (double.IsInfinity(d)) throw new JsonParseException("nombre hors de la plage d'un double", start);
                return JsonValue.FromNumber(d);
            }
        }
    }

    /// <summary>Écriture JSON (rapports, métadonnées). Nombres au plus court relu à l'identique.</summary>
    public static class JsonWriter
    {
        public static string Write(JsonValue value, bool indent)
        {
            var sb = new StringBuilder();
            WriteValue(sb, value ?? JsonValue.Null, indent, 0);
            return sb.ToString();
        }

        public static string Number(double d)
        {
            if (double.IsNaN(d) || double.IsInfinity(d)) throw new ArgumentException("nombre non fini");
            if (d == Math.Floor(d) && Math.Abs(d) < 1e15) return ((long)d).ToString(CultureInfo.InvariantCulture);
            return d.ToString("R", CultureInfo.InvariantCulture);
        }

        public static string Quote(string s)
        {
            var sb = new StringBuilder(s.Length + 2);
            AppendString(sb, s);
            return sb.ToString();
        }

        private static void AppendString(StringBuilder sb, string s)
        {
            sb.Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        else sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
        }

        private static void NewLine(StringBuilder sb, bool indent, int depth)
        {
            if (!indent) return;
            sb.Append('\n');
            sb.Append(' ', depth * 2);
        }

        private static void WriteValue(StringBuilder sb, JsonValue v, bool indent, int depth)
        {
            switch (v.Kind)
            {
                case JsonKind.Null:
                    sb.Append("null");
                    break;
                case JsonKind.Bool:
                    sb.Append(v.AsBool ? "true" : "false");
                    break;
                case JsonKind.Number:
                    sb.Append(Number(v.AsNumber));
                    break;
                case JsonKind.String:
                    AppendString(sb, v.AsString);
                    break;
                case JsonKind.Array:
                    {
                        if (v.Count == 0)
                        {
                            sb.Append("[]");
                            break;
                        }
                        bool scalars = true;
                        foreach (var item in v.Items) scalars &= item.Kind != JsonKind.Array && item.Kind != JsonKind.Object;
                        bool inline = !indent || (scalars && v.Count <= 16);
                        sb.Append('[');
                        for (int i = 0; i < v.Count; i++)
                        {
                            if (i > 0) sb.Append(inline && indent ? ", " : ",");
                            if (!inline) NewLine(sb, indent, depth + 1);
                            WriteValue(sb, v.Items[i], indent, depth + 1);
                        }
                        if (!inline) NewLine(sb, indent, depth);
                        sb.Append(']');
                        break;
                    }
                case JsonKind.Object:
                    {
                        if (v.Count == 0)
                        {
                            sb.Append("{}");
                            break;
                        }
                        sb.Append('{');
                        for (int i = 0; i < v.Count; i++)
                        {
                            if (i > 0) sb.Append(',');
                            NewLine(sb, indent, depth + 1);
                            AppendString(sb, v.Members[i].Key);
                            sb.Append(indent ? ": " : ":");
                            WriteValue(sb, v.Members[i].Value, indent, depth + 1);
                        }
                        NewLine(sb, indent, depth);
                        sb.Append('}');
                        break;
                    }
            }
        }
    }

    /// <summary>Construction concise d'objets JSON (rapports et métadonnées).</summary>
    public sealed class JsonObjectBuilder
    {
        private readonly List<KeyValuePair<string, JsonValue>> _members = new List<KeyValuePair<string, JsonValue>>();

        public JsonObjectBuilder Add(string key, JsonValue value)
        {
            _members.Add(new KeyValuePair<string, JsonValue>(key, value ?? JsonValue.Null));
            return this;
        }

        public JsonObjectBuilder Add(string key, string value) => Add(key, JsonValue.FromString(value));
        public JsonObjectBuilder Add(string key, double value) => Add(key, JsonValue.FromNumber(value));
        public JsonObjectBuilder Add(string key, bool value) => Add(key, JsonValue.FromBool(value));
        public JsonObjectBuilder Add(string key, JsonObjectBuilder value) => Add(key, value.Build());
        public JsonObjectBuilder Add(string key, float[] values) => Add(key, Json.Numbers(values));

        public JsonValue Build() => JsonValue.FromMembers(_members);
    }

    /// <summary>Raccourcis de construction.</summary>
    public static class Json
    {
        public static JsonValue Numbers(IEnumerable<float> values)
        {
            var list = new List<JsonValue>();
            foreach (var f in values) list.Add(JsonValue.FromNumber(f));
            return JsonValue.FromArray(list);
        }

        public static JsonValue Numbers(IEnumerable<double> values)
        {
            var list = new List<JsonValue>();
            foreach (var d in values) list.Add(JsonValue.FromNumber(d));
            return JsonValue.FromArray(list);
        }

        public static JsonValue Strings(IEnumerable<string> values)
        {
            var list = new List<JsonValue>();
            foreach (var s in values) list.Add(JsonValue.FromString(s));
            return JsonValue.FromArray(list);
        }

        public static JsonValue Array(IEnumerable<JsonValue> values) => JsonValue.FromArray(values);
    }
}
