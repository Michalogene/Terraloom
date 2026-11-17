import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CatalogCoverageRowSchema,
  CatalogItemRowSchema,
  LeaderboardRowSchema,
  MapRowSchema,
  ProfileRowSchema,
  QueueStatsRowSchema,
  TaskRowSchema,
  TaskTypeRowSchema,
} from "@terraloom/contracts";
import {
  createDataSource,
  createMockDataSource,
  getDataSource,
  getRequestedDataSourceKind,
  hasSupabaseEnv,
  registerSupabaseDataSourceFactory,
  resetDataSourceCache,
  resolveDataSourceKind,
  type DataSource,
} from "@/lib/data";

function collectSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

describe("couche de données commutable (G2)", () => {
  afterEach(() => {
    registerSupabaseDataSourceFactory(null);
    resetDataSourceCache();
  });

  it("sélectionne la source mock par défaut et gère la commutation NEXT_PUBLIC_DATA_SOURCE", () => {
    expect(getRequestedDataSourceKind({})).toBe("mock");
    expect(getRequestedDataSourceKind({ NEXT_PUBLIC_DATA_SOURCE: "mock" })).toBe("mock");
    expect(getRequestedDataSourceKind({ NEXT_PUBLIC_DATA_SOURCE: "supabase" })).toBe("supabase");

    // Sans variables Supabase, retombe proprement sur mock
    expect(hasSupabaseEnv({ NEXT_PUBLIC_DATA_SOURCE: "supabase" })).toBe(false);
    expect(resolveDataSourceKind({ NEXT_PUBLIC_DATA_SOURCE: "supabase" })).toBe("mock");
    expect(getDataSource({ NEXT_PUBLIC_DATA_SOURCE: "supabase" }).kind).toBe("mock");

    // Avec variables Supabase et la fabrique SupabaseDataSource par défaut, bascule sur supabase
    const supabaseEnv = {
      NEXT_PUBLIC_DATA_SOURCE: "supabase",
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "public-anon-key",
    };
    expect(hasSupabaseEnv(supabaseEnv)).toBe(true);
    expect(resolveDataSourceKind(supabaseEnv)).toBe("supabase");
    expect(createDataSource(supabaseEnv).kind).toBe("supabase");
    expect(getDataSource(supabaseEnv).kind).toBe("supabase");

    // Et permet aussi l'injection d'une fabrique personnalisée pour les tests
    const fakeSupabaseSource: DataSource = {
      ...createMockDataSource(),
      kind: "supabase",
    };
    registerSupabaseDataSourceFactory(() => fakeSupabaseSource);
    expect(getDataSource(supabaseEnv)).toBe(fakeSupabaseSource);
  });

  it("fournit des statistiques, un classement et des profils validés par les schémas Zod", async () => {
    const ds = createMockDataSource();

    const stats = await ds.getQueueStats();
    expect(() => QueueStatsRowSchema.parse(stats)).not.toThrow();
    expect(stats.queued).toBe(148);
    expect(stats.catalog_published).toBe(26);

    const leaderboard = await ds.getLeaderboard(3);
    expect(leaderboard).toHaveLength(3);
    for (const row of leaderboard) {
      expect(() => LeaderboardRowSchema.parse(row)).not.toThrow();
    }
    expect(leaderboard[0]?.rank).toBe(1);

    const profiles = await ds.listProfiles();
    expect(profiles.length).toBeGreaterThanOrEqual(5);
    for (const profile of profiles) {
      expect(() => ProfileRowSchema.parse(profile)).not.toThrow();
    }

    const byHandle = await ds.getProfileByHandle("mira-voxel");
    expect(byHandle?.handle).toBe("mira-voxel");
    const byId = await ds.getProfileById(byHandle!.id);
    expect(byId?.id).toBe(byHandle!.id);
  });

  it("filtre les types de tâches, les micro-tâches et assemble le détail avec soumissions et revues", async () => {
    const ds = createMockDataSource();

    const taskTypes = await ds.listTaskTypes();
    expect(taskTypes.length).toBeGreaterThanOrEqual(10);
    for (const tt of taskTypes) {
      expect(() => TaskTypeRowSchema.parse(tt)).not.toThrow();
    }

    const assetCreateType = await ds.getTaskType("asset.create");
    expect(assetCreateType?.produces_kind).toBe("asset");

    const queuedTasks = await ds.listTasks({ status: "queued" });
    expect(queuedTasks.length).toBeGreaterThan(0);
    for (const t of queuedTasks) {
      expect(() => TaskRowSchema.parse(t)).not.toThrow();
      expect(t.status).toBe("queued");
    }

    const blenderTasks = await ds.listTasks({ capability: "blender" });
    expect(blenderTasks.every((t) => t.required_capabilities.includes("blender"))).toBe(true);

    // Tâche #8 (lighting.author) possède la soumission #202 et la revue #301
    const acceptedLighting = await ds.listTasks({ typeId: "lighting.author", status: "accepted" });
    expect(acceptedLighting).toHaveLength(1);
    const detail = await ds.getTaskDetail(acceptedLighting[0]!.id);
    expect(detail).not.toBeNull();
    expect(detail?.taskType?.id).toBe("lighting.author");
    expect(detail?.submissions).toHaveLength(1);
    expect(detail?.reviews).toHaveLength(1);
    expect(detail?.reviews[0]?.verdict).toBe("accept");
  });

  it("expose l'instantané du catalogue, le parcours filtrable et la matrice de couverture", async () => {
    const ds = createMockDataSource();

    const snapshot = await ds.getCatalogSnapshot();
    expect(snapshot.assets.length).toBeGreaterThan(0);
    expect(snapshot.materials.length).toBeGreaterThan(0);

    const trees = await ds.listCatalogItems({ kind: "asset", category: "vegetation_tree" });
    expect(trees.length).toBeGreaterThanOrEqual(2);
    for (const item of trees) {
      expect(() => CatalogItemRowSchema.parse(item)).not.toThrow();
      expect(item.category).toBe("vegetation_tree");
    }

    const alpineItems = await ds.listCatalogItems({ biome: "alpine_meadow" });
    expect(alpineItems.some((i) => i.slug === "veg.tree.pine_a")).toBe(true);

    const oak = await ds.getCatalogItemBySlug("asset", "veg.tree.oak_a");
    expect(oak?.title).toBe("Chêne pédonculé");

    const coverage = await ds.getCatalogCoverage();
    expect(coverage.length).toBeGreaterThan(0);
    for (const row of coverage) {
      expect(() => CatalogCoverageRowSchema.parse(row)).not.toThrow();
    }
  });

  it("gère la galerie de maps, l'enregistrement d'un blueprint et le compteur de likes", async () => {
    const ds = createMockDataSource();

    const initialMaps = await ds.listMaps({ onlyPublic: true });
    expect(initialMaps.length).toBeGreaterThanOrEqual(1);
    for (const m of initialMaps) {
      expect(() => MapRowSchema.parse(m)).not.toThrow();
    }

    const demo = await ds.getDemoWorld();
    const created = await ds.saveMap({
      title: "Vallée d'Émeraude",
      description: "Variante de test enregistrée via DataSource.",
      blueprint: demo.blueprint,
      seed: 123456,
      isPublic: true,
    });
    expect(created.title).toBe("Vallée d'Émeraude");
    expect(created.likes).toBe(0);

    const fetched = await ds.getMapById(created.id);
    expect(fetched?.id).toBe(created.id);

    const likesAfterAdd = await ds.toggleMapLike(created.id);
    expect(likesAfterAdd).toBe(1);
    const likesAfterRemove = await ds.toggleMapLike(created.id);
    expect(likesAfterRemove).toBe(0);
  });

  it("garantit qu'aucune page ou composant du site n'importe directement @terraloom/contracts/mocks", () => {
    const srcRoot = path.resolve(import.meta.dirname, "../..");
    const uiDirs = ["app", "components", "features"].map((d) => path.join(srcRoot, d));
    const files = uiDirs.flatMap((dir) => collectSourceFiles(dir));

    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      expect(content, `Import direct de mocks interdit dans ${file}`).not.toContain("@terraloom/contracts/mocks");
    }
  });
});
