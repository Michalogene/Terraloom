/**
 * Petits utilitaires d'octets communs à l'écriture et à la relecture du World Package.
 *
 * Aucune API propre à Node (`Buffer`, `fs`, `path`) : tout tourne aussi dans un Web Worker.
 * Les tampons binaires du paquet sont little-endian (glTF, R16) ; les flottants sont recopiés
 * BIT À BIT (jamais via `DataView.setFloat32`, qui peut canoniser les NaN), avec un échange
 * d'octets explicite si la plateforme est big-endian.
 */
import { WorldPackageError } from "./errors";

/** Vrai si la plateforme range ses entiers en little-endian (toutes celles visées en pratique). */
export const IS_LITTLE_ENDIAN = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;

/** Inverse l'ordre des octets de chaque mot de `width` octets, en place. */
function swapWords(bytes: Uint8Array, width: 2 | 4): void {
  for (let o = 0; o + width <= bytes.length; o += width) {
    for (let i = 0, j = width - 1; i < j; i++, j--) {
      const t = bytes[o + i] as number;
      bytes[o + i] = bytes[o + j] as number;
      bytes[o + j] = t;
    }
  }
}

/** Copie des flottants 32 bits en octets little-endian, au bit près. */
export function float32ToLeBytes(values: Float32Array): Uint8Array {
  const out = new Uint8Array(values.byteLength);
  out.set(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
  if (!IS_LITTLE_ENDIAN) swapWords(out, 4);
  return out;
}

/** Relit `count` flottants 32 bits little-endian à partir de `byteOffset`, au bit près (copie alignée). */
export function leBytesToFloat32(bytes: Uint8Array, byteOffset: number, count: number): Float32Array<ArrayBuffer> {
  const raw = bytes.slice(byteOffset, byteOffset + count * 4);
  if (raw.length !== count * 4) throw new RangeError("lecture de flottants hors du tampon");
  if (!IS_LITTLE_ENDIAN) swapWords(raw, 4);
  return new Float32Array(raw.buffer, raw.byteOffset, count);
}

/** Entiers 16 bits non signés -> octets little-endian. */
export function uint16ToLeBytes(values: Uint16Array): Uint8Array {
  const out = new Uint8Array(values.byteLength);
  out.set(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
  if (!IS_LITTLE_ENDIAN) swapWords(out, 2);
  return out;
}

/** Octets little-endian -> entiers 16 bits non signés (copie alignée). */
export function leBytesToUint16(bytes: Uint8Array, count: number): Uint16Array<ArrayBuffer> {
  const raw = bytes.slice(0, count * 2);
  if (raw.length !== count * 2) throw new RangeError("lecture d'entiers 16 bits hors du tampon");
  if (!IS_LITTLE_ENDIAN) swapWords(raw, 2);
  return new Uint16Array(raw.buffer, raw.byteOffset, count);
}

/** Concatène des suites d'octets. */
export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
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

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function utf8Encode(text: string): Uint8Array {
  return encoder.encode(text);
}

/** Décodage UTF-8 strict (une séquence invalide lève une erreur au lieu d'insérer U+FFFD). */
export function utf8Decode(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

/** Comparaison par unités de code (indépendante de la locale, contrairement à `localeCompare`). */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------- chemins ----------

/** Caractères refusés dans un chemin du paquet : interdits sous Windows ou dangereux à l'extraction. */
const FORBIDDEN_PATH_CHARS = /[\\:*?"<>|\u0000-\u001f\u007f]/;

/**
 * Motif d'erreur d'un chemin relatif du paquet, ou `null` s'il est sûr.
 * Sûr = relatif, séparateur `/`, aucun segment vide, `.` ou `..`, aucun caractère interdit,
 * aucun segment terminé par un point ou une espace (refusés par Windows), 1024 caractères au plus.
 */
export function unsafePathReason(path: string): string | null {
  if (path.length === 0) return "chemin vide";
  if (path.length > 1024) return "chemin de plus de 1024 caractères";
  if (path.startsWith("/")) return "chemin absolu";
  if (FORBIDDEN_PATH_CHARS.test(path)) return "caractère interdit (\\ : * ? \" < > | ou caractère de contrôle)";
  for (const segment of path.split("/")) {
    if (segment === "") return "segment vide";
    if (segment === "." || segment === "..") return `segment « ${segment} »`;
    if (segment.endsWith(".") || segment.endsWith(" ")) return "segment terminé par un point ou une espace";
  }
  return null;
}

/** Lève `package.bad_path` si `path` n'est pas un chemin relatif sûr. */
export function assertSafePath(path: string): void {
  const reason = unsafePathReason(path);
  if (reason) throw new WorldPackageError("package.bad_path", `chemin refusé « ${path} » : ${reason}`, path);
}

/** Vrai pour une URL absolue (schéma d'au moins deux lettres, pour ne pas confondre avec `C:`). */
export function isAbsoluteUrl(uri: string): boolean {
  return /^[a-z][a-z0-9+.-]+:/i.test(uri);
}

/** Joint une base et une URI relative avec exactement une barre oblique entre les deux. */
export function joinUrl(baseUrl: string, uri: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${uri.replace(/^\/+/, "")}`;
}

/** Extension (minuscules, sans le point) du dernier segment d'une URI, requête et fragment ôtés. */
export function uriExtension(uri: string): string | null {
  const clean = uri.split(/[?#]/, 1)[0] as string;
  const last = clean.slice(clean.lastIndexOf("/") + 1);
  const dot = last.lastIndexOf(".");
  if (dot <= 0 || dot === last.length - 1) return null;
  const ext = last.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : null;
}

// ---------- JSON ----------

const INLINE_ARRAY_MAX = 16;

function isScalar(v: unknown): boolean {
  return v === null || typeof v === "number" || typeof v === "string" || typeof v === "boolean";
}

function writeJson(value: unknown, indent: string, path: string): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "number":
      if (!Number.isFinite(value))
        throw new WorldPackageError("solution.invalid", `nombre non fini (${value}) en ${path} : JSON ne peut pas le représenter`, path);
      return JSON.stringify(value);
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "object":
      break;
    default:
      throw new WorldPackageError("solution.invalid", `valeur non sérialisable (${typeof value}) en ${path}`, path);
  }
  if (ArrayBuffer.isView(value))
    throw new WorldPackageError("solution.invalid", `tampon binaire inattendu dans le manifeste en ${path}`, path);
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    // Vecteurs, couleurs, petites listes : sur une ligne ; le reste : un élément par ligne.
    if (value.length <= INLINE_ARRAY_MAX && value.every(isScalar))
      return `[${value.map((v, i) => writeJson(v, inner, `${path}[${i}]`)).join(", ")}]`;
    return `[\n${value.map((v, i) => inner + writeJson(v, inner, `${path}[${i}]`)).join(",\n")}\n${indent}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return "{}";
  return `{\n${entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${writeJson(v, inner, `${path}.${k}`)}`).join(",\n")}\n${indent}}`;
}

/**
 * JSON lisible et déterministe : objets indentés (ordre d'insertion des clés), petits tableaux de
 * scalaires sur une ligne. Les nombres s'écrivent au plus court qui se relit à l'identique (aucune
 * perte sur un double). Un nombre non fini lève `solution.invalid` au lieu de devenir `null`.
 */
export function stringifyJson(value: unknown): string {
  return `${writeJson(value, "", "$")}\n`;
}
