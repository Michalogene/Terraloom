import { beforeAll, describe, expect, it } from "vitest";
import type { WorldSolution } from "@terraloom/contracts";
import { decodePng } from "@terraloom/exporters";
import { STARTER_CATALOG } from "@terraloom/starter-catalog";
import { createWorldSolver } from "@terraloom/world-solver";
import { renderPreview } from "../src/index";
import { smallBlueprint } from "./helpers";

let world: WorldSolution;
beforeAll(async () => {
  world = await createWorldSolver().solve(smallBlueprint(), STARTER_CATALOG);
}, 60_000);

const pixelAt = (png: Uint8Array, x: number, y: number) => {
  const img = decodePng(png);
  return [...img.data.slice((y * img.width + x) * img.channels, (y * img.width + x) * img.channels + 3)];
};
/** Monde nu : seul le relief et l'eau, pour mesurer une couleur. */
const bare = (w: WorldSolution): WorldSolution => ({ ...w, instances: [], settlements: [], pois: [], roads: { nodes: [], segments: [] }, water: { seaLevelM: null, rivers: [], lakes: [] }, gameplay: { spawnPoints: [], objectives: [] } });

describe("aperçu", () => {
  it("rend un PNG carré, déterministe, à la taille demandée (bornée)", () => {
    const a = renderPreview(world, 320);
    const img = decodePng(a.png);
    expect([img.width, img.height, img.channels]).toEqual([320, 320, 3]);
    expect(Buffer.compare(a.png, renderPreview(world, 320).png)).toBe(0);
    expect(renderPreview(world, 10).sizePx).toBe(256);
    expect(renderPreview(world, 99999).sizePx).toBe(1536);
    expect(a.metersPerPixel).toBe(1.6);
  });

  it("numérote les lieux et montre le point d'apparition", () => {
    const p = renderPreview(world);
    expect(p.legend.map((l) => l.id)).toEqual([...world.settlements.map((s) => s.id), ...world.pois.map((x) => x.id)]);
    expect(p.legend.map((l) => l.number)).toEqual(p.legend.map((_, i) => i + 1));
    expect(p.spawnShown).toBe(true);
    const spawn = world.gameplay.spawnPoints[0]!.position;
    const px = (m: number) => Math.floor(((m + world.terrain.sizeM / 2) / world.terrain.sizeM) * p.sizePx);
    const [r, g, b] = pixelAt(p.png, px(spawn[0]), px(spawn[2]));
    expect(r! > 180 && g! < 80 && b! < 80).toBe(true);
  });

  it("oriente Nord en haut (−Z) et Est à droite (+X)", () => {
    // Un bâtiment repère au nord-est, sur un fond nu.
    const batch = world.instances.find((b) => b.layer === "building")!;
    const half = world.terrain.sizeM / 2;
    const transforms = new Float32Array([half * 0.5, 0, -half * 0.5, 0, 0, 0, 1, 3, 1, 3]);
    const base = renderPreview(bare(world), 256);
    const marked = renderPreview({ ...bare(world), instances: [{ ...batch, count: 1, transforms, tints: null }] }, 256);
    expect(pixelAt(marked.png, 192, 64)).not.toEqual(pixelAt(base.png, 192, 64));
    for (const [x, y] of [[64, 64], [64, 192], [192, 192]] as const) expect(pixelAt(marked.png, x, y)).toEqual(pixelAt(base.png, x, y));
  });

  it("peint la mer et les lacs en bleu", () => {
    const flood = renderPreview({ ...bare(world), terrain: { ...world.terrain, seaLevelM: world.terrain.maxHeightM + 10 } }, 256);
    const [r, g, b] = pixelAt(flood.png, 128, 128);
    expect(b! > r! && b! > g!).toBe(true);
    const s = world.terrain.sizeM / 8;
    const lake = { id: "lac-test", surfaceLevelM: world.terrain.maxHeightM + 5, polygon: [[-s, -s], [-s, s], [s, s], [s, -s]] as [number, number][] };
    const [lr, , lb] = pixelAt(renderPreview({ ...bare(world), water: { seaLevelM: null, rivers: [], lakes: [lake] } }, 256).png, 128, 128);
    expect(lb! > lr!).toBe(true);
  });

  it("supporte un monde sans palette ni lieu", () => {
    const empty = { ...bare(world), palette: { baseUrl: "", assets: {}, materials: {} }, instances: world.instances };
    expect(renderPreview(empty, 256)).toMatchObject({ legend: [], spawnShown: false });
  });
});
