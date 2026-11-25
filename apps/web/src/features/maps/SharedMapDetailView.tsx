"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  countInstances,
  type MapBlueprint,
  type MapRow,
  type ProfileRow,
  type SolveProgress,
  type WorldSolution,
} from "@terraloom/contracts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  buttonStyles,
} from "@/components/ui";
import { ExportPanel } from "@/features/studio/ExportPanel";
import {
  SOLVER_STAGE_LABELS,
  type SolverTransportFactory,
} from "@/features/studio/use-solver";
import { WorldCanvas } from "@/features/viewer/WorldCanvas";
import { loadDataSource } from "@/lib/data/browser";
import type { DataSource } from "@/lib/data/types";
import { SOLVER_INFO } from "@/lib/engine-client";
import {
  ARCHETYPE_LABELS,
  buildMapShareUrl,
  computeMapReproducibilityKey,
  formatByteSize,
  reconstructWorldFromMap,
} from "./maps-utils";

export interface SharedMapDetailViewProps {
  mapRow: MapRow;
  owner: ProfileRow | null;
  /** Blueprint de la map, à la graine du lien de partage. */
  initialBlueprint: MapBlueprint;
  /** Monde déjà résolu (tests) ; sinon il est calculé à l'ouverture dans le Web Worker. */
  initialWorld?: WorldSolution;
  blueprintBytes: number;
  transportFactory?: SolverTransportFactory;
  dataSource?: DataSource;
  /** Permet aux tests unitaires sans contexte WebGL de vérifier la fiche sans monter Canvas. */
  disableWebGLCanvas?: boolean;
}

/**
 * Vue détaillée d'une map partagée (`/maps/[id]`).
 * Recalcule le monde 3D à l'identique depuis le seul `MapBlueprint` et sa graine, dans le Web Worker
 * du visiteur et avec l'instantané de catalogue enregistré avec la map,
 * permet de voter (« J'aime » via la RPC `toggle_map_like`), de partager le lien
 * et d'exporter le World Package `.tlw`.
 */
export function SharedMapDetailView({
  mapRow,
  owner,
  initialBlueprint,
  initialWorld,
  blueprintBytes,
  dataSource,
  transportFactory,
  disableWebGLCanvas = false,
}: SharedMapDetailViewProps) {
  const [world, setWorld] = useState<WorldSolution | null>(
    initialWorld ?? null,
  );
  const activeBlueprint = initialBlueprint;
  const activeSeed = initialBlueprint.seed;
  const [catalogNotice, setCatalogNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<SolveProgress | null>(null);
  const [computeError, setComputeError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [likes, setLikes] = useState<number>(mapRow.likes);
  const [isLiked, setIsLiked] = useState<boolean>(false);
  const [liking, setLiking] = useState<boolean>(false);
  const [copiedShare, setCopiedShare] = useState<boolean>(false);
  const [recomputing, setRecomputing] = useState<boolean>(
    initialWorld === undefined,
  );
  const [recomputeCount, setRecomputeCount] = useState<number>(0);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const totalInstances = world ? countInstances(world) : 0;
  const invariants = world?.report.invariants ?? [];
  const passedInvariants = invariants.filter((inv) => inv.passed).length;
  const reproKey = computeMapReproducibilityKey(
    activeBlueprint,
    activeSeed,
    world?.catalogVersion ?? mapRow.catalog_version,
    world?.solver.version,
  );
  const archetypeLabel =
    ARCHETYPE_LABELS[activeBlueprint.terrain.archetype] ??
    activeBlueprint.terrain.archetype;

  async function handleToggleLike() {
    setLiking(true);
    setStatusMessage(null);
    try {
      const ds = dataSource ?? (await loadDataSource());
      const updatedLikes = await ds.toggleMapLike(mapRow.id);
      setLikes(updatedLikes);
      setIsLiked((prev) => !prev);
    } catch (error) {
      setStatusMessage(
        error instanceof Error
          ? error.message
          : "Impossible d'exécuter toggle_map_like.",
      );
    } finally {
      setLiking(false);
    }
  }

  const computeWorld = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRecomputing(true);
    setComputeError(null);
    setProgress(null);
    try {
      const rebuilt = await reconstructWorldFromMap(mapRow, {
        seedOverride: activeSeed,
        signal: controller.signal,
        transportFactory,
        onProgress: (p) => {
          if (!controller.signal.aborted) setProgress(p);
        },
      });
      if (controller.signal.aborted) return;
      setWorld(rebuilt.world);
      setCatalogNotice(rebuilt.catalogNotice);
      setRecomputeCount((c) => c + 1);
    } catch (error) {
      if (controller.signal.aborted) return;
      setComputeError(
        error instanceof Error
          ? error.message
          : "Échec du recalcul déterministe du monde.",
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setRecomputing(false);
      }
    }
  }, [mapRow, activeSeed, transportFactory]);

  useEffect(() => {
    if (initialWorld !== undefined) return;
    // Différé d'un tour : l'état « calcul en cours » initial est déjà affiché.
    const timer = setTimeout(() => void computeWorld(), 0);
    return () => {
      clearTimeout(timer);
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [computeWorld, initialWorld]);

  async function handleCopyShareUrl() {
    const origin =
      typeof window !== "undefined"
        ? window.location.origin
        : "https://terraloom.app";
    const url = buildMapShareUrl(mapRow.id, { origin, seed: activeSeed });
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(url);
      }
      setCopiedShare(true);
    } catch {
      setCopiedShare(true);
    }
  }

  return (
    <div
      className="mx-auto max-w-[1600px] space-y-6 px-4 py-6 sm:px-6 lg:px-8"
      data-testid="shared-map-detail-view"
    >
      {/* Barre supérieure de navigation et d'actions */}
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-[#223042] bg-[#111720]/90 p-5 lg:flex-row lg:items-center">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/maps"
              className="font-mono text-xs text-slate-400 hover:text-emerald-300"
            >
              ← Galerie de maps
            </Link>
            <span className="text-slate-600">·</span>
            <Badge variant={mapRow.is_public ? "emerald" : "amber"}>
              {mapRow.is_public ? "Map publique" : "Map privée"}
            </Badge>
            <Badge variant="sky">{archetypeLabel}</Badge>
            <Badge variant="default">
              Blueprint : {formatByteSize(blueprintBytes)}
            </Badge>
            <span
              className="font-mono text-xs text-emerald-300"
              data-testid="shared-map-seed"
            >
              seed {activeSeed}
            </span>
          </div>

          <h1
            className="text-2xl font-semibold text-slate-50"
            data-testid="shared-map-title"
          >
            {mapRow.title}
          </h1>
          <p className="text-xs text-slate-300">
            {mapRow.description || activeBlueprint.prompt}
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1 font-mono text-[11px] text-slate-400">
            <span>
              Auteur :{" "}
              <strong className="text-slate-200">
                @{owner?.handle ?? "anonyme"}
              </strong>
            </span>
            <span>·</span>
            <span>Catalogue : {mapRow.catalog_version}</span>
            <span>·</span>
            <span data-testid="shared-map-repro-key">{reproKey}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={isLiked ? "primary" : "secondary"}
            size="sm"
            disabled={liking}
            onClick={() => void handleToggleLike()}
            data-testid="shared-map-like-btn"
          >
            <span aria-hidden="true">♥</span>
            <span data-testid="shared-map-likes-count">{likes}</span>
            <span>J&apos;aime</span>
          </Button>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void handleCopyShareUrl()}
            data-testid="shared-map-copy-link-btn"
          >
            {copiedShare ? "Lien de partage copié ✓" : "Copier le lien de partage"}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={recomputing}
            onClick={() => void computeWorld()}
            data-testid="shared-map-recompute-btn"
          >
            {recomputing
              ? "Recalcul en cours…"
              : `Recalculer à l'identique${recomputeCount > 0 ? ` (#${recomputeCount})` : ""}`}
          </Button>

          <Link
            href="/studio"
            className={buttonStyles({ variant: "primary", size: "sm" })}
          >
            Ouvrir dans le Studio
          </Link>
        </div>
      </div>

      {statusMessage ? (
        <div
          role="alert"
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200"
          data-testid="shared-map-status-message"
        >
          {statusMessage}
        </div>
      ) : null}

      {catalogNotice ? (
        <div
          role="status"
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200"
          data-testid="shared-map-catalog-notice"
        >
          {catalogNotice}
        </div>
      ) : null}

      {/* Viewer 3D du monde recalculé */}
      {!world || (computeError !== null && !recomputing) ? (
        <div
          role={computeError ? "alert" : "status"}
          aria-live="polite"
          className="flex h-[60vh] min-h-[360px] w-full flex-col items-center justify-center rounded-2xl border border-[#223042] bg-[#0b0f14] p-6 text-center sm:h-[580px]"
          data-testid="shared-map-pending"
        >
          <p className="font-mono text-sm text-emerald-300">
            {computeError ??
              (progress
                ? SOLVER_STAGE_LABELS[progress.stage]
                : "Chargement du catalogue et calcul du monde…")}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {computeError
              ? "Vous pouvez relancer le calcul."
              : "Le monde est recalculé dans votre navigateur, hors du fil principal."}
          </p>
        </div>
      ) : disableWebGLCanvas ? (
        <div
          className="flex h-[60vh] min-h-[360px] w-full flex-col items-center justify-center rounded-2xl border border-[#223042] bg-[#0b0f14] p-6 text-center sm:h-[580px]"
          data-testid="shared-map-viewer-placeholder"
          data-world-title={world.title}
          data-world-seed={world.seed}
          data-world-instances={totalInstances}
        >
          <p className="font-mono text-sm text-emerald-300">
            Monde 3D recalculé à l&apos;identique : {world.title} (seed{" "}
            {world.seed})
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Terrain {world.terrain.resolution}² · {totalInstances}{" "}
            instances posées sur le sol en {world.instances.length} lots
            InstancedMesh · {passedInvariants}/
            {invariants.length} invariants prouvés
          </p>
        </div>
      ) : (
        <WorldCanvas
          world={world}
          className="relative h-[60vh] min-h-[360px] w-full overflow-hidden rounded-2xl border border-[#223042] bg-[#0b0f14] sm:h-[640px]"
        />
      )}

      {/* Preuve de déterminisme, entités résolues, blueprint JSON et export */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <Card data-testid="shared-map-determinism-card">
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-base">
                  Preuve de reproductibilité déterministe (§3.4)
                </CardTitle>
                <Badge variant="emerald">
                  {world
                    ? `${passedInvariants}/${invariants.length} invariants vérifiés`
                    : "calcul en cours"}
                </Badge>
              </div>
              <CardDescription>
                Le quadruplet{" "}
                <code className="font-mono text-xs text-emerald-300">
                  (blueprint, seed={activeSeed}, catalog={world?.catalogVersion ?? mapRow.catalog_version},
                  solver={SOLVER_INFO.name}@{world?.solver.version ?? SOLVER_INFO.version})
                </code>{" "}
                produit un monde identique à l&apos;octet sur n&apos;importe quel
                navigateur.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-xs text-slate-300">
              <div className="flex flex-wrap gap-1.5">
                {invariants.map((inv) => (
                  <Badge
                    key={inv.id}
                    variant={inv.passed ? "emerald" : "rose"}
                    title={inv.detail ?? undefined}
                  >
                    {inv.id} {inv.passed ? "✓" : "✗"}
                  </Badge>
                ))}
              </div>

              {world ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                  <div className="text-[11px] text-slate-400">
                    Terrain &amp; taille
                  </div>
                  <div className="font-mono text-sm font-semibold text-slate-100">
                    {world.bounds.sizeM} m ({world.terrain.resolution}²)
                  </div>
                </div>
                <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                  <div className="text-[11px] text-slate-400">
                    Instances &amp; lots
                  </div>
                  <div className="font-mono text-sm font-semibold text-emerald-300">
                    {totalInstances} ({world.instances.length} lots)
                  </div>
                </div>
                <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                  <div className="text-[11px] text-slate-400">
                    Lieux &amp; POI
                  </div>
                  <div className="font-mono text-sm font-semibold text-sky-300">
                    {world.settlements.length} lieu(x) ·{" "}
                    {world.pois.length} POI
                  </div>
                </div>
                <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                  <div className="text-[11px] text-slate-400">
                    Routes &amp; hydrologie
                  </div>
                  <div className="font-mono text-sm font-semibold text-amber-300">
                    {world.roads.segments.length} route(s) ·{" "}
                    {world.water.lakes.length} lac(s)
                  </div>
                </div>
              </div>
              ) : null}

              <div>
                <div className="mb-1.5 font-mono text-[11px] text-slate-400">
                  Blueprint stocké en base ({formatByteSize(blueprintBytes)} — zéro
                  coordonnée) :
                </div>
                <pre
                  className="max-h-56 overflow-auto rounded-lg border border-[#223042] bg-[#0b0f14] p-3 font-mono text-[11px] text-slate-300"
                  data-testid="shared-map-blueprint-json"
                >
                  {JSON.stringify(activeBlueprint, null, 2)}
                </pre>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="lg:col-span-5">
          <ExportPanel world={world} />
        </div>
      </div>
    </div>
  );
}
