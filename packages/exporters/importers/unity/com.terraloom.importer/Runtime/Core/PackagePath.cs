// Règles de chemins, URL et empreintes communes à toutes les lectures du paquet.
// Mêmes règles que `unsafePathReason` / `isAbsoluteUrl` de packages/exporters/src/bytes.ts.

using System;
using System.Security.Cryptography;
using System.Text;

namespace Terraloom.Importer.Core
{
    public static class PackagePath
    {
        private const string ForbiddenChars = "\\:*?\"<>|";

        /// <summary>
        /// Raison du refus d'un chemin relatif du paquet, ou <c>null</c> s'il est sûr. Sûr = relatif,
        /// séparateur « / », aucun segment vide, « . » ou « .. », aucun caractère interdit sous
        /// Windows ou de contrôle, aucun segment terminé par un point ou une espace, 1024 caractères au plus.
        /// </summary>
        public static string UnsafeReason(string path)
        {
            if (string.IsNullOrEmpty(path)) return "chemin vide";
            if (path.Length > 1024) return "chemin de plus de 1024 caractères";
            if (path[0] == '/') return "chemin absolu";
            foreach (char c in path)
            {
                if (c < 0x20 || c == 0x7f || ForbiddenChars.IndexOf(c) >= 0) return "caractère interdit (\\ : * ? \" < > | ou caractère de contrôle)";
            }
            foreach (var segment in path.Split('/'))
            {
                if (segment.Length == 0) return "segment vide";
                if (segment == "." || segment == "..") return "segment « " + segment + " »";
                char last = segment[segment.Length - 1];
                if (last == '.' || last == ' ') return "segment terminé par un point ou une espace";
            }
            return null;
        }

        /// <summary>Vrai pour une URL absolue (schéma d'au moins deux caractères : « C: » n'en est pas une).</summary>
        public static bool IsAbsoluteUrl(string uri)
        {
            if (string.IsNullOrEmpty(uri)) return false;
            int colon = uri.IndexOf(':');
            if (colon < 2) return false;
            for (int i = 0; i < colon; i++)
            {
                char c = uri[i];
                bool letter = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
                if (i == 0 && !letter) return false;
                if (!(letter || (c >= '0' && c <= '9') || c == '+' || c == '.' || c == '-')) return false;
            }
            return true;
        }

        /// <summary>Extension (minuscules, sans point) du dernier segment d'une URI, requête et fragment ôtés.</summary>
        public static string Extension(string uri)
        {
            if (string.IsNullOrEmpty(uri)) return null;
            int cut = uri.IndexOfAny(new[] { '?', '#' });
            string clean = cut >= 0 ? uri.Substring(0, cut) : uri;
            string last = clean.Substring(clean.LastIndexOf('/') + 1);
            int dot = last.LastIndexOf('.');
            if (dot <= 0 || dot == last.Length - 1) return null;
            string ext = last.Substring(dot + 1).ToLowerInvariant();
            if (ext.Length > 8) return null;
            foreach (char c in ext)
                if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'))) return null;
            return ext;
        }

        /// <summary>Vrai si <paramref name="s"/> est un SHA-256 hexadécimal minuscule.</summary>
        public static bool IsSha256(string s)
        {
            if (s == null || s.Length != 64) return false;
            foreach (char c in s)
                if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
            return true;
        }

        /// <summary>SHA-256 hexadécimal (minuscules).</summary>
        public static string Sha256Hex(byte[] data)
        {
            using (var sha = SHA256.Create())
            {
                return Hex(sha.ComputeHash(data ?? Array.Empty<byte>()));
            }
        }

        public static string Sha256Hex(string text) => Sha256Hex(Encoding.UTF8.GetBytes(text));

        public static string Hex(byte[] bytes)
        {
            var sb = new StringBuilder(bytes.Length * 2);
            foreach (byte b in bytes) sb.Append("0123456789abcdef"[b >> 4]).Append("0123456789abcdef"[b & 15]);
            return sb.ToString();
        }

        /// <summary>Nom de nœud lisible tiré d'un identifiant (« . » et « / » remplacés par « _ »).</summary>
        public static string NodeName(string id)
        {
            return (id ?? "").Replace('.', '_').Replace('/', '_');
        }

        /// <summary>Étiquette d'un indice de chunk (négatif écrit « m3 », comme les tampons du paquet).</summary>
        public static string ChunkLabel(int n)
        {
            return n < 0 ? "m" + (-(long)n).ToString(System.Globalization.CultureInfo.InvariantCulture) : n.ToString(System.Globalization.CultureInfo.InvariantCulture);
        }
    }

    /// <summary>CRC-32 (polynôme 0xEDB88320) du zip et du PNG.</summary>
    public static class Crc32
    {
        private static readonly uint[] Table = BuildTable();

        private static uint[] BuildTable()
        {
            var t = new uint[256];
            for (uint n = 0; n < 256; n++)
            {
                uint c = n;
                for (int k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xEDB88320u ^ (c >> 1) : c >> 1;
                t[n] = c;
            }
            return t;
        }

        public static uint Compute(byte[] data, int offset, int count, uint seed = 0)
        {
            uint c = seed ^ 0xFFFFFFFFu;
            for (int i = offset, end = offset + count; i < end; i++) c = Table[(c ^ data[i]) & 0xFF] ^ (c >> 8);
            return c ^ 0xFFFFFFFFu;
        }
    }

    /// <summary>Lecture d'entiers little-endian / big-endian sans dépendre de la plateforme.</summary>
    public static class Bytes
    {
        public static ushort U16LE(byte[] b, int o) => (ushort)(b[o] | (b[o + 1] << 8));
        public static uint U32LE(byte[] b, int o) => (uint)(b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24));
        public static uint U32BE(byte[] b, int o) => (uint)((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);

        /// <summary>
        /// <paramref name="count"/> flottants 32 bits little-endian, recopiés AU BIT PRÈS (échange
        /// d'octets explicite sur une plateforme big-endian).
        /// </summary>
        public static float[] Float32LE(byte[] b, int offset, int count)
        {
            if (offset < 0 || count < 0 || (long)offset + (long)count * 4 > b.Length) throw new ArgumentOutOfRangeException(nameof(count), "lecture de flottants hors du tampon");
            var result = new float[count];
            if (BitConverter.IsLittleEndian)
            {
                Buffer.BlockCopy(b, offset, result, 0, count * 4);
            }
            else
            {
                var tmp = new byte[4];
                for (int i = 0; i < count; i++)
                {
                    int o = offset + i * 4;
                    tmp[0] = b[o + 3];
                    tmp[1] = b[o + 2];
                    tmp[2] = b[o + 1];
                    tmp[3] = b[o];
                    result[i] = BitConverter.ToSingle(tmp, 0);
                }
            }
            return result;
        }

        public static byte[] Slice(byte[] b, int offset, int count)
        {
            var r = new byte[count];
            Buffer.BlockCopy(b, offset, r, 0, count);
            return r;
        }
    }
}
