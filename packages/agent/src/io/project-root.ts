/**
 * ACCÈS CONFINÉS. Toute lecture et toute écriture d'un projet passe par `ProjectRoot` : chemins
 * relatifs sûrs, aucun lien symbolique ni jonction suivi vers l'extérieur, rien d'écrasé sans accord.
 *
 * Une écriture se fait en deux temps : `plan` compare tout au disque et ne touche à rien ; `commit`
 * n'est possible que sans conflit, écrit d'abord des fichiers temporaires puis les met en place.
 */
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { unsafePathReason } from "@terraloom/exporters";
import { TerraloomError } from "../errors";
import { messageOf } from "../text";

/** Noms réservés par Windows, quelle que soit l'extension. */
const RESERVED = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i;
export const isReservedFileName = (name: string): boolean => RESERVED.test(name);

/** Accord d'écrasement : aucun, tout ce que le plan signale, ou des chemins précis. */
export type OverwriteConsent = "none" | "all" | readonly string[];

export interface PlannedWrite {
  /** Chemin relatif à la racine, séparateur « / ». */
  path: string;
  data: Uint8Array;
  /**
   * `create_only` : un fichier existant est gardé tel quel, sans conflit, sauf accord nominatif.
   * `consented` : modification déjà acceptée par une option dédiée.
   */
  mode?: "normal" | "create_only" | "consented";
  /** Fins de ligne Windows tolérées à la comparaison (texte recopié dans le dépôt de l'utilisateur). */
  text?: boolean;
}

export type WriteStatus = "create" | "identical" | "keep" | "replace" | "conflict";

export interface WritePlan {
  entries: { write: PlannedWrite; status: WriteStatus }[];
  conflicts: string[];
}

const toSlashes = (p: string): string => p.replace(/\\/g, "/");
const normalizeEol = (data: Uint8Array): string => Buffer.from(data).toString("utf8").replace(/\r\n/g, "\n");

function sameContent(current: Uint8Array, write: PlannedWrite): boolean {
  if (Buffer.compare(current, write.data) === 0) return true;
  return write.text === true && normalizeEol(current) === normalizeEol(write.data);
}

/** `realpath` du plus proche ancêtre existant, complété par le reste du chemin. */
function realOf(abs: string): string {
  const rest: string[] = [];
  let probe = abs;
  for (;;) {
    let exists = true;
    try {
      lstatSync(probe);
    } catch {
      exists = false;
    }
    if (exists) return join(realpathSync(probe), ...rest); // lève pour un lien rompu
    const up = dirname(probe);
    if (up === probe) return abs;
    rest.unshift(probe.slice(up.length).replace(/^[\\/]+/, ""));
    probe = up;
  }
}

export class ProjectRoot {
  /** Racine réelle, liens résolus. Peut ne pas exister encore. */
  readonly dir: string;

  constructor(dir: string) {
    this.dir = realOf(resolve(dir));
    const hint = "Choisir un dossier dédié au projet.";
    if (this.dir === parse(this.dir).root) throw new TerraloomError("project.unsafe", "la racine d'un disque ne peut pas servir de dossier de projet", { hint });
    if (this.dir === realOf(resolve(homedir()))) throw new TerraloomError("project.unsafe", "le dossier personnel ne peut pas servir de dossier de projet", { hint });
  }

  /** Sous-dossier de la racine, avec les mêmes garanties. */
  sub(path: string): ProjectRoot {
    return path === "" || path === "." || path === "./" ? this : new ProjectRoot(this.resolve(path));
  }

  /** Chemin absolu d'un chemin relatif sûr ; refuse toute sortie de la racine, liens compris. */
  resolve(path: string): string {
    const hint = "Donner un chemin relatif au dossier du projet, sans « .. ».";
    const normalized = toSlashes(path).replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
    const reason = isAbsolute(path) ? "chemin absolu" : unsafePathReason(normalized);
    if (reason) throw new TerraloomError("path.outside", `chemin refusé : ${reason}`, { hint });
    const segments = normalized.split("/");
    if (segments.some(isReservedFileName)) throw new TerraloomError("path.outside", "chemin refusé : nom réservé par Windows", { hint });
    const abs = join(this.dir, ...segments);
    let real: string;
    try {
      real = realOf(abs);
    } catch (cause) {
      throw new TerraloomError("path.outside", "chemin refusé : lien rompu", { hint, cause });
    }
    const rel = relative(this.dir, real);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new TerraloomError("path.outside", "chemin refusé : il sort du projet par un lien", { hint });
    return abs;
  }

  exists(path: string): boolean {
    return existsSync(this.resolve(path));
  }

  /** Lit un fichier ordinaire borné ; null s'il n'existe pas. */
  read(path: string, maxBytes: number): Uint8Array | null {
    const abs = this.resolve(path);
    return existsSync(abs) ? readBounded(abs, maxBytes, path) : null;
  }

  plan(writes: readonly PlannedWrite[], consent: OverwriteConsent = "none"): WritePlan {
    const entries: WritePlan["entries"] = [];
    const conflicts: string[] = [];
    const seen = new Set<string>();
    const named = new Set(typeof consent === "string" ? [] : consent.map(toSlashes));
    for (const write of writes) {
      const key = write.path.toLowerCase();
      if (seen.has(key)) throw new TerraloomError("internal", `chemin prévu deux fois : ${write.path}`);
      seen.add(key);
      const abs = this.resolve(write.path);
      let status: WriteStatus;
      if (!existsSync(abs)) status = "create";
      else if (!lstatSync(abs).isFile()) status = "conflict"; // dossier ou lien : jamais remplacé
      else if (sameContent(readFileSync(abs), write)) status = "identical";
      else if (write.mode === "consented" || named.has(write.path)) status = "replace";
      else if (write.mode === "create_only") status = "keep";
      else status = consent === "all" ? "replace" : "conflict";
      if (status === "conflict") conflicts.push(write.path);
      entries.push({ write, status });
    }
    return { entries, conflicts };
  }

  commit(plan: WritePlan): void {
    if (plan.conflicts.length > 0) throw new TerraloomError("build.conflict", "des fichiers existants seraient écrasés", { details: { conflicts: plan.conflicts } });
    const pending: { temp: string; abs: string; create: boolean; path: string }[] = [];
    try {
      for (const { write, status } of plan.entries) {
        if (status !== "create" && status !== "replace") continue;
        mkdirSync(dirname(this.resolve(write.path)), { recursive: true });
        const abs = this.resolve(write.path); // relu après création des dossiers
        const temp = join(dirname(abs), `.${randomUUID()}.tmp`);
        pending.push({ temp, abs, create: status === "create", path: write.path });
        writeFileSync(temp, write.data, { flag: "wx" });
      }
      for (const p of pending) {
        if (p.create) placeNew(p.temp, p.abs, p.path);
        else renameSync(p.temp, p.abs);
      }
    } catch (cause) {
      if (cause instanceof TerraloomError) throw cause;
      throw new TerraloomError("io.failed", `écriture impossible : ${messageOf(cause)}`, { cause });
    } finally {
      for (const p of pending) rmSync(p.temp, { force: true });
    }
  }
}

/** Met en place un NOUVEAU fichier ; échoue, sans l'écraser, si un autre est apparu entre-temps. */
function placeNew(temp: string, abs: string, path: string): void {
  try {
    linkSync(temp, abs);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "EEXIST" || existsSync(abs)) throw new TerraloomError("build.conflict", `« ${path} » est apparu pendant l'écriture`, { cause, details: { conflicts: [path] } });
    renameSync(temp, abs); // système de fichiers sans liens physiques (exFAT…)
  }
}

/** Lecture bornée d'un fichier ordinaire (la taille est contrôlée sur le descripteur ouvert). */
export function readBounded(abs: string, maxBytes: number, label: string): Uint8Array {
  let fd: number;
  try {
    fd = openSync(abs, "r");
  } catch (cause) {
    throw new TerraloomError("path.unreadable", `fichier illisible : « ${label} »`, { cause });
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new TerraloomError("path.unreadable", `« ${label} » n'est pas un fichier`);
    if (stat.size > maxBytes) throw new TerraloomError("path.too_large", `« ${label} » dépasse ${maxBytes} octets`);
    const out = new Uint8Array(stat.size);
    let offset = 0;
    while (offset < out.length) {
      const n = readSync(fd, out, offset, out.length - offset, offset);
      if (n === 0) break;
      offset += n;
    }
    return offset === out.length ? out : out.slice(0, offset);
  } catch (cause) {
    if (cause instanceof TerraloomError) throw cause;
    throw new TerraloomError("path.unreadable", `fichier illisible : « ${label} »`, { cause });
  } finally {
    closeSync(fd);
  }
}
