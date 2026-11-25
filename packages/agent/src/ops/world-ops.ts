/** Résolution d'un blueprint et rapport destiné à l'agent : structuré, borné, sans durée (reproductible). */
import { z, type CatalogSnapshot, type ContractIssue, type MapBlueprint, type WorldSolution } from "@terraloom/contracts";
import { createWorldSolver } from "@terraloom/world-solver";
import { TerraloomError } from "../errors";
import { byCodeUnit, safeMessage } from "../text";
import { PREVIEW_DEFAULT_PX, PREVIEW_MAX_PX, PREVIEW_MIN_PX, type Preview } from "../preview/render";
import { blueprintFields } from "./authoring-ops";

export const previewSizeField = z.number().int().min(PREVIEW_MIN_PX).max(PREVIEW_MAX_PX).default(PREVIEW_DEFAULT_PX).describe("Côté de l'image en pixels.");

export const PreviewInputSchema = z.strictObject({ ...blueprintFields, sizePx: previewSizeField });
export type PreviewInput = z.output<typeof PreviewInputSchema>;

export interface SolveContext {
  signal?: AbortSignal | undefined;
  onProgress?: ((stage: string, fraction: number) => void) | undefined;
}

export async function solveWorld(blueprint: MapBlueprint, catalog: CatalogSnapshot, ctx: SolveContext): Promise<WorldSolution> {
  try {
    return await createWorldSolver().solve(blueprint, catalog, {
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      ...(ctx.onProgress ? { onProgress: (p) => ctx.onProgress?.(p.stage, p.fraction) } : {}),
    });
  } catch (cause) {
    if (ctx.signal?.aborted) throw new TerraloomError("aborted", "opération annulée", { cause });
    throw cause;
  }
}

const round = (n: number, k = 10): number => Math.round(n * k) / k;
const MAX_LIST = 40;
const take = <T>(items: readonly T[]): { items: T[]; omitted: number } => ({ items: items.slice(0, MAX_LIST), omitted: Math.max(0, items.length - MAX_LIST) });

export interface WorldReport {
  worldId: string;
  catalogVersion: string;
  solver: { name: string; version: string };
  blueprintHash: string;
  seed: number;
  sizeM: number;
  terrain: { minHeightM: number; maxHeightM: number; seaLevelM: number | null; resolution: number };
  biomes: { id: string; areaPercent: number }[];
  water: { rivers: number; lakes: number };
  roads: { segments: number; bridges: number; totalKm: number };
  settlements: { items: { id: string; kind: string; buildings: number }[]; omitted: number };
  pois: { items: { id: string; assetId: string }[]; omitted: number };
  instances: { total: number; batches: number; byLayer: Record<string, number>; estimatedTriangles: number };
  assets: { used: number; withoutMesh: number };
  materials: { used: number; withoutTextures: number };
  invariants: { id: string; passed: boolean; detail: string | null }[];
  invariantsPassed: boolean;
  warnings: { items: { stage: string; code: string; message: string }[]; omitted: number };
  blueprintWarnings: ContractIssue[];
}

export function worldReport(w: WorldSolution, blueprintWarnings: ContractIssue[]): WorldReport {
  const counts = new Array<number>(w.terrain.biomeIds.length).fill(0);
  for (const b of w.terrain.biomeMap) counts[b] = (counts[b] ?? 0) + 1;
  const cells = Math.max(1, w.terrain.biomeMap.length);
  const byLayer: Record<string, number> = {};
  for (const b of w.instances) byLayer[b.layer] = (byLayer[b.layer] ?? 0) + b.count;
  let meters = 0;
  for (const s of w.roads.segments)
    for (let i = 1; i < s.points.length; i++) {
      const a = s.points[i - 1] as number[];
      const b = s.points[i] as number[];
      meters += Math.hypot((b[0] as number) - (a[0] as number), (b[2] as number) - (a[2] as number));
    }
  const assets = Object.values(w.palette.assets);
  const materials = Object.values(w.palette.materials);
  return {
    worldId: w.id,
    catalogVersion: w.catalogVersion,
    solver: { ...w.solver },
    blueprintHash: w.blueprintHash,
    seed: w.seed,
    sizeM: w.bounds.sizeM,
    terrain: { minHeightM: round(w.terrain.minHeightM), maxHeightM: round(w.terrain.maxHeightM), seaLevelM: w.terrain.seaLevelM, resolution: w.terrain.resolution },
    biomes: w.terrain.biomeIds.map((id, i) => ({ id, areaPercent: round(((counts[i] ?? 0) / cells) * 100) })).filter((b) => b.areaPercent > 0),
    water: { rivers: w.water.rivers.length, lakes: w.water.lakes.length },
    roads: { segments: w.roads.segments.length, bridges: w.roads.segments.filter((s) => s.isBridge).length, totalKm: round(meters / 1000, 100) },
    settlements: take(w.settlements.map((s) => ({ id: s.id, kind: s.kind, buildings: s.buildingCount }))),
    pois: take(w.pois.map((p) => ({ id: p.id, assetId: p.assetId }))),
    instances: { total: w.report.totalInstances, batches: w.report.totalBatches, byLayer: Object.fromEntries(Object.entries(byLayer).sort((a, b) => byCodeUnit(a[0], b[0]))), estimatedTriangles: w.report.estimatedTriangles },
    assets: { used: assets.length, withoutMesh: assets.filter((a) => a.lods.length === 0).length },
    materials: { used: materials.length, withoutTextures: materials.filter((m) => Object.values(m.maps).every((v) => v === null)).length },
    invariants: w.report.invariants.map((i) => ({ id: i.id, passed: i.passed, detail: i.detail === null ? null : safeMessage(i.detail) })),
    invariantsPassed: w.report.invariants.every((i) => i.passed),
    warnings: take(w.report.warnings.map((x) => ({ stage: x.stage, code: x.code, message: safeMessage(x.message) }))),
    blueprintWarnings,
  };
}

/** Limites honnêtes du résultat, à transmettre à l'utilisateur. */
export function worldNotices(r: WorldReport): string[] {
  const out: string[] = [];
  if (r.assets.withoutMesh > 0) out.push(`${r.assets.withoutMesh} des ${r.assets.used} assets n'ont pas encore de maillage : Godot les affiche par leur boîte englobante.`);
  if (r.materials.withoutTextures > 0) out.push(`${r.materials.withoutTextures} des ${r.materials.used} matériaux n'ont pas de textures : couleurs unies.`);
  if (!r.invariantsPassed) out.push("Au moins un invariant du solveur n'est pas tenu : voir `report.invariants`.");
  return out;
}

export function previewData(p: Preview) {
  return {
    sizePx: p.sizePx,
    metersPerPixel: p.metersPerPixel,
    scaleBarM: p.scaleBarM,
    orientation: "Nord en haut, Est à droite",
    legend: p.legend,
    spawn: p.spawnShown ? "disque rouge cerclé de blanc" : null,
    note: "Plan vu du dessus (disposition, relief, densités) : ce n'est pas l'aspect dans le moteur.",
  };
}
