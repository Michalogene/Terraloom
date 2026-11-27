/**
 * Remplace `@modelcontextprotocol/server/_shims` dans le paquet autonome (alias esbuild, `scripts/pack.ts`).
 * Le SDK n'utilise son validateur JSON Schema (AJV, environ 300 Ko) que pour des réponses d'élicitation :
 * Terraloom n'en demande aucune. Si le SDK attend un jour un autre export, la compilation échoue.
 */
export { default as process } from "node:process";

export class DefaultJsonSchemaValidator {
  getValidator(): never {
    throw new Error("validateur JSON Schema absent de ce paquet");
  }
}
