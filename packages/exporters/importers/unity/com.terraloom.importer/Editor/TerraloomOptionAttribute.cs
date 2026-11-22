// Liaison d'un champ de l'importeur d'assets à une option d'import (clé de ImportOptions.Declared).

using System;
using System.Collections.Generic;
using System.Reflection;

namespace Terraloom.Importer.EditorTools
{
    [AttributeUsage(AttributeTargets.Field)]
    public sealed class TerraloomOptionAttribute : Attribute
    {
        public string Key { get; }

        public TerraloomOptionAttribute(string key)
        {
            Key = key;
        }

        /// <summary>Options (clé -> valeur du champ ; énumération -> son nom) d'un objet portant des champs annotés.</summary>
        public static Dictionary<string, object> Collect(object owner)
        {
            var result = new Dictionary<string, object>(StringComparer.Ordinal);
            foreach (var field in owner.GetType().GetFields(BindingFlags.Public | BindingFlags.Instance))
            {
                var attr = field.GetCustomAttribute<TerraloomOptionAttribute>();
                if (attr == null) continue;
                object value = field.GetValue(owner);
                result[attr.Key] = value is Enum e ? e.ToString() : value;
            }
            return result;
        }
    }
}
