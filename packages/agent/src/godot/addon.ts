/** Le greffon Godot livré avec Terraloom, à recopier dans le projet. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TerraloomError } from "../errors";
import type { PlannedWrite } from "../io/project-root";
import { byCodeUnit } from "../text";
import { ADDON_PATH } from "./project";

/** Emplacement dans le dépôt ; le paquet autonome en donne un autre (`TerraloomConfig.godotAddonDir`). */
export const repositoryAddonDir = (): string => fileURLToPath(new URL("../../../exporters/importers/godot/addons/terraloom/", import.meta.url));

const SHIPPED = /\.(?:gd|cfg|gdshader|svg)$/;

export function addonFiles(dir: string): PlannedWrite[] {
  const out: PlannedWrite[] = [];
  const walk = (rel: string): void => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && SHIPPED.test(entry.name)) out.push({ path: `${ADDON_PATH}/${path}`, data: new Uint8Array(readFileSync(join(dir, path))), text: true });
    }
  };
  try {
    walk("");
  } catch (cause) {
    throw new TerraloomError("godot.addon_missing", "le greffon Godot livré avec Terraloom est introuvable", { cause, hint: "Installation incomplète : réinstaller Terraloom." });
  }
  if (!out.some((w) => w.path === `${ADDON_PATH}/plugin.cfg`)) throw new TerraloomError("godot.addon_missing", "le greffon Godot livré avec Terraloom est incomplet");
  return out.sort((a, b) => byCodeUnit(a.path, b.path));
}
