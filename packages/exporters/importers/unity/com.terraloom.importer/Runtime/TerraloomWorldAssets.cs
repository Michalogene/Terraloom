// Conteneur des sous-assets d'un monde importé par le menu (maillages, matériaux, textures,
// TerrainData…) : un seul fichier .asset par monde, à côté de son préfabriqué.

using UnityEngine;

namespace Terraloom.Importer
{
    public sealed class TerraloomWorldAssets : ScriptableObject
    {
        public string worldId;
        public string source;
        public string importerVersion;
    }
}
