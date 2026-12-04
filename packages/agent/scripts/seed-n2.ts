/**
 * Range les fichiers N2 construits localement (`starter-catalog/n2/`, source de la prochaine release) dans le cache
 * adressé par contenu de l'agent [lot S1]. L'agent lit le cache avant tout téléchargement (`catalog/n2.ts`) : le banc
 * et les captures voient la chaîne complète d'un asset avant que l'humain publie la release. Seuls les fichiers dont
 * la taille et le SHA-256 sont ceux de l'index du socle (`STARTER_N2_FILES`) sont rangés.
 *
 *   npm --prefix packages exec -- tsx agent/scripts/seed-n2.ts
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STARTER_N2_FILES } from "@terraloom/starter-catalog";
import { ContentCache, defaultCacheDir } from "../src/catalog/cache";
import { sha256 } from "../src/io/http";

const N2 = fileURLToPath(new URL("../../starter-catalog/n2/", import.meta.url));
const cache = new ContentCache(defaultCacheDir(process.env));
let put = 0;
let known = 0;
for (const name of existsSync(N2) ? readdirSync(N2).sort() : []) {
  const want = Object.hasOwn(STARTER_N2_FILES, name) ? STARTER_N2_FILES[name] : undefined;
  if (!want) {
    console.warn(`ignoré (absent de l'index) : ${name}`);
    continue;
  }
  const data = new Uint8Array(readFileSync(join(N2, name)));
  if (data.byteLength !== want.bytes || sha256(data) !== want.sha256) {
    console.warn(`ignoré (empreinte différente de l'index) : ${name}`);
    continue;
  }
  if (cache.get(want.sha256)) known++;
  else {
    cache.put(data);
    put++;
  }
}
console.log(`cache ${cache.dir} : ${put} fichier(s) N2 rangé(s), ${known} déjà présent(s)`);
