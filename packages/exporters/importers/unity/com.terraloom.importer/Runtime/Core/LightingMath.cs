// `LightingRig` (unités physiques) -> grandeurs de Unity, calculées sans UnityEngine.
//
// Deux modes (option eclairage/unites_physiques) :
//  - CLASSIQUE (Built-in, URP ; défaut hors HDRP) : l'exposition est « cuite » dans les
//    intensités. Avec la normalisation standard N = 1 / (1,2 · 2^EV100), un éclairement E (lux)
//    sur une surface lambertienne d'albédo ρ donne la valeur de pixel ρ · N · E / π. Unity rend
//    une lumière directionnelle d'intensité I comme ρ · I · cos θ (le 1/π de Lambert est compensé
//    par le moteur) : intensité du soleil = N · E / π. Lumière locale de flux Φ (lm) :
//    intensité lumineuse I_v = Φ / 4π cd (point) ou Φ / (2π (1 − cos(θ/2))) cd (projecteur, flux
//    concentré dans le cône) ; à la distance d l'éclairement est I_v / d², d'où l'intensité Unity
//    N · I_v / π (atténuation en 1/d² de l'URP ; l'atténuation du Built-in n'est pas physique).
//    Lumière ambiante (mode Trilight) : un ciel uniforme d'éclairement E_ciel a une luminance
//    E_ciel / π ; valeur de pixel ρ · N · E_ciel / π, la couleur ambiante de Unity étant
//    multipliée par l'albédo : couleur ambiante (luminance) A = N · E_ciel / π.
//  - PHYSIQUE (HDRP) : lux, lumens et kelvins recopiés ; exposition fixe EV100 par un Volume.
//
// Les couleurs du contrat sont LINÉAIRES ; Unity attend des couleurs sRGB dans Material.SetColor,
// Light.color et RenderSettings (linéarisées par le moteur en espace linéaire) : conversion
// explicite par la courbe sRGB exacte (Mathf.LinearToGammaSpace).

using System;

namespace Terraloom.Importer.Core
{
    public static class LightingMath
    {
        /// <summary>Normalisation d'exposition N = 1 / (1,2 · 2^EV100) (valeur de pixel par nit).</summary>
        public static double ExposureNorm(double ev100) => 1.0 / (1.2 * Math.Pow(2.0, ev100));

        /// <summary>Intensité Unity (mode classique) d'un éclairement de <paramref name="lux"/> lux.</summary>
        public static double ClassicIntensity(double lux, double ev100) => ExposureNorm(ev100) * lux / Math.PI;

        /// <summary>Intensité lumineuse (cd) d'une source de <paramref name="lumens"/> lm (cône complet <paramref name="spotAngleDeg"/> si projecteur).</summary>
        public static double Candela(double lumens, string type, double? spotAngleDeg)
        {
            if (type == "spot" && spotAngleDeg.HasValue)
            {
                double half = spotAngleDeg.Value * Math.PI / 360.0;
                return lumens / (2 * Math.PI * (1 - Math.Cos(half)));
            }
            return lumens / (4 * Math.PI);
        }

        /// <summary>Courbe de transfert sRGB (linéaire -> encodé), exacte.</summary>
        public static double LinearToSrgb(double c)
        {
            if (c <= 0) return 0;
            return c < 0.0031308 ? c * 12.92 : 1.055 * Math.Pow(c, 1 / 2.4) - 0.055;
        }

        public static double SrgbToLinear(double c)
        {
            if (c <= 0) return 0;
            return c <= 0.04045 ? c / 12.92 : Math.Pow((c + 0.055) / 1.055, 2.4);
        }

        public static float[] Srgb(double[] linear)
        {
            return new[] { (float)LinearToSrgb(linear[0]), (float)LinearToSrgb(linear[1]), (float)LinearToSrgb(linear[2]) };
        }

        public static double Luminance(double[] c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

        /// <summary>
        /// Couleurs LINÉAIRES (et non bornées) de la lumière ambiante Trilight : ciel (zénith), équateur
        /// (horizon) et sol, de luminance A = N · E_ciel / π pour le ciel et l'équateur ; le sol renvoie
        /// la lumière reçue (soleil sur l'horizontale + ciel) multipliée par l'albédo du sol.
        /// </summary>
        public static void TrilightColors(LightingDef l, out double[] sky, out double[] equator, out double[] ground, out double ambient)
        {
            double n = ExposureNorm(l.Ev100);
            ambient = n * l.SkyLux / Math.PI;
            sky = Scaled(l.ZenithColor, ambient);
            equator = Scaled(l.HorizonColor, ambient);
            double sunOnGround = l.SunLux * Math.Max(0, Math.Sin(l.SunElevationDeg * Math.PI / 180));
            double groundLum = n * (sunOnGround + l.SkyLux) / Math.PI;
            ground = new[] { l.GroundAlbedo[0] * groundLum, l.GroundAlbedo[1] * groundLum, l.GroundAlbedo[2] * groundLum };
        }

        /// <summary>Couleur de même chromaticité que <paramref name="color"/> et de luminance <paramref name="lum"/> (gris si la couleur est noire).</summary>
        public static double[] Scaled(double[] color, double lum)
        {
            double y = Luminance(color);
            if (!(y > 1e-9)) return new[] { lum, lum, lum };
            return new[] { color[0] * lum / y, color[1] * lum / y, color[2] * lum / y };
        }

        /// <summary>
        /// Couleur sRGB et multiplicateur d'une couleur LINÉAIRE non bornée (composantes &gt; 1
        /// possibles) : RenderSettings.ambient*Color est en sRGB sur [0, 1] et Unity ne prévoit pas
        /// de multiplicateur pour le mode Trilight ; on garde la teinte et on reporte l'excès dans
        /// <paramref name="intensity"/> (à appliquer à <c>RenderSettings.ambientIntensity</c>, qui
        /// ne vaut que pour le mode Skybox : en Trilight l'excès est perdu et signalé).
        /// </summary>
        public static float[] SrgbClamped(double[] linear, out double overflow)
        {
            double max = Math.Max(linear[0], Math.Max(linear[1], linear[2]));
            overflow = max > 1 ? max : 1;
            return new[] { (float)LinearToSrgb(linear[0] / overflow), (float)LinearToSrgb(linear[1] / overflow), (float)LinearToSrgb(linear[2] / overflow) };
        }

        /// <summary>
        /// Exposition du ciel procédural de Unity (Skybox/Procedural, propriété _Exposure) : 1,3 par
        /// défaut pour un ciel de jour dont la luminance affichée vaut environ 0,25 (estimation). On
        /// la rapporte à la luminance ambiante A du paquet pour garder le ciel cohérent avec
        /// l'éclairage. Valeur bornée à [0, 8].
        /// </summary>
        public static double ProceduralSkyExposure(double ambient) => Math.Max(0, Math.Min(8, 1.3 * ambient / 0.25));

        /// <summary>Épaisseur d'atmosphère de Skybox/Procedural (1 = ciel clair) d'après la turbidité (1..12).</summary>
        public static double AtmosphereThickness(double turbidity) => Math.Max(0.2, Math.Min(5, 0.4 + 0.2 * turbidity));

        /// <summary>Taille du disque solaire de Skybox/Procedural (0,04 par défaut, ≈ 0,53° de diamètre apparent agrandi).</summary>
        public static double ProceduralSunSize(double angularDiameterDeg) => Math.Max(0.005, Math.Min(0.2, 0.04 * angularDiameterDeg / 0.53));

        /// <summary>Direction de la lumière du soleil (sens des rayons) dans l'espace de Unity : −direction convertie.</summary>
        public static V3 SunForward(double[] directionToSun)
        {
            return -Space.Point(directionToSun[0], directionToSun[1], directionToSun[2]).Normalized;
        }

        /// <summary>Vecteur « haut » pour Quaternion.LookRotation(avant, haut) (évite l'alignement avec l'avant).</summary>
        public static V3 LookUp(V3 forward) => Math.Abs(forward.Y) < 0.999f ? new V3(0, 1, 0) : new V3(0, 0, 1);

        /// <summary>
        /// Quaternion de Unity dont l'axe +Z (avant des lumières et des caméras) pointe vers
        /// <paramref name="forward"/> (même résultat que Quaternion.LookRotation(forward, LookUp(forward))).
        /// </summary>
        public static Q4 LookRotation(V3 forward)
        {
            var f = forward.Normalized;
            var up = LookUp(f);
            var r = V3.Cross(up, f).Normalized; // main gauche : droite = haut × avant
            var u = V3.Cross(f, r);
            // Colonnes (r, u, f) -> quaternion.
            double m00 = r.X, m01 = u.X, m02 = f.X, m10 = r.Y, m11 = u.Y, m12 = f.Y, m20 = r.Z, m21 = u.Z, m22 = f.Z;
            double trace = m00 + m11 + m22;
            double x, y, z, w;
            if (trace > 0)
            {
                double s = Math.Sqrt(trace + 1) * 2;
                w = 0.25 * s;
                x = (m21 - m12) / s;
                y = (m02 - m20) / s;
                z = (m10 - m01) / s;
            }
            else if (m00 > m11 && m00 > m22)
            {
                double s = Math.Sqrt(1 + m00 - m11 - m22) * 2;
                w = (m21 - m12) / s;
                x = 0.25 * s;
                y = (m01 + m10) / s;
                z = (m02 + m20) / s;
            }
            else if (m11 > m22)
            {
                double s = Math.Sqrt(1 + m11 - m00 - m22) * 2;
                w = (m02 - m20) / s;
                x = (m01 + m10) / s;
                y = 0.25 * s;
                z = (m12 + m21) / s;
            }
            else
            {
                double s = Math.Sqrt(1 + m22 - m00 - m11) * 2;
                w = (m10 - m01) / s;
                x = (m02 + m20) / s;
                y = (m12 + m21) / s;
                z = 0.25 * s;
            }
            return new Q4((float)x, (float)y, (float)z, (float)w).Normalized;
        }

        /// <summary>Tonemapper Unity (URP / HDRP : None, Neutral, ACES ; HDRP récent : AgX) le plus proche.</summary>
        public static string UnityTonemapper(string tonemapper, bool agxAvailable)
        {
            switch (tonemapper)
            {
                case "aces": return "ACES";
                case "neutral": return "Neutral";
                default: return agxAvailable ? "AgX" : "ACES";
            }
        }
    }
}
