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
 *   --only <liste>      avec --sources : ne traite que les scans de sol listés (`<matériau>` ou
 *                       `<matériau>:<carte>+<carte>`, séparés par des virgules) et garde tel quel tout le reste
 *                       de l'index (ni couvert, ni atlas de rameau) : on n'ajoute que ce qui manque (lot R2) ;
 *   --tree              l'arbre par le pipeline du blender-sdk en Python pur (LOD stricts, imposteur
 *                       échantillonnant l'atlas de feuilles et l'écorce) ;
 *   --cover             les maillages du couvert de sol (`cover-meshes.ts`, géométrie générée) ;
 *   --models <dossier>  les SCANS de modèles (lot 3C, `MODEL_SCANS`) : glTF 1K de Poly Haven téléchargés dans
 *                       <dossier> (hors du dépôt) et épinglés (URL, taille, SHA-256 dans `src/models.generated.ts` ;
 *                       un fichier changé chez l'éditeur arrête le script), normalisés par Blender 4.5 LTS
 *                       (`TERRALOOM_BLENDER`, module `ingest.py` du blender-sdk) ; textures du scan en N1 chez
 *                       l'éditeur (JPG 1K et 2K) avec des aperçus N0 de 256 px ; les scans « solides » (rochers, bois
 *                       mort) sont réduits par meshoptimizer (`meshopt-lods.mjs`, lot S1, D-034), le feuillage par
 *                       Blender ;
 *   --n2                range en N2 ce que le socle embarquait faute de mieux (LOD0, LOD1 et imposteur du chêne,
 *                       atlas de rameau 1K) et laisse en N0 un aperçu de 512 px de l'atlas ;
 *   toujours            réécrit `src/files.generated.ts` : taille et SHA-256 de chaque fichier N0 (`files/`) et
 *                       N2 (`n2/`, ignoré par Git : c'est la source de la release `STARTER_N2_RELEASE`), et les
 *                       parties des manifestes produites par le pipeline (`files/assets/<id>/asset.json`).
 *
 * Niveaux d'un asset construit (ARCHITECTURE.md §2.4) : ses LOD lourds et son imposteur en N2, son DERNIER
 * niveau maillé en N0 (repli hors ligne, `N0_MAX_BYTES` au plus pour un scan).
 *
 * Les fichiers commités font foi : les reconstruire ailleurs (autre Python, autre zlib, autre encodeur
 * JPEG) peut changer leurs octets, donc l'empreinte du catalogue et `STARTER_VERSION`. `verify` ne lance
 * jamais ce script.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ASSET_STANDARD, AssetManifestSchema, type AssetManifest, type LodLevel, type TextureFile } from "@terraloom/contracts";
import { decodePng, encodePng } from "@terraloom/exporters";
import { STARTER_N2_PREFIX, STARTER_N2_RELEASE } from "../src/files";
import { STARTER_MODEL_SOURCES } from "../src/models.generated";
import { STARTER_SCAN_FILES, STARTER_SCAN_MEANS } from "../src/sources.generated";
import { COVER_ASSETS, encodeGlb } from "./cover-meshes";
import { decodeJpeg, downsample, encodeJpeg, meanLinear, readZip, type MapKind, type Raster } from "./images";
import { composeLeafAtlas } from "./leaf-atlas";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FILES = join(ROOT, "files");
const GENERATED = join(ROOT, "src/files.generated.ts");
const SOURCES_GENERATED = join(ROOT, "src/sources.generated.ts");
const MODELS_GENERATED = join(ROOT, "src/models.generated.ts");
/** Fichiers N2 : source de la release, hors de Git (`.gitignore` du paquet). */
const N2 = join(ROOT, "n2");
const SDK_PYTHON = resolve(ROOT, "../blender-sdk/python");
const INGEST_PY = join(SDK_PYTHON, "terraloom_blender/ingest.py");
/** Plafond du repli N0 d'un scan (dernier niveau maillé), contrôlé aussi par les tests du socle. */
const N0_MAX_BYTES = 48 * 1024;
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
  /** Niveau gardé en N0 (repli hors ligne) ; les autres niveaux et l'imposteur vont en N2. */
  n0Level: number;
}

const BUILT: BuiltSpec[] = [
  {
    id: "starter.tree.oak",
    title: "Chêne",
    category: "vegetation_tree",
    recipe: { recipeVersion: 1, generatorId: "veg.tree_broadleaf", generatorVersion: 1, seed: 7, params: { heightM: 12, crownRadiusM: 4.5, trunkRadiusM: 0.35, branchLevels: 3, leafDensity: 1 } },
    textures: { "foliage.broadleaf": "materials/foliage.broadleaf.green/baseColor.png", "bark.rough": "materials/bark.oak.rough/baseColor.jpg" },
    n0Level: 2,
  },
];

/** Nom d'un fichier N2 d'asset dans la release (une release n'a pas de dossiers). */
const n2Name = (assetId: string, file: string): string => `${assetId}.${file}`;

/** Textures composées par Terraloom publiées en N2 (version complète) ; l'aperçu reste en N0. */
const N2_TEXTURES: Array<{ materialId: string; map: "baseColor" | "normal" | "orm"; name: string; resolutionPx: number; n0: string }> = [
  { materialId: "foliage.broadleaf.green", map: "baseColor", name: "foliage.broadleaf.green.baseColor.png", resolutionPx: 1024, n0: "materials/foliage.broadleaf.green/baseColor.png" },
  { materialId: "foliage.broadleaf.green", map: "normal", name: "foliage.broadleaf.green.normal.jpg", resolutionPx: 1024, n0: "materials/foliage.broadleaf.green/normal.jpg" },
  { materialId: "foliage.broadleaf.green", map: "orm", name: "foliage.broadleaf.green.orm.jpg", resolutionPx: 1024, n0: "materials/foliage.broadleaf.green/orm.jpg" },
];

/**
 * Scans de modèles (lot 3C) : glTF Poly Haven (CC0) normalisés par `ingest.py`. Un emplacement par scan,
 * UV d'origine (« atlas »), matériau dédié dont les textures restent celles de l'éditeur (N1).
 */
interface ModelScan {
  assetId: string;
  slug: string;
  /** Objets retenus dans le glTF (un fichier Poly Haven peut en porter plusieurs variantes). */
  objects: string[] | null;
  category: AssetManifest["category"];
  slot: string;
  kind: "solid" | "foliage";
  materialId: string;
  maps: Partial<Record<MapName, string>>;
}
const SOLID_MAPS = { baseColor: "diff", normal: "nor_gl", orm: "arm" } as const;
/** Un scan solide (rocher, bois mort) ; plusieurs assets peuvent partager un glTF (objets) et son matériau. */
const solid = (assetId: string, slug: string, category: AssetManifest["category"], slot: string, materialId: string, objects: string[] | null = null): ModelScan => ({
  assetId,
  slug,
  objects,
  category,
  slot,
  kind: "solid",
  materialId,
  maps: { ...SOLID_MAPS },
});
const MODEL_SCANS: ModelScan[] = [
  solid("starter.rock.boulder", "boulder_01", "rock", "rock.boulder", "rock.scan.boulder_01"),
  solid("starter.deadwood.stump", "tree_stump_01", "prop", "bark.stump", "bark.scan.tree_stump_01"),
  solid("starter.deadwood.trunk", "dead_tree_trunk", "prop", "bark.deadwood", "bark.scan.dead_tree_trunk"),
  { assetId: "starter.bush.shrub_02", slug: "shrub_02", objects: ["shrub_02_a"], category: "vegetation_bush", slot: "foliage.shrub", kind: "foliage", materialId: "foliage.scan.shrub_02", maps: { baseColor: "diff", normal: "nor_gl", orm: "arm", opacity: "alpha" } },
  // lot S1 : rochers moussus de sous-bois (deux planches de blocs), pierres d'éboulis, blocs de paroi (chaîne de R3)
  ...["01", "02", "03", "04", "05", "06"].map((k) => solid(`starter.rock.mossy_${k}`, "rock_moss_set_01", "rock", "rock.mossy", "rock.scan.rock_moss_set_01", [`rock_moss_set_01_rock${k}`])),
  ...["07", "08", "09", "10", "11", "12", "13"].map((k) => solid(`starter.rock.mossy_${k}`, "rock_moss_set_02", "rock", "rock.mossy", "rock.scan.rock_moss_set_02", [`rock_moss_set_02_rock${k}`])),
  solid("starter.rock.stone_07", "rock_07", "rock", "rock.stone", "rock.scan.rock_07"),
  solid("starter.rock.stone_09", "rock_09", "rock", "rock.stone", "rock.scan.rock_09"),
  solid("starter.rock.face_01", "rock_face_01", "rock", "rock.face", "rock.scan.rock_face_01"),
  solid("starter.rock.face_02", "rock_face_02", "rock", "rock.face", "rock.scan.rock_face_02"),
  // lot S1 : bois mort (souche, tronc couché, galette de racines, branches tombées)
  solid("starter.deadwood.stump_02", "tree_stump_02", "prop", "bark.stump", "bark.scan.tree_stump_02"),
  solid("starter.deadwood.trunk_02", "dead_tree_trunk_02", "prop", "bark.deadwood", "bark.scan.dead_tree_trunk_02"),
  ...["a", "b", "c"].map((k) => solid(`starter.deadwood.branch_${k}`, "dry_branches_medium_01", "prop", "bark.branch", "bark.scan.dry_branches_medium_01", [`dry_branches_medium_01_${k}`])),
];
/** Réduction des scans solides par meshoptimizer [lot S1] : programme Node lancé ICI pour chaque demande que
 * `ingest.py` dépose dans le dossier d'échange (le blender-sdk ne lance aucun programme). */
const SIMPLIFIER = [process.execPath, join(fileURLToPath(new URL("./", import.meta.url)), "meshopt-lods.mjs")];

/**
 * Lance Blender (`ingest.py`) et sert pendant ce temps les demandes de réduction du dossier d'échange : pour chaque
 * `req-NNN.tlms`, `meshopt-lods.mjs` écrit `req-NNN.tlmo` (renommé d'un bloc), ou `req-NNN.err` en cas d'échec.
 */
async function runIngest(blender: string, args: string[], exchange: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  mkdirSync(exchange, { recursive: true });
  const served = new Set<string>();
  const child = spawn(blender, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
  let done = false;
  const exit = new Promise<number | null>((ok) => child.on("close", (code) => ok(code)));
  void exit.then(() => (done = true));
  while (!done) {
    for (const name of readdirSync(exchange).sort()) {
      if (!name.endsWith(".tlms") || served.has(name)) continue;
      served.add(name);
      const req = join(exchange, name);
      const base = req.slice(0, -".tlms".length);
      const r = spawnSync(SIMPLIFIER[0] as string, [...SIMPLIFIER.slice(1), req, `${base}.tlmo.part`], { encoding: "utf8" });
      if (r.status === 0) renameSync(`${base}.tlmo.part`, `${base}.tlmo`);
      else writeFileSync(`${base}.err`, `code ${r.status}\n${r.stdout.slice(-2000)}${r.stderr.slice(-2000)}`);
    }
    await new Promise((ok) => setTimeout(ok, 20));
  }
  return { status: await exit, stdout, stderr };
}
/** Aperçus N0 des textures de modèles : la couleur et la couverture en 256 px, les normales et l'ORM en 128 px
 * (plafond de 96 Ko par matériau, testé), JPG de qualité `MODEL_PREVIEW_QUALITY`. */
const MODEL_PREVIEW_PX: Record<MapName, number> = { baseColor: 256, opacity: 256, normal: 128, orm: 128, height: 128 };
const MODEL_PREVIEW_QUALITY = 85;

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

type MapName = "baseColor" | "normal" | "orm" | "opacity" | "height";
const MAP_KIND: Record<MapName, MapKind> = { baseColor: "color", normal: "normal", orm: "data", opacity: "data", height: "data" };
/** Résolutions proposées : au-delà de 2K, la densité de texels dépasse déjà largement le standard (512 px/m). */
const RESOLUTIONS = [1024, 2048] as const;
const PREVIEW_PX = 512;
const PREVIEW_QUALITY = 90;

/**
 * Scans Poly Haven : identifiant du matériau -> asset et suffixe de chaque carte (JPG publiés). Les sols ont
 * aussi leur carte de hauteur (`disp`, lot R2) : le mélange par hauteur du terrain la lit.
 */
/**
 * Aperçus N0 : 512 px (JPG qualité 90) pour les sols des lots 2B et 3A ; les sols du lot R2 suivent le budget
 * de 96 Ko par matériau des scans de modèles (couleur 256 px, autres cartes 128 px, qualité 85) ; la hauteur
 * est en 128 px pour tous (D-022).
 */
interface PreviewSpec {
  px: Partial<Record<MapName, number>>;
  quality: number;
}
const LEGACY_PREVIEW: PreviewSpec = { px: { height: 128 }, quality: PREVIEW_QUALITY };
const COMPACT_PREVIEW: PreviewSpec = { px: { baseColor: 256, normal: 128, orm: 128, height: 128 }, quality: MODEL_PREVIEW_QUALITY };
const previewPx = (spec: PreviewSpec, map: MapName): number => spec.px[map] ?? PREVIEW_PX;
/** Qualité JPG d'un aperçu : la hauteur (une donnée lisse) garde la qualité des aperçus de 512 px. */
const previewQuality = (spec: PreviewSpec, map: MapName): number => (map === "height" ? PREVIEW_QUALITY : spec.quality);

const SCANS: Array<{ materialId: string; asset: string; maps: Partial<Record<MapName, string>>; preview?: PreviewSpec }> = [
  { materialId: "ground.grass.meadow", asset: "forrest_ground_01", maps: { baseColor: "diff", normal: "nor_gl", orm: "arm", height: "disp" } },
  { materialId: "ground.forest.litter", asset: "forest_leaves_02", maps: { baseColor: "diffuse", normal: "nor_gl", orm: "arm", height: "disp" } },
  { materialId: "ground.rock.granite", asset: "mossy_rock", maps: { baseColor: "diff", normal: "nor_gl", orm: "arm", height: "disp" } },
  { materialId: "ground.dirt.packed", asset: "dirt_floor", maps: { baseColor: "diff", normal: "nor_gl", orm: "arm", height: "disp" } },
  // lot R2 : éboulis, berge boueuse et lit de ruisseau
  { materialId: "ground.rock.scree", preview: COMPACT_PREVIEW, asset: "rock_ground_02", maps: { baseColor: "diff", normal: "nor_gl", orm: "arm", height: "disp" } },
  { materialId: "ground.mud.bank", preview: COMPACT_PREVIEW, asset: "brown_mud_rocks_01", maps: { baseColor: "diff", normal: "nor_gl", orm: "arm", height: "disp" } },
  { materialId: "ground.river.pebbles", preview: COMPACT_PREVIEW, asset: "river_small_rocks", maps: { baseColor: "diff", normal: "nor_gl", orm: "arm", height: "disp" } },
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

/** `--only` : matériau -> cartes à traiter (null : toutes celles du scan). */
type OnlyScans = Map<string, Set<MapName> | null>;

function parseOnly(list: string): OnlyScans {
  const only: OnlyScans = new Map();
  for (const item of list.split(",").map((v) => v.trim()).filter(Boolean)) {
    const [id, maps] = item.split(":") as [string, string | undefined];
    if (!SCANS.some((s) => s.materialId === id)) throw new Error(`--only : scan de sol inconnu « ${id} »`);
    only.set(id, maps ? new Set(maps.split("+") as MapName[]) : null);
  }
  return only;
}

async function buildSources(dir: string, only: OnlyScans | null = null): Promise<void> {
  mkdirSync(dir, { recursive: true });
  // Avec --only, l'index existant est repris tel quel et seules les entrées demandées sont refaites.
  const index: Record<string, Partial<Record<MapName, TextureFile[]>>> = only ? (JSON.parse(JSON.stringify(STARTER_SCAN_FILES)) as Record<string, Partial<Record<MapName, TextureFile[]>>>) : {};
  const means: Record<string, [number, number, number]> = only ? (JSON.parse(JSON.stringify(STARTER_SCAN_MEANS)) as Record<string, [number, number, number]>) : {};
  for (const scan of SCANS) {
    if (only && !only.has(scan.materialId)) continue;
    const wanted = only?.get(scan.materialId) ?? null;
    const out = join(FILES, "materials", scan.materialId);
    if (!only) rmSync(out, { recursive: true, force: true });
    const entry: Partial<Record<MapName, TextureFile[]>> = index[scan.materialId] ?? {};
    index[scan.materialId] = entry;
    for (const map of Object.keys(scan.maps) as MapName[]) {
      if (wanted && !wanted.has(map)) continue;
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
      // la hauteur est une carte en niveaux de gris : un seul canal
      const decoded = decodeJpeg(full, map === "height" ? 1 : 3);
      if (decoded.width !== 2048 || decoded.height !== 2048) throw new Error(`${scan.asset} ${map} : 2048 × 2048 attendu`);
      const spec = scan.preview ?? LEGACY_PREVIEW;
      const preview = downsample(decoded, decoded.width / previewPx(spec, map), MAP_KIND[map]);
      // couleur de secours : moyenne d'un aperçu de 512 px, quelle que soit la taille livrée
      if (map === "baseColor") means[scan.materialId] = meanLinear(downsample(decoded, decoded.width / PREVIEW_PX, MAP_KIND[map]));
      write(join(out, `${map}.jpg`), encodeJpeg(preview, previewQuality(spec, map)));
    }
    // ordre stable des cartes dans l'index
    index[scan.materialId] = Object.fromEntries((Object.keys(scan.maps) as MapName[]).filter((m) => entry[m]).map((m) => [m, entry[m]]));
    console.log(`scan : ${scan.materialId} (${scan.asset}), aperçus ${PREVIEW_PX} px`);
  }
  if (!only) await buildCoverAndLeaves(dir, index, means);
  writeSourcesIndex(index, means);
}

async function buildCoverAndLeaves(dir: string, index: Record<string, Partial<Record<MapName, TextureFile[]>>>, means: Record<string, [number, number, number]>): Promise<void> {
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
}

function writeSourcesIndex(index: Record<string, Partial<Record<MapName, TextureFile[]>>>, means: Record<string, [number, number, number]>): void {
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
export const STARTER_SCAN_FILES: Readonly<Record<string, Readonly<Partial<Record<"baseColor" | "normal" | "orm" | "opacity" | "height", readonly TextureFile[]>>>>> = ${json(index)};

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
      clearN2(spec.id);
      for (const name of readdirSync(join(work, "out")).sort()) {
        if (!/^lod\d\.glb$|^imposter_(?:baseColor|normal)\.png$/.test(name)) continue;
        const data = readFileSync(join(work, "out", name));
        if (name === `lod${spec.n0Level}.glb`) write(join(target, name), data);
        else write(join(N2, n2Name(spec.id, name)), data);
      }
      write(join(target, "asset.json"), readFileSync(join(work, "out/manifest.json")));
      const report = JSON.parse(readFileSync(join(work, "out/build.json"), "utf8")) as { pipeline: { lods: Array<{ triangles: number }> } };
      console.log(`${spec.id} : ${report.pipeline.lods.map((l) => l.triangles).join(" -> ")} triangles, puis l'imposteur`);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
}

/** Retire les fichiers N2 d'un asset (avant de les reconstruire). */
function clearN2(assetId: string): void {
  if (!existsSync(N2)) return;
  for (const name of readdirSync(N2)) if (name.startsWith(`${assetId}.`)) rmSync(join(N2, name));
}

// ---------- N2 : ce que le socle embarquait faute de mieux ----------

/**
 * Range en N2 les fichiers lourds déjà construits (sans les reconstruire : leurs octets font foi) :
 * niveaux non N0 et imposteur des arbres, atlas de rameau 1K (l'aperçu de 512 px reste en N0).
 */
function migrateToN2(): void {
  mkdirSync(N2, { recursive: true });
  for (const spec of BUILT) {
    const dir = join(FILES, "assets", spec.id);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (!/^lod\d\.glb$|^imposter_(?:baseColor|normal)\.png$/.test(name) || name === `lod${spec.n0Level}.glb`) continue;
      renameSync(join(dir, name), join(N2, n2Name(spec.id, name)));
      console.log(`N2 : ${spec.id}/${name}`);
    }
  }
  for (const t of N2_TEXTURES) {
    const source = join(FILES, t.n0);
    if (!existsSync(source)) continue;
    const bytes = new Uint8Array(readFileSync(source));
    const png = t.name.endsWith(".png");
    const full: Raster = png
      ? (() => {
          const d = decodePng(bytes);
          return { width: d.width, height: d.height, channels: d.channels as Raster["channels"], data: d.data };
        })()
      : decodeJpeg(bytes, 3);
    if (full.width !== t.resolutionPx) continue; // déjà ramené à l'aperçu
    renameSync(source, join(N2, t.name));
    const preview = downsample(full, full.width / PREVIEW_PX, MAP_KIND[t.map]);
    write(source, png ? encodePng(asPng(preview), { level: 9 }) : encodeJpeg(preview, PREVIEW_QUALITY));
    console.log(`N2 : ${t.name} ; aperçu N0 de ${PREVIEW_PX} px`);
  }
}

// ---------- scans de modèles (lot 3C) ----------

interface SourceFile {
  uri: string;
  sha256: string;
  bytes: number;
}

/** Chemin relatif sûr d'un fichier annexe d'un glTF (tampon, image). */
const SAFE_REL = /^(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.(?:bin|jpg|png)$/;

interface IngestReport {
  /** `bpy.app.version_string` de la normalisation (consigné pour qu'une dérive de version se voie). */
  blenderVersion: string;
  metricsHash: string;
  /** Réduction des LOD : « meshoptimizer » (lot S1) ou « blender-collapse », erreurs relatives par niveau. */
  simplifier: string;
  simplifierErrors: number[];
  bounds: { min: [number, number, number]; max: [number, number, number] };
  lods: Array<{ level: number; file: string; triangles: number; bytes: number; sha256: string }>;
  n0Level: number;
  imposter: null | { views: number; columns: number; framePx: number; sizeM: [number, number] };
  collision: { type: string };
  source: { triangles: number };
}

async function buildModels(dir: string): Promise<void> {
  const blender = process.env.TERRALOOM_BLENDER?.trim();
  if (!blender) throw new Error("--models : TERRALOOM_BLENDER doit désigner l'exécutable de Blender 4.5 LTS");
  const sources: Record<string, { slug: string; files: SourceFile[] }> = {};
  const index: Record<string, Partial<Record<MapName, TextureFile[]>>> = {};
  const means: Record<string, [number, number, number]> = {};
  for (const scan of MODEL_SCANS) {
    const local = join(dir, "models", scan.slug);
    // 1. le glTF 1K et ses annexes, épinglés
    const base = `https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/${scan.slug}/`;
    const gltfName = `${scan.slug}_1k.gltf`;
    const gltf = await fetchOnce(local, gltfName, base + gltfName);
    const doc = JSON.parse(new TextDecoder().decode(gltf)) as { buffers?: Array<{ uri?: string }>; images?: Array<{ uri?: string }> };
    const files: SourceFile[] = [{ uri: base + gltfName, sha256: sha256(gltf), bytes: gltf.byteLength }];
    const rels = [...(doc.buffers ?? []), ...(doc.images ?? [])].map((x) => x.uri).filter((u): u is string => typeof u === "string");
    // Adresse publiée de chaque annexe : à côté du glTF, sinon celle que donne l'API de l'éditeur (certaines planches
    // rangent leur .bin et leurs textures ailleurs, lot S1) ; les octets restent épinglés par leur SHA-256.
    let include: Record<string, { url?: string }> | null = null;
    for (const rel of rels) {
      if (!SAFE_REL.test(rel) || rel.split("/").includes("..")) throw new Error(`${gltfName} : annexe refusée « ${rel} »`);
      const pinnedUri = STARTER_MODEL_SOURCES[scan.assetId]?.files.find((f) => f.uri.endsWith(`/${rel}`))?.uri;
      let url = pinnedUri ?? base + rel;
      if (!pinnedUri && !existsSync(join(local, rel))) {
        const head = await fetch(url, { method: "HEAD", headers: { "User-Agent": USER_AGENT } });
        if (!head.ok) {
          if (include === null) {
            const api = await fetch(`https://api.polyhaven.com/files/${scan.slug}`, { headers: { "User-Agent": USER_AGENT } });
            if (!api.ok) throw new Error(`api.polyhaven.com/files/${scan.slug} : HTTP ${api.status}`);
            include = ((await api.json()) as { gltf?: { "1k"?: { gltf?: { include?: Record<string, { url?: string }> } } } }).gltf?.["1k"]?.gltf?.include ?? {};
          }
          const alt = include[rel]?.url;
          if (!alt || !alt.startsWith("https://dl.polyhaven.org/file/ph-assets/")) throw new Error(`${gltfName} : annexe « ${rel} » introuvable chez l'éditeur`);
          url = alt;
        }
      }
      const data = await fetchOnce(local, rel, url);
      files.push({ uri: url, sha256: sha256(data), bytes: data.byteLength });
    }
    const pinned = Object.hasOwn(STARTER_MODEL_SOURCES, scan.assetId) ? STARTER_MODEL_SOURCES[scan.assetId] : undefined;
    for (const f of files) {
      const before = pinned?.files.find((x) => x.uri === f.uri);
      if (before && (before.sha256 !== f.sha256 || before.bytes !== f.bytes))
        throw new Error(`${f.uri} : le fichier a changé chez l'éditeur (épinglé ${before.sha256}, reçu ${f.sha256})`);
    }
    sources[scan.assetId] = { slug: scan.slug, files };

    // 2. textures du scan : N1 chez l'éditeur, aperçus N0 de 256 px (une fois par matériau partagé)
    const out = join(FILES, "materials", scan.materialId);
    const textured = Object.hasOwn(index, scan.materialId);
    if (!textured) rmSync(out, { recursive: true, force: true });
    const entry: Partial<Record<MapName, TextureFile[]>> = textured ? (index[scan.materialId] as Partial<Record<MapName, TextureFile[]>>) : {};
    index[scan.materialId] = entry;
    const previews: Partial<Record<MapName, Raster>> = {};
    let opacityPath: string | null = null;
    for (const map of textured ? [] : (Object.keys(scan.maps) as MapName[])) {
      const suffix = scan.maps[map] as string;
      const versions: TextureFile[] = [];
      let full: Uint8Array | null = null;
      for (const px of RESOLUTIONS) {
        const url = polyhavenModelUrl(scan.slug, suffix, "jpg", px);
        const name = url.slice(url.lastIndexOf("/") + 1);
        const data = await fetchOnce(local, name, url);
        versions.push({ uri: url, sha256: sha256(data), bytes: data.byteLength, resolutionPx: px });
        if (px === 2048) full = data;
        if (px === 1024 && map === "opacity") opacityPath = join(local, name);
      }
      entry[map] = versions;
      if (full === null) throw new Error(`${scan.slug} ${map} : version 2K absente`);
      const decoded = decodeScan(full, "jpg", map === "opacity" ? 1 : 3);
      if (decoded.width !== 2048 || decoded.height !== 2048) throw new Error(`${scan.slug} ${map} : 2048 × 2048 attendu`);
      const preview = downsample(decoded, decoded.width / MODEL_PREVIEW_PX[map], MAP_KIND[map]);
      previews[map] = preview;
      if (map === "opacity") write(join(out, "opacity.png"), encodePng(asPng(preview), { level: 9 }));
      else write(join(out, `${map}.jpg`), encodeJpeg(preview, MODEL_PREVIEW_QUALITY));
    }
    if (!textured) {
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
    }
    const diffuse = polyhavenModelUrl(scan.slug, scan.maps.baseColor as string, "jpg", 1024);

    // 3. normalisation par Blender
    const work = mkdtempSync(join(tmpdir(), "terraloom-ingest-"));
    try {
      const diffRel = rels.find((r) => /_diff_1k\.(?:jpg|png)$/.test(r));
      const spec = {
        assetId: scan.assetId,
        category: scan.category,
        source: join(local, gltfName),
        objects: scan.objects,
        slots: [{ slot: scan.slot, kind: scan.kind, baseColor: diffRel ? join(local, diffRel) : join(local, diffuse.slice(diffuse.lastIndexOf("/") + 1)), opacity: opacityPath }],
        materialSlots: {},
        n0MaxBytes: N0_MAX_BYTES,
        simplifier: scan.kind === "solid" ? { exchange: join(work, "echange") } : null,
      };
      writeFileSync(join(work, "spec.json"), JSON.stringify(spec));
      const r = await runIngest(blender, ["--background", "--factory-startup", "--python", INGEST_PY, "--", join(work, "spec.json"), join(work, "out")], join(work, "echange"));
      if (r.status !== 0) throw new Error(`ingest ${scan.assetId} : code ${r.status}\n${r.stdout.slice(-3000)}${r.stderr.slice(-3000)}`);
      const report = JSON.parse(readFileSync(join(work, "out/ingest.json"), "utf8")) as IngestReport;
      // Épinglage `ASSET_STANDARD.blenderVersion` (« 4.5 LTS ») : une autre version arrête le script (lot P1).
      const pinnedSeries = ASSET_STANDARD.blenderVersion.split(" ")[0] as string;
      if (!report.blenderVersion.startsWith(`${pinnedSeries}.`))
        throw new Error(`ingest ${scan.assetId} : Blender ${report.blenderVersion}, ${ASSET_STANDARD.blenderVersion} attendu (TERRALOOM_BLENDER)`);
      const target = join(FILES, "assets", scan.assetId);
      rmSync(target, { recursive: true, force: true });
      clearN2(scan.assetId);
      for (const l of report.lods) {
        const data = readFileSync(join(work, "out", l.file));
        if (l.level === report.n0Level) write(join(target, l.file), data);
        else write(join(N2, n2Name(scan.assetId, l.file)), data);
      }
      if (report.imposter) for (const name of ["imposter_baseColor.png", "imposter_normal.png"]) write(join(N2, n2Name(scan.assetId, name)), readFileSync(join(work, "out", name)));
      write(
        join(target, "asset.json"),
        JSON.stringify({
          bounds: report.bounds,
          lods: report.lods.map((l) => ({ level: l.level, triangles: l.triangles })),
          n0Level: report.n0Level,
          imposter: report.imposter,
          metricsHash: report.metricsHash,
          blenderVersion: report.blenderVersion,
          collision: report.collision.type,
          source: { slug: scan.slug, triangles: report.source.triangles },
        }),
      );
      console.log(
        `scan : ${scan.assetId} (${scan.slug}) ${report.source.triangles} -> ${report.lods.map((l) => l.triangles).join(" -> ")} triangles, N0 = LOD${report.n0Level}, ` +
          `${report.simplifier}${report.simplifierErrors.length > 0 ? ` (erreurs ${report.simplifierErrors.join(", ")})` : ""}, bornes ${JSON.stringify(report.bounds)}`,
      );
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  const json = (v: unknown): string => JSON.stringify(v, null, 2);
  const round = (c: [number, number, number]) => c.map((v) => Math.round(v * 1000) / 1000);
  write(
    MODELS_GENERATED,
    `/**
 * GÉNÉRÉ par \`npm --prefix packages run starter:files -- --models <dossier>\` (starter-catalog/scripts/build-files.ts).
 * Ne pas modifier à la main : relancer le script.
 */
import type { TextureFile } from "@terraloom/contracts";

/** Sources épinglées des scans de modèles (glTF 1K et ses annexes, tels que l'éditeur les publie). */
export const STARTER_MODEL_SOURCES: Readonly<Record<string, { slug: string; files: ReadonlyArray<{ uri: string; sha256: string; bytes: number }> }>> = ${json(sources)};

/** Versions complètes (N1) des textures des scans de modèles : matériau -> carte -> versions. */
export const STARTER_MODEL_SCAN_FILES: Readonly<Record<string, Readonly<Partial<Record<"baseColor" | "normal" | "orm" | "opacity", readonly TextureFile[]>>>>> = ${json(index)};

/** Couleur moyenne linéaire de chaque aperçu de couleur (couleur de secours du matériau). */
export const STARTER_MODEL_SCAN_MEANS: Readonly<Record<string, readonly [number, number, number]>> = ${json(Object.fromEntries(Object.entries(means).map(([k, v]) => [k, round(v)])))};
`,
  );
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

const SAFE_N2 = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:glb|png|jpg)$/;

function writeIndex(): void {
  const index: Record<string, { bytes: number; sha256: string }> = {};
  const paths = existsSync(FILES) ? walk(FILES).map((p) => relative(FILES, p).split("\\").join("/")).sort() : [];
  for (const path of paths) {
    if (path.endsWith("asset.json")) continue;
    if (!SAFE_PATH.test(path) || path.split("/").includes("..")) throw new Error(`nom de fichier refusé dans files/ : ${path}`);
    const data = new Uint8Array(readFileSync(join(FILES, path)));
    index[path] = { bytes: data.byteLength, sha256: sha256(data) };
  }
  const n2: Record<string, { bytes: number; sha256: string }> = {};
  for (const name of existsSync(N2) ? readdirSync(N2).sort() : []) {
    if (!SAFE_N2.test(name)) throw new Error(`nom de fichier refusé dans n2/ : ${name}`);
    const data = new Uint8Array(readFileSync(join(N2, name)));
    n2[name] = { bytes: data.byteLength, sha256: sha256(data) };
  }
  const uri = (path: string): string => {
    if (!(path in index)) throw new Error(`fichier absent de l'index : ${path}`);
    return `${SCHEME}${path}`;
  };
  const n2Uri = (name: string): string => `${STARTER_N2_PREFIX}${STARTER_N2_RELEASE}/${name}`;
  /** Fichier d'un asset : en N0 s'il est dans `files/`, sinon en N2 (il doit alors être dans `n2/`). */
  const located = (assetId: string, file: string): { uri: string; bytes: number; sha256: string } => {
    const path = `assets/${assetId}/${file}`;
    if (path in index) return { uri: uri(path), ...index[path]! };
    const name = n2Name(assetId, file);
    if (!(name in n2)) throw new Error(`${assetId}/${file} : ni dans files/ ni dans n2/ (lancer --n2, --tree ou --models)`);
    return { uri: n2Uri(name), ...n2[name]! };
  };
  const built: Record<string, Pick<AssetManifest, "bounds" | "lods" | "imposter" | "recipe">> = {};
  for (const spec of BUILT) {
    const source = join(FILES, "assets", spec.id, "asset.json");
    if (!existsSync(source)) continue;
    const m = AssetManifestSchema.parse(JSON.parse(readFileSync(source, "utf8")));
    built[spec.id] = {
      bounds: m.bounds,
      lods: m.lods.map((l) => ({ ...l, ...located(spec.id, `lod${l.level}.glb`) })),
      imposter:
        m.imposter === null
          ? null
          : {
              ...m.imposter,
              baseColor: located(spec.id, "imposter_baseColor.png"),
              normal: m.imposter.normal === null ? null : located(spec.id, "imposter_normal.png"),
            },
      recipe: m.recipe,
    };
  }
  for (const scan of MODEL_SCANS) {
    const source = join(FILES, "assets", scan.assetId, "asset.json");
    if (!existsSync(source)) continue;
    const m = JSON.parse(readFileSync(source, "utf8")) as { bounds: AssetManifest["bounds"]; lods: Array<{ level: number; triangles: number }>; imposter: IngestReport["imposter"] };
    built[scan.assetId] = {
      bounds: m.bounds,
      lods: m.lods.map(
        (l): LodLevel => ({ level: l.level, triangles: l.triangles, minScreenHeight: ASSET_STANDARD.lodScreenHeights[l.level] as number, ...located(scan.assetId, `lod${l.level}.glb`) }),
      ),
      imposter:
        m.imposter === null
          ? null
          : {
              kind: "billboard",
              views: m.imposter.views,
              columns: m.imposter.columns,
              framePx: m.imposter.framePx,
              sizeM: m.imposter.sizeM,
              minScreenHeight: 0,
              baseColor: located(scan.assetId, "imposter_baseColor.png"),
              normal: located(scan.assetId, "imposter_normal.png"),
            },
      recipe: null,
    };
  }
  const n2Textures: Record<string, Partial<Record<"baseColor" | "normal" | "orm", TextureFile[]>>> = {};
  for (const t of N2_TEXTURES) {
    const f = n2[t.name];
    if (!f) continue;
    (n2Textures[t.materialId] ??= {})[t.map] = [{ uri: n2Uri(t.name), sha256: f.sha256, bytes: f.bytes, resolutionPx: t.resolutionPx }];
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
import type { AssetManifest, TextureFile } from "@terraloom/contracts";

/** Chemin relatif à \`files/\` -> taille et SHA-256. */
export const STARTER_FILE_INDEX: Readonly<Record<string, { bytes: number; sha256: string }>> = ${json(index)};

/** Fichiers N2 (\`n2/\`, release \`${STARTER_N2_RELEASE}\`) : nom -> taille et SHA-256. */
export const STARTER_N2_INDEX: Readonly<Record<string, { bytes: number; sha256: string }>> = ${json(n2)};

/** Parties d'un manifeste d'asset produites par le pipeline du blender-sdk, par identifiant d'asset. */
export const STARTER_BUILT_ASSETS: Readonly<Record<string, Pick<AssetManifest, "bounds" | "lods" | "imposter" | "recipe">>> = ${json(built)};

/** Versions complètes (N2) de textures composées par Terraloom : matériau -> carte -> versions. */
export const STARTER_N2_TEXTURES: Readonly<Record<string, Readonly<Partial<Record<"baseColor" | "normal" | "orm", readonly TextureFile[]>>>>> = ${json(n2Textures)};
`;
  writeFileSync(GENERATED, text);
  const total = Object.values(index).reduce((s, f) => s + f.bytes, 0);
  const totalN2 = Object.values(n2).reduce((s, f) => s + f.bytes, 0);
  console.log(`index : N0 ${paths.filter((p) => !p.endsWith("asset.json")).length} fichiers, ${(total / 1e6).toFixed(2)} Mo ; N2 ${Object.keys(n2).length} fichiers, ${(totalN2 / 1e6).toFixed(2)} Mo`);
}

// ---------- programme ----------

const args = process.argv.slice(2);
const sourcesAt = args.indexOf("--sources");
if (sourcesAt >= 0) {
  const dir = args[sourcesAt + 1];
  if (!dir) throw new Error("--sources attend un dossier");
  const onlyAt = args.indexOf("--only");
  await buildSources(resolve(dir), onlyAt >= 0 ? parseOnly(args[onlyAt + 1] ?? "") : null);
}
if (args.includes("--tree")) buildTrees();
if (args.includes("--cover")) buildCover();
if (args.includes("--n2")) migrateToN2();
const modelsAt = args.indexOf("--models");
if (modelsAt >= 0) {
  const dir = args[modelsAt + 1];
  if (!dir) throw new Error("--models attend un dossier");
  await buildModels(resolve(dir));
}
writeIndex();
