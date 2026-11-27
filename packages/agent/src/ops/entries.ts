/**
 * Vue uniforme du catalogue pour l'agent : `facts` = ids, énumérations et nombres validés par les contrats ;
 * `untrusted` = textes libres, nettoyés et bornés (text.ts).
 */
import type { AssetManifest, BiomeRule, CatalogKind, CatalogSnapshot, GeneratorSpec, LightingPreset, MaterialDef, StyleKit } from "@terraloom/contracts";
import { TEXT_LIMITS, safeJson, safeText } from "../text";

export const KINDS = ["asset", "material", "biome_rule", "style_kit", "lighting_preset", "generator"] as const satisfies readonly CatalogKind[];

export type Entry =
  | { kind: "asset"; value: AssetManifest }
  | { kind: "material"; value: MaterialDef }
  | { kind: "biome_rule"; value: BiomeRule }
  | { kind: "style_kit"; value: StyleKit }
  | { kind: "lighting_preset"; value: LightingPreset }
  | { kind: "generator"; value: GeneratorSpec };

export function entriesOf(catalog: CatalogSnapshot): Entry[] {
  return [
    ...catalog.assets.map((value): Entry => ({ kind: "asset", value })),
    ...catalog.materials.map((value): Entry => ({ kind: "material", value })),
    ...catalog.biomes.map((value): Entry => ({ kind: "biome_rule", value })),
    ...catalog.styleKits.map((value): Entry => ({ kind: "style_kit", value })),
    ...catalog.lightingPresets.map((value): Entry => ({ kind: "lighting_preset", value })),
    ...catalog.generators.map((value): Entry => ({ kind: "generator", value })),
  ];
}

const round = (n: number): number => Math.round(n * 1000) / 1000;
const MAX_LIST = 40;
const list = (ids: readonly string[]): string[] => ids.slice(0, MAX_LIST);

export function sizeOf(a: AssetManifest): [number, number, number] {
  const { min, max } = a.bounds;
  return [round(max[0] - min[0]), round(max[1] - min[1]), round(max[2] - min[2])];
}

const hasTextures = (m: MaterialDef): boolean => Object.values(m.maps).some((v) => v !== null);

/** Faits courts, pour une liste de résultats. */
export function summaryFacts(e: Entry): Record<string, unknown> {
  switch (e.kind) {
    case "asset":
      return { category: e.value.category, tags: list(e.value.tags), biomes: list(e.value.biomes), styles: list(e.value.styleIds), sizeM: sizeOf(e.value), hasMesh: e.value.lods.length > 0 };
    case "material":
      return { pbrClass: e.value.pbrClass, hasTextures: hasTextures(e.value), tilingM: e.value.tilingM };
    case "biome_rule":
      return { temperatureC: e.value.climate.temperatureC, moisture: e.value.climate.moisture, altitudeM: e.value.climate.altitudeM };
    case "style_kit":
      return { floors: e.value.floors, roof: e.value.roof.type, biomes: list(e.value.biomes), prefabs: e.value.prefabs.length };
    case "lighting_preset":
      return { timeOfDay: e.value.timeOfDay, weather: e.value.weather };
    case "generator":
      return { version: e.value.version, category: e.value.category };
  }
}

/** Fiche complète : faits détaillés, sans texte libre. */
export function detailFacts(e: Entry): Record<string, unknown> {
  const base = summaryFacts(e);
  switch (e.kind) {
    case "asset": {
      const a = e.value;
      return {
        ...base,
        version: a.version,
        license: a.license,
        bounds: a.bounds,
        lods: a.lods.map((l) => ({ level: l.level, triangles: l.triangles, minScreenHeight: l.minScreenHeight, bytes: l.bytes })),
        collision: a.collision.type,
        materialSlots: a.materialSlots,
        placement: a.placement,
        sockets: a.sockets.slice(0, MAX_LIST).map((s) => ({ id: s.id, type: s.type, role: s.role })),
        castShadows: a.castShadows,
        recipe: a.recipe ? { generatorId: a.recipe.generatorId, generatorVersion: a.recipe.generatorVersion } : null,
      };
    }
    case "material": {
      const m = e.value;
      return {
        ...base,
        resolutionPx: m.resolutionPx,
        maps: Object.fromEntries(Object.entries(m.maps).map(([k, v]) => [k, v !== null])),
        fallback: m.fallback,
        source: { provider: m.source.provider, license: m.source.license },
      };
    }
    case "biome_rule": {
      const b = e.value;
      return {
        ...base,
        terrainLayers: b.terrainLayers,
        scatterLayers: b.scatterLayers.slice(0, MAX_LIST).map((l) => ({ id: l.id, assetTags: list(l.assetTags), assetIds: list(l.assetIds), densityPerHa: l.densityPerHa, minSpacingM: l.minSpacingM, clustering: l.clustering })),
        ambience: b.ambience,
      };
    }
    case "style_kit": {
      const k = e.value;
      return {
        ...base,
        moduleWidthM: k.moduleWidthM,
        floorHeightM: k.floorHeightM,
        footprints: k.footprints.slice(0, MAX_LIST),
        roof: k.roof,
        modules: Object.fromEntries(Object.entries(k.modules).map(([role, ids]) => [role, list(ids)])),
        prefabs: list(k.prefabs),
        props: list(k.props),
      };
    }
    case "lighting_preset": {
      const p = e.value;
      return { ...base, turbidity: p.turbidity, fogDensity: p.fogDensity, exposureCompensationEv: p.exposureCompensationEv, tint: p.tint };
    }
    case "generator":
      return { ...base, determinism: e.value.determinism };
  }
}

/** Textes libres d'une entrée, à présenter comme des données. */
export function untrustedText(e: Entry, detailed: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = { title: safeText(e.value.title, TEXT_LIMITS.title) };
  if (!detailed) return out;
  if ("description" in e.value) out.description = safeText(e.value.description, TEXT_LIMITS.description);
  if (e.kind === "asset") {
    if (e.value.author) out.author = safeText(e.value.author, TEXT_LIMITS.author);
    const payloads = e.value.sockets.filter((s) => s.payload !== null).slice(0, MAX_LIST);
    if (payloads.length > 0) out.socketPayloads = safeJson(Object.fromEntries(payloads.map((s) => [s.id, s.payload])));
    if (e.value.recipe) out.recipeParams = safeJson(e.value.recipe.params);
  }
  if (e.kind === "generator") out.paramsSchema = safeJson(e.value.paramsSchema);
  return out;
}

/** Texte dans lequel la recherche compare les mots demandés (jamais renvoyé). */
export function searchText(e: Entry): string {
  const v = e.value;
  const parts = [e.kind, v.id, v.title];
  if ("description" in v) parts.push(v.description.slice(0, 2000));
  if (e.kind === "asset") parts.push(e.value.category, ...e.value.tags, ...e.value.biomes, ...e.value.styleIds);
  if (e.kind === "material") parts.push(e.value.pbrClass);
  if (e.kind === "style_kit") parts.push(...e.value.biomes);
  if (e.kind === "lighting_preset") parts.push(e.value.weather);
  return parts.join(" ");
}
