/**
 * Jalon C12 — importeur Godot (packages/exporters/importers/godot).
 *
 * 1. Contrôles statiques, toujours exécutés : constantes GDScript identiques aux contrats,
 *    structure de l'addon (scripts @tool, préchargements existants, options lues = options
 *    déclarées, indentation), monde de calibration conforme à `WorldSolutionSchema` et relu au
 *    bit près, README à jour (commande de calibration, codes d'erreur).
 * 2. Import RÉEL dans Godot sans interface (si Godot ≥ 4.4 et Python ≥ 3.10 sont trouvables ;
 *    ignoré proprement sinon) : le monde de calibration (flèche en L construite par le
 *    blender-sdk) est importé par le greffon (`godot --import`) ET par l'API, depuis le dossier
 *    et depuis l'archive `.tlw` ; la scène obtenue est décrite en JSON par
 *    `importers/godot/tests/run_import.gd` puis confrontée aux attentes calculées ici depuis les
 *    contrats : transformations des instances au flottant près, pointes de la flèche au Nord /
 *    à l'Est / en haut, LOD, teintes, matériaux, terrain, collisions, soleil, ciel, brouillard,
 *    lumières locales, points d'apparition, eau, ponts ; téléchargement HTTP avec cache par
 *    SHA-256, paquets corrompus refusés avec le bon code, monde simulé des contrats.
 *
 * Ce que ce test ne voit pas : le rendu à l'écran (aucune image n'est comparée) ; la validation
 * visuelle est décrite dans importers/godot/README.md.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AlphaModeSchema,
  AssetImposterSchema,
  CONTRACTS_VERSION,
  CollisionSchema,
  INSTANCE_LAYOUT,
  INSTANCE_STRIDE,
  InstanceLayerSchema,
  LightingRigSchema,
  LocalLightSchema,
  MaterialDefSchema,
  PackageAssetSchema,
  ProxyShapeSchema,
  RoadNodeSchema,
  WORLD_PACKAGE_FORMAT,
  WORLD_PACKAGE_FORMAT_VERSION,
  WORLD_PACKAGE_READABLE_FORMAT_VERSIONS,
  TERRAIN_MASK_CHANNELS,
  TERRAIN_MASK_ENCODING,
  WORLD_PACKAGE_MANIFEST_NAME,
  UvModeSchema,
  WorldPackageManifestSchema,
  WorldSolutionSchema,
  quatFromYawDeg,
  type AssetManifest,
  type ExportedFile,
  type Quat,
  type Vec3,
  type WorldPackageManifest,
} from "@terraloom/contracts";
import { MOCK_WORLD_SOLUTION } from "@terraloom/contracts/mocks";
import { CALIBRATION_DESCRIPTOR, CALIBRATION_EXPECTED, CALIBRATION_MATERIALS } from "@terraloom/blender-sdk";
import {
  CALIBRATION_ARROW_ID,
  CALIBRATION_MARKER_ID,
  CALIBRATION_MATERIAL_IDS,
  CALIBRATION_TINT_B,
  CALIBRATION_WORLD,
  CALIBRATION_WORLD_EXPECTED,
  buildCalibrationWorld,
  calibrationLayerAt,
  calibrationTerrainHeight,
  createExporter,
  readWorldPackage,
  type CalibrationInstance,
  CALIBRATION_COVER,
  calibrationCoverAt,
  withCalibrationCover,
} from "../src/index";
import { buildCalibrationArrow, calibrationEngine, writeCalibrationWorld, type CalibrationArrow, type WrittenCalibrationWorld } from "../scripts/calibration-world";

const GODOT_ROOT = fileURLToPath(new URL("../importers/godot/", import.meta.url));
const ADDON = join(GODOT_ROOT, "addons", "terraloom");
const TESTS = join(GODOT_ROOT, "tests");
const README = join(GODOT_ROOT, "README.md");

// =====================================================================================
// outils
// =====================================================================================

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out.sort();
}

const gdFiles = () => listFiles(ADDON).filter((f) => f.endsWith(".gd"));
const read = (p: string) => readFileSync(p, "utf8");

/** Constantes `const NOM := valeur` / `const NOM: Array[String] = [...]` d'un fichier GDScript. */
function gdConstants(source: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of source.matchAll(/^const ([A-Z0-9_]+)(?:\s*:\s*[A-Za-z[\]]+)?\s*:?=\s*(.+)$/gm)) {
    const raw = (m[2] as string).trim();
    if (/^".*"$/.test(raw)) out[m[1] as string] = JSON.parse(raw);
    else if (/^-?\d+$/.test(raw)) out[m[1] as string] = Number(raw);
    else if (/^\[.*\]$/.test(raw)) out[m[1] as string] = JSON.parse(raw);
  }
  return out;
}

/** Fonction de transfert sRGB de Godot (`Color.linear_to_srgb`). */
function srgb(c: number): number {
  return c < 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function rotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const [vx, vy, vz] = v;
  // v + 2w (q × v) + 2 q × (q × v)
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}

/** Position monde d'un point local de l'asset pour une instance (T · R · S). */
function instancePoint(inst: CalibrationInstance, local: readonly number[]): Vec3 {
  const scaled: Vec3 = [(local[0] as number) * inst.scale[0], (local[1] as number) * inst.scale[1], (local[2] as number) * inst.scale[2]];
  const r = rotate(quatFromYawDeg(inst.yawDeg), scaled);
  return [inst.position[0] + r[0], inst.position[1] + r[1], inst.position[2] + r[2]];
}

/** Ligne de 12 flottants (tampon MultiMesh, base en lignes puis origine) appliquée à un point. */
function applyRows(rows: number[], p: readonly number[]): Vec3 {
  const [x, y, z] = p as [number, number, number];
  return [
    (rows[0] as number) * x + (rows[1] as number) * y + (rows[2] as number) * z + (rows[3] as number),
    (rows[4] as number) * x + (rows[5] as number) * y + (rows[6] as number) * z + (rows[7] as number),
    (rows[8] as number) * x + (rows[9] as number) * y + (rows[10] as number) * z + (rows[11] as number),
  ];
}

/** Lignes attendues pour une instance : R(q) · diag(s), puis la position. */
function expectedRows(inst: CalibrationInstance): number[] {
  const ex = rotate(quatFromYawDeg(inst.yawDeg), [inst.scale[0], 0, 0]);
  const ey = rotate(quatFromYawDeg(inst.yawDeg), [0, inst.scale[1], 0]);
  const ez = rotate(quatFromYawDeg(inst.yawDeg), [0, 0, inst.scale[2]]);
  return [ex[0], ey[0], ez[0], inst.position[0], ex[1], ey[1], ez[1], inst.position[1], ex[2], ey[2], ez[2], inst.position[2]];
}

function closeVec(actual: readonly number[], expected: readonly number[], digits: number): void {
  expect(actual.length).toBe(expected.length);
  expected.forEach((v, i) => expect(actual[i] as number).toBeCloseTo(v, digits));
}

/** Manifeste d'une flèche de synthèse (contrôles statiques sans Python). */
function syntheticArrow(): AssetManifest {
  return {
    id: CALIBRATION_ARROW_ID,
    version: 1,
    title: CALIBRATION_DESCRIPTOR.title,
    description: CALIBRATION_DESCRIPTOR.description ?? "",
    category: "prop",
    tags: ["calibration"],
    biomes: [],
    styleIds: [],
    bounds: { min: [...CALIBRATION_EXPECTED.bounds.min], max: [...CALIBRATION_EXPECTED.bounds.max] },
    lods: [],
    imposter: null,
    collision: { type: "trimesh", uri: null },
    sockets: [],
    materialSlots: CALIBRATION_EXPECTED.materials.map((m) => ({ slot: m, pbrClass: m, uvMode: "metric" as const, defaultMaterialId: null, tintable: false })),
    placement: {
      footprint: { shape: "rect", halfExtentsM: [1.175, 2.075] },
      alignToSlope: 0,
      maxSlopeDeg: 90,
      sinkDepthM: 0,
      scaleRange: [1, 1],
      randomYaw: false,
      yawSnapDeg: null,
      flattenTerrain: false,
    },
    proxy: [{ primitive: "box", size: [2.35, 3, 4.15], offset: [0, 1.5, 0], color: [0.5, 0.5, 0.5] }],
    thumbnails: [],
    castShadows: true,
    recipe: null,
    license: "CC0-1.0",
    author: "terraloom",
  };
}

// =====================================================================================
// 1. contrôles statiques
// =====================================================================================

describe("addon Godot : contrôles statiques", () => {
  it("les constantes GDScript sont celles des contrats", () => {
    const c = gdConstants(read(join(ADDON, "core", "constants.gd")));
    expect(c.FORMAT).toBe(WORLD_PACKAGE_FORMAT);
    expect(c.FORMAT_VERSION).toBe(WORLD_PACKAGE_FORMAT_VERSION);
    expect(c.READABLE_FORMAT_VERSIONS).toEqual([...WORLD_PACKAGE_READABLE_FORMAT_VERSIONS]);
    expect(c.MANIFEST_NAME).toBe(WORLD_PACKAGE_MANIFEST_NAME);
    expect(c.CONTRACTS_MAJOR).toBe(Number(CONTRACTS_VERSION.split(".")[0]));
    expect(c.INSTANCE_LAYOUT).toBe(INSTANCE_LAYOUT);
    expect(c.INSTANCE_STRIDE).toBe(INSTANCE_STRIDE);
    expect(c.INSTANCE_LAYERS).toEqual(InstanceLayerSchema.options);
    expect(c.COLLISION_TYPES).toEqual(CollisionSchema.shape.type.options);
    expect(c.SKY_MODELS).toEqual(LightingRigSchema.shape.sky.shape.model.options);
    expect(c.TONEMAPPERS).toEqual(LightingRigSchema.shape.postprocess.shape.tonemapper.options);
    expect(c.LOCAL_LIGHT_TYPES).toEqual(LocalLightSchema.shape.type.options);
    expect(c.ROAD_NODE_KINDS).toEqual(RoadNodeSchema.shape.kind.options);
    expect(c.MATERIAL_MAPS).toEqual(Object.keys(MaterialDefSchema.shape.maps.shape));
    expect(c.OPTIONAL_MATERIAL_MAPS).toEqual(["opacity"]);
    expect(c.ALPHA_MODES).toEqual(AlphaModeSchema.options);
    expect(c.UV_MODES).toEqual(UvModeSchema.options);
    expect(c.TERRAIN_MASK_CHANNELS).toEqual([...TERRAIN_MASK_CHANNELS]);
    expect(c.MASK_BANK_FADE_M).toBe(TERRAIN_MASK_ENCODING.bankFadeM);
    expect(c.PROXY_PRIMITIVES).toEqual(ProxyShapeSchema.shape.primitive.options);
    expect(c.IMPOSTER_KINDS).toEqual([AssetImposterSchema.shape.kind.value]);
    expect(c.IMPOSTER_MAX_VIEWS).toBe(AssetImposterSchema.shape.views.maxValue);
    expect([c.IMPOSTER_MIN_FRAME_PX, c.IMPOSTER_MAX_FRAME_PX]).toEqual([AssetImposterSchema.shape.framePx.minValue, AssetImposterSchema.shape.framePx.maxValue]);
    const proxyShape = { primitive: "box", size: [1, 1, 1], offset: [0, 0.5, 0], color: [0.5, 0.5, 0.5] };
    const maxProxies = c.MAX_PROXIES as number;
    expect(PackageAssetSchema.shape.proxy.safeParse(Array(maxProxies).fill(proxyShape)).success).toBe(true);
    expect(PackageAssetSchema.shape.proxy.safeParse(Array(maxProxies + 1).fill(proxyShape)).success).toBe(false);
    expect(c.HEIGHTMAP_ENCODING).toBe(WorldPackageManifestSchema.shape.terrain.shape.heightmap.shape.encoding.value);
    expect(c.R16_MAX).toBe(65535);
    // TerrainSchema.layers : .min(1).max(8) (packages/contracts/src/world.ts).
    expect(c.MAX_TERRAIN_LAYERS).toBe(8);
    expect(c.SHA256_EMPTY).toBe(createHash("sha256").update(Buffer.alloc(0)).digest("hex"));
    const cfg = read(join(ADDON, "plugin.cfg"));
    expect(cfg).toContain(`version="${c.IMPORTER_VERSION as string}"`);
    expect(cfg).toContain('script="plugin.gd"');
  });

  it("structure : scripts @tool, préchargements existants, une seule classe globale, tabulations", () => {
    const files = gdFiles();
    expect(files.map((f) => f.slice(ADDON.length + 1).replace(/\\/g, "/"))).toEqual(
      expect.arrayContaining(["plugin.gd", "import_plugin.gd", "world_importer.gd", "core/constants.gd", "core/terrain_builder.gd", "core/instance_builder.gd", "core/lighting_builder.gd"]),
    );
    for (const f of files) {
      const src = read(f);
      // Dans l'éditeur, un script sans @tool instancié par un greffon n'exécute pas son code.
      expect(src.split(/\r?\n/)[0], f).toBe("@tool");
      for (const m of src.matchAll(/preload\("([^"]+)"\)/g)) {
        const target = (m[1] as string).startsWith("res://") ? join(GODOT_ROOT, (m[1] as string).slice(6)) : resolve(dirname(f), m[1] as string);
        expect(existsSync(target), `${f} précharge ${m[1]}`).toBe(true);
      }
      src.split(/\r?\n/).forEach((line, i) => expect(/^ +\S/.test(line), `${f}:${i + 1} indenté par des espaces`).toBe(false));
      expect(src.includes("\r"), `${f} : fins de ligne CRLF`).toBe(false);
    }
    const globals = files.flatMap((f) => [...read(f).matchAll(/^class_name\s+(\w+)/gm)].map((m) => m[1]));
    expect(globals).toEqual(["TerraloomWorldImporter"]);
    expect(existsSync(join(ADDON, "shaders", "terrain.gdshader"))).toBe(true);
  });

  it("chaque option lue par l'importeur est déclarée (et réciproquement)", () => {
    const declared = new Set([...read(join(ADDON, "world_importer.gd")).matchAll(/^\t"([a-z_]+\/[a-z0-9_]+)": \[/gm)].map((m) => m[1] as string));
    const used = new Set(gdFiles().flatMap((f) => [...read(f).matchAll(/opt\("([^"]+)"\)/g)].map((m) => m[1] as string)));
    expect([...used].filter((o) => !declared.has(o))).toEqual([]);
    expect([...declared].filter((o) => !used.has(o)).sort()).toEqual([]);
    expect(declared.size).toBeGreaterThanOrEqual(20);
  });

  it("le README documente la calibration, chaque code d'erreur et chaque option", () => {
    const readme = read(README);
    expect(readme).toContain("packages/exporters/scripts/calibration-world.ts");
    const codes = new Set(gdFiles().flatMap((f) => [...read(f).matchAll(/fail\("([a-z_]+\.[a-z_]+)"/g)].map((m) => m[1] as string)));
    expect(codes.size).toBeGreaterThanOrEqual(6);
    for (const code of codes) expect(readme, `code ${code}`).toContain(`\`${code}\``);
    for (const m of read(join(ADDON, "world_importer.gd")).matchAll(/^\t"([a-z_]+\/[a-z0-9_]+)": \[/gm)) expect(readme, `option ${m[1]}`).toContain(`\`${m[1]}\``);
  });

  it("le monde de calibration est conforme aux contrats et se relit au bit près", async () => {
    const solution = buildCalibrationWorld(syntheticArrow());
    expect(() => WorldSolutionSchema.parse(solution)).not.toThrow();
    const files = await createExporter("godot").export(solution, { embedAssets: false });
    const back = readWorldPackage(files);
    expect(() => WorldPackageManifestSchema.parse(back.manifest)).not.toThrow();
    const { resolution, sizeM, splatResolution } = CALIBRATION_WORLD;
    const step = sizeM / (resolution - 1);
    // Ligne 0 = bord Nord ; sommet de la colline en (16, −16) : ligne 8, colonne 24.
    expect(back.heights[8 * resolution + 24]).toBeCloseTo(CALIBRATION_WORLD.hill.heightM, 3);
    for (let row = 0; row < resolution; row++)
      for (let col = 0; col < resolution; col++)
        expect(back.heights[row * resolution + col]).toBeCloseTo(calibrationTerrainHeight(-sizeM / 2 + col * step, -sizeM / 2 + row * step), 3);
    const layers = back.manifest.terrain.layers.length;
    for (const q of Object.values(CALIBRATION_WORLD_EXPECTED.quadrants)) {
      const col = Math.floor(((q.center[0] + sizeM / 2) / sizeM) * splatResolution);
      const row = Math.floor(((q.center[1] + sizeM / 2) / sizeM) * splatResolution);
      expect(back.splat[(row * splatResolution + col) * layers + q.layer]).toBe(255);
      expect(calibrationLayerAt(q.center[0], q.center[1])).toBe(q.layer);
    }
    // Chaque instance attendue est dans un lot, à l'identique.
    const all = back.instances.flatMap((b) => Array.from({ length: b.count }, (_, i) => ({ b, i })));
    expect(all).toHaveLength(CALIBRATION_WORLD_EXPECTED.instances.length);
    CALIBRATION_WORLD_EXPECTED.instances.forEach((inst, k) => {
      const { b, i } = all[k] as (typeof all)[number];
      expect(b.assetId).toBe(inst.assetId);
      const t = Array.from(b.transforms.subarray(i * INSTANCE_STRIDE, (i + 1) * INSTANCE_STRIDE));
      closeVec(t, [...inst.position, ...quatFromYawDeg(inst.yawDeg), ...inst.scale], 6);
    });
    expect(back.instances.filter((b) => b.tints).map((b) => Array.from(b.tints as Uint8Array))).toEqual([[...CALIBRATION_TINT_B]]);
  });
});

// =====================================================================================
// 2. import réel dans Godot
// =====================================================================================

interface GodotLocation {
  command: string;
  version: string;
}

function probeGodot(command: string): GodotLocation | null {
  const r = spawnSync(command, ["--version"], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/m.exec(`${r.stdout ?? ""}`.trim());
  if (r.status !== 0 || !m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > 4 || (major === 4 && minor >= 4) ? { command, version: (r.stdout as string).trim() } : null;
}

/** Godot ≥ 4.4 : TERRALOOM_GODOT, PATH, puis emplacements usuels (sous Windows, l'exécutable console). */
function findGodot(): GodotLocation | null {
  const candidates: string[] = [];
  const env = process.env.TERRALOOM_GODOT?.trim();
  if (env) candidates.push(env);
  const win = process.platform === "win32";
  const names = win ? ["godot.exe", "godot4.exe", "Godot.exe"] : ["godot", "godot4", "Godot"];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) for (const n of names) if (dir) candidates.push(join(dir, n));
  const roots: string[] = [];
  if (win) {
    const local = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
    roots.push(join(local, "Microsoft", "WinGet", "Packages"), join(local, "Programs"), "C:\\Program Files", "C:\\Program Files (x86)\\Steam\\steamapps\\common", join(homedir(), "scoop", "apps"));
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/Godot.app/Contents/MacOS/Godot", join(homedir(), "Applications", "Godot.app", "Contents", "MacOS", "Godot"));
  } else {
    candidates.push("/usr/bin/godot4", "/usr/bin/godot", "/usr/local/bin/godot", "/usr/local/bin/godot4", join(homedir(), ".local", "bin", "godot"));
  }
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root)) {
      if (!/godot/i.test(entry)) continue;
      const dir = join(root, entry);
      try {
        const execs = readdirSync(dir).filter((f) => /^godot.*\.exe$/i.test(f));
        // L'exécutable « _console » écrit sur la sortie standard (l'autre est une appli fenêtrée).
        execs.sort((a, b) => Number(/console/i.test(b)) - Number(/console/i.test(a)) || b.localeCompare(a));
        for (const e of execs) candidates.push(join(dir, e));
      } catch {
        /* dossier illisible */
      }
    }
  }
  for (const c of candidates) {
    if (c !== env && !existsSync(c)) continue;
    const found = probeGodot(c);
    if (found) return found;
  }
  return null;
}

const GODOT = findGodot();
const ENGINE = calibrationEngine();
if (!GODOT) console.warn("[exporters] Godot ≥ 4.4 introuvable : import réel IGNORÉ (définir TERRALOOM_GODOT).");
if (!ENGINE) console.warn("[exporters] Python ≥ 3.10 introuvable : flèche de calibration non construite, import réel IGNORÉ.");

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Godot en tâche de fond (asynchrone : le serveur HTTP du test doit pouvoir répondre). */
function runGodot(args: string[], cwd: string, timeoutMs = 180_000): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn((GODOT as GodotLocation).command, ["--headless", "--no-header", ...args], { cwd, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Godot n'a pas fini en ${timeoutMs} ms\n${stdout.slice(-2000)}\n${stderr.slice(-2000)}`));
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolvePromise({ status, stdout, stderr });
    });
  });
}

// ---------- forme du rapport de run_import.gd ----------

interface MeshSurface {
  name: string;
  vertices: number;
  triangles: number;
  extremes: { north: number[]; east: number[]; top: number[]; bottom: number[] };
  first_triangle_cross: number[];
  has_tangents: boolean;
  material: {
    class?: string;
    name?: string;
    id?: string;
    albedo_color?: number[];
    roughness?: number;
    metallic?: number;
    vertex_color_use_as_albedo?: boolean;
    albedo_texture?: boolean;
    orm_texture?: boolean;
    normal_texture?: boolean;
    uv1_scale?: number[];
    transparency?: number;
    cull_mode?: number;
    backlight_enabled?: boolean;
    uv_mode?: string;
    shader?: string;
  };
}
interface MeshDesc {
  class: string;
  aabb: { min: number[]; max: number[] };
  surfaces: MeshSurface[];
}
interface Xform {
  origin: number[];
  x: number[];
  y: number[];
  z: number[];
}
interface BatchDesc {
  path: string;
  layer: string;
  asset: string;
  batch: number;
  lod: number;
  proxy: boolean;
  imposter: boolean;
  instance_count: number;
  use_colors: boolean;
  buffer: number[];
  custom_aabb: { min: number[]; max: number[] };
  visibility_range_begin: number;
  visibility_range_end: number;
  visibility_range_begin_margin: number;
  visibility_range_end_margin: number;
  cast_shadow: number;
  mesh: MeshDesc;
}
interface SceneDesc {
  ok: boolean;
  error?: { code: string; message: string; path: string };
  warnings?: Array<{ code: string; message: string; path: string }>;
  timings_ms?: Record<string, number>;
  fetch?: { package: number; cache: number; downloaded: number; failed: number };
  name: string;
  meta: { world: { id: string; totalInstances: number }; importer: { version: string }; format: string };
  tree: Array<{ path: string; class: string; owned: boolean }>;
  terrain: {
    chunk_count: number;
    chunks: Array<MeshDesc & { name: string; chunk: number[]; normals_up: boolean }>;
    vertex_heights: Record<string, number>;
    material: {
      shader: string;
      layer_count: number;
      layer_tiling: number[];
      layer_fallback: number[][];
      layer_maps: number[][];
      layer_textures: number[][];
      layer_compressed: boolean[];
      layer_porosity: number[];
      layers_node_material: boolean;
      mask_channels: number[];
      splats: Array<{ width: number; height: number; data: number[] }>;
    };
    collision: { width: number; depth: number; scale: number[]; position: number[]; data: number[] };
  };
  batches: BatchDesc[];
  collisions: Array<{ name: string; asset: string; shapes: Array<{ class: string; size?: number[]; faces?: number; faces_aabb?: { min: number[]; max: number[] }; transform: Xform }> }>;
  lighting: {
    meta: { physical_light_units: boolean; ev100: number; exposure_normalization: number };
    sun: { forward: number[]; color: number[]; energy: number; lux: number; temperature: number; angular_distance: number; shadow: boolean; max_distance: number; shadow_mode: number };
    environment: {
      background_mode: number;
      sky: { class: string; turbidity?: number };
      ambient_light_source: number;
      tonemap_mode: number;
      glow_enabled: boolean;
      glow_intensity: number;
      fog_enabled: boolean;
      fog_mode: number;
      fog_density: number;
      fog_light_color: number[];
      fog_sky_affect: number;
      volumetric_fog_enabled: boolean;
      fog_aerial_perspective: number;
      fog_sun_scatter: number;
      ssao_enabled: boolean;
      ssil_enabled: boolean;
      sdfgi_enabled: boolean;
      background_intensity: number;
    };
    camera_attributes?: { aperture: number; shutter_speed: number; sensitivity: number };
    fog_volume?: { size: number[]; position: number[]; density: number; height_falloff: number };
    bounce?: { forward: number[]; color: number[]; energy: number; shadow: boolean; specular: number };
    local_lights: Array<{ class: string; position: number[]; forward: number[]; color: number[]; energy: number; lumens: number; shadow: boolean; range: number; angle?: number }>;
  };
  gameplay: Record<"SpawnPoints" | "Objectives" | "Pois" | "Settlements", Array<{ name: string; class: string; transform: Xform; groups: string[]; meta: Record<string, unknown> }>>;
  water: Array<MeshDesc & { path: string; transform: Xform }>;
  roads: { meshes: Array<MeshDesc & { path: string }>; paths: Array<{ path: string; points: number[][] }>; markers: number };
}
interface Report {
  godot: string;
  direct: SceneDesc;
  imported?: SceneDesc;
}

describe.skipIf(!GODOT || !ENGINE)("import réel dans Godot (monde de calibration)", () => {
  let work: string;
  let project: string;
  let arrow: CalibrationArrow;
  let world: WrittenCalibrationWorld;
  let folderReport: Report;
  let zipReport: Report;
  let importRun: RunResult;
  let manifest: WorldPackageManifest;
  let scene: SceneDesc;

  /** Projet Godot jetable : l'addon, les scripts de test, le greffon activé. */
  function makeProject(dir: string, extra = ""): string {
    mkdirSync(join(dir, "addons"), { recursive: true });
    cpSync(ADDON, join(dir, "addons", "terraloom"), { recursive: true });
    cpSync(TESTS, join(dir, "terraloom_tests"), { recursive: true });
    writeFileSync(
      join(dir, "project.godot"),
      `config_version=5\n\n[application]\nconfig/name="terraloom-c12-test"\n\n[editor_plugins]\nenabled=PackedStringArray("res://addons/terraloom/plugin.cfg")\n${extra}`,
    );
    return dir;
  }

  async function importReport(pkg: string, options: Record<string, unknown> = {}, imported?: string, proj = project): Promise<Report> {
    const out = join(work, `report-${Math.random().toString(36).slice(2)}.json`);
    const args = ["--path", proj, "-s", "res://terraloom_tests/run_import.gd", "--", "--package", pkg, "--out", out, "--options", JSON.stringify(options)];
    if (imported) args.push("--imported", imported);
    const run = await runGodot(args, proj);
    if (run.status !== 0 || !existsSync(out)) throw new Error(`run_import a échoué (${run.status})\n${run.stdout.slice(-3000)}\n${run.stderr.slice(-3000)}`);
    return JSON.parse(read(out)) as Report;
  }

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "terraloom-godot-"));
    arrow = await buildCalibrationArrow(ENGINE);
    world = await writeCalibrationWorld({ outDir: join(work, "out"), arrow });
    manifest = world.manifest;
    project = makeProject(join(work, "project"));
    cpSync(world.tlw, join(project, "calibration.tlw"));
    importRun = await runGodot(["--path", project, "--import"], project, 240_000);
    folderReport = await importReport(world.folder, {}, "res://calibration.tlw");
    zipReport = await importReport(world.tlw);
    scene = folderReport.direct;
  }, 600_000);

  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it("importe sans erreur ni avertissement, par l'API (dossier et .tlw) et par le greffon", () => {
    expect(importRun.status, importRun.stderr.slice(-2000)).toBe(0);
    expect(importRun.stdout).toContain("Terraloom : « calibration.tlw » importé");
    for (const d of [folderReport.direct, zipReport.direct, folderReport.imported as SceneDesc]) {
      expect(d.ok, JSON.stringify(d.error)).toBe(true);
    }
    expect(scene.error?.code).toBe("");
    expect(scene.warnings).toEqual([]);
    expect(zipReport.direct.warnings).toEqual([]);
    expect(scene.name).toBe(CALIBRATION_WORLD.id);
    expect(scene.meta.world.totalInstances).toBe(CALIBRATION_WORLD_EXPECTED.instances.length);
    expect(scene.meta.format).toBe(WORLD_PACKAGE_FORMAT);
    expect(scene.fetch).toEqual({ package: arrow.manifest.lods.length + 4, cache: 0, downloaded: 0, failed: 0 });
    expect(folderReport.godot).toMatch(/^4\./);
  });

  it("chaque script GDScript compile sans avertissement (avertissements usuels traités en erreurs)", async () => {
    const strict = [
      "unused_variable", "unused_local_constant", "unused_parameter", "unused_private_class_variable", "shadowed_variable",
      "shadowed_variable_base_class", "shadowed_global_identifier", "integer_division", "narrowing_conversion",
      "int_as_enum_without_cast", "int_as_enum_without_match", "incompatible_ternary", "standalone_expression",
      "standalone_ternary", "unreachable_code", "unreachable_pattern", "confusable_local_declaration", "confusable_local_usage",
      "static_called_on_instance", "unassigned_variable", "unassigned_variable_op_assign", "inference_on_variant", "missing_tool",
      "unsafe_void_return",
    ];
    // directory_rules vide : les avertissements ne sont plus ignorés sous res://addons.
    const proj = makeProject(join(work, "strict"), `\n[debug]\n\ngdscript/warnings/directory_rules={}\n${strict.map((w) => `gdscript/warnings/${w}=2`).join("\n")}\n`);
    const scripts = [...listFiles(join(proj, "addons")), ...listFiles(join(proj, "terraloom_tests"))].filter((f) => f.endsWith(".gd"));
    expect(scripts.length).toBeGreaterThanOrEqual(18);
    for (const file of scripts) {
      const res = `res://${file.slice(proj.length + 1).replace(/\\/g, "/")}`;
      const run = await runGodot(["--path", proj, "--check-only", "-s", res], proj, 60_000);
      const errors = `${run.stdout}\n${run.stderr}`.split(/\r?\n/).filter((l) => /SCRIPT ERROR|Parse Error|Failed to load script/.test(l));
      expect(errors, res).toEqual([]);
    }
  }, 300_000);

  it("la scène a la structure documentée et chaque nœud appartient à la racine (enregistrable)", () => {
    const paths = new Map(scene.tree.map((n) => [n.path, n.class]));
    for (const [p, cls] of [
      ["Terrain/chunk_0_0", "MeshInstance3D"],
      ["Terrain/chunk_1_1", "MeshInstance3D"],
      ["Terrain/Collision/HeightMap", "CollisionShape3D"],
      ["Lighting/Sun", "DirectionalLight3D"],
      ["Lighting/GroundBounce", "DirectionalLight3D"],
      ["Lighting/Environment", "WorldEnvironment"],
      ["Gameplay/SpawnPoints/calibration-spawn", "Marker3D"],
      ["Water/calibration-lake", "MeshInstance3D"],
      ["Roads/calibration-bridge/Deck", "MeshInstance3D"],
      ["Roads/calibration-road/Path", "Path3D"],
    ] as const)
      expect(paths.get(p), p).toBe(cls);
    expect(scene.tree.every((n) => n.owned)).toBe(true);
    // Les chaussées hors pont sont peintes dans le terrain : pas de maillage par défaut.
    expect(paths.has("Roads/calibration-road/Surface")).toBe(false);
  });

  it("le greffon d'import (godot --import) et l'archive .tlw produisent la même scène que l'API", () => {
    const strip = (d: SceneDesc) => ({ tree: d.tree, batches: d.batches, terrain: d.terrain, lighting: d.lighting, gameplay: d.gameplay, water: d.water, roads: d.roads, collisions: d.collisions });
    expect(strip(zipReport.direct)).toEqual(strip(scene));
    // Import SANS interface (moteur de rendu factice) : les textures 2D du sol s'enregistrent comme le
    // reste ; la scène relue est celle de l'API, textures comprises.
    const imported = folderReport.imported as SceneDesc;
    expect(importRun.stdout + importRun.stderr).not.toContain("terrain.");
    expect(strip(imported)).toEqual(strip(scene));
  });

  it("terrain : quatre chunks, hauteurs du R16 au flottant près, faces vers le haut, collision exacte", async () => {
    const back = readWorldPackage(world.files);
    const { resolution, sizeM } = CALIBRATION_WORLD;
    const step = sizeM / (resolution - 1);
    expect(scene.terrain.chunk_count).toBe(4);
    expect(scene.terrain.chunks.map((c) => c.name).sort()).toEqual(["chunk_0_0", "chunk_0_1", "chunk_1_0", "chunk_1_1"]);
    for (const c of scene.terrain.chunks) {
      expect(c.normals_up).toBe(true);
      // Sens horaire vu du dessus (convention de Godot) : produit vectoriel vers le bas.
      expect(c.surfaces[0]?.first_triangle_cross[1] as number).toBeLessThan(0);
      expect(c.surfaces[0]?.has_tangents).toBe(true);
      expect(c.surfaces[0]?.vertices).toBe(17 * 17);
    }
    let checked = 0;
    for (let row = 0; row < resolution; row++)
      for (let col = 0; col < resolution; col++) {
        const key = `${Math.round((-sizeM / 2 + col * step) * 1000)},${Math.round((-sizeM / 2 + row * step) * 1000)}`;
        expect(scene.terrain.vertex_heights[key], key).toBeCloseTo(back.heights[row * resolution + col] as number, 5);
        checked++;
      }
    expect(checked).toBe(resolution * resolution);
    // Colline au nord-est : la ligne 0 du R16 est bien le bord Nord, la colonne 0 l'Ouest.
    expect(scene.terrain.vertex_heights["16000,-16000"]).toBeCloseTo(CALIBRATION_WORLD.hill.heightM, 3);
    expect(scene.terrain.vertex_heights["-16000,16000"]).toBe(0);
    const col = scene.terrain.collision;
    expect([col.width, col.depth]).toEqual([resolution, resolution]);
    closeVec(col.scale, [step, step, step], 9);
    closeVec(col.position, [0, 0, 0], 9);
    col.data.forEach((v, i) => expect(v * step).toBeCloseTo(back.heights[i] as number, 4));
  });

  it("terrain : matériau de mélange (couches, secours linéaires, cartes, poids exacts)", () => {
    const m = scene.terrain.material;
    expect(m.shader).toBe("res://addons/terraloom/shaders/terrain.gdshader");
    expect(m.layer_count).toBe(manifest.terrain.layers.length);
    manifest.terrain.layers.forEach((l, k) => {
      expect(m.layer_tiling[k]).toBeCloseTo(l.tilingM, 6);
      const def = manifest.materials.find((d) => d.id === l.materialId);
      closeVec(m.layer_fallback[k] as number[], [...(def?.fallback.baseColor as number[]), def?.fallback.roughness as number], 6);
      expect(m.layer_maps[k]?.slice(0, 3)).toEqual(k === 0 ? [1, 1, 1] : [0, 0, 0]);
    });
    // Lot R2 : toutes les couches sont texturées, en calques de même taille (couleur, normale, ORM,
    // hauteur) gardés par le nœud TerrainLayers, qui crée les Texture2DArray au chargement ; une carte
    // absente devient un calque uni de secours. La couche de base est texturée, sans hauteur.
    const px = CALIBRATION_WORLD.textureSizePx;
    const rows = manifest.terrain.layers.map(() => [px, px, px, px]);
    expect(m.layer_textures).toEqual(rows);
    expect(m.layers_node_material).toBe(true);
    // Les images survivent à l'enregistrement de la scène par le greffon, même sans affichage
    // (--headless) : un Texture2DArray, lui, y perdait les siennes.
    expect(folderReport.imported?.terrain.material.layer_textures).toEqual(rows);
    // Compressées en VRAM (S3TC ici, ce que le serveur annonce même en headless), à l'import direct
    // comme dans la scène enregistrée : un projet neuf a ses réglages `import_*` à faux, qui
    // désactivaient la compression sans avertissement. Les poids (splats) restent en RGBA8 exact, la
    // hauteur en 8 bits non compressés.
    expect(m.layer_compressed).toEqual([true, true, true, false]);
    expect(folderReport.imported?.terrain.material.layer_compressed).toEqual([true, true, true, false]);
    const back = readWorldPackage(world.files);
    const n = CALIBRATION_WORLD.splatResolution;
    expect(m.splats.map((s) => [s.width, s.height])).toEqual([
      [n, n],
      [n, n],
    ]);
    const layers = manifest.terrain.layers.length;
    for (let g = 0; g < 2; g++)
      for (let p = 0; p < n * n; p++)
        for (let c = 0; c < 4; c++) {
          const k = g * 4 + c;
          expect(m.splats[g]?.data[p * 4 + c], `image ${g}, texel ${p}, canal ${c}`).toBe(k < layers ? back.splat[p * layers + k] : 0);
        }
  });

  /** Lot (LOD 0) contenant l'instance `inst`, et ses 12 flottants. */
  function findInstance(inst: CalibrationInstance): { batch: BatchDesc; rows: number[] } {
    for (const b of scene.batches) {
      if (b.asset !== inst.assetId || b.lod !== 0) continue;
      const stride = b.use_colors ? 16 : 12;
      for (let i = 0; i < b.instance_count; i++) {
        const rows = b.buffer.slice(i * stride, i * stride + 12);
        if (Math.abs((rows[3] as number) - inst.position[0]) < 1e-6 && Math.abs((rows[11] as number) - inst.position[2]) < 1e-6) return { batch: b, rows };
      }
    }
    throw new Error(`instance ${inst.name} introuvable`);
  }

  it("instances : transformations T·R·S au flottant près dans le tampon MultiMesh natif", () => {
    for (const inst of CALIBRATION_WORLD_EXPECTED.instances) {
      const { rows } = findInstance(inst);
      closeVec(rows, expectedRows(inst), 6);
    }
    expect(scene.batches.reduce((n, b) => n + (b.lod === 0 ? b.instance_count : 0), 0)).toBe(CALIBRATION_WORLD_EXPECTED.instances.length);
  });

  it("flèche : pointe rouge au Nord, bras vert à l'Est, mât bleu en haut, aux bonnes longueurs, pour chaque instance", () => {
    for (const inst of Object.values(CALIBRATION_WORLD_EXPECTED.arrows)) {
      const { batch, rows } = findInstance(inst);
      const byName = new Map(batch.mesh.surfaces.map((s) => [s.name, s]));
      expect([...byName.keys()]).toEqual([...CALIBRATION_EXPECTED.materials]);
      const north = byName.get(CALIBRATION_MATERIALS.north) as MeshSurface;
      const east = byName.get(CALIBRATION_MATERIALS.east) as MeshSurface;
      const up = byName.get(CALIBRATION_MATERIALS.up) as MeshSurface;
      // Repère de l'asset : identique à celui du blender-sdk (aucune conversion par l'importeur glTF).
      // GLB en float32 : 1e-4 près.
      closeVec(north.extremes.north, CALIBRATION_EXPECTED.northTip, 4);
      expect(east.extremes.east[0] as number).toBeCloseTo(CALIBRATION_EXPECTED.eastTip[0], 4);
      expect(up.extremes.top[1] as number).toBeCloseTo(CALIBRATION_EXPECTED.mastTop[1], 4);
      // Monde : le tampon appliqué aux pointes donne la position attendue par les contrats.
      closeVec(applyRows(rows, north.extremes.north), instancePoint(inst, CALIBRATION_EXPECTED.northTip), 4);
      closeVec(applyRows(rows, up.extremes.top), instancePoint(inst, [up.extremes.top[0] as number, CALIBRATION_EXPECTED.mastTop[1], up.extremes.top[2] as number]), 4);
      expect(applyRows(rows, up.extremes.top)[1]).toBeCloseTo(3 * inst.scale[1], 4);
    }
    // A : la pointe est LE point le plus au Nord de l'instance, le bras vert le plus à l'Est.
    const a = findInstance(CALIBRATION_WORLD_EXPECTED.arrows.A);
    const worldExtremes = a.batch.mesh.surfaces.flatMap((s) => [s.extremes.north, s.extremes.east].map((p) => ({ s: s.name, p: applyRows(a.rows, p) })));
    const mostNorth = worldExtremes.reduce((best, e) => (e.p[2] < best.p[2] ? e : best));
    const mostEast = worldExtremes.reduce((best, e) => (e.p[0] > best.p[0] ? e : best));
    expect(mostNorth.s).toBe(CALIBRATION_MATERIALS.north);
    expect(mostEast.s).toBe(CALIBRATION_MATERIALS.east);
    // B (lacet +90°) : la pointe rouge part vers l'Ouest.
    const b = findInstance(CALIBRATION_WORLD_EXPECTED.arrows.B);
    const tip = applyRows(b.rows, CALIBRATION_EXPECTED.northTip);
    expect(tip[0]).toBeLessThan(CALIBRATION_WORLD_EXPECTED.arrows.B.position[0] - 2);
    closeVec(tip, instancePoint(CALIBRATION_WORLD_EXPECTED.arrows.B, CALIBRATION_EXPECTED.northTip), 4);
  });

  it("matériaux : liaisons de la palette (StandardMaterial3D sans carte ORM), couleurs sRGB des secours linéaires, teinte autorisée", () => {
    const a = findInstance(CALIBRATION_WORLD_EXPECTED.arrows.A).batch;
    const ids: Record<string, string> = {
      [CALIBRATION_MATERIALS.north]: CALIBRATION_MATERIAL_IDS.arrowNorth,
      [CALIBRATION_MATERIALS.east]: CALIBRATION_MATERIAL_IDS.arrowEast,
      [CALIBRATION_MATERIALS.up]: CALIBRATION_MATERIAL_IDS.arrowUp,
    };
    for (const s of a.mesh.surfaces) {
      const def = manifest.materials.find((m) => m.id === ids[s.name]);
      expect(s.material.class).toBe("StandardMaterial3D");
      expect(s.material.id).toBe(ids[s.name]);
      closeVec(s.material.albedo_color as number[], [...(def?.fallback.baseColor as number[]).map(srgb), 1], 5);
      expect(s.material.roughness).toBeCloseTo(def?.fallback.roughness as number, 6);
      expect(s.material.vertex_color_use_as_albedo).toBe(true);
      expect(s.material.albedo_texture).toBe(false);
      closeVec(s.material.uv1_scale as number[], [1 / (def?.tilingM as number), 1 / (def?.tilingM as number), 1], 6);
      // Opaque, une seule face, sans rétroéclairage, UV métriques.
      expect([s.material.transparency, s.material.cull_mode, s.material.backlight_enabled, s.material.uv_mode]).toEqual([0, 0, false, "metric"]);
    }
  });

  it("teintes : seul le lot de B porte des couleurs, RGBA8 / 255", () => {
    const tinted = scene.batches.filter((b) => b.use_colors);
    expect(new Set(tinted.map((b) => b.batch))).toEqual(new Set([findInstance(CALIBRATION_WORLD_EXPECTED.arrows.B).batch.batch]));
    for (const b of tinted) closeVec(b.buffer.slice(12, 16), CALIBRATION_TINT_B.map((v) => v / 255), 6);
  });

  it("LOD : un nœud par niveau, plages de visibilité conservatrices (centre de la boîte + rayon du lot)", () => {
    const fovTan = Math.tan(((75 / 2) * Math.PI) / 180);
    const size = Math.max(...CALIBRATION_EXPECTED.bounds.max.map((v, i) => v - (CALIBRATION_EXPECTED.bounds.min[i] as number)));
    const lodHeights = arrow.manifest.lods.map((l) => l.minScreenHeight);
    manifest.instanceBatches.forEach((mb, index) => {
      const nodes = scene.batches.filter((b) => b.batch === index).sort((p, q) => p.lod - q.lod);
      const asset = manifest.assets[mb.assetIndex];
      if (asset?.id === CALIBRATION_MARKER_ID) {
        expect(nodes).toHaveLength(1);
        expect(nodes[0]?.proxy).toBe(true);
        expect([nodes[0]?.visibility_range_begin, nodes[0]?.visibility_range_end]).toEqual([0, 0]);
        return;
      }
      expect(nodes.map((n) => n.lod)).toEqual(arrow.manifest.lods.map((l) => l.level));
      const insts = CALIBRATION_WORLD_EXPECTED.instances.filter((i) => i.assetId === CALIBRATION_ARROW_ID && Math.floor((i.position[0] + 32) / 32) === mb.chunk[0] && Math.floor((i.position[2] + 32) / 32) === mb.chunk[1]);
      const maxScale = Math.max(...insts.flatMap((i) => i.scale.map(Math.abs)));
      const radius = 0.5 * Math.hypot(mb.bounds.max[0] - mb.bounds.min[0], mb.bounds.max[2] - mb.bounds.min[2]);
      const d = lodHeights.map((s) => (size * maxScale) / (2 * s * fovTan));
      nodes.forEach((n, k) => {
        expect(n.visibility_range_begin).toBeCloseTo(k === 0 ? 0 : (d[k - 1] as number) + radius, 3);
        expect(n.visibility_range_end).toBeCloseTo((d[k] as number) + radius, 3);
        expect([n.visibility_range_begin_margin, n.visibility_range_end_margin]).toEqual([0, 0]);
        expect(n.cast_shadow).toBe(1);
        closeVec(n.custom_aabb.min, mb.bounds.min, 4);
        closeVec(n.custom_aabb.max, mb.bounds.max, 4);
        expect(n.mesh.surfaces.reduce((t, s) => t + s.triangles, 0)).toBe(arrow.manifest.lods[k]?.triangles);
      });
    });
  });

  it("asset sans maillage : ses formes proxy, à leur couleur (linéaire -> sRGB) ; aucun imposteur", () => {
    const m = scene.batches.find((b) => b.asset === CALIBRATION_MARKER_ID) as BatchDesc;
    closeVec(m.mesh.aabb.min, [-0.5, 0, -0.25], 5);
    closeVec(m.mesh.aabb.max, [0.5, 2, 0.25], 5);
    expect(m.mesh.surfaces.map((s) => [s.name, s.material.name])).toEqual([["proxy_0", "terraloom.proxy"]]);
    closeVec(m.mesh.surfaces[0]?.material.albedo_color as number[], [0.85, 0.7, 0.05].map(srgb).concat(1), 5);
    expect(scene.batches.some((b) => b.imposter)).toBe(false);
  });

  it("collisions : formes à l'échelle, posées comme les instances ; lots sans collision ignorés", () => {
    const names = scene.collisions.map((c) => c.name).sort();
    expect(names).toEqual(["calibration_arrow_l_0_1_collision", "calibration_arrow_l_1_1_collision", "calibration_marker_box_0_1_collision"]);
    const marker = scene.collisions.find((c) => c.asset === CALIBRATION_MARKER_ID);
    expect(marker?.shapes).toHaveLength(1);
    expect(marker?.shapes[0]?.class).toBe("BoxShape3D");
    closeVec(marker?.shapes[0]?.size as number[], [1, 2, 0.5], 5);
    closeVec(marker?.shapes[0]?.transform.origin as number[], instancePoint(CALIBRATION_WORLD_EXPECTED.marker, [0, 1, 0]), 5);
    const arrowsA = scene.collisions.find((c) => c.name === "calibration_arrow_l_0_1_collision");
    expect(arrowsA?.shapes.map((s) => s.class)).toEqual(["ConcavePolygonShape3D", "ConcavePolygonShape3D"]);
    // Maillage de collision concave = dernier LOD décimé (C9) : contenu dans la boîte de l'asset,
    // mât entier compris.
    const faces = arrowsA?.shapes[0]?.faces_aabb as { min: number[]; max: number[] };
    // (la décimation par quadriques peut déplacer un sommet de quelques millimètres)
    faces.min.forEach((v, i) => expect(v).toBeGreaterThanOrEqual((CALIBRATION_EXPECTED.bounds.min[i] as number) - 0.02));
    faces.max.forEach((v, i) => expect(v).toBeLessThanOrEqual((CALIBRATION_EXPECTED.bounds.max[i] as number) + 0.02));
    expect(faces.max[1] as number).toBeCloseTo(CALIBRATION_EXPECTED.mastTop[1], 4);
    expect(arrowsA?.shapes[0]?.faces).toBe(arrow.manifest.lods[arrow.manifest.lods.length - 1]?.triangles);
    closeVec(arrowsA?.shapes[1]?.transform.origin as number[], CALIBRATION_WORLD_EXPECTED.arrows.A2.position, 5);
    // A' (demi-tour) : l'axe X du repère est retourné.
    closeVec(arrowsA?.shapes[1]?.transform.x as number[], [-1, 0, 0], 5);
  });

  it("soleil, ciel, brouillard, exposition : unités physiques traduites (mode classique)", () => {
    const rig = world.solution.lighting;
    const n = 1 / (1.2 * Math.pow(2, rig.exposure.ev100));
    const l = scene.lighting;
    expect(l.meta.physical_light_units).toBe(false);
    expect(l.meta.exposure_normalization).toBeCloseTo(n, 12);
    // L'avant de la lumière (−Z) suit les rayons : −direction (soleil à l'Est, 30° de haut).
    closeVec(l.sun.forward, CALIBRATION_WORLD_EXPECTED.sunDirection.map((v) => -v), 6);
    expect(l.sun.energy).toBeCloseTo((n * rig.sun.illuminanceLux) / Math.PI, 6);
    closeVec(l.sun.color, [...rig.sun.color.map(srgb), 1], 5);
    expect(l.sun.shadow).toBe(true);
    expect(l.sun.max_distance).toBeCloseTo(rig.shadows.maxDistanceM, 6);
    expect(l.sun.shadow_mode).toBe(1);
    expect(l.sun.angular_distance).toBeCloseTo(rig.sun.angularDiameterDeg, 6);
    // Rebond du sol (lot 3A) : vers le haut, sans ombre ni reflet, énergie N · E / π teintée par l'albédo du sol.
    const eTotal = rig.sun.illuminanceLux * Math.max(0, rig.sun.direction[1]) + rig.sky.illuminanceLux;
    closeVec(l.bounce?.forward as number[], [0, 1, 0], 6);
    expect(l.bounce?.energy).toBeCloseTo((n * eTotal) / Math.PI, 6);
    closeVec(l.bounce?.color as number[], [...rig.sky.groundAlbedo.map(srgb), 1], 5);
    expect([l.bounce?.shadow, l.bounce?.specular]).toEqual([false, 0]);
    const env = l.environment;
    expect(env.background_mode).toBe(2);
    expect(env.sky.class).toBe("PhysicalSkyMaterial");
    expect(env.sky.turbidity).toBeCloseTo(rig.sky.turbidity, 6);
    expect(env.ambient_light_source).toBe(3);
    expect(env.tonemap_mode).toBe(4);
    expect([env.glow_enabled, env.glow_intensity]).toEqual([true, expect.closeTo(rig.postprocess.bloomIntensity, 6)]);
    // Qualité élevée par défaut (lot 3A) : SSAO et SSIL, jamais SDFGI.
    expect([env.ssao_enabled, env.ssil_enabled, env.sdfgi_enabled]).toEqual([true, true, false]);
    // Brouillard « auto » : la calibration porte une nappe au ras du sol (hauteur d'échelle 50 m) ; elle
    // est rendue en volume, et la brume exponentielle est bornée à celle de l'air au-dessus (20 km).
    const haze = Math.min(rig.fog.density, 3.912 / 20000);
    expect([env.fog_enabled, env.fog_mode]).toEqual([true, 0]);
    expect(env.fog_density).toBeCloseTo(haze, 9);
    closeVec(env.fog_light_color, [...rig.fog.color.map(srgb), 1], 5);
    expect(env.fog_sky_affect).toBeCloseTo(1 - Math.exp(-haze * CALIBRATION_WORLD.sizeM), 6);
    expect([env.fog_aerial_perspective, env.fog_sun_scatter]).toEqual([expect.closeTo(0.8, 6), expect.closeTo(0.15, 6)]);
    expect(env.volumetric_fog_enabled).toBe(true);
    expect(scene.lighting.fog_volume?.density).toBeCloseTo(rig.fog.density, 9);
    expect(scene.lighting.fog_volume?.height_falloff).toBeCloseTo(rig.fog.heightFalloff, 9);
  });

  it("lumières locales : position, orientation, portée, énergie N · I / π", () => {
    const rig = world.solution.lighting;
    const n = 1 / (1.2 * Math.pow(2, rig.exposure.ev100));
    const [point, spot] = scene.lighting.local_lights;
    const [pDef, sDef] = rig.localLights;
    expect(point?.class).toBe("OmniLight3D");
    closeVec(point?.position as number[], pDef?.position as number[], 6);
    expect(point?.range).toBeCloseTo(pDef?.rangeM as number, 6);
    // Paramètres de lumière stockés en float32 par Godot : précision relative ~1e-7.
    expect((point?.energy as number) / ((n * ((pDef?.lumens as number) / (4 * Math.PI))) / Math.PI)).toBeCloseTo(1, 6);
    expect(point?.shadow).toBe(false);
    expect(spot?.class).toBe("SpotLight3D");
    closeVec(spot?.forward as number[], sDef?.direction as number[], 6);
    expect(spot?.angle).toBeCloseTo((sDef?.spotAngleDeg as number) / 2, 6);
    const half = (((sDef?.spotAngleDeg as number) / 2) * Math.PI) / 180;
    expect((spot?.energy as number) / ((n * ((sDef?.lumens as number) / (2 * Math.PI * (1 - Math.cos(half))))) / Math.PI)).toBeCloseTo(1, 6);
    expect(spot?.shadow).toBe(true);
  });

  it("points d'apparition (regard au Nord pour un lacet nul), objectifs, lieux, agglomérations", () => {
    const g = scene.gameplay;
    expect(g.SpawnPoints.map((s) => s.name)).toEqual(CALIBRATION_WORLD_EXPECTED.spawnPoints.map((s) => s.id));
    CALIBRATION_WORLD_EXPECTED.spawnPoints.forEach((s, i) => {
      const m = g.SpawnPoints[i];
      closeVec(m?.transform.origin as number[], s.position, 6);
      // Avant de Godot = −Z ; lacet des contrats appliqué à (0, 0, −1).
      closeVec((m?.transform.z as number[]).map((v) => -v), rotate(quatFromYawDeg(s.yawDeg), [0, 0, -1]), 6);
      expect(m?.groups).toContain("terraloom_spawn_point");
    });
    closeVec((g.SpawnPoints[0]?.transform.z as number[]).map((v) => -v), [0, 0, -1], 6);
    closeVec((g.SpawnPoints[1]?.transform.z as number[]).map((v) => -v), [-1, 0, 0], 6);
    expect(g.Objectives[0]?.meta.terraloom_title).toBe(CALIBRATION_WORLD_EXPECTED.objective.title);
    closeVec(g.Objectives[0]?.transform.origin as number[], CALIBRATION_WORLD_EXPECTED.objective.position, 6);
    expect(g.Objectives[0]?.groups).toContain("terraloom_objective");
    expect(g.Pois[0]?.meta.terraloom_asset).toBe(CALIBRATION_ARROW_ID);
    expect(g.Settlements[0]?.meta.terraloom_kind).toBe("hamlet");
    const boundary = g.Settlements[0]?.meta.terraloom_boundary as number[][];
    const expectedBoundary = world.solution.settlements[0]?.boundary as number[][];
    expect(boundary).toHaveLength(expectedBoundary.length);
    boundary.forEach((p, i) => closeVec(p, expectedBoundary[i] as number[], 5));
  });

  it("eau et ponts : lac à sa cote, faces vers le haut ; tablier du pont et chemins des tronçons", () => {
    const lake = scene.water.find((w) => w.path === "Water/calibration-lake") as SceneDesc["water"][number];
    // Godot donne une épaisseur de 1e-5 aux boîtes plates.
    expect(lake.aabb.min[1]).toBeCloseTo(0.25, 4);
    expect(lake.aabb.max[1]).toBeCloseTo(0.25, 4);
    expect(lake.surfaces[0]?.first_triangle_cross[1] as number).toBeLessThan(0);
    expect(scene.water.some((w) => w.path === "Water/calibration-river")).toBe(true);
    const deck = scene.roads.meshes.find((m) => m.path === "Roads/calibration-bridge/Deck") as SceneDesc["roads"]["meshes"][number];
    expect(deck.aabb.max[1]).toBeCloseTo(1.6, 4);
    expect(deck.aabb.min[1]).toBeCloseTo(1.2 - 0.4, 4);
    expect(deck.aabb.max[2] - deck.aabb.min[2]).toBeCloseTo(3, 4);
    expect(deck.surfaces[0]?.material.id).toBe(CALIBRATION_MATERIAL_IDS.road);
    const path = scene.roads.paths.find((p) => p.path === "Roads/calibration-road/Path");
    expect(path?.points).toEqual(world.solution.roads.segments[0]?.points);
    expect(scene.roads.markers).toBe(world.solution.roads.nodes.length);
  });

  it("options : cellules de LOD, unités physiques, brouillard volumétrique, collisions désactivées", async () => {
    const r = await importReport(world.folder, {
      "lod/cellule_m": 8,
      "eclairage/unites_physiques": "oui",
      "brouillard/mode": "volumetrique",
      "instances/collisions": false,
      "terrain/collision": false,
      "terrain/pas_maillage": 4,
    });
    const d = r.direct;
    expect(d.ok, JSON.stringify(d.error)).toBe(true);
    // A (x = −12) et A' (x = −4) tombent dans deux cellules de 8 m : deux groupes.
    const a = d.batches.filter((b) => b.batch === 0 && b.lod === 0);
    expect(a.map((b) => b.path.split("/").pop())).toEqual(["calibration_arrow_l_0_1_c0_lod0", "calibration_arrow_l_0_1_c1_lod0"]);
    expect(a.map((b) => b.instance_count)).toEqual([1, 1]);
    expect(d.collisions).toEqual([]);
    expect(d.tree.some((n) => n.path === "Terrain/Collision")).toBe(false);
    expect(d.terrain.chunks[0]?.surfaces[0]?.vertices).toBe(5 * 5);
    const rig = world.solution.lighting;
    expect(d.lighting.meta.physical_light_units).toBe(true);
    expect(d.lighting.sun.lux).toBeCloseTo(rig.sun.illuminanceLux, 6);
    expect(d.lighting.sun.temperature).toBeCloseTo(rig.sun.colorTemperatureK, 6);
    expect(d.lighting.camera_attributes?.aperture).toBe(4);
    // EV100 = log2(N² · vitesse) avec N = f/4.
    expect(Math.log2(16 * (d.lighting.camera_attributes?.shutter_speed as number))).toBeCloseTo(rig.exposure.ev100, 9);
    expect(d.lighting.environment.background_intensity).toBeGreaterThan(0);
    expect(d.lighting.local_lights[0]?.lumens).toBeCloseTo(rig.localLights[0]?.lumens as number, 6);
    expect(d.lighting.environment.volumetric_fog_enabled).toBe(true);
    expect(d.lighting.environment.fog_enabled).toBe(false);
    expect(d.tree.some((n) => n.path === "Lighting/HeightFog" && n.class === "FogVolume")).toBe(true);
  });

  describe("couvert de sol 3D (format 2.1) : TerraloomGroundCover", () => {
    interface CoverReport {
      ok: boolean;
      error: string;
      warnings: Array<{ code: string; message: string }>;
      cover: boolean;
      owned?: boolean;
      meta?: { resolution: number; channels: string[] };
      stats?: { tiles: number; instances: number; multimeshes: number; pooled: number; instance_buffer_bytes: number; data_bytes: number };
      before_move?: { tiles: number; instances: number };
      radius_m?: number;
      tile_m?: number;
      layers?: Array<{ channel: string; index: number; density_per_m2: number; assets: Array<{ id: string; surfaces: number; shader: string; sink: number; scale: number[] }> }>;
      instances?: Array<{ key: string; p: number[]; s: number; c: number[]; shadow: number; custom: boolean }>;
    }
    let coverWorld: WrittenCalibrationWorld;
    let direct: CoverReport;
    let moved: CoverReport;
    let small: CoverReport;
    let off: CoverReport;
    // nord-est : la colline ; le point de vue est au centre du quadrant
    const at: [number, number] = [16, -16];

    async function probe(pkg: string, x: number, z: number, extra: string[] = [], options: Record<string, unknown> = {}): Promise<CoverReport> {
      const out = join(work, `cover-${Math.random().toString(36).slice(2)}.json`);
      const args = ["--path", project, "-s", "res://terraloom_tests/cover_probe.gd", "--", "--package", pkg, "--out", out, "--x", `${x}`, "--z", `${z}`, ...extra, "--options", JSON.stringify(options)];
      const run = await runGodot(args, project);
      if (run.status !== 0 || !existsSync(out)) throw new Error(`cover_probe a échoué (${run.status})\n${run.stdout.slice(-3000)}\n${run.stderr.slice(-3000)}`);
      return JSON.parse(read(out)) as CoverReport;
    }
    const key = (i: { p: number[] }) => i.p.map((v) => v.toFixed(4)).join(",");
    /** Hauteur bilinéaire sur la grille du terrain (ce que le maillage et le couvert interpolent). */
    const gridHeight = (x: number, z: number): number => {
      const { sizeM, resolution: n } = CALIBRATION_WORLD;
      const step = sizeM / (n - 1);
      const gx = Math.min(Math.max((x + sizeM / 2) / step, 0), n - 1);
      const gz = Math.min(Math.max((z + sizeM / 2) / step, 0), n - 1);
      const c0 = Math.min(Math.floor(gx), n - 2);
      const r0 = Math.min(Math.floor(gz), n - 2);
      const h = (c: number, r: number) => calibrationTerrainHeight(-sizeM / 2 + c * step, -sizeM / 2 + r * step);
      const u = gx - c0;
      const v = gz - r0;
      return (h(c0, r0) * (1 - u) + h(c0 + 1, r0) * u) * (1 - v) + (h(c0, r0 + 1) * (1 - u) + h(c0 + 1, r0 + 1) * u) * v;
    };

    beforeAll(async () => {
      coverWorld = await writeCalibrationWorld({ outDir: join(work, "cover"), arrow, mutate: withCalibrationCover });
      direct = await probe(coverWorld.folder, at[0], at[1]);
      moved = await probe(coverWorld.tlw, at[0], at[1], ["--from-x", "-200", "--from-z", "200"]);
      small = await probe(coverWorld.folder, at[0], at[1], [], { "couvert/rayon_m": 12, "couvert/densite": 0.5 });
      off = await probe(coverWorld.folder, at[0], at[1], [], { "couvert/rayon_m": 0 });
    }, 300_000);

    it("paquet 2.1 : carte du couvert, couches et placement des assets relus tels qu'écrits", () => {
      const m = coverWorld.manifest;
      expect(m.formatVersion).toBe(WORLD_PACKAGE_FORMAT_VERSION);
      expect(m.terrain.cover?.uri).toBe("terrain/cover_0.png");
      expect(m.terrain.cover?.layers.map((l) => [l.channel, l.assets.map((a) => a.id)])).toEqual([
        ["grass", [CALIBRATION_COVER.grass.assetId]],
        ["moss", [CALIBRATION_COVER.moss.assetId]],
      ]);
      const back = readWorldPackage(coverWorld.files);
      expect(back.cover?.resolution).toBe(CALIBRATION_WORLD.splatResolution);
      expect(Buffer.from(back.cover!.density).equals(Buffer.from(coverWorld.solution.terrain.cover!.density))).toBe(true);
    });

    it("nœud GroundCover enregistrable ; un asset sans maillage est signalé et n'est pas posé", () => {
      expect(direct.ok, direct.error).toBe(true);
      expect(direct.cover).toBe(true);
      expect(direct.owned).toBe(true);
      expect(direct.warnings.map((w) => w.code)).toEqual(["cover.asset_proxy"]);
      expect(direct.meta).toEqual({ resolution: CALIBRATION_WORLD.splatResolution, channels: ["grass"] });
      expect(direct.layers?.map((l) => [l.channel, l.index, l.assets.map((a) => a.id)])).toEqual([["grass", 0, [CALIBRATION_COVER.grass.assetId]]]);
      for (const a of direct.layers![0]!.assets) expect(a.shader).toBe("res://addons/terraloom/shaders/ground_cover.gdshader");
    });

    it("individus : seulement où la densité est non nulle, sur le relief, dans l'anneau, sans ombre portée", () => {
      const list = direct.instances!;
      const placement = coverWorld.manifest.terrain.cover!.layers[0]!.assets[0]!;
      expect(list.length).toBeGreaterThan(50);
      const texel = CALIBRATION_WORLD.sizeM / CALIBRATION_WORLD.splatResolution;
      for (const i of list) {
        const [x, y, z] = i.p as [number, number, number];
        // densité nulle hors du quadrant nord-est (à un demi-texel près : interpolation bilinéaire)
        expect(calibrationCoverAt(x + texel / 2, z - texel / 2).grass, `${x},${z}`).toBe(255);
        expect(i.s).toBeGreaterThanOrEqual(placement.scaleRange[0] - 1e-5);
        expect(i.s).toBeLessThanOrEqual(placement.scaleRange[1] + 1e-5);
        expect(y).toBeCloseTo(gridHeight(x, z) - placement.sinkDepthM * i.s, 3);
        expect(Math.hypot(x - at[0], z - at[1])).toBeLessThanOrEqual((direct.radius_m as number) + Math.SQRT2 * (direct.tile_m as number));
        for (const c of i.c) expect(c >= 0 && c < 1).toBe(true);
        expect(i.shadow).toBe(0);
        expect(i.custom).toBe(true);
      }
      // nombre d'individus : densité × aire du quadrant (la carte en couvre une partie) — ordre de grandeur
      const area = (CALIBRATION_WORLD.sizeM / 2) ** 2;
      expect(list.length).toBeGreaterThan(0.6 * CALIBRATION_COVER.grass.densityPerM2 * area);
      expect(list.length).toBeLessThan(1.3 * CALIBRATION_COVER.grass.densityPerM2 * area);
    });

    it("déterministe : les mêmes individus, qu'on remplisse l'anneau d'un coup ou qu'on y arrive de loin (pool)", () => {
      expect(moved.before_move?.instances).toBe(0);
      expect(moved.stats?.pooled).toBeGreaterThanOrEqual(0);
      expect(moved.instances!.map(key).sort()).toEqual(direct.instances!.map(key).sort());
      expect(moved.stats?.instance_buffer_bytes).toBe(direct.instances!.length * 64);
    });

    it("options : rayon et densité réduits ; rayon nul = aucun nœud", () => {
      expect(small.stats!.tiles).toBeLessThan(direct.stats!.tiles);
      expect(small.instances!.length).toBeLessThan(0.6 * direct.instances!.length);
      for (const i of small.instances!) expect(Math.hypot(i.p[0]! - at[0], i.p[2]! - at[1])).toBeLessThanOrEqual(12 + Math.SQRT2 * 16);
      expect(off.ok).toBe(true);
      expect(off.cover).toBe(false);
      expect(off.warnings).toEqual([]);
    });
  });

  describe("téléchargement des assets distants (cache par SHA-256)", () => {
    let server: Server;
    let remote: WrittenCalibrationWorld;
    let tamper = false;
    let requests: string[] = [];

    beforeAll(async () => {
      server = createServer((req, res) => {
        const url = decodeURIComponent((req.url ?? "/").split("?")[0] as string);
        requests.push(url);
        const rel = url.replace(/^\/catalog\//, "");
        const file = remote?.catalogDir ? join(remote.catalogDir, ...rel.split("/")) : "";
        if (!url.startsWith("/catalog/") || rel.includes("..") || !existsSync(file)) {
          res.writeHead(404).end();
          return;
        }
        const data = readFileSync(file);
        if (tamper && file.endsWith(".glb")) data[data.length - 1] = (data[data.length - 1] as number) ^ 0xff;
        res.writeHead(200, { "content-type": "application/octet-stream", "content-length": data.length }).end(data);
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
      const port = (server.address() as { port: number }).port;
      remote = await writeCalibrationWorld({ outDir: join(work, "remote"), arrow, remoteBaseUrl: `http://127.0.0.1:${port}/catalog` });
    }, 120_000);

    afterAll(async () => {
      await new Promise<void>((r) => server.close(() => r()));
    });

    it("télécharge une fois, met en cache sous le SHA-256, puis relit le cache serveur éteint", async () => {
      const cache = join(work, "cache-a");
      requests = [];
      const first = (await importReport(remote.folder, { "telechargement/cache": cache })).direct;
      expect(first.ok, JSON.stringify(first.error)).toBe(true);
      expect(first.warnings).toEqual([]);
      // LOD de la flèche + collision + 3 textures de la couche de base.
      expect(first.fetch).toEqual({ package: 0, cache: 0, downloaded: arrow.manifest.lods.length + 4, failed: 0 });
      expect(requests).toHaveLength(arrow.manifest.lods.length + 4);
      expect(first.batches.filter((b) => b.asset === CALIBRATION_ARROW_ID).every((b) => !b.proxy)).toBe(true);
      const cached = readdirSync(cache).sort();
      for (const lod of arrow.manifest.lods) expect(cached).toContain(`${lod.sha256 as string}.glb`);
      requests = [];
      const second = (await importReport(remote.folder, { "telechargement/cache": cache, "telechargement/autorise": false })).direct;
      expect(second.ok).toBe(true);
      expect(requests).toEqual([]);
      expect(second.fetch?.downloaded).toBe(0);
      expect(second.fetch?.cache).toBe(arrow.manifest.lods.length + 4);
      expect(second.batches).toEqual(first.batches);
    });

    it("refuse un fichier altéré (SHA-256) et retombe sur la boîte englobante, sans échec d'import", async () => {
      tamper = true;
      try {
        const d = (await importReport(remote.folder, { "telechargement/cache": join(work, "cache-b") })).direct;
        expect(d.ok).toBe(true);
        expect(d.warnings?.filter((w) => w.code === "asset.lod_missing")).toHaveLength(arrow.manifest.lods.length);
        expect(d.warnings?.find((w) => w.code === "asset.lod_missing")?.message).toContain("SHA-256");
        expect(d.warnings?.some((w) => w.code === "asset.proxy")).toBe(true);
        expect(d.batches.filter((b) => b.asset === CALIBRATION_ARROW_ID).every((b) => b.proxy)).toBe(true);
        // Rien d'altéré n'entre dans le cache sous l'empreinte d'un LOD.
        const cachedB = existsSync(join(work, "cache-b")) ? readdirSync(join(work, "cache-b")) : [];
        for (const lod of arrow.manifest.lods) expect(cachedB).not.toContain(`${lod.sha256 as string}.glb`);
      } finally {
        tamper = false;
      }
    });
  });

  describe("paquets refusés avec un code d'erreur précis", () => {
    function variant(name: string, mutate: (files: ExportedFile[]) => ExportedFile[]): string {
      const dir = join(work, "bad", name);
      const files = mutate(world.files.map((f) => ({ path: f.path, data: f.data.slice() })));
      for (const f of files) {
        mkdirSync(dirname(join(dir, f.path)), { recursive: true });
        writeFileSync(join(dir, f.path), f.data);
      }
      return dir;
    }
    function editManifest(files: ExportedFile[], edit: (m: Record<string, any>) => void): ExportedFile[] {
      const f = files.find((x) => x.path === WORLD_PACKAGE_MANIFEST_NAME) as ExportedFile;
      const m = JSON.parse(Buffer.from(f.data).toString("utf8")) as Record<string, any>;
      edit(m);
      f.data = new Uint8Array(Buffer.from(JSON.stringify(m)));
      return files;
    }
    const cases: Array<[string, string, (files: ExportedFile[]) => ExportedFile[]]> = [
      ["tampon altéré", "package.bad_buffer", (fs) => {
        const f = fs.find((x) => x.path.startsWith("instances/")) as ExportedFile;
        f.data[0] = (f.data[0] as number) ^ 1;
        return fs;
      }],
      ["version de format inconnue", "package.unsupported_version", (fs) => editManifest(fs, (m) => (m.formatVersion = "3.0"))],
      ["contrats d'une autre version majeure", "package.unsupported_version", (fs) => editManifest(fs, (m) => (m.contractsVersion = "3.0.0"))],
      ["fichier manquant", "package.missing_file", (fs) => fs.filter((x) => x.path !== "terrain/splat_1.png")],
      ["chemin qui sort du paquet", "package.bad_path", (fs) => editManifest(fs, (m) => (m.buffers[0].uri = "../secret.bin"))],
      ["total d'instances faux", "package.bad_manifest", (fs) => editManifest(fs, (m) => (m.world.totalInstances += 1))],
      ["lot hors de son tampon", "package.bad_buffer", (fs) => editManifest(fs, (m) => (m.instanceBatches[0].byteOffset = 4096))],
      ["couche de mélange en double", "package.bad_manifest", (fs) => editManifest(fs, (m) => (m.terrain.splatmaps[1].layerIndices = [0]))],
      ["manifeste qui n'est pas du JSON", "package.bad_manifest", (fs) => {
        (fs.find((x) => x.path === WORLD_PACKAGE_MANIFEST_NAME) as ExportedFile).data = new Uint8Array(Buffer.from("{ pas du json"));
        return fs;
      }],
    ];

    it.each(cases)("%s -> %s", async (name, code, mutate) => {
      const d = (await importReport(variant(name.replace(/\W+/g, "_"), mutate))).direct;
      expect(d.ok).toBe(false);
      expect(d.error?.code, d.error?.message).toBe(code);
      expect(d.error?.message.length).toBeGreaterThan(10);
    });

    it("un fichier qui n'est pas un paquet -> zip.invalid ; une archive à entrée dangereuse -> package.bad_path", async () => {
      const junk = join(work, "junk.tlw");
      writeFileSync(junk, "ceci n'est pas une archive");
      expect((await importReport(junk)).direct.error?.code).toBe("zip.invalid");
      const evil = join(work, "evil.tlw");
      // Archive forgée hors de l'exporteur (qui refuse ces chemins) : entrée « ../ » (zip slip).
      const entries: Record<string, Uint8Array> = Object.fromEntries(world.files.map((f) => [f.path, f.data]));
      entries["../evil.txt"] = new Uint8Array([1, 2, 3]);
      writeFileSync(evil, zipSync(entries));
      const e = (await importReport(evil)).direct;
      expect(e.ok).toBe(false);
      expect(e.error?.code).toBe("package.bad_path");
    });
  });

  it("monde simulé des contrats (catalogue sans fichiers) : importé, chaque instance présente", async () => {
    const files = await createExporter("generic").export(MOCK_WORLD_SOLUTION, { embedAssets: false });
    const dir = join(work, "mock");
    for (const f of files) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true });
      writeFileSync(join(dir, f.path), f.data);
    }
    const d = (await importReport(dir)).direct;
    expect(d.ok, JSON.stringify(d.error)).toBe(true);
    expect(d.warnings).toEqual([]);
    const total = MOCK_WORLD_SOLUTION.instances.reduce((n, b) => n + b.count, 0);
    expect(d.batches.reduce((n, b) => n + b.instance_count, 0)).toBe(total);
    expect(d.batches.every((b) => b.proxy)).toBe(true);
    expect(d.terrain.chunk_count).toBe((MOCK_WORLD_SOLUTION.bounds.sizeM / MOCK_WORLD_SOLUTION.bounds.chunkSizeM) ** 2);
    expect(d.gameplay.SpawnPoints).toHaveLength(MOCK_WORLD_SOLUTION.gameplay.spawnPoints.length);
    console.info(`[exporters] import Godot du monde simulé (${total} instances) : ${JSON.stringify(d.timings_ms)}`);
  });
});
