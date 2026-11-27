#!/usr/bin/env node
/** Point d'entrée du paquet autonome (`scripts/pack.ts`) : compilé en `dist/terraloom.mjs`, greffon à côté. */
import { fileURLToPath } from "node:url";
import { runProcess } from "./process";

await runProcess({
  godotAddonDir: fileURLToPath(new URL("../godot/addons/terraloom/", import.meta.url)),
  starterFilesDir: fileURLToPath(new URL("../catalog/", import.meta.url)),
});
