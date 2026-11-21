"use client";

import { OrbitControls } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import type { AssetManifest, Socket } from "@terraloom/contracts";
import { Badge } from "@/components/ui";
import { CanvasGuard } from "@/features/viewer/CanvasErrorBoundary";
import { buildAssetProxyGeometry } from "@/features/viewer/proxy-geometry";
import { useWebGLSupport } from "@/features/viewer/webgl-support";
import {
  computeAssetDimensionsM,
  linearColorToCssRgb,
  linearColorToHex,
} from "./catalog-utils";

export interface ProxyPreview3DProps {
  asset: AssetManifest;
  disableWebGLCanvas?: boolean;
  initialWireframe?: boolean;
}

export interface ProxyGeometryMetrics {
  vertexCount: number;
  triangleCount: number;
  dimensionsM: [number, number, number];
}

/**
 * Calcule la géométrie proxy fusionnée d'un `AssetManifest` et extrait ses métriques
 * (sommets, triangles, dimensions englobantes).
 */
export function computeProxyPreviewMetrics(asset: AssetManifest): ProxyGeometryMetrics {
  const geometry = buildAssetProxyGeometry(asset);
  try {
    const positionAttr = geometry.getAttribute("position");
    const indexAttr = geometry.getIndex();
    const vertexCount = positionAttr ? positionAttr.count : 0;
    const indexCount = indexAttr ? indexAttr.count : vertexCount;
    const triangleCount = Math.floor(indexCount / 3);
    const dimensionsM = computeAssetDimensionsM(asset);
    return {
      vertexCount,
      triangleCount,
      dimensionsM,
    };
  } finally {
    geometry.dispose();
  }
}

/** Calcule l'extrémité du vecteur normal sortant (+Z local) d'un socket. */
function computeSocketNormalTip(socket: Socket, lengthM = 0.65): [number, number, number] {
  const quat = new THREE.Quaternion(
    socket.rotation[0],
    socket.rotation[1],
    socket.rotation[2],
    socket.rotation[3],
  );
  const normal = new THREE.Vector3(0, 0, lengthM).applyQuaternion(quat);
  return [
    socket.position[0] + normal.x,
    socket.position[1] + normal.y,
    socket.position[2] + normal.z,
  ];
}

function ProxySceneContent({
  asset,
  wireframe,
  showBounds,
  showSockets,
}: {
  asset: AssetManifest;
  wireframe: boolean;
  showBounds: boolean;
  showSockets: boolean;
}) {
  const geometry = useMemo(() => buildAssetProxyGeometry(asset), [asset]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  const [dx, dy, dz] = computeAssetDimensionsM(asset);
  const centerY = (asset.bounds.min[1] + asset.bounds.max[1]) * 0.5;
  const gridExtent = Math.max(8, Math.ceil(Math.max(dx, dz) * 1.8));

  return (
    <>
      <ambientLight intensity={0.7} />
      <directionalLight
        position={[dx * 1.6 + 6, dy * 1.8 + 10, dz * 1.6 + 8]}
        intensity={1.6}
        castShadow
      />
      <directionalLight position={[-8, 6, -8]} intensity={0.45} />

      <gridHelper
        args={[gridExtent, gridExtent, "#22c55e", "#1e293b"]}
        position={[0, 0, 0]}
      />

      <mesh
        geometry={geometry}
        castShadow={asset.castShadows}
        receiveShadow
      >
        <meshStandardMaterial
          vertexColors
          roughness={0.78}
          metalness={0.08}
          wireframe={wireframe}
        />
      </mesh>

      {showBounds ? (
        <mesh position={[0, centerY, 0]}>
          <boxGeometry args={[Math.max(0.05, dx), Math.max(0.05, dy), Math.max(0.05, dz)]} />
          <meshBasicMaterial color="#38bdf8" wireframe transparent opacity={0.55} />
        </mesh>
      ) : null}

      {showSockets
        ? asset.sockets.map((socket) => {
            const tip = computeSocketNormalTip(socket, Math.max(0.45, Math.min(dx, dz) * 0.2));
            const linePositions = new Float32Array([
              socket.position[0],
              socket.position[1],
              socket.position[2],
              tip[0],
              tip[1],
              tip[2],
            ]);
            return (
              <group key={socket.id}>
                <mesh position={socket.position}>
                  <sphereGeometry args={[0.14, 12, 10]} />
                  <meshBasicMaterial color="#f59e0b" />
                </mesh>
                <line>
                  <bufferGeometry>
                    <bufferAttribute
                      attach="attributes-position"
                      args={[linePositions, 3]}
                    />
                  </bufferGeometry>
                  <lineBasicMaterial color="#fbbf24" />
                </line>
              </group>
            );
          })
        : null}

      <OrbitControls
        makeDefault
        target={[0, centerY, 0]}
        enableDamping
        dampingFactor={0.08}
      />
    </>
  );
}

/**
 * Aperçu 3D interactif et projection orthographique 2D des primitives `ProxyShape[]`
 * d'un `AssetManifest`, avec visualisation de la boîte englobante et des connecteurs `sockets`.
 */
export function ProxyPreview3D({
  asset,
  disableWebGLCanvas = false,
  initialWireframe = false,
}: ProxyPreview3DProps) {
  const [viewMode, setViewMode] = useState<"3d" | "2d">(
    disableWebGLCanvas ? "2d" : "3d",
  );
  const [wireframe, setWireframe] = useState<boolean>(initialWireframe);
  const [showBounds, setShowBounds] = useState<boolean>(true);
  const [showSockets, setShowSockets] = useState<boolean>(true);
  // Sans WebGL, l'élévation 2D remplace automatiquement l'aperçu 3D.
  const webglSupport = useWebGLSupport();
  const canRender3D = !disableWebGLCanvas && webglSupport !== "unsupported";

  const metrics = useMemo(() => computeProxyPreviewMetrics(asset), [asset]);
  const [dx, dy, dz] = metrics.dimensionsM;
  const maxSpan = Math.max(dx, dy, dz, 2);
  const cameraDist = maxSpan * 1.45;
  const centerY = dy * 0.5;

  // Échelle pour le schéma SVG 2D (vue de face XY)
  const svgW = 360;
  const svgH = 220;
  const pad = 28;
  const scale2D = Math.min(
    (svgW - pad * 2) / Math.max(dx, 1),
    (svgH - pad * 2) / Math.max(dy, 1),
  );
  const groundY2D = svgH - pad;
  const centerX2D = svgW * 0.5;

  return (
    <div
      className="space-y-4"
      data-testid="proxy-preview-3d"
      data-asset-id={asset.id}
      data-proxy-shapes={asset.proxy.length}
      data-proxy-vertices={metrics.vertexCount}
      data-proxy-triangles={metrics.triangleCount}
    >
      {/* Barre d'outils de l'aperçu */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#223042] bg-[#0b0f14]/90 p-2.5">
        <div className="flex items-center gap-1.5" role="group" aria-label="Mode d'aperçu proxy">
          <button
            type="button"
            onClick={() => setViewMode("3d")}
            aria-pressed={viewMode === "3d"}
            data-testid="proxy-view-3d-btn"
            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
              viewMode === "3d"
                ? "border border-emerald-500/40 bg-emerald-500/20 text-emerald-300"
                : "border border-transparent text-slate-300 hover:bg-slate-800/70"
            }`}
          >
            Aperçu 3D (Proxy)
          </button>
          <button
            type="button"
            onClick={() => setViewMode("2d")}
            aria-pressed={viewMode === "2d"}
            data-testid="proxy-view-2d-btn"
            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
              viewMode === "2d"
                ? "border border-sky-500/40 bg-sky-500/20 text-sky-300"
                : "border border-transparent text-slate-300 hover:bg-slate-800/70"
            }`}
          >
            Élévation 2D (XY)
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setWireframe((w) => !w)}
            aria-pressed={wireframe}
            data-testid="proxy-toggle-wireframe"
            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
              wireframe
                ? "border border-amber-500/40 bg-amber-500/20 text-amber-300"
                : "border border-[#223042] bg-[#101720] text-slate-300 hover:text-white"
            }`}
          >
            Filaire
          </button>
          <button
            type="button"
            onClick={() => setShowBounds((b) => !b)}
            aria-pressed={showBounds}
            data-testid="proxy-toggle-bounds"
            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
              showBounds
                ? "border border-sky-500/40 bg-sky-500/20 text-sky-300"
                : "border border-[#223042] bg-[#101720] text-slate-300 hover:text-white"
            }`}
          >
            Boîte ({dx}×{dy}×{dz} m)
          </button>
          {asset.sockets.length > 0 ? (
            <button
              type="button"
              onClick={() => setShowSockets((s) => !s)}
              aria-pressed={showSockets}
              data-testid="proxy-toggle-sockets"
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                showSockets
                  ? "border border-amber-500/40 bg-amber-500/20 text-amber-300"
                  : "border border-[#223042] bg-[#101720] text-slate-300 hover:text-white"
              }`}
            >
              Sockets ({asset.sockets.length})
            </button>
          ) : null}
        </div>
      </div>

      {/* Zone de visualisation 3D / 2D */}
      <div className="relative h-72 w-full overflow-hidden rounded-xl border border-[#223042] bg-[#070b10] sm:h-80">
        {viewMode === "3d" && canRender3D ? (
          <CanvasGuard
            label={`Aperçu 3D du proxy ${asset.title}`}
            summary={`${asset.proxy.length} primitive${asset.proxy.length > 1 ? "s" : ""}, ${metrics.triangleCount} triangles, ${dx}×${dy}×${dz} m. L'élévation 2D reste disponible.`}
            resetKeys={[asset.id]}
          >
            {({ onCreated }) => (
              <Canvas
                shadows
                dpr={[1, 2]}
                onCreated={onCreated}
                aria-label={`Aperçu 3D interactif du proxy ${asset.title}`}
                role="img"
                camera={{
                  position: [cameraDist * 0.85, centerY + cameraDist * 0.55, -cameraDist * 0.95],
                  fov: 45,
                  near: 0.1,
                  far: maxSpan * 20,
                }}
              >
                <ProxySceneContent
                  asset={asset}
                  wireframe={wireframe}
                  showBounds={showBounds}
                  showSockets={showSockets}
                />
              </Canvas>
            )}
          </CanvasGuard>
        ) : (
          <div
            className="flex h-full w-full flex-col items-center justify-center p-4"
            data-testid="proxy-elevation-svg"
          >
            {viewMode === "3d" && webglSupport === "unsupported" ? (
              <p
                role="status"
                className="mb-2 text-center text-xs text-amber-300"
                data-testid="proxy-webgl-unsupported"
              >
                WebGL indisponible sur cet appareil : l&apos;élévation 2D remplace l&apos;aperçu 3D.
              </p>
            ) : null}
            <svg
              viewBox={`0 0 ${svgW} ${svgH}`}
              className="h-full max-h-64 w-full max-w-md"
              role="img"
              aria-label={`Élévation orthographique du proxy ${asset.title}`}
            >
              {/* Grille et ligne de sol Y = 0 */}
              <line
                x1={16}
                y1={groundY2D}
                x2={svgW - 16}
                y2={groundY2D}
                stroke="#22c55e"
                strokeWidth={1.5}
                strokeDasharray="4 3"
              />
              <text
                x={20}
                y={groundY2D + 14}
                fill="#64748b"
                fontSize={10}
                fontFamily="monospace"
              >
                Y = 0 m (pivot base-center)
              </text>

              {/* Boîte englobante AABB */}
              {showBounds ? (
                <rect
                  x={centerX2D - (dx * scale2D) / 2}
                  y={groundY2D - dy * scale2D}
                  width={Math.max(2, dx * scale2D)}
                  height={Math.max(2, dy * scale2D)}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                />
              ) : null}

              {/* Formes ProxyShape projetées en vue de face (X, Y) */}
              {asset.proxy.map((shape, index) => {
                const [sx, sy] = shape.size;
                const [ox, oy] = shape.offset;
                const w = Math.max(4, sx * scale2D);
                const h = Math.max(4, sy * scale2D);
                const cx = centerX2D + ox * scale2D;
                const cy = groundY2D - oy * scale2D;
                const fill = linearColorToCssRgb(shape.color);

                if (shape.primitive === "sphere") {
                  return (
                    <ellipse
                      key={`${shape.primitive}-${index}`}
                      cx={cx}
                      cy={cy}
                      rx={w / 2}
                      ry={h / 2}
                      fill={wireframe ? "none" : fill}
                      fillOpacity={0.88}
                      stroke="#e2e8f0"
                      strokeWidth={1}
                    />
                  );
                }

                if (shape.primitive === "cone" || shape.primitive === "prism") {
                  const pts = `${cx - w / 2},${cy + h / 2} ${cx},${cy - h / 2} ${cx + w / 2},${cy + h / 2}`;
                  return (
                    <polygon
                      key={`${shape.primitive}-${index}`}
                      points={pts}
                      fill={wireframe ? "none" : fill}
                      fillOpacity={0.88}
                      stroke="#e2e8f0"
                      strokeWidth={1}
                    />
                  );
                }

                return (
                  <rect
                    key={`${shape.primitive}-${index}`}
                    x={cx - w / 2}
                    y={cy - h / 2}
                    width={w}
                    height={h}
                    rx={shape.primitive === "cylinder" ? 3 : 1}
                    fill={wireframe ? "none" : fill}
                    fillOpacity={0.88}
                    stroke="#e2e8f0"
                    strokeWidth={1}
                  />
                );
              })}

              {/* Repères des sockets projetés */}
              {showSockets
                ? asset.sockets.map((socket) => {
                    const sx = centerX2D + socket.position[0] * scale2D;
                    const sy = groundY2D - socket.position[1] * scale2D;
                    return (
                      <g key={socket.id}>
                        <circle
                          cx={sx}
                          cy={sy}
                          r={4.5}
                          fill="#f59e0b"
                          stroke="#0f172a"
                          strokeWidth={1.5}
                        />
                        <text
                          x={sx + 7}
                          y={sy + 3}
                          fill="#fbbf24"
                          fontSize={10}
                          fontFamily="monospace"
                        >
                          {socket.id}
                        </text>
                      </g>
                    );
                  })
                : null}
            </svg>
          </div>
        )}

        {/* Légende superposée en bas du viewport */}
        <div className="pointer-events-none absolute right-3 bottom-2.5 left-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
          <span className="rounded-md border border-[#223042] bg-[#0b0f14]/85 px-2 py-0.5 font-mono">
            {asset.proxy.length} primitive{asset.proxy.length > 1 ? "s" : ""} · {metrics.vertexCount} sommets ·{" "}
            {metrics.triangleCount} triangles (proxy)
          </span>
          <span className="rounded-md border border-[#223042] bg-[#0b0f14]/85 px-2 py-0.5 font-mono text-emerald-300">
            Repère Y-up · Nord = -Z · Base Y = {asset.bounds.min[1]} m
          </span>
        </div>
      </div>

      {/* Détail des primitives ProxyShape[] */}
      <div className="space-y-2" data-testid="proxy-shapes-list">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
            Primitives du proxy ({asset.proxy.length})
          </h4>
          <span className="font-mono text-xs text-slate-400">
            Géométrie fusionnée : proxy:{asset.id}
          </span>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          {asset.proxy.map((shape, idx) => {
            const hex = linearColorToHex(shape.color);
            const cssRgb = linearColorToCssRgb(shape.color);
            return (
              <div
                key={`${shape.primitive}-${idx}`}
                data-testid={`proxy-shape-item-${idx}`}
                className="flex items-center justify-between gap-3 rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-2.5 text-xs"
              >
                <div className="flex items-center gap-2.5">
                  <span
                    className="h-5 w-5 shrink-0 rounded border border-white/20"
                    style={{ backgroundColor: cssRgb }}
                    title={`Couleur linéaire [${shape.color.join(", ")}] (${hex})`}
                  />
                  <div>
                    <div className="flex items-center gap-1.5">
                      <Badge variant="outline" className="font-mono text-[10px]">
                        #{idx + 1} {shape.primitive}
                      </Badge>
                      <span className="font-mono text-[11px] text-slate-400">{hex}</span>
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-slate-300">
                      taille [{shape.size.join(" × ")}] m · centre [{shape.offset.join(", ")}] m
                    </p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
