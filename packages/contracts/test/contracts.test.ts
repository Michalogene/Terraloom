import { describe, expect, it } from "vitest";
import {
  AssetManifestSchema,
  CATALOG_DATA_SCHEMAS,
  CONTRACTS_VERSION,
  LicenseSchema,
  PackageAssetSchema,
  ReferenceBlueprintSchema,
  WORLD_PACKAGE_FORMAT_VERSION,
  lodChainIssues,
  lodTriangleCap,
  type AssetImposter,
  type AssetManifest,
  type MaterialDef,
  FileRefSchema,
  MaterialDefSchema,
  NATURAL_PBR_FAMILIES,
  CatalogCoverageRowSchema,
  CatalogItemRowSchema,
  CatalogSnapshotSchema,
  INSTANCE_STRIDE,
  LeaderboardRowSchema,
  MapBlueprintSchema,
  MapRowSchema,
  ProfileRowSchema,
  QueueStatsRowSchema,
  ReviewRowSchema,
  SubmissionRowSchema,
  TASK_PAYLOAD_SCHEMAS,
  TASK_TYPE_IDS,
  TaskRowSchema,
  TaskTypeRowSchema,
  WorldSolutionSchema,
  countInstances,
  readInstance,
  sampleTerrainHeight,
  sunDirection,
  validateBlueprintReferences,
  worldToChunk,
  BiomeRuleSchema,
  ScatterLayerSchema,
  COVER_CHANNELS,
  CoverLayerSchema,
  TerrainSchema,
  WORLD_PACKAGE_READABLE_FORMAT_VERSIONS,
  WorldPackageManifestSchema,
  type BiomeRule,
  type CoverLayer,
  TERRAIN_MASK_CHANNELS,
  TERRAIN_MASK_ENCODING,
  decodeTerrainMask,
  ASSET_STANDARD,
  DEBRIS_ORIGINS,
  INSTANCE_SURFACE_LAYOUT,
  InstanceBatchSchema,
  PackageInstanceBatchSchema,
  TASK_RESULT_SCHEMAS,
} from "../index";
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
  createMockEngine,
  createMockSolver,
  createMockWorldSolution,
  mockFootprintRadius,
  mockLlmBlueprintResponse,
} from "../mocks";

describe("mocks : validité contre les schémas", () => {
  it("catalogue", () => {
    expect(() => CatalogSnapshotSchema.parse(MOCK_CATALOG)).not.toThrow();
    expect(new Set(MOCK_CATALOG.assets.map((a) => a.id)).size).toBe(MOCK_CATALOG.assets.length);
  });

  it("chaque asset respecte le standard : pivot à la base, emplacements liés à un matériau existant", () => {
    const materials = new Set(MOCK_CATALOG.materials.map((m) => m.id));
    for (const a of MOCK_CATALOG.assets) {
      expect(a.bounds.min[1], a.id).toBe(0);
      for (const s of a.materialSlots) expect(materials.has(s.defaultMaterialId as string), `${a.id}/${s.slot}`).toBe(true);
    }
  });

  it("blueprint, références comprises", () => {
    expect(() => MapBlueprintSchema.parse(MOCK_BLUEPRINT)).not.toThrow();
    expect(validateBlueprintReferences(MOCK_BLUEPRINT, MOCK_CATALOG)).toEqual([]);
  });

  it("le blueprint ne contient aucune coordonnée", () => {
    const json = JSON.stringify(MOCK_BLUEPRINT);
    expect(json).not.toMatch(/"(position|x|y|z|center|points)"\s*:/);
  });

  it("solution de monde", () => {
    expect(() => WorldSolutionSchema.parse(MOCK_WORLD_SOLUTION)).not.toThrow();
  });

  it("lignes de base de données", () => {
    for (const t of MOCK_TASK_TYPES) expect(() => TaskTypeRowSchema.parse(t)).not.toThrow();
    expect(MOCK_TASK_TYPES.map((t) => t.id).sort()).toEqual([...TASK_TYPE_IDS].sort());
    for (const t of MOCK_TASKS) {
      expect(() => TaskRowSchema.parse(t), t.title).not.toThrow();
      expect(() => TASK_PAYLOAD_SCHEMAS[t.type_id].parse(t.payload), `payload de « ${t.title} »`).not.toThrow();
    }
    for (const s of MOCK_SUBMISSIONS) expect(() => SubmissionRowSchema.parse(s)).not.toThrow();
    for (const r of MOCK_REVIEWS) expect(() => ReviewRowSchema.parse(r)).not.toThrow();
    for (const p of MOCK_PROFILES) expect(() => ProfileRowSchema.parse(p)).not.toThrow();
    for (const l of MOCK_LEADERBOARD) expect(() => LeaderboardRowSchema.parse(l)).not.toThrow();
    for (const c of MOCK_CATALOG_COVERAGE) expect(() => CatalogCoverageRowSchema.parse(c)).not.toThrow();
    for (const c of MOCK_CATALOG_ITEMS) {
      expect(() => CatalogItemRowSchema.parse(c)).not.toThrow();
      expect(() => CATALOG_DATA_SCHEMAS[c.kind].parse(c.data), c.slug).not.toThrow();
    }
    for (const m of MOCK_MAPS) {
      expect(() => MapRowSchema.parse(m)).not.toThrow();
      expect(() => MapBlueprintSchema.parse(m.blueprint)).not.toThrow();
    }
    expect(() => QueueStatsRowSchema.parse(MOCK_QUEUE_STATS)).not.toThrow();
  });
});

describe("monde simulé : invariants spatiaux", () => {
  const world = MOCK_WORLD_SOLUTION;
  const all = world.instances.flatMap((b) =>
    Array.from({ length: b.count }, (_, i) => ({ batch: b, ...readInstance(b, i) })),
  );

  it("contient exactement 500 instances", () => {
    expect(countInstances(world)).toBe(500);
    expect(world.report.totalInstances).toBe(500);
    expect(all).toHaveLength(500);
  });

  it("zéro chevauchement des emprises au sol", () => {
    const discs = all.map((i) => ({
      x: i.position[0],
      z: i.position[2],
      r: mockFootprintRadius(world.palette.assets[i.batch.assetId]!) * i.scale[0],
    }));
    let overlaps = 0;
    for (let a = 0; a < discs.length; a++)
      for (let b = a + 1; b < discs.length; b++)
        if (Math.hypot(discs[a]!.x - discs[b]!.x, discs[a]!.z - discs[b]!.z) < discs[a]!.r + discs[b]!.r - 1e-3) overlaps++;
    expect(overlaps).toBe(0);
  });

  it("chaque instance est posée sur le terrain, dans la carte, dans le bon chunk", () => {
    const half = world.bounds.sizeM / 2;
    for (const i of all) {
      const asset = world.palette.assets[i.batch.assetId]!;
      const ground = sampleTerrainHeight(world.terrain, i.position[0], i.position[2]);
      expect(Math.abs(i.position[1] - (ground - asset.placement.sinkDepthM * i.scale[0]))).toBeLessThan(0.02);
      expect(Math.abs(i.position[0])).toBeLessThan(half);
      expect(Math.abs(i.position[2])).toBeLessThan(half);
      expect(worldToChunk(i.position[0], i.position[2], world.bounds.sizeM, world.bounds.chunkSizeM)).toEqual(i.batch.chunk);
      const q = i.rotation;
      expect(Math.hypot(q[0], q[1], q[2], q[3])).toBeCloseTo(1, 5);
    }
  });

  it("les lots sont cohérents (stride, palette)", () => {
    for (const b of world.instances) {
      expect(b.transforms.length).toBe(b.count * INSTANCE_STRIDE);
      expect(world.palette.assets[b.assetId], b.assetId).toBeDefined();
    }
  });

  it("le terrain respecte ses bornes et les routes le suivent", () => {
    let min = Infinity, max = -Infinity;
    for (const h of world.terrain.heights) {
      if (h < min) min = h;
      if (h > max) max = h;
    }
    expect(min).toBeCloseTo(world.terrain.minHeightM, 3);
    expect(max).toBeCloseTo(world.terrain.maxHeightM, 3);
    for (const s of world.roads.segments)
      for (const p of s.points) expect(Math.abs(p[1] - sampleTerrainHeight(world.terrain, p[0], p[2]) - 0.06)).toBeLessThan(0.01);
  });

  it("le soleil est unitaire, au-dessus de l'horizon et cohérent avec ses angles", () => {
    const { direction, azimuthDeg, elevationDeg } = world.lighting.sun;
    expect(Math.hypot(...direction)).toBeCloseTo(1, 6);
    expect(direction[1]).toBeGreaterThan(0);
    expect(direction).toEqual(sunDirection(azimuthDeg, elevationDeg));
    expect(world.lighting.localLights.length).toBe(12);
  });

  it("est déterministe, et garde 500 instances pour une autre graine", () => {
    const a = createMockWorldSolution();
    expect(a.instances.length).toBe(world.instances.length);
    a.instances.forEach((b, i) => expect(Array.from(b.transforms)).toEqual(Array.from(world.instances[i]!.transforms)));
    for (const seed of [1, 987654321]) {
      const other = createMockWorldSolution({ seed });
      expect(countInstances(other)).toBe(500);
      expect(() => WorldSolutionSchema.parse(other)).not.toThrow();
    }
  });
});

describe("moteurs simulés", () => {
  it("le faux solveur émet une progression et renvoie un monde valide", async () => {
    const stages: string[] = [];
    const world = await createMockSolver(0).solve(MOCK_BLUEPRINT, MOCK_CATALOG, { onProgress: (p) => stages.push(p.stage) });
    expect(stages.length).toBeGreaterThanOrEqual(9);
    expect(world.seed).toBe(MOCK_BLUEPRINT.seed);
    expect(countInstances(world)).toBe(500);
  });

  it("le kit de rédaction valide une réponse de LLM et rejette le JSON invalide", async () => {
    const engine = createMockEngine();
    const catalog = await engine.loadCatalog();
    const request = { prompt: "Un hameau de montagne", sizeM: 1024, seed: 7 };
    expect(engine.authoring.buildPrompt(request, catalog).user).toContain("temperate_forest");
    const ok = engine.authoring.parseResponse("Voici :\n" + mockLlmBlueprintResponse(request), request, catalog);
    expect(ok.ok).toBe(true);
    expect(ok.blueprint?.seed).toBe(7);
    expect(engine.authoring.parseResponse("pas du json", request, catalog).ok).toBe(false);
    const files = await engine.exporters.godot.export(MOCK_WORLD_SOLUTION, { embedAssets: false });
    expect(files.length).toBeGreaterThan(0);
  });
});

describe("contrats v2 : rendu", () => {
  const tree = MOCK_CATALOG.assets.find((a) => a.category === "vegetation_tree") as AssetManifest;
  const lod = (level: number, triangles: number, minScreenHeight: number) => ({ level, uri: `assets/t/lod${level}.glb`, triangles, minScreenHeight, bytes: null, sha256: null });
  const imposter: AssetImposter = {
    kind: "billboard",
    views: 8,
    columns: 4,
    framePx: 256,
    sizeM: [9, 12],
    baseColor: { uri: "assets/t/imposter_basecolor.png", bytes: null, sha256: null },
    normal: null,
    minScreenHeight: 0,
  };
  const chain = [lod(0, 10000, 0.35), lod(1, 5000, 0.15), lod(2, 2000, 0.05), lod(3, 600, 0.015)];

  it("seule la licence CC0-1.0 est admise pour le contenu", () => {
    expect(LicenseSchema.options).toEqual(["CC0-1.0"]);
    expect(LicenseSchema.safeParse("CC-BY-4.0").success).toBe(false);
  });

  it("le feuillage simulé est découpé en alpha, double face, en UV d'atlas", () => {
    const leaves = MOCK_CATALOG.materials.find((m) => m.pbrClass === "foliage.broadleaf") as MaterialDef;
    expect([leaves.alphaMode, leaves.doubleSided]).toEqual(["mask", true]);
    expect(tree.materialSlots.find((s) => s.pbrClass.startsWith("foliage."))?.uvMode).toBe("atlas");
    expect(tree.materialSlots.find((s) => s.pbrClass.startsWith("bark."))?.uvMode).toBe("metric");
  });

  it("un asset sans LOD (proxys seuls) n'est soumis à aucune chaîne", () => {
    for (const a of MOCK_CATALOG.assets) expect(lodChainIssues(a), a.id).toEqual([]);
  });

  it("chaîne stricte : plafonds, ordre, seuils, imposteur obligatoire pour les arbres", () => {
    expect(lodTriangleCap(10000, 3)).toBe(750);
    expect(lodChainIssues({ category: "vegetation_tree", lods: chain, imposter })).toEqual([]);
    const codes = (a: Parameters<typeof lodChainIssues>[0]) => lodChainIssues(a).map((i) => i.code);
    // le cas de l'audit : 10 436 -> 4 268 triangles au dernier niveau
    expect(codes({ category: "vegetation_tree", lods: [...chain.slice(0, 3), lod(3, 4268, 0.015)], imposter })).toEqual(["lod.budget"]);
    expect(codes({ category: "vegetation_tree", lods: chain, imposter: null })).toEqual(["lod.imposter"]);
    expect(codes({ category: "rock", lods: chain, imposter: null })).toEqual([]);
    expect(codes({ category: "rock", lods: [chain[0]!, lod(2, 2000, 0.05)], imposter: null })).toEqual(["lod.order"]);
    expect(codes({ category: "rock", lods: [chain[0]!, lod(1, 5000, 0.4)], imposter: null })).toEqual(["lod.screen"]);
    expect(codes({ category: "vegetation_tree", lods: chain, imposter: { ...imposter, minScreenHeight: 0.02 } })).toEqual(["lod.screen"]);
    expect(codes({ category: "vegetation_tree", lods: chain, imposter: { ...imposter, columns: 9 } })).toEqual(["lod.imposter"]);
  });

  it("le manifeste accepte imposteur et vignettes, et borne le nombre de LOD", () => {
    const ok = { ...tree, lods: chain, imposter, thumbnails: [{ view: "front" as const, uri: "assets/t/front.png", widthPx: 256, heightPx: 256, sha256: null }] };
    expect(AssetManifestSchema.safeParse(ok).success).toBe(true);
    expect(AssetManifestSchema.safeParse({ ...ok, lods: [...chain, lod(4, 10, 0.001)] }).success).toBe(false);
    expect(AssetManifestSchema.safeParse({ ...ok, thumbnails: [{ ...ok.thumbnails[0], view: "back" }] }).success).toBe(false);
  });

  it("les blueprints de référence sont des blueprints valides, sans toucher CatalogKind", () => {
    expect(MOCK_CATALOG.blueprints.length).toBeGreaterThan(0);
    for (const r of MOCK_CATALOG.blueprints) {
      expect(() => ReferenceBlueprintSchema.parse(r)).not.toThrow();
      expect(validateBlueprintReferences(r.blueprint, MOCK_CATALOG)).toEqual([]);
    }
    expect(Object.keys(CATALOG_DATA_SCHEMAS)).not.toContain("blueprint");
  });

  it("format de paquet 2.3 (contrats 2.6.0, ajouts seulement) ; il lie chaque emplacement avec sa convention UV", () => {
    expect([CONTRACTS_VERSION, WORLD_PACKAGE_FORMAT_VERSION]).toEqual(["2.6.0", "2.3"]);
    const binding = PackageAssetSchema.shape.materialBindings.element;
    expect(binding.safeParse({ slot: "leaves", materialId: "foliage.broadleaf.green", uvMode: "atlas" }).success).toBe(true);
    expect(binding.safeParse({ slot: "leaves", materialId: "foliage.broadleaf.green" }).success).toBe(false);
  });
});

describe("contrats 2.1.0 — fichiers hors du dépôt (ARCHITECTURE.md §2.4)", () => {
  const sha = "a".repeat(64);
  const full = (resolutionPx: number) => ({ uri: `https://dl.polyhaven.org/file/x_${resolutionPx}.jpg`, sha256: sha, bytes: 1000 + resolutionPx, resolutionPx });
  const base = (): MaterialDef => structuredClone(MOCK_CATALOG.materials[0] as MaterialDef);

  it("un matériau sans `files` reste valide : les catalogues 2.0 se relisent tels quels", () => {
    const m = base();
    delete (m as { files?: unknown }).files;
    expect(MaterialDefSchema.safeParse(m).success).toBe(true);
  });

  it("accepte des versions complètes par résolution croissante, carte par carte", () => {
    const m = { ...base(), files: { baseColor: { full: [full(1024), full(2048)] }, normal: { full: [full(2048)] } } };
    expect(MaterialDefSchema.safeParse(m).success).toBe(true);
  });

  it("refuse une résolution non croissante, une liste vide, une carte inconnue", () => {
    expect(MaterialDefSchema.safeParse({ ...base(), files: { baseColor: { full: [full(2048), full(1024)] } } }).success).toBe(false);
    expect(MaterialDefSchema.safeParse({ ...base(), files: { baseColor: { full: [full(2048), full(2048)] } } }).success).toBe(false);
    expect(MaterialDefSchema.safeParse({ ...base(), files: { baseColor: { full: [] } } }).success).toBe(false);
    expect(MaterialDefSchema.safeParse({ ...base(), files: { albedo: { full: [full(1024)] } } }).success).toBe(false);
  });

  it("une référence de fichier exige https, une empreinte SHA-256 et une taille positive", () => {
    const ok = { uri: "https://dl.polyhaven.org/file/a.jpg", sha256: sha, bytes: 12 };
    expect(FileRefSchema.safeParse(ok).success).toBe(true);
    expect(FileRefSchema.safeParse({ ...ok, uri: "http://dl.polyhaven.org/file/a.jpg" }).success).toBe(false);
    expect(FileRefSchema.safeParse({ ...ok, uri: "terraloom-starter:materials/a.jpg" }).success).toBe(false);
    expect(FileRefSchema.safeParse({ ...ok, uri: "https:///a.jpg" }).success).toBe(false);
    expect(FileRefSchema.safeParse({ ...ok, sha256: "A".repeat(64) }).success).toBe(false);
    expect(FileRefSchema.safeParse({ ...ok, bytes: 0 }).success).toBe(false);
  });

  it("nomme les familles de surfaces naturelles", () => {
    expect([...NATURAL_PBR_FAMILIES]).toEqual(["bark", "foliage", "ground", "rock"]);
  });
});

describe("contrats 2.2.0 — couvert de sol 3D (lot 3B)", () => {
  const forest = (): BiomeRule => structuredClone(MOCK_CATALOG.biomes[0] as BiomeRule);
  const layer = (channel: CoverLayer["channel"]): CoverLayer => ({
    channel,
    assetIds: ["veg.ground.grass_a"],
    densityPerM2: 6,
    groundRoles: ["base"],
    slopeDeg: [0, 35],
    moisture: null,
    canopy: [0, 0.5],
    avoid: { roadsM: 0.5, waterM: 0.5 },
  });

  it("un biome sans `coverLayers` reste valide ; un canal au plus par couche, quatre canaux connus", () => {
    expect(COVER_CHANNELS).toEqual(["grass", "fern", "debris", "moss"]);
    expect(BiomeRuleSchema.safeParse(forest()).success).toBe(true);
    expect(BiomeRuleSchema.safeParse({ ...forest(), coverLayers: [layer("grass"), layer("moss")] }).success).toBe(true);
    expect(BiomeRuleSchema.safeParse({ ...forest(), coverLayers: [layer("grass"), layer("grass")] }).success).toBe(false);
    expect(BiomeRuleSchema.safeParse({ ...forest(), coverLayers: [{ ...layer("grass"), channel: "flowers" }] }).success).toBe(false);
    expect(CoverLayerSchema.safeParse({ ...layer("fern"), densityPerM2: 0 }).success).toBe(false);
    expect(CoverLayerSchema.safeParse({ ...layer("fern"), assetIds: [] }).success).toBe(false);
  });

  it("rôle de sol `canopy` et carte `opacity` facultative (un matériau 2.1 se relit tel quel)", () => {
    const b = forest();
    b.terrainLayers = b.terrainLayers.map((r) => (r.role === "wet" ? { ...r, role: "canopy" } : r));
    expect(BiomeRuleSchema.safeParse(b).success).toBe(true);
    const m = structuredClone(MOCK_CATALOG.materials[0] as MaterialDef);
    expect(MaterialDefSchema.safeParse(m).success).toBe(true);
    expect(MaterialDefSchema.safeParse({ ...m, maps: { ...m.maps, opacity: "materials/x/opacity.png" } }).success).toBe(true);
    expect(MaterialDefSchema.safeParse({ ...m, maps: { ...m.maps, opacity: null } }).success).toBe(true);
  });

  it("couvert de la solution : densités RGBA à la taille annoncée ; absent ou null accepté", () => {
    const t = MOCK_WORLD_SOLUTION.terrain;
    const cover = { resolution: 4, layers: [{ channel: "grass" as const, assetIds: ["a.b"], densityPerM2: 2 }], density: new Uint8Array(64) };
    expect(TerrainSchema.safeParse(t).success).toBe(true);
    expect(TerrainSchema.safeParse({ ...t, cover: null }).success).toBe(true);
    expect(TerrainSchema.safeParse({ ...t, cover }).success).toBe(true);
    expect(TerrainSchema.safeParse({ ...t, cover: { ...cover, density: new Uint8Array(63) } }).success).toBe(false);
    expect(TerrainSchema.safeParse({ ...t, cover: { ...cover, layers: [cover.layers[0], cover.layers[0]] } }).success).toBe(false);
  });

  it("format de paquet : 2.0 et 2.1 lus ; `terrain.cover` facultatif avec le placement de chaque asset", () => {
    expect(WORLD_PACKAGE_READABLE_FORMAT_VERSIONS).toEqual(["2.0", "2.1", "2.2", "2.3"]);
    const cover = WorldPackageManifestSchema.shape.terrain.shape.cover;
    const ok = { uri: "terrain/cover_0.png", resolution: 8, layers: [{ channel: "grass", densityPerM2: 2, assets: [{ id: "a.b", scaleRange: [0.8, 1.2], alignToSlope: 0, sinkDepthM: 0.02 }] }] };
    expect(cover.safeParse(undefined).success).toBe(true);
    expect(cover.safeParse(ok).success).toBe(true);
    expect(cover.safeParse({ ...ok, layers: [{ ...ok.layers[0], assets: [] }] }).success).toBe(false);
    expect(WorldPackageManifestSchema.shape.formatVersion.safeParse("2.0").success).toBe(true);
    expect(WorldPackageManifestSchema.shape.formatVersion.safeParse("3.0").success).toBe(false);
  });
});

describe("contrats 2.3.0 — masques du relief (lot R1)", () => {
  it("huit canaux dans un ordre fixe ; des masques à la taille de la grille, absents ou null acceptés", () => {
    expect(TERRAIN_MASK_CHANNELS).toEqual(["flow", "wetness", "sediment", "scree", "slope", "curvature", "rock", "bank"]);
    const t = MOCK_WORLD_SOLUTION.terrain;
    const n = t.resolution;
    expect(TerrainSchema.safeParse({ ...t, masks: null }).success).toBe(true);
    expect(TerrainSchema.safeParse({ ...t, masks: { resolution: n, data: new Uint8Array(n * n * 8) } }).success).toBe(true);
    expect(TerrainSchema.safeParse({ ...t, masks: { resolution: n, data: new Uint8Array(n * n * 8 - 1) } }).success).toBe(false);
    expect(TerrainSchema.safeParse({ ...t, masks: { resolution: n + 1, data: new Uint8Array((n + 1) * (n + 1) * 8) } }).success).toBe(false);
  });

  it("format de paquet 2.2 : `terrain.masks` facultatif, canaux nommés, deux images au plus", () => {
    const masks = WorldPackageManifestSchema.shape.terrain.shape.masks;
    const ok = { resolution: 9, maps: [{ uri: "terrain/masks_0.png", channels: ["flow", "wetness", "sediment", "scree"] }, { uri: "terrain/masks_1.png", channels: ["slope", "curvature", "rock", "bank"] }] };
    expect(masks.safeParse(undefined).success).toBe(true);
    expect(masks.safeParse(ok).success).toBe(true);
    expect(masks.safeParse({ ...ok, maps: [{ uri: "x.png", channels: ["moisture"] }] }).success).toBe(false);
    expect(masks.safeParse({ ...ok, maps: [] }).success).toBe(false);
    expect(WorldPackageManifestSchema.shape.formatVersion.safeParse("2.2").success).toBe(true);
  });

  it("décodage des masques en unités physiques", () => {
    expect(decodeTerrainMask("flow", 0)).toBe(1);
    expect(decodeTerrainMask("flow", 120)).toBe(1024);
    expect(decodeTerrainMask("wetness", 0)).toBe(TERRAIN_MASK_ENCODING.twiMin);
    expect(decodeTerrainMask("wetness", 255)).toBe(TERRAIN_MASK_ENCODING.twiMax);
    expect(decodeTerrainMask("sediment", 255)).toBe(4);
    expect(decodeTerrainMask("scree", 0)).toBe(0);
    expect(decodeTerrainMask("slope", 0)).toBe(0);
    expect(decodeTerrainMask("slope", 255)).toBeCloseTo(90, 9);
    expect(decodeTerrainMask("curvature", 127.5)).toBe(0);
    expect(decodeTerrainMask("curvature", 200)).toBeGreaterThan(0);
    expect(decodeTerrainMask("curvature", 50)).toBeLessThan(0);
    expect(decodeTerrainMask("rock", 255)).toBe(1);
    expect(decodeTerrainMask("bank", 51)).toBeCloseTo(0.2, 9);
  });
});

describe("contrats 2.4.0 — sols (lot R2)", () => {
  const forest = (): BiomeRule => structuredClone(MOCK_CATALOG.biomes[0] as BiomeRule);
  it("rôles `scree` et `bed` ajoutés ; un biome 2.3 se relit tel quel", () => {
    expect(BiomeRuleSchema.safeParse(forest()).success).toBe(true);
    const b = forest();
    b.terrainLayers = [...b.terrainLayers, { materialId: "ground.rock.granite", role: "scree", slopeDeg: null, altitudeM: null, weight: 1 }, { materialId: "ground.dirt.packed", role: "bed", slopeDeg: null, altitudeM: null, weight: 1 }];
    expect(BiomeRuleSchema.safeParse(b).success).toBe(true);
    expect(BiomeRuleSchema.safeParse({ ...b, terrainLayers: [{ ...b.terrainLayers[0], role: "gravel" }] }).success).toBe(false);
  });
  it("huit couches de sol au plus par biome (quatre auparavant), comme `Terrain.layers`", () => {
    const b = forest();
    const layer = b.terrainLayers[0]!;
    expect(BiomeRuleSchema.safeParse({ ...b, terrainLayers: Array.from({ length: 8 }, () => layer) }).success).toBe(true);
    expect(BiomeRuleSchema.safeParse({ ...b, terrainLayers: Array.from({ length: 9 }, () => layer) }).success).toBe(false);
  });
});

describe("contrats 2.5.0 — écologie (lot E1)", () => {
  const forest = (): BiomeRule => structuredClone(MOCK_CATALOG.biomes[0] as BiomeRule);
  const ecology = {
    stratum: "canopy" as const,
    niche: { moisture: { optimum: 0.6, tolerance: 0.4 }, slopeDeg: null, light: { optimum: 0.4, tolerance: 0.5 }, altitude: null },
    shadeTolerance: 0.5,
    dispersal: { meanM: 15, longShare: 0.05 },
  };
  it("niche, strate et dispersion facultatives par couche ; un biome 2.4 se relit tel quel", () => {
    const b = forest();
    expect(BiomeRuleSchema.safeParse(b).success).toBe(true);
    const layer = b.scatterLayers[0]!;
    expect(ScatterLayerSchema.safeParse({ ...layer, ecology }).success).toBe(true);
    expect(ScatterLayerSchema.safeParse({ ...layer, ecology: { ...ecology, stratum: "herb" } }).success).toBe(false);
    expect(ScatterLayerSchema.safeParse({ ...layer, ecology: { ...ecology, niche: { ...ecology.niche, light: { optimum: 0.4, tolerance: 0 } } } }).success).toBe(false);
    expect(ScatterLayerSchema.safeParse({ ...layer, ecology: { ...ecology, dispersal: { meanM: 15, longShare: 1.5 } } }).success).toBe(false);
  });
  it("trouées du peuplement facultatives par biome", () => {
    const b = forest();
    expect(BiomeRuleSchema.safeParse({ ...b, stand: { gapShare: 0.12, gapRadiusM: [8, 30] } }).success).toBe(true);
    expect(BiomeRuleSchema.safeParse({ ...b, stand: { gapShare: 0.95, gapRadiusM: [8, 30] } }).success).toBe(false);
    expect(BiomeRuleSchema.safeParse({ ...b, stand: { gapShare: 0.1, gapRadiusM: [30, 8] } }).success).toBe(false);
  });
});

describe("contrats 2.6.0 — minéral et bois mort (lot S1)", () => {
  const forest = (): BiomeRule => structuredClone(MOCK_CATALOG.biomes[0] as BiomeRule);
  const debris = { origin: "scree" as const, sorting: 0.8, burial: [0.1, 0.35] as [number, number], decay: [0, 0.4] as [number, number] };
  it("débris facultatifs par couche, origines nommées, bornes d'enfouissement et de décomposition", () => {
    expect(DEBRIS_ORIGINS).toEqual(["scree", "rockfall", "blockfield", "windthrow", "mortality"]);
    const b = forest();
    const layer = b.scatterLayers[0]!;
    expect(ScatterLayerSchema.safeParse(layer).success).toBe(true);
    expect(ScatterLayerSchema.safeParse({ ...layer, debris }).success).toBe(true);
    expect(ScatterLayerSchema.safeParse({ ...layer, debris: { ...debris, origin: "avalanche" } }).success).toBe(false);
    expect(ScatterLayerSchema.safeParse({ ...layer, debris: { ...debris, burial: [0.1, 0.95] } }).success).toBe(false);
    expect(ScatterLayerSchema.safeParse({ ...layer, debris: { ...debris, decay: [0.6, 0.2] } }).success).toBe(false);
    expect(ScatterLayerSchema.safeParse({ ...layer, debris: { ...debris, sorting: 1.2 } }).success).toBe(false);
    expect(BiomeRuleSchema.safeParse({ ...b, scatterLayers: [{ ...layer, debris }] }).success).toBe(true);
  });
  it("budgets des rochers et du bois mort relevés à 12 000 triangles", () => {
    expect(ASSET_STANDARD.maxTriangles.rock).toBe(12000);
    expect(ASSET_STANDARD.maxTriangles.prop).toBe(12000);
  });
  it("état de surface par instance facultatif (count × 4 octets), lu dans le paquet 2.3", () => {
    expect(INSTANCE_SURFACE_LAYOUT).toBe("MOSS_DECAY_WET_U8x4");
    const batch = MOCK_WORLD_SOLUTION.instances[0]!;
    expect(InstanceBatchSchema.safeParse(batch).success).toBe(true);
    expect(InstanceBatchSchema.safeParse({ ...batch, surface: null }).success).toBe(true);
    expect(InstanceBatchSchema.safeParse({ ...batch, surface: new Uint8Array(batch.count * 4) }).success).toBe(true);
    expect(InstanceBatchSchema.safeParse({ ...batch, surface: new Uint8Array(batch.count * 4 + 1) }).success).toBe(false);
    const pb = PackageInstanceBatchSchema;
    const ok = { assetIndex: 0, chunk: [0, 0], layer: "rock", count: 2, layout: "TRS_F32_10", buffer: "instances", byteOffset: 0, tintsByteOffset: null, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, castShadows: true, collision: false };
    expect(pb.safeParse(ok).success).toBe(true);
    expect(pb.safeParse({ ...ok, surfaceByteOffset: 80 }).success).toBe(true);
    expect(pb.safeParse({ ...ok, surfaceByteOffset: null }).success).toBe(true);
    expect(WorldPackageManifestSchema.shape.formatVersion.safeParse("2.3").success).toBe(true);
  });
  it("la tâche gelée « biome.author » garde la forme 2.4 (ni écologie ni débris)", () => {
    const layer = { ...forest().scatterLayers[0]!, debris };
    const item = { ...forest(), scatterLayers: [layer] };
    delete (item as { stand?: unknown }).stand;
    delete (item as { coverLayers?: unknown }).coverLayers;
    const parsed = TASK_RESULT_SCHEMAS["biome.author"].safeParse({ item });
    expect(parsed.success && "debris" in (parsed.data.item.scatterLayers[0] ?? {})).toBe(false);
  });
});
