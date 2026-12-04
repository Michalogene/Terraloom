import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ASSET_STANDARD, CatalogSnapshotSchema, WorldSolutionSchema, lodChainIssues, validateBlueprintReferences } from "@terraloom/contracts";
import type { AssetManifest, BiomeRule, CatalogSnapshot, MapBlueprint, MaterialDef } from "@terraloom/contracts";
import { MOCK_BLUEPRINT, MOCK_CATALOG } from "@terraloom/contracts/mocks";
import { createWorldSolver, hashCanonical } from "@terraloom/world-solver";
import { biomeIssues, lightingIssues, styleKitIssues } from "../../contributor-cli/src/executors/rules";
import { materialIssues } from "../../contributor-cli/src/executors/material";
import {
  STARTER_CATALOG,
  STARTER_FILES,
  STARTER_N2_FILES,
  STARTER_N2_PREFIX,
  STARTER_N2_RELEASE,
  STARTER_VERSION,
  isStarterFileUri,
  isStarterOnly,
  mergeWithStarter,
  parseCatalogVersion,
  starterFile,
  starterFilePath,
  starterFileUri,
  starterN2Uri,
  withoutN2,
} from "../src/index";
import { STARTER_MODEL_SOURCES } from "../src/models.generated";

/** Matériaux du couvert de sol (lot 3B). */
const COVER_MATERIALS = ["bark.branch.dry", "foliage.fern.green", "foliage.grass.meadow", "foliage.moss.green"];

const EMPTY: CatalogSnapshot = { ...STARTER_CATALOG, version: "0123abcd", baseUrl: "https://cdn.example/", assets: [], materials: [], biomes: [], styleKits: [], lightingPresets: [], generators: [] };

describe("catalogue de départ", () => {
  it("est un CatalogSnapshot valide, aux identifiants uniques", () => {
    expect(() => CatalogSnapshotSchema.parse(STARTER_CATALOG)).not.toThrow();
    for (const list of [STARTER_CATALOG.assets, STARTER_CATALOG.materials, STARTER_CATALOG.biomes, STARTER_CATALOG.styleKits, STARTER_CATALOG.lightingPresets]) {
      expect(new Set(list.map((e) => e.id)).size).toBe(list.length);
    }
  });

  it("suit les règles imposées à la communauté (matériaux, biomes, kit, ambiances)", () => {
    const assets = new Map(STARTER_CATALOG.assets.map((a) => [a.id, a]));
    const refs = { materialIds: new Set(STARTER_CATALOG.materials.map((m) => m.id)), assetIds: new Set(assets.keys()), assetTags: new Set(STARTER_CATALOG.assets.flatMap((a) => a.tags)) };
    // Seules exceptions aux règles communautaires : les cartes livrées avec le socle (`terraloom-starter:`)
    // et ses versions complètes N2 (releases de Terraloom), qu'aucune contribution ne peut désigner.
    const own = (m: (typeof STARTER_CATALOG.materials)[number], path: string) => {
      if (path.startsWith("item.files.")) return (m.files?.[path.replace("item.files.", "") as keyof NonNullable<typeof m.files>]?.full ?? []).some((f) => f.uri.startsWith(STARTER_N2_PREFIX));
      return isStarterFileUri(String(m.maps[path.replace("item.maps.", "") as keyof typeof m.maps]));
    };
    for (const m of STARTER_CATALOG.materials) expect(materialIssues(m).filter((i) => !(i.code === "material.map_url" && own(m, i.path))), m.id).toEqual([]);
    for (const b of STARTER_CATALOG.biomes) expect(biomeIssues(b, refs), b.id).toEqual([]);
    for (const k of STARTER_CATALOG.styleKits) expect(styleKitIssues(k, assets), k.id).toEqual([]);
    for (const l of STARTER_CATALOG.lightingPresets) expect(lightingIssues(l), l.id).toEqual([]);
  });

  it("assets : base à Y = 0, formes dans la boîte et dans l'emprise, emplacements résolus, biomes connus", () => {
    const materials = new Map(STARTER_CATALOG.materials.map((m) => [m.id, m]));
    const biomes = new Set(STARTER_CATALOG.biomes.map((b) => b.id));
    for (const a of STARTER_CATALOG.assets) {
      expect(a.bounds.min[1], a.id).toBe(0);
      expect(lodChainIssues(a), a.id).toEqual([]);
      expect(a.materialSlots.length, a.id).toBeLessThanOrEqual(ASSET_STANDARD.maxMaterialSlots);
      for (const s of a.materialSlots) expect(materials.get(s.defaultMaterialId as string)?.pbrClass, `${a.id}/${s.slot}`).toBe(s.pbrClass);
      for (const b of a.biomes) expect(biomes.has(b), `${a.id} : ${b}`).toBe(true);
      for (const p of a.proxy) {
        for (const axis of [0, 2] as const) {
          expect(p.offset[axis] - p.size[axis] / 2, a.id).toBeGreaterThanOrEqual(a.bounds.min[axis] - 1e-3);
          expect(p.offset[axis] + p.size[axis] / 2, a.id).toBeLessThanOrEqual(a.bounds.max[axis] + 1e-3);
        }
      }
      for (const s of a.sockets) {
        expect(s.position[0], `${a.id}/${s.id}`).toBeGreaterThanOrEqual(a.bounds.min[0] - 0.01);
        expect(s.position[1], `${a.id}/${s.id}`).toBeLessThanOrEqual(a.bounds.max[1] + 0.01);
      }
      // Un bâtiment ne déborde jamais de l'emprise que le solveur réserve.
      if (a.category === "building" && a.placement.footprint.shape === "rect") {
        const [x, z] = a.placement.footprint.halfExtentsM;
        expect(Math.max(-a.bounds.min[0], a.bounds.max[0]), a.id).toBeLessThanOrEqual(x + 1e-6);
        expect(Math.max(-a.bounds.min[2], a.bounds.max[2]), a.id).toBeLessThanOrEqual(z + 1e-6);
      }
    }
  });

  it("chaque couche de dispersion trouve au moins un asset plausible dans son biome", () => {
    for (const b of STARTER_CATALOG.biomes) {
      for (const l of b.scatterLayers) {
        const found = STARTER_CATALOG.assets.filter((a) => l.assetTags.every((t) => a.tags.includes(t)) && (a.biomes.length === 0 || a.biomes.includes(b.id)));
        expect(found.length, `${b.id}/${l.id}`).toBeGreaterThan(0);
      }
    }
  });

  it("empreinte : tout changement de contenu doit incrémenter STARTER_VERSION", () => {
    const { version, ...content } = STARTER_CATALOG;
    expect({ version, hash: hashCanonical(content) }).toMatchInlineSnapshot(`
      {
        "hash": "a115924f0d8e18689f64c08da756fb67e1c758a2f11d30d64199e24fcb9eb9f7",
        "version": "starter-9",
      }
    `);
  });
});

describe("fichiers livrés avec le socle", () => {
  const FILES = fileURLToPath(new URL("../files/", import.meta.url));
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [relative(FILES, join(dir, e.name)).split("\\").join("/")]));

  it("l'index correspond octet pour octet au dossier files/ (rien de plus, rien de moins)", () => {
    const onDisk = walk(FILES).filter((p) => !p.endsWith("asset.json")).sort();
    expect(onDisk).toEqual(Object.keys(STARTER_FILES).sort());
    for (const [path, f] of Object.entries(STARTER_FILES)) {
      const data = readFileSync(join(FILES, path));
      expect({ path, bytes: data.byteLength, sha256: createHash("sha256").update(data).digest("hex") }).toEqual({ path, ...f });
    }
  });

  it("chaque URI de fichier du socle est indexée (N0 ou N2), avec la même empreinte que le manifeste", () => {
    const uris: Array<{ uri: string; sha256?: string | null; bytes?: number | null }> = [];
    for (const a of STARTER_CATALOG.assets) {
      uris.push(...a.lods);
      if (a.imposter) uris.push(a.imposter.baseColor, ...(a.imposter.normal ? [a.imposter.normal] : []));
    }
    for (const m of STARTER_CATALOG.materials) for (const uri of Object.values(m.maps)) if (uri !== null) uris.push({ uri });
    expect(uris.length).toBeGreaterThan(0);
    for (const u of uris) {
      if (u.uri.startsWith(STARTER_N2_PREFIX)) {
        const name = u.uri.slice(starterN2Uri("").length);
        expect(u.uri, u.uri).toBe(starterN2Uri(name));
        expect([u.sha256, u.bytes], u.uri).toEqual([STARTER_N2_FILES[name]?.sha256, STARTER_N2_FILES[name]?.bytes]);
        continue;
      }
      expect(isStarterFileUri(u.uri), u.uri).toBe(true);
      const f = starterFile(u.uri);
      expect(f, u.uri).not.toBeNull();
      if (u.sha256 !== undefined) expect([u.sha256, u.bytes]).toEqual([f!.sha256, f!.bytes]);
    }
  });

  // ---- lot 3C-1 : niveaux N0 / N2 (ARCHITECTURE.md §2.4)

  it("N2 : release d'une version du socle déjà publiée (D-021) ; tout fichier N2 indexé est cité, et inversement", () => {
    const n = (v: string) => Number(/^starter-(\d+)$/.exec(v)?.[1] ?? Number.NaN);
    expect(n(STARTER_N2_RELEASE)).toBeLessThanOrEqual(n(STARTER_VERSION));
    // starter-6 : release publiée par l'humain le 2026-11-29. starter-9 (lot S1) : nouveaux scans et LOD meshoptimizer,
    // les 85 fichiers de `n2/` à publier par l'humain sous cette étiquette avant toute fusion sur main.
    expect(STARTER_N2_RELEASE).toBe("starter-9");
    expect(STARTER_N2_PREFIX).toBe("https://github.com/Michalogene/Terraloom/releases/download/");
    const cited = new Set<string>();
    for (const a of STARTER_CATALOG.assets) for (const f of [...a.lods, a.imposter?.baseColor, a.imposter?.normal]) if (f?.uri.startsWith(STARTER_N2_PREFIX)) cited.add(f.uri.slice(starterN2Uri("").length));
    for (const m of STARTER_CATALOG.materials) for (const e of Object.values(m.files ?? {})) for (const f of e?.full ?? []) if (f.uri.startsWith(STARTER_N2_PREFIX)) cited.add(f.uri.slice(starterN2Uri("").length));
    expect([...cited].sort()).toEqual(Object.keys(STARTER_N2_FILES).sort());
  });

  it("N2 : le dossier n2/ (hors de Git, source de la release), s'il est là, correspond octet pour octet à l'index", () => {
    const dir = fileURLToPath(new URL("../n2/", import.meta.url));
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return; // machine sans artefacts N2 construits : l'index fait foi
    }
    expect(names).toEqual(Object.keys(STARTER_N2_FILES).sort());
    for (const name of names) {
      const data = readFileSync(join(dir, name));
      expect({ name, bytes: data.byteLength, sha256: createHash("sha256").update(data).digest("hex") }).toEqual({ name, ...STARTER_N2_FILES[name] });
    }
  });

  it("repli hors ligne : tout asset qui a des niveaux N2 garde son dernier niveau maillé en N0", () => {
    for (const a of STARTER_CATALOG.assets) {
      const n2 = a.lods.filter((l) => l.uri.startsWith(STARTER_N2_PREFIX));
      if (n2.length === 0 && !a.imposter?.baseColor.uri.startsWith(STARTER_N2_PREFIX)) continue;
      const last = a.lods[a.lods.length - 1]!;
      expect(isStarterFileUri(last.uri), a.id).toBe(true);
      // N2 d'abord (niveaux lourds), N0 ensuite : jamais un niveau N0 plus détaillé qu'un niveau N2
      const firstN0 = a.lods.findIndex((l) => isStarterFileUri(l.uri));
      expect(a.lods.slice(firstN0).every((l) => isStarterFileUri(l.uri)), a.id).toBe(true);
    }
  });

  it("sans N2 (Studio, clients sans téléchargement) : que des fichiers du socle, chaque asset maillé le reste", () => {
    const n0 = withoutN2(STARTER_CATALOG);
    for (const a of n0.assets) {
      const before = STARTER_CATALOG.assets.find((x) => x.id === a.id)!;
      expect(a.lods.length > 0, a.id).toBe(before.lods.length > 0);
      for (const l of a.lods) expect(starterFile(l.uri), `${a.id} ${l.uri}`).not.toBeNull();
      expect(a.lods.map((l) => l.level), a.id).toEqual(a.lods.map((_, i) => i));
      if (a.imposter) expect(isStarterFileUri(a.imposter.baseColor.uri), a.id).toBe(true);
    }
    expect(n0.assets.find((a) => a.id === "starter.tree.oak")?.lods.map((l) => [l.triangles, l.minScreenHeight])).toEqual([[STARTER_CATALOG.assets.find((a) => a.id === "starter.tree.oak")!.lods[2]!.triangles, 0]]);
    for (const m of n0.materials) for (const e of Object.values(m.files ?? {})) for (const f of e?.full ?? []) expect(f.uri.startsWith(STARTER_N2_PREFIX), m.id).toBe(false);
  });

  it("budgets N0 : 48 Ko par asset et 96 Ko par matériau (exceptions figées à leur taille du lot 3B)", () => {
    const KB = 1024;
    const sizes = (prefix: string): Map<string, number> => {
      const out = new Map<string, number>();
      for (const [path, f] of Object.entries(STARTER_FILES)) {
        if (!path.startsWith(prefix)) continue;
        const id = path.slice(prefix.length).split("/")[0] as string;
        out.set(id, (out.get(id) ?? 0) + f.bytes);
      }
      return out;
    };
    // Le chêne garde son LOD2 en N0 (repli) ; les matériaux des lots 3A et 3B, leurs aperçus de 512 px.
    // Ces exceptions ne peuvent que diminuer. Lot R2 (D-022) : + l'aperçu de hauteur de 128 px des quatre sols.
    const ASSET_LEGACY: Record<string, number> = { "starter.tree.oak": 161_792 };
    const MATERIAL_LEGACY: Record<string, number> = {
      "ground.forest.litter": 722_339,
      "ground.grass.meadow": 662_715,
      "bark.oak.rough": 529_553,
      "foliage.broadleaf.green": 316_494,
      "ground.rock.granite": 420_915,
      "ground.dirt.packed": 345_053,
      "foliage.grass.meadow": 301_908,
      "bark.branch.dry": 230_774,
      "foliage.fern.green": 139_840,
      "foliage.moss.green": 111_201,
    };
    for (const [id, bytes] of sizes("assets/")) expect(bytes, id).toBeLessThanOrEqual(ASSET_LEGACY[id] ?? 48 * KB);
    for (const [id, bytes] of sizes("materials/")) expect(bytes, id).toBeLessThanOrEqual(MATERIAL_LEGACY[id] ?? 96 * KB);
  });

  it("scans de modèles : sources épinglées chez Poly Haven, UV d'origine, LOD stricts aux budgets, matériau dédié N1", () => {
    const ids = Object.keys(STARTER_MODEL_SOURCES).sort();
    const mossy = Array.from({ length: 13 }, (_, i) => `starter.rock.mossy_${String(i + 1).padStart(2, "0")}`);
    expect(ids).toEqual(
      [
        "starter.bush.shrub_02",
        "starter.deadwood.stump",
        "starter.deadwood.trunk",
        "starter.rock.boulder",
        // lot S1
        ...mossy,
        "starter.rock.stone_07",
        "starter.rock.stone_09",
        "starter.rock.face_01",
        "starter.rock.face_02",
        "starter.deadwood.stump_02",
        "starter.deadwood.trunk_02",
        "starter.deadwood.branch_a",
        "starter.deadwood.branch_b",
        "starter.deadwood.branch_c",
      ].sort(),
    );
    for (const id of ids) {
      const src = STARTER_MODEL_SOURCES[id]!;
      expect(src.files[0]!.uri, id).toBe(`https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/${src.slug}/${src.slug}_1k.gltf`);
      for (const f of src.files) {
        // annexes à côté du glTF, ou là où l'éditeur les range (lot S1 : .bin et textures de certaines planches)
        expect(f.uri.startsWith("https://dl.polyhaven.org/file/ph-assets/Models/") && f.uri.includes(`/${src.slug}/`), f.uri).toBe(true);
        expect(f.sha256, f.uri).toMatch(/^[0-9a-f]{64}$/);
      }
      const a = STARTER_CATALOG.assets.find((x) => x.id === id) as AssetManifest;
      expect(lodChainIssues(a), id).toEqual([]);
      expect(a.lods.length, id).toBe(4);
      expect(a.lods[0]!.triangles, id).toBeLessThanOrEqual(ASSET_STANDARD.maxTriangles[a.category]);
      expect(a.lods.slice(0, 3).every((l) => l.uri.startsWith(STARTER_N2_PREFIX)), id).toBe(true);
      expect(isStarterFileUri(a.lods[3]!.uri), id).toBe(true);
      expect(a.materialSlots.length, id).toBe(1);
      const slot = a.materialSlots[0]!;
      expect(slot.uvMode, id).toBe("atlas");
      const m = STARTER_CATALOG.materials.find((x) => x.id === slot.defaultMaterialId) as MaterialDef;
      expect([m.source.provider, m.source.url], id).toEqual(["polyhaven", `https://polyhaven.com/a/${src.slug}`]);
      for (const map of ["baseColor", "normal", "orm"] as const) {
        expect(m.maps[map], `${id}/${map}`).not.toBeNull();
        expect((m.files?.[map]?.full ?? []).map((f) => f.resolutionPx), `${id}/${map}`).toEqual([1024, 2048]);
        for (const f of m.files?.[map]?.full ?? []) expect(f.uri, `${id}/${map}`).toMatch(new RegExp(`^https://dl\\.polyhaven\\.org/file/ph-assets/Models/jpg/[12]k/${src.slug}/`));
      }
      // le GLB N0 nomme son matériau par l'emplacement et garde les UV de l'atlas du scan
      const glb = readFileSync(join(FILES, starterFilePath(a.lods[3]!.uri) as string));
      const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8")) as { materials: Array<{ name: string; extras?: { terraloom?: { uvMode?: string } } }> };
      expect(json.materials.map((x) => [x.name, x.extras?.terraloom?.uvMode]), id).toEqual([[slot.slot, "atlas"]]);
    }
  });

  it("l'arbre construit : LOD stricts, imposteur, emplacements nommés comme dans ses GLB, texturé", () => {
    const oak = STARTER_CATALOG.assets.find((a) => a.id === "starter.tree.oak")!;
    expect(oak.lods.map((l) => l.level)).toEqual([0, 1, 2]);
    expect(oak.imposter).toMatchObject({ kind: "billboard", views: ASSET_STANDARD.imposterViews, framePx: ASSET_STANDARD.imposterFramePx, minScreenHeight: 0 });
    expect(oak.recipe).toMatchObject({ generatorId: "veg.tree_broadleaf", seed: 7 });
    expect(oak.materialSlots.map((s) => [s.slot, s.uvMode])).toEqual([["bark.rough", "metric"], ["foliage.broadleaf", "atlas"]]);
    // LOD0, LOD1 et l'imposteur en N2 ; le LOD2 en N0 (repli hors ligne)
    expect(oak.lods.map((l) => (l.uri.startsWith(STARTER_N2_PREFIX) ? "N2" : isStarterFileUri(l.uri) ? "N0" : "?"))).toEqual(["N2", "N2", "N0"]);
    expect(oak.imposter?.baseColor.uri).toBe(starterN2Uri("starter.tree.oak.imposter_baseColor.png"));
    // le GLB nomme ses matériaux par emplacement : la liaison des matériaux en dépend
    const glb = readFileSync(join(FILES, "assets/starter.tree.oak/lod2.glb"));
    const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8")) as { materials: Array<{ name: string; alphaMode?: string; doubleSided?: boolean }> };
    expect(json.materials.map((m) => m.name).sort()).toEqual(oak.materialSlots.map((s) => s.slot).sort());
    expect(json.materials.find((m) => m.name === "foliage.broadleaf")).toMatchObject({ alphaMode: "MASK", doubleSided: true });
    const leaves = STARTER_CATALOG.materials.find((m) => m.id === "foliage.broadleaf.green")!;
    expect(leaves).toMatchObject({ alphaMode: "mask", doubleSided: true });
    expect(leaves.maps.baseColor).not.toBeNull();
  });

  // ---- lot 3A : poids et scans (ARCHITECTURE.md §2.4)

  it("budget N0 : files/ tient sous 8 Mo", () => {
    const total = Object.values(STARTER_FILES).reduce((s, f) => s + f.bytes, 0);
    expect(total).toBeLessThanOrEqual(8 * 1024 * 1024);
  });

  it("aperçus : 512 px au plus (l'atlas de rameau 1K est en N2 depuis le lot 3C-1)", () => {
    const side = (data: Buffer): number => {
      if (data.readUInt32BE(0) === 0x89504e47) return Math.max(data.readUInt32BE(16), data.readUInt32BE(20));
      // JPEG : premier segment SOF0..SOF2
      let o = 2;
      while (o < data.length) {
        const marker = data.readUInt16BE(o);
        const length = data.readUInt16BE(o + 2);
        if (marker >= 0xffc0 && marker <= 0xffc2) return Math.max(data.readUInt16BE(o + 5), data.readUInt16BE(o + 7));
        o += 2 + length;
      }
      throw new Error("JPEG sans segment SOF");
    };
    for (const m of STARTER_CATALOG.materials) {
      for (const uri of Object.values(m.maps)) {
        if (uri === null) continue;
        const px = side(readFileSync(join(FILES, starterFilePath(uri) as string)));
        expect(px, uri).toBeLessThanOrEqual(512);
      }
    }
  });

  it("surfaces naturelles texturées : des scans CC0, versions complètes N1 en 1K et 2K à côté de chaque aperçu", () => {
    const textured = STARTER_CATALOG.materials.filter((m) => Object.values(m.maps).some((u) => u !== null));
    expect(textured.map((m) => m.id).sort()).toEqual([
      "bark.branch.dry",
      "bark.oak.rough",
      "bark.scan.dead_tree_trunk",
      "bark.scan.dead_tree_trunk_02",
      "bark.scan.dry_branches_medium_01",
      "bark.scan.tree_stump_01",
      "bark.scan.tree_stump_02",
      "foliage.broadleaf.green",
      "foliage.fern.green",
      "foliage.grass.meadow",
      "foliage.moss.green",
      "foliage.scan.shrub_02",
      "ground.dirt.packed",
      "ground.forest.litter",
      "ground.grass.meadow",
      "ground.mud.bank",
      "ground.river.pebbles",
      "ground.rock.granite",
      "ground.rock.scree",
      "rock.scan.boulder_01",
      "rock.scan.rock_07",
      "rock.scan.rock_09",
      "rock.scan.rock_face_01",
      "rock.scan.rock_face_02",
      "rock.scan.rock_moss_set_01",
      "rock.scan.rock_moss_set_02",
    ]);
    for (const m of textured) {
      expect(m.source.provider, m.id).not.toBe("procedural");
      if (m.id === "foliage.broadleaf.green") {
        // atlas composé par Terraloom : version complète 1K en N2, aperçu 512 px en N0
        const n2 = (map: string, ext: string) => {
          const name = `foliage.broadleaf.green.${map}.${ext}`;
          return { full: [{ uri: starterN2Uri(name), sha256: STARTER_N2_FILES[name]!.sha256, bytes: STARTER_N2_FILES[name]!.bytes, resolutionPx: 1024 }] };
        };
        expect(m.files, m.id).toEqual({ baseColor: n2("baseColor", "png"), normal: n2("normal", "jpg"), orm: n2("orm", "jpg") });
        continue;
      }
      if (COVER_MATERIALS.includes(m.id) || m.id.includes(".scan.")) continue; // contrôlés à part (couvert de sol, scans de modèles)
      // lot R2 : les sols ont aussi leur hauteur (mélange par hauteur), en 1K et 2K chez l'éditeur
      const maps = m.id.startsWith("ground.") ? (["baseColor", "normal", "orm", "height"] as const) : (["baseColor", "normal", "orm"] as const);
      for (const map of maps) {
        expect(m.maps[map], `${m.id}/${map}`).not.toBeNull();
        const full = m.files?.[map]?.full ?? [];
        expect(full.map((f) => f.resolutionPx), `${m.id}/${map}`).toEqual([1024, 2048]);
        for (const f of full) expect(f.uri, `${m.id}/${map}`).toMatch(/^https:\/\/dl\.polyhaven\.org\/file\/ph-assets\/Textures\/jpg\/[12]k\//);
      }
    }
  });

  // ---- lot 3B : couvert de sol 3D
  it("couvert de sol : textures de modèles Poly Haven (couleur, couverture, ORM) en 1K et 2K, aperçu de couverture en PNG", () => {
    for (const id of COVER_MATERIALS) {
      const m = STARTER_CATALOG.materials.find((x) => x.id === id) as MaterialDef;
      expect(m.source.provider, id).toBe("polyhaven");
      const maps = id === "bark.branch.dry" ? (["baseColor", "orm"] as const) : (["baseColor", "opacity", "orm"] as const);
      for (const map of maps) {
        expect(m.maps[map], `${id}/${map}`).toBe(starterFileUri(`materials/${id}/${map}.${map === "opacity" ? "png" : "jpg"}`));
        const full = m.files?.[map]?.full ?? [];
        expect(full.map((f) => f.resolutionPx), `${id}/${map}`).toEqual([1024, 2048]);
        for (const f of full) expect(f.uri, `${id}/${map}`).toMatch(/^https:\/\/dl\.polyhaven\.org\/file\/ph-assets\/Models\/jpg\/[12]k\/[a-z0-9_]+\/[a-z0-9_]+\.jpg$/);
      }
      if (id !== "bark.branch.dry") expect([m.alphaMode, m.doubleSided, m.translucency > 0], id).toEqual(["mask", true, true]);
    }
  });

  it("couvert de sol : maillages générés dans le budget vegetation_ground, un seul LOD, sans ombre, jamais dispersés", () => {
    const cover = STARTER_CATALOG.assets.filter((a) => a.tags.includes("groundcover"));
    expect(cover.map((a) => a.id).sort()).toEqual(["starter.cover.fern", "starter.cover.grass_clump", "starter.cover.grass_tuft", "starter.cover.moss", "starter.cover.twigs"]);
    for (const a of cover) {
      expect(a.category, a.id).toBe("vegetation_ground");
      expect(a.lods.length, a.id).toBe(1);
      expect(a.lods[0]!.triangles, a.id).toBeLessThanOrEqual(ASSET_STANDARD.maxTriangles.vegetation_ground);
      expect(starterFile(a.lods[0]!.uri), a.id).not.toBeNull();
      expect(a.castShadows, a.id).toBe(false);
      for (const s of a.materialSlots) expect([s.uvMode, STARTER_CATALOG.materials.some((m) => m.id === s.defaultMaterialId)], a.id).toEqual(["atlas", true]);
    }
    for (const b of STARTER_CATALOG.biomes)
      for (const l of b.scatterLayers) expect(l.assetTags.includes("groundcover") || l.assetIds.some((id) => id.startsWith("starter.cover.")), `${b.id}/${l.id}`).toBe(false);
    const forest = STARTER_CATALOG.biomes.find((b) => b.id === "temperate_forest") as BiomeRule;
    expect((forest.coverLayers ?? []).map((l) => l.channel)).toEqual(["grass", "fern", "debris", "moss"]);
    for (const l of forest.coverLayers ?? []) for (const id of l.assetIds) expect(cover.some((a) => a.id === id), id).toBe(true);
    expect(forest.terrainLayers.find((r) => r.materialId === "ground.forest.litter")?.role).toBe("canopy");
  });
});

describe("à froid : le WorldSolver sans réseau ni contribution", () => {
  const solver = createWorldSolver();
  const only = (biomeId: string): MapBlueprint => ({ ...MOCK_BLUEPRINT, climate: { ...MOCK_BLUEPRINT.climate, biomes: [{ biomeId, weight: 1, anchor: null }] } });

  it("le blueprint de démonstration n'y cite aucun identifiant inconnu", () => {
    expect(validateBlueprintReferences(MOCK_BLUEPRINT, STARTER_CATALOG)).toEqual([]);
  });

  it("monde de démonstration complet : invariants prouvés, village bâti, aucun asset manquant", async () => {
    const world = await solver.solve(MOCK_BLUEPRINT, STARTER_CATALOG, { terrainResolution: 257 });
    expect(() => WorldSolutionSchema.parse(world)).not.toThrow();
    expect(world.report.invariants.filter((i) => !i.passed)).toEqual([]);
    expect(world.catalogVersion).toBe(STARTER_VERSION);
    expect(world.report.warnings.filter((w) => /no-asset|missing|palette-incomplete/.test(w.code))).toEqual([]);
    const ids = new Set(world.instances.map((i) => i.assetId));
    expect([...ids].some((id) => id.startsWith("starter.bld."))).toBe(true);
    expect(ids.has("starter.lmk.watchtower")).toBe(true);
  }, 60_000);

  it.each(STARTER_CATALOG.biomes.map((b) => b.id))("biome %s seul : monde valide et végétation posée", async (id) => {
    const world = await solver.solve(only(id), STARTER_CATALOG, { terrainResolution: 129 });
    expect(world.report.invariants.filter((i) => !i.passed)).toEqual([]);
    expect(world.terrain.biomeIds).toContain(id);
    expect(world.report.totalInstances).toBeGreaterThan(200);
    // Huit couches de sol au plus (contrats 2.4.0, lot R2) : la forêt tempérée en demande sept.
    expect(world.terrain.layers.length).toBeLessThanOrEqual(8);
  }, 60_000);
});

describe("fusion avec le catalogue publié", () => {
  const published = (o: Partial<CatalogSnapshot>): CatalogSnapshot => ({ ...EMPTY, ...o });
  const glb: AssetManifest["lods"] = [{ level: 0, uri: "assets/x/v1/lod0.glb", triangles: 100, minScreenHeight: 0.1, bytes: null, sha256: null }];

  it("catalogue publié vide (premier passage du Publisher) : le socle complet, utilisable", async () => {
    const merged = mergeWithStarter(EMPTY);
    expect(merged.version).toBe(`0123abcd+${STARTER_VERSION}`);
    expect(merged.baseUrl).toBe("https://cdn.example/");
    expect(merged.assets).toHaveLength(STARTER_CATALOG.assets.length);
    expect(() => CatalogSnapshotSchema.parse(merged)).not.toThrow();
    expect((await createWorldSolver().solve(MOCK_BLUEPRINT, merged, { terrainResolution: 129 })).report.invariants.every((i) => i.passed)).toBe(true);
  }, 60_000);

  it("une entrée publiée du même identifiant l'emporte ; le résultat ne dépend pas de l'ordre", () => {
    const mine = { ...STARTER_CATALOG.biomes[0]!, title: "Forêt publiée" };
    const merged = mergeWithStarter(published({ biomes: [mine], assets: MOCK_CATALOG.assets }));
    expect(merged.biomes.find((b) => b.id === mine.id)?.title).toBe("Forêt publiée");
    expect(mergeWithStarter(published({ biomes: [mine], assets: [...MOCK_CATALOG.assets].reverse() }))).toEqual(merged);
  });

  it("un asset publié avec maillage remplace l'équivalent du socle, pas un asset sans maillage", () => {
    const oak = STARTER_CATALOG.assets.find((a) => a.id === "starter.tree.oak")!;
    const real: AssetManifest = { ...oak, id: "veg.tree.oak_real", biomes: [], lods: glb };
    expect(mergeWithStarter(published({ assets: [real] })).assets.map((a) => a.id)).not.toContain(oak.id);
    expect(mergeWithStarter(published({ assets: [{ ...real, lods: [] }] })).assets.map((a) => a.id)).toContain(oak.id);
    expect(mergeWithStarter(published({ assets: [{ ...real, biomes: ["temperate_forest"] }] })).assets.map((a) => a.id)).toContain(oak.id);
  });

  it("un asset du socle nommé par le kit reste, même couvert", () => {
    const crate = STARTER_CATALOG.assets.find((a) => a.id === "starter.prop.crate")!;
    expect(mergeWithStarter(published({ assets: [{ ...crate, id: "prop.crate.real", lods: glb }] })).assets.map((a) => a.id)).toContain(crate.id);
  });

  it("versions : socle seul, publiée, combinée", () => {
    expect(isStarterOnly(STARTER_VERSION)).toBe(true);
    expect(parseCatalogVersion(STARTER_VERSION)).toEqual({ published: null, starter: STARTER_VERSION });
    expect(parseCatalogVersion("abc+starter-1")).toEqual({ published: "abc", starter: "starter-1" });
    expect(parseCatalogVersion("mock-2026.11.16")).toEqual({ published: "mock-2026.11.16", starter: null });
  });
});
