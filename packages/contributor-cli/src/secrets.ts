/**
 * Garde anti-fuite des secrets du contributeur (CLAUDE.md, règle 10).
 *
 * La clé d'IA du contributeur vit dans SON environnement et ne doit partir que chez son
 * fournisseur. Cette garde est la défense en profondeur côté CLI :
 *  - `redact` masque toute valeur secrète présente dans un texte avant de l'afficher ;
 *  - `findLeak` refuse d'envoyer à Supabase une charge utile qui contient une valeur secrète
 *    de l'environnement, ou une chaîne qui a la forme d'une clé d'API connue (une IA peut
 *    recopier une clé qu'on lui a montrée, ou en inventer une plausible).
 * Aucune valeur secrète n'est jamais renvoyée par ce module : seulement des NOMS de variables.
 */

/** Variables d'environnement des fournisseurs d'IA reconnues par le CLI (noms seuls). */
export const AI_KEY_ENV_VARS = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "MISTRAL_API_KEY",
  "OPENROUTER_API_KEY",
  "GROQ_API_KEY",
  "DEEPSEEK_API_KEY",
  "XAI_API_KEY",
] as const;

/** Toute variable dont le nom évoque un secret est gardée, même si elle n'est pas listée ci-dessus. */
const SECRET_NAME = /(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_?KEY|CREDENTIALS?)$/i;

/** En dessous de cette longueur, une valeur n'est pas traitée comme un secret (trop de faux positifs). */
export const MIN_SECRET_LENGTH = 12;

/** Formes de clés d'API répandues. Une seule correspondance suffit à bloquer un envoi. */
const KEY_SHAPES: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "clé Anthropic", pattern: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { label: "clé OpenAI", pattern: /sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/ },
  { label: "clé Google", pattern: /AIza[0-9A-Za-z_-]{35}/ },
  { label: "clé secrète Supabase", pattern: /sb_secret_[A-Za-z0-9_-]{16,}/ },
  { label: "jeton GitHub", pattern: /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}/ },
  { label: "clé xAI", pattern: /xai-[A-Za-z0-9]{40,}/ },
  { label: "clé Groq", pattern: /gsk_[A-Za-z0-9]{40,}/ },
  { label: "clé privée", pattern: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/ },
];

export interface SecretLeak {
  /** Nom de la variable d'environnement dont la valeur a été trouvée, ou type de clé reconnu. */
  source: string;
  /** Chemin JSON de la valeur fautive (ex. « result.item.description »). */
  path: string;
}

export interface SecretGuard {
  /** Noms des variables gardées (jamais leurs valeurs). */
  readonly names: readonly string[];
  /** Remplace chaque valeur secrète par « [masqué:NOM] » et chaque forme de clé par « [masqué] ». */
  redact(text: string): string;
  /** Première fuite trouvée dans une valeur JSON (chaînes ET clés d'objets), ou null. */
  findLeak(value: unknown, rootPath?: string): SecretLeak | null;
}

export type Env = Readonly<Record<string, string | undefined>>;

/**
 * Construit la garde à partir de l'environnement. Les valeurs sont lues une fois, gardées en
 * mémoire du processus, jamais écrites ni renvoyées.
 */
export function createSecretGuard(env: Env, extraNames: readonly string[] = []): SecretGuard {
  const wanted = new Set<string>([...AI_KEY_ENV_VARS, ...extraNames]);
  const entries: Array<{ name: string; value: string }> = [];
  for (const name of Object.keys(env).sort()) {
    const value = env[name];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed.length < MIN_SECRET_LENGTH) continue;
    if (wanted.has(name) || SECRET_NAME.test(name)) entries.push({ name, value: trimmed });
  }
  // Les plus longues d'abord : une valeur qui en contient une autre est masquée en entier.
  entries.sort((a, b) => b.value.length - a.value.length || (a.name < b.name ? -1 : 1));
  const names = entries.map((e) => e.name);

  function leakIn(text: string): string | null {
    for (const e of entries) {
      if (text.includes(e.value)) return e.name;
      // La même valeur telle qu'elle apparaîtrait échappée dans du JSON.
      const escaped = JSON.stringify(e.value).slice(1, -1);
      if (escaped !== e.value && text.includes(escaped)) return e.name;
    }
    for (const k of KEY_SHAPES) if (k.pattern.test(text)) return k.label;
    return null;
  }

  return {
    names,
    redact(text: string): string {
      let out = text;
      for (const e of entries) out = out.split(e.value).join(`[masqué:${e.name}]`);
      for (const k of KEY_SHAPES) out = out.replace(new RegExp(k.pattern.source, "g"), "[masqué]");
      return out;
    },
    findLeak(value: unknown, rootPath = "$"): SecretLeak | null {
      const stack: Array<{ v: unknown; path: string }> = [{ v: value, path: rootPath }];
      const seen = new Set<object>();
      while (stack.length) {
        const { v, path } = stack.pop() as { v: unknown; path: string };
        if (typeof v === "string") {
          const source = leakIn(v);
          if (source) return { source, path };
        } else if (v !== null && typeof v === "object") {
          if (seen.has(v)) continue;
          seen.add(v);
          if (Array.isArray(v)) {
            for (let i = v.length - 1; i >= 0; i--) stack.push({ v: v[i], path: `${path}[${i}]` });
          } else {
            const keys = Object.keys(v);
            for (let i = keys.length - 1; i >= 0; i--) {
              const key = keys[i] as string;
              const source = leakIn(key);
              // Le nom de la clé fautive EST le secret : on ne le recopie pas dans le chemin.
              if (source) return { source, path: `${path}.<clé>` };
              stack.push({ v: (v as Record<string, unknown>)[key], path: `${path}.${key}` });
            }
          }
        }
      }
      return null;
    },
  };
}

/** Noms des variables de clé d'IA présentes dans l'environnement (pour `doctor`), sans leur valeur. */
export function presentAiKeyNames(env: Env): string[] {
  return AI_KEY_ENV_VARS.filter((n) => typeof env[n] === "string" && (env[n] as string).trim().length > 0);
}
