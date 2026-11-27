/** Chercher et décrire le catalogue. */
import { AssetCategorySchema, SlugSchema, z, type CatalogSnapshot } from "@terraloom/contracts";
import { relevance, wordsOf } from "@terraloom/world-solver";
import { TerraloomError } from "../errors";
import { UNTRUSTED_NOTICE, byCodeUnit } from "../text";
import { KINDS, detailFacts, entriesOf, searchText, summaryFacts, untrustedText, type Entry } from "./entries";

export const SearchInputSchema = z.strictObject({
  query: z.string().max(200).default("").describe("Mots à chercher (id, titre, description, tags). Vide : tout lister."),
  kind: z.enum(KINDS).optional().describe("Genre d'entrée."),
  category: AssetCategorySchema.optional().describe("Catégorie d'asset."),
  tags: z.array(SlugSchema).max(8).default([]).describe("Tags que l'asset doit TOUS porter."),
  biome: SlugSchema.optional().describe("Biome où l'entrée est utilisable."),
  limit: z.number().int().min(1).max(50).default(20),
  offset: z.number().int().min(0).max(100_000).default(0),
});
export type SearchInput = z.output<typeof SearchInputSchema>;

function biomesOf(e: Entry): readonly string[] | null {
  if (e.kind === "asset" || e.kind === "style_kit") return e.value.biomes;
  return e.kind === "biome_rule" ? [e.value.id] : null;
}

export function searchCatalog(input: SearchInput, catalog: CatalogSnapshot) {
  const words = wordsOf(input.query);
  const hits = entriesOf(catalog)
    .filter((e) => {
      if (input.kind && e.kind !== input.kind) return false;
      if (input.category && !(e.kind === "asset" && e.value.category === input.category)) return false;
      if (input.tags.length > 0 && !(e.kind === "asset" && input.tags.every((t) => e.value.tags.includes(t)))) return false;
      if (input.biome) {
        const biomes = biomesOf(e);
        if (biomes === null || (biomes.length > 0 && !biomes.includes(input.biome))) return false;
      }
      return true;
    })
    .map((e) => ({ e, score: relevance(words, searchText(e)) }))
    .filter((h) => words.length === 0 || h.score > 0)
    .sort((a, b) => b.score - a.score || KINDS.indexOf(a.e.kind) - KINDS.indexOf(b.e.kind) || byCodeUnit(a.e.value.id, b.e.value.id));
  const page = hits.slice(input.offset, input.offset + input.limit);
  const next = input.offset + page.length;
  return {
    total: hits.length,
    offset: input.offset,
    nextOffset: next < hits.length ? next : null,
    counts: Object.fromEntries(KINDS.map((k) => [k, hits.filter((h) => h.e.kind === k).length])),
    results: page.map(({ e }) => ({ kind: e.kind, id: e.value.id, ...summaryFacts(e), untrusted: untrustedText(e, false) })),
    notice: UNTRUSTED_NOTICE,
  };
}

export const DescribeInputSchema = z.strictObject({
  id: SlugSchema.describe("Identifiant exact d'une entrée."),
  kind: z.enum(KINDS).optional().describe("Genre, si un même identifiant en désigne plusieurs."),
});
export type DescribeInput = z.output<typeof DescribeInputSchema>;

export function describeEntry(input: DescribeInput, catalog: CatalogSnapshot) {
  const all = entriesOf(catalog).filter((e) => !input.kind || e.kind === input.kind);
  const found = all.filter((e) => e.value.id === input.id);
  if (found.length === 0) {
    const words = wordsOf(input.id);
    const near = all
      .map((e) => ({ id: e.value.id, kind: e.kind, s: relevance(words, e.value.id) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || byCodeUnit(a.id, b.id))
      .slice(0, 5)
      .map(({ id, kind }) => ({ kind, id }));
    throw new TerraloomError("catalog.unknown_entry", `aucune entrée « ${input.id} » dans le catalogue`, { hint: "Chercher avec « search ».", details: { near } });
  }
  return {
    entries: found.map((e) => ({ kind: e.kind, id: e.value.id, ...detailFacts(e), untrusted: untrustedText(e, true) })),
    notice: UNTRUSTED_NOTICE,
  };
}
