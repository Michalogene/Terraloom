/**
 * Lecture minimale d'un MNT GeoTIFF (lot R1) : sert seulement au calage des critères de relief sur des MNT
 * réels, qui ne sont jamais distribués (`relief.ts`, `docs/r1/calage-relief.md`).
 *
 * Accepté : TIFF classique (pas BigTIFF), petit ou grand boutisme, une bande, en bandes ou en tuiles,
 * compression aucune (1), LZW (5) ou Deflate (8, 32946), prédicteur 1, 2 (entiers) ou 3 (flottants),
 * échantillons float32, float64, int16, uint16, int32. Tout le reste est refusé explicitement.
 * Pas d'E/S : on lui passe les octets du fichier.
 */
import { unzlibSync } from "fflate";

export interface Dem {
  cols: number;
  rows: number;
  /** Pas de la grille (m), lu dans ModelPixelScale. */
  spacingM: number;
  /** Altitudes, ligne 0 = bord nord ; NaN pour les valeurs absentes (GDAL_NODATA). */
  data: Float64Array;
}

const TAG = {
  width: 256,
  height: 257,
  bitsPerSample: 258,
  compression: 259,
  stripOffsets: 273,
  samplesPerPixel: 277,
  rowsPerStrip: 278,
  stripByteCounts: 279,
  planar: 284,
  predictor: 317,
  tileWidth: 322,
  tileLength: 323,
  tileOffsets: 324,
  tileByteCounts: 325,
  sampleFormat: 339,
  pixelScale: 33550,
  gdalNodata: 42113,
} as const;

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8 };

function fail(message: string): never {
  throw new Error(`MNT : ${message}`);
}

/** Décodeur LZW de TIFF (codes de 9 à 12 bits, « early change », MSB d'abord). */
export function lzwDecode(input: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let o = 0;
  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const first = new Uint8Array(4096);
  const length = new Int32Array(4096);
  for (let i = 0; i < 256; i++) {
    prefix[i] = -1;
    suffix[i] = i;
    first[i] = i;
    length[i] = 1;
  }
  let next = 258;
  let width = 9;
  let prev = -1;
  let bitPos = 0;
  const totalBits = input.length * 8;
  const emit = (code: number) => {
    const len = length[code] as number;
    let c = code;
    for (let k = len - 1; k >= 0; k--) {
      if (o + k < expected) out[o + k] = suffix[c] as number;
      c = prefix[c] as number;
    }
    o += len;
  };
  while (bitPos + width <= totalBits && o < expected) {
    let code = 0;
    for (let k = 0; k < width; k++) {
      const bit = ((input[(bitPos + k) >> 3] as number) >> (7 - ((bitPos + k) & 7))) & 1;
      code = (code << 1) | bit;
    }
    bitPos += width;
    if (code === 257) break;
    if (code === 256) {
      next = 258;
      width = 9;
      prev = -1;
      continue;
    }
    if (prev === -1) {
      emit(code);
      prev = code;
      continue;
    }
    if (code < next) {
      emit(code);
      if (next < 4096) {
        prefix[next] = prev;
        suffix[next] = first[code] as number;
        first[next] = first[prev] as number;
        length[next] = (length[prev] as number) + 1;
        next++;
      }
    } else {
      if (next < 4096) {
        prefix[next] = prev;
        suffix[next] = first[prev] as number;
        first[next] = first[prev] as number;
        length[next] = (length[prev] as number) + 1;
        next++;
      }
      emit(code);
    }
    prev = code;
    if (next + 1 >= 1 << width && width < 12) width++;
  }
  return out;
}

export function readGeoTiff(bytes: Uint8Array): Dem {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const order = String.fromCharCode(bytes[0] as number, bytes[1] as number);
  if (order !== "II" && order !== "MM") fail("en-tête TIFF absent");
  const le = order === "II";
  const u16 = (p: number) => view.getUint16(p, le);
  const u32 = (p: number) => view.getUint32(p, le);
  if (u16(2) !== 42) fail(u16(2) === 43 ? "BigTIFF non pris en charge" : "version TIFF inconnue");
  const ifd = u32(4);
  const entries = u16(ifd);
  const tags = new Map<number, { type: number; count: number; at: number }>();
  for (let i = 0; i < entries; i++) {
    const p = ifd + 2 + 12 * i;
    const type = u16(p + 2);
    const count = u32(p + 4);
    const size = (TYPE_SIZE[type] ?? 1) * count;
    tags.set(u16(p), { type, count, at: size <= 4 ? p + 8 : u32(p + 8) });
  }
  const values = (tag: number): number[] => {
    const t = tags.get(tag);
    if (!t) return [];
    const out: number[] = [];
    for (let k = 0; k < t.count; k++) {
      const p = t.at + k * (TYPE_SIZE[t.type] ?? 1);
      if (t.type === 3) out.push(u16(p));
      else if (t.type === 4) out.push(u32(p));
      else if (t.type === 12) out.push(view.getFloat64(p, le));
      else if (t.type === 1 || t.type === 2 || t.type === 7) out.push(bytes[p] as number);
      else fail(`type de champ TIFF ${t.type} non pris en charge (étiquette ${tag})`);
    }
    return out;
  };
  const one = (tag: number, fallback?: number): number => {
    const v = values(tag)[0];
    if (v === undefined) {
      if (fallback === undefined) fail(`étiquette ${tag} absente`);
      return fallback;
    }
    return v;
  };
  const cols = one(TAG.width);
  const rows = one(TAG.height);
  if (one(TAG.samplesPerPixel, 1) !== 1) fail("une seule bande attendue");
  const bits = one(TAG.bitsPerSample, 1);
  const format = one(TAG.sampleFormat, 1);
  const compression = one(TAG.compression, 1);
  const predictor = one(TAG.predictor, 1);
  if (![1, 5, 8, 32946].includes(compression)) fail(`compression ${compression} non prise en charge`);
  const bps = bits / 8;
  const read = (dv: DataView, p: number): number => {
    if (format === 3 && bits === 32) return dv.getFloat32(p, le);
    if (format === 3 && bits === 64) return dv.getFloat64(p, le);
    if (format === 2 && bits === 16) return dv.getInt16(p, le);
    if (format === 1 && bits === 16) return dv.getUint16(p, le);
    if (format === 2 && bits === 32) return dv.getInt32(p, le);
    return fail(`échantillons ${bits} bits de format ${format} non pris en charge`);
  };
  const pixelScale = values(TAG.pixelScale);
  const spacingM = pixelScale[0] ?? fail("ModelPixelScale absent : pas de la grille inconnu");
  if (pixelScale[1] !== undefined && Math.abs(pixelScale[1] - spacingM) > 1e-9) fail("pixels non carrés");
  const nodataText = values(TAG.gdalNodata)
    .map((c) => String.fromCharCode(c))
    .join("")
    .replace(/\0+$/, "")
    .trim();
  const nodata = nodataText === "" ? null : Number(nodataText);

  const tiled = tags.has(TAG.tileOffsets);
  const blockW = tiled ? one(TAG.tileWidth) : cols;
  const blockH = tiled ? one(TAG.tileLength) : one(TAG.rowsPerStrip, rows);
  const offsets = values(tiled ? TAG.tileOffsets : TAG.stripOffsets);
  const counts = values(tiled ? TAG.tileByteCounts : TAG.stripByteCounts);
  const across = tiled ? Math.ceil(cols / blockW) : 1;
  const data = new Float64Array(cols * rows).fill(Number.NaN);

  offsets.forEach((offset, b) => {
    const raw = bytes.subarray(offset, offset + (counts[b] ?? 0));
    const bx = (b % across) * blockW;
    const by = Math.floor(b / across) * blockH;
    const h = tiled ? blockH : Math.min(blockH, rows - by);
    const expected = blockW * h * bps;
    let block: Uint8Array;
    if (compression === 1) block = raw;
    else if (compression === 5) block = lzwDecode(raw, expected);
    else block = unzlibSync(raw);
    if (block.length < expected) fail(`bloc ${b} tronqué (${block.length} octets sur ${expected})`);
    block = block.slice(0, expected);
    if (predictor === 2) {
      if (bps !== 2) fail("prédicteur 2 : 16 bits seulement");
      const dv = new DataView(block.buffer);
      for (let y = 0; y < h; y++)
        for (let x = 1; x < blockW; x++) {
          const p = (y * blockW + x) * 2;
          dv.setUint16(p, (dv.getUint16(p, le) + dv.getUint16(p - 2, le)) & 0xffff, le);
        }
    } else if (predictor === 3) {
      // différences d'octets sur chaque ligne, puis octets rangés par plan (poids fort d'abord)
      const rowBytes = blockW * bps;
      const tmp = new Uint8Array(rowBytes);
      for (let y = 0; y < h; y++) {
        const row = block.subarray(y * rowBytes, (y + 1) * rowBytes);
        for (let i = 1; i < rowBytes; i++) row[i] = ((row[i] as number) + (row[i - 1] as number)) & 0xff;
        for (let x = 0; x < blockW; x++)
          for (let k = 0; k < bps; k++) tmp[x * bps + (le ? bps - 1 - k : k)] = row[k * blockW + x] as number;
        row.set(tmp);
      }
    } else if (predictor !== 1) fail(`prédicteur ${predictor} non pris en charge`);
    const dv = new DataView(block.buffer, block.byteOffset, block.byteLength);
    for (let y = 0; y < h; y++) {
      const gy = by + y;
      if (gy >= rows) break;
      for (let x = 0; x < blockW; x++) {
        const gx = bx + x;
        if (gx >= cols) break;
        const v = read(dv, (y * blockW + x) * bps);
        data[gy * cols + gx] = nodata !== null && v === nodata ? Number.NaN : v;
      }
    }
  });
  return { cols, rows, spacingM, data };
}
