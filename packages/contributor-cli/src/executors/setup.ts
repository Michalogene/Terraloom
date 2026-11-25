/**
 * Préparation des exécuteurs au démarrage de `run` : IA du contributeur (vérifiée sans rien
 * générer), Blender épinglé, catalogue. Une capacité déclarée mais inutilisable est RETIRÉE avec
 * une explication, au lieu de réclamer des tâches qui échoueraient.
 */
import type { Capability, ProfileRow, TaskTypeRow } from "@terraloom/contracts";
import { PINNED_BLENDER_VERSION } from "@terraloom/blender-sdk";
import type { BlenderLocation } from "@terraloom/blender-sdk";
import type { Clock, ExecutorRegistry } from "../loop";
import { AiError, createAiSession, describeAiSettings, formatUsd } from "../providers";
import type { AiProbeResult, AiSession, AiSettingOverrides } from "../providers";
import type { Env } from "../secrets";
import type { Backend, CurrentUser } from "../supabase";
import { createBlenderToolkit } from "./blender";
import type { BlenderToolkit } from "./core";
import { createExecutorRegistry, createExecutorServices } from "./index";

export interface ExecutorSetupRequest {
  env: Env;
  /** Capacités déclarées par le contributeur. */
  capabilities: readonly Capability[];
  ai: AiSettingOverrides;
  backend: Pick<Backend, "content" | "storage">;
  user: CurrentUser;
  profile: ProfileRow | null;
  taskTypes: readonly TaskTypeRow[];
  blender: BlenderLocation | null;
  clock: Clock;
  cliVersion: string;
  signal?: AbortSignal | undefined;
}

export interface SetupNote {
  level: "info" | "warn";
  text: string;
}

export interface ExecutorSetup {
  executors: ExecutorRegistry;
  /** Capacités réellement disponibles (celles déclarées à `claim_task`). */
  capabilities: Capability[];
  notes: SetupNote[];
  /** Dépense d'IA de la session, en une ligne ; null si aucun appel n'a été fait. */
  spending?(): string | null;
}

/** Remplacements pour les tests. */
export interface ExecutorSetupDeps {
  createAi?(env: Env, overrides: AiSettingOverrides): AiSession;
  createBlender?(location: BlenderLocation): BlenderToolkit;
}

export async function setupExecutors(request: ExecutorSetupRequest, deps: ExecutorSetupDeps = {}): Promise<ExecutorSetup> {
  const notes: SetupNote[] = [];
  const available = new Set<Capability>(request.capabilities);
  const drop = (capability: Capability, why: string) => {
    if (available.delete(capability)) notes.push({ level: "warn", text: `Capacité « ${capability} » retirée : ${why}` });
  };

  let session: AiSession | null = null;
  if (available.has("llm") || available.has("vision")) {
    let problem: string | null = null;
    let probe: AiProbeResult | null = null;
    try {
      session = deps.createAi ? deps.createAi(request.env, request.ai) : createAiSession(request.env, request.ai);
      probe = await session.provider.probe(request.signal);
      if (!probe.ok) problem = probe.detail;
    } catch (e) {
      if (!(e instanceof AiError)) throw e;
      problem = e.message;
    }
    if (problem !== null || !session) {
      session = null;
      drop("llm", problem ?? "IA indisponible");
      drop("vision", problem ?? "IA indisponible");
    } else {
      notes.push({ level: "info", text: `IA : ${describeAiSettings(session.settings)}.` });
      if (available.has("vision") && !session.provider.capabilities.vision) {
        drop("vision", `le modèle « ${session.provider.model} » ne lit pas les images (TERRALOOM_AI_VISION=1 pour forcer)`);
      }
    }
  }

  let blender: BlenderToolkit | null = null;
  if (available.has("blender")) {
    const location = request.blender;
    if (!location) drop("blender", "Blender introuvable");
    else if (location.pinned === false) {
      drop("blender", `Blender ${location.version ?? "?"} n'est pas la version épinglée ${PINNED_BLENDER_VERSION} : le rejeu par les pairs refuserait vos assets`);
    } else blender = deps.createBlender ? deps.createBlender(location) : createBlenderToolkit({ engine: { kind: "blender", blender: location } });
  }

  const capabilities = request.capabilities.filter((c) => available.has(c));
  const services = createExecutorServices({
    backend: request.backend,
    ai: session?.provider ?? null,
    blender,
    contributor: { userId: request.user.id, handle: request.profile?.handle ?? null },
    taskTypes: request.taskTypes,
    clock: request.clock,
    cliVersion: request.cliVersion,
  });
  return {
    executors: createExecutorRegistry(services, capabilities),
    capabilities,
    notes,
    spending() {
      const s = session?.limiter.snapshot();
      if (!s || s.requests === 0) return null;
      return `Dépense d'IA de la session : ${formatUsd(s.spentUsd)} sur ${formatUsd(s.maxUsd)} (${s.requests} appel(s), ${s.inputTokens + s.outputTokens} jetons${s.estimated ? ", en partie estimée au pire" : ""}).`;
    },
  };
}
