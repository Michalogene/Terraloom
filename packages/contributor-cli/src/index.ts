/**
 * @terraloom/contributor-cli — COULOIR CLAUDE.
 *
 * Outil local du contributeur : `login`, `logout`, `status`, `doctor`, `run`.
 * Boucle : claim_task -> exécuteur (SON IA avec SA clé, SON Blender, en local) -> submit_task,
 * avec heartbeat_task pendant l'exécution et release_task sur échec ou Ctrl+C (C15).
 * Fournisseurs d'IA (C16) : Anthropic, OpenAI, Google Gemini, Ollama, avec plafond de dépense par session.
 * Exécuteurs par type de tâche (C17), charge utile et résultat validés par les contrats.
 * Publisher (C18) : src/publisher, pour GitHub Actions seulement ; il n'est pas exporté ici car aucun
 * contributeur n'a à manipuler la clé secrète du projet.
 */
export const CLI_VERSION = "0.4.0";

export * from "./config";
export * from "./secrets";
export * from "./supabase";
export * from "./login";
export * from "./loop";
export * from "./commands";
export * from "./providers";
export * from "./executors";
