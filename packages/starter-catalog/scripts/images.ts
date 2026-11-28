/**
 * Outils d'image du script de construction des fichiers du socle (jamais chargés par l'agent ni par le
 * Studio) : JPEG (jpeg-js), réduction en espace linéaire, normales, archives ZIP d'ambientCG.
 */
import { inflateRawSync } from "node:zlib";
import jpeg from "jpeg-js";

/** Image 8 bits, canaux entrelacés, lignes de haut en bas. */
export interface Raster {
  width: number;
  height: number;
  channels: 1 | 3 | 4;
  data: Uint8Array;
}

/** Décode un JPEG (gris ou couleur) ; `channels` = 1 garde la seule luminance. */
export function decodeJpeg(bytes: Uint8Array, channels: 1 | 3 = 3): Raster {
  const img = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024, maxResolutionInMP: 70 });
  const n = img.width * img.height;
  const data = new Uint8Array(n * channels);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < channels; c++) data[i * channels + c] = img.data[i * 4 + c] as number;
  }
  return { width: img.width, height: img.height, channels, data };
}

/** Encode en JPEG de base (qualité 1..100). Une image RGBA perd son alpha. */
export function encodeJpeg(img: Raster, quality: number): Uint8Array {
  const n = img.width * img.height;
  const rgba = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) rgba[i * 4 + c] = img.data[i * img.channels + (img.channels === 1 ? 0 : c)] as number;
    rgba[i * 4 + 3] = 255;
  }
  return new Uint8Array(jpeg.encode({ width: img.width, height: img.height, data: rgba }, quality).data);
}

// ---------- couleurs ----------

const LINEAR = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
/** Valeur sRGB 8 bits -> linéaire. */
export const srgbToLinear = (v: number): number => LINEAR[v] as number;
/** Linéaire -> sRGB 8 bits (arrondi, borné). */
export function linearToSrgb8(v: number): number {
  const c = Math.min(1, Math.max(0, v));
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

export type MapKind = "color" | "normal" | "data";

/**
 * Réduction par moyenne de blocs `factor` × `factor` : couleur moyennée en linéaire, normales moyennées
 * puis renormalisées (convention OpenGL, 128 = 0), données (ORM) moyennées telles quelles.
 */
export function downsample(img: Raster, factor: number, kind: MapKind): Raster {
  if (img.width % factor !== 0 || img.height % factor !== 0) throw new Error(`réduction ×${factor} impossible pour ${img.width} × ${img.height}`);
  const w = img.width / factor;
  const h = img.height / factor;
  const ch = img.channels;
  const out = new Uint8Array(w * h * ch);
  const area = factor * factor;
  const acc = new Float64Array(ch);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      acc.fill(0);
      for (let sy = 0; sy < factor; sy++) {
        const row = ((y * factor + sy) * img.width + x * factor) * ch;
        for (let sx = 0; sx < factor; sx++) {
          for (let c = 0; c < ch; c++) {
            const v = img.data[row + sx * ch + c] as number;
            acc[c] = (acc[c] as number) + (kind === "color" && c < 3 ? srgbToLinear(v) : kind === "normal" && c < 3 ? v / 127.5 - 1 : v);
          }
        }
      }
      const o = (y * w + x) * ch;
      if (kind === "normal" && ch >= 3) {
        const nx = (acc[0] as number) / area;
        const ny = (acc[1] as number) / area;
        const nz = (acc[2] as number) / area;
        const len = Math.hypot(nx, ny, nz) || 1;
        out[o] = Math.round((nx / len + 1) * 127.5);
        out[o + 1] = Math.round((ny / len + 1) * 127.5);
        out[o + 2] = Math.round((nz / len + 1) * 127.5);
        for (let c = 3; c < ch; c++) out[o + c] = Math.round((acc[c] as number) / area);
      } else {
        for (let c = 0; c < ch; c++) out[o + c] = kind === "color" && c < 3 ? linearToSrgb8((acc[c] as number) / area) : Math.round((acc[c] as number) / area);
      }
    }
  }
  return { width: w, height: h, channels: ch, data: out };
}

/** Couleur moyenne LINÉAIRE d'une image sRGB (pondérée par l'alpha s'il existe). */
export function meanLinear(img: Raster): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let wsum = 0;
  for (let i = 0; i < img.width * img.height; i++) {
    const o = i * img.channels;
    const w = img.channels === 4 ? (img.data[o + 3] as number) / 255 : 1;
    if (w <= 0) continue;
    r += w * srgbToLinear(img.data[o] as number);
    g += w * srgbToLinear(img.data[img.channels === 1 ? o : o + 1] as number);
    b += w * srgbToLinear(img.data[img.channels === 1 ? o : o + 2] as number);
    wsum += w;
  }
  return wsum > 0 ? [r / wsum, g / wsum, b / wsum] : [0, 0, 0];
}

// ---------- ZIP (lecture) ----------

/** Fichiers d'une archive ZIP (méthodes « stockée » et « deflate »), par nom. */
export function readZip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("archive ZIP illisible (fin de répertoire absente)");
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();
  for (let k = 0; k < count; k++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error("archive ZIP illisible (répertoire central)");
    const method = view.getUint16(p + 10, true);
    const compressed = view.getUint32(p + 20, true);
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + compressed);
    if (method === 0) out.set(name, raw.slice());
    else if (method === 8) out.set(name, new Uint8Array(inflateRawSync(raw)));
    else throw new Error(`${name} : méthode de compression ZIP ${method} non prise en charge`);
    p += 46 + nameLength + extraLength + commentLength;
  }
  return out;
}
