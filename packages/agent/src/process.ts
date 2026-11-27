/** Câblage du programme sur le processus Node, commun au dépôt (`main.ts`) et au paquet (`main-packaged.ts`). */
import { runCli, type CliDeps } from "./cli";
import { TerraloomError } from "./errors";
import { serveMcpOverStdio } from "./mcp/stdio";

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

export async function runProcess(config: NonNullable<CliDeps["config"]> = {}): Promise<void> {
  const shutdown = new AbortController();
  process.once("SIGINT", () => shutdown.abort());
  process.once("SIGTERM", () => shutdown.abort());

  // npm exécute les scripts dans packages/ ; INIT_CWD est le dossier de la personne.
  const cwd = process.env.npm_lifecycle_event === "terraloom" && process.env.INIT_CWD ? process.env.INIT_CWD : process.cwd();
  const err = (t: string) => void process.stderr.write(t);

  process.exitCode = await runCli(
    {
      cwd,
      env: process.env,
      out: (t) => void process.stdout.write(t),
      err,
      readStdin,
      serveMcp: (terraloom) => serveMcpOverStdio(terraloom, { stdin: process.stdin, stdout: process.stdout, err, signal: shutdown.signal }),
      signal: shutdown.signal,
      config,
    },
    process.argv.slice(2),
  );
}
