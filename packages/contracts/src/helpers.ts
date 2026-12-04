/**
 * HELPERS — petites fonctions PURES qui fixent les conventions numériques pour que les
 * deux couloirs calculent exactement la même chose (index du terrain, lecture d'instances,
 * direction du soleil, PRNG).
 * Fichier GELÉ (voir ARCHITECTURE.md §9).
 */
import type { ContractIssue, Quat, Vec3 } from "./core";
import { ASSET_STANDARD, type AssetManifest, type CatalogSnapshot, type LodLevel } from "./catalog";
import type { MapBlueprint } from "./blueprint";
import { INSTANCE_STRIDE, type InstanceBatch, type Terrain, type TerrainMaskChannel, type WorldSolution } from "./world";

// ---------- PRNG déterministe ----------

/** mulberry32 : PRNG 32 bits rapide. Renvoie une fonction () => [0, 1). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Dérive une sous-graine stable à partir d'une graine et d'une étiquette (FNV-1a). */
export function deriveSeed(seed: number, label: string): number {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < label.length; i++) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// ---------- terrain ----------

/** Hauteur du terrain (m) au point monde (x, z), interpolation bilinéaire, bornée aux bords. */
export function sampleTerrainHeight(terrain: Pick<Terrain, "sizeM" | "resolution" | "heights">, x: number, z: number): number {
  const { sizeM, resolution, heights } = terrain;
  const last = resolution - 1;
  const fx = Math.min(last, Math.max(0, ((x + sizeM / 2) / sizeM) * last));
  const fz = Math.min(last, Math.max(0, ((z + sizeM / 2) / sizeM) * last));
  const x0 = Math.min(last - 1, Math.floor(fx));
  const z0 = Math.min(last - 1, Math.floor(fz));
  const tx = fx - x0;
  const tz = fz - z0;
  const i = z0 * resolution + x0;
  const h00 = heights[i] as number;
  const h10 = heights[i + 1] as number;
  const h01 = heights[i + resolution] as number;
  const h11 = heights[i + resolution + 1] as number;
  return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
}

/** Pente du terrain en degrés au point (x, z), par différences centrées. */
export function sampleTerrainSlopeDeg(terrain: Pick<Terrain, "sizeM" | "resolution" | "heights">, x: number, z: number): number {
  const d = terrain.sizeM / (terrain.resolution - 1);
  const dx = (sampleTerrainHeight(terrain, x + d, z) - sampleTerrainHeight(terrain, x - d, z)) / (2 * d);
  const dz = (sampleTerrainHeight(terrain, x, z + d) - sampleTerrainHeight(terrain, x, z - d)) / (2 * d);
  return (Math.atan(Math.hypot(dx, dz)) * 180) / Math.PI;
}

/** Chunk [cx, cz] contenant le point monde (x, z). */
export function worldToChunk(x: number, z: number, sizeM: number, chunkSizeM: number): [number, number] {
  const n = Math.max(1, Math.ceil(sizeM / chunkSizeM));
  const cx = Math.min(n - 1, Math.max(0, Math.floor((x + sizeM / 2) / chunkSizeM)));
  const cz = Math.min(n - 1, Math.max(0, Math.floor((z + sizeM / 2) / chunkSizeM)));
  return [cx, cz];
}

// ---------- instances ----------

export interface InstanceTransform {
  position: Vec3;
  rotation: Quat;
  scale: Vec3;
}

export function readInstance(batch: Pick<InstanceBatch, "transforms">, index: number): InstanceTransform {
  const t = batch.transforms;
  const o = index * INSTANCE_STRIDE;
  return {
    position: [t[o] as number, t[o + 1] as number, t[o + 2] as number],
    rotation: [t[o + 3] as number, t[o + 4] as number, t[o + 5] as number, t[o + 6] as number],
    scale: [t[o + 7] as number, t[o + 8] as number, t[o + 9] as number],
  };
}

export function writeInstance(target: Float32Array, index: number, tr: InstanceTransform): void {
  const o = index * INSTANCE_STRIDE;
  target[o] = tr.position[0];
  target[o + 1] = tr.position[1];
  target[o + 2] = tr.position[2];
  target[o + 3] = tr.rotation[0];
  target[o + 4] = tr.rotation[1];
  target[o + 5] = tr.rotation[2];
  target[o + 6] = tr.rotation[3];
  target[o + 7] = tr.scale[0];
  target[o + 8] = tr.scale[1];
  target[o + 9] = tr.scale[2];
}

export function countInstances(solution: Pick<WorldSolution, "instances">): number {
  let n = 0;
  for (const b of solution.instances) n += b.count;
  return n;
}

/** Quaternion [x,y,z,w] d'un lacet en degrés autour de +Y (0° = l'avant de l'asset regarde -Z / Nord). */
export function quatFromYawDeg(yawDeg: number): Quat {
  const h = (yawDeg * Math.PI) / 360;
  return [0, Math.sin(h), 0, Math.cos(h)];
}

// ---------- soleil ----------

/**
 * Vecteur unitaire du sol vers le soleil.
 * azimut : 0° = Nord (-Z), 90° = Est (+X), sens horaire vu du dessus. élévation : 0° = horizon, 90° = zénith.
 */
export function sunDirection(azimuthDeg: number, elevationDeg: number): Vec3 {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  return [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)];
}

// ---------- intégrité référentielle du blueprint ----------

/**
 * Vérifie ce que Zod ne peut pas voir : ids uniques, relations pointant vers des entités
 * existantes, ids de catalogue connus. Renvoie [] si tout est cohérent.
 */
export function validateBlueprintReferences(bp: MapBlueprint, catalog?: CatalogSnapshot): ContractIssue[] {
  const issues: ContractIssue[] = [];
  const ids = new Set<string>();
  const add = (id: string, path: string) => {
    if (ids.has(id)) issues.push({ path, code: "duplicate_id", message: `id en double : "${id}"` });
    ids.add(id);
  };
  bp.settlements.forEach((s, i) => add(s.id, `settlements[${i}].id`));
  bp.pois.forEach((p, i) => add(p.id, `pois[${i}].id`));
  bp.terrain.features.forEach((f, i) => add(f.id, `terrain.features[${i}].id`));

  const need = (id: string, path: string) => {
    if (!ids.has(id)) issues.push({ path, code: "unknown_entity", message: `entité inconnue : "${id}"` });
  };
  bp.relations.forEach((r, i) => {
    const p = `relations[${i}]`;
    if (r.type === "road" || r.type === "visible") {
      need(r.from, `${p}.from`);
      need(r.to, `${p}.to`);
    } else {
      need(r.a, `${p}.a`);
      need(r.b, `${p}.b`);
    }
  });
  if (bp.gameplay.spawnAt) need(bp.gameplay.spawnAt, "gameplay.spawnAt");
  bp.gameplay.objectives.forEach((o, i) => need(o.at, `gameplay.objectives[${i}].at`));

  if (catalog) {
    const biomes = new Set(catalog.biomes.map((b) => b.id));
    const kits = new Set(catalog.styleKits.map((k) => k.id));
    const presets = new Set(catalog.lightingPresets.map((l) => l.id));
    const materials = new Set(catalog.materials.map((m) => m.id));
    bp.climate.biomes.forEach((b, i) => {
      if (!biomes.has(b.biomeId))
        issues.push({ path: `climate.biomes[${i}].biomeId`, code: "unknown_catalog_id", message: `biome absent du catalogue : "${b.biomeId}"` });
    });
    bp.settlements.forEach((s, i) => {
      if (!kits.has(s.styleKitId))
        issues.push({ path: `settlements[${i}].styleKitId`, code: "unknown_catalog_id", message: `kit absent du catalogue : "${s.styleKitId}"` });
    });
    if (bp.lighting.presetId && !presets.has(bp.lighting.presetId))
      issues.push({ path: "lighting.presetId", code: "unknown_catalog_id", message: `preset absent du catalogue : "${bp.lighting.presetId}"` });
    if (bp.roads.surfaceMaterialId && !materials.has(bp.roads.surfaceMaterialId))
      issues.push({ path: "roads.surfaceMaterialId", code: "unknown_catalog_id", message: `matériau absent du catalogue : "${bp.roads.surfaceMaterialId}"` });
  }
  return issues;
}

// ---------- chaîne de LOD stricte ----------

/**
 * Plafond de triangles du LOD `level` d'un asset dont le LOD0 compte `lod0Triangles` triangles :
 * ceil(lod0 × lodTriangleRatios[level] × lodRatioTolerance), jamais plus que le LOD0.
 */
export function lodTriangleCap(lod0Triangles: number, level: number): number {
  const ratio = ASSET_STANDARD.lodTriangleRatios[level];
  if (ratio === undefined) return 0;
  if (level === 0) return lod0Triangles;
  return Math.min(lod0Triangles, Math.ceil(lod0Triangles * ratio * ASSET_STANDARD.lodRatioTolerance));
}

/**
 * LOD stricts (ce que Zod ne voit pas) : niveaux 0..n-1 consécutifs, triangles sous les plafonds de
 * `lodTriangleCap`, seuils d'écran décroissants, imposteur présent pour `ASSET_STANDARD.imposterCategories`
 * et relayant le dernier LOD maillé. Un asset sans LOD (proxys seuls) est valide. Renvoie [] si tout va bien.
 */
export function lodChainIssues(asset: Pick<AssetManifest, "category" | "lods" | "imposter">): ContractIssue[] {
  const issues: ContractIssue[] = [];
  const { lods, imposter } = asset;
  if (lods.length === 0) return issues;
  const lod0 = lods[0] as LodLevel;
  lods.forEach((lod, i) => {
    const path = `lods[${i}]`;
    if (lod.level !== i) issues.push({ path: `${path}.level`, code: "lod.order", message: `niveau ${lod.level} à la position ${i} : niveaux 0, 1, 2... attendus` });
    const cap = lodTriangleCap(lod0.triangles, i);
    if (i > 0 && lod.triangles > cap)
      issues.push({ path: `${path}.triangles`, code: "lod.budget", message: `LOD${i} : ${lod.triangles} triangles pour un plafond de ${cap} (LOD0 : ${lod0.triangles})` });
    const prev = lods[i - 1];
    if (prev !== undefined && lod.minScreenHeight >= prev.minScreenHeight)
      issues.push({ path: `${path}.minScreenHeight`, code: "lod.screen", message: `LOD${i} : seuil d'écran ${lod.minScreenHeight} non inférieur à celui du LOD${i - 1}` });
  });
  const needsImposter = (ASSET_STANDARD.imposterCategories as readonly string[]).includes(asset.category);
  if (needsImposter && imposter === null)
    issues.push({ path: "imposter", code: "lod.imposter", message: `catégorie ${asset.category} : un imposteur doit terminer la chaîne de LOD` });
  if (imposter !== null) {
    const last = lods[lods.length - 1] as LodLevel;
    if (imposter.minScreenHeight >= last.minScreenHeight)
      issues.push({ path: "imposter.minScreenHeight", code: "lod.screen", message: `imposteur : seuil d'écran ${imposter.minScreenHeight} non inférieur à celui du dernier LOD (${last.minScreenHeight})` });
    if (imposter.columns > imposter.views)
      issues.push({ path: "imposter.columns", code: "lod.imposter", message: `imposteur : ${imposter.columns} colonnes pour ${imposter.views} vues` });
  }
  return issues;
}

// ---------- masques du relief [contrats 2.3.0] ----------

/**
 * Constantes du codage 8 bits des masques du relief (`Terrain.masks`, `TERRAIN_MASK_CHANNELS`). Le solveur code,
 * les importeurs décodent : ces valeurs sont la convention, au même titre que l'ordre des canaux.
 */
export const TERRAIN_MASK_ENCODING = {
  /** flow : pas de codage par octave d'aire drainée (A = 2^(v / 12) m²). */
  flowStepsPerOctave: 12,
  /** wetness : indice topographique d'humidité codé linéairement de `twiMin` (0) à `twiMax` (255). */
  twiMin: 5,
  twiMax: 15,
  /** sediment, scree : épaisseur d = depositScaleM · (v / 255)². */
  depositScaleM: 4,
  /** curvature : κ = curvatureScale · s / (1 − |s|), s = (v − 127,5) / 127,5 ; laplacien du relief lissé sur ≈ 2 m. */
  curvatureScale: 0.05,
  /** bank : 1 dans l'eau et sur la rive, décroît linéairement jusqu'à 0 à `bankFadeM` de l'eau libre. */
  bankFadeM: 8,
} as const;

/**
 * Valeur physique d'un octet de masque : m² (flow), indice sans dimension (wetness), m (sediment, scree),
 * degrés (slope), 1/m (curvature), 0..1 (rock, bank).
 */
export function decodeTerrainMask(channel: TerrainMaskChannel, v: number): number {
  const u = v / 255;
  const e = TERRAIN_MASK_ENCODING;
  switch (channel) {
    case "flow":
      return 2 ** (v / e.flowStepsPerOctave);
    case "wetness":
      return e.twiMin + u * (e.twiMax - e.twiMin);
    case "sediment":
    case "scree":
      return e.depositScaleM * u * u;
    case "slope":
      return (2 * Math.atan(u) * 180) / Math.PI;
    case "curvature": {
      const s = Math.max(-0.999, Math.min(0.999, (v - 127.5) / 127.5));
      return (e.curvatureScale * s) / (1 - Math.abs(s));
    }
    case "rock":
    case "bank":
      return u;
  }
}
