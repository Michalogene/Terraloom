// Décodeur PNG (ISO/IEC 15948) en C# pur : cartes de mélange du terrain et textures PBR.
//
// Pourquoi pas Texture2D.LoadImage : les poids des cartes de mélange doivent arriver À L'OCTET
// (aucune correction gamma, aucune prémultiplication, aucune compression), et le cœur de
// l'importeur se teste sans Unity. Pris en charge : profondeurs 1, 2, 4, 8 et 16 bits, gris,
// gris + alpha, RVB, RVBA, palette (+ tRNS), entrelacement Adam7, CRC-32 de chaque bloc et
// Adler-32 du flux zlib contrôlés. Sortie : RVBA 8 bits, lignes de HAUT en BAS (ordre du fichier) ;
// 16 bits -> octet de poids fort. Blocs auxiliaires (gAMA, sRGB, iCCP…) ignorés : un poids reste
// un poids, une couleur de base est interprétée comme sRGB (convention des contrats).

using System;
using System.IO;
using System.IO.Compression;

namespace Terraloom.Importer.Core
{
    public sealed class PngImage
    {
        public int Width, Height;
        /// <summary>RVBA 8 bits, ligne 0 = haut de l'image.</summary>
        public byte[] Rgba;
        /// <summary>Nombre de canaux d'origine (1 gris, 2 gris + alpha, 3 RVB, 4 RVBA ; palette : 3 ou 4).</summary>
        public int SourceChannels;
    }

    public static class Png
    {
        private static readonly byte[] Signature = { 137, 80, 78, 71, 13, 10, 26, 10 };
        /// <summary>Côté maximal accepté (le format permet 2^31 − 1 : on refuse les bombes mémoire).</summary>
        public const int MaxSide = 32768;
        public const long MaxPixels = 1L << 28;

        private static TerraloomImportException Bad(string message) => new TerraloomImportException("png.invalid", "PNG invalide : " + message);

        public static bool LooksLikePng(byte[] data)
        {
            if (data == null || data.Length < 8) return false;
            for (int i = 0; i < 8; i++)
                if (data[i] != Signature[i]) return false;
            return true;
        }

        public static PngImage Decode(byte[] data)
        {
            if (!LooksLikePng(data)) throw Bad("signature absente");
            int o = 8;
            int width = 0, height = 0, depth = 0, colorType = -1, interlace = 0;
            byte[] palette = null;
            byte[] trns = null;
            var idat = new MemoryStream();
            bool seenHeader = false, seenEnd = false;
            while (o + 12 <= data.Length)
            {
                uint len = Bytes.U32BE(data, o);
                if (len > int.MaxValue || o + 12L + len > data.Length) throw Bad("bloc tronqué");
                int n = (int)len;
                string type = new string(new[] { (char)data[o + 4], (char)data[o + 5], (char)data[o + 6], (char)data[o + 7] });
                uint crc = Bytes.U32BE(data, o + 8 + n);
                if (Crc32.Compute(data, o + 4, n + 4) != crc) throw Bad("CRC-32 incorrect (bloc " + type + ")");
                int body = o + 8;
                if (!seenHeader && type != "IHDR") throw Bad("IHDR attendu en premier");
                switch (type)
                {
                    case "IHDR":
                        if (seenHeader || n != 13) throw Bad("IHDR invalide");
                        seenHeader = true;
                        width = (int)Math.Min(Bytes.U32BE(data, body), int.MaxValue);
                        height = (int)Math.Min(Bytes.U32BE(data, body + 4), int.MaxValue);
                        depth = data[body + 8];
                        colorType = data[body + 9];
                        if (data[body + 10] != 0 || data[body + 11] != 0) throw Bad("méthode de compression ou de filtrage inconnue");
                        interlace = data[body + 12];
                        if (interlace > 1) throw Bad("entrelacement inconnu");
                        break;
                    case "PLTE":
                        if (n % 3 != 0 || n == 0 || n > 768) throw Bad("palette invalide");
                        palette = Bytes.Slice(data, body, n);
                        break;
                    case "tRNS":
                        trns = Bytes.Slice(data, body, n);
                        break;
                    case "IDAT":
                        idat.Write(data, body, n);
                        break;
                    case "IEND":
                        seenEnd = true;
                        break;
                    default:
                        // Bloc critique inconnu (première lettre majuscule) : refusé ; auxiliaire : ignoré.
                        if (type[0] >= 'A' && type[0] <= 'Z') throw Bad("bloc critique inconnu « " + type + " »");
                        break;
                }
                o += 12 + n;
                if (seenEnd) break;
            }
            if (!seenHeader || !seenEnd) throw Bad("IHDR ou IEND absent");
            if (width <= 0 || height <= 0 || width > MaxSide || height > MaxSide || (long)width * height > MaxPixels) throw Bad("dimensions " + width + " × " + height + " refusées");
            int channels;
            switch (colorType)
            {
                case 0: channels = 1; if (depth != 1 && depth != 2 && depth != 4 && depth != 8 && depth != 16) throw Bad("profondeur " + depth + " invalide pour le gris"); break;
                case 2: channels = 3; if (depth != 8 && depth != 16) throw Bad("profondeur invalide pour le RVB"); break;
                case 3: channels = 1; if (depth != 1 && depth != 2 && depth != 4 && depth != 8) throw Bad("profondeur invalide pour une palette"); if (palette == null) throw Bad("palette absente"); break;
                case 4: channels = 2; if (depth != 8 && depth != 16) throw Bad("profondeur invalide pour gris + alpha"); break;
                case 6: channels = 4; if (depth != 8 && depth != 16) throw Bad("profondeur invalide pour le RVBA"); break;
                default: throw Bad("type de couleur " + colorType + " inconnu");
            }
            byte[] raw = Inflate(idat.ToArray());
            var img = new PngImage { Width = width, Height = height, Rgba = new byte[width * height * 4] }; // ≤ 2^30 octets (MaxPixels)
            img.SourceChannels = colorType == 3 ? (trns != null ? 4 : 3) : channels;
            int bpp = Math.Max(1, channels * depth / 8);
            int consumed = 0;
            if (interlace == 0)
            {
                consumed = DecodePass(raw, 0, width, height, channels, depth, bpp, img, colorType, palette, trns, 0, 0, 1, 1);
            }
            else
            {
                int[] x0 = { 0, 4, 0, 2, 0, 1, 0 }, y0 = { 0, 0, 4, 0, 2, 0, 1 }, dx = { 8, 8, 4, 4, 2, 2, 1 }, dy = { 8, 8, 8, 4, 4, 2, 2 };
                for (int pass = 0; pass < 7; pass++)
                {
                    int pw = (width - x0[pass] + dx[pass] - 1) / dx[pass];
                    int ph = (height - y0[pass] + dy[pass] - 1) / dy[pass];
                    if (pw <= 0 || ph <= 0) continue;
                    consumed += DecodePass(raw, consumed, pw, ph, channels, depth, bpp, img, colorType, palette, trns, x0[pass], y0[pass], dx[pass], dy[pass]);
                }
            }
            if (consumed != raw.Length) throw Bad("données d'image de " + raw.Length + " octets, " + consumed + " attendus");
            return img;
        }

        /// <summary>Décompresse un flux zlib (en-tête, deflate, Adler-32 contrôlé).</summary>
        private static byte[] Inflate(byte[] z)
        {
            if (z.Length < 6) throw Bad("flux zlib vide");
            if ((z[0] & 0x0F) != 8 || ((z[0] << 8) | z[1]) % 31 != 0) throw Bad("en-tête zlib invalide");
            if ((z[1] & 0x20) != 0) throw Bad("dictionnaire zlib prédéfini non pris en charge");
            byte[] result;
            try
            {
                using (var input = new MemoryStream(z, 2, z.Length - 6, false))
                using (var inflate = new DeflateStream(input, CompressionMode.Decompress))
                using (var output = new MemoryStream())
                {
                    inflate.CopyTo(output);
                    result = output.ToArray();
                }
            }
            catch (InvalidDataException e)
            {
                throw new TerraloomImportException("png.invalid", "PNG invalide : flux deflate corrompu (" + e.Message + ")", "", e);
            }
            uint expected = Bytes.U32BE(z, z.Length - 4);
            uint a = 1, b = 0;
            foreach (byte x in result)
            {
                a = (a + x) % 65521;
                b = (b + a) % 65521;
            }
            if (((b << 16) | a) != expected) throw Bad("Adler-32 incorrect");
            return result;
        }

        private static int DecodePass(byte[] raw, int start, int w, int h, int channels, int depth, int bpp, PngImage img, int colorType, byte[] palette, byte[] trns, int ox, int oy, int sx, int sy)
        {
            long strideLong = ((long)w * channels * depth + 7) / 8;
            if (strideLong > int.MaxValue) throw Bad("ligne trop longue");
            int stride = (int)strideLong;
            long need = (long)(stride + 1) * h;
            if (start + need > raw.Length) throw Bad("données d'image tronquées");
            var prev = new byte[stride];
            var cur = new byte[stride];
            int o = start;
            for (int y = 0; y < h; y++)
            {
                int filter = raw[o++];
                Buffer.BlockCopy(raw, o, cur, 0, stride);
                o += stride;
                Unfilter(filter, cur, prev, bpp);
                int ty = oy + y * sy;
                for (int x = 0; x < w; x++)
                {
                    int tx = ox + x * sx;
                    int d = (ty * img.Width + tx) * 4;
                    WritePixel(cur, x, channels, depth, colorType, palette, trns, img.Rgba, d);
                }
                var t = prev;
                prev = cur;
                cur = t;
            }
            return (int)need;
        }

        private static void Unfilter(int filter, byte[] cur, byte[] prev, int bpp)
        {
            int n = cur.Length;
            switch (filter)
            {
                case 0:
                    return;
                case 1:
                    for (int i = bpp; i < n; i++) cur[i] = (byte)(cur[i] + cur[i - bpp]);
                    return;
                case 2:
                    for (int i = 0; i < n; i++) cur[i] = (byte)(cur[i] + prev[i]);
                    return;
                case 3:
                    for (int i = 0; i < n; i++) cur[i] = (byte)(cur[i] + (((i >= bpp ? cur[i - bpp] : 0) + prev[i]) >> 1));
                    return;
                case 4:
                    for (int i = 0; i < n; i++)
                    {
                        int a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
                        int p = a + b - c, pa = Math.Abs(p - a), pb = Math.Abs(p - b), pc = Math.Abs(p - c);
                        cur[i] = (byte)(cur[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c));
                    }
                    return;
                default:
                    throw Bad("filtre de ligne " + filter + " inconnu");
            }
        }

        /// <summary>Échantillon <paramref name="index"/> d'une ligne, ramené sur 8 bits (16 bits : octet fort ; &lt; 8 bits : mis à l'échelle).</summary>
        private static int Sample(byte[] line, int index, int depth, out int rawValue)
        {
            switch (depth)
            {
                case 16:
                    rawValue = (line[index * 2] << 8) | line[index * 2 + 1];
                    return line[index * 2];
                case 8:
                    rawValue = line[index];
                    return line[index];
                default:
                    {
                        int perByte = 8 / depth;
                        int b = line[index / perByte];
                        int shift = 8 - depth * (index % perByte + 1);
                        int v = (b >> shift) & ((1 << depth) - 1);
                        rawValue = v;
                        return v * 255 / ((1 << depth) - 1);
                    }
            }
        }

        private static void WritePixel(byte[] line, int x, int channels, int depth, int colorType, byte[] palette, byte[] trns, byte[] dst, int d)
        {
            int raw;
            switch (colorType)
            {
                case 0:
                    {
                        int g = Sample(line, x, depth, out raw);
                        dst[d] = dst[d + 1] = dst[d + 2] = (byte)g;
                        dst[d + 3] = (byte)(trns != null && trns.Length >= 2 && raw == ((trns[0] << 8) | trns[1]) ? 0 : 255);
                        return;
                    }
                case 2:
                    {
                        int r = Sample(line, x * 3, depth, out int rr), g = Sample(line, x * 3 + 1, depth, out int rg), b = Sample(line, x * 3 + 2, depth, out int rb);
                        dst[d] = (byte)r;
                        dst[d + 1] = (byte)g;
                        dst[d + 2] = (byte)b;
                        bool transparent = trns != null && trns.Length >= 6 && rr == ((trns[0] << 8) | trns[1]) && rg == ((trns[2] << 8) | trns[3]) && rb == ((trns[4] << 8) | trns[5]);
                        dst[d + 3] = (byte)(transparent ? 0 : 255);
                        return;
                    }
                case 3:
                    {
                        Sample(line, x, depth, out raw);
                        if (raw * 3 + 2 >= palette.Length) throw Bad("indice de palette " + raw + " hors de la palette");
                        dst[d] = palette[raw * 3];
                        dst[d + 1] = palette[raw * 3 + 1];
                        dst[d + 2] = palette[raw * 3 + 2];
                        dst[d + 3] = trns != null && raw < trns.Length ? trns[raw] : (byte)255;
                        return;
                    }
                case 4:
                    {
                        int g = Sample(line, x * 2, depth, out raw), a = Sample(line, x * 2 + 1, depth, out raw);
                        dst[d] = dst[d + 1] = dst[d + 2] = (byte)g;
                        dst[d + 3] = (byte)a;
                        return;
                    }
                default:
                    {
                        for (int c = 0; c < 4; c++) dst[d + c] = (byte)Sample(line, x * 4 + c, depth, out raw);
                        return;
                    }
            }
        }

        /// <summary>
        /// Copie RVBA avec les lignes inversées : ligne 0 = BAS de l'image, l'ordre attendu par
        /// <c>Texture2D.SetPixelData</c> / <c>LoadRawTextureData</c> de Unity.
        /// </summary>
        public static byte[] RowsBottomUp(byte[] rgba, int width, int height)
        {
            var r = new byte[rgba.Length];
            int stride = width * 4;
            for (int y = 0; y < height; y++) Buffer.BlockCopy(rgba, y * stride, r, (height - 1 - y) * stride, stride);
            return r;
        }
    }
}
