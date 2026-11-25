import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDataSource, resetDataSourceCache, resolveDataSourceKind } from "@/lib/data";
import { readPublicEnv } from "@/lib/public-env";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? sources(full) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [full] : [];
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  resetDataSourceCache();
});

describe("variables publiques dans le navigateur", () => {
  it("toute lecture de process.env est littérale (process.env.NEXT_PUBLIC_*), sauf côté serveur déclaré", () => {
    const root = path.resolve(import.meta.dirname, "..");
    // site-metadata ne lit que des variables système de l'hébergeur, dans des composants serveur.
    const serverOnly = new Set(["site-metadata.ts"]);
    for (const file of sources(root)) {
      if (serverOnly.has(path.basename(file))) continue;
      const code = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      const indirect = [...code.matchAll(/process\.env(?!\.NEXT_PUBLIC_[A-Z_]+\b)/g)];
      expect(indirect.length, `accès indirect à process.env dans ${file}`).toBe(0);
    }
  });

  it("chaque NEXT_PUBLIC_* documentée dans .env.example est lue, et réciproquement", () => {
    const example = fs.readFileSync(path.resolve(import.meta.dirname, "../../.env.example"), "utf8");
    const documented = [...example.matchAll(/^(NEXT_PUBLIC_[A-Z_]+)=/gm)].map((m) => m[1]).sort();
    expect(Object.keys(readPublicEnv()).sort()).toEqual(documented);
  });

  it("les valeurs par défaut suivent l'environnement : source Supabase et client navigateur", () => {
    expect(resolveDataSourceKind()).toBe("mock");
    vi.stubEnv("NEXT_PUBLIC_DATA_SOURCE", "supabase");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://exemple.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "sb_publishable_exemple");
    expect(resolveDataSourceKind()).toBe("supabase");
    expect(getDataSource().kind).toBe("supabase");
    expect(createSupabaseBrowserClient()).not.toBeNull();
  });
});
