import path from "node:path";

// Racine du dépôt : les paquets @terraloom/* vivent hors de apps/ (liens vers packages/).
const repoRoot = path.join(import.meta.dirname, "..", "..");

/** @type {import("next").NextConfig} */
const nextConfig = {
  transpilePackages: ["@terraloom/contracts", "@terraloom/exporters", "@terraloom/starter-catalog", "@terraloom/world-solver"],
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
};

export default nextConfig;
