/**
 * Construit et indexe les fichiers livrés avec le catalogue de départ (`files/`).
 *
 *   npm --prefix packages run starter:files -- [--ground <dossier>] [--tree]
 *
 *   --ground <dossier>  convertit les cartes 1K des sols Poly Haven de `GROUND` (PNG 8 ou 16 bits, téléchargées
 *                       à la main dans <dossier>, hors du dépôt) en PNG 8 bits : baseColor, normal (OpenGL),
 *                       ORM (le fichier « arm » de Poly Haven : R occlusion, G rugosité, B métal). Seuls les
 *                       matériaux dont les trois cartes sont dans <dossier> sont reconstruits ;
 *   --tree              textures procédurales (atlas de feuilles, écorce) puis l'arbre par le pipeline du
 *                       blender-sdk en Python pur (LOD stricts, imposteur échantillonnant les textures) ;
 *   toujours            réécrit `src/files.generated.ts` : taille et SHA-256 de chaque fichier, et les
 *                       parties des manifestes produites par le pipeline (`files/assets/<id>/asset.json`).
 *
 * Les fichiers commités font foi : les reconstruire ailleurs (autre Python, autre zlib) peut changer leurs
 * octets, donc l'empreinte du catalogue et `STARTER_VERSION`. `verify` ne lance jamais ce script.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { AssetManifestSchema, type AssetManifest } from "@terraloom/contracts";
import { encodePng, type PngImage } from "@terraloom/exporters";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FILES = join(ROOT, "files");
const GENERATED = join(ROOT, "src/files.generated.ts");
const SDK_PYTHON = resolve(ROOT, "../blender-sdk/python");
const SCHEME = "terraloom-starter:";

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
    textures: { "foliage.broadleaf": "materials/foliage.broadleaf.green/baseColor.png", "bark.rough": "materials/bark.oak.rough/baseColor.png" },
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

/** PNG non entrelacé, 8 ou 16 bits, gris/RGB avec ou sans alpha -> image 8 bits (16 bits arrondis). */
function decodePngAnyDepth(bytes: Uint8Array): PngImage {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let channels = 0;
  const idat: Uint8Array[] = [];
  while (o < bytes.length) {
    const length = view.getUint32(o);
    const type = String.fromCharCode(...bytes.subarray(o + 4, o + 8));
    const body = bytes.subarray(o + 8, o + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(o + 8);
      height = view.getUint32(o + 12);
      depth = body[8] as number;
      channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[body[9] as number] ?? 0;
      if ((depth !== 8 && depth !== 16) || channels === 0 || body[12] !== 0) throw new Error("PNG non pris en charge (palette ou entrelacé)");
    } else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    o += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = (channels * depth) / 8;
  const stride = width * bpp;
  const out = new Uint8Array(stride * height);
  const prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] as number;
    const line = out.subarray(y * stride, (y + 1) * stride);
    line.set(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? (line[i - bpp] as number) : 0;
      const b = prev[i] as number;
      const c = i >= bpp ? (prev[i - bpp] as number) : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`filtre PNG inconnu ${filter}`);
      line[i] = ((line[i] as number) + add) & 0xff;
    }
    prev.set(line);
  }
  if (depth === 8) return { width, height, channels: channels as PngImage["channels"], data: out };
  const data = new Uint8Array(width * height * channels);
  for (let i = 0; i < data.length; i++) data[i] = Math.floor((((out[2 * i] as number) << 8) | (out[2 * i + 1] as number)) * 255 / 65535 + 0.5);
  return { width, height, channels: channels as PngImage["channels"], data };
}

/** Image RGB (canaux en trop retirés). */
function rgbOf(img: PngImage): PngImage {
  if (img.channels === 3) return img;
  const data = new Uint8Array(img.width * img.height * 3);
  for (let i = 0; i < img.width * img.height; i++) {
    for (let c = 0; c < 3; c++) data[i * 3 + c] = img.data[i * img.channels + (img.channels >= 3 ? c : 0)] as number;
  }
  return { width: img.width, height: img.height, channels: 3, data };
}

// ---------- sol ----------

/** Sols Poly Haven (1K) : identifiant du matériau -> préfixe des fichiers et nom de la carte de couleur. */
const GROUND: Array<{ materialId: string; prefix: string; diffuse: string }> = [
  { materialId: "ground.grass.meadow", prefix: "leafy_grass", diffuse: "diff" },
  { materialId: "ground.forest.litter", prefix: "forest_leaves_02", diffuse: "diffuse" },
  { materialId: "ground.rock.granite", prefix: "rock_face", diffuse: "diff" },
  { materialId: "ground.dirt.packed", prefix: "dirt_floor", diffuse: "diff" },
];

function buildGround(dir: string): void {
  let built = 0;
  for (const g of GROUND) {
    const maps: Array<[string, string]> = [
      [`${g.prefix}_${g.diffuse}_1k.png`, "baseColor.png"],
      [`${g.prefix}_nor_gl_1k.png`, "normal.png"],
      [`${g.prefix}_arm_1k.png`, "orm.png"],
    ];
    if (!maps.every(([source]) => existsSync(join(dir, source)))) continue;
    const out = join(FILES, "materials", g.materialId);
    for (const [source, target] of maps) {
      const img = rgbOf(decodePngAnyDepth(new Uint8Array(readFileSync(join(dir, source)))));
      if (img.width !== 1024 || img.height !== 1024) throw new Error(`${source} : 1024 × 1024 attendu`);
      write(join(out, target), encodePng(img, { level: 9 }));
    }
    console.log(`sol : ${g.materialId} (${g.prefix})`);
    built++;
  }
  if (built === 0) throw new Error(`--ground : aucune des cartes attendues dans ${dir}`);
}

// ---------- arbre ----------

function buildTrees(): void {
  mkdirSync(join(FILES, "materials/foliage.broadleaf.green"), { recursive: true });
  python(["-m", "terraloom_blender.textures", "leaf-atlas", join(FILES, "materials/foliage.broadleaf.green/baseColor.png"), "--size", "512", "--seed", "1"]);
  mkdirSync(join(FILES, "materials/bark.oak.rough"), { recursive: true });
  python(["-m", "terraloom_blender.textures", "bark", join(FILES, "materials/bark.oak.rough/baseColor.png"), join(FILES, "materials/bark.oak.rough/normal.png"), "--size", "512", "--seed", "1"]);
  console.log("textures procédurales : feuillage, écorce");
  for (const spec of BUILT) {
    const work = mkdtempSync(join(tmpdir(), "terraloom-starter-"));
    try {
      const textures = join(work, "textures");
      mkdirSync(textures);
      for (const [pbrClass, path] of Object.entries(spec.textures)) copyFileSync(join(FILES, path), join(textures, `${pbrClass}.png`));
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

const SAFE_PATH = /^(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.(?:glb|png)$/;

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
const groundAt = args.indexOf("--ground");
if (groundAt >= 0) {
  const dir = args[groundAt + 1];
  if (!dir) throw new Error("--ground attend un dossier");
  buildGround(resolve(dir));
}
if (args.includes("--tree")) buildTrees();
writeIndex();
