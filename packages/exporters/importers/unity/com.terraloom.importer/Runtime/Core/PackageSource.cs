// Accès en lecture à un World Package : dossier (contenant world.json), fichier world.json, ou
// archive zip `.tlw`. Chaque chemin relatif est contrôlé (PackagePath.UnsafeReason) avant toute
// lecture ; dans un dossier, le fichier résolu doit en plus rester SOUS la racine (liens et
// jonctions compris, autant que System.IO permet de le voir).

using System;
using System.IO;

namespace Terraloom.Importer.Core
{
    public sealed class PackageSource
    {
        /// <summary>« dir » ou « zip ».</summary>
        public string Kind { get; private set; }

        /// <summary>Dossier racine du paquet, ou chemin de l'archive.</summary>
        public string Root { get; private set; }

        private ZipReader _zip;
        private string _rootFull;

        private PackageSource()
        {
        }

        /// <summary>Ouvre <paramref name="path"/> : archive, fichier world.json, ou dossier qui le contient.</summary>
        public static PackageSource Open(string path)
        {
            string p = (path ?? "").Trim();
            if (p.Length == 0) throw ImportContext.Fail("package.missing_file", "aucun chemin de paquet fourni");
            var src = new PackageSource();
            if (Directory.Exists(p))
            {
                src.Kind = "dir";
                src.Root = Path.GetFullPath(p).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                src._rootFull = src.Root + Path.DirectorySeparatorChar;
                if (!File.Exists(Path.Combine(src.Root, TerraloomConstants.ManifestName)))
                    throw ImportContext.Fail("package.missing_file", "« " + src.Root + " » ne contient pas de " + TerraloomConstants.ManifestName, TerraloomConstants.ManifestName);
                return src;
            }
            if (!File.Exists(p)) throw ImportContext.Fail("package.missing_file", "paquet introuvable : « " + p + " »");
            if (string.Equals(Path.GetFileName(p), TerraloomConstants.ManifestName, StringComparison.Ordinal))
            {
                src.Kind = "dir";
                src.Root = Path.GetDirectoryName(Path.GetFullPath(p));
                src._rootFull = src.Root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
                return src;
            }
            byte[] bytes;
            try
            {
                bytes = File.ReadAllBytes(p);
            }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException)
            {
                throw new TerraloomImportException("package.missing_file", "lecture impossible de « " + p + " » (" + e.Message + ")", "", e);
            }
            if (!ZipReader.LooksLikeZip(bytes))
                throw ImportContext.Fail("zip.invalid", "« " + p + " » n'est ni un dossier, ni un world.json, ni une archive zip (signature absente)");
            src._zip = new ZipReader(bytes);
            src.Kind = "zip";
            src.Root = Path.GetFullPath(p);
            return src;
        }

        /// <summary>Paquet en mémoire (archive déjà lue, par exemple par l'importeur d'assets).</summary>
        public static PackageSource FromZipBytes(byte[] bytes, string label)
        {
            if (!ZipReader.LooksLikeZip(bytes)) throw ImportContext.Fail("zip.invalid", "« " + label + " » n'est pas une archive zip (signature absente)");
            return new PackageSource { _zip = new ZipReader(bytes), Kind = "zip", Root = label };
        }

        private string FullPathOf(string rel)
        {
            string full = Path.GetFullPath(Path.Combine(Root, rel.Replace('/', Path.DirectorySeparatorChar)));
            // Défense en profondeur : le chemin relatif est déjà sûr, il ne peut pas sortir de la racine.
            if (!full.StartsWith(_rootFull, StringComparison.OrdinalIgnoreCase)) return null;
            return full;
        }

        public bool Has(string rel)
        {
            if (PackagePath.UnsafeReason(rel) != null) return false;
            if (Kind == "zip") return _zip.Has(rel);
            string full = FullPathOf(rel);
            return full != null && File.Exists(full);
        }

        /// <summary>Octets du fichier <paramref name="rel"/> ; <c>package.bad_path</c> ou <c>package.missing_file</c> sinon.</summary>
        public byte[] Read(string rel, string what)
        {
            string reason = PackagePath.UnsafeReason(rel);
            if (reason != null) throw ImportContext.Fail("package.bad_path", what + " : chemin refusé « " + rel + " » : " + reason, rel);
            if (!Has(rel)) throw ImportContext.Fail("package.missing_file", what + " : fichier « " + rel + " » absent du paquet", rel);
            if (Kind == "zip") return _zip.Read(rel);
            try
            {
                return File.ReadAllBytes(FullPathOf(rel));
            }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException)
            {
                throw new TerraloomImportException("package.missing_file", what + " : lecture impossible de « " + rel + " » (" + e.Message + ")", rel, e);
            }
        }

        public string Describe() => (Kind == "zip" ? "archive " : "dossier ") + Root;
    }
}
