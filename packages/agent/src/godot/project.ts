/** Fichiers texte de Godot : `project.godot` minimal, activation du greffon, scène d'ouverture. */
import { sampleTerrainHeight, type WorldSolution } from "@terraloom/contracts";
import { TerraloomError } from "../errors";

export const GODOT_PROJECT_FILE = "project.godot";
export const ADDON_PATH = "addons/terraloom";
const PLUGIN_CFG = `res://${ADDON_PATH}/plugin.cfg`;

/** Chaîne Godot entre guillemets, sur une ligne. */
const quote = (s: string): string =>
  `"${s
    .replace(/[^ -~\p{L}\p{M}\p{N}\p{P}\p{S}]+/gu, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')}"`;

export function newProjectFile(title: string, mainScene: string): string {
  return [
    "; Projet créé par Terraloom : il vous appartient, modifiez-le librement.",
    "config_version=5",
    "",
    "[application]",
    "",
    `config/name=${quote(title)}`,
    `run/main_scene=${quote(`res://${mainScene}`)}`,
    "",
    "[editor_plugins]",
    "",
    `enabled=PackedStringArray(${quote(PLUGIN_CFG)})`,
    "",
  ].join("\n");
}

interface PluginState {
  enabled: boolean;
  /** Contenu avec le greffon activé ; null si le fichier n'est pas sous une forme reconnue. */
  updated: string | null;
}

/** Lit l'état du greffon dans un `project.godot` existant, sans rien reformater d'autre. */
export function pluginState(text: string): PluginState {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const head = lines.findIndex((l) => l.trim() === "[editor_plugins]");
  if (head < 0) {
    const body = text.replace(/\s+$/, "");
    return { enabled: false, updated: `${body}${body === "" ? "" : eol + eol}[editor_plugins]${eol}${eol}enabled=PackedStringArray(${quote(PLUGIN_CFG)})${eol}` };
  }
  for (let i = head + 1; i < lines.length && !/^\s*\[[^\]]+\]\s*$/.test(lines[i] as string); i++) {
    const line = lines[i] as string;
    if (!/^\s*enabled\s*=/.test(line)) continue;
    const m = /^\s*enabled\s*=\s*PackedStringArray\(\s*((?:"[^"\\]*"(?:\s*,\s*"[^"\\]*")*)?)\s*\)\s*$/.exec(line);
    if (!m) return { enabled: false, updated: null };
    const items = [...(m[1] as string).matchAll(/"([^"]*)"/g)].map((x) => x[1] as string);
    if (items.includes(PLUGIN_CFG)) return { enabled: true, updated: text };
    const next = [...lines];
    next[i] = `enabled=PackedStringArray(${[...items, PLUGIN_CFG].map(quote).join(", ")})`;
    return { enabled: false, updated: next.join(eol) };
  }
  const next = [...lines];
  next.splice(head + 1, 0, "", `enabled=PackedStringArray(${quote(PLUGIN_CFG)})`);
  return { enabled: false, updated: next.join(eol) };
}

/** `config_version=5` : Godot 4. */
export function assertGodot4(text: string): void {
  const version = /^\s*config_version\s*=\s*(\d+)/m.exec(text)?.[1];
  if (version !== "5") throw new TerraloomError("godot.project_unreadable", "ce project.godot n'est pas celui d'un projet Godot 4 (config_version=5 attendu)", { hint: "Le greffon exige Godot 4.4 ou plus récent." });
}

const f = (n: number): string => {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? "0" : String(r);
};

/**
 * Scène d'ouverture : le monde instancié et une caméra placée derrière le point d'apparition.
 * Le fichier appartient ensuite à l'utilisateur : `build` ne le remplace jamais sans accord nominatif.
 */
export function openingScene(world: WorldSolution, tlwPath: string): string {
  const spawn = world.gameplay.spawnPoints[0] ?? { position: [0, sampleTerrainHeight(world.terrain, 0, 0), 0] as const, yawDeg: 0 };
  const yaw = (spawn.yawDeg * Math.PI) / 180;
  const pitch = (-14 * Math.PI) / 180;
  const [s, c, sp, cp] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)];
  const half = world.bounds.sizeM / 2 - 1;
  const clamp = (v: number): number => Math.min(half, Math.max(-half, v));
  // L'avant est −Z tourné de `yaw` : (−s, −c) sur (X, Z). La caméra recule de 22 m et domine le sol.
  const x = clamp(spawn.position[0] + s * 22);
  const z = clamp(spawn.position[2] + c * 22);
  const y = Math.max(spawn.position[1] + 8, sampleTerrainHeight(world.terrain, x, z) + 5, (world.terrain.seaLevelM ?? -Infinity) + 5);
  // Base = Ry(yaw) · Rx(pitch), écrite par lignes, puis l'origine.
  const basis = [c, s * sp, s * cp, 0, cp, -sp, -s, c * sp, c * cp];
  return [
    "[gd_scene load_steps=2 format=3]",
    "",
    `[ext_resource type="PackedScene" path=${quote(`res://${tlwPath}`)} id="1_world"]`,
    "",
    '[node name="TerraloomScene" type="Node3D"]',
    "",
    '[node name="World" parent="." instance=ExtResource("1_world")]',
    "",
    '[node name="Camera3D" type="Camera3D" parent="."]',
    `transform = Transform3D(${[...basis, x, y, z].map(f).join(", ")})`,
    "current = true",
    `far = ${f(Math.max(2000, world.bounds.sizeM * 2))}`,
    "",
  ].join("\n");
}
