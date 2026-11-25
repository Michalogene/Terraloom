/**
 * Réglages des clients Supabase utilisés pendant le rendu serveur : un projet en pause ou injoignable
 * doit échouer vite, pour que la page s'affiche en mode dégradé au lieu de faire attendre le visiteur.
 */
export const SUPABASE_SERVER_TIMEOUT_MS = 6_000;

/** `fetch` borné dans le temps, qui respecte aussi l'annulation de l'appelant. */
export const fetchWithTimeout: typeof fetch = (input, init) => {
  const timeout = AbortSignal.timeout(SUPABASE_SERVER_TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return fetch(input, { ...init, signal });
};

export const SUPABASE_SERVER_OPTIONS = {
  // Les nouveaux essais automatiques (1 s, 2 s, 4 s) ne servent qu'au navigateur.
  db: { retry: false },
  global: { fetch: fetchWithTimeout },
} as const;
