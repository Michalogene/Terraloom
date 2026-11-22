/** Utilitaires communs aux tests du CLI (aucun test ici). */
import type { ConfigFs } from "../src/config";

/** Système de fichiers en mémoire (chemins exacts, pas de dossiers). */
export function memoryFs(initial: Record<string, string> = {}): ConfigFs & { files: Map<string, string>; modes: Map<string, number> } {
  const files = new Map(Object.entries(initial));
  const modes = new Map<string, number>();
  return {
    files,
    modes,
    readText: (p) => files.get(p) ?? null,
    writeText: (p, text) => {
      files.set(p, text);
      modes.set(p, 0o600);
    },
    remove: (p) => {
      files.delete(p);
      modes.delete(p);
    },
    mode: (p) => (files.has(p) ? (modes.get(p) ?? 0o644) : null),
  };
}

const b64url = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

/** JWT factice (signature bidon) : seul son contenu compte pour le CLI. */
export const jwt = (payload: Record<string, unknown>) => `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(payload)}.${"s".repeat(43)}`;

/** Clé publique factice d'un projet Supabase (rôle anon). */
export const ANON_KEY = jwt({ iss: "supabase", ref: "abcdefghijklmnop", role: "anon", iat: 1_700_000_000, exp: 2_000_000_000 });

/** Clé d'IA factice, à la forme d'une clé Anthropic (jamais une vraie clé). */
export const FAKE_AI_KEY = `sk-ant-api03-${"Zq7".repeat(16)}`;
