#!/usr/bin/env node
/**
 * Point d'entrée du Publisher : branche le vrai processus sur `publisherCli` (cli.ts).
 * Lancement depuis le dépôt : `npm --prefix packages run publisher -- --help`.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { locateBlender, withProbedVersion } from "@terraloom/blender-sdk";
import { createBlenderToolkit } from "../executors/blender";
import { systemClock } from "../loop";
import { publisherCli } from "./cli";
import { childEnv } from "./config";

const shutdown = new AbortController();
for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, () => shutdown.abort(new DOMException("arrêt demandé", "AbortError")));

const code = await publisherCli(
  {
    env: process.env,
    clock: systemClock,
    signal: shutdown.signal,
    out: (line) => void process.stdout.write(`${line}\n`),
    appendFile: (path, text) => appendFileSync(path, text, "utf8"),
    writeFile: (path, text) => writeFileSync(path, text, "utf8"),
    findBlender: async () => withProbedVersion(locateBlender(), 60_000),
    toolkit: (blender) => createBlenderToolkit({ engine: { kind: "blender", blender }, tempRoot: tmpdir(), timeoutMs: 5 * 60_000, env: childEnv(process.env) }),
  },
  process.argv.slice(2),
);
process.exitCode = code;
// Filet de sécurité : si une ressource oubliée maintenait le processus en vie, on sort quand même.
setTimeout(() => process.exit(code), 5_000).unref();
