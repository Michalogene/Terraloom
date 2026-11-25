/**
 * C18 — dépôts publics (R2, Hugging Face, dossier, répétition), réglages, textures, journaux.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MOCK_MATERIALS } from "@terraloom/contracts/mocks";
import type { MaterialDef } from "@terraloom/contracts";
import { createSecretGuard } from "../src/secrets";
import type { FetchLike } from "../src/supabase";
import { PUBLISHER_ENV, PUBLISHER_SECRET_NAMES, childEnv, createStore, readSettings, validateBaseUrl, validateServiceKey } from "../src/publisher/config";
import { PublisherError, STORE_PATHS, chunks, databaseError, forEachLimit, isSafeStorePath, retrying, sha256Hex } from "../src/publisher/core";
import { createHuggingFaceStore } from "../src/publisher/huggingface";
import { createR2Store, s3Encode, signV4 } from "../src/publisher/r2";
import { annotation, logSafe, markdownSafe } from "../src/publisher/report";
import { CACHE_CONTROL, MAX_STORE_FILE_BYTES, contentTypeOf, createDryRunStore, createLocalStore, readJson, storeFile } from "../src/publisher/store";
import { downloadTexture, imageInfo, materialSourceSha256, mirrorMaterial } from "../src/publisher/textures";
import { BackendError } from "../src/supabase";
import { ANON_KEY, FAKE_AI_KEY, jwt } from "./helpers";
import { GUARD, HF_TOKEN, NEVER, SERVICE_KEY, SUPABASE_URL, createFakeHub, createFakeS3, glb, jpeg, memoryStore, png, sha256, testClock } from "./publisher-helpers";

const tmp = mkdtempSync(join(tmpdir(), "tl-c18-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const CDN = "https://cdn.example.test";

// =====================================================================================
// Chemins et boucles
// =====================================================================================

describe("chemins publiés", () => {
  it("n'accepte que des segments simples", () => {
    for (const p of ["catalog/latest.json", "assets/veg.tree.oak_a/v12/lod0.glb", "materials/ground.grass/v1/baseColor.0a1b.jpg", "a"]) expect(isSafeStorePath(p)).toBe(true);
    for (const p of ["", "/a", "a/", "a//b", "../a", "a/../b", "a/./b", "a..b", "a\\b", "a b", "a?b", "a%2eb", "é", "C:/x", "a/b.", ".git/config", "a\u0000b", "x".repeat(513)]) expect(isSafeStorePath(p)).toBe(false);
    expect(() => storeFile("../evasion", new Uint8Array(1), "immutable")).toThrow(/chemin publié refusé/);
  });

  it("range chaque fichier au bon endroit", () => {
    expect(STORE_PATHS.assetRecord("veg.tree.oak_a", 3)).toBe("assets/veg.tree.oak_a/v3/publication.json");
    expect(STORE_PATHS.archive("tasks", "2026-09", "f".repeat(64))).toBe(`archive/tasks/2026-09/${"f".repeat(16)}.jsonl.gz`);
    for (const p of [STORE_PATHS.latestCatalog, STORE_PATHS.catalog("cabc"), STORE_PATHS.state, STORE_PATHS.archiveIndex]) expect(isSafeStorePath(p)).toBe(true);
  });

  it("borne la taille des fichiers et connaît leur type", () => {
    expect(() => storeFile("a.glb", new Uint8Array(0), "immutable")).toThrow(/0 octets/);
    expect(() => storeFile("a.glb", new Uint8Array(MAX_STORE_FILE_BYTES + 1), "immutable")).toThrow(/octets/);
    expect(storeFile("a.json", new Uint8Array(MAX_STORE_FILE_BYTES + 1), "immutable").data.length).toBe(MAX_STORE_FILE_BYTES + 1);
    expect(["a.glb", "a.png", "a.jpg", "a.json", "a.jsonl.gz", "a.x"].map(contentTypeOf)).toEqual(["model/gltf-binary", "image/png", "image/jpeg", "application/json", "application/gzip", "application/octet-stream"]);
  });
});

describe("boucles", () => {
  it("rejoue les pannes passagères seulement, avec une attente doublée", async () => {
    const clock = testClock();
    let n = 0;
    expect(await retrying(clock, NEVER, async () => (++n < 3 ? Promise.reject(new PublisherError("store", "x", { retryable: true })) : n))).toBe(3);
    expect(clock.waits).toEqual([2000, 4000]);
    n = 0;
    await expect(retrying(clock, NEVER, async () => (n++, Promise.reject(new PublisherError("store", "définitif"))))).rejects.toThrow("définitif");
    expect(n).toBe(1);
    n = 0;
    await expect(retrying(clock, NEVER, async () => (n++, Promise.reject(new BackendError("network", "coupure"))), { attempts: 2, waitMs: 1 })).rejects.toThrow("coupure");
    expect(n).toBe(2);
  });

  it("borne le parallélisme, s'arrête à la première erreur et attend les tâches en cours", async () => {
    let running = 0;
    let peak = 0;
    const done: number[] = [];
    await forEachLimit([1, 2, 3, 4, 5, 6, 7], 3, async (x) => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, 2));
      running--;
      done.push(x);
    });
    expect(peak).toBe(3);
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const seen: number[] = [];
    let finished = 0;
    await expect(
      forEachLimit([1, 2, 3, 4, 5, 6], 2, async (x) => {
        seen.push(x);
        if (x === 1) throw new Error("boum");
        await new Promise((r) => setTimeout(r, 5));
        finished++;
      }),
    ).rejects.toThrow("boum");
    expect(seen).toEqual([1, 2]);
    expect(finished).toBe(1);
    await forEachLimit([], 4, async () => Promise.reject(new Error("jamais")));
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("traduit un refus de Supabase sans parler de « terraloom login »", () => {
    const e = databaseError(new BackendError("auth", "permission denied. Lancez « terraloom login ».", { code: "42501" }), "purge") as PublisherError;
    expect(e).toBeInstanceOf(PublisherError);
    expect(e.message).toMatch(/purge : accès refusé.*42501.*service_role/s);
    expect(e.message).not.toMatch(/login/);
    expect((databaseError(new BackendError("server_busy", "503"), "x") as PublisherError).retryable).toBe(true);
    const other = new Error("autre");
    expect(databaseError(other, "x")).toBe(other);
  });
});

// =====================================================================================
// R2
// =====================================================================================

describe("signature AWS V4 (exemples officiels d'AWS)", () => {
  const credentials = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };
  const base = { region: "us-east-1", amzDate: "20130524T000000Z" };
  const signature = (h: Record<string, string>) => /Signature=([0-9a-f]{64})$/.exec(h.authorization ?? "")?.[1];

  it("GET d'un objet avec Range", () => {
    const h = signV4({ ...base, method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"), headers: { range: "bytes=0-9" }, payloadSha256: sha256Hex("") }, credentials);
    expect(signature(h)).toBe("f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
    expect(h.authorization).toContain("SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,");
  });

  it("PUT d'un objet au nom échappé", () => {
    const h = signV4(
      {
        ...base,
        method: "PUT",
        url: new URL(`https://examplebucket.s3.amazonaws.com/${s3Encode("test$file.text")}`),
        headers: { date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
        payloadSha256: sha256Hex("Welcome to Amazon S3."),
      },
      credentials,
    );
    expect(signature(h)).toBe("98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
  });

  it("requête à paramètres (cycle de vie, liste)", () => {
    const get = (url: string) => signature(signV4({ ...base, method: "GET", url: new URL(url), headers: {}, payloadSha256: sha256Hex("") }, credentials));
    expect(get("https://examplebucket.s3.amazonaws.com/?lifecycle")).toBe("fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543");
    expect(get("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J")).toBe("34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
    expect(s3Encode("a b/(c)!'*")).toBe("a%20b%2F%28c%29%21%27%2A");
  });
});

describe("dépôt R2", () => {
  const make = () => {
    const s3 = createFakeS3();
    const clock = testClock();
    const store = createR2Store({ endpoint: "https://compte.r2.cloudflarestorage.com", bucket: "terraloom", credentials: { accessKeyId: "AKIDEXEMPLE", secretAccessKey: "secret-de-test" }, publicBaseUrl: CDN, clock, fetch: s3.fetch });
    return { s3, clock, store };
  };

  it("écrit, relit, constate l'absence ; types et cache corrects", async () => {
    const { s3, store } = make();
    expect(await store.read("catalog/latest.json", NEVER)).toBeNull();
    expect(await store.exists("catalog/latest.json", NEVER)).toBe(false);
    await store.write([storeFile("catalog/latest.json", "{}", "revalidate"), storeFile("assets/a/v1/lod0.glb", glb("x"), "immutable")], "essai", NEVER);
    expect(new TextDecoder().decode((await store.read("catalog/latest.json", NEVER)) as Uint8Array)).toBe("{}");
    expect(await store.exists("assets/a/v1/lod0.glb", NEVER)).toBe(true);
    const o = s3.objects.get("assets/a/v1/lod0.glb");
    expect(o?.headers.get("content-type")).toBe("model/gltf-binary");
    expect(o?.headers.get("cache-control")).toBe(CACHE_CONTROL.immutable);
    expect(s3.objects.get("catalog/latest.json")?.headers.get("cache-control")).toBe(CACHE_CONTROL.revalidate);
    expect(s3.requests.at(-1)?.headers.get("x-amz-date")).toMatch(/^20261125T120000Z$/);
    expect(store.publicBaseUrl).toBe(CDN);
  });

  it("écrit les marqueurs JSON après tous les autres fichiers, dans l'ordre", async () => {
    const { s3, store } = make();
    await store.write([storeFile("catalog/c1.json", "{}", "immutable"), storeFile("a/lod0.glb", glb("0"), "immutable"), storeFile("catalog/latest.json", "{}", "revalidate"), storeFile("a/lod1.glb", glb("1"), "immutable")], "m", NEVER);
    const order = s3.requests.map((r) => r.path.replace("/terraloom/", ""));
    expect(order.slice(0, 2).sort()).toEqual(["a/lod0.glb", "a/lod1.glb"]);
    expect(order.slice(2)).toEqual(["catalog/c1.json", "catalog/latest.json"]);
  });

  it("un fichier qui échoue empêche l'écriture du marqueur", async () => {
    const { s3, store } = make();
    s3.faults.push(new Response("<Error><Code>AccessDenied</Code><Message>secret interne</Message></Error>", { status: 403 }));
    const error = await store.write([storeFile("a/publication.json", "{}", "immutable"), storeFile("a/lod0.glb", glb("0"), "immutable")], "m", NEVER).catch((e: unknown) => e as Error);
    expect((error as Error).message).toBe("R2 : HTTP 403 AccessDenied (PUT a/lod0.glb)");
    expect(s3.objects.size).toBe(0);
  });

  it("rejoue les pannes passagères ; ne confond pas un bucket absent avec un fichier absent", async () => {
    const { s3, clock, store } = make();
    s3.faults.push(new Response(null, { status: 503 }), new TypeError("fetch failed"));
    await store.write([storeFile("a.json", "{}", "immutable")], "m", NEVER);
    expect(clock.waits).toEqual([2000, 4000]);
    s3.bucket = "autre";
    await expect(store.read("a.json", NEVER)).rejects.toThrow(/HTTP 404 NoSuchBucket/);
    await expect(store.write([storeFile("a.json", "{}", "immutable")], "m", NEVER)).rejects.toThrow(/404/);
    await expect(store.read("../a", NEVER)).rejects.toThrow(/chemin publié refusé/);
    await expect(store.read("a.json", AbortSignal.abort())).rejects.toThrow();
  });
});

// =====================================================================================
// Hugging Face
// =====================================================================================

describe("dépôt Hugging Face", () => {
  const make = () => {
    const hub = createFakeHub();
    const clock = testClock();
    return { hub, clock, store: createHuggingFaceStore({ repo: "terraloom/catalogue", revision: "main", token: HF_TOKEN, clock, fetch: hub.fetch }) };
  };

  it("un write = un commit ; gros fichiers en LFS, le reste en ligne ; le jeton ne va qu'au Hub", async () => {
    const { hub, store } = make();
    const files = [storeFile("assets/a/v1/lod0.glb", glb("zéro"), "immutable"), storeFile("assets/a/v1/thumb_front.png", png(4, 4), "immutable"), storeFile("assets/a/v1/publication.json", '{"a":1}', "immutable")];
    await store.write(files, "assets: 1 reconstruit", NEVER);
    expect(hub.commits).toEqual([{ summary: "assets: 1 reconstruit", paths: files.map((f) => f.path) }]);
    for (const f of files) expect(sha256((await store.read(f.path, NEVER)) as Uint8Array)).toBe(sha256(f.data));
    const put = hub.requests.find((r) => r.method === "PUT");
    expect(put?.url).toBe(`https://lfs.example.test/${sha256(files[0]?.data as Uint8Array)}`);
    expect(put?.headers.has("authorization")).toBe(false);
    expect(put?.headers.get("x-signe")).toBe("1");
    expect(store.publicBaseUrl).toBe("https://huggingface.co/datasets/terraloom/catalogue/resolve/main");
    // Un objet déjà connu du Hub n'est pas renvoyé.
    const before = hub.requests.filter((r) => r.method === "PUT").length;
    await store.write([storeFile("assets/b/v1/lod0.glb", glb("zéro"), "immutable")], "copie", NEVER);
    expect(hub.requests.filter((r) => r.method === "PUT")).toHaveLength(before);
    expect(await store.exists("assets/b/v1/lod0.glb", NEVER)).toBe(true);
    expect(await store.exists("assets/c/v1/lod0.glb", NEVER)).toBe(false);
    await store.write([], "rien", NEVER);
    expect(hub.commits).toHaveLength(2);
  });

  it("une adresse de vérification tierce ne reçoit pas le jeton", async () => {
    const { hub, store } = make();
    const oid = sha256(glb("x"));
    const actions = { upload: { href: "https://tiers.example.test/envoi" }, verify: { href: "https://tiers.example.test/verif", header: { "x-signe": "2" } } };
    hub.faults.push(null, Response.json({ objects: [{ oid, size: 5, actions }] }), new Response(null), Response.json({}), Response.json({}));
    await store.write([storeFile("a.glb", glb("x"), "immutable")], "m", NEVER);
    const third = hub.requests.filter((r) => r.url.startsWith("https://tiers.example.test/"));
    expect(third.map((r) => r.method)).toEqual(["PUT", "POST"]);
    for (const r of third) expect(r.headers.has("authorization")).toBe(false);
    expect(third[1]?.headers.get("x-signe")).toBe("2");
  });

  it("distingue un fichier absent d'un dépôt introuvable, rejoue les pannes, refuse l'inattendu", async () => {
    const { hub, clock, store } = make();
    expect(await store.read("catalog/latest.json", NEVER)).toBeNull();
    const lost = createHuggingFaceStore({ repo: "autre/depot", revision: "main", token: HF_TOKEN, clock, fetch: hub.fetch });
    await expect(lost.read("catalog/latest.json", NEVER)).rejects.toThrow(/HTTP 404/);
    hub.faults.push(new Response(null, { status: 502 }), new TypeError("fetch failed"));
    await store.write([storeFile("a.json", "{}", "immutable")], "m", NEVER);
    expect(clock.waits).toEqual([2000, 4000]);
    await expect(store.write([storeFile("ignore-moi.json", "{}", "immutable")], "m", NEVER)).rejects.toThrow(/gitignore/);
    hub.faults.push(Response.json({ files: [] }));
    await expect(store.write([storeFile("b.json", "{}", "immutable")], "m", NEVER)).rejects.toThrow(/aucun mode d'envoi/);
    hub.faults.push(Response.json({ surprise: true }));
    await expect(store.write([storeFile("b.json", "{}", "immutable")], "m", NEVER)).rejects.toThrow(/réponse inattendue/);
    hub.faults.push(null, Response.json({ objects: [{ oid: sha256(glb("x")), size: 1, actions: { upload: { href: "http://lfs.example.test/x" } } }] }));
    await expect(store.write([storeFile("b.glb", glb("x"), "immutable")], "m", NEVER)).rejects.toThrow(/non sécurisée/);
    hub.faults.push(null, Response.json({ objects: [{ oid: sha256(glb("x")), size: 1, error: { message: "quota" } }] }));
    await expect(store.write([storeFile("b.glb", glb("x"), "immutable")], "m", NEVER)).rejects.toThrow(/objet LFS refusé/);
    const denied = createHuggingFaceStore({ repo: "terraloom/catalogue", revision: "main", token: "hf_mauvais", clock, fetch: hub.fetch });
    const e = await denied.write([storeFile("a.json", "{}", "immutable")], "m", NEVER).catch((x: unknown) => x as Error);
    expect((e as Error).message).toBe("Hugging Face : HTTP 401 (preupload)");
  });
});

// =====================================================================================
// Dossier et répétition
// =====================================================================================

describe("dossier local et répétition", () => {
  it("écrit de façon atomique et relit", async () => {
    const root = join(tmp, "local");
    const store = createLocalStore(root, "");
    expect(await store.read("a/b.json", NEVER)).toBeNull();
    expect(await store.exists("a/b.json", NEVER)).toBe(false);
    await store.write([storeFile("a/b.json", '{"x":1}', "immutable")], "m", NEVER);
    expect(await readJson(store, "a/b.json", NEVER)).toEqual({ x: 1 });
    expect(await store.exists("a/b.json", NEVER)).toBe(true);
    expect(readdirSync(join(root, "a"))).toEqual(["b.json"]);
    await store.write([storeFile("a/c.json", "pas du json", "immutable")], "m", NEVER);
    expect(await readJson(store, "a/c.json", NEVER)).toBeNull();
    await expect(store.read("../secret", NEVER)).rejects.toThrow(/refusé/);
    await expect(store.write([storeFile("x.json", "{}", "immutable")], "m", AbortSignal.abort())).rejects.toThrow();
  });

  it("la répétition lit le vrai dépôt et n'y écrit rien", async () => {
    const real = memoryStore();
    await real.write([storeFile("a.json", "1", "revalidate")], "m", NEVER);
    const dry = createDryRunStore(real);
    await dry.write([storeFile("a.json", "2", "revalidate"), storeFile("b.json", "3", "immutable")], "m", NEVER);
    expect(await readJson(dry, "a.json", NEVER)).toBe(2);
    expect(await dry.exists("b.json", NEVER)).toBe(true);
    expect(real.text("a.json")).toBe("1");
    expect(real.files.has("b.json")).toBe(false);
    expect([...dry.written.keys()]).toEqual(["a.json", "b.json"]);
  });
});

// =====================================================================================
// Réglages
// =====================================================================================

describe("réglages", () => {
  const R2 = {
    TERRALOOM_SUPABASE_URL: `${SUPABASE_URL}/`,
    TERRALOOM_SUPABASE_SERVICE_KEY: SERVICE_KEY,
    TERRALOOM_STORE: "r2",
    TERRALOOM_CDN_BASE_URL: "https://cdn.example.test/terraloom/",
    TERRALOOM_R2_ENDPOINT: "https://compte.r2.cloudflarestorage.com",
    TERRALOOM_R2_BUCKET: "terraloom",
    TERRALOOM_R2_ACCESS_KEY_ID: "AKIDEXEMPLE",
    TERRALOOM_R2_SECRET_ACCESS_KEY: "secret-de-test",
  };

  it("lit R2, Hugging Face et le dossier local", () => {
    const r2 = readSettings(R2);
    expect(r2.supabaseUrl).toBe(SUPABASE_URL);
    expect(r2.store).toEqual({ kind: "r2", endpoint: "https://compte.r2.cloudflarestorage.com", bucket: "terraloom", accessKeyId: "AKIDEXEMPLE", secretAccessKey: "secret-de-test", publicBaseUrl: "https://cdn.example.test/terraloom" });
    const common = { TERRALOOM_SUPABASE_URL: SUPABASE_URL, TERRALOOM_SUPABASE_SERVICE_KEY: `sb_secret_${"Zq7".repeat(8)}` };
    // Les variables vides (non définies dans GitHub Actions) valent absentes.
    const hf = readSettings({ ...common, TERRALOOM_STORE: "huggingface", TERRALOOM_HF_REPO: "terraloom/catalogue", TERRALOOM_HF_TOKEN: HF_TOKEN, TERRALOOM_HF_REVISION: "", TERRALOOM_CDN_BASE_URL: "" });
    expect(hf.store).toEqual({ kind: "huggingface", repo: "terraloom/catalogue", revision: "main", token: HF_TOKEN, publicBaseUrl: "https://huggingface.co/datasets/terraloom/catalogue/resolve/main" });
    const local = readSettings({ ...common, TERRALOOM_STORE: "local", TERRALOOM_PUBLISH_DIR: tmp });
    expect(local.store).toEqual({ kind: "local", dir: tmp, publicBaseUrl: "" });
    const clock = testClock();
    expect([r2, hf, local].map((s) => createStore(s.store, { clock }).kind)).toEqual(["r2", "huggingface", "local"]);
  });

  it("refuse tout réglage absent ou douteux, sans jamais recopier un secret", () => {
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ TERRALOOM_SUPABASE_URL: "" }, /TERRALOOM_SUPABASE_URL absente/],
      [{ TERRALOOM_SUPABASE_URL: "http://exemple.test" }, /TERRALOOM_SUPABASE_URL : .*https/],
      [{ TERRALOOM_SUPABASE_SERVICE_KEY: "" }, /SERVICE_KEY absente/],
      [{ TERRALOOM_SUPABASE_SERVICE_KEY: ANON_KEY }, /clé secrète du projet attendue/],
      [{ TERRALOOM_SUPABASE_SERVICE_KEY: FAKE_AI_KEY }, /clé secrète du projet attendue/],
      [{ TERRALOOM_SUPABASE_SERVICE_KEY: jwt({ role: "authenticated" }) }, /clé secrète/],
      [{ TERRALOOM_STORE: "" }, /TERRALOOM_STORE absente/],
      [{ TERRALOOM_STORE: "ftp" }, /« r2 », « huggingface » ou « local »/],
      [{ TERRALOOM_CDN_BASE_URL: "" }, /TERRALOOM_CDN_BASE_URL absente/],
      [{ TERRALOOM_CDN_BASE_URL: "http://cdn.example.test" }, /https/],
      [{ TERRALOOM_CDN_BASE_URL: "https://u:p@cdn.example.test" }, /identifiants/],
      [{ TERRALOOM_R2_ENDPOINT: "https://compte.r2.cloudflarestorage.com/terraloom" }, /racine https/],
      [{ TERRALOOM_R2_ENDPOINT: "pas une adresse" }, /adresse invalide/],
      [{ TERRALOOM_R2_BUCKET: "Mauvais_Nom" }, /nom de bucket/],
      [{ TERRALOOM_R2_SECRET_ACCESS_KEY: " " }, /R2_SECRET_ACCESS_KEY absente/],
      [{ TERRALOOM_STORE: "huggingface", TERRALOOM_HF_REPO: "sans-barre", TERRALOOM_HF_TOKEN: HF_TOKEN }, /HF_REPO/],
      [{ TERRALOOM_STORE: "huggingface", TERRALOOM_HF_REPO: "a/b", TERRALOOM_HF_REVISION: "../x", TERRALOOM_HF_TOKEN: HF_TOKEN }, /nom de branche/],
      [{ TERRALOOM_STORE: "local" }, /PUBLISH_DIR absente/],
    ];
    for (const [change, pattern] of cases) {
      let error: unknown = null;
      try {
        readSettings({ ...R2, ...change });
      } catch (e) {
        error = e;
      }
      expect(error, JSON.stringify(Object.keys(change))).toBeInstanceOf(PublisherError);
      expect((error as PublisherError).code).toBe("config");
      expect((error as PublisherError).message).toMatch(pattern);
      for (const secret of [SERVICE_KEY, ANON_KEY, FAKE_AI_KEY, HF_TOKEN, "secret-de-test"]) expect((error as Error).message).not.toContain(secret);
    }
    expect(validateServiceKey(` ${SERVICE_KEY} `)).toBe(SERVICE_KEY);
    expect(validateBaseUrl("http://127.0.0.1:8080/x/")).toBe("http://127.0.0.1:8080/x");
  });

  it("ne transmet aucun secret à Blender", () => {
    const env = { ...R2, TERRALOOM_HF_TOKEN: HF_TOKEN, ANTHROPIC_API_KEY: FAKE_AI_KEY, GITHUB_TOKEN: "ghs_x", NODE_OPTIONS: "--require evil", PYTHONPATH: "/evil", PATH: "/usr/bin", Path: "C:\\x", HOME: "/root", SystemRoot: "C:\\Windows", TEMP: "t", LANG: "C.UTF-8" };
    expect(childEnv(env)).toEqual({ PATH: "/usr/bin", Path: "C:\\x", HOME: "/root", SystemRoot: "C:\\Windows", TEMP: "t", LANG: "C.UTF-8" });
    for (const name of Object.values(PUBLISHER_ENV)) expect(childEnv({ [name]: "valeur" })).toEqual({});
  });
});

// =====================================================================================
// Journaux
// =====================================================================================

describe("journaux et résumés", () => {
  it("masque les secrets du Publisher, même ceux dont le nom n'évoque rien", () => {
    const guard = createSecretGuard({ TERRALOOM_SUPABASE_SERVICE_KEY: SERVICE_KEY, TERRALOOM_R2_ACCESS_KEY_ID: "AKIDEXEMPLE0123456789", TERRALOOM_HF_TOKEN: HF_TOKEN }, PUBLISHER_SECRET_NAMES);
    expect(logSafe(`a ${SERVICE_KEY} b AKIDEXEMPLE0123456789 c ${HF_TOKEN}`, guard)).toBe("a [masqué:TERRALOOM_SUPABASE_SERVICE_KEY] b [masqué:TERRALOOM_R2_ACCESS_KEY_ID] c [masqué:TERRALOOM_HF_TOKEN]");
  });

  it("neutralise les commandes du lanceur GitHub et les caractères de contrôle", () => {
    expect(logSafe("titre\n::add-mask::x\r\n##[error]y\u202etest\u2028z", GUARD)).toBe("titre ::add-mask::x # [error]y test z");
    expect(logSafe("  ::set-env name=A::b", GUARD)).toBe("· set-env name=A::b");
    expect(logSafe("x".repeat(700), GUARD)).toHaveLength(600);
    expect(annotation("warning", "100 %\n::error::faux", GUARD)).toBe("::warning title=Publisher::100 %25 ::error::faux");
  });

  it("neutralise le Markdown et le HTML", () => {
    const out = markdownSafe("<img src=x onerror=1> [lien](https://evil.test) | `code` **gras** @personne #12 & ![i](u)", GUARD);
    expect(out).not.toMatch(/[<>|`*[\]()@!]/);
    expect(out).not.toContain("https://");
    expect(out).toContain("&lt;img src=x onerror=1&gt;");
  });
});

// =====================================================================================
// Textures
// =====================================================================================

describe("textures", () => {
  it("lit le type et les dimensions d'un PNG ou d'un JPEG", () => {
    expect(imageInfo(png(2048, 1024))).toEqual({ ext: "png", width: 2048, height: 1024 });
    expect(imageInfo(jpeg(2048, 512))).toEqual({ ext: "jpg", width: 2048, height: 512 });
    expect(imageInfo(new TextEncoder().encode("<html>une page d'erreur</html>"))).toBeNull();
    expect(imageInfo(jpeg(8, 8).subarray(0, 12))).toBeNull();
    expect(imageInfo(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
    expect(imageInfo(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 1, 2]))).toBeNull();
    expect(imageInfo(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 2, 0x12, 0x34]))).toBeNull();
    expect(imageInfo(new Uint8Array(0))).toBeNull();
    const notIhdr = png(4, 4);
    notIhdr[12] = 0;
    expect(imageInfo(notIhdr)).toBeNull();
  });

  const PH = "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/herbe";
  const def: MaterialDef = {
    ...(MOCK_MATERIALS[0] as MaterialDef),
    maps: { baseColor: `${PH}/diff.jpg`, normal: `${PH}/nor.png`, orm: `${PH}/arm.jpg`, height: null, emissive: null },
    resolutionPx: 1024,
    source: { provider: "polyhaven", url: "https://polyhaven.com/a/herbe", license: "CC0-1.0" },
  };
  const server = (files: Record<string, Uint8Array | number>): FetchLike & { urls: string[] } => {
    const urls: string[] = [];
    const f: FetchLike = async (input) => {
      const url = String(input);
      urls.push(url);
      const hit = files[url.slice(url.lastIndexOf("/") + 1)];
      return typeof hit === "number" || hit === undefined ? new Response(null, { status: hit ?? 404 }) : new Response(new Uint8Array(hit));
    };
    return Object.assign(f, { urls });
  };

  it("recopie chaque carte sous un nom qui porte son empreinte", async () => {
    const store = memoryStore();
    const base = jpeg(2048, 2048);
    const r = await mirrorMaterial(def, 3, { store, clock: testClock(), fetch: server({ "diff.jpg": base, "nor.png": png(2048, 2048), "arm.jpg": jpeg(1024, 1024) }) }, NEVER);
    expect(r.problems).toEqual([]);
    expect(r.mirrored).toMatchObject({ complete: true, resolutionPx: 2048, sourceSha256: materialSourceSha256(def) });
    expect(r.mirrored.maps.baseColor).toBe(`materials/ground.grass.meadow/v3/baseColor.${sha256(base).slice(0, 16)}.jpg`);
    expect(r.mirrored.maps.normal).toMatch(/\/v3\/normal\.[0-9a-f]{16}\.png$/);
    expect(r.mirrored.maps.height).toBeNull();
    expect(r.files.map((f) => f.cache)).toEqual(["immutable", "immutable", "immutable"]);
  });

  it("garde l'adresse d'origine d'une carte qui résiste, et le dit", async () => {
    const clock = testClock();
    const r = await mirrorMaterial(def, 1, { store: memoryStore(), clock, fetch: server({ "diff.jpg": jpeg(16, 16), "nor.png": new TextEncoder().encode("<html>"), "arm.jpg": 500 }) }, NEVER);
    expect(r.mirrored.complete).toBe(false);
    expect(r.mirrored.maps.normal).toBe(def.maps.normal);
    expect(r.mirrored.maps.orm).toBe(def.maps.orm);
    expect(r.problems).toEqual(["normal : ni PNG ni JPEG", "orm : dl.polyhaven.org : HTTP 500"]);
    expect(clock.waits).toEqual([2000, 4000]);
    const huge = await mirrorMaterial({ ...def, maps: { ...def.maps, normal: null, orm: null } }, 1, { store: memoryStore(), clock, fetch: server({ "diff.jpg": jpeg(16384, 16) }) }, NEVER);
    expect(huge.problems[0]).toMatch(/16384 × 16 px/);
  });

  it("ne contacte jamais un hôte non autorisé et refuse les redirections", async () => {
    const fetchSpy = server({});
    const deps = { store: memoryStore(), clock: testClock(), fetch: fetchSpy };
    for (const url of ["http://dl.polyhaven.org/a.jpg", "https://dl.polyhaven.org.evil.test/a.jpg", "https://u:p@dl.polyhaven.org/a.jpg", "https://169.254.169.254/latest", "https://dl.polyhaven.org:8443/a.jpg"]) {
      await expect(downloadTexture(url, deps, NEVER)).rejects.toThrow(/hôte non autorisé/);
    }
    expect(fetchSpy.urls).toEqual([]);
    let init: RequestInit | undefined;
    await downloadTexture(`${PH}/a.jpg`, { ...deps, fetch: async (_u, i) => ((init = i), new Response("x")) }, NEVER);
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
  });

  it("interrompt un téléchargement trop gros sans le lire jusqu'au bout", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(1 << 20));
      },
    });
    await expect(downloadTexture(`${PH}/a.jpg`, { store: memoryStore(), clock: testClock(), fetch: async () => new Response(endless) }, NEVER)).rejects.toThrow(/plus de 20971520 octets/);
    expect(pulled).toBeLessThan(30);
  });

  it("n'accepte une adresse relative que pour un fichier publié de CE matériau", async () => {
    const store = memoryStore();
    await store.write([storeFile("materials/ground.grass.meadow/v1/baseColor.aa.png", png(4, 4), "immutable"), storeFile("assets/x/v1/thumb.png", png(4, 4), "immutable")], "m", NEVER);
    const rel: MaterialDef = { ...def, maps: { baseColor: "materials/ground.grass.meadow/v1/baseColor.aa.png", normal: "assets/x/v1/thumb.png", orm: "materials/ground.grass.meadow/../../../etc", height: "materials/ground.grass.meadow/v1/absent.png", emissive: null } };
    const r = await mirrorMaterial(rel, 1, { store, clock: testClock(), fetch: server({}) }, NEVER);
    expect(r.mirrored.maps).toEqual({ baseColor: "materials/ground.grass.meadow/v1/baseColor.aa.png", normal: null, orm: null, height: null, emissive: null });
    expect(r.problems).toHaveLength(3);
  });
});

it("aucune écriture hors du dossier temporaire", () => {
  expect(existsSync(join(tmp, "..", "secret"))).toBe(false);
  expect(readFileSync(join(tmp, "local", "a", "b.json"), "utf8")).toBe('{"x":1}');
});
