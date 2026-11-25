import { unstable_rethrow } from "next/navigation";

export interface ResilientResult<T> {
  data: T;
  /** Vrai si la base n'a pas répondu : `data` est alors la valeur de repli. */
  unavailable: boolean;
}

/**
 * Lit des données qui ne doivent pas empêcher une page de s'afficher : en cas de panne (base en pause
 * ou injoignable), la valeur de repli est rendue et l'erreur part dans les journaux du serveur.
 */
export async function loadOrFallback<T>(
  context: string,
  load: () => Promise<T>,
  fallback: T,
): Promise<ResilientResult<T>> {
  try {
    return { data: await load(), unavailable: false };
  } catch (error) {
    unstable_rethrow(error);
    console.error(`[${context}] données indisponibles`, error);
    return { data: fallback, unavailable: true };
  }
}
