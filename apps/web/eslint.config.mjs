import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"]),
  {
    rules: {
      // Les paquets s'importent par leur nom, jamais par un chemin vers packages/. Les moteurs
      // (solveur, exporteurs) ne s'obtiennent que par src/lib/engine.ts.
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["**/packages/**"], message: "Importez via @terraloom/contracts, jamais par chemin relatif vers packages/." },
            { group: ["zod", "zod/*"], message: "Importez `z` depuis @terraloom/contracts (une seule instance de Zod)." },
          ],
        },
      ],
    },
  },
]);
