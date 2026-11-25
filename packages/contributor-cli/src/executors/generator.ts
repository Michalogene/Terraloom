/**
 * `generator.author` : nouveau générateur paramétrique, écrit comme un GABARIT JSON (voir
 * generator-template.ts). Le modèle n'écrit aucune ligne de Python ; le gabarit est éprouvé dans
 * Blender sur `generatorTrials` jeux de paramètres aléatoires, plus les valeurs par défaut, les
 * extrêmes et les exemples (ARCHITECTURE.md §2.1, niveau C), avant d'être traduit en module.
 */
import { ASSET_STANDARD, deriveSeed } from "@terraloom/contracts";
import type { AssetRecipe, ContractIssue } from "@terraloom/contracts";
import { BlenderBridgeError } from "@terraloom/blender-sdk";
import type { TaskExecutor } from "../loop";
import { bridgeIssues, requireBlender, requirePinned } from "./assets";
import { TaskDeclined, askStructured, checkSchema, clientReport, dataBlock, defineExecutor, issue, jsonSchemaOf, summarizeIssues, systemPrompt, withRetry } from "./core";
import type { BlenderToolkit, CheckResult, ExecutorServices } from "./core";
import { SHAPE_PROGRAM_ID, TemplateDraftSchema, generatorSpecOf, instantiate, readTemplateParams, renderSource, templateIssues, templateOf, templateReference, trialSets } from "./generator-template";
import type { GeneratorTemplate, Trial } from "./generator-template";

/** Essais en échec rapportés au modèle avant d'interrompre la série. */
const MAX_FAILED_TRIALS = 3;

/** Construit chaque jeu d'essai dans Blender ; s'arrête après quelques échecs. */
export async function runTrials(blender: BlenderToolkit, template: GeneratorTemplate, trials: readonly Trial[], signal: AbortSignal): Promise<ContractIssue[]> {
  const out: ContractIssue[] = [];
  // Les expressions d'abord : l'arithmétique ne coûte rien, Blender plusieurs secondes par essai.
  for (const t of trials) {
    const { issues } = instantiate(template, t.params, t.seed);
    if (issues.length) out.push(issue("ops", "template.trial", `${t.label} ${JSON.stringify(t.params)} : ${summarizeIssues(issues, 2)}`));
    if (out.length >= MAX_FAILED_TRIALS) return out;
  }
  if (out.length) return out;
  for (const t of trials) {
    signal.throwIfAborted();
    const recipe = instantiate(template, t.params, t.seed).recipe as AssetRecipe;
    let failed: ContractIssue[] = [];
    try {
      const built = await blender.build({ recipe, descriptor: { id: `trial.${template.id}`.slice(0, 96), title: template.title, category: template.category }, thumbnails: false, signal });
      try {
        requirePinned(built.run.blenderVersion);
        if (!built.run.passed) failed = built.run.issues.filter((i) => i.severity === "error");
      } finally {
        built.dispose();
      }
    } catch (e) {
      if (!(e instanceof BlenderBridgeError) || (e.code !== "recipe.invalid" && e.code !== "build.failed")) throw e;
      failed = bridgeIssues(e);
    }
    if (failed.length) out.push(issue("ops", "template.trial", `${t.label} ${JSON.stringify(t.params)} : ${summarizeIssues(failed, 3)}`));
    if (out.length >= MAX_FAILED_TRIALS) break;
  }
  return out;
}

export function generatorExecutor(services: ExecutorServices): TaskExecutor {
  return defineExecutor("generator.author", services, async ({ payload, signal, log, task }) => {
    const blender = requireBlender(services);
    const description = await blender.describe(signal);
    const existing = await withRetry(services, signal, () => services.content.catalogIndex(["generator"]));
    if (description.generators.some((g) => g.id === payload.generatorId) || existing.some((r) => r.slug === payload.generatorId)) {
      throw new TaskDeclined(`le générateur « ${payload.generatorId} » existe déjà`);
    }
    if (!description.references[SHAPE_PROGRAM_ID]) throw new TaskDeclined(`le SDK local n'a pas le générateur ${SHAPE_PROGRAM_ID}`);

    type Value = { template: GeneratorTemplate; examples: AssetRecipe[]; trials: number };
    const answer = await askStructured<Value>({
      services,
      signal,
      log,
      system: systemPrompt(services, "generator.author", [
        "Tu n'écris PAS de Python : tu écris un GABARIT JSON, que l'outil traduit lui-même en générateur après l'avoir éprouvé dans Blender.",
        templateReference(payload.category),
        "Choisis 4 à 10 paramètres qui changent vraiment la forme, avec des plages réalistes ; ajoute des contraintes pour écarter les combinaisons impossibles plutôt que de réduire les plages.",
        "Le gabarit sera construit avec des paramètres tirés au hasard dans leurs plages : il doit être valide partout.",
        `Référence du programme de formes :\n${description.references[SHAPE_PROGRAM_ID] as string}`,
      ]),
      user: [dataBlock("tache", payload), "Écris le gabarit de ce générateur, avec 2 à 4 exemples de paramètres variés."].join("\n\n"),
      schema: jsonSchemaOf(TemplateDraftSchema),
      schemaName: "generator_template",
      check: async (value): Promise<CheckResult<Value>> => {
        const r = checkSchema(TemplateDraftSchema, value, "gabarit");
        if (!r.ok) return r;
        const template = templateOf(r.value, payload.generatorId, payload.category);
        const problems = templateIssues(template);
        if (problems.length) return { ok: false, issues: problems };
        const trials = trialSets(template, services.limits.generatorTrials, deriveSeed(0, task.id));
        if (!trials) return { ok: false, issues: [issue("constraints", "template.too_strict", "constraints : presque aucun tirage aléatoire ne les respecte ; resserre les plages des paramètres.")] };
        const exampleIssues: ContractIssue[] = [];
        const examples: AssetRecipe[] = [];
        r.value.examples.forEach((ex, i) => {
          const { values, issues } = readTemplateParams(template, ex.params);
          if (issues.length) exampleIssues.push(issue(`examples[${i}]`, "template.example", `examples[${i}] : ${summarizeIssues(issues, 3)}`));
          else {
            trials.push({ label: `exemple ${i + 1}`, seed: ex.seed, params: values });
            examples.push({ recipeVersion: 1, generatorId: template.id, generatorVersion: template.version, seed: ex.seed, params: ex.params });
          }
        });
        if (exampleIssues.length) return { ok: false, issues: exampleIssues };
        log(`${trials.length} jeux de paramètres à éprouver dans Blender (${ASSET_STANDARD.maxTriangles[payload.category]} triangles au plus)…`);
        const failed = await runTrials(blender, template, trials, signal);
        return failed.length ? { ok: false, issues: failed } : { ok: true, value: { template, examples, trials: trials.length } };
      },
    });
    const { template, examples, trials } = answer.value;
    return {
      result: { item: generatorSpecOf(template), sourcePython: renderSource(template), exampleRecipes: examples },
      modelInfo: answer.modelInfo,
      clientReport: { ...clientReport(services, answer), trials, sdkVersion: description.sdkVersion },
    };
  });
}
