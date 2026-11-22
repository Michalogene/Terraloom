// Passerelles entre les types du cœur (Terraloom.Importer.Core, sans UnityEngine) et ceux de Unity,
// détection du pipeline de rendu et accès par réflexion aux types optionnels (URP, HDRP).

using System;
using System.Collections.Generic;
using System.Reflection;
using Terraloom.Importer.Core;
using UnityEngine;
using UnityEngine.Rendering;

namespace Terraloom.Importer
{
    /// <summary>Reçoit chaque objet créé par l'import (maillage, matériau, texture, TerrainData…).</summary>
    public interface ITerraloomAssetSink
    {
        /// <param name="key">Identifiant stable et unique dans l'import (sous-asset de l'importeur d'assets).</param>
        void Add(string key, UnityEngine.Object asset);
    }

    /// <summary>Pipeline de rendu actif.</summary>
    public enum TerraloomRenderPipeline
    {
        BuiltIn,
        Universal,
        HighDefinition,
        /// <summary>Pipeline scriptable inconnu : propriétés détectées matériau par matériau.</summary>
        OtherScriptable,
    }

    internal static class UnityConvert
    {
        public static Vector3 V(V3 v) => new Vector3(v.X, v.Y, v.Z);

        public static Quaternion Q(Q4 q) => new Quaternion(q.X, q.Y, q.Z, q.W);

        /// <summary>Couleur LINÉAIRE du contrat -> Color sRGB attendue par Material.SetColor, Light.color et RenderSettings.</summary>
        public static Color Srgb(float r, float g, float b, float a = 1f)
        {
            return new Color((float)LightingMath.LinearToSrgb(r), (float)LightingMath.LinearToSrgb(g), (float)LightingMath.LinearToSrgb(b), a);
        }

        public static Color Srgb(float[] linear, float a = 1f) => Srgb(linear[0], linear[1], linear[2], a);

        public static Color Srgb(double[] linear, float a = 1f) => Srgb((float)linear[0], (float)linear[1], (float)linear[2], a);

        public static TerraloomRenderPipeline DetectPipeline()
        {
            var asset = GraphicsSettings.currentRenderPipeline;
            if (asset == null) return TerraloomRenderPipeline.BuiltIn;
            string name = asset.GetType().FullName ?? "";
            if (name.IndexOf("HighDefinition", StringComparison.Ordinal) >= 0) return TerraloomRenderPipeline.HighDefinition;
            if (name.IndexOf("Universal", StringComparison.Ordinal) >= 0) return TerraloomRenderPipeline.Universal;
            return TerraloomRenderPipeline.OtherScriptable;
        }

        private static readonly Dictionary<string, Type> TypeCache = new Dictionary<string, Type>(StringComparer.Ordinal);

        /// <summary>Type par nom complet dans les assemblages chargés (null s'il n'existe pas : paquet absent).</summary>
        public static Type FindType(string fullName)
        {
            if (TypeCache.TryGetValue(fullName, out var cached)) return cached;
            Type found = null;
            foreach (var assembly in AppDomain.CurrentDomain.GetAssemblies())
            {
                try
                {
                    found = assembly.GetType(fullName, false);
                }
                catch (Exception e) when (e is BadImageFormatException || e is System.IO.FileLoadException || e is ReflectionTypeLoadException)
                {
                    found = null;
                }
                if (found != null) break;
            }
            TypeCache[fullName] = found;
            return found;
        }

        /// <summary>Affecte un champ ou une propriété publique par réflexion ; faux si le membre n'existe pas ou refuse la valeur.</summary>
        public static bool SetMember(object target, string member, object value)
        {
            if (target == null) return false;
            var type = target.GetType();
            const BindingFlags flags = BindingFlags.Public | BindingFlags.Instance;
            try
            {
                var field = type.GetField(member, flags);
                if (field != null)
                {
                    field.SetValue(target, ConvertTo(value, field.FieldType));
                    return true;
                }
                var prop = type.GetProperty(member, flags);
                if (prop != null && prop.CanWrite)
                {
                    prop.SetValue(target, ConvertTo(value, prop.PropertyType));
                    return true;
                }
            }
            catch (Exception e) when (e is ArgumentException || e is TargetInvocationException || e is InvalidCastException || e is FormatException || e is OverflowException)
            {
                return false;
            }
            return false;
        }

        public static object GetMember(object target, string member)
        {
            if (target == null) return null;
            var type = target.GetType();
            const BindingFlags flags = BindingFlags.Public | BindingFlags.Instance;
            var field = type.GetField(member, flags);
            if (field != null) return field.GetValue(target);
            var prop = type.GetProperty(member, flags);
            return prop != null && prop.CanRead ? prop.GetValue(target) : null;
        }

        /// <summary>Conversion d'une valeur vers le type d'un membre : énumération par nom, nombres, couleurs.</summary>
        public static object ConvertTo(object value, Type type)
        {
            if (value == null) return null;
            if (type.IsInstanceOfType(value)) return value;
            if (type.IsEnum)
            {
                if (value is string s) return Enum.Parse(type, s);
                return Enum.ToObject(type, Convert.ToInt32(value, System.Globalization.CultureInfo.InvariantCulture));
            }
            if (value is Enum e && (type == typeof(int) || type == typeof(uint))) return Convert.ChangeType(Convert.ToInt32(e, System.Globalization.CultureInfo.InvariantCulture), type, System.Globalization.CultureInfo.InvariantCulture);
            return Convert.ChangeType(value, type, System.Globalization.CultureInfo.InvariantCulture);
        }

        /// <summary>Boîte monde (axes alignés) d'une boîte locale transformée par une matrice.</summary>
        public static Bounds TransformBounds(Matrix4x4 m, Bounds local)
        {
            var c = local.center;
            var e = local.extents;
            var center = m.MultiplyPoint3x4(c);
            var ax = m.MultiplyVector(new Vector3(e.x, 0, 0));
            var ay = m.MultiplyVector(new Vector3(0, e.y, 0));
            var az = m.MultiplyVector(new Vector3(0, 0, e.z));
            var ext = new Vector3(
                Mathf.Abs(ax.x) + Mathf.Abs(ay.x) + Mathf.Abs(az.x),
                Mathf.Abs(ax.y) + Mathf.Abs(ay.y) + Mathf.Abs(az.y),
                Mathf.Abs(ax.z) + Mathf.Abs(ay.z) + Mathf.Abs(az.z));
            return new Bounds(center, ext * 2f);
        }

        public static Bounds BoundsOf(V3 min, V3 max)
        {
            var b = new Bounds();
            b.SetMinMax(V(min), V(max));
            return b;
        }

        /// <summary>Valeur d'option .NET (bool, nombre, chaîne) -> JSON pour <see cref="ImportContext"/>.</summary>
        public static JsonValue OptionValue(object value)
        {
            switch (value)
            {
                case null: return JsonValue.Null;
                case bool b: return JsonValue.FromBool(b);
                case string s: return JsonValue.FromString(s);
                case JsonValue j: return j;
                case Enum e: return JsonValue.FromString(e.ToString());
                case IConvertible c: return JsonValue.FromNumber(c.ToDouble(System.Globalization.CultureInfo.InvariantCulture));
                default: return JsonValue.FromString(value.ToString());
            }
        }
    }
}
