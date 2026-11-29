/**
 * Jalon C11 — écriture et relecture du World Package.
 *
 * Critère du jalon : le monde simulé s'exporte, se relit, et ses 500 transforms sont identiques
 * au bit près. Autour : conformité du manifeste au schéma des contrats, déterminisme à l'octet,
 * R16 / PNG / zip vérifiés contre des oracles indépendants (zlib de Node, `zipfile` de Python),
 * intégrité à la relecture (empreintes, emprises, chemins), embarquement des assets, annulation,
 * et un vrai monde du WorldSolver.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 as nodeCrc32, inflateSync as nodeInflate } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONTRACTS_VERSION,
  INSTANCE_STRIDE,
  TERRAIN_MASK_CHANNELS,
  WORLD_PACKAGE_MANIFEST_NAME,
  WorldPackageManifestSchema,
  createRng,
  readInstance,
  type AssetManifest,
  type ExportedFile,
  type MaterialDef,
  type WorldPackageManifest,
  type WorldSolution,
} from "@terraloom/contracts";
import { MOCK_BLUEPRINT, MOCK_CATALOG, MOCK_WORLD_SOLUTION, createMockWorldSolution } from "@terraloom/contracts/mocks";
import { createWorldSolver } from "@terraloom/world-solver";
import {
  EXPORTERS_VERSION,
  EXPORTER_NAME,
  PACKAGE_PATHS,
  R16_MAX,
  WorldPackageError,
  buildWorldPackage,
  createExporter,
  createExporters,
  createZip,
  crc32,
  decodePng,
  decodeR16,
  encodePng,
  encodeR16,
  r16Range,
  r16Step,
  readWorldPackage,
  readZip,
  stringifyJson,
  unsafePathReason,
  type FetchBytes,
  type PngImage,
} from "../src/index";

// =====================================================================================
// utilitaires
// =====================================================================================

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Égalité au bit près de deux tableaux de flottants 32 bits. */
function sameBits(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false;
  const ua = new Uint32Array(a.buffer, a.byteOffset, a.length);
  const ub = new Uint32Array(b.buffer, b.byteOffset, b.length);
  for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) return false;
  return true;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function fileMap(files: readonly ExportedFile[]): Map<string, Uint8Array> {
  return new Map(files.map((f) => [f.path, f.data]));
}

function manifestOf(files: readonly ExportedFile[]): WorldPackageManifest {
  return JSON.parse(dec.decode(fileMap(files).get(WORLD_PACKAGE_MANIFEST_NAME))) as WorldPackageManifest;
}

/** Remplace le manifeste d'une liste de fichiers. */
function withManifest(files: readonly ExportedFile[], edit: (m: Record<string, any>) => void): ExportedFile[] {
  const m = JSON.parse(dec.decode(fileMap(files).get(WORLD_PACKAGE_MANIFEST_NAME))) as Record<string, any>;
  edit(m);
  return files.map((f) => (f.path === WORLD_PACKAGE_MANIFEST_NAME ? { path: f.path, data: enc.encode(JSON.stringify(m)) } : f));
}

function withFile(files: readonly ExportedFile[], path: string, edit: (data: Uint8Array) => Uint8Array | null): ExportedFile[] {
  const out: ExportedFile[] = [];
  for (const f of files) {
    if (f.path !== path) out.push(f);
    else {
      const data = edit(f.data.slice());
      if (data) out.push({ path, data });
    }
  }
  return out;
}

async function expectPackageError(p: Promise<unknown> | (() => unknown), code: string): Promise<WorldPackageError> {
  let error: unknown;
  try {
    await (typeof p === "function" ? p() : p);
  } catch (e) {
    error = e;
  }
  expect(error, `une WorldPackageError « ${code} » était attendue`).toBeInstanceOf(WorldPackageError);
  expect((error as WorldPackageError).code).toBe(code);
  return error as WorldPackageError;
}

function clone(solution: WorldSolution = MOCK_WORLD_SOLUTION): WorldSolution {
  return structuredClone(solution);
}

const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

/** Oracle indépendant : rotation d'un vecteur par un quaternion (q v q*), sans matrice. */
function rotate(q: readonly number[], v: readonly number[]): [number, number, number] {
  const [x, y, z, w] = q as [number, number, number, number];
  const n = Math.hypot(x, y, z, w);
  const [qx, qy, qz, qw] = [x / n, y / n, z / n, w / n];
  const [vx, vy, vz] = v as [number, number, number];
  // t = 2 (q.xyz × v) ; v' = v + w t + q.xyz × t
  const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
  return [vx + qw * tx + (qy * tz - qz * ty), vy + qw * ty + (qz * tx - qx * tz), vz + qw * tz + (qx * ty - qy * tx)];
}

/** Python ≥ 3.8 pour l'oracle `zipfile`, ou null (test ignoré proprement). */
function findPython(): { cmd: string; prefix: string[] } | null {
  const candidates: Array<[string, string[]]> = process.platform === "win32"
    ? [["python", []], ["py", ["-3"]], ["python3", []]]
    : [["python3", []], ["python", []]];
  for (const [cmd, prefix] of candidates) {
    const r = spawnSync(cmd, [...prefix, "-c", "import sys; print(sys.version_info >= (3, 8))"], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim() === "True") return { cmd, prefix };
  }
  return null;
}
const PYTHON = findPython();

// =====================================================================================
// critère du jalon : export, relecture, 500 transforms au bit près
// =====================================================================================

describe("World Package — monde simulé", async () => {
  const solution = MOCK_WORLD_SOLUTION;
  const built = await buildWorldPackage(solution, "generic", { embedAssets: false });
  const files = built.files;

  it("produit un manifeste conforme à WorldPackageManifestSchema, écrit en premier", () => {
    expect(files[0]?.path).toBe(WORLD_PACKAGE_MANIFEST_NAME);
    const parsed = WorldPackageManifestSchema.parse(manifestOf(files));
    expect(parsed).toEqual(built.manifest);
    expect(parsed.contractsVersion).toBe(CONTRACTS_VERSION);
    expect(parsed.generator).toEqual({ name: EXPORTER_NAME, version: EXPORTERS_VERSION });
    expect(parsed.space).toEqual({ handedness: "right", up: "+Y", north: "-Z", unit: "meter" });
  });

  it("relit les 500 transforms et leurs teintes au bit près, depuis le dossier comme depuis le .tlw", () => {
    for (const input of [files, createZip(files)]) {
      const back = readWorldPackage(input);
      expect(back.instances).toHaveLength(solution.instances.length);
      let total = 0;
      back.instances.forEach((b, i) => {
        const o = solution.instances[i]!;
        expect([b.assetId, b.chunk, b.layer, b.count, b.castShadows, b.collision]).toEqual([o.assetId, o.chunk, o.layer, o.count, o.castShadows, o.collision]);
        expect(sameBits(b.transforms, o.transforms), `transforms du lot ${i}`).toBe(true);
        if (o.tints) expect(sameBytes(b.tints!, o.tints)).toBe(true);
        else expect(b.tints).toBeNull();
        total += b.count;
      });
      expect(total).toBe(500);
      expect(back.manifest.world.totalInstances).toBe(500);
    }
  });

  it("relit les hauteurs à un demi-pas de quantification près, et la carte de mélange à l'identique", () => {
    const back = readWorldPackage(files);
    const t = solution.terrain;
    const m = back.manifest.terrain;
    const half = r16Step(m.minHeightM, m.maxHeightM) / 2;
    let worst = 0;
    for (let i = 0; i < t.heights.length; i++) {
      const h = t.heights[i]!;
      expect(h).toBeGreaterThanOrEqual(m.minHeightM);
      expect(h).toBeLessThanOrEqual(m.maxHeightM);
      worst = Math.max(worst, Math.abs(back.heights[i]! - h) - Math.abs(h) * 2 ** -23);
    }
    expect(worst).toBeLessThanOrEqual(half);
    expect(sameBytes(back.splat, t.splat)).toBe(true);
    expect(m.resolution).toBe(t.resolution);
    expect(m.splatResolution).toBe(t.splatResolution);
    expect(m.layers).toEqual(t.layers);
    expect(m.splatmaps).toEqual([{ uri: "terrain/splat_0.png", layerIndices: [0, 1, 2, 3] }]);
  });

  it("recopie sans perte les sections JSON de la solution", () => {
    const m = readWorldPackage(createZip(files)).manifest;
    expect(m.roads).toEqual(solution.roads);
    expect(m.water).toEqual(solution.water);
    expect(m.settlements).toEqual(solution.settlements);
    expect(m.pois).toEqual(solution.pois);
    expect(m.lighting).toEqual(solution.lighting);
    expect(m.gameplay).toEqual(solution.gameplay);
    expect(m.world).toEqual({
      id: solution.id,
      title: solution.title,
      seed: solution.seed,
      sizeM: solution.bounds.sizeM,
      chunkSizeM: solution.bounds.chunkSizeM,
      minY: solution.bounds.minY,
      maxY: solution.bounds.maxY,
      totalInstances: 500,
    });
  });

  it("range assets et matériaux par id, et chaque lot pointe vers le bon asset", () => {
    const m = built.manifest;
    const assetIds = m.assets.map((a) => a.id);
    expect(assetIds).toEqual(Object.keys(solution.palette.assets).sort());
    expect(m.materials.map((x) => x.id)).toEqual(Object.keys(solution.palette.materials).sort());
    m.instanceBatches.forEach((b, i) => expect(m.assets[b.assetIndex]?.id).toBe(solution.instances[i]!.assetId));
    for (const a of m.assets) {
      const src = solution.palette.assets[a.id]!;
      expect(a.bounds).toEqual(src.bounds);
      expect(a.collision).toEqual(src.collision);
      expect(a.castShadows).toBe(src.castShadows);
      expect(a.lods).toEqual([]); // le catalogue simulé n'a aucun GLB
      // Chaque emplacement est lié à son matériau par défaut (tous présents dans la palette simulée).
      expect(a.materialBindings).toEqual(src.materialSlots.map((s) => ({ slot: s.slot, materialId: s.defaultMaterialId, uvMode: s.uvMode })));
    }
  });

  it("range les tampons d'instances par chunk : transforms de tous les lots, puis leurs teintes, sans trou ni chevauchement", () => {
    const m = built.manifest;
    const map = fileMap(files);
    for (const buffer of m.buffers.filter((b) => b.id.startsWith("instances."))) {
      const batches = m.instanceBatches.filter((b) => b.buffer === buffer.id);
      expect(batches.length).toBeGreaterThan(0);
      const [cx, cz] = batches[0]!.chunk;
      expect(buffer.uri).toBe(PACKAGE_PATHS.chunk(cx, cz));
      for (const b of batches) expect(b.chunk).toEqual([cx, cz]);
      const ranges: Array<[number, number]> = [];
      let transformEnd = 0;
      for (const b of batches) {
        expect(b.byteOffset % 4).toBe(0);
        ranges.push([b.byteOffset, b.byteOffset + b.count * INSTANCE_STRIDE * 4]);
        transformEnd = Math.max(transformEnd, b.byteOffset + b.count * INSTANCE_STRIDE * 4);
      }
      for (const b of batches) if (b.tintsByteOffset !== null) {
        expect(b.tintsByteOffset).toBeGreaterThanOrEqual(transformEnd);
        ranges.push([b.tintsByteOffset, b.tintsByteOffset + b.count * 4]);
      }
      ranges.sort((a, b) => a[0] - b[0]);
      let cursor = 0;
      for (const [s, e] of ranges) {
        expect(s).toBe(cursor);
        cursor = e;
      }
      expect(cursor).toBe(buffer.byteLength);
      expect(map.get(buffer.uri)!.length).toBe(buffer.byteLength);
    }
    // Un tampon par chunk occupé, chaque lot dans le tampon de son chunk.
    const chunks = new Set(solution.instances.map((b) => `${b.chunk[0]},${b.chunk[1]}`));
    expect(m.buffers.filter((b) => b.id.startsWith("instances."))).toHaveLength(chunks.size);
  });

  it("donne à chaque lot la boîte monde exacte de ses instances (oracle : huit coins tournés par quaternion)", () => {
    const m = built.manifest;
    m.instanceBatches.forEach((b, i) => {
      const src = solution.instances[i]!;
      const local = solution.palette.assets[src.assetId]!.bounds;
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < src.count; k++) {
        const tr = readInstance(src, k);
        for (let c = 0; c < 8; c++) {
          const corner = [0, 1, 2].map((a) => ((c >> a) & 1 ? local.max[a]! : local.min[a]!) * tr.scale[a]!);
          const w = rotate(tr.rotation, corner);
          for (let a = 0; a < 3; a++) {
            const v = w[a]! + tr.position[a]!;
            min[a] = Math.min(min[a]!, v);
            max[a] = Math.max(max[a]!, v);
          }
        }
      }
      for (let a = 0; a < 3; a++) {
        expect(b.bounds.min[a]).toBeCloseTo(min[a]!, 6);
        expect(b.bounds.max[a]).toBeCloseTo(max[a]!, 6);
      }
    });
  });

  it("écrit un tampon par fichier, avec sa taille et son SHA-256 exacts", () => {
    const map = fileMap(files);
    const m = built.manifest;
    expect(m.buffers.map((b) => b.id)).toEqual(expect.arrayContaining(["terrain.height", "terrain.splat_0"]));
    for (const b of m.buffers) {
      const data = map.get(b.uri)!;
      expect(data.length).toBe(b.byteLength);
      expect(b.sha256).toBe(sha(data));
    }
    expect(map.get(PACKAGE_PATHS.heightmap)!.length).toBe(solution.terrain.resolution ** 2 * 2);
    // Aucun fichier orphelin : tout est le manifeste, le mode d'emploi ou un tampon déclaré.
    const declared = new Set([WORLD_PACKAGE_MANIFEST_NAME, PACKAGE_PATHS.readme, ...m.buffers.map((b) => b.uri)]);
    for (const f of files) expect(declared.has(f.path), f.path).toBe(true);
    for (const f of files) expect(unsafePathReason(f.path)).toBeNull();
  });

  it("est déterministe à l'octet, et indépendant de l'ordre des clés de la palette", async () => {
    const again = await createExporter("generic").export(clone(), { embedAssets: false });
    expect(again.map((f) => f.path)).toEqual(files.map((f) => f.path));
    again.forEach((f, i) => expect(sameBytes(f.data, files[i]!.data), f.path).toBe(true));
    expect(sameBytes(createZip(again), createZip(files))).toBe(true);

    const shuffled = clone();
    shuffled.palette.assets = Object.fromEntries(Object.entries(shuffled.palette.assets).reverse());
    shuffled.palette.materials = Object.fromEntries(Object.entries(shuffled.palette.materials).reverse());
    const reordered = await createExporter("generic").export(shuffled, { embedAssets: false });
    reordered.forEach((f, i) => expect(sameBytes(f.data, files[i]!.data), f.path).toBe(true));
  });

  it("n'écrit que le mode d'emploi différemment d'une cible à l'autre", async () => {
    const exporters = createExporters();
    const outputs = await Promise.all((["godot", "unity", "unreal", "generic"] as const).map((t) => {
      expect(exporters[t].target).toBe(t);
      return exporters[t].export(solution, { embedAssets: false });
    }));
    const readmes = new Set<string>();
    for (const out of outputs) {
      expect(out.map((f) => f.path)).toEqual(files.map((f) => f.path));
      out.forEach((f, i) => {
        if (f.path === PACKAGE_PATHS.readme) readmes.add(dec.decode(f.data));
        else expect(sameBytes(f.data, files[i]!.data), f.path).toBe(true);
      });
    }
    expect(readmes.size).toBe(4);
    for (const text of readmes) expect(text).toContain("Nord = -Z");
  });

  it("refuse une cible inconnue", () => {
    expect(() => createExporter("xbox" as never)).toThrow(RangeError);
  });

  it("exporte un monde 513² en un temps raisonnable", async () => {
    const big = createMockWorldSolution({ terrainResolution: 513 });
    const t0 = performance.now();
    const out = await createExporter("unreal").export(big, { embedAssets: true });
    const ms = performance.now() - t0;
    expect(readWorldPackage(createZip(out)).heights.length).toBe(513 * 513);
    expect(ms).toBeLessThan(5000);
  });
});

// =====================================================================================
// un vrai monde du WorldSolver
// =====================================================================================

describe("World Package — monde du WorldSolver", async () => {
  const solver = createWorldSolver({ clock: () => Date.parse("2026-11-22T10:00:00.000Z") });
  const solution = await solver.solve(MOCK_BLUEPRINT, MOCK_CATALOG, { terrainResolution: 129 });

  it("s'exporte en un manifeste conforme et se relit au bit près", async () => {
    const files = await createExporter("godot").export(solution, { embedAssets: false });
    const manifest = WorldPackageManifestSchema.parse(manifestOf(files));
    expect(manifest.world.totalInstances).toBe(solution.report.totalInstances);
    const back = readWorldPackage(createZip(files));
    expect(back.instances).toHaveLength(solution.instances.length);
    back.instances.forEach((b, i) => {
      const o = solution.instances[i]!;
      expect(b.assetId).toBe(o.assetId);
      expect(sameBits(b.transforms, o.transforms)).toBe(true);
      expect(b.tints === null ? null : Array.from(b.tints)).toEqual(o.tints === null ? null : Array.from(o.tints));
    });
    expect(sameBytes(back.splat, solution.terrain.splat)).toBe(true);
    // masques du relief (format 2.2) : deux images RGBA nommées, relues à l'octet
    expect(manifest.terrain.masks?.maps.map((m) => m.channels)).toEqual([TERRAIN_MASK_CHANNELS.slice(0, 4), TERRAIN_MASK_CHANNELS.slice(4)]);
    expect(back.masks?.resolution).toBe(solution.terrain.resolution);
    expect(sameBytes(back.masks!.data, solution.terrain.masks!.data)).toBe(true);
    expect(back.manifest.roads).toEqual(solution.roads);
    expect(back.manifest.lighting).toEqual(solution.lighting);
  });
});

// =====================================================================================
// cas particuliers de la solution
// =====================================================================================

describe("World Package — cas particuliers", () => {
  it("découpe plus de quatre couches de sol en plusieurs images RGBA, sans perte", async () => {
    const s = clone();
    const sr = s.terrain.splatResolution;
    const L = 6;
    s.terrain.layers = Array.from({ length: L }, (_, k) => ({ materialId: `ground.layer${k}`, tilingM: 2 + k }));
    const rng = createRng(42);
    s.terrain.splat = new Uint8Array(sr * sr * L).map(() => Math.floor(rng() * 256));
    const files = await createExporter("unity").export(s, { embedAssets: false });
    const m = WorldPackageManifestSchema.parse(manifestOf(files));
    expect(m.terrain.splatmaps).toEqual([
      { uri: "terrain/splat_0.png", layerIndices: [0, 1, 2, 3] },
      { uri: "terrain/splat_1.png", layerIndices: [4, 5] },
    ]);
    const second = decodePng(fileMap(files).get("terrain/splat_1.png")!);
    for (let p = 0; p < sr * sr; p++) {
      expect(second.data[p * 4]).toBe(s.terrain.splat[p * L + 4]);
      expect(second.data[p * 4 + 2]).toBe(0);
      expect(second.data[p * 4 + 3]).toBe(0);
    }
    expect(sameBytes(readWorldPackage(files).splat, s.terrain.splat)).toBe(true);
  });

  it("écrit les chunks d'indice négatif avec un identifiant valide", async () => {
    const s = clone();
    s.instances[0]!.chunk = [-1, 2];
    s.instances[1]!.chunk = [3, -12];
    const files = await createExporter("generic").export(s, { embedAssets: false });
    const m = WorldPackageManifestSchema.parse(manifestOf(files));
    expect(m.instanceBatches[0]!.buffer).toBe("instances.chunk_m1_2");
    expect(m.instanceBatches[1]!.buffer).toBe("instances.chunk_3_m12");
    expect(fileMap(files).has("instances/chunk_m1_2.bin")).toBe(true);
    const back = readWorldPackage(files);
    expect(back.instances[0]!.chunk).toEqual([-1, 2]);
    expect(sameBits(back.instances[1]!.transforms, s.instances[1]!.transforms)).toBe(true);
  });

  it("élargit la plage R16 au lieu d'écrêter une hauteur hors des bornes déclarées", async () => {
    const s = clone();
    s.terrain.heights[7] = s.terrain.maxHeightM + 25;
    s.terrain.heights[9] = s.terrain.minHeightM - 3;
    const files = await createExporter("generic").export(s, { embedAssets: false });
    const m = manifestOf(files);
    expect(m.terrain.maxHeightM).toBe(s.terrain.heights[7]);
    expect(m.terrain.minHeightM).toBe(s.terrain.heights[9]);
    const back = readWorldPackage(files);
    expect(back.heights[7]).toBe(s.terrain.heights[7]);
    expect(back.heights[9]).toBe(s.terrain.heights[9]);
  });

  it("garde une plage non nulle pour un terrain plat", async () => {
    const s = clone();
    s.terrain.heights.fill(12.5);
    s.terrain.minHeightM = 12.5;
    s.terrain.maxHeightM = 12.5;
    const files = await createExporter("generic").export(s, { embedAssets: false });
    const m = WorldPackageManifestSchema.parse(manifestOf(files));
    expect(m.terrain.maxHeightM - m.terrain.minHeightM).toBe(1);
    expect(Array.from(new Set(readWorldPackage(files).heights))).toEqual([12.5]);
  });

  it("lie un emplacement au premier matériau de même classe quand son défaut manque, sinon le laisse au GLB", async () => {
    const s = clone();
    const oak = s.palette.assets["veg.tree.oak_a"] as AssetManifest;
    const bark = oak.materialSlots.find((x) => x.slot === "bark")!;
    const leaves = oak.materialSlots.find((x) => x.slot === "leaves")!;
    delete s.palette.materials[bark.defaultMaterialId!];
    const twin: MaterialDef = { ...structuredClone(MOCK_CATALOG.materials[0]!), id: "bark.zz.twin", pbrClass: bark.pbrClass };
    const first: MaterialDef = { ...structuredClone(MOCK_CATALOG.materials[0]!), id: "bark.aa.first", pbrClass: bark.pbrClass };
    s.palette.materials[twin.id] = twin;
    s.palette.materials[first.id] = first;
    leaves.defaultMaterialId = null;
    leaves.pbrClass = "foliage.nowhere";
    const m = (await buildWorldPackage(s, "generic", { embedAssets: false })).manifest;
    expect(m.assets.find((a) => a.id === oak.id)!.materialBindings).toEqual([{ slot: "bark", materialId: "bark.aa.first", uvMode: "metric" }]);
  });

  it("refuse une solution incohérente avec un code stable", async () => {
    const exporter = createExporter("generic");
    const nan = clone();
    nan.instances[3]!.transforms[12] = Number.NaN;
    expect((await expectPackageError(exporter.export(nan, { embedAssets: false }), "solution.invalid")).path).toBe("instances[3].transforms");

    const orphan = clone();
    orphan.instances[0]!.assetId = "veg.tree.unknown";
    await expectPackageError(exporter.export(orphan, { embedAssets: false }), "solution.invalid");

    const short = clone();
    short.instances[0]!.transforms = short.instances[0]!.transforms.slice(1);
    await expectPackageError(exporter.export(short, { embedAssets: false }), "solution.invalid");

    const splat = clone();
    splat.terrain.splat = splat.terrain.splat.slice(1);
    await expectPackageError(exporter.export(splat, { embedAssets: false }), "solution.invalid");

    const nanHeight = clone();
    nanHeight.terrain.heights[5] = Number.POSITIVE_INFINITY;
    await expectPackageError(exporter.export(nanHeight, { embedAssets: false }), "solution.invalid");

    const nanJson = clone();
    nanJson.lighting.sun.illuminanceLux = Number.NaN;
    expect((await expectPackageError(exporter.export(nanJson, { embedAssets: false }), "solution.invalid")).path).toBe("$.lighting.sun.illuminanceLux");

    const future = clone();
    future.contractsVersion = "3.0.0";
    await expectPackageError(exporter.export(future, { embedAssets: false }), "solution.contracts_mismatch");
  });

  it("lève l'AbortError du signal quand l'export est annulé", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(createExporter("generic").export(MOCK_WORLD_SOLUTION, { embedAssets: false, signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
});

// =====================================================================================
// embarquement des assets
// =====================================================================================

describe("World Package — assets et textures", () => {
  afterEach(() => vi.unstubAllGlobals());

  const BASE = "https://cdn.example/catalog/";
  const glb = (url: string) => enc.encode(`glTF:${url}`);

  /** Solution dont la palette référence de vrais fichiers. */
  function withFiles(): WorldSolution {
    const s = clone();
    s.palette.baseUrl = BASE;
    const oak = s.palette.assets["veg.tree.oak_a"] as AssetManifest;
    oak.lods = [
      { level: 0, uri: "assets/veg.tree.oak_a/v1/lod0.glb", triangles: 9000, minScreenHeight: 0.35, bytes: null, sha256: sha(glb(`${BASE}assets/veg.tree.oak_a/v1/lod0.glb`)) },
      { level: 1, uri: "/assets/veg.tree.oak_a/v1/lod1.glb", triangles: 4000, minScreenHeight: 0.15, bytes: null, sha256: null },
    ];
    oak.collision = { type: "convex", uri: "assets/veg.tree.oak_a/v1/collision.glb" };
    const pine = s.palette.assets["veg.tree.pine_a"] as AssetManifest;
    pine.lods = [
      { level: 0, uri: "https://mirror.example/pine.glb", triangles: 7000, minScreenHeight: 0.35, bytes: null, sha256: null },
      // Même fichier que le LOD 0 du chêne : téléchargé une fois, écrit une fois.
      { level: 1, uri: "assets/veg.tree.oak_a/v1/lod0.glb", triangles: 9000, minScreenHeight: 0.15, bytes: null, sha256: null },
    ];
    const id = Object.keys(s.palette.materials).sort()[0]!;
    const mat = s.palette.materials[id] as MaterialDef;
    mat.maps = { baseColor: `materials/${id}/basecolor.png`, normal: `materials/${id}/normal.PNG?v=2`, orm: `materials/${id}/orm.jpg`, height: null, emissive: null };
    return s;
  }

  function fakeFetch(): { fetchBytes: FetchBytes; calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      fetchBytes: async (url) => {
        calls.push(url);
        return glb(url);
      },
    };
  }

  it("embarque LOD, collisions et textures sous des chemins relatifs, une fois par URL, avec leur SHA-256", async () => {
    const s = withFiles();
    const { fetchBytes, calls } = fakeFetch();
    const { manifest, files } = await buildWorldPackage(s, "godot", { embedAssets: true }, { fetchBytes });
    WorldPackageManifestSchema.parse(manifest);
    const map = fileMap(files);
    const oak = manifest.assets.find((a) => a.id === "veg.tree.oak_a")!;
    expect(oak.lods.map((l) => l.uri)).toEqual(["assets/veg.tree.oak_a/lod0.glb", "assets/veg.tree.oak_a/lod1.glb"]);
    expect(oak.collision).toEqual({ type: "convex", uri: "assets/veg.tree.oak_a/collision.glb" });
    for (const lod of oak.lods) expect(lod.sha256).toBe(sha(map.get(lod.uri)!));
    expect(dec.decode(map.get("assets/veg.tree.oak_a/lod1.glb"))).toBe(`glTF:${BASE}assets/veg.tree.oak_a/v1/lod1.glb`);
    const pine = manifest.assets.find((a) => a.id === "veg.tree.pine_a")!;
    expect(pine.lods.map((l) => l.uri)).toEqual(["assets/veg.tree.pine_a/lod0.glb", "assets/veg.tree.oak_a/lod0.glb"]);
    const mat = manifest.materials[0]!;
    expect(mat.maps).toEqual({
      baseColor: `materials/${mat.id}/baseColor.png`,
      normal: `materials/${mat.id}/normal.png`,
      orm: `materials/${mat.id}/orm.jpg`,
      height: null,
      emissive: null,
    });
    expect(calls.length).toBe(new Set(calls).size);
    expect(calls).toHaveLength(7);
    // Le paquet se relit (fichiers présents, empreintes justes), dossier comme archive.
    readWorldPackage(files);
    readWorldPackage(createZip(files));
    // Déterministe malgré des réponses dans le désordre.
    const slow: FetchBytes = async (url) => {
      await new Promise((r) => setTimeout(r, url.length % 7));
      return glb(url);
    };
    const again = await buildWorldPackage(withFiles(), "godot", { embedAssets: true }, { fetchBytes: slow, fetchConcurrency: 3 });
    expect(again.files.map((f) => f.path)).toEqual(files.map((f) => f.path));
    again.files.forEach((f, i) => expect(sameBytes(f.data, files[i]!.data), f.path).toBe(true));
  });

  it("référence les URL absolues du CDN sans rien télécharger quand embedAssets est faux", async () => {
    const { fetchBytes, calls } = fakeFetch();
    const { manifest, files } = await buildWorldPackage(withFiles(), "unity", { embedAssets: false }, { fetchBytes });
    expect(calls).toEqual([]);
    const oak = manifest.assets.find((a) => a.id === "veg.tree.oak_a")!;
    expect(oak.lods.map((l) => l.uri)).toEqual([`${BASE}assets/veg.tree.oak_a/v1/lod0.glb`, `${BASE}assets/veg.tree.oak_a/v1/lod1.glb`]);
    expect(oak.lods[0]!.sha256).toBe(withFiles().palette.assets["veg.tree.oak_a"]!.lods[0]!.sha256);
    expect(manifest.assets.find((a) => a.id === "veg.tree.pine_a")!.lods[0]!.uri).toBe("https://mirror.example/pine.glb");
    expect(manifest.materials[0]!.maps.orm).toBe(`${BASE}materials/${manifest.materials[0]!.id}/orm.jpg`);
    expect(files.some((f) => f.path.startsWith("assets/") || f.path.startsWith("materials/"))).toBe(false);
    readWorldPackage(files);
  });

  it("fichiers d'un autre schéma (catalogue de départ) : embarqués par le téléchargeur de l'hôte, retirés sinon", async () => {
    const s = withFiles();
    const pine = s.palette.assets["veg.tree.pine_a"] as AssetManifest;
    pine.lods = [{ level: 0, uri: "terraloom-starter:assets/pine/lod0.glb", triangles: 7000, minScreenHeight: 0.35, bytes: null, sha256: null }];
    const { fetchBytes, calls } = fakeFetch();
    const embedded = await buildWorldPackage(s, "godot", { embedAssets: true }, { fetchBytes });
    expect(embedded.manifest.assets.find((a) => a.id === "veg.tree.pine_a")!.lods.map((l) => l.uri)).toEqual(["assets/veg.tree.pine_a/lod0.glb"]);
    expect(calls).toContain("terraloom-starter:assets/pine/lod0.glb");
    const remote = await buildWorldPackage(s, "godot", { embedAssets: false }, { fetchBytes });
    expect(remote.manifest.assets.find((a) => a.id === "veg.tree.pine_a")!.lods).toEqual([]);
  });

  it("omet les fichiers relatifs quand le catalogue n'a pas de baseUrl (proxys seulement)", async () => {
    const s = withFiles();
    s.palette.baseUrl = "";
    const { fetchBytes, calls } = fakeFetch();
    const { manifest } = await buildWorldPackage(s, "generic", { embedAssets: true }, { fetchBytes });
    expect(manifest.assets.find((a) => a.id === "veg.tree.oak_a")!.lods).toEqual([]);
    expect(manifest.assets.find((a) => a.id === "veg.tree.oak_a")!.collision.uri).toBeNull();
    expect(manifest.assets.find((a) => a.id === "veg.tree.pine_a")!.lods.map((l) => l.uri)).toEqual(["assets/veg.tree.pine_a/lod0.glb"]);
    expect(manifest.materials[0]!.maps.baseColor).toBeNull();
    expect(calls).toEqual(["https://mirror.example/pine.glb"]);
  });

  it("refuse un fichier dont l'empreinte diffère du catalogue, et signale un téléchargement en échec", async () => {
    const tampered: FetchBytes = async (url) => (url.endsWith("lod0.glb") ? enc.encode("autre chose") : glb(url));
    const e = await expectPackageError(buildWorldPackage(withFiles(), "generic", { embedAssets: true }, { fetchBytes: tampered }), "asset.hash_mismatch");
    expect(e.path).toBe("assets/veg.tree.oak_a/lod0.glb");
    const failing: FetchBytes = async () => {
      throw new Error("HTTP 404 Not Found");
    };
    const f = await expectPackageError(buildWorldPackage(withFiles(), "generic", { embedAssets: true }, { fetchBytes: failing }), "asset.fetch_failed");
    expect(f.message).toContain("HTTP 404");
  });

  it("utilise fetch par défaut, et le signale s'il manque", async () => {
    const fetchMock = vi.fn(async (url: string) => ({ ok: true, status: 200, statusText: "OK", arrayBuffer: async () => glb(url).buffer }));
    vi.stubGlobal("fetch", fetchMock);
    const { manifest } = await buildWorldPackage(withFiles(), "generic", { embedAssets: true });
    expect(fetchMock).toHaveBeenCalledTimes(7);
    expect(manifest.assets.find((a) => a.id === "veg.tree.oak_a")!.lods[0]!.uri).toBe("assets/veg.tree.oak_a/lod0.glb");

    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, statusText: "Service Unavailable", arrayBuffer: async () => new ArrayBuffer(0) })));
    expect((await expectPackageError(buildWorldPackage(withFiles(), "generic", { embedAssets: true }), "asset.fetch_failed")).message).toContain("503");

    vi.stubGlobal("fetch", undefined);
    await expectPackageError(buildWorldPackage(withFiles(), "generic", { embedAssets: true }), "asset.no_fetcher");
    // Sans fichier à télécharger, l'absence de fetch ne gêne pas.
    await buildWorldPackage(MOCK_WORLD_SOLUTION, "generic", { embedAssets: true });
  });

  it("s'interrompt sur annulation pendant les téléchargements", async () => {
    const ac = new AbortController();
    const fetchBytes: FetchBytes = async (url) => {
      ac.abort();
      return glb(url);
    };
    await expect(buildWorldPackage(withFiles(), "generic", { embedAssets: true, signal: ac.signal }, { fetchBytes })).rejects.toMatchObject({ name: "AbortError" });
  });
});

// =====================================================================================
// relecture : intégrité
// =====================================================================================

describe("readWorldPackage — intégrité", async () => {
  const files = await createExporter("generic").export(MOCK_WORLD_SOLUTION, { embedAssets: false });
  const chunkPath = manifestOf(files).buffers.find((b) => b.id.startsWith("instances."))!.uri;

  it("détecte un tampon modifié (SHA-256), sauf si l'on désactive le contrôle", async () => {
    const tampered = withFile(files, chunkPath, (d) => ((d[5] = d[5]! ^ 1), d));
    expect((await expectPackageError(() => readWorldPackage(tampered), "package.bad_buffer")).path).toBe(chunkPath);
    expect(readWorldPackage(tampered, { verifyHashes: false }).instances).toHaveLength(MOCK_WORLD_SOLUTION.instances.length);
  });

  it("détecte un fichier absent ou de mauvaise taille", async () => {
    await expectPackageError(() => readWorldPackage(withFile(files, "terrain/splat_0.png", () => null)), "package.missing_file");
    await expectPackageError(() => readWorldPackage(withFile(files, WORLD_PACKAGE_MANIFEST_NAME, () => null)), "package.missing_file");
    await expectPackageError(() => readWorldPackage(withFile(files, chunkPath, (d) => d.slice(4)), { verifyHashes: false }), "package.bad_buffer");
  });

  it("refuse un manifeste illisible ou non conforme", async () => {
    await expectPackageError(() => readWorldPackage(withFile(files, WORLD_PACKAGE_MANIFEST_NAME, () => enc.encode("{ pas du json"))), "package.bad_manifest");
    const e = await expectPackageError(() => readWorldPackage(withManifest(files, (m) => (m.format = "autre"))), "package.bad_manifest");
    expect(e.message).toContain("format");
    await expectPackageError(() => readWorldPackage(withManifest(files, (m) => (m.world.totalInstances = 499))), "package.bad_manifest");
    await expectPackageError(() => readWorldPackage(withManifest(files, (m) => (m.instanceBatches[0].assetIndex = 999))), "package.bad_manifest");
    await expectPackageError(() => readWorldPackage(withManifest(files, (m) => m.buffers.push({ ...m.buffers[0] }))), "package.bad_manifest");
    await expectPackageError(() => readWorldPackage(withManifest(files, (m) => (m.terrain.splatmaps[0].layerIndices = [0, 1, 2]))), "package.bad_manifest");
  });

  it("refuse un lot qui déborde de son tampon et un chemin dangereux", async () => {
    await expectPackageError(() => readWorldPackage(withManifest(files, (m) => (m.instanceBatches[0].byteOffset = 1 << 20))), "package.bad_buffer");
    await expectPackageError(() => readWorldPackage(withManifest(files, (m) => (m.instanceBatches[0].byteOffset += 2))), "package.bad_buffer");
    await expectPackageError(() => readWorldPackage(withManifest(files, (m) => (m.buffers[0].uri = "../height.r16"))), "package.bad_path");
    await expectPackageError(() => readWorldPackage([...files, { path: "a/../../evil.txt", data: new Uint8Array(1) }]), "package.bad_path");
  });
});

// =====================================================================================
// R16
// =====================================================================================

describe("R16", () => {
  it("écrit des entiers 16 bits little-endian, bornes comprises", () => {
    const bytes = encodeR16(Float32Array.of(10, 30, 20, 9, 31), 10, 30);
    expect(Array.from(bytes)).toEqual([0, 0, 0xff, 0xff, 0x00, 0x80, 0, 0, 0xff, 0xff]);
    const back = decodeR16(bytes, 5, 10, 30);
    expect(back[0]).toBe(10);
    expect(back[1]).toBe(30);
    expect(back[2]).toBeCloseTo(10 + (32768 * 20) / R16_MAX, 5);
  });

  it("quantifie à un demi-pas près sur des valeurs quelconques", () => {
    const rng = createRng(7);
    const h = Float32Array.from({ length: 4096 }, () => -50 + rng() * 2850);
    const { minHeightM, maxHeightM } = r16Range(h, 0, 0);
    const back = decodeR16(encodeR16(h, minHeightM, maxHeightM), h.length, minHeightM, maxHeightM);
    const half = r16Step(minHeightM, maxHeightM) / 2;
    for (let i = 0; i < h.length; i++) expect(Math.abs(back[i]! - h[i]!)).toBeLessThanOrEqual(half + Math.abs(h[i]!) * 2 ** -23);
  });

  it("couvre bornes déclarées et hauteurs réelles, refuse les hauteurs non finies", async () => {
    expect(r16Range(Float32Array.of(5, 6), 0, 100)).toEqual({ minHeightM: 0, maxHeightM: 100 });
    expect(r16Range(Float32Array.of(-5, 106), 0, 100)).toEqual({ minHeightM: -5, maxHeightM: 106 });
    expect(r16Range(Float32Array.of(3, 3), 3, 3)).toEqual({ minHeightM: 3, maxHeightM: 4 });
    await expectPackageError(() => r16Range(Float32Array.of(1, Number.NaN), 0, 1), "solution.invalid");
    expect(() => encodeR16(Float32Array.of(1), 2, 2)).toThrow(RangeError);
    expect(() => decodeR16(new Uint8Array(3), 2, 0, 1)).toThrow(RangeError);
  });
});

// =====================================================================================
// PNG
// =====================================================================================

/** Oracle indépendant : blocs relus avec le CRC et l'inflate de Node, défiltrage réécrit ici. */
function oracleDecodePng(bytes: Uint8Array): { image: PngImage; chunks: string[]; filters: Set<number> } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: string[] = [];
  const idat: Uint8Array[] = [];
  let width = 0, height = 0, channels = 0;
  for (let o = 8; o < bytes.length;) {
    const len = view.getUint32(o);
    const type = dec.decode(bytes.subarray(o + 4, o + 8));
    expect(nodeCrc32(bytes.subarray(o + 4, o + 8 + len))).toBe(view.getUint32(o + 8 + len));
    chunks.push(type);
    if (type === "IHDR") {
      width = view.getUint32(o + 8);
      height = view.getUint32(o + 12);
      channels = ({ 0: 1, 4: 2, 2: 3, 6: 4 } as Record<number, number>)[bytes[o + 17]!]!;
    }
    if (type === "IDAT") idat.push(bytes.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = nodeInflate(Buffer.concat(idat));
  const stride = width * channels;
  const data = new Uint8Array(stride * height);
  const filters = new Set<number>();
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]!;
    filters.add(f);
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? data[y * stride + i - channels]! : 0;
      const up = y > 0 ? data[(y - 1) * stride + i]! : 0;
      const ul = y > 0 && i >= channels ? data[(y - 1) * stride + i - channels]! : 0;
      const pa = Math.abs(up - ul), pb = Math.abs(left - ul), pc = Math.abs(left + up - 2 * ul);
      const pred = [0, left, up, Math.floor((left + up) / 2), pa <= pb && pa <= pc ? left : pb <= pc ? up : ul][f]!;
      data[y * stride + i] = (raw[y * (stride + 1) + 1 + i]! + pred) & 0xff;
    }
  }
  return { image: { width, height, channels: channels as PngImage["channels"], data }, chunks, filters };
}

describe("PNG", () => {
  const rng = createRng(2026);
  const images: PngImage[] = [];
  for (const channels of [1, 2, 3, 4] as const)
    for (const [w, h] of [[1, 1], [5, 3], [64, 17]] as const)
      for (const pattern of ["random", "gradient", "flat"] as const) {
        const data = new Uint8Array(w * h * channels);
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++)
            for (let c = 0; c < channels; c++)
              data[(y * w + x) * channels + c] = pattern === "random" ? Math.floor(rng() * 256) : pattern === "gradient" ? (x * 7 + y * 13 + c * 50) & 0xff : 77;
        images.push({ width: w, height: h, channels, data });
      }

  it("relit à l'identique ce qu'il écrit, confirmé par un décodeur indépendant", () => {
    const usedFilters = new Set<number>();
    for (const img of images) {
      const png = encodePng(img);
      expect(decodePng(png)).toEqual(img);
      const oracle = oracleDecodePng(png);
      expect(oracle.image).toEqual(img);
      expect(oracle.chunks[0]).toBe("IHDR");
      expect(oracle.chunks.at(-1)).toBe("IEND");
      // Données de poids : aucun bloc de gestion des couleurs.
      for (const c of ["sRGB", "gAMA", "iCCP", "cHRM"]) expect(oracle.chunks).not.toContain(c);
      for (const f of oracle.filters) usedFilters.add(f);
    }
    expect(usedFilters.size).toBeGreaterThanOrEqual(3);
  });

  it("découpe les gros flux en plusieurs blocs IDAT et reste déterministe", () => {
    const w = 600, h = 600; // 1,4 Mio de bruit incompressible : plus d'un bloc IDAT de 1 Mio
    const r = createRng(1);
    const data = new Uint8Array(w * h * 4).map(() => Math.floor(r() * 256));
    const png = encodePng({ width: w, height: h, channels: 4, data });
    expect(oracleDecodePng(png).chunks.filter((c) => c === "IDAT").length).toBeGreaterThan(1);
    expect(sameBytes(png, encodePng({ width: w, height: h, channels: 4, data }))).toBe(true);
    expect(sameBytes(decodePng(png).data, data)).toBe(true);
  });

  it("refuse les fichiers corrompus ou les variantes non prises en charge", async () => {
    const png = encodePng(images[10]!);
    await expectPackageError(() => decodePng(png.slice(0, 20)), "png.invalid");
    const badCrc = png.slice();
    badCrc[30] = badCrc[30]! ^ 0xff;
    await expectPackageError(() => decodePng(badCrc), "png.invalid");
    const patchIhdr = (offset: number, value: number) => {
      const p = png.slice();
      p[16 + offset] = value;
      new DataView(p.buffer).setUint32(29, crc32(p.subarray(12, 29)));
      return p;
    };
    expect((await expectPackageError(() => decodePng(patchIhdr(8, 16)), "png.invalid")).message).toContain("16 bits");
    expect((await expectPackageError(() => decodePng(patchIhdr(9, 3)), "png.invalid")).message).toContain("palette");
    expect((await expectPackageError(() => decodePng(patchIhdr(12, 1)), "png.invalid")).message).toContain("Adam7");
    expect(decodePng(patchIhdr(12, 0))).toEqual(images[10]); // le patch lui-même est correct
    await expectPackageError(() => encodePng({ width: 40000, height: 1, channels: 1, data: new Uint8Array(40000) }), "package.too_large");
    expect(() => encodePng({ width: 2, height: 2, channels: 4, data: new Uint8Array(3) })).toThrow(RangeError);
  });

  it("calcule le CRC-32 standard", () => {
    expect(crc32(enc.encode("123456789"))).toBe(0xcbf43926);
    const data = enc.encode("Terraloom World Package");
    expect(crc32(data)).toBe(nodeCrc32(data));
    expect(crc32(data.subarray(9), crc32(data.subarray(0, 9)))).toBe(crc32(data));
  });
});

// =====================================================================================
// zip
// =====================================================================================

describe("zip (.tlw)", () => {
  const sample: ExportedFile[] = [
    { path: "world.json", data: enc.encode(JSON.stringify({ a: 1, b: "x".repeat(500) })) },
    { path: "terrain/splat_0.png", data: encodePng({ width: 8, height: 8, channels: 4, data: new Uint8Array(256).fill(9) }) },
    { path: "instances/chunk_0_0.bin", data: new Uint8Array(4000).map((_, i) => i & 0xff) },
    { path: "matériaux/été/carte.txt", data: enc.encode("accentué") },
    { path: "vide.bin", data: new Uint8Array(0) },
    { path: "aléa.bin", data: new Uint8Array(300).map(() => Math.floor(createRng(3)() * 256)) },
  ];

  it("relit à l'identique ce qu'il écrit, à l'octet près d'une fois sur l'autre", () => {
    const zip = createZip(sample);
    const back = readZip(zip);
    expect(back.map((f) => f.path)).toEqual(sample.map((f) => f.path));
    back.forEach((f, i) => expect(sameBytes(f.data, sample[i]!.data)).toBe(true));
    expect(sameBytes(zip, createZip(sample))).toBe(true);
    expect(readZip(createZip([]))).toEqual([]);
  });

  it.skipIf(!PYTHON)("est lu par le module zipfile de Python (oracle indépendant)", () => {
    const dir = mkdtempSync(join(tmpdir(), "terraloom-zip-"));
    try {
      const path = join(dir, "monde.tlw");
      writeFileSync(path, createZip(sample));
      const script = [
        "import hashlib, json, sys, zipfile",
        "z = zipfile.ZipFile(sys.argv[1])",
        "assert z.testzip() is None",
        "print(json.dumps([[i.filename, hashlib.sha256(z.read(i)).hexdigest(), i.compress_type, list(i.date_time), i.external_attr >> 16] for i in z.infolist()]))",
      ].join("\n");
      const r = spawnSync(PYTHON!.cmd, [...PYTHON!.prefix, "-c", script, path], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      const listing = JSON.parse(r.stdout) as Array<[string, string, number, number[], number]>;
      expect(listing.map((e) => e[0])).toEqual(sample.map((f) => f.path));
      listing.forEach(([, digest, method, date, mode], i) => {
        expect(digest).toBe(sha(sample[i]!.data));
        expect(date).toEqual([1980, 1, 1, 0, 0, 0]);
        expect(mode).toBe(0o100644);
        const path = sample[i]!.path;
        if (path.endsWith(".png") || path === "vide.bin") expect(method, path).toBe(0);
        // Compressible et assez gros pour que deflate y gagne ; un fichier de 9 octets reste stocké.
        if (path === "world.json" || path.startsWith("instances/")) expect(method, path).toBe(8);
        if (path.endsWith(".txt")) expect(method, path).toBe(0);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuse à l'écriture les chemins dangereux et les doublons à la casse près", async () => {
    for (const bad of ["/abs.txt", "a\\b.txt", "C:/x.txt", "a/../b.txt", "a//b.txt", "./a.txt", "con.", "a/b ", "nul\u0000.txt", ""]) {
      expect(unsafePathReason(bad), bad).not.toBeNull();
      await expectPackageError(() => createZip([{ path: bad, data: new Uint8Array(1) }]), "package.bad_path");
    }
    await expectPackageError(() => createZip([{ path: "Terrain/A.png", data: new Uint8Array(1) }, { path: "terrain/a.png", data: new Uint8Array(1) }]), "package.bad_path");
  });

  it("refuse à la lecture les archives corrompues, chiffrées, trop grosses ou au chemin piégé", async () => {
    const zip = createZip([{ path: "a/b.txt", data: enc.encode("bonjour") }, { path: "z.bin", data: new Uint8Array(64) }]);
    await expectPackageError(() => readZip(zip.slice(0, zip.length - 3)), "zip.invalid");
    await expectPackageError(() => readZip(new Uint8Array(30)), "zip.invalid");

    const corrupted = zip.slice();
    corrupted[30 + "a/b.txt".length] = corrupted[30 + "a/b.txt".length]! ^ 0x20; // premier octet stocké de a/b.txt
    expect((await expectPackageError(() => readZip(corrupted), "zip.invalid")).message).toContain("CRC");

    const slip = zip.slice();
    const evil = enc.encode("../evil");
    for (let o = 0; o + 7 <= slip.length; o++) if (dec.decode(slip.subarray(o, o + 7)) === "a/b.txt") slip.set(evil, o);
    await expectPackageError(() => readZip(slip), "package.bad_path");

    const encrypted = zip.slice();
    const view = new DataView(encrypted.buffer);
    const cdOffset = view.getUint32(encrypted.length - 6, true);
    view.setUint16(cdOffset + 8, view.getUint16(cdOffset + 8, true) | 1, true);
    expect((await expectPackageError(() => readZip(encrypted), "zip.invalid")).message).toContain("chiffré");

    await expectPackageError(() => readZip(zip, { maxUncompressedBytes: 10 }), "package.too_large");
    await expectPackageError(() => readWorldPackage(enc.encode("pas un zip du tout")), "zip.invalid");
  });
});

// =====================================================================================
// JSON du manifeste
// =====================================================================================

describe("stringifyJson", () => {
  it("se relit à l'identique, doubles compris, petits tableaux sur une ligne", () => {
    const value = { a: [0.1 + 0.2, 1e-300, -0.5, 123456789.123456789], b: { c: "é\"\n", d: null, e: true }, f: [[1, 2], [3, 4]], g: [], h: {} };
    const text = stringifyJson(value);
    expect(JSON.parse(text)).toEqual(value);
    expect(text).toContain(`"a": [${0.1 + 0.2}, 1e-300, -0.5, 123456789.12345679]`);
    expect(text.endsWith("}\n")).toBe(true);
  });

  it("refuse les nombres non finis et les tampons au lieu de les dénaturer", async () => {
    expect((await expectPackageError(() => stringifyJson({ x: [1, Number.NaN] }), "solution.invalid")).path).toBe("$.x[1]");
    await expectPackageError(() => stringifyJson({ x: Number.POSITIVE_INFINITY }), "solution.invalid");
    await expectPackageError(() => stringifyJson({ x: new Float32Array(2) }), "solution.invalid");
    await expectPackageError(() => stringifyJson({ x: () => 1 }), "solution.invalid");
  });
});
