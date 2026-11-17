import type {
  Capability,
  CatalogCoverageRow,
  CatalogItemRow,
  CatalogKind,
  CatalogSnapshot,
  CatalogStatus,
  LeaderboardRow,
  MapBlueprint,
  MapRow,
  ProfileRow,
  QueueStatsRow,
  ReviewRow,
  SubmissionRow,
  SubmissionStatus,
  TaskRow,
  TaskStatus,
  TaskTypeId,
  TaskTypeRow,
  WorldSolution,
} from "@terraloom/contracts";

/** Identifiant de l'implémentation de source de données active. */
export type DataSourceKind = "mock" | "supabase";

/** Critères de filtrage de la file de micro-tâches. */
export interface TaskFilter {
  status?: TaskStatus;
  typeId?: TaskTypeId;
  capability?: Capability;
  origin?: TaskRow["origin"];
  search?: string;
  limit?: number;
}

/** Critères de filtrage des soumissions. */
export interface SubmissionFilter {
  taskId?: string;
  contributorId?: string;
  status?: SubmissionStatus;
  limit?: number;
}

/** Critères de filtrage des entrées du catalogue. */
export interface CatalogItemFilter {
  kind?: CatalogKind;
  category?: string;
  biome?: string;
  tag?: string;
  status?: CatalogStatus;
  authorId?: string;
  search?: string;
}

/** Critères de filtrage de la galerie de maps. */
export interface MapFilter {
  onlyPublic?: boolean;
  ownerId?: string;
  search?: string;
  limit?: number;
}

/** Données nécessaires pour enregistrer une nouvelle map (blueprint seul). */
export interface CreateMapInput {
  title: string;
  description?: string;
  blueprint: MapBlueprint;
  seed?: number;
  catalogVersion?: string;
  thumbnailUrl?: string | null;
  isPublic?: boolean;
  ownerId?: string;
}

/** Vue détaillée d'une micro-tâche avec son type, ses soumissions et ses revues. */
export interface TaskDetail {
  task: TaskRow;
  taskType: TaskTypeRow | null;
  submissions: SubmissionRow[];
  reviews: ReviewRow[];
}

/** Couple blueprint + solution 3D du monde de démonstration. */
export interface DemoWorldBundle {
  blueprint: MapBlueprint;
  world: WorldSolution;
}

/**
 * Interface commutable d'accès aux données du site Terraloom.
 *
 * Toutes les pages et fonctionnalités lisent leurs données via `getDataSource()`
 * et jamais directement depuis `@terraloom/contracts/mocks`.
 */
export interface DataSource {
  readonly kind: DataSourceKind;

  // Statistiques globales & classement
  getQueueStats(): Promise<QueueStatsRow>;
  getLeaderboard(limit?: number): Promise<LeaderboardRow[]>;

  // Profils de contributeurs
  listProfiles(): Promise<ProfileRow[]>;
  getProfileById(id: string): Promise<ProfileRow | null>;
  getProfileByHandle(handle: string): Promise<ProfileRow | null>;

  // Micro-tâches, types de tâches, soumissions & revues
  listTaskTypes(): Promise<TaskTypeRow[]>;
  getTaskType(id: TaskTypeId): Promise<TaskTypeRow | null>;
  listTasks(filter?: TaskFilter): Promise<TaskRow[]>;
  getTaskById(id: string): Promise<TaskRow | null>;
  getTaskDetail(id: string): Promise<TaskDetail | null>;
  listSubmissions(filter?: SubmissionFilter): Promise<SubmissionRow[]>;
  listReviews(submissionId?: string): Promise<ReviewRow[]>;

  // Catalogue & matrice de couverture
  getCatalogSnapshot(): Promise<CatalogSnapshot>;
  listCatalogItems(filter?: CatalogItemFilter): Promise<CatalogItemRow[]>;
  getCatalogItemBySlug(kind: CatalogKind, slug: string): Promise<CatalogItemRow | null>;
  getCatalogCoverage(): Promise<CatalogCoverageRow[]>;

  // Galerie de maps
  listMaps(filter?: MapFilter): Promise<MapRow[]>;
  getMapById(id: string): Promise<MapRow | null>;
  saveMap(input: CreateMapInput): Promise<MapRow>;
  toggleMapLike(mapId: string): Promise<number>;

  // Monde de démonstration
  getDemoWorld(): Promise<DemoWorldBundle>;
}
