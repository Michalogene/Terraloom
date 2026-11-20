/**
 * Kit de rédaction — ANALYSE TOLÉRANTE de la réponse du LLM.
 *
 *   1. Extraction : l'objet JSON qui ressemble le plus à un MapBlueprint, où qu'il soit dans le
 *      texte (bloc Markdown, phrase d'introduction, enveloppe `{ "blueprint": … }` ; à égalité,
 *      le dernier l'emporte). Syntaxe lâche réparée (voir `lenient-json.ts`), réponse tronquée
 *      reconnue comme telle. Au plus 64 accolades essayées, réponse bornée à 1 M caractères.
 *   2. Valeurs imposées par la demande (contractsVersion, prompt, seed, world.sizeM) : complétées
 *      si absentes, remplacées (avec remarque) si le modèle les a modifiées.
 *   3. Champs inconnus : ignorés avec remarque ; ceux qui ressemblent à des COORDONNÉES sont
 *      bloquants (le blueprint n'en contient jamais, ARCHITECTURE.md §3).
 *   4. `MapBlueprintSchema` : chaque problème Zod est traduit en un message français qui cite la
 *      valeur reçue, la forme attendue (lue dans le JSON Schema) et, quand c'est possible, une
 *      suggestion (« vouliez-vous dire « valley » ? »).
 *   5. Références (`validateBlueprintReferences` des contrats, enrichie de suggestions) et
 *      cohérence : relations réflexives ou contradictoires, tags de POI inconnus, mer absente
 *      pour un archétype maritime, preset incohérent… Ces contrôles tournent même quand le
 *      schéma échoue, sur une vue prudente des données, pour tout signaler en une passe.
 *
 * Un problème est BLOQUANT sauf si son code figure dans `AUTHORING_WARNING_CODES` ; le résultat
 * est `ok` si et seulement s'il n'y a aucun problème bloquant. Pur, déterministe, sans E/S.
 */
import {
  MapBlueprintSchema,
  RelationSchema,
  TerrainArchetypeSchema,
  WeatherSchema,
  validateBlueprintReferences,
  z,
  type BlueprintParseResult,
  type BlueprintRequest,
  type CatalogSnapshot,
  type ContractIssue,
  type MapBlueprint,
} from "@terraloom/contracts";
import { JSON_REPAIR_LABELS, excerptAround, formatJsonPath, lineColumn, parseLenientJson, type LenientJsonFailure, type LenientJsonSuccess } from "./lenient-json";
import { blueprintJsonSchema, byCodeUnit, catalogTags, foldText, imposedValues, isRoadMaterial, type JsonSchemaNode } from "./prompt";

type Path = (string | number)[];
type ZodIssue = z.core.$ZodIssue;
type Json = Record<string, unknown>;

// =====================================================================================
// sévérité
// =====================================================================================

/** Codes NON bloquants : le blueprint reste utilisable, le problème est signalé. */
export const AUTHORING_WARNING_CODES: ReadonlySet<string> = new Set([
  "json_repaired",
  "json_unwrapped",
  "multiple_json",
  "request_field_overridden",
  "unknown_key",
  "duplicate_relation",
  "unknown_asset_tag",
  "spawn_not_place",
  "no_sea",
  "exit_center",
  "duplicate_exit",
  "style_kit_biome_mismatch",
  "preset_mismatch",
]);

export function isBlockingIssue(issue: Pick<ContractIssue, "code">): boolean {
  return !AUTHORING_WARNING_CODES.has(issue.code);
}

/** Taille maximale d'une réponse analysée (caractères). */
export const MAX_RESPONSE_CHARS = 1_000_000;
/** Nombre maximal d'accolades ouvrantes essayées comme début d'objet. */
const MAX_JSON_ATTEMPTS = 64;
/** Nombre minimal de clés de premier niveau pour qu'un objet soit pris pour un blueprint complet. */
const MIN_BLUEPRINT_KEYS = 6;

const BLUEPRINT_KEYS: readonly string[] = Object.keys(MapBlueprintSchema.shape);
const RELATION_TYPES: readonly string[] = RelationSchema.options.map((o) => o.shape.type.value);
const DIRECTED_RELATIONS = new Set(["road", "visible"]);
const MARITIME = new Set(["coastal", "island", "archipelago"]);
const WEATHERS: readonly string[] = WeatherSchema.options;
const ARCHETYPES: readonly string[] = TerrainArchetypeSchema.options;

// =====================================================================================
// petits outils
// =====================================================================================

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const get = (v: unknown, k: string): unknown => (isObj(v) && Object.prototype.hasOwnProperty.call(v, k) ? v[k] : undefined);

function clipText(s: string, max = 60): string {
  const t = s.replace(/\s+/g, " ");
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

/** Description française d'une valeur reçue. */
export function describeValue(v: unknown): string {
  if (v === undefined) return "rien";
  if (v === null) return "null";
  if (typeof v === "string") return v === "" ? "une chaîne vide" : `« ${clipText(v)} »`;
  if (typeof v === "number") return Number.isNaN(v) ? "NaN" : `le nombre ${v}`;
  if (typeof v === "boolean") return `le booléen ${v}`;
  if (Array.isArray(v)) return v.length === 0 ? "un tableau vide" : `un tableau de ${v.length} élément${v.length > 1 ? "s" : ""}`;
  return "un objet";
}

/** Valeur citée après « Valeur » : « texte », 12, null, un tableau… */
export function showValue(v: unknown): string {
  if (typeof v === "number") return Number.isNaN(v) ? "NaN" : String(v);
  if (typeof v === "boolean") return String(v);
  return describeValue(v);
}

/** Analyse `a.b[0].c` -> ["a", "b", 0, "c"]. */
export function parseIssuePath(path: string): Path {
  const out: Path = [];
  const re = /([^.[\]]+)|\[(\d+)\]/g;
  for (let m = re.exec(path); m; m = re.exec(path)) out.push(m[2] !== undefined ? Number(m[2]) : (m[1] as string));
  return out;
}

function valueAt(root: unknown, path: readonly (string | number | symbol)[]): unknown {
  let v: unknown = root;
  for (const k of path) {
    if (typeof k === "number") v = Array.isArray(v) ? v[k] : undefined;
    else if (typeof k === "string") v = get(v, k);
    else return undefined;
  }
  return v;
}

const toPath = (p: readonly PropertyKey[]): Path => p.map((k) => (typeof k === "number" ? k : String(k)));

/** Distance d'édition (Levenshtein) bornée, sur des chaînes courtes. */
function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  let cur = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min((prev[j] as number) + 1, (cur[j - 1] as number) + 1, (prev[j - 1] as number) + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n] as number;
}

/** Clé de comparaison : repliée, séparateurs unifiés (« North-East » ~ « north_east »). */
const looseKey = (s: string): string => foldText(s).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/**
 * Valeurs candidates les plus proches de `value` (au plus `max`), ordre déterministe : égalité
 * lâche, puis inclusion, puis distance d'édition ≤ max(2, ⌊longueur/3⌋).
 */
export function closestMatches(value: string, candidates: readonly string[], max = 3): string[] {
  const k = looseKey(value);
  if (k === "") return [];
  const scored: { c: string; s: number }[] = [];
  for (const c of [...new Set(candidates)].sort(byCodeUnit)) {
    if (c === value) continue;
    const ck = looseKey(c);
    let s: number;
    if (ck === k) s = 0;
    else if (k.length >= 4 && (ck.includes(k) || k.includes(ck))) s = 1 + Math.abs(ck.length - k.length) / 100;
    else {
      const d = editDistance(k, ck);
      if (d > Math.max(2, Math.floor(Math.max(k.length, ck.length) / 3))) continue;
      s = 2 + d;
    }
    scored.push({ c, s });
  }
  scored.sort((a, b) => a.s - b.s || byCodeUnit(a.c, b.c));
  // une égalité lâche (casse, accents, séparateurs) est LA correction : on ne propose qu'elle
  const exact = scored.filter((x) => x.s === 0);
  return (exact.length > 0 ? exact : scored).slice(0, max).map((x) => x.c);
}

function suggestion(value: unknown, candidates: readonly string[]): string {
  if (typeof value !== "string") return "";
  const m = closestMatches(value, candidates);
  if (m.length === 0) return "";
  return m.length === 1 ? ` Vouliez-vous dire « ${m[0]} » ?` : ` Vouliez-vous dire ${m.map((x) => `« ${x} »`).join(" ou ")} ?`;
}

function listValues(values: readonly unknown[], max = 16): string {
  const shown = values.slice(0, max).map((v) => (typeof v === "string" ? v : JSON.stringify(v)));
  return values.length > max ? `${shown.join(", ")}, … (${values.length} au total)` : shown.join(", ");
}

/** Proposition de slug valide à partir d'un texte libre (null si impossible). */
export function slugify(s: string): string | null {
  const t = foldText(s)
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/[._-]{2,}/g, (m) => m[0] as string)
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 96)
    .replace(/[._-]+$/g, "");
  return /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(t) && t.length >= 2 ? t : null;
}

// =====================================================================================
// JSON Schema : nœud à un chemin (pour décrire la forme attendue)
// =====================================================================================

const isNode = (v: unknown): v is JsonSchemaNode => typeof v === "object" && v !== null && !Array.isArray(v);

/** Variante d'un `anyOf` correspondant à la valeur (constante `type` des relations, sinon type JSON). */
function resolveVariant(node: JsonSchemaNode, value: unknown): JsonSchemaNode {
  if (!Array.isArray(node.anyOf)) return node;
  const variants = node.anyOf.filter(isNode);
  if (isObj(value)) {
    const t = value.type;
    const byConst = variants.find((v) => isNode(v.properties) && isNode(v.properties.type) && v.properties.type.const === t);
    if (byConst) return byConst;
    const objects = variants.filter((v) => v.type === "object");
    if (objects.length === 1) return objects[0] as JsonSchemaNode;
    return node;
  }
  const nonNull = variants.filter((v) => v.type !== "null");
  return nonNull.length === 1 ? (nonNull[0] as JsonSchemaNode) : node;
}

function schemaAt(schema: JsonSchemaNode, path: readonly (string | number)[], root: unknown): JsonSchemaNode | null {
  let node: JsonSchemaNode = schema;
  let value: unknown = root;
  for (const k of path) {
    node = resolveVariant(node, value);
    let next: unknown;
    if (typeof k === "number") next = node.items;
    else next = isNode(node.properties) ? get(node.properties, k) : undefined;
    if (!isNode(next)) return null;
    node = next;
    value = typeof k === "number" ? (Array.isArray(value) ? value[k] : undefined) : get(value, k);
  }
  return node;
}

/** Forme attendue, en français, d'un nœud de schéma. */
export function describeExpected(node: JsonSchemaNode | null): string {
  if (!node) return "une valeur valide";
  if ("const" in node) return `exactement ${JSON.stringify(node.const)}`;
  if (Array.isArray(node.enum)) return `une valeur parmi : ${listValues(node.enum)}`;
  if (Array.isArray(node.anyOf)) {
    const parts = node.anyOf.filter(isNode).map(describeExpected);
    return [...new Set(parts)].join(", ou ");
  }
  const t = node.type;
  if (Array.isArray(t)) return t.map((x) => describeExpected({ ...node, type: x })).join(" ou ");
  const range = () => {
    const min = node.minimum as number | undefined;
    const max = node.maximum as number | undefined;
    if (min !== undefined && max !== undefined) return ` entre ${min} et ${max}`;
    if (min !== undefined) return ` supérieur ou égal à ${min}`;
    if (max !== undefined) return ` inférieur ou égal à ${max}`;
    if (node.exclusiveMinimum !== undefined) return ` strictement supérieur à ${node.exclusiveMinimum as number}`;
    return "";
  };
  switch (t) {
    case "null":
      return "null";
    case "boolean":
      return "un booléen (true ou false)";
    case "string":
      return node.pattern ? "un identifiant (slug : minuscules, chiffres, . _ -)" : "une chaîne de caractères";
    case "number":
      return `un nombre${range()}`;
    case "integer":
      return `un nombre entier${range()}`;
    case "array": {
      const min = node.minItems as number | undefined;
      const max = node.maxItems as number | undefined;
      if (min === 2 && max === 2) return "un intervalle [min, max] de deux nombres";
      return "un tableau";
    }
    case "object":
      return "un objet";
    default:
      return "une valeur valide";
  }
}

// =====================================================================================
// problèmes internes (chemin structuré) -> ContractIssue
// =====================================================================================

interface Draft {
  path: Path;
  code: string;
  message: string;
}

function finalize(drafts: Draft[]): ContractIssue[] {
  // fusion des problèmes portant sur le même chemin et le même code
  const merged: Draft[] = [];
  for (const d of drafts) {
    const same = merged.find((m) => m.code === d.code && formatJsonPath(m.path) === formatJsonPath(d.path));
    if (!same) merged.push({ ...d });
    else if (!same.message.includes(d.message)) same.message = `${same.message} ; ${d.message}`;
  }
  const issues = merged.map((d) => ({ path: formatJsonPath(d.path), code: d.code, message: d.message }));
  return [...issues.filter(isBlockingIssue), ...issues.filter((i) => !isBlockingIssue(i))];
}

// =====================================================================================
// 1. extraction
// =====================================================================================

interface Extracted {
  value: Json;
  repairs: LenientJsonSuccess["repairs"];
  duplicateKeys: string[];
  unwrapped: string | null;
  multiple: boolean;
}

function blueprintScore(v: unknown): number {
  if (!isObj(v)) return 0;
  let n = 0;
  for (const k of BLUEPRINT_KEYS) if (Object.prototype.hasOwnProperty.call(v, k)) n++;
  return n;
}

/** L'objet blueprint lui-même, ou le meilleur objet enveloppé (deux niveaux au plus). */
function unwrapBlueprint(v: unknown, depth = 0, path: Path = []): { value: Json; score: number; path: Path } | null {
  if (!isObj(v)) return null;
  const own = blueprintScore(v);
  if (own > 0 || depth >= 2) return own > 0 ? { value: v, score: own, path } : null;
  let best: { value: Json; score: number; path: Path } | null = null;
  for (const k of Object.keys(v)) {
    const child = v[k];
    const candidates = Array.isArray(child) ? child.map((c, i) => unwrapBlueprint(c, depth + 1, [...path, k, i])) : [unwrapBlueprint(child, depth + 1, [...path, k])];
    for (const c of candidates) if (c && (!best || c.score > best.score)) best = c;
  }
  return best;
}

function jsonFailureIssue(text: string, f: LenientJsonFailure): Draft {
  const { line, column } = lineColumn(text, f.offset);
  if (f.truncated)
    return {
      path: [],
      code: "truncated_json",
      message: `La réponse s'arrête au milieu de l'objet JSON (${f.reason}, ligne ${line}) : elle a probablement été coupée par la limite de longueur de sortie. Renvoie l'objet COMPLET, sans texte autour, au besoin plus concis (titres courts, moins d'objectifs).`,
    };
  return {
    path: [],
    code: "invalid_json",
    message: `JSON invalide ligne ${line}, colonne ${column} : ${f.reason}. Extrait : ${excerptAround(text, f.offset)}`,
  };
}

function extract(text: string): { ok: true; data: Extracted } | { ok: false; issue: Draft } {
  const successes: (LenientJsonSuccess & { found: { value: Json; score: number; path: Path } | null })[] = [];
  const failures: LenientJsonFailure[] = [];
  let pos = 0;
  for (let attempt = 0; attempt < MAX_JSON_ATTEMPTS; attempt++) {
    const i = text.indexOf("{", pos);
    if (i < 0) break;
    const r = parseLenientJson(text, i);
    if (r.ok) {
      successes.push({ ...r, found: unwrapBlueprint(r.value) });
      pos = r.end;
    } else {
      failures.push(r);
      pos = i + 1;
    }
  }

  let best: (typeof successes)[number] | null = null;
  let bestScore = 0;
  let fullCount = 0;
  for (const s of successes) {
    const score = s.found?.score ?? 0;
    if (score >= MIN_BLUEPRINT_KEYS) fullCount++;
    // meilleur score ; à égalité, le DERNIER (une réponse qui se corrige finit par la bonne version)
    if (best === null || (score > 0 && score >= bestScore)) {
      best = s;
      bestScore = score;
    }
  }

  if (bestScore < MIN_BLUEPRINT_KEYS && failures.length > 0) {
    // l'objet principal est probablement celui qui a échoué : on rapporte l'échec le plus avancé
    let worst = failures[0] as LenientJsonFailure;
    for (const f of failures) if (f.offset > worst.offset) worst = f;
    return { ok: false, issue: jsonFailureIssue(text, worst) };
  }
  if (!best) {
    const head = text.trim();
    return {
      ok: false,
      issue: {
        path: [],
        code: "no_json",
        message: `Aucun objet JSON dans la réponse${head ? ` (début : « ${clipText(head, 80)} »)` : ""}. Réponds uniquement par l'objet JSON MapBlueprint, de « { » à « } ».`,
      },
    };
  }
  if (!best.found) {
    const keys = isObj(best.value) ? Object.keys(best.value) : [];
    return {
      ok: false,
      issue: {
        path: [],
        code: "not_a_blueprint",
        message: `L'objet JSON trouvé n'est pas un MapBlueprint${keys.length ? ` (clés : ${listValues(keys, 8)})` : ""} : aucune des clés attendues (${BLUEPRINT_KEYS.join(", ")}) n'y figure.`,
      },
    };
  }
  return {
    ok: true,
    data: {
      value: best.found.value,
      repairs: best.repairs,
      duplicateKeys: best.duplicateKeys,
      unwrapped: best.found.path.length > 0 ? formatJsonPath(best.found.path) : null,
      multiple: fullCount > 1,
    },
  };
}

// =====================================================================================
// 2. valeurs imposées
// =====================================================================================

function applyImposed(bp: Json, request: BlueprintRequest, drafts: Draft[]): Path[] {
  const v = imposedValues(request);
  const imposedPaths: Path[] = [["contractsVersion"], ["prompt"], ["seed"], ["world", "sizeM"]];
  const set = (target: Json, key: string, value: unknown, path: Path, label: string) => {
    const had = Object.prototype.hasOwnProperty.call(target, key);
    const old = target[key];
    if (had && old !== value)
      drafts.push({
        path,
        code: "request_field_overridden",
        message: `${label} : ${describeValue(old)} remplacé par la valeur imposée par la demande (${typeof value === "string" ? clipText(JSON.stringify(value), 40) : String(value)}).`,
      });
    Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
  };
  set(bp, "contractsVersion", v.contractsVersion, ["contractsVersion"], "contractsVersion");
  set(bp, "prompt", v.prompt, ["prompt"], "prompt (la demande doit être recopiée mot pour mot)");
  set(bp, "seed", v.seed, ["seed"], "seed");
  const world = get(bp, "world");
  if (isObj(world)) set(world, "sizeM", v.sizeM, ["world", "sizeM"], "world.sizeM");
  return imposedPaths;
}

// =====================================================================================
// 3. champs inconnus et coordonnées
// =====================================================================================

const COORDINATE_KEYS = new Set([
  "x", "y", "z", "xy", "xz", "xyz", "pos", "position", "positions", "location", "loc", "center", "centre", "point", "points",
  "coord", "coords", "coordinate", "coordinates", "lat", "lon", "lng", "latitude", "longitude", "offset", "bounds", "bbox",
  "polygon", "polyline", "vertices", "waypoints", "path", "distancem", "radius", "radiusm", "width", "widthm", "height", "heightm",
  "elevation", "elevationm", "altitude", "altitudem", "rotation", "yaw", "heading",
]);

const isNumericVector = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.length >= 2 &&
  (v.every((x) => typeof x === "number") || v.every((x) => Array.isArray(x) && x.length >= 2 && x.every((y) => typeof y === "number")));

function looksLikeCoordinate(key: string, value: unknown): boolean {
  return COORDINATE_KEYS.has(key.toLowerCase().replace(/[^a-z0-9]/g, "")) || isNumericVector(value);
}

function checkUnknownKeys(value: unknown, node: JsonSchemaNode, path: Path, drafts: Draft[]): void {
  const n = resolveVariant(node, value);
  if (isObj(value) && isNode(n.properties)) {
    const props = n.properties;
    const known = Object.keys(props);
    for (const k of Object.keys(value)) {
      const child = value[k];
      const sub = get(props, k); // propriété PROPRE : « __proto__ » n'est pas un champ du schéma
      if (isNode(sub)) {
        checkUnknownKeys(child, sub, [...path, k], drafts);
        continue;
      }
      const where = formatJsonPath(path) || "la racine";
      if (looksLikeCoordinate(k, child))
        drafts.push({
          path: [...path, k],
          code: "coordinates_forbidden",
          message: `Champ « ${k} » interdit dans ${where} : un blueprint ne contient aucune coordonnée ni dimension chiffrée. Exprime l'emplacement par anchor, siteHints ou relations ; le solveur calcule la géométrie.`,
        });
      else
        drafts.push({
          path: [...path, k],
          code: "unknown_key",
          message: `Champ inconnu « ${k} » dans ${where}, ignoré.${suggestion(k, known)} Champs permis ici : ${known.join(", ")}.`,
        });
    }
    return;
  }
  if (Array.isArray(value) && isNode(n.items)) value.forEach((item, i) => checkUnknownKeys(item, n.items as JsonSchemaNode, [...path, i], drafts));
}

// =====================================================================================
// 4. schéma Zod -> messages lisibles
// =====================================================================================

const ORIGIN_UNIT: Readonly<Record<string, [string, string]>> = {
  string: ["caractère", "caractères"],
  array: ["élément", "éléments"],
  set: ["élément", "éléments"],
};

/**
 * Valeurs permises pour un champ qui RÉFÉRENCE quelque chose (id du catalogue, id d'entité, tag
 * d'asset) : sert aux suggestions, y compris quand la valeur n'est même pas un slug valide.
 */
function referenceCandidates(path: Path, root: Json, catalog: CatalogSnapshot): string[] {
  const last = path[path.length - 1];
  const parent = path[path.length - 2];
  if (last === "biomeId") return catalog.biomes.map((b) => b.id);
  if (last === "styleKitId") return catalog.styleKits.map((k) => k.id);
  if (last === "presetId") return catalog.lightingPresets.map((p) => p.id);
  if (last === "surfaceMaterialId") return (catalog.materials.some(isRoadMaterial) ? catalog.materials.filter(isRoadMaterial) : catalog.materials).map((m) => m.id);
  if (typeof last === "number" && parent === "assetTags") return catalogTags(catalog);
  const head = path[0];
  if ((head === "relations" && (last === "from" || last === "to" || last === "a" || last === "b")) || (head === "gameplay" && (last === "at" || last === "spawnAt"))) {
    const k = entityIds(root);
    return [...new Set([...k.settlements, ...k.pois, ...k.features])];
  }
  return [];
}

function describeZodIssue(issue: ZodIssue, root: Json, schema: JsonSchemaNode, catalog: CatalogSnapshot): Draft {
  const path = toPath(issue.path);
  const value = valueAt(root, issue.path);
  const node = schemaAt(schema, path, root);
  const expected = describeExpected(node);
  switch (issue.code) {
    case "invalid_type": {
      if (value === undefined) return { path, code: "missing_field", message: `Champ obligatoire absent (attendu : ${expected}).` };
      if (issue.expected === "int" && typeof value === "number")
        return { path, code: "not_integer", message: `Nombre entier attendu, reçu ${value}.` };
      return { path, code: "wrong_type", message: `Type incorrect : reçu ${describeValue(value)}, attendu : ${expected}.` };
    }
    case "invalid_value": {
      const values = issue.values.map((v) => (typeof v === "string" ? v : JSON.stringify(v)));
      return {
        path,
        code: "invalid_value",
        message: `Valeur ${showValue(value)} invalide ; valeurs permises : ${listValues(values)}.${suggestion(value, values)}`,
      };
    }
    case "invalid_union": {
      const disc = (issue as { discriminator?: string }).discriminator;
      if (disc === "type" || path[path.length - 1] === "type") {
        if (value === undefined)
          return { path, code: "missing_field", message: `Champ « type » absent : la relation doit préciser son type parmi ${RELATION_TYPES.join(", ")}.` };
        return {
          path,
          code: "invalid_relation_type",
          message: `Type de relation ${describeValue(value)} inconnu ; types permis : ${RELATION_TYPES.join(", ")}.${suggestion(value, RELATION_TYPES)}`,
        };
      }
      return { path, code: "invalid_value", message: `Valeur ${showValue(value)} ne correspondant à aucune forme permise (attendu : ${expected}).` };
    }
    case "too_small":
    case "too_big": {
      const small = issue.code === "too_small";
      const limit = Number(small ? (issue as { minimum: number | bigint }).minimum : (issue as { maximum: number | bigint }).maximum);
      const inclusive = issue.inclusive !== false;
      const unit = ORIGIN_UNIT[issue.origin as string];
      if (unit) {
        const len = typeof value === "string" || Array.isArray(value) ? value.length : 0;
        const u = limit > 1 ? unit[1] : unit[0];
        if (issue.origin === "string" && small && len === 0) return { path, code: "too_small", message: `Texte vide : au moins ${limit} ${u} attendu${limit > 1 ? "s" : ""}.` };
        const what = issue.origin === "string" ? `Texte de ${len} ${len > 1 ? unit[1] : unit[0]}` : `${len} ${len > 1 ? unit[1] : unit[0]}`;
        const bound = small ? `au moins ${limit}` : `au plus ${limit}`;
        const extra = node && node.minItems === 2 && node.maxItems === 2 ? " : un intervalle s'écrit [min, max]" : "";
        return { path, code: issue.code, message: `${what} ; ${bound} ${u} attendu${limit > 1 ? "s" : ""}${extra}.` };
      }
      const rel = small ? (inclusive ? "supérieure ou égale à" : "strictement supérieure à") : inclusive ? "inférieure ou égale à" : "strictement inférieure à";
      return { path, code: issue.code, message: `Valeur ${showValue(value)} hors limites : elle doit être ${rel} ${limit}.` };
    }
    case "invalid_format": {
      if (issue.format === "regex") {
        const rule = `Identifiant ${describeValue(value)} invalide : un slug ne contient que des minuscules sans accent, des chiffres et les séparateurs . _ - (2 à 96 caractères)`;
        const known = suggestion(value, referenceCandidates(path, root, catalog));
        if (known) return { path, code: "invalid_format", message: `${rule}.${known}` };
        const fix = typeof value === "string" ? slugify(value) : null;
        return { path, code: "invalid_format", message: `${rule}${fix ? `, par exemple « ${fix} »` : ""}.` };
      }
      return { path, code: "invalid_format", message: `Format invalide pour ${showValue(value)} : ${issue.message}.` };
    }
    case "custom": {
      if (Array.isArray(value) && value.length === 2 && typeof value[0] === "number" && typeof value[1] === "number")
        return {
          path,
          code: "invalid_range",
          message: `Intervalle [${value[0]}, ${value[1]}] invalide : le minimum doit précéder le maximum, par exemple [${Math.min(value[0], value[1])}, ${Math.max(value[0], value[1])}].`,
        };
      return { path, code: "invalid", message: `${issue.message} (reçu ${describeValue(value)}).` };
    }
    default:
      return { path, code: "invalid", message: `${issue.message} (reçu ${describeValue(value)}).` };
  }
}

// =====================================================================================
// 5. références et cohérence (sur une vue prudente des données brutes)
// =====================================================================================

const PLACEHOLDER = "\u0000absent";

/** Vue minimale, toujours bien typée, pour `validateBlueprintReferences` (valeurs absentes -> marqueurs). */
function referenceView(raw: Json): MapBlueprint {
  const id = (v: unknown, i: number, kind: string) => str(get(v, "id")) ?? `${PLACEHOLDER}:${kind}:${i}`;
  const s = (v: unknown, k: string, i: number) => str(get(v, k)) ?? `${PLACEHOLDER}:${k}:${i}`;
  const terrain = get(raw, "terrain");
  const climate = get(raw, "climate");
  const lighting = get(raw, "lighting");
  const roads = get(raw, "roads");
  const gameplay = get(raw, "gameplay");
  const relations = arr(get(raw, "relations")).map((r, i) => {
    const t = str(get(r, "type"));
    if (t !== null && DIRECTED_RELATIONS.has(t)) return { type: t, from: s(r, "from", i), to: s(r, "to", i) };
    return { type: "near", a: s(r, "a", i), b: s(r, "b", i) };
  });
  const view = {
    settlements: arr(get(raw, "settlements")).map((x, i) => ({ id: id(x, i, "settlement"), styleKitId: s(x, "styleKitId", i) })),
    pois: arr(get(raw, "pois")).map((x, i) => ({ id: id(x, i, "poi") })),
    terrain: { features: arr(get(terrain, "features")).map((x, i) => ({ id: id(x, i, "feature") })) },
    relations,
    gameplay: {
      spawnAt: str(get(gameplay, "spawnAt")),
      objectives: arr(get(gameplay, "objectives")).map((o, i) => ({ at: s(o, "at", i) })),
    },
    climate: { biomes: arr(get(climate, "biomes")).map((b, i) => ({ biomeId: s(b, "biomeId", i) })) },
    lighting: { presetId: str(get(lighting, "presetId")) },
    roads: { surfaceMaterialId: str(get(roads, "surfaceMaterialId")) },
  };
  return view as unknown as MapBlueprint;
}

function entityIds(raw: Json): { settlements: string[]; pois: string[]; features: string[] } {
  const ids = (v: unknown) => arr(v).flatMap((x) => (str(get(x, "id")) !== null ? [str(get(x, "id")) as string] : []));
  return { settlements: ids(get(raw, "settlements")), pois: ids(get(raw, "pois")), features: ids(get(get(raw, "terrain"), "features")) };
}

function referenceIssues(raw: Json, catalog: CatalogSnapshot): Draft[] {
  const out: Draft[] = [];
  const known = entityIds(raw);
  const allIds = [...new Set([...known.settlements, ...known.pois, ...known.features])];
  const catalogLists: Readonly<Record<string, string[]>> = {
    biomeId: catalog.biomes.map((b) => b.id),
    styleKitId: catalog.styleKits.map((k) => k.id),
    presetId: catalog.lightingPresets.map((p) => p.id),
    // toute id de matériau est permise ; on suggère d'abord les matériaux de chaussée
    surfaceMaterialId: (catalog.materials.some(isRoadMaterial) ? catalog.materials.filter(isRoadMaterial) : catalog.materials).map((m) => m.id),
  };
  for (const issue of validateBlueprintReferences(referenceView(raw), catalog)) {
    const path = parseIssuePath(issue.path);
    const value = valueAt(raw, path);
    if (typeof value !== "string") continue; // valeur absente ou mal typée : déjà signalée par le schéma
    let message = issue.message;
    if (issue.code === "unknown_entity") {
      message = `Id « ${value} » inconnu : ce champ doit citer l'id d'un settlement, d'un POI ou d'un relief (terrain.features) du blueprint.${suggestion(value, allIds)}${allIds.length ? ` Ids déclarés : ${listValues(allIds, 12)}.` : " Aucun id n'est déclaré."}`;
    } else if (issue.code === "unknown_catalog_id") {
      const key = String(path[path.length - 1]);
      const list = [...(catalogLists[key] ?? [])].sort(byCodeUnit);
      const label = key === "surfaceMaterialId" && catalog.materials.some(isRoadMaterial) ? "Matériaux de chaussée" : "Disponibles";
      message = `${issue.message[0]?.toUpperCase()}${issue.message.slice(1)}.${suggestion(value, list)}${list.length === 0 ? " Le catalogue n'en contient aucun." : list.length <= 12 ? ` ${label} : ${list.join(", ")}.` : ""}`;
    } else if (issue.code === "duplicate_id") {
      message = `Id « ${value} » en double : les ids des settlements, des POIs et des reliefs doivent être uniques ensemble.`;
    }
    out.push({ path, code: issue.code, message });
  }
  return out;
}

interface RelationView {
  index: number;
  type: string;
  a: string;
  b: string;
  aKey: string;
  bKey: string;
}

function relationViews(raw: Json): RelationView[] {
  const out: RelationView[] = [];
  arr(get(raw, "relations")).forEach((r, index) => {
    const type = str(get(r, "type"));
    if (type === null || !RELATION_TYPES.includes(type)) return;
    const [aKey, bKey] = DIRECTED_RELATIONS.has(type) ? ["from", "to"] : ["a", "b"];
    const a = str(get(r, aKey));
    const b = str(get(r, bKey));
    if (a === null || b === null) return;
    out.push({ index, type, a, b, aKey, bKey });
  });
  return out;
}

function coherenceIssues(raw: Json, catalog: CatalogSnapshot): Draft[] {
  const out: Draft[] = [];
  const rels = relationViews(raw);
  const known = entityIds(raw);

  // ---- relations réflexives, doublons, contradictions
  const seen = new Map<string, number>();
  const nearPairs = new Map<string, number>();
  const farPairs = new Map<string, number>();
  for (const r of rels) {
    if (r.a === r.b) {
      out.push({
        path: ["relations", r.index],
        code: "self_relation",
        message: `Relation « ${r.type} » de « ${r.a} » vers lui-même : ${r.aKey} et ${r.bKey} doivent citer deux entités différentes.`,
      });
      continue;
    }
    const symmetric = !DIRECTED_RELATIONS.has(r.type) && r.type !== "higher_than";
    const [p, q] = symmetric && r.b < r.a ? [r.b, r.a] : [r.a, r.b];
    const by = r.type === "separated_by" ? `|${String(get(arr(get(raw, "relations"))[r.index], "by"))}` : "";
    const key = `${r.type}|${p}|${q}${by}`;
    const first = seen.get(key);
    if (first !== undefined)
      out.push({ path: ["relations", r.index], code: "duplicate_relation", message: `Relation « ${r.type} » entre « ${r.a} » et « ${r.b} » déjà donnée en relations[${first}] : doublon ignoré par le solveur.` });
    else seen.set(key, r.index);
    const pair = `${p}|${q}`;
    if (r.type === "near" || r.type === "far") {
      const other = (r.type === "near" ? farPairs : nearPairs).get(pair);
      if (other !== undefined)
        out.push({
          path: ["relations", r.index],
          code: "contradictory_relations",
          message: `« ${r.a} » et « ${r.b} » ne peuvent pas être à la fois proches (near) et éloignés (far) : relations[${other}] et relations[${r.index}] se contredisent, garde-n'en qu'une.`,
        });
      const own = r.type === "near" ? nearPairs : farPairs;
      if (!own.has(pair)) own.set(pair, r.index);
    }
  }

  // ---- cycles de higher_than (parcours en profondeur, ordre des relations)
  const higher = rels.filter((r) => r.type === "higher_than" && r.a !== r.b);
  const adjacency = new Map<string, RelationView[]>();
  for (const r of higher) {
    const list = adjacency.get(r.a);
    if (list) list.push(r);
    else adjacency.set(r.a, [r]);
  }
  const state = new Map<string, 1 | 2>();
  const stack: RelationView[] = [];
  const reported = new Set<number>();
  const visit = (node: string): void => {
    state.set(node, 1);
    for (const r of adjacency.get(node) ?? []) {
      const s = state.get(r.b);
      if (s === 1) {
        if (reported.has(r.index)) continue;
        reported.add(r.index);
        const start = stack.findIndex((x) => x.a === r.b);
        const chain = [...stack.slice(start < 0 ? stack.length : start), r];
        const names = [...chain.map((x) => x.a), r.b];
        out.push({
          path: ["relations", r.index],
          code: "contradictory_relations",
          message: `Relations « higher_than » circulaires : ${names.map((n) => `« ${n} »`).join(" > ")} (relations ${chain.map((x) => `[${x.index}]`).join(", ")}) ; retire ou inverse l'une d'elles.`,
        });
      } else if (s === undefined) {
        stack.push(r);
        visit(r.b);
        stack.pop();
      }
    }
    state.set(node, 2);
  };
  for (const r of higher) if (!state.has(r.a)) visit(r.a);

  // ---- objectifs : ids uniques
  const gameplay = get(raw, "gameplay");
  const objectiveIds = new Map<string, number>();
  arr(get(gameplay, "objectives")).forEach((o, i) => {
    const id = str(get(o, "id"));
    if (id === null) return;
    const first = objectiveIds.get(id);
    if (first !== undefined)
      out.push({ path: ["gameplay", "objectives", i, "id"], code: "duplicate_id", message: `Id d'objectif « ${id} » déjà utilisé par gameplay.objectives[${first}].` });
    else objectiveIds.set(id, i);
  });

  // ---- point d'apparition sur un relief
  const spawnAt = str(get(gameplay, "spawnAt"));
  if (spawnAt !== null && known.features.includes(spawnAt) && !known.settlements.includes(spawnAt) && !known.pois.includes(spawnAt))
    out.push({
      path: ["gameplay", "spawnAt"],
      code: "spawn_not_place",
      message: `spawnAt cite le relief « ${spawnAt} » : le joueur apparaîtra au nœud routier le plus proche ; préfère l'id d'un settlement ou d'un POI.`,
    });

  // ---- tags des POIs
  if (catalog.assets.length > 0) {
    const tags = catalogTags(catalog);
    const tagSet = new Set(tags);
    arr(get(raw, "pois")).forEach((p, i) => {
      const list = arr(get(p, "assetTags"));
      const strings = list.flatMap((t, k) => (typeof t === "string" ? [{ t, k }] : []));
      if (strings.length === 0) return;
      const unknown = strings.filter((x) => !tagSet.has(x.t));
      if (unknown.length === strings.length) {
        const hints = unknown
          .map((x) => ({ x, m: closestMatches(x.t, tags, 2) }))
          .filter((h) => h.m.length > 0)
          .map((h) => `« ${h.x.t} » -> ${h.m.map((m) => `« ${m} »`).join(" ou ")}`);
        out.push({
          path: ["pois", i, "assetTags"],
          code: "unknown_asset_tags",
          message: `Aucun asset du catalogue ne porte les tags ${unknown.map((x) => `« ${x.t} »`).join(", ")} : ce POI ne pourrait pas être posé.${hints.length ? ` Suggestions : ${hints.join(" ; ")}.` : ""} Tags disponibles : ${listValues(tags, 24)}.`,
        });
      } else
        for (const x of unknown)
          out.push({
            path: ["pois", i, "assetTags", x.k],
            code: "unknown_asset_tag",
            message: `Tag « ${x.t} » absent du catalogue, sans effet sur le choix de l'asset.${suggestion(x.t, tags)}`,
          });
    });
  }

  // ---- mer
  const terrain = get(raw, "terrain");
  const archetype = str(get(terrain, "archetype"));
  const sea = num(get(terrain, "seaLevelM"));
  const range = arr(get(terrain, "elevationRangeM"));
  const lo = num(range[0]);
  const hi = num(range[1]);
  if (lo !== null && hi !== null && lo <= hi) {
    const hasSea = sea !== null && lo < sea && sea < hi;
    const why = sea === null ? "seaLevelM vaut null" : `seaLevelM (${sea} m) n'est pas strictement compris entre ${lo} et ${hi} m`;
    const fix = `donne à seaLevelM une altitude strictement comprise entre ${lo} et ${hi} m`;
    if (!hasSea) {
      if (archetype !== null && ARCHETYPES.includes(archetype) && MARITIME.has(archetype))
        out.push({ path: ["terrain", "seaLevelM"], code: "no_sea", message: `Archétype maritime « ${archetype} » sans mer : ${why}. Pour une mer, ${fix}.` });
      arr(get(raw, "settlements")).forEach((s, i) => {
        if (get(s, "kind") === "harbor")
          out.push({ path: ["settlements", i, "kind"], code: "no_sea", message: `Port « ${str(get(s, "id")) ?? i} » sans mer (${why}) : ${fix}, ou choisis un autre kind.` });
      });
      arr(get(terrain, "features")).forEach((f, i) => {
        if (get(f, "kind") === "bay") out.push({ path: ["terrain", "features", i, "kind"], code: "no_sea", message: `Baie « ${str(get(f, "id")) ?? i} » sans mer (${why}) : ${fix}.` });
      });
      const places: [string, unknown[]][] = [
        ["settlements", arr(get(raw, "settlements"))],
        ["pois", arr(get(raw, "pois"))],
      ];
      for (const [key, list] of places)
        list.forEach((s, i) => {
          const hints = arr(get(s, "siteHints"));
          const k = hints.indexOf("coastal");
          if (k >= 0) out.push({ path: [key, i, "siteHints", k], code: "no_sea", message: `Indice de site « coastal » sans mer (${why}) : ${fix}, ou retire cet indice.` });
        });
    }
  }

  // ---- sorties de carte
  const exits = arr(get(get(raw, "roads"), "externalConnections"));
  const exitSeen = new Set<unknown>();
  exits.forEach((e, i) => {
    if (e === "center") out.push({ path: ["roads", "externalConnections", i], code: "exit_center", message: "« center » n'est pas un bord de carte : cette sortie sera ignorée." });
    else if (exitSeen.has(e)) out.push({ path: ["roads", "externalConnections", i], code: "duplicate_exit", message: `Sortie « ${String(e)} » en double, ignorée.` });
    exitSeen.add(e);
  });

  // ---- kits et biomes
  const biomeIds = arr(get(get(raw, "climate"), "biomes")).flatMap((b) => (str(get(b, "biomeId")) ? [str(get(b, "biomeId")) as string] : []));
  arr(get(raw, "settlements")).forEach((s, i) => {
    const kitId = str(get(s, "styleKitId"));
    const kit = kitId === null ? undefined : catalog.styleKits.find((k) => k.id === kitId);
    if (!kit || kit.biomes.length === 0 || biomeIds.length === 0) return;
    if (!biomeIds.some((b) => kit.biomes.includes(b)))
      out.push({
        path: ["settlements", i, "styleKitId"],
        code: "style_kit_biome_mismatch",
        message: `Le kit « ${kit.id} » est prévu pour les biomes ${kit.biomes.join(", ")}, aucun n'est demandé dans climate.biomes : vérifie la cohérence du style.`,
      });
  });

  // ---- preset d'éclairage
  const lighting = get(raw, "lighting");
  const presetId = str(get(lighting, "presetId"));
  const preset = presetId === null ? undefined : catalog.lightingPresets.find((p) => p.id === presetId);
  if (preset) {
    const weather = str(get(lighting, "weather"));
    if (weather !== null && WEATHERS.includes(weather) && weather !== preset.weather)
      out.push({
        path: ["lighting", "weather"],
        code: "preset_mismatch",
        message: `Le preset « ${preset.id} » est prévu pour la météo « ${preset.weather} », lighting.weather vaut « ${weather} » : l'atmosphère du preset sera conservée.`,
      });
    const t = num(get(lighting, "timeOfDay"));
    if (t !== null) {
      const d = Math.abs(t - preset.timeOfDay);
      if (Math.min(d, 24 - d) > 1.5)
        out.push({
          path: ["lighting", "timeOfDay"],
          code: "preset_mismatch",
          message: `Le preset « ${preset.id} » est réglé pour ${preset.timeOfDay} h, lighting.timeOfDay vaut ${t} h : c'est timeOfDay qui place le soleil.`,
        });
    }
  }
  return out;
}

// =====================================================================================
// point d'entrée
// =====================================================================================

/** Analyse la réponse d'un LLM en MapBlueprint validé (voir l'en-tête du module). */
export function parseBlueprintResponse(text: string, request: BlueprintRequest, catalog: CatalogSnapshot): BlueprintParseResult {
  const fail = (drafts: Draft[]): BlueprintParseResult => ({ ok: false, blueprint: null, issues: finalize(drafts) });
  if (typeof text === "string" && text.length > MAX_RESPONSE_CHARS)
    return fail([{ path: [], code: "response_too_large", message: `Réponse de ${text.length} caractères, au-delà de la limite de ${MAX_RESPONSE_CHARS} : un blueprint tient en quelques milliers de caractères.` }]);
  if (typeof text !== "string" || text.trim() === "")
    return fail([{ path: [], code: "empty_response", message: "Réponse vide : renvoie l'objet JSON MapBlueprint complet." }]);

  const extracted = extract(text);
  if (!extracted.ok) return fail([extracted.issue]);
  const { value: bp, repairs, duplicateKeys, unwrapped, multiple } = extracted.data;

  const drafts: Draft[] = [];
  if (repairs.length > 0)
    drafts.push({
      path: [],
      code: "json_repaired",
      message: `JSON non standard accepté : ${repairs.map((r) => JSON_REPAIR_LABELS[r]).join(", ")}${duplicateKeys.length ? ` (${duplicateKeys.join(", ")})` : ""}.`,
    });
  if (unwrapped) drafts.push({ path: [], code: "json_unwrapped", message: `Blueprint trouvé sous « ${unwrapped} » : renvoie l'objet MapBlueprint lui-même, sans enveloppe.` });
  if (multiple) drafts.push({ path: [], code: "multiple_json", message: "Plusieurs blueprints dans la réponse : le dernier a été retenu. N'en renvoie qu'un." });

  const imposed = applyImposed(bp, request, drafts);
  const schema = blueprintJsonSchema();
  checkUnknownKeys(bp, schema, [], drafts);

  const parsed = MapBlueprintSchema.safeParse(bp);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const d = describeZodIssue(issue, bp, schema, catalog);
      if (imposed.some((p) => formatJsonPath(p) === formatJsonPath(d.path)))
        d.message += " Cette valeur est imposée par la demande (BlueprintRequest) : c'est la demande qu'il faut corriger.";
      drafts.push(d);
    }
  }
  // un champ déjà refusé par le schéma n'est pas signalé une seconde fois par les références
  const schemaPaths = new Set(drafts.filter(isBlockingIssue).map((d) => formatJsonPath(d.path)));
  drafts.push(...referenceIssues(bp, catalog).filter((d) => !schemaPaths.has(formatJsonPath(d.path))), ...coherenceIssues(bp, catalog));

  const issues = finalize(drafts);
  if (!parsed.success || issues.some(isBlockingIssue)) return { ok: false, blueprint: null, issues };
  return { ok: true, blueprint: parsed.data, issues };
}
