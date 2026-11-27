/**
 * Consignes de rédaction et validation du blueprint.
 *
 * Les consignes viennent UNIQUEMENT du code (prompt système du kit de rédaction). Le catalogue n'y figure
 * que par ses ids, énumérations et nombres : aucun titre, aucune description.
 */
import { CONTRACTS_VERSION, MapBlueprintSchema, SeedSchema, z, type BlueprintRequest, type CatalogSnapshot, type ContractIssue, type MapBlueprint } from "@terraloom/contracts";
import { createAuthoringKit, isBlockingIssue, isRoadMaterial, parseLenientJson, selectRelevant, wordsOf } from "@terraloom/world-solver";
import { TerraloomError } from "../errors";
import type { ProjectRoot } from "../io/project-root";
import { byCodeUnit, safeMessage } from "../text";

const kit = createAuthoringKit();
export const MAX_BLUEPRINT_CHARS = 200_000;
export const MAX_PROMPT_CHARS = 8_000;
const MIN_SIZE_M = 256;
const MAX_SIZE_M = 16_384;

// ---------- consignes ----------

export const BriefInputSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(MAX_PROMPT_CHARS).describe("La demande de l'utilisateur, mot pour mot."),
  sizeM: z.number().min(MIN_SIZE_M).max(MAX_SIZE_M).default(1024).describe("Côté de la carte en mètres."),
  seed: SeedSchema.default(1).describe("Graine : même graine, même monde."),
  includeSchema: z.boolean().default(true).describe("Joindre le JSON Schema de la réponse."),
});
export type BriefInput = z.output<typeof BriefInputSchema>;

const LIMITS = { biomes: 40, styleKits: 30, lightingPresets: 24, roadMaterials: 16, poiAssets: 40, tags: 120 } as const;

const STEPS = [
  "Rédiger l'objet JSON MapBlueprint en suivant `instructions` et `responseJsonSchema`, avec uniquement les ids de `catalog` (détails : search, describe), et l'écrire dans un fichier du projet.",
  "Le valider avec validate, corriger chaque problème de `blocking`, recommencer jusqu'à `valid: true`.",
  "Demander un aperçu avec preview, REGARDER l'image, lire le rapport, ajuster l'intention si besoin.",
  "Construire avec build dans un projet Godot. N'écraser un fichier existant qu'avec l'accord explicite de l'utilisateur.",
] as const;

export function briefFor(input: BriefInput, catalog: CatalogSnapshot) {
  const request: BlueprintRequest = { prompt: input.prompt, sizeM: input.sizeM, seed: input.seed };
  const prompt = kit.buildPrompt(request, catalog);
  const words = wordsOf(input.prompt);
  const pick = <T, R>(items: readonly T[], limit: number, idOf: (t: T) => string, textOf: (t: T) => string, map: (t: T) => R) => {
    const { kept, omitted } = selectRelevant(items, limit, idOf, textOf, words);
    return { items: kept.map(map), omitted };
  };
  const tags = [...new Set(catalog.assets.flatMap((a) => a.tags))].sort(byCodeUnit);
  return {
    instructions: prompt.system,
    steps: [...STEPS],
    request,
    imposed: { contractsVersion: CONTRACTS_VERSION, prompt: request.prompt, seed: request.seed, "world.sizeM": request.sizeM },
    catalog: {
      biomes: pick(catalog.biomes, LIMITS.biomes, (b) => b.id, (b) => `${b.id} ${b.title} ${b.description}`, (b) => ({ id: b.id, ...b.climate })),
      styleKits: pick(catalog.styleKits, LIMITS.styleKits, (k) => k.id, (k) => `${k.id} ${k.title} ${k.description}`, (k) => ({ id: k.id, floors: k.floors, roof: k.roof.type, biomes: k.biomes.slice(0, 20) })),
      lightingPresets: pick(catalog.lightingPresets, LIMITS.lightingPresets, (p) => p.id, (p) => `${p.id} ${p.title} ${p.description}`, (p) => ({ id: p.id, timeOfDay: p.timeOfDay, weather: p.weather })),
      roadMaterials: pick(catalog.materials.filter(isRoadMaterial), LIMITS.roadMaterials, (m) => m.id, (m) => `${m.id} ${m.title} ${m.pbrClass}`, (m) => ({ id: m.id, pbrClass: m.pbrClass })),
      poiAssets: pick(
        catalog.assets.filter((a) => a.category === "landmark" || a.category === "infrastructure"),
        LIMITS.poiAssets,
        (a) => a.id,
        (a) => `${a.id} ${a.title} ${a.description} ${a.tags.join(" ")}`,
        (a) => ({ id: a.id, tags: a.tags.slice(0, 20) }),
      ),
      assetTags: pick(tags, LIMITS.tags, (t) => t, (t) => t, (t) => t),
    },
    responseJsonSchema: input.includeSchema ? prompt.responseJsonSchema : null,
  };
}

// ---------- entrée « blueprint » commune ----------

/** Un blueprint : l'objet JSON (ou son texte), ou un fichier du projet. Exactement l'un des deux. */
export const blueprintFields = {
  blueprint: z
    .union([z.string().max(MAX_BLUEPRINT_CHARS), z.record(z.string(), z.unknown())])
    .optional()
    .describe("Le MapBlueprint : objet JSON, ou son texte."),
  blueprintFile: z.string().min(1).max(512).optional().describe("Chemin du fichier JSON, relatif au dossier du projet."),
};

export function blueprintText(input: { blueprint?: string | Record<string, unknown> | undefined; blueprintFile?: string | undefined }, root: ProjectRoot): string {
  if ((input.blueprint === undefined) === (input.blueprintFile === undefined)) throw new TerraloomError("input.invalid", "donner soit `blueprint`, soit `blueprintFile`");
  if (input.blueprintFile !== undefined) {
    const bytes = root.read(input.blueprintFile, MAX_BLUEPRINT_CHARS);
    if (bytes === null) throw new TerraloomError("blueprint.missing", "fichier de blueprint introuvable dans le projet", { hint: "Chemin relatif au dossier du projet." });
    return Buffer.from(bytes).toString("utf8");
  }
  return typeof input.blueprint === "string" ? input.blueprint : JSON.stringify(input.blueprint);
}

// ---------- validation ----------

export const ValidateInputSchema = z.strictObject(blueprintFields);
export type ValidateInput = z.output<typeof ValidateInputSchema>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Un blueprint, éventuellement sous une enveloppe : pas un de ses sous-objets. */
function asBlueprint(v: unknown): Record<string, unknown> | null {
  if (!isRecord(v)) return null;
  if (isRecord(v.blueprint)) return v.blueprint;
  return "terrain" in v || "climate" in v || "world" in v ? v : null;
}

/** Blueprint contenu dans le texte, même entouré de prose ou légèrement malformé ; null sinon. */
function looseObject(text: string): Record<string, unknown> | null {
  try {
    return asBlueprint(JSON.parse(text));
  } catch {
    /* lecture tolérante ci-dessous */
  }
  for (let at = text.indexOf("{"), tries = 0; at >= 0 && tries < 16; at = text.indexOf("{", at + 1), tries++) {
    const r = parseLenientJson(text, at);
    const found = r.ok ? asBlueprint(r.value) : null;
    if (found) return found;
  }
  return null;
}

/**
 * La demande à laquelle le blueprint répond, relue dans le blueprint : ici rien n'est imposé de
 * l'extérieur. Une valeur absente ou hors bornes n'est PAS corrigée : elle sera signalée.
 */
function requestOf(text: string): { request: BlueprintRequest; missing: ContractIssue[] } {
  const raw = looseObject(text);
  const missing: ContractIssue[] = [];
  const shape = MapBlueprintSchema.shape;
  const read = <T>(path: string, value: unknown, schema: z.ZodType<T>, fallback: T, expected: string): T => {
    const r = schema.safeParse(value);
    if (r.success) return r.data;
    if (raw) missing.push({ path, code: "invalid_request_field", message: `${expected} attendu.` });
    return fallback;
  };
  const world = raw && isRecord(raw.world) ? raw.world : {};
  return {
    request: {
      prompt: read("prompt", raw?.prompt, shape.prompt.max(MAX_PROMPT_CHARS), "", "Texte de la demande d'origine"),
      seed: read("seed", raw?.seed, shape.seed, 1, "Entier de 0 à 4294967295"),
      sizeM: read("world.sizeM", world.sizeM, shape.world.shape.sizeM, 1024, `Nombre de ${MIN_SIZE_M} à ${MAX_SIZE_M}`),
    },
    missing,
  };
}

export interface ValidationData {
  valid: boolean;
  blocking: ContractIssue[];
  blockingOmitted: number;
  warnings: ContractIssue[];
  next: string;
}

const MAX_ISSUES = 40;
/** Le texte ne contient pas de blueprint lisible : seule cette erreur compte. */
const SYNTAX_CODES = new Set(["empty_response", "no_json", "invalid_json", "truncated_json", "not_a_blueprint", "response_too_large"]);
const clean = (i: ContractIssue): ContractIssue => ({ path: safeMessage(i.path), code: i.code, message: safeMessage(i.message) });

export function validateBlueprint(text: string, catalog: CatalogSnapshot): { data: ValidationData; blueprint: MapBlueprint | null } {
  const { request, missing } = requestOf(text);
  const parsed = kit.parseResponse(text, request, catalog);
  const unreadable = parsed.issues.some((i) => SYNTAX_CODES.has(i.code));
  const seen = new Set(missing.map((m) => m.path));
  const issues = unreadable ? parsed.issues : [...missing, ...parsed.issues.filter((i) => !seen.has(i.path))];
  // Une valeur « imposée » par un autre blueprint du même texte : on ne choisit pas à la place de l'agent.
  const blocks = (i: ContractIssue): boolean => isBlockingIssue(i) || i.code === "request_field_overridden";
  const blocking = issues.filter(blocks);
  const warnings = issues.filter((i) => !blocks(i));
  const valid = blocking.length === 0 && parsed.ok;
  return {
    blueprint: valid ? parsed.blueprint : null,
    data: {
      valid,
      blocking: blocking.slice(0, MAX_ISSUES).map(clean),
      blockingOmitted: Math.max(0, blocking.length - MAX_ISSUES),
      warnings: warnings.slice(0, MAX_ISSUES).map(clean),
      next: valid ? "Blueprint utilisable : demander un aperçu (preview), puis construire (build)." : "Corriger chaque problème de `blocking` (champ `path`), garder le reste et les mêmes ids, puis valider à nouveau.",
    },
  };
}

/** Blueprint valide, ou `blueprint.invalid` avec les problèmes à corriger. */
export function requireBlueprint(text: string, catalog: CatalogSnapshot): { blueprint: MapBlueprint; warnings: ContractIssue[] } {
  const { data, blueprint } = validateBlueprint(text, catalog);
  if (!blueprint) throw new TerraloomError("blueprint.invalid", `blueprint invalide : ${data.blocking.length + data.blockingOmitted} problème(s) bloquant(s)`, { hint: data.next, details: { blocking: data.blocking, warnings: data.warnings } });
  return { blueprint, warnings: data.warnings };
}
