/**
 * Jalon C14 — importeur Unreal (packages/exporters/importers/unreal).
 *
 * 1. Contrôles statiques, toujours exécutés : constantes Python identiques aux contrats, greffon
 *    (`.uplugin`, version, dépendances), cœur sans module `unreal`, options déclarées = lues,
 *    README à jour (codes d'erreur et d'avertissement, options, calibration).
 * 2. Cœur Python exécuté (si un Python ≥ 3.10 est trouvable, comme pour le blender-sdk ; le cœur
 *    vise 3.9, celui d'Unreal 5.3, ce que vérifie sa suite `unittest` par l'analyse syntaxique) :
 *    suite `unittest` du cœur ; cas unitaires confrontés aux implémentations TypeScript (chemins,
 *    JSON, PNG de toutes profondeurs et entrelacés, zip de l'exporteur, tailles de Landscape,
 *    conversions d'espace) ; plan d'import du monde de calibration (flèche en L construite par le
 *    blender-sdk) confronté aux attentes calculées ici depuis les contrats et la permutation
 *    Y <-> Z × 100 ; fichiers Landscape ; téléchargement HTTP avec cache ; paquets corrompus
 *    refusés avec le bon code ; monde simulé des contrats.
 * 3. Import réel dans l'éditeur (si `UnrealEditor-Cmd` est trouvé : `TERRALOOM_UNREAL_EDITOR`, ou
 *    emplacements usuels d'Epic Games) dans un projet temporaire ; ignoré proprement sinon.
 *
 * Ce que ce test ne voit pas sans éditeur : la couche `editor/` (appels au module `unreal`) ;
 * aucun rendu n'est comparé. La validation dans le moteur est décrite dans importers/unreal/README.md.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  UvModeSchema,
  ProxyShapeSchema,
  AssetImposterSchema,
  AlphaModeSchema,
  CONTRACTS_VERSION,
  CollisionSchema,
  INSTANCE_LAYOUT,
  INSTANCE_STRIDE,
  InstanceLayerSchema,
  LightingRigSchema,
  LocalLightSchema,
  MaterialDefSchema,
  RoadNodeSchema,
  SlugSchema,
  WORLD_PACKAGE_FORMAT,
  WORLD_PACKAGE_FORMAT_VERSION,
  WORLD_PACKAGE_READABLE_FORMAT_VERSIONS,
  WORLD_PACKAGE_MANIFEST_NAME,
  WorldPackageManifestSchema,
  quatFromYawDeg,
  type ExportedFile,
  type Quat,
  type Vec3,
} from "@terraloom/contracts";
import { MOCK_WORLD_SOLUTION } from "@terraloom/contracts/mocks";
import { CALIBRATION_EXPECTED, CALIBRATION_MATERIALS, findPython, type PythonLocation } from "@terraloom/blender-sdk";
import {
  CALIBRATION_ARROW_ID,
  CALIBRATION_MARKER_ID,
  CALIBRATION_MATERIAL_IDS,
  CALIBRATION_TINT_B,
  CALIBRATION_WORLD,
  CALIBRATION_WORLD_EXPECTED,
  R16_MAX,
  calibrationTerrainHeight,
  createExporter,
  createZip,
  crc32,
  decodePng,
  decodeR16,
  encodePng,
  unsafePathReason,
  type CalibrationInstance,
} from "../src/index";
import { isAbsoluteUrl, uriExtension } from "../src/bytes";
import { buildCalibrationArrow, calibrationEngine, writeCalibrationWorld, type CalibrationArrow, type WrittenCalibrationWorld } from "../scripts/calibration-world";

const UNREAL_ROOT = fileURLToPath(new URL("../importers/unreal/", import.meta.url));
const PLUGIN = join(UNREAL_ROOT, "TerraloomImporter");
const PY_ROOT = join(PLUGIN, "Content", "Python");
const PKG_PY = join(PY_ROOT, "terraloom_unreal");
const CORE = join(PKG_PY, "core");
const TESTS = join(UNREAL_ROOT, "tests");
const HARNESS = join(TESTS, "harness.py");
const README = join(UNREAL_ROOT, "README.md");

// =====================================================================================
// outils
// =====================================================================================

function listAll(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === "__pycache__") continue;
    const p = join(dir, name);
    out.push(p);
    if (statSync(p).isDirectory()) out.push(...listAll(p));
  }
  return out;
}

const read = (p: string) => readFileSync(p, "utf8");
const pyFiles = () => listAll(PY_ROOT).filter((f) => f.endsWith(".py"));
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Espace canonique (m) -> Unreal (cm) : permutation Y <-> Z, × 100. */
const toUe = (p: readonly number[]): Vec3 => [(p[0] as number) * 100, (p[2] as number) * 100, (p[1] as number) * 100];
const vecUe = (v: readonly number[]): Vec3 => [v[0] as number, v[2] as number, v[1] as number];
function quatUe(q: readonly number[]): Quat {
  const r = [-(q[0] as number), -(q[2] as number), -(q[1] as number), q[3] as number];
  const n = Math.hypot(...r);
  return r.map((c) => c / n) as Quat;
}

function rotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}

/** Position canonique d'un point local de l'asset pour une instance (T · R · S). */
function instancePoint(inst: CalibrationInstance, local: readonly number[]): Vec3 {
  const scaled: Vec3 = [(local[0] as number) * inst.scale[0], (local[1] as number) * inst.scale[1], (local[2] as number) * inst.scale[2]];
  const r = rotate(quatFromYawDeg(inst.yawDeg), scaled);
  return [inst.position[0] + r[0], inst.position[1] + r[1], inst.position[2] + r[2]];
}

function closeVec(actual: readonly number[], expected: readonly number[], digits: number, label = ""): void {
  expect(actual.length, label).toBe(expected.length);
  expected.forEach((v, i) => expect(actual[i] as number, `${label}[${i}]`).toBeCloseTo(v, digits));
}

/** Même rotation, au signe global du quaternion près. */
function closeQuat(actual: readonly number[], expected: readonly number[], digits: number, label = ""): void {
  const dot = actual.reduce((s, a, i) => s + a * (expected[i] as number), 0);
  closeVec(dot < 0 ? actual.map((c) => -c) : actual, expected, digits, label);
}

// =====================================================================================
// 1. contrôles statiques
// =====================================================================================

/** Constantes ``NOM = valeur`` de constants.py (chaînes, entiers, flottants, tuples de chaînes). */
function pyConstants(source: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of source.matchAll(/^([A-Z][A-Z0-9_]*) = (.+)$/gm)) {
    const raw = (m[2] as string).trim();
    if (/^-?\d+$/.test(raw)) out[m[1] as string] = Number(raw);
    else if (/^-?\d+\.\d+$/.test(raw)) out[m[1] as string] = Number(raw);
    else if (/^"[^"]*"$/.test(raw)) out[m[1] as string] = JSON.parse(raw);
    else if (/^\(.*\)$/.test(raw)) out[m[1] as string] = JSON.parse(`[${raw.slice(1, -1).replace(/,\s*$/, "")}]`);
  }
  return out;
}

const declaredOptions = () => [...read(join(CORE, "context.py")).matchAll(/OptionSpec\("([a-z_]+\/[a-z0-9_]+)"/g)].map((m) => m[1] as string);
const usedOptions = () => new Set(pyFiles().flatMap((f) => [...read(f).matchAll(/\.opt\("([a-z_]+\/[a-z0-9_]+)"\)/g)].map((m) => m[1] as string)));

/** Codes d'erreur et d'avertissement employés dans le Python du greffon. */
function usedCodes(): Set<string> {
  const codes = new Set<string>();
  for (const f of pyFiles()) {
    const src = read(f);
    for (const m of src.matchAll(/(?:fail|warn|TerraloomImportError|_load_glb)\(\s*(?:[^()]*?,\s*)??"([a-z_]+\.[a-z_]+)"/g)) codes.add(m[1] as string);
    for (const m of src.matchAll(/"((?:asset|unreal)\.[a-z_]+)", " ; /g)) codes.add(m[1] as string);
  }
  return codes;
}

describe("greffon Unreal : contrôles statiques", () => {
  it("les constantes Python sont celles des contrats", () => {
    const c = pyConstants(read(join(CORE, "constants.py")));
    expect(c.FORMAT).toBe(WORLD_PACKAGE_FORMAT);
    expect(c.FORMAT_VERSION).toBe(WORLD_PACKAGE_FORMAT_VERSION);
    expect(c.READABLE_FORMAT_VERSIONS).toEqual([...WORLD_PACKAGE_READABLE_FORMAT_VERSIONS]);
    expect(c.MANIFEST_NAME).toBe(WORLD_PACKAGE_MANIFEST_NAME);
    expect(c.CONTRACTS_MAJOR).toBe(Number(CONTRACTS_VERSION.split(".")[0]));
    expect(c.INSTANCE_LAYOUT).toBe(INSTANCE_LAYOUT);
    expect(c.INSTANCE_STRIDE).toBe(INSTANCE_STRIDE);
    expect(c.INSTANCE_LAYERS).toEqual(InstanceLayerSchema.options);
    expect(c.COLLISION_TYPES).toEqual(CollisionSchema.shape.type.options);
    expect(c.MATERIAL_MAPS).toEqual(Object.keys(MaterialDefSchema.shape.maps.shape));
    expect(c.OPTIONAL_MATERIAL_MAPS).toEqual(["opacity"]);
    expect(c.ALPHA_MODES).toEqual(AlphaModeSchema.options);
    expect(c.UV_MODES).toEqual(UvModeSchema.options);
    expect(c.PROXY_PRIMITIVES).toEqual(ProxyShapeSchema.shape.primitive.options);
    expect(c.IMPOSTER_KINDS).toEqual([AssetImposterSchema.shape.kind.value]);
    expect(c.IMPOSTER_MAX_VIEWS).toBe(AssetImposterSchema.shape.views.maxValue);
    expect([c.IMPOSTER_MIN_FRAME_PX, c.IMPOSTER_MAX_FRAME_PX]).toEqual([AssetImposterSchema.shape.framePx.minValue, AssetImposterSchema.shape.framePx.maxValue]);
    expect(c.MAX_PROXIES).toBe(8); // PackageAssetSchema.proxy : .max(8)
    expect(c.SKY_MODELS).toEqual(LightingRigSchema.shape.sky.shape.model.options);
    expect(c.TONEMAPPERS).toEqual(LightingRigSchema.shape.postprocess.shape.tonemapper.options);
    expect(c.LOCAL_LIGHT_TYPES).toEqual(LocalLightSchema.shape.type.options);
    expect(c.ROAD_NODE_KINDS).toEqual(RoadNodeSchema.shape.kind.options);
    expect(c.HEIGHTMAP_ENCODING).toBe(WorldPackageManifestSchema.shape.terrain.shape.heightmap.shape.encoding.value);
    expect(c.R16_MAX).toBe(R16_MAX);
    expect(c.MAX_TERRAIN_LAYERS).toBe(8);
    expect(c.SHA256_EMPTY).toBe(sha256(new Uint8Array(0)));
    expect(c.UNREAL_UNITS_PER_METER).toBe(100);
  });

  it("greffon : .uplugin valide, version = celle de l'importeur, dépendances Python et Editor Scripting", () => {
    const plugin = JSON.parse(read(join(PLUGIN, "TerraloomImporter.uplugin"))) as Record<string, any>;
    const c = pyConstants(read(join(CORE, "constants.py")));
    expect(plugin.FileVersion).toBe(3);
    expect(plugin.VersionName).toBe(c.IMPORTER_VERSION);
    expect(plugin.CanContainContent).toBe(true);
    expect(plugin.Modules).toBeUndefined(); // aucun code C++ à compiler
    expect((plugin.Plugins as Array<{ Name: string; Enabled: boolean }>).filter((p) => p.Enabled).map((p) => p.Name).sort()).toEqual(["EditorScriptingUtilities", "PythonScriptPlugin"]);
    expect(existsSync(join(PY_ROOT, "init_unreal.py"))).toBe(true);
  });

  it("cœur pur : aucun import du module unreal ni de la couche éditeur ; seule editor/ parle à Unreal", () => {
    const core = listAll(CORE).filter((f) => f.endsWith(".py"));
    expect(core.length).toBeGreaterThanOrEqual(15);
    for (const f of core) {
      const src = read(f);
      expect(/^\s*(import|from)\s+unreal\b/m.test(src), relative(PY_ROOT, f)).toBe(false);
      expect(src.includes("from ..editor"), relative(PY_ROOT, f)).toBe(false);
    }
    const unrealUsers = pyFiles().filter((f) => /^\s*import unreal\b/m.test(read(f))).map((f) => relative(PY_ROOT, f).replace(/\\/g, "/"));
    expect(unrealUsers.sort()).toEqual(["init_unreal.py", "terraloom_unreal/editor/compat.py"]);
  });

  it("options : déclarées = lues, documentées dans le README", () => {
    const declared = declaredOptions();
    expect(new Set(declared).size).toBe(declared.length);
    expect([...usedOptions()].sort()).toEqual([...declared].sort());
    const readme = read(README);
    for (const key of declared) expect(readme, key).toContain(`\`${key}\``);
  });

  it("le README documente chaque code d'erreur et d'avertissement, l'installation et la calibration", () => {
    const readme = read(README);
    const codes = usedCodes();
    for (const expected of ["package.bad_manifest", "package.bad_buffer", "zip.invalid", "png.invalid", "unreal.build_failed", "asset.lod_missing", "lighting.tonemapper_substitute", "option.unknown"])
      expect(codes, expected).toContain(expected);
    for (const code of codes) expect(readme, code).toContain(`\`${code}\``);
    for (const section of ["## Installation", "## Conversions", "## Options d'import", "## Erreurs et avertissements", "## Validation manuelle avec le monde de calibration", "## Tests automatiques", "## Limites connues"])
      expect(readme).toContain(section);
    expect(readme).toContain("calibration-world.ts");
    expect(readme).toContain("--target unreal");
  });
});

// =====================================================================================
// 2. cœur Python
// =====================================================================================

const PYTHON: PythonLocation | null = findPython();
const ENGINE = calibrationEngine();
if (!PYTHON) console.warn("[exporters] Python ≥ 3.10 introuvable : cœur de l'importeur Unreal NON exécuté (définir TERRALOOM_PYTHON).");

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runPython(args: string[], timeoutMs = 300_000, cwd = TESTS): Promise<RunResult> {
  const py = PYTHON as PythonLocation;
  return new Promise((resolve, reject) => {
    const child = spawn(py.command, [...py.args, ...args], { cwd, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

interface Extremes {
  north: number[];
  south: number[];
  east: number[];
  west: number[];
  top: number[];
  bottom: number[];
}
interface SubMeshDesc {
  slot: string;
  triangles: number;
  frontAgreement: number | null;
  upFraction: number;
  extremes: Extremes;
}
interface MeshDesc {
  name: string;
  vertices: number;
  triangles: number;
  hasNormals: boolean;
  hasUv: boolean;
  boundsMin: number[];
  boundsMax: number[];
  sphereRadius: number;
  extremes: Extremes;
  subMeshes: SubMeshDesc[];
}
interface TextureDesc {
  key: string;
  uri: string;
  kind: string;
  ext: string;
  width: number;
  height: number;
  sha256: string;
}
interface Warning {
  code: string;
  message: string;
  path: string;
}
interface InstanceDesc {
  translation: number[];
  rotation: number[];
  scale: number[];
  worldSubMeshes: Array<{ slot: string; extremes: Extremes }>;
  tint?: number[];
}
interface BatchDesc {
  index: number;
  name: string;
  asset: string;
  layer: string;
  chunk: number[];
  count: number;
  castShadows: boolean;
  collision: boolean;
  proxy: boolean;
  maxScale: number;
  cullDistance: number;
  instances: InstanceDesc[];
}
interface Report {
  ok: boolean;
  error: { code: string; message: string; path: string } | null;
  warnings: Warning[];
  fetch: { package: number; cache: number; downloaded: number; failed: number };
  meta: { world: { id: string; totalInstances: number }; format: string; options: Record<string, unknown>; source: string; timingsMs: Record<string, number>; stats: Record<string, unknown> };
  terrain: {
    sizeM: number;
    resolution: number;
    minHeightM: number;
    maxHeightM: number;
    step: number;
    offSum: number;
    layers: Array<{ index: number; material: string; materialId: string; tilingM: number }>;
    splatmaps: Array<{ index: number; layerIndices: number[]; texture: TextureDesc }>;
    chunks: Array<{ name: string; grid: number[]; chunk: number[]; cols: number[]; rows: number[]; mesh: MeshDesc; positions?: number[][]; uvs?: number[][] }>;
    landscape: { resolution: number; resampled: boolean; scale: number[]; location: number[]; files: string[] } | null;
  };
  materials: Array<{ key: string; baseColor: number[]; roughness: number; metallic: number; tilingM: number; shading: string; fromPalette: boolean; baseMap: TextureDesc | null; normalMap: TextureDesc | null; ormMap: TextureDesc | null }>;
  assets: Array<{ index: number; id: string; name: string; size: number; sphereRadius: number; boundsMin: number[]; boundsMax: number[]; proxy: boolean; collisionType: string; collisionFromGlb: boolean; capsuleRadius: number; slots: string[]; lods: Array<{ level: number; minScreenHeight: number; screenSize: number; materials: string[]; mesh: MeshDesc }> }>;
  batches: BatchDesc[];
  water: Array<{ id: string; kind: string; level: number; widthM: number; mesh: MeshDesc }>;
  roads: Array<{ id: string; isBridge: boolean; material: string | null; points: number[][]; mesh: MeshDesc | null }>;
  lighting: {
    ev100: number;
    camera: { aperture: number; iso: number; shutterSpeed: number };
    sun: { rotation: number[]; forward: number[]; lux: number; useTemperature: boolean; kelvin: number; color: number[]; sourceAngleDeg: number; castShadows: boolean; shadowDistance: number; cascades: number };
    sky: { mode: string; mieScatteringScale: number; mieAbsorptionScale: number; groundAlbedoSrgb8: number[]; gradientScale: number; zenithRadiance: number[] };
    fog: { enabled: boolean; volumetric: boolean; density: number; heightFalloff: number; heightCm: number; inscatteringLuminance: number[] };
    post: { bloomIntensity: number; tonemapper: string; tonemapperNative: boolean };
    localLights: Array<{ type: string; location: number[]; rotation: number[]; candela: number; attenuationRadius: number; outerConeAngle: number; innerConeAngle: number; color: number[]; castShadows: boolean }>;
  };
  markers: Array<{ kind: string; id: string; title: string; detail: string; location: number[]; ground: number[]; yaw: number; forward: number[]; radiusCm: number }>;
}

// ---------- fabrique de PNG de référence (toutes profondeurs, filtres, Adam7) ----------

interface PngSpec {
  width: number;
  height: number;
  colorType: 0 | 2 | 3 | 4 | 6;
  depth: 1 | 2 | 4 | 8 | 16;
  interlace?: boolean;
  palette?: number[][];
  trns?: number[];
  sample: (x: number, y: number, c: number) => number;
}

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as const;

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Lignes filtrées (filtre = numéro de ligne modulo 5, pour éprouver les cinq filtres). */
function encodeScanlines(spec: PngSpec, xs: number[], ys: number[]): Uint8Array {
  const ch = CHANNELS[spec.colorType];
  const stride = Math.ceil((xs.length * ch * spec.depth) / 8);
  const bpp = Math.max(1, (ch * spec.depth) / 8);
  const out: number[] = [];
  let prev = new Uint8Array(stride);
  ys.forEach((y, row) => {
    const raw = new Uint8Array(stride);
    let bit = 0;
    xs.forEach((x) => {
      for (let c = 0; c < ch; c++) {
        const v = spec.sample(x, y, c);
        if (spec.depth === 16) {
          raw[bit / 8] = v >> 8;
          raw[bit / 8 + 1] = v & 0xff;
        } else if (spec.depth === 8) raw[bit / 8] = v;
        else raw[Math.floor(bit / 8)] = (raw[Math.floor(bit / 8)] as number) | (v << (8 - spec.depth - (bit % 8)));
        bit += spec.depth;
      }
    });
    const filter = row % 5;
    out.push(filter);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? (raw[i - bpp] as number) : 0, b = prev[i] as number, c = i >= bpp ? (prev[i - bpp] as number) : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter] as number;
      out.push(((raw[i] as number) - pred) & 0xff);
    }
    prev = raw;
  });
  return Uint8Array.from(out);
}

function makePng(spec: PngSpec, mutate?: (chunks: Uint8Array[]) => Uint8Array[]): Uint8Array {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, spec.width);
  v.setUint32(4, spec.height);
  ihdr.set([spec.depth, spec.colorType, 0, 0, spec.interlace ? 1 : 0], 8);
  const range = (n: number, start = 0, step = 1) => Array.from({ length: Math.max(0, Math.ceil((n - start) / step)) }, (_, i) => start + i * step);
  let raw: Uint8Array;
  if (!spec.interlace) raw = encodeScanlines(spec, range(spec.width), range(spec.height));
  else {
    const passes = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
    const parts = passes.map(([x0, y0, dx, dy]) => {
      const xs = range(spec.width, x0, dx), ys = range(spec.height, y0, dy);
      return xs.length && ys.length ? encodeScanlines(spec, xs, ys) : new Uint8Array(0);
    });
    raw = Uint8Array.from(parts.flatMap((p) => Array.from(p)));
  }
  let chunks = [pngChunk("IHDR", ihdr)];
  if (spec.palette) chunks.push(pngChunk("PLTE", Uint8Array.from(spec.palette.flat())));
  if (spec.trns) chunks.push(pngChunk("tRNS", Uint8Array.from(spec.trns)));
  chunks.push(pngChunk("tEXt", new TextEncoder().encode("Comment\0terraloom")));
  chunks.push(pngChunk("IDAT", new Uint8Array(deflateSync(raw))), pngChunk("IEND", new Uint8Array(0)));
  if (mutate) chunks = mutate(chunks);
  const sig = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  return Uint8Array.from([...sig, ...chunks.flatMap((c) => Array.from(c))]);
}

/** RVBA 8 bits attendu (16 bits -> octet fort, < 8 bits -> v · 255 / (2^d − 1) arrondi par défaut). */
function expectedRgba(spec: PngSpec): Uint8Array {
  const ch = CHANNELS[spec.colorType];
  const out = new Uint8Array(spec.width * spec.height * 4);
  const to8 = (v: number) => (spec.depth === 16 ? v >> 8 : spec.depth === 8 ? v : Math.floor((v * 255) / ((1 << spec.depth) - 1)));
  const trns16 = (i: number) => ((spec.trns?.[i * 2] ?? -1) << 8) | (spec.trns?.[i * 2 + 1] ?? 0);
  for (let y = 0; y < spec.height; y++)
    for (let x = 0; x < spec.width; x++) {
      const s = Array.from({ length: ch }, (_, c) => spec.sample(x, y, c));
      const o = (y * spec.width + x) * 4;
      if (spec.colorType === 0) {
        out.fill(to8(s[0] as number), o, o + 3);
        out[o + 3] = spec.trns && s[0] === trns16(0) ? 0 : 255;
      } else if (spec.colorType === 2) {
        for (let c = 0; c < 3; c++) out[o + c] = to8(s[c] as number);
        out[o + 3] = spec.trns && s[0] === trns16(0) && s[1] === trns16(1) && s[2] === trns16(2) ? 0 : 255;
      } else if (spec.colorType === 3) {
        out.set((spec.palette as number[][])[s[0] as number] as number[], o);
        out[o + 3] = spec.trns?.[s[0] as number] ?? 255;
      } else if (spec.colorType === 4) {
        out.fill(to8(s[0] as number), o, o + 3);
        out[o + 3] = to8(s[1] as number);
      } else for (let c = 0; c < 4; c++) out[o + c] = to8(s[c] as number);
    }
  return out;
}

const PNG_SPECS: Array<[string, PngSpec]> = [
  ["gris 1 bit", { width: 13, height: 5, colorType: 0, depth: 1, sample: (x, y) => (x + y) % 2 }],
  ["gris 2 bits", { width: 7, height: 4, colorType: 0, depth: 2, sample: (x, y) => (x * 3 + y) % 4 }],
  ["gris 4 bits + tRNS", { width: 9, height: 3, colorType: 0, depth: 4, trns: [0, 5], sample: (x, y) => (x + 2 * y) % 16 }],
  ["gris 8 bits", { width: 16, height: 16, colorType: 0, depth: 8, sample: (x, y) => (x * 16 + y) & 0xff }],
  ["gris 16 bits", { width: 5, height: 6, colorType: 0, depth: 16, sample: (x, y) => (x * 9001 + y * 257) & 0xffff }],
  ["RVB 8 bits + tRNS", { width: 10, height: 10, colorType: 2, depth: 8, trns: [0, 1, 0, 2, 0, 3], sample: (x, y, c) => (x === 3 && y === 3 ? ([1, 2, 3][c] as number) : (x * 25 + y * 7 + c * 50) & 0xff) }],
  ["RVB 16 bits", { width: 4, height: 4, colorType: 2, depth: 16, sample: (x, y, c) => (x * 4000 + y * 300 + c * 20000) & 0xffff }],
  ["palette 4 bits + tRNS", { width: 11, height: 7, colorType: 3, depth: 4, palette: Array.from({ length: 12 }, (_, i) => [i * 20, 255 - i * 20, (i * 70) % 256]), trns: [0, 128, 255], sample: (x, y) => (x + y) % 12 }],
  ["palette 8 bits", { width: 6, height: 6, colorType: 3, depth: 8, palette: [[255, 0, 0], [0, 255, 0], [0, 0, 255]], sample: (x, y) => (x * y) % 3 }],
  ["gris + alpha 8 bits", { width: 8, height: 3, colorType: 4, depth: 8, sample: (x, y, c) => (c === 0 ? x * 30 : y * 100) }],
  ["gris + alpha 16 bits", { width: 3, height: 3, colorType: 4, depth: 16, sample: (x, y, c) => (c === 0 ? x * 20000 : y * 30000) }],
  ["RVBA 8 bits", { width: 32, height: 32, colorType: 6, depth: 8, sample: (x, y, c) => (x * 8 + y * 3 + c * 61) & 0xff }],
  ["RVBA 16 bits", { width: 3, height: 5, colorType: 6, depth: 16, sample: (x, y, c) => (x * 1000 + y * 7000 + c * 13000) & 0xffff }],
  ["RVBA 8 bits entrelacé (Adam7)", { width: 13, height: 11, colorType: 6, depth: 8, interlace: true, sample: (x, y, c) => (x * 19 + y * 23 + c * 40) & 0xff }],
  ["gris 1 bit entrelacé (Adam7)", { width: 9, height: 9, colorType: 0, depth: 1, interlace: true, sample: (x, y) => (x * y) % 2 }],
  ["palette 2 bits entrelacée 1 × 1", { width: 1, height: 1, colorType: 3, depth: 2, interlace: true, palette: [[9, 8, 7], [6, 5, 4]], sample: () => 1 }],
];
const PNG_BASE = PNG_SPECS[11]?.[1] as PngSpec;
const BAD_PNGS: Array<[string, Uint8Array]> = [
  ["CRC faux", makePng(PNG_BASE, (cs) => cs.map((c, i) => (i === cs.length - 2 ? Uint8Array.from(c.map((b, k) => (k === c.length - 1 ? b ^ 1 : b))) : c)))],
  ["IDAT tronqué", makePng(PNG_BASE, (cs) => cs.map((c, i) => (i === cs.length - 2 ? pngChunk("IDAT", c.subarray(8, c.length - 4 - 10)) : c)))],
  ["IHDR absent", makePng(PNG_BASE, (cs) => cs.slice(1))],
  ["filtre inconnu", makePng(PNG_BASE, (cs) => cs.map((c, i) => (i === cs.length - 2 ? pngChunk("IDAT", new Uint8Array(deflateSync(Uint8Array.from([7, ...new Array<number>(32 * 4).fill(0), ...new Array<number>(31 * 129).fill(0)])))) : c)))],
  ["indice de palette hors palette", makePng({ width: 2, height: 1, colorType: 3, depth: 8, palette: [[1, 2, 3]], sample: (x) => x * 5 })],
  ["IEND absent", makePng(PNG_BASE, (cs) => cs.slice(0, -1))],
  ["pas un PNG", new TextEncoder().encode("ceci n'est pas une image")],
];

/** Plus petit Landscape valide d'au moins n sommets (recherche exhaustive indépendante). */
function landscapeReference(n: number): [number, number, number, number] | null {
  let best: [number, number, number, number] | null = null;
  for (let comps = 1; comps <= 32; comps++)
    for (const sections of [1, 2])
      for (const quads of [7, 15, 31, 63, 127, 255]) {
        const side = comps * sections * quads + 1;
        if (side < n || side > 8161) continue;
        if (!best || side < best[0] || (side === best[0] && comps < best[1])) best = [side, comps, sections, quads];
      }
  return best;
}

describe.skipIf(!PYTHON)("cœur Python de l'importeur Unreal : suite unittest et cas unitaires", () => {
  let work: string;
  let results: Record<string, any[]>;
  const PATHS = ["a/b.bin", "terrain/height.r16", "", "/abs", "../x", "a/../b", "a//b", "a\\b", "C:/x", "a/b.", "a/b ", "a\u0000b", "x".repeat(1025), "./a", "a/./b", "é/ü.png", "a:b", "a*b", "a|b", "a/b\u007f", "dossier/", "\u{1F600}".repeat(512), "\u{1F600}".repeat(513), "http://x", "https://a/b?c=1#d", "file:///c/d.PNG", "c:\\x", "ab:c", "1a:b", "data:abc", "x+y.z-w:q", ":x", "a/b.GLB", "a/b.tar.gz", "a/.hidden", "x.abcdefghi", "x.ab_c", "ab", "a", "veg.tree.oak_a", "a..b", "-ab", "ab-", "AB", "a b", "a".repeat(96), "a".repeat(97), "é1", "a.b-c_d"];
  const VALID_JSON = ['{"a":[1,2.5,-3e-2,true,false,null,"é\\u00e9\\ud83d\\ude00\\n"],"b":{}}', "[]", "0", ' {"k" : 1 } ', "1e300", "[[[[1]]]]", '"\\/\\b\\f\\t"'];
  const BAD_JSON = ['{"a":1,"a":2}', "[1,]", "[NaN]", "[01]", '["\u0001"]', '["\\ud800"]', "[1e400]", "[".repeat(300) + "]".repeat(300), "\ufeff{}", "{} x", "{'a':1}"];
  const ZIP_ENTRIES: ExportedFile[] = [
    { path: "world.json", data: new TextEncoder().encode('{"a":1}') },
    { path: "assets/x/lod0.glb", data: Uint8Array.from({ length: 4000 }, (_, i) => (i * 7919) % 251) },
    { path: "terrain/splat_0.png", data: makePng(PNG_BASE) },
    { path: "vide.bin", data: new Uint8Array(0) },
  ];
  const LANDSCAPE_N = [3, 8, 33, 64, 127, 128, 129, 257, 505, 513, 1009, 1025, 2017, 2049, 4033, 4097, 8129, 8161, 8162, 9000];
  const QUATS = [[0, 0, 0, 1], [0, Math.SQRT1_2, 0, Math.SQRT1_2], [0.1, -0.7, 0.3, 0.64], [0, 0, 0, -1]];
  const YAWS = [0, 90, 180, -90, 30, 271.5];
  const POINTS = [[1, 2, 3], [-12, 0, 12], [16, 6, -16]];

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "terraloom-unreal-core-"));
    const b64 = (d: Uint8Array) => Buffer.from(d).toString("base64");
    const goodZip = createZip(ZIP_ENTRIES);
    const cases = {
      paths: PATHS,
      json: [...VALID_JSON, ...BAD_JSON],
      png: [...PNG_SPECS.map(([, s]) => b64(makePng(s))), ...BAD_PNGS.map(([, d]) => b64(d)), b64(encodePng({ width: 5, height: 3, channels: 2, data: Uint8Array.from({ length: 30 }, (_, i) => i * 8) }))],
      zip: [b64(goodZip), b64(zipSync({ "a.txt": new TextEncoder().encode("bonjour"), "dossier/b.bin": new Uint8Array([1, 2, 3]) }))],
      polygons: [[[0, 0], [4, 0], [4, 4], [2, 1], [0, 4]], [[0, 0], [1, 1], [1, 0], [0, 1]]],
      landscape: LANDSCAPE_N,
      quat: QUATS,
      yaw: YAWS,
      points: POINTS,
    };
    writeFileSync(join(work, "cases.json"), JSON.stringify(cases));
    const run = await runPython(["-I", HARNESS, "--selftest", join(work, "cases.json"), "--out", join(work, "results.json")]);
    if (run.status !== 0) throw new Error(`banc d'essai en échec (${run.status})\n${run.stderr.slice(-3000)}`);
    results = JSON.parse(read(join(work, "results.json"))) as Record<string, any[]>;
  }, 120_000);

  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it("suite unittest du cœur (conversions, faces, terrain, Landscape, PNG, zip, JSON, GLB, éclairage, options, téléchargements, Python 3.9) : réussie", async () => {
    const run = await runPython(["-I", "-W", "error", "-m", "unittest", "discover", "-s", TESTS, "-p", "test_*.py"]);
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    const ran = /Ran (\d+) tests?/.exec(run.stderr);
    expect(Number(ran?.[1] ?? 0)).toBeGreaterThanOrEqual(36);
    expect(run.stderr).toMatch(/\nOK\s*$/);
  }, 300_000);

  it("chemins, URL, extensions et slugs : mêmes réponses que les règles TypeScript et Zod", () => {
    const r = results.paths as Array<{ reason: string | null; absolute: boolean; extension: string | null; slug: boolean }>;
    PATHS.forEach((p, i) => {
      expect(r[i]?.reason, JSON.stringify(p).slice(0, 40)).toBe(unsafePathReason(p));
      expect(r[i]?.absolute, p.slice(0, 40)).toBe(isAbsoluteUrl(p));
      expect(r[i]?.extension, p.slice(0, 40)).toBe(uriExtension(p));
      expect(r[i]?.slug, p.slice(0, 40)).toBe(SlugSchema.safeParse(p).success);
    });
  });

  it("JSON strict : documents valides relus à l'identique ; clé en double, virgule finale, NaN, 1e400, zéros de tête, contrôle, substitut isolé, BOM, 300 niveaux refusés", () => {
    const docs = results.json as Array<{ ok: boolean; value?: unknown; error?: { message: string } }>;
    VALID_JSON.forEach((text, i) => {
      expect(docs[i]?.ok, text).toBe(true);
      expect(docs[i]?.value).toEqual(JSON.parse(text));
    });
    BAD_JSON.forEach((text, k) => {
      const d = docs[VALID_JSON.length + k];
      expect(d?.ok, text.slice(0, 30)).toBe(false);
      expect((d?.error?.message ?? "").length).toBeGreaterThan(5);
    });
    expect(docs[VALID_JSON.length]?.error?.message).toContain("clé en double");
  });

  it("PNG : décodage au pixel près (1 à 16 bits, gris, RVB, palette, alpha, tRNS, cinq filtres, Adam7), PNG de l'exporteur, fichiers corrompus refusés (png.invalid)", () => {
    const pngs = results.png as Array<{ ok: boolean; value?: { width: number; height: number; channels: number; rgba: string }; error?: { code: string } }>;
    PNG_SPECS.forEach(([name, spec], i) => {
      const r = pngs[i];
      expect(r?.ok, `${name} : ${JSON.stringify(r?.error)}`).toBe(true);
      expect([r?.value?.width, r?.value?.height], name).toEqual([spec.width, spec.height]);
      expect(sha256(Buffer.from(r?.value?.rgba ?? "", "base64")), name).toBe(sha256(expectedRgba(spec)));
      expect((results.pngStructure[i] as { ok: boolean }).ok, name).toBe(true);
    });
    BAD_PNGS.forEach(([name], k) => {
      const r = pngs[PNG_SPECS.length + k];
      expect(r?.ok, name).toBe(false);
      expect(r?.error?.code, name).toBe("png.invalid");
    });
    const own = pngs[PNG_SPECS.length + BAD_PNGS.length];
    const rgba = Buffer.from(own?.value?.rgba ?? "", "base64");
    expect(own?.value?.channels).toBe(2);
    for (let p = 0; p < 15; p++) {
      expect(rgba[p * 4]).toBe(p * 16);
      expect(rgba[p * 4 + 3]).toBe(p * 16 + 8);
    }
  });

  it("zip : archive de l'exporteur et archive fflate relues (contenus identiques, entrée vide comprise)", () => {
    const z = results.zip as Array<{ ok: boolean; value?: Record<string, string> }>;
    expect(z[0]?.ok).toBe(true);
    expect(z[0]?.value).toEqual(Object.fromEntries(ZIP_ENTRIES.map((e) => [e.path, sha256(e.data)])));
    expect(z[1]?.value).toEqual({ "a.txt": sha256(new TextEncoder().encode("bonjour")), "dossier/b.bin": sha256(new Uint8Array([1, 2, 3])) });
  });

  it("tailles de Landscape, triangulation et conversions d'espace : conformes aux références", () => {
    LANDSCAPE_N.forEach((n, i) => expect(results.landscape[i], `n = ${n}`).toEqual(landscapeReference(n)));
    expect((results.triangulate[0] as number[][]).length).toBe(3);
    expect(results.triangulate[1]).toBeNull();
    QUATS.forEach((q, i) => closeVec(results.quat[i] as number[], quatUe(q), 12, `quat ${i}`));
    YAWS.forEach((yaw, i) => {
      // Lacet d'acteur ψ : son avant (cos ψ, sin ψ) = direction canonique du lacet, convertie.
      const psi = ((results.actorYaw[i] as number) * Math.PI) / 180;
      const facing = vecUe([-Math.sin((yaw * Math.PI) / 180), 0, -Math.cos((yaw * Math.PI) / 180)]);
      closeVec([Math.cos(psi), Math.sin(psi), 0], facing, 12, `lacet ${yaw}`);
    });
    POINTS.forEach((p, i) => closeVec(results.point[i] as number[], toUe(p), 12));
  });
});

// =====================================================================================
// plan d'import du monde de calibration
// =====================================================================================

describe.skipIf(!PYTHON || !ENGINE)("cœur Python de l'importeur Unreal : plan d'import du monde de calibration", () => {
  let work: string;
  let arrow: CalibrationArrow;
  let world: WrittenCalibrationWorld;
  let folder: Report;
  let archive: Report;

  async function importReport(pkg: string, options: Record<string, unknown> = {}, cache?: string): Promise<Report> {
    const out = join(work, `report-${Math.random().toString(36).slice(2)}.json`);
    const run = await runPython(["-I", HARNESS, "--package", pkg, "--out", out, "--options", JSON.stringify(options), "--cache", cache ?? join(work, "cache-default")]);
    if (run.status !== 0 || !existsSync(out)) throw new Error(`banc d'essai en échec (${run.status})\n${run.stdout.slice(-3000)}\n${run.stderr.slice(-3000)}`);
    return JSON.parse(read(out)) as Report;
  }

  const instanceOf = (r: Report, inst: CalibrationInstance) => {
    const all = r.batches.flatMap((b) => b.instances.map((i) => ({ b, i })));
    return all[CALIBRATION_WORLD_EXPECTED.instances.indexOf(inst)] as { b: BatchDesc; i: InstanceDesc };
  };

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "terraloom-unreal-plan-"));
    arrow = await buildCalibrationArrow(ENGINE);
    world = await writeCalibrationWorld({ outDir: join(work, "out"), arrow, target: "unreal" });
    folder = await importReport(world.folder);
    archive = await importReport(world.tlw);
  }, 600_000);

  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it("dossier et archive .tlw : importés sans erreur, un seul avertissement (tonemapper AgX absent d'Unreal), plans identiques", () => {
    for (const r of [folder, archive]) {
      expect(r.ok, JSON.stringify(r.error)).toBe(true);
      expect(r.warnings.map((w) => w.code)).toEqual(["lighting.tonemapper_substitute"]);
      expect(r.meta.world.id).toBe(CALIBRATION_WORLD.id);
      expect(r.meta.world.totalInstances).toBe(CALIBRATION_WORLD_EXPECTED.instances.length);
      expect(r.meta.format).toBe(WORLD_PACKAGE_FORMAT);
      // LOD de la flèche + collision + 3 textures de la couche de base, lus dans le paquet.
      expect(r.fetch).toEqual({ package: arrow.manifest.lods.length + 4, cache: 0, downloaded: 0, failed: 0 });
    }
    const strip = (r: Report) => ({ ...r, meta: { ...r.meta, source: "", timingsMs: {} } });
    expect(strip(archive)).toEqual(strip(folder));
    expect(folder.meta.source.startsWith("dossier ")).toBe(true);
    expect(archive.meta.source.startsWith("archive ")).toBe(true);
  });

  it("terrain : 2 × 2 chunks, chaque sommet = (100 x, 100 z, 100 h) avec h décodé du R16 ; colline au nord-est (−Y) ; faces vers le haut ; anneaux de couture", () => {
    const t = folder.terrain;
    const m = world.manifest.terrain;
    const n = CALIBRATION_WORLD.resolution;
    const r16 = world.files.find((f) => f.path === m.heightmap.uri)?.data as Uint8Array;
    const heights = decodeR16(r16, n * n, m.minHeightM, m.maxHeightM);
    const step = CALIBRATION_WORLD.sizeM / (n - 1);
    expect(t.chunks.map((c) => c.grid)).toEqual([[0, 0], [1, 0], [0, 1], [1, 1]]);
    expect(t.chunks.map((c) => c.chunk)).toEqual([[0, 0], [1, 0], [0, 1], [1, 1]]);
    let top: number[] = [0, 0, -Infinity];
    const seen = new Set<string>();
    for (const c of t.chunks) {
      expect(c.mesh.subMeshes.map((s) => s.slot)).toEqual(["terraloom.terrain", "terraloom.terrain_seam"]);
      for (const s of c.mesh.subMeshes) expect(s.upFraction, `${c.name} ${s.slot}`).toBe(1);
      (c.positions as number[][]).forEach((p, k) => {
        const x = (p[0] as number) / 100, z = (p[1] as number) / 100;
        const col = Math.round((x + CALIBRATION_WORLD.sizeM / 2) / step), row = Math.round((z + CALIBRATION_WORLD.sizeM / 2) / step);
        expect(Math.abs(x - (-CALIBRATION_WORLD.sizeM / 2 + col * step))).toBeLessThan(1e-9);
        expect(p[2] as number).toBeCloseTo((heights[row * n + col] as number) * 100, 3);
        expect(Math.abs((p[2] as number) / 100 - calibrationTerrainHeight(x, z))).toBeLessThan((m.maxHeightM - m.minHeightM) / R16_MAX + 1e-6);
        closeVec((c.uvs as number[][])[k] as number[], [x, z], 9);
        seen.add(`${col},${row}`);
        if ((p[2] as number) > (top[2] as number)) top = p;
      });
    }
    expect(seen.size).toBe(n * n);
    closeVec(top, toUe(CALIBRATION_WORLD_EXPECTED.hillTop), 0);
  });

  it("terrain : cartes de mélange passées telles quelles (poids exacts), couches liées à la palette ; fichiers Landscape sur option", async () => {
    const t = folder.terrain;
    expect(t.offSum).toBe(0);
    expect(t.splatmaps.map((s) => s.layerIndices)).toEqual(world.manifest.terrain.splatmaps.map((s) => s.layerIndices));
    for (const s of t.splatmaps) {
      const file = world.files.find((f) => f.path === s.texture.uri) as ExportedFile;
      expect(s.texture.sha256).toBe(sha256(file.data));
      expect(s.texture.kind).toBe("weights");
      expect([s.texture.width, s.texture.height]).toEqual([CALIBRATION_WORLD.splatResolution, CALIBRATION_WORLD.splatResolution]);
    }
    expect(t.layers.map((l) => l.materialId)).toEqual(world.manifest.terrain.layers.map((l) => l.materialId));
    expect(t.landscape).toBeNull();
    const dir = join(work, "landscape");
    const run = await runPython(["-I", HARNESS, "--landscape", world.folder, "--out-dir", dir, "--out", join(work, "landscape.json")]);
    expect(run.status, run.stderr).toBe(0);
    const info = JSON.parse(read(join(dir, "landscape.json"))) as { resolution: number; scale: number[]; location: number[]; layers: Array<{ file: string; materialId: string }> };
    expect(info.resolution).toBe((landscapeReference(CALIBRATION_WORLD.resolution) as number[])[0]);
    const side = info.resolution;
    const raw = new Uint8Array(readFileSync(join(dir, "height.r16")));
    expect(raw.length).toBe(side * side * 2);
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const m = world.manifest.terrain;
    const heightAt = (i: number, j: number) => info.location[2] as number + (view.getUint16((j * side + i) * 2, true) - 32768) * (info.scale[2] as number) / 128;
    for (const [i, j] of [[0, 0], [side - 1, 0], [Math.round((side - 1) * 0.75), Math.round((side - 1) * 0.25)], [side - 1, side - 1]]) {
      const x = (info.location[0] as number) / 100 + (i * (info.scale[0] as number)) / 100, z = (info.location[1] as number) / 100 + (j * (info.scale[1] as number)) / 100;
      expect(Math.abs(heightAt(i as number, j as number) / 100 - calibrationTerrainHeight(x, z))).toBeLessThan(0.35);
    }
    expect(info.location[2]).toBeCloseTo(100 * m.minHeightM + (32768 * (info.scale[2] as number)) / 128, 6);
    const weights = info.layers.map((l) => decodePng(new Uint8Array(readFileSync(join(dir, l.file)))));
    for (const w of weights) expect([w.width, w.height, w.channels]).toEqual([side, side, 1]);
    for (let p = 0; p < side * side; p++) expect(weights.reduce((s, w) => s + (w.data[p] as number), 0)).toBe(255);
    // Quart nord-est (−Y) rouge (couche 1), nord-ouest bleu (couche 4), sud : base (couche 0).
    const at = (k: number, u: number, v: number) => weights[k]?.data[Math.round(v * (side - 1)) * side + Math.round(u * (side - 1))];
    expect(at(1, 0.75, 0.25)).toBe(255);
    expect(at(4, 0.25, 0.25)).toBe(255);
    expect(at(0, 0.5, 0.75)).toBe(255);
  });

  it("matériaux : couleurs de secours linéaires, damier texturé (couleur sRGB, normale à retourner, ORM linéaire), eau et couture de l'importeur", () => {
    const byKey = new Map(folder.materials.map((m) => [m.key, m]));
    const palette = new Map(world.manifest.materials.map((m) => [m.id, m]));
    for (const id of Object.values(CALIBRATION_MATERIAL_IDS)) {
      const m = byKey.get(id);
      const d = palette.get(id);
      expect(m, id).toBeDefined();
      expect(m?.fromPalette).toBe(true);
      expect(m?.tilingM).toBe(d?.tilingM);
      if (id === CALIBRATION_MATERIAL_IDS.groundBase) continue;
      closeVec(m?.baseColor ?? [], d?.fallback.baseColor ?? [], 12, id);
      expect(m?.roughness).toBe(d?.fallback.roughness);
    }
    const base = byKey.get(CALIBRATION_MATERIAL_IDS.groundBase);
    expect(base?.baseColor).toEqual([1, 1, 1]);
    expect([base?.roughness, base?.metallic]).toEqual([1, 1]);
    expect([base?.baseMap?.kind, base?.normalMap?.kind, base?.ormMap?.kind]).toEqual(["color", "normal", "orm"]);
    for (const tex of [base?.baseMap, base?.normalMap, base?.ormMap]) {
      expect([tex?.width, tex?.height, tex?.ext]).toEqual([CALIBRATION_WORLD.textureSizePx, CALIBRATION_WORLD.textureSizePx, "png"]);
      expect(tex?.sha256).toBe(sha256(world.files.find((f) => f.path === tex?.uri)?.data as Uint8Array));
    }
    expect(byKey.get("terraloom.water")?.shading).toBe("water");
    expect(byKey.get("terraloom.seam")?.shading).toBe("hidden");
  });

  it("flèche : GLB converti (Y <-> Z, cm), pointe rouge au Nord (−Y), bras vert à l'Est (+X), mât bleu en haut (+Z), faces dans le sens d'Unreal, quatre LOD et leurs seuils", () => {
    const a = folder.assets.find((x) => x.id === CALIBRATION_ARROW_ID);
    expect(a?.proxy).toBe(false);
    expect(a?.lods.map((l) => l.level)).toEqual(arrow.manifest.lods.map((l) => l.level));
    const lod0 = a?.lods[0]?.mesh as MeshDesc;
    closeVec(lod0.boundsMin, toUe(CALIBRATION_EXPECTED.bounds.min).map((v, i) => (i === 1 ? -207.5 : v)), 3);
    closeVec(lod0.boundsMax, toUe(CALIBRATION_EXPECTED.bounds.max).map((v, i) => (i === 1 ? 207.5 : v)), 3);
    const slot = (name: string) => lod0.subMeshes.find((s) => s.slot === name) as SubMeshDesc;
    closeVec(slot(CALIBRATION_MATERIALS.north).extremes.north, toUe(CALIBRATION_EXPECTED.northTip), 3);
    expect(slot(CALIBRATION_MATERIALS.east).extremes.east[0]).toBeCloseTo(toUe(CALIBRATION_EXPECTED.eastTip)[0], 3);
    expect(slot(CALIBRATION_MATERIALS.up).extremes.top[2]).toBeCloseTo(300, 3);
    for (const l of a?.lods ?? [])
      for (const s of l.mesh.subMeshes) expect(s.frontAgreement, `LOD ${l.level} ${s.slot}`).toBe(1);
    // Seuils d'Unreal : ScreenSize_{k+1} = minScreenHeight_k × 2R / taille (R : sphère du LOD 0).
    const lods = a?.lods ?? [];
    expect(lods[0]?.screenSize).toBe(1);
    const ratio = (2 * (a?.sphereRadius as number)) / (a?.size as number);
    for (let k = 1; k < lods.length; k++) expect(lods[k]?.screenSize).toBeCloseTo((lods[k - 1]?.minScreenHeight as number) * ratio, 12);
    expect(a?.size).toBeCloseTo(415, 3);
    expect(a?.slots.sort()).toEqual([...CALIBRATION_EXPECTED.materials].sort());
  });

  it("instances : translation = M · position, quaternion converti, échelle (sx, sz, sy) ; pointes de chaque flèche à leur place monde (A, A', B, C, D)", () => {
    const tipDir: Record<string, { north: keyof Extremes; east: keyof Extremes }> = {
      A: { north: "north", east: "east" },
      A2: { north: "south", east: "west" },
      B: { north: "west", east: "north" },
      C: { north: "north", east: "east" },
      D: { north: "north", east: "east" },
    };
    for (const inst of Object.values(CALIBRATION_WORLD_EXPECTED.arrows)) {
      const { i } = instanceOf(folder, inst);
      closeVec(i.translation, toUe(inst.position), 4, `${inst.name} position`);
      closeQuat(i.rotation, quatUe(quatFromYawDeg(inst.yawDeg)), 6, `${inst.name} rotation`);
      closeVec(i.scale, [inst.scale[0], inst.scale[2], inst.scale[1]], 6, `${inst.name} échelle`);
      const world = (s: string) => (i.worldSubMeshes.find((w) => w.slot === s) as { extremes: Extremes }).extremes;
      const dirs = tipDir[inst.name] as { north: keyof Extremes; east: keyof Extremes };
      closeVec(world(CALIBRATION_MATERIALS.north)[dirs.north], toUe(instancePoint(inst, CALIBRATION_EXPECTED.northTip)), 2, `${inst.name} pointe rouge`);
      expect(world(CALIBRATION_MATERIALS.up).top[2], `${inst.name} mât`).toBeCloseTo(300 * inst.scale[1], 2);
      const east = toUe(instancePoint(inst, CALIBRATION_EXPECTED.eastTip));
      const got = world(CALIBRATION_MATERIALS.east)[dirs.east];
      const axis = dirs.east === "east" || dirs.east === "west" ? 0 : 1;
      expect(got[axis] as number, `${inst.name} bras vert`).toBeCloseTo(east[axis], 2);
    }
    // A : pointe à (−12 − 0,825 ; 0,35 ; 12 − 4,15 − ...) -> au Nord de sa position (Y plus petit).
    const a = instanceOf(folder, CALIBRATION_WORLD_EXPECTED.arrows.A).i;
    expect((a.worldSubMeshes[0]?.extremes.north[1] as number) < 1200).toBe(true);
  });

  it("lots : noms, couches, chunks, ombres, collisions ; teinte orange de B seule ; asset sans GLB = boîte englobante ; distance de coupure du dernier LOD", () => {
    expect(folder.batches.map((b) => b.name)).toEqual(["calibration_arrow_l_0_1", "calibration_marker_box_0_1", "calibration_arrow_l_1_1", "calibration_arrow_l_0_0"]);
    expect(folder.batches.map((b) => b.chunk)).toEqual(world.manifest.instanceBatches.map((b) => b.chunk));
    expect(folder.batches.map((b) => b.collision)).toEqual([true, true, true, false]);
    expect(folder.batches.every((b) => b.layer === "prop" && b.castShadows)).toBe(true);
    const tints = folder.batches.map((b) => b.instances.map((i) => i.tint ?? null));
    expect(tints[2]).toEqual([CALIBRATION_TINT_B.map((c) => c / 255)]);
    expect(tints.filter((_, k) => k !== 2).flat().every((t) => t === null)).toBe(true);
    const marker = folder.assets.find((a) => a.id === CALIBRATION_MARKER_ID);
    expect(marker?.proxy).toBe(true);
    expect(marker?.collisionType).toBe("box");
    const box = marker?.lods[0]?.mesh as MeshDesc;
    closeVec(box.boundsMin, [-50, -25, 0], 6);
    closeVec(box.boundsMax, [50, 25, 200], 6);
    expect(box.subMeshes[0]?.frontAgreement).toBe(1);
    expect(folder.batches[1]?.cullDistance).toBe(0);
    const arrowAsset = folder.assets.find((a) => a.id === CALIBRATION_ARROW_ID);
    const last = arrowAsset?.lods.at(-1)?.minScreenHeight as number;
    const tanHalf = Math.tan(((folder.meta.options["lod/champ_vision_deg"] as number) * Math.PI) / 360);
    for (const b of folder.batches.filter((x) => x.asset === CALIBRATION_ARROW_ID)) {
      const expected = last > 0 ? ((arrowAsset?.size as number) * b.maxScale) / (2 * last * tanHalf) + (arrowAsset?.sphereRadius as number) * b.maxScale : 0;
      expect(b.cullDistance).toBeCloseTo(expected, 6);
    }
    expect(folder.batches[3]?.maxScale).toBe(2);
  });

  it("éclairage : soleil à l'Est à 30° (rayons vers −X et le bas), lux, kelvins, exposition f/4 ISO 100, brouillard × 10, lumières locales en candelas", () => {
    const L = folder.lighting;
    const d = CALIBRATION_WORLD_EXPECTED.sunDirection;
    closeVec(L.sun.forward, vecUe([-d[0], -d[1], -d[2]]), 9);
    closeVec(L.sun.rotation, [-30, 180, 0], 9);
    expect(L.sun.lux).toBe(CALIBRATION_WORLD_EXPECTED.sun.illuminanceLux);
    expect(L.sun.kelvin).toBe(CALIBRATION_WORLD_EXPECTED.sun.colorTemperatureK);
    expect([L.sun.useTemperature, L.sun.sourceAngleDeg, L.sun.shadowDistance, L.sun.cascades]).toEqual([true, 0.53, 6400, 2]);
    expect(Math.log2((L.camera.aperture ** 2) * L.camera.shutterSpeed)).toBeCloseTo(world.manifest.lighting.exposure.ev100, 12);
    expect(L.camera.iso).toBe(100);
    const fog = world.manifest.lighting.fog;
    expect(L.fog.enabled).toBe(true);
    expect(L.fog.density).toBeCloseTo(fog.density * 10, 12);
    expect(L.fog.heightFalloff).toBeCloseTo(fog.heightFalloff * 10, 12);
    expect(L.fog.heightCm).toBe(world.manifest.terrain.minHeightM * 100);
    expect(L.sky.mode).toBe("atmosphere");
    expect(L.sky.mieScatteringScale).toBeGreaterThan(0.003996);
    expect(L.post).toEqual({ bloomIntensity: 0.1, tonemapper: "agx", tonemapperNative: false });
    const [point, spot] = L.localLights;
    const src = world.manifest.lighting.localLights;
    closeVec(point?.location ?? [], toUe(src[0]?.position ?? [0, 0, 0]), 9);
    expect(point?.candela).toBeCloseTo((src[0]?.lumens as number) / (4 * Math.PI), 9);
    expect(point?.attenuationRadius).toBe((src[0]?.rangeM as number) * 100);
    closeVec(spot?.location ?? [], toUe(src[1]?.position ?? [0, 0, 0]), 9);
    expect(spot?.rotation[0]).toBeCloseTo(-90, 9); // projecteur vers le bas
    expect(spot?.outerConeAngle).toBe((src[1]?.spotAngleDeg as number) / 2);
    expect(spot?.candela).toBeCloseTo((src[1]?.lumens as number) / (2 * Math.PI * (1 - Math.cos(((src[1]?.spotAngleDeg as number) * Math.PI) / 360))), 9);
    expect([point?.castShadows, spot?.castShadows]).toEqual([false, true]);
  });

  it("gameplay : apparition au centre regardant le Nord (−Y), la seconde l'Ouest (−X), relevées de la demi-capsule ; objectif, lieu, hameau, carrefours", () => {
    const spawns = folder.markers.filter((m) => m.kind === "spawn_point");
    expect(spawns.map((s) => s.id)).toEqual(CALIBRATION_WORLD_EXPECTED.spawnPoints.map((s) => s.id));
    closeVec(spawns[0]?.forward ?? [], [0, -1, 0], 12);
    closeVec(spawns[1]?.forward ?? [], [-1, 0, 0], 12);
    CALIBRATION_WORLD_EXPECTED.spawnPoints.forEach((s, i) => {
      closeVec(spawns[i]?.ground ?? [], toUe(s.position), 9);
      expect((spawns[i]?.location[2] as number) - (spawns[i]?.ground[2] as number)).toBe(92);
    });
    const objective = folder.markers.find((m) => m.kind === "objective");
    closeVec(objective?.location ?? [], toUe(CALIBRATION_WORLD_EXPECTED.objective.position), 9);
    expect(folder.markers.find((m) => m.kind === "poi")?.detail).toBe(CALIBRATION_ARROW_ID);
    expect(folder.markers.find((m) => m.kind === "settlement")?.radiusCm).toBe(1000);
    expect(folder.markers.filter((m) => m.kind === "road_node")).toHaveLength(world.manifest.roads.nodes.length);
  });

  it("eau et routes : lac à sa cote, faces vers le haut, au sud-ouest (−X, +Y) ; rivière au sud-est ; tablier fermé du pont, chaussée non maillée par défaut", () => {
    const lake = folder.water.find((w) => w.kind === "lake");
    expect(lake?.level).toBe(0.25);
    expect(lake?.mesh.subMeshes[0]?.upFraction).toBe(1);
    expect(lake?.mesh.boundsMin[2]).toBeCloseTo(25, 9);
    expect((lake?.mesh.boundsMax[0] as number) < 0 && (lake?.mesh.boundsMin[1] as number) > 0).toBe(true);
    const river = folder.water.find((w) => w.kind === "river");
    expect((river?.mesh.boundsMin[0] as number) > 0 && (river?.mesh.boundsMin[1] as number) > 0).toBe(true);
    expect(folder.water.some((w) => w.kind === "sea")).toBe(false);
    const bridge = folder.roads.find((r) => r.isBridge);
    expect(bridge?.mesh?.triangles).toBe(2 * 2 * 4 + 4);
    expect(bridge?.material).toBe(CALIBRATION_MATERIAL_IDS.road);
    expect(bridge?.mesh?.boundsMax[2]).toBeCloseTo(160, 6);
    expect(folder.roads.find((r) => !r.isBridge)?.mesh).toBeNull();
    closeVec(folder.roads[0]?.points[1] ?? [], toUe([16, 0, 0]), 9);
  });

  it("options : teintes ignorées, toutes les chaussées maillées, eau absente, pas de maillage 2, SHA-256 non vérifié, ciel en dégradé, sans brouillard ; options inconnues signalées", async () => {
    const r = await importReport(world.folder, {
      "instances/teintes": false,
      "routes/maillages": "toutes",
      "eau/maillages": false,
      "terrain/pas_maillage": 2,
      "integrite/verifier_sha256": false,
      "ciel/mode": "degrade",
      "brouillard/mode": "aucun",
      "option/inconnue": 1,
      "terrain/collision": "oui",
    });
    expect(r.ok).toBe(true);
    expect(r.warnings.map((w) => w.code).sort()).toEqual(["lighting.tonemapper_substitute", "option.invalid", "option.unknown"]);
    expect(r.batches.every((b) => b.instances.every((i) => i.tint === undefined))).toBe(true);
    expect(r.roads.every((x) => x.mesh !== null)).toBe(true);
    expect(r.water).toEqual([]);
    expect(r.terrain.step).toBe(2);
    expect(r.terrain.chunks.reduce((s, c) => s + (c.positions?.length ?? 0), 0)).toBeLessThan(folder.terrain.chunks.reduce((s, c) => s + (c.positions?.length ?? 0), 0) / 2);
    expect(r.lighting.sky.mode).toBe("degrade");
    expect(r.lighting.fog.enabled).toBe(false);
    expect(r.meta.options["terrain/collision"]).toBe(true);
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
        const relPath = url.replace(/^\/catalog\//, "");
        const file = remote?.catalogDir ? join(remote.catalogDir, ...relPath.split("/")) : "";
        if (!url.startsWith("/catalog/") || relPath.includes("..") || !existsSync(file)) {
          res.writeHead(404).end();
          return;
        }
        const data = readFileSync(file);
        if (tamper && file.endsWith(".glb")) data[data.length - 1] = (data[data.length - 1] as number) ^ 0xff;
        res.writeHead(200, { "content-type": "application/octet-stream", "content-length": data.length }).end(data);
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
      const port = (server.address() as { port: number }).port;
      remote = await writeCalibrationWorld({ outDir: join(work, "remote"), arrow, remoteBaseUrl: `http://127.0.0.1:${port}/catalog`, target: "unreal" });
    }, 120_000);

    afterAll(async () => {
      await new Promise<void>((r) => server.close(() => r()));
    });

    it("télécharge une fois, met en cache sous le SHA-256, puis relit le cache téléchargements interdits", async () => {
      const cache = join(work, "cache-a");
      requests = [];
      const first = await importReport(remote.folder, { "telechargement/cache": cache });
      expect(first.ok, JSON.stringify(first.error)).toBe(true);
      expect(first.warnings.map((w) => w.code)).toEqual(["lighting.tonemapper_substitute"]);
      expect(first.fetch).toEqual({ package: 0, cache: 0, downloaded: arrow.manifest.lods.length + 4, failed: 0 });
      expect(requests).toHaveLength(arrow.manifest.lods.length + 4);
      expect(first.batches.filter((b) => b.asset === CALIBRATION_ARROW_ID).every((b) => !b.proxy)).toBe(true);
      const cached = readdirSync(cache).sort();
      for (const lod of arrow.manifest.lods) expect(cached).toContain(`${lod.sha256 as string}.glb`);
      expect(cached.filter((f) => f.endsWith(".part"))).toEqual([]);
      requests = [];
      const second = await importReport(remote.folder, { "telechargement/cache": cache, "telechargement/autorise": false });
      expect(second.ok).toBe(true);
      expect(requests).toEqual([]);
      expect(second.fetch).toEqual({ package: 0, cache: arrow.manifest.lods.length + 4, downloaded: 0, failed: 0 });
      expect(second.batches).toEqual(first.batches);
      expect(second.assets).toEqual(first.assets);
      expect(first.assets).toEqual(folder.assets);
    });

    it("refuse un fichier altéré (SHA-256) et retombe sur la boîte englobante, sans échec d'import ; rien d'altéré dans le cache", async () => {
      tamper = true;
      try {
        const cache = join(work, "cache-b");
        const d = await importReport(remote.folder, { "telechargement/cache": cache });
        expect(d.ok).toBe(true);
        expect(d.warnings.filter((w) => w.code === "asset.lod_missing")).toHaveLength(arrow.manifest.lods.length);
        expect(d.warnings.find((w) => w.code === "asset.lod_missing")?.message).toContain("SHA-256");
        expect(d.warnings.some((w) => w.code === "asset.proxy")).toBe(true);
        expect(d.batches.filter((b) => b.asset === CALIBRATION_ARROW_ID).every((b) => b.proxy)).toBe(true);
        const cachedB = existsSync(cache) ? readdirSync(cache) : [];
        for (const lod of arrow.manifest.lods) expect(cachedB).not.toContain(`${lod.sha256 as string}.glb`);
      } finally {
        tamper = false;
      }
    });

    it("serveur injoignable et téléchargements interdits : LOD et textures manquants signalés, import réussi", async () => {
      const d = await importReport(remote.folder, { "telechargement/cache": join(work, "cache-c"), "telechargement/autorise": false });
      expect(d.ok).toBe(true);
      expect(d.warnings.filter((w) => w.code === "asset.lod_missing").length).toBe(arrow.manifest.lods.length);
      expect(d.warnings.filter((w) => w.code === "material.texture_missing").length).toBe(3);
      expect(d.fetch.failed).toBe(arrow.manifest.lods.length + 4);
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
      ["clé en double dans le manifeste", "package.bad_manifest", (fs) => {
        const f = fs.find((x) => x.path === WORLD_PACKAGE_MANIFEST_NAME) as ExportedFile;
        f.data = new Uint8Array(Buffer.from(Buffer.from(f.data).toString("utf8").replace('"format":', '"format": "x", "format":')));
        return fs;
      }],
      ["carte de mélange corrompue", "package.bad_buffer", (fs) => {
        const f = fs.find((x) => x.path === "terrain/splat_0.png") as ExportedFile;
        f.data[f.data.length - 20] = (f.data[f.data.length - 20] as number) ^ 0xff;
        return fs;
      }],
      ["direction du soleil non unitaire", "package.bad_manifest", (fs) => editManifest(fs, (m) => (m.lighting.sun.direction = [0, 2, 0]))],
      ["slug invalide", "package.bad_manifest", (fs) => editManifest(fs, (m) => (m.assets[0].id = "Flèche"))],
      ["transformation non finie", "package.bad_buffer", (fs) => {
        const f = fs.find((x) => x.path.startsWith("instances/")) as ExportedFile;
        new DataView(f.data.buffer, f.data.byteOffset).setUint32(0, 0x7fc00000, true);
        return editManifest(fs, (m) => {
          for (const b of m.buffers) if (b.uri === f.path) b.sha256 = sha256(f.data);
        });
      }],
    ];

    it.each(cases)("%s -> %s", async (name, code, mutate) => {
      const d = await importReport(variant(name.replace(/\W+/g, "_"), mutate));
      expect(d.ok).toBe(false);
      expect(d.error?.code, d.error?.message).toBe(code);
      expect(d.error?.message.length).toBeGreaterThan(10);
    });

    it("chemin du champ fautif donné ; SHA-256 non vérifié sur option ; png.invalid sans vérification d'empreinte", async () => {
      const bad = variant("chemin_champ", (fs) => editManifest(fs, (m) => (m.lighting.localLights[1].spotAngleDeg = 200)));
      const d = await importReport(bad);
      expect(d.error).toMatchObject({ code: "package.bad_manifest", path: "lighting.localLights[1].spotAngleDeg" });
      const splat = variant("png_sans_sha", (fs) => {
        const f = fs.find((x) => x.path === "terrain/splat_0.png") as ExportedFile;
        f.data[f.data.length - 20] = (f.data[f.data.length - 20] as number) ^ 0xff;
        return fs;
      });
      expect((await importReport(splat, { "integrite/verifier_sha256": false })).error?.code).toBe("png.invalid");
    });

    it("un fichier qui n'est pas un paquet -> zip.invalid ; une archive à entrée dangereuse -> package.bad_path ; paquet absent -> package.missing_file", async () => {
      const junk = join(work, "junk.tlw");
      writeFileSync(junk, "ceci n'est pas une archive");
      expect((await importReport(junk)).error?.code).toBe("zip.invalid");
      const evil = join(work, "evil.tlw");
      const entries: Record<string, Uint8Array> = Object.fromEntries(world.files.map((f) => [f.path, f.data]));
      entries["../evil.txt"] = new Uint8Array([1, 2, 3]);
      writeFileSync(evil, zipSync(entries));
      expect((await importReport(evil)).error?.code).toBe("package.bad_path");
      expect((await importReport(join(work, "n-existe-pas.tlw"))).error?.code).toBe("package.missing_file");
      const emptyDir = join(work, "vide");
      mkdirSync(emptyDir, { recursive: true });
      expect((await importReport(emptyDir)).error?.code).toBe("package.missing_file");
    });
  });

  it("monde simulé des contrats (catalogue sans fichiers) : importé, chaque instance présente et convertie, boîtes englobantes", async () => {
    const files = await createExporter("unreal").export(MOCK_WORLD_SOLUTION, { embedAssets: false });
    const dir = join(work, "mock");
    for (const f of files) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true });
      writeFileSync(join(dir, f.path), f.data);
    }
    const t0 = performance.now();
    const d = await importReport(dir);
    const wall = performance.now() - t0;
    expect(d.ok, JSON.stringify(d.error)).toBe(true);
    const tonemapper = MOCK_WORLD_SOLUTION.lighting.postprocess.tonemapper;
    expect(d.warnings.map((w) => w.code)).toEqual(tonemapper === "aces" ? [] : ["lighting.tonemapper_substitute"]);
    const total = MOCK_WORLD_SOLUTION.instances.reduce((n, b) => n + b.count, 0);
    expect(d.batches.reduce((n, b) => n + b.count, 0)).toBe(total);
    expect(d.batches.every((b) => b.proxy)).toBe(true);
    expect(d.terrain.resolution).toBe(MOCK_WORLD_SOLUTION.terrain.resolution);
    expect(d.markers.filter((m) => m.kind === "spawn_point")).toHaveLength(MOCK_WORLD_SOLUTION.gameplay.spawnPoints.length);
    const flat = d.batches.flatMap((x) => x.instances);
    let k = 0;
    for (const b of MOCK_WORLD_SOLUTION.instances)
      for (let i = 0; i < b.count; i++, k++) {
        const t = Array.from(b.transforms.subarray(i * INSTANCE_STRIDE, (i + 1) * INSTANCE_STRIDE));
        const got = flat[k] as InstanceDesc;
        closeVec(got.translation, toUe(t.slice(0, 3)), 2);
        closeQuat(got.rotation, quatUe(t.slice(3, 7)), 5);
        closeVec(got.scale, [t[7] as number, t[9] as number, t[8] as number], 5);
      }
    expect(k).toBe(flat.length);
    console.info(`[exporters] plan d'import Unreal du monde simulé (${total} instances) : ${JSON.stringify(d.meta.timingsMs)} ; ${Math.round(wall)} ms avec le lancement de Python`);
  }, 120_000);
});

// =====================================================================================
// 3. import réel dans l'éditeur Unreal (si trouvé)
// =====================================================================================

function findUnrealEditor(): string | null {
  const fromEnv = process.env.TERRALOOM_UNREAL_EDITOR?.trim();
  if (fromEnv) return existsSync(fromEnv) ? fromEnv : null;
  const roots = process.platform === "win32" ? ["C:/Program Files/Epic Games", "D:/Program Files/Epic Games", "D:/Epic Games"] : process.platform === "darwin" ? ["/Users/Shared/Epic Games"] : [join(process.env.HOME ?? "", "UnrealEngine")];
  const exe = process.platform === "win32" ? "Engine/Binaries/Win64/UnrealEditor-Cmd.exe" : process.platform === "darwin" ? "Engine/Binaries/Mac/UnrealEditor.app/Contents/MacOS/UnrealEditor" : "Engine/Binaries/Linux/UnrealEditor";
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const versions = readdirSync(root).filter((n) => /^UE_5\.\d+$/.test(n)).sort((a, b) => Number(b.split(".")[1]) - Number(a.split(".")[1]));
    for (const v of versions) {
      const p = join(root, v, exe);
      if (existsSync(p) && Number(v.split(".")[1]) >= 3) return p;
    }
  }
  return null;
}

const UNREAL_EDITOR = findUnrealEditor();
if (!UNREAL_EDITOR) console.warn("[exporters] éditeur Unreal (UnrealEditor-Cmd, 5.3+) introuvable : import réel dans Unreal IGNORÉ (TERRALOOM_UNREAL_EDITOR).");

describe.skipIf(!UNREAL_EDITOR || !PYTHON || !ENGINE)("import réel dans l'éditeur Unreal (projet temporaire)", () => {
  it("le monde de calibration s'importe ; instances, LOD et lumières relus dans le moteur = plan du cœur", async () => {
    const work = mkdtempSync(join(tmpdir(), "terraloom-unreal-editor-"));
    try {
      const arrow = await buildCalibrationArrow(ENGINE);
      const world = await writeCalibrationWorld({ outDir: join(work, "out"), arrow, target: "unreal" });
      const project = join(work, "Projet");
      mkdirSync(join(project, "Plugins"), { recursive: true });
      cpSync(PLUGIN, join(project, "Plugins", "TerraloomImporter"), { recursive: true, filter: (p) => !p.includes("__pycache__") });
      writeFileSync(join(project, "TerraloomSmoke.uproject"), JSON.stringify({ FileVersion: 3, Plugins: [{ Name: "TerraloomImporter", Enabled: true }, { Name: "PythonScriptPlugin", Enabled: true }, { Name: "EditorScriptingUtilities", Enabled: true }] }));
      const out = join(work, "survey.json");
      const script = `${join(TESTS, "unreal_smoke.py")} --package ${world.tlw} --out ${out}`;
      const run = await new Promise<RunResult>((resolve) => {
        const child = spawn(UNREAL_EDITOR as string, [join(project, "TerraloomSmoke.uproject"), "-run=pythonscript", `-script=${script}`, "-unattended", "-nosplash", "-nullrhi", "-stdout"], { windowsHide: true });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (b: Buffer) => (stdout += b.toString("utf8")));
        child.stderr.on("data", (b: Buffer) => (stderr += b.toString("utf8")));
        const timer = setTimeout(() => child.kill(), 1_200_000);
        child.on("close", (status) => {
          clearTimeout(timer);
          resolve({ status, stdout, stderr });
        });
      });
      expect(existsSync(out), `${run.stdout.slice(-4000)}\n${run.stderr.slice(-2000)}`).toBe(true);
      const survey = JSON.parse(read(out)) as { ok: boolean; error: string; actors: Array<{ kind: string; label: string; instances?: InstanceDesc[]; mesh?: { lods: number; screenSizes: number[] }; light?: { intensity: number; forward: number[] } }> };
      expect(survey.ok, survey.error).toBe(true);
      const plan = JSON.parse((await runPython(["-I", HARNESS, "--package", world.tlw, "--cache", join(work, "cache")])).stdout) as Report;
      for (const b of plan.batches) {
        const actor = survey.actors.find((a) => a.kind === "batch" && a.label === b.name);
        expect(actor?.instances?.length, b.name).toBe(b.count);
        actor?.instances?.forEach((inst, k) => {
          closeVec(inst.translation, b.instances[k]?.translation ?? [], 1);
          closeQuat(inst.rotation, b.instances[k]?.rotation ?? [], 4);
          closeVec(inst.scale, b.instances[k]?.scale ?? [], 4);
        });
        const asset = plan.assets.find((a) => a.id === b.asset);
        expect(actor?.mesh?.lods, b.name).toBe(asset?.lods.length);
        actor?.mesh?.screenSizes.forEach((s, k) => expect(s).toBeCloseTo(asset?.lods[k]?.screenSize as number, 3));
      }
      const sun = survey.actors.find((a) => a.kind === "sun");
      expect(sun?.light?.intensity).toBeCloseTo(plan.lighting.sun.lux, 3);
      closeVec(sun?.light?.forward ?? [], plan.lighting.sun.forward, 4);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 1_500_000);
});
