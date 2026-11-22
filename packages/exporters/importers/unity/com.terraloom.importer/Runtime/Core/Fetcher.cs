// Résolution des URI du manifeste : fichier du paquet (chemin relatif), fichier local (`file://`)
// ou URL http(s) téléchargée une fois puis mise en cache, nommée par son SHA-256 quand le manifeste
// le donne (cache partagé entre toutes les cartes, ARCHITECTURE.md §5). Une empreinte annoncée est
// TOUJOURS contrôlée : un fichier non conforme n'est jamais utilisé, ni écrit dans le cache.
//
// Téléchargement bloquant (l'import est synchrone) par System.Net.Http : redirections suivies
// (5 au plus, jamais de https vers http), réponse 200 exigée, délai maximal par fichier.

using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;

namespace Terraloom.Importer.Core
{
    public sealed class Fetcher
    {
        public const int MaxRedirects = 5;
        public const string UserAgent = "TerraloomUnityImporter/" + TerraloomConstants.ImporterVersion;

        private readonly PackageSource _source;
        private readonly ImportContext _ctx;
        private readonly Dictionary<string, byte[]> _memo = new Dictionary<string, byte[]>(StringComparer.Ordinal);
        private readonly Dictionary<string, string> _memoError = new Dictionary<string, string>(StringComparer.Ordinal);
        private HttpClient _http;

        public bool AllowDownloads { get; }
        public string CacheDir { get; }
        public double TimeoutSeconds { get; }

        /// <summary>Fichiers lus dans le paquet, dans le cache, téléchargés, en échec.</summary>
        public int FromPackage, FromCache, Downloaded, Failed;

        /// <summary>Raison du dernier échec de <see cref="Fetch"/> (chaîne vide si succès).</summary>
        public string LastError { get; private set; } = "";

        public Fetcher(PackageSource source, ImportContext ctx, string defaultCacheDir)
        {
            _source = source;
            _ctx = ctx;
            AllowDownloads = ctx.OptBool("telechargement/autorise");
            string cache = ctx.OptString("telechargement/cache");
            CacheDir = string.IsNullOrWhiteSpace(cache) ? defaultCacheDir : cache;
            TimeoutSeconds = ctx.OptNumber("telechargement/delai_s");
        }

        /// <summary>
        /// Octets désignés par <paramref name="uri"/>, ou <c>null</c> (raison dans <see cref="LastError"/>) :
        /// l'appelant décide si l'absence est bloquante (tampon) ou se rattrape (LOD -> boîte, texture -> couleur).
        /// </summary>
        public byte[] Fetch(string uri, string expectedSha256, string what)
        {
            LastError = "";
            string key = uri + "|" + (expectedSha256 ?? "");
            if (_memo.TryGetValue(key, out var known))
            {
                LastError = _memoError[key];
                return known;
            }
            byte[] bytes = null;
            if (!PackagePath.IsAbsoluteUrl(uri))
            {
                string reason = PackagePath.UnsafeReason(uri);
                if (reason != null) LastError = "chemin refusé « " + uri + " » : " + reason;
                else if (!_source.Has(uri)) LastError = "fichier « " + uri + " » absent du paquet";
                else
                {
                    bytes = _source.Read(uri, what);
                    FromPackage++;
                }
            }
            else if (uri.StartsWith("file://", StringComparison.OrdinalIgnoreCase))
            {
                bytes = ReadFileUrl(uri);
            }
            else if (uri.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || uri.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                bytes = CachedDownload(uri, expectedSha256);
            }
            else
            {
                LastError = "schéma d'URL non pris en charge : « " + uri + " »";
            }
            if (LastError.Length == 0 && expectedSha256 != null && bytes != null)
            {
                string actual = PackagePath.Sha256Hex(bytes);
                if (actual != expectedSha256) LastError = "SHA-256 " + actual + ", " + expectedSha256 + " annoncé par le manifeste";
            }
            if (LastError.Length > 0)
            {
                Failed++;
                bytes = null;
            }
            _memo[key] = bytes;
            _memoError[key] = LastError;
            return bytes;
        }

        private byte[] ReadFileUrl(string uri)
        {
            string path;
            try
            {
                path = new Uri(uri).LocalPath;
            }
            catch (UriFormatException)
            {
                LastError = "URL de fichier invalide : « " + uri + " »";
                return null;
            }
            if (!File.Exists(path))
            {
                LastError = "fichier local introuvable : « " + path + " »";
                return null;
            }
            try
            {
                return File.ReadAllBytes(path);
            }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException)
            {
                LastError = "lecture impossible de « " + path + " » (" + e.Message + ")";
                return null;
            }
        }

        /// <summary>Chemin du cache : « &lt;sha256&gt;.&lt;ext&gt; », ou « url-&lt;sha256 de l'URL&gt;.&lt;ext&gt; » sans empreinte annoncée.</summary>
        public string CachePath(string uri, string expectedSha256)
        {
            string name = expectedSha256 ?? "url-" + PackagePath.Sha256Hex(uri);
            string ext = PackagePath.Extension(uri) ?? "bin";
            return Path.Combine(CacheDir, name + "." + ext);
        }

        private byte[] CachedDownload(string uri, string expectedSha256)
        {
            string cached = CachePath(uri, expectedSha256);
            if (File.Exists(cached))
            {
                try
                {
                    byte[] data = File.ReadAllBytes(cached);
                    if (expectedSha256 == null || PackagePath.Sha256Hex(data) == expectedSha256)
                    {
                        FromCache++;
                        return data;
                    }
                }
                catch (Exception e) when (e is IOException || e is UnauthorizedAccessException)
                {
                    // Cache illisible : on retélécharge.
                }
            }
            if (!AllowDownloads)
            {
                LastError = "téléchargements désactivés (option telechargement/autorise) et « " + uri + " » absent du cache";
                return null;
            }
            byte[] bytes = HttpGet(uri);
            if (bytes == null) return null;
            if (expectedSha256 != null && PackagePath.Sha256Hex(bytes) != expectedSha256)
            {
                LastError = "SHA-256 du téléchargement différent de celui annoncé (" + uri + ")";
                return null;
            }
            Downloaded++;
            StoreInCache(cached, bytes);
            return bytes;
        }

        /// <summary>Écriture atomique (fichier temporaire puis renommage) ; un cache impossible à écrire n'empêche pas l'import.</summary>
        private void StoreInCache(string cached, byte[] bytes)
        {
            string tmp = cached + ".part";
            try
            {
                Directory.CreateDirectory(CacheDir);
                File.WriteAllBytes(tmp, bytes);
                if (File.Exists(cached)) File.Delete(cached);
                File.Move(tmp, cached);
            }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException || e is NotSupportedException)
            {
                _ctx.Warn("cache.unwritable", "écriture impossible dans le cache « " + CacheDir + " » (" + e.Message + ")", cached);
                try
                {
                    if (File.Exists(tmp)) File.Delete(tmp);
                }
                catch (Exception cleanup) when (cleanup is IOException || cleanup is UnauthorizedAccessException)
                {
                    // fichier temporaire laissé : sans conséquence
                }
            }
        }

        private HttpClient Client()
        {
            if (_http == null)
            {
                var handler = new HttpClientHandler { AllowAutoRedirect = false };
                _http = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
                _http.DefaultRequestHeaders.TryAddWithoutValidation("User-Agent", UserAgent);
                _http.DefaultRequestHeaders.TryAddWithoutValidation("Accept", "*/*");
            }
            return _http;
        }

        /// <summary>Corps de la réponse, lu sous le même délai que la requête.</summary>
        private static byte[] ReadBody(HttpResponseMessage response, CancellationToken token)
        {
            return Task.Run(async () =>
            {
                using (var stream = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                using (var memory = new MemoryStream())
                {
                    var buffer = new byte[81920];
                    while (true)
                    {
                        int n = await stream.ReadAsync(buffer, 0, buffer.Length, token).ConfigureAwait(false);
                        if (n <= 0) break;
                        memory.Write(buffer, 0, n);
                    }
                    return memory.ToArray();
                }
            }).GetAwaiter().GetResult();
        }

        /// <summary>GET bloquant, redirections suivies à la main (jamais vers un autre schéma que http(s), jamais de https vers http).</summary>
        private byte[] HttpGet(string url)
        {
            using (var cts = new CancellationTokenSource(TimeSpan.FromSeconds(TimeoutSeconds)))
            {
                string current = url;
                for (int redirects = 0; ; redirects++)
                {
                    Uri target;
                    if (!Uri.TryCreate(current, UriKind.Absolute, out target) || (target.Scheme != "http" && target.Scheme != "https"))
                    {
                        LastError = "URL refusée : « " + current + " »";
                        return null;
                    }
                    try
                    {
                        // Task.Run : aucune continuation ne revient sur le contexte de synchronisation de Unity (pas d'interblocage).
                        var client = Client();
                        var request = target;
                        using (var response = Task.Run(() => client.GetAsync(request, HttpCompletionOption.ResponseHeadersRead, cts.Token)).GetAwaiter().GetResult())
                        {
                            int code = (int)response.StatusCode;
                            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308)
                            {
                                var location = response.Headers.Location;
                                if (location == null || redirects >= MaxRedirects)
                                {
                                    LastError = "redirection invalide ou trop nombreuses depuis " + current;
                                    return null;
                                }
                                var next = location.IsAbsoluteUri ? location : new Uri(target, location);
                                if (target.Scheme == "https" && next.Scheme != "https")
                                {
                                    LastError = "redirection de https vers « " + next.Scheme + " » refusée (" + next + ")";
                                    return null;
                                }
                                current = next.AbsoluteUri;
                                continue;
                            }
                            if (code != 200)
                            {
                                LastError = "HTTP " + code + " pour " + current;
                                return null;
                            }
                            return ReadBody(response, cts.Token);
                        }
                    }
                    catch (OperationCanceledException)
                    {
                        LastError = "délai de " + TimeoutSeconds + " s dépassé pour " + current;
                        return null;
                    }
                    catch (IOException e)
                    {
                        LastError = "téléchargement interrompu de " + current + " (" + e.Message + ")";
                        return null;
                    }
                    catch (HttpRequestException e)
                    {
                        LastError = "téléchargement impossible de " + current + " (" + (e.InnerException?.Message ?? e.Message) + ")";
                        return null;
                    }
                }
            }
        }
    }
}
