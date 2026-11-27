/** Transport stdio : la sortie standard n'appartient qu'au protocole, les messages vont sur la sortie d'erreur. */
import type { Readable, Writable } from "node:stream";
import { StdioServerTransport, serveStdio } from "@modelcontextprotocol/server/stdio";
import type { Terraloom } from "../terraloom";
import { safeMessage } from "../text";
import { createMcpServer } from "./server";

export interface StdioOptions {
  stdin: Readable;
  stdout: Writable;
  err: (text: string) => void;
  signal?: AbortSignal;
}

/** Sert jusqu'à la fermeture de l'entrée standard (le client est parti) ou l'annulation. */
export async function serveMcpOverStdio(terraloom: Terraloom, { stdin, stdout, err, signal }: StdioOptions): Promise<void> {
  const closed = new Promise<void>((resolve) => {
    const done = () => resolve();
    stdin.once("end", done);
    stdin.once("close", done);
    stdin.once("error", done);
    stdout.once("error", done);
    if (signal?.aborted) done();
    else signal?.addEventListener("abort", done, { once: true });
  });
  const handle = serveStdio(() => createMcpServer(terraloom), {
    transport: new StdioServerTransport(stdin, stdout),
    onerror: (e) => err(`[terraloom] ${safeMessage(e.message)}\n`),
  });
  err(`[terraloom] serveur MCP prêt ; dossier de projet : ${terraloom.projectDir}\n`);
  await closed;
  await handle.close();
}
