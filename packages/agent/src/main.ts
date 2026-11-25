#!/usr/bin/env node
/**
 * Point d'entrée du CLI. Depuis le dépôt : `npm --prefix packages run --silent terraloom -- <commande>`
 * (les chemins sont alors relatifs au dossier d'où npm a été lancé).
 */
import { TerraloomError } from "./errors";
import { runCli } from "./cli";

const shutdown = new AbortController();
process.once("SIGINT", () => shutdown.abort());
process.once("SIGTERM", () => shutdown.abort());

async function readStdin(maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const b = chunk as Buffer;
    size += b.length;
    if (size > maxBytes) throw new TerraloomError("path.too_large", `l'entrée standard dépasse ${maxBytes} octets`);
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// npm exécute les scripts dans packages/ ; INIT_CWD est le dossier de la personne.
const cwd = process.env.npm_lifecycle_event === "terraloom" && process.env.INIT_CWD ? process.env.INIT_CWD : process.cwd();

process.exitCode = await runCli(
  {
    cwd,
    env: process.env,
    out: (t) => void process.stdout.write(t),
    err: (t) => void process.stderr.write(t),
    readStdin,
    signal: shutdown.signal,
  },
  process.argv.slice(2),
);
