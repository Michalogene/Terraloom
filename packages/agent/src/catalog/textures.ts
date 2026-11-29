/**
 * Résolution des textures complètes (niveau N1, ARCHITECTURE.md §2.4) avant l'écriture d'un paquet.
 *
 * Chaque matériau garde dans `maps` des aperçus légers (N0) qui suffisent à tout rendu. Quand il décrit
 * des versions complètes (`MaterialDef.files`), l'agent prend, carte par carte, la version la plus
 * proche de la qualité demandée (la plus grande qui ne la dépasse pas, sinon la plus petite), la cherche
 * dans le cache adressé par contenu, sinon la télécharge chez l'éditeur, vérifie taille et SHA-256, et
 * l'écrit à la place de l'aperçu. En cas d'échec (hors ligne, fichier modifié chez l'éditeur…), l'aperçu
 * reste : le monde se construit toujours, et le rapport le dit.
 *
 * Seules les origines d'éditeurs connus sont contactées (`N1_ORIGINS`), et les releases de Terraloom
 * pour les textures qu'il compose (N2, `isN2Url`) ; une URL n'est acceptée que pour l'empreinte que le
 * catalogue lui associe.
 */
import type { MaterialDef, TextureFile, WorldSolution } from "@terraloom/contracts";
import { TerraloomError } from "../errors";
import { download, safeUrl, sha256 } from "../io/http";
import type { ContentCache } from "./cache";
import { MAX_FILE_BYTES } from "./files";
import { N2_PUBLISHER, isN2Url, n2Redirect } from "./n2";

/** Éditeurs de sources CC0 dont les fichiers sont téléchargés tels qu'ils les publient. */
export const N1_ORIGINS: ReadonlySet<string> = new Set(["https://dl.polyhaven.org"]);
/** Nom affiché de chaque éditeur (Poly Haven demande que la provenance soit indiquée). */
const PUBLISHERS: Readonly<Record<string, string>> = { "https://dl.polyhaven.org": "Poly Haven (polyhaven.com)" };

export const TEXTURE_QUALITIES = ["1k", "2k", "4k"] as const;
export type TextureQuality = (typeof TEXTURE_QUALITIES)[number];
const QUALITY_PX: Readonly<Record<TextureQuality, number>> = { "1k": 1024, "2k": 2048, "4k": 4096 };

type MapName = keyof MaterialDef["maps"];
const MAP_NAMES: readonly MapName[] = ["baseColor", "normal", "orm", "height", "emissive", "opacity"];

export interface TextureFallback {
  materialId: string;
  map: MapName;
  /** Code de l'erreur (`catalog.unreachable`, `catalog.hash_mismatch`, `catalog.too_large`…), ou `offline`. */
  reason: string;
}

export interface TextureReport {
  quality: TextureQuality;
  /** Cartes écrites dans leur version complète. */
  full: number;
  /** Cartes restées en aperçu faute de version complète joignable. */
  preview: number;
  fromCache: number;
  downloadedBytes: number;
  fallbacks: TextureFallback[];
  /** Éditeurs d'où viennent les versions complètes utilisées. */
  sources: string[];
}

export interface ResolvedTextures {
  world: WorldSolution;
  /** URL retenue -> SHA-256 attendu (pour le téléchargeur du paquet, qui relira le cache). */
  known: ReadonlyMap<string, string>;
  report: TextureReport;
}

/** La plus grande version qui ne dépasse pas `px`, sinon la plus petite. */
export function pickVersion(full: readonly TextureFile[], px: number): TextureFile {
  const sorted = [...full].sort((a, b) => a.resolutionPx - b.resolutionPx);
  let chosen = sorted[0] as TextureFile;
  for (const f of sorted) if (f.resolutionPx <= px) chosen = f;
  return chosen;
}

export async function resolveTextures(
  world: WorldSolution,
  deps: { cache: ContentCache; fetchImpl: typeof fetch; timeoutMs: number; quality: TextureQuality; offline?: boolean | undefined; signal?: AbortSignal | undefined },
): Promise<ResolvedTextures> {
  const report: TextureReport = { quality: deps.quality, full: 0, preview: 0, fromCache: 0, downloadedBytes: 0, fallbacks: [], sources: [] };
  const known = new Map<string, string>();
  const sources = new Set<string>();
  /** Origine injoignable : on n'insiste pas carte après carte (hors ligne, chaque essai attendrait le délai). */
  const down = new Map<string, string>();
  const px = QUALITY_PX[deps.quality];
  const materials: Record<string, MaterialDef> = {};

  for (const id of Object.keys(world.palette.materials).sort()) {
    const m = world.palette.materials[id] as MaterialDef;
    const { files, ...rest } = m;
    if (!files) {
      materials[id] = m;
      continue;
    }
    const maps = { ...m.maps };
    for (const map of MAP_NAMES) {
      const entry = files[map];
      if (!entry || entry.full.length === 0) continue;
      const file = pickVersion(entry.full, px);
      const url = safeUrl(file.uri);
      const fail = (reason: string) => {
        report.fallbacks.push({ materialId: id, map, reason });
        if (maps[map] != null) report.preview++;
      };
      const n2 = isN2Url(file.uri);
      if (!url || !(N1_ORIGINS.has(url.origin) || n2)) {
        fail("catalog.url_invalid");
        continue;
      }
      const blocked = down.get(url.origin);
      if (blocked) {
        fail(blocked);
        continue;
      }
      let data = deps.cache.get(file.sha256);
      if (data) report.fromCache++;
      else if (deps.offline) {
        fail("offline");
        continue;
      } else {
        try {
          data = await download(url, { fetchImpl: deps.fetchImpl, maxBytes: Math.min(MAX_FILE_BYTES, file.bytes), timeoutMs: deps.timeoutMs, signal: deps.signal, redirects: n2 ? n2Redirect : undefined });
        } catch (cause) {
          if (deps.signal?.aborted) throw new TerraloomError("aborted", "opération annulée", { cause });
          const code = cause instanceof TerraloomError ? cause.code : "catalog.unreachable";
          if (code === "catalog.unreachable") down.set(url.origin, code);
          fail(code);
          continue;
        }
        if (data.byteLength !== file.bytes || sha256(data) !== file.sha256) {
          fail("catalog.hash_mismatch");
          continue;
        }
        deps.cache.put(data);
        report.downloadedBytes += data.byteLength;
      }
      maps[map] = file.uri;
      known.set(file.uri, file.sha256);
      sources.add(n2 ? N2_PUBLISHER : (PUBLISHERS[url.origin] ?? url.host));
      report.full++;
    }
    // Le paquet ne transporte que les cartes retenues : `files` s'arrête ici.
    materials[id] = { ...rest, maps };
  }
  report.sources = [...sources].sort();
  return { world: { ...world, palette: { ...world.palette, materials } }, known, report };
}
