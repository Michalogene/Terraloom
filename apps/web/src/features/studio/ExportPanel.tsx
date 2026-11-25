"use client";

import type { ExportTarget, WorldSolution } from "@terraloom/contracts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui";
import { triggerBrowserDownload } from "./download";
import { useStudioStore } from "./store";

export interface TargetMetadata {
  target: ExportTarget;
  title: string;
  engineVersion: string;
  instancingTech: string;
  spaceNote: string;
}

export const EXPORT_TARGETS_METADATA: readonly TargetMetadata[] = [
  {
    target: "godot",
    title: "Godot Engine",
    engineVersion: "Godot 4.x",
    instancingTech: "MultiMeshInstance3D + HeightMapShape3D",
    spaceNote: "Main droite, +Y haut, mètres (identité)",
  },
  {
    target: "unity",
    title: "Unity",
    engineVersion: "Unity 6",
    instancingTech: "RenderMeshInstanced + TerrainData",
    spaceNote: "Main gauche, +Y haut, mètres (axe horizontal inversé)",
  },
  {
    target: "unreal",
    title: "Unreal Engine",
    engineVersion: "Unreal 5.x",
    instancingTech: "HierarchicalInstancedStaticMesh + Landscape R16",
    spaceNote: "Main gauche, +Z haut, centimètres (Y↔Z, ×100)",
  },
  {
    target: "generic",
    title: "World Package brut",
    engineVersion: "Format .tlw 1.0",
    instancingTech: "Tampons TRS_F32_10 + height.r16",
    spaceNote: "Espace canonique glTF (+Y haut, Nord = -Z)",
  },
];

export interface ExportPanelProps {
  /** Monde à exporter (fiche d'une map) ; sinon celui du Studio. */
  world?: WorldSolution | null;
}

export function ExportPanel({ world: worldProp }: ExportPanelProps = {}) {
  const liveState = useStudioStore.getState();
  const subWorld = useStudioStore((s) => s.world);
  const subExportTarget = useStudioStore((s) => s.exportTarget);
  const subEmbedAssets = useStudioStore((s) => s.embedAssets);
  const subExportStatus = useStudioStore((s) => s.exportStatus);
  const subExportError = useStudioStore((s) => s.exportError);
  const subLastExportResult = useStudioStore((s) => s.lastExportResult);

  const world =
    worldProp !== undefined ? worldProp : (subWorld ?? liveState.world ?? null);
  const exportTarget =
    subExportTarget !== "godot" ? subExportTarget : liveState.exportTarget;
  const embedAssets = subEmbedAssets || liveState.embedAssets;
  const exportStatus =
    subExportStatus !== "idle" ? subExportStatus : liveState.exportStatus;
  const exportError = subExportError ?? liveState.exportError;
  const lastExportResult = subLastExportResult ?? liveState.lastExportResult;

  const setExportTarget = useStudioStore((s) => s.setExportTarget);
  const setEmbedAssets = useStudioStore((s) => s.setEmbedAssets);
  const exportCurrentWorld = useStudioStore((s) => s.exportCurrentWorld);

  const selectedMeta =
    EXPORT_TARGETS_METADATA.find((m) => m.target === exportTarget) ??
    EXPORT_TARGETS_METADATA[0]!;

  const isExporting = exportStatus === "exporting";

  const handleExport = async (targetOverride?: ExportTarget) => {
    await exportCurrentWorld({
      target: targetOverride ?? exportTarget,
      embedAssets,
      world: worldProp,
    });
  };

  const handleRedownloadLastZip = () => {
    if (!lastExportResult) return;
    triggerBrowserDownload(
      lastExportResult.zipBytes,
      lastExportResult.filename,
    );
  };

  return (
    <Card data-testid="studio-export-panel">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Badge variant="emerald">Export World Package (.tlw)</Badge>
          <span
            className="font-mono text-xs text-slate-400"
            data-testid="studio-export-status"
          >
            statut : {exportStatus}
          </span>
        </div>
        <CardTitle className="mt-1.5 text-base">
          Exporter vers Godot, Unity ou Unreal
        </CardTitle>
        <CardDescription>
          Sérialise la `WorldSolution` via `getEngine().exporters[cible]` et
          empaquette les tampons dans une archive ZIP prête à importer.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Sélecteur de moteur cible */}
        <div
          className="grid grid-cols-1 gap-2 sm:grid-cols-2"
          role="radiogroup"
          aria-label="Moteur cible d'export"
        >
          {EXPORT_TARGETS_METADATA.map((item) => {
            const active = exportTarget === item.target;
            return (
              <button
                key={item.target}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`export-target-${item.target}`}
                onClick={() => setExportTarget(item.target)}
                className={`flex flex-col items-start rounded-lg border p-3 text-left transition-colors ${
                  active
                    ? "border-emerald-500/50 bg-emerald-500/15 text-slate-100"
                    : "border-[#223042] bg-[#0b0f14]/70 text-slate-300 hover:border-slate-600"
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100">
                    {item.title}
                  </span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                    {item.engineVersion}
                  </span>
                </div>
                <span className="mt-1 font-mono text-[11px] text-slate-400">
                  {item.instancingTech}
                </span>
              </button>
            );
          })}
        </div>

        {/* Détails de conversion d'espace pour la cible active */}
        <div
          className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 text-xs"
          data-testid="export-target-details"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-emerald-300">
              Cible : {selectedMeta.title} ({selectedMeta.target})
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              {world ? `${world.report.totalInstances} instances` : "—"}
            </span>
          </div>
          <p className="mt-1 text-slate-300">
            <span className="text-slate-400">Espace :</span>{" "}
            {selectedMeta.spaceNote}
          </p>
        </div>

        {/* Option d'embarquement des assets GLB/PBR */}
        <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#223042] bg-[#0b0f14]/60 p-2.5 text-xs text-slate-200">
          <input
            type="checkbox"
            data-testid="export-embed-assets"
            checked={embedAssets}
            onChange={(e) => setEmbedAssets(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-emerald-500 focus:ring-emerald-400"
          />
          <span>
            <span className="font-medium text-slate-100">
              Embarquer les GLB et textures PBR (`embedAssets`)
            </span>
            <span className="mt-0.5 block text-[11px] text-slate-400">
              Si décoché, le paquet référence les URL du CDN avec cache par
              empreinte SHA-256.
            </span>
          </span>
        </label>

        {/* Bouton principal + raccourcis Godot / Unity / Unreal */}
        <div className="space-y-2">
          <Button
            type="button"
            variant="primary"
            className="w-full"
            data-testid="export-download-zip-button"
            disabled={isExporting || !world}
            onClick={() => void handleExport()}
          >
            {isExporting
              ? `Génération de l'archive ${selectedMeta.title}…`
              : `Exporter & Télécharger .tlw (${selectedMeta.title})`}
          </Button>

          <div className="grid grid-cols-3 gap-1.5">
            {(["godot", "unity", "unreal"] as const).map((target) => (
              <Button
                key={target}
                type="button"
                variant="outline"
                size="sm"
                data-testid={`export-quick-${target}`}
                disabled={isExporting || !world}
                onClick={() => void handleExport(target)}
              >
                Zip {target.charAt(0).toUpperCase() + target.slice(1)}
              </Button>
            ))}
          </div>
        </div>

        {exportError ? (
          <div
            className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-200"
            data-testid="studio-export-error"
            role="alert"
          >
            {exportError}
          </div>
        ) : null}

        {/* Résumé de la dernière archive générée */}
        {lastExportResult ? (
          <div
            className="space-y-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs"
            data-testid="studio-export-result"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className="font-mono font-semibold text-emerald-200"
                data-testid="studio-export-filename"
              >
                {lastExportResult.filename}
              </span>
              <Badge variant="emerald">
                {lastExportResult.zipBytes.byteLength} octets ZIP
              </Badge>
            </div>

            <ul
              className="space-y-1 rounded border border-[#223042] bg-[#0b0f14]/80 p-2 font-mono text-[11px] text-slate-300"
              data-testid="studio-export-file-list"
            >
              {lastExportResult.files.map((file) => (
                <li
                  key={file.path}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="truncate text-slate-200">{file.path}</span>
                  <span className="text-slate-400">
                    {file.data.byteLength} o
                  </span>
                </li>
              ))}
            </ul>

            <div className="flex justify-end">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="studio-export-redownload"
                onClick={handleRedownloadLastZip}
              >
                Télécharger à nouveau l&apos;archive
              </Button>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
