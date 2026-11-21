"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type {
  CatalogCoverageRow,
  CatalogItemRow,
  CatalogKind,
  CatalogSnapshot,
  CatalogStatus,
  ProfileRow,
} from "@terraloom/contracts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  EmptyState,
  SectionHeading,
  buttonStyles,
  type BadgeVariant,
} from "@/components/ui";
import type { CatalogItemFilter } from "@/lib/data";
import { CoverageMatrix } from "./CoverageMatrix";
import {
  ALL_CATALOG_KINDS,
  ALL_CATALOG_STATUSES,
  CATALOG_KIND_LABELS,
  CATALOG_STATUS_LABELS,
  UNIVERSAL_BIOME_KEY,
  buildUnifiedCatalogItems,
  computeAssetDimensionsM,
  extractCatalogFacets,
  filterCatalogItems,
  formatCategoryLabel,
  linearColorToCssRgb,
  parseCatalogItemData,
} from "./catalog-utils";

export interface CatalogBrowserProps {
  items: readonly CatalogItemRow[];
  coverage: readonly CatalogCoverageRow[];
  snapshot: CatalogSnapshot;
  profiles?: readonly ProfileRow[];
  initialFilter?: CatalogItemFilter;
}

function statusBadgeVariant(status: CatalogStatus): BadgeVariant {
  switch (status) {
    case "published":
      return "emerald";
    case "candidate":
      return "amber";
    case "deprecated":
      return "rose";
  }
}

function kindBadgeVariant(kind: CatalogKind): BadgeVariant {
  switch (kind) {
    case "asset":
      return "emerald";
    case "material":
      return "sky";
    case "biome_rule":
      return "emerald";
    case "style_kit":
      return "amber";
    case "lighting_preset":
      return "amber";
    case "generator":
      return "sky";
  }
}

/**
 * Parcours filtrable du catalogue communautaire (genre, catégorie, biome, tags, statut, recherche)
 * couplé à la matrice de couverture `catégorie × biome`.
 */
export function CatalogBrowser({
  items,
  coverage,
  snapshot,
  profiles = [],
  initialFilter,
}: CatalogBrowserProps) {
  const [kindFilter, setKindFilter] = useState<CatalogKind | undefined>(
    initialFilter?.kind,
  );
  const [categoryFilter, setCategoryFilter] = useState<string | undefined>(
    initialFilter?.category,
  );
  const [biomeFilter, setBiomeFilter] = useState<string | undefined>(
    initialFilter?.biome,
  );
  const [tagFilter, setTagFilter] = useState<string | undefined>(
    initialFilter?.tag,
  );
  const [statusFilter, setStatusFilter] = useState<CatalogStatus | undefined>(
    initialFilter?.status,
  );
  const [searchQuery, setSearchQuery] = useState<string>(
    initialFilter?.search ?? "",
  );

  const unifiedItems = useMemo(
    () => buildUnifiedCatalogItems(items, snapshot, profiles),
    [items, snapshot, profiles],
  );

  const facets = useMemo(
    () => extractCatalogFacets(unifiedItems, snapshot),
    [unifiedItems, snapshot],
  );

  const profileById = useMemo(
    () => new Map(profiles.map((p) => [p.id, p])),
    [profiles],
  );

  const activeFilter = useMemo<CatalogItemFilter>(
    () => ({
      kind: kindFilter,
      category: categoryFilter,
      biome: biomeFilter,
      tag: tagFilter,
      status: statusFilter,
      search: searchQuery,
    }),
    [kindFilter, categoryFilter, biomeFilter, tagFilter, statusFilter, searchQuery],
  );

  const filteredItems = useMemo(
    () => filterCatalogItems(unifiedItems, activeFilter),
    [unifiedItems, activeFilter],
  );

  const hasActiveFilters = Boolean(
    kindFilter ||
      categoryFilter ||
      biomeFilter ||
      tagFilter ||
      statusFilter ||
      searchQuery.trim().length > 0,
  );

  const resetAllFilters = () => {
    setKindFilter(undefined);
    setCategoryFilter(undefined);
    setBiomeFilter(undefined);
    setTagFilter(undefined);
    setStatusFilter(undefined);
    setSearchQuery("");
  };

  const handleSelectMatrixCell = ({
    category,
    biome,
  }: {
    category: string;
    biome: string | undefined;
  }) => {
    setKindFilter("asset");
    if (categoryFilter === category && biomeFilter === biome) {
      setCategoryFilter(undefined);
      setBiomeFilter(undefined);
    } else {
      setCategoryFilter(category);
      setBiomeFilter(biome);
    }
  };

  const handleSelectMatrixKind = (nextKind: CatalogKind) => {
    if (kindFilter === nextKind && !categoryFilter && !biomeFilter) {
      setKindFilter(undefined);
    } else {
      setKindFilter(nextKind);
      setCategoryFilter(undefined);
      setBiomeFilter(undefined);
    }
  };

  return (
    <div className="space-y-10" data-testid="catalog-browser">
      {/* En-tête du catalogue */}
      <div className="flex flex-col justify-between gap-4 border-b border-[#223042] pb-6 lg:flex-row lg:items-end">
        <SectionHeading
          eyebrow={`Instantané ${snapshot.version}`}
          badgeVariant="emerald"
          title="Catalogue 3D communautaire & règles de génération"
          description="Assets modulaires normalisés (Y-up, mètres, sockets, emplacements PBR), matériaux CC0, règles de biomes, kits architecturaux et générateurs Blender."
        />

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="emerald">{unifiedItems.length} entrées au total</Badge>
          <Badge variant="sky">{snapshot.assets.length} assets 3D</Badge>
          <Badge variant="amber">{snapshot.materials.length} matériaux PBR</Badge>
          <Link
            href="/studio"
            className={buttonStyles({ variant: "primary", size: "sm" })}
          >
            Assembler dans le Studio
          </Link>
        </div>
      </div>

      {/* Matrice de couverture catégorie × biome */}
      <CoverageMatrix
        coverage={coverage}
        biomes={snapshot.biomes}
        activeCategory={categoryFilter}
        activeBiome={biomeFilter}
        activeKind={kindFilter}
        onSelectCell={handleSelectMatrixCell}
        onSelectKind={handleSelectMatrixKind}
      />

      {/* Barre de filtrage multicritère */}
      <Card data-testid="catalog-filter-bar">
        <CardHeader className="border-b border-[#223042] pb-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base">
                Parcours filtrable du catalogue
              </CardTitle>
              <CardDescription>
                Filtrez par genre, catégorie, biome, tag, statut de publication ou recherche textuelle.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Badge
                variant="emerald"
                data-testid="catalog-results-count"
              >
                {filteredItems.length} résultat{filteredItems.length > 1 ? "s" : ""}
              </Badge>
              {hasActiveFilters ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={resetAllFilters}
                  data-testid="catalog-reset-filters"
                >
                  Réinitialiser les filtres
                </Button>
              ) : null}
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4 pt-4">
          {/* Onglets rapides par genre (kind) */}
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtrer par genre">
            <button
              type="button"
              onClick={() => setKindFilter(undefined)}
              aria-pressed={!kindFilter}
              data-testid="filter-kind-all"
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                !kindFilter
                  ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-200"
                  : "border-[#223042] bg-[#0b0f14] text-slate-300 hover:border-slate-600"
              }`}
            >
              Tous les genres ({unifiedItems.length})
            </button>
            {ALL_CATALOG_KINDS.map((kind) => {
              const active = kindFilter === kind;
              const count = facets.kindCounts[kind] ?? 0;
              return (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setKindFilter(active ? undefined : kind)}
                  aria-pressed={active}
                  data-testid={`filter-kind-${kind}`}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-200"
                      : "border-[#223042] bg-[#0b0f14] text-slate-300 hover:border-slate-600"
                  }`}
                >
                  {CATALOG_KIND_LABELS[kind]} ({count})
                </button>
              );
            })}
          </div>

          {/* Sélecteurs déroulants + recherche */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-300">Recherche</span>
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Titre, slug (veg.tree…), tag…"
                data-testid="filter-search-input"
                className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-300">Catégorie</span>
              <select
                value={categoryFilter ?? ""}
                onChange={(e) =>
                  setCategoryFilter(e.target.value || undefined)
                }
                data-testid="filter-category-select"
                className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
              >
                <option value="">Toutes les catégories</option>
                {facets.categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {formatCategoryLabel(cat)} ({cat})
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-300">Biome</span>
              <select
                value={biomeFilter ?? ""}
                onChange={(e) => setBiomeFilter(e.target.value || undefined)}
                data-testid="filter-biome-select"
                className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
              >
                <option value="">Tous les biomes</option>
                <option value={UNIVERSAL_BIOME_KEY}>
                  Tous biomes / universel (biomes: [])
                </option>
                {facets.biomes.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title} ({b.id})
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-300">Tag</span>
              <select
                value={tagFilter ?? ""}
                onChange={(e) => setTagFilter(e.target.value || undefined)}
                data-testid="filter-tag-select"
                className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
              >
                <option value="">Tous les tags</option>
                {facets.tags.map((tag) => (
                  <option key={tag} value={tag}>
                    #{tag}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-300">Statut</span>
              <select
                value={statusFilter ?? ""}
                onChange={(e) =>
                  setStatusFilter(
                    (e.target.value as CatalogStatus) || undefined,
                  )
                }
                data-testid="filter-status-select"
                className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
              >
                <option value="">Tous les statuts</option>
                {ALL_CATALOG_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {CATALOG_STATUS_LABELS[status]} ({facets.statusCounts[status] ?? 0})
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Nuage de tags cliquables */}
          {facets.tags.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] font-medium text-slate-400">
                Tags rapides :
              </span>
              {facets.tags.map((tag) => {
                const active = tagFilter === tag;
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setTagFilter(active ? undefined : tag)}
                    data-testid={`filter-tag-pill-${tag}`}
                    className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] transition-colors ${
                      active
                        ? "border-sky-400 bg-sky-500/20 text-sky-200"
                        : "border-[#223042] bg-[#0b0f14] text-slate-400 hover:border-slate-600 hover:text-slate-200"
                    }`}
                  >
                    #{tag}
                  </button>
                );
              })}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Grille des résultats */}
      {filteredItems.length === 0 ? (
        <EmptyState
          data-testid="catalog-empty-state"
          badge={unifiedItems.length === 0 ? "Catalogue vide" : "Aucune entrée correspondante"}
          badgeVariant={unifiedItems.length === 0 ? "sky" : "amber"}
          title={
            unifiedItems.length === 0
              ? "Le catalogue ne contient encore aucune entrée"
              : "Aucun élément du catalogue ne correspond à ces filtres"
          }
          description={
            unifiedItems.length === 0
              ? "Les premières entrées apparaîtront dès que les contributions auront été acceptées par les revues des pairs."
              : "Essayez d'élargir le genre, la catégorie, le biome ou le statut sélectionné."
          }
          action={
            unifiedItems.length === 0 ? undefined : (
              <Button type="button" variant="outline" size="sm" onClick={resetAllFilters}>
                Afficher tout le catalogue
              </Button>
            )
          }
        />
      ) : (
        <div
          className="grid gap-5 md:grid-cols-2 lg:grid-cols-3"
          data-testid="catalog-items-grid"
        >
          {filteredItems.map((item) => {
            const parsed = parseCatalogItemData(item);
            const author = item.author_id
              ? profileById.get(item.author_id) ?? null
              : null;
            const detailHref = `/catalog/${item.kind}/${item.slug}`;

            return (
              <Card
                key={`${item.kind}:${item.slug}`}
                data-testid={`catalog-item-card-${item.slug}`}
                data-item-kind={item.kind}
                data-item-status={item.status}
                className="flex flex-col justify-between transition-colors hover:border-[#31445c]"
              >
                <CardHeader className="space-y-2 pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={kindBadgeVariant(item.kind)}>
                        {CATALOG_KIND_LABELS[item.kind]}
                      </Badge>
                      <Badge variant={statusBadgeVariant(item.status)}>
                        {CATALOG_STATUS_LABELS[item.status]}
                      </Badge>
                    </div>
                    <span className="font-mono text-xs text-slate-400">
                      v{item.version}
                    </span>
                  </div>

                  <div>
                    <CardTitle className="text-lg">
                      <Link
                        href={detailHref}
                        className="hover:text-emerald-300 hover:underline"
                      >
                        {item.title}
                      </Link>
                    </CardTitle>
                    <p className="mt-0.5 font-mono text-xs text-slate-400">
                      {item.slug}
                    </p>
                  </div>

                  {parsed?.kind === "asset" ? (
                    <CardDescription className="line-clamp-2">
                      {parsed.data.description}
                    </CardDescription>
                  ) : parsed?.kind === "biome_rule" ||
                    parsed?.kind === "style_kit" ||
                    parsed?.kind === "lighting_preset" ||
                    parsed?.kind === "generator" ? (
                    <CardDescription className="line-clamp-2">
                      {parsed.data.description}
                    </CardDescription>
                  ) : null}
                </CardHeader>

                <CardContent className="space-y-3 text-xs">
                  {/* Résumé visuel spécifique au genre */}
                  {parsed?.kind === "asset" ? (
                    <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-300">
                          Proxy ({parsed.data.proxy.length} forme
                          {parsed.data.proxy.length > 1 ? "s" : ""})
                        </span>
                        <span className="font-mono text-slate-300">
                          {computeAssetDimensionsM(parsed.data).join(" × ")} m
                        </span>
                      </div>
                      <div className="mt-2 flex items-center gap-1.5">
                        {parsed.data.proxy.map((shape, idx) => (
                          <span
                            key={`${shape.primitive}-${idx}`}
                            className="inline-flex items-center gap-1 rounded border border-white/15 bg-[#101720] px-1.5 py-0.5 font-mono text-[10px] text-slate-200"
                          >
                            <span
                              className="h-2.5 w-2.5 rounded-xs border border-white/20"
                              style={{
                                backgroundColor: linearColorToCssRgb(
                                  shape.color,
                                ),
                              }}
                            />
                            {shape.primitive}
                          </span>
                        ))}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-2 text-[11px] text-slate-400">
                        <span>
                          {parsed.data.materialSlots.length} slot
                          {parsed.data.materialSlots.length > 1 ? "s" : ""} PBR
                        </span>
                        <span>·</span>
                        <span>
                          {parsed.data.sockets.length} socket
                          {parsed.data.sockets.length > 1 ? "s" : ""}
                        </span>
                        <span>·</span>
                        <span>pente max {parsed.data.placement.maxSlopeDeg}°</span>
                      </div>
                    </div>
                  ) : null}

                  {parsed?.kind === "material" ? (
                    <div className="flex items-center justify-between gap-3 rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                      <div className="flex items-center gap-2.5">
                        <span
                          className="h-8 w-8 shrink-0 rounded-lg border border-white/20"
                          style={{
                            backgroundColor: linearColorToCssRgb(
                              parsed.data.fallback.baseColor,
                            ),
                          }}
                        />
                        <div>
                          <div className="font-mono text-xs text-slate-200">
                            {parsed.data.pbrClass}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Répétition {parsed.data.tilingM} m ·{" "}
                            {parsed.data.resolutionPx} px
                          </div>
                        </div>
                      </div>
                      <div className="text-right font-mono text-[11px] text-slate-300">
                        <div>rugosité {parsed.data.fallback.roughness}</div>
                        <div>métal {parsed.data.fallback.metallic}</div>
                      </div>
                    </div>
                  ) : null}

                  {parsed?.kind === "biome_rule" ? (
                    <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 font-mono text-[11px] text-slate-300">
                      <div>
                        Climat : {parsed.data.climate.temperatureC[0]}..
                        {parsed.data.climate.temperatureC[1]} °C · alt.{" "}
                        {parsed.data.climate.altitudeM[0]}..
                        {parsed.data.climate.altitudeM[1]} m
                      </div>
                      <div className="mt-1 text-slate-400">
                        {parsed.data.terrainLayers.length} couches sol ·{" "}
                        {parsed.data.scatterLayers.length} couches végétation
                      </div>
                    </div>
                  ) : null}

                  {parsed?.kind === "style_kit" ? (
                    <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 font-mono text-[11px] text-slate-300">
                      <div>
                        Grille {parsed.data.moduleWidthM} m · étage{" "}
                        {parsed.data.floorHeightM} m · toit {parsed.data.roof.type}
                      </div>
                      <div className="mt-1 text-slate-400">
                        {parsed.data.prefabs.length} prefabs ·{" "}
                        {parsed.data.props.length} props
                      </div>
                    </div>
                  ) : null}

                  {parsed?.kind === "lighting_preset" ? (
                    <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 font-mono text-[11px] text-slate-300">
                      <div>
                        Heure {parsed.data.timeOfDay} h · météo{" "}
                        {parsed.data.weather} · turbidité {parsed.data.turbidity}
                      </div>
                      <div className="mt-1 text-slate-400">
                        Brouillard {parsed.data.fogDensity} · EV{" "}
                        {parsed.data.exposureCompensationEv >= 0 ? "+" : ""}
                        {parsed.data.exposureCompensationEv}
                      </div>
                    </div>
                  ) : null}

                  {parsed?.kind === "generator" ? (
                    <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 font-mono text-[11px] text-slate-300">
                      <div>Entrypoint : {parsed.data.entrypoint}</div>
                      <div className="mt-1 text-slate-400">
                        Déterminisme : {parsed.data.determinism} · catégorie{" "}
                        {parsed.data.category}
                      </div>
                    </div>
                  ) : null}

                  {/* Catégorie, biomes et tags */}
                  <div className="flex flex-wrap gap-1.5">
                    {item.category ? (
                      <Badge variant="outline">
                        {formatCategoryLabel(item.category)}
                      </Badge>
                    ) : null}
                    {item.biomes.length > 0 ? (
                      item.biomes.map((b) => (
                        <Badge key={b} variant="emerald" className="font-mono">
                          {b}
                        </Badge>
                      ))
                    ) : item.kind === "asset" ? (
                      <Badge variant="outline" className="font-mono">
                        tous biomes
                      </Badge>
                    ) : null}
                    {item.tags.map((tag) => (
                      <Badge
                        key={tag}
                        variant="default"
                        className="font-mono text-[10px]"
                      >
                        #{tag}
                      </Badge>
                    ))}
                  </div>
                </CardContent>

                <CardFooter className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 text-slate-400">
                    <span>
                      par{" "}
                      <strong className="font-mono text-slate-200">
                        @{author?.handle ?? (parsed?.kind === "asset" ? parsed.data.author : null) ?? "communauté"}
                      </strong>
                    </span>
                    <span>·</span>
                    <span className="font-mono text-amber-300">
                      ★ {item.quality_score.toFixed(1)}
                    </span>
                    <span>·</span>
                    <span className="font-mono">{item.usage_count} maps</span>
                  </div>

                  <Link
                    href={detailHref}
                    data-testid={`catalog-item-link-${item.slug}`}
                    className="font-medium text-emerald-300 hover:underline"
                  >
                    Fiche →
                  </Link>
                </CardFooter>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
