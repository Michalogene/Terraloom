/**
 * Assemblage du WorldSolver : MapBlueprint + catalogue -> WorldSolution — ARCHITECTURE.md §3.
 *
 * Neuf étapes dans l'ordre de `SOLVER_STAGES`, progression et annulation entre chaque étape
 * (le fil d'exécution est rendu à la boucle d'événements : un `AbortSignal` déclenché depuis
 * l'interface est vu avant l'étape suivante). La validation prouve les invariants ; un échec fait
 * rejouer l'étape fautive (`sites`, `urban` ou `scatter`) avec une sous-graine dérivée, au plus
 * `MAX_REPLAYS` fois, le terrain étant d'abord restauré tel qu'il était avant cette étape.
 *
 * DÉTERMINISTE : (blueprint canonique, catalogue, version du solveur) => même solution, octet
 * pour octet — à l'exception de `generatedAt`, `report.durationMs` et `report.stageTimingsMs`,
 * qui mesurent l'exécution et ne servent à aucun calcul. Aucune E/S, aucune API Node : le
 * solveur tourne dans un Web Worker comme dans Node.
 */
import {
  CONTRACTS_VERSION,
  MapBlueprintSchema,
  SOLVER_STAGES,
  deriveSeed,
  validateBlueprintReferences,
  type AssetManifest,
  type CatalogSnapshot,
  type ContractIssue,
  type MapBlueprint,
  type MaterialDef,
  type SolveOptions,
  type SolveProgress,
  type SolveReport,
  type SolverStage,
  type Vec2,
  type Vec3,
  type WorldSolution,
  type WorldSolverEngine,
} from "@terraloom/contracts";
import { hashBlueprint } from "./core/hash";
import { solveBiomes, type BiomeStageResult } from "./stages/biomes";
import { solveHydrology, type HydrologyResult } from "./stages/hydrology";
import { buildTerrainMasks } from "./stages/masks";
import { solveLighting, type LightingStageResult } from "./stages/lighting";
import { solveRoads, type RoadStageResult } from "./stages/roads";
import { solveCover, type CoverStageResult } from "./stages/cover";
import { buildInstanceBatches, chunkSizeFor, solveScatter, type PlacedInstance, type ScatterStageResult } from "./stages/scatter";
import { solveSites, type SitesResult } from "./stages/sites";
import { assertTerrainResolution, solveTerrain, type SolverWarning, type TerrainStageResult } from "./stages/terrain";
import { PAD_STEP_MAX_M, solveUrban, type UrbanStageResult } from "./stages/urban";
import { validateWorld, type GroundCheck, type ReachTarget, type ReplayStage, type ValidationResult } from "./stages/validate";
import { WORLD_SOLVER_NAME, WORLD_SOLVER_VERSION } from "./version";

export { WORLD_SOLVER_NAME, WORLD_SOLVER_VERSION };

/** Résolution du terrain (sommets par côté) selon le niveau de performance. */
export const DEFAULT_TERRAIN_RESOLUTION: Readonly<Record<MapBlueprint["world"]["perfTier"], number>> = { low: 257, medium: 513, high: 1025 };

/** Rejeux d'étape autorisés quand un invariant échoue. */
export const MAX_REPLAYS = 2;

/** Triangles estimés d'une forme proxy, quand l'asset n'a pas encore de LOD publié. */
const PROXY_TRIANGLES = { box: 12, prism: 8, cylinder: 64, cone: 32, sphere: 448 } as const;

/** Blueprint refusé avant tout calcul (schéma ou intégrité référentielle). */
export class BlueprintValidationError extends Error {
  readonly issues: ContractIssue[];
  constructor(issues: ContractIssue[]) {
    super(`blueprint invalide : ${issues.map((i) => `${i.path || "(racine)"} — ${i.message}`).join(" ; ")}`);
    this.name = "BlueprintValidationError";
    this.issues = issues;
  }
}

export interface WorldSolverConfig {
  /** Horloge murale (ms depuis l'époque) pour `generatedAt`. Défaut : Date.now. */
  clock?: () => number;
  /** Chronomètre (ms) pour les durées du rapport. Défaut : performance.now. */
  timer?: () => number;
}

/** Intermédiaires d'une résolution complète (diagnostic, tests). */
export interface SolveTrace {
  terrain: TerrainStageResult;
  hydro: HydrologyResult;
  biomes: BiomeStageResult;
  sites: SitesResult;
  roads: RoadStageResult;
  urban: UrbanStageResult;
  scatter: ScatterStageResult;
  cover: CoverStageResult;
  lighting: LightingStageResult;
  validation: ValidationResult;
  /** Instances dans l'ordre de pose (urbanisme puis dispersion), Y recalé sur le terrain final. */
  instances: PlacedInstance[];
  ground: GroundCheck[];
  /** Étapes rejouées, dans l'ordre. */
  replays: ReplayStage[];
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

/** Rend la main à la boucle d'événements (Web Worker comme Node). */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function trianglesOf(asset: AssetManifest): number {
  const lod0 = asset.lods[0];
  if (lod0) return lod0.triangles;
  let t = 0;
  for (const p of asset.proxy) t += PROXY_TRIANGLES[p.primitive];
  return t;
}

/** Plus grande distance du pivot à un coin de la boîte englobante (borne du sommet d'un objet incliné). */
function pivotReach(asset: AssetManifest): number {
  const { min, max } = asset.bounds;
  const ax = Math.max(Math.abs(min[0]), Math.abs(max[0]));
  const ay = Math.max(Math.abs(min[1]), Math.abs(max[1]));
  const az = Math.max(Math.abs(min[2]), Math.abs(max[2]));
  return Math.sqrt(ax * ax + ay * ay + az * az);
}

/** Lacet (°, [0, 360)) qui tourne l'avant (−Z local) vers la direction (dx, dz). */
function yawToward(dx: number, dz: number): number {
  if (dx === 0 && dz === 0) return 0;
  const y = (Math.atan2(-dx, -dz) * 180) / Math.PI;
  return y < 0 ? y + 360 : y;
}

/** Identifiant de monde : `<id du blueprint>-world`, slug valide d'au plus 96 caractères. */
function worldId(blueprintId: string): string {
  return `${blueprintId.slice(0, 90).replace(/[._-]+$/, "")}-world`;
}

/**
 * Le moteur de génération. `solve` est asynchrone pour la progression et l'annulation ; le
 * calcul lui-même est synchrone entre deux étapes.
 */
export function createWorldSolver(config: WorldSolverConfig = {}): WorldSolverEngine & {
  /** Comme `solve`, en rendant aussi les intermédiaires de chaque étape. */
  solveWithTrace(blueprint: MapBlueprint, catalog: CatalogSnapshot, options?: SolveOptions): Promise<{ solution: WorldSolution; trace: SolveTrace }>;
} {
  const clock = config.clock ?? (() => Date.now());
  const timer = config.timer ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));

  async function run(input: MapBlueprint, catalog: CatalogSnapshot, options: SolveOptions = {}): Promise<{ solution: WorldSolution; trace: SolveTrace }> {
    const t0 = timer();
    const signal = options.signal;
    if (signal?.aborted) throw abortError(signal);

    // ---- entrée : schéma et intégrité référentielle (les ids de catalogue inconnus ne sont que des avertissements des étapes)
    const parsed = MapBlueprintSchema.safeParse(input);
    if (!parsed.success) throw new BlueprintValidationError(parsed.error.issues.map((i) => ({ path: i.path.join("."), code: String(i.code), message: i.message })));
    const bp = parsed.data;
    const fatal = validateBlueprintReferences(bp, catalog).filter((i) => i.code !== "unknown_catalog_id");
    if (fatal.length > 0) throw new BlueprintValidationError(fatal);
    const resolution = options.terrainResolution ?? DEFAULT_TERRAIN_RESOLUTION[bp.world.perfTier];
    assertTerrainResolution(resolution);

    const timings: Record<string, number> = {};
    const count = SOLVER_STAGES.length;
    const progress = (stage: SolverStage, message: string, fraction?: number) => {
      const stageIndex = SOLVER_STAGES.indexOf(stage);
      const p: SolveProgress = { stage, stageIndex, stageCount: count, fraction: fraction ?? stageIndex / count, message };
      options.onProgress?.(p);
    };
    async function step<T>(stage: SolverStage, message: string, fn: () => T): Promise<T> {
      if (signal?.aborted) throw abortError(signal);
      progress(stage, message);
      await yieldToEventLoop();
      if (signal?.aborted) throw abortError(signal);
      const s = timer();
      const out = fn();
      timings[stage] = (timings[stage] ?? 0) + (timer() - s);
      return out;
    }

    // ---- étapes 1 à 3
    const terrain = await step("terrain", "Relief et érosion…", () => solveTerrain(bp, { resolution }));
    const preHydrology = terrain.heights.data.slice();
    const hydro = await step("hydrology", "Rivières et lacs…", () => solveHydrology(terrain, bp));
    const biomes = await step("biomes", "Climat, biomes et sols…", () => solveBiomes(bp, catalog, terrain, hydro));
    const heights = hydro.heights;
    const beforeSites = heights.data.slice();
    let beforeUrban = heights.data;

    // clairières du blueprint (reliefs en coordonnées monde) : la canopée écologique s'en écarte [lot E1]
    const clearings = terrain.features.filter((f) => f.kind === "clearing").map((f) => ({ center: f.center, radiusM: f.radiusM }));

    // ---- étapes 4 à 9, avec rejeux
    const seeds: Record<ReplayStage, number> = { sites: bp.seed, urban: bp.seed, scatter: bp.seed };
    const withSeed = (stage: ReplayStage): MapBlueprint => (seeds[stage] === bp.seed ? bp : { ...bp, seed: seeds[stage] });
    const replays: ReplayStage[] = [];
    let from: ReplayStage = "sites";
    let sites!: SitesResult;
    let roads!: RoadStageResult;
    let urban!: UrbanStageResult;
    let scatter!: ScatterStageResult;
    let cover!: CoverStageResult;
    let lighting!: LightingStageResult;
    let validation!: ValidationResult;
    let instances: PlacedInstance[] = [];
    let ground: GroundCheck[] = [];
    let gameplay!: WorldSolution["gameplay"];
    const solverWarnings: SolverWarning[] = [];
    const assets = new Map<string, AssetManifest>();
    for (const a of catalog.assets) assets.set(a.id, a);

    for (let attempt = 0; ; attempt++) {
      if (from === "sites") {
        if (attempt > 0) heights.data.set(beforeSites);
        sites = await step("sites", "Placement des lieux…", () => solveSites(withSeed("sites"), catalog, terrain, hydro, biomes));
        roads = await step("roads", "Réseau routier…", () => solveRoads(withSeed("sites"), catalog, terrain, hydro, biomes, sites));
        beforeUrban = heights.data.slice();
      }
      if (from === "sites" || from === "urban") {
        if (from === "urban") heights.data.set(beforeUrban);
        urban = await step("urban", "Rues, parcelles et bâtiments…", () => solveUrban(withSeed("urban"), catalog, terrain, hydro, biomes, sites, roads));
      } else {
        // rejeu de la dispersion seule : on retire ses emprises de l'index
        for (const id of scatter.occupancyIds) urban.occupancy.remove(id);
      }
      scatter = await step("scatter", "Végétation et rochers…", () => solveScatter(withSeed("scatter"), catalog, hydro, biomes, urban, { clearings }));

      // instances : Y recalé sur le terrain final pour tout ce qui est posé à son pivot
      instances = [];
      ground = [];
      for (const ui of urban.instances) {
        const asset = assets.get(ui.assetId);
        if (ui.building >= 0 || !asset) {
          instances.push({ assetId: ui.assetId, layer: ui.layer, position: ui.position, rotation: ui.rotation, scale: ui.scale, tint: null });
          continue;
        }
        const sink = asset.placement.sinkDepthM * ui.scale;
        const position: Vec3 = [ui.position[0], heights.sample(ui.position[0], ui.position[2]) - sink, ui.position[2]];
        instances.push({ assetId: ui.assetId, layer: ui.layer, position, rotation: ui.rotation, scale: ui.scale, tint: null });
        ground.push({ kind: "pivot", x: Math.fround(position[0]), y: Math.fround(position[1]), z: Math.fround(position[2]), sinkM: sink, stage: "urban" });
      }
      for (const b of urban.buildings) ground.push({ kind: "pad", corners: b.corners, levelM: b.groundM, maxBurialM: PAD_STEP_MAX_M, stage: "urban" });
      for (const si of scatter.instances) {
        instances.push(si);
        const sink = (assets.get(si.assetId)?.placement.sinkDepthM ?? 0) * si.scale;
        ground.push({ kind: "pivot", x: Math.fround(si.position[0]), y: Math.fround(si.position[1]), z: Math.fround(si.position[2]), sinkM: sink, stage: "scatter" });
      }

      // couvert de sol : ombre des arbres posés, litière de canopée, densités (compté dans « scatter »)
      cover = await step("scatter", "Couvert de sol…", () =>
        solveCover({
          blueprint: bp,
          catalog,
          sizeM: terrain.sizeM,
          heights,
          biomes,
          splat: urban.splat,
          layerCount: urban.layers.length,
          instances: scatter.instances,
          network: urban.network,
          roadHalfWidthsM: urban.segmentInfo.map((i) => i.halfWidthM),
        }),
      );

      gameplay = buildGameplay(bp, sites, roads, urban, heights.sample.bind(heights), solverWarnings);
      const focus: Vec2 | null = gameplay.spawnPoints[0] ? [gameplay.spawnPoints[0].position[0], gameplay.spawnPoints[0].position[2]] : null;
      const finalTerrainMinMax = heights.minMax();
      lighting = await step("lighting", "Soleil, ciel et lumières…", () =>
        solveLighting({
          blueprint: bp,
          catalog,
          minHeightM: finalTerrainMinMax[0],
          maxHeightM: finalTerrainMinMax[1],
          sizeM: terrain.sizeM,
          layers: urban.layers,
          splat: cover.splat,
          biomes,
          instances,
          focus,
        }),
      );

      // ---- validation
      const scatterIds = new Set(scatter.occupancyIds);
      const maskExempt = new Set<number>();
      for (const ui of urban.instances) if (ui.settlementId === null && ui.building < 0 && ui.occupancy >= 0) maskExempt.add(ui.occupancy);
      const targets = reachTargets(sites, gameplay);
      validation = await step("validate", attempt === 0 ? "Preuve des invariants…" : `Preuve des invariants (rejeu ${attempt})…`, () =>
        validateWorld({
          blueprint: bp,
          terrain: { sizeM: terrain.sizeM, resolution, heights: heights.data as Float32Array<ArrayBuffer> },
          occupancy: urban.occupancy,
          scatterIds,
          maskExempt,
          ground,
          network: urban.network,
          requiredPlaces: sites.sites.map((s) => s.id),
          reach: {
            waterMask: hydro.waterMask,
            halfWidths: urban.segmentInfo.map((i) => i.halfWidthM),
            obstacles: urban.buildings.map((b) => b.corners),
            spawn: gameplay.spawnPoints[0]?.position ?? null,
            targets,
          },
          totalInstances: instances.length,
        }),
      );
      if (validation.replay === null || attempt >= MAX_REPLAYS) break;
      from = validation.replay;
      replays.push(from);
      seeds[from] = deriveSeed(bp.seed, `replay/${from}/${attempt + 1}`);
      const failed = validation.invariants.filter((i) => !i.passed).map((i) => i.id);
      solverWarnings.push({ stage: "validate", code: "stage-replayed", message: `invariant(s) ${failed.join(", ")} en échec : étape "${from}" rejouée avec une sous-graine dérivée` });
    }
    for (const inv of validation.invariants)
      if (!inv.passed) solverWarnings.push({ stage: "validate", code: "invariant-failed", message: `invariant "${inv.id}" non prouvé : ${inv.detail ?? ""}` });

    // ---- masques du relief [lot R1] : sur le relief final ; alluvions = dépôts des gouttes + comblements de l'hydrologie
    const masks = await step("validate", "Masques du relief…", () => {
      const sediment = terrain.sediment.slice();
      for (let i = 0; i < sediment.length; i++) {
        const fill = (beforeSites[i] as number) - (preHydrology[i] as number);
        if (fill > 0) sediment[i] = (sediment[i] as number) + fill;
      }
      return buildTerrainMasks({ heights, routing: hydro.routing, waterMask: hydro.waterMask, sediment, scree: terrain.scree, rock: terrain.rock, area: biomes.drainageArea });
    });

    // ---- assemblage
    const S = terrain.sizeM;
    const chunkSizeM = chunkSizeFor(S);
    const batches = buildInstanceBatches(instances, assets, S, chunkSizeM);
    const coverIds = cover.cover ? cover.cover.layers.flatMap((l) => l.assetIds) : [];
    const usedIds = [...new Set([...instances.map((i) => i.assetId), ...coverIds])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const paletteAssets: Record<string, AssetManifest> = {};
    for (const id of usedIds) {
      const a = assets.get(id);
      if (a) paletteAssets[id] = a;
    }
    const materials = new Map<string, MaterialDef>();
    for (const m of catalog.materials) materials.set(m.id, m);
    const wantedMaterials = new Set<string>();
    for (const l of urban.layers) wantedMaterials.add(l.materialId);
    for (const s of urban.network.segments) wantedMaterials.add(s.materialId);
    for (const id of usedIds) for (const slot of assets.get(id)?.materialSlots ?? []) if (slot.defaultMaterialId) wantedMaterials.add(slot.defaultMaterialId);
    const paletteMaterials: Record<string, MaterialDef> = {};
    const missingMaterials: string[] = [];
    for (const id of [...wantedMaterials].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      const m = materials.get(id);
      if (m) paletteMaterials[id] = m;
      else missingMaterials.push(id);
    }
    if (missingMaterials.length > 0)
      solverWarnings.push({ stage: "validate", code: "palette-incomplete", message: `matériaux référencés absents du catalogue : ${missingMaterials.join(", ")}` });

    const [minH, maxH] = heights.minMax();
    let minY = minH;
    let maxY = maxH;
    let triangles = 2 * (resolution - 1) * (resolution - 1);
    for (const inst of instances) {
      const a = assets.get(inst.assetId);
      if (!a) continue;
      const y = Math.fround(inst.position[1]);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y + pivotReach(a) * inst.scale);
    }
    for (const b of batches) {
      const a = assets.get(b.assetId);
      if (a) triangles += b.count * trianglesOf(a);
    }
    for (const r of hydro.water.rivers) for (const p of r.points) maxY = Math.max(maxY, p[1]);
    for (const s of urban.network.segments) for (const p of s.points) maxY = Math.max(maxY, p[1]);

    const warnings: SolveReport["warnings"] = [
      ...terrain.warnings,
      ...hydro.warnings,
      ...biomes.warnings,
      ...sites.warnings,
      ...roads.warnings,
      ...urban.warnings,
      ...scatter.warnings,
      ...cover.warnings,
      ...lighting.warnings,
      ...solverWarnings,
    ];
    const stageTimingsMs: Record<string, number> = {};
    for (const s of SOLVER_STAGES) stageTimingsMs[s] = Math.round((timings[s] ?? 0) * 100) / 100;

    const solution: WorldSolution = {
      contractsVersion: CONTRACTS_VERSION,
      id: worldId(bp.id),
      title: bp.title,
      blueprintId: bp.id,
      blueprintHash: hashBlueprint(bp),
      seed: bp.seed,
      catalogVersion: catalog.version,
      solver: { name: WORLD_SOLVER_NAME, version: WORLD_SOLVER_VERSION },
      generatedAt: new Date(clock()).toISOString(),
      bounds: { sizeM: S, chunkSizeM, minY, maxY },
      terrain: {
        sizeM: S,
        resolution,
        heights: heights.data as Float32Array<ArrayBuffer>,
        minHeightM: minH,
        maxHeightM: maxH,
        seaLevelM: terrain.seaLevelM,
        layers: urban.layers,
        splatResolution: biomes.splatResolution,
        splat: cover.splat as Uint8Array<ArrayBuffer>,
        ...(cover.cover ? { cover: cover.cover } : {}),
        masks: { resolution: masks.resolution, data: masks.data as Uint8Array<ArrayBuffer> },
        biomeIds: biomes.biomeIds,
        biomeMap: biomes.biomeMap as Uint8Array<ArrayBuffer>,
      },
      water: hydro.water,
      roads: urban.network,
      settlements: urban.settlements,
      pois: sites.pois,
      instances: batches,
      palette: { baseUrl: catalog.baseUrl, assets: paletteAssets, materials: paletteMaterials },
      lighting: lighting.rig,
      gameplay,
      report: {
        totalInstances: instances.length,
        totalBatches: batches.length,
        estimatedTriangles: triangles,
        durationMs: Math.max(0, Math.round((timer() - t0) * 100) / 100),
        stageTimingsMs,
        invariants: validation.invariants.map((i) => ({ id: i.id, passed: i.passed, detail: i.detail })),
        warnings,
      },
    };
    progress("validate", "Terminé", 1);
    return { solution, trace: { terrain, hydro, biomes, sites, roads, urban, scatter, cover, lighting, validation, instances, ground, replays } };
  }

  return {
    name: WORLD_SOLVER_NAME,
    version: WORLD_SOLVER_VERSION,
    async solve(blueprint, catalog, options) {
      return (await run(blueprint, catalog, options)).solution;
    },
    solveWithTrace: run,
  };
}

// =====================================================================================
// gameplay
// =====================================================================================

/** Position et rayon d'une entité du blueprint (settlement, POI ou relief), ou null. */
function entityPosition(id: string, sites: SitesResult, sample: (x: number, z: number) => number): { position: Vec3; radiusM: number; kind: "settlement" | "poi" | "feature" } | null {
  const s = sites.settlements.find((x) => x.id === id);
  if (s) return { position: s.center, radiusM: 12, kind: "settlement" };
  const p = sites.pois.find((x) => x.id === id);
  if (p) {
    const site = sites.sites.find((x) => x.id === id);
    return { position: p.position, radiusM: (site?.radiusM ?? 4) + 4, kind: "poi" };
  }
  const f = sites.features.find((x) => x.id === id);
  if (f) return { position: [f.center[0], sample(f.center[0], f.center[1]), f.center[1]], radiusM: 16, kind: "feature" };
  return null;
}

/**
 * Point d'apparition : au nœud routier du lieu `gameplay.spawnAt` (centre d'un settlement, accès
 * d'un POI, nœud le plus proche d'un relief), à défaut du premier settlement, du premier POI, ou
 * du nœud le plus proche du centre de la carte. Regard tourné vers le premier objectif.
 */
function buildGameplay(
  bp: MapBlueprint,
  sites: SitesResult,
  roads: RoadStageResult,
  urban: UrbanStageResult,
  sample: (x: number, z: number) => number,
  warnings: SolverWarning[],
): WorldSolution["gameplay"] {
  const nodes = urban.network.nodes;
  const nearestNode = (x: number, z: number): Vec3 | null => {
    let best: Vec3 | null = null;
    let bd = Infinity;
    for (const n of nodes) {
      const d = (n.position[0] - x) ** 2 + (n.position[2] - z) ** 2;
      if (d < bd) {
        bd = d;
        best = n.position;
      }
    }
    return best;
  };
  const wanted = bp.gameplay.spawnAt ?? sites.settlements[0]?.id ?? sites.pois[0]?.id ?? null;
  let spawnId = "spawn-center";
  let at: Vec2 | null = null;
  if (wanted) {
    const e = entityPosition(wanted, sites, sample);
    if (!e) warnings.push({ stage: "validate", code: "spawn-unresolved", message: `point d'apparition "${wanted}" introuvable : repli au centre du réseau` });
    else {
      spawnId = `spawn-${wanted}`.slice(0, 96).replace(/[._-]+$/, "");
      if (e.kind === "settlement") {
        const node = nodes.find((n) => n.id === wanted);
        at = node ? [node.position[0], node.position[2]] : [e.position[0], e.position[2]];
      } else if (e.kind === "poi") {
        const access = roads.poiAccess.find((a) => a.poiId === wanted);
        const node = access ? nodes.find((n) => n.id === access.nodeId) : undefined;
        at = node ? [node.position[0], node.position[2]] : [e.position[0], e.position[2]];
      } else {
        const node = nearestNode(e.position[0], e.position[2]);
        at = node ? [node[0], node[2]] : [e.position[0], e.position[2]];
      }
    }
  }
  if (!at) {
    const node = nearestNode(0, 0);
    at = node ? [node[0], node[2]] : [0, 0];
  }
  const objectives: WorldSolution["gameplay"]["objectives"] = [];
  for (const o of bp.gameplay.objectives) {
    const e = entityPosition(o.at, sites, sample);
    if (!e) {
      warnings.push({ stage: "validate", code: "objective-unresolved", message: `objectif "${o.id}" : entité "${o.at}" introuvable ou non placée` });
      continue;
    }
    objectives.push({ id: o.id, title: o.title, position: e.position });
  }
  const look = objectives.find((o) => (o.position[0] - at[0]) ** 2 + (o.position[2] - at[1]) ** 2 > 1);
  const yawDeg = look ? yawToward(look.position[0] - at[0], look.position[2] - at[1]) : 0;
  return {
    spawnPoints: [{ id: spawnId, position: [at[0], sample(at[0], at[1]), at[1]], yawDeg }],
    objectives,
  };
}

/** Lieux que le point d'apparition doit atteindre : settlements, POIs et objectifs. */
function reachTargets(sites: SitesResult, gameplay: WorldSolution["gameplay"]): ReachTarget[] {
  const out: ReachTarget[] = [];
  const add = (t: ReachTarget) => {
    if (!out.some((o) => o.id === t.id)) out.push(t);
  };
  for (const s of sites.settlements) add({ id: s.id, position: s.center, radiusM: 12 });
  for (const p of sites.pois) {
    const site = sites.sites.find((x) => x.id === p.id);
    add({ id: p.id, position: p.position, radiusM: (site?.radiusM ?? 4) + 4 });
  }
  for (const o of gameplay.objectives) add({ id: `objective:${o.id}`, position: o.position, radiusM: 16 });
  return out;
}
