import {
  MapBlueprintSchema,
  MapRowSchema,
  WorldSolutionSchema,
  type CatalogSnapshot,
  type MapBlueprint,
  type MapRow,
  type ProfileRow,
  type SolveProgress,
  type TerrainArchetype,
  type WorldSolution,
} from "@terraloom/contracts";
import { startSolverWorkerJob, type RunningSolverJob, type SolverTransportFactory } from "@/features/studio/use-solver";
import { loadCatalog } from "@/lib/catalog/loader";
import { getDataSource, type DataSource } from "@/lib/data";
import { getDemoBlueprint } from "@/lib/demo-blueprint";
import { getEngine } from "@/lib/engine";

export const ARCHETYPE_LABELS: Record<TerrainArchetype, string> = {
  plains: "Plaines",
  hills: "Collines",
  valley: "Vallée",
  plateau: "Plateau",
  mountains: "Montagnes",
  canyon: "Canyon",
  coastal: "Côte maritime",
  island: "Île",
  archipelago: "Archipel",
};

/** Entrée de galerie enrichie avec blueprint validé, profil auteur et clé de reproductibilité. */
export interface EnrichedMapEntry {
  row: MapRow;
  blueprint: MapBlueprint;
  owner: ProfileRow | null;
  blueprintBytes: number;
  reproducibilityKey: string;
  sharePath: string;
  archetypeLabel: string;
}

/** Critères de filtrage et de tri de la galerie de maps. */
export interface MapGalleryFilter {
  search?: string;
  archetype?: TerrainArchetype | "all";
  biomeId?: string | "all";
  visibility?: "all" | "public" | "private";
  ownerHandle?: string;
  sortBy?: "popular" | "recent" | "size";
}

/** Statistiques et facettes calculées sur la galerie de maps. */
export interface MapGalleryFacets {
  totalCount: number;
  publicCount: number;
  privateCount: number;
  totalLikes: number;
  averageBlueprintBytes: number;
  archetypes: TerrainArchetype[];
  biomes: string[];
}

/** Résultat d'une reconstruction déterministe du monde 3D depuis une ligne `MapRow`. */
export interface ReconstructedMapWorld {
  row: MapRow;
  blueprint: MapBlueprint;
  world: WorldSolution;
  catalog: CatalogSnapshot;
  /** Faux : l'instantané de catalogue de la map est introuvable, le monde peut différer. */
  exactCatalog: boolean;
  catalogNotice: string | null;
  reproducibilityKey: string;
  blueprintBytes: number;
}

/** Ce que la galerie utilise du catalogue : l'instantané complet n'est jamais envoyé au navigateur. */
export interface MapsCatalogSummary {
  version: string;
  biomes: Array<{ id: string; title: string }>;
}

function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const pairs = sortedKeys.map(
    (key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`,
  );
  return `{${pairs.join(",")}}`;
}

function fnv1aHex(input: string, seed = 0x811c9dc5): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Calcule la taille en octets UTF-8 du `MapBlueprint` sérialisé en JSON.
 * Démontre qu'une map stockée en base ne pèse que quelques Ko (< 256 Ko).
 */
export function computeBlueprintByteSize(blueprint: MapBlueprint): number {
  const json = JSON.stringify(blueprint);
  return new TextEncoder().encode(json).byteLength;
}

/** Formate un nombre d'octets en unité lisible (`o`, `Ko`, `Mo`). */
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

/**
 * Calcule l'empreinte de reproductibilité déterministe d'une map (ARCHITECTURE.md §3.4) :
 * `(hash du blueprint, graine, version du catalogue, version du solveur) => monde identique à l'octet`.
 */
export function computeMapReproducibilityKey(
  blueprint: MapBlueprint,
  seed = blueprint.seed,
  catalogVersion = "default",
  solverVersion = getEngine().solver.version,
): string {
  const normalizedSeed = seed >>> 0;
  const canonical = canonicalizeJson({
    ...blueprint,
    seed: normalizedSeed,
  });
  const h1 = fnv1aHex(canonical, 0x811c9dc5);
  const h2 = fnv1aHex(`${catalogVersion}|${solverVersion}|${canonical}`, 0x9e3779b9);
  return `tlw-${h1}${h2}-s${normalizedSeed}-c${catalogVersion}-v${solverVersion}`;
}

/**
 * Construit le lien de partage d'une map (`/maps/[id]` ou URL complète avec graine optionnelle).
 */
export function buildMapShareUrl(
  mapId: string,
  options: { origin?: string; seed?: number } = {},
): string {
  const basePath = `/maps/${encodeURIComponent(mapId)}`;
  const query =
    typeof options.seed === "number" && Number.isFinite(options.seed)
      ? `?seed=${options.seed >>> 0}`
      : "";
  const relative = `${basePath}${query}`;
  if (!options.origin) {
    return relative;
  }
  const cleanOrigin = options.origin.trim().replace(/\/+$/, "");
  return `${cleanOrigin}${relative}`;
}

/**
 * Valide une ligne `MapRow` + son `MapBlueprint` et l'enrichit avec le profil de son auteur.
 */
export function enrichMapRow(
  rawRow: MapRow,
  profilesById: ReadonlyMap<string, ProfileRow>,
  solverVersion = getEngine().solver.version,
): EnrichedMapEntry {
  const row = MapRowSchema.parse(rawRow);
  const parsedBlueprint = MapBlueprintSchema.parse(row.blueprint);
  const blueprint: MapBlueprint = {
    ...parsedBlueprint,
    seed: row.seed >>> 0,
  };
  const owner = profilesById.get(row.owner_id) ?? null;
  const blueprintBytes = computeBlueprintByteSize(blueprint);
  const reproducibilityKey = computeMapReproducibilityKey(
    blueprint,
    row.seed,
    row.catalog_version,
    solverVersion,
  );

  return {
    row,
    blueprint,
    owner,
    blueprintBytes,
    reproducibilityKey,
    sharePath: buildMapShareUrl(row.id),
    archetypeLabel:
      ARCHETYPE_LABELS[blueprint.terrain.archetype] ??
      blueprint.terrain.archetype,
  };
}

/** Enrichit une liste de lignes `MapRow`. */
export function enrichMapRows(
  rows: MapRow[],
  profiles: ProfileRow[],
  solverVersion = getEngine().solver.version,
): EnrichedMapEntry[] {
  const profilesById = new Map<string, ProfileRow>(
    profiles.map((p) => [p.id, p]),
  );
  return rows.map((row) => enrichMapRow(row, profilesById, solverVersion));
}

/** Extrait les facettes et compteurs statistiques de la galerie de maps. */
export function extractMapGalleryFacets(
  entries: EnrichedMapEntry[],
): MapGalleryFacets {
  let publicCount = 0;
  let privateCount = 0;
  let totalLikes = 0;
  let totalBytes = 0;
  const archetypeSet = new Set<TerrainArchetype>();
  const biomeSet = new Set<string>();

  for (const entry of entries) {
    if (entry.row.is_public) {
      publicCount += 1;
    } else {
      privateCount += 1;
    }
    totalLikes += entry.row.likes;
    totalBytes += entry.blueprintBytes;
    archetypeSet.add(entry.blueprint.terrain.archetype);
    for (const biome of entry.blueprint.climate.biomes) {
      biomeSet.add(biome.biomeId);
    }
  }

  return {
    totalCount: entries.length,
    publicCount,
    privateCount,
    totalLikes,
    averageBlueprintBytes:
      entries.length > 0 ? Math.round(totalBytes / entries.length) : 0,
    archetypes: Array.from(archetypeSet).sort(),
    biomes: Array.from(biomeSet).sort(),
  };
}

/** Filtre et trie les entrées de la galerie de maps. */
export function filterAndSortMaps(
  entries: EnrichedMapEntry[],
  filter: MapGalleryFilter = {},
): EnrichedMapEntry[] {
  const search = filter.search?.trim().toLowerCase();
  const visibility = filter.visibility ?? "all";
  const archetype = filter.archetype ?? "all";
  const biomeId = filter.biomeId ?? "all";
  const ownerHandle = filter.ownerHandle?.trim().toLowerCase();
  const sortBy = filter.sortBy ?? "popular";

  const filtered = entries.filter((entry) => {
    if (visibility === "public" && !entry.row.is_public) return false;
    if (visibility === "private" && entry.row.is_public) return false;
    if (
      archetype !== "all" &&
      entry.blueprint.terrain.archetype !== archetype
    ) {
      return false;
    }
    if (
      biomeId !== "all" &&
      !entry.blueprint.climate.biomes.some((b) => b.biomeId === biomeId)
    ) {
      return false;
    }
    if (
      ownerHandle &&
      entry.owner?.handle.toLowerCase() !== ownerHandle
    ) {
      return false;
    }
    if (search) {
      const inTitle = entry.row.title.toLowerCase().includes(search);
      const inDesc = entry.row.description.toLowerCase().includes(search);
      const inPrompt = entry.blueprint.prompt.toLowerCase().includes(search);
      const inOwner =
        entry.owner?.handle.toLowerCase().includes(search) ?? false;
      const inSettlement = entry.blueprint.settlements.some((s) =>
        s.title.toLowerCase().includes(search),
      );
      if (!inTitle && !inDesc && !inPrompt && !inOwner && !inSettlement) {
        return false;
      }
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    if (sortBy === "popular") {
      if (b.row.likes !== a.row.likes) return b.row.likes - a.row.likes;
      return b.row.created_at.localeCompare(a.row.created_at);
    }
    if (sortBy === "size") {
      if (b.blueprint.world.sizeM !== a.blueprint.world.sizeM) {
        return b.blueprint.world.sizeM - a.blueprint.world.sizeM;
      }
      return b.row.likes - a.row.likes;
    }
    return b.row.created_at.localeCompare(a.row.created_at);
  });
}

/** Blueprint d'une ligne `MapRow`, à la graine enregistrée (ou imposée par le lien de partage). */
export function blueprintOfMap(row: MapRow, seedOverride?: number): MapBlueprint {
  const seed =
    typeof seedOverride === "number" && Number.isFinite(seedOverride)
      ? seedOverride >>> 0
      : row.seed >>> 0;
  return {
    ...MapBlueprintSchema.parse(row.blueprint),
    title: row.title,
    seed,
  };
}

/**
 * Recalcule le monde 3D complet (`WorldSolution`) de manière 100 % déterministe à partir d'une ligne
 * `MapRow` (qui ne contient que le `MapBlueprint` déclaratif et la graine), DANS LE WEB WORKER du
 * navigateur, avec l'instantané de catalogue immuable enregistré avec la map.
 * Jamais appelé par le serveur.
 */
export async function reconstructWorldFromMap(
  rawRow: MapRow,
  options: {
    catalog?: CatalogSnapshot;
    seedOverride?: number;
    terrainResolution?: number;
    onProgress?: (progress: SolveProgress) => void;
    /** Reçoit le calcul en cours, pour pouvoir l'annuler. */
    onJob?: (job: RunningSolverJob) => void;
    signal?: AbortSignal;
    transportFactory?: SolverTransportFactory;
  } = {},
): Promise<ReconstructedMapWorld> {
  const row = MapRowSchema.parse(rawRow);
  const blueprint = blueprintOfMap(row, options.seedOverride);

  const loaded = options.catalog
    ? { catalog: options.catalog, exact: true, notice: null }
    : await loadCatalog({ version: row.catalog_version });
  if (options.signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const job = startSolverWorkerJob({
    blueprint,
    catalog: loaded.catalog,
    terrainResolution: options.terrainResolution,
    onProgress: options.onProgress,
    transportFactory: options.transportFactory,
  });
  options.onJob?.(job);
  const onAbort = () => job.cancel();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const outcome = await job.promise;
  options.signal?.removeEventListener("abort", onAbort);

  if (outcome.status === "cancelled") {
    throw new DOMException("Aborted", "AbortError");
  }
  if (outcome.status === "error") {
    throw new Error(outcome.message);
  }
  const world = WorldSolutionSchema.parse(outcome.world);

  return {
    row: { ...row, seed: blueprint.seed },
    blueprint,
    world,
    catalog: loaded.catalog,
    exactCatalog: loaded.exact,
    catalogNotice: loaded.notice,
    reproducibilityKey: computeMapReproducibilityKey(
      blueprint,
      blueprint.seed,
      loaded.catalog.version,
      world.solver.version,
    ),
    blueprintBytes: computeBlueprintByteSize(blueprint),
  };
}

/** Charge l'ensemble des données nécessaires à la galerie de maps via `DataSource`. */
export async function loadMapsWorkspaceData(ds: DataSource = getDataSource()) {
  const [maps, profiles, snapshot] = await Promise.all([
    ds.listMaps(),
    ds.listProfiles(),
    getEngine().loadCatalog(),
  ]);
  const catalog: MapsCatalogSummary = {
    version: snapshot.version,
    biomes: snapshot.biomes.map(({ id, title }) => ({ id, title })),
  };

  const entries = enrichMapRows(maps, profiles);
  const facets = extractMapGalleryFacets(entries);

  return {
    maps,
    profiles,
    catalog,
    demoBlueprint: getDemoBlueprint(),
    entries,
    facets,
  };
}
