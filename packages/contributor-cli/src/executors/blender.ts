/**
 * Blender vu par les exécuteurs : construction d'une recette dans un dossier temporaire, lecture
 * des fichiers produits, suppression du dossier. Aucune recette n'est du code : le blender-sdk
 * l'interprète (CLAUDE.md).
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PINNED_BLENDER_VERSION, describeRuntime, runRecipe } from "@terraloom/blender-sdk";
import type { RuntimeDescription, RuntimeEngine } from "@terraloom/blender-sdk";
import type { BlenderToolkit } from "./core";

/** Version de Blender d'un rapport conforme à la version épinglée (« 4.5.3 » pour « 4.5 »). */
export function isPinnedBlender(version: string | null): boolean {
  return version !== null && (version === PINNED_BLENDER_VERSION || version.startsWith(`${PINNED_BLENDER_VERSION}.`) || version.startsWith(`${PINNED_BLENDER_VERSION} `));
}

export interface BlenderToolkitOptions {
  engine: RuntimeEngine;
  /** Racine des dossiers temporaires. */
  tempRoot?: string;
  timeoutMs?: number;
  /** Environnement du processus Blender (défaut : celui du CLI) ; le Publisher n'y laisse aucun secret. */
  env?: NodeJS.ProcessEnv;
}

export function createBlenderToolkit(options: BlenderToolkitOptions): BlenderToolkit {
  let description: Promise<RuntimeDescription> | null = null;
  const timeout = options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs };
  const environment = options.env === undefined ? {} : { env: options.env };
  return {
    describe(signal) {
      if (!description) {
        const pending = describeRuntime({ engine: options.engine, signal, ...environment });
        pending.catch(() => {
          if (description === pending) description = null;
        });
        description = pending;
      }
      return description;
    },
    async build({ recipe, descriptor, thumbnails, signal }) {
      const root = mkdtempSync(join(options.tempRoot ?? tmpdir(), "terraloom-task-"));
      const dispose = () => {
        try {
          rmSync(root, { recursive: true, force: true, maxRetries: 3 });
        } catch {
          // Un dossier temporaire verrouillé (antivirus…) est laissé au système.
        }
      };
      try {
        const run = await runRecipe(recipe, {
          outDir: join(root, "out"),
          engine: options.engine,
          thumbnails,
          signal,
          ...timeout,
          ...environment,
          ...(descriptor ? { descriptor } : {}),
        });
        const known = new Map(run.files.map((f) => [f.name, f.path]));
        return {
          run,
          read(name) {
            const path = known.get(name);
            if (path === undefined) throw new Error(`fichier « ${name} » non produit par le runtime`);
            return new Uint8Array(readFileSync(path));
          },
          dispose,
        };
      } catch (e) {
        dispose();
        throw e;
      }
    },
  };
}
