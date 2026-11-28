/**
 * Construit et indexe les fichiers livrés avec le catalogue de départ (`files/`, niveau N0 de
 * ARCHITECTURE.md §2.4) et l'index des versions complètes des scans (niveau N1).
 *
 *   npm --prefix packages run starter:files -- [--sources <dossier>] [--tree]
 *
 *   --sources <dossier>  télécharge (si absents de <dossier>, hors du dépôt) les scans CC0 de `SCANS` en
 *                       1K et 2K (Poly Haven, JPG publiés tels quels) et la planche de feuilles d'ambientCG ;
 *                       écrit `src/sources.generated.ts` (URL, taille, SHA-256 de chaque version complète),
 *                       les APERÇUS N0 (512 px, réduits en espace linéaire depuis le 2K, JPG) et l'atlas de
 *                       rameau composé à partir des feuilles scannées (`leaf-atlas.ts`) ;
 *                       avec `--sources`, aussi les quatre scans du COUVERT DE SOL (lot 3B : modèles Poly Haven
 *                       dont seules les textures servent, en JPG publiés tels quels) ;
 *   --tree              l'arbre par le pipeline du blender-sdk en Python pur (LOD stricts, imposteur
 *                       échantillonnant l'atlas de feuilles et l'écorce) ;
 *   --cover             les maillages du couvert de sol (`cover-meshes.ts`, géométrie générée) ;
 *   toujours            réécrit `src/files.generated.ts` : taille et SHA-256 de chaque fichier, et les
 *                       parties des manifestes produites par le pipeline (`files/assets/<id>/asset.json`).
 *
 * Les fichiers commités font foi : les reconstruire ailleurs (autre Python, autre zlib, autre encodeur
 * JPEG) peut changer leurs octets, donc l'empreinte du catalogue et `STARTER_VERSION`. `verify` ne lance
 * jamais ce script.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ASSET_STANDARD, AssetManifestSchema, type AssetManifest, type TextureFile } from "@terraloom/contracts";
import { decodePng, encodePng } from "@terraloom/exporters";
import { COVER_ASSETS, encodeGlb } from "./cover-meshes";
import { decodeJpeg, downsample, encodeJpeg, meanLinear, readZip, type MapKind, type Raster } from "./images";
import { composeLeafAtlas } from "./leaf-atlas";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FILES = join(ROOT, "files");
const GENERATED = join(ROOT, "src/files.generated.ts");
const SOURCES_GENERATED = join(ROOT, "src/sources.generated.ts");
const SDK_PYTHON = resolve(ROOT, "../blender-sdk/python");
const SCHEME = "terraloom-starter:";
/** Identifiant envoyé aux éditeurs (Poly Haven demande un User-Agent propre au logiciel). */
const USER_AGENT = "terraloom-starter-build";

// ---------- assets construits par le pipeline ----------

interface BuiltSpec {
  id: string;
  title: string;
  category: AssetManifest["category"];
  recipe: NonNullable<AssetManifest["recipe"]>;
  /** Textures de matériaux échantillonnées par l'imposteur : classe PBR de l'emplacement -> fichier de `files/`. */
  textures: Record<string, string>;
}

const BUILT: BuiltSpec[] = [
  {
    id: "starter.tree.oak",
    title: "Chêne",
    category: "vegetation_tree",
    recipe: { recipeVersion: 1, generatorId: "veg.tree_broadleaf", generatorVersion: 1, seed: 7, params: { heightM: 12, crownRadiusM: 4.5, trunkRadiusM: 0.35, branchLevels: 3, leafDensity: 1 } },
    textures: { "foliage.broadleaf": "materials/foliage.broadleaf.green/baseColor.png", "bark.rough": "materials/bark.oak.rough/baseColor.jpg" },
  },
];

// ---------- utilitaires ----------

const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

function write(path: string, data: Uint8Array | string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, data);
}

function python(args: string[]): void {
  const exe = process.env.PYTHON?.trim() || "python";
  const r = spawnSync(exe, args, { cwd: SDK_PYTHON, encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  if (r.status !== 0) throw new Error(`python ${args.join(" ")} : code ${r.status}\n${r.stdout}${r.stderr}`);
}

/** Fichier téléchargé une fois dans le dossier des sources (hors du dépôt), puis relu. */
async function fetchOnce(dir: string, name: string, url: string): Promise<Uint8Array> {
  const path = join(dir, name);
  if (existsSync(path)) return new Uint8Array(readFileSync(path));
  const response = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!response.ok) throw new Error(`${url} : HTTP ${response.status}`);
  const data = new Uint8Array(await response.arrayBuffer());
  write(path, data);
  console.log(`  téléchargé : ${name} (${(data.byteLength / 1e6).toFixed(2)} Mo)`);
  return data;
}

const asPng = (img: Raster) => ({ width: img.width, height: img.height, channels: img.channels, data: img.data });

// ---------- scans CC0 (N1) et aperçus (N0) ----------

type MapName = "baseColor" | "normal" | "orm" | "opacity";
const MAP_KIND: Record<MapName, MapKind> = { baseColor: "color", normal: "normal", orm: "data", opacity: "data" };
/** Résolutions proposées : au-delà de 2K, la densité de texels dépasse déjà largement le standard (512 px/m). */
const RESOLUTIONS = [1024, 2048] as const;
const PREVIEW_PX = 512;
const PREVIEW_QUALITY = 90;

/** Scans Poly Haven : identifiant du matériau -> asset et suffixe de chaque carte (JPG publiés). */
const SCANS: Array<{ materialId: string; asset: string; maps: Partial<Record<MapName, string>> }> = [
  { materialId: "ground.grass.meadow", asset: "forrest_ground_01", maps: { baseColor: "diff", normal: "nor_gl", orm: "arm" } },
  { materialId: "ground.forest.litter", asset: "forest_leaves_02", maps: { baseColor: "diffuse", normal: "nor_gl", orm: "arm" } },
  { materialId: "ground.rock.granite", asset: "mossy_rock", maps: { baseColor: "diff", normal: "nor_gl", orm: "arm" } },
  { materialId: "ground.dirt.packed", asset: "dirt_floor", maps: { baseColor: "diff", normal: "nor_gl", orm: "arm" } },
  { materialId: "bark.oak.rough", asset: "bark_brown_02", maps: { baseColor: "diff", normal: "nor_gl", orm: "arm" } },
];
const polyhavenUrl = (asset: string, map: string, px: number): string => {
  const k = `${px / 1024}k`;
  return `https://dl.polyhaven.org/file/ph-assets/Textures/jpg/${k}/${asset}/${asset}_${map}_${k}.jpg`;
};

/**
 * Couvert de sol (lot 3B) : textures de MODÈLES Poly Haven (dossier « Models »), publiées en JPG
 * (couleur, ARM = ORM, couverture « Alpha » : le PNG publié est en 16 bits, le JPG en 8 bits) ; l'aperçu
 * N0 de la couverture est un PNG gris 8 bits, sans perte.
 * `grass_medium_01` a aussi une couleur sèche (`dry_diff`), gardée en réserve pour d'autres saisons.
 */
const COVER_SCANS: Array<{ materialId: string; asset: string; maps: Partial<Record<MapName, { name: string; ext: "jpg" | "png" }>> }> = [
  { materialId: "foliage.grass.meadow", asset: "grass_medium_01", maps: { baseColor: { name: "diff", ext: "jpg" }, opacity: { name: "alpha", ext: "jpg" }, orm: { name: "arm", ext: "jpg" } } },
  { materialId: "foliage.fern.green", asset: "fern_02", maps: { baseColor: { name: "diff", ext: "jpg" }, opacity: { name: "alpha", ext: "jpg" }, orm: { name: "arm", ext: "jpg" } } },
  { materialId: "foliage.moss.green", asset: "moss_01", maps: { baseColor: { name: "diff", ext: "jpg" }, opacity: { name: "alpha", ext: "jpg" }, orm: { name: "arm", ext: "jpg" } } },
  { materialId: "bark.branch.dry", asset: "dry_branches_medium_01", maps: { baseColor: { name: "diff", ext: "jpg" }, orm: { name: "arm", ext: "jpg" } } },
];
const polyhavenModelUrl = (asset: string, map: string, ext: "jpg" | "png", px: number): string => {
  const k = `${px / 1024}k`;
  return `https://dl.polyhaven.org/file/ph-assets/Models/${ext}/${k}/${asset}/${asset}_${map}_${k}.${ext}`;
};

/** Décode un scan publié (JPG ou PNG 8 bits) en `channels` canaux. */
function decodeScan(data: Uint8Array, ext: "jpg" | "png", channels: 1 | 3): Raster {
  if (ext === "jpg") return decodeJpeg(data, channels);
  const png = decodePng(data);
  const n = png.width * png.height;
  const out = new Uint8Array(n * channels);
  for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) out[i * channels + c] = png.data[i * png.channels + Math.min(c, png.channels - 1)] as number;
  return { width: png.width, height: png.height, channels, data: out };
}

/** Planche de feuilles scannées (ambientCG, CC0) dont est composé l'atlas de rameau. */
const LEAF_SHEET = { materialId: "foliage.broadleaf.green", zip: "LeafSet009_2K-JPG.zip", url: "https://ambientcg.com/get?file=LeafSet009_2K-JPG.zip", prefix: "LeafSet009_2K-JPG", atlasPx: 1024, seed: 1 };

async function buildSources(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const index: Record<string, Partial<Record<MapName, TextureFile[]>>> = {};
  const means: Record<string, [number, number, number]> = {};
  for (const scan of SCANS) {
    const out = join(FILES, "materials", scan.materialId);
    rmSync(out, { recursive: true, force: true });
    const entry: Partial<Record<MapName, TextureFile[]>> = {};
    index[scan.materialId] = entry;
    for (const map of Object.keys(scan.maps) as MapName[]) {
      const versions: TextureFile[] = [];
      let full: Uint8Array | null = null;
      for (const px of RESOLUTIONS) {
        const url = polyhavenUrl(scan.asset, scan.maps[map] as string, px);
        const data = await fetchOnce(dir, url.slice(url.lastIndexOf("/") + 1), url);
        versions.push({ uri: url, sha256: sha256(data), bytes: data.byteLength, resolutionPx: px });
        if (px === 2048) full = data;
      }
      entry[map] = versions;
      if (full === null) throw new Error(`${scan.asset} ${map} : version 2K absente`);
      const decoded = decodeJpeg(full, 3);
      if (decoded.width !== 2048 || decoded.height !== 2048) throw new Error(`${scan.asset} ${map} : 2048 × 2048 attendu`);
      const preview = downsample(decoded, decoded.width / PREVIEW_PX, MAP_KIND[map]);
      if (map === "baseColor") means[scan.materialId] = meanLinear(preview);
      write(join(out, `${map}.jpg`), encodeJpeg(preview, PREVIEW_QUALITY));
    }
    console.log(`scan : ${scan.materialId} (${scan.asset}), aperçus ${PREVIEW_PX} px`);
  }
  // Couvert de sol : aperçus N0 (couleur et ORM en JPG, couverture en PNG gris), versions N1 indexées.
  for (const scan of COVER_SCANS) {
    const out = join(FILES, "materials", scan.materialId);
    rmSync(out, { recursive: true, force: true });
    const entry: Partial<Record<MapName, TextureFile[]>> = {};
    index[scan.materialId] = entry;
    const previews: Partial<Record<MapName, Raster>> = {};
    for (const map of Object.keys(scan.maps) as MapName[]) {
      const spec = scan.maps[map]!;
      const versions: TextureFile[] = [];
      let full: Uint8Array | null = null;
      for (const px of RESOLUTIONS) {
        const url = polyhavenModelUrl(scan.asset, spec.name, spec.ext, px);
        const data = await fetchOnce(dir, url.slice(url.lastIndexOf("/") + 1), url);
        versions.push({ uri: url, sha256: sha256(data), bytes: data.byteLength, resolutionPx: px });
        if (px === 2048) full = data;
      }
      entry[map] = versions;
      if (full === null) throw new Error(`${scan.asset} ${map} : version 2K absente`);
      const decoded = decodeScan(full, spec.ext, map === "opacity" ? 1 : 3);
      if (decoded.width !== 2048 || decoded.height !== 2048) throw new Error(`${scan.asset} ${map} : 2048 × 2048 attendu`);
      const preview = downsample(decoded, decoded.width / PREVIEW_PX, MAP_KIND[map]);
      previews[map] = preview;
      // aperçu de la couverture en PNG gris, sans perte (bords nets des cartes) ; le reste en JPG
      if (map === "opacity") write(join(out, "opacity.png"), encodePng(asPng(preview), { level: 9 }));
      else write(join(out, `${map}.jpg`), encodeJpeg(preview, PREVIEW_QUALITY));
    }
    // Couleur de secours : moyenne de la couleur pondérée par la couverture.
    const color = previews.baseColor!;
    const opacity = previews.opacity;
    const rgba = new Uint8Array(color.width * color.height * 4);
    for (let i = 0; i < color.width * color.height; i++) {
      rgba[i * 4] = color.data[i * 3] as number;
      rgba[i * 4 + 1] = color.data[i * 3 + 1] as number;
      rgba[i * 4 + 2] = color.data[i * 3 + 2] as number;
      rgba[i * 4 + 3] = opacity ? (opacity.data[i] as number) : 255;
    }
    means[scan.materialId] = meanLinear({ width: color.width, height: color.height, channels: 4, data: rgba });
    console.log(`couvert : ${scan.materialId} (${scan.asset}), aperçus ${PREVIEW_PX} px`);
  }

  // Atlas de rameau : fichier DÉRIVÉ (composé par Terraloom), donc embarqué tant que N2 n'existe pas.
  const zip = readZip(await fetchOnce(dir, LEAF_SHEET.zip, LEAF_SHEET.url));
  const part = (name: string): Uint8Array => {
    const data = zip.get(`${LEAF_SHEET.prefix}_${name}.jpg`);
    if (!data) throw new Error(`${LEAF_SHEET.zip} : ${name} absent`);
    return data;
  };
  const atlas = composeLeafAtlas(
    { color: decodeJpeg(part("Color"), 3), opacity: decodeJpeg(part("Opacity"), 1), normal: decodeJpeg(part("NormalGL"), 3), roughness: decodeJpeg(part("Roughness"), 1) },
    LEAF_SHEET.atlasPx,
    LEAF_SHEET.seed,
  );
  const leafDir = join(FILES, "materials", LEAF_SHEET.materialId);
  rmSync(leafDir, { recursive: true, force: true });
  write(join(leafDir, "baseColor.png"), encodePng(asPng(atlas.baseColor), { level: 9 }));
  write(join(leafDir, "normal.jpg"), encodeJpeg(atlas.normal, PREVIEW_QUALITY));
  write(join(leafDir, "orm.jpg"), encodeJpeg(atlas.orm, PREVIEW_QUALITY));
  means[LEAF_SHEET.materialId] = meanLinear(atlas.baseColor);
  console.log(`atlas de rameau : ${LEAF_SHEET.atlasPx} px, composé de ${LEAF_SHEET.zip}`);

  const json = (v: unknown): string => JSON.stringify(v, null, 2);
  const round = (c: [number, number, number]) => c.map((v) => Math.round(v * 1000) / 1000);
  const meansOut = Object.fromEntries(Object.entries(means).map(([k, v]) => [k, round(v)]));
  write(
    SOURCES_GENERATED,
    `/**
 * GÉNÉRÉ par \`npm --prefix packages run starter:files -- --sources <dossier>\` (starter-catalog/scripts/build-files.ts).
 * Ne pas modifier à la main : relancer le script.
 */
import type { TextureFile } from "@terraloom/contracts";

/** Versions complètes (niveau N1) des cartes des scans : identifiant du matériau -> carte -> versions. */
export const STARTER_SCAN_FILES: Readonly<Record<string, Readonly<Partial<Record<"baseColor" | "normal" | "orm" | "opacity", readonly TextureFile[]>>>>> = ${json(index)};

/** Couleur moyenne linéaire de chaque aperçu de couleur (couleur de secours du matériau). */
export const STARTER_SCAN_MEANS: Readonly<Record<string, readonly [number, number, number]>> = ${json(meansOut)};
`,
  );
}

// ---------- arbre ----------

function buildTrees(): void {
  for (const spec of BUILT) {
    const work = mkdtempSync(join(tmpdir(), "terraloom-starter-"));
    try {
      const textures = join(work, "textures");
      mkdirSync(textures);
      // L'imposteur (Python pur) ne lit que le PNG : un aperçu JPG y est recopié en PNG.
      for (const [pbrClass, path] of Object.entries(spec.textures)) {
        const data = new Uint8Array(readFileSync(join(FILES, path)));
        writeFileSync(join(textures, `${pbrClass}.png`), path.endsWith(".jpg") ? encodePng(asPng(decodeJpeg(data, 3)), { level: 1 }) : data);
      }
      writeFileSync(join(work, "recipe.json"), JSON.stringify(spec.recipe));
      writeFileSync(join(work, "asset.json"), JSON.stringify({ id: spec.id, title: spec.title, category: spec.category }));
      python(["-m", "terraloom_blender.runtime", "--dry-run", join(work, "recipe.json"), join(work, "out"), "--asset", join(work, "asset.json"), "--no-thumbnails", "--textures", textures]);
      const target = join(FILES, "assets", spec.id);
      rmSync(target, { recursive: true, force: true });
      for (const name of readdirSync(join(work, "out")).sort()) {
        if (/^lod\d\.glb$|^imposter_(?:baseColor|normal)\.png$/.test(name)) write(join(target, name), readFileSync(join(work, "out", name)));
      }
      write(join(target, "asset.json"), readFileSync(join(work, "out/manifest.json")));
      const report = JSON.parse(readFileSync(join(work, "out/build.json"), "utf8")) as { pipeline: { lods: Array<{ triangles: number }> } };
      console.log(`${spec.id} : ${report.pipeline.lods.map((l) => l.triangles).join(" -> ")} triangles, puis l'imposteur`);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
}

// ---------- couvert de sol ----------

/** Maillages générés du couvert : `lod0.glb` et un `asset.json` réduit (bornes, triangles). */
function buildCover(): void {
  for (const spec of COVER_ASSETS) {
    const mesh = spec.build();
    if (mesh.triangles > ASSET_STANDARD.maxTriangles.vegetation_ground)
      throw new Error(`${spec.id} : ${mesh.triangles} triangles pour un budget de ${ASSET_STANDARD.maxTriangles.vegetation_ground}`);
    const target = join(FILES, "assets", spec.id);
    rmSync(target, { recursive: true, force: true });
    write(join(target, "lod0.glb"), encodeGlb(mesh, spec.doubleSided, spec.alphaMask));
    write(join(target, "asset.json"), JSON.stringify({ bounds: mesh.bounds, triangles: mesh.triangles }));
    console.log(`${spec.id} : ${mesh.triangles} triangles`);
  }
}

// ---------- index ----------

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(path));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

const SAFE_PATH = /^(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.(?:glb|png|jpg)$/;

function writeIndex(): void {
  const index: Record<string, { bytes: number; sha256: string }> = {};
  const paths = existsSync(FILES) ? walk(FILES).map((p) => relative(FILES, p).split("\\").join("/")).sort() : [];
  for (const path of paths) {
    if (path.endsWith("asset.json")) continue;
    if (!SAFE_PATH.test(path) || path.split("/").includes("..")) throw new Error(`nom de fichier refusé dans files/ : ${path}`);
    const data = new Uint8Array(readFileSync(join(FILES, path)));
    index[path] = { bytes: data.byteLength, sha256: sha256(data) };
  }
  const uri = (path: string): string => {
    if (!(path in index)) throw new Error(`fichier absent de l'index : ${path}`);
    return `${SCHEME}${path}`;
  };
  const built: Record<string, Pick<AssetManifest, "bounds" | "lods" | "imposter" | "recipe">> = {};
  for (const spec of BUILT) {
    const source = join(FILES, "assets", spec.id, "asset.json");
    if (!existsSync(source)) continue;
    const m = AssetManifestSchema.parse(JSON.parse(readFileSync(source, "utf8")));
    const file = (name: string) => `assets/${spec.id}/${name}`;
    built[spec.id] = {
      bounds: m.bounds,
      lods: m.lods.map((l) => {
        const path = file(`lod${l.level}.glb`);
        return { ...l, uri: uri(path), bytes: index[path]!.bytes, sha256: index[path]!.sha256 };
      }),
      imposter:
        m.imposter === null
          ? null
          : {
              ...m.imposter,
              baseColor: { uri: uri(file("imposter_baseColor.png")), ...index[file("imposter_baseColor.png")]! },
              normal: m.imposter.normal === null ? null : { uri: uri(file("imposter_normal.png")), ...index[file("imposter_normal.png")]! },
            },
      recipe: m.recipe,
    };
  }
  for (const spec of COVER_ASSETS) {
    const source = join(FILES, "assets", spec.id, "asset.json");
    if (!existsSync(source)) continue;
    const m = JSON.parse(readFileSync(source, "utf8")) as { bounds: AssetManifest["bounds"]; triangles: number };
    const path = `assets/${spec.id}/lod0.glb`;
    built[spec.id] = {
      bounds: m.bounds,
      lods: [{ level: 0, uri: uri(path), bytes: index[path]!.bytes, sha256: index[path]!.sha256, triangles: m.triangles, minScreenHeight: ASSET_STANDARD.lodScreenHeights[0] }],
      imposter: null,
      recipe: null,
    };
  }
  const json = (v: unknown): string => JSON.stringify(v, null, 2);
  const text = `/**
 * GÉNÉRÉ par \`npm --prefix packages run starter:files\` (starter-catalog/scripts/build-files.ts).
 * Ne pas modifier à la main : relancer le script.
 */
import type { AssetManifest } from "@terraloom/contracts";

/** Chemin relatif à \`files/\` -> taille et SHA-256. */
export const STARTER_FILE_INDEX: Readonly<Record<string, { bytes: number; sha256: string }>> = ${json(index)};

/** Parties d'un manifeste d'asset produites par le pipeline du blender-sdk, par identifiant d'asset. */
export const STARTER_BUILT_ASSETS: Readonly<Record<string, Pick<AssetManifest, "bounds" | "lods" | "imposter" | "recipe">>> = ${json(built)};
`;
  writeFileSync(GENERATED, text);
  const total = Object.values(index).reduce((s, f) => s + f.bytes, 0);
  console.log(`index : ${paths.filter((p) => !p.endsWith("asset.json")).length} fichiers, ${(total / 1e6).toFixed(2)} Mo`);
}

// ---------- programme ----------

const args = process.argv.slice(2);
const sourcesAt = args.indexOf("--sources");
if (sourcesAt >= 0) {
  const dir = args[sourcesAt + 1];
  if (!dir) throw new Error("--sources attend un dossier");
  await buildSources(resolve(dir));
}
if (args.includes("--tree")) buildTrees();
if (args.includes("--cover")) buildCover();
writeIndex();
