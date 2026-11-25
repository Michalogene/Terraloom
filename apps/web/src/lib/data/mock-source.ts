import {
  CatalogCoverageRowSchema,
  CatalogItemRowSchema,
  CatalogSnapshotSchema,
  LeaderboardRowSchema,
  MapBlueprintSchema,
  MapRowSchema,
  ProfileRowSchema,
  QueueStatsRowSchema,
  ReviewRowSchema,
  SubmissionRowSchema,
  TaskRowSchema,
  TaskTypeRowSchema,
  WorldSolutionSchema,
  z,
  type CatalogCoverageRow,
  type CatalogItemRow,
  type CatalogKind,
  type CatalogSnapshot,
  type LeaderboardRow,
  type MapRow,
  type ProfileRow,
  type QueueStatsRow,
  type ReviewRow,
  type SubmissionRow,
  type TaskRow,
  type TaskTypeId,
  type TaskTypeRow,
} from "@terraloom/contracts";
import {
  MOCK_BLUEPRINT,
  MOCK_CATALOG,
  MOCK_CATALOG_COVERAGE,
  MOCK_CATALOG_ITEMS,
  MOCK_LEADERBOARD,
  MOCK_MAPS,
  MOCK_PROFILES,
  MOCK_QUEUE_STATS,
  MOCK_REVIEWS,
  MOCK_SUBMISSIONS,
  MOCK_TASKS,
  MOCK_TASK_TYPES,
  MOCK_WORLD_SOLUTION,
  mockUuid,
} from "@terraloom/contracts/mocks";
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

/**
 * Implémentation simulée de `DataSource`, adossée aux données déterministes
 * de `@terraloom/contracts/mocks` et validée par les schémas `*RowSchema`.
 */
export class MockDataSource implements DataSource {
  public readonly kind = "mock" as const;

  private readonly maps: MapRow[];
  private readonly likedMapIds = new Set<string>();
  private nextMapSeq = 600;

  public constructor() {
    this.maps = MapRowListSchema.parse(MOCK_MAPS).map((m) => ({
      ...m,
      blueprint: { ...m.blueprint },
    }));
  }

  public async getQueueStats(): Promise<QueueStatsRow> {
    return QueueStatsRowSchema.parse(MOCK_QUEUE_STATS);
  }

  public async getLeaderboard(limit?: number): Promise<LeaderboardRow[]> {
    const parsed = LeaderboardRowListSchema.parse(MOCK_LEADERBOARD);
    const sorted = [...parsed].sort((a, b) => a.rank - b.rank);
    if (typeof limit === "number" && limit > 0) {
      return sorted.slice(0, limit);
    }
    return sorted;
  }

  public async listProfiles(): Promise<ProfileRow[]> {
    return ProfileRowListSchema.parse(MOCK_PROFILES);
  }

  public async getProfileById(id: string): Promise<ProfileRow | null> {
    const found = MOCK_PROFILES.find((profile) => profile.id === id);
    return found ? ProfileRowSchema.parse(found) : null;
  }

  public async getProfileByHandle(handle: string): Promise<ProfileRow | null> {
    const normalized = handle.trim().toLowerCase();
    const found = MOCK_PROFILES.find((profile) => profile.handle.toLowerCase() === normalized);
    return found ? ProfileRowSchema.parse(found) : null;
  }

  public async listTaskTypes(): Promise<TaskTypeRow[]> {
    return TaskTypeRowListSchema.parse(MOCK_TASK_TYPES);
  }

  public async getTaskType(id: TaskTypeId): Promise<TaskTypeRow | null> {
    const found = MOCK_TASK_TYPES.find((taskType) => taskType.id === id);
    return found ? TaskTypeRowSchema.parse(found) : null;
  }

  public async listTasks(filter?: TaskFilter): Promise<TaskRow[]> {
    const allTasks = TaskRowListSchema.parse(MOCK_TASKS);
    const search = filter?.search?.trim().toLowerCase();

    const filtered = allTasks
      .filter((task) => {
        if (filter?.status && task.status !== filter.status) return false;
        if (filter?.typeId && task.type_id !== filter.typeId) return false;
        if (filter?.capability && !task.required_capabilities.includes(filter.capability)) return false;
        if (filter?.origin && task.origin !== filter.origin) return false;
        if (search) {
          const matchesTitle = task.title.toLowerCase().includes(search);
          const matchesType = task.type_id.toLowerCase().includes(search);
          if (!matchesTitle && !matchesType) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority;
        return a.created_at.localeCompare(b.created_at);
      });

    if (typeof filter?.limit === "number" && filter.limit > 0) {
      return filtered.slice(0, filter.limit);
    }
    return filtered;
  }

  public async getTaskById(id: string): Promise<TaskRow | null> {
    const found = MOCK_TASKS.find((task) => task.id === id);
    return found ? TaskRowSchema.parse(found) : null;
  }

  public async getTaskDetail(id: string): Promise<TaskDetail | null> {
    const task = await this.getTaskById(id);
    if (!task) return null;

    const taskType = await this.getTaskType(task.type_id);
    const allSubmissions = SubmissionRowListSchema.parse(MOCK_SUBMISSIONS);
    const submissions = allSubmissions.filter(
      (sub) => sub.task_id === task.id || (task.target_submission_id !== null && sub.id === task.target_submission_id),
    );
    const submissionIds = new Set(submissions.map((sub) => sub.id));

    const allReviews = ReviewRowListSchema.parse(MOCK_REVIEWS);
    const reviews = allReviews.filter(
      (rev) => rev.task_id === task.id || submissionIds.has(rev.submission_id),
    );

    return {
      task,
      taskType,
      submissions,
      reviews,
    };
  }

  public async listSubmissions(filter?: SubmissionFilter): Promise<SubmissionRow[]> {
    const allSubmissions = SubmissionRowListSchema.parse(MOCK_SUBMISSIONS);
    const filtered = allSubmissions
      .filter((sub) => {
        if (filter?.taskId && sub.task_id !== filter.taskId) return false;
        if (filter?.contributorId && sub.contributor_id !== filter.contributorId) return false;
        if (filter?.status && sub.status !== filter.status) return false;
        return true;
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));

    if (typeof filter?.limit === "number" && filter.limit > 0) {
      return filtered.slice(0, filter.limit);
    }
    return filtered;
  }

  public async listReviews(submissionId?: string): Promise<ReviewRow[]> {
    const allReviews = ReviewRowListSchema.parse(MOCK_REVIEWS);
    if (!submissionId) return allReviews;
    return allReviews.filter((review) => review.submission_id === submissionId);
  }

  public async getCatalogSnapshot(): Promise<CatalogSnapshot> {
    return CatalogSnapshotSchema.parse(MOCK_CATALOG);
  }

  public async listCatalogItems(filter?: CatalogItemFilter): Promise<CatalogItemRow[]> {
    const allItems = CatalogItemRowListSchema.parse(MOCK_CATALOG_ITEMS);
    const search = filter?.search?.trim().toLowerCase();

    return allItems.filter((item) => {
      if (filter?.kind && item.kind !== filter.kind) return false;
      if (filter?.category && item.category !== filter.category) return false;
      if (filter?.biome && !item.biomes.includes(filter.biome)) return false;
      if (filter?.tag && !item.tags.includes(filter.tag)) return false;
      if (filter?.status && item.status !== filter.status) return false;
      if (filter?.authorId && item.author_id !== filter.authorId) return false;
      if (search) {
        const matchesTitle = item.title.toLowerCase().includes(search);
        const matchesSlug = item.slug.toLowerCase().includes(search);
        const matchesTag = item.tags.some((t) => t.toLowerCase().includes(search));
        if (!matchesTitle && !matchesSlug && !matchesTag) return false;
      }
      return true;
    });
  }

  public async getCatalogItemBySlug(kind: CatalogKind, slug: string): Promise<CatalogItemRow | null> {
    const matches = MOCK_CATALOG_ITEMS.filter((item) => item.kind === kind && item.slug === slug);
    if (matches.length === 0) return null;
    const latest = [...matches].sort((a, b) => b.version - a.version)[0];
    return latest ? CatalogItemRowSchema.parse(latest) : null;
  }

  public async getCatalogCoverage(): Promise<CatalogCoverageRow[]> {
    return CatalogCoverageRowListSchema.parse(MOCK_CATALOG_COVERAGE);
  }

  public async listMaps(filter?: MapFilter): Promise<MapRow[]> {
    const allMaps = MapRowListSchema.parse(this.maps);
    const search = filter?.search?.trim().toLowerCase();

    const filtered = allMaps
      .filter((map) => {
        if (filter?.onlyPublic && !map.is_public) return false;
        if (filter?.ownerId && map.owner_id !== filter.ownerId) return false;
        if (search) {
          const matchesTitle = map.title.toLowerCase().includes(search);
          const matchesDesc = map.description.toLowerCase().includes(search);
          if (!matchesTitle && !matchesDesc) return false;
        }
        return true;
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));

    if (typeof filter?.limit === "number" && filter.limit > 0) {
      return filtered.slice(0, filter.limit);
    }
    return filtered;
  }

  public async getMapById(id: string): Promise<MapRow | null> {
    const found = this.maps.find((map) => map.id === id);
    return found ? MapRowSchema.parse(found) : null;
  }

  public async saveMap(input: CreateMapInput): Promise<MapRow> {
    const validatedBlueprint = MapBlueprintSchema.parse(input.blueprint);
    const nowIso = new Date().toISOString();
    const defaultOwner = MOCK_PROFILES[0]?.id ?? mockUuid(101);
    const id = mockUuid(++this.nextMapSeq);

    const row: MapRow = MapRowSchema.parse({
      id,
      owner_id: input.ownerId ?? defaultOwner,
      title: input.title.trim(),
      description: input.description?.trim() ?? "",
      blueprint: validatedBlueprint as unknown as Record<string, unknown>,
      seed: input.seed ?? validatedBlueprint.seed,
      catalog_version: input.catalogVersion ?? MOCK_CATALOG.version,
      thumbnail_url: input.thumbnailUrl ?? null,
      is_public: input.isPublic ?? true,
      likes: 0,
      created_at: nowIso,
      updated_at: nowIso,
    });

    this.maps.unshift(row);
    return row;
  }

  public async toggleMapLike(mapId: string): Promise<number> {
    const target = this.maps.find((map) => map.id === mapId);
    if (!target) {
      throw new Error(`Map introuvable : ${mapId}`);
    }

    if (this.likedMapIds.has(mapId)) {
      this.likedMapIds.delete(mapId);
      target.likes = Math.max(0, target.likes - 1);
    } else {
      this.likedMapIds.add(mapId);
      target.likes += 1;
    }
    target.updated_at = new Date().toISOString();
    return target.likes;
  }

  /** Monde simulé des contrats : fixture des tests, jamais affiché par le site. */
  public async getDemoWorld(): Promise<DemoWorldBundle> {
    return {
      blueprint: MapBlueprintSchema.parse(MOCK_BLUEPRINT),
      world: WorldSolutionSchema.parse(MOCK_WORLD_SOLUTION),
    };
  }
}

/** Crée une nouvelle instance isolée de la source de données simulée. */
export function createMockDataSource(): DataSource & Pick<MockDataSource, "getDemoWorld"> {
  return new MockDataSource();
}
