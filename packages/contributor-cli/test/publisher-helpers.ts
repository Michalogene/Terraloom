/**
 * Bancs d'essai du Publisher (C18), sans réseau :
 *  - `createSupabaseEmulator` : le VRAI `supabase/schema.sql` dans PGlite, derrière un petit PostgREST
 *    et un petit Storage que le vrai supabase-js interroge par son `fetch` (rôle `service_role`) ;
 *  - `createFakeS3`, `createFakeHub` : dépôts R2 et Hugging Face qui contrôlent ce qu'ils reçoivent ;
 *  - `fakeBuilder` : reconstruction simulée, cohérente avec le contrat (GLB, manifeste, empreintes).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { AssetManifestSchema, AssetValidationReportSchema } from "@terraloom/contracts";
import type { AssetManifest, AssetRecipe, AssetValidationReport, TaskTypeId } from "@terraloom/contracts";
import { MOCK_GENERATORS } from "@terraloom/contracts/mocks";
import type { AssetDescriptor, RecipeRunResult } from "@terraloom/blender-sdk";
import type { BuiltAsset } from "../src/executors";
import { createSecretGuard } from "../src/secrets";
import type { FetchLike } from "../src/supabase";
import type { Clock } from "../src/loop";
import type { TrustedBuilder } from "../src/publisher/build";
import { createPublisherClient, createPublisherDb } from "../src/publisher/db";
import type { PublisherDb } from "../src/publisher/db";
import type { PublishStore, StoreFile } from "../src/publisher/store";
import { checkStorePath, splitMarkers } from "../src/publisher/store";
import { jwt } from "./helpers";

export const SUPABASE_URL = "https://abcdefghijklmnop.supabase.co";
/** Clé secrète factice (signature bidon). */
export const SERVICE_KEY = jwt({ iss: "supabase", ref: "abcdefghijklmnop", role: "service_role", iat: 1_700_000_000, exp: 2_000_000_000 });
export const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
export const GUARD = createSecretGuard({});
export const NEVER = new AbortController().signal;

export interface TestClock extends Clock {
  set(iso: string): void;
  advance(ms: number): void;
  waits: number[];
}

export function testClock(iso = "2026-11-25T12:00:00.000Z"): TestClock {
  let t = Date.parse(iso);
  const waits: number[] = [];
  return {
    waits,
    now: () => t,
    set: (x) => void (t = Date.parse(x)),
    advance: (ms) => void (t += ms),
    async sleep(ms) {
      waits.push(ms);
      t += ms;
    },
  };
}

// =====================================================================================
// Supabase
// =====================================================================================

const schemaSql = readFileSync(fileURLToPath(new URL("../../../supabase/schema.sql", import.meta.url)), "utf8");

export interface StoredObject {
  bytes: number;
  createdAt: string;
}

export interface SupabaseEmulator {
  pg: PGlite;
  fetch: FetchLike;
  db: PublisherDb;
  objects: Map<string, StoredObject>;
  /** « GET catalog_items », « DELETE storage »… */
  requests: string[];
  /** Pannes injectées : renvoie une réponse (ou une erreur) à la place du serveur. */
  intercept: ((method: string, path: string) => Response | Error | null) | null;
  sql<T = Record<string, unknown>>(query: string, params?: unknown[]): Promise<T[]>;
  /** Exécute une RPC au nom d'un contributeur. */
  as<T = Record<string, unknown>>(uid: string, query: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const ident = (name: string) => {
  if (!IDENT.test(name)) throw new Error(`identifiant inattendu : ${name}`);
  return `"${name}"`;
};

/** Conditions PostgREST (« id=in.(a,b) », « status=eq.x »…) traduites en SQL paramétré. */
function whereOf(params: URLSearchParams, values: unknown[]): string {
  const clauses: string[] = [];
  for (const [key, raw] of params) {
    if (["select", "order", "limit", "offset", "columns"].includes(key)) continue;
    const col = ident(key);
    const dot = raw.indexOf(".");
    const op = raw.slice(0, dot);
    const value = raw.slice(dot + 1);
    const push = (v: unknown) => {
      values.push(v);
      return `$${values.length}`;
    };
    switch (op) {
      case "eq":
        clauses.push(`${col}::text = ${push(value)}`);
        break;
      case "neq":
        clauses.push(`${col}::text <> ${push(value)}`);
        break;
      case "in":
        clauses.push(`${col}::text = any(${push(value.slice(1, -1).split(",").map((x) => x.replace(/^"|"$/g, "")))}::text[])`);
        break;
      case "lt":
        clauses.push(`${col} < ${push(value)}`);
        break;
      case "gt":
        clauses.push(`${col} > ${push(value)}`);
        break;
      case "gte":
        clauses.push(`${col} >= ${push(value)}`);
        break;
      case "is":
        if (value !== "null") throw new Error(`is.${value} non géré`);
        clauses.push(`${col} is null`);
        break;
      default:
        throw new Error(`opérateur PostgREST non géré : ${raw}`);
    }
  }
  return clauses.length ? `where ${clauses.join(" and ")}` : "";
}

const columnsOf = (select: string | null) => (!select || select === "*" ? "*" : select.split(",").map(ident).join(", "));

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/**
 * `grants` : privilèges de `service_role`. « supabase » = tous, comme les pose un projet Supabase ;
 * « schema » = ceux de schema.sql seulement ; « none » = aucun (schéma d'avant les privilèges du Publisher).
 */
export async function createSupabaseEmulator(options: { grants?: "supabase" | "schema" | "none"; clock?: Clock } = {}): Promise<SupabaseEmulator> {
  const pg = new PGlite({ extensions: { pg_trgm } });
  await pg.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated, service_role;
  `);
  await pg.exec(schemaSql);
  const grants = options.grants ?? "supabase";
  if (grants === "supabase") await pg.exec("grant all on all tables in schema public to service_role;");
  if (grants === "none") await pg.exec("revoke all on all tables in schema public from service_role; revoke all on all functions in schema public from service_role; revoke usage on schema public from service_role;");

  const objects = new Map<string, StoredObject>();
  const requests: string[] = [];
  let lock: Promise<unknown> = Promise.resolve();
  /** PGlite n'a qu'une connexion : les requêtes se suivent, chacune sous son rôle. */
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const run = lock.then(work, work);
    lock = run.catch(() => undefined);
    return run;
  };
  const asService = <T>(work: () => Promise<T>) =>
    exclusive(async () => {
      await pg.exec("set role service_role");
      try {
        return await work();
      } finally {
        await pg.exec("reset role");
      }
    });

  async function rest(method: string, url: URL, body: string): Promise<Response> {
    const target = url.pathname.slice("/rest/v1/".length);
    if (target.startsWith("rpc/")) {
      const fn = ident(target.slice("rpc/".length));
      try {
        return await asService(async () => {
          await pg.query(`select public.${fn}()`);
          return json(200, null);
        });
      } catch (e) {
        const code = (e as { code?: string }).code ?? "XX000";
        return json(code === "42501" ? 403 : 400, { code, message: (e as Error).message, details: null, hint: null });
      }
    }
    const table = ident(target);
    const p = url.searchParams;
    const values: unknown[] = [];
    try {
      return await asService(async () => {
        if (method === "GET") {
          const where = whereOf(p, values);
          const order = p.get("order");
          const orderSql = order ? `order by ${order.split(",").map((o) => `${ident(o.split(".")[0] as string)} ${o.includes(".desc") ? "desc" : "asc"}`).join(", ")}` : "";
          // Plafond de lignes de PostgREST sur Supabase.
          const limit = Math.min(Number(p.get("limit") ?? 1000), 1000);
          const r = await pg.query<{ j: unknown }>(`select to_jsonb(t) as j from (select ${columnsOf(p.get("select"))} from public.${table} ${where} ${orderSql} limit ${limit}) t`, values);
          return json(200, r.rows.map((x) => x.j));
        }
        if (method === "PATCH") {
          const patch = JSON.parse(body) as Record<string, unknown>;
          values.push(JSON.stringify(patch));
          const set = Object.keys(patch).map((k) => `${ident(k)} = (select r.${ident(k)} from jsonb_populate_record(null::public.${table}, $1::jsonb) r)`).join(", ");
          const r = await pg.query(`update public.${table} set ${set} ${whereOf(p, values)} returning ${columnsOf(p.get("select"))}`, values);
          return json(200, r.rows);
        }
        if (method === "DELETE") {
          const r = await pg.query(`delete from public.${table} ${whereOf(p, values)} returning ${columnsOf(p.get("select"))}`, values);
          return json(200, r.rows);
        }
        return json(405, { message: "méthode" });
      });
    } catch (e) {
      const code = (e as { code?: string }).code ?? "XX000";
      return json(code === "42501" ? 403 : 400, { code, message: (e as Error).message, details: null, hint: null });
    }
  }

  function storage(method: string, url: URL, body: string): Response {
    if (method === "POST" && url.pathname === "/storage/v1/object/list/staging") {
      const q = JSON.parse(body) as { prefix: string; limit: number; offset: number };
      const prefix = q.prefix === "" ? "" : `${q.prefix}/`;
      const entries = new Map<string, unknown>();
      for (const [path, o] of objects) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        const name = rest.split("/")[0] as string;
        if (rest.includes("/")) entries.set(name, { name, id: null, created_at: null, updated_at: null, metadata: null });
        else entries.set(name, { name, id: `id-${path}`, created_at: o.createdAt, updated_at: o.createdAt, metadata: { size: o.bytes } });
      }
      const sorted = [...entries.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, v]) => v);
      return json(200, sorted.slice(q.offset, q.offset + q.limit));
    }
    if (method === "DELETE" && url.pathname === "/storage/v1/object/staging") {
      const { prefixes } = JSON.parse(body) as { prefixes: string[] };
      const removed = prefixes.filter((p) => objects.delete(p));
      return json(200, removed.map((name) => ({ name })));
    }
    return json(404, { statusCode: "404", error: "not_found", message: "inconnu" });
  }

  const fetchImpl: FetchLike = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    if (url.origin !== SUPABASE_URL) throw new TypeError(`hôte inattendu : ${url.origin}`);
    if (headers.get("apikey") !== SERVICE_KEY || headers.get("authorization") !== `Bearer ${SERVICE_KEY}`) return json(401, { code: "PGRST301", message: "JWT invalide" });
    const name = url.pathname.startsWith("/rest/") ? url.pathname.slice("/rest/v1/".length) : "storage";
    requests.push(`${method} ${name}`);
    const fault = em.intercept?.(method, url.pathname) ?? null;
    if (fault instanceof Error) throw fault;
    if (fault) return fault;
    const body = typeof init?.body === "string" ? init.body : "";
    return url.pathname.startsWith("/rest/v1/") ? rest(method, url, body) : storage(method, url, body);
  };

  const em: SupabaseEmulator = {
    pg,
    fetch: fetchImpl,
    db: createPublisherDb(createPublisherClient(SUPABASE_URL, SERVICE_KEY, { fetch: fetchImpl })),
    objects,
    requests,
    intercept: null,
    sql: <T>(query: string, params?: unknown[]) => exclusive(async () => (await pg.query<T>(query, params)).rows),
    as: <T>(uid: string, query: string, params?: unknown[]) =>
      exclusive(async () => {
        await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [uid]);
        try {
          return (await pg.query<T>(query, params)).rows;
        } finally {
          await pg.query("select set_config('request.jwt.claim.sub', '', false)");
        }
      }),
    close: () => pg.close(),
  };
  return em;
}

// =====================================================================================
// Vie d'une contribution (par les vraies RPC)
// =====================================================================================

export const uuid = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;

export async function addUsers(em: SupabaseEmulator, handles: readonly string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const [i, handle] of handles.entries()) {
    const id = uuid(i + 1);
    await em.sql("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [id, `${handle}@example.test`, { user_name: handle }]);
    ids.push(id);
  }
  // Niveau 3 : plafonds de baux et de soumissions larges, quorum d'un relecteur.
  await em.sql("update public.profiles set trust_level = 3");
  return ids;
}

export interface Contribution {
  taskId: string;
  submissionId: string;
}

/** Crée une tâche, la fait réclamer et soumettre par `author`, puis relire par `reviewer`. */
export async function contribute(
  em: SupabaseEmulator,
  options: { author: string; reviewer: string; type: TaskTypeId; title: string; result: unknown; artifacts?: unknown; verdict?: "accept" | "reject" | null; payload?: unknown; origin?: string },
): Promise<Contribution> {
  const [task] = await em.sql<{ id: string }>(
    `insert into public.tasks (type_id, title, priority, payload, dedupe_key, origin, required_capabilities, max_attempts)
     select $1, $2, 1000, $3::jsonb, $4, $5, '{}', 1 returning id`,
    [options.type, options.title, options.payload ?? { brief: { title: options.title } }, `${options.type}:${options.title}`, options.origin ?? "meta"],
  );
  const taskId = (task as { id: string }).id;
  const [claimed] = await em.as<{ id: string }>(options.author, "select id from public.claim_task('{llm,vision,blender}', $1)", [[options.type]]);
  if (claimed?.id !== taskId) throw new Error(`tâche inattendue : ${String(claimed?.id)}`);
  const [submitted] = await em.as<{ id: string }>(options.author, "select public.submit_task($1, $2::jsonb, $3::jsonb) as id", [taskId, options.result, JSON.stringify(options.artifacts ?? [])]);
  const submissionId = (submitted as { id: string }).id;
  if (options.verdict !== null) {
    const reviews = await em.sql<{ id: string }>("select id from public.tasks where target_submission_id = $1 and status = 'queued'", [submissionId]);
    for (const r of reviews) {
      await em.sql("update public.tasks set status = 'leased', lease_owner = $2, lease_expires_at = now() + interval '1 hour' where id = $1 and status = 'queued'", [r.id, options.reviewer]);
      await em.as(options.reviewer, "select public.submit_task($1, $2::jsonb)", [r.id, { verdict: options.verdict ?? "accept", scores: { plausibilite: 4 }, notes: "relu" }]);
    }
  }
  return { taskId, submissionId };
}

/** Vieillit une contribution (tâche, soumission, revues) de `days` jours. */
export async function age(em: SupabaseEmulator, c: Contribution, days: number): Promise<void> {
  const by = `interval '${days} days'`;
  await em.sql(`update public.tasks set completed_at = completed_at - ${by}, created_at = created_at - ${by} where id = $1 or target_submission_id = $2`, [c.taskId, c.submissionId]);
  await em.sql(`update public.submissions set decided_at = decided_at - ${by}, created_at = created_at - ${by} where id = $1`, [c.submissionId]);
}

// =====================================================================================
// Reconstruction simulée
// =====================================================================================

export const SDK = "0.3.0";
export const BLENDER = "4.5.17";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 2, 0, 0, 0, 2, 0, 8, 6, 0, 0, 0]);
/** GLB factice : bonne signature, contenu quelconque. */
export const glb = (text: string) => new Uint8Array(Buffer.concat([Buffer.from("glTF"), Buffer.from(text)]));

export function png(width: number, height: number, tail = ""): Uint8Array {
  const head = Buffer.alloc(33);
  head.set(PNG.subarray(0, 16), 0);
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return new Uint8Array(Buffer.concat([head, Buffer.from(tail)]));
}

export function jpeg(width: number, height: number): Uint8Array {
  const app0 = [0xff, 0xe0, 0, 4, 1, 2];
  const dht = [0xff, 0xc4, 0, 3, 9];
  return Uint8Array.from([0xff, 0xd8, ...app0, ...dht, 0xff, 0xff, 0xc2, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 0, 0, 0, 0xff, 0xd9]);
}

export const recipe = (seed: number, params: Record<string, unknown> = { ops: [] }): AssetRecipe => ({ recipeVersion: 1, generatorId: "core.shape_program", generatorVersion: 1, seed, params });

/** Empreinte que le faux Blender donne à une recette. */
export const hashOf = (r: AssetRecipe) => sha256(`metrics:${JSON.stringify([r.generatorId, r.seed, r.params])}`);

export interface FakeBuild {
  hash?: string;
  passed?: boolean;
  blender?: string | null;
  sdk?: string;
  height?: number;
  triangles?: number;
  /** Corrompt un fichier après le calcul des empreintes du manifeste. */
  corrupt?: string;
  omit?: string;
}

export interface FakeBuilder extends TrustedBuilder {
  builds: Array<{ recipe: AssetRecipe; descriptor: AssetDescriptor; thumbnails: boolean }>;
  disposed: number;
  sdk: string;
}

export function fakeReport(r: AssetRecipe, o: FakeBuild = {}): AssetValidationReport {
  const h = o.height ?? 1;
  return AssetValidationReportSchema.parse({
    passed: o.passed ?? true,
    blenderVersion: o.blender ?? BLENDER,
    sdkVersion: o.sdk ?? SDK,
    checks: [{ id: "tri.budget", passed: o.passed ?? true, value: 12, limit: 100, message: null }],
    metrics: { triangles: o.triangles ?? 100, vertices: 80, bounds: { min: [-0.5, 0, -0.5], max: [0.5, h, 0.5] }, materialSlots: 1, nonManifoldEdges: 0, looseVertices: 0, uvCoverage: 1 },
    metricsHash: o.hash ?? hashOf(r),
    thumbnails: ["thumb_front.png"],
  });
}

export function fakeManifest(r: AssetRecipe, d: AssetDescriptor, o: FakeBuild = {}): { manifest: AssetManifest; files: Map<string, Uint8Array> } {
  const version = d.version ?? 1;
  const report = fakeReport(r, o);
  const files = new Map<string, Uint8Array>([
    ["lod0.glb", glb(`lod0 ${d.id} ${r.seed}`)],
    ["lod1.glb", glb(`lod1 ${d.id} ${r.seed}`)],
    ["collision.glb", glb(`collision ${d.id}`)],
    ["thumb_front.png", png(512, 512, `front ${d.id}`)],
    ["thumb_top.png", png(512, 512, `top ${d.id}`)],
    ["manifest.json", new TextEncoder().encode("{}")],
    ["report.json", new TextEncoder().encode("{}")],
    ["build.json", new TextEncoder().encode("{}")],
  ]);
  const dir = `assets/${d.id}/v${version}`;
  const lod = (level: number) => {
    const data = files.get(`lod${level}.glb`) as Uint8Array;
    return { level, uri: `${dir}/lod${level}.glb`, triangles: 100 >> level, minScreenHeight: level ? 0.15 : 0.35, bytes: data.length, sha256: sha256(data) };
  };
  const manifest = AssetManifestSchema.parse({
    id: d.id,
    version,
    title: d.title,
    description: d.description ?? "",
    category: d.category,
    tags: d.tags ?? [],
    biomes: d.biomes ?? [],
    styleIds: d.styleIds ?? [],
    bounds: report.metrics.bounds,
    lods: [lod(0), lod(1)],
    imposter: null,
    collision: { type: "convex", uri: `${dir}/collision.glb` },
    sockets: [],
    materialSlots: [{ slot: "wood.planks", pbrClass: "wood.planks", uvMode: "metric", defaultMaterialId: d.materials?.["wood.planks"]?.defaultMaterialId ?? null, tintable: d.materials?.["wood.planks"]?.tintable ?? false }],
    placement: { footprint: { shape: "circle", radiusM: 0.7 }, alignToSlope: 0, maxSlopeDeg: 20, sinkDepthM: 0, scaleRange: [1, 1], randomYaw: true, yawSnapDeg: null, flattenTerrain: false },
    proxy: [{ primitive: "box", size: [1, 1, 1], offset: [0, 0.5, 0], color: [0.4, 0.3, 0.2] }],
    thumbnails: [],
    castShadows: true,
    recipe: r,
    license: d.license ?? "CC0-1.0",
    author: d.author ?? null,
  });
  return { manifest, files };
}

export function fakeBuilder(script: (r: AssetRecipe, n: number) => FakeBuild | Error = () => ({}), sdk = SDK): FakeBuilder {
  const b: FakeBuilder = {
    builds: [],
    disposed: 0,
    sdk,
    async describe() {
      return { sdkVersion: b.sdk, pinnedBlenderVersion: "4.5", limits: {}, standard: {}, generators: MOCK_GENERATORS, references: {} };
    },
    async build(request) {
      const descriptor = request.descriptor as AssetDescriptor;
      b.builds.push({ recipe: request.recipe, descriptor, thumbnails: request.thumbnails });
      const o = script(request.recipe, b.builds.length);
      if (o instanceof Error) throw o;
      const spec = { sdk: b.sdk, ...o };
      const { manifest, files } = fakeManifest(request.recipe, descriptor, spec);
      if (o.corrupt) files.set(o.corrupt, glb("octets altérés"));
      if (o.omit) files.delete(o.omit);
      if (!request.thumbnails) for (const name of [...files.keys()]) if (name.endsWith(".png")) files.delete(name);
      const report = fakeReport(request.recipe, spec);
      const run = {
        status: report.passed ? "ok" : "rejected",
        passed: report.passed,
        engine: "blender",
        blenderVersion: o.blender === undefined ? BLENDER : o.blender,
        sdkVersion: b.sdk,
        recipe: request.recipe,
        report,
        manifest,
        issues: [],
        files: [...files.keys()].map((name) => ({ name, path: name, bytes: (files.get(name) as Uint8Array).length })),
      } as unknown as RecipeRunResult;
      const built: BuiltAsset = {
        run,
        read: (name) => files.get(name) as Uint8Array,
        dispose: () => {
          b.disposed++;
        },
      };
      return built;
    },
  };
  return b;
}

/** Résultat d'une tâche `asset.create` conforme au contrat, tel que le CLI le soumet. */
export function assetResult(id: string, r: AssetRecipe, extra: Partial<AssetDescriptor> = {}, o: FakeBuild = {}): { item: AssetManifest; recipe: AssetRecipe; report: AssetValidationReport } {
  const descriptor: AssetDescriptor = {
    id,
    title: `Caisse ${id}`,
    category: "prop",
    tags: ["crate"],
    biomes: [],
    styleIds: [],
    license: "CC0-1.0",
    // Signature usurpée : le Publisher doit la remplacer par le pseudo vérifié.
    author: "quelqu-un-d-autre",
    materials: { "wood.planks": { defaultMaterialId: "wood.planks.aged", tintable: false } },
    ...extra,
  };
  return { item: fakeManifest(r, descriptor, o).manifest, recipe: r, report: fakeReport(r, o) };
}

export const artifactsOf = (uid: string, folder: string) => [
  { role: "glb", path: `${uid}/${folder}/lod0.glb`, sha256: "a".repeat(64), bytes: 10 },
  { role: "thumbnail", path: `${uid}/${folder}/thumb_front.png`, sha256: "b".repeat(64), bytes: 10 },
];

// =====================================================================================
// Dépôts
// =====================================================================================

export interface MemoryStore extends PublishStore {
  files: Map<string, StoreFile>;
  writes: string[][];
  /** Panne injectée avant l'écriture n (à partir de 1). */
  failWrite: ((n: number, files: readonly StoreFile[]) => Error | null) | null;
  text(path: string): string;
  json<T = Record<string, unknown>>(path: string): T;
}

export function memoryStore(publicBaseUrl = "https://cdn.example.test"): MemoryStore {
  const s: MemoryStore = {
    kind: "r2",
    publicBaseUrl,
    files: new Map(),
    writes: [],
    failWrite: null,
    async read(path) {
      checkStorePath(path);
      return s.files.get(path)?.data ?? null;
    },
    async exists(path) {
      checkStorePath(path);
      return s.files.has(path);
    },
    async write(files) {
      const { first, last } = splitMarkers(files);
      const ordered = [...first, ...last];
      const error = s.failWrite?.(s.writes.length + 1, ordered) ?? null;
      s.writes.push(ordered.map((f) => f.path));
      if (error) throw error;
      for (const f of ordered) {
        const known = s.files.get(f.path);
        // Un fichier immuable ne change jamais de contenu.
        if (known?.cache === "immutable" && sha256(known.data) !== sha256(f.data)) throw new Error(`fichier immuable modifié : ${f.path}`);
        s.files.set(f.path, f);
      }
    },
    text: (path) => new TextDecoder().decode(s.files.get(path)?.data),
    json: <T>(path: string) => JSON.parse(s.text(path)) as T,
  };
  return s;
}

export interface FakeS3 {
  fetch: FetchLike;
  objects: Map<string, { data: Uint8Array; headers: Headers }>;
  requests: Array<{ method: string; path: string; headers: Headers }>;
  faults: Array<Response | Error>;
  bucket: string;
}

export function createFakeS3(bucket = "terraloom"): FakeS3 {
  const s: FakeS3 = {
    objects: new Map(),
    requests: [],
    faults: [],
    bucket,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const path = decodeURIComponent(url.pathname);
      s.requests.push({ method, path, headers });
      const fault = s.faults.shift();
      if (fault instanceof Error) throw fault;
      if (fault) return fault;
      const body = init?.body ? (init.body as Uint8Array) : new Uint8Array();
      if (headers.get("x-amz-content-sha256") !== sha256(body)) return new Response("<Error><Code>XAmzContentSHA256Mismatch</Code></Error>", { status: 400 });
      if (!/^AWS4-HMAC-SHA256 Credential=AKIDEXEMPLE\/\d{8}\/auto\/s3\/aws4_request,SignedHeaders=[a-z0-9;-]*host;[a-z0-9;-]+,Signature=[0-9a-f]{64}$/.test(headers.get("authorization") ?? "")) {
        return new Response("<Error><Code>SignatureDoesNotMatch</Code></Error>", { status: 403 });
      }
      if (!path.startsWith(`/${s.bucket}/`)) return new Response("<Error><Code>NoSuchBucket</Code></Error>", { status: 404 });
      const key = path.slice(s.bucket.length + 2);
      if (method === "PUT") {
        s.objects.set(key, { data: new Uint8Array(body), headers });
        return new Response(null, { status: 200 });
      }
      const o = s.objects.get(key);
      if (!o) return new Response(method === "HEAD" ? null : "<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
      return new Response(method === "HEAD" ? null : new Uint8Array(o.data), { status: 200 });
    },
  };
  return s;
}

export interface FakeHub {
  fetch: FetchLike;
  files: Map<string, Uint8Array>;
  lfs: Map<string, Uint8Array>;
  commits: Array<{ summary: string; paths: string[] }>;
  requests: Array<{ method: string; url: string; headers: Headers }>;
  faults: Array<Response | Error | null>;
}

const HUB = "https://huggingface.co";
export const HF_TOKEN = `hf_${"Zq7".repeat(12)}`;

export function createFakeHub(repo = "terraloom/catalogue", revision = "main"): FakeHub {
  const h: FakeHub = {
    files: new Map(),
    lfs: new Map(),
    commits: [],
    requests: [],
    faults: [],
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      h.requests.push({ method, url: url.href, headers });
      const fault = h.faults.shift();
      if (fault instanceof Error) throw fault;
      if (fault) return fault;
      if (url.origin === "https://lfs.example.test") {
        if (headers.has("authorization")) return new Response("jeton envoyé à un tiers", { status: 400 });
        const oid = url.pathname.slice(1);
        const data = new Uint8Array(init?.body as Uint8Array);
        if (sha256(data) !== oid) return new Response(null, { status: 400 });
        h.lfs.set(oid, data);
        return new Response(null, { status: 200 });
      }
      if (url.origin !== HUB || headers.get("authorization") !== `Bearer ${HF_TOKEN}`) return new Response(null, { status: 401 });
      const body = typeof init?.body === "string" ? init.body : "";
      if (url.pathname === `/api/datasets/${repo}/preupload/${revision}`) {
        const { files } = JSON.parse(body) as { files: Array<{ path: string; size: number; sample: string }> };
        return json(200, { files: files.map((f) => ({ path: f.path, uploadMode: f.path.endsWith(".glb") ? "lfs" : "regular", shouldIgnore: f.path.includes("ignore"), oid: null })) });
      }
      if (url.pathname === `/datasets/${repo}.git/info/lfs/objects/batch`) {
        const { objects } = JSON.parse(body) as { objects: Array<{ oid: string; size: number }> };
        return json(200, {
          transfer: "basic",
          objects: objects.map((o) => ({
            ...o,
            ...(h.lfs.has(o.oid) ? {} : { actions: { upload: { href: `https://lfs.example.test/${o.oid}`, header: { "x-signe": "1" } }, verify: { href: `${HUB}/datasets/${repo}.git/info/lfs/verify`, header: {} } } }),
          })),
        });
      }
      if (url.pathname === `/datasets/${repo}.git/info/lfs/verify`) return h.lfs.has((JSON.parse(body) as { oid: string }).oid) ? json(200, {}) : json(404, {});
      if (url.pathname === `/api/datasets/${repo}/commit/${revision}`) {
        const lines = body.split("\n").map((l) => JSON.parse(l) as { key: string; value: Record<string, string> });
        const paths: string[] = [];
        for (const { key, value } of lines.slice(1)) {
          const path = value.path as string;
          if (key === "file") h.files.set(path, new Uint8Array(Buffer.from(value.content as string, "base64")));
          else if (key === "lfsFile" && h.lfs.has(value.oid as string)) h.files.set(path, h.lfs.get(value.oid as string) as Uint8Array);
          else return json(400, {});
          paths.push(path);
        }
        h.commits.push({ summary: (lines[0]?.value.summary as string) ?? "", paths });
        return json(200, { commitOid: "0".repeat(40) });
      }
      const prefix = `/datasets/${repo}/resolve/${revision}/`;
      if (url.pathname.startsWith(prefix)) {
        const data = h.files.get(decodeURIComponent(url.pathname.slice(prefix.length)));
        if (!data) return new Response(null, { status: 404, headers: { "x-error-code": "EntryNotFound" } });
        return new Response(method === "HEAD" ? null : new Uint8Array(data), { status: 200 });
      }
      return new Response(null, { status: 404, headers: { "x-error-code": "RepoNotFound" } });
    },
  };
  return h;
}
