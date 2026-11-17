"use client";

import "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import {
  INSTANCE_STRIDE,
  sampleTerrainHeight,
  type WorldSolution,
} from "@terraloom/contracts";
import type { ViewerPerformanceStats } from "./chunk-culling";
import {
  VIEWER_DISPLAY_LAYERS,
  getBiomeDisplayColor,
  type ViewerDisplayLayer,
} from "./splat-material";
import { STRESS_TARGET_INSTANCES } from "./stress";

export const DISPLAY_LAYER_LABELS: Record<ViewerDisplayLayer, string> = {
  default: "Standard",
  biomes: "Biomes",
  slope: "Pente",
  footprints: "Emprises",
};

export interface DebugOverlayProps {
  stats: ViewerPerformanceStats;
  displayLayer: ViewerDisplayLayer;
  onDisplayLayerChange: (layer: ViewerDisplayLayer) => void;
  chunkCullingEnabled?: boolean;
  onChunkCullingChange?: (enabled: boolean) => void;
  stressModeEnabled?: boolean;
  onStressModeChange?: (enabled: boolean) => void;
  wireframe?: boolean;
  onWireframeChange?: (wireframe: boolean) => void;
  biomeIds?: readonly string[];
  className?: string;
}

function toCssRgb(linearColor: readonly [number, number, number]): string {
  const r = Math.round(Math.min(1, Math.max(0, linearColor[0])) * 255);
  const g = Math.round(Math.min(1, Math.max(0, linearColor[1])) * 255);
  const b = Math.round(Math.min(1, Math.max(0, linearColor[2])) * 255);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Construit une géométrie filaire (`THREE.BufferGeometry` pour `THREE.LineSegments`)
 * représentant en 3D les emprises au sol des lieux (`settlements`) et des instances (`footprint`).
 */
export function buildFootprintsWireframeGeometry(
  world: Pick<
    WorldSolution,
    "terrain" | "settlements" | "instances" | "palette"
  >,
  maxInstancesPerBatch = 150,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const { terrain, settlements, instances, palette } = world;
  const liftY = 0.35;

  const pushSegment = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    r: number,
    g: number,
    b: number,
  ) => {
    positions.push(x0, y0, z0, x1, y1, z1);
    colors.push(r, g, b, r, g, b);
  };

  // 1. Contours des établissements
  for (const settlement of settlements) {
    const poly = settlement.boundary;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const ya = sampleTerrainHeight(terrain, a[0], a[1]) + liftY;
      const yb = sampleTerrainHeight(terrain, b[0], b[1]) + liftY;
      pushSegment(a[0], ya, a[1], b[0], yb, b[1], 0.1, 0.85, 0.92);
    }
  }

  // 2. Emprises des instances (rect ou circle)
  const circleSegments = 8;
  for (const batch of instances) {
    const asset = palette.assets[batch.assetId];
    const fp = asset?.placement.footprint;
    if (!fp) continue;

    const isBuilding =
      batch.layer === "building" || batch.layer === "infrastructure";
    const r = isBuilding ? 0.98 : 0.25;
    const g = isBuilding ? 0.28 : 0.92;
    const b = isBuilding ? 0.62 : 0.45;

    const step =
      batch.count > maxInstancesPerBatch
        ? Math.ceil(batch.count / maxInstancesPerBatch)
        : 1;

    for (let i = 0; i < batch.count; i += step) {
      const offset = i * INSTANCE_STRIDE;
      const px = batch.transforms[offset]!;
      const py = batch.transforms[offset + 1]! + liftY;
      const pz = batch.transforms[offset + 2]!;
      const qy = batch.transforms[offset + 4]!;
      const qw = batch.transforms[offset + 6]!;
      const sx = Math.abs(batch.transforms[offset + 7]!);
      const sz = Math.abs(batch.transforms[offset + 9]!);

      if (fp.shape === "rect") {
        const hx = fp.halfExtentsM[0] * sx;
        const hz = fp.halfExtentsM[1] * sz;
        const yaw = 2 * Math.atan2(qy, qw);
        const cosY = Math.cos(yaw);
        const sinY = Math.sin(yaw);

        const corners: Array<[number, number]> = [
          [-hx, -hz],
          [hx, -hz],
          [hx, hz],
          [-hx, hz],
        ];
        const worldCorners = corners.map(([lx, lz]) => [
          px + lx * cosY + lz * sinY,
          pz - lx * sinY + lz * cosY,
        ]);

        for (let c = 0; c < 4; c++) {
          const p0 = worldCorners[c]!;
          const p1 = worldCorners[(c + 1) % 4]!;
          pushSegment(p0[0]!, py, p0[1]!, p1[0]!, py, p1[1]!, r, g, b);
        }
      } else {
        const radius = fp.radiusM * Math.max(sx, sz);
        for (let s = 0; s < circleSegments; s++) {
          const a0 = (s / circleSegments) * Math.PI * 2;
          const a1 = ((s + 1) / circleSegments) * Math.PI * 2;
          const x0 = px + Math.cos(a0) * radius;
          const z0 = pz + Math.sin(a0) * radius;
          const x1 = px + Math.cos(a1) * radius;
          const z1 = pz + Math.sin(a1) * radius;
          pushSegment(x0, py, z0, x1, py, z1, r, g, b);
        }
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.name = "terraloom-footprints-wireframe";
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(positions, 3),
  );
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  return geometry;
}

/**
 * Composant 3D affichant en surimpression filaire les emprises au sol lorsque
 * le calque `footprints` est actif.
 */
export function FootprintsGizmo({
  world,
  visible,
}: {
  world: Pick<
    WorldSolution,
    "terrain" | "settlements" | "instances" | "palette"
  >;
  visible: boolean;
}) {
  const geometry = useMemo(
    () => (visible ? buildFootprintsWireframeGeometry(world) : null),
    [world, visible],
  );

  useEffect(() => {
    return () => {
      geometry?.dispose();
    };
  }, [geometry]);

  if (!visible || !geometry) {
    return null;
  }

  return (
    <lineSegments name="terraloom-footprints-gizmo" geometry={geometry}>
      <lineBasicMaterial vertexColors transparent opacity={0.9} />
    </lineSegments>
  );
}

/**
 * Panneau HUD de statistiques de performance (FPS, instances, lots, triangles),
 * de sélection de calque diagnostique (biomes, pente, emprises) et de test de charge (50k).
 */
export function DebugOverlay({
  stats,
  displayLayer,
  onDisplayLayerChange,
  chunkCullingEnabled = true,
  onChunkCullingChange,
  stressModeEnabled = false,
  onStressModeChange,
  wireframe = false,
  onWireframeChange,
  biomeIds = [],
  className = "pointer-events-auto w-72 rounded-xl border border-slate-800/90 bg-slate-950/90 p-3 text-xs text-slate-200 shadow-lg backdrop-blur",
}: DebugOverlayProps) {
  return (
    <aside
      className={className}
      data-testid="viewer-debug-overlay"
      data-display-layer={displayLayer}
      data-chunk-culling={chunkCullingEnabled ? "on" : "off"}
      data-stress-mode={stressModeEnabled ? "on" : "off"}
      aria-label="Statistiques et outils du viewer"
    >
      <div className="mb-2 flex items-center justify-between border-b border-slate-800 pb-1.5">
        <span className="font-semibold tracking-wide text-slate-100">
          Performance & Calques
        </span>
        <span
          data-testid="debug-stat-fps"
          className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-300"
        >
          {stats.fps} FPS · {stats.frameTimeMs.toFixed(1)} ms
        </span>
      </div>

      {/* Compteurs : instances, lots, chunks, triangles */}
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-lg bg-slate-900/80 p-2 font-mono text-[11px]">
        <div>
          <dt className="font-sans text-[10px] text-slate-400">Instances</dt>
          <dd data-testid="debug-stat-instances" className="text-slate-100">
            {stats.visibleInstances.toLocaleString("fr-FR")} /{" "}
            {stats.totalInstances.toLocaleString("fr-FR")}
          </dd>
        </div>

        <div>
          <dt className="font-sans text-[10px] text-slate-400">
            Lots (draw calls)
          </dt>
          <dd data-testid="debug-stat-batches" className="text-slate-100">
            {stats.visibleBatches} / {stats.totalBatches}
          </dd>
        </div>

        <div>
          <dt className="font-sans text-[10px] text-slate-400">Triangles</dt>
          <dd data-testid="debug-stat-triangles" className="text-slate-100">
            {stats.visibleTriangles.toLocaleString("fr-FR")} /{" "}
            {stats.totalTriangles.toLocaleString("fr-FR")}
          </dd>
        </div>

        <div>
          <dt className="font-sans text-[10px] text-slate-400">
            Chunks visibles
          </dt>
          <dd data-testid="debug-stat-chunks" className="text-slate-100">
            {stats.visibleChunks} / {stats.totalChunks}
          </dd>
        </div>
      </dl>

      {/* Sélecteur de calques d'affichage */}
      <div className="mt-2.5">
        <div className="mb-1 text-[11px] font-medium text-slate-300">
          Calque d&apos;affichage
        </div>
        <div
          className="grid grid-cols-4 gap-1"
          role="group"
          aria-label="Calque d'affichage"
        >
          {VIEWER_DISPLAY_LAYERS.map((layer) => {
            const active = layer === displayLayer;
            return (
              <button
                key={layer}
                type="button"
                data-testid={`debug-layer-btn-${layer}`}
                aria-pressed={active}
                onClick={() => onDisplayLayerChange(layer)}
                className={`rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? "border border-emerald-500/50 bg-emerald-500/20 text-emerald-300"
                    : "border border-slate-800 bg-slate-900/80 text-slate-300 hover:bg-slate-800 hover:text-white"
                }`}
              >
                {DISPLAY_LAYER_LABELS[layer]}
              </button>
            );
          })}
        </div>
      </div>

      {/* Légende contextuelle du calque actif */}
      {displayLayer === "biomes" && biomeIds.length > 0 ? (
        <div
          data-testid="debug-legend-biomes"
          className="mt-2 flex flex-wrap gap-1.5 rounded-lg border border-slate-800/80 bg-slate-900/60 p-1.5 text-[10px] text-slate-300"
        >
          {biomeIds.map((biomeId, idx) => (
            <span key={biomeId} className="inline-flex items-center gap-1">
              <span
                className="h-2.5 w-2.5 rounded-sm"
                style={{
                  backgroundColor: toCssRgb(getBiomeDisplayColor(biomeId, idx)),
                }}
              />
              {biomeId}
            </span>
          ))}
        </div>
      ) : null}

      {displayLayer === "slope" ? (
        <div
          data-testid="debug-legend-slope"
          className="mt-2 flex items-center justify-between rounded-lg border border-slate-800/80 bg-slate-900/60 p-1.5 text-[10px] text-slate-300"
        >
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-emerald-500" />
            0–8° plat
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-amber-400" />
            8–25° moyen
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-rose-500" />
            &gt;25° raide
          </span>
        </div>
      ) : null}

      {displayLayer === "footprints" ? (
        <div
          data-testid="debug-legend-footprints"
          className="mt-2 flex flex-wrap items-center justify-between gap-1 rounded-lg border border-slate-800/80 bg-slate-900/60 p-1.5 text-[10px] text-slate-300"
        >
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-cyan-400" />
            Lieux
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-amber-400" />
            Routes
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-pink-500" />
            Bâti
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-emerald-400" />
            Nature
          </span>
        </div>
      ) : null}

      {/* Options : élimination par chunk, filaire, stress test 50 000 instances */}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 pt-1">
        {onChunkCullingChange ? (
          <button
            type="button"
            data-testid="debug-toggle-culling"
            aria-pressed={chunkCullingEnabled}
            onClick={() => onChunkCullingChange(!chunkCullingEnabled)}
            className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
              chunkCullingEnabled
                ? "border border-sky-500/40 bg-sky-500/15 text-sky-300"
                : "border border-slate-800 bg-slate-900 text-slate-400"
            }`}
          >
            Culling chunks : {chunkCullingEnabled ? "Actif" : "Inactif"}
          </button>
        ) : null}

        {onWireframeChange ? (
          <button
            type="button"
            data-testid="debug-toggle-wireframe"
            aria-pressed={wireframe}
            onClick={() => onWireframeChange(!wireframe)}
            className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
              wireframe
                ? "border border-indigo-500/40 bg-indigo-500/15 text-indigo-300"
                : "border border-slate-800 bg-slate-900 text-slate-400"
            }`}
          >
            Filaire
          </button>
        ) : null}

        {onStressModeChange ? (
          <button
            type="button"
            data-testid="debug-toggle-stress"
            aria-pressed={stressModeEnabled}
            onClick={() => onStressModeChange(!stressModeEnabled)}
            className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
              stressModeEnabled
                ? "border border-amber-500/50 bg-amber-500/20 text-amber-300"
                : "border border-slate-800 bg-slate-900 text-slate-300 hover:bg-slate-800"
            }`}
          >
            Stress {STRESS_TARGET_INSTANCES.toLocaleString("fr-FR")}
          </button>
        ) : null}
      </div>
    </aside>
  );
}
