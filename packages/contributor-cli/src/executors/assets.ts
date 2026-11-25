/**
 * `asset.create` (recette écrite par l'IA, construite par Blender en local, artefacts déposés dans
 * le bucket de transit) et `asset.verify.replay` (rejeu déterministe, sans IA).
 */
import { createHash } from "node:crypto";
import { ASSET_STANDARD, AssetValidationReportSchema, deriveSeed, z } from "@terraloom/contracts";
import type { ArtifactRef, AssetBrief, AssetManifest, AssetRecipe, AssetValidationReport, ContractIssue, GeneratorSpec, TaskResult } from "@terraloom/contracts";
import { BlenderBridgeError, PINNED_BLENDER_VERSION, assetCreateResult } from "@terraloom/blender-sdk";
import type { AssetDescriptor, RuntimeDescription } from "@terraloom/blender-sdk";
import type { TaskExecutor } from "../loop";
import { isPinnedBlender } from "./blender";
import { TaskDeclined, askStructured, checkSchema, clientReport, dataBlock, defineExecutor, issue, jsonSchemaOf, slugOf, summarizeIssues, systemPrompt, withRetry } from "./core";
import type { BlenderToolkit, BuiltAsset, CheckResult, ExecutorContext, ExecutorServices } from "./core";
import { SHAPE_PROGRAM_ID } from "./generator-template";
import { assetSummary, loadAssets } from "./rules";

export function requireBlender(services: ExecutorServices): BlenderToolkit {
  if (!services.blender) {
    throw new TaskDeclined("Blender indisponible", {
      typeIds: ["asset.create", "generator.author", "asset.verify.replay"],
      cause: "blender_unavailable",
      message: "Blender indisponible sur cette machine",
    });
  }
  return services.blender;
}

/** La construction a-t-elle eu lieu dans la version épinglée ? Sinon, la tâche est rendue. */
export function requirePinned(version: string | null): void {
  if (isPinnedBlender(version)) return;
  const message = `Blender ${version ?? "(version inconnue)"} n'est pas la version épinglée ${PINNED_BLENDER_VERSION} : le rejeu déterministe serait faussé`;
  throw new TaskDeclined(message, { typeIds: ["asset.create", "generator.author", "asset.verify.replay"], cause: "blender_unavailable", message });
}

/** Problèmes du runtime, traduits pour le modèle (erreurs d'abord, avertissements écartés). */
export function bridgeIssues(error: BlenderBridgeError): ContractIssue[] {
  const errors = error.issues.filter((i) => i.severity === "error");
  return (errors.length ? errors : [{ path: "", code: error.code, message: error.message }]).map(({ path, code, message }) => ({ path, code, message }));
}

// =====================================================================================
// asset.create
// =====================================================================================

/** Préfixe d'identifiant par catégorie, dans l'esprit du catalogue (« veg.tree.oak_a »). */
const ID_PREFIX: Readonly<Record<AssetBrief["category"], string>> = {
  building: "bld",
  building_module: "bld.module",
  vegetation_tree: "veg.tree",
  vegetation_bush: "veg.bush",
  vegetation_ground: "veg.ground",
  rock: "rock",
  prop: "prop",
  infrastructure: "infra",
  light_fixture: "light",
  landmark: "landmark",
};

/**
 * Identifiant d'asset libre dans le catalogue. Un identifiant déjà pris en ferait une nouvelle
 * VERSION d'un asset existant : on y ajoute alors l'empreinte de la tâche.
 */
export function assetIdFor(brief: AssetBrief, taskId: string, taken: ReadonlySet<string>): string {
  const base = `${ID_PREFIX[brief.category]}.${slugOf(brief.title, 60) || "asset"}`;
  if (!taken.has(base)) return base;
  const hash = taskId.replace(/-/g, "").toLowerCase();
  for (let n = 6; n <= hash.length; n += 2) {
    const id = `${base}_${hash.slice(0, n)}`;
    if (!taken.has(id)) return id;
  }
  throw new TaskDeclined(`identifiants déjà pris pour « ${base} »`);
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const AXES = ["largeur (X)", "hauteur (Y)", "profondeur (Z)"] as const;
/** Écart toléré aux dimensions du brief : 20 %, et jamais moins de 5 cm. */
export const DIMENSION_TOLERANCE = 0.2;

/** Conformité d'un asset construit à son brief (au-delà de la porte G1). */
export function briefIssues(brief: AssetBrief, manifest: AssetManifest, report: AssetValidationReport): ContractIssue[] {
  const out: ContractIssue[] = [];
  const { bounds } = manifest;
  if (brief.targetDimensionsM) {
    brief.targetDimensionsM.forEach((target, k) => {
      const size = (bounds.max[k] as number) - (bounds.min[k] as number);
      if (target > 0 && Math.abs(size - target) > Math.max(0.05, target * DIMENSION_TOLERANCE)) {
        out.push(issue("brief.targetDimensionsM", "brief.dimensions", `${AXES[k]} : ${round3(size)} m construits, ${round3(target)} m demandés (tolérance ± ${DIMENSION_TOLERANCE * 100} %).`));
      }
    });
  }
  const budget = Math.min(brief.triangleBudget, ASSET_STANDARD.maxTriangles[brief.category]);
  if (report.metrics.triangles > budget) out.push(issue("brief.triangleBudget", "brief.triangles", `${report.metrics.triangles} triangles construits, ${budget} au plus : réduis les segments, subdivisions ou répétitions.`));
  for (const s of brief.requiredSockets) {
    const have = manifest.sockets.filter((x) => x.type === s.type).length;
    if (have < s.count) out.push(issue("brief.requiredSockets", "brief.sockets", `${have} socket(s) de type « ${s.type} » déclaré(s), ${s.count} demandé(s).`));
  }
  // Les classes d'un générateur paramétrique sont fixées par son code : seul le programme de
  // formes peut suivre exactement celles du brief.
  if (brief.materialClasses.length > 0 && manifest.recipe?.generatorId === SHAPE_PROGRAM_ID) {
    const used = new Set(manifest.materialSlots.map((m) => m.pbrClass));
    for (const c of used) if (!brief.materialClasses.includes(c)) out.push(issue("brief.materialClasses", "brief.material_extra", `classe PBR « ${c} » non demandée (attendues : ${brief.materialClasses.join(", ")}).`));
    // Un brief qui cite plus de classes qu'un asset n'a d'emplacements ne peut pas les exiger toutes.
    if (brief.materialClasses.length <= ASSET_STANDARD.maxMaterialSlots) for (const c of brief.materialClasses) if (!used.has(c)) out.push(issue("brief.materialClasses", "brief.material_missing", `classe PBR « ${c} » demandée mais absente de l'asset.`));
  }
  return out;
}

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

const THUMBNAIL = /^thumb_[a-z0-9_]+\.png$/;

/** Rôle et type d'un fichier produit ; null s'il n'est pas déposé (rapports, déjà dans le résultat). */
export function artifactKind(name: string): { role: ArtifactRef["role"]; contentType: string } | null {
  if (/^lod\d\.glb$/.test(name)) return { role: "glb", contentType: "model/gltf-binary" };
  if (name === "collision.glb") return { role: "collision", contentType: "model/gltf-binary" };
  if (THUMBNAIL.test(name)) return { role: "thumbnail", contentType: "image/png" };
  return null;
}

/** Dépose les fichiers de l'asset sous `<uid>/<dossier>/` ; tout est retiré si un dépôt échoue. */
export async function uploadArtifacts(
  services: ExecutorServices,
  built: Pick<BuiltAsset, "read"> & { run: { files: readonly { name: string }[] } },
  signal: AbortSignal,
): Promise<{ artifacts: ArtifactRef[]; discard(): Promise<void> }> {
  const folder = `${services.contributor.userId}/${services.newId()}`;
  const artifacts: ArtifactRef[] = [];
  /** Chemins tentés : un dépôt dont la réponse s'est perdue a pu aboutir. */
  const attempted: string[] = [];
  const discard = () => services.storage.remove(attempted);
  try {
    for (const { name } of [...built.run.files].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const kind = artifactKind(name);
      if (!kind) continue;
      const data = built.read(name);
      const path = `${folder}/${name}`;
      attempted.push(path);
      let tries = 0;
      await withRetry(services, signal, async () => {
        // Un nouvel essai après une réponse perdue trouverait le fichier déjà là : on le remplace.
        if (tries++ > 0) await services.storage.remove([path]);
        await services.storage.upload(path, data, kind.contentType);
      });
      artifacts.push({ role: kind.role, path, sha256: sha256(data), bytes: data.length });
    }
    if (!artifacts.some((a) => a.role === "glb") || !artifacts.some((a) => a.role === "thumbnail")) {
      throw new Error("l'asset construit n'a pas produit de GLB et de vignette à soumettre");
    }
    return { artifacts, discard };
  } catch (e) {
    await discard().catch(() => undefined);
    throw e;
  }
}

/** Générateurs locaux autorisés par la tâche (la version la plus récente de chacun). */
export function usableGenerators(description: RuntimeDescription, ids: readonly string[]): GeneratorSpec[] {
  const out: GeneratorSpec[] = [];
  for (const id of new Set(ids)) {
    const versions = description.generators.filter((g) => g.id === id).sort((a, b) => b.version - a.version);
    if (versions[0]) out.push(versions[0]);
  }
  return out;
}

/** Schéma de paramètres joint au prompt seulement s'il est court (l'aide-mémoire suffit sinon). */
const MAX_SCHEMA_CHARS = 4_000;

function generatorGuide(description: RuntimeDescription, specs: readonly GeneratorSpec[]): string {
  return specs
    .map((g) => {
      const schema = JSON.stringify(g.paramsSchema);
      return [
        `### Générateur ${g.id}`,
        description.references[g.id] ?? g.description,
        ...(schema.length <= MAX_SCHEMA_CHARS ? [`Schéma JSON de params : ${schema}`] : []),
      ].join("\n");
    })
    .join("\n\n");
}

async function descriptorFor(ctx: ExecutorContext<"asset.create">, id: string): Promise<AssetDescriptor> {
  const { services, payload, signal } = ctx;
  const brief = payload.brief;
  const materials: NonNullable<AssetDescriptor["materials"]> = {};
  if (brief.materialClasses.length > 0) {
    const index = await withRetry(services, signal, () => services.content.catalogIndex(["material"]));
    for (const pbrClass of brief.materialClasses) {
      const row = index.find((r) => r.category === pbrClass && r.status === "published");
      materials[pbrClass] = { defaultMaterialId: row?.slug ?? null, tintable: pbrClass.startsWith("foliage.") };
    }
  }
  return {
    id,
    title: brief.title,
    description: brief.description,
    category: brief.category,
    tags: brief.tags,
    biomes: brief.biomes,
    styleIds: brief.styleIds,
    license: "CC0-1.0",
    author: services.contributor.handle,
    materials,
  };
}

export function assetCreateExecutor(services: ExecutorServices): TaskExecutor {
  return defineExecutor("asset.create", services, async (ctx) => {
    const { payload, signal, log, task } = ctx;
    const brief = payload.brief;
    const blender = requireBlender(services);
    const description = await blender.describe(signal);
    let specs = usableGenerators(description, payload.generatorIds);
    if (specs.length === 0) throw new TaskDeclined(`aucun des générateurs demandés n'existe dans ce SDK (${payload.generatorIds.join(", ")})`);
    if (brief.requiredSockets.length > 0) {
      // Seul le programme de formes déclare des sockets.
      specs = specs.filter((g) => g.id === SHAPE_PROGRAM_ID);
      if (specs.length === 0) throw new TaskDeclined("le brief exige des sockets qu'aucun générateur autorisé ne sait déclarer");
    }
    const taken = new Set((await withRetry(services, signal, () => services.content.catalogIndex(["asset"]))).map((r) => r.slug));
    const descriptor = await descriptorFor(ctx, assetIdFor(brief, task.id, taken));
    const references = await loadAssets(services, signal, payload.referenceAssetIds);

    const ids = specs.map((g) => g.id) as [string, ...string[]];
    const draft = z.object({
      generatorId: z.enum(ids),
      /** Graine de la recette : change l'individu à paramètres égaux. */
      seed: z.number().int().min(0).max(0xffffffff),
      params: z.record(z.string(), z.unknown()),
    });
    const budget = Math.min(brief.triangleBudget, ASSET_STANDARD.maxTriangles[brief.category]);
    let built: BuiltAsset | null = null;
    try {
      const answer = await askStructured<TaskResult<"asset.create">>({
        services,
        signal,
        log,
        system: systemPrompt(services, "asset.create", [
          "Tu remplis les paramètres d'un générateur testé ; la géométrie est construite par Blender, puis normalisée et contrôlée (porte G1).",
          `Budget : ${budget} triangles, ${ASSET_STANDARD.maxMaterialSlots} classes PBR au plus. Les volumes doivent être fermés (pas de plan isolé), sauf pour la végétation.`,
          "Respecte les dimensions demandées à 20 % près, la base posée en Y = 0, la façade principale vers −Z.",
          "Avec core.shape_program : n'utilise que les classes PBR du brief, toutes ; déclare exactement les sockets demandés, sur la surface de l'asset ; compose la silhouette avec des formes qui s'interpénètrent légèrement plutôt que de se toucher arête contre arête.",
          "Vise un asset lisible de loin et crédible de près : proportions réelles, détails structurels (planches, montants, rebords), pas de pavé nu.",
          generatorGuide(description, specs),
        ]),
        user: [
          dataBlock("brief", brief),
          ...(references.size ? [dataBlock("assets_de_reference", [...references.keys()].sort().map((id) => assetSummary(references.get(id) as AssetManifest)))] : []),
          `Écris la recette. Graine suggérée : ${deriveSeed(0, task.id)}.`,
        ].join("\n\n"),
        schema: jsonSchemaOf(draft),
        schemaName: "asset_recipe",
        check: async (value): Promise<CheckResult<TaskResult<"asset.create">>> => {
          const r = checkSchema(draft, value, "recette");
          if (!r.ok) return r;
          const spec = specs.find((g) => g.id === r.value.generatorId) as GeneratorSpec;
          const recipe: AssetRecipe = { recipeVersion: 1, generatorId: spec.id, generatorVersion: spec.version, seed: r.value.seed, params: r.value.params };
          log(`construction par Blender (${spec.id})…`);
          let attempt: BuiltAsset;
          try {
            attempt = await blender.build({ recipe, descriptor, thumbnails: true, signal });
          } catch (e) {
            // Recette refusée ou inconstructible : le modèle corrige. Toute autre panne remonte.
            if (e instanceof BlenderBridgeError && (e.code === "recipe.invalid" || e.code === "build.failed")) return { ok: false, issues: bridgeIssues(e) };
            throw e;
          }
          let keep = false;
          try {
            const { run } = attempt;
            if (!run.report || !run.manifest) throw new Error("le runtime n'a rendu ni rapport ni manifeste");
            requirePinned(run.blenderVersion);
            if (!run.passed) return { ok: false, issues: run.issues.filter((i) => i.severity === "error").map(({ path, code, message }) => ({ path, code, message })) };
            const problems = briefIssues(brief, run.manifest, run.report);
            if (problems.length) return { ok: false, issues: problems };
            keep = true;
            built = attempt;
            return { ok: true, value: assetCreateResult(run) };
          } finally {
            if (!keep) attempt.dispose();
          }
        },
      });
      const asset = built as BuiltAsset | null;
      if (!asset) throw new Error("asset construit introuvable");
      log("dépôt des artefacts…");
      const { artifacts, discard } = await uploadArtifacts(services, asset, signal);
      const { report } = answer.value;
      return {
        result: answer.value,
        artifacts,
        discard,
        modelInfo: answer.modelInfo,
        clientReport: {
          ...clientReport(services, answer),
          passed: report.passed,
          triangles: report.metrics.triangles,
          metricsHash: report.metricsHash,
          sdkVersion: report.sdkVersion,
          blenderVersion: report.blenderVersion,
        },
      };
    } finally {
      (built as BuiltAsset | null)?.dispose();
    }
  });
}

// =====================================================================================
// asset.verify.replay
// =====================================================================================

/** Empreinte conventionnelle d'un rejeu qui n'a produit aucun asset (le contrat exige un SHA-256). */
export const NO_METRICS_HASH = "0".repeat(64);

/** Codes du runtime qui disent « ce SDK ne connaît pas ce générateur » : impossible de juger. */
export const UNKNOWN_GENERATOR: ReadonlySet<string> = new Set(["recipe.generator_unknown", "recipe.generator_version"]);

export function replayExecutor(services: ExecutorServices): TaskExecutor {
  return defineExecutor("asset.verify.replay", services, async ({ payload, signal, log }) => {
    const blender = requireBlender(services);
    const submission = await withRetry(services, signal, () => services.content.submission(payload.submissionId));
    const declared = AssetValidationReportSchema.safeParse((submission?.result as { report?: unknown } | undefined)?.report);
    const description = await blender.describe(signal);
    const sameSdk = !declared.success || declared.data.sdkVersion === description.sdkVersion;

    type Replay = { hash: string; version: string; passed: boolean; failure: string | null };
    const replay = async (): Promise<Replay> => {
      let built: BuiltAsset;
      try {
        built = await blender.build({ recipe: payload.recipe, thumbnails: false, signal });
      } catch (e) {
        if (e instanceof BlenderBridgeError && (e.code === "recipe.invalid" || e.code === "build.failed")) {
          const issues = bridgeIssues(e);
          if (issues.some((i) => UNKNOWN_GENERATOR.has(i.code))) throw new TaskDeclined(`générateur inconnu de ce SDK : ${summarizeIssues(issues, 1)}`);
          return { hash: NO_METRICS_HASH, version: PINNED_BLENDER_VERSION, passed: false, failure: summarizeIssues(issues) };
        }
        throw e;
      }
      try {
        requirePinned(built.run.blenderVersion);
        if (!built.run.report) throw new Error("le runtime n'a rendu aucun rapport");
        return { hash: built.run.report.metricsHash, version: built.run.report.blenderVersion, passed: built.run.passed, failure: null };
      } finally {
        built.dispose();
      }
    };

    log("rejeu de la recette par Blender…");
    const first = await replay();
    const match = first.hash === payload.expectedMetricsHash;
    if (!match) {
      if (!sameSdk) {
        throw new TaskDeclined(`empreinte différente, mais la soumission vient du SDK ${declared.success ? declared.data.sdkVersion : "?"} et cette machine a le SDK ${description.sdkVersion} : impossible de juger`);
      }
      // Avant de pénaliser l'auteur, un second rejeu écarte une machine instable.
      log("empreinte différente : second rejeu de confirmation…");
      const second = await replay();
      if (second.hash !== first.hash) throw new TaskDeclined("deux rejeux locaux donnent deux empreintes différentes : cette machine ne peut pas juger");
    }
    const notes = match
      ? `Empreinte identique (Blender ${first.version}, SDK ${description.sdkVersion}).`
      : first.failure !== null
        ? `La recette ne se reconstruit pas (Blender ${first.version}, SDK ${description.sdkVersion}) : ${first.failure}. Empreinte conventionnelle nulle.`
        : `Empreinte différente au rejeu, deux fois de suite (Blender ${first.version}, SDK ${description.sdkVersion}) : ${first.hash} au lieu de ${payload.expectedMetricsHash}.`;
    return {
      result: {
        verdict: match ? "accept" : "reject",
        scores: { "metricsHash identique": match ? 5 : 0 },
        notes: notes.slice(0, 4000),
        metricsHash: first.hash,
        blenderVersion: first.version,
      },
      clientReport: { cliVersion: services.cliVersion, sdkVersion: description.sdkVersion },
    };
  });
}
