/**
 * Vues d'inspection du lot S1 sur le monde du banc : chablis, chaos de blocs, éboulis, tronc moussu de près. Chaque vue
 * vise l'amas le plus dense de sa catégorie (fenêtre glissante) ; l'œil est posé à hauteur d'homme du côté où la ligne
 * de visée passe le plus loin des troncs d'arbres. Écrit un fichier pour `bench -- --views` :
 *
 *   npm --prefix packages exec -- tsx agent/scripts/debris-views.ts <sortie.json>
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { sampleTerrainHeight, type WorldSolution } from "@terraloom/contracts";
import { STARTER_CATALOG } from "@terraloom/starter-catalog";
import { createWorldSolver } from "@terraloom/world-solver";
import { loadBenchBlueprint } from "./bench";

interface Item {
  id: string;
  x: number;
  z: number;
  scale: number;
  moss: number;
}

const out = resolve(process.argv[2] ?? "debris-views.json");
const bp = loadBenchBlueprint();
const world: WorldSolution = await createWorldSolver().solve(bp, STARTER_CATALOG);
const assets = new Map(STARTER_CATALOG.assets.map((a) => [a.id, a]));
const items: Item[] = [];
const trees: Item[] = [];
for (const b of world.instances) {
  for (let i = 0; i < b.count; i++) {
    const o = i * 10;
    const it = { id: b.assetId, x: b.transforms[o] as number, z: b.transforms[o + 2] as number, scale: b.transforms[o + 7] as number, moss: b.surface ? (b.surface[i * 4] as number) / 255 : 0 };
    if (assets.get(b.assetId)?.category === "vegetation_tree") trees.push(it);
    else items.push(it);
  }
}
const ground = (x: number, z: number) => sampleTerrainHeight(world.terrain, x, z);

/** Centre de l'amas le plus dense d'une catégorie (fenêtre de rayon r, centrée sur chaque individu). */
function densest(pick: (i: Item) => boolean, r: number): { x: number; z: number; n: number } {
  const list = items.filter(pick);
  let best = { x: 0, z: 0, n: 0 };
  for (const a of list) {
    let n = 0;
    let sx = 0;
    let sz = 0;
    for (const b of list)
      if ((a.x - b.x) ** 2 + (a.z - b.z) ** 2 < r * r) {
        n++;
        sx += b.x;
        sz += b.z;
      }
    if (n > best.n) best = { x: sx / n, z: sz / n, n };
  }
  return best;
}

/**
 * Œil à `dist` m de la cible, dans la direction (parmi 16) dont la visée passe le plus loin des troncs, parmi celles où
 * le relief ne coupe pas la ligne de visée (au moins 0,3 m de dégagement ; sinon la moins coupée).
 */
function view(id: string, cx: number, cz: number, dist: number, time: number, fov = 60, lift = 0.4, eyeH = 1.65) {
  let best = { score: -Infinity, ex: cx + dist, ez: cz };
  const ty = ground(cx, cz) + lift;
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * 2 * Math.PI;
    const ex = cx + Math.cos(a) * dist;
    const ez = cz + Math.sin(a) * dist;
    const ey = ground(ex, ez) + eyeH;
    let terrain = Infinity;
    for (let s = 1; s < 20; s++) {
      const u = s / 20;
      terrain = Math.min(terrain, ey + (ty - ey) * u - ground(ex + (cx - ex) * u, ez + (cz - ez) * u));
    }
    let clear = Infinity;
    for (const t of trees) {
      // distance du tronc au segment œil -> cible
      const vx = cx - ex;
      const vz = cz - ez;
      const u = Math.max(0, Math.min(1, ((t.x - ex) * vx + (t.z - ez) * vz) / (vx * vx + vz * vz)));
      const d = Math.hypot(ex + u * vx - t.x, ez + u * vz - t.z);
      clear = Math.min(clear, d);
    }
    const score = terrain >= 0.3 ? Math.min(clear, 50) : terrain - 1000;
    if (score > best.score) best = { score, ex, ez };
  }
  const eye = [best.ex, ground(best.ex, best.ez) + eyeH, best.ez];
  const target = [cx, ty, cz];
  return { id, time, fov, eye, target };
}

const isLog = (i: Item) => i.id === "starter.deadwood.trunk" || i.id === "starter.deadwood.trunk_02";
const isBlock = (i: Item) => /^starter\.rock\.mossy_0[1-6]$/.test(i.id);
const isScree = (i: Item) => i.id.startsWith("starter.rock.stone_") || /^starter\.rock\.mossy_(0[7-9]|1[0-3])$/.test(i.id);
const views = [];
const logs = densest(isLog, 14);
views.push(view("s1-chablis", logs.x, logs.z, 7.5, 12.5));
const blocks = densest(isBlock, 12);
views.push(view("s1-chaos-de-blocs", blocks.x, blocks.z, 8, 12.5, 60, 0.3, 3.2));
const scree = densest((i) => isScree(i) && i.moss < 0.2, 10);
views.push(view("s1-eboulis", scree.x, scree.z, 10, 12.5, 60, 0.2));
const mossy = items.filter(isLog).sort((a, b) => b.moss - a.moss || a.x - b.x)[0] as Item;
views.push(view("s1-tronc-moussu", mossy.x, mossy.z, 3, 12.5, 55, 0.25, 2.4));
views.push(view("s1-chablis-contre-jour", logs.x, logs.z, 13, 17.5));
console.log(`chablis : ${logs.n} troncs ; blocs : ${blocks.n} ; éboulis : ${scree.n} ; tronc moussu : mousse ${mossy.moss.toFixed(2)}`);
writeFileSync(out, JSON.stringify(views, null, 2));
console.log(`vues : ${out}`);
