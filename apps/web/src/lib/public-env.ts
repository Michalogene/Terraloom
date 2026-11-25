/**
 * Lecture des variables d'environnement PUBLIQUES du site.
 *
 * Next.js ne recopie une variable `NEXT_PUBLIC_*` dans le bundle du navigateur que si elle est écrite
 * en toutes lettres (`process.env.NEXT_PUBLIC_X`). Un accès indirect (`const env = process.env; env.X`,
 * `process.env[nom]`) vaut `undefined` dans le navigateur : toute lecture passe donc par ce module.
 */
export type PublicEnv = Record<string, string | undefined>;

export function readPublicEnv(): PublicEnv {
  return {
    NEXT_PUBLIC_DATA_SOURCE: process.env.NEXT_PUBLIC_DATA_SOURCE,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_CATALOG_URL: process.env.NEXT_PUBLIC_CATALOG_URL,
  };
}
