import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, vi } from "vitest";
import type { CatalogSnapshot, MapBlueprint } from "@terraloom/contracts";
import { MOCK_BLUEPRINT } from "@terraloom/contracts/mocks";
import { STARTER_CATALOG } from "@terraloom/starter-catalog";
import { canonicalJson, sha256Hex } from "@terraloom/world-solver";
import { createTerraloom, type OperationResult, type OperationSuccess, type TerraloomConfig } from "../src/index";

// Chaque monde est réellement résolu : une seconde environ, bien plus sur une machine chargée.
vi.setConfig({ testTimeout: 60_000 });

const base = mkdtempSync(join(tmpdir(), "terraloom-agent-"));
let counter = 0;
afterAll(() => rmSync(base, { recursive: true, force: true }));

export function tempDir(name = "d"): string {
  const dir = join(base, `${name}${counter++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Réseau interdit : toute requête est une erreur de test. */
export const noNetwork: typeof fetch = (input) => Promise.reject(new Error(`accès réseau inattendu : ${String(input)}`));

/** Réseau simulé : URL -> octets ; compte les requêtes. */
export function fakeNetwork(files: Record<string, Uint8Array | string>): { fetchImpl: typeof fetch; calls: string[]; inits: (RequestInit | undefined)[]; files: Record<string, Uint8Array | string> } {
  const calls: string[] = [];
  const inits: (RequestInit | undefined)[] = [];
  const fetchImpl: typeof fetch = (input, init) => {
    const url = String(input);
    calls.push(url);
    inits.push(init);
    const body = files[url];
    return Promise.resolve(body === undefined ? new Response("absent", { status: 404 }) : new Response(typeof body === "string" ? body : new Uint8Array(body)));
  };
  return { fetchImpl, calls, inits, files };
}

export function terraloom(projectDir: string, config: Partial<TerraloomConfig> = {}) {
  return createTerraloom({ projectDir, env: {}, cacheDir: tempDir("cache"), fetchImpl: noNetwork, ...config });
}

/** Petit monde rapide à calculer. */
export function smallBlueprint(overrides: Partial<MapBlueprint> = {}): MapBlueprint {
  return {
    ...structuredClone(MOCK_BLUEPRINT),
    id: "petit-val",
    title: "Petit Val",
    seed: 7,
    world: { sizeM: 512, perfTier: "low", maxInstances: 1500 },
    ...overrides,
  };
}

export function success<T = Record<string, unknown>>(r: OperationResult): OperationSuccess<T> {
  if (!r.ok) throw new Error(`échec inattendu : ${JSON.stringify(r.error)}`);
  return r as OperationSuccess<T>;
}

export function failureOf(r: OperationResult) {
  if (r.ok) throw new Error("échec attendu");
  return r.error;
}

/** Instantané publié, nommé par son contenu comme le fait le Publisher. */
export function publish(content: Partial<CatalogSnapshot>): { snapshot: CatalogSnapshot; text: string } {
  const { version: _v, generatedAt: _g, ...body } = { ...STARTER_CATALOG, baseUrl: "https://cdn.example.test", ...content };
  const version = `c${sha256Hex(new TextEncoder().encode(canonicalJson(body))).slice(0, 20)}`;
  const snapshot = { version, generatedAt: "2026-11-20T10:00:00.000Z", ...body };
  return { snapshot, text: JSON.stringify(snapshot) };
}

/** Contenu de tous les fichiers d'un dossier, par chemin relatif. */
export function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const p = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else out[p] = readFileSync(join(dir, p)).toString("latin1");
    }
  };
  walk("");
  return out;
}

export function write(dir: string, path: string, text: string): void {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
}
