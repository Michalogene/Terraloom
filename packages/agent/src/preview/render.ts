/**
 * Aperçu vu du dessus d'un monde résolu : PNG calculé par le processeur, Nord en haut (ligne 0 = −Z),
 * Est à droite. Sol (couleurs de secours des matériaux, relief ombré), eau, routes, instances à leur
 * emprise réelle, lieux numérotés (voir `legend`). Déterministe : même monde, mêmes octets.
 *
 * C'est un PLAN, pas un rendu : il montre la disposition, pas l'aspect dans le moteur.
 */
import { readInstance, sampleTerrainHeight, type AssetManifest, type InstanceLayer, type WorldSolution } from "@terraloom/contracts";
import { encodePng } from "@terraloom/exporters";
import { Canvas, scaleRgb, toRgb, type Rgb } from "./canvas";

export const PREVIEW_MIN_PX = 256;
export const PREVIEW_MAX_PX = 1536;
/** Une réponse MCP (texte et image en base64) doit rester sous 1 Mio : limite de certains hôtes. */
export const PREVIEW_DEFAULT_PX = 640;

export interface PreviewLegendItem {
  number: number;
  kind: "settlement" | "poi";
  id: string;
}

export interface Preview {
  png: Uint8Array;
  sizePx: number;
  metersPerPixel: number;
  /** Longueur de la barre d'échelle dessinée en bas à gauche. */
  scaleBarM: number;
  legend: PreviewLegendItem[];
  /** Le point d'apparition est dessiné (disque rouge cerclé de blanc). */
  spawnShown: boolean;
}

const DEEP: Rgb = [24, 58, 92];
const SHALLOW: Rgb = [70, 122, 150];
const ROAD_EDGE: Rgb = [58, 50, 40];
const ROAD: Rgb = [206, 188, 150];
const BRIDGE: Rgb = [120, 92, 62];
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [20, 20, 20];
const SPAWN: Rgb = [214, 48, 42];
const SETTLEMENT: Rgb = [40, 40, 44];
const POI: Rgb = [128, 44, 92];
const DRAW_ORDER: readonly InstanceLayer[] = ["rock", "vegetation", "prop", "infrastructure", "building"];
/** Sans matériau connu : gris neutre. */
const NO_MATERIAL: Rgb = [128, 128, 122];
const MAX_LABELS = 40;

/** Demi-emprise au sol (x, z) d'un asset à l'échelle 1. */
function halfExtents(a: AssetManifest): { hx: number; hz: number; round: boolean } {
  const boxX = (a.bounds.max[0] - a.bounds.min[0]) / 2;
  const boxZ = (a.bounds.max[2] - a.bounds.min[2]) / 2;
  const round = a.category.startsWith("vegetation") || a.category === "rock";
  return { hx: Math.max(0.1, boxX), hz: Math.max(0.1, boxZ), round };
}

/** Couleur vue du dessus : la forme proxy dont le sommet est le plus haut. */
function topColor(a: AssetManifest): Rgb {
  let best = a.proxy[0];
  let top = -Infinity;
  for (const p of a.proxy) {
    const y = p.offset[1] + p.size[1] / 2;
    if (y > top) {
      top = y;
      best = p;
    }
  }
  return best ? toRgb(best.color) : NO_MATERIAL;
}

function niceLength(target: number): number {
  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(1, target))));
  return [5, 2, 1].map((k) => k * pow).find((v) => v <= target) ?? pow;
}

export function renderPreview(world: WorldSolution, sizePx: number = PREVIEW_DEFAULT_PX): Preview {
  const n = Math.min(PREVIEW_MAX_PX, Math.max(PREVIEW_MIN_PX, Math.round(sizePx)));
  const canvas = new Canvas(n);
  const t = world.terrain;
  const size = t.sizeM;
  const mpp = size / n;
  const px = (m: number): number => (m + size / 2) / mpp;
  const at = (p: readonly number[]): [number, number] => [px(p[0] as number), px(p[p.length - 1] as number)];

  // ---- sol
  const layers = t.layers.map((l) => {
    const m = world.palette.materials[l.materialId];
    return m ? toRgb(m.fallback.baseColor) : NO_MATERIAL;
  });
  const L = layers.length;
  const s = t.splatResolution;
  const step = Math.max(mpp, size / (t.resolution - 1));
  const span = Math.max(1, t.maxHeightM - t.minHeightM);
  for (let y = 0; y < n; y++) {
    const z = (y + 0.5) * mpp - size / 2;
    const row = Math.min(s - 1, Math.floor(((y + 0.5) / n) * s));
    for (let x = 0; x < n; x++) {
      const wx = (x + 0.5) * mpp - size / 2;
      const col = Math.min(s - 1, Math.floor(((x + 0.5) / n) * s));
      const o = (row * s + col) * L;
      let r = 0;
      let g = 0;
      let b = 0;
      let w = 0;
      for (let k = 0; k < L; k++) {
        const weight = t.splat[o + k] as number;
        const c = layers[k] as Rgb;
        r += c[0] * weight;
        g += c[1] * weight;
        b += c[2] * weight;
        w += weight;
      }
      const ground: Rgb = w > 0 ? [r / w, g / w, b / w] : (layers[0] as Rgb);
      const h = sampleTerrainHeight(t, wx, z);
      if (t.seaLevelM !== null && h < t.seaLevelM) {
        const k = Math.min(1, (t.seaLevelM - h) / Math.max(4, span * 0.25));
        canvas.set(x, y, [SHALLOW[0] + (DEEP[0] - SHALLOW[0]) * k, SHALLOW[1] + (DEEP[1] - SHALLOW[1]) * k, SHALLOW[2] + (DEEP[2] - SHALLOW[2]) * k]);
        continue;
      }
      // Ombrage de relief conventionnel des cartes : lumière du nord-ouest, à 45°.
      const dx = (sampleTerrainHeight(t, wx + step, z) - sampleTerrainHeight(t, wx - step, z)) / (2 * step);
      const dz = (sampleTerrainHeight(t, wx, z + step) - sampleTerrainHeight(t, wx, z - step)) / (2 * step);
      const inv = 1 / Math.sqrt(dx * dx + dz * dz + 1);
      const light = Math.max(0, (dx * 0.5 + dz * 0.5 + Math.SQRT1_2) * inv);
      const altitude = (h - t.minHeightM) / span;
      canvas.set(x, y, scaleRgb(ground, (0.35 + 0.95 * light) * (0.9 + 0.2 * altitude)));
    }
  }

  // ---- eau intérieure
  for (const lake of world.water.lakes) {
    canvas.polygon(lake.polygon.map(at), (x, y) => {
      const depth = lake.surfaceLevelM - sampleTerrainHeight(t, (x + 0.5) * mpp - size / 2, (y + 0.5) * mpp - size / 2);
      const k = Math.min(1, Math.max(0, depth) / 8);
      canvas.set(x, y, [SHALLOW[0] + (DEEP[0] - SHALLOW[0]) * k, SHALLOW[1] + (DEEP[1] - SHALLOW[1]) * k, SHALLOW[2] + (DEEP[2] - SHALLOW[2]) * k]);
    });
  }
  for (const river of world.water.rivers) canvas.polyline(river.points.map(at), Math.max(1.5, river.widthM / mpp), SHALLOW);

  // ---- routes
  const width = (w: number): number => Math.max(1.4, w / mpp);
  for (const r of world.roads.segments) canvas.polyline(r.points.map(at), width(r.widthM) + 1.6, ROAD_EDGE, 0.55);
  for (const r of world.roads.segments) canvas.polyline(r.points.map(at), width(r.widthM), r.isBridge ? BRIDGE : ROAD);

  // ---- instances, du sol vers les toits
  for (const layer of DRAW_ORDER) {
    for (const batch of world.instances) {
      if (batch.layer !== layer) continue;
      const asset = world.palette.assets[batch.assetId];
      if (!asset) continue;
      const { hx, hz, round } = halfExtents(asset);
      const color = topColor(asset);
      for (let i = 0; i < batch.count; i++) {
        const { position, rotation, scale } = readInstance(batch, i);
        const cx = px(position[0]);
        const cy = px(position[2]);
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
        if (round) {
          const radius = ((hx * scale[0] + hz * scale[2]) / 2) / mpp;
          // Plus petit qu'un pixel : la surface devient de l'opacité, la densité reste juste.
          const alpha = Math.min(1, Math.max(0.12, radius * 1.6));
          if (radius > 1.2) canvas.disk(cx + radius * 0.35, cy + radius * 0.35, radius, BLACK, 0.22);
          canvas.disk(cx, cy, Math.max(0.35, radius * 0.9), color, alpha * 0.92);
        } else {
          const [qx, qy, qz, qw] = rotation;
          const ux = 1 - 2 * (qy * qy + qz * qz); // axe X local projeté sur (X, Z)
          const uy = 2 * (qx * qz - qy * qw);
          const len = Math.hypot(ux, uy) || 1;
          const w = Math.max(layer === "building" ? 0.9 : 0.4, (hx * scale[0]) / mpp);
          const d = Math.max(layer === "building" ? 0.9 : 0.4, (hz * scale[2]) / mpp);
          if (layer === "building") canvas.rect(cx, cy, w + 0.7, d + 0.7, ux / len, uy / len, BLACK, 0.75);
          canvas.rect(cx, cy, w, d, ux / len, uy / len, color);
        }
      }
    }
  }

  // ---- lieux numérotés
  const legend: PreviewLegendItem[] = [];
  const glyph = Math.max(1, Math.round(n / 384));
  const badge = (p: readonly number[], kind: PreviewLegendItem["kind"], id: string, color: Rgb, ringM: number | null): void => {
    const [cx, cy] = at(p);
    if (ringM !== null) canvas.ring(cx, cy, Math.max(4, ringM / mpp), 1.5, WHITE, 0.8);
    if (legend.length >= MAX_LABELS) return;
    const number = legend.length + 1;
    legend.push({ number, kind, id });
    const r = glyph * 5.5;
    const ly = Math.min(n - r - 2, Math.max(r + 2, cy - (ringM !== null ? Math.max(4, ringM / mpp) : 0) - r));
    const lx = Math.min(n - r - 2, Math.max(r + 2, cx));
    canvas.disk(lx, ly, r + 1.2, WHITE);
    canvas.disk(lx, ly, r, color);
    canvas.number(lx, ly, number, glyph, WHITE);
  };
  for (const p of world.settlements) badge(p.center, "settlement", p.id, SETTLEMENT, p.radiusM);
  for (const p of world.pois) badge(p.position, "poi", p.id, POI, null);
  const spawn = world.gameplay.spawnPoints[0];
  if (spawn) {
    const [cx, cy] = at(spawn.position);
    canvas.disk(cx, cy, glyph * 2.6 + 1.4, WHITE);
    canvas.disk(cx, cy, glyph * 2.6, SPAWN);
  }

  // ---- échelle et nord
  const scaleBarM = niceLength(size / 4);
  const barPx = scaleBarM / mpp;
  const m = glyph * 8;
  canvas.rect(m + barPx / 2, n - m, barPx / 2 + 1, glyph * 1.5 + 1, 1, 0, BLACK, 0.8);
  canvas.rect(m + barPx / 2, n - m, barPx / 2, glyph * 1.5, 1, 0, WHITE);
  canvas.number(m + barPx / 2 + 1, n - m - glyph * 6 + 1, scaleBarM, glyph, BLACK);
  canvas.number(m + barPx / 2, n - m - glyph * 6, scaleBarM, glyph, WHITE);
  canvas.disk(n - m - glyph * 2, m + glyph * 2, glyph * 5, WHITE, 0.9);
  canvas.letterN(n - m - glyph * 2, m + glyph * 2, glyph, BLACK);

  return { png: encodePng({ width: n, height: n, channels: 3, data: canvas.data }), sizePx: n, metersPerPixel: Math.round(mpp * 1000) / 1000, scaleBarM, legend, spawnShown: spawn !== undefined };
}
