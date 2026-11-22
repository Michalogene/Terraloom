// Terrain du paquet -> grilles attendues par `TerrainData` de Unity.
//
// HAUTEURS. R16 little-endian, ligne 0 = bord NORD, colonne 0 = bord OUEST, valeur normalisée
// q / 65535 sur [minHeightM, maxHeightM] (même calcul que `decodeR16`). Unity range ses hauteurs
// en heights[y, x], y le long de +Z Unity (= vers le Nord, Space.cs) à partir de l'origine du
// terrain, posée au coin SUD-OUEST (−S/2, minHeightM, −S/2 en coordonnées Unity) :
//     heights[y, x] = q[(resolution − 1 − y) · resolution + x] / 65535
// La plage verticale de TerrainData.size.y vaut maxHeightM − minHeightM : la normalisation du
// paquet est reprise telle quelle. Unity exige un côté 2^n + 1 entre 33 et 4097 : sinon la grille
// est rééchantillonnée (bilinéaire, sommets alignés) avec l'avertissement `terrain.resampled`.
// Unity stocke ses hauteurs sur 15 bits (0..32766) : la précision effective est
// (max − min) / 32766, deux fois le pas du R16.
//
// MÉLANGE. Le texel (col, ligne) du paquet couvre la cellule [col/N, (col+1)/N] (convention de C3,
// centre en (col + ½)/N). Le shader de terrain de Unity place, lui, le CENTRE du texel j de son
// alphamap sur le bord du terrain : u_j = j / (M − 1) (TerrainSplatmapCommon :
// « (uv · (taille − 1) + ½) / taille »). L'alphamap est donc rééchantillonnée : la valeur en u_j
// est l'interpolation bilinéaire des poids du paquet en (u_j · N − ½), bornée au bord. Une
// combinaison convexe conserve la somme : chaque texel somme à 1 (poids toujours renormalisés ;
// un écart de plus de 1 à 255 est signalé, `terrain.splat_renormalized`).

using System;

namespace Terraloom.Importer.Core
{
    public static class TerrainGrid
    {
        /// <summary>Vrai si <paramref name="n"/> est une résolution de carte de hauteur acceptée par Unity.</summary>
        public static bool IsUnityHeightmapResolution(int n)
        {
            if (n < TerraloomConstants.UnityMinHeightmapResolution || n > TerraloomConstants.UnityMaxHeightmapResolution) return false;
            int m = n - 1;
            return (m & (m - 1)) == 0;
        }

        /// <summary>Plus petite résolution valide pour Unity au moins égale à <paramref name="n"/> (plafonnée à 4097).</summary>
        public static int UnityHeightmapResolutionFor(int n)
        {
            int r = TerraloomConstants.UnityMinHeightmapResolution;
            while (r < n && r < TerraloomConstants.UnityMaxHeightmapResolution) r = (r - 1) * 2 + 1;
            return r;
        }

        /// <summary>Plus petite puissance de deux dans [16, 4096] au moins égale à <paramref name="n"/>.</summary>
        public static int UnityAlphamapResolutionFor(int n)
        {
            int r = TerraloomConstants.UnityMinAlphamapResolution;
            while (r < n && r < TerraloomConstants.UnityMaxAlphamapResolution) r *= 2;
            return r;
        }

        public static bool IsPowerOfTwo(int n) => n > 0 && (n & (n - 1)) == 0;

        /// <summary>Valeurs R16 du paquet (q[ligne · res + col], ligne 0 = Nord).</summary>
        public static ushort[] DecodeR16(byte[] bytes, int resolution)
        {
            long count = (long)resolution * resolution;
            if (bytes.Length != count * 2) throw new TerraloomImportException("package.bad_buffer", "carte de hauteur de " + bytes.Length + " octets, " + count * 2 + " attendus (" + resolution + "² × 2)", "terrain.heightmap");
            var q = new ushort[count];
            for (long i = 0; i < count; i++) q[i] = Bytes.U16LE(bytes, (int)(i * 2));
            return q;
        }

        /// <summary>Hauteur en mètres d'une valeur R16, comme `decodeR16` : min + q × (max − min) / 65535.</summary>
        public static double Meters(ushort q, double minHeightM, double maxHeightM) => minHeightM + q * (maxHeightM - minHeightM) / TerraloomConstants.R16Max;

        /// <summary>
        /// Grille normalisée [0, 1] au format de <c>TerrainData.SetHeights</c> (heights[y, x], y vers le
        /// Nord), rééchantillonnée en <paramref name="unityResolution"/> si besoin.
        /// </summary>
        public static float[,] UnityHeights(ushort[] q, int resolution, int unityResolution)
        {
            var h = new float[unityResolution, unityResolution];
            if (unityResolution == resolution)
            {
                for (int y = 0; y < resolution; y++)
                {
                    int row = (resolution - 1 - y) * resolution;
                    for (int x = 0; x < resolution; x++) h[y, x] = q[row + x] / (float)TerraloomConstants.R16Max;
                }
                return h;
            }
            double scale = (resolution - 1) / (double)(unityResolution - 1);
            for (int y = 0; y < unityResolution; y++)
            {
                double rowF = (resolution - 1) - y * scale; // ligne du paquet (0 = Nord)
                for (int x = 0; x < unityResolution; x++)
                {
                    double colF = x * scale;
                    h[y, x] = (float)(Bilinear(q, resolution, colF, rowF) / TerraloomConstants.R16Max);
                }
            }
            return h;
        }

        private static double Bilinear(ushort[] q, int n, double col, double row)
        {
            col = Math.Max(0, Math.Min(n - 1, col));
            row = Math.Max(0, Math.Min(n - 1, row));
            int c0 = Math.Min((int)Math.Floor(col), n - 2), r0 = Math.Min((int)Math.Floor(row), n - 2);
            double fc = col - c0, fr = row - r0;
            double a = q[r0 * n + c0], b = q[r0 * n + c0 + 1], c = q[(r0 + 1) * n + c0], d = q[(r0 + 1) * n + c0 + 1];
            return (a * (1 - fc) + b * fc) * (1 - fr) + (c * (1 - fc) + d * fc) * fr;
        }

        /// <summary>
        /// Poids du paquet, splat[(ligne · N + col) · L + k] (0..255, ligne 0 = Nord), à partir des
        /// images RVBA des cartes de mélange (canal c de l'image i = couche layerIndices[c]).
        /// </summary>
        public static byte[] CombineSplat(PngImage[] images, int[][] layerIndices, int splatResolution, int layerCount)
        {
            int n = splatResolution;
            var splat = new byte[(long)n * n * layerCount];
            for (int i = 0; i < images.Length; i++)
            {
                var img = images[i];
                if (img.Width != n || img.Height != n)
                    throw new TerraloomImportException("package.bad_buffer", "carte de mélange " + i + " de " + img.Width + " × " + img.Height + " px, " + n + " × " + n + " attendus", "terrain.splatmaps[" + i + "]");
                var idx = layerIndices[i];
                for (int p = 0; p < n * n; p++)
                    for (int c = 0; c < idx.Length; c++) splat[(long)p * layerCount + idx[c]] = img.Rgba[p * 4 + c];
            }
            return splat;
        }

        /// <summary>
        /// Alphamap Unity [y, x, couche] de côté <paramref name="m"/> (y vers le Nord), depuis les poids du
        /// paquet, toujours renormalisés. <paramref name="renormalized"/> compte les texels du paquet dont la
        /// somme s'écarte de 255 de plus de 1 (tolérance d'arrondi du solveur, jalon C3).
        /// </summary>
        public static float[,,] UnityAlphamap(byte[] splat, int n, int layerCount, int m, out int renormalized)
        {
            renormalized = 0;
            for (int p = 0; p < n * n; p++)
            {
                int sum = 0;
                for (int k = 0; k < layerCount; k++) sum += splat[(long)p * layerCount + k];
                if (Math.Abs(sum - 255) > 1) renormalized++;
            }
            var a = new float[m, m, layerCount];
            var w = new double[layerCount];
            for (int y = 0; y < m; y++)
            {
                double v = m == 1 ? 0.5 : y / (double)(m - 1);
                double rowF = (1 - v) * n - 0.5;
                for (int x = 0; x < m; x++)
                {
                    double u = m == 1 ? 0.5 : x / (double)(m - 1);
                    double colF = u * n - 0.5;
                    SampleWeights(splat, n, layerCount, colF, rowF, w);
                    double total = 0;
                    for (int k = 0; k < layerCount; k++) total += w[k];
                    if (total <= 0)
                    {
                        a[y, x, 0] = 1;
                        continue;
                    }
                    for (int k = 0; k < layerCount; k++) a[y, x, k] = (float)(w[k] / total);
                }
            }
            return a;
        }

        private static void SampleWeights(byte[] splat, int n, int layers, double col, double row, double[] w)
        {
            col = Math.Max(0, Math.Min(n - 1, col));
            row = Math.Max(0, Math.Min(n - 1, row));
            int c0 = Math.Min((int)Math.Floor(col), Math.Max(0, n - 2)), r0 = Math.Min((int)Math.Floor(row), Math.Max(0, n - 2));
            int c1 = Math.Min(c0 + 1, n - 1), r1 = Math.Min(r0 + 1, n - 1);
            double fc = col - c0, fr = row - r0;
            for (int k = 0; k < layers; k++)
            {
                double a = Norm(splat, ((long)r0 * n + c0) * layers, layers, k);
                double b = Norm(splat, ((long)r0 * n + c1) * layers, layers, k);
                double c = Norm(splat, ((long)r1 * n + c0) * layers, layers, k);
                double d = Norm(splat, ((long)r1 * n + c1) * layers, layers, k);
                w[k] = (a * (1 - fc) + b * fc) * (1 - fr) + (c * (1 - fc) + d * fc) * fr;
            }
        }

        /// <summary>Poids de la couche k d'un texel, rapporté à la somme du texel (couche 0 si la somme est nulle).</summary>
        private static double Norm(byte[] splat, long o, int layers, int k)
        {
            int sum = 0;
            for (int j = 0; j < layers; j++) sum += splat[o + j];
            if (sum == 0) return k == 0 ? 1 : 0;
            return splat[o + k] / (double)sum;
        }

        /// <summary>
        /// Décalage de répétition d'une couche de sol (TerrainLayer.tileOffset) pour que la texture
        /// tombe au même endroit que dans le paquet (et que l'importeur Godot) : UV = (x, z) / tilingM
        /// en coordonnées canoniques, ligne 0 de l'image au Nord de chaque carreau. Le terrain Unity
        /// commence en −S/2 : décalage −S/2 modulo tilingM sur les deux axes.
        /// </summary>
        public static double TileOffset(double sizeM, double tilingM)
        {
            double o = (-sizeM / 2) % tilingM;
            if (o < 0) o += tilingM;
            return o;
        }
    }
}
