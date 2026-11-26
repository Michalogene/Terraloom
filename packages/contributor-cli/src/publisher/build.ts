/**
 * Porte G4 : reconstruction de confiance des assets acceptés (ARCHITECTURE.md §2.3).
 *
 * Aucun octet déposé par un contributeur n'est publié. La RECETTE relue par les pairs (celle de la
 * soumission, que `asset.verify.replay` a rejouée) est reconstruite ici, dans la version de Blender
 * épinglée ; GLB, collision, vignettes, bornes, sockets, proxys et emprise viennent de cette
 * reconstruction. Seuls les champs descriptifs (titre, description, tags…) viennent de la fiche.
 *
 * Issues :
 *  - « published » : empreinte identique à celle que les pairs ont vérifiée (ou géométrie équivalente
 *    quand le SDK ou le correctif de Blender a changé depuis) et porte G1 passée ;
 *  - « rejected »  : falsification ou recette inconstructible PROUVÉE (même SDK, même Blender, deux
 *    reconstructions concordantes) ;
 *  - « held »      : rien de prouvé (panne, générateur inconnu, SDK différent…) : nouvel essai plus tard.
 */
import { AssetManifestSchema, AssetRecipeSchema, AssetValidationReportSchema, LicenseSchema, SlugSchema, z } from "@terraloom/contracts";
import type { AssetManifest, AssetRecipe, AssetValidationReport, JsonRecord } from "@terraloom/contracts";
import { BlenderBridgeError, PINNED_BLENDER_VERSION } from "@terraloom/blender-sdk";
import type { AssetDescriptor } from "@terraloom/blender-sdk";
import { UNKNOWN_GENERATOR, artifactKind, bridgeIssues } from "../executors/assets";
import { isPinnedBlender } from "../executors/blender";
import { canonical } from "../executors/canonical";
import { summarizeIssues } from "../executors/core";
import type { BlenderToolkit, BuiltAsset } from "../executors/core";
import type { SecretGuard } from "../secrets";
import { PublisherError, STORE_PATHS, compareText, messageOf, sha256Hex } from "./core";
import type { IndexRow, SubmissionRecord } from "./db";
import { publicationFile } from "./state";
import type { Publication } from "./state";
import { storeFile } from "./store";
import type { StoreFile } from "./store";

/** Ce dont la reconstruction a besoin de Blender. */
export type TrustedBuilder = Pick<BlenderToolkit, "describe" | "build">;

// =====================================================================================
// Demande de reconstruction
// =====================================================================================

/** Champs descriptifs repris de la fiche ; tout le reste est mesuré. */
const DescriptiveSchema = AssetManifestSchema.pick({ title: true, description: true, category: true, tags: true, biomes: true, styleIds: true, license: true });
const SlotHintsSchema = z.array(z.looseObject({ slot: SlugSchema, defaultMaterialId: SlugSchema.nullable().optional(), tintable: z.boolean().optional() }));

const MAX_TITLE = 200;
const MAX_DESCRIPTION = 4000;

export interface RebuildRequest {
  row: IndexRow;
  recipe: AssetRecipe;
  recipeSha256: string;
  descriptor: AssetDescriptor;
  /** Empreinte vérifiée par les pairs ; null pour une entrée ajoutée par un mainteneur. */
  expectedHash: string | null;
  /** Rapport et manifeste déclarés par l'auteur (pour juger un écart) ; null s'ils manquent. */
  declared: { report: AssetValidationReport | null; manifest: AssetManifest | null };
  submissionId: string | null;
}

export type RequestResult = { ok: true; request: RebuildRequest } | { ok: false; kind: "rejected" | "held"; reason: string };

export function recipeSha256(recipe: AssetRecipe): string {
  return sha256Hex(canonical(recipe));
}

const rejected = (reason: string): RequestResult => ({ ok: false, kind: "rejected", reason });
const held = (reason: string): RequestResult => ({ ok: false, kind: "held", reason });

/** Construit la demande à partir de la ligne du catalogue et de la soumission acceptée. */
export function rebuildRequest(row: IndexRow, data: JsonRecord | undefined, submission: SubmissionRecord | null, author: string | null, guard: SecretGuard): RequestResult {
  if (!SlugSchema.safeParse(row.slug).success) return rejected("identifiant hors contrat");
  if (!data) return held("données de la fiche illisibles");
  if (data.id !== row.slug) return rejected(`la fiche porte l'identifiant « ${String(data.id).slice(0, 96)} » au lieu de « ${row.slug} »`);
  if (submission && submission.status !== "accepted") return held(`soumission d'origine en état « ${submission.status} »`);

  // La recette relue par les pairs fait foi ; celle de la fiche doit être la même.
  const source: unknown = submission ? submission.result.recipe : data.recipe;
  const recipe = AssetRecipeSchema.safeParse(source);
  if (!recipe.success) return submission || source !== undefined ? rejected("recette non conforme au contrat") : held("recette introuvable");
  if (canonical(recipe.data) !== canonical(source)) return rejected("la recette contient des champs inconnus du contrat");
  if (submission && data.recipe !== null && data.recipe !== undefined && canonical(data.recipe) !== canonical(source)) {
    return rejected("la recette de la fiche n'est pas celle que les pairs ont rejouée");
  }
  const described = DescriptiveSchema.safeParse(data);
  if (!described.success) return rejected(`fiche non conforme au contrat (${described.error.issues[0]?.path.join(".") ?? "?"})`);
  const d = described.data;
  const materials: NonNullable<AssetDescriptor["materials"]> = {};
  const hints = SlotHintsSchema.safeParse(data.materialSlots);
  if (hints.success) {
    for (const s of hints.data) {
      materials[s.slot] = {
        ...(s.defaultMaterialId === undefined ? {} : { defaultMaterialId: s.defaultMaterialId }),
        ...(s.tintable === undefined ? {} : { tintable: s.tintable }),
      };
    }
  }
  const descriptor: AssetDescriptor = {
    id: row.slug,
    version: row.version,
    title: d.title.slice(0, MAX_TITLE),
    description: d.description.slice(0, MAX_DESCRIPTION),
    category: d.category,
    tags: d.tags,
    biomes: d.biomes,
    styleIds: d.styleIds,
    license: LicenseSchema.parse(d.license),
    // Le pseudo vient du profil vérifié, jamais de la fiche : personne ne signe pour un autre.
    author: row.author_id === null ? null : author,
    materials,
  };
  const leak = guard.findLeak({ descriptor, recipe: recipe.data }, row.slug);
  if (leak) return held(`la fiche contient ce qui ressemble à un secret (${leak.source}, ${leak.path})`);
  const report = AssetValidationReportSchema.safeParse(submission?.result.report);
  const manifest = AssetManifestSchema.safeParse(data);
  if (submission && report.success && row.content_hash !== null && report.data.metricsHash !== row.content_hash) {
    return rejected("l'empreinte du catalogue n'est pas celle du rapport soumis");
  }
  return {
    ok: true,
    request: {
      row,
      recipe: recipe.data,
      recipeSha256: recipeSha256(recipe.data),
      descriptor,
      expectedHash: row.content_hash,
      declared: { report: report.success ? report.data : null, manifest: manifest.success ? manifest.data : null },
      submissionId: submission?.id ?? null,
    },
  };
}

// =====================================================================================
// Équivalence géométrique
// =====================================================================================

const LENGTH_TOLERANCE_M = 0.01;
const LENGTH_TOLERANCE_RATIO = 0.01;
const TRIANGLE_TOLERANCE_RATIO = 0.05;

/** Écarts entre la géométrie déclarée (relue par les pairs) et la reconstruction ; vide = équivalentes. */
export function geometryDifferences(declared: RebuildRequest["declared"], report: AssetValidationReport, manifest: AssetManifest): string[] {
  const out: string[] = [];
  if (!declared.report) return ["rapport d'origine indisponible"];
  const a = declared.report.metrics;
  const b = report.metrics;
  for (const side of ["min", "max"] as const) {
    for (const k of [0, 1, 2] as const) {
      const extent = Math.abs(a.bounds.max[k] - a.bounds.min[k]);
      const delta = Math.abs(a.bounds[side][k] - b.bounds[side][k]);
      if (delta > Math.max(LENGTH_TOLERANCE_M, LENGTH_TOLERANCE_RATIO * extent)) out.push(`bornes ${side}[${k}] : ${a.bounds[side][k]} → ${b.bounds[side][k]} m`);
    }
  }
  if (Math.abs(a.triangles - b.triangles) > TRIANGLE_TOLERANCE_RATIO * Math.max(a.triangles, b.triangles)) out.push(`triangles : ${a.triangles} → ${b.triangles}`);
  if (a.materialSlots !== b.materialSlots) out.push(`emplacements matériau : ${a.materialSlots} → ${b.materialSlots}`);
  if (declared.manifest) {
    const sockets = (m: AssetManifest) => m.sockets.map((s) => `${s.id}:${s.type}:${s.role}`).sort(compareText).join(" ");
    if (sockets(declared.manifest) !== sockets(manifest)) out.push("sockets différents");
    const slots = (m: AssetManifest) => m.materialSlots.map((s) => `${s.slot}:${s.pbrClass}`).sort(compareText).join(" ");
    if (slots(declared.manifest) !== slots(manifest)) out.push("classes PBR différentes");
  }
  return out;
}

// =====================================================================================
// Reconstruction
// =====================================================================================

export type BuildOutcome =
  | { kind: "published"; publication: Publication; files: StoreFile[] }
  | { kind: "rejected"; reason: string }
  | { kind: "held"; reason: string };

const IMPOSTER_FILE = /^imposter_(?:baseColor|normal)\.png$/;

/** Fichiers publiés d'un asset, contrôlés un à un contre le manifeste reconstruit. */
function publishableFiles(built: BuiltAsset, manifest: AssetManifest): StoreFile[] {
  const dir = STORE_PATHS.assetDir(manifest.id, manifest.version);
  const files: StoreFile[] = [];
  for (const { name } of [...built.run.files].sort((a, b) => compareText(a.name, b.name))) {
    // l'imposteur (contrats v2) est publié avec les LOD, sans passer par les dépôts gelés des tâches
    if (!artifactKind(name) && !IMPOSTER_FILE.test(name)) continue;
    const data = built.read(name);
    if (name.endsWith(".glb") && Buffer.from(data.subarray(0, 4)).toString("latin1") !== "glTF") throw new Error(`${name} n'est pas un GLB`);
    files.push(storeFile(`${dir}/${name}`, data, "immutable"));
  }
  const byPath = new Map(files.map((f) => [f.path, f]));
  if (manifest.lods.length === 0) throw new Error("aucun LOD reconstruit");
  for (const lod of manifest.lods) {
    const f = byPath.get(lod.uri);
    if (!f) throw new Error(`LOD ${lod.level} : « ${lod.uri} » absent des fichiers reconstruits`);
    if (lod.sha256 !== sha256Hex(f.data)) throw new Error(`LOD ${lod.level} : empreinte différente de celle du manifeste`);
  }
  if (manifest.collision.uri !== null && !byPath.has(manifest.collision.uri)) throw new Error("forme de collision absente des fichiers reconstruits");
  for (const map of [manifest.imposter?.baseColor, manifest.imposter?.normal])
    if (map && !byPath.has(map.uri)) throw new Error(`imposteur : « ${map.uri} » absent des fichiers reconstruits`);
  return files;
}

interface Attempt {
  hash: string;
  passed: boolean;
  blenderVersion: string;
  sdkVersion: string;
  report: AssetValidationReport;
  manifest: AssetManifest;
  files: StoreFile[];
  /** Contrôles G1 échoués. */
  failed: string[];
}

type AttemptResult = { ok: true; attempt: Attempt } | { ok: false; kind: "invalid" | "held"; reason: string };

async function attemptBuild(builder: TrustedBuilder, request: RebuildRequest, thumbnails: boolean, signal: AbortSignal): Promise<AttemptResult> {
  let built: BuiltAsset;
  try {
    built = await builder.build({ recipe: request.recipe, descriptor: request.descriptor, thumbnails, signal });
  } catch (e) {
    signal.throwIfAborted();
    if (!(e instanceof BlenderBridgeError)) throw e;
    if (e.code === "blender.not_found" || e.code === "blender.env_invalid" || e.code === "runtime.spawn_failed") {
      throw new PublisherError("blender", `Blender indisponible : ${e.message}`, { cause: e });
    }
    if (e.code === "recipe.invalid" || e.code === "build.failed") {
      const issues = bridgeIssues(e);
      if (issues.some((i) => UNKNOWN_GENERATOR.has(i.code))) return { ok: false, kind: "held", reason: `générateur inconnu de ce SDK : ${summarizeIssues(issues, 1)}` };
      return { ok: false, kind: "invalid", reason: `la recette ne se reconstruit pas : ${summarizeIssues(issues, 3)}` };
    }
    return { ok: false, kind: "held", reason: `reconstruction interrompue (${e.code}) : ${e.message}` };
  }
  try {
    const { run } = built;
    if (!isPinnedBlender(run.blenderVersion)) {
      throw new PublisherError("blender", `reconstruction faite par Blender ${run.blenderVersion ?? "(aucun)"} au lieu de la version épinglée ${PINNED_BLENDER_VERSION}`);
    }
    if (!run.report || !run.manifest) return { ok: false, kind: "held", reason: "le runtime n'a rendu ni rapport ni manifeste" };
    if (run.manifest.id !== request.row.slug || run.manifest.version !== request.row.version) return { ok: false, kind: "held", reason: "le manifeste reconstruit ne porte pas l'identifiant demandé" };
    let files: StoreFile[] = [];
    if (run.passed && thumbnails) {
      try {
        files = publishableFiles(built, run.manifest);
      } catch (e) {
        return { ok: false, kind: "held", reason: `fichiers reconstruits incohérents : ${messageOf(e)}` };
      }
    }
    return {
      ok: true,
      attempt: {
        hash: run.report.metricsHash,
        passed: run.passed,
        blenderVersion: run.report.blenderVersion,
        sdkVersion: run.report.sdkVersion,
        report: run.report,
        manifest: run.manifest,
        files,
        failed: run.report.checks.filter((c) => !c.passed).map((c) => c.id),
      },
    };
  } finally {
    built.dispose();
  }
}

/** Reconstruit un asset et décide de son sort. Ne lève que pour une panne de Blender lui-même. */
export async function rebuildAsset(builder: TrustedBuilder, request: RebuildRequest, nowIso: string, signal: AbortSignal): Promise<BuildOutcome> {
  const description = await builder.describe(signal);
  const declared = request.declared.report;
  const sameSdk = declared !== null && declared.sdkVersion === description.sdkVersion;

  /** Un verdict défavorable n'est prononcé que s'il se répète. */
  const confirm = async (same: (second: AttemptResult) => boolean): Promise<boolean> => same(await attemptBuild(builder, request, false, signal));

  const first = await attemptBuild(builder, request, true, signal);
  if (!first.ok) {
    if (first.kind === "held") return { kind: "held", reason: first.reason };
    if (!sameSdk) return { kind: "held", reason: `${first.reason} (soumise avec un autre SDK : rien n'est prouvé)` };
    return (await confirm((s) => !s.ok && s.kind === "invalid")) ? { kind: "rejected", reason: first.reason } : { kind: "held", reason: `${first.reason} — non confirmé par un second essai` };
  }
  const a = first.attempt;
  const sameBlender = declared !== null && declared.blenderVersion === a.blenderVersion;

  if (!a.passed) {
    const reason = `refusé par la porte G1 à la reconstruction : ${a.failed.join(", ") || "motif non précisé"}`;
    if (!sameSdk || !sameBlender) return { kind: "held", reason };
    return (await confirm((s) => s.ok && !s.attempt.passed)) ? { kind: "rejected", reason } : { kind: "held", reason: `${reason} — non confirmé` };
  }

  let drift: string | null = null;
  if (request.expectedHash !== null && a.hash !== request.expectedHash) {
    const context = `${a.hash.slice(0, 12)}… au lieu de ${request.expectedHash.slice(0, 12)}…`;
    if (sameSdk && sameBlender) {
      const reason = `empreinte différente de celle que les pairs ont vérifiée (${context}, SDK ${a.sdkVersion}, Blender ${a.blenderVersion})`;
      return (await confirm((s) => s.ok && s.attempt.hash === a.hash)) ? { kind: "rejected", reason } : { kind: "held", reason: `${reason} — deux reconstructions différentes : machine instable` };
    }
    const differences = geometryDifferences(request.declared, a.report, a.manifest);
    const versions = `SDK ${declared?.sdkVersion ?? "?"} → ${a.sdkVersion}, Blender ${declared?.blenderVersion ?? "?"} → ${a.blenderVersion}`;
    if (differences.length > 0) return { kind: "held", reason: `empreinte et géométrie différentes (${versions}) : ${differences.slice(0, 4).join(" ; ")}` };
    drift = `empreinte ${context}, géométrie équivalente (${versions})`;
  }

  const publication: Publication = {
    format: "terraloom.publication",
    formatVersion: 1,
    id: request.row.slug,
    version: request.row.version,
    metricsHash: a.hash,
    recipeSha256: request.recipeSha256,
    sdkVersion: a.sdkVersion,
    blenderVersion: a.blenderVersion,
    builtAt: nowIso,
    submissionId: request.submissionId,
    drift,
    manifest: a.manifest,
    report: a.report,
    files: a.files.map((f) => ({ path: f.path, bytes: f.data.length, sha256: sha256Hex(f.data) })),
  };
  return { kind: "published", publication, files: [...a.files, publicationFile(publication)] };
}
