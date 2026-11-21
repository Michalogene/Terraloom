import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AssetManifestSchema,
  BiomeRuleSchema,
  CatalogCoverageRowSchema,
  CatalogItemRowSchema,
  CatalogSnapshotSchema,
  GeneratorSpecSchema,
  LeaderboardRowSchema,
  LightingPresetSchema,
  MapBlueprintSchema,
  MapRowSchema,
  MaterialDefSchema,
  ProfileRowSchema,
  QueueStatsRowSchema,
  ReviewRowSchema,
  StyleKitSchema,
  SubmissionRowSchema,
  TaskRowSchema,
  TaskTypeRowSchema,
  WorldSolutionSchema,
  z,
  type AssetManifest,
  type BiomeRule,
  type CatalogCoverageRow,
  type CatalogItemRow,
  type CatalogKind,
  type CatalogSnapshot,
  type GeneratorSpec,
  type LeaderboardRow,
  type LightingPreset,
  type MapRow,
  type MaterialDef,
  type ProfileRow,
  type QueueStatsRow,
  type ReviewRow,
  type StyleKit,
  type SubmissionRow,
  type TaskRow,
  type TaskTypeId,
  type TaskTypeRow,
} from "@terraloom/contracts";
import { getEngine } from "@/lib/engine";
import type { EnvRecord } from "@/lib/supabase/client";
import { createSupabaseUniversalClient } from "@/lib/supabase/universal";
import { createMockDataSource } from "./mock-source";
import type {
  CatalogItemFilter,
  CreateMapInput,
  DataSource,
  DemoWorldBundle,
  MapFilter,
  SubmissionFilter,
  TaskDetail,
  TaskFilter,
} from "./types";

const TaskRowListSchema = z.array(TaskRowSchema);
const TaskTypeRowListSchema = z.array(TaskTypeRowSchema);
const SubmissionRowListSchema = z.array(SubmissionRowSchema);
const ReviewRowListSchema = z.array(ReviewRowSchema);
const ProfileRowListSchema = z.array(ProfileRowSchema);
const LeaderboardRowListSchema = z.array(LeaderboardRowSchema);
const CatalogItemRowListSchema = z.array(CatalogItemRowSchema);
const CatalogCoverageRowListSchema = z.array(CatalogCoverageRowSchema);
const MapRowListSchema = z.array(MapRowSchema);
const NonNegativeIntSchema = z.number().int().nonnegative();

function assertNoError(
  context: string,
  error: { message: string } | null | undefined,
): void {
  if (error) {
    throw new Error(`Erreur Supabase (${context}) : ${error.message}`);
  }
}

/**
 * Fusionne les entrées publiées de `catalog_items` (validées par leurs schémas
 * respectifs) avec l'instantané statique de base afin de produire un
 * `CatalogSnapshot` complet et validé par `CatalogSnapshotSchema`.
 */
export function buildCatalogSnapshotFromItems(
  publishedRows: CatalogItemRow[],
  baseSnapshot: CatalogSnapshot,
): CatalogSnapshot {
  const validRows = CatalogItemRowListSchema.parse(publishedRows).filter(
    (row) => row.status === "published",
  );

  if (validRows.length === 0) {
    return CatalogSnapshotSchema.parse(baseSnapshot);
  }

  // Conserver uniquement la version la plus récente par couple (kind, slug)
  const latestByKey = new Map<string, CatalogItemRow>();
  for (const row of validRows) {
    const key = `${row.kind}:${row.slug}`;
    const existing = latestByKey.get(key);
    if (!existing || row.version > existing.version) {
      latestByKey.set(key, row);
    }
  }

  const assetsById = new Map<string, AssetManifest>(
    baseSnapshot.assets.map((a) => [a.id, a]),
  );
  const materialsById = new Map<string, MaterialDef>(
    baseSnapshot.materials.map((m) => [m.id, m]),
  );
  const biomesById = new Map<string, BiomeRule>(
    baseSnapshot.biomes.map((b) => [b.id, b]),
  );
  const styleKitsById = new Map<string, StyleKit>(
    baseSnapshot.styleKits.map((s) => [s.id, s]),
  );
  const lightingById = new Map<string, LightingPreset>(
    baseSnapshot.lightingPresets.map((l) => [l.id, l]),
  );
  const generatorsById = new Map<string, GeneratorSpec>(
    baseSnapshot.generators.map((g) => [g.id, g]),
  );

  for (const row of latestByKey.values()) {
    switch (row.kind) {
      case "asset": {
        const parsed = AssetManifestSchema.parse(row.data);
        assetsById.set(parsed.id, parsed);
        break;
      }
      case "material": {
        const parsed = MaterialDefSchema.parse(row.data);
        materialsById.set(parsed.id, parsed);
        break;
      }
      case "biome_rule": {
        const parsed = BiomeRuleSchema.parse(row.data);
        biomesById.set(parsed.id, parsed);
        break;
      }
      case "style_kit": {
        const parsed = StyleKitSchema.parse(row.data);
        styleKitsById.set(parsed.id, parsed);
        break;
      }
      case "lighting_preset": {
        const parsed = LightingPresetSchema.parse(row.data);
        lightingById.set(parsed.id, parsed);
        break;
      }
      case "generator": {
        const parsed = GeneratorSpecSchema.parse(row.data);
        generatorsById.set(parsed.id, parsed);
        break;
      }
    }
  }

  return CatalogSnapshotSchema.parse({
    ...baseSnapshot,
    assets: Array.from(assetsById.values()),
    materials: Array.from(materialsById.values()),
    biomes: Array.from(biomesById.values()),
    styleKits: Array.from(styleKitsById.values()),
    lightingPresets: Array.from(lightingById.values()),
    generators: Array.from(generatorsById.values()),
  });
}

/**
 * Implémentation réelle de `DataSource` branchée sur les tables, vues et RPC
 * de `supabase/schema.sql`.
 *
 * Règles d'architecture appliquées :
 * - Toute ligne issue de Supabase est validée par son schéma Zod `*RowSchema` avant usage.
 * - Le protocole de tâches est en lecture seule depuis le site (les écritures passent par le CLI).
 * - La galerie de maps utilise `insert` sur les colonnes autorisées (`owner_id` = `auth.uid()` par défaut)
 *   et la RPC `toggle_map_like` pour les « j'aime ».
 */
export class SupabaseDataSource implements DataSource {
  public readonly kind = "supabase" as const;

  private readonly client: SupabaseClient;

  public constructor(client: SupabaseClient) {
    this.client = client;
  }

  public async getQueueStats(): Promise<QueueStatsRow> {
    const { data, error } = await this.client
      .from("queue_stats")
      .select("*")
      .maybeSingle();
    assertNoError("queue_stats", error);

    if (!data) {
      return QueueStatsRowSchema.parse({
        queued: 0,
        leased: 0,
        in_review: 0,
        accepted_24h: 0,
        active_contributors_24h: 0,
        catalog_published: 0,
      });
    }
    return QueueStatsRowSchema.parse(data);
  }

  public async getLeaderboard(limit?: number): Promise<LeaderboardRow[]> {
    let query = this.client
      .from("leaderboard")
      .select("*")
      .order("rank", { ascending: true });

    if (typeof limit === "number" && limit > 0) {
      query = query.limit(limit);
    }

    const { data, error } = await query;
    assertNoError("leaderboard", error);
    return LeaderboardRowListSchema.parse(data ?? []);
  }

  public async listProfiles(): Promise<ProfileRow[]> {
    const { data, error } = await this.client
      .from("profiles")
      .select("*")
      .order("reputation", { ascending: false });
    assertNoError("profiles.list", error);
    return ProfileRowListSchema.parse(data ?? []);
  }

  public async getProfileById(id: string): Promise<ProfileRow | null> {
    const { data, error } = await this.client
      .from("profiles")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    assertNoError("profiles.byId", error);
    return data ? ProfileRowSchema.parse(data) : null;
  }

  public async getProfileByHandle(handle: string): Promise<ProfileRow | null> {
    const normalized = handle.trim().toLowerCase();
    if (!normalized) return null;

    const { data, error } = await this.client
      .from("profiles")
      .select("*")
      .eq("handle", normalized)
      .maybeSingle();
    assertNoError("profiles.byHandle", error);
    return data ? ProfileRowSchema.parse(data) : null;
  }

  public async listTaskTypes(): Promise<TaskTypeRow[]> {
    const { data, error } = await this.client
      .from("task_types")
      .select("*")
      .order("id", { ascending: true });
    assertNoError("task_types.list", error);
    return TaskTypeRowListSchema.parse(data ?? []);
  }

  public async getTaskType(id: TaskTypeId): Promise<TaskTypeRow | null> {
    const { data, error } = await this.client
      .from("task_types")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    assertNoError("task_types.byId", error);
    return data ? TaskTypeRowSchema.parse(data) : null;
  }

  public async listTasks(filter?: TaskFilter): Promise<TaskRow[]> {
    let query = this.client.from("tasks").select("*");

    if (filter?.status) {
      query = query.eq("status", filter.status);
    }
    if (filter?.typeId) {
      query = query.eq("type_id", filter.typeId);
    }
    if (filter?.capability) {
      query = query.contains("required_capabilities", [filter.capability]);
    }
    if (filter?.origin) {
      query = query.eq("origin", filter.origin);
    }

    query = query
      .order("priority", { ascending: false })
      .order("created_at", { ascending: true });

    const search = filter?.search?.trim().toLowerCase();
    if (!search && typeof filter?.limit === "number" && filter.limit > 0) {
      query = query.limit(filter.limit);
    }

    const { data, error } = await query;
    assertNoError("tasks.list", error);

    let parsed = TaskRowListSchema.parse(data ?? []);
    if (search) {
      parsed = parsed.filter(
        (task) =>
          task.title.toLowerCase().includes(search) ||
          task.type_id.toLowerCase().includes(search),
      );
    }
    if (typeof filter?.limit === "number" && filter.limit > 0) {
      return parsed.slice(0, filter.limit);
    }
    return parsed;
  }

  public async getTaskById(id: string): Promise<TaskRow | null> {
    const { data, error } = await this.client
      .from("tasks")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    assertNoError("tasks.byId", error);
    return data ? TaskRowSchema.parse(data) : null;
  }

  public async getTaskDetail(id: string): Promise<TaskDetail | null> {
    const task = await this.getTaskById(id);
    if (!task) return null;

    const taskType = await this.getTaskType(task.type_id);
    const directSubmissions = await this.listSubmissions({ taskId: task.id });
    const submissionMap = new Map<string, SubmissionRow>(
      directSubmissions.map((sub) => [sub.id, sub]),
    );

    if (
      task.target_submission_id &&
      !submissionMap.has(task.target_submission_id)
    ) {
      const { data: targetSubData, error: targetSubErr } = await this.client
        .from("submissions")
        .select("*")
        .eq("id", task.target_submission_id)
        .maybeSingle();
      assertNoError("submissions.targetById", targetSubErr);
      if (targetSubData) {
        const parsedTargetSub = SubmissionRowSchema.parse(targetSubData);
        submissionMap.set(parsedTargetSub.id, parsedTargetSub);
      }
    }

    const submissions = Array.from(submissionMap.values());
    const reviewMap = new Map<string, ReviewRow>();

    // Revues directement rattachées à cette tâche
    const { data: taskReviewsData, error: taskReviewsErr } = await this.client
      .from("reviews")
      .select("*")
      .eq("task_id", task.id)
      .order("created_at", { ascending: false });
    assertNoError("reviews.byTaskId", taskReviewsErr);
    for (const rev of ReviewRowListSchema.parse(taskReviewsData ?? [])) {
      reviewMap.set(rev.id, rev);
    }

    // Revues rattachées aux soumissions de cette tâche
    for (const sub of submissions) {
      const subReviews = await this.listReviews(sub.id);
      for (const rev of subReviews) {
        reviewMap.set(rev.id, rev);
      }
    }

    return {
      task,
      taskType,
      submissions,
      reviews: Array.from(reviewMap.values()),
    };
  }

  public async listSubmissions(
    filter?: SubmissionFilter,
  ): Promise<SubmissionRow[]> {
    let query = this.client.from("submissions").select("*");

    if (filter?.taskId) {
      query = query.eq("task_id", filter.taskId);
    }
    if (filter?.contributorId) {
      query = query.eq("contributor_id", filter.contributorId);
    }
    if (filter?.status) {
      query = query.eq("status", filter.status);
    }

    query = query.order("created_at", { ascending: false });

    if (typeof filter?.limit === "number" && filter.limit > 0) {
      query = query.limit(filter.limit);
    }

    const { data, error } = await query;
    assertNoError("submissions.list", error);
    return SubmissionRowListSchema.parse(data ?? []);
  }

  public async listReviews(submissionId?: string): Promise<ReviewRow[]> {
    let query = this.client.from("reviews").select("*");
    if (submissionId) {
      query = query.eq("submission_id", submissionId);
    }
    query = query.order("created_at", { ascending: false });

    const { data, error } = await query;
    assertNoError("reviews.list", error);
    return ReviewRowListSchema.parse(data ?? []);
  }

  public async getCatalogSnapshot(): Promise<CatalogSnapshot> {
    const baseSnapshot = CatalogSnapshotSchema.parse(
      await getEngine().loadCatalog(),
    );
    const publishedItems = await this.listCatalogItems({ status: "published" });
    return buildCatalogSnapshotFromItems(publishedItems, baseSnapshot);
  }

  public async listCatalogItems(
    filter?: CatalogItemFilter,
  ): Promise<CatalogItemRow[]> {
    let query = this.client.from("catalog_items").select("*");

    if (filter?.kind) {
      query = query.eq("kind", filter.kind);
    }
    if (filter?.category) {
      query = query.eq("category", filter.category);
    }
    if (filter?.biome) {
      query = query.contains("biomes", [filter.biome]);
    }
    if (filter?.tag) {
      query = query.contains("tags", [filter.tag]);
    }
    if (filter?.status) {
      query = query.eq("status", filter.status);
    }
    if (filter?.authorId) {
      query = query.eq("author_id", filter.authorId);
    }

    query = query.order("created_at", { ascending: false });

    const { data, error } = await query;
    assertNoError("catalog_items.list", error);

    const parsed = CatalogItemRowListSchema.parse(data ?? []);
    const search = filter?.search?.trim().toLowerCase();
    if (!search) {
      return parsed;
    }

    return parsed.filter((item) => {
      const matchesTitle = item.title.toLowerCase().includes(search);
      const matchesSlug = item.slug.toLowerCase().includes(search);
      const matchesTag = item.tags.some((t) =>
        t.toLowerCase().includes(search),
      );
      return matchesTitle || matchesSlug || matchesTag;
    });
  }

  public async getCatalogItemBySlug(
    kind: CatalogKind,
    slug: string,
  ): Promise<CatalogItemRow | null> {
    const { data, error } = await this.client
      .from("catalog_items")
      .select("*")
      .eq("kind", kind)
      .eq("slug", slug)
      .order("version", { ascending: false })
      .limit(1);
    assertNoError("catalog_items.bySlug", error);

    const rows = CatalogItemRowListSchema.parse(data ?? []);
    return rows[0] ?? null;
  }

  public async getCatalogCoverage(): Promise<CatalogCoverageRow[]> {
    const { data, error } = await this.client
      .from("catalog_coverage")
      .select("*");
    assertNoError("catalog_coverage", error);
    return CatalogCoverageRowListSchema.parse(data ?? []);
  }

  public async listMaps(filter?: MapFilter): Promise<MapRow[]> {
    let query = this.client.from("maps").select("*");

    if (filter?.onlyPublic) {
      query = query.eq("is_public", true);
    }
    if (filter?.ownerId) {
      query = query.eq("owner_id", filter.ownerId);
    }

    query = query.order("created_at", { ascending: false });

    const search = filter?.search?.trim().toLowerCase();
    if (!search && typeof filter?.limit === "number" && filter.limit > 0) {
      query = query.limit(filter.limit);
    }

    const { data, error } = await query;
    assertNoError("maps.list", error);

    let parsed = MapRowListSchema.parse(data ?? []).map((row) => {
      const validatedBlueprint = MapBlueprintSchema.parse(row.blueprint);
      return {
        ...row,
        blueprint: validatedBlueprint as unknown as Record<string, unknown>,
      };
    });

    if (search) {
      parsed = parsed.filter(
        (m) =>
          m.title.toLowerCase().includes(search) ||
          m.description.toLowerCase().includes(search),
      );
    }
    if (typeof filter?.limit === "number" && filter.limit > 0) {
      return parsed.slice(0, filter.limit);
    }
    return parsed;
  }

  public async getMapById(id: string): Promise<MapRow | null> {
    const { data, error } = await this.client
      .from("maps")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    assertNoError("maps.byId", error);
    if (!data) return null;

    const row = MapRowSchema.parse(data);
    const validatedBlueprint = MapBlueprintSchema.parse(row.blueprint);
    return {
      ...row,
      blueprint: validatedBlueprint as unknown as Record<string, unknown>,
    };
  }

  public async saveMap(input: CreateMapInput): Promise<MapRow> {
    const validatedBlueprint = MapBlueprintSchema.parse(input.blueprint);
    const catalogVersion =
      input.catalogVersion ?? (await getEngine().loadCatalog()).version;

    // Conformément à supabase/schema.sql (§9 : grant insert on public.maps),
    // seules ces 7 colonnes sont insérées ; owner_id vaut auth.uid() par défaut.
    const insertPayload = {
      title: input.title.trim(),
      description: input.description?.trim() ?? "",
      blueprint: validatedBlueprint as unknown as Record<string, unknown>,
      seed: input.seed ?? validatedBlueprint.seed,
      catalog_version: catalogVersion,
      thumbnail_url: input.thumbnailUrl ?? null,
      is_public: input.isPublic ?? true,
    };

    const { data, error } = await this.client
      .from("maps")
      .insert(insertPayload)
      .select("*")
      .single();
    assertNoError("maps.insert", error);

    const parsedRow = MapRowSchema.parse(data);
    MapBlueprintSchema.parse(parsedRow.blueprint);
    return parsedRow;
  }

  public async toggleMapLike(mapId: string): Promise<number> {
    const { data, error } = await this.client.rpc("toggle_map_like", {
      p_map_id: mapId,
    });
    assertNoError("rpc.toggle_map_like", error);
    return NonNegativeIntSchema.parse(data);
  }

  public async getDemoWorld(): Promise<DemoWorldBundle> {
    const publicMaps = await this.listMaps({ onlyPublic: true, limit: 1 });
    const firstMap = publicMaps[0];
    if (firstMap) {
      const parsedBlueprint = MapBlueprintSchema.parse(firstMap.blueprint);
      const blueprint = { ...parsedBlueprint, seed: firstMap.seed };
      const catalog = await this.getCatalogSnapshot();
      const solved = await getEngine().solver.solve(blueprint, catalog);
      return {
        blueprint,
        world: WorldSolutionSchema.parse(solved),
      };
    }

    return createMockDataSource().getDemoWorld();
  }
}

/**
 * Instancie une `SupabaseDataSource` à partir d'un client explicite ou des variables
 * d'environnement `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
 *
 * Retombe proprement sur `MockDataSource` si les variables d'environnement manquent.
 */
export function createSupabaseDataSource(
  envOrClient?: EnvRecord | SupabaseClient,
): DataSource {
  if (
    envOrClient &&
    typeof envOrClient === "object" &&
    "from" in envOrClient &&
    typeof envOrClient.from === "function"
  ) {
    return new SupabaseDataSource(envOrClient as SupabaseClient);
  }

  const env = (envOrClient as EnvRecord | undefined) ?? process.env;
  const client = createSupabaseUniversalClient(env);
  if (!client) {
    return createMockDataSource();
  }
  return new SupabaseDataSource(client);
}
