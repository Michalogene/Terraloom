import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decodePng } from "@terraloom/exporters";
import { AGENT_VERSION, CLI_HELP, OPERATION_NAMES, runCli } from "../src/index";
import { noNetwork, smallBlueprint, tempDir } from "./helpers";

async function cli(args: string[], options: { cwd?: string; stdin?: string } = {}) {
  let out = "";
  let err = "";
  const cwd = options.cwd ?? tempDir("cli");
  const code = await runCli(
    { cwd, env: {}, out: (t) => (out += t), err: (t) => (err += t), readStdin: () => Promise.resolve(options.stdin ?? ""), config: { fetchImpl: noNetwork, cacheDir: tempDir("cache") } },
    args,
  );
  let json: any = null;
  try {
    json = JSON.parse(out);
  } catch {
    /* aide ou version */
  }
  return { code, out, err, json, cwd };
}

const bp = JSON.stringify(smallBlueprint());

describe("CLI", () => {
  it("aide, version, commande inconnue", async () => {
    expect((await cli(["--help"])).out).toBe(`${CLI_HELP}\n`);
    for (const n of OPERATION_NAMES) expect(CLI_HELP).toContain(`  ${n}`);
    expect((await cli([])).code).toBe(2);
    expect((await cli(["--version"])).out.trim()).toBe(AGENT_VERSION);
    for (const bad of [["nexiste"], ["toString"], ["search", "--inconnu"], ["describe"], ["brief"], ["validate"], ["search", "--limit", "abc"], ["lock", "x"]]) {
      const r = await cli(bad);
      expect([r.code, r.json.ok, r.json.error.code], bad.join(" ")).toEqual([2, false, "usage"]);
    }
  });

  it("search, describe, brief et schema", async () => {
    expect((await cli(["search", "tour", "de", "guet", "--kind", "asset"])).json.data.results[0].id).toBe("starter.lmk.watchtower");
    expect((await cli(["search", "--tag", "tree", "--tag", "oak"])).json.data.total).toBe(1);
    expect((await cli(["describe", "temperate_forest"])).json.data.entries[0].kind).toBe("biome_rule");
    const brief = await cli(["brief", "--prompt", "Un hameau", "--size", "512", "--seed", "3", "--no-schema"]);
    expect(brief.json.data).toMatchObject({ request: { prompt: "Un hameau", sizeM: 512, seed: 3 }, responseJsonSchema: null });
    expect((await cli(["brief", "--prompt", "x", "--size", "1"])).code).toBe(2);
    expect(Object.keys((await cli(["schema"])).json.data)).toEqual(OPERATION_NAMES);
    expect((await cli(["schema", "build"])).json.data.build.input.properties).toHaveProperty("overwrite");
  });

  it("validate : fichier, entrée standard, code 1 si invalide", async () => {
    const cwd = tempDir("cli");
    writeFileSync(join(cwd, "m.json"), bp);
    expect((await cli(["validate", "-b", "m.json"], { cwd })).code).toBe(0);
    expect((await cli(["validate", "-b", "-"], { stdin: bp })).json.data.valid).toBe(true);
    const bad = await cli(["validate", "-b", "-"], { stdin: "{}" });
    expect([bad.code, bad.json.ok, bad.json.data.valid]).toEqual([1, true, false]);
    expect((await cli(["validate", "-b", "absent.json"])).json.error.code).toBe("path.unreadable");
  });

  it("preview : écrit un PNG dans le projet, n'écrase pas sans accord", async () => {
    const cwd = tempDir("cli");
    const first = await cli(["preview", "-b", "-", "--image-size", "256"], { cwd, stdin: bp });
    expect(first.code).toBe(0);
    expect(first.err).toContain("terrain");
    expect(decodePng(new Uint8Array(readFileSync(first.json.data.image))).width).toBe(256);
    expect(first.json).not.toHaveProperty("attachments");
    expect(readdirSync(cwd)).toEqual([".terraloom"]);
    // Nom lié au contenu : relancer est sans effet.
    expect((await cli(["preview", "-q", "-b", "-", "--image-size", "256"], { cwd, stdin: bp })).err).toBe("");

    writeFileSync(join(cwd, "a.png"), "à moi");
    const conflict = await cli(["preview", "-q", "-b", "-", "--out", "a.png"], { cwd, stdin: bp });
    expect([conflict.code, conflict.json.error.code]).toEqual([1, "build.conflict"]);
    expect(readFileSync(join(cwd, "a.png"), "utf8")).toBe("à moi");
    expect((await cli(["preview", "-q", "-b", "-", "--out", "a.png", "--overwrite"], { cwd, stdin: bp })).code).toBe(0);
    expect((await cli(["preview", "-q", "-b", "-", "--out", "../x.png"], { cwd, stdin: bp })).json.error.code).toBe("path.outside");
    expect((await cli(["preview", "-q", "-b", "-", "--out", "x.gd"], { cwd, stdin: bp })).code).toBe(2);
  });

  it("build : crée un projet, signale les conflits, accepte un accord nominatif", async () => {
    const cwd = tempDir("cli");
    expect((await cli(["build", "-q", "-b", "-", "-p", "jeu"], { cwd, stdin: bp })).json.error.code).toBe("godot.not_a_project");
    const built = await cli(["build", "-q", "-b", "-", "-p", "jeu", "--create"], { cwd, stdin: bp });
    expect(built.json).toMatchObject({ ok: true, data: { scene: "res://terraloom/petit-val.tscn", pluginEnabled: true } });
    expect(existsSync(join(cwd, "jeu", "terraloom.lock"))).toBe(true);
    expect(readdirSync(cwd)).toEqual(["jeu"]);
    const other = JSON.stringify(smallBlueprint({ seed: 8 }));
    const conflict = await cli(["build", "-q", "-b", "-", "-p", "jeu"], { cwd, stdin: other });
    expect(conflict.json.error.code).toBe("build.conflict");
    const paths = (conflict.json.error.details.conflicts as string[]).flatMap((p) => ["--overwrite-path", p]);
    expect((await cli(["build", "-q", "-b", "-", "-p", "jeu", ...paths], { cwd, stdin: other })).code).toBe(0);
  });

  it("lock : crée puis constate", async () => {
    const cwd = tempDir("cli");
    expect((await cli(["lock"], { cwd })).json.data.status).toBe("created");
    expect((await cli(["lock"], { cwd })).json.data.status).toBe("unchanged");
    expect((await cli(["lock", "--update"], { cwd })).json.data.status).toBe("unchanged");
  });

  it("s'exécute comme un vrai programme", { timeout: 60_000 }, () => {
    const packages = fileURLToPath(new URL("../../", import.meta.url));
    const r = spawnSync(process.execPath, ["--import", "tsx", join(packages, "agent/src/main.ts"), "validate", "-b", "-"], { cwd: packages, input: bp, encoding: "utf8", env: { ...process.env, TERRALOOM_CATALOG_URL: "" } });
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, data: { valid: true } });
    expect(r.status).toBe(0);
  });
});
