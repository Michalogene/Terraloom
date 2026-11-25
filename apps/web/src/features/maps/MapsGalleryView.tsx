"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type {
  MapBlueprint,
  MapRow,
  ProfileRow,
  TerrainArchetype,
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
  StatCard,
  buttonStyles,
} from "@/components/ui";
import { loadDataSource } from "@/lib/data/browser";
import type { DataSource } from "@/lib/data/types";
import { SaveMapPanel } from "./SaveMapPanel";
import {
  ARCHETYPE_LABELS,
  buildMapShareUrl,
  enrichMapRows,
  extractMapGalleryFacets,
  filterAndSortMaps,
  formatByteSize,
  type MapGalleryFilter,
  type MapsCatalogSummary,
} from "./maps-utils";

export interface MapsGalleryViewProps {
  initialMaps: MapRow[];
  profiles: ProfileRow[];
  catalog: MapsCatalogSummary;
  initialBlueprint: MapBlueprint;
  initialFilter?: MapGalleryFilter;
  dataSource?: DataSource;
}

export function MapsGalleryView({
  initialMaps,
  profiles,
  catalog,
  initialBlueprint,
  initialFilter,
  dataSource,
}: MapsGalleryViewProps) {
  const [maps, setMaps] = useState<MapRow[]>(initialMaps);
  const [search, setSearch] = useState(initialFilter?.search ?? "");
  const [archetype, setArchetype] = useState<TerrainArchetype | "all">(
    initialFilter?.archetype ?? "all",
  );
  const [biomeId, setBiomeId] = useState<string | "all">(
    initialFilter?.biomeId ?? "all",
  );
  const [visibility, setVisibility] = useState<"all" | "public" | "private">(
    initialFilter?.visibility ?? "all",
  );
  const [sortBy, setSortBy] = useState<"popular" | "recent" | "size">(
    initialFilter?.sortBy ?? "popular",
  );
  const [likedIds, setLikedIds] = useState<Set<string>>(() => new Set());
  const [likingMapId, setLikingMapId] = useState<string | null>(null);
  const [copiedMapId, setCopiedMapId] = useState<string | null>(null);
  const [likeError, setLikeError] = useState<string | null>(null);

  const enrichedEntries = useMemo(
    () => enrichMapRows(maps, profiles),
    [maps, profiles],
  );
  const facets = useMemo(
    () => extractMapGalleryFacets(enrichedEntries),
    [enrichedEntries],
  );
  const filteredEntries = useMemo(
    () =>
      filterAndSortMaps(enrichedEntries, {
        search,
        archetype,
        biomeId,
        visibility,
        sortBy,
      }),
    [enrichedEntries, search, archetype, biomeId, visibility, sortBy],
  );

  async function handleToggleLike(mapId: string) {
    setLikingMapId(mapId);
    setLikeError(null);
    try {
      const ds = dataSource ?? (await loadDataSource());
      const newLikes = await ds.toggleMapLike(mapId);
      setMaps((prev) =>
        prev.map((m) => (m.id === mapId ? { ...m, likes: newLikes } : m)),
      );
      setLikedIds((prev) => {
        const next = new Set(prev);
        if (next.has(mapId)) {
          next.delete(mapId);
        } else {
          next.add(mapId);
        }
        return next;
      });
    } catch (error) {
      setLikeError(
        error instanceof Error
          ? error.message
          : "Impossible de mettre à jour le compteur de mentions J'aime.",
      );
    } finally {
      setLikingMapId(null);
    }
  }

  async function handleCopyShareLink(mapId: string, seed: number) {
    const origin =
      typeof window !== "undefined"
        ? window.location.origin
        : "https://terraloom.app";
    const shareUrl = buildMapShareUrl(mapId, { origin, seed });
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(shareUrl);
      }
      setCopiedMapId(mapId);
    } catch {
      setCopiedMapId(mapId);
    }
  }

  function handleMapSaved(newRow: MapRow) {
    setMaps((prev) => [newRow, ...prev.filter((m) => m.id !== newRow.id)]);
  }

  return (
    <div
      className="mx-auto max-w-7xl space-y-8 px-4 py-8 sm:px-6 lg:px-8"
      data-testid="maps-gallery-view"
    >
      {/* En-tête et indicateurs clés */}
      <div className="space-y-6">
        <SectionHeading
          eyebrow="Galerie communautaire · Déterminisme §3.4"
          title="Maps partagées & rejeu déterministe à l'octet"
          description="Une map enregistrée dans Supabase ne stocke que son MapBlueprint déclaratif (quelques Ko, zéro coordonnée) et sa graine. Ouvrir un lien de partage recalcule exactement le même monde 3D dans votre navigateur."
        />

        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="Maps publiées"
            value={facets.publicCount}
            detail={`${facets.totalCount} au total (${facets.privateCount} privée(s))`}
            accent="emerald"
          />
          <StatCard
            label="Mentions « J'aime »"
            value={facets.totalLikes}
            detail="RPC security definer toggle_map_like"
            accent="amber"
          />
          <StatCard
            label="Poids moyen stocké"
            value={formatByteSize(facets.averageBlueprintBytes)}
            detail="Blueprint JSON seul (< 256 Ko)"
            accent="sky"
          />
          <StatCard
            label="Coût serveur de calcul"
            value="0 €"
            detail="WorldSolver exécuté dans le navigateur"
            accent="amber"
          />
        </dl>
      </div>

      {/* Panneau d'enregistrement et de publication d'une map */}
      <SaveMapPanel
        initialBlueprint={initialBlueprint}
        catalog={catalog}
        dataSource={dataSource}
        onMapSaved={handleMapSaved}
      />

      {/* Barre de recherche et de filtrage */}
      <Card data-testid="maps-gallery-filters">
        <CardContent className="pt-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label
                htmlFor="maps-search-input"
                className="block text-xs font-medium text-slate-300"
              >
                Rechercher
              </label>
              <input
                id="maps-search-input"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Titre, lieu, auteur, prompt…"
                className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                data-testid="maps-filter-search"
              />
            </div>

            <div>
              <label
                htmlFor="maps-archetype-select"
                className="block text-xs font-medium text-slate-300"
              >
                Archétype de terrain
              </label>
              <select
                id="maps-archetype-select"
                value={archetype}
                onChange={(e) =>
                  setArchetype(e.target.value as TerrainArchetype | "all")
                }
                className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                data-testid="maps-filter-archetype"
              >
                <option value="all">Tous les archétypes</option>
                {Object.entries(ARCHETYPE_LABELS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="maps-biome-select"
                className="block text-xs font-medium text-slate-300"
              >
                Biome
              </label>
              <select
                id="maps-biome-select"
                value={biomeId}
                onChange={(e) => setBiomeId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                data-testid="maps-filter-biome"
              >
                <option value="all">Tous les biomes</option>
                {catalog.biomes.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title} ({b.id})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="maps-visibility-select"
                className="block text-xs font-medium text-slate-300"
              >
                Visibilité
              </label>
              <select
                id="maps-visibility-select"
                value={visibility}
                onChange={(e) =>
                  setVisibility(
                    e.target.value as "all" | "public" | "private",
                  )
                }
                className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                data-testid="maps-filter-visibility"
              >
                <option value="all">Toutes (publiques + mes privées)</option>
                <option value="public">Publiques uniquement</option>
                <option value="private">Privées uniquement</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="maps-sort-select"
                className="block text-xs font-medium text-slate-300"
              >
                Trier par
              </label>
              <select
                id="maps-sort-select"
                value={sortBy}
                onChange={(e) =>
                  setSortBy(e.target.value as "popular" | "recent" | "size")
                }
                className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                data-testid="maps-filter-sort"
              >
                <option value="popular">Popularité (« J&apos;aime »)</option>
                <option value="recent">Plus récentes</option>
                <option value="size">Taille du monde (m)</option>
              </select>
            </div>
          </div>
        </CardContent>
      </Card>

      {likeError ? (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200"
          data-testid="maps-like-error"
        >
          {likeError}
        </div>
      ) : null}

      {/* Grille des maps */}
      {filteredEntries.length === 0 ? (
        maps.length === 0 ? (
          <EmptyState
            data-testid="maps-empty-state"
            badge="Galerie vide"
            badgeVariant="sky"
            title="Aucune map n'a encore été enregistrée"
            description="Générez un monde dans le Studio puis enregistrez son blueprint : il apparaîtra ici et pourra être partagé par un simple lien."
            action={
              <Link href="/studio" className={buttonStyles({ variant: "primary", size: "sm" })}>
                Créer une map dans le Studio
              </Link>
            }
          />
        ) : (
          <EmptyState
            data-testid="maps-empty-state"
            badge="Aucune map correspondante"
            title="Aucune map ne correspond à ces critères de filtrage."
            description="Élargissez la recherche, l'archétype, le biome ou la visibilité sélectionnés."
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setSearch("");
                  setArchetype("all");
                  setBiomeId("all");
                  setVisibility("all");
                }}
              >
                Afficher toutes les maps
              </Button>
            }
          />
        )
      ) : (
        <div
          className="grid grid-cols-1 gap-6 md:grid-cols-2"
          data-testid="maps-cards-grid"
        >
          {filteredEntries.map((entry) => {
            const { row, blueprint, owner } = entry;
            const isLiked = likedIds.has(row.id);

            return (
              <Card
                key={row.id}
                className="flex flex-col justify-between transition-colors hover:border-emerald-500/40"
                data-testid={`map-card-${row.id}`}
              >
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={row.is_public ? "emerald" : "amber"}>
                        {row.is_public ? "Publique" : "Privée"}
                      </Badge>
                      <Badge variant="sky">{entry.archetypeLabel}</Badge>
                      <Badge variant="default">
                        {blueprint.world.sizeM} m
                      </Badge>
                      <Badge variant="outline">
                        {formatByteSize(entry.blueprintBytes)}
                      </Badge>
                    </div>
                    <span
                      className="font-mono text-xs text-emerald-300"
                      data-testid={`map-seed-${row.id}`}
                    >
                      seed {row.seed}
                    </span>
                  </div>

                  <CardTitle className="mt-2 text-lg">
                    <Link
                      href={entry.sharePath}
                      className="hover:text-emerald-300 focus-visible:outline-2 focus-visible:outline-sky-400"
                    >
                      {row.title}
                    </Link>
                  </CardTitle>
                  <CardDescription className="line-clamp-2">
                    {row.description || blueprint.prompt}
                  </CardDescription>
                </CardHeader>

                <CardContent className="space-y-3 text-xs text-slate-300">
                  <div className="grid grid-cols-2 gap-2 rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 sm:grid-cols-4">
                    <div>
                      <div className="text-[11px] text-slate-400">Auteur</div>
                      <div className="font-mono font-medium text-slate-100">
                        @{owner?.handle ?? "anonyme"}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-400">Lieux</div>
                      <div className="font-mono font-medium text-slate-100">
                        {blueprint.settlements.length} lieu(x) ·{" "}
                        {blueprint.pois.length} POI
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-400">
                        Catalogue
                      </div>
                      <div className="truncate font-mono font-medium text-sky-300">
                        {row.catalog_version}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-400">Saison</div>
                      <div className="font-mono font-medium text-amber-300">
                        {blueprint.climate.season} · {blueprint.lighting.timeOfDay}h
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {blueprint.climate.biomes.map((b) => (
                      <Badge key={b.biomeId} variant="outline">
                        biome : {b.biomeId} (×{b.weight})
                      </Badge>
                    ))}
                    {blueprint.settlements.map((s) => (
                      <Badge key={s.id} variant="default">
                        lieu : {s.title}
                      </Badge>
                    ))}
                  </div>

                  <div className="truncate font-mono text-[11px] text-slate-400">
                    Empreinte : {entry.reproducibilityKey}
                  </div>
                </CardContent>

                <CardFooter className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant={isLiked ? "primary" : "secondary"}
                      size="sm"
                      disabled={likingMapId === row.id}
                      onClick={() => void handleToggleLike(row.id)}
                      data-testid={`map-like-button-${row.id}`}
                    >
                      <span aria-hidden="true">♥</span>
                      <span data-testid={`map-likes-count-${row.id}`}>
                        {row.likes}
                      </span>
                      <span>J&apos;aime</span>
                    </Button>

                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        void handleCopyShareLink(row.id, row.seed)
                      }
                      data-testid={`map-share-button-${row.id}`}
                    >
                      {copiedMapId === row.id
                        ? "Lien copié ✓"
                        : "Partager le lien"}
                    </Button>
                  </div>

                  <Link
                    href={entry.sharePath}
                    className={buttonStyles({ variant: "primary", size: "sm" })}
                    data-testid={`map-open-link-${row.id}`}
                  >
                    Recalculer en 3D →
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
