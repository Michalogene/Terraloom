/**
 * `biome.author`, `stylekit.author`, `lighting.author` : règles écrites par l'IA du contributeur.
 *
 * Chaque règle a ses contrôles de plausibilité (`biomeIssues`, `styleKitIssues`, `lightingIssues`),
 * partagés avec la revue logique : l'auteur et le relecteur appliquent exactement les mêmes.
 */
import { AssetManifestSchema, BiomeRuleSchema, LightingPresetSchema, SlugSchema, StyleKitSchema, WeatherSchema, z } from "@terraloom/contracts";
import type { AssetManifest, BiomeRule, ContractIssue, LightingPreset, Range, StyleKit, Weather } from "@terraloom/contracts";
import { TaskDeclined, askStructured, checkSchema, clientReport, dataBlock, defineExecutor, issue, jsonSchemaOf, systemPrompt, withRetry } from "./core";
import type { CheckResult, ExecutorServices } from "./core";
import type { TaskExecutor } from "../loop";

/** Un `z.enum` garde le schéma compact ; au-delà, la liste est seulement donnée en données. */
const MAX_ENUM = 150;

/** Identifiant restreint à une liste (énumération si elle est courte). */
function oneOf(list: readonly string[]): z.ZodType<string> {
  return list.length > 0 && list.length <= MAX_ENUM ? (z.enum(list as [string, ...string[]]) as unknown as z.ZodType<string>) : SlugSchema;
}

const inside = (r: Range, lo: number, hi: number) => r[0] >= lo && r[1] <= hi;

// =====================================================================================
// Biomes
// =====================================================================================

export interface BiomeReferences {
  /** Matériaux utilisables ; null = non vérifié. */
  materialIds: ReadonlySet<string> | null;
  /** Tags d'assets utilisables ; null = non vérifié. */
  assetTags: ReadonlySet<string> | null;
  /** Assets existants (pour `assetIds`) ; null = non vérifié. */
  assetIds: ReadonlySet<string> | null;
}

/**
 * Densité maximale atteignable par un tirage de Poisson à l'espacement donné (individus / ha) :
 * ρ·r² ≈ 0,7 à saturation ; au-delà, la règle promet une densité que le solveur ne peut pas poser.
 */
export function maxDensityPerHa(minSpacingM: number): number {
  return 7_000 / (minSpacingM * minSpacingM);
}

/** Densité au-delà de laquelle une couche coûte trop d'instances (herbe comprise). */
const MAX_DENSITY_PER_HA = 20_000;

export function biomeIssues(b: BiomeRule, refs: BiomeReferences): ContractIssue[] {
  const out: ContractIssue[] = [];
  const add = (path: string, code: string, message: string) => out.push(issue(path, code, `${path} : ${message}`));
  if (!inside(b.climate.temperatureC, -60, 60)) add("item.climate.temperatureC", "biome.climate", "températures moyennes de −60 à 60 °C attendues.");
  if (!inside(b.climate.moisture, 0, 1)) add("item.climate.moisture", "biome.climate", "humidité de 0 à 1 attendue.");
  if (!inside(b.climate.altitudeM, -500, 9000)) add("item.climate.altitudeM", "biome.climate", "altitudes de −500 à 9000 m attendues.");
  for (const key of ["temperatureC", "moisture", "altitudeM"] as const) {
    const [lo, hi] = b.climate[key];
    if (lo === hi) add(`item.climate.${key}`, "biome.climate_empty", "l'intervalle est réduit à un point : donne une vraie plage.");
  }
  if (!b.terrainLayers.some((l) => l.role === "base")) add("item.terrainLayers", "biome.no_base", "une couche de rôle « base » est obligatoire.");
  b.terrainLayers.forEach((l, i) => {
    const p = `item.terrainLayers[${i}]`;
    if (refs.materialIds && !refs.materialIds.has(l.materialId)) add(`${p}.materialId`, "biome.unknown_material", `matériau inexistant « ${l.materialId} ».`);
    if (l.slopeDeg && !inside(l.slopeDeg, 0, 90)) add(`${p}.slopeDeg`, "biome.range", "pentes de 0 à 90° attendues.");
    if (l.weight > 10) add(`${p}.weight`, "biome.range", "poids relatif de 0 à 10 attendu.");
  });
  const ids = new Set<string>();
  b.scatterLayers.forEach((l, i) => {
    const p = `item.scatterLayers[${i}]`;
    if (ids.has(l.id)) add(`${p}.id`, "biome.duplicate_layer", `identifiant de couche en double « ${l.id} ».`);
    ids.add(l.id);
    if (l.assetTags.length === 0 && l.assetIds.length === 0) add(p, "biome.empty_selection", "une couche doit sélectionner des assets par assetTags (ou assetIds).");
    if (refs.assetTags) for (const t of l.assetTags) if (!refs.assetTags.has(t)) add(`${p}.assetTags`, "biome.unknown_tag", `tag inexistant « ${t} ».`);
    if (refs.assetIds) for (const id of l.assetIds) if (!refs.assetIds.has(id)) add(`${p}.assetIds`, "biome.unknown_asset", `asset inexistant « ${id} ».`);
    if (!inside(l.slopeDeg, 0, 90)) add(`${p}.slopeDeg`, "biome.range", "pentes de 0 à 90° attendues.");
    if (l.moisture && !inside(l.moisture, 0, 1)) add(`${p}.moisture`, "biome.range", "humidité de 0 à 1 attendue.");
    if (l.minSpacingM < 0.2 || l.minSpacingM > 200) add(`${p}.minSpacingM`, "biome.range", "espacement de 0,2 à 200 m attendu.");
    const cap = Math.min(MAX_DENSITY_PER_HA, maxDensityPerHa(l.minSpacingM));
    if (l.densityPerHa <= 0) add(`${p}.densityPerHa`, "biome.range", "densité strictement positive attendue.");
    else if (l.densityPerHa > cap) {
      add(`${p}.densityPerHa`, "biome.density", `${l.densityPerHa} individus/ha est impossible avec un espacement de ${l.minSpacingM} m (au plus ${Math.floor(cap)}).`);
    }
    for (const k of ["roadsM", "buildingsM", "waterM"] as const) if (l.avoid[k] > 200) add(`${p}.avoid.${k}`, "biome.range", "distance d'évitement de 0 à 200 m attendue.");
  });
  if (b.scatterLayers.length > 12) add("item.scatterLayers", "biome.too_many_layers", "12 couches de dispersion au plus.");
  if (b.ambience.fogDensityScale > 5) add("item.ambience.fogDensityScale", "biome.range", "facteur de brouillard de 0 à 5 attendu.");
  return out;
}

export function biomeExecutor(services: ExecutorServices): TaskExecutor {
  return defineExecutor("biome.author", services, async ({ payload, signal, log }) => {
    const index = await withRetry(services, signal, () => services.content.catalogIndex(["material", "asset"]));
    const existingMaterials = new Set(index.filter((r) => r.kind === "material").map((r) => r.slug));
    // La charge utile fait foi ; ses matériaux disparus du catalogue sont écartés.
    const materials = payload.availableMaterialIds.filter((id) => existingMaterials.has(id));
    if (materials.length === 0) throw new TaskDeclined("aucun des matériaux proposés n'existe dans le catalogue");
    const tags = [...new Set(payload.availableAssetTags)].sort();
    const refs: BiomeReferences = { materialIds: new Set(materials), assetTags: new Set(tags), assetIds: new Set() };
    const shape = BiomeRuleSchema.shape;
    // Le couvert de sol (contrats 2.2.0) n'est pas rédigé par cette tâche : il reste hors du schéma.
    const draft = BiomeRuleSchema.omit({ id: true, coverLayers: true }).extend({
      terrainLayers: z.array(shape.terrainLayers.element.extend({ materialId: oneOf(materials) })).min(1).max(4),
      scatterLayers: z.array(shape.scatterLayers.element.omit({ assetIds: true }).extend({ assetTags: z.array(oneOf(tags)).min(1) })).max(12),
    });
    const answer = await askStructured<BiomeRule>({
      services,
      signal,
      log,
      system: systemPrompt(services, "biome.author", [
        "climate : niche du diagramme de Whittaker — température moyenne annuelle (°C), humidité 0..1, altitude (m).",
        "terrainLayers : 1 à 4 couches de sol ; une de rôle « base » ; « slope » pour les pentes raides (slopeDeg), « peak » pour les hauteurs (altitudeM), « shore » et « wet » pour les sols humides, « path » pour la chaussée.",
        "scatterLayers : de la strate la plus haute (grands arbres, priority 100) à la plus basse (priority décroissante) ; assetTags est un ET logique : un asset doit porter TOUS les tags de la liste.",
        "densityPerHa = individus par hectare en conditions idéales ; minSpacingM = distance minimale entre deux individus ; avec un espacement s, la densité ne peut dépasser 7000 / s².",
        "Ordres de grandeur : futaie 100 à 400 arbres/ha, savane 10 à 50, buissons 50 à 400, rochers 5 à 80, herbe haute 500 à 4000.",
        "ambience.tint : RGB linéaire 0..1 ou null ; fogDensityScale 1 = neutre.",
      ]),
      user: [
        dataBlock("tache", { biomeId: payload.biomeId, description: payload.description }),
        dataBlock("materiaux", materials),
        dataBlock("tags", tags),
        "Écris la règle de ce biome.",
      ].join("\n\n"),
      schema: jsonSchemaOf(draft),
      schemaName: "biome_rule",
      check: (value): CheckResult<BiomeRule> => {
        const r = checkSchema(draft, value, "item");
        if (!r.ok) return r;
        const item = { id: payload.biomeId, ...r.value, scatterLayers: r.value.scatterLayers.map((l) => ({ ...l, assetIds: [] })) };
        const full = checkSchema(BiomeRuleSchema, item, "item");
        if (!full.ok) return full;
        const problems = biomeIssues(full.value, refs);
        return problems.length ? { ok: false, issues: problems } : { ok: true, value: full.value };
      },
    });
    return { result: { item: answer.value }, modelInfo: answer.modelInfo, clientReport: clientReport(services, answer) };
  });
}

// =====================================================================================
// Kits architecturaux
// =====================================================================================

export const MODULE_ROLES = ["wall", "door", "window", "corner", "roof", "foundation"] as const;
const PREFAB_CATEGORIES: ReadonlySet<string> = new Set(["building", "landmark"]);
const PROP_CATEGORIES: ReadonlySet<string> = new Set(["prop", "light_fixture", "infrastructure"]);

const widthOf = (a: AssetManifest) => a.bounds.max[0] - a.bounds.min[0];

/**
 * Contrôles d'un kit, aux tolérances du solveur (`analyzeKit` de world-solver : largeur d'un module
 * multiple du pas à un millième près). `assets` : manifestes des assets cités ; null = non vérifié.
 */
export function styleKitIssues(kit: StyleKit, assets: ReadonlyMap<string, AssetManifest> | null): ContractIssue[] {
  const out: ContractIssue[] = [];
  const add = (path: string, code: string, message: string) => out.push(issue(path, code, `${path} : ${message}`));
  const M = kit.moduleWidthM;
  if (M < 0.5 || M > 12) add("item.moduleWidthM", "kit.grid", "pas de grille de 0,5 à 12 m attendu.");
  if (kit.floorHeightM < 2 || kit.floorHeightM > 8) add("item.floorHeightM", "kit.floor_height", "hauteur d'étage de 2 à 8 m attendue.");
  const whole = (r: Range) => Number.isInteger(r[0]) && Number.isInteger(r[1]);
  if (!whole(kit.floors) || kit.floors[0] < 1 || kit.floors[1] > 30) add("item.floors", "kit.floors", "nombre entier d'étages, de 1 à 30.");
  kit.footprints.forEach((f, i) => {
    const p = `item.footprints[${i}]`;
    if (!whole(f.widthModules) || !whole(f.depthModules)) add(p, "kit.footprint", "dimensions en nombre ENTIER de modules.");
    const least = f.shape === "rect" ? 1 : 2;
    if (f.widthModules[0] < least || f.depthModules[0] < least) add(p, "kit.footprint", `une emprise « ${f.shape} » fait au moins ${least} module(s) de côté.`);
    if (f.widthModules[1] > 20 || f.depthModules[1] > 20) add(p, "kit.footprint", "20 modules de côté au plus.");
  });
  const { type, pitchDeg } = kit.roof;
  if (type === "flat" ? pitchDeg > 5 : pitchDeg < 3) add("item.roof.pitchDeg", "kit.roof", type === "flat" ? "un toit plat a une pente de 0 à 5°." : `un toit « ${type} » a une pente d'au moins 3°.`);

  const lists: Array<[string, readonly string[]]> = [...MODULE_ROLES.map((r): [string, readonly string[]] => [`modules.${r}`, kit.modules[r]]), ["prefabs", kit.prefabs], ["props", kit.props]];
  for (const [name, ids] of lists) {
    if (new Set(ids).size !== ids.length) add(`item.${name}`, "kit.duplicate", "identifiant en double dans la liste.");
    if (!assets) continue;
    for (const id of ids) {
      const a = assets.get(id);
      if (!a) {
        add(`item.${name}`, "kit.unknown_asset", `asset inexistant « ${id} ».`);
        continue;
      }
      if (name === "prefabs" && !PREFAB_CATEGORIES.has(a.category)) add("item.prefabs", "kit.category", `« ${id} » est de catégorie « ${a.category} » : un préfabriqué est un building ou un landmark.`);
      if (name === "props" && !PROP_CATEGORIES.has(a.category)) add("item.props", "kit.category", `« ${id} » est de catégorie « ${a.category} » : le mobilier est un prop, un light_fixture ou une infrastructure.`);
      if (name.startsWith("modules.")) {
        if (a.category !== "building_module") add(`item.${name}`, "kit.category", `« ${id} » est de catégorie « ${a.category} » : un module est un building_module.`);
        else if (name !== "modules.corner") {
          const w = widthOf(a);
          const u = Math.round(w / M);
          if (u < 1 || Math.abs(w - u * M) > 1e-3 * Math.max(1, M)) add(`item.${name}`, "kit.off_grid", `« ${id} » fait ${Math.round(w * 1000) / 1000} m de large, hors de la grille de ${M} m.`);
        }
      }
    }
  }
  const facade = kit.modules.wall.length + kit.modules.window.length;
  const assemblable = kit.modules.door.length > 0 && facade > 0;
  if (!assemblable && kit.prefabs.length === 0) add("item", "kit.unusable", "le kit ne peut rien bâtir : il faut au moins un préfabriqué, ou une porte et un mur (ou une fenêtre).");
  return out;
}

/** Manifestes des assets existants parmi `ids` (la version la plus récente de chacun). */
export async function loadAssets(services: ExecutorServices, signal: AbortSignal, ids: readonly string[]): Promise<Map<string, AssetManifest>> {
  const out = new Map<string, AssetManifest>();
  if (ids.length === 0) return out;
  // Lignes triées par version croissante : la dernière l'emporte.
  for (const row of await withRetry(services, signal, () => services.content.catalogItems("asset", ids))) {
    const parsed = AssetManifestSchema.safeParse(row.data);
    if (parsed.success) out.set(row.slug, parsed.data);
  }
  return out;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

/** Description compacte d'un asset pour le modèle. */
export function assetSummary(a: AssetManifest): Record<string, unknown> {
  return {
    id: a.id,
    titre: a.title,
    categorie: a.category,
    dimensionsM: [0, 1, 2].map((k) => round2((a.bounds.max[k] as number) - (a.bounds.min[k] as number))),
    styles: a.styleIds,
    tags: a.tags,
    sockets: [...new Set(a.sockets.map((s) => s.type))],
  };
}

export function styleKitExecutor(services: ExecutorServices): TaskExecutor {
  return defineExecutor("stylekit.author", services, async ({ payload, signal, log }) => {
    const assets = await loadAssets(services, signal, payload.availableAssetIds);
    if (assets.size === 0) throw new TaskDeclined("aucun des assets proposés n'existe dans le catalogue : un kit sans module ni préfabriqué ne peut rien bâtir");
    const of = (pred: (a: AssetManifest) => boolean) => [...assets.values()].filter(pred).map((a) => a.id).sort();
    const modules = of((a) => a.category === "building_module");
    const prefabs = of((a) => PREFAB_CATEGORIES.has(a.category));
    const props = of((a) => PROP_CATEGORIES.has(a.category));
    if (modules.length === 0 && prefabs.length === 0) throw new TaskDeclined("les assets proposés ne contiennent ni module architectural ni bâtiment");
    const list = (ids: readonly string[]) => (ids.length ? z.array(oneOf(ids)) : z.array(SlugSchema).max(0));
    const draft = StyleKitSchema.omit({ id: true }).extend({
      modules: z.object({ wall: list(modules), door: list(modules), window: list(modules), corner: list(modules), roof: list(modules), foundation: list(modules) }),
      prefabs: list(prefabs),
      props: list(props),
    });
    const answer = await askStructured<StyleKit>({
      services,
      signal,
      log,
      system: systemPrompt(services, "stylekit.author", [
        "moduleWidthM est le pas de la grille : la largeur (X) de chaque module mur, porte, fenêtre, toit et fondation doit en être un multiple EXACT ; n'utilise que les modules qui s'y prêtent.",
        "floors et les dimensions d'emprise sont des nombres entiers ; weight est la fréquence relative d'une emprise.",
        "Un rôle de module sans asset convenable reste vide : le solveur se rabat alors sur prefabs.",
        "props : mobilier cohérent avec le style ; biomes : biomes où ce style est plausible.",
      ]),
      user: [
        dataBlock("tache", { styleId: payload.styleId, description: payload.description }),
        dataBlock("assets", [...assets.keys()].sort().map((id) => assetSummary(assets.get(id) as AssetManifest))),
        "Écris le kit architectural de ce style.",
      ].join("\n\n"),
      schema: jsonSchemaOf(draft),
      schemaName: "style_kit",
      check: (value): CheckResult<StyleKit> => {
        const r = checkSchema(draft, value, "item");
        if (!r.ok) return r;
        const full = checkSchema(StyleKitSchema, { id: payload.styleId, ...r.value }, "item");
        if (!full.ok) return full;
        const problems = styleKitIssues(full.value, assets);
        return problems.length ? { ok: false, issues: problems } : { ok: true, value: full.value };
      },
    });
    return { result: { item: answer.value }, modelInfo: answer.modelInfo, clientReport: clientReport(services, answer) };
  });
}

// =====================================================================================
// Éclairages
// =====================================================================================

/** Plages plausibles par météo : turbidité atmosphérique et extinction du brouillard (1/m). */
export const WEATHER_LIMITS: Readonly<Record<Weather, { turbidity: Range; fogDensity: Range }>> = {
  clear: { turbidity: [2, 6], fogDensity: [0, 0.0015] },
  partly_cloudy: { turbidity: [2, 7], fogDensity: [0, 0.002] },
  overcast: { turbidity: [3, 10], fogDensity: [0.0002, 0.005] },
  fog: { turbidity: [4, 10], fogDensity: [0.002, 0.06] },
  rain: { turbidity: [3, 10], fogDensity: [0.0005, 0.01] },
  storm: { turbidity: [4, 10], fogDensity: [0.0005, 0.015] },
  snow: { turbidity: [2, 10], fogDensity: [0.0003, 0.03] },
};

export function lightingIssues(p: LightingPreset): ContractIssue[] {
  const out: ContractIssue[] = [];
  const add = (path: string, code: string, message: string) => out.push(issue(path, code, `${path} : ${message}`));
  const limits = WEATHER_LIMITS[p.weather];
  const [t0, t1] = limits.turbidity;
  if (p.turbidity < t0 || p.turbidity > t1) add("item.turbidity", "lighting.turbidity", `turbidité de ${t0} à ${t1} attendue par temps « ${p.weather} » (reçu : ${p.turbidity}).`);
  const [f0, f1] = limits.fogDensity;
  if (p.fogDensity < f0 || p.fogDensity > f1) {
    add("item.fogDensity", "lighting.fog", `extinction de ${f0} à ${f1} par mètre attendue par temps « ${p.weather} » (reçu : ${p.fogDensity} ; visibilité ≈ 3,9 / fogDensity).`);
  }
  if (Math.abs(p.exposureCompensationEv) > 3) add("item.exposureCompensationEv", "lighting.exposure", "compensation d'exposition de −3 à 3 EV attendue.");
  if (p.tint) {
    const hi = Math.max(...p.tint);
    const lo = Math.min(...p.tint);
    if (hi < 0.8) add("item.tint", "lighting.tint", "la teinte ne doit pas assombrir : sa plus grande composante vaut 0,8 à 1.");
    if (lo < 0.4) add("item.tint", "lighting.tint", "teinte trop saturée : chaque composante vaut au moins 0,4.");
  }
  return out;
}

export function lightingExecutor(services: ExecutorServices): TaskExecutor {
  return defineExecutor("lighting.author", services, async ({ payload, signal, log }) => {
    const draft = LightingPresetSchema.omit({ id: true });
    const answer = await askStructured<LightingPreset>({
      services,
      signal,
      log,
      system: systemPrompt(services, "lighting.author", [
        `Plages par météo (turbidité ; fogDensity en 1/m) : ${WeatherSchema.options.map((w) => `${w} ${WEATHER_LIMITS[w].turbidity.join("–")} ; ${WEATHER_LIMITS[w].fogDensity.join("–")}`).join(" | ")}.`,
        "Visibilité ≈ 3,9 / fogDensity mètres. timeOfDay : heure solaire locale (12 = midi).",
        "tint : teinte RGB linéaire légère (composantes 0,4 à 1, la plus grande 0,8 à 1) ou null ; exposureCompensationEv : −3 à 3.",
      ]),
      user: [dataBlock("tache", { presetId: payload.presetId, description: payload.description }), "Écris ce preset d'éclairage."].join("\n\n"),
      schema: jsonSchemaOf(draft),
      schemaName: "lighting_preset",
      check: (value): CheckResult<LightingPreset> => {
        const r = checkSchema(draft, value, "item");
        if (!r.ok) return r;
        const item: LightingPreset = { id: payload.presetId, ...r.value };
        const problems = lightingIssues(item);
        return problems.length ? { ok: false, issues: problems } : { ok: true, value: item };
      },
    });
    return { result: { item: answer.value }, modelInfo: answer.modelInfo, clientReport: clientReport(services, answer) };
  });
}
