// Conversion de l'espace canonique (WORLD_SPACE des contrats = glTF) vers l'espace de Unity.
//
//   canonique : main droite, +Y haut, mètres, Nord = −Z, Est = +X
//   Unity     : main gauche, +Y haut, mètres ; on choisit Nord = +Z (avant de Unity), Est = +X
//
// La conversion est la symétrie z -> −z (ARCHITECTURE.md §5 : « un axe horizontal inversé — le
// même que celui de l'importeur glTF utilisé pour les maillages » : les GLB sont lus par
// `Glb.cs`, avec exactement cette symétrie). Inverser Z plutôt que X garde l'Est à droite et le
// Nord devant dans la vue de dessus de Unity, et la façade des assets (−Z canonique) devient
// l'avant natif de Unity (+Z, `transform.forward`).
//
//   point / vecteur  (x, y, z)     -> (x, y, −z)
//   quaternion       (x, y, z, w)  -> (−x, −y, z, w)     (axe pseudo-vecteur : −M·axe, même angle)
//   échelle          (sx, sy, sz)  -> (sx, sy, sz)        (M·diag(s)·M = diag(s))
//   lacet            θ (sens trigonométrique vu du dessus, 0 = Nord) -> −θ (Unity : sens horaire)
//   triangles        ordre (a, b, c) -> (a, c, b)        (la symétrie retourne les faces)
//   UV des assets    (u, v) -> (u, −v)                    (origine glTF en haut, Unity en bas ;
//                                                         −v plutôt que 1 − v : les UV du blender-sdk
//                                                         sont en mètres et répétées, voir Glb.cs)

using System;

namespace Terraloom.Importer.Core
{
    /// <summary>Vecteur 3 flottants (indépendant de UnityEngine).</summary>
    public struct V3 : IEquatable<V3>
    {
        public float X, Y, Z;

        public V3(float x, float y, float z)
        {
            X = x;
            Y = y;
            Z = z;
        }

        public static V3 operator +(V3 a, V3 b) => new V3(a.X + b.X, a.Y + b.Y, a.Z + b.Z);
        public static V3 operator -(V3 a, V3 b) => new V3(a.X - b.X, a.Y - b.Y, a.Z - b.Z);
        public static V3 operator *(V3 a, float s) => new V3(a.X * s, a.Y * s, a.Z * s);
        public static V3 operator -(V3 a) => new V3(-a.X, -a.Y, -a.Z);

        public float Length => (float)Math.Sqrt((double)X * X + (double)Y * Y + (double)Z * Z);

        public V3 Normalized
        {
            get
            {
                float l = Length;
                return l > 0 ? new V3(X / l, Y / l, Z / l) : new V3(0, 0, 0);
            }
        }

        public static float Dot(V3 a, V3 b) => a.X * b.X + a.Y * b.Y + a.Z * b.Z;
        public static V3 Cross(V3 a, V3 b) => new V3(a.Y * b.Z - a.Z * b.Y, a.Z * b.X - a.X * b.Z, a.X * b.Y - a.Y * b.X);
        public static V3 Min(V3 a, V3 b) => new V3(Math.Min(a.X, b.X), Math.Min(a.Y, b.Y), Math.Min(a.Z, b.Z));
        public static V3 Max(V3 a, V3 b) => new V3(Math.Max(a.X, b.X), Math.Max(a.Y, b.Y), Math.Max(a.Z, b.Z));

        public bool Equals(V3 o) => X.Equals(o.X) && Y.Equals(o.Y) && Z.Equals(o.Z);
        public override bool Equals(object obj) => obj is V3 o && Equals(o);
        public override int GetHashCode() => X.GetHashCode() * 31 * 31 + Y.GetHashCode() * 31 + Z.GetHashCode();
        public override string ToString() => "(" + X + ", " + Y + ", " + Z + ")";

        public float[] ToArray() => new[] { X, Y, Z };
    }

    /// <summary>Quaternion [x, y, z, w] (indépendant de UnityEngine).</summary>
    public struct Q4
    {
        public float X, Y, Z, W;

        public Q4(float x, float y, float z, float w)
        {
            X = x;
            Y = y;
            Z = z;
            W = w;
        }

        public static readonly Q4 Identity = new Q4(0, 0, 0, 1);

        /// <summary>Quaternion normalisé ; l'identité si sa norme est nulle ou non finie.</summary>
        public Q4 Normalized
        {
            get
            {
                double n = Math.Sqrt((double)X * X + (double)Y * Y + (double)Z * Z + (double)W * W);
                if (!(n > 0) || double.IsInfinity(n)) return Identity;
                return new Q4((float)(X / n), (float)(Y / n), (float)(Z / n), (float)(W / n));
            }
        }

        /// <summary>Rotation d'un vecteur : v + 2w (q × v) + 2 q × (q × v).</summary>
        public V3 Rotate(V3 v)
        {
            var q = new V3(X, Y, Z);
            var t = V3.Cross(q, v) * 2f;
            return v + t * W + V3.Cross(q, t);
        }

        public float[] ToArray() => new[] { X, Y, Z, W };
    }

    public static class Space
    {
        /// <summary>Point ou vecteur canonique -> Unity.</summary>
        public static V3 Point(double x, double y, double z) => new V3((float)x, (float)y, (float)-z);

        public static V3 Point(V3 p) => new V3(p.X, p.Y, -p.Z);

        public static V3 Point(JsonValue tuple) => Point(tuple[0].AsNumber, tuple[1].AsNumber, tuple[2].AsNumber);

        /// <summary>Point (x, z) du plan canonique -> Unity, à la hauteur <paramref name="y"/>.</summary>
        public static V3 PlanePoint(double x, double z, double y) => new V3((float)x, (float)y, (float)-z);

        /// <summary>Quaternion canonique (normalisé ici) -> Unity.</summary>
        public static Q4 Rotation(float x, float y, float z, float w)
        {
            var n = new Q4(x, y, z, w).Normalized;
            return new Q4(-n.X, -n.Y, n.Z, n.W);
        }

        /// <summary>Lacet canonique (degrés, sens trigonométrique vu du dessus, 0 = Nord) -> lacet de Unity (Euler Y).</summary>
        public static double Yaw(double yawDeg) => -yawDeg;

        /// <summary>Quaternion de Unity d'un lacet de Unity (rotation autour de +Y, sens horaire vu du dessus).</summary>
        public static Q4 UnityYawQuaternion(double unityYawDeg)
        {
            double h = unityYawDeg * Math.PI / 360.0;
            return new Q4(0, (float)Math.Sin(h), 0, (float)Math.Cos(h));
        }

        /// <summary>Boîte canonique (min, max) -> boîte Unity (min, max) : Z inversé et réordonné.</summary>
        public static void Box(JsonValue aabb, out V3 min, out V3 max)
        {
            var a = Point(aabb["min"]);
            var b = Point(aabb["max"]);
            min = V3.Min(a, b);
            max = V3.Max(a, b);
        }
    }
}
