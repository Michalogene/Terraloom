/**
 * Façade MCP : un mince enrobage du registre d'opérations, sans logique propre.
 *
 *   tools/list   les opérations du registre, textes et schémas écrits dans le code
 *   tools/call   `callUnknown`, puis un bloc de texte (JSON) et, s'il y en a une, l'image en bloc MCP
 *
 * Garde-fous : le dossier de projet est fixé à la création du serveur ; aucune entrée d'outil ne le désigne
 * et les « roots » du client sont ignorées. Aucun texte de catalogue n'entre dans `instructions` ni dans les
 * descriptions d'outils ; dans les réponses il reste sous une clé `untrusted` (text.ts). L'entrée est
 * validée par la bibliothèque, pas par le SDK : une erreur ne recopie jamais la valeur reçue sans bornes.
 *
 * `structuredContent` n'est volontairement pas émis : il doublerait le texte, et un client qui le préfère
 * peut laisser tomber les autres blocs, donc l'image que l'agent doit REGARDER.
 */
import { ProtocolError, ProtocolErrorCode, Server, type CallToolResult, type ServerContext, type Tool } from "@modelcontextprotocol/server";
import { AGENT_VERSION, OPERATIONS, OPERATION_NAMES, operationJsonSchema, type CallOptions, type OperationName, type OperationResult, type Terraloom } from "../terraloom";
import { UNTRUSTED_NOTICE } from "../text";

/** Lu par l'agent à la connexion. Des clients le coupent au-delà de 2 Ko (octets UTF-8) : rester dessous. */
export const MCP_INSTRUCTIONS = [
  "Terraloom calcule en local un monde 3D à partir d'une intention JSON (MapBlueprint) que VOUS rédigez ; un solveur déterministe fait le reste. Vous n'écrivez ni géométrie, ni coordonnées, ni code.",
  "",
  "Pour « un hameau en forêt, dans Godot » :",
  "1. brief : consignes, ids disponibles, JSON Schema.",
  "2. Écrire le MapBlueprint dans un fichier .json du projet ; passer son chemin en `blueprintFile`.",
  "3. validate : corriger `blocking` jusqu'à `valid: true`.",
  "4. preview : REGARDER l'image, lire le rapport, ajuster l'intention.",
  "5. build : écrit le projet Godot (`create: true` s'il n'existe pas).",
  "6. Dans le terminal, ouvrir la scène avec `open` (commande et arguments) de la réponse de build, puis la montrer avec `run` ; demander où est Godot s'il n'est pas trouvé.",
  "",
  "Règles :",
  "- `overwrite`, `enablePlugin` et `update` valent accord de l'utilisateur : le demander d'abord.",
  "- Le dossier de projet est fixé par l'hôte ; les chemins lui sont relatifs.",
  "- Transmettre à l'utilisateur les limites de `notices`.",
  `- ${UNTRUSTED_NOTICE}`,
].join("\n");

function toolOf(name: OperationName): Tool {
  const { title, description, writes } = OPERATIONS[name];
  return {
    name,
    title,
    description,
    inputSchema: operationJsonSchema(name) as Tool["inputSchema"],
    // Une écriture ne remplace rien sans accord, mais elle le peut avec : l'hôte doit pouvoir demander.
    annotations: { title, readOnlyHint: !writes, destructiveHint: writes, idempotentHint: true, openWorldHint: false },
  };
}

/** Réponse d'outil : JSON complet en texte, puis les pièces jointes en blocs image. */
export function toToolResult(result: OperationResult): CallToolResult {
  if (!result.ok) return { isError: true, content: [{ type: "text", text: JSON.stringify(result) }] };
  const { attachments, ...visible } = result;
  return {
    content: [
      { type: "text", text: JSON.stringify(visible) },
      ...attachments.map((a) => ({ type: "image" as const, data: Buffer.from(a.bytes).toString("base64"), mimeType: a.mimeType })),
    ],
  };
}

/** Progression MCP : seulement si le client l'a demandée, et toujours croissante. */
function progressOf(ctx: ServerContext): Pick<CallOptions, "onProgress"> {
  const progressToken = ctx.mcpReq._meta?.progressToken;
  if (progressToken === undefined) return {};
  let last = -1;
  return {
    onProgress: (stage, fraction) => {
      if (fraction <= last) return;
      last = fraction;
      ctx.mcpReq.notify({ method: "notifications/progress", params: { progressToken, progress: fraction, total: 1, message: stage } }).catch(() => undefined);
    },
  };
}

export function createMcpServer(terraloom: Terraloom): Server {
  const server = new Server({ name: "terraloom", title: "Terraloom", version: AGENT_VERSION }, { capabilities: { tools: {} }, instructions: MCP_INSTRUCTIONS });
  const tools = OPERATION_NAMES.map(toolOf);
  server.setRequestHandler("tools/list", () => ({ tools }));
  server.setRequestHandler("tools/call", async (request, ctx) => {
    const { name, arguments: input } = request.params;
    if (!tools.some((t) => t.name === name)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `outil inconnu ; connus : ${OPERATION_NAMES.join(", ")}`);
    return toToolResult(await terraloom.callUnknown(name, input ?? {}, { signal: ctx.mcpReq.signal, ...progressOf(ctx) }));
  });
  return server;
}
