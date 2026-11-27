/**
 * Cache local adressé par contenu : `<dossier>/sha256/<2 premiers>/<empreinte>`. Un fichier relu dont
 * l'empreinte ne correspond plus est ignoré et sera remplacé. Le cache n'est jamais indispensable :
 * une erreur d'écriture est sans effet.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { sha256 } from "../io/http";

export class ContentCache {
  constructor(readonly dir: string) {}

  private path(hash: string): string {
    return join(this.dir, "sha256", hash.slice(0, 2), hash);
  }

  get(hash: string): Uint8Array | null {
    if (!/^[0-9a-f]{64}$/.test(hash)) return null;
    const path = this.path(hash);
    try {
      if (!existsSync(path)) return null;
      const data = new Uint8Array(readFileSync(path));
      return sha256(data) === hash ? data : null;
    } catch {
      return null;
    }
  }

  put(data: Uint8Array): string {
    const hash = sha256(data);
    const path = this.path(hash);
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(temp, data, { flag: "wx" });
      renameSync(temp, path);
    } catch {
      rmSync(temp, { force: true });
    }
    return hash;
  }
}

/** Dossier de cache de l'utilisateur (`TERRALOOM_CACHE_DIR` l'emporte). */
export function defaultCacheDir(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform = process.platform): string {
  const forced = env.TERRALOOM_CACHE_DIR?.trim();
  if (forced) return forced;
  const home = homedir();
  if (platform === "win32") return join(env.LOCALAPPDATA?.trim() || join(home, "AppData", "Local"), "terraloom", "cache");
  if (platform === "darwin") return join(home, "Library", "Caches", "terraloom");
  return join(env.XDG_CACHE_HOME?.trim() || join(home, ".cache"), "terraloom");
}
