/**
 * Maillages du COUVERT DE SOL 3D (lot 3B) : touffes d'herbe, fougère, mousse, brindilles. Géométrie
 * GÉNÉRÉE ici (aucun modèle tiers : les modèles Poly Haven dépassent de loin le budget
 * `vegetation_ground` de 600 triangles), texturée par les scans Poly Haven tels que publiés : chaque
 * carte vise un rectangle de l'atlas de l'éditeur (UV `atlas`, v vers le bas comme l'image).
 *
 * Normales : douces et tournées vers le haut, en DÔME (n = normalise(x·k, 1, z·k) autour du pied), et
 * non perpendiculaires aux cartes : des plans croisés éclairés comme un volume, sans cassure d'ombre
 * entre deux cartes (AgX, SSAO). Les brindilles, de vrais petits cylindres, gardent les leurs.
 *
 * Sortie : GLB 2.0 minimal (POSITION, NORMAL, TEXCOORD_0, indices 16 bits), une primitive par
 * emplacement matériau, matériau glTF nommé comme l'emplacement (convention du blender-sdk) ; Y-up,
 * mètres, pivot au pied. Déterministe : PRNG des contrats, graine fixe par asset.
 */
import { createRng, deriveSeed, type Vec3 } from "@terraloom/contracts";

// ---------- atlas des scans (rectangles mesurés sur les cartes alpha publiées, en UV de l'image) ----------

export interface UvRect {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}
const rect = (u0: number, v0: number, u1: number, v1: number): UvRect => ({ u0, v0, u1, v1 });

/** `grass_medium_01` : touffes entières photographiées de profil (rangée du bas de l'atlas). */
export const GRASS_CLUMPS_LARGE: readonly UvRect[] = [rect(0.2, 0.74, 0.49, 0.885), rect(0.595, 0.755, 0.815, 0.865), rect(0.25, 0.885, 0.5, 0.975)];
export const GRASS_CLUMPS_SMALL: readonly UvRect[] = [rect(0.033, 0.871, 0.203, 0.975), rect(0.58, 0.865, 0.79, 0.975)];
/** `fern_02` : frondes entières, pointe en haut (le triangle de la quatrième frande est évité). */
export const FERN_FRONDS: readonly UvRect[] = [rect(0.314, 0.025, 0.457, 0.764), rect(0.508, 0.027, 0.66, 0.5), rect(0.09, 0.111, 0.236, 0.949), rect(0.514, 0.512, 0.629, 0.967)];
/** `moss_01` : brins de mousse, pied en bas. */
export const MOSS_SPRIGS: readonly UvRect[] = [
  rect(0.057, 0.645, 0.207, 0.838),
  rect(0.264, 0.652, 0.428, 0.891),
  rect(0.488, 0.625, 0.607, 0.891),
  rect(0.705, 0.646, 0.869, 0.885),
  rect(0.049, 0.09, 0.158, 0.26),
  rect(0.828, 0.172, 0.938, 0.342),
];
/** `dry_branches_medium_01` : bande d'écorce verticale de l'atlas. */
export const BARK_STRIP: UvRect = rect(0.4, 0.05, 0.48, 0.95);

// ---------- construction ----------

export interface Primitive {
  slot: string;
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}

export interface CoverMesh {
  primitives: Primitive[];
  triangles: number;
  bounds: { min: Vec3; max: Vec3 };
}

function primitive(slot: string): Primitive {
  return { slot, positions: [], normals: [], uvs: [], indices: [] };
}

function vertex(p: Primitive, pos: Vec3, n: Vec3, uv: [number, number]): number {
  const l = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) || 1;
  p.positions.push(pos[0], pos[1], pos[2]);
  p.normals.push(n[0] / l, n[1] / l, n[2] / l);
  p.uvs.push(uv[0], uv[1]);
  return p.positions.length / 3 - 1;
}

/** Normale en dôme : vers le haut, inclinée vers l'extérieur avec la distance au pied. */
const dome = (pos: Vec3, k: number): Vec3 => [pos[0] * k, 1, pos[2] * k];

/** Bande de quadrilatères entre deux rangées de sommets (indices i0..i0+cols, puis la rangée suivante). */
function strip(p: Primitive, rows: number[][]): void {
  for (let r = 0; r + 1 < rows.length; r++) {
    const a = rows[r]!;
    const b = rows[r + 1]!;
    for (let c = 0; c + 1 < a.length; c++) p.indices.push(a[c]!, b[c]!, a[c + 1]!, a[c + 1]!, b[c]!, b[c + 1]!);
  }
}

function finish(primitives: Primitive[]): CoverMesh {
  const min: Vec3 = [Infinity, 0, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let triangles = 0;
  for (const p of primitives) {
    triangles += p.indices.length / 3;
    for (let i = 0; i < p.positions.length; i += 3) {
      for (const a of [0, 1, 2] as const) {
        const v = p.positions[i + a]!;
        if (a !== 1) min[a] = Math.min(min[a], v);
        max[a] = Math.max(max[a], v);
      }
    }
  }
  const r = (v: number) => Math.round(v * 1e4) / 1e4 + 0;
  return { primitives, triangles, bounds: { min: [r(min[0]), 0, r(min[2])], max: [r(max[0]), r(max[1]), r(max[2])] } };
}

/**
 * Carte verticale de touffe : `rows` rangées, légère inclinaison vers l'extérieur et courbure, centrée
 * sur le pied, orientée par (cos, sin) de son lacet.
 */
function clumpCard(p: Primitive, r: UvRect, heightM: number, yaw: [number, number], lean: number, offset: [number, number], rows: number, domeK: number): void {
  const aspect = ((r.u1 - r.u0) / (r.v1 - r.v0)) * 1; // atlas carré
  const width = heightM * aspect;
  const [c, s] = yaw;
  // axe de la carte (largeur) et normale du plan (vers laquelle elle penche)
  const ax: [number, number] = [c, s];
  const nx: [number, number] = [-s, c];
  const grid: number[][] = [];
  for (let k = 0; k <= rows; k++) {
    const t = k / rows; // 0 en bas
    const bend = lean * t * t * heightM;
    const y = heightM * t * (1 - 0.06 * t);
    const row: number[] = [];
    for (const side of [-0.5, 0.5]) {
      const w = side * width * (1 + 0.12 * t);
      const pos: Vec3 = [offset[0] + ax[0] * w + nx[0] * bend, y, offset[1] + ax[1] * w + nx[1] * bend];
      const u = side < 0 ? r.u0 : r.u1;
      const v = r.v1 - t * (r.v1 - r.v0);
      row.push(vertex(p, pos, dome(pos, domeK), [u, v]));
    }
    grid.push(row);
  }
  strip(p, grid);
}

const yawOf = (deg: number): [number, number] => {
  const a = (deg * Math.PI) / 180;
  return [Math.cos(a), Math.sin(a)];
};

/** Touffe d'herbe : `cards` cartes croisées, chacune une touffe photographiée de l'atlas. */
export function grassClump(seed: number, rects: readonly UvRect[], cards: number, heightM: number): CoverMesh {
  const rng = createRng(deriveSeed(seed, "grass"));
  const p = primitive("foliage.grass");
  const base = rng() * 180;
  for (let i = 0; i < cards; i++) {
    const r = rects[i % rects.length]!;
    const yaw = yawOf(base + (180 / cards) * i + (rng() - 0.5) * 20);
    const h = heightM * (0.85 + 0.3 * rng());
    const off: [number, number] = [(rng() - 0.5) * 0.08, (rng() - 0.5) * 0.08];
    clumpCard(p, r, h, yaw, (rng() - 0.5) * 0.25, off, 3, 1.6);
  }
  return finish([p]);
}

/** Fougère : frondes rayonnantes, arquées (montée puis retombée), folioles tournées vers le ciel. */
export function fern(seed: number, fronds: number, lengthM: number): CoverMesh {
  const rng = createRng(deriveSeed(seed, "fern"));
  const p = primitive("foliage.fern");
  const segments = 6;
  const base = rng() * 360;
  for (let i = 0; i < fronds; i++) {
    const r = FERN_FRONDS[i % FERN_FRONDS.length]!;
    const L = lengthM * (0.75 + 0.35 * rng()) * ((r.v1 - r.v0) / 0.74);
    const width = L * ((r.u1 - r.u0) / (r.v1 - r.v0));
    const [c, s] = yawOf(base + (360 / fronds) * i + (rng() - 0.5) * 30);
    const rise = 1.05 + 0.35 * rng(); // vigueur de la montée
    const roll = 0.18 + 0.1 * rng(); // les folioles relèvent un peu les bords (en V)
    const grid: number[][] = [];
    for (let k = 0; k <= segments; k++) {
      const t = k / segments;
      const d = L * (0.12 + 0.7 * t);
      const y = L * (rise * t - 0.8 * t * t) + 0.02;
      const taper = 1 - 0.35 * t;
      const row: number[] = [];
      for (const side of [-0.5, 0.5]) {
        const w = side * width * taper;
        const pos: Vec3 = [c * d - s * w, y + Math.abs(w) * roll, s * d + c * w];
        row.push(vertex(p, pos, dome(pos, 0.9), [side < 0 ? r.u0 : r.u1, r.v1 - t * (r.v1 - r.v0)]));
      }
      grid.push(row);
    }
    strip(p, grid);
  }
  return finish([p]);
}

/** Coussin de mousse : petites cartes croisées serrées dans un disque. */
export function moss(seed: number, sprigs: number, radiusM: number, heightM: number): CoverMesh {
  const rng = createRng(deriveSeed(seed, "moss"));
  const p = primitive("foliage.moss");
  for (let i = 0; i < sprigs; i++) {
    // disque de Vogel : répartition régulière, sans tirage de rejet
    const a = i * 2.399963229728653;
    const rr = radiusM * Math.sqrt((i + 0.5) / sprigs);
    const off: [number, number] = [Math.cos(a) * rr, Math.sin(a) * rr];
    const edge = 1 - 0.55 * (rr / radiusM) ** 2; // coussin bombé : plus bas au bord
    const h = heightM * edge * (0.75 + 0.5 * rng());
    const r = MOSS_SPRIGS[Math.floor(rng() * MOSS_SPRIGS.length)]!;
    const yaw = rng() * 180;
    clumpCard(p, r, h, yawOf(yaw), 0.2, off, 1, 3);
    clumpCard(p, r, h, yawOf(yaw + 90), -0.2, off, 1, 3);
  }
  return finish([p]);
}

/** Brindilles tombées : petits prismes à 5 faces, une ramification chacune, couchés sur le sol. */
export function twigs(seed: number, count: number): CoverMesh {
  const rng = createRng(deriveSeed(seed, "twigs"));
  const p = primitive("bark.branch");
  const SIDES = 5;
  const branch = (from: Vec3, dir: [number, number], length: number, radius: number, segments: number): void => {
    const grid: number[][] = [];
    let [x, y, z] = from;
    let [dx, dz] = dir;
    const step = length / segments;
    let along = 0;
    for (let k = 0; k <= segments; k++) {
      const rad = radius * (1 - 0.55 * (k / segments));
      const row: number[] = [];
      // repère : tangente (dx, 0, dz), côté (−dz, 0, dx), haut (0, 1, 0)
      for (let j = 0; j <= SIDES; j++) {
        const a = (j / SIDES) * 2 * Math.PI;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const n: Vec3 = [-dz * ca, sa, dx * ca];
        const pos: Vec3 = [x + n[0] * rad, y + rad + n[1] * rad, z + n[2] * rad];
        const u = BARK_STRIP.u0 + (j / SIDES) * (BARK_STRIP.u1 - BARK_STRIP.u0);
        const v = BARK_STRIP.v0 + ((along * 1.6) % 1) * (BARK_STRIP.v1 - BARK_STRIP.v0);
        row.push(vertex(p, pos, n, [u, v]));
      }
      grid.push(row);
      if (k < segments) {
        // légère sinuosité
        const turn = (rng() - 0.5) * 0.5;
        const ndx = dx - dz * turn;
        const ndz = dz + dx * turn;
        const l = Math.sqrt(ndx * ndx + ndz * ndz);
        dx = ndx / l;
        dz = ndz / l;
        x += dx * step;
        z += dz * step;
        y = Math.max(0, y + (rng() - 0.6) * 0.01);
        along += step;
      }
    }
    strip(p, grid);
  };
  for (let i = 0; i < count; i++) {
    const a = rng() * 2 * Math.PI;
    const dir: [number, number] = [Math.cos(a), Math.sin(a)];
    const length = 0.35 + 0.45 * rng();
    const radius = 0.008 + 0.01 * rng();
    const start: Vec3 = [(rng() - 0.5) * 0.4 - dir[0] * length * 0.5, 0, (rng() - 0.5) * 0.4 - dir[1] * length * 0.5];
    branch(start, dir, length, radius, 3);
    // ramification au tiers
    const t = 0.35 + 0.3 * rng();
    const side = rng() < 0.5 ? -1 : 1;
    const bdir: [number, number] = [dir[0] * 0.6 - dir[1] * 0.8 * side, dir[1] * 0.6 + dir[0] * 0.8 * side];
    branch([start[0] + dir[0] * length * t, 0, start[2] + dir[1] * length * t], bdir, length * 0.4, radius * 0.6, 2);
  }
  return finish([p]);
}

// ---------- GLB ----------

const pad4 = (n: number): number => (n + 3) & ~3;

/** GLB 2.0 minimal : une primitive par emplacement, matériau nommé comme l'emplacement. */
export function encodeGlb(mesh: CoverMesh, doubleSided: boolean, alphaMask: boolean): Uint8Array {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const views: Array<{ buffer: 0; byteOffset: number; byteLength: number; target: number }> = [];
  const accessors: unknown[] = [];
  const add = (data: Uint8Array, target: number): number => {
    views.push({ buffer: 0, byteOffset: offset, byteLength: data.byteLength, target });
    const padded = new Uint8Array(pad4(data.byteLength));
    padded.set(data);
    chunks.push(padded);
    offset += padded.byteLength;
    return views.length - 1;
  };
  const primitives = mesh.primitives.map((p, m) => {
    const n = p.positions.length / 3;
    if (n > 65535) throw new Error(`${p.slot} : trop de sommets pour des indices 16 bits`);
    const pos = new Float32Array(p.positions);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++)
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a]!, pos[i * 3 + a]!);
        max[a] = Math.max(max[a]!, pos[i * 3 + a]!);
      }
    const f32 = (a: Float32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    const vPos = add(f32(pos), 34962);
    const vNor = add(f32(new Float32Array(p.normals)), 34962);
    const vUv = add(f32(new Float32Array(p.uvs)), 34962);
    const idx = new Uint16Array(p.indices);
    const vIdx = add(new Uint8Array(idx.buffer, idx.byteOffset, idx.byteLength), 34963);
    const a0 = accessors.length;
    accessors.push(
      { bufferView: vPos, componentType: 5126, count: n, type: "VEC3", min, max },
      { bufferView: vNor, componentType: 5126, count: n, type: "VEC3" },
      { bufferView: vUv, componentType: 5126, count: n, type: "VEC2" },
      { bufferView: vIdx, componentType: 5123, count: idx.length, type: "SCALAR" },
    );
    return { attributes: { POSITION: a0, NORMAL: a0 + 1, TEXCOORD_0: a0 + 2 }, indices: a0 + 3, material: m, mode: 4 };
  });
  const json = {
    asset: { version: "2.0", generator: "terraloom starter-catalog cover-meshes" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "cover" }],
    meshes: [{ name: "cover", primitives }],
    materials: mesh.primitives.map((p) => ({
      name: p.slot,
      doubleSided,
      ...(alphaMask ? { alphaMode: "MASK", alphaCutoff: 0.5 } : {}),
      pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.8 },
    })),
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: offset }],
  };
  let jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonLen = pad4(jsonBytes.byteLength);
  const jsonChunk = new Uint8Array(jsonLen).fill(0x20);
  jsonChunk.set(jsonBytes);
  jsonBytes = jsonChunk;
  const total = 12 + 8 + jsonLen + 8 + offset;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  dv.setUint32(20 + jsonLen, offset, true);
  dv.setUint32(24 + jsonLen, 0x004e4942, true);
  let at = 28 + jsonLen;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

// ---------- assets de couvert du socle ----------

export interface CoverAssetSpec {
  id: string;
  build: () => CoverMesh;
  doubleSided: boolean;
  alphaMask: boolean;
}

export const COVER_ASSETS: readonly CoverAssetSpec[] = [
  { id: "starter.cover.grass_clump", build: () => grassClump(11, GRASS_CLUMPS_LARGE, 4, 0.42), doubleSided: true, alphaMask: true },
  { id: "starter.cover.grass_tuft", build: () => grassClump(12, GRASS_CLUMPS_SMALL, 2, 0.3), doubleSided: true, alphaMask: true },
  { id: "starter.cover.fern", build: () => fern(21, 7, 0.85), doubleSided: true, alphaMask: true },
  { id: "starter.cover.twigs", build: () => twigs(31, 3), doubleSided: false, alphaMask: false },
  { id: "starter.cover.moss", build: () => moss(41, 22, 0.24, 0.07), doubleSided: true, alphaMask: true },
];
