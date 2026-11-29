import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { STARTER_CATALOG, STARTER_FILES, withoutN2 } from "@terraloom/starter-catalog";
import { STARTER_FILES_ROUTE, isStarterUri, starterFileUrl, studioFetchBytes } from "./files";
import { STARTER_FILES_DIR, starterFileParams, starterFileResponse } from "./serve";

const ANY_PATH = Object.keys(STARTER_FILES).sort()[0]!;

describe("fichiers du catalogue de départ servis par le site", () => {
  it("chaque URI du socle a une adresse sous /catalog-files ; une URI inconnue n'en a pas", () => {
    // Catalogue servi par le site : sans les fichiers N2 (releases GitHub), voir `loader.ts`.
    const served = withoutN2(STARTER_CATALOG);
    const uris = [
      ...served.assets.flatMap((a) => a.lods.map((l) => l.uri)),
      ...served.materials.flatMap((m) => Object.values(m.maps).filter((u): u is string => u !== null)),
    ];
    expect(uris.length).toBeGreaterThan(0);
    for (const uri of uris) {
      expect(isStarterUri(uri)).toBe(true);
      expect(starterFileUrl(uri)).toBe(`${STARTER_FILES_ROUTE}/${uri.slice("terraloom-starter:".length)}`);
    }
    expect(starterFileUrl("terraloom-starter:assets/inconnu.glb")).toBeNull();
    expect(starterFileUrl("https://cdn.example/x.png")).toBeNull();
  });

  it("la route ne connaît que les chemins de l'index", () => {
    expect(starterFileParams().map((p) => p.path.join("/"))).toEqual(Object.keys(STARTER_FILES).sort());
  });

  it("sert un fichier vérifié avec son type, refuse l'inconnu, l'absent et l'altéré", async () => {
    const ok = await starterFileResponse(ANY_PATH.split("/"));
    expect(ok.status).toBe(200);
    const body = new Uint8Array(await ok.arrayBuffer());
    expect(createHash("sha256").update(body).digest("hex")).toBe(STARTER_FILES[ANY_PATH]!.sha256);
    const types: Record<string, string> = { png: "image/png", jpg: "image/jpeg", glb: "model/gltf-binary" };
    expect(ok.headers.get("Content-Type")).toBe(types[ANY_PATH.slice(ANY_PATH.lastIndexOf(".") + 1)]);
    // Aperçus des scans (lot 3A) : JPEG.
    const jpg = Object.keys(STARTER_FILES).find((p) => p.endsWith(".jpg"))!;
    expect((await starterFileResponse(jpg.split("/"))).headers.get("Content-Type")).toBe("image/jpeg");

    expect((await starterFileResponse(["assets", "..", "..", "package.json"])).status).toBe(404);
    const empty = mkdtempSync(path.join(tmpdir(), "terraloom-socle-"));
    try {
      expect((await starterFileResponse(ANY_PATH.split("/"), empty)).status).toBe(500);
      cpSync(STARTER_FILES_DIR, empty, { recursive: true });
      const file = path.join(empty, ...ANY_PATH.split("/"));
      const bytes = readFileSync(file);
      bytes[bytes.length - 1] ^= 0xff;
      writeFileSync(file, bytes);
      expect((await starterFileResponse(ANY_PATH.split("/"), empty)).status).toBe(500);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("le téléchargeur de l'export refuse une URI du socle inconnue, et exige une origine de site", async () => {
    await expect(studioFetchBytes("terraloom-starter:assets/inconnu.glb")).rejects.toThrow(/inconnu/);
    await expect(studioFetchBytes(`terraloom-starter:${ANY_PATH}`)).rejects.toThrow(/origine/);
  });
});
