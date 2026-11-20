/**
 * Kit de rédaction — CONSTRUCTION DU PROMPT.
 *
 *   system  règles absolues, conventions, guide des champs et structure attendue, générés à
 *           partir de `MapBlueprintSchema` (les énumérations ne peuvent pas diverger du contrat) ;
 *           indépendant de la demande et du catalogue, donc réutilisable en cache par le fournisseur.
 *   user    la demande, les valeurs imposées (contractsVersion, prompt, seed, world.sizeM) et un
 *           résumé COMPACT du catalogue : une ligne par entrée, sections bornées ; au-delà de la
 *           borne, les entrées les plus proches des mots de la demande sont gardées.
 *   schema  JSON Schema (draft 2020-12) de `MapBlueprintSchema`, rendu PORTABLE pour les sorties
 *           structurées des fournisseurs (pas de `prefixItems` ni de `oneOf`) puis RESSERRÉ sur la
 *           demande et le catalogue (constantes imposées, énumérations des ids connus).
 *
 * Pur et déterministe : même (demande, catalogue, options) => mêmes chaînes, quel que soit l'ordre
 * des tableaux du catalogue. Aucune E/S, aucune horloge, aucune API propre à Node.
 */
import {
  CONTRACTS_VERSION,
  CompassSchema,
  MapBlueprintSchema,
  QualitativeSchema,
  RelationSchema,
  SeasonSchema,
  SettlementIntentSchema,
  SettlementKindSchema,
  SiteHintSchema,
  TerrainArchetypeSchema,
  TerrainFeatureSchema,
  WeatherSchema,
  z,
  type BlueprintRequest,
  type CatalogSnapshot,
  type LlmPrompt,
  type SettlementKind,
  type SiteHint,
  type TerrainArchetype,
  type TerrainFeature,
} from "@terraloom/contracts";

export type JsonSchemaNode = Record<string, unknown>;

// =====================================================================================
// options
// =====================================================================================

export interface CatalogSummaryLimits {
  biomes: number;
  styleKits: number;
  lightingPresets: number;
  roadMaterials: number;
  poiAssets: number;
  /** Tags listés dans la ligne « autres tags ». */
  tags: number;
}

export const DEFAULT_SUMMARY_LIMITS: Readonly<CatalogSummaryLimits> = {
  biomes: 40,
  styleKits: 30,
  lightingPresets: 24,
  roadMaterials: 16,
  poiAssets: 40,
  tags: 120,
};

export interface AuthoringOptions {
  /** Bornes du résumé du catalogue (fusionnées avec les valeurs par défaut). */
  summaryLimits?: Partial<CatalogSummaryLimits>;
  /** Au-delà de ce nombre d'ids, le JSON Schema n'énumère plus les valeurs permises. */
  maxEnumValues?: number;
  /** Longueur maximale d'une description reprise du catalogue (caractères). */
  maxDescriptionChars?: number;
}

export interface ResolvedAuthoringOptions {
  summaryLimits: CatalogSummaryLimits;
  maxEnumValues: number;
  maxDescriptionChars: number;
}

export function resolveAuthoringOptions(options: AuthoringOptions = {}): ResolvedAuthoringOptions {
  const pos = (v: number | undefined, d: number) => (v !== undefined && Number.isFinite(v) && v >= 0 ? Math.floor(v) : d);
  const l = options.summaryLimits ?? {};
  const d = DEFAULT_SUMMARY_LIMITS;
  return {
    summaryLimits: {
      biomes: pos(l.biomes, d.biomes),
      styleKits: pos(l.styleKits, d.styleKits),
      lightingPresets: pos(l.lightingPresets, d.lightingPresets),
      roadMaterials: pos(l.roadMaterials, d.roadMaterials),
      poiAssets: pos(l.poiAssets, d.poiAssets),
      tags: pos(l.tags, d.tags),
    },
    maxEnumValues: pos(options.maxEnumValues, 256),
    maxDescriptionChars: pos(options.maxDescriptionChars, 90),
  };
}

// =====================================================================================
// petits outils de texte (déterministes)
// =====================================================================================

/** Comparaison par unités de code : ordre identique sur tout moteur (pas de `localeCompare`). */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Minuscules sans diacritiques (NFD puis retrait des marques combinantes). */
export function foldText(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Mots de 3 lettres et plus, repliés, sans doublon, dans l'ordre d'apparition. */
export function wordsOf(s: string): string[] {
  const out: string[] = [];
  for (const w of foldText(s).split(/[^a-z0-9]+/)) if (w.length >= 3 && !out.includes(w)) out.push(w);
  return out;
}

const fmtNum = (n: number): string => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000));
const fmtRange = (r: readonly [number, number], unit = ""): string => `${fmtNum(r[0])}..${fmtNum(r[1])}${unit}`;

function clip(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (max <= 0) return "";
  return t.length <= max ? t : `${t.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/**
 * Pertinence d'une entrée pour la demande : nombre de mots de la demande retrouvés dans le texte
 * de l'entrée (égalité, ou préfixe commun de 5 lettres : « forêt » ~ « forest », « montagne » ~ « mountain »
 * ne se rejoignent pas, mais « médiéval » ~ « medieval » oui).
 */
export function relevance(requestWords: readonly string[], itemText: string): number {
  if (requestWords.length === 0) return 0;
  const item = wordsOf(itemText);
  let score = 0;
  for (const w of requestWords) {
    for (const u of item) {
      if (w === u || (w.length >= 5 && u.length >= 5 && w.slice(0, 5) === u.slice(0, 5))) {
        score++;
        break;
      }
    }
  }
  return score;
}

/**
 * Sélectionne au plus `limit` entrées : toutes si elles tiennent, sinon les plus pertinentes
 * (à égalité, par id). Résultat toujours trié par id ; `omitted` = nombre d'entrées écartées.
 */
export function selectRelevant<T>(
  items: readonly T[],
  limit: number,
  idOf: (t: T) => string,
  textOf: (t: T) => string,
  requestWords: readonly string[],
): { kept: T[]; omitted: number } {
  const sorted = [...items].sort((a, b) => byCodeUnit(idOf(a), idOf(b)));
  if (sorted.length <= limit) return { kept: sorted, omitted: 0 };
  const scored = sorted.map((t, i) => ({ t, i, s: relevance(requestWords, textOf(t)) }));
  scored.sort((a, b) => b.s - a.s || a.i - b.i);
  const kept = scored
    .slice(0, limit)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.t);
  return { kept, omitted: sorted.length - kept.length };
}

// =====================================================================================
// JSON Schema
// =====================================================================================

let baseSchemaCache: JsonSchemaNode | null = null;

const isNode = (v: unknown): v is JsonSchemaNode => typeof v === "object" && v !== null && !Array.isArray(v);

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/**
 * Rend un schéma portable : tuples homogènes (`prefixItems`) -> tableaux bornés, `oneOf` -> `anyOf`
 * (les variantes des relations s'excluent déjà par leur constante `type`). Récursif, en place.
 */
function makePortable(node: unknown): void {
  if (Array.isArray(node)) {
    for (const n of node) makePortable(n);
    return;
  }
  if (!isNode(node)) return;
  if (Array.isArray(node.oneOf)) {
    node.anyOf = node.oneOf;
    delete node.oneOf;
  }
  if (Array.isArray(node.prefixItems) && node.prefixItems.length > 0) {
    const first = JSON.stringify(node.prefixItems[0]);
    if (node.prefixItems.every((p) => JSON.stringify(p) === first)) {
      node.items = node.prefixItems[0];
      node.minItems ??= node.prefixItems.length;
      node.maxItems ??= node.prefixItems.length;
      delete node.prefixItems;
    }
  }
  for (const k of Object.keys(node)) makePortable(node[k]);
}

/**
 * JSON Schema (draft 2020-12) PORTABLE de `MapBlueprintSchema`, non resserré.
 * Mots-clés employés : type, enum, const, properties, required, additionalProperties, items,
 * minItems, maxItems, minimum, maximum, minLength, maxLength, pattern, anyOf.
 * Perdu par rapport au contrat Zod : la contrainte min ≤ max des intervalles (vérifiée à l'analyse).
 * Renvoie une copie : l'appelant peut la modifier.
 */
export function blueprintJsonSchema(): JsonSchemaNode {
  if (!baseSchemaCache) {
    const raw = z.toJSONSchema(MapBlueprintSchema, { target: "draft-2020-12" }) as JsonSchemaNode;
    const schema = deepClone(raw);
    makePortable(schema);
    schema.title = "MapBlueprint";
    schema.description =
      "Intention déclarative d'une map Terraloom : archétypes, ancres cardinales, relations et ids du catalogue, aucune coordonnée.";
    baseSchemaCache = schema;
  }
  return deepClone(baseSchemaCache);
}

/** Nœud du schéma à un chemin de propriétés (`["terrain", "features"]`, `"*"` = éléments d'un tableau). */
function nodeAt(schema: JsonSchemaNode, path: readonly string[]): JsonSchemaNode {
  let n: unknown = schema;
  for (const k of path) {
    if (!isNode(n)) throw new Error(`schéma : chemin ${path.join(".")} introuvable`);
    n = k === "*" ? n.items : isNode(n.properties) && Object.prototype.hasOwnProperty.call(n.properties, k) ? n.properties[k] : undefined;
  }
  if (!isNode(n)) throw new Error(`schéma : chemin ${path.join(".")} introuvable`);
  return n;
}

function replaceAt(schema: JsonSchemaNode, path: readonly string[], value: JsonSchemaNode): void {
  const parent = nodeAt(schema, path.slice(0, -1));
  const last = path[path.length - 1] as string;
  if (last === "*") parent.items = value;
  else (parent.properties as JsonSchemaNode)[last] = value;
}

const uniqueSorted = (values: Iterable<string>): string[] => [...new Set(values)].sort(byCodeUnit);

const ROAD_WORDS = new Set(["dirt", "gravel", "road", "path", "track", "cobble", "cobblestone", "cobblestones", "paving", "pavement", "pavers", "asphalt", "sand", "mud", "flagstone", "flagstones", "setts"]);
const NOT_ROAD_GROUND = new Set(["grass", "forest", "litter", "moss", "leaves", "foliage", "snow", "ice", "water"]);

/**
 * Matériaux plausibles pour une chaussée : un mot de voirie (terre, gravier, pavés…) dans l'id ou
 * la classe PBR, ou un sol minéral (`ground.*` hors herbe, litière, neige…). Comparaison par mots
 * entiers : « broadleaf » ne contient pas « road ».
 */
export function isRoadMaterial(m: { id: string; pbrClass: string }): boolean {
  const words = [...m.id.split(/[._-]+/), ...m.pbrClass.split(/[._-]+/)].map((w) => w.toLowerCase());
  if (words.some((w) => ROAD_WORDS.has(w))) return true;
  return m.pbrClass.split(".")[0] === "ground" && !words.some((w) => NOT_ROAD_GROUND.has(w));
}

/** Tags portés par au moins un asset du catalogue (triés). */
export function catalogTags(catalog: CatalogSnapshot): string[] {
  return uniqueSorted(catalog.assets.flatMap((a) => a.tags));
}

/**
 * JSON Schema resserré pour une demande : constantes imposées, et énumération des ids du
 * catalogue tant qu'il y en a au plus `maxEnumValues` (sinon le motif de slug suffit et
 * l'analyse signale les ids inconnus).
 */
export function buildResponseJsonSchema(request: BlueprintRequest, catalog: CatalogSnapshot, options: AuthoringOptions = {}): JsonSchemaNode {
  const { maxEnumValues } = resolveAuthoringOptions(options);
  const schema = blueprintJsonSchema();
  const imposed = imposedValues(request);

  replaceAt(schema, ["contractsVersion"], { type: "string", const: imposed.contractsVersion });
  replaceAt(schema, ["prompt"], { type: "string", const: imposed.prompt });
  if (Number.isInteger(imposed.seed)) replaceAt(schema, ["seed"], { type: "integer", const: imposed.seed });
  const sizeNode = nodeAt(schema, ["world", "sizeM"]);
  const { minimum, maximum } = sizeNode as { minimum?: number; maximum?: number };
  if (Number.isFinite(imposed.sizeM) && (minimum === undefined || imposed.sizeM >= minimum) && (maximum === undefined || imposed.sizeM <= maximum))
    replaceAt(schema, ["world", "sizeM"], { type: "number", const: imposed.sizeM });

  const enumOf = (ids: string[]): JsonSchemaNode | null => (ids.length > 0 && ids.length <= maxEnumValues ? { type: "string", enum: ids } : null);
  const emptyArray = (path: string[]) => {
    const n = nodeAt(schema, path);
    n.maxItems = 0;
    delete n.minItems;
  };

  const biomeIds = uniqueSorted(catalog.biomes.map((b) => b.id));
  const biomeEnum = enumOf(biomeIds);
  if (biomeEnum) replaceAt(schema, ["climate", "biomes", "*", "biomeId"], biomeEnum);

  const kitIds = uniqueSorted(catalog.styleKits.map((k) => k.id));
  if (kitIds.length === 0) emptyArray(["settlements"]);
  else {
    const e = enumOf(kitIds);
    if (e) replaceAt(schema, ["settlements", "*", "styleKitId"], e);
  }

  const nullableEnum = (ids: string[], path: string[]) => {
    if (ids.length === 0) replaceAt(schema, path, { type: "null" });
    else {
      const e = enumOf(ids);
      if (e) replaceAt(schema, path, { anyOf: [e, { type: "null" }] });
    }
  };
  nullableEnum(uniqueSorted(catalog.lightingPresets.map((p) => p.id)), ["lighting", "presetId"]);
  nullableEnum(uniqueSorted(catalog.materials.map((m) => m.id)), ["roads", "surfaceMaterialId"]);

  const tags = catalogTags(catalog);
  if (tags.length === 0) emptyArray(["pois"]);
  else {
    const e = enumOf(tags);
    if (e) replaceAt(schema, ["pois", "*", "assetTags", "*"], e);
  }
  return schema;
}

// =====================================================================================
// structure lisible (générée depuis le schéma)
// =====================================================================================

const SLUG_PATTERN = "^[a-z0-9]+(?:[._-][a-z0-9]+)*$";

/** Expression de type compacte d'un nœud de schéma (pseudo-TypeScript lisible par un LLM). */
export function typeExpression(node: unknown, indent = ""): string {
  if (!isNode(node)) return "valeur";
  if ("const" in node) return JSON.stringify(node.const);
  if (Array.isArray(node.enum)) return node.enum.map((v) => JSON.stringify(v)).join(" | ");
  if (Array.isArray(node.anyOf)) {
    const variants = node.anyOf as unknown[];
    if (variants.length > 1 && variants.every((v) => isNode(v) && v.type === "object")) {
      const inner = indent + "  ";
      return `\n${variants.map((v) => `${inner}| ${typeExpression(v, inner)}`).join("\n")}`;
    }
    return variants.map((v) => typeExpression(v, indent)).join(" | ");
  }
  const t = node.type;
  if (Array.isArray(t)) return t.map((x) => typeExpression({ ...node, type: x }, indent)).join(" | ");
  switch (t) {
    case "null":
      return "null";
    case "boolean":
      return "booléen";
    case "string": {
      if (node.pattern === SLUG_PATTERN) return "slug";
      const min = node.minLength as number | undefined;
      const max = node.maxLength as number | undefined;
      if (min !== undefined && max !== undefined) return `texte (${min} à ${max} caractères)`;
      if (min !== undefined && min > 0) return "texte non vide";
      return "texte";
    }
    case "number":
    case "integer": {
      const name = t === "integer" ? "entier" : "nombre";
      const min = node.minimum as number | undefined;
      const max = node.maximum as number | undefined;
      const exMin = node.exclusiveMinimum as number | undefined;
      if (min !== undefined && max !== undefined) return `${name} ${fmtNum(min)}..${fmtNum(max)}`;
      if (exMin !== undefined) return `${name} > ${fmtNum(exMin)}`;
      if (min !== undefined) return `${name} ≥ ${fmtNum(min)}`;
      if (max !== undefined) return `${name} ≤ ${fmtNum(max)}`;
      return name;
    }
    case "array": {
      const items = node.items;
      const min = node.minItems as number | undefined;
      const max = node.maxItems as number | undefined;
      if (min === 2 && max === 2 && isNode(items) && (items.type === "number" || items.type === "integer")) return "[min, max]";
      if (max === 0) return "[] (vide : rien de disponible dans le catalogue)";
      const inner = indent + "  ";
      const item = typeExpression(items, inner);
      let body: string;
      if (!item.includes("\n")) body = `[${item}, …]`;
      else if (item.startsWith("\n")) body = `[${item}\n${indent}]`; // variantes « | { … } », une par ligne
      else body = `[\n${inner}${item},\n${inner}…\n${indent}]`;
      if (min !== undefined && min > 0) return `${body} (au moins ${min})`;
      return body;
    }
    case "object": {
      const props = isNode(node.properties) ? node.properties : {};
      const keys = Object.keys(props);
      const inner = indent + "  ";
      const parts = keys.map((k) => ({ k, e: typeExpression(props[k], inner) }));
      const flat = `{ ${parts.map((p) => `"${p.k}": ${p.e}`).join(", ")} }`;
      if (parts.every((p) => !p.e.includes("\n")) && flat.length + indent.length <= 118) return flat;
      return `{\n${parts.map((p) => `${inner}"${p.k}": ${p.e}`).join(",\n")}\n${indent}}`;
    }
    default:
      return "valeur";
  }
}

// =====================================================================================
// prompt système
// =====================================================================================

const ARCHETYPE_GLOSS: Readonly<Record<TerrainArchetype, string>> = {
  plains: "plaine",
  hills: "collines",
  valley: "vallée",
  plateau: "plateau",
  mountains: "montagnes",
  canyon: "canyon",
  coastal: "côte, mer d'un côté",
  island: "île",
  archipelago: "archipel",
};

const FEATURE_GLOSS: Readonly<Record<TerrainFeature["kind"], string>> = {
  peak: "sommet",
  ridge: "crête",
  river: "rivière",
  lake: "lac",
  bay: "baie marine",
  cliff: "falaise",
  mesa: "butte",
  pass: "col",
  clearing: "clairière",
};

const SETTLEMENT_GLOSS: Readonly<Record<SettlementKind, string>> = {
  camp: "campement",
  farmstead: "ferme isolée",
  hamlet: "hameau",
  village: "village",
  town: "bourg",
  outpost: "avant-poste",
  castle: "château",
  harbor: "port, exige une mer",
  ruins: "ruines",
};

const SITE_HINT_GLOSS: Readonly<Record<SiteHint, string>> = {
  flat: "terrain plat",
  hilltop: "sommet de colline",
  valley_floor: "fond de vallée",
  near_river: "près d'une rivière",
  near_lake: "près d'un lac",
  coastal: "en bord de mer",
  forest_edge: "en lisière",
  crossroads: "au carrefour des routes",
  defensible: "position défendable",
  remote: "à l'écart",
};

const MARITIME: readonly TerrainArchetype[] = ["coastal", "island", "archipelago"];

const glossList = <K extends string>(values: readonly K[], gloss: Readonly<Record<K, string>>): string =>
  values.map((v) => (gloss[v] && gloss[v] !== v ? `${v} (${gloss[v]})` : v)).join(", ");

const plainList = (values: readonly string[], sep = " | "): string => values.join(sep);

let systemPromptCache: string | null = null;

/** Prompt système : ne dépend que de la version des contrats (mis en cache). */
export function buildSystemPrompt(): string {
  if (systemPromptCache) return systemPromptCache;
  const shape = MapBlueprintSchema.shape;
  const compass = CompassSchema.options;
  const qualitative = QualitativeSchema.options;
  const relationTypes = RelationSchema.options.map((o) => o.shape.type.value);
  const separatedBy = RelationSchema.options.flatMap((o) => ("by" in o.shape ? (o.shape.by as z.ZodEnum<Record<string, string>>).options : []));
  const roadClasses = RelationSchema.options.flatMap((o) => ("roadClass" in o.shape ? (o.shape.roadClass as z.ZodEnum<Record<string, string>>).options : []));
  const structure = typeExpression(blueprintJsonSchema());

  const text = [
    "Tu es le rédacteur de blueprints de Terraloom, un générateur de mondes 3D pour moteurs de jeu.",
    "Tu traduis la demande d'un utilisateur en un MapBlueprint : une INTENTION déclarative au format JSON. Un solveur déterministe calcule ensuite toute la géométrie (relief, eau, routes, bâtiments, végétation, lumière) à partir de ce blueprint.",
    "",
    "# Règles absolues",
    "1. Réponds par UN SEUL objet JSON conforme à la structure ci-dessous : pas de Markdown, pas de commentaire, pas de texte avant ou après.",
    "2. AUCUNE coordonnée : ni position, ni x/y/z, ni point, ni polygone, ni distance chiffrée. Tu places les choses par ancres cardinales, indices de site et relations ; le solveur calcule les positions.",
    "3. N'invente aucun identifiant de catalogue : biomeId, styleKitId, presetId, surfaceMaterialId et assetTags viennent UNIQUEMENT des listes du catalogue données dans le message.",
    "4. Tous les champs de la structure sont obligatoires ; n'en ajoute aucun. « null » n'est permis que là où la structure l'indique.",
    "5. Recopie telles quelles les valeurs imposées par le message : contractsVersion, prompt, seed et world.sizeM.",
    "",
    "# Conventions",
    `- Carte carrée vue de dessus, Nord en haut. Ancres cardinales : ${plainList(compass, ", ")} ; une ancre null laisse le solveur choisir.`,
    `- Échelle qualitative, de la plus faible à la plus forte : ${plainList(qualitative, " < ")}.`,
    "- Identifiants (slug) : minuscules sans accent, chiffres et séparateurs . _ - (ex. \"old-watchtower\"). Les ids de settlements, pois et terrain.features sont uniques ENSEMBLE ; relations, gameplay.spawnAt et gameplay.objectives[].at ne citent que ces ids.",
    "- Les titres (title) sont rédigés dans la langue de la demande.",
    "",
    "# Guide des champs",
    `- world : perfTier (${plainList(shape.world.shape.perfTier.options)}) = puissance de la machine visée ; maxInstances = plafond d'objets posés, environ 5 000 à 20 000 en low, 20 000 à 60 000 en medium, 60 000 à 200 000 en high.`,
    `- terrain.archetype : ${glossList(TerrainArchetypeSchema.options, ARCHETYPE_GLOSS)}.`,
    "- terrain.elevationRangeM : [min, max] en mètres avec min ≤ max (ex. [20, 140] pour des collines, [300, 2400] pour des montagnes).",
    `- terrain.seaLevelM : null s'il n'y a pas de mer ; pour ${MARITIME.join(", ")} (et pour toute baie, tout port ou site côtier), une altitude STRICTEMENT comprise entre min et max, sinon il n'y aura pas de mer.`,
    "- terrain.roughness (rugosité du relief) et terrain.erosion (ravinement) : de 0 à 1.",
    `- terrain.features : reliefs nommés, chacun avec un id, une ancre et une magnitude qualitative ; kind parmi ${glossList(TerrainFeatureSchema.shape.kind.options, FEATURE_GLOSS)}. Les relations peuvent les citer.`,
    `- climate : temperature et humidity sur l'échelle qualitative, season (${plainList(SeasonSchema.options)}) ; biomes = au moins un biome du catalogue avec un poids > 0 (part relative de la carte) et une ancre ou null.`,
    `- settlements : kind parmi ${glossList(SettlementKindSchema.options, SETTLEMENT_GLOSS)} ; size (${plainList(SettlementIntentSchema.shape.size.options)}) ; layout (${plainList(SettlementIntentSchema.shape.layout.options)}) ; styleKitId du catalogue ; anchor ou null ; siteHints parmi ${glossList(SiteHintSchema.options, SITE_HINT_GLOSS)}.`,
    "- pois : points d'intérêt isolés (tour de guet, sanctuaire, entrée de mine…) ; assetTags = tags du catalogue décrivant l'objet, du plus général au plus précis (ex. [\"landmark\", \"watchtower\"]).",
    `- relations (types : ${plainList(relationTypes, ", ")}) :`,
    `  road (from, to, roadClass ${plainList(roadClasses)}) relie deux lieux par une route ;`,
    "  near (a, b, distance qualitative) : a proche de b ; far (a, b) : a loin de b ;",
    "  visible (from, to) : to se voit depuis from ; higher_than (a, b) : a plus haut que b ;",
    `  separated_by (a, b, by ${plainList(separatedBy)}) : un obstacle sépare a et b.`,
    "  Jamais de relation d'un id vers lui-même ni de contradiction (near et far sur la même paire, higher_than circulaire).",
    "- roads : externalConnections = bords de carte par lesquels le réseau sort vers le monde extérieur (ancres hors center, sans doublon) ; maxGradePercent de 1 à 40 (≈ 8 pour des véhicules, 12 à 15 à pied ou à cheval) ; surfaceMaterialId du catalogue ou null.",
    `- lighting : presetId du catalogue ou null ; timeOfDay = heure solaire de 0 à 24 ; dayOfYear de 1 à 365 ; latitudeDeg de -66 à 66 ; weather (${plainList(WeatherSchema.options)}). Avec un preset, reprends son heure et sa météo.`,
    `- gameplay : genre (texte ou null) ; traversal (${plainList(shape.gameplay.shape.traversal.options)}) ; spawnAt = id du settlement ou du POI où le joueur apparaît, ou null ; objectives = liste de { id, title, at } où at est un id de settlement, de POI ou de relief.`,
    "",
    "# Structure attendue (types entre guillemets = valeurs littérales ; slug = identifiant)",
    structure,
  ].join("\n");
  systemPromptCache = text;
  return text;
}

// =====================================================================================
// résumé du catalogue
// =====================================================================================

/** Valeurs imposées par la demande (jamais laissées au choix du modèle). */
export function imposedValues(request: BlueprintRequest): { contractsVersion: string; prompt: string; seed: number; sizeM: number } {
  return { contractsVersion: CONTRACTS_VERSION, prompt: request.prompt, seed: request.seed >>> 0, sizeM: request.sizeM };
}

function section(title: string, lines: string[], omitted: number, empty: string): string[] {
  const out = [`## ${title}`];
  if (lines.length === 0) out.push(`(${empty})`);
  else out.push(...lines);
  if (omitted > 0) out.push(`(… et ${omitted} autre${omitted > 1 ? "s" : ""}, moins proches de la demande, non listé${omitted > 1 ? "s" : ""})`);
  return out;
}

/**
 * Résumé compact du catalogue, une ligne par entrée, trié par id. Sections : biomes, kits
 * architecturaux, presets d'éclairage, matériaux de chaussée, assets de POI, autres tags.
 */
export function summarizeCatalog(catalog: CatalogSnapshot, request: Pick<BlueprintRequest, "prompt"> = { prompt: "" }, options: AuthoringOptions = {}): string {
  const o = resolveAuthoringOptions(options);
  const L = o.summaryLimits;
  const words = wordsOf(request.prompt);
  const desc = (d: string) => {
    const c = clip(d, o.maxDescriptionChars);
    return c ? ` — ${c}` : "";
  };
  const out: string[] = [`Catalogue « ${catalog.version} » :`];

  const biomes = selectRelevant(catalog.biomes, L.biomes, (b) => b.id, (b) => `${b.id} ${b.title} ${b.description}`, words);
  out.push(
    ...section(
      "Biomes (climate.biomes[].biomeId)",
      biomes.kept.map(
        (b) =>
          `- ${b.id} : ${clip(b.title, 60)} ; ${fmtRange(b.climate.temperatureC, " °C")}, humidité ${fmtRange(b.climate.moisture)}, altitude ${fmtRange(b.climate.altitudeM, " m")}${desc(b.description)}`,
      ),
      biomes.omitted,
      "aucun biome : le catalogue est vide",
    ),
  );

  const kits = selectRelevant(catalog.styleKits, L.styleKits, (k) => k.id, (k) => `${k.id} ${k.title} ${k.description}`, words);
  out.push(
    "",
    ...section(
      "Kits architecturaux (settlements[].styleKitId)",
      kits.kept.map((k) => {
        const biomesOf = k.biomes.length > 0 ? `, biomes ${[...k.biomes].sort(byCodeUnit).join(", ")}` : "";
        return `- ${k.id} : ${clip(k.title, 60)} ; ${fmtRange(k.floors)} étage(s), toit ${k.roof.type}${biomesOf}${desc(k.description)}`;
      }),
      kits.omitted,
      "aucun kit : laisse settlements vide",
    ),
  );

  const presets = selectRelevant(catalog.lightingPresets, L.lightingPresets, (p) => p.id, (p) => `${p.id} ${p.title} ${p.description}`, words);
  out.push(
    "",
    ...section(
      "Presets d'éclairage (lighting.presetId, ou null)",
      presets.kept.map((p) => `- ${p.id} : ${clip(p.title, 60)} ; ${fmtNum(p.timeOfDay)} h, ${p.weather}${desc(p.description)}`),
      presets.omitted,
      "aucun preset : lighting.presetId = null",
    ),
  );

  const roadMats = selectRelevant(catalog.materials.filter(isRoadMaterial), L.roadMaterials, (m) => m.id, (m) => `${m.id} ${m.title} ${m.pbrClass}`, words);
  out.push(
    "",
    ...section(
      "Matériaux de chaussée (roads.surfaceMaterialId, ou null)",
      roadMats.kept.map((m) => `- ${m.id} : ${clip(m.title, 60)} (${m.pbrClass})`),
      roadMats.omitted,
      "aucun : roads.surfaceMaterialId = null",
    ),
  );

  const poiCandidates = catalog.assets.filter((a) => a.category === "landmark" || a.category === "infrastructure");
  const pois = selectRelevant(poiCandidates, L.poiAssets, (a) => a.id, (a) => `${a.id} ${a.title} ${a.description} ${a.tags.join(" ")}`, words);
  out.push(
    "",
    ...section(
      "Assets de points d'intérêt (pois[].assetTags : reprends leurs tags)",
      pois.kept.map((a) => `- ${clip(a.title, 60)} : tags ${a.tags.join(", ")}`),
      pois.omitted,
      "aucun monument : un POI prendra l'asset qui porte le plus de ses tags",
    ),
  );

  const shown = new Set(pois.kept.flatMap((a) => a.tags));
  const otherTags = catalogTags(catalog).filter((t) => !shown.has(t));
  const tagSel = selectRelevant(otherTags, L.tags, (t) => t, (t) => t, words);
  out.push("", ...section("Autres tags d'assets", tagSel.kept.length > 0 ? [tagSel.kept.join(", ")] : [], tagSel.omitted, "aucun"));
  return out.join("\n");
}

// =====================================================================================
// prompt complet
// =====================================================================================

/** Message utilisateur : demande, valeurs imposées, catalogue. */
export function buildUserPrompt(request: BlueprintRequest, catalog: CatalogSnapshot, options: AuthoringOptions = {}): string {
  const v = imposedValues(request);
  return [
    "Demande de l'utilisateur (entre les marques <<< et >>>) :",
    "<<<",
    request.prompt,
    ">>>",
    "",
    "Valeurs imposées, à recopier telles quelles :",
    `- contractsVersion : ${JSON.stringify(v.contractsVersion)}`,
    "- prompt : la demande ci-dessus, mot pour mot (chaîne JSON échappée)",
    `- seed : ${v.seed}`,
    `- world.sizeM : ${fmtNum(v.sizeM)} (carte de ${fmtNum(v.sizeM)} m de côté)`,
    "",
    summarizeCatalog(catalog, request, options),
    "",
    "Réponds maintenant par l'objet JSON MapBlueprint complet, et rien d'autre.",
  ].join("\n");
}

export function buildBlueprintPrompt(request: BlueprintRequest, catalog: CatalogSnapshot, options: AuthoringOptions = {}): LlmPrompt {
  return {
    system: buildSystemPrompt(),
    user: buildUserPrompt(request, catalog, options),
    responseJsonSchema: buildResponseJsonSchema(request, catalog, options),
  };
}
