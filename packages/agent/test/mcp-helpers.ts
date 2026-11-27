import { Client, InMemoryTransport, type ClientOptions } from "@modelcontextprotocol/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";
import { afterEach } from "vitest";
import { createMcpServer, type Terraloom } from "../src/index";

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close();
});

const newClient = (options: ClientOptions) => new Client({ name: "terraloom-test", version: "0" }, options);

/** Programme lancé comme le ferait un client MCP : environnement minimal, aucune variable du dépôt. */
export interface Program {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
}

export async function connectStdio(program: Program, options: ClientOptions = {}): Promise<{ client: Client; stderr: () => string; pid: () => number | null }> {
  const transport = new StdioClientTransport({ ...program, env: { ...getDefaultEnvironment(), ...program.env }, stderr: "pipe" });
  let stderr = "";
  transport.stderr?.on("data", (c: Buffer) => (stderr += c.toString("utf8")));
  const client = newClient(options);
  await client.connect(transport);
  open.push(() => client.close());
  return { client, stderr: () => stderr, pid: () => transport.pid };
}

/** Même protocole, sans processus : pour une bibliothèque réglée par le test (réseau simulé). */
export async function connectInMemory(terraloom: Terraloom): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = newClient({});
  await Promise.all([createMcpServer(terraloom).connect(b), client.connect(a)]);
  open.push(() => client.close());
  return client;
}

export interface ToolReply {
  isError: boolean;
  /** Le bloc de texte, relu. */
  json: any;
  images: { mimeType: string; bytes: Uint8Array }[];
}

export async function callTool(client: Client, name: string, input: Record<string, unknown> = {}, options: Parameters<Client["callTool"]>[1] = {}): Promise<ToolReply> {
  const result = await client.callTool({ name, arguments: input }, { timeout: 60_000, ...options });
  const [first, ...rest] = result.content;
  if (first?.type !== "text") throw new Error("le premier bloc doit être du texte");
  return {
    isError: result.isError === true,
    json: JSON.parse(first.text),
    images: rest.map((c) => {
      if (c.type !== "image") throw new Error(`bloc inattendu : ${c.type}`);
      return { mimeType: c.mimeType, bytes: new Uint8Array(Buffer.from(c.data, "base64")) };
    }),
  };
}
