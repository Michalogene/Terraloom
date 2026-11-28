/**
 * Jalon C13 — importeur Unity (packages/exporters/importers/unity).
 *
 * 1. Contrôles statiques, toujours exécutés : constantes C# identiques aux contrats, paquet UPM
 *    (package.json, asmdef, cœur sans UnityEngine, un fichier par composant sérialisable), `.meta`
 *    de chaque fichier et dossier (GUID déterministe, importeur adapté), options déclarées = lues =
 *    champs de l'importeur d'assets, README à jour (codes, options, calibration).
 * 2. Cœur C# compilé et exécuté (si Roslyn, la référence netstandard 2.1 et `dotnet` sont
 *    trouvables ; ignoré proprement sinon) : le cœur (Runtime/Core, sans UnityEngine) et le banc
 *    d'essai (tests/) sont compilés en C# 9 contre netstandard 2.1 — la surface d'API et le langage
 *    de Unity —, avertissements traités en erreurs, en UN SEUL assemblage, puis lancés par `dotnet`.
 *    Cas unitaires confrontés aux implémentations TypeScript (chemins, URL, slugs, JSON, PNG, zip,
 *    GLB, triangulation, teintes, rotations, matrices, hauteurs) ; plan d'import du monde de
 *    calibration (flèche en L construite par le blender-sdk) confronté aux attentes calculées ici
 *    depuis les contrats et la conversion z -> −z ; téléchargement HTTP avec cache ; paquets
 *    corrompus refusés avec le bon code ; monde simulé des contrats.
 *
 * Ce que ce test ne voit pas : la couche Unity (Runtime/*.cs, Editor/*.cs) n'est compilée que par
 * Unity, et aucun rendu n'est comparé ; la validation dans le moteur est décrite dans
 * importers/unity/README.md.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, relative } from "node:path";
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
import { CALIBRATION_EXPECTED, CALIBRATION_MATERIALS } from "@terraloom/blender-sdk";
import {
  CALIBRATION_ARROW_ID,
  CALIBRATION_MARKER_ID,
  CALIBRATION_MATERIAL_IDS,
  CALIBRATION_TINT_B,
  CALIBRATION_WORLD,
  CALIBRATION_WORLD_EXPECTED,
  calibrationLayerAt,
  createExporter,
  createZip,
  crc32,
  unsafePathReason,
  type CalibrationInstance,
} from "../src/index";
import { isAbsoluteUrl, uriExtension } from "../src/bytes";
import { buildCalibrationArrow, calibrationEngine, writeCalibrationWorld, type CalibrationArrow, type WrittenCalibrationWorld } from "../scripts/calibration-world";

const UNITY_ROOT = fileURLToPath(new URL("../importers/unity/", import.meta.url));
const PKG = join(UNITY_ROOT, "com.terraloom.importer");
const CORE = join(PKG, "Runtime", "Core");
const TESTS = join(UNITY_ROOT, "tests");
const README = join(UNITY_ROOT, "README.md");

// =====================================================================================
// outils
// =====================================================================================

function listAll(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    out.push(p);
    if (statSync(p).isDirectory()) out.push(...listAll(p));
  }
  return out;
}

const read = (p: string) => readFileSync(p, "utf8");
const csFiles = (dir = PKG) => listAll(dir).filter((f) => f.endsWith(".cs"));
const rel = (p: string) => relative(PKG, p).replace(/\\/g, "/");

/** Symétrie z -> −z (espace canonique -> espace de Unity). */
const mirror = (v: readonly number[]): Vec3 => [v[0] as number, v[1] as number, -(v[2] as number)];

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

/** Matrice T · R · S canonique, colonne majeure (m[ligne + 4 · colonne]). */
function trsMatrix(p: readonly number[], q: readonly number[], s: readonly number[]): number[] {
  const n = Math.hypot(q[0] as number, q[1] as number, q[2] as number, q[3] as number);
  const [x, y, z, w] = q.map((c) => (c as number) / n) as [number, number, number, number];
  const [sx, sy, sz] = s as [number, number, number];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + w * z) * sx, 2 * (x * z - w * y) * sx, 0,
    2 * (x * y - w * z) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + w * x) * sy, 0,
    2 * (x * z + w * y) * sz, 2 * (y * z - w * x) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    p[0] as number, p[1] as number, p[2] as number, 1,
  ];
}

/** Matrice de Unity attendue : F · M · F avec F = diag(1, 1, −1, 1). */
function unityMatrix(canonical: number[]): number[] {
  const f = [1, 1, -1, 1];
  return canonical.map((v, i) => (f[i % 4] as number) * (f[Math.floor(i / 4)] as number) * v);
}

function applyMatrix(m: readonly number[], v: readonly number[]): Vec3 {
  const [x, y, z] = v as [number, number, number];
  return [
    (m[0] as number) * x + (m[4] as number) * y + (m[8] as number) * z + (m[12] as number),
    (m[1] as number) * x + (m[5] as number) * y + (m[9] as number) * z + (m[13] as number),
    (m[2] as number) * x + (m[6] as number) * y + (m[10] as number) * z + (m[14] as number),
  ];
}

function closeVec(actual: readonly number[], expected: readonly number[], digits: number, label = ""): void {
  expect(actual.length, label).toBe(expected.length);
  expected.forEach((v, i) => expect(actual[i] as number, `${label}[${i}]`).toBeCloseTo(v, digits));
}

const srgb = (c: number) => (c <= 0 ? 0 : c < 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

// =====================================================================================
// 1. contrôles statiques
// =====================================================================================

/** Constantes `public const` et `public static readonly string[]` de Constants.cs. */
function csConstants(source: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of source.matchAll(/public const string (\w+) = ("(?:[^"\\]|\\.)*")(?: \+ [^;]+)?;/g)) out[m[1] as string] = JSON.parse(m[2] as string);
  for (const m of source.matchAll(/public const int (\w+) = (-?\d+);/g)) out[m[1] as string] = Number(m[2]);
  for (const m of source.matchAll(/public static readonly string\[\] (\w+) = \{ ([^}]*) \};/g)) out[m[1] as string] = JSON.parse(`[${m[2] as string}]`);
  return out;
}

/** Options déclarées (ImportContext.cs) et lues (toute la source C#). */
const declaredOptions = () => [...read(join(CORE, "ImportContext.cs")).matchAll(/new OptionSpec\("([a-z_]+\/[a-z0-9_]+)"/g)].map((m) => m[1] as string);
const usedOptions = () => new Set(csFiles().flatMap((f) => [...read(f).matchAll(/Opt(?:Bool|Number|String)\("([^"]+)"\)/g)].map((m) => m[1] as string)));

/** Codes d'erreur et d'avertissement employés dans la source C#. */
function usedCodes(): Set<string> {
  const codes = new Set<string>();
  for (const f of csFiles()) {
    const src = read(f);
    for (const m of src.matchAll(/(?:Fail|Warn)\("([a-z_]+\.[a-z_]+)"/g)) codes.add(m[1] as string);
    for (const m of src.matchAll(/TerraloomImportException\("([a-z_]+\.[a-z_]+)"/g)) codes.add(m[1] as string);
    for (const m of src.matchAll(/LoadGlb\([^;]*?"(asset\.[a-z_]+)"/g)) codes.add(m[1] as string);
  }
  return codes;
}

/** GUID attendu d'un fichier ou dossier du paquet (MD5 de « com.terraloom.importer/<chemin> »). */
const expectedGuid = (relPath: string) => createHash("md5").update(`com.terraloom.importer/${relPath}`).digest("hex");

describe("paquet Unity : contrôles statiques", () => {
  it("les constantes C# sont celles des contrats", () => {
    const c = csConstants(read(join(CORE, "Constants.cs")));
    expect(c.Format).toBe(WORLD_PACKAGE_FORMAT);
    expect(c.FormatVersion).toBe(WORLD_PACKAGE_FORMAT_VERSION);
    expect(c.ReadableFormatVersions).toEqual([...WORLD_PACKAGE_READABLE_FORMAT_VERSIONS]);
    expect(c.ManifestName).toBe(WORLD_PACKAGE_MANIFEST_NAME);
    expect(c.ContractsMajor).toBe(Number(CONTRACTS_VERSION.split(".")[0]));
    expect(c.InstanceLayout).toBe(INSTANCE_LAYOUT);
    expect(c.InstanceStride).toBe(INSTANCE_STRIDE);
    expect(c.InstanceLayers).toEqual(InstanceLayerSchema.options);
    expect(c.CollisionTypes).toEqual(CollisionSchema.shape.type.options);
    expect(c.SkyModels).toEqual(LightingRigSchema.shape.sky.shape.model.options);
    expect(c.Tonemappers).toEqual(LightingRigSchema.shape.postprocess.shape.tonemapper.options);
    expect(c.LocalLightTypes).toEqual(LocalLightSchema.shape.type.options);
    expect(c.RoadNodeKinds).toEqual(RoadNodeSchema.shape.kind.options);
    expect(c.MaterialMaps).toEqual(Object.keys(MaterialDefSchema.shape.maps.shape));
    expect(c.AlphaModes).toEqual(AlphaModeSchema.options);
    expect(c.UvModes).toEqual(UvModeSchema.options);
    expect(c.ProxyPrimitives).toEqual(ProxyShapeSchema.shape.primitive.options);
    expect(c.ImposterKinds).toEqual([AssetImposterSchema.shape.kind.value]);
    expect(c.ImposterMaxViews).toBe(AssetImposterSchema.shape.views.maxValue);
    expect([c.ImposterMinFramePx, c.ImposterMaxFramePx]).toEqual([AssetImposterSchema.shape.framePx.minValue, AssetImposterSchema.shape.framePx.maxValue]);
    expect(c.MaxProxies).toBe(8); // PackageAssetSchema.proxy : .max(8)
    expect(c.HeightmapEncoding).toBe(WorldPackageManifestSchema.shape.terrain.shape.heightmap.shape.encoding.value);
    expect(c.R16Max).toBe(65535);
    // TerrainSchema.layers : .min(1).max(8) (packages/contracts/src/world.ts).
    expect(c.MaxTerrainLayers).toBe(8);
    expect(c.Sha256Empty).toBe(sha256(new Uint8Array(0)));
    const pkg = JSON.parse(read(join(PKG, "package.json"))) as Record<string, unknown>;
    expect(c.ImporterVersion).toBe(pkg.version);
  });

  it("paquet UPM : package.json, trois asmdef, cœur sans UnityEngine, éditeur à part", () => {
    const pkg = JSON.parse(read(join(PKG, "package.json"))) as Record<string, unknown>;
    expect(pkg.name).toBe("com.terraloom.importer");
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.unity).toMatch(/^20\d\d\.\d$/);
    expect(Number(String(pkg.unity).replace(".", ""))).toBeGreaterThanOrEqual(20223);
    expect(pkg.dependencies).toEqual({});
    const core = JSON.parse(read(join(CORE, "Terraloom.Importer.Core.asmdef"))) as Record<string, unknown>;
    const runtime = JSON.parse(read(join(PKG, "Runtime", "Terraloom.Importer.asmdef"))) as Record<string, unknown>;
    const editor = JSON.parse(read(join(PKG, "Editor", "Terraloom.Importer.Editor.asmdef"))) as Record<string, unknown>;
    expect(core).toMatchObject({ name: "Terraloom.Importer.Core", noEngineReferences: true, references: [] });
    expect(runtime).toMatchObject({ name: "Terraloom.Importer", references: ["Terraloom.Importer.Core"], includePlatforms: [] });
    expect(editor).toMatchObject({ name: "Terraloom.Importer.Editor", includePlatforms: ["Editor"] });
    expect(editor.references).toEqual(expect.arrayContaining(["Terraloom.Importer", "Terraloom.Importer.Core"]));
    for (const f of csFiles(CORE)) {
      const src = read(f);
      expect(src, `${rel(f)} : le cœur ne doit pas dépendre de Unity`).not.toMatch(/using Unity(Engine|Editor)/);
      expect(src).toMatch(/namespace Terraloom\.Importer\.Core\b/);
    }
    for (const f of csFiles(join(PKG, "Runtime")).filter((x) => !x.startsWith(CORE))) {
      expect(read(f), `${rel(f)} : pas d'API d'éditeur à l'exécution`).not.toMatch(/using UnityEditor/);
      expect(read(f)).toMatch(/namespace Terraloom\.Importer\b/);
    }
    for (const f of csFiles(join(PKG, "Editor"))) expect(read(f)).toMatch(/namespace Terraloom\.Importer\.EditorTools\b/);
    for (const f of [...csFiles(), ...listAll(TESTS).filter((x) => x.endsWith(".cs"))]) {
      const src = read(f);
      expect(src.includes("\r"), `${f} : fins de ligne CRLF`).toBe(false);
      expect(src.includes("\t"), `${f} : tabulation`).toBe(false);
      expect(src.charCodeAt(0) === 0xfeff, `${f} : BOM`).toBe(false);
    }
  });

  it("un fichier par MonoBehaviour / ScriptableObject / ScriptedImporter, au nom de sa classe (exigé par Unity)", () => {
    const serializable: string[] = [];
    for (const f of csFiles()) {
      for (const m of read(f).matchAll(/public sealed class (\w+) : (MonoBehaviour|ScriptableObject|ScriptedImporter)\b/g)) {
        serializable.push(m[1] as string);
        expect(basename(f, ".cs"), `${rel(f)} déclare ${m[1]}`).toBe(m[1]);
      }
    }
    expect(serializable.sort()).toEqual(["TerraloomEnvironment", "TerraloomInstanceBatch", "TerraloomMarker", "TerraloomRoad", "TerraloomWorld", "TerraloomWorldAssets", "TlwScriptedImporter"]);
    expect(read(join(PKG, "Editor", "TlwScriptedImporter.cs"))).toContain('[ScriptedImporter(1, "tlw")]');
  });

  it("couche Unity (non compilable ici) : aucun nom ambigu entre le cœur, UnityEngine et System", () => {
    // Types publics de UnityEngine / UnityEngine.Rendering / UnityEditor susceptibles de collisionner (liste fermée).
    const unityNames = new Set(["Space", "Object", "Random", "Debug", "Color", "Vector2", "Vector3", "Vector4", "Mesh", "Material", "Texture", "Texture2D", "Light", "Terrain", "TerrainData", "TerrainLayer", "Bounds", "Plane", "Ray", "Rect", "Time", "Application", "Resources", "Shader", "Camera", "Transform", "GameObject", "Component", "Behaviour", "Renderer", "Collider", "Physics", "Gizmos", "Mathf", "Matrix4x4", "Quaternion", "Screen", "Graphics", "LOD", "LODGroup", "Grid", "Tree", "Skybox", "Lightmapping", "RenderSettings", "QualitySettings", "GraphicsSettings", "Volume", "VolumeProfile", "JsonUtility", "AssetImportContext", "GeometryUtility", "Texture3D", "Cubemap"]);
    const coreTypes = new Set(csFiles(CORE).flatMap((f) => [...read(f).matchAll(/^\s*public (?:sealed |static |abstract )*(?:class|struct|enum|interface) (\w+)/gm)].map((m) => m[1] as string)));
    expect([...coreTypes].filter((t) => unityNames.has(t))).toEqual(["Space"]);
    for (const f of csFiles().filter((x) => !x.startsWith(CORE))) {
      const src = read(f).replace(/\/\/.*$/gm, "").replace(/"(?:[^"\\]|\\.)*"/g, '""');
      // Core.Space doit être qualifié (UnityEngine.Space est une énumération).
      expect([...src.matchAll(/(?<![.\w])Space\./g)].length, `${rel(f)} : « Space. » non qualifié`).toBe(0);
      if (/^using System;$/m.test(src) && /^using UnityEngine;$/m.test(src))
        expect([...src.matchAll(/(?<![.\w])Object(?![\w])/g)].length, `${rel(f)} : « Object » ambigu (System / UnityEngine)`).toBe(0);
    }
  });

  it(".meta : chaque fichier et dossier a le sien (GUID déterministe et unique, importeur adapté), aucun orphelin", () => {
    const entries = listAll(PKG);
    const metas = entries.filter((p) => p.endsWith(".meta"));
    const assets = entries.filter((p) => !p.endsWith(".meta"));
    const guids = new Set<string>();
    for (const a of assets) {
      const metaPath = `${a}.meta`;
      expect(existsSync(metaPath), `${rel(a)} sans .meta`).toBe(true);
      const meta = read(metaPath);
      const guid = /^guid: ([0-9a-f]{32})$/m.exec(meta)?.[1];
      expect(guid, rel(metaPath)).toBe(expectedGuid(rel(a)));
      guids.add(guid as string);
      expect(meta.startsWith("fileFormatVersion: 2\n"), rel(metaPath)).toBe(true);
      const importer = statSync(a).isDirectory() ? "DefaultImporter" : rel(a) === "package.json" ? "PackageManifestImporter" : a.endsWith(".cs") ? "MonoImporter" : a.endsWith(".asmdef") ? "AssemblyDefinitionImporter" : "?";
      expect(meta, rel(metaPath)).toContain(`\n${importer}:\n`);
      if (statSync(a).isDirectory()) expect(meta).toContain("folderAsset: yes");
    }
    expect(guids.size).toBe(assets.length);
    for (const m of metas) expect(existsSync(m.slice(0, -5)), `${rel(m)} orphelin`).toBe(true);
    expect(assets.filter((a) => !statSync(a).isDirectory()).map(rel).filter((p) => !/\.(cs|asmdef)$/.test(p))).toEqual(["package.json"]);
  });

  it("options : déclarées = lues = champs de l'importeur d'assets, documentées dans le README", () => {
    const declared = declaredOptions();
    const used = usedOptions();
    expect(new Set(declared).size).toBe(declared.length);
    expect([...used].filter((o) => !declared.includes(o))).toEqual([]);
    expect(declared.filter((o) => !used.has(o))).toEqual([]);
    expect(declared.length).toBeGreaterThanOrEqual(18);
    const fields = [...read(join(PKG, "Editor", "TlwScriptedImporter.cs")).matchAll(/\[TerraloomOption\("([^"]+)"\)/g)].map((m) => m[1] as string);
    expect([...fields].sort()).toEqual([...declared].sort());
    const readme = read(README);
    for (const o of declared) expect(readme, `option ${o}`).toContain(`\`${o}\``);
  });

  it("le README documente chaque code d'erreur et d'avertissement, l'installation et la calibration", () => {
    const readme = read(README);
    const codes = usedCodes();
    for (const code of ["package.missing_file", "package.bad_path", "package.bad_manifest", "package.unsupported_version", "package.bad_buffer", "png.invalid", "zip.invalid", "asset.lod_missing", "asset.proxy", "asset.collision_missing"])
      expect(codes.has(code), code).toBe(true);
    expect(codes.size).toBeGreaterThanOrEqual(25);
    for (const code of codes) expect(readme, `code ${code}`).toContain(`\`${code}\``);
    expect(readme).toContain("packages/exporters/scripts/calibration-world.ts");
    expect(readme).toContain("--target unity");
    expect(readme).toContain("com.terraloom.importer/package.json");
    expect(readme).toContain("?path=packages/exporters/importers/unity/com.terraloom.importer");
  });
});

// =====================================================================================
// 2. cœur C# : compilation et exécution
// =====================================================================================

interface CSharpToolchain {
  dotnet: string;
  csc: string;
  netstandard: string;
  runtime: string;
}

function versionKey(v: string): number[] {
  return v.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : -1));
}

function newestDir(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => /^\d+\.\d+\.\d+$/.test(n))
    .sort((a, b) => {
      const ka = versionKey(a), kb = versionKey(b);
      for (let i = 0; i < Math.max(ka.length, kb.length); i++) if ((ka[i] ?? 0) !== (kb[i] ?? 0)) return (kb[i] ?? 0) - (ka[i] ?? 0);
      return 0;
    })
    .map((n) => join(dir, n));
}

/**
 * Roslyn (csc.dll) + référence netstandard 2.1 + `dotnet` : variables TERRALOOM_CSC,
 * TERRALOOM_NETSTANDARD_REF, TERRALOOM_DOTNET ; sinon cache NuGet (NUGET_PACKAGES ou
 * ~/.nuget/packages) ; sinon SDK .NET (sdk/<v>/Roslyn/bincore, packs/NETStandard.Library.Ref).
 */
function findToolchain(): CSharpToolchain | null {
  const dotnet = process.env.TERRALOOM_DOTNET?.trim() || "dotnet";
  const probe = spawnSync(dotnet, ["--list-runtimes"], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  if (probe.status !== 0) return null;
  const runtimes = [...`${probe.stdout ?? ""}`.matchAll(/^Microsoft\.NETCore\.App (\d+\.\d+\.\d+)\S* \[(.+)\]$/gm)];
  if (runtimes.length === 0) return null;
  const newest = runtimes.map((m) => m[1] as string).sort((a, b) => versionKey(b)[0]! - versionKey(a)[0]! || versionKey(b)[1]! - versionKey(a)[1]!)[0] as string;
  const dotnetRoot = dirname(dirname(runtimes[0]?.[2] as string));
  const nuget = process.env.NUGET_PACKAGES?.trim() || join(homedir(), ".nuget", "packages");
  const cscCandidates = [
    process.env.TERRALOOM_CSC?.trim() ?? "",
    ...newestDir(join(nuget, "microsoft.net.compilers.toolset")).map((d) => join(d, "tasks", "netcore", "bincore", "csc.dll")),
    ...newestDir(join(dotnetRoot, "sdk")).map((d) => join(d, "Roslyn", "bincore", "csc.dll")),
  ].filter((p) => p && existsSync(p));
  const refCandidates = [
    process.env.TERRALOOM_NETSTANDARD_REF?.trim() ?? "",
    join(nuget, "netstandard.library.ref", "2.1.0", "ref", "netstandard2.1", "netstandard.dll"),
    join(dotnetRoot, "packs", "NETStandard.Library.Ref", "2.1.0", "ref", "netstandard2.1", "netstandard.dll"),
  ].filter((p) => p && existsSync(p));
  if (cscCandidates.length === 0 || refCandidates.length === 0) return null;
  return { dotnet, csc: cscCandidates[0] as string, netstandard: refCandidates[0] as string, runtime: newest };
}

const TOOLCHAIN = findToolchain();
const ENGINE = calibrationEngine();
if (!TOOLCHAIN) console.warn("[exporters] Roslyn / netstandard 2.1 / dotnet introuvables : cœur C# de l'importeur Unity NON compilé (voir importers/unity/README.md).");
if (!ENGINE) console.warn("[exporters] Python ≥ 3.10 introuvable : flèche de calibration non construite, plan d'import Unity IGNORÉ.");

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Programme `dotnet` en tâche de fond (asynchrone : le serveur HTTP du test doit pouvoir répondre). */
function runDotnet(args: string[], timeoutMs = 120_000): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn((TOOLCHAIN as CSharpToolchain).dotnet, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`dotnet n'a pas fini en ${timeoutMs} ms\n${stdout.slice(-2000)}\n${stderr.slice(-2000)}`));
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

interface Harness {
  dll: string;
  compile: RunResult;
}

/** Compile le cœur et le banc d'essai en un seul assemblage (la stratégie de contrôle d'application de Windows peut refuser une seconde DLL non signée). */
function compileHarness(work: string): Harness {
  const tc = TOOLCHAIN as CSharpToolchain;
  const out = join(work, "harness");
  mkdirSync(out, { recursive: true });
  const dll = join(out, "terraloom-unity-core-tests.dll");
  const sources = [...csFiles(CORE), ...listAll(TESTS).filter((f) => f.endsWith(".cs"))];
  const rsp = [
    "-nologo",
    "-nostdlib",
    "-langversion:9",
    "-warn:4",
    "-warnaserror+",
    "-deterministic",
    "-optimize+",
    "-target:exe",
    "-main:Terraloom.Importer.Tests.Harness",
    `"-r:${tc.netstandard}"`,
    `"-out:${dll}"`,
    ...sources.map((s) => `"${s}"`),
  ].join("\n");
  writeFileSync(join(out, "build.rsp"), rsp);
  // -noconfig hors du fichier de réponse (ignoré, avec avertissement, s'il y figure).
  const r = spawnSync(tc.dotnet, [tc.csc, "-noconfig", `@${join(out, "build.rsp")}`], { encoding: "utf8", timeout: 180_000, windowsHide: true });
  const major = tc.runtime.split(".")[0] as string;
  writeFileSync(
    dll.replace(/\.dll$/, ".runtimeconfig.json"),
    JSON.stringify({ runtimeOptions: { tfm: `net${major}.0`, framework: { name: "Microsoft.NETCore.App", version: `${major}.0.0` }, rollForward: "Major" } }),
  );
  return { dll, compile: { status: r.status, stdout: `${r.stdout ?? ""}`, stderr: `${r.stderr ?? ""}` } };
}

/**
 * Compilation unique (au chargement du module, pour décider des tests à exécuter), puis sonde
 * d'exécution : Smart App Control (Windows 11) peut refuser de charger une DLL non signée
 * fraîchement compilée (HRESULT 0x800711C7), selon un verdict propre à chaque binaire. Dans ce cas
 * l'exécution est ignorée avec un avertissement ; elle n'est jamais forcée (aucun contournement).
 */
const BUILD_DIR = TOOLCHAIN ? mkdtempSync(join(tmpdir(), "terraloom-unity-cs-")) : null;
const HARNESS: Harness | null = TOOLCHAIN && BUILD_DIR ? compileHarness(BUILD_DIR) : null;
const COMPILED = HARNESS?.compile.status === 0;
const BLOCKED_BY_POLICY = ((): boolean => {
  if (!COMPILED || !BUILD_DIR || !HARNESS) return false;
  writeFileSync(join(BUILD_DIR, "probe.json"), "{}");
  const r = spawnSync((TOOLCHAIN as CSharpToolchain).dotnet, [HARNESS.dll, "--selftest", join(BUILD_DIR, "probe.json"), "--out", join(BUILD_DIR, "probe-out.json")], { encoding: "utf8", timeout: 60_000, windowsHide: true });
  return r.status !== 0 && /0x800711C7/i.test(`${r.stderr ?? ""}${r.stdout ?? ""}`);
})();
const RUNNABLE = COMPILED && !BLOCKED_BY_POLICY;
if (BLOCKED_BY_POLICY)
  console.warn("[exporters] cœur C# de l'importeur Unity compilé, mais Windows (Smart App Control) refuse de charger la DLL de test (0x800711C7) : exécution IGNORÉE.");
afterAll(() => {
  if (BUILD_DIR) rmSync(BUILD_DIR, { recursive: true, force: true });
});

// ---------- forme des rapports du banc d'essai ----------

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
  gltfBaseColor: number[] | null;
  extremes: Extremes;
}
interface MeshDesc {
  name: string;
  vertices: number;
  triangles: number;
  hasNormals: boolean;
  hasUv: boolean;
  uvVRange: number[] | null;
  boundsMin: number[];
  boundsMax: number[];
  extremes: Extremes;
  subMeshes: SubMeshDesc[];
}
interface TextureDesc {
  uri: string;
  kind: string;
  linear: boolean;
  encoded: boolean;
  width: number;
  height: number;
  topLeft: number[];
  bottomLeft: number[];
  sha256: string;
}
interface Warning {
  code: string;
  message: string;
  path: string;
}
interface InstanceDesc {
  position: number[];
  rotation: number[];
  scale: number[];
  matrix: number[];
  worldSubMeshes: Array<{ slot: string; extremes: Extremes }>;
  tint?: number[];
  tintGroup?: number;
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
  boundsMin: number[];
  boundsMax: number[];
  groupTints: number[][] | null;
  maxTintError: number;
  instances: InstanceDesc[];
}
interface Report {
  ok: boolean;
  error: { code: string; message: string; path: string } | null;
  warnings: Warning[];
  meta: { world: { id: string; totalInstances: number }; format: string; options: Record<string, unknown>; source: string; timingsMs: Record<string, number> };
  fetch: { package: number; cache: number; downloaded: number; failed: number };
  terrain: { heightmapResolution: number; alphamapResolution: number; position: number[]; size: number[]; heights?: number[]; alphamap?: number[]; alphamapMaxSumError: number; layers: Array<{ material: string; tilingM: number; tileOffset: number }> };
  materials: Array<{ key: string; title: string; pbrClass: string; baseColor: number[]; roughness: number; metallic: number; tilingM: number; doubleSided: boolean; transparent: boolean; fromPalette: boolean; baseMap: TextureDesc | null; normalMap: TextureDesc | null; maskMap: TextureDesc | null; emissiveMap: TextureDesc | null }>;
  assets: Array<{ index: number; id: string; size: number; center: number[]; boundsMin: number[]; boundsMax: number[]; proxy: boolean; castShadows: boolean; collisionType: string; capsuleRadius: number; collisionMesh: { vertices: number; triangles: number; name: string } | null; lods: Array<{ level: number; minScreenHeight: number; materials: string[]; mesh: MeshDesc }> }>;
  batches: BatchDesc[];
  water: Array<{ id: string; kind: string; level: number; widthM: number; mesh: MeshDesc }>;
  roads: Array<{ id: string; from: string; to: string; roadClass: string; widthM: number; isBridge: boolean; material: string | null; points: number[][]; mesh: MeshDesc | null }>;
  lighting: {
    ev100: number;
    exposureNorm: number;
    sun: { forward: number[]; rotation: number[]; rotatedForward: number[]; classicIntensity: number; lux: number; kelvin: number; color: number[]; shadows: boolean };
    ambient: { luminance: number; sky: number[]; equator: number[]; ground: number[] };
    sky: { model: string; exposure: number; atmosphereThickness: number; sunSize: number };
    fog: { enabled: boolean; density: number; color: number[] };
    localLights: Array<{ type: string; position: number[]; rotation: number[]; forward: number[]; color: number[]; range: number; spotAngle: number; candela: number; lumens: number; classicIntensity: number; castShadows: boolean }>;
  };
  markers: Array<{ kind: string; id: string; title: string; detail: string | null; position: number[]; unityYawDeg: number; forward: number[]; radiusM: number }>;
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
  /** Échantillon (à la profondeur du fichier) du canal c du pixel (x, y). */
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

/** RVBA 8 bits attendu (règles du décodeur : 16 bits -> octet fort, < 8 bits -> v · 255 / (2^d − 1) arrondi par défaut). */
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

// ---------- GLB de synthèse (nœud transformé, symétrie) ----------

function makeGlb(json: Record<string, unknown>, bin: Uint8Array): Uint8Array {
  const pad = (b: Uint8Array, fill: number) => {
    const n = (4 - (b.length % 4)) % 4;
    return Uint8Array.from([...b, ...new Array<number>(n).fill(fill)]);
  };
  const j = pad(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const b = pad(bin, 0);
  const out = new Uint8Array(12 + 8 + j.length + 8 + b.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x46546c67, true);
  v.setUint32(4, 2, true);
  v.setUint32(8, out.length, true);
  v.setUint32(12, j.length, true);
  v.setUint32(16, 0x4e4f534a, true);
  out.set(j, 20);
  v.setUint32(20 + j.length, b.length, true);
  v.setUint32(24 + j.length, 0x004e4942, true);
  out.set(b, 28 + j.length);
  return out;
}

/** Un triangle (canonique) face vers +Z avec normales, dans un nœud transformé ; renvoie aussi ses sommets monde canoniques. */
function triangleGlb(node: Record<string, unknown>, extensionsRequired?: string[]): Uint8Array {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]); // sens trigonométrique vu de +Z
  const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const idx = new Uint16Array([0, 1, 2, 0]);
  const bin = new Uint8Array(36 + 36 + 8);
  bin.set(new Uint8Array(pos.buffer), 0);
  bin.set(new Uint8Array(nrm.buffer), 36);
  bin.set(new Uint8Array(idx.buffer), 72);
  return makeGlb(
    {
      asset: { version: "2.0" },
      ...(extensionsRequired ? { extensionsUsed: extensionsRequired, extensionsRequired } : {}),
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: "parent", ...node, children: [1] }, { name: "child", mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
      materials: [{ name: "paint.test", pbrMetallicRoughness: { baseColorFactor: [0.5, 0.25, 1, 1] } }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
        { bufferView: 1, componentType: 5126, count: 3, type: "VEC3" },
        { bufferView: 2, componentType: 5123, count: 3, type: "SCALAR" },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: 36 },
        { buffer: 0, byteOffset: 72, byteLength: 6 },
      ],
      buffers: [{ byteLength: bin.length }],
    },
    bin,
  );
}

// ---------- cas unitaires ----------

describe.skipIf(!TOOLCHAIN)("cœur C# de l'importeur Unity : compilation (C# 9, netstandard 2.1)", () => {
  it("le cœur et le banc d'essai compilent sans aucun avertissement (C# 9, netstandard 2.1, -warnaserror)", () => {
    const h = HARNESS as Harness;
    expect(h.compile.status, `${h.compile.stdout}\n${h.compile.stderr}`).toBe(0);
    expect(`${h.compile.stdout}${h.compile.stderr}`.trim()).toBe("");
    expect(existsSync(h.dll)).toBe(true);
  });
});

describe.skipIf(!RUNNABLE)("cœur C# de l'importeur Unity : cas unitaires", () => {
  let work: string;
  let harness: Harness;
  let results: Record<string, unknown[]>;
  const pngSpecs: Array<[string, PngSpec]> = [
    ["gris 1 bit", { width: 13, height: 5, colorType: 0, depth: 1, sample: (x, y) => (x + y) % 2 }],
    ["gris 2 bits", { width: 7, height: 4, colorType: 0, depth: 2, sample: (x, y) => (x * 3 + y) % 4 }],
    ["gris 4 bits + tRNS", { width: 9, height: 3, colorType: 0, depth: 4, trns: [0, 5], sample: (x, y) => (x + 2 * y) % 16 }],
    ["gris 8 bits", { width: 16, height: 16, colorType: 0, depth: 8, sample: (x, y) => (x * 16 + y) & 0xff }],
    ["gris 16 bits", { width: 5, height: 6, colorType: 0, depth: 16, sample: (x, y) => (x * 9001 + y * 257) & 0xffff }],
    ["RVB 8 bits + tRNS", { width: 10, height: 10, colorType: 2, depth: 8, trns: [0, 1, 0, 2, 0, 3], sample: (x, y, c) => (x === 3 && y === 3 ? [1, 2, 3][c] as number : (x * 25 + y * 7 + c * 50) & 0xff) }],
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
  const base = pngSpecs[11]?.[1] as PngSpec;
  const badPngs: Array<[string, Uint8Array]> = [
    ["CRC faux", makePng(base, (cs) => cs.map((c, i) => (i === cs.length - 2 ? Uint8Array.from(c.map((b, k) => (k === c.length - 1 ? b ^ 1 : b))) : c)))],
    ["IDAT tronqué", makePng(base, (cs) => cs.map((c, i) => (i === cs.length - 2 ? pngChunk("IDAT", c.subarray(8, c.length - 4 - 10)) : c)))],
    ["IHDR absent", makePng(base, (cs) => cs.slice(1))],
    ["filtre inconnu", makePng({ ...base, sample: base.sample }, (cs) => cs.map((c, i) => (i === cs.length - 2 ? pngChunk("IDAT", new Uint8Array(deflateSync(Uint8Array.from([7, ...new Array<number>(32 * 4).fill(0), ...new Array<number>(31 * 129).fill(0)])))) : c)))],
    ["indice de palette hors palette", makePng({ width: 2, height: 1, colorType: 3, depth: 8, palette: [[1, 2, 3]], sample: (x) => x * 5 })],
    ["IEND absent", makePng(base, (cs) => cs.slice(0, -1))],
    ["pas un PNG", new TextEncoder().encode("ceci n'est pas une image")],
  ];

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), "terraloom-unity-core-"));
    harness = HARNESS as Harness;
    const files = (name: string, data: Uint8Array) => {
      const p = join(work, name);
      writeFileSync(p, data);
      return p;
    };
    const zipEntries = [{ path: "world.json", data: new TextEncoder().encode('{"a":1}') }, { path: "assets/x/lod0.glb", data: Uint8Array.from({ length: 4000 }, (_, i) => (i * 7919) % 251) }, { path: "terrain/splat_0.png", data: makePng(base) }];
    const goodZip = createZip(zipEntries);
    const patched = (mutate: (z: Uint8Array, view: DataView, cd: number) => void) => {
      const z = goodZip.slice();
      const view = new DataView(z.buffer);
      const eocd = z.length - 22;
      mutate(z, view, view.getUint32(eocd + 16, true));
      return z;
    };
    const cases = {
      paths: ["a/b.bin", "terrain/height.r16", "", "/abs", "../x", "a/../b", "a//b", "a\\b", "C:/x", "a/b.", "a/b ", "a\u0000b", "x".repeat(1025), "./a", "a/./b", "é/ü.png", "a:b", "a*b", "a|b", "a/b\u007f", "dossier/"],
      urls: ["http://x", "https://a/b", "file:///c/d", "C:/x", "c:\\x", "ab:c", "a:b", "1a:b", "assets/x.glb", "data:abc", "x+y.z-w:q", ":x", ""],
      extensions: ["a/b.GLB", "a/b.png?x=1", "a/b.tar.gz", "a/.hidden", "a/b.", "a/b", "a.b/c", "x.abcdefghi", "x.ab_c", "x.png#frag", "https://h/p/lod0.glb?v=2"],
      slugs: ["ab", "a", "veg.tree.oak_a", "a..b", "-ab", "ab-", "AB", "a b", "a".repeat(96), "a".repeat(97), "é1", "a.b-c_d"],
      json: [
        '{"a":[1,2.5,-3e-2,true,false,null,"é\\u00e9\\ud83d\\ude00\\n"],"b":{}}',
        "[]",
        "0",
        ' {"k" : 1 } ',
        "1e300",
        "[[[[1]]]]",
        '"\\/\\b\\f\\t"',
        '{"a":1,"a":2}',
        "[1,]",
        "{a:1}",
        "NaN",
        "01",
        "1.",
        '"\u0001"',
        '"\\ud800"',
        "",
        "true false",
        "[".repeat(300) + "]".repeat(300),
        "1e400",
        '"\\x"',
        "{'a':1}",
        "-",
        "+1",
      ],
      pngs: [...pngSpecs.map(([n, s]) => files(`png-${n.replace(/\W+/g, "_")}.png`, makePng(s))), ...badPngs.map(([n, b]) => files(`bad-${n.replace(/\W+/g, "_")}.png`, b))],
      zips: [
        files("good.zip", goodZip),
        files("crc.zip", patched((z) => (z[30 + "world.json".length] = (z[30 + "world.json".length] as number) ^ 0xff))),
        files("encrypted.zip", patched((_z, v, cd) => v.setUint16(cd + 8, v.getUint16(cd + 8, true) | 1, true))),
        files("method.zip", patched((_z, v, cd) => v.setUint16(cd + 10, 12, true))),
        files("zip64.zip", patched((z, v) => {
          v.setUint16(z.length - 22 + 8, 0xffff, true);
          v.setUint16(z.length - 22 + 10, 0xffff, true);
        })),
        files("truncated.zip", goodZip.subarray(0, goodZip.length - 10)),
        files("duplicate.zip", zipSync({ "a.txt": new Uint8Array([1]), "A.txt": new Uint8Array([2]) })),
        files("slip.zip", zipSync({ "../evil.txt": new Uint8Array([1]) })),
        files("junk.zip", new TextEncoder().encode("PK\u0003\u0004 pas vraiment")),
      ],
      glbs: [
        files("scaled.glb", triangleGlb({ translation: [1, 2, 3], scale: [2, 3, 4] })),
        files("mirrored.glb", triangleGlb({ scale: [-1, 1, 1] })),
        files("rotated.glb", triangleGlb({ rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] })),
        files("matrix.glb", triangleGlb({ matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1] })),
        files("draco.glb", triangleGlb({}, ["KHR_draco_mesh_compression"])),
        files("short.glb", triangleGlb({}).subarray(0, 40)),
      ],
      triangulate: [
        [[0, 0], [4, 0], [4, 4], [0, 4]],
        [[0, 0], [0, 4], [4, 4], [4, 0]],
        [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]],
        [[0, 0], [4, 4], [4, 0], [0, 4]],
        [[0, 0], [1, 0], [2, 0]],
        [[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]],
      ],
      tints: [
        { tints: [255, 128, 0, 255], max: 8 },
        { tints: Array.from({ length: 10 }, (_, i) => [200 + i * 5, 100 + ((i * 37) % 50), 50, 255]).flat(), max: 4 },
        { tints: [10, 20, 30, 40, 10, 20, 30, 40], max: 8 },
        { tints: [1, 2, 3, 4], max: 0 },
      ],
      lookRotation: [[0, 0, 1], [1, 0, 0], [0, -1, 0], [-0.8660254, -0.5, 0], [0.3, 0.9, -0.2]],
      trs: [[1, 2, 3, 0, 0, 0, 1, 1, 2, 3], [-12, 0, 12, ...quatFromYawDeg(90), 1, 2, 1], [0, 0, 0, 0.2, 0.4, 0.1, 0.8, 2, 2, 2], [5, 5, 5, 0, 0, 0, 0, 1, 1, 1]],
      heights: [
        { q: [0, 1, 2, 3, 4, 5, 6, 7, 8], resolution: 3, target: 3 },
        { q: [0, 65535, 0, 32768, 0, 65535, 100, 200, 300], resolution: 3, target: 5 },
      ],
      resolutions: [3, 33, 34, 65, 129, 513, 4097, 5000, 16, 32, 100],
      candela: [{ lumens: 800, type: "point" }, { lumens: 1500, type: "spot", angle: 40 }, { lumens: 100, type: "spot", angle: 179 }],
      srgb: [0, 0.001, 0.0031308, 0.18, 0.5, 1],
      tileOffset: [[64, 4], [100, 3], [10, 7], [1024, 12.5]],
      options: [{ "lod/biais": 2, "instances/mode": "objets" }, { inconnue: 1 }, { "instances/mode": "rapide" }, { "terrain/resolution_melange": 1.5 }, { "lod/biais": "x" }, { "telechargement/delai_s": 0 }],
    };
    writeFileSync(join(work, "cases.json"), JSON.stringify(cases));
    const run = spawnSync(TOOLCHAIN!.dotnet, [harness.dll, "--selftest", join(work, "cases.json"), "--out", join(work, "results.json")], { encoding: "utf8", timeout: 120_000, windowsHide: true });
    if (run.status !== 0) throw new Error(`banc d'essai en échec (${run.status})\n${run.stdout}\n${run.stderr}`);
    results = JSON.parse(read(join(work, "results.json"))) as Record<string, unknown[]>;
  }, 300_000);

  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it("chemins, URL, extensions et slugs : mêmes réponses que les règles TypeScript et Zod", () => {
    const r = results;
    expect(r.paths).toEqual((r.paths as unknown[]).map((_, i) => unsafePathReason(["a/b.bin", "terrain/height.r16", "", "/abs", "../x", "a/../b", "a//b", "a\\b", "C:/x", "a/b.", "a/b ", "a\u0000b", "x".repeat(1025), "./a", "a/./b", "é/ü.png", "a:b", "a*b", "a|b", "a/b\u007f", "dossier/"][i] as string)));
    expect(r.urls).toEqual(["http://x", "https://a/b", "file:///c/d", "C:/x", "c:\\x", "ab:c", "a:b", "1a:b", "assets/x.glb", "data:abc", "x+y.z-w:q", ":x", ""].map(isAbsoluteUrl));
    expect(r.extensions).toEqual(["a/b.GLB", "a/b.png?x=1", "a/b.tar.gz", "a/.hidden", "a/b.", "a/b", "a.b/c", "x.abcdefghi", "x.ab_c", "x.png#frag", "https://h/p/lod0.glb?v=2"].map(uriExtension));
    expect(r.slugs).toEqual(["ab", "a", "veg.tree.oak_a", "a..b", "-ab", "ab-", "AB", "a b", "a".repeat(96), "a".repeat(97), "é1", "a.b-c_d"].map((s) => SlugSchema.safeParse(s).success));
  });

  it("JSON strict : documents valides relus à l'identique ; clé en double, virgule finale, NaN, zéros de tête, contrôle, substitut isolé, 300 niveaux refusés", () => {
    const docs = results.json as Array<{ ok: boolean; value?: unknown; message?: string }>;
    const valid = ['{"a":[1,2.5,-3e-2,true,false,null,"é\\u00e9\\ud83d\\ude00\\n"],"b":{}}', "[]", "0", ' {"k" : 1 } ', "1e300", "[[[[1]]]]", '"\\/\\b\\f\\t"'];
    valid.forEach((text, i) => {
      expect(docs[i]?.ok, text).toBe(true);
      expect(docs[i]?.value).toEqual(JSON.parse(text));
    });
    for (let i = valid.length; i < docs.length; i++) {
      expect(docs[i]?.ok, `document ${i}`).toBe(false);
      expect((docs[i]?.message ?? "").length).toBeGreaterThan(5);
    }
    expect(docs[valid.length]?.message).toContain("clé en double");
  });

  it("PNG : décodage au pixel près (1 à 16 bits, gris, RVB, palette, alpha, tRNS, cinq filtres, Adam7), fichiers corrompus refusés (png.invalid)", () => {
    const pngs = results.pngs as Array<{ ok: boolean; width?: number; height?: number; sha256?: string; code?: string }>;
    pngSpecs.forEach(([name, spec], i) => {
      const r = pngs[i] as (typeof pngs)[number];
      expect(r.ok, `${name} : ${JSON.stringify(r)}`).toBe(true);
      expect([r.width, r.height], name).toEqual([spec.width, spec.height]);
      expect(r.sha256, name).toBe(sha256(expectedRgba(spec)));
    });
    badPngs.forEach(([name], k) => {
      const r = pngs[pngSpecs.length + k] as (typeof pngs)[number];
      expect(r.ok, name).toBe(false);
      expect(r.code, name).toBe("png.invalid");
    });
  });

  it("zip : archive de l'exporteur relue (contenus identiques) ; CRC, chiffrement, méthode, ZIP64, troncature, doublon, zip slip refusés", () => {
    const zips = results.zips as Array<{ ok: boolean; entries?: Array<{ name: string; sha256: string }>; code?: string; message?: string }>;
    expect(zips[0]?.ok).toBe(true);
    expect(zips[0]?.entries?.map((e) => e.name)).toEqual(["world.json", "assets/x/lod0.glb", "terrain/splat_0.png"]);
    const expected = [new TextEncoder().encode('{"a":1}'), Uint8Array.from({ length: 4000 }, (_, i) => (i * 7919) % 251), makePng(pngSpecs[11]?.[1] as PngSpec)];
    expect(zips[0]?.entries?.map((e) => e.sha256)).toEqual(expected.map(sha256));
    const codes = zips.slice(1).map((z) => [z.ok, z.code]);
    expect(codes).toEqual([[false, "zip.invalid"], [false, "zip.invalid"], [false, "zip.invalid"], [false, "zip.invalid"], [false, "zip.invalid"], [false, "package.bad_path"], [false, "package.bad_path"], [false, "zip.invalid"]]);
    expect(zips[1]?.message).toContain("CRC-32");
    expect(zips[2]?.message).toContain("chiffré");
    expect(zips[4]?.message).toContain("ZIP64");
  });

  it("GLB : transformations de nœud (TRS, matrice, symétrie) appliquées, z -> −z, faces dans le sens de Unity ; extension requise et fichier tronqué refusés", () => {
    const glbs = results.glbs as Array<{ ok: boolean; mesh?: MeshDesc; message?: string }>;
    // Sommets monde canoniques attendus de chaque cas, puis symétrie z -> −z.
    const tri = [[0, 0, 0], [1, 0, 0], [0, 1, 0]] as Vec3[];
    const cases: Array<(p: Vec3) => Vec3> = [
      (p) => [1 + 2 * p[0], 2 + 3 * p[1], 3 + 4 * p[2]],
      (p) => [-p[0], p[1], p[2]],
      (p) => rotate([0, Math.SQRT1_2, 0, Math.SQRT1_2], p),
      (p) => [p[0] + 5, p[1] + 6, p[2] + 7],
    ];
    cases.forEach((world, i) => {
      const r = glbs[i] as (typeof glbs)[number];
      expect(r.ok, r.message).toBe(true);
      const m = r.mesh as MeshDesc;
      expect([m.vertices, m.triangles, m.subMeshes.length]).toEqual([3, 1, 1]);
      expect(m.subMeshes[0]?.slot).toBe("paint.test");
      closeVec(m.subMeshes[0]?.gltfBaseColor as number[], [0.5, 0.25, 1, 1], 6);
      // Normales transformées (inverse transposée) puis symétrisées : la face avant (règle de Unity) les suit.
      expect(m.subMeshes[0]?.frontAgreement, `cas ${i}`).toBe(1);
      const pts = tri.map((p) => mirror(world(p)));
      const lo = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p[k] as number)));
      const hi = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k] as number)));
      closeVec(m.boundsMin, lo, 5, `cas ${i} min`);
      closeVec(m.boundsMax, hi, 5, `cas ${i} max`);
    });
    expect(glbs[4]?.ok).toBe(false);
    expect(glbs[4]?.message).toContain("KHR_draco_mesh_compression");
    expect(glbs[5]?.ok).toBe(false);
  });

  it("triangulation, teintes, rotations, matrices, hauteurs, résolutions, candelas, sRGB, décalages de répétition, options", () => {
    const area = (poly: number[][], idx: number[]) => {
      let s = 0;
      for (let t = 0; t < idx.length; t += 3) {
        const [a, b, c] = [poly[idx[t] as number], poly[idx[t + 1] as number], poly[idx[t + 2] as number]] as [number[], number[], number[]];
        s += Math.abs(((b[0] as number) - (a[0] as number)) * ((c[1] as number) - (a[1] as number)) - ((b[1] as number) - (a[1] as number)) * ((c[0] as number) - (a[0] as number))) / 2;
      }
      return s;
    };
    const tri = results.triangulate as Array<number[] | null>;
    expect(tri[0]?.length).toBe(6);
    expect(area([[0, 0], [4, 0], [4, 4], [0, 4]], tri[0] as number[])).toBeCloseTo(16, 9);
    expect(area([[0, 0], [0, 4], [4, 4], [4, 0]], tri[1] as number[])).toBeCloseTo(16, 9);
    expect(tri[2]?.length).toBe(12);
    expect(area([[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]], tri[2] as number[])).toBeCloseTo(20, 9);
    expect(tri[3]).toBeNull();
    expect(tri[4]).toBeNull();
    expect(tri[5]?.length).toBe(6);

    const tints = results.tints as Array<{ groups: number[][]; assignment: number[]; maxError: number }>;
    closeVec(tints[0]?.groups[0] as number[], [1, 128 / 255, 0, 1], 6);
    expect(tints[0]?.maxError).toBe(0);
    expect(tints[1]?.groups).toHaveLength(4);
    const t1 = Array.from({ length: 10 }, (_, i) => [200 + i * 5, 100 + ((i * 37) % 50), 50, 255]);
    let err = 0;
    t1.forEach((t, i) => t.forEach((v, c) => (err = Math.max(err, Math.abs(v / 255 - (tints[1]?.groups[tints[1]?.assignment[i] as number]?.[c] as number))))));
    expect(tints[1]?.maxError).toBeCloseTo(err, 6);
    expect(err).toBeLessThan(0.1);
    expect(tints[2]).toEqual({ groups: [[10 / 255, 20 / 255, 30 / 255, 40 / 255].map((v) => Math.fround(v))], assignment: [0, 0], maxError: 0 });
    expect(tints[3]).toEqual({ groups: [], assignment: [], maxError: 0 });

    const looks = results.lookRotation as Array<{ rotation: number[]; forward: number[]; up: number[] }>;
    [[0, 0, 1], [1, 0, 0], [0, -1, 0], [-0.8660254, -0.5, 0], [0.3, 0.9, -0.2]].forEach((f, i) => {
      const n = Math.hypot(...f);
      closeVec(looks[i]?.forward as number[], f.map((v) => v / n), 5, `avant ${i}`);
      const up = looks[i]?.up as number[];
      expect(Math.abs(up.reduce((s, v, k) => s + v * (f[k] as number) / n, 0))).toBeLessThan(1e-5);
      expect(Math.hypot(...(looks[i]?.rotation as number[]))).toBeCloseTo(1, 6);
    });
    // Sans inclinaison : « haut » de Unity conservé au plus près (caméra et lumières droites).
    expect(looks[0]?.up[1]).toBeCloseTo(1, 6);

    const trs = results.trs as Array<{ position: number[]; rotation: number[]; matrix: number[] }>;
    [[1, 2, 3, 0, 0, 0, 1, 1, 2, 3], [-12, 0, 12, ...quatFromYawDeg(90), 1, 2, 1], [0, 0, 0, 0.2, 0.4, 0.1, 0.8, 2, 2, 2], [5, 5, 5, 0, 0, 0, 0, 1, 1, 1]].forEach((t, i) => {
      closeVec(trs[i]?.position as number[], mirror(t.slice(0, 3)), 6);
      const q = t.slice(3, 7);
      const canonical = Math.hypot(...q) > 0 ? trsMatrix(t.slice(0, 3), q, t.slice(7)) : trsMatrix(t.slice(0, 3), [0, 0, 0, 1], t.slice(7));
      closeVec(trs[i]?.matrix as number[], unityMatrix(canonical), 5, `matrice ${i}`);
    });

    const heights = results.heights as number[][];
    // 3² sans rééchantillonnage : ligne y de Unity = ligne (2 − y) du paquet (le Nord en haut de la grille Unity).
    expect(heights[0]).toEqual([6, 7, 8, 3, 4, 5, 0, 1, 2].map((q) => Math.fround(q / 65535)));
    const q2 = [0, 65535, 0, 32768, 0, 65535, 100, 200, 300];
    const bil = (col: number, row: number) => {
      const c0 = Math.min(Math.floor(col), 1), r0 = Math.min(Math.floor(row), 1), fc = col - c0, fr = row - r0;
      const at = (r: number, c: number) => q2[r * 3 + c] as number;
      return ((at(r0, c0) * (1 - fc) + at(r0, c0 + 1) * fc) * (1 - fr) + (at(r0 + 1, c0) * (1 - fc) + at(r0 + 1, c0 + 1) * fc) * fr) / 65535;
    };
    const expected5 = Array.from({ length: 25 }, (_, i) => bil((i % 5) * 0.5, 2 - Math.floor(i / 5) * 0.5));
    closeVec(heights[1] as number[], expected5, 6);

    expect(results.resolutions).toEqual([
      { valid: false, heightmap: 33, alphamap: 16 },
      { valid: true, heightmap: 33, alphamap: 64 },
      { valid: false, heightmap: 65, alphamap: 64 },
      { valid: true, heightmap: 65, alphamap: 128 },
      { valid: true, heightmap: 129, alphamap: 256 },
      { valid: true, heightmap: 513, alphamap: 1024 },
      { valid: true, heightmap: 4097, alphamap: 4096 },
      { valid: false, heightmap: 4097, alphamap: 4096 },
      { valid: false, heightmap: 33, alphamap: 16 },
      { valid: false, heightmap: 33, alphamap: 32 },
      { valid: false, heightmap: 129, alphamap: 128 },
    ]);
    const cd = results.candela as number[];
    expect(cd[0]).toBeCloseTo(800 / (4 * Math.PI), 9);
    expect(cd[1]).toBeCloseTo(1500 / (2 * Math.PI * (1 - Math.cos((20 * Math.PI) / 180))), 9);
    expect(cd[2]).toBeCloseTo(100 / (2 * Math.PI * (1 - Math.cos((89.5 * Math.PI) / 180))), 9);
    closeVec(results.srgb as number[], [0, 0.001, 0.0031308, 0.18, 0.5, 1].map(srgb), 12);
    closeVec(results.tileOffset as number[], [[64, 4], [100, 3], [10, 7], [1024, 12.5]].map(([s, t]) => ((((-(s as number) / 2) % (t as number)) + (t as number)) % (t as number))), 12);

    const opts = results.options as Array<{ effective: Record<string, unknown>; warnings: Warning[] }>;
    expect(opts[0]?.effective["lod/biais"]).toBe(2);
    expect(opts[0]?.effective["instances/mode"]).toBe("objets");
    expect(opts[0]?.warnings).toEqual([]);
    expect(opts.slice(1).map((o) => o.warnings.map((w) => w.code))).toEqual([["option.unknown"], ["option.invalid"], ["option.invalid"], ["option.invalid"], ["option.invalid"]]);
    expect(opts[2]?.effective["instances/mode"]).toBe("instancie");
    expect(Object.keys(opts[0]?.effective ?? {})).toEqual(declaredOptions());
  });
});

// =====================================================================================
// 3. plan d'import du monde de calibration
// =====================================================================================

describe.skipIf(!RUNNABLE || !ENGINE)("cœur C# de l'importeur Unity : plan d'import du monde de calibration", () => {
  let work: string;
  let harness: Harness;
  let arrow: CalibrationArrow;
  let world: WrittenCalibrationWorld;
  let folder: Report;
  let archive: Report;

  async function importReport(pkg: string, options: Record<string, unknown> = {}, cache?: string): Promise<Report> {
    const out = join(work, `report-${Math.random().toString(36).slice(2)}.json`);
    const args = [harness.dll, "--package", pkg, "--out", out, "--options", JSON.stringify(options), "--cache", cache ?? join(work, "cache-default")];
    const run = await runDotnet(args);
    if (run.status !== 0 || !existsSync(out)) throw new Error(`banc d'essai en échec (${run.status})\n${run.stdout.slice(-3000)}\n${run.stderr.slice(-3000)}`);
    return JSON.parse(read(out)) as Report;
  }

  const batchOf = (r: Report, inst: CalibrationInstance) => {
    const all = r.batches.flatMap((b) => b.instances.map((i, k) => ({ b, i, k })));
    const idx = CALIBRATION_WORLD_EXPECTED.instances.indexOf(inst);
    return all[idx] as (typeof all)[number];
  };

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), "terraloom-unity-plan-"));
    harness = HARNESS as Harness;
    arrow = await buildCalibrationArrow(ENGINE);
    world = await writeCalibrationWorld({ outDir: join(work, "out"), arrow, target: "unity" });
    folder = await importReport(world.folder);
    archive = await importReport(world.tlw);
  }, 600_000);

  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it("dossier et archive .tlw : importés sans erreur ni avertissement, plans identiques", () => {
    for (const r of [folder, archive]) {
      expect(r.ok, JSON.stringify(r.error)).toBe(true);
      expect(r.warnings).toEqual([]);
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

  it("terrain : hauteurs du R16 recopiées ligne par ligne, Nord en haut de la grille Unity, colline au nord-est", () => {
    const t = folder.terrain;
    const n = CALIBRATION_WORLD.resolution;
    expect(t.heightmapResolution).toBe(n);
    expect(t.alphamapResolution).toBe(CALIBRATION_WORLD.splatResolution);
    const m = world.manifest.terrain;
    closeVec(t.position, [-CALIBRATION_WORLD.sizeM / 2, m.minHeightM, -CALIBRATION_WORLD.sizeM / 2], 6);
    closeVec(t.size, [CALIBRATION_WORLD.sizeM, m.maxHeightM - m.minHeightM, CALIBRATION_WORLD.sizeM], 5);
    const r16 = world.files.find((f) => f.path === m.heightmap.uri) as ExportedFile;
    const view = new DataView(r16.data.buffer, r16.data.byteOffset, r16.data.byteLength);
    const heights = t.heights as number[];
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) expect(heights[y * n + x]).toBe(Math.fround(view.getUint16(((n - 1 - y) * n + x) * 2, true) / 65535));
    // Sommet (16, 6, −16) canonique = (16, 6, 16) Unity : x = 24, y = 24 ; le Sud-Ouest est plat.
    expect(heights[24 * n + 24]).toBeCloseTo(1, 4);
    expect(heights[8 * n + 24]).toBe(0);
    expect(heights[24 * n + 8]).toBe(0);
    const step = CALIBRATION_WORLD.sizeM / (n - 1);
    const top = heights.indexOf(Math.max(...heights));
    closeVec(mirror(CALIBRATION_WORLD_EXPECTED.hillTop).filter((_, k) => k !== 1), [-32 + (top % n) * step, -32 + Math.floor(top / n) * step], 6);
  });

  it("terrain : alphamap Unity (centre des texels sur les bords) rééchantillonnée depuis les cellules du paquet, somme 1, quarts aux bonnes couleurs", () => {
    const t = folder.terrain;
    const M = t.alphamapResolution;
    const L = 5;
    const S = CALIBRATION_WORLD.sizeM;
    const N = CALIBRATION_WORLD.splatResolution;
    const a = t.alphamap as number[];
    expect(t.alphamapMaxSumError).toBeLessThan(1e-6);
    // Référence indépendante : poids du paquet (cellules) interpolés au centre de chaque texel Unity.
    const w = (col: number, row: number, k: number) => {
      const c = Math.min(Math.max(col, 0), N - 1), r = Math.min(Math.max(row, 0), N - 1);
      const x = -S / 2 + ((c + 0.5) / N) * S, z = -S / 2 + ((r + 0.5) / N) * S;
      return calibrationLayerAt(x, z) === k ? 1 : 0;
    };
    let checked = 0;
    for (let y = 0; y < M; y++)
      for (let x = 0; x < M; x++) {
        const u = x / (M - 1), v = y / (M - 1);
        const col = u * N - 0.5, row = (1 - v) * N - 0.5;
        const c0 = Math.min(Math.floor(Math.max(col, 0)), N - 2), r0 = Math.min(Math.floor(Math.max(row, 0)), N - 2);
        const fc = Math.min(Math.max(col, 0), N - 1) - c0, fr = Math.min(Math.max(row, 0), N - 1) - r0;
        for (let k = 0; k < L; k++) {
          const ref = (w(c0, r0, k) * (1 - fc) + w(c0 + 1, r0, k) * fc) * (1 - fr) + (w(c0, r0 + 1, k) * (1 - fc) + w(c0 + 1, r0 + 1, k) * fc) * fr;
          expect(a[(y * M + x) * L + k] as number).toBeCloseTo(ref, 6);
        }
        // Loin des frontières (> 1 cellule), la couche dominante vaut 1 et c'est celle du contrat au même endroit.
        const xc = -S / 2 + u * S, zc = S / 2 - v * S;
        if (Math.abs(xc) > (2 * S) / N && Math.abs(zc) > (2 * S) / N) {
          expect(a[(y * M + x) * L + calibrationLayerAt(xc, zc)]).toBeCloseTo(1, 6);
          checked++;
        }
      }
    expect(checked).toBeGreaterThan(M * M * 0.6);
    for (const q of Object.values(CALIBRATION_WORLD_EXPECTED.quadrants)) {
      const [x, , z] = mirror([q.center[0], 0, q.center[1]]);
      const px = Math.round(((x + S / 2) / S) * (M - 1)), py = Math.round(((z + S / 2) / S) * (M - 1));
      expect(a[(py * M + px) * L + q.layer]).toBeCloseTo(1, 6);
    }
    expect(t.layers.map((l) => l.material)).toEqual(world.manifest.terrain.layers.map((l) => l.materialId));
    expect(t.layers.map((l) => l.tilingM)).toEqual(world.manifest.terrain.layers.map((l) => l.tilingM));
    // 64 m / 2 = 32 m, multiple de 4 m : la répétition commence au bord de la carte.
    expect(t.layers.map((l) => l.tileOffset)).toEqual([0, 0, 0, 0, 0]);
  });

  it("matériaux : couleurs de secours linéaires de la palette, damier texturé (carré rouge en haut à gauche de l'image), normale opaque, ORM converti en masque Unity", () => {
    const byKey = new Map(folder.materials.map((m) => [m.key, m]));
    for (const d of world.manifest.materials) {
      const m = byKey.get(d.id);
      if (!m) continue;
      expect(m.fromPalette).toBe(true);
      expect(m.pbrClass).toBe(d.pbrClass);
      expect(m.tilingM).toBeCloseTo(d.tilingM, 6);
      if (d.maps.baseColor) closeVec(m.baseColor, [1, 1, 1], 6);
      else closeVec(m.baseColor, d.fallback.baseColor, 6);
      if (!d.maps.orm) {
        expect(m.roughness).toBeCloseTo(d.fallback.roughness, 6);
        expect(m.metallic).toBeCloseTo(d.fallback.metallic, 6);
      }
    }
    // Chaque emplacement est lié : aucun matériau de repli du GLB ; seul l'eau vient de l'importeur.
    expect(folder.materials.filter((m) => !m.fromPalette).map((m) => m.key)).toEqual(["terraloom.water"]);
    expect(byKey.get("terraloom.water")).toMatchObject({ transparent: true, baseMap: null });
    for (const id of [CALIBRATION_MATERIAL_IDS.arrowNorth, CALIBRATION_MATERIAL_IDS.arrowEast, CALIBRATION_MATERIAL_IDS.arrowUp, CALIBRATION_MATERIAL_IDS.marker, CALIBRATION_MATERIAL_IDS.road])
      expect(byKey.has(id), id).toBe(true);
    const g = byKey.get(CALIBRATION_MATERIAL_IDS.groundBase) as Report["materials"][number];
    const n = CALIBRATION_WORLD.textureSizePx;
    expect(g.baseMap).toMatchObject({ kind: "Color", linear: false, encoded: false, width: n, height: n, topLeft: [220, 20, 20, 255], bottomLeft: [110, 110, 110, 255] });
    expect(g.normalMap).toMatchObject({ kind: "Normal", linear: true, topLeft: [128, 128, 255, 255] });
    // ORM (occlusion 1, rugosité 0,8, métal 0) -> masque (métal 0, occlusion 1, hauteur 0,5, lissé 0,2).
    expect(g.maskMap).toMatchObject({ kind: "Mask", linear: true, topLeft: [0, 255, 128, 51] });
    expect(g.emissiveMap).toBeNull();
  });

  it("flèche : GLB converti (z -> −z), pointe rouge au Nord (+Z), bras vert à l'Est, mât bleu en haut, faces dans le sens de Unity, quatre LOD", () => {
    const a = folder.assets.find((x) => x.id === CALIBRATION_ARROW_ID) as Report["assets"][number];
    expect(a.proxy).toBe(false);
    expect(a.lods.map((l) => l.level)).toEqual(arrow.manifest.lods.map((l) => l.level));
    expect(a.lods.map((l) => l.minScreenHeight)).toEqual(arrow.manifest.lods.map((l) => l.minScreenHeight));
    const b = arrow.manifest.bounds;
    closeVec(a.boundsMin, [b.min[0], b.min[1], -b.max[2]], 5);
    closeVec(a.boundsMax, [b.max[0], b.max[1], -b.min[2]], 5);
    expect(a.size).toBeCloseTo(Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]), 5);
    for (const lod of a.lods) {
      const mesh = lod.mesh;
      expect(mesh.subMeshes.map((s) => s.slot)).toEqual([...CALIBRATION_EXPECTED.materials]);
      expect(lod.materials).toEqual([CALIBRATION_MATERIAL_IDS.arrowNorth, CALIBRATION_MATERIAL_IDS.arrowEast, CALIBRATION_MATERIAL_IDS.arrowUp]);
      expect(mesh.triangles).toBe(arrow.manifest.lods.find((l) => l.level === lod.level)?.triangles);
      // Chaque triangle a sa face avant (règle de Unity) du côté de ses normales converties.
      for (const s of mesh.subMeshes) expect(s.frontAgreement, `LOD ${lod.level} ${s.slot}`).toBe(1);
      expect(mesh.hasUv).toBe(true);
    }
    const lod0 = a.lods[0]?.mesh as MeshDesc;
    const north = lod0.subMeshes.find((s) => s.slot === CALIBRATION_MATERIALS.north) as SubMeshDesc;
    const east = lod0.subMeshes.find((s) => s.slot === CALIBRATION_MATERIALS.east) as SubMeshDesc;
    const up = lod0.subMeshes.find((s) => s.slot === CALIBRATION_MATERIALS.up) as SubMeshDesc;
    closeVec(north.extremes.north, mirror(CALIBRATION_EXPECTED.northTip), 4);
    expect(east.extremes.east[0]).toBeCloseTo(CALIBRATION_EXPECTED.eastTip[0], 4);
    expect(up.extremes.top[1]).toBeCloseTo(CALIBRATION_EXPECTED.mastTop[1], 4);
    // La pointe est LE point le plus au Nord de tout l'asset, le bras vert le plus à l'Est.
    closeVec(lod0.extremes.north, mirror(CALIBRATION_EXPECTED.northTip), 4);
    expect(lod0.extremes.east[0]).toBeCloseTo(CALIBRATION_EXPECTED.eastTip[0], 4);
    // UV en mètres (C9), V inversé à la lecture : étendue finie de l'ordre de la taille de l'asset.
    const [vMin, vMax] = lod0.uvVRange as [number, number];
    expect(Number.isFinite(vMin) && Number.isFinite(vMax) && vMax - vMin > 0 && vMax - vMin < 3 * a.size).toBe(true);
    expect(a.collisionType).toBe(arrow.manifest.collision.type);
    if (arrow.manifest.collision.type === "convex" || arrow.manifest.collision.type === "trimesh") expect(a.collisionMesh?.triangles).toBeGreaterThan(0);
  });

  it("instances : matrices de Unity = F · (T·R·S) · F au flottant près ; pointes de chaque flèche à leur place monde (A, A', B, C, D)", () => {
    for (const inst of CALIBRATION_WORLD_EXPECTED.instances) {
      const { b, i } = batchOf(folder, inst);
      expect(b.asset).toBe(inst.assetId);
      closeVec(i.position, mirror(inst.position), 6);
      const q = quatFromYawDeg(inst.yawDeg);
      closeVec(i.rotation, [-q[0], -q[1], q[2], q[3]], 6);
      closeVec(i.scale, inst.scale, 6);
      closeVec(i.matrix, unityMatrix(trsMatrix(inst.position, q, inst.scale)), 5, inst.name);
    }
    for (const inst of Object.values(CALIBRATION_WORLD_EXPECTED.arrows)) {
      const { i } = batchOf(folder, inst);
      closeVec(applyMatrix(i.matrix, mirror(CALIBRATION_EXPECTED.northTip)), mirror(instancePoint(inst, CALIBRATION_EXPECTED.northTip)), 4, `${inst.name} pointe`);
      closeVec(applyMatrix(i.matrix, mirror(CALIBRATION_EXPECTED.eastTip)), mirror(instancePoint(inst, CALIBRATION_EXPECTED.eastTip)), 4, `${inst.name} bras est`);
      const mast = i.worldSubMeshes.find((s) => s.slot === CALIBRATION_MATERIALS.up) as { extremes: Extremes };
      expect(mast.extremes.top[1]).toBeCloseTo(3 * inst.scale[1], 4);
    }
    const tipOf = (inst: CalibrationInstance, dir: keyof Extremes) => (batchOf(folder, inst).i.worldSubMeshes.find((s) => s.slot === CALIBRATION_MATERIALS.north) as { extremes: Extremes }).extremes[dir];
    const A = CALIBRATION_WORLD_EXPECTED.arrows;
    // A : pointe au Nord (+Z Unity) ; A' : au Sud ; B (lacet +90°) : à l'Ouest (−X).
    closeVec(tipOf(A.A, "north"), mirror(instancePoint(A.A, CALIBRATION_EXPECTED.northTip)), 4);
    expect(tipOf(A.A, "north")[2]).toBeGreaterThan(A.A.position[2] * -1 + 1.5);
    closeVec(tipOf(A.A2, "south"), mirror(instancePoint(A.A2, CALIBRATION_EXPECTED.northTip)), 4);
    closeVec(tipOf(A.B, "west"), mirror(instancePoint(A.B, CALIBRATION_EXPECTED.northTip)), 4);
    expect(tipOf(A.B, "west")[0]).toBeLessThan(A.B.position[0] - 1.5);
    // C : échelle 2 -> pointe deux fois plus loin du pivot.
    const c = tipOf(A.C, "north");
    expect(c[2] - -A.C.position[2]).toBeCloseTo(2 * -CALIBRATION_EXPECTED.northTip[2], 4);
  });

  it("lots : noms, couches, chunks, ombres, collisions ; teinte orange de B seule, exacte (un groupe) ; asset sans GLB = boîte englobante", () => {
    expect(folder.batches.map((b) => b.name)).toEqual(["calibration_arrow_l_0_1", "calibration_marker_box_0_1", "calibration_arrow_l_1_1", "calibration_arrow_l_0_0"]);
    expect(folder.batches.map((b) => b.chunk)).toEqual(world.manifest.instanceBatches.map((b) => b.chunk));
    expect(folder.batches.map((b) => b.collision)).toEqual([true, true, true, false]);
    expect(folder.batches.every((b) => b.layer === "prop")).toBe(true);
    world.manifest.instanceBatches.forEach((mb, k) => {
      const b = folder.batches[k] as BatchDesc;
      closeVec(b.boundsMin, [mb.bounds.min[0], mb.bounds.min[1], -mb.bounds.max[2]], 5);
      closeVec(b.boundsMax, [mb.bounds.max[0], mb.bounds.max[1], -mb.bounds.min[2]], 5);
    });
    const tinted = folder.batches.filter((b) => b.groupTints);
    expect(tinted.map((b) => b.name)).toEqual(["calibration_arrow_l_1_1"]);
    expect(tinted[0]?.instances[0]?.tint).toEqual([...CALIBRATION_TINT_B]);
    closeVec(tinted[0]?.groupTints?.[0] as number[], CALIBRATION_TINT_B.map((v) => v / 255), 6);
    expect(tinted[0]?.maxTintError).toBe(0);
    const marker = folder.assets.find((x) => x.id === CALIBRATION_MARKER_ID) as Report["assets"][number];
    expect(marker.proxy).toBe(true);
    expect(marker.lods).toHaveLength(1);
    expect(marker.lods[0]?.materials).toEqual([CALIBRATION_MATERIAL_IDS.marker]);
    closeVec(marker.lods[0]?.mesh.boundsMin as number[], [-0.5, 0, -0.25], 6);
    closeVec(marker.lods[0]?.mesh.boundsMax as number[], [0.5, 2, 0.25], 6);
    expect(marker.lods[0]?.mesh.triangles).toBe(12);
    expect(marker.collisionType).toBe("box");
  });

  it("éclairage : soleil à l'Est à 30° (rayons vers l'Ouest et le bas), intensités N · E / π, lumières locales en candelas, ambiance, ciel, brouillard", () => {
    const rig = world.solution.lighting;
    const l = folder.lighting;
    const N = 1 / (1.2 * Math.pow(2, rig.exposure.ev100));
    expect(l.exposureNorm).toBeCloseTo(N, 12);
    const forward = mirror(rig.sun.direction.map((c) => -c));
    closeVec(l.sun.forward, forward, 6);
    closeVec(l.sun.rotatedForward, forward, 5);
    expect(l.sun.forward[0]).toBeLessThan(-0.8); // vers l'Ouest
    expect(l.sun.forward[1]).toBeCloseTo(-0.5, 5); // 30° sous l'horizontale
    expect(l.sun.classicIntensity).toBeCloseTo((N * rig.sun.illuminanceLux) / Math.PI, 10);
    expect(l.sun.lux).toBe(rig.sun.illuminanceLux);
    expect(l.sun.kelvin).toBe(rig.sun.colorTemperatureK);
    closeVec(l.sun.color, rig.sun.color, 6);
    expect(l.ambient.luminance).toBeCloseTo((N * rig.sky.illuminanceLux) / Math.PI, 10);
    const lum = (c: number[]) => 0.2126 * (c[0] as number) + 0.7152 * (c[1] as number) + 0.0722 * (c[2] as number);
    expect(lum(l.ambient.sky)).toBeCloseTo(l.ambient.luminance, 9);
    expect(lum(l.ambient.equator)).toBeCloseTo(l.ambient.luminance, 9);
    expect(l.sky.model).toBe(rig.sky.model);
    expect(l.fog).toMatchObject({ enabled: true, density: rig.fog.density });
    rig.localLights.forEach((src, k) => {
      const ll = l.localLights[k] as Report["lighting"]["localLights"][number];
      expect(ll.type).toBe(src.type);
      closeVec(ll.position, mirror(src.position), 6);
      const cd = src.type === "spot" ? src.lumens / (2 * Math.PI * (1 - Math.cos(((src.spotAngleDeg as number) * Math.PI) / 360))) : src.lumens / (4 * Math.PI);
      expect(ll.candela).toBeCloseTo(cd, 9);
      expect(ll.classicIntensity).toBeCloseTo((N * cd) / Math.PI, 12);
      expect(ll.range).toBe(src.rangeM);
      if (src.type === "spot") {
        closeVec(ll.forward, mirror(src.direction as Vec3), 5);
        expect(ll.spotAngle).toBe(src.spotAngleDeg);
      }
    });
  });

  it("gameplay : apparition au centre regardant le Nord (+Z), la seconde l'Ouest (−X) ; objectif, lieu, hameau, carrefours", () => {
    const spawns = folder.markers.filter((m) => m.kind === "spawn_point");
    expect(spawns.map((s) => s.id)).toEqual(CALIBRATION_WORLD_EXPECTED.spawnPoints.map((s) => s.id));
    closeVec(spawns[0]?.position as number[], mirror(CALIBRATION_WORLD_EXPECTED.spawnPoints[0]?.position as Vec3), 6);
    closeVec(spawns[0]?.forward as number[], [0, 0, 1], 6);
    closeVec(spawns[1]?.forward as number[], [-1, 0, 0], 6);
    expect(spawns[1]?.unityYawDeg).toBe(-90);
    const objective = folder.markers.find((m) => m.kind === "objective");
    expect(objective?.title).toBe(CALIBRATION_WORLD_EXPECTED.objective.title);
    closeVec(objective?.position as number[], mirror(CALIBRATION_WORLD_EXPECTED.objective.position), 6);
    expect(folder.markers.filter((m) => m.kind === "poi").map((m) => m.detail)).toEqual([CALIBRATION_ARROW_ID]);
    expect(folder.markers.filter((m) => m.kind === "settlement").map((m) => [m.id, m.detail, m.radiusM])).toEqual([["calibration-hamlet", "hamlet", 10]]);
    expect(folder.markers.filter((m) => m.kind === "road_node").map((m) => m.id)).toEqual(world.manifest.roads.nodes.map((n) => n.id));
  });

  it("eau et routes : lac à sa cote, faces vers le haut, au sud-ouest ; rivière au sud-est ; tablier fermé du pont, chaussée non maillée", () => {
    const lake = folder.water.find((w) => w.kind === "lake") as Report["water"][number];
    expect(lake.level).toBe(0.25);
    expect(lake.mesh.triangles).toBe(10); // dodécagone : 12 − 2 triangles
    expect(lake.mesh.subMeshes[0]?.upFraction).toBe(1);
    expect(lake.mesh.boundsMin[1]).toBeCloseTo(0.25, 6);
    expect(lake.mesh.boundsMax[2]).toBeLessThan(0); // Sud = −Z dans Unity
    expect(lake.mesh.boundsMax[0]).toBeLessThan(0); // Ouest
    const river = folder.water.find((w) => w.kind === "river") as Report["water"][number];
    expect(river.mesh.subMeshes[0]?.upFraction).toBe(1);
    expect(river.mesh.boundsMin[0]).toBeGreaterThan(0);
    expect(river.mesh.boundsMax[2]).toBeLessThan(0);
    expect(folder.water.some((w) => w.kind === "sea")).toBe(false);
    const bridge = folder.roads.find((r) => r.isBridge) as Report["roads"][number];
    const road = folder.roads.find((r) => !r.isBridge) as Report["roads"][number];
    expect(road.mesh).toBeNull();
    expect(bridge.material).toBe(CALIBRATION_MATERIAL_IDS.road);
    const mesh = bridge.mesh as MeshDesc;
    expect(mesh.triangles).toBe(20); // 2 tronçons × (dessus 2 + dessous 2 + flancs 4) + 2 extrémités × 2
    expect(mesh.boundsMax[1]).toBeCloseTo(1.6, 5);
    expect(mesh.boundsMin[1]).toBeCloseTo(1.2 - 0.4, 5);
    expect(mesh.subMeshes[0]?.upFraction).toBeCloseTo(4 / 20, 9);
    closeVec(bridge.points[0] as number[], mirror([-28, 1.2, 24]), 6);
    closeVec(mesh.boundsMin, [-28, 0.8, -24 - 1.5], 5);
  });

  it("options : teintes ignorées, toutes les chaussées maillées, eau absente, alphamap 64, SHA-256 non vérifié ; options inconnues signalées", async () => {
    const r = await importReport(world.folder, { "instances/groupes_teintes_max": 0, "routes/maillages": "toutes", "eau/maillages": false, "terrain/resolution_melange": 64, "integrite/verifier_sha256": false, "pas/une_option": true });
    expect(r.ok, JSON.stringify(r.error)).toBe(true);
    expect(r.warnings.map((w) => w.code)).toEqual(["option.unknown"]);
    expect(r.batches.every((b) => b.groupTints === null)).toBe(true);
    expect(r.roads.every((x) => x.mesh !== null)).toBe(true);
    const road = r.roads.find((x) => !x.isBridge)?.mesh as MeshDesc;
    expect(road.boundsMin[1]).toBeCloseTo(0.03, 6);
    expect(r.water).toEqual([]);
    expect(r.terrain.alphamapResolution).toBe(64);
    expect(r.terrain.alphamapMaxSumError).toBeLessThan(1e-6);
    expect(r.meta.options["instances/groupes_teintes_max"]).toBe(0);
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
      remote = await writeCalibrationWorld({ outDir: join(work, "remote"), arrow, remoteBaseUrl: `http://127.0.0.1:${port}/catalog`, target: "unity" });
    }, 120_000);

    afterAll(async () => {
      await new Promise<void>((r) => server.close(() => r()));
    });

    it("télécharge une fois, met en cache sous le SHA-256, puis relit le cache téléchargements interdits", async () => {
      const cache = join(work, "cache-a");
      requests = [];
      const first = await importReport(remote.folder, { "telechargement/cache": cache });
      expect(first.ok, JSON.stringify(first.error)).toBe(true);
      expect(first.warnings).toEqual([]);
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
      expect(second.materials).toEqual(first.materials);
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

    it("serveur injoignable et téléchargements interdits : LOD manquants signalés, import réussi", async () => {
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

  it("monde simulé des contrats (catalogue sans fichiers) : importé sans avertissement, chaque instance présente, boîtes englobantes", async () => {
    const files = await createExporter("unity").export(MOCK_WORLD_SOLUTION, { embedAssets: false });
    const dir = join(work, "mock");
    for (const f of files) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true });
      writeFileSync(join(dir, f.path), f.data);
    }
    const t0 = performance.now();
    const d = await importReport(dir);
    const wall = performance.now() - t0;
    expect(d.ok, JSON.stringify(d.error)).toBe(true);
    expect(d.warnings).toEqual([]);
    const total = MOCK_WORLD_SOLUTION.instances.reduce((n, b) => n + b.count, 0);
    expect(d.batches.reduce((n, b) => n + b.count, 0)).toBe(total);
    expect(d.batches.every((b) => b.proxy)).toBe(true);
    expect(d.terrain.heightmapResolution).toBe(MOCK_WORLD_SOLUTION.terrain.resolution);
    expect(d.terrain.alphamapResolution).toBe(MOCK_WORLD_SOLUTION.terrain.splatResolution);
    // Poids du monde simulé à 255 ± 1 (arrondis) : renormalisés sans avertissement.
    expect(d.terrain.alphamapMaxSumError).toBeLessThan(1e-5);
    expect(d.markers.filter((m) => m.kind === "spawn_point")).toHaveLength(MOCK_WORLD_SOLUTION.gameplay.spawnPoints.length);
    // Chaque instance du monde simulé, convertie, est à sa place (position, rotation, échelle).
    const flat = d.batches.flatMap((x) => x.instances);
    let k = 0;
    for (const b of MOCK_WORLD_SOLUTION.instances)
      for (let i = 0; i < b.count; i++, k++) {
        const t = Array.from(b.transforms.subarray(i * INSTANCE_STRIDE, (i + 1) * INSTANCE_STRIDE));
        const got = flat[k] as InstanceDesc;
        closeVec(got.position, mirror(t.slice(0, 3)), 3);
        closeVec(got.matrix, unityMatrix(trsMatrix(t.slice(0, 3), t.slice(3, 7), t.slice(7))), 3);
      }
    expect(k).toBe(flat.length);
    console.info(`[exporters] plan d'import Unity du monde simulé (${total} instances) : ${JSON.stringify(d.meta.timingsMs)} ; ${Math.round(wall)} ms avec le lancement de dotnet`);
  });
});
