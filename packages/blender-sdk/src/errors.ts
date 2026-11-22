/**
 * Erreurs typées du pont Blender (jalon C10).
 *
 * Toute erreur levée par `locate.ts` ou `run.ts` hérite de `BlenderBridgeError` et porte un
 * `code` stable (slug) : l'appelant (CLI du contributeur, C15–C17) réagit au code, jamais au
 * texte. Les problèmes renvoyés par le runtime Python gardent le format `ContractIssue` des
 * contrats, plus leur gravité.
 *
 * Un asset construit mais refusé par la porte G1 n'est PAS une erreur : `runRecipe` le renvoie
 * avec `status: "rejected"` et son rapport (le CLI s'en sert pour la boucle de réparation).
 */
import type { ContractIssue } from "@terraloom/contracts";

/** Problème renvoyé par le runtime (ou par la porte G0 du pont), avec sa gravité. */
export interface RuntimeIssue extends ContractIssue {
  severity: "error" | "warning";
}

export type BridgeErrorCode =
  | "blender.not_found"
  | "blender.env_invalid"
  | "python.not_found"
  | "python.env_invalid"
  | "bridge.usage"
  | "recipe.invalid"
  | "build.failed"
  | "runtime.spawn_failed"
  | "runtime.timeout"
  | "runtime.crashed"
  | "runtime.output_invalid";

export class BlenderBridgeError extends Error {
  readonly code: BridgeErrorCode;
  /** Problèmes lisibles (format `ContractIssue` + gravité), vides si sans objet. */
  readonly issues: readonly RuntimeIssue[];

  constructor(code: BridgeErrorCode, message: string, issues: readonly RuntimeIssue[] = [], options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
    this.issues = issues;
  }
}

/** Aucun Blender trouvé (ou `TERRALOOM_BLENDER` ne désigne pas un exécutable). */
export class BlenderNotFoundError extends BlenderBridgeError {
  /** Emplacements examinés, dans l'ordre (aide au diagnostic : `terraloom doctor`). */
  readonly searched: readonly string[];

  constructor(code: "blender.not_found" | "blender.env_invalid", message: string, searched: readonly string[]) {
    super(code, message);
    this.searched = searched;
  }
}

/** Aucun Python ≥ 3.10 trouvé pour le moteur pur (ou `TERRALOOM_PYTHON` invalide). */
export class PythonNotFoundError extends BlenderBridgeError {
  readonly searched: readonly string[];

  constructor(code: "python.not_found" | "python.env_invalid", message: string, searched: readonly string[]) {
    super(code, message);
    this.searched = searched;
  }
}

/** Mauvais usage du pont (dossier de sortie non vide, option incompatible avec le moteur…). */
export class BridgeUsageError extends BlenderBridgeError {
  constructor(message: string) {
    super("bridge.usage", message);
  }
}

/** Recette (ou descripteur d'asset) refusée AVANT toute construction : porte G0 locale. */
export class RecipeInvalidError extends BlenderBridgeError {
  constructor(message: string, issues: readonly RuntimeIssue[]) {
    super("recipe.invalid", message, issues);
  }
}

/** Recette valide mais inconstructible (budget dépassé à l'exécution, noyau Blender en échec…). */
export class BuildFailedError extends BlenderBridgeError {
  constructor(message: string, issues: readonly RuntimeIssue[]) {
    super("build.failed", message, issues);
  }
}

/** Le processus n'a pas pu être lancé (exécutable absent, droits…). */
export class RuntimeSpawnError extends BlenderBridgeError {
  constructor(message: string, cause: unknown) {
    super("runtime.spawn_failed", message, [], { cause });
  }
}

/** Le délai maximal est écoulé : le processus a été arrêté. */
export class RuntimeTimeoutError extends BlenderBridgeError {
  readonly timeoutMs: number;
  readonly stderrTail: string;

  constructor(timeoutMs: number, stderrTail: string) {
    super("runtime.timeout", `le runtime n'a pas terminé en ${Math.round(timeoutMs / 100) / 10} s : processus arrêté.`);
    this.timeoutMs = timeoutMs;
    this.stderrTail = stderrTail;
  }
}

/** Le runtime s'est arrêté anormalement (erreur interne, plantage de Blender, sortie incohérente). */
export class RuntimeCrashError extends BlenderBridgeError {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stderrTail: string;

  constructor(message: string, exitCode: number | null, signal: string | null, stderrTail: string, issues: readonly RuntimeIssue[] = []) {
    super("runtime.crashed", message, issues);
    this.exitCode = exitCode;
    this.signal = signal;
    this.stderrTail = stderrTail;
  }
}

/** Un fichier produit (build.json, report.json, manifest.json, GLB) ne respecte pas son format. */
export class RuntimeOutputError extends BlenderBridgeError {
  readonly file: string;

  constructor(file: string, message: string, issues: readonly RuntimeIssue[] = []) {
    super("runtime.output_invalid", `${file} : ${message}`, issues);
    this.file = file;
  }
}
