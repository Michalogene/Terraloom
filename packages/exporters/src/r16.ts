/**
 * R16 — champ de hauteur en entiers 16 bits non signés little-endian, sans en-tête.
 *
 * Format natif d'import des trois moteurs (Landscape Unreal, `TerrainData` Unity, image brute
 * Godot). Même rangement que `Terrain.heights` : `q[row * resolution + col]`, col -> +X
 * (Ouest -> Est), row -> +Z (Nord -> Sud) ; la première ligne du fichier est le bord NORD.
 * Les importeurs qui attendent le Sud en premier retournent les lignes eux-mêmes.
 *
 * Quantification : `q = round((h - min) / (max - min) × 65535)`, relecture
 * `h = min + q × (max - min) / 65535`. Erreur au plus d'un demi-pas, `(max - min) / 131070`
 * (≈ 1,5 mm pour 200 m de dénivelé), plus l'arrondi Float32 du résultat.
 */
import { leBytesToUint16, uint16ToLeBytes } from "./bytes";
import { WorldPackageError } from "./errors";

export const R16_MAX = 65535;

/** Plage de normalisation minimale (m) : un terrain plat garde une échelle non nulle pour les moteurs. */
export const R16_MIN_SPAN_M = 1;

/**
 * Plage de normalisation qui couvre À LA FOIS les bornes déclarées et les hauteurs réelles
 * (aucune hauteur n'est jamais écrêtée), élargie à `R16_MIN_SPAN_M` pour un terrain plat.
 */
export function r16Range(heights: Float32Array, declaredMinM: number, declaredMaxM: number): { minHeightM: number; maxHeightM: number } {
  let lo = declaredMinM;
  let hi = declaredMaxM;
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i] as number;
    if (!Number.isFinite(h))
      throw new WorldPackageError("solution.invalid", `hauteur non finie (${h}) à l'indice ${i}`, `terrain.heights[${i}]`);
    if (h < lo) lo = h;
    if (h > hi) hi = h;
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi))
    throw new WorldPackageError("solution.invalid", "bornes de hauteur non finies", "terrain.minHeightM");
  if (hi - lo < R16_MIN_SPAN_M) hi = lo + R16_MIN_SPAN_M;
  return { minHeightM: lo, maxHeightM: hi };
}

/** Pas de quantification (m) pour une plage donnée. */
export function r16Step(minHeightM: number, maxHeightM: number): number {
  return (maxHeightM - minHeightM) / R16_MAX;
}

/** Hauteurs (m) -> octets R16. Les hauteurs hors de [min, max] sont bornées (utiliser `r16Range`). */
export function encodeR16(heights: Float32Array, minHeightM: number, maxHeightM: number): Uint8Array {
  const span = maxHeightM - minHeightM;
  if (!(span > 0) || !Number.isFinite(span)) throw new RangeError(`plage R16 invalide [${minHeightM}, ${maxHeightM}]`);
  const scale = R16_MAX / span;
  const q = new Uint16Array(heights.length);
  for (let i = 0; i < heights.length; i++) {
    const v = Math.round(((heights[i] as number) - minHeightM) * scale);
    q[i] = v < 0 ? 0 : v > R16_MAX ? R16_MAX : v;
  }
  return uint16ToLeBytes(q);
}

/** Octets R16 -> hauteurs (m). `count` = resolution². */
export function decodeR16(bytes: Uint8Array, count: number, minHeightM: number, maxHeightM: number): Float32Array {
  if (bytes.length !== count * 2) throw new RangeError(`tampon R16 de ${bytes.length} octets, ${count * 2} attendus`);
  const q = leBytesToUint16(bytes, count);
  const span = maxHeightM - minHeightM;
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = minHeightM + ((q[i] as number) * span) / R16_MAX;
  return out;
}
