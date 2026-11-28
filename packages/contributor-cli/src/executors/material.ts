/**
 * `material.define` : associer un jeu de textures CC0 à une classe PBR.
 *
 * Le modèle choisit un candidat réel (voir texture-sources.ts) et décrit le rendu de secours ;
 * l'adresse, la licence, la taille d'une répétition et la résolution viennent de la source.
 */
import { MaterialDefSchema, NATURAL_PBR_FAMILIES, z } from "@terraloom/contracts";
import type { ContractIssue, MaterialDef } from "@terraloom/contracts";
import { HexColorSchema, TaskDeclined, askStructured, checkSchema, clientReport, dataBlock, defineExecutor, hexToLinear, issue, jsonSchemaOf, slugOf, systemPrompt, withRetry } from "./core";
import type { CheckResult, ExecutorServices } from "./core";
import { TextureSourceError, normalizeKeywords } from "./texture-sources";
import type { TextureCandidate, TextureProvider } from "./texture-sources";
import { sumModelInfo } from "../providers";
import type { TaskExecutor } from "../loop";

const MAX_CANDIDATES = 40;
/** Clé de choix d'un matériau sans texture (fournisseur « procedural »). */
const PROCEDURAL = "procedural";

const KeywordsSchema = z.object({ keywords: z.array(z.string().min(3).max(30)).min(1).max(8) });

const DraftSchema = z.object({
  /** Clé d'un candidat, ou « procedural ». */
  choice: z.string().min(1),
  title: z.string().min(3).max(80),
  /** Suffixe ASCII de l'identifiant, ex. « meadow », « oak_aged ». */
  variant: z.string().min(2).max(40),
  tilingM: z.number().min(0.1).max(50),
  fallback: z.object({
    baseColorSrgb: HexColorSchema,
    roughness: z.number().min(0).max(1),
    metallic: z.number().min(0).max(1),
  }),
});

/** Règles de plausibilité d'un matériau (aussi utilisées par la revue logique). */
export function materialIssues(m: MaterialDef): ContractIssue[] {
  const out: ContractIssue[] = [];
  const family = m.pbrClass.split(".")[0] as string;
  const metallic = m.fallback.metallic;
  if (family === "metal" && metallic < 0.5) out.push(issue("item.fallback.metallic", "material.metallic", `item.fallback.metallic : un métal nu vaut 0,5 à 1 (reçu : ${metallic}).`));
  if (family !== "metal" && metallic > 0.1) out.push(issue("item.fallback.metallic", "material.metallic", `item.fallback.metallic : une matière non métallique vaut 0 (reçu : ${metallic}).`));
  const lum = Math.max(...m.fallback.baseColor);
  if (metallic < 0.5 && (lum < 0.01 || Math.min(...m.fallback.baseColor) > 0.9)) {
    out.push(issue("item.fallback.baseColor", "material.albedo", "item.fallback.baseColor : albédo hors du domaine physique (ni noir absolu ni blanc absolu)."));
  }
  if (m.tilingM < 0.1 || m.tilingM > 50) out.push(issue("item.tilingM", "material.tiling", `item.tilingM : taille réelle d'une répétition de 0,1 à 50 m attendue (reçu : ${m.tilingM}).`));
  const { provider, url, license } = m.source;
  if (provider === "polyhaven" || provider === "ambientcg") {
    if (license !== "CC0-1.0") out.push(issue("item.source.license", "material.license", "item.source.license : Poly Haven et ambientCG publient en CC0-1.0."));
    const host = provider === "polyhaven" ? "polyhaven.com" : "ambientcg.com";
    if (!url || !url.startsWith(`https://${host}/`)) out.push(issue("item.source.url", "material.url", `item.source.url : fiche https://${host}/… attendue.`));
  }
  for (const [name, uri] of Object.entries(m.maps)) {
    if (uri !== null && /^[a-z][a-z0-9+.-]*:/i.test(uri) && !/^https:\/\/(?:dl\.polyhaven\.org|ambientcg\.com)\//.test(uri)) {
      out.push(issue(`item.maps.${name}`, "material.map_url", `item.maps.${name} : adresse hors des sources autorisées.`));
    }
  }
  // Surfaces naturelles : des scans, jamais une texture procédurale (ARCHITECTURE.md §2.4). Un matériau
  // sans aucune carte (couleur de secours seule) reste admis.
  const textured = Object.values(m.maps).some((uri) => uri !== null);
  if ((NATURAL_PBR_FAMILIES as readonly string[]).includes(family) && provider === "procedural" && textured) {
    out.push(issue("item.source.provider", "material.procedural_natural", `item.source.provider : une surface naturelle (${family}.*) se texture par un scan CC0, jamais par une texture procédurale.`));
  }
  // Versions complètes (contrats 2.1.0) : toujours un aperçu à côté, et les mêmes sources autorisées.
  for (const [name, entry] of Object.entries(m.files ?? {})) {
    if (!entry) continue;
    if (m.maps[name as keyof MaterialDef["maps"]] === null) {
      out.push(issue(`item.files.${name}`, "material.files_without_preview", `item.files.${name} : une carte complète exige son aperçu dans item.maps.${name}.`));
    }
    for (const f of entry.full) {
      if (!/^https:\/\/dl\.polyhaven\.org\//.test(f.uri)) out.push(issue(`item.files.${name}`, "material.map_url", `item.files.${name} : adresse hors des sources autorisées (${f.uri}).`));
    }
  }
  return out;
}

export function materialExecutor(services: ExecutorServices): TaskExecutor {
  return defineExecutor("material.define", services, async ({ payload, signal, log }) => {
    const providers = payload.providers.filter((p): p is TextureProvider => p !== "procedural");
    const procedural = payload.providers.includes("procedural");
    const existing = await withRetry(services, signal, () => services.content.catalogIndex(["material"]));
    const taken = new Set(existing.map((r) => r.slug));
    /** Textures déjà référencées pour cette classe : une même texture deux fois serait redondante. */
    const usedSources = new Set<string>();
    const sameClass = existing.filter((r) => r.category === payload.pbrClass).map((r) => r.slug);
    for (const row of await withRetry(services, signal, () => services.content.catalogItems("material", sameClass))) {
      const m = MaterialDefSchema.safeParse(row.data);
      if (m.success && m.data.source.url) usedSources.add(m.data.source.url);
    }

    const base = systemPrompt(services, "material.define", [
      "Choisis la texture qui correspond le mieux à la description et à la classe PBR ; ne choisis jamais une texture hors de la liste.",
      "À pertinence comparable, préfère un candidat aux cartes « directes » : celles d'une « archive » ne seront pas liées au matériau.",
      "La couleur de secours est la couleur moyenne de la matière, en sRGB « #rrggbb ». Métal : metallic 1 ; toute autre matière : metallic 0.",
    ]);
    const user = dataBlock("tache", { pbrClass: payload.pbrClass, description: payload.description, providers: payload.providers });

    const find = async (words: readonly string[]): Promise<TextureCandidate[]> => {
      if (providers.length === 0) return [];
      try {
        const found = await services.textures.search(words, providers, MAX_CANDIDATES + usedSources.size, signal);
        return found.filter((c) => !usedSources.has(c.url)).slice(0, MAX_CANDIDATES);
      } catch (e) {
        if (e instanceof TextureSourceError) throw new TaskDeclined(`source de textures indisponible : ${e.message}`);
        throw e;
      }
    };
    const classWords = normalizeKeywords(payload.pbrClass.split(/[._-]/));
    // La classe PBR suffit souvent ; la description française est traduite en mots-clés par le modèle
    // quand elle précise la variété, ou quand la classe seule ne donne presque rien.
    let keywordInfo: Awaited<ReturnType<typeof askStructured<string[]>>> | null = null;
    let candidates: TextureCandidate[] = [];
    if (providers.length > 0) {
      keywordInfo = await askStructured<string[]>({
        services,
        signal,
        log,
        system: base,
        user: `${user}\n\nDonne 2 à 8 mots-clés ANGLAIS (un mot chacun) pour chercher cette texture sur Poly Haven et ambientCG, du plus au moins important.`,
        schema: jsonSchemaOf(KeywordsSchema),
        schemaName: "texture_keywords",
        check: (value) => {
          const r = checkSchema(KeywordsSchema, value, "reponse");
          if (!r.ok) return r;
          const words = normalizeKeywords(r.value.keywords);
          return words.length ? { ok: true, value: words } : { ok: false, issues: [issue("keywords", "keywords.empty", "keywords : mots anglais de trois lettres ou plus attendus.")] };
        },
      });
      candidates = await find(normalizeKeywords([...keywordInfo.value, ...classWords]));
    }
    if (candidates.length === 0 && !procedural) throw new TaskDeclined(`aucune texture libre trouvée pour « ${payload.pbrClass} »`);
    log(`${candidates.length} texture(s) candidate(s)`);

    const byKey = new Map(candidates.map((c) => [c.key, c]));
    const choices = [...byKey.keys(), ...(procedural ? [PROCEDURAL] : [])];
    const schema = DraftSchema.extend({ choice: z.enum(choices as [string, ...string[]]) });
    const answer = await askStructured<MaterialDef>({
      services,
      signal,
      log,
      system: base,
      user: [
        user,
        dataBlock(
          "candidats",
          candidates.map((c) => ({ choice: c.key, titre: c.title, motsCles: c.tags, tailleReelleM: c.sizeM, cartes: c.provider === "polyhaven" ? "directes" : "archive" })),
        ),
        procedural ? `« ${PROCEDURAL} » : matériau sans texture, à ne choisir que si aucun candidat ne convient.` : "",
        "Choisis un candidat et décris le matériau.",
      ]
        .filter(Boolean)
        .join("\n\n"),
      schema: jsonSchemaOf(schema),
      schemaName: "material",
      check: async (value): Promise<CheckResult<MaterialDef>> => {
        const r = checkSchema(schema, value, "reponse");
        if (!r.ok) return r;
        const draft = r.value;
        const candidate = byKey.get(draft.choice) ?? null;
        const variant = slugOf(draft.variant, 40);
        if (variant.length < 2) return { ok: false, issues: [issue("variant", "material.variant", "variant : suffixe ASCII de deux caractères ou plus attendu.")] };
        let id = `${payload.pbrClass}.${variant}`;
        if (taken.has(id) && candidate) id = `${payload.pbrClass}.${variant}_${slugOf(candidate.id, 30)}`;
        if (id.length > 96 || taken.has(id)) {
          return { ok: false, issues: [issue("variant", "material.duplicate", `variant : l'identifiant « ${id} » est déjà pris ou trop long ; choisis un autre suffixe.`)] };
        }
        let texture = { maps: { baseColor: null, normal: null, orm: null, height: null, emissive: null } as MaterialDef["maps"], resolutionPx: 1024 };
        if (candidate) {
          let resolved: Awaited<ReturnType<typeof services.textures.resolve>>;
          try {
            resolved = await services.textures.resolve(candidate, signal);
          } catch (e) {
            if (e instanceof TextureSourceError) throw new TaskDeclined(`source de textures indisponible : ${e.message}`);
            throw e;
          }
          if (!resolved) return { ok: false, issues: [issue("choice", "material.unresolved", `choice : « ${draft.choice} » n'a pas de cartes utilisables ; choisis un autre candidat.`)] };
          texture = resolved;
        }
        const item: MaterialDef = {
          id,
          title: draft.title,
          pbrClass: payload.pbrClass,
          maps: texture.maps,
          tilingM: candidate?.sizeM ?? draft.tilingM,
          // Le feuillage est fait de cartes à découpe alpha, vues des deux côtés.
          alphaMode: payload.pbrClass.startsWith("foliage.") ? "mask" : "opaque",
          alphaCutoff: 0.5,
          doubleSided: payload.pbrClass.startsWith("foliage."),
          translucency: payload.pbrClass.startsWith("foliage.") ? 0.35 : 0,
          fallback: { baseColor: hexToLinear(draft.fallback.baseColorSrgb), roughness: draft.fallback.roughness, metallic: draft.fallback.metallic },
          resolutionPx: texture.resolutionPx,
          source: { provider: candidate?.provider ?? "procedural", url: candidate?.url ?? null, license: "CC0-1.0" },
        };
        const full = checkSchema(MaterialDefSchema, item, "item");
        if (!full.ok) return full;
        const problems = materialIssues(full.value);
        return problems.length ? { ok: false, issues: problems } : { ok: true, value: full.value };
      },
    });
    return {
      result: { item: answer.value },
      modelInfo: keywordInfo ? sumModelInfo(keywordInfo.modelInfo, answer.modelInfo) : answer.modelInfo,
      clientReport: clientReport(services, answer),
    };
  });
}
