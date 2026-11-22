/**
 * PNG 8 bits sans perte, en TypeScript pur (compression zlib par fflate).
 *
 * Sert aux cartes de mélange du terrain (`terrain/splat_N.png`) : les canaux sont des POIDS,
 * pas des couleurs. Aucun bloc `sRGB`, `gAMA` ni `iCCP` n'est donc écrit : un importeur doit lire
 * les octets bruts (texture « linéaire », sans prémultiplication par l'alpha).
 *
 * Écriture : filtre choisi ligne par ligne (heuristique de libpng : plus petite somme des
 * valeurs absolues signées), données découpées en blocs IDAT de 1 Mio, sortie déterministe.
 * Lecture : niveaux de gris, gris + alpha, RGB et RGBA en 8 bits, sans entrelacement ; toute
 * autre variante est refusée explicitement (`png.invalid`), les CRC sont vérifiés.
 */
import { unzlibSync, zlibSync } from "fflate";
import { WorldPackageError } from "./errors";

export const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/** Image 8 bits par canal, lignes de haut en bas, canaux entrelacés. */
export interface PngImage {
  width: number;
  height: number;
  /** 1 = gris, 2 = gris + alpha, 3 = RGB, 4 = RGBA. */
  channels: 1 | 2 | 3 | 4;
  data: Uint8Array;
}

const COLOR_TYPE_BY_CHANNELS = { 1: 0, 2: 4, 3: 2, 4: 6 } as const;
const CHANNELS_BY_COLOR_TYPE: Record<number, PngImage["channels"]> = { 0: 1, 4: 2, 2: 3, 6: 4 };

/** Côté maximal accepté (la norme autorise 2³¹ − 1 ; au-delà de 32 768 px ce n'est plus une carte de mélange). */
export const PNG_MAX_SIDE = 32768;
const IDAT_CHUNK_BYTES = 1 << 20;

// ---------- CRC-32 (ISO 3309, polynôme 0xEDB88320), partagé avec le zip ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 d'une suite d'octets ; `previous` permet de chaîner plusieurs morceaux. */
export function crc32(data: Uint8Array, previous = 0): number {
  let c = (previous ^ 0xffffffff) >>> 0;
  for (let i = 0; i < data.length; i++) c = (CRC_TABLE[(c ^ (data[i] as number)) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------- écriture ----------

function chunk(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  view.setUint32(8 + payload.length, crc32(out.subarray(4, 8 + payload.length)), false);
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Applique le filtre `type` à la ligne `cur` (ligne précédente `prev`, ou zéros) dans `out`. */
function filterRow(type: number, cur: Uint8Array, prev: Uint8Array | null, bpp: number, out: Uint8Array): void {
  const n = cur.length;
  for (let i = 0; i < n; i++) {
    const x = cur[i] as number;
    const a = i >= bpp ? (cur[i - bpp] as number) : 0;
    const b = prev ? (prev[i] as number) : 0;
    const c = prev && i >= bpp ? (prev[i - bpp] as number) : 0;
    let p: number;
    switch (type) {
      case 0: p = 0; break;
      case 1: p = a; break;
      case 2: p = b; break;
      case 3: p = (a + b) >>> 1; break;
      default: p = paeth(a, b, c);
    }
    out[i] = (x - p) & 0xff;
  }
}

/** Somme des valeurs absolues signées : plus elle est faible, mieux la ligne se compresse. */
function rowCost(row: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i] as number;
    s += v < 128 ? v : 256 - v;
  }
  return s;
}

function checkImage(image: PngImage): number {
  const { width, height, channels, data } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
    throw new RangeError(`dimensions PNG invalides ${width} × ${height}`);
  if (width > PNG_MAX_SIDE || height > PNG_MAX_SIDE)
    throw new WorldPackageError("package.too_large", `image PNG de ${width} × ${height} px : ${PNG_MAX_SIDE} px de côté au plus`);
  if (!(channels in COLOR_TYPE_BY_CHANNELS)) throw new RangeError(`nombre de canaux PNG invalide : ${channels}`);
  const stride = width * channels;
  if (data.length !== stride * height) throw new RangeError(`données PNG de ${data.length} octets, ${stride * height} attendus`);
  return stride;
}

/** Encode une image 8 bits en PNG (niveau de compression zlib 0 à 9, 6 par défaut). */
export function encodePng(image: PngImage, options: { level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 } = {}): Uint8Array {
  const stride = checkImage(image);
  const { width, height, channels, data } = image;
  const bpp = channels;

  const filtered = new Uint8Array((stride + 1) * height);
  const candidates = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride));
  for (let y = 0; y < height; y++) {
    const cur = data.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? data.subarray((y - 1) * stride, y * stride) : null;
    let best = 0;
    let bestCost = Infinity;
    for (let type = 0; type < 5; type++) {
      const out = candidates[type] as Uint8Array;
      filterRow(type, cur, prev, bpp, out);
      const cost = rowCost(out);
      if (cost < bestCost) {
        bestCost = cost;
        best = type;
      }
    }
    filtered[y * (stride + 1)] = best;
    filtered.set(candidates[best] as Uint8Array, y * (stride + 1) + 1);
  }
  const compressed = zlibSync(filtered, { level: options.level ?? 6 });

  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width, false);
  hv.setUint32(4, height, false);
  ihdr[8] = 8; // profondeur
  ihdr[9] = COLOR_TYPE_BY_CHANNELS[channels];
  ihdr[10] = 0; // compression deflate
  ihdr[11] = 0; // filtrage adaptatif
  ihdr[12] = 0; // pas d'entrelacement

  const parts: Uint8Array[] = [PNG_SIGNATURE, chunk("IHDR", ihdr)];
  for (let o = 0; o < compressed.length; o += IDAT_CHUNK_BYTES) parts.push(chunk("IDAT", compressed.subarray(o, o + IDAT_CHUNK_BYTES)));
  if (compressed.length === 0) parts.push(chunk("IDAT", compressed));
  parts.push(chunk("IEND", new Uint8Array(0)));

  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ---------- lecture ----------

function bad(message: string): WorldPackageError {
  return new WorldPackageError("png.invalid", `PNG invalide : ${message}`);
}

/** Décode un PNG 8 bits non entrelacé (gris, gris + alpha, RGB, RGBA). */
export function decodePng(bytes: Uint8Array): PngImage {
  if (bytes.length < PNG_SIGNATURE.length + 12) throw bad("fichier trop court");
  for (let i = 0; i < PNG_SIGNATURE.length; i++) if (bytes[i] !== PNG_SIGNATURE[i]) throw bad("signature absente");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let width = 0;
  let height = 0;
  let channels: PngImage["channels"] | null = null;
  const idat: Uint8Array[] = [];
  let idatBytes = 0;
  let sawEnd = false;
  let o = PNG_SIGNATURE.length;
  let first = true;
  while (o < bytes.length) {
    if (o + 12 > bytes.length) throw bad("bloc tronqué");
    const length = view.getUint32(o, false);
    if (length > 0x7fffffff || o + 12 + length > bytes.length) throw bad("longueur de bloc hors du fichier");
    const type = String.fromCharCode(bytes[o + 4] as number, bytes[o + 5] as number, bytes[o + 6] as number, bytes[o + 7] as number);
    if (!/^[A-Za-z]{4}$/.test(type)) throw bad("type de bloc illisible");
    const payload = bytes.subarray(o + 8, o + 8 + length);
    const expected = view.getUint32(o + 8 + length, false);
    if (crc32(bytes.subarray(o + 4, o + 8 + length)) !== expected) throw bad(`CRC du bloc ${type} incorrect`);
    o += 12 + length;

    if (first && type !== "IHDR") throw bad("IHDR doit être le premier bloc");
    first = false;
    if (type === "IHDR") {
      if (length !== 13 || channels !== null) throw bad("IHDR invalide ou en double");
      const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      width = pv.getUint32(0, false);
      height = pv.getUint32(4, false);
      const [depth, colorType, compression, filter, interlace] = [payload[8], payload[9], payload[10], payload[11], payload[12]];
      if (width < 1 || height < 1) throw bad("dimensions nulles");
      if (width > PNG_MAX_SIDE || height > PNG_MAX_SIDE) throw bad(`image de ${width} × ${height} px (${PNG_MAX_SIDE} px de côté au plus)`);
      if (depth !== 8) throw bad(`profondeur ${depth} bits non prise en charge (8 attendue)`);
      const ch = CHANNELS_BY_COLOR_TYPE[colorType as number];
      if (!ch) throw bad(`type de couleur ${colorType} non pris en charge (palette ou inconnu)`);
      if (compression !== 0 || filter !== 0) throw bad("méthode de compression ou de filtrage inconnue");
      if (interlace !== 0) throw bad("entrelacement Adam7 non pris en charge");
      channels = ch;
    } else if (type === "IDAT") {
      idat.push(payload);
      idatBytes += payload.length;
    } else if (type === "IEND") {
      sawEnd = true;
      break;
    } else if ((type.charCodeAt(0) & 0x20) === 0) {
      throw bad(`bloc critique inconnu ${type}`);
    }
    // Blocs auxiliaires (tEXt, pHYs…) : ignorés.
  }
  if (channels === null) throw bad("IHDR absent");
  if (!sawEnd) throw bad("IEND absent");
  if (idat.length === 0) throw bad("aucune donnée IDAT");

  const zdata = new Uint8Array(idatBytes);
  let p = 0;
  for (const part of idat) {
    zdata.set(part, p);
    p += part.length;
  }
  const stride = width * channels;
  const expectedLength = (stride + 1) * height;
  let raw: Uint8Array;
  try {
    // Pas de tampon de sortie imposé : fflate tronquerait en silence un flux trop long.
    raw = unzlibSync(zdata);
  } catch (cause) {
    throw new WorldPackageError("png.invalid", "PNG invalide : flux zlib corrompu", null, { cause });
  }
  if (raw.length !== expectedLength) throw bad(`données décompressées de ${raw.length} octets, ${expectedLength} attendus`);

  const data = new Uint8Array(stride * height);
  const bpp = channels;
  for (let y = 0; y < height; y++) {
    const type = raw[y * (stride + 1)] as number;
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i] as number;
      const a = i >= bpp ? (data[dst + i - bpp] as number) : 0;
      const b = y > 0 ? (data[dst - stride + i] as number) : 0;
      const c = y > 0 && i >= bpp ? (data[dst - stride + i - bpp] as number) : 0;
      let pred: number;
      switch (type) {
        case 0: pred = 0; break;
        case 1: pred = a; break;
        case 2: pred = b; break;
        case 3: pred = (a + b) >>> 1; break;
        case 4: pred = paeth(a, b, c); break;
        default: throw bad(`filtre ${type} inconnu à la ligne ${y}`);
      }
      data[dst + i] = (x + pred) & 0xff;
    }
  }
  return { width, height, channels, data };
}
