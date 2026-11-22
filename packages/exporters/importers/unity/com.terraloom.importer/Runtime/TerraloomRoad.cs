// Tronçon de route : ligne centrale (navigation, PNJ, caméras) et attributs du paquet.
// Les chaussées sont déjà PEINTES dans le mélange du terrain ; seuls les ponts sont maillés par défaut.

using UnityEngine;

namespace Terraloom.Importer
{
    [DisallowMultipleComponent]
    [AddComponentMenu("Terraloom/Terraloom Road")]
    public sealed class TerraloomRoad : MonoBehaviour
    {
        public string id;
        public string fromNode;
        public string toNode;
        public string roadClass;
        public string materialId;
        public float widthM;
        public bool isBridge;
        /// <summary>Ligne centrale, de <see cref="fromNode"/> vers <see cref="toNode"/>, dans l'espace local.</summary>
        public Vector3[] points = System.Array.Empty<Vector3>();

        /// <summary>Longueur de la ligne centrale (m, espace monde).</summary>
        public float Length
        {
            get
            {
                float l = 0;
                for (int i = 1; i < points.Length; i++) l += Vector3.Distance(transform.TransformPoint(points[i - 1]), transform.TransformPoint(points[i]));
                return l;
            }
        }

        /// <summary>Point (monde) à la distance <paramref name="distanceM"/> du début, borné aux extrémités.</summary>
        public Vector3 PointAt(float distanceM)
        {
            if (points.Length == 0) return transform.position;
            float left = Mathf.Max(0, distanceM);
            for (int i = 1; i < points.Length; i++)
            {
                var a = transform.TransformPoint(points[i - 1]);
                var b = transform.TransformPoint(points[i]);
                float d = Vector3.Distance(a, b);
                if (left <= d && d > 0) return Vector3.Lerp(a, b, left / d);
                left -= d;
            }
            return transform.TransformPoint(points[points.Length - 1]);
        }

        private void OnDrawGizmosSelected()
        {
            Gizmos.color = isBridge ? new Color(1f, 0.6f, 0.1f) : new Color(0.9f, 0.9f, 0.9f);
            for (int i = 1; i < points.Length; i++) Gizmos.DrawLine(transform.TransformPoint(points[i - 1]), transform.TransformPoint(points[i]));
        }
    }
}
