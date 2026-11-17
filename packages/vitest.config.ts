import { defineConfig } from "vitest/config";

// Couloir Claude : ne collecte QUE les tests de packages/.
export default defineConfig({
  test: {
    include: ["*/test/**/*.test.ts", "*/src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    environment: "node",
    passWithNoTests: false,
  },
});
