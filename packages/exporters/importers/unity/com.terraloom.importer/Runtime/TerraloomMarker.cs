// Marqueurs de gameplay (points d'apparition, objectifs, lieux, agglomérations, carrefours).
// Unity n'autorise que des étiquettes (tags) déclarées dans le projet : les marqueurs se
// retrouvent par un registre statique, sans FindObjectsOfType ni étiquette.

using System.Collections.Generic;
using UnityEngine;

namespace Terraloom.Importer
{
    public enum TerraloomMarkerKind
    {
        SpawnPoint,
        Objective,
        Poi,
        Settlement,
        RoadNode,
    }

    [DisallowMultipleComponent]
    [AddComponentMenu("Terraloom/Terraloom Marker")]
    public sealed class TerraloomMarker : MonoBehaviour
    {
        private static readonly List<TerraloomMarker> Active = new List<TerraloomMarker>();

        public TerraloomMarkerKind kind;
        /// <summary>Identifiant exact du paquet.</summary>
        public string id;
        public string title;
        /// <summary>Asset (lieu), type d'agglomération ou de carrefour.</summary>
        public string detail;
        /// <summary>Rayon d'une agglomération (m).</summary>
        public float radiusM;
        /// <summary>Enveloppe d'une agglomération (espace local du marqueur).</summary>
        public Vector3[] boundary = System.Array.Empty<Vector3>();

        /// <summary>Marqueurs actifs (toutes scènes chargées).</summary>
        public static IReadOnlyList<TerraloomMarker> All => Active;

        /// <summary>Marqueurs actifs d'un type, dans l'ordre d'activation.</summary>
        public static List<TerraloomMarker> FindAll(TerraloomMarkerKind kind)
        {
            var result = new List<TerraloomMarker>();
            foreach (var m in Active)
                if (m != null && m.kind == kind) result.Add(m);
            return result;
        }

        /// <summary>Premier marqueur actif d'identifiant <paramref name="markerId"/>, ou null.</summary>
        public static TerraloomMarker Find(string markerId)
        {
            foreach (var m in Active)
                if (m != null && m.id == markerId) return m;
            return null;
        }

        private void OnEnable()
        {
            if (!Active.Contains(this)) Active.Add(this);
        }

        private void OnDisable()
        {
            Active.Remove(this);
        }

        private void OnDrawGizmos()
        {
            Gizmos.color = kind == TerraloomMarkerKind.SpawnPoint ? Color.green : kind == TerraloomMarkerKind.Objective ? Color.yellow : kind == TerraloomMarkerKind.Settlement ? Color.cyan : Color.white;
            Gizmos.DrawWireSphere(transform.position, kind == TerraloomMarkerKind.RoadNode ? 0.25f : 0.5f);
            if (kind == TerraloomMarkerKind.SpawnPoint) Gizmos.DrawRay(transform.position + Vector3.up, transform.forward * 2f);
            if (boundary != null && boundary.Length > 1)
            {
                for (int i = 0; i < boundary.Length; i++)
                    Gizmos.DrawLine(transform.TransformPoint(boundary[i]), transform.TransformPoint(boundary[(i + 1) % boundary.Length]));
            }
        }
    }
}
