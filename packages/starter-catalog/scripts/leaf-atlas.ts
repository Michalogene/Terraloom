/**
 * Atlas de rameau composé à partir de feuilles SCANNÉES (ambientCG « Leaf Set 009 », CC0) : un rameau de
 * feuilles caduques sur fond transparent, posé tel quel sur une carte en UV `atlas` ([0, 1]², V vers le
 * haut du monde : le pétiole du rameau en bas de l'image), comme l'atlas procédural qu'il remplace
 * (blender-sdk, `textures.leaf_atlas`).
 *
 *   - les feuilles sont découpées dans la planche par leur opacité (composantes connexes), pétiole en bas ;
 *   - chacune est tournée, mise à l'échelle et posée le long d'une tige, en alternance (PRNG des contrats,
 *     graine fixe : déterministe) ; les normales tournent avec la feuille ;
 *   - l'albédo est étalonné vers celui d'une feuille verte réelle (le scan, éclairé pour la prise de
 *     vue, est 2 à 3 fois trop clair) ;
 *   - les pixels transparents portent la couleur moyenne (aucun liseré sombre au filtrage ni aux mipmaps).
 *
 * Sorties : baseColor RGBA sRGB (alpha = couverture), normale RGB OpenGL, ORM (R occlusion = 1,
 * G rugosité du scan, B métal = 0).
 */
import { createRng, deriveSeed } from "@terraloom/contracts";
import { linearToSrgb8, srgbToLinear, type Raster } from "./images";

export interface LeafSheet {
  color: Raster;
  opacity: Raster;
  normal: Raster;
  roughness: Raster;
}

export interface LeafAtlas {
  baseColor: Raster;
  normal: Raster;
  orm: Raster;
}

/** Albédo linéaire moyen visé (feuille de chêne ou de noisetier, face supérieure, en été). */
export const LEAF_TARGET_ALBEDO: readonly [number, number, number] = [0.07, 0.14, 0.022];
const STEM_COLOR: readonly [number, number, number] = [0.085, 0.07, 0.035];
const STEM_ROUGHNESS = 0.75;
const SS = 3;

interface SourceLeaf {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Pied du pétiole (px de la planche). */
  baseX: number;
  baseY: number;
  height: number;
}

/** Feuilles de la planche : composantes connexes de l'opacité, de la plus haute à la plus basse puis de gauche à droite. */
export function findLeaves(opacity: Raster): SourceLeaf[] {
  const { width: w, height: h } = opacity;
  const label = new Int32Array(w * h).fill(-1);
  const leaves: SourceLeaf[] = [];
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (label[start] !== -1 || (opacity.data[start] as number) < 128) continue;
    const id = leaves.length;
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    let count = 0;
    stack.push(start);
    label[start] = id;
    while (stack.length > 0) {
      const p = stack.pop() as number;
      const x = p % w;
      const y = (p - x) / w;
      count++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (const q of [p - 1, p + 1, p - w, p + w]) {
        if (q < 0 || q >= w * h || label[q] !== -1 || (opacity.data[q] as number) < 128) continue;
        if ((q === p - 1 && x === 0) || (q === p + 1 && x === w - 1)) continue;
        label[q] = id;
        stack.push(q);
      }
    }
    // Pied du pétiole : moyenne des pixels opaques de la dernière ligne de la composante.
    let sx = 0;
    let n = 0;
    for (let x = x0; x <= x1; x++) {
      if (label[y1 * w + x] === id) {
        sx += x;
        n++;
      }
    }
    leaves.push({ x0, y0, x1, y1, baseX: sx / n, baseY: y1, height: y1 - y0 + 1 });
    if (count < (w * h) / 400) leaves.pop(); // poussière
  }
  if (leaves.length === 0) throw new Error("aucune feuille trouvée dans la planche");
  return leaves;
}

function sample(img: Raster, x: number, y: number, c: number): number {
  const fx = Math.min(img.width - 1, Math.max(0, x - 0.5));
  const fy = Math.min(img.height - 1, Math.max(0, y - 0.5));
  const ix = Math.min(img.width - 2, Math.floor(fx));
  const iy = Math.min(img.height - 2, Math.floor(fy));
  const tx = fx - ix;
  const ty = fy - iy;
  const at = (xx: number, yy: number) => img.data[(yy * img.width + xx) * img.channels + c] as number;
  return (at(ix, iy) * (1 - tx) + at(ix + 1, iy) * tx) * (1 - ty) + (at(ix, iy + 1) * (1 - tx) + at(ix + 1, iy + 1) * tx) * ty;
}

interface Layer {
  /** Couleur linéaire prémultipliée, couverture, normale prémultipliée, rugosité prémultipliée. */
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  a: Float32Array;
  nx: Float32Array;
  ny: Float32Array;
  nz: Float32Array;
  rough: Float32Array;
}

function over(layer: Layer, i: number, col: readonly [number, number, number], a: number, n: readonly [number, number, number], rough: number): void {
  const k = 1 - a;
  layer.r[i] = col[0] * a + (layer.r[i] as number) * k;
  layer.g[i] = col[1] * a + (layer.g[i] as number) * k;
  layer.b[i] = col[2] * a + (layer.b[i] as number) * k;
  layer.nx[i] = n[0] * a + (layer.nx[i] as number) * k;
  layer.ny[i] = n[1] * a + (layer.ny[i] as number) * k;
  layer.nz[i] = n[2] * a + (layer.nz[i] as number) * k;
  layer.rough[i] = rough * a + (layer.rough[i] as number) * k;
  layer.a[i] = a + (layer.a[i] as number) * k;
}

/** Compose l'atlas (`size` px de côté) à partir de la planche de feuilles. */
export function composeLeafAtlas(sheet: LeafSheet, size: number, seed: number): LeafAtlas {
  const rng = createRng(deriveSeed(seed, "texture:leaf_atlas_scan"));
  const sources = findLeaves(sheet.opacity);
  // Étalonnage : gain par canal, de la moyenne linéaire du scan vers l'albédo visé.
  const mean = [0, 0, 0];
  let covered = 0;
  for (let i = 0; i < sheet.color.width * sheet.color.height; i++) {
    if ((sheet.opacity.data[i] as number) < 128) continue;
    for (let c = 0; c < 3; c++) mean[c] = (mean[c] as number) + srgbToLinear(sheet.color.data[i * 3 + c] as number);
    covered++;
  }
  const gain = mean.map((m, c) => (LEAF_TARGET_ALBEDO[c] as number) / Math.max(1e-6, (m as number) / covered));

  const n = size * SS;
  const layer: Layer = { r: new Float32Array(n * n), g: new Float32Array(n * n), b: new Float32Array(n * n), a: new Float32Array(n * n), nx: new Float32Array(n * n), ny: new Float32Array(n * n), nz: new Float32Array(n * n), rough: new Float32Array(n * n) };

  // Tige : polyligne du bas vers le haut (même disposition que l'atlas procédural).
  const s = size;
  const bend = (rng() - 0.5) * 0.08 * s;
  const stem: Array<[number, number]> = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    stem.push([0.5 * s + bend * Math.sin(Math.PI * t) + 0.02 * s * Math.sin(3.1 * t + 1), s * (0.985 - 0.7 * t)]);
  }
  const stroke = (ax: number, ay: number, bx: number, by: number, width: number) => {
    const r = Math.max(width * 0.5, 0.5) * SS;
    const [px0, py0, px1, py1] = [ax * SS, ay * SS, bx * SS, by * SS];
    const minX = Math.max(0, Math.floor(Math.min(px0, px1) - r));
    const maxX = Math.min(n - 1, Math.ceil(Math.max(px0, px1) + r));
    const minY = Math.max(0, Math.floor(Math.min(py0, py1) - r));
    const maxY = Math.min(n - 1, Math.ceil(Math.max(py0, py1) + r));
    const dx = px1 - px0;
    const dy = py1 - py0;
    const len2 = dx * dx + dy * dy || 1;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const t = Math.min(1, Math.max(0, ((x + 0.5 - px0) * dx + (y + 0.5 - py0) * dy) / len2));
        const d = Math.hypot(x + 0.5 - (px0 + t * dx), y + 0.5 - (py0 + t * dy));
        if (d <= r) over(layer, y * n + x, STEM_COLOR, 1, [0, 0, 1], STEM_ROUGHNESS);
      }
    }
  };
  for (let i = 0; i < stem.length - 1; i++) {
    const [x0, y0] = stem[i] as [number, number];
    const [x1, y1] = stem[i + 1] as [number, number];
    stroke(x0, y0, x1, y1, (0.012 - (0.008 * i) / (stem.length - 1)) * size);
  }

  const count = 15;
  for (let k = 0; k < count; k++) {
    const t = 0.12 + (0.84 * k) / (count - 1);
    const i = Math.min(15, Math.floor(t * 16));
    const [x0, y0] = stem[i] as [number, number];
    const [x1, y1] = stem[i + 1] as [number, number];
    const f = t * 16 - i;
    const bx = x0 + (x1 - x0) * f;
    const by = y0 + (y1 - y0) * f;
    const side = k % 2 === 0 ? -1 : 1;
    const last = k === count - 1;
    const angle = last ? 0 : side * ((46 + 24 * rng() + 14 * (1 - t)) * Math.PI) / 180;
    let sx = x1 - x0;
    let sy = y1 - y0;
    const ln = Math.hypot(sx, sy) || 1;
    sx /= ln;
    sy /= ln;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const dx = sx * ca - sy * sa;
    const dy = sx * sa + sy * ca;
    const length = s * (0.29 + 0.07 * rng()) * (0.8 + 0.25 * Math.sin(Math.PI * t)) * (last ? 0.8 : 1);
    const src = sources[Math.floor(rng() * sources.length)] as SourceLeaf;
    const shade = 0.82 + 0.3 * rng();
    // Feuille retournée (miroir gauche-droite) une fois sur deux : plus de variété avec six feuilles.
    const mirror = rng() < 0.5 ? -1 : 1;
    // pétiole court, puis la feuille dont le pied est au bout du pétiole
    const px = bx + dx * 0.06 * length;
    const py = by + dy * 0.06 * length;
    stroke(bx, by, px, py, 0.004 * size);
    const scale = length / src.height;
    // Rotation image (y vers le bas) qui envoie le haut de la feuille (0, −1) sur (dx, dy).
    const r00 = -dy;
    const r01 = -dx;
    const r10 = dx;
    const r11 = -dy;
    const corners = [
      [src.x0 - 2, src.y0 - 2],
      [src.x1 + 2, src.y0 - 2],
      [src.x0 - 2, src.y1 + 2],
      [src.x1 + 2, src.y1 + 2],
    ].map(([cx, cy]) => {
      const ux = mirror * ((cx as number) - src.baseX) * scale;
      const uy = ((cy as number) - src.baseY) * scale;
      return [(px + r00 * ux + r01 * uy) * SS, (py + r10 * ux + r11 * uy) * SS];
    });
    const minX = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0] as number))));
    const maxX = Math.min(n - 1, Math.ceil(Math.max(...corners.map((c) => c[0] as number))));
    const minY = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1] as number))));
    const maxY = Math.min(n - 1, Math.ceil(Math.max(...corners.map((c) => c[1] as number))));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        // inverse : (x, y) -> point de la planche
        const ux = (x + 0.5) / SS - px;
        const uy = (y + 0.5) / SS - py;
        const lx = (r00 * ux + r10 * uy) / scale;
        const ly = (r01 * ux + r11 * uy) / scale;
        const qx = src.baseX + mirror * lx;
        const qy = src.baseY + ly;
        if (qx < src.x0 - 1 || qx > src.x1 + 1 || qy < src.y0 - 1 || qy > src.y1 + 1) continue;
        const a = sample(sheet.opacity, qx, qy, 0) / 255;
        if (a <= 0.002) continue;
        const col: [number, number, number] = [0, 1, 2].map((c) => Math.min(1, srgbToLinear(Math.round(sample(sheet.color, qx, qy, c))) * (gain[c] as number) * shade)) as [number, number, number];
        // Normale OpenGL de la planche, tournée avec la feuille (repère x à droite, y en haut).
        const nx = mirror * (sample(sheet.normal, qx, qy, 0) / 127.5 - 1);
        const ny = sample(sheet.normal, qx, qy, 1) / 127.5 - 1;
        const nz = sample(sheet.normal, qx, qy, 2) / 127.5 - 1;
        const rx = -dy * nx + dx * ny;
        const ry = -dx * nx - dy * ny;
        over(layer, y * n + x, col, a, [rx, ry, nz], sample(sheet.roughness, qx, qy, 0) / 255);
      }
    }
  }

  // Réduction du suréchantillonnage, couleur moyenne dans les pixels transparents.
  const px = size * size;
  const lin = new Float32Array(px * 4);
  const nrm = new Float32Array(px * 3);
  const rgh = new Float32Array(px);
  const acc = [0, 0, 0, 0];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let nx = 0;
      let ny = 0;
      let nz = 0;
      let ro = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const i = (y * SS + sy) * n + x * SS + sx;
          r += layer.r[i] as number;
          g += layer.g[i] as number;
          b += layer.b[i] as number;
          a += layer.a[i] as number;
          nx += layer.nx[i] as number;
          ny += layer.ny[i] as number;
          nz += layer.nz[i] as number;
          ro += layer.rough[i] as number;
        }
      }
      const o = y * size + x;
      a /= SS * SS;
      if (a > 0) {
        const k = 1 / (a * SS * SS);
        lin.set([r * k, g * k, b * k, a], o * 4);
        nrm.set([nx * k, ny * k, nz * k], o * 3);
        rgh[o] = ro * k;
        if (a >= 0.5) {
          acc[0] = (acc[0] as number) + r * k;
          acc[1] = (acc[1] as number) + g * k;
          acc[2] = (acc[2] as number) + b * k;
          acc[3] = (acc[3] as number) + 1;
        }
      }
    }
  }
  const avg = [0, 1, 2].map((c) => (acc[c] as number) / Math.max(1, acc[3] as number));
  let roughAvg = 0;
  let roughN = 0;
  for (let o = 0; o < px; o++) {
    if ((lin[o * 4 + 3] as number) >= 0.5) {
      roughAvg += rgh[o] as number;
      roughN++;
    }
  }
  roughAvg = roughN > 0 ? roughAvg / roughN : 0.5;
  const baseColor = new Uint8Array(px * 4);
  const normal = new Uint8Array(px * 3);
  const orm = new Uint8Array(px * 3);
  for (let o = 0; o < px; o++) {
    const a = lin[o * 4 + 3] as number;
    for (let c = 0; c < 3; c++) baseColor[o * 4 + c] = linearToSrgb8((avg[c] as number) * (1 - a) + (lin[o * 4 + c] as number) * a);
    baseColor[o * 4 + 3] = Math.round(a * 255);
    let nx = (nrm[o * 3] as number) * a;
    let ny = (nrm[o * 3 + 1] as number) * a;
    let nz = (nrm[o * 3 + 2] as number) * a + (1 - a);
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    normal.set([Math.round((nx + 1) * 127.5), Math.round((ny + 1) * 127.5), Math.round((nz + 1) * 127.5)], o * 3);
    orm.set([255, Math.round(((rgh[o] as number) * a + roughAvg * (1 - a)) * 255), 0], o * 3);
  }
  return {
    baseColor: { width: size, height: size, channels: 4, data: baseColor },
    normal: { width: size, height: size, channels: 3, data: normal },
    orm: { width: size, height: size, channels: 3, data: orm },
  };
}
