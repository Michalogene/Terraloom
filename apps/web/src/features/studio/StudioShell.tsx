"use client";

import { useEffect } from "react";
import {
  countInstances,
  type CatalogSnapshot,
  type MapBlueprint,
  type WorldSolution,
} from "@terraloom/contracts";
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui";
import { WorldCanvas } from "@/features/viewer/WorldCanvas";
import { getEngine } from "@/lib/engine";
import { BlueprintEditor } from "./BlueprintEditor";
import { ExportPanel } from "./ExportPanel";
import { PromptPanel } from "./PromptPanel";
import { useStudioStore } from "./store";
import { useSolver, type SolverTransportFactory } from "./use-solver";

export interface StudioShellProps {
  initialBlueprint: MapBlueprint;
  /** Monde déjà résolu (tests) ; sinon il est calculé à l'ouverture dans le Web Worker. */
  initialWorld?: WorldSolution;
  /** Catalogue déjà chargé (tests) ; sinon il est lu à l'ouverture. */
  initialCatalog?: CatalogSnapshot;
  transportFactory?: SolverTransportFactory;
  /** Permet aux tests unitaires sans contexte WebGL de vérifier la coquille sans monter Canvas. */
  disableWebGLCanvas?: boolean;
}

export function StudioShell({
  initialBlueprint,
  initialWorld,
  initialCatalog,
  transportFactory,
  disableWebGLCanvas = false,
}: StudioShellProps) {
  const storeWorld = useStudioStore((s) => s.world);
  const storeBlueprint = useStudioStore((s) => s.blueprint);
  const solverStatus = useStudioStore((s) => s.solverStatus);
  const solverError = useStudioStore((s) => s.solverError);
  const solverProgress = useStudioStore((s) => s.solverProgress);
  const storeCatalog = useStudioStore((s) => s.catalog);
  const catalogOrigin = useStudioStore((s) => s.catalogOrigin);
  const catalogNotice = useStudioStore((s) => s.catalogNotice);
  const hydrateInitialData = useStudioStore((s) => s.hydrateInitialData);
  const hydrateBrowserCredentials = useStudioStore(
    (s) => s.hydrateBrowserCredentials,
  );
  const { solveBlueprint } = useSolver(transportFactory);

  useEffect(() => {
    let cancelled = false;
    hydrateBrowserCredentials();

    void (async () => {
      const store = useStudioStore.getState();
      const catalog = initialCatalog ?? (await store.ensureCatalog());
      if (cancelled) return;
      hydrateInitialData({
        blueprint: initialBlueprint,
        world: initialWorld,
        catalog,
      });
      // Première visite : le monde de démonstration est calculé par le vrai solveur.
      const current = useStudioStore.getState();
      if (!current.world && current.solverStatus !== "solving") {
        await solveBlueprint(current.blueprint ?? initialBlueprint);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    hydrateInitialData,
    hydrateBrowserCredentials,
    solveBlueprint,
    initialBlueprint,
    initialWorld,
    initialCatalog,
  ]);

  const activeWorld = storeWorld ?? initialWorld ?? null;
  const activeBlueprint = storeBlueprint ?? initialBlueprint;
  const activeCatalog = storeCatalog ?? initialCatalog ?? null;
  const totalInstances = activeWorld ? countInstances(activeWorld) : 0;
  const invariants = activeWorld?.report.invariants ?? [];
  const passedInvariants = invariants.filter((inv) => inv.passed).length;
  const engineInfo = getEngine().solver;

  return (
    <div
      className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8"
      data-testid="studio-shell"
    >
      {/* En-tête d'état du Studio */}
      <div className="mb-6 flex flex-col justify-between gap-4 rounded-xl border border-[#223042] bg-[#111720]/90 p-4 sm:flex-row sm:items-center">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="emerald">Studio Terraloom</Badge>
            <Badge variant="amber">
              {engineInfo.name} v{engineInfo.version}
            </Badge>
            {activeCatalog ? (
              <Badge
                variant={catalogOrigin === "published" ? "emerald" : "sky"}
                data-testid="studio-catalog-badge"
                title={`Version ${activeCatalog.version}`}
              >
                {catalogOrigin === "published"
                  ? `Catalogue ${activeCatalog.version.slice(0, 24)}`
                  : catalogOrigin === "starter"
                    ? "Catalogue de départ"
                    : `Catalogue ${activeCatalog.version}`}
              </Badge>
            ) : null}
            <span
              className="font-mono text-xs text-slate-400"
              data-testid="studio-active-seed"
            >
              seed {activeWorld?.seed ?? activeBlueprint.seed}
            </span>
          </div>
          <h1
            className="mt-1.5 text-xl font-semibold text-slate-50 sm:text-2xl"
            data-testid="studio-active-world-title"
          >
            {activeWorld?.title ?? activeBlueprint.title}
          </h1>
          <p className="mt-0.5 line-clamp-1 text-xs text-slate-400">
            {activeBlueprint.prompt}
          </p>
        </div>

        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 px-3 py-2">
            <dt className="text-[11px] text-slate-400">Taille &amp; grille</dt>
            <dd
              className="font-mono text-sm font-semibold text-slate-100"
              data-testid="studio-active-size"
            >
              {activeWorld
                ? `${activeWorld.bounds.sizeM} m (${activeWorld.terrain.resolution}²)`
                : `${activeBlueprint.world.sizeM} m`}
            </dd>
          </div>
          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 px-3 py-2">
            <dt className="text-[11px] text-slate-400">Instances GPU</dt>
            <dd
              className="font-mono text-sm font-semibold text-emerald-300"
              data-testid="studio-active-instances"
            >
              {activeWorld
                ? `${totalInstances} (${activeWorld.instances.length} lots)`
                : "—"}
            </dd>
          </div>
          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 px-3 py-2">
            <dt className="text-[11px] text-slate-400">Invariants prouvés</dt>
            <dd
              className="font-mono text-sm font-semibold text-sky-300"
              data-testid="studio-active-invariants"
            >
              {activeWorld ? `${passedInvariants}/${invariants.length}` : "—"}
            </dd>
          </div>
          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 px-3 py-2">
            <dt className="text-[11px] text-slate-400">État Worker</dt>
            <dd className="font-mono text-sm font-semibold text-amber-300">
              {solverStatus}
            </dd>
          </div>
        </dl>
      </div>

      {catalogNotice ? (
        <div
          role="status"
          className="mb-6 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200"
          data-testid="studio-catalog-notice"
        >
          {catalogNotice}
        </div>
      ) : null}

      {/* Grille principale : Panneau de prompt à gauche, Viewer 3D + éditeur + export à droite */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-4">
          <PromptPanel transportFactory={transportFactory} />
        </div>

        <div className="space-y-6 lg:col-span-8">
          {!activeWorld ? (
            <div
              role="status"
              aria-live="polite"
              className="flex h-[60vh] min-h-[360px] w-full flex-col items-center justify-center rounded-2xl border border-[#223042] bg-[#0b0f14] p-6 text-center sm:h-[640px]"
              data-testid="studio-viewer-pending"
            >
              <p className="font-mono text-sm text-emerald-300">
                {solverError ??
                  (solverStatus === "cancelled"
                    ? "Calcul annulé : lancez « Résoudre le Blueprint »."
                    : solverProgress?.message ??
                      "Chargement du catalogue et calcul du monde…")}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Le solveur tourne dans votre navigateur, hors du fil principal.
              </p>
            </div>
          ) : disableWebGLCanvas ? (
            <div
              className="flex h-[60vh] min-h-[360px] w-full flex-col items-center justify-center rounded-2xl border border-[#223042] bg-[#0b0f14] p-6 text-center sm:h-[640px]"
              data-testid="studio-viewer-placeholder"
              data-world-title={activeWorld.title}
              data-world-seed={activeWorld.seed}
              data-world-instances={totalInstances}
            >
              <p className="font-mono text-sm text-emerald-300">
                Viewer 3D : {activeWorld.title} (seed {activeWorld.seed})
              </p>
              <p className="mt-1 text-xs text-slate-400">
                {totalInstances} instances réparties en{" "}
                {activeWorld.instances.length} lots InstancedMesh
              </p>
            </div>
          ) : (
            <WorldCanvas
              world={activeWorld}
              className="relative h-[60vh] min-h-[360px] w-full overflow-hidden rounded-2xl border border-[#223042] bg-[#0b0f14] sm:h-[640px]"
            />
          )}

          {/* Synthèse des invariants, avertissements et lieux résolus */}
          {activeWorld ? (
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-sm">
                  Rapport du solveur &amp; entités résolues
                </CardTitle>
                <span className="font-mono text-xs text-slate-400">
                  {activeWorld.report.durationMs} ms · catalogue{" "}
                  {activeWorld.catalogVersion}
                </span>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {activeWorld.report.invariants.map((inv) => (
                  <Badge
                    key={inv.id}
                    variant={inv.passed ? "emerald" : "rose"}
                    title={inv.detail ?? undefined}
                  >
                    {inv.id} {inv.passed ? "✓" : "✗"}
                  </Badge>
                ))}
              </div>

              {activeWorld.report.warnings.length > 0 ? (
                <div
                  className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
                  data-testid="studio-shell-warnings"
                >
                  {activeWorld.report.warnings.map((w, idx) => (
                    <div key={`${w.stage}-${w.code}-${idx}`}>
                      <span className="font-mono font-semibold text-amber-300">
                        [{w.stage}/{w.code}]
                      </span>{" "}
                      {w.message}
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-3 text-xs text-slate-300 sm:grid-cols-3">
                <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/60 p-2.5">
                  <span className="font-semibold text-slate-200">
                    Lieux ({activeWorld.settlements.length}) :
                  </span>{" "}
                  {activeWorld.settlements.map((s) => s.title).join(", ") ||
                    "Aucun"}
                </div>
                <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/60 p-2.5">
                  <span className="font-semibold text-slate-200">
                    Points d&apos;intérêt ({activeWorld.pois.length}) :
                  </span>{" "}
                  {activeWorld.pois.map((p) => p.title).join(", ") || "Aucun"}
                </div>
                <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/60 p-2.5">
                  <span className="font-semibold text-slate-200">
                    Réseau &amp; eau :
                  </span>{" "}
                  {activeWorld.roads.segments.length} route(s),{" "}
                  {activeWorld.water.lakes.length} lac(s),{" "}
                  {activeWorld.water.rivers.length} rivière(s)
                </div>
              </div>
            </CardContent>
          </Card>
          ) : null}

          {/* G9 : Éditeur de Blueprint (formulaire + JSON) et Export World Package (.tlw) */}
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            <div className="xl:col-span-7">
              <BlueprintEditor
                transportFactory={transportFactory}
                initialBlueprint={activeBlueprint}
                initialWorld={activeWorld ?? undefined}
                initialCatalog={activeCatalog ?? undefined}
              />
            </div>
            <div className="xl:col-span-5">
              <ExportPanel />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
