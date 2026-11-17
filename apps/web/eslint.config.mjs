import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"]),
  {
    rules: {
      // Règle de couloir : apps/ n'importe QUE les contrats, jamais les moteurs de packages/ par chemin.
      // Le branchement des vrais moteurs se fait dans src/lib/engine.ts à la phase d'intégration.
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
