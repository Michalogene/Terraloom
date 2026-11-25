#!/usr/bin/env node
/**
 * Point d'entrée du CLI : branche les vraies dépendances (processus, fichiers, réseau,
 * navigateur, Blender, terminal, Ctrl+C) sur les commandes de commands.ts.
 * Lancement depuis le dépôt : `npm --prefix packages run cli -- <commande>`.
 */
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { findBlender, withProbedVersion } from "@terraloom/blender-sdk";
import { CLI_VERSION, createAiSession, createBackend, createNodeConfigFs, runCli, setupExecutors } from "./index";
import type { CliDeps } from "./index";

const shutdown = new AbortController();
let interrupts = 0;
const onSignal = () => {
  interrupts++;
  if (interrupts === 1) {
    process.stderr.write("\nArrêt demandé : la tâche en cours est interrompue et son bail rendu… (Ctrl+C à nouveau pour forcer)\n");
    shutdown.abort();
  } else {
    process.stderr.write("Arrêt forcé : un bail éventuel expirera de lui-même.\n");
    process.exit(130);
  }
};
process.on("SIGINT", onSignal);
process.on("SIGTERM", onSignal);

function openUrl(url: string): Promise<void> {
  if (!/^https?:\/\//.test(url)) return Promise.resolve();
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  return new Promise((resolve) => {
    try {
      const child = spawn(command as string, args as string[], { detached: true, stdio: "ignore", windowsHide: true });
      child.once("error", () => resolve());
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

async function prompt(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY === true });
  try {
    return await rl.question(question, { signal: shutdown.signal });
  } catch (e) {
    if (shutdown.signal.aborted) return "";
    throw e;
  } finally {
    rl.close();
  }
}

const deps: CliDeps = {
  env: process.env,
  platform: process.platform,
  home: homedir(),
  nodeVersion: process.version,
  fs: createNodeConfigFs(),
  io: {
    out: (line) => void process.stdout.write(`${line}\n`),
    err: (line) => void process.stderr.write(`${line}\n`),
    prompt,
  },
  connect: (settings, options) => createBackend(settings, options),
  openUrl,
  findBlender: () => findBlender(),
  probeBlender: (location) => withProbedVersion(location, 20_000),
  createExecutors: (request) => setupExecutors(request),
  probeAi: () => createAiSession(process.env).provider.probe(shutdown.signal),
  version: CLI_VERSION,
  signal: shutdown.signal,
};

const code = await runCli(deps, process.argv.slice(2), CLI_VERSION);
process.exitCode = code;
// Filet de sécurité : si une ressource oubliée maintenait le processus en vie, on sort quand même.
setTimeout(() => process.exit(code), 2_000).unref();
