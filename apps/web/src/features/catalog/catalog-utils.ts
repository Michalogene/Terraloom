import {
  ASSET_STANDARD,
  AssetCategorySchema,
  CATALOG_DATA_SCHEMAS,
  CatalogCoverageRowSchema,
  CatalogItemRowSchema,
  CatalogKindSchema,
  CatalogStatusSchema,
  z,
  type AssetCategory,
  type AssetManifest,
  type BiomeRule,
  type CatalogCoverageRow,
  type CatalogItemRow,
  type CatalogKind,
  type CatalogSnapshot,
  type CatalogStatus,
  type Color,
  type GeneratorSpec,
  type LightingPreset,
  type MaterialDef,
  type ProfileRow,
  type StyleKit,
} from "@terraloom/contracts";
import type { CatalogItemFilter, DataSource } from "@/lib/data";

export const ALL_CATALOG_KINDS: readonly CatalogKind[] = CatalogKindSchema.options;
export const ALL_CATALOG_STATUSES: readonly CatalogStatus[] = CatalogStatusSchema.options;
export const ALL_ASSET_CATEGORIES: readonly AssetCategory[] = AssetCategorySchema.options;

export const CATALOG_KIND_LABELS: Record<CatalogKind, string> = {
  asset: "Asset 3D",
  material: "Matériau PBR",
  biome_rule: "Règle de biome",
  style_kit: "Kit architectural",
  lighting_preset: "Preset d'éclairage",
  generator: "Générateur Blender",
};

export const CATALOG_STATUS_LABELS: Record<CatalogStatus, string> = {
  published: "Publié",
  candidate: "Candidat",
  deprecated: "Obsolète",
};

export const ASSET_CATEGORY_LABELS: Record<AssetCategory, string> = {
  building: "Bâtiment",
  building_module: "Module architectural",
  vegetation_tree: "Arbre",
  vegetation_bush: "Buisson / sous-bois",
  vegetation_ground: "Couvre-sol",
  rock: "Rocher",
  prop: "Mobilier / accessoire",
  infrastructure: "Infrastructure",
  light_fixture: "Point lumineux",
  landmark: "Point de repère",
};

export const TRUST_LEVEL_LABELS: Record<number, string> = {
  0: "Nouveau (N0)",
  1: "Confirmé (N1)",
  2: "De confiance (N2)",
  3: "Mainteneur (N3)",
};

/** Clé de colonne représentant `biome === null` (assets universels tous biomes). */
export const UNIVERSAL_BIOME_KEY = "__universal__";

/** Convertit une composante linéaire `0..1` en octet sRGB `0..255`. */
function linearChannelToSrgbByte(c: number): number {
  const clamped = Math.min(1, Math.max(0, c));
  const srgb =
    clamped <= 0.0031308
      ? clamped * 12.92
      : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(Math.min(255, Math.max(0, srgb * 255)));
}

/** Convertit une couleur linéaire `[r, g, b]` des contrats en chaîne CSS `rgb(...)`. */
export function linearColorToCssRgb(color: Color): string {
  const r = linearChannelToSrgbByte(color[0]);
  const g = linearChannelToSrgbByte(color[1]);
  const b = linearChannelToSrgbByte(color[2]);
  return `rgb(${r}, ${g}, ${b})`;
}

/** Convertit une couleur linéaire `[r, g, b]` des contrats en code hexadécimal `#rrggbb`. */
export function linearColorToHex(color: Color): string {
  const r = linearChannelToSrgbByte(color[0]).toString(16).padStart(2, "0");
  const g = linearChannelToSrgbByte(color[1]).toString(16).padStart(2, "0");
  const b = linearChannelToSrgbByte(color[2]).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}

/** Retourne un libellé lisible pour une catégorie d'asset ou une classe PBR. */
export function formatCategoryLabel(category: string | null): string {
  if (!category) return "Sans catégorie";
  if (category in ASSET_CATEGORY_LABELS) {
    return ASSET_CATEGORY_LABELS[category as AssetCategory];
  }
  return category;
}

/** Génère un UUID v4 déterministe pour les entrées issues de l'instantané statique. */
function snapshotItemUuid(seq: number): string {
  return `00000000-0000-4000-8000-${seq.toString(16).padStart(12, "0")}`;
}

export type ParsedCatalogData =
  | { kind: "asset"; data: AssetManifest }
  | { kind: "material"; data: MaterialDef }
  | { kind: "biome_rule"; data: BiomeRule }
  | { kind: "style_kit"; data: StyleKit }
  | { kind: "lighting_preset"; data: LightingPreset }
  | { kind: "generator"; data: GeneratorSpec };

/**
 * Valide et type `item.data` selon `item.kind` via `CATALOG_DATA_SCHEMAS`.
 * Retourne `null` si les données ne respectent pas le schéma du genre.
 */
export function parseCatalogItemData(item: Pick<CatalogItemRow, "kind" | "data">): ParsedCatalogData | null {
  switch (item.kind) {
    case "asset": {
      const res = CATALOG_DATA_SCHEMAS.asset.safeParse(item.data);
      return res.success ? { kind: "asset", data: res.data } : null;
    }
    case "material": {
      const res = CATALOG_DATA_SCHEMAS.material.safeParse(item.data);
      return res.success ? { kind: "material", data: res.data } : null;
    }
    case "biome_rule": {
      const res = CATALOG_DATA_SCHEMAS.biome_rule.safeParse(item.data);
      return res.success ? { kind: "biome_rule", data: res.data } : null;
    }
    case "style_kit": {
      const res = CATALOG_DATA_SCHEMAS.style_kit.safeParse(item.data);
      return res.success ? { kind: "style_kit", data: res.data } : null;
    }
    case "lighting_preset": {
      const res = CATALOG_DATA_SCHEMAS.lighting_preset.safeParse(item.data);
      return res.success ? { kind: "lighting_preset", data: res.data } : null;
    }
    case "generator": {
      const res = CATALOG_DATA_SCHEMAS.generator.safeParse(item.data);
      return res.success ? { kind: "generator", data: res.data } : null;
    }
  }
}

/** Extrait l'`AssetManifest` typé d'une ligne de catalogue de genre `"asset"`. */
export function extractAssetManifest(item: Pick<CatalogItemRow, "kind" | "data">): AssetManifest | null {
  if (item.kind !== "asset") return null;
  const parsed = CATALOG_DATA_SCHEMAS.asset.safeParse(item.data);
  return parsed.success ? parsed.data : null;
}

/** Extrait le `MaterialDef` typé d'une ligne de catalogue de genre `"material"`. */
export function extractMaterialDef(item: Pick<CatalogItemRow, "kind" | "data">): MaterialDef | null {
  if (item.kind !== "material") return null;
  const parsed = CATALOG_DATA_SCHEMAS.material.safeParse(item.data);
  return parsed.success ? parsed.data : null;
}

/** Calcule les dimensions `[largeurX, hauteurY, profondeurZ]` en mètres d'un `AssetManifest`. */
export function computeAssetDimensionsM(asset: Pick<AssetManifest, "bounds">): [number, number, number] {
  const dx = Math.max(0, Number((asset.bounds.max[0] - asset.bounds.min[0]).toFixed(2)));
  const dy = Math.max(0, Number((asset.bounds.max[1] - asset.bounds.min[1]).toFixed(2)));
  const dz = Math.max(0, Number((asset.bounds.max[2] - asset.bounds.min[2]).toFixed(2)));
  return [dx, dy, dz];
}

/** Retourne le budget de triangles LOD0 maximal imposé par `ASSET_STANDARD` pour une catégorie. */
export function getCategoryTriangleBudget(category: AssetCategory): number {
  return ASSET_STANDARD.maxTriangles[category];
}

/**
 * Unifie les lignes de `listCatalogItems()` avec les entrées de `CatalogSnapshot`
 * (règles de biomes, kits architecturaux, presets d'éclairage, générateurs) qui ne
 * figurent pas encore dans `items`, afin que les 6 genres de `CatalogKind` soient
 * parcourables et inspectables.
 */
export function buildUnifiedCatalogItems(
  items: readonly CatalogItemRow[],
  snapshot?: CatalogSnapshot,
  profiles: readonly ProfileRow[] = [],
): CatalogItemRow[] {
  const validated = z.array(CatalogItemRowSchema).parse(items);
  if (!snapshot) return validated;

  const seen = new Set(validated.map((item) => `${item.kind}:${item.slug}`));
  const extras: CatalogItemRow[] = [];
  const defaultDate = snapshot.generatedAt;
  const pickAuthorId = (idx: number): string | null =>
    profiles.length > 0 ? (profiles[idx % profiles.length]?.id ?? null) : null;

  snapshot.assets.forEach((asset, idx) => {
    const key = `asset:${asset.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    extras.push(
      CatalogItemRowSchema.parse({
        id: snapshotItemUuid(700 + idx),
        kind: "asset",
        slug: asset.id,
        version: asset.version,
        status: "published",
        title: asset.title,
        category: asset.category,
        tags: asset.tags,
        biomes: asset.biomes,
        data: asset as unknown as Record<string, unknown>,
        content_hash: null,
        source_submission_id: null,
        author_id: pickAuthorId(idx),
        quality_score: 4.2,
        usage_count: 100,
        created_at: defaultDate,
        published_at: defaultDate,
      }),
    );
  });

  snapshot.materials.forEach((mat, idx) => {
    const key = `material:${mat.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    extras.push(
      CatalogItemRowSchema.parse({
        id: snapshotItemUuid(750 + idx),
        kind: "material",
        slug: mat.id,
        version: 1,
        status: "published",
        title: mat.title,
        category: mat.pbrClass,
        tags: [mat.pbrClass.split(".")[0] ?? mat.pbrClass, mat.source.provider],
        biomes: [],
        data: mat as unknown as Record<string, unknown>,
        content_hash: null,
        source_submission_id: null,
        author_id: pickAuthorId(idx),
        quality_score: 4.1,
        usage_count: 140,
        created_at: defaultDate,
        published_at: defaultDate,
      }),
    );
  });

  snapshot.biomes.forEach((biome, idx) => {
    const key = `biome_rule:${biome.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    const scatterTags = [...new Set(biome.scatterLayers.flatMap((l) => l.assetTags))];
    extras.push(
      CatalogItemRowSchema.parse({
        id: snapshotItemUuid(800 + idx),
        kind: "biome_rule",
        slug: biome.id,
        version: 1,
        status: "published",
        title: biome.title,
        category: "biome",
        tags: scatterTags,
        biomes: [biome.id],
        data: biome as unknown as Record<string, unknown>,
        content_hash: null,
        source_submission_id: null,
        author_id: pickAuthorId(idx),
        quality_score: 4.6,
        usage_count: 320 - idx * 40,
        created_at: defaultDate,
        published_at: defaultDate,
      }),
    );
  });

  snapshot.styleKits.forEach((kit, idx) => {
    const key = `style_kit:${kit.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    extras.push(
      CatalogItemRowSchema.parse({
        id: snapshotItemUuid(830 + idx),
        kind: "style_kit",
        slug: kit.id,
        version: 1,
        status: "published",
        title: kit.title,
        category: kit.roof.type,
        tags: ["architecture", kit.roof.type, ...kit.biomes],
        biomes: kit.biomes,
        data: kit as unknown as Record<string, unknown>,
        content_hash: null,
        source_submission_id: null,
        author_id: pickAuthorId(idx + 1),
        quality_score: 4.5,
        usage_count: 210,
        created_at: defaultDate,
        published_at: defaultDate,
      }),
    );
  });

  snapshot.lightingPresets.forEach((preset, idx) => {
    const key = `lighting_preset:${preset.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    extras.push(
      CatalogItemRowSchema.parse({
        id: snapshotItemUuid(860 + idx),
        kind: "lighting_preset",
        slug: preset.id,
        version: 1,
        status: "published",
        title: preset.title,
        category: preset.weather,
        tags: [preset.weather, preset.timeOfDay >= 18 || preset.timeOfDay <= 6 ? "low-sun" : "daylight"],
        biomes: [],
        data: preset as unknown as Record<string, unknown>,
        content_hash: null,
        source_submission_id: null,
        author_id: pickAuthorId(idx + 2),
        quality_score: 4.4,
        usage_count: 175 - idx * 15,
        created_at: defaultDate,
        published_at: defaultDate,
      }),
    );
  });

  snapshot.generators.forEach((gen, idx) => {
    const key = `generator:${gen.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    extras.push(
      CatalogItemRowSchema.parse({
        id: snapshotItemUuid(890 + idx),
        kind: "generator",
        slug: gen.id,
        version: gen.version,
        status: "published",
        title: gen.title,
        category: gen.category,
        tags: ["blender", gen.determinism, gen.category],
        biomes: [],
        data: gen as unknown as Record<string, unknown>,
        content_hash: null,
        source_submission_id: null,
        author_id: pickAuthorId(idx),
        quality_score: 4.8,
        usage_count: 410 - idx * 60,
        created_at: defaultDate,
        published_at: defaultDate,
      }),
    );
  });

  return [...validated, ...extras];
}

/**
 * Filtre un tableau de `CatalogItemRow` selon les critères du parcours catalogue
 * (genre, catégorie, biome, tag, statut, auteur, texte libre).
 */
export function filterCatalogItems(
  items: readonly CatalogItemRow[],
  filter?: CatalogItemFilter,
): CatalogItemRow[] {
  if (!filter) return [...items];

  const search = filter.search?.trim().toLowerCase() ?? "";

  return items.filter((item) => {
    if (filter.kind && item.kind !== filter.kind) return false;
    if (filter.category && item.category !== filter.category) return false;
    if (filter.biome) {
      if (filter.biome === UNIVERSAL_BIOME_KEY) {
        if (item.biomes.length > 0) return false;
      } else if (!item.biomes.includes(filter.biome)) {
        return false;
      }
    }
    if (filter.tag && !item.tags.includes(filter.tag)) return false;
    if (filter.status && item.status !== filter.status) return false;
    if (filter.authorId && item.author_id !== filter.authorId) return false;

    if (search.length > 0) {
      const inTitle = item.title.toLowerCase().includes(search);
      const inSlug = item.slug.toLowerCase().includes(search);
      const inCategory = (item.category ?? "").toLowerCase().includes(search);
      const inTags = item.tags.some((t) => t.toLowerCase().includes(search));
      const inBiomes = item.biomes.some((b) => b.toLowerCase().includes(search));
      if (!inTitle && !inSlug && !inCategory && !inTags && !inBiomes) {
        return false;
      }
    }

    return true;
  });
}

export interface CatalogFacets {
  categories: string[];
  biomes: Array<{ id: string; title: string }>;
  tags: string[];
  kindCounts: Record<CatalogKind, number>;
  statusCounts: Record<CatalogStatus, number>;
}

/** Extrait les facettes disponibles (catégories, biomes, tags et compteurs) pour la barre de filtres. */
export function extractCatalogFacets(
  items: readonly CatalogItemRow[],
  snapshot?: CatalogSnapshot,
): CatalogFacets {
  const categorySet = new Set<string>(ALL_ASSET_CATEGORIES);
  const biomeMap = new Map<string, string>();
  const tagSet = new Set<string>();

  if (snapshot) {
    for (const biome of snapshot.biomes) {
      biomeMap.set(biome.id, biome.title);
    }
  }

  const kindCounts: Record<CatalogKind, number> = {
    asset: 0,
    material: 0,
    biome_rule: 0,
    style_kit: 0,
    lighting_preset: 0,
    generator: 0,
  };

  const statusCounts: Record<CatalogStatus, number> = {
    published: 0,
    candidate: 0,
    deprecated: 0,
  };

  for (const item of items) {
    kindCounts[item.kind] = (kindCounts[item.kind] ?? 0) + 1;
    statusCounts[item.status] = (statusCounts[item.status] ?? 0) + 1;

    if (item.category) {
      categorySet.add(item.category);
    }
    for (const b of item.biomes) {
      if (!biomeMap.has(b)) {
        biomeMap.set(b, b);
      }
    }
    for (const tag of item.tags) {
      tagSet.add(tag);
    }
  }

  const categories = [...categorySet].sort((a, b) => {
    const idxA = ALL_ASSET_CATEGORIES.indexOf(a as AssetCategory);
    const idxB = ALL_ASSET_CATEGORIES.indexOf(b as AssetCategory);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.localeCompare(b);
  });

  const biomes = [...biomeMap.entries()]
    .map(([id, title]) => ({ id, title }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const tags = [...tagSet].sort((a, b) => a.localeCompare(b));

  return {
    categories,
    biomes,
    tags,
    kindCounts,
    statusCounts,
  };
}

// =====================================================================================
// MATRICE DE COUVERTURE (catégorie × biome)
// =====================================================================================

export type CoverageCellStatus = "covered" | "candidate_only" | "empty";

export interface CoverageMatrixCell {
  category: string;
  biomeKey: string;
  biomeId: string | null;
  published: number;
  candidates: number;
  status: CoverageCellStatus;
}

export interface CoverageMatrixRow {
  category: string;
  label: string;
  cells: Record<string, CoverageMatrixCell>;
  totalPublished: number;
  totalCandidates: number;
}

export interface CoverageBiomeColumn {
  key: string;
  biomeId: string | null;
  title: string;
}

export interface OtherKindCoverageSummary {
  kind: Exclude<CatalogKind, "asset">;
  label: string;
  published: number;
  candidates: number;
}

export interface CoverageMatrixModel {
  columns: CoverageBiomeColumn[];
  rows: CoverageMatrixRow[];
  otherKinds: OtherKindCoverageSummary[];
  totalAssetPublished: number;
  totalAssetCandidates: number;
  coveredCellsCount: number;
  candidateOnlyCellsCount: number;
  emptyCellsCount: number;
  totalCellsCount: number;
}

/**
 * Construit la matrice 2D `catégorie × biome` à partir des lignes `catalog_coverage`.
 */
export function buildCoverageMatrix(
  coverageRows: readonly CatalogCoverageRow[],
  biomes: readonly Pick<BiomeRule, "id" | "title">[] = [],
): CoverageMatrixModel {
  const validatedCoverage = z.array(CatalogCoverageRowSchema).parse(coverageRows);

  const biomeTitleMap = new Map<string, string>();
  for (const b of biomes) {
    biomeTitleMap.set(b.id, b.title);
  }
  for (const row of validatedCoverage) {
    if (row.biome && !biomeTitleMap.has(row.biome)) {
      biomeTitleMap.set(row.biome, row.biome);
    }
  }

  const columns: CoverageBiomeColumn[] = [
    {
      key: UNIVERSAL_BIOME_KEY,
      biomeId: null,
      title: "Tous biomes (universel)",
    },
    ...[...biomeTitleMap.entries()].map(([id, title]) => ({
      key: id,
      biomeId: id,
      title,
    })),
  ];

  const categoriesOrder: string[] = [...ALL_ASSET_CATEGORIES];
  for (const row of validatedCoverage) {
    if (row.kind === "asset" && row.category && !categoriesOrder.includes(row.category)) {
      categoriesOrder.push(row.category);
    }
  }

  // Indexation (category, biomeKey) -> { published, candidates }
  const accumulator = new Map<string, { published: number; candidates: number }>();
  for (const row of validatedCoverage) {
    if (row.kind !== "asset" || !row.category) continue;
    const biomeKey = row.biome ?? UNIVERSAL_BIOME_KEY;
    const cellKey = `${row.category}|${biomeKey}`;
    const prev = accumulator.get(cellKey) ?? { published: 0, candidates: 0 };
    accumulator.set(cellKey, {
      published: prev.published + row.published,
      candidates: prev.candidates + row.candidates,
    });
  }

  let totalAssetPublished = 0;
  let totalAssetCandidates = 0;
  let coveredCellsCount = 0;
  let candidateOnlyCellsCount = 0;
  let emptyCellsCount = 0;

  const rows: CoverageMatrixRow[] = categoriesOrder.map((category) => {
    const cells: Record<string, CoverageMatrixCell> = {};
    let rowPublished = 0;
    let rowCandidates = 0;

    for (const col of columns) {
      const cellKey = `${category}|${col.key}`;
      const counts = accumulator.get(cellKey) ?? { published: 0, candidates: 0 };
      const status: CoverageCellStatus =
        counts.published > 0
          ? "covered"
          : counts.candidates > 0
            ? "candidate_only"
            : "empty";

      if (status === "covered") coveredCellsCount++;
      else if (status === "candidate_only") candidateOnlyCellsCount++;
      else emptyCellsCount++;

      rowPublished += counts.published;
      rowCandidates += counts.candidates;

      cells[col.key] = {
        category,
        biomeKey: col.key,
        biomeId: col.biomeId,
        published: counts.published,
        candidates: counts.candidates,
        status,
      };
    }

    totalAssetPublished += rowPublished;
    totalAssetCandidates += rowCandidates;

    return {
      category,
      label: formatCategoryLabel(category),
      cells,
      totalPublished: rowPublished,
      totalCandidates: rowCandidates,
    };
  });

  const nonAssetKinds: Array<Exclude<CatalogKind, "asset">> = [
    "material",
    "biome_rule",
    "style_kit",
    "lighting_preset",
    "generator",
  ];

  const otherKinds: OtherKindCoverageSummary[] = nonAssetKinds.map((kind) => {
    const matching = validatedCoverage.filter((r) => r.kind === kind);
    const published = matching.reduce((sum, r) => sum + r.published, 0);
    const candidates = matching.reduce((sum, r) => sum + r.candidates, 0);
    return {
      kind,
      label: CATALOG_KIND_LABELS[kind],
      published,
      candidates,
    };
  });

  return {
    columns,
    rows,
    otherKinds,
    totalAssetPublished,
    totalAssetCandidates,
    coveredCellsCount,
    candidateOnlyCellsCount,
    emptyCellsCount,
    totalCellsCount: rows.length * columns.length,
  };
}

export interface ResolvedCatalogEntry {
  item: CatalogItemRow;
  parsed: ParsedCatalogData | null;
  authorProfile: ProfileRow | null;
  snapshot: CatalogSnapshot;
}

/**
 * Résout une fiche détaillée du catalogue par `(kind, slug)` depuis `DataSource`,
 * avec repli sur l'instantané statique `getCatalogSnapshot()` et résolution du profil auteur.
 */
export async function resolveCatalogEntry(
  dataSource: DataSource,
  kind: CatalogKind,
  slug: string,
): Promise<ResolvedCatalogEntry | null> {
  const [directItem, snapshot, profiles] = await Promise.all([
    dataSource.getCatalogItemBySlug(kind, slug),
    dataSource.getCatalogSnapshot(),
    dataSource.listProfiles(),
  ]);

  let item = directItem;
  if (!item) {
    const unified = buildUnifiedCatalogItems([], snapshot, profiles);
    item = unified.find((candidate) => candidate.kind === kind && candidate.slug === slug) ?? null;
  }

  if (!item) return null;

  const parsed = parseCatalogItemData(item);

  let authorProfile: ProfileRow | null = null;
  if (item.author_id) {
    authorProfile =
      profiles.find((p) => p.id === item.author_id) ??
      (await dataSource.getProfileById(item.author_id));
  }
  if (!authorProfile && parsed?.kind === "asset" && parsed.data.author) {
    authorProfile = await dataSource.getProfileByHandle(parsed.data.author);
  }

  return {
    item,
    parsed,
    authorProfile,
    snapshot,
  };
}
