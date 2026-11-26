/**
 * Lecture d'un instantané de catalogue : chaque entrée est validée par son contrat ; une entrée invalide
 * ou en double est écartée et consignée, une enveloppe illisible est refusée. Pur, sans E/S.
 */
import {
  AssetManifestSchema,
  BiomeRuleSchema,
  GeneratorSpecSchema,
  LightingPresetSchema,
  MaterialDefSchema,
  ReferenceBlueprintSchema,
  SlugSchema,
  StyleKitSchema,
  lodChainIssues,
  type CatalogSnapshot,
} from "@terraloom/contracts";
import { canonicalJson } from "@terraloom/world-solver";
import { TerraloomError } from "../errors";
import { sha256 } from "../io/http";

export interface DroppedEntry {
  collection: string;
  index: number;
  /** Identifiant si c'est un slug valide, sinon null : jamais de texte libre. */
  id: string | null;
  reason: "invalid" | "duplicate" | "not_a_list";
  /** Champ fautif (chemin dans l'entrée). */
  path: string | null;
}

interface EntrySchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: { issues: ReadonlyArray<{ path: PropertyKey[] }> } };
}

const COLLECTIONS = ["assets", "materials", "biomes", "styleKits", "lightingPresets", "generators", "blueprints"] as const;
/** Une version sert de nom de fichier (`<version>.json`) et figure dans toutes les réponses. */
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const FIELD = /^[A-Za-z0-9_.]{1,80}$/;

/** Décode et vérifie l'enveloppe d'un instantané (`catalog.invalid` sinon). */
export function decodeSnapshot(bytes: Uint8Array): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (cause) {
    throw new TerraloomError("catalog.invalid", "l'instantané du catalogue n'est pas un JSON lisible", { cause });
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new TerraloomError("catalog.invalid", "l'instantané du catalogue n'est pas un objet JSON");
  const source = raw as Record<string, unknown>;
  if (typeof source.version !== "string" || !VERSION.test(source.version)) throw new TerraloomError("catalog.invalid", "l'instantané du catalogue n'a pas de version valide");
  return source;
}

export function parseSnapshot(source: Record<string, unknown>): { snapshot: CatalogSnapshot; dropped: DroppedEntry[] } {
  const dropped: DroppedEntry[] = [];

  /** `check` : contrôle au-delà de Zod, renvoie le chemin fautif ou null. */
  function collect<T extends { id: string }>(collection: (typeof COLLECTIONS)[number], schema: EntrySchema<T>, check?: (entry: T) => string | null): T[] {
    const list = source[collection];
    if (list === undefined) return [];
    if (!Array.isArray(list)) {
      dropped.push({ collection, index: -1, id: null, reason: "not_a_list", path: null });
      return [];
    }
    const out = new Map<string, T>();
    list.forEach((entry: unknown, index) => {
      const parsed = schema.safeParse(entry);
      const extra = parsed.success && check ? check(parsed.data) : null;
      if (parsed.success && extra !== null) {
        dropped.push({ collection, index, id: parsed.data.id, reason: "invalid", path: FIELD.test(extra) ? extra : null });
        return;
      }
      if (parsed.success) {
        if (out.has(parsed.data.id)) dropped.push({ collection, index, id: parsed.data.id, reason: "duplicate", path: null });
        else out.set(parsed.data.id, parsed.data);
        return;
      }
      const id = SlugSchema.safeParse((entry as { id?: unknown } | null)?.id);
      const path = parsed.error.issues[0]?.path.map(String).join(".") ?? "";
      dropped.push({ collection, index, id: id.success ? id.data : null, reason: "invalid", path: FIELD.test(path) ? path : null });
    });
    return [...out.values()];
  }

  const date = source.generatedAt;
  return {
    snapshot: {
      version: source.version as string,
      generatedAt: typeof date === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]{5,15}Z$/.test(date) ? date : "1970-01-01T00:00:00.000Z",
      baseUrl: typeof source.baseUrl === "string" ? source.baseUrl : "",
      // LOD stricts : un asset dont la chaîne dépasse les plafonds est écarté comme invalide.
      assets: collect("assets", AssetManifestSchema, (a) => lodChainIssues(a)[0]?.path.replace(/\[(\d+)\]/g, ".$1") ?? null),
      materials: collect("materials", MaterialDefSchema),
      biomes: collect("biomes", BiomeRuleSchema),
      styleKits: collect("styleKits", StyleKitSchema),
      lightingPresets: collect("lightingPresets", LightingPresetSchema),
      generators: collect("generators", GeneratorSpecSchema),
      blueprints: collect("blueprints", ReferenceBlueprintSchema),
    },
    dropped,
  };
}

/**
 * Le Publisher nomme un instantané par l'empreinte de son contenu (`c` + 20 chiffres) : la version
 * annoncée se recalcule donc. `null` : version d'une autre forme, rien à vérifier.
 */
export function contentVersionMatches(source: Record<string, unknown>): boolean | null {
  const version = source.version as string;
  if (!/^c[0-9a-f]{20}$/.test(version)) return null;
  const content = Object.fromEntries(["baseUrl", ...COLLECTIONS].filter((k) => source[k] !== undefined).map((k) => [k, source[k]]));
  return version === `c${sha256(canonicalJson(content)).slice(0, 20)}`;
}

/** Empreinte du catalogue effectivement utilisé (socle compris), hors date. */
export function contentSha256(catalog: CatalogSnapshot): string {
  const { generatedAt: _ignored, ...content } = catalog;
  return sha256(canonicalJson(content));
}
