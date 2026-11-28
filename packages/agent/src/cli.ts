/**
 * Façade en ligne de commande : lit les options, appelle UNE opération, écrit UN objet JSON sur la sortie
 * standard. Progression et messages pour humains sur la sortie d'erreur.
 *
 * Codes de sortie : 0 réussite · 1 échec de l'opération ou blueprint invalide · 2 mauvaise utilisation · 130 interruption.
 */
import { isAbsolute, resolve } from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { TerraloomError } from "./errors";
import { ProjectRoot, readBounded } from "./io/project-root";
import { MAX_BLUEPRINT_CHARS } from "./ops/authoring-ops";
import { AGENT_VERSION, OPERATIONS, createTerraloom, operationJsonSchema, type OperationName, type Terraloom, type TerraloomConfig } from "./terraloom";
import { messageOf } from "./text";

export interface CliDeps {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  out: (text: string) => void;
  err: (text: string) => void;
  /** Contenu de l'entrée standard, borné (pour `--blueprint -`). */
  readStdin: (maxBytes: number) => Promise<string>;
  /** Sert le protocole MCP jusqu'au départ du client. */
  serveMcp?: (terraloom: Terraloom) => Promise<void>;
  signal?: AbortSignal;
  /** Réglages de l'hôte (réseau, cache, greffon). */
  config?: Partial<Omit<TerraloomConfig, "projectDir">>;
}

type Options = NonNullable<ParseArgsConfig["options"]>;

const COMMON = {
  project: { type: "string", short: "p" },
  "catalog-url": { type: "string" },
  "catalog-sha256": { type: "string" },
  help: { type: "boolean", short: "h" },
  quiet: { type: "boolean", short: "q" },
} as const satisfies Options;

type Command = OperationName | "schema" | "mcp";

const COMMANDS: Record<Command, { usage: string; options: Options; positionals: number }> = {
  search: { usage: "search [mots…] [--kind K] [--category C] [--tag T]… [--biome B] [--limit N] [--offset N]", options: { kind: { type: "string" }, category: { type: "string" }, tag: { type: "string", multiple: true }, biome: { type: "string" }, limit: { type: "string" }, offset: { type: "string" } }, positionals: Infinity },
  describe: { usage: "describe <id> [--kind K]", options: { kind: { type: "string" } }, positionals: 1 },
  brief: { usage: 'brief --prompt "la demande" [--size 1024] [--seed 1] [--no-schema]', options: { prompt: { type: "string" }, size: { type: "string" }, seed: { type: "string" }, "no-schema": { type: "boolean" } }, positionals: 0 },
  validate: { usage: "validate --blueprint <fichier|->", options: { blueprint: { type: "string", short: "b" } }, positionals: 0 },
  preview: { usage: "preview --blueprint <fichier|-> [--out apercu.png] [--overwrite] [--image-size 640]", options: { blueprint: { type: "string", short: "b" }, out: { type: "string", short: "o" }, overwrite: { type: "boolean" }, "image-size": { type: "string" } }, positionals: 0 },
  build: { usage: "build --blueprint <fichier|-> [--godot dossier] [--create] [--enable-plugin] [--overwrite] [--overwrite-path chemin]… [--texture-quality 1k|2k|4k]", options: { blueprint: { type: "string", short: "b" }, godot: { type: "string" }, create: { type: "boolean" }, "enable-plugin": { type: "boolean" }, overwrite: { type: "boolean" }, "overwrite-path": { type: "string", multiple: true }, "image-size": { type: "string" }, "texture-quality": { type: "string" } }, positionals: 0 },
  lock: { usage: "lock [--update]", options: { update: { type: "boolean" } }, positionals: 0 },
  schema: { usage: "schema [opération]", options: {}, positionals: 1 },
  mcp: { usage: "mcp [--project dossier]", options: {}, positionals: 0 },
};

export const CLI_HELP = [
  `Terraloom ${AGENT_VERSION} — mondes 3D demandés à votre IA de code, en local.`,
  "",
  "Usage : terraloom <commande> [options]",
  "",
  ...Object.entries(OPERATIONS).map(([name, o]) => `  ${COMMANDS[name as OperationName].usage}\n      ${o.description}`),
  `  ${COMMANDS.schema.usage}\n      JSON Schema des entrées (toutes les opérations, ou une seule).`,
  `  ${COMMANDS.mcp.usage}\n      Serveur MCP sur stdio : les mêmes opérations, pour l'IA de code. Le dossier de projet est fixé ici.`,
  "",
  "Options communes :",
  "  -p, --project <dossier>      dossier du projet, seule zone lue et écrite (défaut : dossier courant)",
  "      --catalog-url <url>      instantané https du catalogue (défaut : TERRALOOM_CATALOG_URL, sinon catalogue de départ)",
  "      --catalog-sha256 <hex>   empreinte exigée de l'instantané (TERRALOOM_CATALOG_SHA256)",
  "  -q, --quiet                  pas de progression sur la sortie d'erreur",
  "  -h, --help · --version",
  "",
  "La sortie standard est un objet JSON (pour mcp : le protocole seul). Aucune clé d'API n'est lue ni demandée.",
].join("\n");

class UsageError extends Error {}

/** Nombre d'une option ; une valeur illisible est une erreur d'utilisation. */
function numberOf(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n)) throw new UsageError(`--${name} : nombre attendu`);
  return n;
}

/** Retire les clés indéfinies : les valeurs par défaut des schémas s'appliquent. */
function defined(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

async function blueprintInput(value: unknown, deps: CliDeps): Promise<{ blueprint: string }> {
  if (typeof value !== "string" || value === "") throw new UsageError("--blueprint <fichier|-> est obligatoire");
  if (value === "-") return { blueprint: await deps.readStdin(MAX_BLUEPRINT_CHARS) };
  // Un fichier nommé par la personne sur la ligne de commande : lecture seule, où qu'il soit.
  const bytes = readBounded(resolve(deps.cwd, value), MAX_BLUEPRINT_CHARS, "--blueprint");
  return { blueprint: Buffer.from(bytes).toString("utf8") };
}

async function inputOf(command: OperationName, values: Record<string, unknown>, positionals: string[], deps: CliDeps): Promise<Record<string, unknown>> {
  switch (command) {
    case "search":
      return defined({ query: positionals.join(" "), kind: values.kind, category: values.category, tags: values.tag, biome: values.biome, limit: numberOf(values.limit, "limit"), offset: numberOf(values.offset, "offset") });
    case "describe":
      if (positionals.length !== 1) throw new UsageError("describe attend un identifiant");
      return defined({ id: positionals[0], kind: values.kind });
    case "brief":
      if (typeof values.prompt !== "string") throw new UsageError('--prompt "la demande" est obligatoire');
      return defined({ prompt: values.prompt, sizeM: numberOf(values.size, "size"), seed: numberOf(values.seed, "seed"), includeSchema: values["no-schema"] ? false : undefined });
    case "validate":
      return blueprintInput(values.blueprint, deps);
    case "preview":
      return defined({ ...(await blueprintInput(values.blueprint, deps)), sizePx: numberOf(values["image-size"], "image-size") });
    case "build":
      return defined({
        ...(await blueprintInput(values.blueprint, deps)),
        godotDir: values.godot,
        create: values.create,
        enablePlugin: values["enable-plugin"],
        overwrite: values.overwrite ? "all" : values["overwrite-path"],
        sizePx: numberOf(values["image-size"], "image-size"),
        textureQuality: values["texture-quality"],
      });
    case "lock":
      return defined({ update: values.update });
  }
}

/** Écrit l'image rendue par `preview` ; l'aperçu par défaut a un nom lié au contenu, dans un dossier caché. */
function writePreview(root: ProjectRoot, out: string | undefined, name: string, bytes: Uint8Array, overwrite: boolean): string {
  const path = (out ?? `.terraloom/previews/${name}`).replace(/\\/g, "/");
  if (!path.toLowerCase().endsWith(".png")) throw new UsageError("--out : fichier .png attendu");
  const plan = root.plan([{ path, data: bytes, mode: out === undefined ? "consented" : "normal" }], overwrite ? "all" : "none");
  if (plan.conflicts.length > 0) throw new TerraloomError("build.conflict", "le fichier de sortie existe déjà", { hint: "Choisir un autre nom, ou --overwrite avec l'accord de l'utilisateur.", details: { conflicts: plan.conflicts } });
  root.commit(plan);
  return root.resolve(path);
}

export async function runCli(deps: CliDeps, argv: readonly string[]): Promise<number> {
  const [name, ...rest] = argv;
  // En mode MCP, la sortie standard n'appartient qu'au protocole : un échec de démarrage va sur l'autre.
  const json = (v: unknown) => (name === "mcp" ? deps.err : deps.out)(`${JSON.stringify(v, null, 2)}\n`);
  const usage = (message: string, command?: Command): number => {
    json({ ok: false, error: { code: "usage", message, hint: command ? `terraloom ${COMMANDS[command].usage}` : "terraloom --help", details: null } });
    return 2;
  };
  if (name === undefined || name === "help" || name === "--help" || name === "-h") {
    deps.out(`${CLI_HELP}\n`);
    return name === undefined ? 2 : 0;
  }
  if (name === "--version" || name === "version") {
    deps.out(`${AGENT_VERSION}\n`);
    return 0;
  }
  if (!Object.hasOwn(COMMANDS, name)) return usage(`commande inconnue ; commandes : ${Object.keys(COMMANDS).join(", ")}`);
  const command = name as Command;
  const spec = COMMANDS[command];

  try {
    let values: Record<string, unknown>;
    let positionals: string[];
    try {
      const parsed = parseArgs({ args: [...rest], options: { ...COMMON, ...spec.options }, allowPositionals: true, strict: true });
      values = parsed.values;
      positionals = parsed.positionals;
    } catch (cause) {
      throw new UsageError(messageOf(cause));
    }
    if (values.help) {
      deps.out(`terraloom ${spec.usage}\n`);
      return 0;
    }
    if (positionals.length > spec.positionals) throw new UsageError("argument en trop");

    if (command === "schema") {
      const wanted = positionals[0];
      if (wanted !== undefined && !Object.hasOwn(OPERATIONS, wanted)) throw new UsageError(`opération inconnue ; connues : ${Object.keys(OPERATIONS).join(", ")}`);
      const names = (wanted === undefined ? Object.keys(OPERATIONS) : [wanted]) as OperationName[];
      json({ ok: true, operation: "schema", data: Object.fromEntries(names.map((n) => [n, { title: OPERATIONS[n].title, description: OPERATIONS[n].description, writes: OPERATIONS[n].writes, input: operationJsonSchema(n) }])) });
      return 0;
    }

    const input = command === "mcp" ? {} : await inputOf(command, values, positionals, deps);
    const projectDir = resolve(deps.cwd, typeof values.project === "string" ? values.project : ".");
    const env = {
      ...deps.env,
      ...(typeof values["catalog-url"] === "string" ? { TERRALOOM_CATALOG_URL: values["catalog-url"], TERRALOOM_CATALOG_SHA256: undefined } : {}),
      ...(typeof values["catalog-sha256"] === "string" ? { TERRALOOM_CATALOG_SHA256: values["catalog-sha256"] } : {}),
    };
    if (typeof values.out === "string" && isAbsolute(values.out)) throw new UsageError("--out : chemin relatif au dossier du projet attendu");
    const terraloom = createTerraloom({ ...deps.config, env, projectDir });
    if (command === "mcp") {
      if (!deps.serveMcp) throw new UsageError("mcp : indisponible dans cet hôte");
      await deps.serveMcp(terraloom);
      return 0;
    }
    let last = "";
    const result = await terraloom.callUnknown(command, input, {
      ...(deps.signal ? { signal: deps.signal } : {}),
      onProgress: (stage, fraction) => {
        if (values.quiet || stage === last) return;
        last = stage;
        deps.err(`[terraloom] ${stage} ${Math.round(fraction * 100)} %\n`);
      },
    });
    if (!result.ok) {
      json(result);
      return result.error.code === "aborted" ? 130 : result.error.code === "input.invalid" ? 2 : 1;
    }
    const { attachments, ...visible } = result;
    let data = visible.data as Record<string, unknown>;
    const image = attachments[0];
    if (command === "preview" && image) {
      const path = writePreview(new ProjectRoot(projectDir), values.out as string | undefined, image.name, image.bytes, values.overwrite === true);
      data = { image: path, ...data };
    }
    json({ ...visible, data });
    return command === "validate" && data.valid === false ? 1 : 0;
  } catch (cause) {
    if (cause instanceof UsageError) return usage(cause.message, command);
    const e = cause instanceof TerraloomError ? cause : new TerraloomError("internal", `erreur inattendue : ${messageOf(cause)}`);
    json({ ok: false, operation: command, error: { code: e.code, message: e.message, hint: e.hint, details: e.details } });
    return 1;
  }
}
