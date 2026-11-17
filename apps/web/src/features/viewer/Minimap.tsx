"use client";

import type { Vec2, Vec3, WorldSolution } from "@terraloom/contracts";

export interface MinimapPoint {
  x: number;
  y: number;
}

export interface MinimapProps {
  world: Pick<
    WorldSolution,
    "id" | "title" | "bounds" | "water" | "roads" | "settlements" | "pois" | "gameplay"
  >;
  sizePx?: number;
  cameraPosition?: readonly [number, number, number] | null;
  className?: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Projette un point monde `(x, z)` dans le repère 2D de la minimap (`[0..sizePx]`).
 * Convention d'espace monde : Nord = -Z (en haut, y = 0), Est = +X (à droite, x = sizePx).
 */
export function worldToMinimapCoords(
  x: number,
  z: number,
  worldSizeM: number,
  sizePx = 180,
): MinimapPoint {
  const safeWorldSize = Math.max(1, worldSizeM);
  const nx = clamp((x + safeWorldSize / 2) / safeWorldSize, 0, 1);
  const nz = clamp((z + safeWorldSize / 2) / safeWorldSize, 0, 1);
  return {
    x: Math.round(nx * sizePx * 100) / 100,
    y: Math.round(nz * sizePx * 100) / 100,
  };
}

/**
 * Convertit un polygone 2D monde (`Vec2[]`, ex. contour de lac ou d'établissement)
 * en chaîne `points` SVG.
 */
export function polygonToMinimapPoints(
  polygon: readonly Vec2[],
  worldSizeM: number,
  sizePx = 180,
): string {
  return polygon
    .map(([x, z]) => {
      const pt = worldToMinimapCoords(x, z, worldSizeM, sizePx);
      return `${pt.x},${pt.y}`;
    })
    .join(" ");
}

/**
 * Convertit une polyligne 3D monde (`Vec3[]`, ex. tronçon de route ou rivière)
 * en chemin SVG (`M x0 y0 L x1 y1 ...`).
 */
export function polyline3DToMinimapPath(
  points: readonly Vec3[],
  worldSizeM: number,
  sizePx = 180,
): string {
  if (points.length === 0) {
    return "";
  }
  return points
    .map(([x, , z], idx) => {
      const pt = worldToMinimapCoords(x, z, worldSizeM, sizePx);
      return `${idx === 0 ? "M" : "L"} ${pt.x} ${pt.y}`;
    })
    .join(" ");
}

/**
 * Minimap vectorielle 2D affichant l'eau (lacs et rivières), le réseau routier
 * et les lieux résolus (établissements et points d'intérêt).
 */
export function Minimap({
  world,
  sizePx = 180,
  cameraPosition = null,
  className = "pointer-events-auto rounded-xl border border-slate-800/90 bg-slate-950/90 p-2.5 text-slate-200 shadow-lg backdrop-blur",
}: MinimapProps) {
  const { bounds, water, roads, settlements, pois, gameplay } = world;
  const worldSizeM = bounds.sizeM;
  const chunksPerSide = Math.max(
    1,
    Math.min(16, Math.round(bounds.sizeM / bounds.chunkSizeM)),
  );

  const spawn = gameplay.spawnPoints[0] ?? null;
  const spawnPt = spawn
    ? worldToMinimapCoords(
        spawn.position[0],
        spawn.position[2],
        worldSizeM,
        sizePx,
      )
    : null;

  const camPt = cameraPosition
    ? worldToMinimapCoords(
        cameraPosition[0],
        cameraPosition[2],
        worldSizeM,
        sizePx,
      )
    : null;

  return (
    <div
      className={className}
      data-testid="viewer-minimap"
      data-world-size={worldSizeM}
      data-lake-count={water.lakes.length}
      data-road-count={roads.segments.length}
      data-settlement-count={settlements.length}
      data-poi-count={pois.length}
    >
      <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-slate-300">
        <span>Minimap · {Math.round(worldSizeM)} m</span>
        <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-emerald-400">
          N ↑
        </span>
      </div>

      <svg
        width={sizePx}
        height={sizePx}
        viewBox={`0 0 ${sizePx} ${sizePx}`}
        role="img"
        aria-label={`Minimap de ${world.title}`}
        className="block rounded-lg border border-slate-800 bg-slate-900/95"
      >
        {/* Grille des chunks */}
        <g data-testid="minimap-chunk-grid" stroke="#1e293b" strokeWidth={0.75}>
          {Array.from({ length: chunksPerSide - 1 }, (_, idx) => {
            const pos = ((idx + 1) / chunksPerSide) * sizePx;
            return (
              <g key={idx}>
                <line x1={pos} y1={0} x2={pos} y2={sizePx} />
                <line x1={0} y1={pos} x2={sizePx} y2={pos} />
              </g>
            );
          })}
        </g>

        {/* Eau : rivières et lacs */}
        <g data-testid="minimap-water-layer">
          {water.rivers.map((river) => (
            <path
              key={river.id}
              data-testid={`minimap-river-${river.id}`}
              d={polyline3DToMinimapPath(river.points, worldSizeM, sizePx)}
              fill="none"
              stroke="#38bdf8"
              strokeWidth={Math.max(1.5, (river.widthM / worldSizeM) * sizePx)}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.85}
            />
          ))}
          {water.lakes.map((lake) => (
            <polygon
              key={lake.id}
              data-testid={`minimap-lake-${lake.id}`}
              points={polygonToMinimapPoints(lake.polygon, worldSizeM, sizePx)}
              fill="#0284c7"
              fillOpacity={0.65}
              stroke="#38bdf8"
              strokeWidth={1.2}
            />
          ))}
        </g>

        {/* Réseau routier */}
        <g data-testid="minimap-roads-layer">
          {roads.segments.map((seg) => {
            const isMain =
              seg.roadClass === "highway" || seg.roadClass === "road";
            const strokeColor = seg.isBridge
              ? "#fbbf24"
              : isMain
                ? "#f59e0b"
                : "#d97706";
            const strokeWidth = isMain ? 2.2 : 1.4;
            return (
              <path
                key={seg.id}
                data-testid={`minimap-road-${seg.id}`}
                data-road-class={seg.roadClass}
                d={polyline3DToMinimapPath(seg.points, worldSizeM, sizePx)}
                fill="none"
                stroke={strokeColor}
                strokeWidth={strokeWidth}
                strokeDasharray={seg.roadClass === "path" ? "3 2" : undefined}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            );
          })}
        </g>

        {/* Lieux : établissements (settlements) */}
        <g data-testid="minimap-settlements-layer">
          {settlements.map((settlement) => {
            const centerPt = worldToMinimapCoords(
              settlement.center[0],
              settlement.center[2],
              worldSizeM,
              sizePx,
            );
            const radiusPx = Math.max(
              4,
              (settlement.radiusM / worldSizeM) * sizePx,
            );
            return (
              <g
                key={settlement.id}
                data-testid={`minimap-settlement-${settlement.id}`}
              >
                <polygon
                  points={polygonToMinimapPoints(
                    settlement.boundary,
                    worldSizeM,
                    sizePx,
                  )}
                  fill="#10b981"
                  fillOpacity={0.22}
                  stroke="#34d399"
                  strokeWidth={1.2}
                />
                <circle
                  cx={centerPt.x}
                  cy={centerPt.y}
                  r={Math.min(radiusPx, 3.2)}
                  fill="#6ee7b7"
                />
                <text
                  x={centerPt.x}
                  y={Math.max(10, centerPt.y - radiusPx - 3)}
                  textAnchor="middle"
                  fill="#ecfdf5"
                  fontSize={8.5}
                  fontWeight={600}
                >
                  {settlement.title}
                </text>
              </g>
            );
          })}
        </g>

        {/* Lieux : points d'intérêt (POIs) */}
        <g data-testid="minimap-pois-layer">
          {pois.map((poi) => {
            const pt = worldToMinimapCoords(
              poi.position[0],
              poi.position[2],
              worldSizeM,
              sizePx,
            );
            return (
              <g key={poi.id} data-testid={`minimap-poi-${poi.id}`}>
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={3.2}
                  fill="#f43f5e"
                  stroke="#ffe4e6"
                  strokeWidth={1}
                />
                <text
                  x={pt.x}
                  y={Math.max(10, pt.y - 5)}
                  textAnchor="middle"
                  fill="#fda4af"
                  fontSize={8}
                  fontWeight={500}
                >
                  {poi.title}
                </text>
              </g>
            );
          })}
        </g>

        {/* Point d'apparition */}
        {spawnPt ? (
          <circle
            data-testid="minimap-spawn-point"
            cx={spawnPt.x}
            cy={spawnPt.y}
            r={2.5}
            fill="#a855f7"
            stroke="#f3e8ff"
            strokeWidth={0.9}
          />
        ) : null}

        {/* Position courante de la caméra */}
        {camPt ? (
          <circle
            data-testid="minimap-camera-point"
            cx={camPt.x}
            cy={camPt.y}
            r={3}
            fill="#38bdf8"
            stroke="#ffffff"
            strokeWidth={1}
          />
        ) : null}
      </svg>

      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-sky-500" />
          Eau ({water.lakes.length})
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-0.5 w-2.5 bg-amber-400" />
          Routes ({roads.segments.length})
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-emerald-400" />
          Lieux ({settlements.length + pois.length})
        </span>
      </div>
    </div>
  );
}
