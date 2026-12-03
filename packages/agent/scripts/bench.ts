/**
 * Banc de référence (ARCHITECTURE.md §0.1, lot P1) : construit le monde verrouillé dans `test/bench/`, le
 * rend dans Godot (fenêtre réelle, Forward+, vsync coupée) depuis les huit prises de vue fixes, et mesure :
 *   - le temps GPU de chaque prise de vue (moyenne et 99e centile, RenderingServer) ;
 *   - la répétition du sol (pic d'autocorrélation de l'albédo, vues orthographiques des prises 4 et 8) ;
 *   - la densité de texels des couches du sol (côté de la texture chargée / répétition).
 *
 *   npm --prefix packages run --silent bench -- --out <dossier> [--project <dossier>] [--frames 300]
 *       [--warmup 120] [--quality 2k] [--godot <exécutable>]
 *   npm --prefix packages run --silent bench -- --pick      (re)choisit les prises de vue : test/bench/shots.json
 *   npm --prefix packages run --silent bench -- --pick-invalid   ne rechoisit que celles que le monde invalide
 *   npm --prefix packages run --silent bench -- --pick-only 1,2,3  ne rechoisit que ces prises de vue
 *   npm --prefix packages run --silent bench -- --out <dossier> --views <vues.json>   captures d'inspection [lot S1] :
 *       les vues du fichier ([{ id, time, fov, eye: [x, y, z], target: [x, y, z] }], heures du banc, coordonnées
 *       monde) remplacent les huit prises de vue ; ni critère ni rapport, captures et temps GPU seulement
 *   npm --prefix packages run --silent bench -- --calibrate-repetition [<dossier>]   cale le seuil de répétition
 *       (lot R2, D-025) sur les photos JPG ou PNG de <dossier> (planche de l'humain), ou, sans dossier, sur les
 *       scans de sol du socle (versions 2K, cache de l'agent) : test/bench/repetition-reference.json
 *
 * Godot : `--godot` ou `TERRALOOM_GODOT`. Le build passe par l'agent, comme pour un utilisateur (textures N1
 * et modèles N2 depuis le cache, téléchargés au besoin). Les heures des prises de vue sont des variantes de
 * l'éclairage du blueprint : le reste du monde est vérifié identique (empreinte).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MapBlueprintSchema, type LightingRig, type MapBlueprint, type WorldSolution } from "@terraloom/contracts";
import { decodePng, readWorldPackage } from "@terraloom/exporters";
import jpeg from "jpeg-js";
import { STARTER_CATALOG } from "@terraloom/starter-catalog";
import { WORLD_SOLVER_VERSION, createWorldSolver, hashBlueprint } from "@terraloom/world-solver";
import { ContentCache, createTerraloom, defaultCacheDir } from "../src/index";
import { frameStats, repetitionPeak, type FrameStats, type RepetitionResult } from "./bench/metrics";
import { RepetitionReferenceSchema, calibrateRepetition, luminance, type GrayImage, type RepetitionReference } from "./bench/repetition";
import { BenchShotsSchema, SHOT_PLAN, checkShots, pickShots, resolveShots, worldFingerprint, type BenchShots, type SunHeading } from "./bench/shots";

const BENCH_DIR = fileURLToPath(new URL("../test/bench/", import.meta.url));
export const BENCH_BLUEPRINT = join(BENCH_DIR, "blueprint.json");
export const BENCH_SHOTS = join(BENCH_DIR, "shots.json");
export const BENCH_REPETITION = join(BENCH_DIR, "repetition-reference.json");

export function loadRepetitionReference(): RepetitionReference {
  return RepetitionReferenceSchema.parse(JSON.parse(readFileSync(BENCH_REPETITION, "utf8")));
}

export function loadBenchBlueprint(): MapBlueprint {
  return MapBlueprintSchema.parse(JSON.parse(readFileSync(BENCH_BLUEPRINT, "utf8")));
}
export function loadBenchShots(): BenchShots {
  return BenchShotsSchema.parse(JSON.parse(readFileSync(BENCH_SHOTS, "utf8")));
}

/** Le blueprint du banc à une autre heure (même monde, autre soleil). */
export const atTime = (bp: MapBlueprint, timeOfDay: number): MapBlueprint => ({ ...bp, lighting: { ...bp.lighting, timeOfDay } });

export interface LitWorlds {
  world: WorldSolution;
  /** Éclairage résolu par heure (clé : heure en texte, ex. « 12.5 »). */
  lighting: Map<string, LightingRig>;
  fingerprint: string;
}

/** Résout le monde du banc à chaque heure des prises de vue et vérifie qu'il ne change pas. */
export async function solveBench(bp: MapBlueprint): Promise<LitWorlds> {
  const solver = createWorldSolver();
  const world = await solver.solve(bp, STARTER_CATALOG);
  const fingerprint = worldFingerprint(world);
  const lighting = new Map<string, LightingRig>([[String(bp.lighting.timeOfDay), world.lighting]]);
  for (const t of [...new Set(SHOT_PLAN.map((s) => s.timeOfDay))].sort((a, b) => a - b)) {
    if (lighting.has(String(t))) continue;
    const variant = await solver.solve(atTime(bp, t), STARTER_CATALOG);
    if (worldFingerprint(variant) !== fingerprint) throw new Error(`banc : à ${t} h, le monde diffère (l'heure ne doit changer que l'éclairage)`);
    lighting.set(String(t), variant.lighting);
  }
  return { world, lighting, fingerprint };
}

const heading = (rig: LightingRig): SunHeading => {
  const [x, , z] = rig.sun.direction;
  const l = Math.hypot(x, z) || 1;
  return { x: x / l, z: z / l };
};

// ---------- mesure ----------

interface GodotShotResult {
  index: number;
  id: string;
  gpuMs: number[];
  cpuMs: number[];
  drawCalls: number;
  primitives: number;
  capture: string;
  repetition: null | { file: string; sizePx: number; metersPerPx: number; png: string };
}
interface GodotResults {
  godot: string;
  adapter: string;
  api: string;
  viewport: [number, number];
  videoMemMB: number;
  texelDensity: Array<{ layer: number; materialId: string; tilingM: number; baseColorPx: number; normalPx: number; ormPx: number }>;
  shots: GodotShotResult[];
}

export interface BenchShotReport {
  index: number;
  id: string;
  title: string;
  gpu: FrameStats;
  cpu: FrameStats;
  drawCalls: number;
  primitives: number;
  capture: string;
  repetition: (RepetitionResult & { patchM: number }) | null;
}

export interface BenchReport {
  benchVersion: 1;
  blueprintId: string;
  blueprintHash: string;
  worldFingerprint: string;
  solver: string;
  catalog: string;
  textures: unknown;
  machine: { godot: string; adapter: string; api: string; viewport: [number, number]; videoMemMB: number };
  frames: { warmup: number; measured: number };
  /** Lignes « ERROR: » de Godot pendant la mesure (20 au plus) : une mesure propre n'en a aucune. */
  godotErrors: string[];
  texelDensity: Array<GodotResults["texelDensity"][number] & { pxPerM: number }>;
  shots: BenchShotReport[];
  summary: {
    worstMeanGpuMs: number;
    worstP99GpuMs: number;
    minTexelDensityPxPerM: number;
    repetitionNear: number | null;
    repetitionAerial: number | null;
    /** Seuil de répétition calé (D-025) et sa source. */
    repetitionThreshold: number;
    repetitionSource: string;
  };
}

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function measure(args: string[]): Promise<void> {
  const godot = arg(args, "--godot") ?? process.env.TERRALOOM_GODOT?.trim();
  if (!godot) throw new Error("Godot introuvable : --godot <exécutable> ou TERRALOOM_GODOT");
  const out = resolve(arg(args, "--out") ?? mkdtempSync(join(tmpdir(), "terraloom-bench-out-")));
  const project = resolve(arg(args, "--project") ?? mkdtempSync(join(tmpdir(), "terraloom-bench-")));
  const frames = Number(arg(args, "--frames") ?? 300);
  const warmup = Number(arg(args, "--warmup") ?? 120);
  const quality = arg(args, "--quality") ?? "2k";
  mkdirSync(out, { recursive: true });
  mkdirSync(project, { recursive: true });

  const bp = loadBenchBlueprint();
  const shots = loadBenchShots();
  console.log("banc : résolution du monde à chaque heure…");
  const lit = await solveBench(bp);
  const issues = checkShots(lit.world, shots);
  if (issues.length > 0) throw new Error(`banc : prises de vue invalides sur ce monde (--pick) :\n${issues.join("\n")}`);

  console.log(`banc : build dans ${project}…`);
  const tl = createTerraloom({ projectDir: project, env: process.env, fetchImpl: fetch });
  const built = await tl.callUnknown("build", { blueprint: JSON.stringify(bp), create: true, overwrite: "all", textureQuality: quality });
  if (!built.ok) throw new Error(`build : ${JSON.stringify(built.error)}`);
  for (const n of built.notices) console.log(`  · ${n}`);
  const textures = (built.data as { package: { textures: unknown } }).package.textures;
  const tlw = join(project, `terraloom/worlds/${bp.id}.tlw`);
  const manifest = readWorldPackage(new Uint8Array(readFileSync(tlw))).manifest as unknown as Record<string, unknown>;

  const benchRes = join(project, "terraloom_bench");
  mkdirSync(benchRes, { recursive: true });
  const lighting: Record<string, unknown> = {};
  for (const [t, rig] of lit.lighting) lighting[t] = { world: manifest.world, terrain: manifest.terrain, lighting: rig };
  const plan = {
    tlw: `res://terraloom/worlds/${bp.id}.tlw`,
    frames,
    warmup,
    lighting,
    shots: resolveShots(lit.world, shots).map((s) => ({ index: s.index, id: s.id, fov: s.fovDeg, time: String(s.timeOfDay), eye: s.eyeM as number[], target: s.targetM as number[], patchM: s.repetition?.patchM ?? 0 })),
  };
  // vues d'inspection [lot S1] : elles remplacent les huit prises de vue, sans critère ni rapport
  const viewsFile = arg(args, "--views");
  if (viewsFile) {
    const views = JSON.parse(readFileSync(resolve(viewsFile), "utf8")) as Array<{ id: string; time: number; fov: number; eye: number[]; target: number[] }>;
    plan.shots = views.map((v, i) => {
      if (!lit.lighting.has(String(v.time))) throw new Error(`vue « ${v.id} » : heure ${v.time} absente du banc (${[...lit.lighting.keys()].join(", ")})`);
      return { index: 9 + i, id: v.id, fov: v.fov, time: String(v.time), eye: v.eye, target: v.target, patchM: 0 };
    });
    plan.frames = Math.min(plan.frames, 90);
  }
  writeFileSync(join(benchRes, "plan.json"), JSON.stringify(plan));
  copyFileSync(join(BENCH_DIR, "bench.gd"), join(benchRes, "bench.gd"));

  console.log("banc : rendu et mesure dans Godot (fenêtre 1920 × 1080)…");
  const r = spawnSync(godot, ["--path", project, "--resolution", "1920x1080", "--position", "0,0", "-s", "res://terraloom_bench/bench.gd", "--", "--out", out], { encoding: "utf8", timeout: 1_800_000 });
  writeFileSync(join(out, "godot.log"), `${r.stdout}\n${r.stderr}`);
  if (r.status !== 0 || !existsSync(join(out, "results.json"))) throw new Error(`Godot : code ${r.status}\n${r.stdout.slice(-4000)}\n${r.stderr.slice(-4000)}`);
  const g = JSON.parse(readFileSync(join(out, "results.json"), "utf8")) as GodotResults;
  const godotErrors = `${r.stdout}\n${r.stderr}`.split(/\r?\n/).filter((l) => l.startsWith("ERROR:"));
  if (viewsFile) {
    for (const s of g.shots) console.log(`vue ${s.index} ${s.id} : ${s.capture}, GPU moyen ${frameStats(s.gpuMs).meanMs.toFixed(2)} ms`);
    if (godotErrors.length > 0) console.log(`erreurs Godot :\n${godotErrors.slice(0, 20).join("\n")}`);
    console.log(`banc : captures d'inspection dans ${out}`);
    return;
  }

  const report: BenchReport = {
    benchVersion: 1,
    blueprintId: bp.id,
    blueprintHash: hashBlueprint(bp),
    worldFingerprint: lit.fingerprint,
    solver: WORLD_SOLVER_VERSION,
    catalog: built.catalog.version,
    textures,
    machine: { godot: g.godot, adapter: g.adapter, api: g.api, viewport: g.viewport, videoMemMB: g.videoMemMB },
    frames: { warmup, measured: frames },
    godotErrors: godotErrors.slice(0, 20),
    texelDensity: g.texelDensity.map((t) => ({ ...t, pxPerM: Math.min(t.baseColorPx, t.normalPx || Infinity, t.ormPx || Infinity) / t.tilingM })),
    shots: g.shots.map((s) => {
      const plan = shots.shots.find((x) => x.index === s.index)!;
      let repetition: BenchShotReport["repetition"] = null;
      if (s.repetition) {
        const gray = new Uint8Array(readFileSync(join(out, s.repetition.file)));
        repetition = { ...repetitionPeak(gray, s.repetition.sizePx, s.repetition.metersPerPx), patchM: plan.repetition?.patchM ?? 0 };
      }
      return { index: s.index, id: s.id, title: plan.title, gpu: frameStats(s.gpuMs), cpu: frameStats(s.cpuMs), drawCalls: s.drawCalls, primitives: s.primitives, capture: s.capture, repetition };
    }),
    summary: { worstMeanGpuMs: 0, worstP99GpuMs: 0, minTexelDensityPxPerM: 0, repetitionNear: null, repetitionAerial: null, repetitionThreshold: 0, repetitionSource: "" },
  };
  const reference = loadRepetitionReference();
  report.summary = {
    worstMeanGpuMs: Math.max(...report.shots.map((s) => s.gpu.meanMs)),
    worstP99GpuMs: Math.max(...report.shots.map((s) => s.gpu.p99Ms)),
    minTexelDensityPxPerM: Math.min(...report.texelDensity.map((t) => t.pxPerM)),
    repetitionNear: report.shots.find((s) => s.id === "sol-rasant-1m")?.repetition?.peak ?? null,
    repetitionAerial: report.shots.find((s) => s.id === "aerienne-300m")?.repetition?.peak ?? null,
    repetitionThreshold: reference.threshold,
    repetitionSource: reference.source,
  };
  writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(out, "report.md"), markdown(report));
  console.log(markdown(report));
  console.log(`banc : rapport et captures dans ${out}`);
}

const ms = (v: number) => v.toFixed(2).replace(".", ",");
export function markdown(r: BenchReport): string {
  const lines = [
    `# Banc de référence — ${r.blueprintId}`,
    "",
    `Machine : ${r.machine.adapter} (${r.machine.api}), Godot ${r.machine.godot}, ${r.machine.viewport.join(" × ")}. Monde ${r.worldFingerprint.slice(0, 12)}, solveur ${r.solver}, catalogue ${r.catalog}. ${r.frames.measured} images mesurées après ${r.frames.warmup} de chauffe.`,
    "",
    "| # | Prise de vue | GPU moyen (ms) | GPU 99e c. (ms) | CPU moyen (ms) | Appels de dessin | Primitives | Répétition (pic, décalage) |",
    "|---|---|---|---|---|---|---|---|",
    ...r.shots.map(
      (s) =>
        `| ${s.index} | ${s.title} | ${ms(s.gpu.meanMs)} | ${ms(s.gpu.p99Ms)} | ${ms(s.cpu.meanMs)} | ${s.drawCalls} | ${s.primitives} | ${s.repetition ? `${s.repetition.peak.toFixed(3).replace(".", ",")} à ${s.repetition.lagM.toFixed(2).replace(".", ",")} m` : "—"} |`,
    ),
    "",
    "| Couche du sol | Répétition (m) | baseColor (px) | Densité (px/m) |",
    "|---|---|---|---|",
    ...r.texelDensity.map((t) => `| ${t.materialId} | ${Math.round(t.tilingM * 100) / 100} | ${t.baseColorPx} | ${Math.round(t.pxPerM)} |`),
    "",
    `Pire GPU moyen ${ms(r.summary.worstMeanGpuMs)} ms, pire 99e centile ${ms(r.summary.worstP99GpuMs)} ms, densité minimale ${Math.round(r.summary.minTexelDensityPxPerM)} px/m. Erreurs de Godot : ${r.godotErrors.length}.`,
    "",
    `Répétition du sol : rasante ${r.summary.repetitionNear?.toFixed(3).replace(".", ",") ?? "—"}, aérienne ${r.summary.repetitionAerial?.toFixed(3).replace(".", ",") ?? "—"} ; seuil ${r.summary.repetitionThreshold.toFixed(3).replace(".", ",")} (${r.summary.repetitionSource}).`,
    "",
  ];
  return lines.join("\n");
}

// ---------- seuil de répétition (lot R2, D-025) ----------

const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

/** Photo JPG ou PNG -> luminance linéaire. */
function decodePhoto(bytes: Uint8Array, name: string): GrayImage {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) {
    const png = decodePng(bytes);
    return luminance(png.width, png.height, png.channels, png.data);
  }
  const img = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 2048, maxResolutionInMP: 120 });
  return luminance(img.width, img.height, 4, img.data);
}

/**
 * Cale le seuil de répétition sur des photos réelles et l'écrit dans `test/bench/repetition-reference.json`
 * (statistiques et SHA-256 seulement : les photos ne sont pas distribuées).
 */
async function calibrate(dir: string | null): Promise<void> {
  const photos: Array<{ source: string; sha256: string; image: GrayImage }> = [];
  let source: string;
  if (dir) {
    source = "planche de photos de l'humain";
    for (const name of readdirSync(dir).sort()) {
      if (!/\.(jpe?g|png)$/i.test(name)) continue;
      const bytes = new Uint8Array(readFileSync(join(dir, name)));
      photos.push({ source: name, sha256: sha256(bytes), image: decodePhoto(bytes, name) });
    }
  } else {
    // Scans de sol du socle (photos réelles, Poly Haven CC0), versions 2K déjà dans le cache de l'agent.
    source = "scans de sol du socle (Poly Haven, CC0, 2K) — provisoire, en attendant la planche";
    const cache = new ContentCache(defaultCacheDir(process.env));
    for (const m of STARTER_CATALOG.materials) {
      if (!m.id.startsWith("ground.")) continue;
      const full = m.files?.baseColor?.full ?? [];
      const f = full[full.length - 1];
      if (!f) continue;
      const bytes = cache.get(f.sha256);
      if (!bytes) throw new Error(`${m.id} : version ${f.resolutionPx} px absente du cache de l'agent (lancer d'abord le banc, qui la télécharge)`);
      photos.push({ source: `${m.id} (${f.uri.slice(f.uri.lastIndexOf("/") + 1)})`, sha256: f.sha256, image: decodePhoto(bytes, m.id) });
    }
  }
  if (photos.length === 0) throw new Error("calage : aucune photo JPG ou PNG");
  const cal = calibrateRepetition(photos);
  const reference: RepetitionReference = {
    version: 1,
    source,
    photos: photos.map((p) => ({ source: p.source, sha256: p.sha256, width: p.image.width, height: p.image.height })),
    windowPx: cal.windowPx,
    samples: cal.samples.map((s) => ({ ...s, peak: Math.round(s.peak * 1e4) / 1e4 })),
    threshold: Math.round(cal.threshold * 1e4) / 1e4,
  };
  writeFileSync(BENCH_REPETITION, `${JSON.stringify(RepetitionReferenceSchema.parse(reference), null, 2)}\n`);
  console.log(`banc : seuil de répétition ${reference.threshold} (${cal.samples.length} fenêtres de ${cal.windowPx} px, ${photos.length} photos) -> ${BENCH_REPETITION}`);
  for (const s of reference.samples) console.log(`  ${s.peak.toFixed(3)}  ${s.source} [${s.window.join(", ")}]`);
}

// ---------- choix des prises de vue ----------

/**
 * `--pick` rechoisit les huit prises de vue ; `--pick-invalid` ne rechoisit que celles que le monde actuel
 * invalide et garde les autres telles quelles (cadrages déjà validés, comparaison avant/après directe).
 */
async function pick(onlyInvalid: boolean, only: readonly number[] | null = null): Promise<void> {
  const bp = loadBenchBlueprint();
  const lit = await solveBench(bp);
  const sun: Record<number, SunHeading> = {};
  for (const s of SHOT_PLAN) sun[s.index] = heading(lit.lighting.get(String(s.timeOfDay)) as LightingRig);
  const fresh = pickShots(lit.world, sun);
  let shots = fresh;
  if (onlyInvalid) {
    const old = loadBenchShots();
    const bad = new Set(checkShots(lit.world, old).map((m) => Number(m.split(".")[0])));
    shots = { ...old, shots: old.shots.map((s) => (bad.has(s.index) ? (fresh.shots.find((f) => f.index === s.index) as typeof s) : s)) };
    console.log(`banc : prises de vue rechoisies : ${[...bad].sort((a, b) => a - b).join(", ") || "aucune"}`);
  } else if (only) {
    const old = loadBenchShots();
    shots = { ...old, shots: old.shots.map((s) => (only.includes(s.index) ? (fresh.shots.find((f) => f.index === s.index) as typeof s) : s)) };
    console.log(`banc : prises de vue rechoisies : ${only.join(", ")}`);
  }
  const issues = checkShots(lit.world, shots);
  if (issues.length > 0) throw new Error(`banc : choix incohérent avec les contrôles :\n${issues.join("\n")}`);
  writeFileSync(BENCH_SHOTS, `${JSON.stringify(shots, null, 2)}\n`);
  console.log(`banc : ${shots.shots.length} prises de vue écrites dans ${BENCH_SHOTS} (monde ${lit.fingerprint.slice(0, 12)})`);
  for (const s of resolveShots(lit.world, shots)) console.log(`  ${s.index}. ${s.title} : œil ${s.eyeM.map((v) => v.toFixed(1)).join(", ")} -> ${s.targetM.map((v) => v.toFixed(1)).join(", ")}`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const calibrateAt = args.indexOf("--calibrate-repetition");
  if (calibrateAt >= 0) {
    const dir = args[calibrateAt + 1];
    await calibrate(dir && !dir.startsWith("--") ? resolve(dir) : null);
  } else if (args.includes("--pick-only")) {
    const list = (args[args.indexOf("--pick-only") + 1] ?? "").split(",").map(Number).filter((v) => Number.isInteger(v) && v >= 1 && v <= 8);
    if (list.length === 0) throw new Error("--pick-only : liste d'index attendue (ex. 1,2,3)");
    await pick(false, list);
  } else await (args.includes("--pick") || args.includes("--pick-invalid") ? pick(args.includes("--pick-invalid")) : measure(args));
}
