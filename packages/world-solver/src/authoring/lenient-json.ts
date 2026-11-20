/**
 * Analyseur JSON TOLÉRANT pour les réponses de LLM.
 *
 * Accepte le JSON standard (RFC 8259) et, en le signalant, les écarts que les modèles
 * produisent le plus souvent : commentaires `//` et `/* *\/`, virgules finales, guillemets
 * typographiques ou simples, clés sans guillemets, littéraux Python (`True`, `False`, `None`),
 * caractères de contrôle bruts dans les chaînes, clés en double (la dernière l'emporte, comme
 * `JSON.parse`). Refuse ce qui n'a pas d'interprétation sûre (`NaN`, `Infinity`, nombres mal
 * formés, virgule manquante) avec une position et un message en français, indépendants du
 * moteur JavaScript (les messages de `JSON.parse` varient d'un navigateur à l'autre).
 *
 * Distingue la réponse TRONQUÉE (fin du texte au milieu d'une valeur : limite de sortie du
 * modèle atteinte) de l'erreur de syntaxe. Les propriétés sont créées comme propriétés propres
 * (`__proto__` reste une donnée et ne touche jamais au prototype).
 *
 * Pur : aucune E/S, aucune API propre à Node.
 */

/** Écarts au JSON strict acceptés et réparés. */
export type JsonRepair =
  | "comments"
  | "trailing_commas"
  | "nonstandard_quotes"
  | "unquoted_keys"
  | "python_literals"
  | "control_characters"
  | "duplicate_keys";

export const JSON_REPAIR_LABELS: Readonly<Record<JsonRepair, string>> = {
  comments: "commentaires retirés",
  trailing_commas: "virgules finales retirées",
  nonstandard_quotes: "guillemets typographiques ou simples remplacés",
  unquoted_keys: "clés sans guillemets acceptées",
  python_literals: "littéraux Python (True, False, None) convertis",
  control_characters: "retours à la ligne bruts échappés dans les chaînes",
  duplicate_keys: "clés en double (la dernière valeur est conservée)",
};

export interface LenientJsonSuccess {
  ok: true;
  value: unknown;
  /** Index (dans le texte complet) du premier caractère de la valeur. */
  start: number;
  /** Index juste après le dernier caractère de la valeur. */
  end: number;
  /** Écarts réparés, dans l'ordre de première rencontre. */
  repairs: JsonRepair[];
  /** Chemins (notation `a.b[0]`) des clés vues plusieurs fois. */
  duplicateKeys: string[];
}

export interface LenientJsonFailure {
  ok: false;
  /** true : le texte s'arrête au milieu d'une valeur (réponse coupée). */
  truncated: boolean;
  /** Index de l'erreur dans le texte complet. */
  offset: number;
  start: number;
  /** Message en français, sans la position. */
  reason: string;
}

export type LenientJsonResult = LenientJsonSuccess | LenientJsonFailure;

const MAX_DEPTH = 256;

class JsonError {
  constructor(
    readonly offset: number,
    readonly reason: string,
    readonly truncated: boolean,
  ) {}
}

/** Guillemet ouvrant -> guillemet fermant attendu. */
const QUOTES: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  "“": "”", // “ ”
  "”": "”", // ” utilisé des deux côtés
  "‘": "’", // ‘ ’
  "«": "»", // « »
};

const WHITESPACE = new Set([" ", "\t", "\n", "\r", " ", "﻿", " ", " ", " "]);

const isDigit = (c: string | undefined): boolean => c !== undefined && c >= "0" && c <= "9";
const isIdentStart = (c: string | undefined): boolean =>
  c !== undefined && ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c === "$");
const isIdentPart = (c: string | undefined): boolean => isIdentStart(c) || isDigit(c) || c === "-";

/** Formate un chemin (clés et indices) en notation `a.b[0].c`. */
export function formatJsonPath(path: readonly (string | number)[]): string {
  let out = "";
  for (const k of path) {
    if (typeof k === "number") out += `[${k}]`;
    else out += out === "" ? k : `.${k}`;
  }
  return out;
}

/** Échantillon lisible d'un caractère (pour les messages). */
function showChar(c: string): string {
  if (c === "\n") return "retour à la ligne";
  if (c === "\t") return "tabulation";
  if (c === " ") return "espace";
  return `« ${c} »`;
}

class Parser {
  pos: number;
  private readonly repairs: JsonRepair[] = [];
  readonly duplicateKeys: string[] = [];
  private readonly path: (string | number)[] = [];

  constructor(
    private readonly s: string,
    start: number,
  ) {
    this.pos = start;
  }

  get repairList(): JsonRepair[] {
    return this.repairs;
  }

  private repair(r: JsonRepair): void {
    if (!this.repairs.includes(r)) this.repairs.push(r);
  }

  private eof(what: string): JsonError {
    return new JsonError(this.s.length, `fin du texte au milieu ${what}`, true);
  }

  private fail(reason: string, at = this.pos): JsonError {
    return new JsonError(at, reason, false);
  }

  skipWs(): void {
    const s = this.s;
    for (;;) {
      const c = s[this.pos];
      if (c === undefined) return;
      if (WHITESPACE.has(c)) {
        this.pos++;
        continue;
      }
      if (c === "/" && s[this.pos + 1] === "/") {
        this.repair("comments");
        this.pos += 2;
        while (this.pos < s.length && s[this.pos] !== "\n") this.pos++;
        continue;
      }
      if (c === "/" && s[this.pos + 1] === "*") {
        this.repair("comments");
        const close = s.indexOf("*/", this.pos + 2);
        if (close < 0) throw this.eof("d'un commentaire /* … */");
        this.pos = close + 2;
        continue;
      }
      return;
    }
  }

  parseValue(depth: number): unknown {
    if (depth > MAX_DEPTH) throw this.fail(`imbrication trop profonde (plus de ${MAX_DEPTH} niveaux)`);
    this.skipWs();
    const c = this.s[this.pos];
    if (c === undefined) throw this.eof("d'une valeur");
    if (c === "{") return this.parseObject(depth);
    if (c === "[") return this.parseArray(depth);
    if (c in QUOTES) return this.parseString();
    if (c === "-" || isDigit(c)) return this.parseNumber();
    if (isIdentStart(c)) return this.parseLiteral();
    throw this.fail(`caractère inattendu ${showChar(c)} à la place d'une valeur`);
  }

  private parseObject(depth: number): Record<string, unknown> {
    const s = this.s;
    this.pos++; // {
    const obj: Record<string, unknown> = {};
    const seen = new Set<string>();
    this.skipWs();
    if (s[this.pos] === "}") {
      this.pos++;
      return obj;
    }
    for (;;) {
      this.skipWs();
      const c = s[this.pos];
      if (c === undefined) throw this.eof("d'un objet (accolade « } » jamais fermée)");
      let key: string;
      if (c in QUOTES) key = this.parseString();
      else if (isIdentStart(c)) {
        const begin = this.pos;
        while (isIdentPart(s[this.pos])) this.pos++;
        key = s.slice(begin, this.pos);
        this.repair("unquoted_keys");
      } else if (c === "}") {
        // `{ "a": 1, }` est traité plus bas ; ici : `{ , }` ou `{ }` après virgule.
        throw this.fail("clé attendue après la virgule");
      } else throw this.fail(`clé entre guillemets attendue, trouvé ${showChar(c)}`);

      this.skipWs();
      const colon = s[this.pos];
      if (colon === undefined) throw this.eof(`de l'objet (valeur de la clé « ${key} » absente)`);
      if (colon !== ":") throw this.fail(`« : » attendu après la clé « ${key} », trouvé ${showChar(colon)}`);
      this.pos++;

      this.path.push(key);
      const value = this.parseValue(depth + 1);
      if (seen.has(key)) {
        this.repair("duplicate_keys");
        this.duplicateKeys.push(formatJsonPath(this.path));
      }
      this.path.pop();
      seen.add(key);
      Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });

      this.skipWs();
      const sep = s[this.pos];
      if (sep === undefined) throw this.eof("d'un objet (accolade « } » jamais fermée)");
      if (sep === ",") {
        this.pos++;
        this.skipWs();
        if (s[this.pos] === "}") {
          this.repair("trailing_commas");
          this.pos++;
          return obj;
        }
        continue;
      }
      if (sep === "}") {
        this.pos++;
        return obj;
      }
      if (sep in QUOTES || isIdentStart(sep))
        throw this.fail(`virgule manquante avant la clé suivante (après la valeur de « ${key} »)`);
      throw this.fail(`« , » ou « } » attendu après la valeur de « ${key} », trouvé ${showChar(sep)}`);
    }
  }

  private parseArray(depth: number): unknown[] {
    const s = this.s;
    this.pos++; // [
    const arr: unknown[] = [];
    this.skipWs();
    if (s[this.pos] === "]") {
      this.pos++;
      return arr;
    }
    for (;;) {
      this.skipWs();
      if (s[this.pos] === undefined) throw this.eof("d'un tableau (crochet « ] » jamais fermé)");
      if (s[this.pos] === ",") throw this.fail("élément de tableau vide (deux virgules de suite)");
      this.path.push(arr.length);
      arr.push(this.parseValue(depth + 1));
      this.path.pop();
      this.skipWs();
      const sep = s[this.pos];
      if (sep === undefined) throw this.eof("d'un tableau (crochet « ] » jamais fermé)");
      if (sep === ",") {
        this.pos++;
        this.skipWs();
        if (s[this.pos] === "]") {
          this.repair("trailing_commas");
          this.pos++;
          return arr;
        }
        continue;
      }
      if (sep === "]") {
        this.pos++;
        return arr;
      }
      throw this.fail(`« , » ou « ] » attendu entre deux éléments du tableau, trouvé ${showChar(sep)}`);
    }
  }

  private parseString(): string {
    const s = this.s;
    const open = s[this.pos] as string;
    const close = QUOTES[open] as string;
    if (open !== '"') this.repair("nonstandard_quotes");
    this.pos++;
    let out = "";
    for (;;) {
      const c = s[this.pos];
      if (c === undefined) throw new JsonError(s.length, "fin du texte au milieu d'une chaîne de caractères", true);
      if (c === close) {
        this.pos++;
        return out;
      }
      if (c === "\\") {
        const e = s[this.pos + 1];
        if (e === undefined) throw this.eof("d'une séquence d'échappement");
        switch (e) {
          case '"':
            out += '"';
            break;
          case "\\":
            out += "\\";
            break;
          case "/":
            out += "/";
            break;
          case "b":
            out += "\b";
            break;
          case "f":
            out += "\f";
            break;
          case "n":
            out += "\n";
            break;
          case "r":
            out += "\r";
            break;
          case "t":
            out += "\t";
            break;
          case "'":
            this.repair("nonstandard_quotes");
            out += "'";
            break;
          case "u": {
            const hex = s.slice(this.pos + 2, this.pos + 6);
            if (hex.length < 4) throw this.eof("d'une séquence \\u");
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw this.fail(`séquence d'échappement « \\u${hex} » invalide (4 chiffres hexadécimaux attendus)`);
            out += String.fromCharCode(parseInt(hex, 16));
            this.pos += 4;
            break;
          }
          default:
            throw this.fail(`séquence d'échappement « \\${e} » invalide dans une chaîne`);
        }
        this.pos += 2;
        continue;
      }
      if (c < " ") {
        this.repair("control_characters");
        out += c;
        this.pos++;
        continue;
      }
      out += c;
      this.pos++;
    }
  }

  private parseNumber(): number {
    const s = this.s;
    const begin = this.pos;
    if (s[this.pos] === "-") this.pos++;
    if (s[this.pos] === undefined) throw this.eof("d'un nombre");
    if (s[this.pos] === "0") {
      this.pos++;
      if (isDigit(s[this.pos])) throw this.fail("nombre mal formé : zéro non significatif en tête", begin);
    } else if (isDigit(s[this.pos])) {
      while (isDigit(s[this.pos])) this.pos++;
    } else if (s.startsWith("Infinity", this.pos)) {
      throw this.fail("« -Infinity » n'est pas une valeur JSON : écris un nombre fini", begin);
    } else throw this.fail("nombre mal formé : chiffre attendu après « - »", begin);
    if (s[this.pos] === ".") {
      this.pos++;
      if (s[this.pos] === undefined) throw this.eof("d'un nombre");
      if (!isDigit(s[this.pos])) throw this.fail("nombre mal formé : chiffre attendu après la virgule décimale « . »", begin);
      while (isDigit(s[this.pos])) this.pos++;
    }
    if (s[this.pos] === "e" || s[this.pos] === "E") {
      this.pos++;
      if (s[this.pos] === "+" || s[this.pos] === "-") this.pos++;
      if (s[this.pos] === undefined) throw this.eof("d'un nombre");
      if (!isDigit(s[this.pos])) throw this.fail("nombre mal formé : exposant sans chiffre", begin);
      while (isDigit(s[this.pos])) this.pos++;
    }
    if (isIdentStart(s[this.pos])) throw this.fail(`nombre mal formé : « ${s.slice(begin, this.pos + 1)} »`, begin);
    const text = s.slice(begin, this.pos);
    const n = Number(text);
    if (!Number.isFinite(n)) throw this.fail(`nombre hors limites : ${text}`, begin);
    return n;
  }

  private parseLiteral(): unknown {
    const s = this.s;
    const begin = this.pos;
    while (isIdentPart(s[this.pos])) this.pos++;
    const word = s.slice(begin, this.pos);
    switch (word) {
      case "true":
        return true;
      case "false":
        return false;
      case "null":
        return null;
      case "True":
        this.repair("python_literals");
        return true;
      case "False":
        this.repair("python_literals");
        return false;
      case "None":
        this.repair("python_literals");
        return null;
      case "NaN":
      case "Infinity":
      case "undefined":
        throw this.fail(`« ${word} » n'est pas une valeur JSON : écris un nombre fini ou null`, begin);
      default:
        if (this.pos >= s.length && "truefalsenull".includes(word) && word.length > 0)
          throw this.eof(`du littéral « ${word}… »`);
        throw this.fail(`mot « ${word} » inattendu : une chaîne doit être entre guillemets doubles`, begin);
    }
  }
}

/**
 * Lit UNE valeur JSON commençant à `start` (espaces et commentaires sautés). Le texte qui suit
 * la valeur est ignoré : `end` indique où elle s'arrête.
 */
export function parseLenientJson(text: string, start = 0): LenientJsonResult {
  const p = new Parser(text, start);
  try {
    p.skipWs();
    const valueStart = p.pos;
    const value = p.parseValue(0);
    return { ok: true, value, start: valueStart, end: p.pos, repairs: p.repairList, duplicateKeys: p.duplicateKeys };
  } catch (e) {
    if (e instanceof JsonError) return { ok: false, truncated: e.truncated, offset: e.offset, start, reason: e.reason };
    throw e;
  }
}

/** Ligne et colonne (à partir de 1) d'un index du texte. */
export function lineColumn(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lastBreak = -1;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lastBreak = i;
    }
  }
  return { line, column: end - lastBreak };
}

/** Extrait d'une ligne autour d'un index, avec un repère « ⟦ici⟧ ». */
export function excerptAround(text: string, offset: number, radius = 30): string {
  const at = Math.min(Math.max(0, offset), text.length);
  const from = Math.max(0, at - radius);
  const to = Math.min(text.length, at + radius);
  const clean = (t: string) => t.replace(/\s+/g, " ");
  return `${from > 0 ? "…" : ""}${clean(text.slice(from, at))}⟦ici⟧${clean(text.slice(at, to))}${to < text.length ? "…" : ""}`;
}
