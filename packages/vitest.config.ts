import { defineConfig } from "vitest/config";

// Couloir Claude : ne collecte QUE les tests de packages/.
export default defineConfig({
  test: {
    include: ["*/test/**/*.test.ts", "*/src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    environment: "node",
    // Garde-fou contre un blocage, pas un critère de performance (ceux-ci mesurent eux-mêmes leur durée) :
    // de nombreux tests calculent un monde ou lancent un programme, et dépassent 5 s sur une machine chargée.
    testTimeout: 30_000,
    passWithNoTests: false,
  },
});
