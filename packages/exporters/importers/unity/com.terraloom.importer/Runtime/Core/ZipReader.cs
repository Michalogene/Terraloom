// Lecture d'une archive zip `.tlw` (méthodes « stored » et « deflate »), sans System.IO.Compression.ZipArchive
// (absent ou incomplet selon le niveau de compatibilité d'API de Unity) : seul DeflateStream est utilisé.
//
// Mêmes règles que `readZip` de packages/exporters/src/zip.ts : une archive venue d'ailleurs n'est
// pas digne de confiance. Refusés : ZIP64, multi-volumes, chiffrement, méthode inconnue, nom non
// UTF-8 valide, chemin dangereux (« zip slip » : absolu, « .. », caractère interdit), doublon à la
// casse près, données hors de l'archive, taille ou CRC-32 incorrects, contenu décompressé de plus
// de 2 Gio. Les entrées sont décompressées à la demande et contrôlées à chaque lecture.

using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Text;

namespace Terraloom.Importer.Core
{
    public sealed class ZipReader
    {
        private const uint SigLocal = 0x04034b50;
        private const uint SigCentral = 0x02014b50;
        private const uint SigEnd = 0x06054b50;
        private const uint SigZip64Locator = 0x07064b50;
        private const uint MaxU32 = 0xFFFFFFFF;
        private const ushort FlagEncrypted = 1;
        private const ushort MethodStore = 0;
        private const ushort MethodDeflate = 8;
        /// <summary>Plafond du contenu décompressé (somme des tailles déclarées).</summary>
        public const long MaxUncompressedBytes = 1L << 31;

        private sealed class Entry
        {
            public string Name;
            public ushort Method;
            public uint Crc;
            public uint CompressedSize;
            public uint Size;
            public uint LocalOffset;
        }

        private readonly byte[] _bytes;
        private readonly uint _cdOffset;
        private readonly Dictionary<string, Entry> _entries = new Dictionary<string, Entry>(StringComparer.Ordinal);
        private readonly List<string> _names = new List<string>();

        /// <summary>Noms des fichiers (hors dossiers), dans l'ordre du répertoire central.</summary>
        public IReadOnlyList<string> Names => _names;

        private static TerraloomImportException Bad(string message, string path = "")
        {
            return new TerraloomImportException("zip.invalid", "zip invalide : " + message, path);
        }

        /// <summary>Vrai si les octets commencent comme une archive zip (en-tête local ou archive vide).</summary>
        public static bool LooksLikeZip(byte[] head)
        {
            if (head == null || head.Length < 4) return false;
            uint sig = Bytes.U32LE(head, 0);
            return sig == SigLocal || sig == SigEnd;
        }

        public ZipReader(byte[] bytes)
        {
            _bytes = bytes ?? throw new ArgumentNullException(nameof(bytes));
            if (bytes.Length < 22) throw Bad("fichier trop court");
            int end = -1;
            for (int o = bytes.Length - 22, stop = Math.Max(0, bytes.Length - 22 - 0xFFFF); o >= stop; o--)
            {
                if (Bytes.U32LE(bytes, o) == SigEnd && o + 22 + Bytes.U16LE(bytes, o + 20) == bytes.Length)
                {
                    end = o;
                    break;
                }
            }
            if (end < 0) throw Bad("fin du répertoire central introuvable");
            if (end >= 20 && Bytes.U32LE(bytes, end - 20) == SigZip64Locator) throw Bad("ZIP64 non pris en charge");
            ushort disk = Bytes.U16LE(bytes, end + 4);
            ushort cdDisk = Bytes.U16LE(bytes, end + 6);
            ushort onDisk = Bytes.U16LE(bytes, end + 8);
            ushort count = Bytes.U16LE(bytes, end + 10);
            uint cdSize = Bytes.U32LE(bytes, end + 12);
            uint cdOffset = Bytes.U32LE(bytes, end + 16);
            if (disk != 0 || cdDisk != 0 || onDisk != count) throw Bad("archive multi-volumes non prise en charge");
            if (count == 0xFFFF || cdSize == MaxU32 || cdOffset == MaxU32) throw Bad("ZIP64 non pris en charge");
            if ((long)cdOffset + cdSize > end) throw Bad("répertoire central hors de l'archive");
            _cdOffset = cdOffset;

            var utf8 = new UTF8Encoding(false, true);
            var folded = new HashSet<string>(StringComparer.Ordinal);
            long declaredTotal = 0;
            long o2 = cdOffset;
            for (int i = 0; i < count; i++)
            {
                if (o2 + 46 > end || Bytes.U32LE(bytes, (int)o2) != SigCentral) throw Bad("entrée " + i + " du répertoire central illisible");
                int p = (int)o2;
                ushort flags = Bytes.U16LE(bytes, p + 8);
                ushort method = Bytes.U16LE(bytes, p + 10);
                uint crc = Bytes.U32LE(bytes, p + 16);
                uint csize = Bytes.U32LE(bytes, p + 20);
                uint usize = Bytes.U32LE(bytes, p + 24);
                ushort nameLen = Bytes.U16LE(bytes, p + 28);
                ushort extraLen = Bytes.U16LE(bytes, p + 30);
                ushort commentLen = Bytes.U16LE(bytes, p + 32);
                uint localOffset = Bytes.U32LE(bytes, p + 42);
                if (o2 + 46 + nameLen + extraLen + commentLen > end) throw Bad("entrée " + i + " du répertoire central tronquée");
                string name;
                try
                {
                    name = utf8.GetString(bytes, p + 46, nameLen);
                }
                catch (DecoderFallbackException)
                {
                    throw Bad("nom de fichier " + i + " illisible (UTF-8 attendu)");
                }
                o2 += 46 + nameLen + extraLen + commentLen;
                if (csize == MaxU32 || usize == MaxU32 || localOffset == MaxU32) throw Bad("ZIP64 non pris en charge", name);
                if (name.EndsWith("/", StringComparison.Ordinal))
                {
                    if (usize != 0) throw Bad("dossier de taille non nulle", name);
                    continue;
                }
                string reason = PackagePath.UnsafeReason(name);
                if (reason != null) throw new TerraloomImportException("package.bad_path", "entrée d'archive refusée « " + name + " » : " + reason, name);
                if (!folded.Add(name.Normalize(NormalizationForm.FormC).ToLowerInvariant())) throw new TerraloomImportException("package.bad_path", "entrée en double (à la casse près) : « " + name + " »", name);
                if ((flags & FlagEncrypted) != 0) throw Bad("fichier chiffré", name);
                if (method != MethodStore && method != MethodDeflate) throw Bad("méthode de compression " + method + " non prise en charge", name);
                declaredTotal += usize;
                if (declaredTotal > MaxUncompressedBytes) throw new TerraloomImportException("zip.invalid", "zip invalide : contenu décompressé de plus de " + MaxUncompressedBytes + " octets", name);
                if (method == MethodStore && csize != usize) throw Bad("taille stockée incohérente", name);
                var e = new Entry { Name = name, Method = method, Crc = crc, CompressedSize = csize, Size = usize, LocalOffset = localOffset };
                DataStart(e); // contrôle de l'en-tête local dès l'ouverture
                _entries.Add(name, e);
                _names.Add(name);
            }
            if (o2 != (long)cdOffset + cdSize) throw Bad("taille du répertoire central incohérente");
        }

        private long DataStart(Entry e)
        {
            long lo = e.LocalOffset;
            if (lo + 30 > _cdOffset || Bytes.U32LE(_bytes, (int)lo) != SigLocal) throw Bad("en-tête local introuvable", e.Name);
            ushort localName = Bytes.U16LE(_bytes, (int)lo + 26);
            ushort localExtra = Bytes.U16LE(_bytes, (int)lo + 28);
            long start = lo + 30 + localName + localExtra;
            if (start + e.CompressedSize > _cdOffset) throw Bad("données hors de l'archive", e.Name);
            return start;
        }

        public bool Has(string name) => name != null && _entries.ContainsKey(name);

        /// <summary>Contenu décompressé et contrôlé (taille, CRC-32) de l'entrée <paramref name="name"/>.</summary>
        public byte[] Read(string name)
        {
            if (!_entries.TryGetValue(name, out var e)) throw new TerraloomImportException("package.missing_file", "« " + name + " » absent de l'archive", name);
            long start = DataStart(e);
            byte[] data;
            if (e.Method == MethodStore)
            {
                data = Bytes.Slice(_bytes, (int)start, (int)e.Size);
            }
            else
            {
                data = new byte[e.Size];
                try
                {
                    using (var input = new MemoryStream(_bytes, (int)start, (int)e.CompressedSize, false))
                    using (var inflate = new DeflateStream(input, CompressionMode.Decompress))
                    {
                        int filled = 0;
                        while (filled < data.Length)
                        {
                            int n = inflate.Read(data, filled, data.Length - filled);
                            if (n <= 0) break;
                            filled += n;
                        }
                        if (filled != data.Length) throw Bad("taille décompressée " + filled + ", " + e.Size + " déclarée", e.Name);
                        if (inflate.Read(new byte[1], 0, 1) > 0) throw Bad("flux deflate plus long que la taille déclarée", e.Name);
                    }
                }
                catch (InvalidDataException ex)
                {
                    throw new TerraloomImportException("zip.invalid", "zip invalide : flux deflate corrompu", e.Name, ex);
                }
            }
            if (Crc32.Compute(data, 0, data.Length) != e.Crc) throw Bad("CRC-32 incorrect", e.Name);
            return data;
        }
    }
}
