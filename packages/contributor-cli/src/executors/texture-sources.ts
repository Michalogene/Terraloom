/**
 * Sources de textures PBR libres (CC0) : Poly Haven et ambientCG.
 *
 * Le modèle d'IA n'écrit jamais d'adresse : il CHOISIT un candidat renvoyé par les API publiques
 * de ces sites, et le CLI recopie l'adresse, la taille réelle et la résolution annoncées par la
 * source. Formes des réponses relevées sur les API le 2026-11-25 :
 *  - Poly Haven : `GET api.polyhaven.com/assets?t=textures` (dimensions en millimètres) puis
 *    `GET /files/<id>` ; la carte `arm` est exactement l'ORM des contrats (R occlusion, G rugosité,
 *    B métal), `nor_gl` la normale OpenGL, `Diffuse` la couleur sRGB ;
 *  - ambientCG : `GET ambientcg.com/api/v2/full_json` (dimensions en centimètres) ; les cartes ne
 *    sont distribuées qu'en archive ZIP, donc `maps` reste vide et `source.url` désigne la fiche.
 * Les requêtes ne portent aucune donnée du contributeur (agent utilisateur générique).
 */
import { z } from "@terraloom/contracts";
import type { FetchLike } from "../supabase";

export type TextureProvider = "polyhaven" | "ambientcg";

export interface TextureCandidate {
  /** Clé donnée au modèle : « polyhaven:aerial_grass_rock ». */
  key: string;
  provider: TextureProvider;
  id: string;
  title: string;
  /** Mots-clés de la source (en anglais). */
  tags: string[];
  /** Taille réelle d'une répétition, en mètres ; null si la source ne la donne pas. */
  sizeM: number | null;
  /** Fiche de la texture chez la source. */
  url: string;
  popularity: number;
}

export interface TextureMaps {
  baseColor: string | null;
  normal: string | null;
  orm: string | null;
  height: string | null;
  emissive: string | null;
}

export interface ResolvedTexture {
  maps: TextureMaps;
  resolutionPx: number;
}

export interface TextureSources {
  /** Candidats les plus pertinents pour des mots-clés anglais, du meilleur au moins bon. */
  search(keywords: readonly string[], providers: readonly TextureProvider[], limit: number, signal: AbortSignal): Promise<TextureCandidate[]>;
  /** Cartes et résolution d'un candidat ; null si la source ne le décrit pas correctement. */
  resolve(candidate: TextureCandidate, signal: AbortSignal): Promise<ResolvedTexture | null>;
}

export class TextureSourceError extends Error {
  override readonly name = "TextureSourceError";
}

const USER_AGENT = "terraloom-contributor-cli";
const TIMEOUT_MS = 60_000;
/** Taille maximale d'une réponse (l'inventaire de Poly Haven pèse ≈ 0,9 Mo). */
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

const PolyHavenAssetsSchema = z.record(
  z.string(),
  z.looseObject({
    name: z.string(),
    categories: z.array(z.string()).default([]),
    tags: z.array(z.string()).default([]),
    /** Taille réelle en millimètres. */
    dimensions: z.array(z.number()).optional(),
    download_count: z.number().default(0),
  }),
);

const PolyHavenFileSchema = z.looseObject({ url: z.string() });
const PolyHavenMapSchema = z.record(z.string(), z.record(z.string(), z.unknown()));

const AmbientCgSchema = z.looseObject({
  foundAssets: z.array(
    z.looseObject({
      assetId: z.string().regex(/^[A-Za-z0-9_-]+$/),
      displayName: z.string().default(""),
      displayCategory: z.string().nullish(),
      tags: z.array(z.string()).default([]),
      /** Taille réelle en centimètres (0 si inconnue). */
      dimensionX: z.number().nullish(),
      downloadCount: z.number().default(0),
    }),
  ),
});

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

/** Mots-clés normalisés, sans doublon, sans mots vides. */
export function normalizeKeywords(words: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of words) {
    for (const w of raw.toLowerCase().split(/[^a-z0-9]+/)) if (w.length >= 3 && !out.includes(w)) out.push(w);
  }
  return out;
}

/** Nombre de mots-clés trouvés ; un mot présent dans le nom compte double, le pluriel est toléré. */
export function relevance(candidate: Pick<TextureCandidate, "title" | "tags">, keywords: readonly string[]): number {
  const forms = (w: string) => (w.endsWith("s") ? [w, w.slice(0, -1)] : [w, `${w}s`]);
  const title = new Set(normalizeKeywords([candidate.title]));
  const tags = new Set(normalizeKeywords(candidate.tags));
  let score = 0;
  for (const k of keywords) {
    const f = forms(k);
    if (f.some((x) => title.has(x))) score += 2;
    else if (f.some((x) => tags.has(x))) score += 1;
  }
  return score;
}

/** Nettoie une chaîne de la source avant de la montrer ou de la stocker. */
const clean = (text: string, max: number) => text.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

export function createTextureSources(options: { fetch?: FetchLike } = {}): TextureSources {
  const doFetch = options.fetch ?? globalThis.fetch;
  let polyHaven: Promise<TextureCandidate[]> | null = null;

  async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
    const host = new URL(url).host;
    let response: Response;
    let text: string;
    try {
      response = await doFetch(url, {
        headers: { accept: "application/json", "user-agent": USER_AGENT },
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      });
      text = await response.text();
    } catch (e) {
      signal.throwIfAborted();
      throw new TextureSourceError(`${host} injoignable : ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!response.ok) throw new TextureSourceError(`${host} : HTTP ${response.status}`);
    if (text.length > MAX_RESPONSE_BYTES) throw new TextureSourceError(`${host} : réponse trop volumineuse`);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new TextureSourceError(`${host} : réponse qui n'est pas du JSON`);
    }
  }

  async function loadPolyHaven(signal: AbortSignal): Promise<TextureCandidate[]> {
    const parsed = PolyHavenAssetsSchema.safeParse(await getJson("https://api.polyhaven.com/assets?t=textures", signal));
    if (!parsed.success) throw new TextureSourceError("api.polyhaven.com : inventaire de forme inattendue");
    const out: TextureCandidate[] = [];
    for (const id of Object.keys(parsed.data).sort()) {
      if (!/^[a-z0-9_]+$/i.test(id)) continue;
      const a = parsed.data[id] as z.infer<typeof PolyHavenAssetsSchema>[string];
      const mm = a.dimensions?.[0];
      out.push({
        key: `polyhaven:${id}`,
        provider: "polyhaven",
        id,
        title: clean(a.name, 80),
        tags: [...new Set([...a.categories, ...a.tags])].slice(0, 16).map((t) => clean(t, 40)),
        sizeM: mm !== undefined && mm > 0 ? round(mm / 1000) : null,
        url: `https://polyhaven.com/a/${id}`,
        popularity: a.download_count,
      });
    }
    return out;
  }

  function polyHavenList(signal: AbortSignal): Promise<TextureCandidate[]> {
    if (!polyHaven) {
      const pending = loadPolyHaven(signal);
      // Un échec n'est pas mis en cache.
      pending.catch(() => {
        if (polyHaven === pending) polyHaven = null;
      });
      polyHaven = pending;
    }
    return polyHaven;
  }

  async function searchAmbientCg(keywords: readonly string[], signal: AbortSignal): Promise<TextureCandidate[]> {
    const found = new Map<string, TextureCandidate>();
    // La recherche d'ambientCG est une conjonction : un appel par mot, les plus parlants d'abord.
    for (const word of keywords.slice(0, 4)) {
      const params = new URLSearchParams({ type: "Material", q: word, sort: "Popular", limit: "40", include: "dimensionsData,tagData,displayData,statisticsData" });
      const parsed = AmbientCgSchema.safeParse(await getJson(`https://ambientcg.com/api/v2/full_json?${params.toString()}`, signal));
      if (!parsed.success) throw new TextureSourceError("ambientcg.com : réponse de forme inattendue");
      for (const a of parsed.data.foundAssets) {
        if (found.has(a.assetId)) continue;
        found.set(a.assetId, {
          key: `ambientcg:${a.assetId}`,
          provider: "ambientcg",
          id: a.assetId,
          title: clean(a.displayName || a.assetId, 80),
          tags: [...new Set([...(a.displayCategory ? [a.displayCategory] : []), ...a.tags])].slice(0, 16).map((t) => clean(t, 40)),
          sizeM: a.dimensionX && a.dimensionX > 0 ? round(a.dimensionX / 100) : null,
          url: `https://ambientcg.com/a/${a.assetId}`,
          popularity: a.downloadCount,
        });
      }
    }
    return [...found.values()];
  }

  /** Adresse d'une carte de Poly Haven, seulement si elle vient bien de son serveur de fichiers. */
  function mapUrl(files: Record<string, unknown>, map: string, resolution: string): string | null {
    const entry = PolyHavenMapSchema.safeParse(files[map]);
    if (!entry.success) return null;
    const formats = entry.data[resolution];
    if (!formats) return null;
    for (const format of ["jpg", "png"]) {
      const file = PolyHavenFileSchema.safeParse(formats[format]);
      if (file.success && /^https:\/\/dl\.polyhaven\.org\/[A-Za-z0-9/_.-]+$/.test(file.data.url) && !file.data.url.includes("..")) return file.data.url;
    }
    return null;
  }

  return {
    async search(keywords, providers, limit, signal) {
      const words = normalizeKeywords(keywords);
      if (words.length === 0) return [];
      const pools: TextureCandidate[] = [];
      if (providers.includes("polyhaven")) pools.push(...(await polyHavenList(signal)));
      if (providers.includes("ambientcg")) pools.push(...(await searchAmbientCg(words, signal)));
      return pools
        .map((c) => ({ c, score: relevance(c, words) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || b.c.popularity - a.c.popularity || (a.c.key < b.c.key ? -1 : 1))
        .slice(0, limit)
        .map((x) => x.c);
    },
    async resolve(candidate, signal) {
      if (candidate.provider === "ambientcg") {
        return { maps: { baseColor: null, normal: null, orm: null, height: null, emissive: null }, resolutionPx: 2048 };
      }
      const raw = await getJson(`https://api.polyhaven.com/files/${encodeURIComponent(candidate.id)}`, signal);
      const files = z.record(z.string(), z.unknown()).safeParse(raw);
      if (!files.success) return null;
      for (const [resolution, px] of [
        ["2k", 2048],
        ["1k", 1024],
      ] as const) {
        const baseColor = mapUrl(files.data, "Diffuse", resolution);
        if (!baseColor) continue;
        return {
          maps: {
            baseColor,
            normal: mapUrl(files.data, "nor_gl", resolution),
            orm: mapUrl(files.data, "arm", resolution),
            height: mapUrl(files.data, "Displacement", resolution),
            emissive: mapUrl(files.data, "Emission", resolution),
          },
          resolutionPx: px,
        };
      }
      return null;
    },
  };
}
