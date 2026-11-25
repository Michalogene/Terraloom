/**
 * Gabarits de générateurs : `generator.author` sans que le modèle écrive une ligne de code.
 *
 * ARCHITECTURE.md §2.1 (niveau C) demande un module Python ; CLAUDE.md interdit que du code écrit
 * par un LLM soit exécuté. Le modèle écrit donc un GABARIT JSON : une table de paramètres bornés et
 * un programme de formes dont les nombres peuvent être des expressions arithmétiques (« =widthM/2 »).
 *  - Le CLI l'instancie lui-même (arithmétique seule, aucune évaluation de code) en recettes
 *    `core.shape_program`, qu'il construit dans Blender sur des dizaines de jeux de paramètres.
 *  - Le module Python soumis est PRODUIT par ce fichier : un texte fixe, plus le gabarit en JSON.
 *    Un relecteur régénère le texte et le compare à l'octet près (`verifySource`) : aucune autre
 *    ligne de Python ne peut donc entrer dans le catalogue par cette voie.
 * L'évaluateur est écrit deux fois, en TypeScript ici et en Python dans le module produit ; un test
 * vérifie qu'ils donnent la même géométrie.
 */
import { ASSET_STANDARD, AssetCategorySchema, SlugSchema, createRng, deriveSeed, z } from "@terraloom/contracts";
import type { AssetCategory, AssetRecipe, ContractIssue, GeneratorSpec } from "@terraloom/contracts";
import { checkSchema, issue } from "./core";

/** Version du texte fixe du module produit. */
export const TEMPLATE_FORMAT = 1;
export const SHAPE_PROGRAM_ID = "core.shape_program";
export const MAX_TEMPLATE_PARAMS = 16;
/** Budget d'opérations de `core.shape_program`. */
export const MAX_TEMPLATE_OPS = 64;
const MAX_EXPRESSION_CHARS = 200;
const MAX_VALUE_DEPTH = 8;
const MAX_VALUES = 4_000;

const ParamNameSchema = z.string().regex(/^[a-z][A-Za-z0-9]{1,31}$/, "nom de paramètre en camelCase ASCII attendu");

export const TemplateParamSchema = z.object({
  name: ParamNameSchema,
  minimum: z.number(),
  maximum: z.number(),
  default: z.number(),
  integer: z.boolean(),
  /** Explication courte, en français. */
  doc: z.string().min(3).max(160),
});
export type TemplateParam = z.infer<typeof TemplateParamSchema>;

export const TemplateDraftSchema = z.object({
  title: z.string().min(3).max(80),
  description: z.string().min(10).max(600),
  params: z.array(TemplateParamSchema).min(1).max(MAX_TEMPLATE_PARAMS),
  /** Expressions qui doivent être strictement positives, avec le message affiché sinon. */
  constraints: z.array(z.object({ expr: z.string().min(1).max(MAX_EXPRESSION_CHARS), message: z.string().min(3).max(200) })).max(12),
  /** Opérations de `core.shape_program` ; « =expression » à la place d'un nombre, « when » facultatif. */
  ops: z.array(z.record(z.string(), z.unknown())).min(1).max(MAX_TEMPLATE_OPS),
  /** Jeux de paramètres d'exemple (paramètres absents = valeur par défaut). */
  examples: z.array(z.object({ seed: z.number().int().min(0).max(0xffffffff), params: z.record(z.string(), z.number()) })).min(2).max(6),
});
export type TemplateDraft = z.infer<typeof TemplateDraftSchema>;

/** Contenu embarqué dans le module produit (tout ce qui varie d'un générateur à l'autre). */
export const GeneratorTemplateSchema = z.strictObject({
  format: z.literal(TEMPLATE_FORMAT),
  id: SlugSchema,
  version: z.number().int().positive(),
  title: z.string().min(1),
  description: z.string(),
  category: AssetCategorySchema,
  params: z.array(z.strictObject(TemplateParamSchema.shape)).min(1).max(MAX_TEMPLATE_PARAMS),
  constraints: z.array(z.strictObject({ expr: z.string(), message: z.string() })),
  ops: z.array(z.record(z.string(), z.unknown())).min(1).max(MAX_TEMPLATE_OPS),
});
export type GeneratorTemplate = z.infer<typeof GeneratorTemplateSchema>;

// =====================================================================================
// Expressions
// =====================================================================================

export class ExpressionError extends Error {
  override readonly name = "ExpressionError";
}

const FUNCTIONS: Readonly<Record<string, readonly [number, number]>> = {
  min: [2, 8],
  max: [2, 8],
  floor: [1, 1],
  ceil: [1, 1],
  round: [1, 1],
  abs: [1, 1],
  sqrt: [1, 1],
  sin: [1, 1],
  cos: [1, 1],
  clamp: [3, 3],
  if: [3, 3],
  rand: [1, 1],
};
export const FUNCTION_NAMES = Object.keys(FUNCTIONS);

/**
 * Évalue une expression : + − × ÷, parenthèses, paramètres, fonctions de `FUNCTIONS`
 * (sin et cos en degrés, round = partie entière de x + 0,5, if(c, a, b) = a si c > 0, rand(k) =
 * tirage 0..1 de la graine de la recette). Toute valeur non finie est une erreur.
 */
export function evaluateExpression(text: string, env: Readonly<Record<string, number>>, seed: number): number {
  const fail = (message: string): never => {
    throw new ExpressionError(`« ${text} » : ${message}`);
  };
  if (text.length > MAX_EXPRESSION_CHARS) fail(`expression de plus de ${MAX_EXPRESSION_CHARS} caractères`);
  const tokens: string[] = [];
  const re = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z][A-Za-z0-9]*)|([-+*/(),]))/y;
  let at = 0;
  const trimmed = text.trimEnd();
  while (at < trimmed.length) {
    re.lastIndex = at;
    const m = re.exec(trimmed);
    if (!m) return fail(`caractère inattendu « ${trimmed[at] ?? ""} »`);
    tokens.push((m[1] ?? m[2] ?? m[3]) as string);
    at = re.lastIndex;
  }
  let pos = 0;
  const finite = (x: number): number => (Number.isFinite(x) ? x : fail("valeur non finie (division par zéro ?)"));
  const expect = (t: string) => {
    if (tokens[pos] !== t) fail(`« ${t} » attendu${tokens[pos] ? ` avant « ${tokens[pos]} »` : " à la fin"}`);
    pos++;
  };
  function call(name: string, args: number[]): number {
    const arity = FUNCTIONS[name] as readonly [number, number];
    if (args.length < arity[0] || args.length > arity[1]) return fail(`${name} attend ${arity[0] === arity[1] ? arity[0] : `${arity[0]} à ${arity[1]}`} argument(s)`);
    const [a, b, c] = args as [number, number, number];
    switch (name) {
      case "min":
        return Math.min(...args);
      case "max":
        return Math.max(...args);
      case "floor":
        return Math.floor(a);
      case "ceil":
        return Math.ceil(a);
      case "round":
        return Math.floor(a + 0.5);
      case "abs":
        return Math.abs(a);
      case "sqrt":
        return a < 0 ? fail("racine carrée d'un nombre négatif") : Math.sqrt(a);
      case "sin":
        return Math.sin((a * Math.PI) / 180);
      case "cos":
        return Math.cos((a * Math.PI) / 180);
      case "clamp":
        return Math.min(Math.max(a, b), c);
      case "if":
        return a > 0 ? b : c;
      default: {
        if (!Number.isInteger(a) || a < 0 || a > 63) return fail("rand attend un numéro entier de 0 à 63");
        return createRng(deriveSeed(seed, `rand:${a}`))();
      }
    }
  }
  function primary(): number {
    const t = tokens[pos];
    if (t === undefined) return fail("expression incomplète");
    pos++;
    if (/^\d/.test(t)) return Number(t);
    if (t === "(") {
      const v = sum();
      expect(")");
      return v;
    }
    if (/^[A-Za-z]/.test(t)) {
      if (tokens[pos] === "(") {
        if (!Object.hasOwn(FUNCTIONS, t)) return fail(`fonction inconnue « ${t} » (${FUNCTION_NAMES.join(", ")})`);
        pos++;
        const args = [sum()];
        while (tokens[pos] === ",") {
          pos++;
          args.push(sum());
        }
        expect(")");
        return finite(call(t, args));
      }
      return Object.hasOwn(env, t) ? (env[t] as number) : fail(`paramètre inconnu « ${t} » (${Object.keys(env).join(", ")})`);
    }
    return fail(`« ${t} » inattendu`);
  }
  function unary(): number {
    if (tokens[pos] === "-") {
      pos++;
      return -unary();
    }
    return primary();
  }
  function product(): number {
    let v = unary();
    for (;;) {
      const op = tokens[pos];
      if (op !== "*" && op !== "/") return v;
      pos++;
      const r = unary();
      v = finite(op === "*" ? v * r : v / r);
    }
  }
  function sum(): number {
    let v = product();
    for (;;) {
      const op = tokens[pos];
      if (op !== "+" && op !== "-") return v;
      pos++;
      const r = product();
      v = finite(op === "+" ? v + r : v - r);
    }
  }
  if (tokens.length === 0) fail("expression vide");
  const value = sum();
  if (pos < tokens.length) fail(`« ${tokens[pos] as string} » inattendu`);
  return finite(value);
}

// =====================================================================================
// Paramètres et instanciation
// =====================================================================================

type Values = Record<string, number>;

/** Complète et contrôle un jeu de paramètres (mêmes règles que `params.read_params`). */
export function readTemplateParams(template: Pick<GeneratorTemplate, "params">, given: Readonly<Record<string, unknown>>): { values: Values; issues: ContractIssue[] } {
  const issues: ContractIssue[] = [];
  const names = new Set(template.params.map((p) => p.name));
  for (const key of Object.keys(given)) if (!names.has(key)) issues.push(issue(`params.${key}`, "field.unknown", `params.${key} : paramètre inconnu (${[...names].join(", ")}).`));
  const values: Values = {};
  for (const p of template.params) {
    const v = Object.hasOwn(given, p.name) ? given[p.name] : p.default;
    if (typeof v !== "number" || !Number.isFinite(v) || (p.integer && !Number.isInteger(v))) {
      issues.push(issue(`params.${p.name}`, "field.type", `params.${p.name} : ${p.integer ? "entier" : "nombre"} attendu.`));
    } else if (v < p.minimum || v > p.maximum) {
      issues.push(issue(`params.${p.name}`, "field.range", `params.${p.name} : doit être de ${p.minimum} à ${p.maximum} (reçu : ${v}).`));
    } else values[p.name] = v;
  }
  return { values, issues };
}

/** Contraintes non tenues par un jeu de paramètres complet. */
export function constraintIssues(template: Pick<GeneratorTemplate, "constraints">, values: Values): ContractIssue[] {
  const out: ContractIssue[] = [];
  template.constraints.forEach((c, i) => {
    try {
      if (evaluateExpression(c.expr, values, 0) <= 0) out.push(issue(`constraints[${i}]`, "template.constraint", `params : ${c.message}`));
    } catch (e) {
      if (!(e instanceof ExpressionError)) throw e;
      out.push(issue(`constraints[${i}]`, "template.expression", `constraints[${i}] : ${e.message}`));
    }
  });
  return out;
}

/** Remplace récursivement les expressions ; la clé « when » retire l'opération si elle vaut ≤ 0. */
export function expandOps(template: Pick<GeneratorTemplate, "ops">, values: Values, seed: number): { ops: Array<Record<string, unknown>>; issues: ContractIssue[] } {
  const issues: ContractIssue[] = [];
  let count = 0;
  const walk = (v: unknown, path: string, depth: number): unknown => {
    if (++count > MAX_VALUES || depth > MAX_VALUE_DEPTH) throw new ExpressionError(`${path} : gabarit trop volumineux ou trop imbriqué`);
    if (typeof v === "string" && v.startsWith("=")) {
      try {
        return evaluateExpression(v.slice(1), values, seed);
      } catch (e) {
        if (!(e instanceof ExpressionError)) throw e;
        issues.push(issue(path, "template.expression", `${path} : ${e.message}`));
        return 0;
      }
    }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, `${path}[${i}]`, depth + 1));
    if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, `${path}.${k}`, depth + 1)]));
    return v;
  };
  const ops: Array<Record<string, unknown>> = [];
  template.ops.forEach((op, i) => {
    const path = `ops[${i}]`;
    try {
      const { when, ...rest } = walk(op, path, 0) as Record<string, unknown>;
      if (when !== undefined) {
        if (typeof when !== "number") {
          issues.push(issue(`${path}.when`, "template.when", `${path}.when : expression « =… » attendue.`));
          return;
        }
        if (when <= 0) return;
      }
      ops.push(rest);
    } catch (e) {
      if (!(e instanceof ExpressionError)) throw e;
      issues.push(issue(path, "template.size", e.message));
    }
  });
  return { ops, issues };
}

/** Recette `core.shape_program` équivalente à un jeu de paramètres, ou la liste des problèmes. */
export function instantiate(template: GeneratorTemplate, given: Readonly<Record<string, unknown>>, seed: number): { recipe: AssetRecipe | null; issues: ContractIssue[] } {
  const { values, issues } = readTemplateParams(template, given);
  if (issues.length) return { recipe: null, issues };
  const broken = constraintIssues(template, values);
  if (broken.length) return { recipe: null, issues: broken };
  const expanded = expandOps(template, values, seed);
  if (expanded.issues.length) return { recipe: null, issues: expanded.issues };
  return { recipe: { recipeVersion: 1, generatorId: SHAPE_PROGRAM_ID, generatorVersion: 1, seed, params: { ops: expanded.ops } }, issues: [] };
}

/** Contrôles du gabarit lui-même, avant toute instanciation. */
export function templateIssues(t: GeneratorTemplate): ContractIssue[] {
  const out: ContractIssue[] = [];
  const names = new Set<string>();
  t.params.forEach((p, i) => {
    const path = `params[${i}]`;
    if (names.has(p.name)) out.push(issue(`${path}.name`, "template.duplicate", `${path}.name : paramètre « ${p.name} » en double.`));
    if (Object.hasOwn(FUNCTIONS, p.name)) out.push(issue(`${path}.name`, "template.reserved", `${path}.name : « ${p.name} » est un nom de fonction.`));
    names.add(p.name);
    if (!(p.minimum < p.maximum)) out.push(issue(path, "template.range", `${path} : minimum < maximum attendu.`));
    if (p.default < p.minimum || p.default > p.maximum) out.push(issue(`${path}.default`, "template.range", `${path}.default : doit être dans [${p.minimum}, ${p.maximum}].`));
    if (p.integer && ![p.minimum, p.maximum, p.default].every(Number.isInteger)) out.push(issue(path, "template.integer", `${path} : bornes et valeur par défaut entières attendues.`));
    if ([p.minimum, p.maximum, p.default].some((x) => Math.abs(x) > 1e6)) out.push(issue(path, "template.range", `${path} : valeurs de −1e6 à 1e6 attendues.`));
  });
  t.constraints.forEach((c, i) => {
    if (/\brand\b/.test(c.expr)) out.push(issue(`constraints[${i}].expr`, "template.constraint_rand", `constraints[${i}].expr : une contrainte ne peut pas dépendre de rand.`));
    if (c.expr.startsWith("=")) out.push(issue(`constraints[${i}].expr`, "template.constraint", `constraints[${i}].expr : expression sans « = ».`));
  });
  if (out.length) return out;
  const defaults = Object.fromEntries(t.params.map((p) => [p.name, p.default]));
  out.push(...constraintIssues(t, defaults));
  const expanded = expandOps(t, defaults, 0);
  out.push(...expanded.issues);
  if (expanded.issues.length === 0 && expanded.ops.length === 0) out.push(issue("ops", "template.empty", "ops : aucune opération ne reste avec les valeurs par défaut."));
  const used = JSON.stringify([t.ops, t.constraints]);
  for (const p of t.params) if (!new RegExp(`\\b${p.name}\\b`).test(used)) out.push(issue("params", "template.unused", `params : le paramètre « ${p.name} » n'est utilisé par aucune expression.`));
  return out;
}

export interface Trial {
  label: string;
  seed: number;
  params: Values;
}

/**
 * Jeux d'essai : `count` tirages uniformes, plus les valeurs par défaut et les deux extrêmes quand
 * les contraintes les admettent. Null si les contraintes rejettent presque tous les tirages.
 */
export function trialSets(template: GeneratorTemplate, count: number, seed: number): Trial[] | null {
  const out: Trial[] = [];
  const admit = (label: string, trialSeed: number, values: Values): boolean => {
    if (constraintIssues(template, values).length) return false;
    out.push({ label, seed: trialSeed, params: values });
    return true;
  };
  const of = (pick: (p: TemplateParam) => number): Values => Object.fromEntries(template.params.map((p) => [p.name, pick(p)]));
  admit("valeurs par défaut", 0, of((p) => p.default));
  admit("valeurs minimales", 1, of((p) => p.minimum));
  admit("valeurs maximales", 2, of((p) => p.maximum));
  for (let i = 0; i < count; i++) {
    const trialSeed = deriveSeed(seed, `trial:${i}`);
    const rng = createRng(trialSeed);
    let done = false;
    for (let attempt = 0; attempt < 50 && !done; attempt++) {
      const values = of((p) => {
        const x = p.integer ? p.minimum + Math.floor(rng() * (p.maximum - p.minimum + 1)) : p.minimum + rng() * (p.maximum - p.minimum);
        return p.integer ? Math.min(p.maximum, x) : Math.round(x * 1e6) / 1e6;
      });
      const inRange = template.params.every((p) => (values[p.name] as number) >= p.minimum && (values[p.name] as number) <= p.maximum);
      done = inRange && admit(`tirage ${i + 1}`, trialSeed, values);
    }
    if (!done) return null;
  }
  return out;
}

// =====================================================================================
// Spécification et module Python
// =====================================================================================

/** Module du générateur : « veg.fence-a » -> « veg_fence_a ». */
export function moduleNameOf(generatorId: string): string {
  return generatorId.replace(/[^a-z0-9]+/g, "_");
}

/** JSON Schema publié, identique à celui que calcule le module (`params.params_schema`). */
export function paramsSchemaOf(t: GeneratorTemplate): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: `${t.id} v${t.version}`,
    description: t.description,
    type: "object",
    additionalProperties: false,
    properties: Object.fromEntries(
      t.params.map((p) => [p.name, { type: p.integer ? "integer" : "number", minimum: p.minimum, maximum: p.maximum, default: p.default, description: p.doc }]),
    ),
  };
}

export function generatorSpecOf(t: GeneratorTemplate): GeneratorSpec {
  return {
    id: t.id,
    version: t.version,
    title: t.title,
    description: t.description,
    category: t.category,
    paramsSchema: paramsSchemaOf(t),
    entrypoint: `generators.${moduleNameOf(t.id)}`,
    determinism: "metric",
  };
}

/** JSON ASCII sans apostrophe : sûr entre r''' et ''' quel que soit son contenu. */
function pythonJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-￿']/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

const TEMPLATE_OPEN = "TEMPLATE: Dict[str, Any] = json.loads(r'''";
const TEMPLATE_CLOSE = "''')";

const MODULE_HEAD = `"""Générateur paramétrique produit par le CLI Terraloom (gabarit de générateurs, format ${TEMPLATE_FORMAT}).

NE PAS MODIFIER : ce texte est fixe ; seul TEMPLATE change d'un générateur à l'autre. Les relecteurs
le régénèrent et le comparent à l'octet près. Le gabarit est une DONNÉE : une table de paramètres et
un programme de formes dont les nombres peuvent être des expressions arithmétiques, évaluées par le
petit analyseur ci-dessous (aucun eval, aucun import dynamique, aucune entrée/sortie).
"""

from __future__ import annotations

import json
import math
import re
from typing import Any, Callable, Dict, List, Tuple

from ..ops.core import Issue, ProgramInvalid, errors_only
from ..ops.noise import Rng, derive_seed
from . import shape_program
from .params import Param, params_schema as _schema, read_params, reference_lines

`;

const MODULE_TAIL = `

GENERATOR_ID: str = TEMPLATE["id"]
GENERATOR_VERSION: int = TEMPLATE["version"]
TITLE: str = TEMPLATE["title"]
DESCRIPTION: str = TEMPLATE["description"]
CATEGORY: str = TEMPLATE["category"]

PARAMS: Tuple[Param, ...] = tuple(
    Param(p["name"], p["minimum"], p["maximum"], p["default"], p["doc"], integer=p["integer"]) for p in TEMPLATE["params"]
)

_TOKEN = re.compile(r"\\s*(?:(\\d+(?:\\.\\d+)?)|([A-Za-z][A-Za-z0-9]*)|([-+*/(),]))")


class _ExprError(ValueError):
    pass


def _sqrt(x: float) -> float:
    if x < 0:
        raise _ExprError("racine carrée d'un nombre négatif")
    return math.sqrt(x)


_FUNCTIONS: Dict[str, Tuple[int, int, Callable[..., float]]] = {
    "min": (2, 8, lambda *a: min(a)),
    "max": (2, 8, lambda *a: max(a)),
    "floor": (1, 1, lambda x: float(math.floor(x))),
    "ceil": (1, 1, lambda x: float(math.ceil(x))),
    "round": (1, 1, lambda x: float(math.floor(x + 0.5))),
    "abs": (1, 1, lambda x: abs(x)),
    "sqrt": (1, 1, _sqrt),
    "sin": (1, 1, lambda x: math.sin(x * math.pi / 180)),
    "cos": (1, 1, lambda x: math.cos(x * math.pi / 180)),
    "clamp": (3, 3, lambda x, lo, hi: min(max(x, lo), hi)),
    "if": (3, 3, lambda c, a, b: a if c > 0 else b),
}


class _Expression:
    def __init__(self, text: str, env: Dict[str, float], seed: int) -> None:
        self.env = env
        self.seed = seed
        self.tokens: List[str] = []
        self.pos = 0
        body = text.rstrip()
        at = 0
        while at < len(body):
            m = _TOKEN.match(body, at)
            if m is None:
                raise _ExprError(f"« {text} » : caractère inattendu")
            self.tokens.append(m.group(1) or m.group(2) or m.group(3))
            at = m.end()

    def value(self) -> float:
        v = self._sum()
        if self.pos < len(self.tokens):
            raise _ExprError(f"« {self.tokens[self.pos]} » inattendu")
        return v

    def _peek(self) -> str:
        return self.tokens[self.pos] if self.pos < len(self.tokens) else ""

    def _expect(self, token: str) -> None:
        if self._peek() != token:
            raise _ExprError(f"« {token} » attendu")
        self.pos += 1

    @staticmethod
    def _finite(x: float) -> float:
        if not math.isfinite(x):
            raise _ExprError("valeur non finie")
        return x

    def _primary(self) -> float:
        t = self._peek()
        if not t:
            raise _ExprError("expression incomplète")
        self.pos += 1
        if t[0].isdigit():
            return float(t)
        if t == "(":
            v = self._sum()
            self._expect(")")
            return v
        if t[0].isalpha():
            if self._peek() == "(":
                self.pos += 1
                args = [self._sum()]
                while self._peek() == ",":
                    self.pos += 1
                    args.append(self._sum())
                self._expect(")")
                return self._finite(self._call(t, args))
            if t not in self.env:
                raise _ExprError(f"paramètre inconnu « {t} »")
            return float(self.env[t])
        raise _ExprError(f"« {t} » inattendu")

    def _call(self, name: str, args: List[float]) -> float:
        if name == "rand":
            if len(args) != 1 or not float(args[0]).is_integer() or not 0 <= args[0] <= 63:
                raise _ExprError("rand attend un numéro entier de 0 à 63")
            return Rng(derive_seed(self.seed, f"rand:{int(args[0])}")).next()
        if name not in _FUNCTIONS:
            raise _ExprError(f"fonction inconnue « {name} »")
        least, most, fn = _FUNCTIONS[name]
        if not least <= len(args) <= most:
            raise _ExprError(f"{name} : nombre d'arguments inattendu")
        return fn(*args)

    def _unary(self) -> float:
        if self._peek() == "-":
            self.pos += 1
            return -self._unary()
        return self._primary()

    def _product(self) -> float:
        v = self._unary()
        while self._peek() in ("*", "/"):
            op = self._peek()
            self.pos += 1
            r = self._unary()
            if op == "/" and r == 0:
                raise _ExprError("division par zéro")
            v = self._finite(v * r if op == "*" else v / r)
        return v

    def _sum(self) -> float:
        v = self._product()
        while self._peek() in ("+", "-"):
            op = self._peek()
            self.pos += 1
            r = self._product()
            v = self._finite(v + r if op == "+" else v - r)
        return v


def _expand(value: Any, env: Dict[str, float], seed: int) -> Any:
    if isinstance(value, str) and value.startswith("="):
        return _Expression(value[1:], env, seed).value()
    if isinstance(value, list):
        return [_expand(v, env, seed) for v in value]
    if isinstance(value, dict):
        return {k: _expand(v, env, seed) for k, v in value.items()}
    return value


def _program(values: Dict[str, Any], seed: int) -> Tuple[Dict[str, Any], List[Issue]]:
    env = {k: float(v) for k, v in values.items()}
    ops: List[Any] = []
    try:
        for c in TEMPLATE["constraints"]:
            if _Expression(c["expr"], env, 0).value() <= 0:
                return {}, [Issue("params", "template.constraint", f"params : {c['message']}")]
        for raw in TEMPLATE["ops"]:
            op = _expand(raw, env, seed)
            when = op.pop("when", 1)
            if when > 0:
                ops.append(op)
    except _ExprError as e:
        return {}, [Issue("params", "template.expression", f"params : {e}")]
    return {"ops": ops}, []


def params_schema() -> Dict[str, Any]:
    return _schema(f"{GENERATOR_ID} v{GENERATOR_VERSION}", DESCRIPTION, PARAMS)


def validate(params: Any) -> List[Issue]:
    values, issues = read_params(params, PARAMS)
    if errors_only(issues):
        return issues
    program, problems = _program(values, 0)
    return issues + (problems or shape_program.validate(program))


def build(params: Any, seed: int, backend: Any) -> Any:
    values, issues = read_params(params, PARAMS)
    if errors_only(issues):
        raise ProgramInvalid(issues)
    program, problems = _program(values, seed)
    if problems:
        raise ProgramInvalid(problems)
    return shape_program.build(program, seed, backend)


def reference_text() -> str:
    lines = [
        f"Générateur {GENERATOR_ID} v{GENERATOR_VERSION} — {TITLE} (catégorie {CATEGORY}). Tous les paramètres sont facultatifs :",
        *reference_lines(PARAMS),
        *(f"Contrainte : {c['message']}" for c in TEMPLATE["constraints"]),
    ]
    return "\\n".join(lines)
`;

/** Module Python complet d'un gabarit (texte fixe + gabarit). */
export function renderSource(template: GeneratorTemplate): string {
  return `${MODULE_HEAD}${TEMPLATE_OPEN}${pythonJson(template)}${TEMPLATE_CLOSE}\n${MODULE_TAIL}`;
}

/** Relit le gabarit d'un module produit, et vérifie que le module est EXACTEMENT celui qu'il donne. */
export function verifySource(source: string): { template: GeneratorTemplate; issues: ContractIssue[] } | { template: null; issues: ContractIssue[] } {
  const refuse = (message: string) => ({ template: null, issues: [issue("sourcePython", "generator.source", `sourcePython : ${message}`)] });
  const start = source.indexOf(TEMPLATE_OPEN);
  const end = source.indexOf(TEMPLATE_CLOSE, start + TEMPLATE_OPEN.length);
  if (start < 0 || end < 0) return refuse("ce module n'est pas produit par le gabarit de générateurs du CLI.");
  let raw: unknown;
  try {
    raw = JSON.parse(source.slice(start + TEMPLATE_OPEN.length, end));
  } catch {
    return refuse("gabarit illisible.");
  }
  const parsed = checkSchema(GeneratorTemplateSchema, raw, "gabarit");
  if (!parsed.ok) return { template: null, issues: parsed.issues };
  // L'objet relu (et non sa copie validée) garde l'ordre des clés du texte d'origine.
  if (renderSource(raw as GeneratorTemplate) !== source) return refuse("le code diffère du texte fixe du gabarit : il n'a pas été produit par le CLI.");
  return { template: raw as GeneratorTemplate, issues: templateIssues(parsed.value) };
}

/** Gabarit complet d'un brouillon du modèle (ordre des clés stable). */
export function templateOf(draft: TemplateDraft, id: string, category: AssetCategory): GeneratorTemplate {
  return {
    format: TEMPLATE_FORMAT,
    id,
    version: 1,
    title: draft.title,
    description: draft.description,
    category,
    params: draft.params.map((p) => ({ name: p.name, minimum: p.minimum, maximum: p.maximum, default: p.default, integer: p.integer, doc: p.doc })),
    constraints: draft.constraints.map((c) => ({ expr: c.expr, message: c.message })),
    ops: draft.ops,
  };
}

/** Aide-mémoire du format de gabarit, pour le modèle. */
export function templateReference(category: AssetCategory): string {
  return [
    "Un gabarit = des paramètres bornés + un programme de formes core.shape_program dont tout NOMBRE peut être remplacé par une chaîne « =expression ».",
    `Expressions : + - * / ( ), noms de paramètres, nombres décimaux positifs, fonctions ${FUNCTION_NAMES.join(", ")}.`,
    "sin et cos en degrés ; round(x) = entier le plus proche ; clamp(x, min, max) ; if(c, a, b) = a si c > 0 sinon b (les deux branches sont calculées) ; rand(k) = nombre aléatoire 0..1 de la graine, k = 0 à 63.",
    "« when »: « =expression » facultatif sur une opération : elle est retirée si la valeur est ≤ 0 (retire aussi toute opération qui s'y réfère).",
    "constraints : expressions (sans « = ») qui doivent rester strictement positives, ex. { expr: \"heightM - 2 * wallM\", message: \"…\" }.",
    "Les champs entiers (segments, count, levels…) exigent une expression entière : utilise round().",
    `Chaque asset produit, sur TOUTE la plage des paramètres, doit tenir en ${ASSET_STANDARD.maxTriangles[category]} triangles et ${ASSET_STANDARD.maxMaterialSlots} classes PBR, avec des volumes fermés.`,
    "Exemple : { \"op\": \"box\", \"id\": \"seat\", \"size\": [\"=widthM\", 0.06, \"=depthM\"], \"at\": [0, \"=heightM - 0.03\", 0], \"material\": \"wood.planks\" }",
  ].join("\n");
}
