// Réduction des LOD par meshoptimizer (MIT, https://github.com/zeux/meshoptimizer) [lot S1, D-034].
//
// Appelé par `blender-sdk/python/terraloom_blender/ingest.py` (spec « simplifier ») : node meshopt-lods.mjs <entrée> <sortie>
//
// Entrée (petit-boutiste) : « TLMS », u32 version (1), u32 sommets n, u32 triangles t, u32 cibles k,
// f32 poids des attributs [5] (normale x, y, z, u, v), u32 cibles [k] (triangles), f32 positions [3n],
// f32 attributs [5n], u8 verrous [n] (bourrés à un multiple de 4), u32 indices [3t].
// Sortie : « TLMO », u32 k, puis pour chaque cible : u32 triangles c, f32 erreur relative, u32 indices [3c].
//
// Chaque niveau est réduit depuis la source (`simplifyWithAttributes`) : la métrique tient compte des normales et
// des UV, les coutures d'attributs (mêmes positions, attributs différents) restent soudées, les sommets verrouillés
// (frontières de matériaux) ne bougent pas. Aucune limite d'erreur : la cible de triangles est un plafond strict,
// atteint au mieux. Déterministe (WebAssembly, aucune source de hasard).
import { readFileSync, writeFileSync } from "node:fs";
import { MeshoptSimplifier } from "meshoptimizer";

const [, , input, output] = process.argv;
if (!input || !output) {
  console.error("usage : node meshopt-lods.mjs <entrée> <sortie>");
  process.exit(2);
}
await MeshoptSimplifier.ready;
const buf = readFileSync(input);
const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
if (buf.subarray(0, 4).toString("latin1") !== "TLMS") throw new Error("entrée : signature TLMS attendue");
let o = 4;
const u32 = () => {
  const v = dv.getUint32(o, true);
  o += 4;
  return v;
};
const version = u32();
if (version !== 1) throw new Error(`entrée : version ${version}, 1 attendue`);
const n = u32();
const t = u32();
const k = u32();
const weights = [];
for (let i = 0; i < 5; i++) {
  weights.push(dv.getFloat32(o, true));
  o += 4;
}
const targets = [];
for (let i = 0; i < k; i++) targets.push(u32());
const f32 = (count) => {
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = dv.getFloat32(o + 4 * i, true);
  o += 4 * count;
  return out;
};
const positions = f32(3 * n);
const attributes = f32(5 * n);
const lock = new Uint8Array(n);
for (let i = 0; i < n; i++) lock[i] = buf[o + i];
o += Math.ceil(n / 4) * 4;
const indices = new Uint32Array(3 * t);
for (let i = 0; i < 3 * t; i++) indices[i] = dv.getUint32(o + 4 * i, true);
o += 12 * t;

const parts = [];
const head = Buffer.alloc(8);
head.write("TLMO", 0, "latin1");
head.writeUInt32LE(k, 4);
parts.push(head);
for (const target of targets) {
  let res;
  let err = 0;
  if (target >= t) {
    res = indices;
  } else {
    [res, err] = MeshoptSimplifier.simplifyWithAttributes(indices, positions, 3, attributes, 5, weights, lock, Math.max(3, target * 3), 1, []);
    // le plafond est strict : si la réduction s'arrête au-dessus (topologie), on retente en mode permissif
    if (res.length > target * 3) [res, err] = MeshoptSimplifier.simplifyWithAttributes(indices, positions, 3, attributes, 5, weights, lock, Math.max(3, target * 3), 1, ["Permissive"]);
    if (res.length > target * 3) [res, err] = [MeshoptSimplifier.simplifySloppy(indices, positions, 3, lock, Math.max(3, target * 3), 1)[0], 1];
  }
  const h = Buffer.alloc(8);
  h.writeUInt32LE(res.length / 3, 0);
  h.writeFloatLE(err, 4);
  parts.push(h, Buffer.from(res.buffer, res.byteOffset, res.byteLength));
}
writeFileSync(output, Buffer.concat(parts));
