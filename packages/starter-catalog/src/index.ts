/**
 * @terraloom/starter-catalog — le socle de contenu livré avec le code.
 *
 *   STARTER_CATALOG                  instantané complet : un monde se calcule sans réseau ni contribution
 *   mergeWithStarter(published)      catalogue publié (CDN) complété par le socle là où il manque
 *   parseCatalogVersion(version)     lecture d'une version combinée « <publiée>+starter-<n> »
 *   STARTER_FILES, starterFile…      fichiers livrés avec le socle (URI « terraloom-starter: », voir files.ts)
 *
 * Pur, sans E/S, sans dépendance à l'ordre : même catalogue publié => même catalogue combiné.
 */
import type { AssetManifest, CatalogSnapshot } from "@terraloom/contracts";
import { STARTER_ASSETS } from "./assets";
export {
  STARTER_FILE_SCHEME,
  STARTER_FILES,
  STARTER_N2_FILES,
  STARTER_N2_PREFIX,
  STARTER_N2_RELEASE,
  STARTER_N2_REPOSITORY,
  availableChain,
  isStarterFileUri,
  isStarterN2Uri,
  starterFile,
  starterFilePath,
  starterFileUri,
  starterN2Uri,
  withoutN2,
  type StarterFile,
} from "./files";
import { STARTER_BIOMES, STARTER_LIGHTING_PRESETS, STARTER_MATERIALS, STARTER_STYLE_KITS } from "./rules";

/**
 * Version du socle : entre dans le hash de reproductibilité des maps. À incrémenter à CHAQUE
 * changement de contenu (le test « empreinte » l'exige).
 */
export const STARTER_VERSION = "starter-8";

export const STARTER_CATALOG: CatalogSnapshot = {
  version: STARTER_VERSION,
  generatedAt: "2026-11-28T00:00:00.000Z",
  baseUrl: "",
  assets: STARTER_ASSETS,
  materials: STARTER_MATERIALS,
  biomes: STARTER_BIOMES,
  styleKits: STARTER_STYLE_KITS,
  lightingPresets: STARTER_LIGHTING_PRESETS,
  generators: [],
  blueprints: [],
};

const SEPARATOR = "+";

/** Le catalogue est-il le socle seul ? */
export const isStarterOnly = (version: string): boolean => version === STARTER_VERSION;

/**
 * Décompose une version de catalogue : `published` vaut null pour le socle seul, `starter` vaut null
 * pour un catalogue publié qui n'a pas été complété.
 */
export function parseCatalogVersion(version: string): { published: string | null; starter: string | null } {
  if (/^starter-\d+$/.test(version)) return { published: null, starter: version };
  const at = version.lastIndexOf(SEPARATOR);
  if (at > 0 && /^starter-\d+$/.test(version.slice(at + 1))) return { published: version.slice(0, at), starter: version.slice(at + 1) };
  return { published: version, starter: null };
}

const byId = <T extends { id: string }>(a: T, b: T): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Entrées publiées d'abord ; le socle ne fournit que les identifiants absents. Trié par identifiant. */
function complete<T extends { id: string }>(published: readonly T[], starter: readonly T[]): T[] {
  const known = new Set(published.map((e) => e.id));
  return [...published, ...starter.filter((e) => !known.has(e.id))].sort(byId);
}

/** Un asset publié rend-il cet asset du socle inutile ? Même catégorie, tous ses tags, ses biomes couverts. */
function isCovered(starter: AssetManifest, published: readonly AssetManifest[]): boolean {
  return published.some(
    (p) =>
      p.category === starter.category &&
      p.lods.length > 0 &&
      starter.tags.every((t) => p.tags.includes(t)) &&
      (p.biomes.length === 0 || (starter.biomes.length > 0 && starter.biomes.every((b) => p.biomes.includes(b)))),
  );
}

/**
 * Complète un catalogue publié par le socle. Une entrée publiée l'emporte toujours ; un asset du socle
 * s'efface dès qu'un asset publié AVEC maillage le couvre, sauf si un kit ou un biome retenu le nomme.
 * Les fichiers du socle ont des URI absolues (`terraloom-starter:`) : `baseUrl` reste celle du catalogue publié.
 */
export function mergeWithStarter(published: CatalogSnapshot): CatalogSnapshot {
  const styleKits = complete(published.styleKits, STARTER_STYLE_KITS);
  const biomes = complete(published.biomes, STARTER_BIOMES);
  const named = new Set<string>();
  for (const k of styleKits) for (const id of [...k.prefabs, ...k.props, ...Object.values(k.modules).flat()]) named.add(id);
  for (const b of biomes) for (const l of b.scatterLayers) for (const id of l.assetIds) named.add(id);
  return {
    ...published,
    version: `${published.version}${SEPARATOR}${STARTER_VERSION}`,
    assets: complete(
      published.assets,
      STARTER_ASSETS.filter((a) => named.has(a.id) || !isCovered(a, published.assets)),
    ),
    materials: complete(published.materials, STARTER_MATERIALS),
    biomes,
    styleKits,
    lightingPresets: complete(published.lightingPresets, STARTER_LIGHTING_PRESETS),
    generators: [...published.generators].sort(byId),
    blueprints: [...published.blueprints].sort(byId),
  };
}
