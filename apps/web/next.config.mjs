import path from "node:path";

// Racine du dépôt : @terraloom/contracts vit hors de apps/ (lien vers packages/contracts).
const repoRoot = path.join(import.meta.dirname, "..", "..");

/** @type {import("next").NextConfig} */
const nextConfig = {
  transpilePackages: ["@terraloom/contracts"],
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
};

export default nextConfig;
