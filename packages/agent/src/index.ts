/**
 * @terraloom/agent — cœur local de Terraloom pour l'IA de code du développeur.
 *
 *   createTerraloom({ projectDir }).call(opération, entrée)   une bibliothèque, deux façades (CLI ici, MCP ensuite)
 *   OPERATIONS / operationJsonSchema(nom)                     registre : titre, description, schéma d'entrée
 *   runCli(deps, argv)                                        façade en ligne de commande
 *
 * `world-solver` reste pur : toutes les E/S (disque, réseau, cache) sont dans ce paquet.
 */
export {
  AGENT_VERSION,
  OPERATIONS,
  OPERATION_NAMES,
  createTerraloom,
  operationJsonSchema,
  type Attachment,
  type CallOptions,
  type CatalogInfo,
  type OperationFailure,
  type OperationInput,
  type OperationName,
  type OperationResult,
  type OperationSuccess,
  type Terraloom,
  type TerraloomConfig,
} from "./terraloom";
export { TerraloomError, type TerraloomErrorCode } from "./errors";
export { TEXT_LIMITS, UNTRUSTED_NOTICE, safeJson, safeMessage, safeText } from "./text";
export { LOCK_FILE, LockSchema, readLock, type TerraloomLock } from "./catalog/lock";
export { ENV_CATALOG_SHA256, ENV_CATALOG_URL, catalogConfigFromEnv, loadCatalog, type CatalogConfig, type CatalogVerification, type LoadedCatalog } from "./catalog/load";
export { ContentCache, defaultCacheDir } from "./catalog/cache";
export { ProjectRoot, type OverwriteConsent, type PlannedWrite, type WritePlan, type WriteStatus } from "./io/project-root";
export { renderPreview, type Preview, type PreviewLegendItem } from "./preview/render";
export type { WorldReport } from "./ops/world-ops";
export { CLI_HELP, runCli, type CliDeps } from "./cli";
