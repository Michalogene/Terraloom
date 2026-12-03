// Constantes du format World Package (miroir de packages/contracts/src/package.ts et world.ts).
// Vérifiées contre les contrats par packages/exporters/test/unity.test.ts : ne pas reformuler
// les déclarations (une par ligne, `public const` ou `public static readonly string[]`).

namespace Terraloom.Importer.Core
{
    /// <summary>Constantes du format <c>terraloom.world</c> 2.x lues par l'importeur.</summary>
    public static class TerraloomConstants
    {
        public const string ImporterName = "terraloom-unity-importer";
        public const string ImporterVersion = "0.2.0";

        public const string Format = "terraloom.world";
        public const string FormatVersion = "2.3";
        /// <summary>Versions lisibles : une version mineure n'ajoute que des champs facultatifs (2.1 : couvert de sol, ignoré ici).</summary>
        public static readonly string[] ReadableFormatVersions = { "2.0", "2.1", "2.2", "2.3" };
        public const string ManifestName = "world.json";
        /// <summary>Version majeure des contrats acceptée (CONTRACTS_VERSION « 2.x.y »).</summary>
        public const int ContractsMajor = 2;

        public const string InstanceLayout = "TRS_F32_10";
        /// <summary>Flottants par instance : position(3) + quaternion xyzw(4) + échelle(3).</summary>
        public const int InstanceStride = 10;
        public static readonly string[] InstanceLayers = { "building", "vegetation", "rock", "prop", "infrastructure" };
        public static readonly string[] CollisionTypes = { "none", "box", "capsule", "convex", "trimesh" };
        public const string HeightmapEncoding = "r16-le";
        public const int R16Max = 65535;
        public const int MaxTerrainLayers = 8;
        public static readonly string[] MaterialMaps = { "baseColor", "normal", "orm", "height", "emissive", "opacity" };
        /// <summary>Cartes facultatives (contrats 2.2.0) : absentes d'un manifeste plus ancien ; la couverture n'est pas lue ici.</summary>
        public static readonly string[] OptionalMaterialMaps = { "opacity" };
        public static readonly string[] AlphaModes = { "opaque", "mask" };
        public static readonly string[] UvModes = { "metric", "atlas" };
        public static readonly string[] ProxyPrimitives = { "box", "cylinder", "cone", "sphere", "prism" };
        public static readonly string[] ImposterKinds = { "billboard" };
        /// <summary>Bornes d'AssetImposterSchema (packages/contracts/src/catalog.ts).</summary>
        public const int ImposterMaxViews = 32;
        public const int ImposterMinFramePx = 16;
        public const int ImposterMaxFramePx = 2048;
        public const int MaxProxies = 8;

        public static readonly string[] SkyModels = { "physical", "gradient" };
        public static readonly string[] Tonemappers = { "aces", "agx", "neutral" };
        public static readonly string[] LocalLightTypes = { "point", "spot" };
        public static readonly string[] RoadNodeKinds = { "junction", "settlement", "poi", "map_edge" };

        /// <summary>SHA-256 du contenu vide.</summary>
        public const string Sha256Empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

        /// <summary>Résolution de la carte de hauteur de Unity : 2^n + 1, de 33 à 4097.</summary>
        public const int UnityMinHeightmapResolution = 33;
        public const int UnityMaxHeightmapResolution = 4097;
        /// <summary>Carte de mélange de Unity (alphamap) : puissance de deux, de 16 à 4096.</summary>
        public const int UnityMinAlphamapResolution = 16;
        public const int UnityMaxAlphamapResolution = 4096;
        /// <summary>Plafond d'instances par appel de dessin instancié (tampon de constantes).</summary>
        public const int MaxInstancesPerDraw = 1023;
    }
}
