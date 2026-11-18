/**
 * Empreintes de reproductibilité (ARCHITECTURE.md §3.4) :
 *   blueprintHash = SHA-256( UTF-8( JSON canonique du blueprint ) ), en hexadécimal minuscule.
 *
 * JSON canonique : clés d'objet triées par unités de code UTF-16 (comme RFC 8785), aucun
 * espace, nombres et chaînes sérialisés par `JSON.stringify` (forme la plus courte, fixée par
 * ECMA-262), propriétés `undefined` omises. Deux blueprints égaux en valeur donnent donc la
 * même empreinte, quel que soit l'ordre de leurs clés.
 *
 * SHA-256 (FIPS 180-4) synchrone en TypeScript pur : pas de `crypto.subtle` (asynchrone), pas
 * de `node:crypto` — tourne tel quel dans un Web Worker comme dans Node.
 */
import type { MapBlueprint, Sha256 } from "@terraloom/contracts";

// =======================================================================================
// JSON canonique
// =======================================================================================

/**
 * Sérialise une valeur JSON en forme canonique. Lève une TypeError pour ce que JSON ne sait
 * pas représenter fidèlement : nombre non fini, bigint, fonction, symbole, Map, Set,
 * tableau typé, référence circulaire.
 */
export function canonicalJson(value: unknown): string {
  const out: string[] = [];
  write(value, out, [], "$");
  return out.join("");
}

function write(value: unknown, out: string[], stack: object[], path: string): void {
  if (value === null) {
    out.push("null");
    return;
  }
  switch (typeof value) {
    case "boolean":
      out.push(value ? "true" : "false");
      return;
    case "number":
      if (!Number.isFinite(value)) throw new TypeError(`canonicalJson : nombre non fini en ${path}`);
      out.push(JSON.stringify(value));
      return;
    case "string":
      out.push(JSON.stringify(value));
      return;
    case "object":
      break;
    default:
      throw new TypeError(`canonicalJson : type ${typeof value} non sérialisable en ${path}`);
  }
  const obj = value as object;
  if (stack.includes(obj)) throw new TypeError(`canonicalJson : référence circulaire en ${path}`);
  if (typeof (obj as { toJSON?: unknown }).toJSON === "function") {
    write((obj as { toJSON: () => unknown }).toJSON(), out, stack, path);
    return;
  }
  if (obj instanceof Map || obj instanceof Set || ArrayBuffer.isView(obj) || obj instanceof ArrayBuffer)
    throw new TypeError(`canonicalJson : ${obj.constructor.name} non sérialisable en ${path}`);
  stack.push(obj);
  if (Array.isArray(obj)) {
    out.push("[");
    for (let i = 0; i < obj.length; i++) {
      if (i > 0) out.push(",");
      const item: unknown = obj[i];
      // Comme JSON.stringify : un élément absent ou non représentable devient null.
      if (item === undefined || typeof item === "function" || typeof item === "symbol") out.push("null");
      else write(item, out, stack, `${path}[${i}]`);
    }
    out.push("]");
  } else {
    const rec = obj as Record<string, unknown>;
    const keys = Object.keys(rec).sort(compareUtf16);
    out.push("{");
    let first = true;
    for (const k of keys) {
      const v = rec[k];
      if (v === undefined) continue;
      if (!first) out.push(",");
      first = false;
      out.push(JSON.stringify(k), ":");
      write(v, out, stack, `${path}.${k}`);
    }
    out.push("}");
  }
  stack.pop();
}

/** Ordre des unités de code UTF-16 (indépendant de la locale). */
function compareUtf16(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// =======================================================================================
// UTF-8
// =======================================================================================

/** Encode une chaîne en UTF-8 ; une demi-paire de substitution isolée devient U+FFFD (comme TextEncoder). */
export function utf8Encode(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const lo = text.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
        i++;
      } else cp = 0xfffd;
    } else if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  return Uint8Array.from(out);
}

// =======================================================================================
// SHA-256 (FIPS 180-4)
// =======================================================================================

const K = Uint32Array.of(
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
);

const H0 = Uint32Array.of(0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19);

/** Condensé SHA-256 (32 octets) d'une suite d'octets. */
export function sha256(message: Uint8Array): Uint8Array {
  const len = message.length;
  // Message + 0x80 + zéros + longueur en bits sur 64 bits, arrondi à 64 octets.
  const total = (((len + 9 + 63) >>> 6) << 6) >>> 0;
  const buf = new Uint8Array(total);
  buf.set(message);
  buf[len] = 0x80;
  const bitsHi = Math.floor(len / 0x20000000); // (len × 8) / 2³²
  const bitsLo = (len << 3) >>> 0;
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, bitsHi, false);
  view.setUint32(total - 4, bitsLo, false);

  const h = H0.slice();
  const w = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(off + 4 * t, false);
    for (let t = 16; t < 64; t++) {
      const x = w[t - 15] as number;
      const y = w[t - 2] as number;
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[t] = ((w[t - 16] as number) + s0 + (w[t - 7] as number) + s1) >>> 0;
    }
    let a = h[0] as number;
    let b = h[1] as number;
    let c = h[2] as number;
    let d = h[3] as number;
    let e = h[4] as number;
    let f = h[5] as number;
    let g = h[6] as number;
    let hh = h[7] as number;
    for (let t = 0; t < 64; t++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + (K[t] as number) + (w[t] as number)) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = ((h[0] as number) + a) >>> 0;
    h[1] = ((h[1] as number) + b) >>> 0;
    h[2] = ((h[2] as number) + c) >>> 0;
    h[3] = ((h[3] as number) + d) >>> 0;
    h[4] = ((h[4] as number) + e) >>> 0;
    h[5] = ((h[5] as number) + f) >>> 0;
    h[6] = ((h[6] as number) + g) >>> 0;
    h[7] = ((h[7] as number) + hh) >>> 0;
  }
  const digest = new Uint8Array(32);
  const dv = new DataView(digest.buffer);
  for (let i = 0; i < 8; i++) dv.setUint32(4 * i, h[i] as number, false);
  return digest;
}

const HEX = "0123456789abcdef";

/** Octets -> hexadécimal minuscule. */
export function toHex(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] as number;
    s += HEX[b >> 4] + (HEX[b & 15] as string);
  }
  return s;
}

/** SHA-256 hexadécimal d'une chaîne (encodée en UTF-8) ou d'octets. */
export function sha256Hex(input: string | Uint8Array): Sha256 {
  return toHex(sha256(typeof input === "string" ? utf8Encode(input) : input));
}

/** SHA-256 hexadécimal du JSON canonique d'une valeur. */
export function hashCanonical(value: unknown): Sha256 {
  return sha256Hex(canonicalJson(value));
}

/** Empreinte de reproductibilité du blueprint (`WorldSolution.blueprintHash`). */
export function hashBlueprint(blueprint: MapBlueprint): Sha256 {
  return hashCanonical(blueprint);
}
