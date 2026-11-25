import type { SupabaseClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET, handleAuthCallbackRequest } from "@/app/auth/callback/route";
import {
  SupabaseDataSource,
  createDataSource,
  createMockDataSource,
  createSupabaseDataSource,
  getDataSource,
  resetDataSourceCache,
  resolveDataSourceKind,
} from "@/lib/data";
import { getDemoBlueprint } from "@/lib/demo-blueprint";
import {
  createSupabaseBrowserClient,
  createSupabaseServerClient,
  createSupabaseUniversalClient,
  getSupabasePublicConfig,
  requireSupabaseBrowserClient,
} from "@/lib/supabase";
import {
  AuthButton,
  AuthStatusBanner,
  buildGitHubOAuthCallbackUrl,
  resolveAuthenticatedSession,
  sanitizeRedirectPath,
  signInWithGitHub,
  signOutFromSupabase,
} from "./index";

type RowRecord = Record<string, unknown>;

interface FakeSupabaseStore {
  tables: Record<string, RowRecord[]>;
  insertedInto: Record<string, RowRecord[]>;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
  likesByMapId: Map<string, number>;
}

/**
 * Fabrique un client Supabase léger en mémoire reproduisant la chaîne fluide PostgREST
 * (`from(table).select().eq().contains().order().limit().maybeSingle().single().insert()`)
 * et les appels `rpc()`, afin de tester `SupabaseDataSource` de bout en bout.
 */
function createFakeSupabaseClient(
  initialTables: Record<string, RowRecord[]>,
  options: {
    user?: {
      id: string;
      email?: string;
      user_metadata?: Record<string, unknown>;
    } | null;
    oauthUrl?: string;
  } = {},
): { client: SupabaseClient; store: FakeSupabaseStore } {
  const store: FakeSupabaseStore = {
    tables: Object.fromEntries(
      Object.entries(initialTables).map(([k, rows]) => [
        k,
        rows.map((r) => ({ ...r })),
      ]),
    ),
    insertedInto: {},
    rpcCalls: [],
    likesByMapId: new Map(),
  };

  for (const mapRow of store.tables.maps ?? []) {
    if (typeof mapRow.id === "string" && typeof mapRow.likes === "number") {
      store.likesByMapId.set(mapRow.id, mapRow.likes);
    }
  }

  function createQueryBuilder(table: string) {
    let rows = [...(store.tables[table] ?? [])];
    let pendingInsert: RowRecord | null = null;

    const builder = {
      select() {
        return builder;
      },
      insert(payload: RowRecord) {
        pendingInsert = { ...payload };
        store.insertedInto[table] ??= [];
        store.insertedInto[table]!.push(pendingInsert);

        if (table === "maps") {
          const defaultProfileId =
            (store.tables.profiles?.[0]?.id as string | undefined) ??
            "00000000-0000-4000-8000-000000000101";
          const nowIso = new Date().toISOString();
          const newMapRow: RowRecord = {
            id: "00000000-0000-4000-8000-000000000699",
            owner_id: (payload.owner_id as string | undefined) ?? defaultProfileId,
            title: payload.title,
            description: payload.description ?? "",
            blueprint: payload.blueprint,
            seed: payload.seed ?? 0,
            catalog_version: payload.catalog_version ?? "2026.11.0-mock",
            thumbnail_url: payload.thumbnail_url ?? null,
            is_public: payload.is_public ?? true,
            likes: 0,
            created_at: nowIso,
            updated_at: nowIso,
          };
          store.tables.maps ??= [];
          store.tables.maps.unshift(newMapRow);
          store.likesByMapId.set(newMapRow.id as string, 0);
          rows = [newMapRow];
        }
        return builder;
      },
      eq(column: string, value: unknown) {
        rows = rows.filter((r) => r[column] === value);
        return builder;
      },
      contains(column: string, values: unknown[]) {
        rows = rows.filter((r) => {
          const arr = r[column];
          if (!Array.isArray(arr)) return false;
          return values.every((v) => arr.includes(v));
        });
        return builder;
      },
      order(column: string, opts?: { ascending?: boolean }) {
        const asc = opts?.ascending ?? true;
        rows = [...rows].sort((a, b) => {
          const va = a[column];
          const vb = b[column];
          if (va === vb) return 0;
          if (typeof va === "number" && typeof vb === "number") {
            return asc ? va - vb : vb - va;
          }
          return asc
            ? String(va).localeCompare(String(vb))
            : String(vb).localeCompare(String(va));
        });
        return builder;
      },
      limit(count: number) {
        rows = rows.slice(0, count);
        return builder;
      },
      async maybeSingle() {
        return { data: rows[0] ?? null, error: null };
      },
      async single() {
        if (!rows[0]) {
          return { data: null, error: { message: "Aucune ligne trouvée" } };
        }
        return { data: rows[0], error: null };
      },
      then<TResult1 = { data: RowRecord[]; error: null }>(
        onfulfilled?: ((value: { data: RowRecord[]; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
      ) {
        return Promise.resolve({ data: rows, error: null }).then(onfulfilled);
      },
    };

    return builder;
  }

  const fakeClient = {
    from(table: string) {
      return createQueryBuilder(table);
    },
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      store.rpcCalls.push({ fn, args });
      if (fn === "toggle_map_like") {
        const mapId = String(args.p_map_id ?? "");
        const current = store.likesByMapId.get(mapId) ?? 0;
        const next = current + 1;
        store.likesByMapId.set(mapId, next);
        return { data: next, error: null };
      }
      return { data: null, error: { message: `RPC inconnue : ${fn}` } };
    },
    auth: {
      async signInWithOAuth(params: {
        provider: string;
        options?: { redirectTo?: string };
      }) {
        return {
          data: {
            provider: params.provider,
            url:
              options.oauthUrl ??
              `https://example.supabase.co/auth/v1/authorize?provider=${params.provider}&redirect_to=${encodeURIComponent(
                params.options?.redirectTo ?? "",
              )}`,
          },
          error: null,
        };
      },
      async signOut() {
        return { error: null };
      },
      async getUser() {
        return {
          data: { user: options.user ?? null },
          error: null,
        };
      },
      onAuthStateChange() {
        return {
          data: {
            subscription: {
              unsubscribe: vi.fn(),
            },
          },
        };
      },
    },
  } as unknown as SupabaseClient;

  return { client: fakeClient, store };
}

describe("Supabase réel (G12) — Client SSR, SupabaseDataSource validée par Zod, OAuth GitHub et repli automatique", () => {
  afterEach(() => {
    resetDataSourceCache();
  });

  it("bascule automatiquement sur SupabaseDataSource avec NEXT_PUBLIC_DATA_SOURCE=supabase et retombe sur MockDataSource sans variables d'environnement", async () => {
    // 1. Sans variables d'environnement : repli propre sur MockDataSource
    expect(getSupabasePublicConfig({})).toBeNull();
    expect(createSupabaseBrowserClient({})).toBeNull();
    expect(createSupabaseUniversalClient({})).toBeNull();
    expect(await createSupabaseServerClient({ env: {} })).toBeNull();
    expect(() => requireSupabaseBrowserClient({})).toThrow(
      /Configuration Supabase manquante/,
    );

    const missingVarsEnv = {
      NEXT_PUBLIC_DATA_SOURCE: "supabase",
    };
    expect(resolveDataSourceKind(missingVarsEnv)).toBe("mock");
    expect(createDataSource(missingVarsEnv).kind).toBe("mock");
    expect(getDataSource(missingVarsEnv).kind).toBe("mock");
    expect(createSupabaseDataSource(missingVarsEnv).kind).toBe("mock");

    // 2. Avec NEXT_PUBLIC_DATA_SOURCE=supabase et les deux variables publiques :
    //    bascule sur SupabaseDataSource sans aucun autre changement de code
    const configuredEnv = {
      NEXT_PUBLIC_DATA_SOURCE: "supabase",
      NEXT_PUBLIC_SUPABASE_URL: "https://terraloom-test.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon",
    };

    expect(getSupabasePublicConfig(configuredEnv)).toEqual({
      url: "https://terraloom-test.supabase.co",
      anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon",
    });
    expect(resolveDataSourceKind(configuredEnv)).toBe("supabase");

    const source = getDataSource(configuredEnv);
    expect(source.kind).toBe("supabase");
    expect(source).toBeInstanceOf(SupabaseDataSource);

    // Vérifie aussi le client serveur avec magasin de cookies injecté
    const setCookies: Array<{ name: string; value: string }> = [];
    const serverClient = await createSupabaseServerClient({
      env: configuredEnv,
      cookieStore: {
        getAll: () => [{ name: "sb-access-token", value: "token" }],
        set: (name, value) => {
          setCookies.push({ name, value });
        },
      },
    });
    expect(serverClient).not.toBeNull();
    expect(setCookies).toHaveLength(0);
  });

  it("lit toutes les tables et vues de supabase/schema.sql via SupabaseDataSource et valide chaque ligne avec son *RowSchema Zod", async () => {
    const mockDs = createMockDataSource();
    const [
      queueStats,
      leaderboard,
      profiles,
      taskTypes,
      tasks,
      submissions,
      reviews,
      catalogItems,
      catalogCoverage,
      maps,
    ] = await Promise.all([
      mockDs.getQueueStats(),
      mockDs.getLeaderboard(),
      mockDs.listProfiles(),
      mockDs.listTaskTypes(),
      mockDs.listTasks(),
      mockDs.listSubmissions(),
      mockDs.listReviews(),
      mockDs.listCatalogItems(),
      mockDs.getCatalogCoverage(),
      mockDs.listMaps(),
    ]);

    const { client, store } = createFakeSupabaseClient({
      queue_stats: [queueStats as unknown as RowRecord],
      leaderboard: leaderboard as unknown as RowRecord[],
      profiles: profiles as unknown as RowRecord[],
      task_types: taskTypes as unknown as RowRecord[],
      tasks: tasks as unknown as RowRecord[],
      submissions: submissions as unknown as RowRecord[],
      reviews: reviews as unknown as RowRecord[],
      catalog_items: catalogItems as unknown as RowRecord[],
      catalog_coverage: catalogCoverage as unknown as RowRecord[],
      maps: maps as unknown as RowRecord[],
    });

    const sbSource = createSupabaseDataSource(client);
    expect(sbSource.kind).toBe("supabase");

    // 1. Statistiques & classement
    const stats = await sbSource.getQueueStats();
    expect(stats.queued).toBe(queueStats.queued);
    expect(stats.catalog_published).toBe(queueStats.catalog_published);

    const top2 = await sbSource.getLeaderboard(2);
    expect(top2).toHaveLength(2);
    expect(top2[0]?.handle).toBe("mira-voxel");

    // 2. Profils
    const allProfiles = await sbSource.listProfiles();
    expect(allProfiles).toHaveLength(profiles.length);

    const mira = await sbSource.getProfileByHandle("MIRA-VOXEL");
    expect(mira?.handle).toBe("mira-voxel");
    const miraById = await sbSource.getProfileById(mira!.id);
    expect(miraById?.id).toBe(mira!.id);

    // 3. Types de tâches, micro-tâches, détail de tâche, soumissions et revues
    const allTypes = await sbSource.listTaskTypes();
    expect(allTypes).toHaveLength(taskTypes.length);
    const createType = await sbSource.getTaskType("asset.create");
    expect(createType?.produces_kind).toBe("asset");

    const queuedBlenderTasks = await sbSource.listTasks({
      status: "queued",
      capability: "blender",
    });
    expect(queuedBlenderTasks.length).toBeGreaterThan(0);
    expect(
      queuedBlenderTasks.every(
        (t) =>
          t.status === "queued" && t.required_capabilities.includes("blender"),
      ),
    ).toBe(true);

    const searchedTasks = await sbSource.listTasks({
      search: "colombages",
      limit: 5,
    });
    expect(searchedTasks.length).toBeGreaterThan(0);

    // Détail d'une tâche de revue (possédant target_submission_id)
    const reviewTask = tasks.find((t) => t.target_submission_id !== null)!;
    const reviewTaskDetail = await sbSource.getTaskDetail(reviewTask.id);
    expect(reviewTaskDetail).not.toBeNull();
    expect(reviewTaskDetail?.submissions).toHaveLength(1);
    expect(reviewTaskDetail?.submissions[0]?.id).toBe(
      reviewTask.target_submission_id,
    );

    // 4. Catalogue, matrice de couverture et instantané fusionné
    const trees = await sbSource.listCatalogItems({
      kind: "asset",
      category: "vegetation_tree",
      biome: "alpine_meadow",
    });
    expect(trees.some((i) => i.slug === "veg.tree.pine_a")).toBe(true);

    const oak = await sbSource.getCatalogItemBySlug("asset", "veg.tree.oak_a");
    expect(oak?.title).toBe("Chêne pédonculé");

    const coverage = await sbSource.getCatalogCoverage();
    expect(coverage).toHaveLength(catalogCoverage.length);

    // L'instantané vient du fichier statique et du catalogue de départ : aucune lecture de la base.
    const snapshot = await sbSource.getCatalogSnapshot();
    expect(snapshot.assets.length).toBeGreaterThan(0);
    expect(snapshot.materials.length).toBeGreaterThan(0);
    expect(snapshot.assets.map((a) => a.id)).not.toContain("veg.tree.oak_a");

    // 5. Galerie de maps : listMaps, getMapById, saveMap (colonnes autorisées), toggle_map_like (RPC)
    const publicMaps = await sbSource.listMaps({ onlyPublic: true });
    expect(publicMaps.length).toBeGreaterThan(0);

    const demoBlueprint = getDemoBlueprint();

    const savedMap = await sbSource.saveMap({
      title: "Archipel des Brumes",
      description: "Map enregistrée via SupabaseDataSource.",
      blueprint: demoBlueprint,
      seed: 777888,
      isPublic: true,
    });
    expect(savedMap.title).toBe("Archipel des Brumes");
    expect(savedMap.seed).toBe(777888);

    // Vérifie que l'insertion dans `public.maps` respecte les privilèges SQL (pas d'owner_id explicite)
    const rawInsertedMap = store.insertedInto.maps?.[0];
    expect(rawInsertedMap).toBeDefined();
    expect(rawInsertedMap).not.toHaveProperty("owner_id");
    expect(Object.keys(rawInsertedMap!).sort()).toEqual([
      "blueprint",
      "catalog_version",
      "description",
      "is_public",
      "seed",
      "thumbnail_url",
      "title",
    ]);

    const fetchedSaved = await sbSource.getMapById(savedMap.id);
    expect(fetchedSaved?.title).toBe("Archipel des Brumes");

    const newLikes = await sbSource.toggleMapLike(savedMap.id);
    expect(newLikes).toBe(1);
    expect(store.rpcCalls).toEqual([
      { fn: "toggle_map_like", args: { p_map_id: savedMap.id } },
    ]);
  });

  it("écarte une ligne isolée malformée du catalogue ou des maps, sans faire échouer la page", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const mockDs = createMockDataSource();
    const [items, maps] = await Promise.all([
      mockDs.listCatalogItems(),
      mockDs.listMaps(),
    ]);
    const brokenMap = { ...maps[0]!, id: "99999999-0000-4000-8000-000000000001", blueprint: { terrain: "cassé" } };
    const { client } = createFakeSupabaseClient({
      catalog_items: [
        { ...items[0]!, id: "pas-un-uuid" },
        ...items.slice(1),
      ] as unknown as RowRecord[],
      maps: [brokenMap, ...maps] as unknown as RowRecord[],
    });
    const sbSource = createSupabaseDataSource(client);

    expect(await sbSource.listCatalogItems()).toHaveLength(items.length - 1);
    expect((await sbSource.listMaps()).map((m) => m.id)).toEqual(maps.map((m) => m.id));
    expect(await sbSource.getMapById(brokenMap.id)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("rejette immédiatement toute ligne Supabase malformée grâce aux schémas Zod *RowSchema", async () => {
    const { client: corruptedClient } = createFakeSupabaseClient({
      profiles: [
        {
          id: "not-a-valid-uuid",
          handle: "bad-user",
          avatar_url: null,
          trust_level: 99, // invalide (max 3)
          reputation: 10,
          accepted_count: 0,
          rejected_count: 0,
          review_count: 0,
          created_at: "2026-11-17T00:00:00Z",
        },
      ],
    });

    const sbSource = createSupabaseDataSource(corruptedClient);
    await expect(sbSource.listProfiles()).rejects.toThrow();
  });

  it("gère le flux OAuth GitHub, la route /auth/callback et l'état de session authentifiée", async () => {
    const mockDs = createMockDataSource();
    const profiles = await mockDs.listProfiles();
    const miraProfile = profiles[0]!;

    // 1. Nettoyage anti-open-redirect
    expect(sanitizeRedirectPath("/maps")).toBe("/maps");
    expect(sanitizeRedirectPath("/contribute/tasks?status=queued")).toBe(
      "/contribute/tasks?status=queued",
    );
    expect(sanitizeRedirectPath("https://evil.example.com")).toBe(
      "/contribute",
    );
    expect(sanitizeRedirectPath("//evil.example.com")).toBe("/contribute");
    expect(sanitizeRedirectPath("\\\\evil.example.com")).toBe("/contribute");
    expect(
      buildGitHubOAuthCallbackUrl("https://terraloom.app/", "/maps"),
    ).toBe("https://terraloom.app/auth/callback?next=%2Fmaps");

    // 2. signInWithGitHub & resolveAuthenticatedSession
    const noClientSignIn = await signInWithGitHub(null, {
      origin: "https://terraloom.app",
      nextPath: "/maps",
    });
    expect(noClientSignIn.ok).toBe(false);
    expect(noClientSignIn.error).toContain("NEXT_PUBLIC_SUPABASE_URL");

    const { client } = createFakeSupabaseClient(
      { profiles: profiles as unknown as RowRecord[] },
      {
        user: {
          id: miraProfile.id,
          email: "mira@terraloom.dev",
          user_metadata: { user_name: "mira-voxel" },
        },
      },
    );

    const oauthResult = await signInWithGitHub(client, {
      origin: "https://terraloom.app",
      nextPath: "/maps",
    });
    expect(oauthResult.ok).toBe(true);
    expect(oauthResult.url).toContain("provider=github");

    const sessionInfo = await resolveAuthenticatedSession(client, {
      NEXT_PUBLIC_DATA_SOURCE: "supabase",
      NEXT_PUBLIC_SUPABASE_URL: "https://terraloom-test.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
    });
    expect(sessionInfo.isAuthenticated).toBe(true);
    expect(sessionInfo.githubHandle).toBe("mira-voxel");
    expect(sessionInfo.profile?.trust_level).toBe(3);

    const signOutRes = await signOutFromSupabase(client);
    expect(signOutRes.ok).toBe(true);

    // 3. Route /auth/callback
    const exchangedCodes: string[] = [];
    const callbackClient = {
      auth: {
        async exchangeCodeForSession(code: string) {
          exchangedCodes.push(code);
          return { data: {}, error: null };
        },
      },
    } as unknown as SupabaseClient;

    const okResponse = await handleAuthCallbackRequest(
      new Request(
        "https://terraloom.app/auth/callback?code=gh_pkce_123&next=/maps",
      ),
      async () => callbackClient,
    );
    expect(exchangedCodes).toEqual(["gh_pkce_123"]);
    expect(okResponse.status).toBe(307);
    expect(okResponse.headers.get("location")).toBe(
      "https://terraloom.app/maps",
    );

    // Protection contre redirection externe malveillante sur /auth/callback
    const maliciousNextResponse = await handleAuthCallbackRequest(
      new Request(
        "https://terraloom.app/auth/callback?code=gh_pkce_456&next=//attacker.tld",
      ),
      async () => callbackClient,
    );
    expect(maliciousNextResponse.headers.get("location")).toBe(
      "https://terraloom.app/contribute",
    );

    // Sans code ou sans configuration Supabase
    const missingCodeResponse = await GET(
      new Request("https://terraloom.app/auth/callback?next=/maps"),
    );
    expect(missingCodeResponse.headers.get("location")).toBe(
      "https://terraloom.app/maps?auth_error=missing_code",
    );
  });

  it("rend AuthButton et AuthStatusBanner en mode invité, connecté et repli simulé", async () => {
    const mockDs = createMockDataSource();
    const mira = await mockDs.getProfileByHandle("mira-voxel");

    const guestHtml = renderToStaticMarkup(<AuthButton />);
    expect(guestHtml).toContain("auth-button-guest");
    expect(guestHtml).toContain("Connexion GitHub");

    const connectedHtml = renderToStaticMarkup(
      <AuthButton
        initialSession={{
          mode: "supabase",
          isAuthenticated: true,
          userId: mira!.id,
          email: "mira@terraloom.dev",
          githubHandle: mira!.handle,
          avatarUrl: mira!.avatar_url,
          profile: mira,
        }}
      />,
    );
    expect(connectedHtml).toContain("auth-button-authenticated");
    expect(connectedHtml).toContain("@mira-voxel");
    expect(connectedHtml).toContain("N3 · 1840 pts");

    const fallbackBannerHtml = renderToStaticMarkup(
      <AuthStatusBanner env={{ NEXT_PUBLIC_DATA_SOURCE: "supabase" }} />,
    );
    expect(fallbackBannerHtml).toContain("auth-status-banner");
    expect(fallbackBannerHtml).toContain("auth-fallback-badge");
    expect(fallbackBannerHtml).toContain("Repli propre sur MockDataSource");
  });
});
