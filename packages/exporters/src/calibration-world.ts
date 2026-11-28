/**
 * MONDE DE CALIBRATION des importeurs moteur (jalons C12–C14, ARCHITECTURE.md §5 et §11).
 *
 * Une petite `WorldSolution` écrite à la main, où chaque grandeur a une valeur connue d'avance
 * et une signature visible : toute erreur d'axe, de signe, d'ordre de lignes, d'échelle ou
 * d'unité saute aux yeux dans le moteur, et se mesure dans les tests.
 *
 *                 Nord (−Z)
 *        ┌────────────┬────────────┐
 *        │ sol BLEU   │ sol ROUGE  │   colline de 6 m centrée en (16, −16)
 *        │ (couche 4) │ (couche 1) │
 *        │   C   D    │   ▲        │   C : flèche × 2 ; D : flèche étirée en hauteur (1, 2, 1)
 *  Ouest ├────────────┼────────────┤ Est (+X)      apparition au centre, regard au Nord
 *        │  marqueur  │            │
 *        │  A   A'    │     B      │   A : flèche de référence ; A' : demi-tour ; B : quart de
 *        │   lac+pont │   rivière  │       tour à gauche (pointe à l'Ouest), teintée orange
 *        └────────────┴────────────┘
 *                 Sud (+Z)
 *
 * Carte de 64 m, chunks de 32 m (2 × 2), terrain 33² (pas de 2 m), carte de mélange 32².
 * Le terrain est plat (y = 0) sauf la colline du quart nord-est : la ligne 0 du R16 et la
 * colonne 0 sont donc vérifiables d'un coup d'œil. Le sol rouge est au nord-est (1re image de
 * mélange, canal G), le bleu au nord-ouest (2e image, canal R).
 *
 * Soleil à l'EST (azimut 90°), 30° au-dessus de l'horizon : les ombres des mâts tombent vers
 * l'Ouest. Lumière ponctuelle chaude au sud de l'apparition, projecteur au-dessus de B.
 *
 * Fonctions PURES (aucune E/S) : la flèche (`AssetManifest` construit par le blender-sdk,
 * `CALIBRATION_RECIPE`) est fournie par l'appelant ; `scripts/calibration-world.ts` assemble le
 * tout sur disque.
 */
import {
  CONTRACTS_VERSION,
  INSTANCE_STRIDE,
  quatFromYawDeg,
  sunDirection,
  type AssetManifest,
  type InstanceBatch,
  type LightingRig,
  type MaterialDef,
  type Quat,
  type Vec2,
  type Vec3,
  type WorldSolution,
} from "@terraloom/contracts";
import { encodePng } from "./png";

/** Id de l'asset de calibration du blender-sdk (`CALIBRATION_DESCRIPTOR.id`). */
export const CALIBRATION_ARROW_ID = "calibration.arrow_l";
/** Second asset, sans fichier de maillage : l'importeur doit le rendre par sa boîte englobante. */
export const CALIBRATION_MARKER_ID = "calibration.marker_box";

export const CALIBRATION_WORLD = {
  id: "terraloom-calibration",
  title: "Monde de calibration Terraloom",
  seed: 20261122,
  sizeM: 64,
  chunkSizeM: 32,
  resolution: 33,
  splatResolution: 32,
  hill: { center: [16, -16] as Vec2, radiusM: 12, heightM: 6 },
  /** Mur de briques : texture asymétrique (carré rouge en haut à gauche de l'image). */
  textureSizePx: 64,
} as const;

/** Matériaux de la palette (couleurs de secours linéaires, distinctes et lisibles). */
export const CALIBRATION_MATERIAL_IDS = {
  groundBase: "calibration.ground_base",
  groundNorthEast: "calibration.ground_north_east",
  groundUnusedA: "calibration.ground_unused_a",
  groundUnusedB: "calibration.ground_unused_b",
  groundNorthWest: "calibration.ground_north_west",
  arrowNorth: "calibration.arrow_north",
  arrowEast: "calibration.arrow_east",
  arrowUp: "calibration.arrow_up",
  marker: "calibration.marker",
  road: "calibration.road",
} as const;

/** Une instance attendue : transformation en espace canonique (`WORLD_SPACE`). */
export interface CalibrationInstance {
  name: string;
  assetId: string;
  position: Vec3;
  yawDeg: number;
  scale: Vec3;
}

const ARROW_INSTANCES = {
  /** Référence : bras rouge au Nord, vert à l'Est, mât bleu de 3 m. */
  A: { name: "A", assetId: CALIBRATION_ARROW_ID, position: [-12, 0, 12], yawDeg: 0, scale: [1, 1, 1] },
  /** Demi-tour : la pointe regarde le Sud. */
  A2: { name: "A2", assetId: CALIBRATION_ARROW_ID, position: [-4, 0, 12], yawDeg: 180, scale: [1, 1, 1] },
  /** Quart de tour à gauche (lacet +90°, sens trigonométrique vu du dessus) : pointe à l'Ouest. */
  B: { name: "B", assetId: CALIBRATION_ARROW_ID, position: [12, 0, 12], yawDeg: 90, scale: [1, 1, 1] },
  /** Échelle 2 : bras de 8 m et 4 m, mât de 6 m. */
  C: { name: "C", assetId: CALIBRATION_ARROW_ID, position: [-12, 0, -12], yawDeg: 0, scale: [2, 2, 2] },
  /** Échelle non uniforme (1, 2, 1) : seul le mât s'allonge (6 m). */
  D: { name: "D", assetId: CALIBRATION_ARROW_ID, position: [-24, 0, -4], yawDeg: 0, scale: [1, 2, 1] },
} as const satisfies Record<string, CalibrationInstance>;

const MARKER_INSTANCE = { name: "M", assetId: CALIBRATION_MARKER_ID, position: [-8, 0, 4], yawDeg: 30, scale: [1, 1, 1] } as const satisfies CalibrationInstance;

/** Teinte orange de B (RGBA8, multiplicative). */
export const CALIBRATION_TINT_B = [255, 128, 0, 255] as const;

/**
 * Lots dans l'ordre de la solution : (asset, chunk, instances). Deux lots partagent le chunk
 * (0, 1) pour éprouver les décalages dans un même tampon ; seul le lot de B a des teintes.
 */
const BATCHES: Array<{ chunk: [number, number]; instances: CalibrationInstance[]; tints: readonly number[] | null; collision: boolean }> = [
  { chunk: [0, 1], instances: [ARROW_INSTANCES.A, ARROW_INSTANCES.A2], tints: null, collision: true },
  { chunk: [0, 1], instances: [MARKER_INSTANCE], tints: null, collision: true },
  { chunk: [1, 1], instances: [ARROW_INSTANCES.B], tints: CALIBRATION_TINT_B, collision: true },
  { chunk: [0, 0], instances: [ARROW_INSTANCES.C, ARROW_INSTANCES.D], tints: null, collision: false },
];

const SUN = { azimuthDeg: 90, elevationDeg: 30, illuminanceLux: 60_000, colorTemperatureK: 5200 } as const;

/** Ce que tout importeur doit retrouver dans le moteur (espace canonique, mètres). */
export const CALIBRATION_WORLD_EXPECTED = {
  instances: [ARROW_INSTANCES.A, ARROW_INSTANCES.A2, MARKER_INSTANCE, ARROW_INSTANCES.B, ARROW_INSTANCES.C, ARROW_INSTANCES.D] as readonly CalibrationInstance[],
  arrows: ARROW_INSTANCES,
  marker: MARKER_INSTANCE,
  /** Sommet de la colline (point le plus haut du terrain) et un point plat. */
  hillTop: [16, 6, -16] as Vec3,
  flatProbe: [-20, 0, 20] as Vec3,
  /** Vecteur du sol vers le soleil : Est, 30° au-dessus de l'horizon. */
  sunDirection: sunDirection(SUN.azimuthDeg, SUN.elevationDeg),
  sun: SUN,
  /** Apparition au centre, regard au Nord (−Z) ; la seconde regarde l'Ouest (lacet +90°). */
  spawnPoints: [
    { id: "calibration-spawn", position: [0, 0, 0] as Vec3, yawDeg: 0 },
    { id: "calibration-spawn-west", position: [4, 0, 0] as Vec3, yawDeg: 90 },
  ],
  objective: { id: "calibration-summit", title: "Sommet nord-est", position: [16, 6, -16] as Vec3 },
  /** Couleur de secours dominante (linéaire) au centre de chaque quart, par couche. */
  quadrants: {
    northEast: { center: [16, -16] as Vec2, layer: 1 },
    northWest: { center: [-16, -16] as Vec2, layer: 4 },
    southWest: { center: [-16, 16] as Vec2, layer: 0 },
    southEast: { center: [16, 16] as Vec2, layer: 0 },
  },
} as const;

// =====================================================================================
// terrain
// =====================================================================================

/** Hauteur exacte du terrain de calibration (m) : plat, sauf la colline en cos² du nord-est. */
export function calibrationTerrainHeight(x: number, z: number): number {
  const { center, radiusM, heightM } = CALIBRATION_WORLD.hill;
  const d = Math.hypot(x - center[0], z - center[1]);
  if (d >= radiusM) return 0;
  const c = Math.cos((Math.PI * d) / (2 * radiusM));
  return heightM * c * c;
}

/** Couche dominante d'un point (x, z) : rouge au nord-est, bleu au nord-ouest, base ailleurs. */
export function calibrationLayerAt(x: number, z: number): number {
  if (z < 0 && x >= 0) return 1;
  if (z < 0 && x < 0) return 4;
  return 0;
}

// =====================================================================================
// couvert de sol (format 2.1) : variante du monde de calibration
// =====================================================================================

/**
 * Couvert de calibration : « graminées » = la flèche, à densité pleine sur le quadrant nord-est
 * (la colline : les individus suivent le relief), « mousse » = la boîte repère (sans maillage :
 * l'importeur la signale et ne la pose pas), sur le quadrant sud-ouest. Rien ailleurs.
 */
export const CALIBRATION_COVER = {
  grass: { assetId: CALIBRATION_ARROW_ID, densityPerM2: 0.8 },
  moss: { assetId: CALIBRATION_MARKER_ID, densityPerM2: 0.5 },
} as const;

/** Densité 0..255 du couvert de calibration (canal graminées, canal mousse) en un point. */
export function calibrationCoverAt(x: number, z: number): { grass: number; moss: number } {
  return { grass: x >= 0 && z < 0 ? 255 : 0, moss: x < 0 && z >= 0 ? 255 : 0 };
}

/** Le monde de calibration avec son couvert de sol (sur la grille du splat). */
export function withCalibrationCover(solution: WorldSolution): WorldSolution {
  const { sizeM, splatResolution: n } = CALIBRATION_WORLD;
  const density = new Uint8Array(n * n * 4);
  for (let row = 0; row < n; row++)
    for (let col = 0; col < n; col++) {
      const c = calibrationCoverAt(-sizeM / 2 + ((col + 0.5) / n) * sizeM, -sizeM / 2 + ((row + 0.5) / n) * sizeM);
      density[(row * n + col) * 4] = c.grass;
      density[(row * n + col) * 4 + 3] = c.moss;
    }
  return {
    ...solution,
    terrain: {
      ...solution.terrain,
      cover: {
        resolution: n,
        layers: [
          { channel: "grass", assetIds: [CALIBRATION_COVER.grass.assetId], densityPerM2: CALIBRATION_COVER.grass.densityPerM2 },
          { channel: "moss", assetIds: [CALIBRATION_COVER.moss.assetId], densityPerM2: CALIBRATION_COVER.moss.densityPerM2 },
        ],
        density,
      },
    },
  };
}

function buildTerrain(): WorldSolution["terrain"] {
  const { sizeM, resolution, splatResolution } = CALIBRATION_WORLD;
  const half = sizeM / 2;
  const step = sizeM / (resolution - 1);
  const heights = new Float32Array(resolution * resolution);
  let maxH = 0;
  for (let row = 0; row < resolution; row++)
    for (let col = 0; col < resolution; col++) {
      const h = calibrationTerrainHeight(-half + col * step, -half + row * step);
      heights[row * resolution + col] = h;
      if (h > maxH) maxH = h;
    }
  const layers = [
    { materialId: CALIBRATION_MATERIAL_IDS.groundBase, tilingM: 4 },
    { materialId: CALIBRATION_MATERIAL_IDS.groundNorthEast, tilingM: 4 },
    { materialId: CALIBRATION_MATERIAL_IDS.groundUnusedA, tilingM: 4 },
    { materialId: CALIBRATION_MATERIAL_IDS.groundUnusedB, tilingM: 4 },
    { materialId: CALIBRATION_MATERIAL_IDS.groundNorthWest, tilingM: 4 },
  ];
  // Texel (col, row) : cellule [col/n, (col+1)/n] de la carte, centre en (col + 0,5) (convention de C3).
  const splat = new Uint8Array(splatResolution * splatResolution * layers.length);
  const biomeMap = new Uint8Array(splatResolution * splatResolution);
  for (let row = 0; row < splatResolution; row++)
    for (let col = 0; col < splatResolution; col++) {
      const x = -half + ((col + 0.5) / splatResolution) * sizeM;
      const z = -half + ((row + 0.5) / splatResolution) * sizeM;
      splat[(row * splatResolution + col) * layers.length + calibrationLayerAt(x, z)] = 255;
    }
  return {
    sizeM,
    resolution,
    heights,
    minHeightM: 0,
    maxHeightM: maxH,
    seaLevelM: null,
    layers,
    splatResolution,
    splat,
    biomeIds: ["calibration"],
    biomeMap,
  };
}

// =====================================================================================
// palette
// =====================================================================================

/** Chemins (relatifs à `palette.baseUrl`) des textures de la couche de base. */
export const CALIBRATION_TEXTURE_URIS = {
  baseColor: "materials/calibration/ground_base_basecolor.png",
  normal: "materials/calibration/ground_base_normal.png",
  orm: "materials/calibration/ground_base_orm.png",
} as const;

/**
 * Textures de la couche de base, en PNG : damier gris 4 × 4 avec un carré ROUGE dans le coin
 * haut-gauche de l'image (UV (0, 0) : ligne 0, colonne 0) pour lire l'orientation des UV ;
 * normale plate (OpenGL) ; ORM = occlusion 1, rugosité 0,8, métal 0.
 */
export function calibrationTextures(): Record<string, Uint8Array> {
  const n = CALIBRATION_WORLD.textureSizePx;
  const color = new Uint8Array(n * n * 3);
  const normal = new Uint8Array(n * n * 3);
  const orm = new Uint8Array(n * n * 3);
  const cell = n / 4;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const o = (y * n + x) * 3;
      const dark = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 1;
      const v = dark ? 110 : 170;
      const marker = x < cell && y < cell;
      color[o] = marker ? 220 : v;
      color[o + 1] = marker ? 20 : v;
      color[o + 2] = marker ? 20 : v;
      normal[o] = 128;
      normal[o + 1] = 128;
      normal[o + 2] = 255;
      orm[o] = 255;
      orm[o + 1] = 204;
      orm[o + 2] = 0;
    }
  return {
    [CALIBRATION_TEXTURE_URIS.baseColor]: encodePng({ width: n, height: n, channels: 3, data: color }),
    [CALIBRATION_TEXTURE_URIS.normal]: encodePng({ width: n, height: n, channels: 3, data: normal }),
    [CALIBRATION_TEXTURE_URIS.orm]: encodePng({ width: n, height: n, channels: 3, data: orm }),
  };
}

function material(id: string, title: string, pbrClass: string, baseColor: [number, number, number], roughness: number, tilingM = 4): MaterialDef {
  return {
    id,
    title,
    pbrClass,
    maps: { baseColor: null, normal: null, orm: null, height: null, emissive: null },
    tilingM,
    alphaMode: "opaque",
    alphaCutoff: 0.5,
    doubleSided: false,
    translucency: 0,
    fallback: { baseColor, roughness, metallic: 0 },
    resolutionPx: CALIBRATION_WORLD.textureSizePx,
    source: { provider: "procedural", url: null, license: "CC0-1.0" },
  };
}

function buildMaterials(textured: boolean): Record<string, MaterialDef> {
  const M = CALIBRATION_MATERIAL_IDS;
  const base = material(M.groundBase, "Sol de calibration (damier)", "ground.calibration_base", [0.4, 0.4, 0.4], 0.8);
  if (textured) base.maps = { ...base.maps, ...CALIBRATION_TEXTURE_URIS };
  const list = [
    base,
    material(M.groundNorthEast, "Sol rouge du nord-est", "ground.calibration_north_east", [0.6, 0.06, 0.04], 0.9),
    material(M.groundUnusedA, "Couche inutilisée A", "ground.calibration_unused_a", [1, 0, 1], 0.9),
    material(M.groundUnusedB, "Couche inutilisée B", "ground.calibration_unused_b", [0, 1, 1], 0.9),
    material(M.groundNorthWest, "Sol bleu du nord-ouest", "ground.calibration_north_west", [0.04, 0.1, 0.6], 0.9),
    material(M.arrowNorth, "Bras nord (rouge)", "brick.calibration_north", [0.8, 0.03, 0.02], 0.6, 1),
    material(M.arrowEast, "Bras est (vert)", "plant.calibration_east", [0.03, 0.6, 0.03], 0.6, 1),
    material(M.arrowUp, "Mât (bleu)", "water.calibration_up", [0.02, 0.08, 0.8], 0.6, 1),
    material(M.marker, "Marqueur (jaune)", "paint.calibration_marker", [0.85, 0.7, 0.05], 0.5, 1),
    material(M.road, "Tablier du pont", "ground.calibration_road", [0.12, 0.1, 0.09], 0.9),
  ];
  return Object.fromEntries(list.map((m) => [m.id, m]));
}

/** Boîte jaune de 1 × 2 × 0,5 m, sans maillage publié : rendue par sa boîte englobante. */
function markerManifest(arrow: AssetManifest): AssetManifest {
  return {
    id: CALIBRATION_MARKER_ID,
    version: 1,
    title: "Marqueur de calibration",
    description: "Boîte de 1 × 2 × 0,5 m sans GLB : l'importeur l'affiche par sa boîte englobante.",
    category: "prop",
    tags: ["calibration"],
    biomes: [],
    styleIds: [],
    bounds: { min: [-0.5, 0, -0.25], max: [0.5, 2, 0.25] },
    lods: [],
    imposter: null,
    collision: { type: "box", uri: null },
    sockets: [],
    materialSlots: [{ slot: "paint.calibration_marker", pbrClass: "paint.calibration_marker", uvMode: "metric", defaultMaterialId: CALIBRATION_MATERIAL_IDS.marker, tintable: true }],
    placement: { ...arrow.placement, footprint: { shape: "rect", halfExtentsM: [0.5, 0.25] } },
    proxy: [{ primitive: "box", size: [1, 2, 0.5], offset: [0, 1, 0], color: [0.85, 0.7, 0.05] }],
    thumbnails: [],
    castShadows: true,
    recipe: null,
    license: "CC0-1.0",
    author: "terraloom",
  };
}

// =====================================================================================
// instances, réseau, éclairage
// =====================================================================================

function writeTransform(target: Float32Array, index: number, position: Vec3, rotation: Quat, scale: Vec3): void {
  const o = index * INSTANCE_STRIDE;
  target.set([...position, ...rotation, ...scale], o);
}

function buildInstances(arrow: AssetManifest): InstanceBatch[] {
  const assets: Record<string, AssetManifest> = { [CALIBRATION_ARROW_ID]: arrow, [CALIBRATION_MARKER_ID]: markerManifest(arrow) };
  return BATCHES.map((batch) => {
    const count = batch.instances.length;
    const transforms = new Float32Array(count * INSTANCE_STRIDE);
    batch.instances.forEach((inst, i) => writeTransform(transforms, i, inst.position, quatFromYawDeg(inst.yawDeg), inst.scale));
    let tints: Uint8Array<ArrayBuffer> | null = null;
    if (batch.tints) {
      tints = new Uint8Array(count * 4);
      for (let i = 0; i < count; i++) tints.set(batch.tints, i * 4);
    }
    const assetId = (batch.instances[0] as CalibrationInstance).assetId;
    return {
      assetId,
      chunk: batch.chunk,
      layer: "prop" as const,
      count,
      transforms,
      tints,
      castShadows: (assets[assetId] as AssetManifest).castShadows,
      collision: batch.collision,
    };
  });
}

function buildLighting(): LightingRig {
  return {
    time: { timeOfDay: 9, dayOfYear: 172, latitudeDeg: 45, weather: "clear" },
    sun: {
      direction: sunDirection(SUN.azimuthDeg, SUN.elevationDeg),
      azimuthDeg: SUN.azimuthDeg,
      elevationDeg: SUN.elevationDeg,
      illuminanceLux: SUN.illuminanceLux,
      colorTemperatureK: SUN.colorTemperatureK,
      color: [1, 0.9, 0.8],
      angularDiameterDeg: 0.53,
      castShadows: true,
    },
    sky: {
      model: "physical",
      turbidity: 3,
      groundAlbedo: [0.3, 0.3, 0.3],
      zenithColor: [0.12, 0.25, 0.6],
      horizonColor: [0.6, 0.68, 0.78],
      illuminanceLux: 15_000,
    },
    fog: { enabled: true, color: [0.6, 0.66, 0.74], density: 0.004, heightFalloff: 0.02 },
    exposure: { ev100: 14 },
    postprocess: { tonemapper: "agx", bloomIntensity: 0.1 },
    shadows: { maxDistanceM: 64, cascades: 2 },
    localLights: [
      { type: "point", position: [0, 2.5, 8], direction: null, color: [1, 0.6, 0.25], lumens: 800, rangeM: 10, spotAngleDeg: null, castShadows: false },
      { type: "spot", position: [12, 6, 12], direction: [0, -1, 0], color: [0.7, 0.8, 1], lumens: 1500, rangeM: 12, spotAngleDeg: 40, castShadows: true },
    ],
  };
}

function regularPolygon(center: Vec2, radius: number, sides: number): Vec2[] {
  // Sens anti-horaire vu du dessus (+Y) : avec x à droite et z vers le bas de l'écran, l'angle
  // croît dans le sens −z (comme le polygone du lac du monde simulé).
  return Array.from({ length: sides }, (_, i) => {
    const a = (i / sides) * Math.PI * 2;
    return [center[0] + Math.cos(a) * radius, center[1] - Math.sin(a) * radius] as Vec2;
  });
}

export interface CalibrationWorldOptions {
  /** URL de base de la palette (vide : aucun fichier, la flèche devient sa boîte englobante). */
  baseUrl?: string;
  /** Couche de base texturée (damier) : demande aussi les PNG de `calibrationTextures()`. Vrai par défaut. */
  textures?: boolean;
}

/**
 * Le monde de calibration, prêt pour `createExporter(target)`. `arrow` est le manifeste de la
 * flèche construite par le blender-sdk (`runRecipe(CALIBRATION_RECIPE, …)`), avec ses LOD.
 */
export function buildCalibrationWorld(arrow: AssetManifest, options: CalibrationWorldOptions = {}): WorldSolution {
  if (arrow.id !== CALIBRATION_ARROW_ID) throw new RangeError(`asset de calibration attendu (« ${CALIBRATION_ARROW_ID} »), reçu « ${arrow.id} »`);
  const terrain = buildTerrain();
  const instances = buildInstances(arrow);
  const totalInstances = instances.reduce((n, b) => n + b.count, 0);
  const lakeCenter: Vec2 = [-20, 24];
  return {
    contractsVersion: CONTRACTS_VERSION,
    id: CALIBRATION_WORLD.id,
    title: CALIBRATION_WORLD.title,
    blueprintId: "terraloom-calibration",
    blueprintHash: "0000000000000000000000000000000000000000000000000000000000c0ffee",
    seed: CALIBRATION_WORLD.seed,
    catalogVersion: "calibration-1",
    solver: { name: "calibration", version: "1.0.0" },
    generatedAt: "2026-11-22T00:00:00.000Z",
    bounds: { sizeM: CALIBRATION_WORLD.sizeM, chunkSizeM: CALIBRATION_WORLD.chunkSizeM, minY: 0, maxY: 8 },
    terrain,
    water: {
      seaLevelM: null,
      rivers: [{ id: "calibration-river", widthM: 2, points: [[20, 0.2, 6], [24, 0.2, 16], [30, 0.2, 28]] }],
      lakes: [{ id: "calibration-lake", surfaceLevelM: 0.25, polygon: regularPolygon(lakeCenter, 5, 12) }],
    },
    roads: {
      nodes: [
        { id: "spawn", kind: "junction", position: [0, 0, 0] },
        { id: "edge-east", kind: "map_edge", position: [32, 0, 0] },
        { id: "lake-west", kind: "junction", position: [-28, 1.2, 24] },
        { id: "lake-east", kind: "junction", position: [-12, 1.2, 24] },
      ],
      segments: [
        { id: "calibration-road", from: "spawn", to: "edge-east", roadClass: "road", widthM: 4, points: [[0, 0, 0], [16, 0, 0], [32, 0, 0]], materialId: CALIBRATION_MATERIAL_IDS.road, isBridge: false },
        { id: "calibration-bridge", from: "lake-west", to: "lake-east", roadClass: "track", widthM: 3, points: [[-28, 1.2, 24], [-20, 1.6, 24], [-12, 1.2, 24]], materialId: CALIBRATION_MATERIAL_IDS.road, isBridge: true },
      ],
    },
    settlements: [
      {
        id: "calibration-hamlet",
        title: "Hameau de calibration",
        kind: "hamlet",
        styleKitId: "calibration",
        center: [-8, 0, 8],
        radiusM: 10,
        boundary: regularPolygon([-8, 8], 10, 4),
        buildingCount: 0,
      },
    ],
    pois: [{ id: "calibration-reference", title: "Flèche de référence", assetId: CALIBRATION_ARROW_ID, position: [...ARROW_INSTANCES.A.position] }],
    instances,
    palette: {
      baseUrl: options.baseUrl ?? "",
      assets: { [CALIBRATION_ARROW_ID]: arrow, [CALIBRATION_MARKER_ID]: markerManifest(arrow) },
      materials: buildMaterials(options.textures ?? true),
    },
    lighting: buildLighting(),
    gameplay: {
      spawnPoints: CALIBRATION_WORLD_EXPECTED.spawnPoints.map((s) => ({ id: s.id, position: [...s.position], yawDeg: s.yawDeg })),
      objectives: [{ ...CALIBRATION_WORLD_EXPECTED.objective, position: [...CALIBRATION_WORLD_EXPECTED.objective.position] }],
    },
    report: {
      totalInstances,
      totalBatches: instances.length,
      estimatedTriangles: totalInstances * 82 + (CALIBRATION_WORLD.resolution - 1) ** 2 * 2,
      durationMs: 0,
      stageTimingsMs: {},
      invariants: [{ id: "calibration", passed: true, detail: "monde écrit à la main" }],
      warnings: [],
    },
  };
}
