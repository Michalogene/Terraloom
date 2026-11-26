/**
 * Instantané statique du catalogue (`CatalogSnapshot`) : le seul fichier que lisent les utilisateurs
 * (ARCHITECTURE.md §4.4). Assemblage PUR et déterministe : mêmes entrées => même `version`, qui est
 * l'empreinte du contenu (elle entre dans le hash de reproductibilité des maps).
 *
 * Une entrée est publiée dans sa version la plus récente qui soit valable ; les plus anciennes
 * servent de repli. Sont écartés, avec leurs raisons : les données hors contrat, celles que les
 * règles de plausibilité du CLI refusent (les mêmes que pour l'auteur et le relecteur), celles qui
 * contiennent ce qui ressemble à un secret. Une référence vers une entrée non publiée est retirée ;
 * si la règle n'est plus utilisable sans elle, la règle est écartée à son tour.
 */
import { BiomeRuleSchema, CatalogSnapshotSchema, GeneratorSpecSchema, LightingPresetSchema, MaterialDefSchema, SlugSchema, StyleKitSchema } from "@terraloom/contracts";
import type { AssetManifest, BiomeRule, CatalogSnapshot, GeneratorSpec, JsonRecord, MaterialDef, StyleKit } from "@terraloom/contracts";
import { canonical } from "../executors/canonical";
import { summarizeIssues } from "../executors/core";
import { materialIssues } from "../executors/material";
import { MODULE_ROLES, biomeIssues, lightingIssues, styleKitIssues } from "../executors/rules";
import type { SecretGuard } from "../secrets";
import { PublisherError, compareText, sha256Hex, versionKey } from "./core";
import type { IndexRow } from "./db";
import type { MirroredMaterial, PublishedAsset } from "./state";
import { materialSourceSha256 } from "./textures";

export interface SnapshotInput {
  rows: readonly IndexRow[];
  /** Données des entrées autres que les assets. */
  data: ReadonlyMap<string, JsonRecord>;
  assets: Readonly<Record<string, PublishedAsset>>;
  materials: Readonly<Record<string, MirroredMaterial>>;
  /** Générateurs réellement présents dans le SDK (null : SDK non interrogé, ceux d'avant sont repris). */
  generators: readonly GeneratorSpec[] | null;
  previous: CatalogSnapshot | null;
  baseUrl: string;
  now: string;
  guard: SecretGuard;
}

export interface Withheld {
  key: string;
  reason: string;
}

export interface SnapshotResult {
  snapshot: CatalogSnapshot;
  /** Identifiants des lignes publiées par cet instantané. */
  includedRowIds: Set<string>;
  withheld: Withheld[];
  /** Références retirées d'entrées publiées. */
  pruned: Withheld[];
}

type Kind = IndexRow["kind"];

/** Lignes d'un genre, par identifiant, versions décroissantes. */
function bySlug(rows: readonly IndexRow[], kind: Kind): Map<string, IndexRow[]> {
  const out = new Map<string, IndexRow[]>();
  for (const r of rows) {
    if (r.kind !== kind) continue;
    const list = out.get(r.slug);
    if (list) list.push(r);
    else out.set(r.slug, [r]);
  }
  for (const list of out.values()) list.sort((a, b) => b.version - a.version);
  return new Map([...out.entries()].sort((a, b) => compareText(a[0], b[0])));
}

const slugs = (values: readonly string[]): values is string[] => values.every((v) => SlugSchema.safeParse(v).success);

export function assembleSnapshot(input: SnapshotInput): SnapshotResult {
  const includedRowIds = new Set<string>();
  const withheld: Withheld[] = [];
  const pruned: Withheld[] = [];
  const withhold = (row: IndexRow, reason: string) => withheld.push({ key: `${row.kind}:${versionKey(row.slug, row.version)}`, reason });

  /** Publie, pour chaque identifiant, la version la plus récente que `accept` ne refuse pas. */
  function select<T extends { id: string }>(kind: Kind, accept: (row: IndexRow) => { ok: true; value: T } | { ok: false; reason: string }): T[] {
    const out: T[] = [];
    for (const list of bySlug(input.rows, kind).values()) {
      for (const row of list) {
        const r = accept(row);
        if (!r.ok) {
          withhold(row, r.reason);
          continue;
        }
        const leak = input.guard.findLeak(r.value, row.slug);
        if (leak) {
          withhold(row, `contient ce qui ressemble à un secret (${leak.source}, ${leak.path})`);
          continue;
        }
        out.push(r.value);
        includedRowIds.add(row.id);
        break;
      }
    }
    return out;
  }

  /** Données d'une ligne au contrat, sous le bon identifiant. */
  function parsed<T extends { id: string }>(row: IndexRow, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: readonly { path: PropertyKey[]; message: string }[] } } }): { ok: true; value: T } | { ok: false; reason: string } {
    const data = input.data.get(row.id);
    if (!data) return { ok: false, reason: "données illisibles" };
    const r = schema.safeParse(data);
    if (!r.success) return { ok: false, reason: `hors contrat (${r.error.issues[0]?.path.map(String).join(".") ?? "?"} : ${r.error.issues[0]?.message ?? "?"})` };
    if (r.data.id !== row.slug) return { ok: false, reason: `porte l'identifiant « ${r.data.id} »` };
    return { ok: true, value: r.data };
  }

  // ---------- matériaux (avant les assets, qui les citent)
  const materials = select<MaterialDef>("material", (row) => {
    const r = parsed(row, MaterialDefSchema);
    if (!r.ok) return r;
    const issues = materialIssues(r.value);
    if (issues.length) return { ok: false, reason: summarizeIssues(issues) };
    const mirror = input.materials[versionKey(row.slug, row.version)];
    if (!mirror || mirror.sourceSha256 !== materialSourceSha256(r.value)) return { ok: true, value: r.value };
    return { ok: true, value: { ...r.value, maps: mirror.maps, resolutionPx: mirror.resolutionPx } };
  });
  const materialClass = new Map(materials.map((m) => [m.id, m.pbrClass]));

  // ---------- assets : seulement ceux que la porte G4 a reconstruits
  const assets = select<AssetManifest>("asset", (row) => {
    const published = input.assets[versionKey(row.slug, row.version)];
    if (!published) return { ok: false, reason: "en attente de reconstruction de confiance" };
    const m = published.manifest;
    return {
      ok: true,
      value: {
        ...m,
        // Un mainteneur peut corriger titre, tags et biomes dans la base sans reconstruire l'asset.
        title: row.title.length > 0 ? row.title.slice(0, 200) : m.title,
        tags: slugs(row.tags) ? [...row.tags] : m.tags,
        biomes: slugs(row.biomes) ? [...row.biomes] : m.biomes,
        materialSlots: m.materialSlots.map((s) => {
          const known = s.defaultMaterialId !== null && materialClass.get(s.defaultMaterialId) === s.pbrClass;
          return { ...s, defaultMaterialId: known ? s.defaultMaterialId : null };
        }),
      },
    };
  });
  const assetById = new Map(assets.map((a) => [a.id, a]));

  // ---------- biomes
  const biomes = select<BiomeRule>("biome_rule", (row) => {
    const r = parsed(row, BiomeRuleSchema);
    if (!r.ok) return r;
    const b = r.value;
    const lost: string[] = [];
    const terrainLayers = b.terrainLayers.filter((l) => {
      if (materialClass.has(l.materialId)) return true;
      lost.push(`matériau « ${l.materialId} »`);
      return false;
    });
    if (terrainLayers.length === 0) return { ok: false, reason: `aucun de ses matériaux n'est publié (${lost.join(", ")})` };
    const scatterLayers = b.scatterLayers
      .map((l) => {
        const assetIds = l.assetIds.filter((id) => {
          if (assetById.has(id)) return true;
          lost.push(`asset « ${id} »`);
          return false;
        });
        return { ...l, assetIds };
      })
      .filter((l, i) => {
        // Une couche qui ne désignait que des assets précis ne doit pas, vidée, en désigner d'autres.
        const before = b.scatterLayers[i] as BiomeRule["scatterLayers"][number];
        return !(before.assetIds.length > 0 && l.assetIds.length === 0 && l.assetTags.length === 0);
      });
    const value: BiomeRule = { ...b, terrainLayers, scatterLayers };
    const issues = biomeIssues(value, { materialIds: null, assetTags: null, assetIds: null });
    if (issues.length) return { ok: false, reason: summarizeIssues(issues) };
    if (lost.length) pruned.push({ key: `biome_rule:${versionKey(row.slug, row.version)}`, reason: `références non publiées retirées : ${lost.join(", ")}` });
    return { ok: true, value };
  });

  // ---------- kits architecturaux
  const styleKits = select<StyleKit>("style_kit", (row) => {
    const r = parsed(row, StyleKitSchema);
    if (!r.ok) return r;
    const k = r.value;
    const lost = new Set<string>();
    const keep = (ids: readonly string[]) =>
      ids.filter((id) => {
        if (assetById.has(id)) return true;
        lost.add(`asset « ${id} »`);
        return false;
      });
    const modules = { ...k.modules };
    for (const role of MODULE_ROLES) modules[role] = keep(k.modules[role]);
    const value: StyleKit = { ...k, modules, prefabs: keep(k.prefabs), props: keep(k.props) };
    const issues = styleKitIssues(value, assetById);
    if (issues.length) return { ok: false, reason: lost.size ? `${summarizeIssues(issues)} (non publiés : ${[...lost].join(", ")})` : summarizeIssues(issues) };
    if (lost.size) pruned.push({ key: `style_kit:${versionKey(row.slug, row.version)}`, reason: `références non publiées retirées : ${[...lost].join(", ")}` });
    return { ok: true, value };
  });

  // ---------- éclairages
  const lightingPresets = select("lighting_preset", (row) => {
    const r = parsed(row, LightingPresetSchema);
    if (!r.ok) return r;
    const issues = lightingIssues(r.value);
    return issues.length ? { ok: false, reason: summarizeIssues(issues) } : r;
  });

  // ---------- générateurs : la fiche du SDK fait foi, une fiche sans module n'est utilisable par personne
  const implemented = new Map((input.generators ?? input.previous?.generators ?? []).map((g) => [g.id, g]));
  for (const g of input.generators ?? []) {
    const known = implemented.get(g.id);
    if (known && g.version > known.version) implemented.set(g.id, g);
  }
  const generators = select<GeneratorSpec>("generator", (row) => {
    const spec = implemented.get(row.slug);
    if (!spec) return { ok: false, reason: "absent du SDK : un mainteneur doit l'inscrire au registre du blender-sdk" };
    const r = GeneratorSpecSchema.safeParse(spec);
    return r.success ? { ok: true, value: r.data } : { ok: false, reason: "fiche du SDK hors contrat" };
  });

  // Les blueprints de référence ne viennent pas de la base (CatalogKind gelé avec Supabase) : liste vide,
  // comptée dans l'empreinte comme le fait le chargeur de l'agent.
  const blueprints: CatalogSnapshot["blueprints"] = [];
  const content = { baseUrl: input.baseUrl, assets, materials, biomes, styleKits, lightingPresets, generators, blueprints };
  const version = `c${sha256Hex(canonical(content)).slice(0, 20)}`;
  const same = input.previous?.version === version;
  const snapshot = CatalogSnapshotSchema.safeParse({ version, generatedAt: same ? (input.previous as CatalogSnapshot).generatedAt : input.now, ...content });
  if (!snapshot.success) {
    const i = snapshot.error.issues[0];
    throw new PublisherError("guard", `instantané hors contrat : ${i?.path.map(String).join(".") ?? "?"} : ${i?.message ?? "?"}`);
  }
  return { snapshot: snapshot.data, includedRowIds, withheld, pruned };
}

// =====================================================================================
// Garde-fou contre un effondrement du catalogue
// =====================================================================================

const COLLECTIONS = ["assets", "materials", "biomes", "styleKits", "lightingPresets", "generators"] as const;
/** En dessous de cet effectif, une variation n'est pas significative. */
const SHRINK_MIN_COUNT = 8;
const SHRINK_MAX_LOSS = 0.5;

/** Collections qui perdraient plus de la moitié de leurs entrées : signe d'une panne, pas d'une décision. */
export function shrinkIssues(previous: CatalogSnapshot | null, next: CatalogSnapshot): string[] {
  if (!previous) return [];
  const out: string[] = [];
  for (const c of COLLECTIONS) {
    const before = previous[c].length;
    const after = next[c].length;
    if (before >= SHRINK_MIN_COUNT && after < before * (1 - SHRINK_MAX_LOSS)) out.push(`${c} : ${before} → ${after}`);
  }
  return out;
}

export function snapshotCounts(s: CatalogSnapshot): Record<(typeof COLLECTIONS)[number], number> {
  return Object.fromEntries(COLLECTIONS.map((c) => [c, s[c].length])) as Record<(typeof COLLECTIONS)[number], number>;
}
