/**
 * C1 — Socle numérique : champs, bruit, géométrie, index d'occupation, empreintes.
 * Les propriétés géométriques sont vérifiées contre des oracles INDÉPENDANTS écrits ici
 * (axes séparateurs, découpage de Cyrus–Beck, repère local), pas contre le code testé.
 */
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MapBlueprintSchema,
  Sha256Schema,
  createRng,
  deriveSeed,
  quatFromYawDeg,
  sampleTerrainHeight,
  sampleTerrainSlopeDeg,
  type MapBlueprint,
  type Vec2,
} from "@terraloom/contracts";
import { MOCK_ASSETS, MOCK_BLUEPRINT } from "@terraloom/contracts/mocks";
import { Field2D } from "../src/core/field";
import { canonicalJson, hashBlueprint, hashCanonical, sha256, sha256Hex, toHex, utf8Encode } from "../src/core/hash";
import {
  createDomainWarp,
  createFbm,
  createGradientNoise,
  createRidged,
  createValueNoise,
  createWarp,
  type Noise2D,
} from "../src/core/noise";
import {
  capsule,
  convexHull,
  convexPolygon,
  cosSinDeg,
  disk,
  footprintShape,
  orientedRect,
  pointInPolygon,
  pointPolylineDistance,
  pointShapeDistance,
  polylineCapsules,
  polylineLength,
  rotateYaw,
  segmentSegmentDistance,
  shapeDistance,
  shapesIntersect,
  signedArea,
  triangulate,
  type Shape2D,
} from "../src/core/geometry";
import { DEFAULT_AVOID, OccupancyIndex, layerBits } from "../src/core/occupancy";

afterEach(() => {
  vi.restoreAllMocks();
});

// =======================================================================================
// Empreintes : SHA-256 et JSON canonique
// =======================================================================================

const nodeSha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

/** Copie profonde dont les clés de chaque objet sont mélangées par le PRNG des contrats. */
function shuffleKeys(value: unknown, rng: () => number): unknown {
  if (Array.isArray(value)) return value.map((v) => shuffleKeys(v, rng));
  if (value === null || typeof value !== "object") return value;
  const keys = Object.keys(value);
  for (let i = keys.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [keys[i], keys[j]] = [keys[j] as string, keys[i] as string];
  }
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = shuffleKeys((value as Record<string, unknown>)[k], rng);
  return out;
}

describe("SHA-256 en TypeScript pur", () => {
  it("reproduit les vecteurs de test FIPS 180-4", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
    expect(sha256Hex("a".repeat(1_000_000))).toBe("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  });

  it("concorde avec node:crypto pour toutes les longueurs 0..300 (frontières de bloc comprises)", () => {
    const rng = createRng(deriveSeed(1, "sha"));
    for (let len = 0; len <= 300; len++) {
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = Math.floor(rng() * 256);
      expect(toHex(sha256(bytes)), `longueur ${len}`).toBe(nodeSha(bytes));
    }
  });

  it("encode l'UTF-8 comme TextEncoder (accents, emoji, demi-paires isolées)", () => {
    const enc = new TextEncoder();
    for (const s of ["", "Val de Brume", "éàçœ€", "村", "🏰🌲", "a\ud800b", "\udc00", "x\ud83d", "\u007f\u0080߿ࠀ￿"]) {
      expect(Array.from(utf8Encode(s)), JSON.stringify(s)).toEqual(Array.from(enc.encode(s)));
      expect(sha256Hex(s)).toBe(nodeSha(enc.encode(s)));
    }
  });
});

describe("JSON canonique", () => {
  it("trie les clés récursivement, sans espaces, et garde l'ordre des tableaux", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: "é" } })).toBe('{"a":{"c":"é","d":[3,{"y":2,"z":1}]},"b":1}');
    expect(canonicalJson([3, 1, 2])).toBe("[3,1,2]");
    expect(canonicalJson({ B: 1, a: 2, _: 3, "10": 4, "9": 5 })).toBe('{"10":4,"9":5,"B":1,"_":3,"a":2}');
  });

  it("suit JSON.stringify pour les scalaires et omet les propriétés undefined", () => {
    expect(canonicalJson({ a: undefined, b: null, c: -0, d: 1e21, e: 0.1 + 0.2, f: " \"\\" })).toBe(
      `{"b":null,"c":0,"d":1e+21,"e":0.30000000000000004,"f":${JSON.stringify(" \"\\")}}`,
    );
    expect(canonicalJson([undefined, () => 1])).toBe("[null,null]");
    expect(canonicalJson({ when: new Date(0) })).toBe('{"when":"1970-01-01T00:00:00.000Z"}');
  });

  it("refuse ce que JSON ne représente pas fidèlement", () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    for (const bad of [NaN, Infinity, { x: -Infinity }, 10n, new Map(), new Set(), new Float32Array(2), cyclic, Symbol("s")])
      expect(() => canonicalJson(bad)).toThrow(TypeError);
  });

  it("accepte une même valeur partagée à deux endroits (ce n'est pas un cycle)", () => {
    const shared = { k: 1 };
    expect(canonicalJson({ a: shared, b: [shared] })).toBe('{"a":{"k":1},"b":[{"k":1}]}');
  });
});

describe("hashBlueprint", () => {
  const reference = hashBlueprint(MOCK_BLUEPRINT);

  it("produit un SHA-256 hexadécimal valide égal à SHA-256(JSON canonique)", () => {
    expect(Sha256Schema.safeParse(reference).success).toBe(true);
    expect(reference).toBe(nodeSha(canonicalJson(MOCK_BLUEPRINT)));
    expect(hashCanonical(MOCK_BLUEPRINT)).toBe(reference);
  });

  it("est stable quel que soit l'ordre des clés (200 permutations profondes)", () => {
    const rng = createRng(deriveSeed(MOCK_BLUEPRINT.seed, "hash/shuffle"));
    for (let i = 0; i < 200; i++) {
      const shuffled = shuffleKeys(MOCK_BLUEPRINT, rng) as MapBlueprint;
      expect(MapBlueprintSchema.safeParse(shuffled).success).toBe(true);
      expect(hashBlueprint(shuffled)).toBe(reference);
    }
  });

  it("survit à un aller-retour JSON et ne dépend pas de l'identité des objets", () => {
    expect(hashBlueprint(JSON.parse(JSON.stringify(MOCK_BLUEPRINT)) as MapBlueprint)).toBe(reference);
    expect(hashBlueprint(structuredClone(MOCK_BLUEPRINT))).toBe(reference);
  });

  it("change dès que le contenu change (valeur, ordre d'un tableau)", () => {
    const seeded = { ...MOCK_BLUEPRINT, seed: MOCK_BLUEPRINT.seed + 1 };
    expect(hashBlueprint(seeded)).not.toBe(reference);
    const features = [...MOCK_BLUEPRINT.terrain.features].reverse();
    expect(features.length).toBeGreaterThan(1);
    expect(hashBlueprint({ ...MOCK_BLUEPRINT, terrain: { ...MOCK_BLUEPRINT.terrain, features } })).not.toBe(reference);
    expect(hashBlueprint({ ...MOCK_BLUEPRINT, title: `${MOCK_BLUEPRINT.title} ` })).not.toBe(reference);
  });
});

// =======================================================================================
// Bruit
// =======================================================================================

function grid(n: number, span: number, rng: () => number): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < n; i++) pts.push([(rng() * 2 - 1) * span, (rng() * 2 - 1) * span]);
  return pts;
}

describe("bruits déterministes", () => {
  const makers: [string, (seed: number) => Noise2D, [number, number]][] = [
    ["valeur", createValueNoise, [-1, 1]],
    ["gradient", createGradientNoise, [-1, 1]],
    ["fBm", (s) => createFbm(s, { octaves: 6 }), [-1, 1]],
    ["fBm valeur", (s) => createFbm(s, { octaves: 4, basis: "value", lacunarity: 2.17, gain: 0.55 }), [-1, 1]],
    ["crêtes", (s) => createRidged(s, { octaves: 6 }), [0, 1]],
    ["déformé", (s) => createDomainWarp(s, createFbm(s), { amplitude: 1.5, octaves: 3 }), [-1, 1]],
  ];

  it("n'appellent jamais Math.random", () => {
    const spy = vi.spyOn(Math, "random");
    for (const [, make] of makers) {
      const n = make(7);
      for (const [x, z] of grid(200, 50, createRng(3))) n(x, z);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  for (const [name, make, [lo, hi]] of makers) {
    describe(name, () => {
      const pts = grid(4000, 300, createRng(deriveSeed(11, name)));

      it("même graine => mêmes valeurs au bit près ; graine différente => valeurs différentes", () => {
        const a = make(42);
        const b = make(42);
        const c = make(43);
        let differ = 0;
        for (const [x, z] of pts) {
          expect(Object.is(a(x, z), b(x, z))).toBe(true);
          if (a(x, z) !== c(x, z)) differ++;
        }
        expect(differ).toBeGreaterThan(pts.length * 0.95);
      });

      it(`reste dans [${lo}, ${hi}] et en couvre une bonne partie`, () => {
        const n = make(5);
        let min = Infinity;
        let max = -Infinity;
        for (const [x, z] of pts) {
          const v = n(x, z);
          expect(Number.isFinite(v)).toBe(true);
          min = Math.min(min, v);
          max = Math.max(max, v);
        }
        expect(min).toBeGreaterThanOrEqual(lo);
        expect(max).toBeLessThanOrEqual(hi);
        expect(max - min).toBeGreaterThan((hi - lo) * 0.3);
      });

      it("est continu (y compris de part et d'autre de 0)", () => {
        const n = make(9);
        const h = 1e-6;
        for (const [x, z] of [...pts.slice(0, 500), [0, 0] as Vec2, [-h / 2, 0] as Vec2, [0, -h / 2] as Vec2]) {
          expect(Math.abs(n(x + h, z) - n(x, z))).toBeLessThan(1e-3);
          expect(Math.abs(n(x, z + h) - n(x, z))).toBeLessThan(1e-3);
        }
      });
    });
  }

  it("bruit de gradient : nul aux sommets du réseau, de moyenne quasi nulle", () => {
    const n = createGradientNoise(123);
    for (let i = -50; i <= 50; i += 7) for (let j = -50; j <= 50; j += 5) expect(Math.abs(n(i, j))).toBe(0);
    let sum = 0;
    const pts = grid(20000, 500, createRng(77));
    for (const [x, z] of pts) sum += n(x, z);
    expect(Math.abs(sum / pts.length)).toBeLessThan(0.02);
  });

  it("bruit de valeur : interpole exactement les valeurs aux sommets", () => {
    const n = createValueNoise(321);
    const v = n(3, -4);
    expect(n(3 + 1e-12, -4)).toBeCloseTo(v, 9);
    expect(v).toBeGreaterThanOrEqual(-1);
    expect(v).toBeLessThan(1);
  });

  it("ne se répète pas à la période de la table (2048) ni ailleurs", () => {
    const n = createGradientNoise(2024);
    let same = 0;
    for (const [x, z] of grid(2000, 1000, createRng(5))) {
      if (n(x, z) === n(x + 2048, z)) same++;
      if (n(x, z) === n(x, z + 2048)) same++;
    }
    expect(same).toBeLessThan(10);
  });

  it("déformation de domaine : amplitude nulle = bruit de base, déplacement borné", () => {
    const base = createFbm(4);
    const flat = createDomainWarp(4, base, { amplitude: 0 });
    const warp = createWarp(8, { amplitude: 3, octaves: 4 });
    for (const [x, z] of grid(1000, 100, createRng(6))) {
      expect(flat(x, z)).toBe(base(x, z));
      const [dx, dz] = warp(x, z);
      expect(Math.abs(dx)).toBeLessThanOrEqual(3);
      expect(Math.abs(dz)).toBeLessThanOrEqual(3);
    }
  });

  it("refuse des options invalides", () => {
    expect(() => createFbm(1, { octaves: 0 })).toThrow(RangeError);
    expect(() => createFbm(1, { octaves: 2.5 })).toThrow(RangeError);
    expect(() => createFbm(1, { gain: -1 })).toThrow(RangeError);
    expect(() => createRidged(1, { ridgeGain: Number.NaN })).toThrow(RangeError);
    expect(() => createWarp(1, { amplitude: -1 })).toThrow(RangeError);
  });
});

// =======================================================================================
// Field2D
// =======================================================================================

describe("Field2D", () => {
  const sizeM = 640;
  const res = 33;
  const rng = createRng(deriveSeed(99, "field"));
  const heights = new Float32Array(res * res);
  for (let i = 0; i < heights.length; i++) heights[i] = rng() * 120 - 10;
  const terrain = { sizeM, resolution: res, heights };
  const field = Field2D.square(res, sizeM, heights);

  it("échantillonne au bit près comme sampleTerrainHeight / sampleTerrainSlopeDeg (bords et hors map compris)", () => {
    const pts = grid(5000, sizeM * 0.6, createRng(1));
    pts.push([-sizeM / 2, -sizeM / 2], [sizeM / 2, sizeM / 2], [0, 0], [sizeM / 2, -sizeM / 2]);
    for (const [x, z] of pts) {
      expect(Object.is(field.sample(x, z), sampleTerrainHeight(terrain, x, z))).toBe(true);
      expect(Object.is(field.slopeDeg(x, z), sampleTerrainSlopeDeg(terrain, x, z))).toBe(true);
    }
  });

  it("rend la valeur exacte des sommets et inverse ses conversions de coordonnées", () => {
    for (let r = 0; r < res; r += 4) {
      for (let c = 0; c < res; c += 3) {
        expect(field.sample(field.worldX(c), field.worldZ(r))).toBe(field.get(c, r));
        expect(field.gridX(field.worldX(c))).toBeCloseTo(c, 12);
        expect(field.gridZ(field.worldZ(r))).toBeCloseTo(r, 12);
      }
    }
    expect(field.worldX(0)).toBe(-sizeM / 2);
    expect(field.worldX(res - 1)).toBe(sizeM / 2);
    expect(field.getClamped(-5, 999)).toBe(field.get(0, res - 1));
  });

  it("calcule gradient et pente d'un plan incliné", () => {
    const plane = Field2D.square(65, 256).fill((_c, _r, x, z) => 0.3 * x - 0.2 * z + 5);
    const expected = (Math.atan(Math.hypot(0.3, 0.2)) * 180) / Math.PI;
    for (const [x, z] of grid(200, 100, createRng(2))) {
      const [gx, gz] = plane.gradient(x, z);
      expect(gx).toBeCloseTo(0.3, 4);
      expect(gz).toBeCloseTo(-0.2, 4);
      expect(plane.slopeDeg(x, z)).toBeCloseTo(expected, 3);
    }
    for (const [c, r] of [
      [0, 0],
      [64, 64],
      [10, 40],
      [0, 33],
    ] as const) {
      const [gx, gz] = plane.gradientAt(c, r);
      expect(gx).toBeCloseTo(0.3, 4);
      expect(gz).toBeCloseTo(-0.2, 4);
      expect(plane.slopeDegAt(c, r)).toBeCloseTo(expected, 3);
    }
    const slopes = plane.slopeField();
    const [lo, hi] = slopes.minMax();
    expect(lo).toBeCloseTo(expected, 3);
    expect(hi).toBeCloseTo(expected, 3);
  });

  it("champ rectangulaire non centré : placement respecté", () => {
    const f = new Field2D(5, 3, { originX: 10, originZ: -4, extentX: 8, extentZ: 2 });
    expect(f.spacingX).toBe(2);
    expect(f.spacingZ).toBe(1);
    f.fill((_c, _r, x, z) => x + 100 * z);
    expect(f.sample(13, -3.5)).toBeCloseTo(13 - 350, 4);
    expect(f.sample(-1e6, 1e6)).toBe(f.get(0, 2));
  });

  it("remap, minMax, apply, clone et blur", () => {
    const f = field.clone();
    expect(f.data).not.toBe(field.data);
    f.remap(0, 1);
    const [lo, hi] = f.minMax();
    expect(lo).toBe(0);
    expect(hi).toBe(1);
    const constant = Field2D.square(17, 100).apply(() => 7);
    expect(constant.blur(3, 3).minMax()).toEqual([7, 7]);
    expect(Field2D.square(9, 10).remap(2, 3).minMax()).toEqual([2, 2]);
    const variance = (g: Field2D) => {
      let m = 0;
      for (const v of g.data) m += v;
      m /= g.data.length;
      let s = 0;
      for (const v of g.data) s += (v - m) ** 2;
      return s / g.data.length;
    };
    const blurred = f.blur(2, 3);
    expect(variance(blurred)).toBeLessThan(variance(f) / 4);
    expect(blurred.cols).toBe(f.cols);
    expect(f.blur(0).data).toEqual(f.data);
  });

  it("refuse des dimensions invalides", () => {
    expect(() => new Field2D(1, 5)).toThrow(RangeError);
    expect(() => new Field2D(4, 4, {}, new Float32Array(3))).toThrow(RangeError);
    expect(() => new Field2D(4, 4, { extentX: 0 })).toThrow(RangeError);
    expect(() => field.blur(-1)).toThrow(RangeError);
  });
});

// =======================================================================================
// Géométrie
// =======================================================================================

/** Rotation d'un vecteur par le quaternion des contrats : v' = v + 2w(q×v) + 2q×(q×v). */
function rotateByQuat(q: [number, number, number, number], v: [number, number, number]): [number, number, number] {
  const [qx, qy, qz, qw] = q;
  const cx = qy * v[2] - qz * v[1];
  const cy = qz * v[0] - qx * v[2];
  const cz = qx * v[1] - qy * v[0];
  const ccx = qy * cz - qz * cy;
  const ccy = qz * cx - qx * cz;
  const ccz = qx * cy - qy * cx;
  return [v[0] + 2 * (qw * cx + ccx), v[1] + 2 * (qw * cy + ccy), v[2] + 2 * (qw * cz + ccz)];
}

describe("géométrie 2D", () => {
  it("rotateYaw suit le quaternion quatFromYawDeg des contrats", () => {
    const rng = createRng(31);
    for (let i = 0; i < 500; i++) {
      const yaw = (rng() * 2 - 1) * 720;
      const lx = rng() * 10 - 5;
      const lz = rng() * 10 - 5;
      const [x, z] = rotateYaw(lx, lz, yaw);
      const q = rotateByQuat(quatFromYawDeg(yaw) as [number, number, number, number], [lx, 0, lz]);
      expect(x).toBeCloseTo(q[0], 9);
      expect(z).toBeCloseTo(q[2], 9);
    }
    // L'avant (−Z) d'un asset tourné de 90° regarde vers −X, comme le quaternion.
    const [fx, fz] = rotateYaw(0, -1, 90);
    expect(fx).toBe(-1);
    expect(Math.abs(fz)).toBe(0);
  });

  it("cosSinDeg est exact sur les multiples de 90°", () => {
    expect(cosSinDeg(0)).toEqual([1, 0]);
    expect(cosSinDeg(90)).toEqual([0, 1]);
    expect(cosSinDeg(-90)).toEqual([0, -1]);
    expect(cosSinDeg(540)).toEqual([-1, 0]);
    const [c, s] = cosSinDeg(30);
    expect(c).toBeCloseTo(Math.sqrt(3) / 2, 15);
    expect(s).toBeCloseTo(0.5, 15);
  });

  it("rectangle orienté : aire, sens anti-horaire, boîte englobante", () => {
    const r = orientedRect(10, -5, 3, 1, 30);
    const pts: Vec2[] = [];
    for (let i = 0; i < 4; i++) pts.push([r.verts[2 * i] as number, r.verts[2 * i + 1] as number]);
    expect(signedArea(pts)).toBeCloseTo(12, 9);
    for (const [x, z] of pts) {
      expect(x).toBeGreaterThanOrEqual(r.bounds.minX);
      expect(x).toBeLessThanOrEqual(r.bounds.maxX);
      expect(z).toBeGreaterThanOrEqual(r.bounds.minZ);
      expect(z).toBeLessThanOrEqual(r.bounds.maxZ);
    }
    // Le noyau d'un rectangle plat n'englobe pas toute sa droite porteuse.
    const flat = orientedRect(0, 0, 2, 0);
    expect(shapesIntersect(flat, disk(5, 0, 0.5))).toBe(false);
    expect(shapesIntersect(flat, disk(2.2, 0, 0.5))).toBe(true);
    expect(shapesIntersect(orientedRect(0, 0, 0, 0), disk(0.5, 0, 0.4))).toBe(false);
  });

  it("distances et contacts élémentaires", () => {
    expect(shapeDistance(disk(0, 0, 1), disk(5, 0, 2))).toBeCloseTo(2, 12);
    expect(shapeDistance(capsule(0, 0, 10, 0, 1), disk(5, 4, 1))).toBeCloseTo(2, 12);
    expect(shapeDistance(orientedRect(0, 0, 1, 1), orientedRect(4, 0, 1, 1))).toBeCloseTo(2, 12);
    // contenance totale : un petit disque au cœur d'un grand rectangle
    expect(shapesIntersect(orientedRect(0, 0, 50, 50, 17), disk(3, 3, 0.1))).toBe(true);
    expect(shapesIntersect(disk(3, 3, 0.1), orientedRect(0, 0, 50, 50, 17))).toBe(true);
    // contact exact = chevauchement (conservateur)
    expect(shapesIntersect(disk(0, 0, 1), disk(2, 0, 1))).toBe(true);
    expect(shapesIntersect(disk(0, 0, 1), disk(2 + 1e-6, 0, 1))).toBe(false);
    expect(shapesIntersect(disk(0, 0, 1), disk(3, 0, 1), 1)).toBe(true);
    expect(segmentSegmentDistance(0, 0, 2, 2, 0, 2, 2, 0)).toBe(0);
    expect(segmentSegmentDistance(0, 0, 1, 0, 2, 0, 3, 0)).toBe(1);
    expect(pointShapeDistance(capsule(0, 0, 4, 0, 1), 2, 3)).toBeCloseTo(2, 12);
  });

  it("emprise du catalogue : cercle et rectangle mis à l'échelle et tournés", () => {
    const circle = MOCK_ASSETS.find((a) => a.placement.footprint.shape === "circle");
    const rect = MOCK_ASSETS.find((a) => a.placement.footprint.shape === "rect");
    expect(circle && rect).toBeTruthy();
    const c = footprintShape(circle!.placement.footprint, 5, 6, 33, 2);
    expect(c.kind).toBe("disk");
    expect(c.radius).toBe((circle!.placement.footprint as { radiusM: number }).radiusM * 2);
    const r = footprintShape(rect!.placement.footprint, 0, 0, 90, 1);
    const [hx, hz] = (rect!.placement.footprint as { halfExtentsM: [number, number] }).halfExtentsM;
    // tourné de 90° : la boîte englobante échange les demi-côtés, exactement.
    expect(r.bounds).toEqual({ minX: -hz, minZ: -hx, maxX: hz, maxZ: hx });
    expect(() => footprintShape(rect!.placement.footprint, 0, 0, 0, 0)).toThrow(RangeError);
  });

  it("polygones : convexité, enveloppe, triangulation d'un polygone concave", () => {
    expect(() => convexPolygon([[0, 0], [4, 0], [1, 1], [0, 4]])).toThrow(RangeError);
    expect(() => convexPolygon([[0, 0], [1, 1], [2, 2]])).toThrow(RangeError);
    const cw = convexPolygon([[0, 0], [0, 2], [2, 2], [2, 0]]);
    expect(signedArea(Array.from({ length: 4 }, (_, i): Vec2 => [cw.verts[2 * i] as number, cw.verts[2 * i + 1] as number]))).toBe(4);
    expect(convexHull([[0, 0], [2, 0], [1, 1], [2, 2], [0, 2], [1, 0]])).toEqual([[0, 0], [2, 0], [2, 2], [0, 2]]);

    const lShape: Vec2[] = [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]];
    const tris = triangulate([...lShape].reverse());
    expect(tris).toHaveLength(4);
    let area = 0;
    for (const t of tris) {
      const a = signedArea(t);
      expect(a).toBeGreaterThan(0);
      area += a;
    }
    expect(area).toBeCloseTo(20, 12);
    const rng = createRng(8);
    for (let i = 0; i < 2000; i++) {
      const x = rng() * 8 - 1;
      const z = rng() * 8 - 1;
      const inTri = tris.some((t) => pointInPolygon(t, x, z));
      expect(inTri).toBe(pointInPolygon(lShape, x, z));
    }
  });

  it("polylignes : longueur, distance, capsules", () => {
    const line: Vec2[] = [[0, 0], [3, 4], [3, 10]];
    expect(polylineLength(line)).toBe(11);
    expect(pointPolylineDistance(line, 5, 8)).toBe(2);
    const caps = polylineCapsules(line, 1.5);
    expect(caps).toHaveLength(2);
    expect(caps.some((c) => pointShapeDistance(c, 4.4, 7) === 0)).toBe(true);
    expect(polylineCapsules([[1, 1]], 2)[0]?.kind).toBe("disk");
  });
});

// =======================================================================================
// OccupancyIndex — oracle indépendant
// =======================================================================================

type OracleShape =
  | { type: "disk"; x: number; z: number; r: number }
  | { type: "poly"; pts: Vec2[] }
  | { type: "capsule"; ax: number; az: number; bx: number; bz: number; r: number };

const TOL = 1e-7;

function oracleSegDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - ax - t * dx, pz - az - t * dz);
}

/** Point dans un polygone convexe (quel que soit le sens) par signes des produits vectoriels. */
function oracleInConvex(pts: Vec2[], x: number, z: number): boolean {
  let pos = false;
  let neg = false;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i] as Vec2;
    const b = pts[(i + 1) % pts.length] as Vec2;
    const c = (b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0]);
    if (c > 0) pos = true;
    if (c < 0) neg = true;
  }
  return !(pos && neg);
}

function oracleDistPointPoly(pts: Vec2[], x: number, z: number): number {
  if (oracleInConvex(pts, x, z)) return 0;
  let d = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i] as Vec2;
    const b = pts[(i + 1) % pts.length] as Vec2;
    d = Math.min(d, oracleSegDist(x, z, a[0], a[1], b[0], b[1]));
  }
  return d;
}

/** Séparation par axes séparateurs : > 0 => disjoints, < 0 => pénétration (borne inférieure de la distance). */
function oracleSatGap(a: Vec2[], b: Vec2[]): number {
  let best = -Infinity;
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i] as Vec2;
      const q = poly[(i + 1) % poly.length] as Vec2;
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const nx = -(q[1] - p[1]) / len;
      const nz = (q[0] - p[0]) / len;
      let aMin = Infinity;
      let aMax = -Infinity;
      let bMin = Infinity;
      let bMax = -Infinity;
      for (const [x, z] of a) {
        const s = x * nx + z * nz;
        aMin = Math.min(aMin, s);
        aMax = Math.max(aMax, s);
      }
      for (const [x, z] of b) {
        const s = x * nx + z * nz;
        bMin = Math.min(bMin, s);
        bMax = Math.max(bMax, s);
      }
      best = Math.max(best, Math.max(bMin - aMax, aMin - bMax));
    }
  }
  return best;
}

/** Le segment coupe-t-il le polygone convexe ? (découpage de Cyrus–Beck) */
function oracleSegmentHitsConvex(pts: Vec2[], ax: number, az: number, bx: number, bz: number): boolean {
  // orientation du polygone
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i] as Vec2;
    const q = pts[(i + 1) % pts.length] as Vec2;
    area += p[0] * q[1] - q[0] * p[1];
  }
  const sign = area > 0 ? 1 : -1;
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dz = bz - az;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i] as Vec2;
    const q = pts[(i + 1) % pts.length] as Vec2;
    // normale intérieure
    const nx = -(q[1] - p[1]) * sign;
    const nz = (q[0] - p[0]) * sign;
    const num = (ax - p[0]) * nx + (az - p[1]) * nz;
    const den = dx * nx + dz * nz;
    if (den === 0) {
      if (num < 0) return false;
    } else {
      const t = -num / den;
      if (den > 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return true;
}

/** Écart signé entre deux formes de l'oracle (≤ 0 : chevauchement ou contact). */
function oracleGap(a: OracleShape, b: OracleShape): number {
  if (a.type === "poly" && b.type !== "poly") return oracleGap(b, a);
  if (a.type === "capsule" && b.type === "disk") return oracleGap(b, a);
  if (a.type === "disk") {
    if (b.type === "disk") return Math.hypot(a.x - b.x, a.z - b.z) - a.r - b.r;
    if (b.type === "capsule") return oracleSegDist(a.x, a.z, b.ax, b.az, b.bx, b.bz) - a.r - b.r;
    return oracleDistPointPoly(b.pts, a.x, a.z) - a.r;
  }
  if (a.type === "capsule") {
    if (b.type === "capsule") throw new Error("capsule–capsule non utilisé par le test");
    const poly = (b as { pts: Vec2[] }).pts;
    if (oracleSegmentHitsConvex(poly, a.ax, a.az, a.bx, a.bz)) return -a.r;
    let d = Math.min(oracleDistPointPoly(poly, a.ax, a.az), oracleDistPointPoly(poly, a.bx, a.bz));
    for (const [x, z] of poly) d = Math.min(d, oracleSegDist(x, z, a.ax, a.az, a.bx, a.bz));
    return d - a.r;
  }
  return oracleSatGap(a.pts, (b as { pts: Vec2[] }).pts);
}

function oracleBox(s: OracleShape): [number, number, number, number] {
  if (s.type === "disk") return [s.x - s.r, s.z - s.r, s.x + s.r, s.z + s.r];
  if (s.type === "capsule")
    return [Math.min(s.ax, s.bx) - s.r, Math.min(s.az, s.bz) - s.r, Math.max(s.ax, s.bx) + s.r, Math.max(s.az, s.bz) + s.r];
  const xs = s.pts.map((p) => p[0]);
  const zs = s.pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
}

/** Rectangle orienté calculé indépendamment (trigonométrie directe, repère local). */
function oracleRect(cx: number, cz: number, hx: number, hz: number, yawDeg: number): OracleShape {
  const t = (yawDeg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const corner = (lx: number, lz: number): Vec2 => [cx + lx * c + lz * s, cz - lx * s + lz * c];
  return { type: "poly", pts: [corner(-hx, -hz), corner(hx, -hz), corner(hx, hz), corner(-hx, hz)] };
}

interface Draw {
  shape: Shape2D;
  oracle: OracleShape;
}

function randomDraw(rng: () => number, half: number): Draw {
  const x = (rng() * 2 - 1) * half * 1.05; // un peu hors de la map : les bords sont testés aussi
  const z = (rng() * 2 - 1) * half * 1.05;
  if (rng() < 0.45) {
    const r = 0.3 + rng() * 5;
    return { shape: disk(x, z, r), oracle: { type: "disk", x, z, r } };
  }
  const hx = 0.3 + rng() * 6;
  const hz = 0.3 + rng() * 6;
  const yaw = rng() < 0.3 ? Math.floor(rng() * 8) * 90 - 360 : (rng() * 2 - 1) * 360;
  return { shape: orientedRect(x, z, hx, hz, yaw), oracle: oracleRect(x, z, hx, hz, yaw) };
}

describe("OccupancyIndex", () => {
  it("10 000 tirages : chaque décision concorde avec l'oracle, aucune paire posée ne s'intersecte", () => {
    const sizeM = 300;
    const half = sizeM / 2;
    const index = new OccupancyIndex({ sizeM, cellSizeM: 6 });
    const blockers: OracleShape[] = [];

    // Masques : deux routes (capsules) et un lac concave triangulé.
    const roads: [Vec2, Vec2, number][] = [
      [[-150, -20], [150, 35], 3],
      [[-40, -150], [10, 150], 2.5],
    ];
    for (const [[ax, az], [bx, bz], r] of roads) {
      index.addMask("road", capsule(ax, az, bx, bz, r));
      blockers.push({ type: "capsule", ax, az, bx, bz, r });
    }
    const lake: Vec2[] = [[60, 60], [120, 70], [110, 130], [85, 95], [55, 120]];
    for (const tri of triangulate(lake)) {
      index.addMask("water", convexPolygon(tri));
      blockers.push({ type: "poly", pts: tri });
    }
    // Une parcelle : non évitée par défaut, elle ne doit rien bloquer.
    index.addMask("parcel", orientedRect(-80, 80, 30, 30, 10));
    expect(index.maskCount).toBe(2 + triangulate(lake).length + 1);

    const placed: OracleShape[] = [];
    const placedBoxes: [number, number, number, number][] = [];
    const blockerBoxes = blockers.map(oracleBox);
    const rng = createRng(deriveSeed(20261118, "occupancy/property"));
    let accepted = 0;
    let rejected = 0;

    for (let i = 0; i < 10_000; i++) {
      const d = randomDraw(rng, half);
      const box = oracleBox(d.oracle);
      let minGap = Infinity;
      const scan = (list: OracleShape[], boxes: [number, number, number, number][]) => {
        for (let k = 0; k < list.length; k++) {
          const b = boxes[k] as [number, number, number, number];
          if (b[0] > box[2] + 1e-3 || box[0] > b[2] + 1e-3 || b[1] > box[3] + 1e-3 || box[1] > b[3] + 1e-3) continue;
          minGap = Math.min(minGap, oracleGap(d.oracle, list[k] as OracleShape));
        }
      };
      scan(placed, placedBoxes);
      scan(blockers, blockerBoxes);

      const id = index.tryInsert(d.shape, { data: i });
      if (id !== null) {
        // Accepté : l'oracle ne doit trouver AUCUNE pénétration.
        expect(minGap, `tirage ${i} accepté à tort`).toBeGreaterThan(-TOL);
        expect(index.get(id)?.data).toBe(i);
        placed.push(d.oracle);
        placedBoxes.push(box);
        accepted++;
      } else {
        // Refusé : l'oracle doit trouver un contact (borne inférieure de la distance ≤ tolérance).
        expect(minGap, `tirage ${i} refusé à tort`).toBeLessThan(TOL);
        rejected++;
      }
    }
    // Le test n'a de valeur que si les deux issues sont fréquentes.
    expect(accepted).toBeGreaterThan(600);
    expect(rejected).toBeGreaterThan(3000);
    expect(index.footprintCount).toBe(accepted);

    // Vérification finale littérale : toutes les paires d'emprises posées, deux à deux.
    for (let a = 0; a < placed.length; a++) {
      const ba = placedBoxes[a] as [number, number, number, number];
      for (let b = a + 1; b < placed.length; b++) {
        const bb = placedBoxes[b] as [number, number, number, number];
        if (ba[0] > bb[2] || bb[0] > ba[2] || ba[1] > bb[3] || bb[1] > ba[3]) continue;
        expect(oracleGap(placed[a] as OracleShape, placed[b] as OracleShape)).toBeGreaterThan(-TOL);
      }
    }
  });

  it("respecte la distance libre demandée (clearanceM)", () => {
    const index = new OccupancyIndex({ sizeM: 200 });
    const rng = createRng(17);
    const placed: OracleShape[] = [];
    for (let i = 0; i < 3000; i++) {
      const x = (rng() * 2 - 1) * 90;
      const z = (rng() * 2 - 1) * 90;
      const r = 0.5 + rng() * 2;
      if (index.tryInsert(disk(x, z, r), { clearanceM: 4 }) === null) continue;
      for (const p of placed) expect(oracleGap({ type: "disk", x, z, r }, p)).toBeGreaterThan(4 - TOL);
      placed.push({ type: "disk", x, z, r });
    }
    expect(placed.length).toBeGreaterThan(100);
  });

  it("masques : couches évitées par défaut, évitement réglable, parcelles libres", () => {
    const index = new OccupancyIndex({ sizeM: 100, cellSizeM: 5 });
    index.addMask("road", capsule(-50, 0, 50, 0, 2));
    index.addMask("parcel", orientedRect(0, 20, 10, 10));
    index.addMask("reserved", disk(-30, -30, 5));
    expect(DEFAULT_AVOID).toBe(layerBits("road", "water", "reserved"));

    expect(index.tryInsert(disk(10, 1, 0.5))).toBeNull(); // sur la route
    expect(index.tryInsert(disk(-30, -27, 1))).toBeNull(); // zone réservée
    expect(index.tryInsert(disk(0, 20, 1))).not.toBeNull(); // dans la parcelle : permis
    expect(index.tryInsert(disk(3, 23, 1), { avoid: layerBits("parcel") })).toBeNull();
    const bridge = index.tryInsert(disk(20, 0, 1), { avoid: 0 }); // pile de pont : route ignorée
    expect(bridge).not.toBeNull();
    // une emprise bloque toujours les autres emprises, même avec avoid = 0
    expect(index.tryInsert(disk(20.5, 0, 1), { avoid: 0 })).toBeNull();
    expect(index.canInsert(disk(40, 30, 1))).toBe(true);
    expect(index.footprintCount).toBe(2);

    expect(index.maskAt(10, 1)).toBe(layerBits("road"));
    expect(index.maskAt(20, 0)).toBe(layerBits("road", "footprint"));
    expect(index.maskAt(20, 0, layerBits("road"))).toBe(layerBits("road"));
    expect(index.maskAt(40, 40)).toBe(0);
  });

  it("query, queryPoint, list et remove : résultats triés, dédupliqués, filtrés", () => {
    const index = new OccupancyIndex({ sizeM: 100, cellSizeM: 2 });
    const road = index.addMask("road", capsule(-50, 0, 50, 0, 1));
    const ids: number[] = [];
    for (let i = 0; i < 10; i++) {
      const id = index.tryInsert(orientedRect(-40 + i * 8, 10, 2.5, 2.5, i * 7), { data: 100 + i });
      expect(id).not.toBeNull();
      ids.push(id as number);
    }
    const hits = index.query(orientedRect(0, 5, 45, 10));
    expect(hits.map((e) => e.id)).toEqual([road, ...ids]);
    expect(index.query(orientedRect(0, 5, 45, 10), { layers: layerBits("footprint") }).map((e) => e.id)).toEqual(ids);
    expect(index.query(disk(0, 30, 2)).length).toBe(0);
    expect(index.query(disk(0, 30, 2), { clearanceM: 20 }).length).toBeGreaterThan(0);
    expect(index.queryPoint(-40, 10).map((e) => e.data)).toEqual([100]);
    expect(index.list(layerBits("road")).map((e) => e.id)).toEqual([road]);

    expect(index.remove(ids[3] as number)).toBe(true);
    expect(index.remove(ids[3] as number)).toBe(false);
    expect(index.get(ids[3] as number)).toBeUndefined();
    expect(index.footprintCount).toBe(9);
    expect(index.query(orientedRect(0, 5, 45, 10), { layers: layerBits("footprint") }).map((e) => e.id)).toEqual(
      ids.filter((_, k) => k !== 3),
    );
    // La place libérée est de nouveau disponible.
    expect(index.tryInsert(orientedRect(-40 + 3 * 8, 10, 2, 2))).not.toBeNull();
  });

  it("formes hors de la map : détectées comme à l'intérieur", () => {
    const index = new OccupancyIndex({ sizeM: 50, cellSizeM: 5 });
    expect(index.tryInsert(disk(500, 500, 3))).not.toBeNull();
    expect(index.tryInsert(disk(503, 501, 3))).toBeNull();
    expect(index.tryInsert(disk(-900, 10, 3))).not.toBeNull();
    expect(index.tryInsert(disk(-901, 11, 3))).toBeNull();
  });

  it("rasterize concorde avec maskAt sur chaque sommet de la grille du terrain", () => {
    const sizeM = 128;
    const index = new OccupancyIndex({ sizeM, cellSizeM: 4 });
    index.addMask("road", capsule(-64, -10, 64, 20, 3));
    for (const tri of triangulate([[10, 10], [50, 15], [40, 50], [25, 30], [5, 45]])) index.addMask("water", convexPolygon(tri));
    index.tryInsert(orientedRect(-30, 30, 8, 4, 25));
    const res = 65;
    const all = layerBits("footprint", "road", "water", "parcel", "reserved");
    const raster = index.rasterize(all, res);
    const onlyWater = index.rasterize(layerBits("water"), res);
    let covered = 0;
    for (let r = 0; r < res; r++) {
      for (let c = 0; c < res; c++) {
        const x = -sizeM / 2 + (c * sizeM) / (res - 1);
        const z = -sizeM / 2 + (r * sizeM) / (res - 1);
        expect(raster[r * res + c], `(${c}, ${r})`).toBe(index.maskAt(x, z));
        expect(onlyWater[r * res + c]).toBe(index.maskAt(x, z, layerBits("water")));
        if (raster[r * res + c]) covered++;
      }
    }
    expect(covered).toBeGreaterThan(200);
    expect(() => index.rasterize(all, 1)).toThrow(RangeError);
  });

  it("déterministe : même séquence d'opérations => mêmes identifiants et mêmes résultats", () => {
    const run = () => {
      const index = new OccupancyIndex({ sizeM: 200 });
      const rng = createRng(4242);
      const log: (number | null)[] = [];
      for (let i = 0; i < 2000; i++) log.push(index.tryInsert(randomDraw(rng, 100).shape));
      return { log, listed: index.list().map((e) => [e.id, e.shape.bounds.minX, e.shape.bounds.minZ]) };
    };
    expect(run()).toEqual(run());
  });

  it("refuse des options invalides", () => {
    expect(() => new OccupancyIndex({ sizeM: 0 })).toThrow(RangeError);
    expect(() => new OccupancyIndex({ sizeM: 10, cellSizeM: -1 })).toThrow(RangeError);
    expect(() => disk(0, 0, -1)).toThrow(RangeError);
    expect(() => capsule(0, 0, Number.NaN, 0, 1)).toThrow(RangeError);
  });
});
