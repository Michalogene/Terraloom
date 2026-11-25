/** Toile RVB logicielle : aucune dépendance, aucun GPU, mêmes octets partout pour les mêmes appels. */
import type { Color } from "@terraloom/contracts";

export type Rgb = readonly [number, number, number];

const clamp255 = (v: number): number => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

/** Composante linéaire 0..1 -> sRGB 0..255. */
export function srgb(c: number): number {
  const v = c <= 0 ? 0 : c >= 1 ? 1 : c;
  return 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
}

export const toRgb = (c: Color): Rgb => [srgb(c[0]), srgb(c[1]), srgb(c[2])];
export const scaleRgb = (c: Rgb, k: number): Rgb => [c[0] * k, c[1] * k, c[2] * k];

/** Chiffres 3 × 5, une ligne par entier de 3 bits. */
const DIGITS: readonly (readonly number[])[] = [
  [7, 5, 5, 5, 7],
  [2, 6, 2, 2, 7],
  [7, 1, 7, 4, 7],
  [7, 1, 7, 1, 7],
  [5, 5, 7, 1, 1],
  [7, 4, 7, 1, 7],
  [7, 4, 7, 5, 7],
  [7, 1, 2, 2, 2],
  [7, 5, 7, 5, 7],
  [7, 5, 7, 1, 7],
];
/** « N » sur 5 × 5. */
const LETTER_N: readonly number[] = [17, 25, 21, 19, 17];

export class Canvas {
  readonly data: Uint8Array;
  constructor(readonly size: number) {
    this.data = new Uint8Array(size * size * 3);
  }

  set(x: number, y: number, c: Rgb): void {
    const o = (y * this.size + x) * 3;
    this.data[o] = clamp255(c[0]);
    this.data[o + 1] = clamp255(c[1]);
    this.data[o + 2] = clamp255(c[2]);
  }

  blend(x: number, y: number, c: Rgb, alpha: number): void {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size || alpha <= 0) return;
    const a = alpha >= 1 ? 1 : alpha;
    const o = (y * this.size + x) * 3;
    for (let k = 0; k < 3; k++) this.data[o + k] = clamp255((this.data[o + k] as number) * (1 - a) + (c[k] as number) * a);
  }

  /** Disque à bord adouci ; `cx`, `cy` en pixels, centre du pixel (0,0) en (0.5, 0.5). */
  disk(cx: number, cy: number, r: number, c: Rgb, alpha = 1): void {
    if (![cx, cy, r].every(Number.isFinite)) return;
    const x0 = Math.max(0, Math.floor(cx - r - 1));
    const x1 = Math.min(this.size - 1, Math.ceil(cx + r + 1));
    const y0 = Math.max(0, Math.floor(cy - r - 1));
    const y1 = Math.min(this.size - 1, Math.ceil(cy + r + 1));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const cover = r + 0.5 - Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (cover > 0) this.blend(x, y, c, alpha * Math.min(1, cover));
      }
    }
  }

  ring(cx: number, cy: number, r: number, width: number, c: Rgb, alpha = 1): void {
    if (![cx, cy, r].every(Number.isFinite)) return;
    const R = r + width;
    for (let y = Math.max(0, Math.floor(cy - R)); y <= Math.min(this.size - 1, Math.ceil(cy + R)); y++) {
      for (let x = Math.max(0, Math.floor(cx - R)); x <= Math.min(this.size - 1, Math.ceil(cx + R)); x++) {
        const cover = width / 2 + 0.5 - Math.abs(Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - r);
        if (cover > 0) this.blend(x, y, c, alpha * Math.min(1, cover));
      }
    }
  }

  /** Rectangle orienté : demi-dimensions `hx`, `hy`, axe local X = (ux, uy) normalisé. */
  rect(cx: number, cy: number, hx: number, hy: number, ux: number, uy: number, c: Rgb, alpha = 1): void {
    if (![cx, cy, hx, hy, ux, uy].every(Number.isFinite)) return;
    const reach = Math.hypot(hx, hy) + 1;
    for (let y = Math.max(0, Math.floor(cy - reach)); y <= Math.min(this.size - 1, Math.ceil(cy + reach)); y++) {
      for (let x = Math.max(0, Math.floor(cx - reach)); x <= Math.min(this.size - 1, Math.ceil(cx + reach)); x++) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const cover = Math.min(hx + 0.5 - Math.abs(dx * ux + dy * uy), hy + 0.5 - Math.abs(dy * ux - dx * uy));
        if (cover > 0) this.blend(x, y, c, alpha * Math.min(1, cover));
      }
    }
  }

  /** Ligne brisée d'épaisseur constante, une seule couche d'alpha (pas de surépaisseur aux jonctions). */
  polyline(points: readonly (readonly [number, number])[], width: number, c: Rgb, alpha = 1): void {
    const cover = new Map<number, number>();
    const half = width / 2;
    for (let i = 1; i < points.length; i++) {
      const [ax, ay] = points[i - 1] as readonly [number, number];
      const [bx, by] = points[i] as readonly [number, number];
      if (![ax, ay, bx, by].every(Number.isFinite)) continue;
      const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - half - 1));
      const x1 = Math.min(this.size - 1, Math.ceil(Math.max(ax, bx) + half + 1));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by) - half - 1));
      const y1 = Math.min(this.size - 1, Math.ceil(Math.max(ay, by) + half + 1));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const t = len2 > 0 ? Math.min(1, Math.max(0, ((x + 0.5 - ax) * (bx - ax) + (y + 0.5 - ay) * (by - ay)) / len2)) : 0;
          const d = Math.hypot(x + 0.5 - ax - t * (bx - ax), y + 0.5 - ay - t * (by - ay));
          const k = Math.min(1, half + 0.5 - d);
          const key = y * this.size + x;
          if (k > 0 && k > (cover.get(key) ?? 0)) cover.set(key, k);
        }
      }
    }
    for (const [key, k] of cover) this.blend(key % this.size, Math.floor(key / this.size), c, alpha * k);
  }

  /** Polygone plein (règle pair-impair), échantillonné au centre des pixels. */
  polygon(points: readonly (readonly [number, number])[], paint: (x: number, y: number) => void): void {
    if (points.length < 3) return;
    const ys = points.map((p) => p[1]);
    const y0 = Math.max(0, Math.floor(Math.min(...ys)));
    const y1 = Math.min(this.size - 1, Math.ceil(Math.max(...ys)));
    for (let y = y0; y <= y1; y++) {
      const cy = y + 0.5;
      const xs: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const [ax, ay] = points[i] as readonly [number, number];
        const [bx, by] = points[(i + 1) % points.length] as readonly [number, number];
        if (ay <= cy !== by <= cy) xs.push(ax + ((cy - ay) / (by - ay)) * (bx - ax));
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const from = Math.max(0, Math.ceil((xs[i] as number) - 0.5));
        const to = Math.min(this.size - 1, Math.floor((xs[i + 1] as number) - 0.5));
        for (let x = from; x <= to; x++) paint(x, y);
      }
    }
  }

  private glyph(x: number, y: number, rows: readonly number[], width: number, scale: number, c: Rgb): void {
    rows.forEach((bits, r) => {
      for (let k = 0; k < width; k++) {
        if ((bits >> (width - 1 - k)) & 1) for (let j = 0; j < scale; j++) for (let i = 0; i < scale; i++) this.blend(x + k * scale + i, y + r * scale + j, c, 1);
      }
    });
  }

  /** Nombre entier positif centré en (cx, cy). */
  number(cx: number, cy: number, value: number, scale: number, c: Rgb): void {
    const text = String(Math.max(0, Math.floor(value)));
    const width = text.length * 4 * scale - scale;
    [...text].forEach((ch, i) => this.glyph(Math.round(cx - width / 2) + i * 4 * scale, Math.round(cy - 2.5 * scale), DIGITS[Number(ch)] as readonly number[], 3, scale, c));
  }

  letterN(cx: number, cy: number, scale: number, c: Rgb): void {
    this.glyph(Math.round(cx - 2.5 * scale), Math.round(cy - 2.5 * scale), LETTER_N, 5, scale, c);
  }
}
