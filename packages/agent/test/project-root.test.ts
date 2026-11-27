import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, parse } from "node:path";
import { describe, expect, it } from "vitest";
import { ProjectRoot, TerraloomError } from "../src/index";
import { tempDir } from "./helpers";

const bytes = (s: string) => new TextEncoder().encode(s);
const codeOf = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    return e instanceof TerraloomError ? e.code : String(e);
  }
  return "aucune erreur";
};

describe("ProjectRoot — confinement", () => {
  it("refuse tout chemin qui sort de la racine", () => {
    const root = new ProjectRoot(tempDir());
    for (const p of ["../x", "a/../../x", "/etc/passwd", "C:\\x", "C:/x", "\\\\serveur\\part", "a/./b", "", "a//b", "a\u0000b", "nul", "dir/CON.txt", "x."]) expect(codeOf(() => root.resolve(p)), p).toBe("path.outside");
    expect(root.resolve("a/b.txt")).toBe(join(root.dir, "a", "b.txt"));
    expect(root.resolve("a\\b.txt")).toBe(join(root.dir, "a", "b.txt"));
  });

  it("refuse de suivre un lien ou une jonction vers l'extérieur, en lecture comme en écriture", () => {
    const outside = tempDir("outside");
    writeFileSync(join(outside, "secret.txt"), "secret");
    const dir = tempDir();
    symlinkSync(outside, join(dir, "lien"), "junction");
    const root = new ProjectRoot(dir);
    expect(codeOf(() => root.read("lien/secret.txt", 100))).toBe("path.outside");
    expect(codeOf(() => root.plan([{ path: "lien/nouveau.txt", data: bytes("x") }]))).toBe("path.outside");
    expect(readdirSync(outside)).toEqual(["secret.txt"]);
  });

  it("accepte une racine qui est elle-même un lien", () => {
    const real = tempDir("real");
    const link = join(tempDir("links"), "racine");
    symlinkSync(real, link, "junction");
    const root = new ProjectRoot(link);
    root.commit(root.plan([{ path: "a.txt", data: bytes("ok") }]));
    expect(readFileSync(join(real, "a.txt"), "utf8")).toBe("ok");
  });

  it("refuse la racine d'un disque et le dossier personnel", () => {
    expect(codeOf(() => new ProjectRoot(parse(process.cwd()).root))).toBe("project.unsafe");
    expect(codeOf(() => new ProjectRoot(homedir()))).toBe("project.unsafe");
  });

  it("borne la lecture", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "gros.json"), "x".repeat(50));
    mkdirSync(join(dir, "dossier"));
    const root = new ProjectRoot(dir);
    expect(codeOf(() => root.read("gros.json", 10))).toBe("path.too_large");
    expect(codeOf(() => root.read("dossier", 10))).toMatch(/^path\./);
    expect(root.read("absent.json", 10)).toBeNull();
  });
});

describe("ProjectRoot — écritures", () => {
  it("n'écrase rien sans accord et n'écrit rien s'il y a un conflit", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "a.txt"), "à moi");
    const root = new ProjectRoot(dir);
    const plan = root.plan([
      { path: "a.txt", data: bytes("autre") },
      { path: "b/c.txt", data: bytes("neuf") },
    ]);
    expect(plan.conflicts).toEqual(["a.txt"]);
    expect(codeOf(() => root.commit(plan))).toBe("build.conflict");
    expect(readdirSync(dir)).toEqual(["a.txt"]);
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("à moi");
  });

  it("distingue identique, gardé, remplacé et accord nominatif", () => {
    const dir = tempDir();
    for (const n of ["same", "crlf", "kept", "named", "all"]) writeFileSync(join(dir, n), n === "crlf" ? "a\r\nb" : n === "same" ? "a\nb" : "ancien");
    const root = new ProjectRoot(dir);
    const writes = [
      { path: "same", data: bytes("a\nb") },
      { path: "crlf", data: bytes("a\nb"), text: true },
      { path: "kept", data: bytes("x"), mode: "create_only" as const },
      { path: "named", data: bytes("x") },
      { path: "all", data: bytes("x") },
    ];
    const status = (consent: "none" | "all" | string[]) => root.plan(writes, consent).entries.map((e) => e.status);
    expect(status("none")).toEqual(["identical", "identical", "keep", "conflict", "conflict"]);
    expect(status(["named"])).toEqual(["identical", "identical", "keep", "replace", "conflict"]);
    expect(status("all")).toEqual(["identical", "identical", "keep", "replace", "replace"]);
    expect(status(["kept", "named", "all"])).toEqual(["identical", "identical", "replace", "replace", "replace"]);
  });

  it("ne remplace jamais un dossier ni un lien, même avec accord", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "cible"));
    const root = new ProjectRoot(dir);
    expect(root.plan([{ path: "cible", data: bytes("x") }], "all").conflicts).toEqual(["cible"]);
  });

  it("refuse un fichier apparu entre le plan et l'écriture, sans laisser de temporaire", () => {
    const dir = tempDir();
    const root = new ProjectRoot(dir);
    const plan = root.plan([{ path: "a.txt", data: bytes("x") }]);
    writeFileSync(join(dir, "a.txt"), "arrivé avant");
    expect(codeOf(() => root.commit(plan))).toBe("build.conflict");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("arrivé avant");
    expect(readdirSync(dir)).toEqual(["a.txt"]);
  });

  it("écrit dans une racine qui n'existe pas encore", () => {
    const dir = join(tempDir(), "nouveau", "projet");
    const root = new ProjectRoot(dir);
    root.commit(root.plan([{ path: "x/y.txt", data: bytes("ok") }]));
    expect(existsSync(join(dir, "x", "y.txt"))).toBe(true);
  });
});
