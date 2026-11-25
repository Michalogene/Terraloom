/**
 * Méta-tâches (ARCHITECTURE.md §4.3) : `meta.gap_analysis` propose des tâches de production,
 * `meta.taxonomy_expand` propose du vocabulaire.
 *
 * Le modèle écrit l'INTENTION d'une proposition (brief, description, identifiant) ; le CLI remplit
 * lui-même tout ce qui se lit dans le catalogue (générateurs, matériaux, tags, assets utilisables),
 * pour qu'aucune proposition ne cite un identifiant inventé. Les garde-fous de
 * `materialize_proposals` (quasi-doublons, taille, genre autorisé, priorité) sont appliqués ici.
 */
import { ASSET_STANDARD, AssetCategorySchema, SlugSchema, TASK_PAYLOAD_SCHEMAS, TASK_RESULT_SCHEMAS, TaxonomyDimensionSchema, Vec3Schema, z } from "@terraloom/contracts";
import type { AssetCategory, CatalogCoverageRow, ContractIssue, TaskProposal, TaskResult, TaskTypeId } from "@terraloom/contracts";
import type { TaskExecutor } from "../loop";
import type { CatalogIndexRow } from "../supabase";
import {
  DUPLICATE_SIMILARITY,
  MAX_PROPOSAL_PAYLOAD_BYTES,
  TaskDeclined,
  askStructured,
  bounded,
  checkSchema,
  clientReport,
  dataBlock,
  defineExecutor,
  estimateJsonbBytes,
  issue,
  jsonSchemaOf,
  systemPrompt,
  trigramSimilarity,
  withRetry,
} from "./core";
import type { CheckResult, ExecutorServices } from "./core";
import { SHAPE_PROGRAM_ID } from "./generator-template";

// =====================================================================================
// meta.gap_analysis
// =====================================================================================

/** Types qu'une méta-tâche peut proposer (production seulement : `kind = 'generate'`). */
export const PROPOSABLE_TYPES = ["asset.create", "material.define", "biome.author", "stylekit.author", "lighting.author", "generator.author"] as const satisfies readonly TaskTypeId[];
type ProposableType = (typeof PROPOSABLE_TYPES)[number];

/** Priorité maximale retenue par `materialize_proposals`. */
export const MAX_PROPOSAL_PRIORITY = 200;

const common = {
  title: z.string().min(4).max(140),
  rationale: z.string().min(10).max(400),
  priority: z.number().int().min(0).max(MAX_PROPOSAL_PRIORITY),
};

/** Ce que le modèle écrit pour chaque type ; le reste de la charge utile est rempli par le CLI. */
const DRAFTS = {
  "asset.create": z.object({
    typeId: z.literal("asset.create"),
    ...common,
    description: z.string().min(20).max(600),
    category: AssetCategorySchema,
    tags: z.array(SlugSchema).min(1).max(8),
    biomes: z.array(SlugSchema).max(6),
    styleIds: z.array(SlugSchema).max(4),
    targetDimensionsM: Vec3Schema,
    triangleBudget: z.number().int().min(12).max(120_000),
    requiredSockets: z.array(z.object({ type: SlugSchema, count: z.number().int().min(1).max(8) })).max(4),
    materialClasses: z.array(SlugSchema).min(1).max(ASSET_STANDARD.maxMaterialSlots),
  }),
  "material.define": z.object({ typeId: z.literal("material.define"), ...common, pbrClass: SlugSchema, description: z.string().min(20).max(400) }),
  "biome.author": z.object({ typeId: z.literal("biome.author"), ...common, biomeId: SlugSchema, description: z.string().min(20).max(600) }),
  "stylekit.author": z.object({ typeId: z.literal("stylekit.author"), ...common, styleId: SlugSchema, description: z.string().min(20).max(600) }),
  "lighting.author": z.object({ typeId: z.literal("lighting.author"), ...common, presetId: SlugSchema, description: z.string().min(20).max(400) }),
  "generator.author": z.object({ typeId: z.literal("generator.author"), ...common, generatorId: SlugSchema, description: z.string().min(20).max(800), category: AssetCategorySchema }),
} as const satisfies Record<ProposableType, z.ZodType>;

type Draft = { [T in ProposableType]: z.infer<(typeof DRAFTS)[T]> }[ProposableType];

/** Ce que le catalogue contient, tel que l'analyse en a besoin. */
export interface CatalogFacts {
  generators: Array<{ id: string; category: string }>;
  materialIds: string[];
  groundMaterialIds: string[];
  assets: CatalogIndexRow[];
  tags: string[];
  /** Titres existants par type de tâche proposable (genre du catalogue correspondant). */
  titles: Readonly<Record<ProposableType, readonly string[]>>;
  slugs: Readonly<Record<ProposableType, ReadonlySet<string>>>;
}

const KIND_OF = {
  "asset.create": "asset",
  "material.define": "material",
  "biome.author": "biome_rule",
  "stylekit.author": "style_kit",
  "lighting.author": "lighting_preset",
  "generator.author": "generator",
} as const satisfies Record<ProposableType, CatalogIndexRow["kind"]>;

export function catalogFacts(index: readonly CatalogIndexRow[]): CatalogFacts {
  const of = (kind: CatalogIndexRow["kind"]) => index.filter((r) => r.kind === kind);
  const unique = (list: readonly string[]) => [...new Set(list)].sort();
  const materials = of("material");
  const assets = of("asset");
  const byType = <V>(make: (rows: CatalogIndexRow[]) => V): Record<ProposableType, V> =>
    Object.fromEntries(PROPOSABLE_TYPES.map((t) => [t, make(of(KIND_OF[t]))])) as Record<ProposableType, V>;
  return {
    generators: of("generator").map((r) => ({ id: r.slug, category: r.category ?? "" })),
    materialIds: unique(materials.map((r) => r.slug)),
    groundMaterialIds: unique(materials.filter((r) => /^(?:ground|snow|sand|rock)\b/.test(r.category ?? "")).map((r) => r.slug)),
    assets,
    tags: unique(assets.filter((r) => /^(?:vegetation_|rock$)/.test(r.category ?? "")).flatMap((r) => r.tags)),
    titles: byType((rows) => rows.map((r) => r.title)),
    slugs: byType((rows) => new Set(rows.map((r) => r.slug))),
  };
}

const MAX_LISTED = 120;

/** Générateurs utilisables pour une catégorie : ceux de la catégorie, plus le programme de formes. */
export function generatorsFor(facts: Pick<CatalogFacts, "generators">, category: AssetCategory, needsSockets: boolean): string[] {
  const own = needsSockets ? [] : facts.generators.filter((g) => g.category === category && g.id !== SHAPE_PROGRAM_ID).map((g) => g.id);
  const shape = facts.generators.some((g) => g.id === SHAPE_PROGRAM_ID) ? [SHAPE_PROGRAM_ID] : [];
  return [...new Set([...own.sort(), ...shape])];
}

/** Assets utiles à un kit : ceux du style demandé, puis les neutres, bornés. */
function assetsForStyle(index: readonly CatalogIndexRow[], text: string): string[] {
  const usable = index.filter((r) => ["building_module", "building", "landmark", "prop", "light_fixture", "infrastructure"].includes(r.category ?? ""));
  const score = (r: CatalogIndexRow) => trigramSimilarity(`${r.title} ${r.tags.join(" ")}`, text);
  return [...new Map(usable.map((r) => [r.slug, r])).values()]
    .map((r) => ({ r, s: score(r) }))
    .sort((a, b) => b.s - a.s || (a.r.slug < b.r.slug ? -1 : 1))
    .slice(0, MAX_LISTED)
    .map((x) => x.r.slug)
    .sort();
}

/** Charge utile complète d'un brouillon, ou les raisons de son refus. */
export function proposalOf(draft: Draft, facts: CatalogFacts, taxonomy: Readonly<Record<string, readonly string[]>>): { proposal: TaskProposal | null; issues: ContractIssue[] } {
  const issues: ContractIssue[] = [];
  const bad = (field: string, message: string) => issues.push(issue(field, "proposal.invalid", `${field} : ${message}`));
  const known = (dimension: string) => new Set(taxonomy[dimension] ?? []);
  const inTaxonomy = (dimension: string, field: string, values: readonly string[]) => {
    const terms = known(dimension);
    if (terms.size === 0) return;
    for (const v of values) if (!terms.has(v)) bad(field, `« ${v} » n'est pas dans la taxonomie (${dimension}).`);
  };
  const fresh = (field: string, slug: string) => {
    if (facts.slugs[draft.typeId].has(slug)) bad(field, `« ${slug} » existe déjà dans le catalogue.`);
  };
  let payload: Record<string, unknown> = {};
  switch (draft.typeId) {
    case "asset.create": {
      inTaxonomy("biome", "biomes", draft.biomes);
      inTaxonomy("style", "styleIds", draft.styleIds);
      inTaxonomy("pbr_class", "materialClasses", draft.materialClasses);
      if (draft.targetDimensionsM.some((d) => d <= 0 || d > 200)) bad("targetDimensionsM", "dimensions de 0 à 200 m attendues.");
      const cap = ASSET_STANDARD.maxTriangles[draft.category];
      if (draft.triangleBudget > cap) bad("triangleBudget", `${cap} triangles au plus pour la catégorie ${draft.category}.`);
      const generatorIds = generatorsFor(facts, draft.category, draft.requiredSockets.length > 0);
      if (generatorIds.length === 0) bad("category", "aucun générateur du catalogue ne sait produire cette proposition.");
      const { title, description, category, tags, biomes, styleIds, targetDimensionsM, triangleBudget, requiredSockets, materialClasses } = draft;
      payload = { brief: { title, description, category, tags, biomes, styleIds, targetDimensionsM, triangleBudget, requiredSockets, materialClasses }, generatorIds, referenceAssetIds: [] };
      break;
    }
    case "material.define":
      inTaxonomy("pbr_class", "pbrClass", [draft.pbrClass]);
      payload = { pbrClass: draft.pbrClass, description: draft.description, providers: ["polyhaven", "ambientcg"] };
      break;
    case "biome.author":
      inTaxonomy("biome", "biomeId", [draft.biomeId]);
      fresh("biomeId", draft.biomeId);
      if (facts.groundMaterialIds.length === 0) bad("typeId", "aucun matériau de sol au catalogue : un biome ne peut pas encore être écrit.");
      payload = {
        biomeId: draft.biomeId,
        description: draft.description,
        availableAssetTags: bounded(facts.tags, MAX_LISTED).shown,
        availableMaterialIds: bounded(facts.groundMaterialIds, MAX_LISTED).shown,
      };
      break;
    case "stylekit.author": {
      inTaxonomy("style", "styleId", [draft.styleId]);
      fresh("styleId", draft.styleId);
      const ids = assetsForStyle(facts.assets, `${draft.styleId.replace(/[._-]/g, " ")} ${draft.title} ${draft.description}`);
      const buildable = facts.assets.some((r) => ids.includes(r.slug) && ["building", "landmark", "building_module"].includes(r.category ?? ""));
      if (!buildable) bad("typeId", "aucun bâtiment ni module au catalogue : un kit ne peut pas encore être écrit.");
      payload = { styleId: draft.styleId, description: draft.description, availableAssetIds: ids };
      break;
    }
    case "lighting.author":
      fresh("presetId", draft.presetId);
      payload = { presetId: draft.presetId, description: draft.description };
      break;
    case "generator.author":
      fresh("generatorId", draft.generatorId);
      payload = { generatorId: draft.generatorId, description: draft.description, category: draft.category };
      break;
  }
  const contract = checkSchema(TASK_PAYLOAD_SCHEMAS[draft.typeId] as unknown as z.ZodType<Record<string, unknown>>, payload, "payload");
  if (!contract.ok) {
    // Une cause déjà expliquée plus haut n'est pas répétée dans les termes du contrat.
    if (issues.length === 0) issues.push(...contract.issues);
  } else if (estimateJsonbBytes(contract.value) > MAX_PROPOSAL_PAYLOAD_BYTES) bad("payload", "charge utile trop volumineuse.");
  if (issues.length || !contract.ok) return { proposal: null, issues };
  return { proposal: { typeId: draft.typeId, title: draft.title.trim(), payload: contract.value, rationale: draft.rationale, priority: draft.priority }, issues };
}

/** Quasi-doublons (seuil du schéma SQL) entre propositions et avec les titres existants. */
export function duplicateIssues(list: readonly { typeId: string; title: string }[], titles: Readonly<Record<string, readonly string[]>>): Array<{ index: number; issue: ContractIssue }> {
  const out: Array<{ index: number; issue: ContractIssue }> = [];
  list.forEach((p, index) => {
    const earlier = list.slice(0, index).find((q) => q.typeId === p.typeId && trigramSimilarity(q.title, p.title) > DUPLICATE_SIMILARITY);
    const existing = (titles[p.typeId] ?? []).find((t) => trigramSimilarity(t, p.title) > DUPLICATE_SIMILARITY);
    const other = earlier?.title ?? existing;
    if (other !== undefined) out.push({ index, issue: issue(`proposals[${index}].title`, "proposal.duplicate", `proposals[${index}].title : « ${p.title} » fait doublon avec « ${other} ».`) });
  });
  return out;
}

/** Couverture condensée : cases triées de la plus vide à la plus riche. */
function coverageSummary(rows: readonly CatalogCoverageRow[]): string[] {
  return [...rows]
    .sort((a, b) => a.published + a.candidates - (b.published + b.candidates))
    .slice(0, 400)
    .map((r) => `${r.kind}/${r.category ?? "-"}/${r.biome ?? "-"}: ${r.published}+${r.candidates}`);
}

export function gapAnalysisExecutor(services: ExecutorServices): TaskExecutor {
  return defineExecutor("meta.gap_analysis", services, async ({ payload, signal, log }) => {
    const allowed = PROPOSABLE_TYPES.filter((t) => payload.allowedTypeIds.includes(t));
    if (allowed.length === 0) throw new TaskDeclined("aucun type de production autorisé par la tâche");
    const index = await withRetry(services, signal, () => services.content.catalogIndex(["asset", "material", "generator", "biome_rule", "style_kit", "lighting_preset"]));
    const facts = catalogFacts(index);
    const draftSchemas = allowed.map((t) => DRAFTS[t]);
    const one = (draftSchemas.length === 1 ? draftSchemas[0] : z.union(draftSchemas as unknown as [z.ZodType, z.ZodType])) as z.ZodType<Draft>;
    const schema = z.object({ proposals: z.array(one).min(1).max(payload.maxProposals) });
    /** Le tableau seul : chaque proposition est ensuite contrôlée pour elle-même. */
    const loose = z.object({ proposals: z.array(z.unknown()).min(1) });

    const answer = await askStructured<TaskResult<"meta.gap_analysis">>({
      services,
      signal,
      log,
      system: systemPrompt(services, "meta.gap_analysis", [
        `Propose au plus ${payload.maxProposals} tâches, des types : ${allowed.join(", ")}.`,
        "Vise les cases vides de la couverture (genre/catégorie/biome: publiés+candidats) croisées avec la taxonomie ; varie les catégories, les biomes et les styles.",
        "Une tâche = UN objet précis et réalisable (« Muret de pierre sèche de 2 m », jamais « plusieurs murets »). Titre distinct de tout l'existant.",
        "biomes, styleIds, pbrClass et materialClasses viennent de la taxonomie ; tags en anglais, minuscules.",
        "asset.create : dimensions réelles en mètres [largeur X, hauteur Y, profondeur Z] ; budget de triangles adapté à la taille ; sockets seulement si l'objet s'assemble (module de mur : « wall.edge.3m » × 2) ou accueille quelque chose (« spawn.npc », « light.point »).",
        `Triangles au plus par catégorie : ${Object.entries(ASSET_STANDARD.maxTriangles).map(([k, v]) => `${k} ${v}`).join(", ")}.`,
        "priority : 100 = normal, jusqu'à 200 pour ce qui débloque le plus de mondes.",
      ]),
      user: [
        dataBlock("taxonomie", payload.taxonomy),
        dataBlock("couverture", coverageSummary(payload.coverage)),
        dataBlock("generateurs", facts.generators),
        dataBlock(
          "titres_existants",
          Object.fromEntries(allowed.map((t) => [t, bounded(facts.titles[t], 250).shown])),
        ),
        "Propose les tâches les plus utiles.",
      ].join("\n\n"),
      schema: jsonSchemaOf(schema),
      schemaName: "task_proposals",
      check: (value): CheckResult<TaskResult<"meta.gap_analysis">> => {
        const r = checkSchema(loose, value, "reponse");
        if (!r.ok) return r;
        const issues: ContractIssue[] = [];
        const good: Array<{ index: number; proposal: TaskProposal }> = [];
        r.value.proposals.slice(0, payload.maxProposals).forEach((raw, index) => {
          const typeId = (raw as { typeId?: unknown } | null)?.typeId;
          const type = allowed.find((t) => t === typeId);
          if (!type) {
            issues.push(issue(`proposals[${index}].typeId`, "proposal.type", `proposals[${index}].typeId : type parmi ${allowed.join(", ")} attendu.`));
            return;
          }
          // Contrôle contre le seul schéma du type annoncé : messages bien plus précis qu'une union.
          const draft = checkSchema(DRAFTS[type] as unknown as z.ZodType<Draft>, raw, `proposals[${index}]`);
          if (!draft.ok) {
            issues.push(...draft.issues);
            return;
          }
          const built = proposalOf(draft.value, facts, payload.taxonomy);
          if (built.proposal) good.push({ index, proposal: built.proposal });
          else issues.push(...built.issues.map((i) => issue(`proposals[${index}].${i.path}`, i.code, `proposals[${index}].${i.message}`)));
        });
        const duplicates = duplicateIssues(good.map((g) => g.proposal), facts.titles);
        const dropped = new Set(duplicates.map((d) => d.index));
        issues.push(...duplicates.map((d) => issue(d.issue.path, d.issue.code, d.issue.message.replace(/^proposals\[\d+\]/, `proposals[${(good[d.index] as { index: number }).index}]`))));
        const kept = good.filter((_, i) => !dropped.has(i)).map((g) => g.proposal);
        const result = { proposals: kept };
        if (issues.length === 0) return { ok: true, value: result };
        return { ok: false, issues, ...(kept.length ? { fallback: result } : {}) };
      },
    });
    if (answer.value.proposals.length === 0) throw new TaskDeclined("aucune proposition valable");
    log(`${answer.value.proposals.length} proposition(s) retenue(s)`);
    return { result: answer.value, modelInfo: answer.modelInfo, clientReport: { ...clientReport(services, answer), proposals: answer.value.proposals.length } };
  });
}

/** Contrôles d'une liste de propositions déjà soumise (revue logique). */
export function proposalListIssues(result: unknown, allowed: readonly string[] | null): ContractIssue[] {
  const parsed = checkSchema(TASK_RESULT_SCHEMAS["meta.gap_analysis"], result, "item");
  if (!parsed.ok) return parsed.issues;
  const out: ContractIssue[] = [];
  const { proposals } = parsed.value;
  if (proposals.length === 0) out.push(issue("item.proposals", "proposal.empty", "item.proposals : aucune proposition."));
  proposals.forEach((p, i) => {
    const path = `item.proposals[${i}]`;
    if (!(PROPOSABLE_TYPES as readonly string[]).includes(p.typeId) || (allowed && !allowed.includes(p.typeId))) {
      out.push(issue(`${path}.typeId`, "proposal.type", `${path}.typeId : « ${p.typeId} » n'est pas un type autorisé.`));
      return;
    }
    const contract = checkSchema(TASK_PAYLOAD_SCHEMAS[p.typeId] as unknown as z.ZodType, p.payload, `${path}.payload`);
    if (!contract.ok) out.push(...contract.issues);
  });
  for (const d of duplicateIssues(proposals, {})) out.push({ ...d.issue, path: `item.${d.issue.path}`, message: `item.${d.issue.message}` });
  return out;
}

// =====================================================================================
// meta.taxonomy_expand
// =====================================================================================

type Term = TaskResult<"meta.taxonomy_expand">["terms"][number];

/** Contrôles de nouveaux termes face à la taxonomie existante. */
export function termIssues(terms: readonly Term[], taxonomy: Readonly<Record<string, readonly string[]>>): ContractIssue[] {
  const out: ContractIssue[] = [];
  const words = (slug: string) => slug.replace(/[._-]+/g, " ");
  terms.forEach((t, i) => {
    const path = `terms[${i}]`;
    // Le contrat fige les catégories d'asset : un terme nouveau y serait inutilisable.
    if (t.dimension === "category") out.push(issue(`${path}.dimension`, "term.category", `${path}.dimension : les catégories d'asset sont fixées par le contrat ; propose un biome, un style, une classe PBR ou un genre de lieu.`));
    if (t.dimension === "pbr_class" && !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(t.slug)) out.push(issue(`${path}.slug`, "term.pbr_class", `${path}.slug : une classe PBR s'écrit « famille.variante » (ex. « wood.planks »).`));
    if (t.dimension !== "pbr_class" && !/^[a-z0-9_]+$/.test(t.slug)) out.push(issue(`${path}.slug`, "term.slug", `${path}.slug : minuscules, chiffres et « _ » seulement.`));
    if (t.title.trim().length < 2 || t.title.length > 120) out.push(issue(`${path}.title`, "term.title", `${path}.title : 2 à 120 caractères attendus.`));
    if (t.description.trim().length < 10) out.push(issue(`${path}.description`, "term.description", `${path}.description : une vraie définition est attendue.`));
    const others = [...(taxonomy[t.dimension] ?? []), ...terms.slice(0, i).filter((x) => x.dimension === t.dimension).map((x) => x.slug)];
    const twin = others.find((o) => o === t.slug || trigramSimilarity(words(o), words(t.slug)) > DUPLICATE_SIMILARITY);
    if (twin !== undefined) out.push(issue(`${path}.slug`, "term.duplicate", `${path}.slug : « ${t.slug} » fait doublon avec « ${twin} ».`));
  });
  return out;
}

const PROPOSABLE_DIMENSIONS = TaxonomyDimensionSchema.options.filter((d) => d !== "category") as ["biome", "style", "pbr_class", "settlement_kind"];

export function taxonomyExecutor(services: ExecutorServices): TaskExecutor {
  return defineExecutor("meta.taxonomy_expand", services, async ({ payload, signal, log }) => {
    const term = z.object({
      dimension: z.enum(PROPOSABLE_DIMENSIONS),
      slug: SlugSchema,
      title: z.string().min(2).max(120),
      description: z.string().min(10).max(600),
      rationale: z.string().min(10).max(400),
    });
    const schema = z.object({ terms: z.array(term).min(1).max(payload.maxProposals) });
    const answer = await askStructured<TaskResult<"meta.taxonomy_expand">>({
      services,
      signal,
      log,
      system: systemPrompt(services, "meta.taxonomy_expand", [
        `Propose au plus ${payload.maxProposals} termes, vraiment distincts de l'existant, qui ouvrent de nouveaux mondes de jeu.`,
        "biome, style et settlement_kind : anglais, minuscules, mots séparés par « _ » (ex. « mangrove_swamp »). pbr_class : « famille.variante » (ex. « stone.cobble »).",
        "title et description en français ; rationale : ce que ce terme permet de générer qu'aucun terme existant ne permet.",
      ]),
      user: [dataBlock("taxonomie", payload.taxonomy), "Propose les nouveaux termes."].join("\n\n"),
      schema: jsonSchemaOf(schema),
      schemaName: "taxonomy_terms",
      check: (value): CheckResult<TaskResult<"meta.taxonomy_expand">> => {
        const r = checkSchema(schema, value, "reponse");
        if (!r.ok) return r;
        const issues = termIssues(r.value.terms, payload.taxonomy);
        if (issues.length === 0) return { ok: true, value: r.value };
        const kept = r.value.terms.filter((_, i) => !issues.some((x) => x.path.startsWith(`terms[${i}]`)));
        return { ok: false, issues, ...(kept.length ? { fallback: { terms: kept } } : {}) };
      },
    });
    log(`${answer.value.terms.length} terme(s) proposé(s)`);
    return { result: answer.value, modelInfo: answer.modelInfo, clientReport: clientReport(services, answer) };
  });
}
