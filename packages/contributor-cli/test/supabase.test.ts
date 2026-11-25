/**
 * C15 — accès à Supabase : classification des erreurs, contrôle des réponses des RPC, et le VRAI
 * client supabase-js branché sur un faux `fetch` (URL, en-têtes, corps, session, rafraîchissement).
 */
import { describe, expect, it } from "vitest";
import { MOCK_CATALOG_ITEMS, MOCK_PROFILES, MOCK_QUEUE_STATS, MOCK_SUBMISSIONS, MOCK_TASK_TYPES, MOCK_TASKS, mockUuid } from "@terraloom/contracts/mocks";
import { TaskRowSchema } from "@terraloom/contracts";
import { createFileSessionStorage } from "../src/config";
import { BackendError, MAX_ARTIFACT_BYTES, classifyError, createBackend, createTaskApi, fetchWithTimeout, isSafeArtifactPath } from "../src/supabase";
import type { RpcClient, RpcResult } from "../src/supabase";
import { ANON_KEY, memoryFs } from "./helpers";

const URL_ = "https://abcdefghijklmnop.supabase.co";
const STORAGE_KEY = "sb-abcdefghijklmnop-auth-token";
const UID = mockUuid(105);
const leasedTask = { ...MOCK_TASKS[0], status: "leased", attempts: 1, lease_owner: UID, lease_expires_at: "2026-11-22T08:30:00.123456+00:00", updated_at: "2026-11-22T08:00:00.123456+00:00" };

describe("classification des erreurs PostgREST / Postgres", () => {
  const cases: Array<[string, { code?: string; message: string }, number | undefined, BackendError["kind"], boolean]> = [
    ["échec réseau (supabase-js)", { code: "", message: "TypeError: fetch failed" }, 0, "network", true],
    ["délai dépassé", { code: "", message: "AbortError: This operation was aborted" }, undefined, "network", true],
    ["anonyme refusé", { code: "42501", message: "permission denied for function claim_task" }, 401, "auth", false],
    ["authentification requise (SQL)", { code: "28000", message: "authentification requise" }, 400, "auth", false],
    ["JWT expiré", { code: "PGRST303", message: "JWT expired" }, 401, "auth", false],
    ["profil introuvable", { code: "P0002", message: "profil introuvable" }, 404, "profile_missing", false],
    ["aucun bail", { code: "P0002", message: "aucun bail actif sur cette tâche" }, 404, "no_lease", false],
    ["trop de baux", { code: "P0001", message: "trop de tâches en cours : terminez ou relâchez-en une" }, 400, "too_many_leases", false],
    ["quota", { code: "P0001", message: "quota quotidien atteint" }, 400, "daily_quota", false],
    ["porte G0", { code: "22023", message: "result.item doit être un objet avec un id (slug) et un title" }, 400, "invalid_result", false],
    ["schéma absent", { code: "PGRST202", message: "Could not find the function public.claim_task" }, 404, "protocol", false],
    ["sérialisation", { code: "40001", message: "could not serialize access" }, 409, "server_busy", true],
    ["503", { code: "", message: "Service Unavailable" }, 503, "server_busy", true],
    ["429", { code: "", message: "Too Many Requests" }, 429, "server_busy", true],
    ["autre", { code: "XX000", message: "internal" }, 400, "server", false],
  ];
  for (const [label, error, status, kind, retryable] of cases) {
    it(label, () => {
      const e = classifyError(error, status);
      expect(e).toBeInstanceOf(BackendError);
      expect(e.kind).toBe(kind);
      expect(e.retryable).toBe(retryable);
    });
  }
});

function scripted(...results: Array<RpcResult | Error>): RpcClient & { calls: Array<{ fn: string; args: unknown }> } {
  const calls: Array<{ fn: string; args: unknown }> = [];
  return {
    calls,
    async rpc(fn, args) {
      calls.push({ fn, args });
      const r = results.shift();
      if (r instanceof Error) throw r;
      return r ?? { data: null, error: null, status: 200 };
    },
  };
}

describe("createTaskApi : contrôle des réponses", () => {
  it("claim : aucune ligne -> null ; une ligne conforme -> TaskRow", async () => {
    expect(await createTaskApi(scripted({ data: [], error: null })).claim(["llm"], null)).toBeNull();
    expect(await createTaskApi(scripted({ data: null, error: null })).claim(["llm"], null)).toBeNull();
    const client = scripted({ data: [leasedTask], error: null });
    const task = await createTaskApi(client).claim(["llm", "blender"], ["asset.create"]);
    expect(TaskRowSchema.parse(task)).toEqual(task);
    expect(client.calls).toEqual([{ fn: "claim_task", args: { p_capabilities: ["llm", "blender"], p_type_ids: ["asset.create"] } }]);
  });

  it("claim : réponse non conforme -> « protocol », avec l'id si lisible", async () => {
    const twoRows = createTaskApi(scripted({ data: [leasedTask, leasedTask], error: null }));
    await expect(twoRows.claim(["llm"], null)).rejects.toMatchObject({ kind: "protocol" });
    const broken = createTaskApi(scripted({ data: [{ id: mockUuid(7), status: "leased" }], error: null }));
    await expect(broken.claim(["llm"], null)).rejects.toMatchObject({ kind: "protocol", details: { taskId: mockUuid(7) } });
    const notLeased = createTaskApi(scripted({ data: [{ ...leasedTask, status: "queued" }], error: null }));
    await expect(notLeased.claim(["llm"], null)).rejects.toMatchObject({ kind: "protocol", details: { taskId: leasedTask.id } });
  });

  it("heartbeat, release, submit", async () => {
    const api = createTaskApi(
      scripted(
        { data: "2026-11-22T08:45:00.5+00:00", error: null },
        { data: "demain", error: null },
        { data: null, error: null },
        { data: mockUuid(77), error: null },
        { data: 42, error: null },
      ),
    );
    expect(await api.heartbeat(leasedTask.id)).toBe("2026-11-22T08:45:00.5+00:00");
    await expect(api.heartbeat(leasedTask.id)).rejects.toMatchObject({ kind: "protocol" });
    await expect(api.release(leasedTask.id)).resolves.toBeUndefined();
    const args = { p_task_id: leasedTask.id, p_result: { verdict: "accept" }, p_artifacts: [], p_client_report: null, p_model_info: null };
    expect(await api.submit(args)).toBe(mockUuid(77));
    await expect(api.submit(args)).rejects.toMatchObject({ kind: "protocol" });
  });

  it("un client qui lève devient une erreur réseau réessayable", async () => {
    const api = createTaskApi(scripted(new TypeError("fetch failed")));
    await expect(api.release(leasedTask.id)).rejects.toMatchObject({ kind: "network", retryable: true });
  });
});

// =====================================================================================
// Vrai supabase-js, faux fetch
// =====================================================================================

interface Seen {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

type Route = (req: Seen) => Response | Promise<Response>;

function fakeFetch(route: Route): typeof fetch & { seen: Seen[] } {
  const seen: Seen[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    const raw = typeof init?.body === "string" ? init.body : undefined;
    const req: Seen = { method: init?.method ?? "GET", url, headers, body: raw ? JSON.parse(raw) : undefined };
    seen.push(req);
    return route(req);
  }) as typeof fetch & { seen: Seen[] };
  f.seen = seen;
  return f;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

const user = { id: UID, aud: "authenticated", role: "authenticated", email: "contrib@example.org", app_metadata: {}, user_metadata: {}, created_at: "2026-11-01T00:00:00Z" };
const session = (accessToken: string, expiresAt: number) => ({
  access_token: accessToken,
  refresh_token: `refresh-${accessToken}`,
  token_type: "bearer",
  expires_in: 3600,
  expires_at: expiresAt,
  user,
});

function backendWith(route: Route, preset?: object) {
  const fs = memoryFs();
  const storage = createFileSessionStorage(fs, "/session.json");
  if (preset) storage.setItem(STORAGE_KEY, JSON.stringify(preset));
  const fetch = fakeFetch(route);
  const backend = createBackend({ supabaseUrl: URL_, supabaseAnonKey: ANON_KEY }, { storage, fetch });
  return { backend, fetch, fs, storage };
}

const future = () => Math.floor(Date.now() / 1000) + 3600;

describe("client réel supabase-js sur faux fetch", () => {
  it("claim_task : POST /rest/v1/rpc/claim_task avec la clé publique et le jeton de session", async () => {
    const { backend, fetch } = backendWith((req) => (req.url.pathname === "/rest/v1/rpc/claim_task" ? json(200, [leasedTask]) : json(404, {})), session("jeton-A", future()));
    const task = await backend.tasks.claim(["llm", "vision"], ["asset.create"]);
    expect(task?.id).toBe(leasedTask.id);
    const req = fetch.seen.find((r) => r.url.pathname === "/rest/v1/rpc/claim_task") as Seen;
    expect(req.method).toBe("POST");
    expect(req.url.origin).toBe(URL_);
    expect(req.body).toEqual({ p_capabilities: ["llm", "vision"], p_type_ids: ["asset.create"] });
    expect(req.headers.get("apikey")).toBe(ANON_KEY);
    expect(req.headers.get("authorization")).toBe("Bearer jeton-A");
    expect(req.headers.get("x-client-info")).toContain("terraloom-contributor-cli");
  });

  it("les erreurs SQL arrivent typées ; un fetch qui échoue devient « network »", async () => {
    const quota = backendWith(() => json(400, { code: "P0001", message: "quota quotidien atteint", details: null, hint: null }), session("t", future()));
    await expect(quota.backend.tasks.claim(["llm"], null)).rejects.toMatchObject({ kind: "daily_quota" });
    const down = backendWith(() => Promise.reject(new TypeError("fetch failed")), session("t", future()));
    await expect(down.backend.tasks.heartbeat(leasedTask.id)).rejects.toMatchObject({ kind: "network", retryable: true });
  });

  it("sans session : la requête part avec la clé publique et le refus est « auth »", async () => {
    const { backend, fetch } = backendWith(() => json(401, { code: "42501", message: "permission denied for function claim_task" }));
    await expect(backend.tasks.claim(["llm"], null)).rejects.toMatchObject({ kind: "auth" });
    expect(fetch.seen.at(-1)?.headers.get("authorization")).toBe(`Bearer ${ANON_KEY}`);
    expect(await backend.account.currentUser()).toBeNull();
  });

  it("session expirée : rafraîchie avant la requête, et la nouvelle session est persistée", async () => {
    const { backend, fetch, storage } = backendWith((req) => {
      if (req.url.pathname === "/auth/v1/token") return json(200, session("jeton-B", future()));
      if (req.url.pathname === "/rest/v1/rpc/release_task") return json(200, null);
      return json(404, {});
    }, session("jeton-A", Math.floor(Date.now() / 1000) - 60));
    await backend.tasks.release(leasedTask.id);
    const refresh = fetch.seen.find((r) => r.url.pathname === "/auth/v1/token") as Seen;
    expect(refresh.url.searchParams.get("grant_type")).toBe("refresh_token");
    expect(refresh.body).toEqual({ refresh_token: "refresh-jeton-A" });
    expect(fetch.seen.find((r) => r.url.pathname === "/rest/v1/rpc/release_task")?.headers.get("authorization")).toBe("Bearer jeton-B");
    expect(JSON.parse(storage.getItem(STORAGE_KEY) as string).access_token).toBe("jeton-B");
  });

  it("lectures de status/doctor : utilisateur, profil, baux, soumissions, file, types", async () => {
    const profile = MOCK_PROFILES[4];
    const { backend, fetch } = backendWith((req) => {
      const p = req.url.pathname;
      if (p === "/auth/v1/user") return json(200, user);
      if (p === "/rest/v1/profiles") return json(200, [profile]);
      if (p === "/rest/v1/tasks") return json(200, [leasedTask]);
      if (p === "/rest/v1/submissions") return new Response(null, { status: 200, headers: { "Content-Range": "*/7" } });
      if (p === "/rest/v1/queue_stats") return json(200, [MOCK_QUEUE_STATS]);
      if (p === "/rest/v1/task_types") return json(200, [...MOCK_TASK_TYPES, { ...MOCK_TASK_TYPES[0], id: "asset.mystery" }]);
      if (p === "/auth/v1/health") return json(200, { name: "GoTrue" });
      return json(404, {});
    }, session("jeton-A", future()));
    expect(await backend.account.currentUser()).toEqual({ id: UID, email: "contrib@example.org" });
    expect(await backend.account.profile(UID)).toEqual(profile);
    expect(fetch.seen.find((r) => r.url.pathname === "/rest/v1/profiles")?.url.searchParams.get("id")).toBe(`eq.${UID}`);
    expect((await backend.account.myLeases(UID)).map((t) => t.id)).toEqual([leasedTask.id]);
    const leases = fetch.seen.find((r) => r.url.pathname === "/rest/v1/tasks") as Seen;
    expect(leases.url.searchParams.get("status")).toBe("eq.leased");
    expect(leases.url.searchParams.get("lease_owner")).toBe(`eq.${UID}`);
    expect(await backend.account.submissionsSince(UID, "2026-11-21T08:00:00.000Z")).toBe(7);
    const subs = fetch.seen.find((r) => r.url.pathname === "/rest/v1/submissions") as Seen;
    expect(subs.method).toBe("HEAD");
    expect(subs.url.searchParams.get("created_at")).toBe("gte.2026-11-21T08:00:00.000Z");
    expect(await backend.account.queueStats()).toEqual(MOCK_QUEUE_STATS);
    const typesReport = await backend.account.taskTypes();
    expect(typesReport.known).toHaveLength(MOCK_TASK_TYPES.length);
    expect(typesReport.unknownIds).toEqual(["asset.mystery"]);
    expect(await backend.health()).toEqual({ ok: true, status: 200, detail: "Supabase Auth répond" });
    expect(fetch.seen.find((r) => r.url.pathname === "/auth/v1/health")?.headers.get("apikey")).toBe(ANON_KEY);
  });

  it("une ligne de profil non conforme est une erreur « protocol »", async () => {
    const { backend } = backendWith(() => json(200, [{ id: UID, handle: "x" }]), session("t", future()));
    await expect(backend.account.profile(UID)).rejects.toMatchObject({ kind: "protocol" });
  });

  it("health : panne réseau signalée sans lever", async () => {
    const { backend } = backendWith(() => Promise.reject(new TypeError("fetch failed")));
    expect(await backend.health()).toMatchObject({ ok: false, status: 0 });
  });

  it("déconnexion : efface la session locale même si le serveur la refuse", async () => {
    const { backend, storage } = backendWith((req) => (req.url.pathname === "/auth/v1/logout" ? json(401, { code: "session_not_found", msg: "Session not found" }) : json(404, {})), session("t", future()));
    await backend.account.signOut();
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("fetchWithTimeout interrompt une requête bloquée", async () => {
    const hang: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    const timed = fetchWithTimeout(hang, 30);
    await expect(timed("https://x.test")).rejects.toThrow(/abort/i);
    const { backend } = (() => {
      const storage = createFileSessionStorage(memoryFs(), "/s.json");
      storage.setItem(STORAGE_KEY, JSON.stringify(session("t", future())));
      return { backend: createBackend({ supabaseUrl: URL_, supabaseAnonKey: ANON_KEY }, { storage, fetch: hang, timeoutMs: 30 }) };
    })();
    await expect(backend.tasks.release(leasedTask.id)).rejects.toMatchObject({ kind: "network" });
  });
});

describe("contenu et transit des artefacts (C17), vrai supabase-js sur faux fetch", () => {
  const auth = () => session("jeton-A", future());

  it("soumission et tâche par identifiant ; absente -> null ; non conforme -> protocol", async () => {
    const { backend, fetch } = backendWith((req) => {
      if (req.url.pathname === "/rest/v1/submissions") return json(200, req.url.searchParams.get("id") === `eq.${mockUuid(201)}` ? [MOCK_SUBMISSIONS[0]] : []);
      if (req.url.pathname === "/rest/v1/tasks") return json(200, [{ id: mockUuid(3) }]);
      return json(404, {});
    }, auth());
    expect(await backend.content.submission(mockUuid(201))).toEqual(MOCK_SUBMISSIONS[0]);
    expect(await backend.content.submission(mockUuid(999))).toBeNull();
    await expect(backend.content.task(mockUuid(3))).rejects.toMatchObject({ kind: "protocol" });
    expect(fetch.seen.every((r) => r.method === "GET")).toBe(true);
  });

  it("index du catalogue : léger, sans déprécié, paginé jusqu'au bout", async () => {
    const rows = Array.from({ length: 2300 }, (_, i) => ({ kind: "asset", slug: `a${i}`, version: 1, status: "published", title: "T", category: "prop", tags: [], biomes: [] }));
    const { backend, fetch } = backendWith((req) => {
      const from = Number(req.url.searchParams.get("offset") ?? "0");
      const limit = Number(req.url.searchParams.get("limit"));
      return json(200, rows.slice(from, from + limit));
    }, auth());
    expect(await backend.content.catalogIndex(["asset", "material"])).toEqual(rows);
    expect(fetch.seen).toHaveLength(3);
    const q = (fetch.seen[0] as Seen).url.searchParams;
    expect(q.get("select")).not.toContain("data");
    expect(q.get("kind")).toBe("in.(asset,material)");
    expect(q.get("status")).toBe("neq.deprecated");
    expect(q.get("order")).toBe("kind.asc,slug.asc,version.asc");
    expect(await backend.content.catalogIndex([])).toEqual([]);
    expect(fetch.seen).toHaveLength(3);
  });

  it("entrées complètes : identifiants dédoublonnés, par lots de 50", async () => {
    const { backend, fetch } = backendWith(() => json(200, [MOCK_CATALOG_ITEMS[0]]), auth());
    const slugs = Array.from({ length: 120 }, (_, i) => `asset.n${i}`);
    expect(await backend.content.catalogItems("asset", [...slugs, ...slugs])).toHaveLength(3);
    expect(fetch.seen).toHaveLength(3);
    expect((fetch.seen[0] as Seen).url.searchParams.get("kind")).toBe("eq.asset");
    expect(await backend.content.catalogItems("asset", [])).toEqual([]);
    const bad = backendWith(() => json(200, [{ oups: 1 }]), auth());
    await expect(bad.backend.content.catalogItems("asset", ["a.b"])).rejects.toMatchObject({ kind: "protocol" });
  });

  it("dépôt, lecture et retrait dans le bucket staging, avec le jeton de session", async () => {
    const path = `${UID}/${mockUuid(7)}/lod0.glb`;
    const { backend, fetch } = backendWith((req) => {
      if (req.method === "POST") return json(200, { Id: mockUuid(1), Key: `staging/${path}` });
      if (req.method === "GET") return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Type": "model/gltf-binary" } });
      return json(200, []);
    }, auth());
    await backend.storage.upload(path, new Uint8Array([1, 2, 3]), "model/gltf-binary");
    expect(await backend.storage.download(path)).toEqual(new Uint8Array([1, 2, 3]));
    await backend.storage.remove([path]);
    expect(fetch.seen.map((r) => `${r.method} ${r.url.pathname}`)).toEqual([`POST /storage/v1/object/staging/${path}`, `GET /storage/v1/object/staging/${path}`, "DELETE /storage/v1/object/staging"]);
    for (const r of fetch.seen) expect(r.headers.get("authorization")).toBe("Bearer jeton-A");
    expect((fetch.seen[0] as Seen).headers.get("x-upsert")).toBe("false");
    expect((fetch.seen[2] as Seen).body).toEqual({ prefixes: [path] });
    await backend.storage.remove([]);
    expect(fetch.seen).toHaveLength(3);
  });

  it("erreurs du stockage typées ; fichier absent -> null", async () => {
    const path = `${UID}/x/lod0.glb`;
    const answer = (status: number, body: unknown) => backendWith(() => json(status, body), auth()).backend.storage;
    expect(await answer(400, { statusCode: "404", error: "not_found", message: "Object not found" }).download(path)).toBeNull();
    const data = new Uint8Array([1]);
    await expect(answer(400, { statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy" }).upload(path, data, "image/png")).rejects.toMatchObject({ kind: "auth" });
    await expect(answer(400, { statusCode: "409", error: "Duplicate", message: "The resource already exists" }).upload(path, data, "image/png")).rejects.toMatchObject({ kind: "server", retryable: false });
    await expect(answer(503, { message: "indisponible" }).upload(path, data, "image/png")).rejects.toMatchObject({ kind: "server_busy", retryable: true });
    const down = backendWith(() => Promise.reject(new TypeError("fetch failed")), auth()).backend.storage;
    await expect(down.download(path)).rejects.toMatchObject({ kind: "network", retryable: true });
    await expect(down.remove([path])).rejects.toMatchObject({ kind: "network" });
  });

  it("un fichier a un délai plus long qu'une requête JSON", async () => {
    const slow: typeof fetch = (_input, init) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve(json(200, { Id: mockUuid(1), Key: "staging/a/b" })), 120);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    const storage = createFileSessionStorage(memoryFs(), "/s.json");
    storage.setItem(STORAGE_KEY, JSON.stringify(auth()));
    const backend = createBackend({ supabaseUrl: URL_, supabaseAnonKey: ANON_KEY }, { storage, fetch: slow, timeoutMs: 40 });
    await backend.storage.upload("a/b", new Uint8Array([1]), "image/png");
    await expect(backend.content.submission(mockUuid(1))).rejects.toMatchObject({ kind: "network" });
  });

  it("chemins et tailles contrôlés avant tout envoi", async () => {
    const { backend, fetch } = backendWith(() => json(200, {}), auth());
    for (const bad of ["", "x", "/a/b", "a//b", "a/../b", "a/b/..", "a/.b", "a\\b/c", "a/b?c", "a/é", `a/${"b".repeat(600)}`]) {
      expect(isSafeArtifactPath(bad), bad).toBe(false);
      await expect(backend.storage.download(bad)).rejects.toMatchObject({ kind: "protocol" });
      await expect(backend.storage.upload(bad, new Uint8Array([1]), "image/png")).rejects.toMatchObject({ kind: "protocol" });
    }
    expect(isSafeArtifactPath(`${UID}/${mockUuid(1)}/thumb_three_quarter.png`)).toBe(true);
    await expect(backend.storage.upload("a/b", new Uint8Array(0), "image/png")).rejects.toMatchObject({ kind: "server" });
    await expect(backend.storage.upload("a/b", new Uint8Array(MAX_ARTIFACT_BYTES + 1), "image/png")).rejects.toMatchObject({ kind: "server" });
    await expect(backend.storage.remove(["a/b", "../c"])).rejects.toMatchObject({ kind: "protocol" });
    expect(fetch.seen).toHaveLength(0);
  });
});
