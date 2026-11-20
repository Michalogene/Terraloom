import { describe, expect, it } from "vitest";
import {
  CONTRACTS_VERSION,
  CompassSchema,
  MapBlueprintSchema,
  RelationSchema,
  SettlementKindSchema,
  SiteHintSchema,
  TerrainArchetypeSchema,
  WeatherSchema,
  WorldSolutionSchema,
  validateBlueprintReferences,
  type BiomeRule,
  type BlueprintAuthoringKit,
  type BlueprintRequest,
  type CatalogSnapshot,
  type ContractIssue,
  type LlmPrompt,
  type MapBlueprint,
} from "@terraloom/contracts";
import { MOCK_ASSETS, MOCK_BIOMES, MOCK_BLUEPRINT, MOCK_CATALOG, mockLlmBlueprintResponse } from "@terraloom/contracts/mocks";
import {
  AUTHORING_WARNING_CODES,
  authorBlueprint,
  blueprintJsonSchema,
  buildRepairMessage,
  buildRepairPrompt,
  buildResponseJsonSchema,
  buildSystemPrompt,
  closestMatches,
  createAuthoringKit,
  isBlockingIssue,
  isRoadMaterial,
  parseBlueprintResponse,
  parseLenientJson,
  slugify,
  summarizeCatalog,
  type JsonSchemaNode,
  type LlmTurn,
} from "../src/authoring";
import { createWorldSolver } from "../src";

// =====================================================================================
// outils de test
// =====================================================================================

const REQUEST: BlueprintRequest = {
  prompt: "Un village médiéval paisible dans une vallée boisée, une tour de guet au nord-est, un lac, lumière de fin de journée.",
  sizeM: 1024,
  seed: 20261120,
};

const kit = createAuthoringKit();
const GOOD = mockLlmBlueprintResponse(REQUEST);

/** Le blueprint qu'on attend pour REQUEST : le blueprint simulé avec les valeurs imposées. */
const EXPECTED: MapBlueprint = MapBlueprintSchema.parse(JSON.parse(GOOD));

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
function mutate(f: (b: Loose) => void, base = GOOD): string {
  const b = JSON.parse(base) as Loose;
  f(b);
  return JSON.stringify(b, null, 2);
}

const codes = (issues: readonly ContractIssue[]) => issues.map((i) => i.code);
const find = (issues: readonly ContractIssue[], code: string, path?: string) => issues.find((i) => i.code === code && (path === undefined || i.path === path));

/** Mélange déterministe (inversion + rotation) : l'ordre du catalogue ne doit rien changer. */
function shuffledCatalog(c: CatalogSnapshot): CatalogSnapshot {
  const rot = <T>(a: readonly T[]) => (a.length < 2 ? [...a] : [...a.slice(1), a[0] as T].reverse());
  return { ...c, assets: rot(c.assets), materials: rot(c.materials), biomes: rot(c.biomes), styleKits: rot(c.styleKits), lightingPresets: rot(c.lightingPresets), generators: rot(c.generators) };
}

/**
 * Validateur JSON Schema MINIMAL, limité aux mots-clés que le kit a le droit d'émettre
 * (le test « mots-clés portables » garantit qu'aucun autre n'apparaît).
 */
function validateJsonSchema(schema: JsonSchemaNode, value: unknown, path = ""): string[] {
  const errors: string[] = [];
  const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
  const matchesType = (t: string, v: unknown) => t === typeOf(v) || (t === "number" && typeof v === "number");
  if (Array.isArray(schema.anyOf)) {
    const ok = (schema.anyOf as JsonSchemaNode[]).some((s) => validateJsonSchema(s, value, path).length === 0);
    if (!ok) errors.push(`${path}: aucune variante anyOf`);
    return errors;
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
    if (!types.some((t) => matchesType(t, value))) return [`${path}: type ${typeOf(value)} au lieu de ${types.join("|")}`];
  }
  if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) errors.push(`${path}: const`);
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) errors.push(`${path}: enum (${String(value)})`);
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${path}: minimum`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${path}: maximum`);
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) errors.push(`${path}: exclusiveMinimum`);
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) errors.push(`${path}: minLength`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) errors.push(`${path}: maxLength`);
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: pattern`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) errors.push(`${path}: minItems`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) errors.push(`${path}: maxItems`);
    if (schema.items && typeof schema.items === "object") value.forEach((v, i) => errors.push(...validateJsonSchema(schema.items as JsonSchemaNode, v, `${path}[${i}]`)));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const props = (schema.properties ?? {}) as Record<string, JsonSchemaNode>;
    for (const r of (schema.required ?? []) as string[]) if (!(r in value)) errors.push(`${path}.${r}: requis`);
    for (const [k, v] of Object.entries(value)) {
      if (props[k]) errors.push(...validateJsonSchema(props[k], v, `${path}.${k}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${k}: propriété non permise`);
    }
  }
  return errors;
}

function schemaKeywords(node: unknown, out = new Set<string>(), inProperties = false): Set<string> {
  if (Array.isArray(node)) node.forEach((n) => schemaKeywords(n, out));
  else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (inProperties) schemaKeywords(v, out);
      else {
        out.add(k);
        if (k === "const" || k === "enum") continue;
        schemaKeywords(v, out, k === "properties");
      }
    }
  }
  return out;
}

/** Catalogue synthétique volumineux : `n` biomes et `n` assets de monuments aux tags variés. */
function bigCatalog(n: number): CatalogSnapshot {
  const base = MOCK_BIOMES[0] as BiomeRule;
  const biomes: BiomeRule[] = [];
  for (let i = 0; i < n; i++) biomes.push({ ...clone(base), id: `biome-${String(i).padStart(4, "0")}`, title: `Biome générique ${i}`, description: "Végétation ordinaire de test." });
  biomes.push({ ...clone(base), id: "volcanic_ash", title: "Cendres volcaniques", description: "Plaines de cendres noires au pied d'un volcan, fumerolles." });
  const tower = MOCK_ASSETS.find((a) => a.category === "landmark");
  if (!tower) throw new Error("asset de monument simulé introuvable");
  const assets = [...MOCK_ASSETS];
  for (let i = 0; i < n; i++) assets.push({ ...clone(tower), id: `lmk.test.n${i}`, title: `Monument ${i}`, tags: ["landmark", `tag-${i}`, `style-${i % 7}`] });
  return { ...MOCK_CATALOG, version: `big-${n}`, biomes, assets };
}

// =====================================================================================
// prompt
// =====================================================================================

describe("authoring — prompt", () => {
  it("implémente l'interface BlueprintAuthoringKit des contrats", () => {
    const asContract: BlueprintAuthoringKit = kit;
    const prompt: LlmPrompt = asContract.buildPrompt(REQUEST, MOCK_CATALOG);
    expect(typeof prompt.system).toBe("string");
    expect(typeof prompt.user).toBe("string");
    expect(prompt.responseJsonSchema.type).toBe("object");
    expect(kit.name).toBe("terraloom-authoring");
    expect(kit.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("le prompt système est généré depuis le contrat : chaque valeur d'énumération y figure", () => {
    const system = buildSystemPrompt();
    const enums = [
      ...TerrainArchetypeSchema.options,
      ...CompassSchema.options,
      ...SiteHintSchema.options,
      ...SettlementKindSchema.options,
      ...WeatherSchema.options,
      ...RelationSchema.options.map((o) => o.shape.type.value),
    ];
    for (const v of enums) expect(system, v).toContain(v);
    for (const key of Object.keys(MapBlueprintSchema.shape)) expect(system, key).toContain(`"${key}"`);
    expect(system).toMatch(/AUCUNE coordonnée/);
    expect(system).toMatch(/UN SEUL objet JSON/);
    // indépendant de la demande et du catalogue (mis en cache côté fournisseur)
    expect(kit.buildPrompt({ prompt: "autre chose", sizeM: 4096, seed: 1 }, bigCatalog(3)).system).toBe(kit.buildPrompt(REQUEST, MOCK_CATALOG).system);
  });

  it("le message utilisateur contient la demande, les valeurs imposées et le catalogue", () => {
    const { user } = kit.buildPrompt(REQUEST, MOCK_CATALOG);
    expect(user).toContain(REQUEST.prompt);
    expect(user).toContain(`seed : ${REQUEST.seed}`);
    expect(user).toContain("world.sizeM : 1024");
    expect(user).toContain(JSON.stringify(CONTRACTS_VERSION));
    expect(user).toContain(MOCK_CATALOG.version);
    for (const b of MOCK_CATALOG.biomes) expect(user).toContain(b.id);
    for (const k of MOCK_CATALOG.styleKits) expect(user).toContain(k.id);
    for (const p of MOCK_CATALOG.lightingPresets) expect(user).toContain(p.id);
    expect(user).toContain("ground.dirt.packed");
    expect(user).toContain("watchtower");
    // « broadleaf » contient « road » mais n'est pas un matériau de chaussée
    expect(user).not.toContain("foliage.broadleaf.green");
  });

  it("les matériaux de chaussée sont reconnus par mots entiers", () => {
    expect(isRoadMaterial({ id: "ground.dirt.packed", pbrClass: "ground.dirt" })).toBe(true);
    expect(isRoadMaterial({ id: "stone.cobble.wet", pbrClass: "stone.cobble" })).toBe(true);
    expect(isRoadMaterial({ id: "foliage.broadleaf.green", pbrClass: "foliage.broadleaf" })).toBe(false);
    expect(isRoadMaterial({ id: "ground.grass.meadow", pbrClass: "ground.grass" })).toBe(false);
    expect(isRoadMaterial({ id: "wood.planks.aged", pbrClass: "wood.planks" })).toBe(false);
  });

  it("déterministe et indépendant de l'ordre des tableaux du catalogue", () => {
    const a = kit.buildPrompt(REQUEST, MOCK_CATALOG);
    const b = kit.buildPrompt(REQUEST, MOCK_CATALOG);
    const c = kit.buildPrompt(REQUEST, shuffledCatalog(MOCK_CATALOG));
    expect(b).toEqual(a);
    expect(c.user).toBe(a.user);
    expect(JSON.stringify(c.responseJsonSchema)).toBe(JSON.stringify(a.responseJsonSchema));
  });

  it("résumé borné sur un grand catalogue, entrées pertinentes conservées", () => {
    const big = bigCatalog(600);
    const summary = summarizeCatalog(big, { prompt: "Une plaine volcanique couverte de cendres" });
    const biomeLines = summary.split("\n").filter((l) => /^- (biome-\d{4}|volcanic_ash) :/.test(l));
    expect(biomeLines.length).toBe(40);
    expect(summary).toContain("volcanic_ash");
    expect(summary).toMatch(/… et 561 autres/);
    expect(summary.length).toBeLessThan(16_000);
    const { user } = kit.buildPrompt({ ...REQUEST, prompt: "Une plaine volcanique couverte de cendres" }, big);
    expect(user.length).toBeLessThan(20_000);
    // bornes réglables
    const tight = createAuthoringKit({ summaryLimits: { biomes: 5 } }).summarizeCatalog(big);
    expect(tight.split("\n").filter((l) => /^- biome-\d{4} :/.test(l)).length).toBe(5);
  });
});

// =====================================================================================
// JSON Schema
// =====================================================================================

describe("authoring — JSON Schema de la réponse", () => {
  const PORTABLE = new Set([
    "$schema", "title", "description", "type", "enum", "const", "properties", "required", "additionalProperties",
    "items", "minItems", "maxItems", "minimum", "maximum", "exclusiveMinimum", "minLength", "maxLength", "pattern", "anyOf",
  ]);

  it("draft 2020-12, mots-clés portables uniquement (ni prefixItems ni oneOf)", () => {
    const schema = kit.buildPrompt(REQUEST, MOCK_CATALOG).responseJsonSchema;
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    const used = schemaKeywords(schema);
    for (const k of used) expect(PORTABLE.has(k), `mot-clé ${k}`).toBe(true);
    expect(used.has("prefixItems")).toBe(false);
    expect(used.has("oneOf")).toBe(false);
  });

  it("reprend toute la structure du contrat : clés requises, aucune propriété additionnelle", () => {
    const schema = blueprintJsonSchema();
    expect(Object.keys(schema.properties as object).sort()).toEqual(Object.keys(MapBlueprintSchema.shape).sort());
    expect([...(schema.required as string[])].sort()).toEqual(Object.keys(MapBlueprintSchema.shape).sort());
    expect(schema.additionalProperties).toBe(false);
  });

  it("la réponse simulée valide le schéma resserré ; une réponse fautive ne le valide pas", () => {
    const schema = kit.buildPrompt(REQUEST, MOCK_CATALOG).responseJsonSchema;
    expect(validateJsonSchema(schema, JSON.parse(GOOD))).toEqual([]);
    expect(validateJsonSchema(blueprintJsonSchema(), MOCK_BLUEPRINT)).toEqual([]);
    const bad = JSON.parse(mutate((b) => { b.terrain.archetype = "valey"; b.settlements[0].position = [1, 2]; b.climate.biomes[0].biomeId = "jungle"; }));
    const errors = validateJsonSchema(schema, bad);
    expect(errors.some((e) => e.startsWith(".terrain.archetype"))).toBe(true);
    expect(errors.some((e) => e.includes("position: propriété non permise"))).toBe(true);
    expect(errors.some((e) => e.startsWith(".climate.biomes[0].biomeId: enum"))).toBe(true);
    // valeurs imposées : une autre graine est refusée par le schéma resserré
    expect(validateJsonSchema(schema, JSON.parse(mutate((b) => { b.seed = 1; })))).toContain(".seed: const");
  });

  it("resserré sur la demande et le catalogue", () => {
    const s = buildResponseJsonSchema(REQUEST, MOCK_CATALOG) as Loose;
    expect(s.properties.contractsVersion.const).toBe(CONTRACTS_VERSION);
    expect(s.properties.seed.const).toBe(REQUEST.seed);
    expect(s.properties.prompt.const).toBe(REQUEST.prompt);
    expect(s.properties.world.properties.sizeM.const).toBe(1024);
    expect(s.properties.climate.properties.biomes.items.properties.biomeId.enum).toEqual(["alpine_meadow", "temperate_forest"]);
    expect(s.properties.settlements.items.properties.styleKitId.enum).toEqual(["medieval_timber"]);
    expect(s.properties.lighting.properties.presetId.anyOf).toEqual([{ type: "string", enum: MOCK_CATALOG.lightingPresets.map((p) => p.id).sort() }, { type: "null" }]);
    expect(s.properties.pois.items.properties.assetTags.items.enum).toContain("watchtower");
    // trop d'ids : plus d'énumération, le motif de slug demeure
    const big = buildResponseJsonSchema(REQUEST, bigCatalog(300)) as Loose;
    expect(big.properties.climate.properties.biomes.items.properties.biomeId.enum).toBeUndefined();
    expect(big.properties.climate.properties.biomes.items.properties.biomeId.pattern).toBeDefined();
    // catalogue sans kit ni asset : aucun settlement ni POI possible
    const empty = buildResponseJsonSchema(REQUEST, { ...MOCK_CATALOG, styleKits: [], assets: [], lightingPresets: [] }) as Loose;
    expect(empty.properties.settlements.maxItems).toBe(0);
    expect(empty.properties.pois.maxItems).toBe(0);
    expect(empty.properties.lighting.properties.presetId).toEqual({ type: "null" });
    // taille hors contrat : pas de constante insatisfiable (l'analyse le signalera)
    const tiny = buildResponseJsonSchema({ ...REQUEST, sizeM: 100 }, MOCK_CATALOG) as Loose;
    expect(tiny.properties.world.properties.sizeM.const).toBeUndefined();
  });
});

// =====================================================================================
// analyse : réponses valides
// =====================================================================================

describe("authoring — analyse des réponses valides", () => {
  it("mockLlmBlueprintResponse est accepté sans aucun problème", () => {
    const r = kit.parseResponse(GOOD, REQUEST, MOCK_CATALOG);
    expect(r.issues).toEqual([]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.blueprint).toEqual(EXPECTED);
    expect(r.blueprint.seed).toBe(REQUEST.seed);
    expect(r.blueprint.prompt).toBe(REQUEST.prompt);
    expect(r.blueprint.world.sizeM).toBe(REQUEST.sizeM);
    expect(validateBlueprintReferences(r.blueprint, MOCK_CATALOG)).toEqual([]);
  });

  it("accepté pour des demandes variées (graine, taille, texte)", () => {
    const requests: BlueprintRequest[] = [
      { prompt: "", sizeM: 256, seed: 0 },
      { prompt: 'Guillemets "doubles", barre \\ oblique, retour\nà la ligne, émoji 🏰', sizeM: 16384, seed: 0xffffffff },
      { prompt: "Archipel tropical", sizeM: 2048, seed: -1 }, // graine ramenée à 32 bits comme dans les mocks
    ];
    for (const req of requests) {
      const r = kit.parseResponse(mockLlmBlueprintResponse(req), req, MOCK_CATALOG);
      expect(r.issues, req.prompt).toEqual([]);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.blueprint.seed).toBe(req.seed >>> 0);
    }
  });

  it("le blueprint accepté se résout dans le solveur", async () => {
    const r = kit.parseResponse(GOOD, REQUEST, MOCK_CATALOG);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const world = await createWorldSolver().solve(r.blueprint, MOCK_CATALOG, { terrainResolution: 129 });
    expect(() => WorldSolutionSchema.parse(world)).not.toThrow();
    expect(world.report.invariants.length).toBeGreaterThan(0);
  }, 30_000);

  it("JSON entouré de texte, de Markdown et d'accolades parasites", () => {
    const texts = [
      `Voici le blueprint demandé :\n\n${GOOD}\n\nN'hésite pas si tu veux {des ajustements}.`,
      "```json\n" + GOOD + "\n```",
      `Bien sûr ! {ok} Voici :\n\`\`\`\n${GOOD}\n\`\`\`\nLes ids sont {uniques}.`,
      `﻿${GOOD}`,
      `[${GOOD}]`,
    ];
    for (const t of texts) {
      const r = kit.parseResponse(t, REQUEST, MOCK_CATALOG);
      expect(r.issues, t.slice(0, 40)).toEqual([]);
      expect(r.ok && r.blueprint).toEqual(EXPECTED);
    }
  });

  it("enveloppe { blueprint: … } et réponses multiples : acceptées avec remarque", () => {
    const wrapped = kit.parseResponse(`{"blueprint": ${GOOD}}`, REQUEST, MOCK_CATALOG);
    expect(wrapped.ok).toBe(true);
    expect(codes(wrapped.issues)).toEqual(["json_unwrapped"]);
    expect(wrapped.issues[0]?.message).toContain("« blueprint »");

    const draft = mutate((b) => { b.title = "Brouillon"; });
    const two = kit.parseResponse(`Première version :\n${draft}\nVersion corrigée :\n${GOOD}`, REQUEST, MOCK_CATALOG);
    expect(two.ok).toBe(true);
    expect(codes(two.issues)).toEqual(["multiple_json"]);
    expect(two.ok && two.blueprint.title).toBe(EXPECTED.title);
  });

  it("syntaxe lâche réparée : commentaires, virgules finales, clés nues, guillemets simples, littéraux Python, retours bruts", () => {
    const lax = GOOD.replace('"title": "Val de Brume",', "// titre\n  title: 'Val de Brume',")
      .replace('"genre": "exploration / RPG",', '"genre": "exploration\n/ RPG", /* genre */')
      .replace(/("objectives": \[[\s\S]*?\})(\s*\])/, "$1,$2")
      .replace('"seaLevelM": null', '"seaLevelM": None');
    const r = kit.parseResponse(lax, REQUEST, MOCK_CATALOG);
    expect(r.ok).toBe(true);
    expect(codes(r.issues)).toEqual(["json_repaired"]);
    const m = r.issues[0]?.message ?? "";
    for (const label of ["commentaires", "virgules finales", "clés sans guillemets", "guillemets", "Python", "retours à la ligne"]) expect(m, label).toContain(label);
    expect(r.ok && r.blueprint.gameplay.genre).toBe("exploration\n/ RPG");
    expect(r.ok && r.blueprint.terrain.seaLevelM).toBeNull();
  });

  it("valeurs imposées : complétées en silence si absentes, remplacées avec remarque si modifiées", () => {
    const missing = kit.parseResponse(mutate((b) => { delete b.seed; delete b.prompt; delete b.contractsVersion; delete b.world.sizeM; }), REQUEST, MOCK_CATALOG);
    expect(missing.issues).toEqual([]);
    expect(missing.ok && missing.blueprint).toEqual(EXPECTED);

    const changed = kit.parseResponse(mutate((b) => { b.seed = 7; b.world.sizeM = 2048; b.prompt = "paraphrase"; b.contractsVersion = "0.9"; }), REQUEST, MOCK_CATALOG);
    expect(changed.ok).toBe(true);
    expect(codes(changed.issues).sort()).toEqual(["request_field_overridden", "request_field_overridden", "request_field_overridden", "request_field_overridden"]);
    expect(changed.issues.map((i) => i.path).sort()).toEqual(["contractsVersion", "prompt", "seed", "world.sizeM"]);
    expect(changed.ok && changed.blueprint).toEqual(EXPECTED);
  });

  it("champ inconnu non spatial : ignoré avec remarque ; aucun effet sur le prototype", () => {
    const text = mutate((b) => { b.notes = "à revoir"; b.settlements[0].mood = "calme"; }).replace("{", '{"__proto__": {"polluted": true},');
    const r = kit.parseResponse(text, REQUEST, MOCK_CATALOG);
    expect(r.ok).toBe(true);
    expect(r.issues.map((i) => `${i.code}@${i.path}`)).toEqual(["unknown_key@__proto__", "unknown_key@settlements[0].mood", "unknown_key@notes"]); // ordre du document
    expect(find(r.issues, "unknown_key", "settlements[0].mood")?.message).toContain("Champs permis ici");
    expect(r.ok && "notes" in r.blueprint).toBe(false);
    expect(r.ok && Object.getPrototypeOf(r.blueprint)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("remarques de cohérence non bloquantes", () => {
    const r = kit.parseResponse(
      mutate((b) => {
        b.relations.push({ type: "near", a: "mirror-lake", b: "oakvale", distance: "low" }); // doublon symétrique
        b.roads.externalConnections.push("center", "west");
        b.gameplay.spawnAt = "north-heights";
        b.pois[0].assetTags.push("shrine");
        b.lighting.weather = "overcast";
        b.lighting.timeOfDay = 9;
      }),
      REQUEST,
      MOCK_CATALOG,
    );
    expect(r.ok).toBe(true);
    expect(codes(r.issues).sort()).toEqual(["duplicate_exit", "duplicate_relation", "exit_center", "preset_mismatch", "preset_mismatch", "spawn_not_place", "unknown_asset_tag"]);
    for (const i of r.issues) expect(isBlockingIssue(i), i.code).toBe(false);
  });
});

// =====================================================================================
// analyse : dix réponses volontairement cassées (et quelques autres)
// =====================================================================================

interface BrokenCase {
  name: string;
  text: string;
  /** Problèmes attendus : [code, chemin, fragment du message]. */
  expect: [string, string, string | RegExp][];
}

const BROKEN: BrokenCase[] = [
  {
    name: "1. pas de JSON du tout",
    text: "Désolé, je ne peux pas générer cette carte pour le moment.",
    expect: [["no_json", "", "Aucun objet JSON"]],
  },
  {
    name: "2. réponse tronquée par la limite de sortie",
    text: GOOD.slice(0, Math.floor(GOOD.length * 0.6)),
    expect: [["truncated_json", "", /coupée par la limite de longueur/]],
  },
  {
    name: "3. virgule manquante",
    text: `Voici :\n${GOOD.replace('"title": "Val de Brume",', '"title": "Val de Brume"')}`,
    expect: [["invalid_json", "", /ligne \d+, colonne \d+ : virgule manquante/]],
  },
  {
    name: "4. valeurs d'énumération mal orthographiées",
    text: mutate((b) => { b.terrain.archetype = "Valley"; b.settlements[0].anchor = "north-east"; b.lighting.weather = "sunny"; b.climate.season = "été"; }),
    expect: [
      ["invalid_value", "terrain.archetype", "Vouliez-vous dire « valley » ?"],
      ["invalid_value", "settlements[0].anchor", "Vouliez-vous dire « north_east » ?"],
      ["invalid_value", "lighting.weather", "valeurs permises : clear, partly_cloudy"],
      ["invalid_value", "climate.season", "valeurs permises : spring, summer, autumn, winter"],
    ],
  },
  {
    name: "5. champs absents et types incorrects",
    text: mutate((b) => { delete b.title; delete b.lighting; b.world.maxInstances = "20000"; b.terrain.roughness = true; b.settlements[0].siteHints = "flat"; }),
    expect: [
      ["missing_field", "title", "Champ obligatoire absent"],
      ["missing_field", "lighting", "un objet"],
      ["wrong_type", "world.maxInstances", "reçu « 20000 », attendu : un nombre entier entre 100 et 2000000"],
      ["wrong_type", "terrain.roughness", "un nombre entre 0 et 1"],
      ["wrong_type", "settlements[0].siteHints", "un tableau"],
    ],
  },
  {
    name: "6. coordonnées glissées dans le blueprint",
    text: mutate((b) => { b.settlements[0].position = [120, 0, -40]; b.pois[0].x = 3; b.terrain.features[0].points = [[0, 0], [10, 5]]; }),
    expect: [
      ["coordinates_forbidden", "settlements[0].position", "aucune coordonnée"],
      ["coordinates_forbidden", "pois[0].x", "anchor, siteHints ou relations"],
      ["coordinates_forbidden", "terrain.features[0].points", "aucune coordonnée"],
    ],
  },
  {
    name: "7. ids absents du catalogue",
    text: mutate((b) => { b.climate.biomes[0].biomeId = "tropical_jungle"; b.settlements[0].styleKitId = "medieval-timber"; b.lighting.presetId = "Golden Hour"; b.roads.surfaceMaterialId = "asphalt"; }),
    expect: [
      ["unknown_catalog_id", "climate.biomes[0].biomeId", "Disponibles : alpine_meadow, temperate_forest"],
      ["unknown_catalog_id", "settlements[0].styleKitId", "Vouliez-vous dire « medieval_timber » ?"],
      ["invalid_format", "lighting.presetId", "Vouliez-vous dire « golden_hour » ?"],
      ["unknown_catalog_id", "roads.surfaceMaterialId", "Matériaux de chaussée : ground.dirt.packed"],
    ],
  },
  {
    name: "8. relations vers des ids inconnus, réflexives ou de type inconnu",
    text: mutate((b) => {
      b.relations.push({ type: "road", from: "oakvale", to: "old-tower", roadClass: "track" });
      b.relations.push({ type: "near", a: "oakvale", b: "oakvale", distance: "low" });
      b.relations.push({ type: "rode", from: "oakvale", to: "old-watchtower" });
      b.gameplay.objectives.push({ id: "reach-tower", title: "Encore", at: "nowhere" });
    }),
    expect: [
      ["unknown_entity", "relations[4].to", "Ids déclarés : oakvale, old-watchtower"],
      ["self_relation", "relations[5]", "vers lui-même"],
      ["invalid_relation_type", "relations[6].type", "Vouliez-vous dire « road » ?"],
      ["unknown_entity", "gameplay.objectives[1].at", "« nowhere »"],
      ["duplicate_id", "gameplay.objectives[1].id", "déjà utilisé"],
    ],
  },
  {
    name: "9. identifiants et intervalles invalides",
    text: mutate((b) => { b.id = "Val de Brume !"; b.pois[0].id = "oakvale"; b.terrain.elevationRangeM = [130, 20]; b.world.maxInstances = 150.5; b.title = "x".repeat(121); }),
    expect: [
      ["invalid_format", "id", "par exemple « val-de-brume »"],
      ["duplicate_id", "pois[0].id", "doivent être uniques"],
      ["invalid_range", "terrain.elevationRangeM", "par exemple [20, 130]"],
      ["not_integer", "world.maxInstances", "150.5"],
      ["too_big", "title", "au plus 120 caractères"],
    ],
  },
  {
    name: "10. relations contradictoires et tags de POI inconnus",
    text: mutate((b) => {
      b.relations.push({ type: "higher_than", a: "oakvale", b: "old-watchtower" });
      b.relations.push({ type: "far", a: "mirror-lake", b: "oakvale" });
      b.pois[0].assetTags = ["shrine", "watchtowr"];
    }),
    expect: [
      ["contradictory_relations", "relations[4]", "« old-watchtower » > « oakvale » > « old-watchtower »"],
      ["contradictory_relations", "relations[5]", "à la fois proches (near) et éloignés (far)"],
      ["unknown_asset_tags", "pois[0].assetTags", "« watchtowr » -> « watchtower »"],
    ],
  },
  {
    name: "11. tableaux vides ou trop longs, mer absente d'une île",
    text: mutate((b) => { b.climate.biomes = []; b.terrain.archetype = "island"; b.terrain.elevationRangeM = [1, 2, 3]; b.relations[0] = "road"; b.climate.biomes = []; b.title = ""; }),
    expect: [
      ["too_small", "climate.biomes", "au moins 1 élément"],
      ["too_big", "terrain.elevationRangeM", "un intervalle s'écrit [min, max]"],
      ["wrong_type", "relations[0]", "reçu « road », attendu : un objet"],
      ["too_small", "title", "Texte vide"],
    ],
  },
  {
    name: "12. objet JSON qui n'est pas un blueprint",
    text: '{"error": "rate_limit", "message": "Too many requests"}',
    expect: [["not_a_blueprint", "", "n'est pas un MapBlueprint"]],
  },
];

describe("authoring — réponses cassées", () => {
  const ENGLISH = /Invalid input|Invalid option|expected (one of|string|number|object|array)|received|Too (small|big)|Unexpected token|JSON\.parse/;
  const PATH_FORMAT = /^(|[A-Za-z_$][\w$-]*(\.[A-Za-z_$][\w$-]*|\[\d+\])*)$/;

  it("au moins dix cas distincts", () => {
    expect(BROKEN.length).toBeGreaterThanOrEqual(10);
    expect(new Set(BROKEN.map((c) => c.text)).size).toBe(BROKEN.length);
  });

  for (const c of BROKEN) {
    it(c.name, () => {
      const r = kit.parseResponse(c.text, REQUEST, MOCK_CATALOG);
      expect(r.ok).toBe(false);
      expect(r.blueprint).toBeNull();
      expect(r.issues.length).toBeGreaterThan(0);
      for (const [code, path, fragment] of c.expect) {
        const issue = find(r.issues, code, path);
        expect(issue, `${code} @ ${path} dans ${JSON.stringify(r.issues, null, 1)}`).toBeDefined();
        if (typeof fragment === "string") expect(issue?.message).toContain(fragment);
        else expect(issue?.message).toMatch(fragment);
      }
      // lisibles : français, chemins exacts, messages bornés et ponctués, bloquants d'abord
      let seenWarning = false;
      for (const i of r.issues) {
        expect(i.message.length, i.message).toBeGreaterThan(20);
        expect(i.message.length, i.message).toBeLessThan(700);
        expect(i.message, i.message).not.toMatch(ENGLISH);
        expect(i.message.trim(), i.message).toMatch(/[.?!»)…]$/);
        expect(i.path, i.path).toMatch(PATH_FORMAT);
        if (!isBlockingIssue(i)) seenWarning = true;
        else expect(seenWarning, "bloquants avant remarques").toBe(false);
      }
      // le message de réparation cite chaque problème bloquant
      const repair = kit.buildRepairMessage(r.issues);
      expect(repair).not.toBeNull();
      for (const i of r.issues.filter(isBlockingIssue)) {
        expect(repair).toContain(`[${i.code}]`);
        expect(repair).toContain(i.path === "" ? "(racine)" : i.path);
      }
      // déterministe
      expect(kit.parseResponse(c.text, REQUEST, MOCK_CATALOG)).toEqual(r);
    });
  }

  it("réponse vide, trop longue, ou d'un autre type", () => {
    expect(codes(kit.parseResponse("   ", REQUEST, MOCK_CATALOG).issues)).toEqual(["empty_response"]);
    expect(codes(kit.parseResponse(" ".repeat(1_000_001), REQUEST, MOCK_CATALOG).issues)).toEqual(["response_too_large"]);
    expect(codes(parseBlueprintResponse(42 as unknown as string, REQUEST, MOCK_CATALOG).issues)).toEqual(["empty_response"]);
    expect(codes(kit.parseResponse("[1, 2, 3]", REQUEST, MOCK_CATALOG).issues)).toEqual(["no_json"]);
  });

  it("taille imposée hors contrat : le message désigne la demande", () => {
    const req = { ...REQUEST, sizeM: 100 };
    const r = kit.parseResponse(mockLlmBlueprintResponse(REQUEST), req, MOCK_CATALOG);
    expect(r.ok).toBe(false);
    expect(find(r.issues, "too_small", "world.sizeM")?.message).toContain("imposée par la demande");
  });

  it("tous les problèmes sont signalés en une passe, même quand le schéma échoue", () => {
    const r = kit.parseResponse(mutate((b) => { b.terrain.archetype = "valey"; b.settlements[0].styleKitId = "unknown-kit"; b.relations.push({ type: "far", a: "oakvale", b: "oakvale" }); }), REQUEST, MOCK_CATALOG);
    expect(codes(r.issues)).toEqual(expect.arrayContaining(["invalid_value", "unknown_catalog_id", "self_relation"]));
  });

  it("chaque code émis a une sévérité connue", () => {
    const blocking = new Set<string>();
    for (const c of BROKEN) for (const i of kit.parseResponse(c.text, REQUEST, MOCK_CATALOG).issues) if (isBlockingIssue(i)) blocking.add(i.code);
    for (const code of blocking) expect(AUTHORING_WARNING_CODES.has(code)).toBe(false);
    expect(blocking.size).toBeGreaterThanOrEqual(15);
  });
});

// =====================================================================================
// analyseur JSON tolérant et suggestions
// =====================================================================================

describe("authoring — analyseur JSON tolérant", () => {
  it("JSON standard identique à JSON.parse", () => {
    const samples = ['{"a":[1,-2.5e3,true,false,null,"é\\u00e9\\n"],"b":{}}', "[]", '"x"', "0", "-0.5", '{"__proto__":{"x":1}}'];
    for (const s of samples) {
      const r = parseLenientJson(s);
      expect(r.ok, s).toBe(true);
      if (r.ok) {
        expect(JSON.stringify(r.value)).toBe(JSON.stringify(JSON.parse(s)));
        expect(r.repairs).toEqual([]);
      }
    }
  });

  it("erreurs localisées et tronquature reconnue", () => {
    const cases: [string, boolean, RegExp][] = [
      ['{"a": 1 "b": 2}', false, /virgule manquante/],
      ['{"a": NaN}', false, /NaN/],
      ['{"a": 012}', false, /zéro non significatif/],
      ['{"a": .5}', false, /caractère inattendu/],
      ['{"a": "\\x41"}', false, /échappement/],
      ['{"a": [1,, 2]}', false, /élément de tableau vide/],
      ['{"a": unquoted}', false, /entre guillemets/],
      ['{"a": [1, 2', true, /tableau/],
      ['{"a": "texte', true, /chaîne/],
      ['{"a": tru', true, /littéral/],
      ['{"a": 1 /* commentaire', true, /commentaire/],
    ];
    for (const [text, truncated, reason] of cases) {
      const r = parseLenientJson(text);
      expect(r.ok, text).toBe(false);
      if (!r.ok) {
        expect(r.truncated, text).toBe(truncated);
        expect(r.reason, text).toMatch(reason);
      }
    }
    expect(parseLenientJson("[".repeat(300) + "]".repeat(300)).ok).toBe(false);
  });

  it("clés en double signalées avec leur chemin, la dernière valeur gagne", () => {
    const r = parseLenientJson('{"a": {"b": 1, "b": 2}, "a2": [{"c": 0, "c": 1}]}');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toEqual({ a: { b: 2 }, a2: [{ c: 1 }] });
    expect(r.repairs).toEqual(["duplicate_keys"]);
    expect(r.duplicateKeys).toEqual(["a.b", "a2[0].c"]);
  });

  it("position d'arrêt exacte (texte qui suit ignoré)", () => {
    const r = parseLenientJson('xx {"a": 1} suite {', 3);
    expect(r.ok && [r.start, r.end]).toEqual([3, 11]);
  });

  it("suggestions et slugs", () => {
    expect(closestMatches("North-East", CompassSchema.options)).toEqual(["north_east"]);
    expect(closestMatches("valey", TerrainArchetypeSchema.options)).toEqual(["valley"]);
    expect(closestMatches("zzzzzz", TerrainArchetypeSchema.options)).toEqual([]);
    expect(closestMatches("temperate", ["temperate_forest", "alpine_meadow"])).toEqual(["temperate_forest"]);
    expect(slugify("Chênaie-le-Val !")).toBe("chenaie-le-val");
    expect(slugify("Golden Hour")).toBe("golden-hour");
    expect(slugify("!!")).toBeNull();
  });
});

// =====================================================================================
// réparation
// =====================================================================================

describe("authoring — réparation", () => {
  it("aucun message quand il n'y a rien de bloquant", () => {
    expect(buildRepairMessage([])).toBeNull();
    expect(buildRepairMessage([{ path: "notes", code: "unknown_key", message: "Champ inconnu." }])).toBeNull();
    expect(kit.buildRepairPrompt(REQUEST, MOCK_CATALOG, GOOD, [])).toBeNull();
  });

  it("problèmes numérotés, remarques à part, liste bornée", () => {
    const issues: ContractIssue[] = [
      ...Array.from({ length: 40 }, (_, i) => ({ path: `relations[${i}].a`, code: "unknown_entity", message: `Id inconnu ${i}.` })),
      { path: "notes", code: "unknown_key", message: "Champ inconnu « notes », ignoré." },
    ];
    const m = buildRepairMessage(issues, { maxIssues: 5 }) ?? "";
    expect(m).toContain("40 problèmes bloquants");
    expect(m).toContain("1. relations[0].a — Id inconnu 0. [unknown_entity]");
    expect(m).toContain("5. relations[4].a");
    expect(m).not.toContain("6. relations[5].a");
    expect(m).toContain("… et 35 autres problèmes");
    expect(m).toContain("Remarques (non bloquantes");
    expect(m).toContain("- notes — Champ inconnu « notes », ignoré. [unknown_key]");
    expect(m).toContain("objet JSON MapBlueprint COMPLET");
  });

  it("prompt de réparation sans état : demande, réponse fautive et corrections", () => {
    const broken = BROKEN[3] as BrokenCase;
    const r = kit.parseResponse(broken.text, REQUEST, MOCK_CATALOG);
    const p = kit.buildRepairPrompt(REQUEST, MOCK_CATALOG, broken.text, r.issues);
    expect(p).not.toBeNull();
    if (!p) return;
    const base = kit.buildPrompt(REQUEST, MOCK_CATALOG);
    expect(p.system).toBe(base.system);
    expect(p.responseJsonSchema).toEqual(base.responseJsonSchema);
    expect(p.user.startsWith(base.user)).toBe(true);
    expect(p.user).toContain(broken.text);
    expect(p.user).toContain("terrain.archetype");
    const clipped = buildRepairPrompt(REQUEST, MOCK_CATALOG, "x".repeat(500), r.issues, { maxPreviousChars: 100 });
    expect(clipped?.user).toContain("400 caractères non recopiés");
  });

  it("boucle bornée : une réponse cassée puis réparée aboutit", async () => {
    const replies = [BROKEN[3]?.text ?? "", GOOD];
    const calls: LlmTurn[][] = [];
    const out = await authorBlueprint(kit, REQUEST, MOCK_CATALOG, async (prompt, conversation) => {
      expect(prompt.system).toBe(buildSystemPrompt());
      calls.push([...conversation]);
      return replies[calls.length - 1] ?? GOOD;
    });
    expect(out.result.ok).toBe(true);
    expect(out.attempts.length).toBe(2);
    expect(calls[0]?.map((t) => t.role)).toEqual(["user"]);
    expect(calls[1]?.map((t) => t.role)).toEqual(["user", "assistant", "user"]);
    expect(calls[1]?.[2]?.content).toContain("terrain.archetype");
    expect(out.conversation.map((t) => t.role)).toEqual(["user", "assistant", "user", "assistant"]);
  });

  it("boucle bornée : s'arrête après maxRepairs ou sur une réponse répétée", async () => {
    let n = 0;
    const always = await authorBlueprint(kit, REQUEST, MOCK_CATALOG, async () => `pas de JSON ${n++}`, { maxRepairs: 3 });
    expect(always.result.ok).toBe(false);
    expect(always.attempts.length).toBe(4);
    const stuck = await authorBlueprint(kit, REQUEST, MOCK_CATALOG, async () => "toujours la même réponse", { maxRepairs: 5 });
    expect(stuck.attempts.length).toBe(2);
    const none = await authorBlueprint(kit, REQUEST, MOCK_CATALOG, async () => "non", { maxRepairs: 0 });
    expect(none.attempts.length).toBe(1);
  });

  it("boucle annulable", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(authorBlueprint(kit, REQUEST, MOCK_CATALOG, async () => GOOD, { signal: ctrl.signal })).rejects.toMatchObject({ name: "AbortError" });
    const late = new AbortController();
    await expect(
      authorBlueprint(kit, REQUEST, MOCK_CATALOG, async () => {
        late.abort();
        return GOOD;
      }, { signal: late.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
