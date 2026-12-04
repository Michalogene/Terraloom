/**
 * Fichiers livrés avec le socle (GLB, PNG) : `packages/starter-catalog/files/`, recopiés dans le paquet
 * autonome. Ils sont désignés par des URI absolues d'un schéma réservé, `terraloom-starter:<chemin>`,
 * indépendantes de `CatalogSnapshot.baseUrl` : un catalogue publié complété par le socle garde ses
 * propres fichiers sur son CDN et ceux du socle en local.
 *
 * L'index (`STARTER_FILES`, généré par `scripts/build-files.ts`) donne la taille et le SHA-256 de chaque
 * fichier ; il entre dans l'empreinte du catalogue. Ce module ne lit rien : c'est le chargeur de l'agent
 * qui lit le disque et vérifie chaque octet contre l'index, sans réseau.
 */
import type { AssetManifest, CatalogSnapshot, MaterialDef } from "@terraloom/contracts";
import { STARTER_BUILT_ASSETS, STARTER_FILE_INDEX, STARTER_N2_INDEX, STARTER_N2_TEXTURES } from "./files.generated";

/** Schéma réservé aux fichiers du socle. Un catalogue publié ne peut pas l'employer (le chargeur les retire). */
export const STARTER_FILE_SCHEME = "terraloom-starter:";

export interface StarterFile {
  bytes: number;
  sha256: string;
}

/** Chemin relatif à `files/` -> taille et empreinte. */
export const STARTER_FILES: Readonly<Record<string, StarterFile>> = STARTER_FILE_INDEX;

export { STARTER_BUILT_ASSETS, STARTER_N2_TEXTURES };

/**
 * Artefacts N2 (ARCHITECTURE.md §2.4, lot 3C) : ce que Terraloom fabrique (GLB normalisés, imposteurs,
 * atlas composés), publiés sur GitHub Releases, une release par version du catalogue. Rien n'est dans
 * Git : le dossier `packages/starter-catalog/n2/`, produit par `scripts/build-files.ts`, est la source
 * de la release ; l'index ci-dessous (nom -> taille et SHA-256) entre dans l'empreinte du catalogue.
 */
export const STARTER_N2_REPOSITORY = "Michalogene/Terraloom";
/** Préfixe des URL N2 : seules les releases de ce dépôt sont admises par l'agent. */
export const STARTER_N2_PREFIX = `https://github.com/${STARTER_N2_REPOSITORY}/releases/download/`;
/**
 * Étiquette de la release des fichiers N2 du socle : la PREMIÈRE version du socle qui porte ces fichiers.
 * Elle ne change que si un fichier N2 change (D-021, lot R2) : une version du socle qui n'ajoute que des
 * fichiers N0 ou N1 (`starter-7`) garde la release `starter-6`, sans nouvelle publication. Chaque fichier
 * reste épinglé par son SHA-256 (`STARTER_N2_FILES`). `starter-9` (lot S1) : nouveaux scans et LOD meshoptimizer,
 * les 85 fichiers N2 sont republiés sous cette étiquette.
 */
export const STARTER_N2_RELEASE = "starter-9";

/** Nom de fichier de la release -> taille et empreinte. */
export const STARTER_N2_FILES: Readonly<Record<string, StarterFile>> = STARTER_N2_INDEX;

/** URL d'un fichier N2 du socle. */
export const starterN2Uri = (name: string): string => `${STARTER_N2_PREFIX}${STARTER_N2_RELEASE}/${name}`;

/** L'URI désigne-t-elle un fichier N2 (release de Terraloom) ? Test de préfixe seulement : l'agent contrôle le reste. */
export const isStarterN2Uri = (uri: string): boolean => uri.startsWith(STARTER_N2_PREFIX);

/**
 * Chaîne d'un asset réduite aux fichiers disponibles : niveaux gardés dans l'ordre et renumérotés à
 * partir de 0 (seuils d'écran inchangés), imposteur gardé s'il l'est. Sans son imposteur, le dernier
 * niveau prend le seuil de l'imposteur : il reste visible aussi loin que lui.
 */
export function availableChain(asset: Pick<AssetManifest, "lods" | "imposter">, available: (uri: string) => boolean): Pick<AssetManifest, "lods" | "imposter"> {
  const lods = asset.lods.filter((l) => available(l.uri)).map((l, i) => ({ ...l, level: i }));
  const imposter = asset.imposter && available(asset.imposter.baseColor.uri) && (asset.imposter.normal === null || available(asset.imposter.normal.uri)) ? asset.imposter : null;
  const last = lods[lods.length - 1];
  if (asset.imposter && imposter === null && last) lods[lods.length - 1] = { ...last, minScreenHeight: asset.imposter.minScreenHeight };
  return { lods, imposter: lods.length > 0 ? imposter : null };
}

/**
 * Le catalogue sans ses fichiers N2 : ce qu'un client sans téléchargement (le Studio, jusqu'à l'étape 6)
 * peut afficher. Chaque asset garde ses niveaux N0 (repli), chaque matériau ses aperçus N0 et ses seules
 * versions complètes hors N2.
 */
export function withoutN2(catalog: CatalogSnapshot): CatalogSnapshot {
  const assets = catalog.assets.map((a): AssetManifest => ({ ...a, ...availableChain(a, (uri) => !isStarterN2Uri(uri)) }));
  const materials = catalog.materials.map((m): MaterialDef => {
    if (!m.files) return m;
    const files: NonNullable<MaterialDef["files"]> = {};
    for (const map of Object.keys(m.files) as Array<keyof NonNullable<MaterialDef["files"]>>) {
      const full = (m.files[map]?.full ?? []).filter((f) => !isStarterN2Uri(f.uri));
      if (full.length > 0) files[map] = { full };
    }
    const { files: _dropped, ...rest } = m;
    return Object.keys(files).length > 0 ? { ...rest, files } : rest;
  });
  return { ...catalog, assets, materials };
}

/** URI d'un fichier du socle. */
export const starterFileUri = (path: string): string => `${STARTER_FILE_SCHEME}${path}`;

/** L'URI désigne-t-elle un fichier du socle (connu ou non) ? */
export const isStarterFileUri = (uri: string): boolean => uri.startsWith(STARTER_FILE_SCHEME);

/**
 * Chemin relatif d'une URI du socle, s'il figure dans l'index ; sinon null. Le chemin indexé est sûr
 * (segments sans « .. », sans barre oblique inverse) : il a été écrit par le script de construction.
 */
export function starterFilePath(uri: string): string | null {
  if (!isStarterFileUri(uri)) return null;
  const path = uri.slice(STARTER_FILE_SCHEME.length);
  return Object.hasOwn(STARTER_FILES, path) ? path : null;
}

/** Taille et empreinte d'une URI du socle, ou null. */
export function starterFile(uri: string): StarterFile | null {
  const path = starterFilePath(uri);
  return path === null ? null : (STARTER_FILES[path] as StarterFile);
}
