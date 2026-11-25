/**
 * Ligne de commande du Publisher : options, réglages, assemblage des vraies dépendances, résumé
 * GitHub Actions et code de sortie (0 réussi, 1 une étape a échoué, 2 réglages invalides,
 * 130 interrompu).
 */
import { parseArgs } from "node:util";
import { PINNED_BLENDER_VERSION } from "@terraloom/blender-sdk";
import type { BlenderLocation } from "@terraloom/blender-sdk";
import { isPinnedBlender } from "../executors/blender";
import type { Clock } from "../loop";
import { createSecretGuard } from "../secrets";
import type { Env } from "../secrets";
import type { FetchLike } from "../supabase";
import type { TrustedBuilder } from "./build";
import { PUBLISHER_SECRET_NAMES, createStore, readSettings } from "./config";
import { PublisherError, messageOf } from "./core";
import { createDryRunDb, createPublisherClient, createPublisherDb } from "./db";
import { annotation, logSafe, renderMarkdown } from "./report";
import type { StepName } from "./report";
import { DEFAULT_BUILD_BUDGET_MS, DEFAULT_MAX_BUILDS, runPublisher } from "./run";
import type { PublisherOptions } from "./run";
import { createDryRunStore } from "./store";

export interface PublisherCliDeps {
  env: Env;
  clock: Clock;
  signal: AbortSignal;
  out(line: string): void;
  appendFile(path: string, text: string): void;
  writeFile(path: string, text: string): void;
  findBlender(): Promise<BlenderLocation>;
  toolkit(blender: BlenderLocation): TrustedBuilder;
  fetch?: FetchLike;
}

const STEPS: readonly StepName[] = ["heartbeat", "maintenance", "load", "build", "textures", "snapshot", "sync", "purge", "archive"];
/** Étapes qu'on peut sauter sans rendre les autres dangereuses. */
const SKIPPABLE: readonly StepName[] = ["maintenance", "build", "textures", "sync", "purge", "archive"];

export const PUBLISHER_HELP = `Publisher de Terraloom — reconstruit, met en ligne et archive (voir README).

Options :
  --dry-run            tout exécuter sans rien écrire (ni dépôt, ni base, ni bucket)
  --heartbeat-only     seulement le battement de cœur
  --max-builds <n>     reconstructions au plus (défaut : ${DEFAULT_MAX_BUILDS})
  --concurrency <n>    reconstructions simultanées, 1 à 8 (défaut : 2)
  --build-minutes <n>  durée des reconstructions, 1 à 300 (défaut : ${DEFAULT_BUILD_BUDGET_MS / 60_000})
  --skip <étapes>      étapes sautées parmi ${SKIPPABLE.join(", ")} (séparées par des virgules)
  --allow-shrink       accepter un instantané qui perd plus de la moitié d'une collection
  --report <fichier>   compte rendu JSON
  --help               cette aide

Réglages (environnement) : TERRALOOM_SUPABASE_URL, TERRALOOM_SUPABASE_SERVICE_KEY,
TERRALOOM_STORE (r2, huggingface ou local) et les variables du dépôt choisi.`;

export interface ParsedPublisherArgs {
  options: PublisherOptions;
  heartbeatOnly: boolean;
  help: boolean;
  report: string | null;
}

function integer(value: string | undefined, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < min || n > max) throw new PublisherError("config", `--${name} : entier de ${min} à ${max} attendu`);
  return n;
}

const OPTIONS = {
  "dry-run": { type: "boolean" },
  "heartbeat-only": { type: "boolean" },
  "max-builds": { type: "string" },
  concurrency: { type: "string" },
  "build-minutes": { type: "string" },
  skip: { type: "string" },
  "allow-shrink": { type: "boolean" },
  report: { type: "string" },
  help: { type: "boolean" },
} as const;

function parseOptions(argv: readonly string[]) {
  try {
    return parseArgs({ args: [...argv], allowPositionals: false, options: OPTIONS }).values;
  } catch (e) {
    throw new PublisherError("config", `option invalide : ${messageOf(e).split("\n")[0] ?? ""}`);
  }
}

export function parsePublisherArgs(argv: readonly string[]): ParsedPublisherArgs {
  const values = parseOptions(argv);
  const skip = (values.skip ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of skip) {
    if (!(SKIPPABLE as readonly string[]).includes(s)) throw new PublisherError("config", `--skip : étape « ${s} » inconnue ou obligatoire (parmi ${SKIPPABLE.join(", ")})`);
  }
  const maxBuilds = integer(values["max-builds"], "max-builds", 0, 5000);
  const concurrency = integer(values.concurrency, "concurrency", 1, 8);
  const minutes = integer(values["build-minutes"], "build-minutes", 1, 300);
  return {
    options: {
      dryRun: values["dry-run"] ?? false,
      allowShrink: values["allow-shrink"] ?? false,
      skip: skip as StepName[],
      ...(maxBuilds === undefined ? {} : { maxBuilds }),
      ...(concurrency === undefined ? {} : { concurrency }),
      ...(minutes === undefined ? {} : { buildBudgetMs: minutes * 60_000 }),
    },
    heartbeatOnly: values["heartbeat-only"] ?? false,
    help: values.help ?? false,
    report: values.report ?? null,
  };
}

export async function publisherCli(deps: PublisherCliDeps, argv: readonly string[]): Promise<number> {
  const guard = createSecretGuard(deps.env, PUBLISHER_SECRET_NAMES);
  const inActions = deps.env.GITHUB_ACTIONS === "true";
  const annotate = (level: "warning" | "error", text: string) => deps.out(inActions ? annotation(level, text, guard) : `${level === "error" ? "ERREUR" : "Attention"} : ${logSafe(text, guard)}`);
  try {
    const parsed = parsePublisherArgs(argv);
    if (parsed.help) {
      deps.out(PUBLISHER_HELP);
      return 0;
    }
    const settings = readSettings(deps.env);
    const network = deps.fetch ? { fetch: deps.fetch } : {};
    const store = createStore(settings.store, { clock: deps.clock, ...network });
    const db = createPublisherDb(createPublisherClient(settings.supabaseUrl, settings.serviceKey, network));
    const dryRun = parsed.options.dryRun ?? false;
    const builder = async (): Promise<TrustedBuilder> => {
      let blender: BlenderLocation;
      try {
        blender = await deps.findBlender();
      } catch (e) {
        throw new PublisherError("blender", `Blender indisponible : ${messageOf(e)}`, { cause: e });
      }
      if (!isPinnedBlender(blender.version)) throw new PublisherError("blender", `Blender ${blender.version ?? "(version inconnue)"} trouvé, la version épinglée est ${PINNED_BLENDER_VERSION}`);
      return deps.toolkit(blender);
    };
    const options: PublisherOptions = parsed.heartbeatOnly ? { ...parsed.options, skip: STEPS.filter((s) => s !== "heartbeat") } : parsed.options;
    const report = await runPublisher(
      {
        db: dryRun ? createDryRunDb(db) : db,
        store: dryRun ? createDryRunStore(store) : store,
        builder,
        clock: deps.clock,
        guard,
        log: deps.out,
        signal: deps.signal,
        fetch: deps.fetch,
      },
      options,
    );
    for (const w of report.warnings.slice(0, 20)) annotate("warning", w);
    for (const s of report.steps) if (s.status === "failed") annotate("error", `étape ${s.name} : ${s.detail}`);
    const summary = deps.env.GITHUB_STEP_SUMMARY;
    if (summary) deps.appendFile(summary, renderMarkdown(report, guard));
    if (parsed.report !== null) deps.writeFile(parsed.report, `${guard.redact(JSON.stringify(report, null, 2))}\n`);
    if (deps.signal.aborted) return 130;
    return report.ok ? 0 : 1;
  } catch (e) {
    annotate("error", messageOf(e));
    if (deps.signal.aborted) return 130;
    return e instanceof PublisherError && e.code === "config" ? 2 : 1;
  }
}
