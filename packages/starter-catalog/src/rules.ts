/**
 * Matériaux, biomes, kit architectural et ambiances de départ. Les identifiants de biomes et de styles
 * sont ceux de la taxonomie (supabase/schema.sql §12) ; une entrée publiée du même identifiant l'emporte.
 */
import type { BiomeRule, Color, CoverLayer, LightingPreset, MaterialDef, Range, ScatterDebris, ScatterEcology, ScatterLayer, StyleKit, TerrainLayerRule, TextureFile } from "@terraloom/contracts";
import { STARTER_N2_TEXTURES, starterFileUri } from "./files";
import { STARTER_MODEL_SCAN_FILES, STARTER_MODEL_SCAN_MEANS } from "./models.generated";
import { STARTER_SCAN_FILES, STARTER_SCAN_MEANS } from "./sources.generated";

// ---------- matériaux (rendu de secours ; les surfaces de la forêt tempérée texturées par des scans CC0) ----------

/** Classes rendues en cartes à découpe alpha, double face, éclairées par l'arrière (et dépliées en atlas). */
export const isFoliageClass = (pbrClass: string): boolean => pbrClass.startsWith("foliage.");

function material(id: string, title: string, pbrClass: string, baseColor: Color, roughness: number, metallic: number, tilingM: number): MaterialDef {
  const foliage = isFoliageClass(pbrClass);
  return {
    id,
    title,
    pbrClass,
    maps: { baseColor: null, normal: null, orm: null, height: null, emissive: null },
    tilingM,
    alphaMode: foliage ? "mask" : "opaque",
    alphaCutoff: 0.5,
    doubleSided: foliage,
    translucency: foliage ? 0.35 : 0,
    fallback: { baseColor, roughness, metallic },
    resolutionPx: 2048,
    source: { provider: "procedural", url: null, license: "CC0-1.0" },
  };
}

type MapName = "baseColor" | "normal" | "orm" | "opacity" | "height";

/**
 * Matériau texturé par un scan CC0 (ARCHITECTURE.md §2.4) : aperçus N0 livrés avec le socle
 * (`files/materials/<id>/<carte>.<ext>`) et, s'il y en a, versions complètes N1 chez l'éditeur (scans de
 * textures, `sources.generated.ts` ; textures des scans de modèles, `models.generated.ts`) ou N2 sur la
 * release du socle (textures composées par Terraloom). La couleur de secours est la moyenne linéaire de
 * l'aperçu : un rendu sans texture garde la même teinte.
 */
function scanned(m: MaterialDef, maps: Partial<Record<MapName, "jpg" | "png">>, resolutionPx: number, source: MaterialDef["source"]): MaterialDef {
  const next = { ...m.maps };
  for (const [map, ext] of Object.entries(maps) as Array<[MapName, "jpg" | "png"]>) next[map] = starterFileUri(`materials/${m.id}/${map}.${ext}`);
  const own = <T>(table: Readonly<Record<string, T>>): T | undefined => (Object.hasOwn(table, m.id) ? table[m.id] : undefined);
  const mean = own(STARTER_SCAN_MEANS) ?? own(STARTER_MODEL_SCAN_MEANS);
  const full = own(STARTER_SCAN_FILES) ?? own(STARTER_MODEL_SCAN_FILES);
  const n2 = own(STARTER_N2_TEXTURES);
  const out: MaterialDef = { ...m, maps: next, resolutionPx, source, ...(mean ? { fallback: { ...m.fallback, baseColor: [mean[0], mean[1], mean[2]] } } : {}) };
  if (full || n2) {
    const files: NonNullable<MaterialDef["files"]> = {};
    for (const map of Object.keys(maps) as MapName[]) {
      const versions = [...((full as Partial<Record<MapName, readonly TextureFile[]>> | undefined)?.[map] ?? []), ...((n2 as Partial<Record<MapName, readonly TextureFile[]>> | undefined)?.[map] ?? [])];
      if (versions.length > 0) files[map] = { full: versions.map((f) => ({ ...f })) };
    }
    out.files = files;
  }
  return out;
}

const JPG3 = { baseColor: "jpg", normal: "jpg", orm: "jpg" } as const;
/** Sols du terrain : les trois cartes et la hauteur (`disp` de l'éditeur), lue par le mélange par hauteur [lot R2]. */
const GROUND_MAPS = { baseColor: "jpg", normal: "jpg", orm: "jpg", height: "jpg" } as const;
/** Couvert de sol : couleur et ORM en JPG, couverture en PNG gris (aperçu sans perte). */
const COVER_MAPS = { baseColor: "jpg", opacity: "png", orm: "jpg" } as const;
const polyhaven = (slug: string): MaterialDef["source"] => ({ provider: "polyhaven", url: `https://polyhaven.com/a/${slug}`, license: "CC0-1.0" });

export const STARTER_MATERIALS: MaterialDef[] = [
  // sols : scans Poly Haven (JPG 1K et 2K publiés tels quels, aperçus 512 px dans le socle) ; une répétition = la taille de l'échantillon.
  // « Forest Ground 01 » (Rob Tuytel), 2 m × 2 m : herbe verte, sans tapis de feuilles mortes.
  scanned(material("ground.grass.meadow", "Herbe de prairie", "ground.grass", [0.2, 0.22, 0.1], 0.8, 0, 2), GROUND_MAPS, 2048, polyhaven("forrest_ground_01")),
  material("ground.grass.dry", "Herbe sèche", "ground.grass", [0.42, 0.37, 0.17], 0.95, 0, 4),
  // « Forest Leaves 02 » (Rob Tuytel), 3 m × 3 m.
  scanned(material("ground.forest.litter", "Litière forestière", "ground.forest", [0.297, 0.179, 0.057], 0.93, 0, 3), GROUND_MAPS, 2048, polyhaven("forest_leaves_02")),
  // « Mossy Rock » (Rob Tuytel), 3 m × 3 m : roche grise à mousses et lichens.
  scanned(material("ground.rock.granite", "Roche affleurante", "ground.rock", [0.2, 0.2, 0.15], 0.85, 0, 3), GROUND_MAPS, 2048, polyhaven("mossy_rock")),
  // « Dirt Floor » (eye-candy.xyz), 2,07 m × 2,07 m.
  scanned(material("ground.dirt.packed", "Terre battue", "ground.dirt", [0.474, 0.264, 0.129], 0.92, 0, 2.07), GROUND_MAPS, 2048, polyhaven("dirt_floor")),
  // lot R2 : éboulis, berge et lit de ruisseau (Rob Tuytel, Poly Haven).
  // « Rock Ground 02 », 3 m × 3 m : pierres anguleuses et gravier, sans terre.
  scanned(material("ground.rock.scree", "Éboulis", "ground.rock", [0.3, 0.28, 0.25], 0.9, 0, 3), GROUND_MAPS, 2048, polyhaven("rock_ground_02")),
  // « Brown Mud Rocks 01 », 1,3 m × 1,3 m : boue de berge, gravier et pierres, mousses.
  scanned(material("ground.mud.bank", "Berge boueuse", "ground.dirt", [0.15, 0.12, 0.08], 0.75, 0, 1.3), GROUND_MAPS, 2048, polyhaven("brown_mud_rocks_01")),
  // « River Small Rocks » (avec Rico Cilliers), 2,9 m × 2,9 m : galets de ruisseau.
  scanned(material("ground.river.pebbles", "Galets de ruisseau", "ground.rock", [0.25, 0.23, 0.2], 0.7, 0, 2.9), GROUND_MAPS, 2048, polyhaven("river_small_rocks")),
  material("ground.sand.dune", "Sable", "ground.sand", [0.62, 0.49, 0.3], 0.97, 0, 4),
  material("ground.mud.marsh", "Vase", "ground.dirt", [0.14, 0.12, 0.08], 0.7, 0, 3),
  // couvert de sol 3D (lot 3B) : textures de modèles Poly Haven (couleur, couverture « Alpha », ARM), atlas
  // visés tels quels par les cartes générées (UV `atlas`) ; aperçus 512 px dans le socle, JPG 1K et 2K chez l'éditeur.
  // « Grass Medium 01 » (Rob Tuytel, Rico Cilliers) : couleur VERTE (« dry_diff », sèche, gardée en réserve).
  { ...scanned(material("foliage.grass.meadow", "Herbe des prés", "foliage.grass", [0.1, 0.16, 0.04], 0.75, 0, 1), COVER_MAPS, 2048, polyhaven("grass_medium_01")), translucency: 0.45 },
  // « Fern 02 ».
  { ...scanned(material("foliage.fern.green", "Fougère", "foliage.fern", [0.08, 0.15, 0.03], 0.7, 0, 1), COVER_MAPS, 2048, polyhaven("fern_02")), translucency: 0.4 },
  // « Moss 01 ».
  { ...scanned(material("foliage.moss.green", "Mousse", "foliage.moss", [0.09, 0.13, 0.03], 0.85, 0, 1), COVER_MAPS, 2048, polyhaven("moss_01")), translucency: 0.25 },
  // « Dry Branches Medium 01 » : écorce de branches mortes (brindilles du couvert).
  scanned(material("bark.branch.dry", "Branches mortes", "bark.branch", [0.1, 0.08, 0.06], 0.9, 0, 1), { baseColor: "jpg", orm: "jpg" }, 2048, polyhaven("dry_branches_medium_01")),
  // bâti et végétation
  material("wood.planks.aged", "Planches vieillies", "wood.planks", [0.33, 0.21, 0.12], 0.8, 0, 2),
  material("stone.masonry.rough", "Maçonnerie brute", "stone.masonry", [0.45, 0.43, 0.4], 0.88, 0, 2.5),
  material("roof.thatch.straw", "Chaume", "roof.thatch", [0.55, 0.43, 0.2], 0.97, 0, 2),
  material("plaster.lime.white", "Enduit à la chaux", "plaster.lime", [0.78, 0.74, 0.66], 0.9, 0, 3),
  // Écorce : Poly Haven « Bark Brown 02 », échantillon de 1 m × 1 m.
  scanned(material("bark.oak.rough", "Écorce", "bark.rough", [0.081, 0.061, 0.04], 0.95, 0, 1), JPG3, 2048, polyhaven("bark_brown_02")),
  // Rameau composé à partir de feuilles scannées (ambientCG « Leaf Set 009 ») : fichier dérivé, version
  // complète 1K en N2 (release du socle, lot 3C), aperçu de 512 px en N0.
  scanned(material("foliage.broadleaf.green", "Feuillage caduc", "foliage.broadleaf", [0.07, 0.141, 0.023], 0.7, 0, 1), { baseColor: "png", normal: "jpg", orm: "jpg" }, 1024, {
    provider: "ambientcg",
    url: "https://ambientcg.com/a/LeafSet009",
    license: "CC0-1.0",
  }),
  material("foliage.conifer.dark", "Aiguilles de conifère", "foliage.conifer", [0.04, 0.13, 0.06], 0.75, 0, 1),
  // Scans de MODÈLES (lot 3C) : textures propres à chaque modèle, visées par ses UV d'origine (« atlas »),
  // JPG 1K et 2K chez l'éditeur (N1), aperçus de 256 px dans le socle (N0) ; géométrie en N2.
  scanned(material("rock.scan.boulder_01", "Bloc rocheux (scan)", "rock.boulder", [0.3, 0.25, 0.2], 0.9, 0, 1), JPG3, 2048, polyhaven("boulder_01")),
  scanned(material("bark.scan.tree_stump_01", "Souche (scan)", "bark.stump", [0.2, 0.16, 0.12], 0.9, 0, 1), JPG3, 2048, polyhaven("tree_stump_01")),
  scanned(material("bark.scan.dead_tree_trunk", "Tronc mort (scan)", "bark.deadwood", [0.2, 0.17, 0.14], 0.9, 0, 1), JPG3, 2048, polyhaven("dead_tree_trunk")),
  { ...scanned(material("foliage.scan.shrub_02", "Buisson (scan)", "foliage.shrub", [0.12, 0.15, 0.06], 0.75, 0, 1), { baseColor: "jpg", normal: "jpg", orm: "jpg", opacity: "png" }, 2048, polyhaven("shrub_02")), translucency: 0.35 },
  // lot S1 : rochers et bois mort scannés (Poly Haven, CC0), textures de chaque planche en N1 chez l'éditeur.
  scanned(material("rock.scan.rock_moss_set_01", "Rochers moussus (scan)", "rock.mossy", [0.2, 0.2, 0.15], 0.9, 0, 1), JPG3, 2048, polyhaven("rock_moss_set_01")),
  scanned(material("rock.scan.rock_moss_set_02", "Rochers moussus (scan)", "rock.mossy", [0.2, 0.2, 0.15], 0.9, 0, 1), JPG3, 2048, polyhaven("rock_moss_set_02")),
  scanned(material("rock.scan.rock_07", "Pierre (scan)", "rock.stone", [0.3, 0.28, 0.25], 0.9, 0, 1), JPG3, 2048, polyhaven("rock_07")),
  scanned(material("rock.scan.rock_09", "Pierre (scan)", "rock.stone", [0.3, 0.28, 0.25], 0.9, 0, 1), JPG3, 2048, polyhaven("rock_09")),
  scanned(material("rock.scan.rock_face_01", "Bloc de paroi (scan)", "rock.face", [0.3, 0.28, 0.25], 0.9, 0, 1), JPG3, 2048, polyhaven("rock_face_01")),
  scanned(material("rock.scan.rock_face_02", "Bloc de paroi (scan)", "rock.face", [0.3, 0.28, 0.25], 0.9, 0, 1), JPG3, 2048, polyhaven("rock_face_02")),
  scanned(material("bark.scan.tree_stump_02", "Souche (scan)", "bark.stump", [0.2, 0.16, 0.12], 0.9, 0, 1), JPG3, 2048, polyhaven("tree_stump_02")),
  scanned(material("bark.scan.dead_tree_trunk_02", "Tronc mort (scan)", "bark.deadwood", [0.2, 0.17, 0.14], 0.9, 0, 1), JPG3, 2048, polyhaven("dead_tree_trunk_02")),
  scanned(material("bark.scan.dry_branches_medium_01", "Branches tombées (scan)", "bark.branch", [0.1, 0.08, 0.06], 0.9, 0, 1), JPG3, 2048, polyhaven("dry_branches_medium_01")),
  material("metal.iron.wrought", "Fer forgé", "metal.iron", [0.2, 0.2, 0.21], 0.55, 1, 1),
];

// ---------- biomes ----------

const ground = (materialId: string, role: TerrainLayerRule["role"], weight = 1, slopeDeg: Range | null = null, altitudeM: Range | null = null): TerrainLayerRule => ({ materialId, role, slopeDeg, altitudeM, weight });

function layer(id: string, assetTags: string[], densityPerHa: number, minSpacingM: number, priority: number, o: Partial<ScatterLayer> = {}): ScatterLayer {
  return { id, assetTags, assetIds: [], densityPerHa, minSpacingM, priority, clustering: 0.5, slopeDeg: [0, 35], altitudeM: null, moisture: null, avoid: { roadsM: 2, buildingsM: 3, waterM: 1 }, ...o };
}
const TREES = { avoid: { roadsM: 4, buildingsM: 6, waterM: 3 } };

/**
 * Couche d'une espèce (lot E1) : ses assets par tags (un asset publié de la même espèce la rejoint), sa niche,
 * sa strate et sa dispersion ; pas de bruit de bosquets.
 */
function species(id: string, assetTags: string[], densityPerHa: number, minSpacingM: number, priority: number, o: Partial<ScatterLayer>, ecology: ScatterEcology): ScatterLayer {
  return layer(id, assetTags, densityPerHa, minSpacingM, priority, { clustering: 0, ...o, ecology });
}

/** Couche de couvert de sol (lot 3B) : densité en individus par m², sols, bandes de pente, d'humidité et d'ombre. */
function cover(channel: CoverLayer["channel"], assetIds: string[], densityPerM2: number, groundRoles: CoverLayer["groundRoles"], o: Partial<CoverLayer> = {}): CoverLayer {
  return { channel, assetIds, densityPerM2, groundRoles, slopeDeg: [0, 35], moisture: null, canopy: [0, 1], avoid: { roadsM: 0.5, waterM: 0.6 }, ...o };
}
const ROCKS: Partial<ScatterLayer> = { slopeDeg: [6, 50], avoid: { roadsM: 2, buildingsM: 4, waterM: 0 } };

/**
 * Couche de débris naturels (lot S1) : rochers ou bois mort liés à leur origine (relief, peuplement), pas de bruit
 * de bosquets sauf pour le chaos de blocs (amas).
 */
function debris(id: string, assetTags: string[], densityPerHa: number, minSpacingM: number, priority: number, o: Partial<ScatterLayer>, d: ScatterDebris): ScatterLayer {
  return layer(id, assetTags, densityPerHa, minSpacingM, priority, { clustering: 0, slopeDeg: [0, 60], avoid: { roadsM: 1.5, buildingsM: 3, waterM: 0.5 }, ...o, debris: d });
}

export const STARTER_BIOMES: BiomeRule[] = [
  {
    id: "temperate_forest",
    title: "Forêt tempérée",
    description: "Chênaie claire mêlée de bouleaux, sous-bois de noisetiers, de plaine et de colline.",
    climate: { temperatureC: [4, 20], moisture: [0.35, 0.85], altitudeM: [0, 900] },
    // Litière sous les houppiers (rôle `canopy`, d'après les arbres posés), prairie ailleurs ; roche à nu,
    // éboulis, berge et lit du ruisseau d'après le relief (lot R2).
    terrainLayers: [
      ground("ground.grass.meadow", "base"),
      ground("ground.forest.litter", "canopy"),
      ground("ground.mud.bank", "shore", 0.9),
      ground("ground.rock.granite", "slope", 1, [30, 90]),
      ground("ground.rock.scree", "scree"),
      ground("ground.river.pebbles", "bed"),
      ground("ground.dirt.packed", "path"),
    ],
    // Une couche par espèce, avec sa niche (lot E1) : la canopée (chêne, bouleau) puis la strate arbustive
    // (noisetier, buisson d'ombre) sont résolues ensemble, par dispersion des graines et compétition.
    // Chêne : sols frais et profonds, bas et milieu de versant, tolère le couvert fermé. Bouleau : pionnier
    // de lumière (lisières, trouées, rives), sols humides ou pauvres, graines portées par le vent.
    // Noisetier : lisières et sous-bois clairs. Buisson d'ombre : sous-bois fermé et frais.
    scatterLayers: [
      species("oak", ["tree", "oak"], 150, 5, 100, { ...TREES, slopeDeg: [0, 32] }, {
        stratum: "canopy",
        niche: { moisture: { optimum: 0.55, tolerance: 0.5 }, slopeDeg: { optimum: 6, tolerance: 32 }, light: { optimum: 0.3, tolerance: 0.75 }, altitude: { optimum: 0.35, tolerance: 0.75 } },
        shadeTolerance: 0.45,
        dispersal: { meanM: 14, longShare: 0.04 },
      }),
      species("birch", ["tree", "birch"], 120, 4.5, 99, { ...TREES, slopeDeg: [0, 34] }, {
        stratum: "canopy",
        niche: { moisture: { optimum: 0.75, tolerance: 0.6 }, slopeDeg: { optimum: 10, tolerance: 34 }, light: { optimum: 0.65, tolerance: 0.6 }, altitude: null },
        shadeTolerance: 0.1,
        dispersal: { meanM: 35, longShare: 0.15 },
      }),
      species("hazel", ["bush", "hazel"], 60, 2.2, 50, {}, {
        stratum: "shrub",
        niche: { moisture: { optimum: 0.55, tolerance: 0.5 }, slopeDeg: { optimum: 8, tolerance: 34 }, light: { optimum: 0.6, tolerance: 0.45 }, altitude: null },
        shadeTolerance: 0.5,
        dispersal: { meanM: 8, longShare: 0.05 },
      }),
      species("shade-shrub", ["bush", "shade"], 55, 2, 49, {}, {
        stratum: "shrub",
        niche: { moisture: { optimum: 0.6, tolerance: 0.5 }, slopeDeg: { optimum: 10, tolerance: 34 }, light: { optimum: 0.2, tolerance: 0.4 }, altitude: null },
        shadeTolerance: 0.85,
        dispersal: { meanM: 6, longShare: 0.04 },
      }),
      // Bois mort (lot S1) : chablis des trouées (troncs couchés dans le sens de la tempête, galettes de racines,
      // souches cassées) puis mortalité sous la futaie fermée (troncs, branches, souches) ; ≈ 30 à 60 pièces/ha.
      debris("windthrow", ["deadwood", "windthrow"], 45, 2, 86, {}, { origin: "windthrow", sorting: 0, burial: [0.05, 0.3], decay: [0, 0.9] }),
      debris("deadwood", ["deadwood", "fallen"], 70, 2, 85, { slopeDeg: [0, 40] }, { origin: "mortality", sorting: 0, burial: [0.05, 0.35], decay: [0.1, 1] }),
      // Minéral (lot S1) : blocs tombés au pied des parois, chaos de blocs moussus du substrat affleurant (en amas),
      // éboulis triés par la chute sur les dépôts du glissement thermique.
      debris("rockfall", ["rock", "rockfall"], 30, 3, 84, { slopeDeg: [0, 42] }, { origin: "rockfall", sorting: 0.6, burial: [0.1, 0.3], decay: [0.2, 0.8] }),
      debris("blocks", ["rock", "block"], 140, 1.6, 83, { clustering: 0.85, slopeDeg: [3, 45] }, { origin: "blockfield", sorting: 0, burial: [0.15, 0.45], decay: [0.5, 1] }),
      debris("scree", ["rock", "scree"], 9000, 0.45, 82, { slopeDeg: [12, 52] }, { origin: "scree", sorting: 0.75, burial: [0.05, 0.25], decay: [0, 0.4] }),
    ],
    // Trouées de chablis (lot E1) : ≈ 12 % de la surface, 9 à 26 m de rayon.
    stand: { gapShare: 0.12, gapRadiusM: [9, 26] },
    // Couvert de sol 3D : herbe au soleil, fougères en lisière et sous-bois, brindilles et mousse à l'ombre.
    // Sous les houppiers, fougères + mousse + brindilles ≈ 7 individus/m², comme l'herbe de la prairie.
    coverLayers: [
      cover("grass", ["starter.cover.grass_clump", "starter.cover.grass_tuft"], 10, ["base"], { slopeDeg: [0, 32], canopy: [0, 0.45], avoid: { roadsM: 0.3, waterM: 0.6 } }),
      cover("fern", ["starter.cover.fern"], 2.8, ["base", "canopy"], { slopeDeg: [0, 38], moisture: [0.3, 1], canopy: [0.25, 1], avoid: { roadsM: 0.8, waterM: 0.8 } }),
      cover("debris", ["starter.cover.twigs"], 1.1, ["canopy"], { canopy: [0.35, 1], avoid: { roadsM: 0.3, waterM: 1 } }),
      cover("moss", ["starter.cover.moss"], 4, ["canopy", "slope"], { slopeDeg: [0, 55], moisture: [0.35, 1], canopy: [0.35, 1], avoid: { roadsM: 0.3, waterM: 0.3 } }),
    ],
    ambience: { fogDensityScale: 1.1, tint: null },
  },
  {
    id: "alpine_meadow",
    title: "Prairie d'altitude",
    description: "Pelouses rases, pins épars et pierriers au-dessus de la forêt.",
    climate: { temperatureC: [-4, 10], moisture: [0.2, 0.7], altitudeM: [80, 2400] },
    terrainLayers: [
      ground("ground.grass.meadow", "base"),
      ground("ground.rock.granite", "slope", 1.4, [20, 90]),
      ground("ground.rock.scree", "scree"),
      ground("ground.river.pebbles", "bed"),
      ground("ground.rock.granite", "peak", 1, null, [300, 9000]),
      ground("ground.dirt.packed", "path"),
    ],
    scatterLayers: [
      layer("sparse-pines", ["tree", "conifer"], 50, 6, 100, { ...TREES, clustering: 0.6, slopeDeg: [0, 40] }),
      debris("rockfall", ["rock", "rockfall"], 30, 3, 82, { slopeDeg: [0, 42] }, { origin: "rockfall", sorting: 0.6, burial: [0.1, 0.3], decay: [0, 0.6] }),
      debris("scree", ["rock", "scree"], 9000, 0.45, 80, { slopeDeg: [12, 52] }, { origin: "scree", sorting: 0.75, burial: [0.05, 0.25], decay: [0, 0.4] }),
      layer("grass", ["grass", "tuft"], 90, 1.4, 20),
    ],
    ambience: { fogDensityScale: 0.7, tint: [0.92, 0.96, 1] },
  },
  {
    id: "boreal_taiga",
    title: "Taïga boréale",
    description: "Forêt froide d'épicéas et de pins, sols couverts de litière.",
    climate: { temperatureC: [-10, 6], moisture: [0.35, 0.9], altitudeM: [0, 1200] },
    terrainLayers: [ground("ground.forest.litter", "base"), ground("ground.rock.granite", "slope", 1, [26, 90]), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("conifers", ["tree", "conifer"], 210, 4.2, 100, { ...TREES, clustering: 0.45, slopeDeg: [0, 38] }),
      layer("birches", ["tree", "birch"], 25, 4.5, 90, { ...TREES, clustering: 0.7 }),
      layer("understory", ["bush", "understory"], 45, 2.2, 50, { clustering: 0.6 }),
      layer("stones", ["rock"], 25, 3, 80, ROCKS),
    ],
    ambience: { fogDensityScale: 1.2, tint: [0.94, 0.97, 1] },
  },
  {
    id: "grassland_steppe",
    title: "Steppe herbeuse",
    description: "Grandes étendues d'herbes sèches, arbres isolés.",
    climate: { temperatureC: [2, 22], moisture: [0.12, 0.45], altitudeM: [0, 1500] },
    terrainLayers: [ground("ground.grass.dry", "base"), ground("ground.rock.granite", "slope", 1, [26, 90]), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("lone-trees", ["tree", "oak"], 4, 14, 100, { ...TREES, clustering: 0.3, slopeDeg: [0, 25] }),
      layer("shrubs", ["bush", "dry"], 30, 2.5, 50, { clustering: 0.6 }),
      layer("grass", ["grass", "tuft"], 220, 1.2, 20, { clustering: 0.4 }),
      layer("stones", ["rock"], 10, 4, 80, ROCKS),
    ],
    ambience: { fogDensityScale: 0.6, tint: [1, 0.98, 0.92] },
  },
  {
    id: "mediterranean_scrub",
    title: "Garrigue méditerranéenne",
    description: "Oliviers, cyprès et buissons aromatiques sur sols secs et pierreux.",
    climate: { temperatureC: [10, 26], moisture: [0.15, 0.5], altitudeM: [0, 1000] },
    terrainLayers: [ground("ground.grass.dry", "base"), ground("ground.rock.granite", "slope", 1.2, [20, 90]), ground("ground.sand.dune", "shore", 0.8), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("olives", ["tree", "olive"], 45, 6, 100, { ...TREES, clustering: 0.5, slopeDeg: [0, 28] }),
      layer("cypress", ["tree", "cypress"], 14, 5, 90, { ...TREES, clustering: 0.7 }),
      layer("shrubs", ["bush", "dry"], 130, 1.8, 50, { clustering: 0.6 }),
      layer("grass", ["grass", "dry"], 70, 1.4, 20),
      layer("stones", ["rock"], 35, 2.8, 80, ROCKS),
    ],
    ambience: { fogDensityScale: 0.5, tint: [1, 0.98, 0.94] },
  },
  {
    id: "arid_desert",
    title: "Désert aride",
    description: "Sable, dalles de grès, cactus et rares palmiers.",
    climate: { temperatureC: [14, 42], moisture: [0, 0.2], altitudeM: [0, 1500] },
    terrainLayers: [ground("ground.sand.dune", "base"), ground("ground.rock.granite", "slope", 1, [24, 90]), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("cacti", ["cactus"], 14, 4, 90, { clustering: 0.4, slopeDeg: [0, 25] }),
      layer("palms", ["tree", "palm"], 2, 8, 100, { ...TREES, clustering: 0.9, slopeDeg: [0, 18], moisture: [0.15, 1] }),
      layer("shrubs", ["bush", "dry"], 14, 3, 50, { clustering: 0.6 }),
      layer("stones", ["rock", "sandstone"], 24, 3.5, 80, { ...ROCKS, slopeDeg: [0, 40], clustering: 0.6 }),
    ],
    ambience: { fogDensityScale: 0.4, tint: [1, 0.95, 0.86] },
  },
  {
    id: "wetland_marsh",
    title: "Marais",
    description: "Sols détrempés, roseaux et bouleaux épars.",
    climate: { temperatureC: [2, 24], moisture: [0.75, 1], altitudeM: [0, 400] },
    terrainLayers: [ground("ground.mud.marsh", "base"), ground("ground.grass.meadow", "slope", 1, [6, 90]), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("birches", ["tree", "birch"], 35, 5, 100, { ...TREES, clustering: 0.7, slopeDeg: [0, 20] }),
      layer("reeds", ["reeds"], 190, 1.4, 40, { clustering: 0.8, slopeDeg: [0, 12], avoid: { roadsM: 2, buildingsM: 4, waterM: 0 } }),
      layer("grass", ["grass", "tuft"], 90, 1.4, 20),
    ],
    ambience: { fogDensityScale: 2, tint: [0.95, 1, 0.96] },
  },
  {
    id: "tropical_rainforest",
    title: "Forêt tropicale humide",
    description: "Canopée haute, palmiers et sous-bois dense.",
    climate: { temperatureC: [18, 34], moisture: [0.6, 1], altitudeM: [0, 1000] },
    terrainLayers: [ground("ground.forest.litter", "base"), ground("ground.rock.granite", "slope", 1, [30, 90]), ground("ground.sand.dune", "shore", 0.8), ground("ground.dirt.packed", "path")],
    scatterLayers: [
      layer("canopy", ["tree", "broadleaf", "tropical"], 90, 7, 100, { ...TREES, clustering: 0.3 }),
      layer("palms", ["tree", "palm"], 70, 4, 90, { ...TREES, clustering: 0.6 }),
      layer("understory", ["bush", "understory"], 150, 1.8, 50, { clustering: 0.5 }),
    ],
    ambience: { fogDensityScale: 1.8, tint: [0.97, 1, 0.95] },
  },
];

// ---------- kit architectural ----------

export const STARTER_STYLE_KITS: StyleKit[] = [
  {
    id: "medieval_timber",
    title: "Colombages médiévaux",
    description: "Village rural : colombages, enduit à la chaux, toits de chaume. Bâtiments monoblocs.",
    moduleWidthM: 3,
    floorHeightM: 2.8,
    floors: [1, 2],
    footprints: [{ shape: "rect", widthModules: [2, 3], depthModules: [2, 4], weight: 1 }],
    roof: { type: "gable", pitchDeg: 45 },
    modules: { wall: [], door: [], window: [], corner: [], roof: [], foundation: [] },
    prefabs: ["starter.bld.cottage", "starter.bld.house_gable", "starter.bld.house_wide", "starter.bld.barn"],
    props: ["starter.prop.lantern", "starter.prop.well", "starter.prop.crate", "starter.prop.fence"],
    biomes: [],
  },
];

// ---------- ambiances ----------

// Brouillard : coefficient d'extinction au sol tiré d'une visibilité réaliste (σ = 3,912 / V) : midi clair
// 40 km, heure dorée 15 km de brume légère, nuit 25 km, couvert 10 km, aube brumeuse 600 m (nappe au sol).

export const STARTER_LIGHTING_PRESETS: LightingPreset[] = [
  { id: "golden_hour", title: "Heure dorée", description: "Soleil rasant chaud, longues ombres, légère brume.", timeOfDay: 18.6, weather: "clear", turbidity: 3.2, fogDensity: 0.00026, exposureCompensationEv: 0, tint: [1, 0.93, 0.82] },
  { id: "clear_noon", title: "Midi clair", description: "Plein soleil, ciel bleu profond, ombres courtes.", timeOfDay: 12.5, weather: "clear", turbidity: 2.2, fogDensity: 0.0001, exposureCompensationEv: 0, tint: null },
  { id: "overcast_soft", title: "Couvert doux", description: "Ciel uniformément gris, lumière diffuse.", timeOfDay: 14, weather: "overcast", turbidity: 8, fogDensity: 0.00039, exposureCompensationEv: 0.3, tint: [0.92, 0.95, 1] },
  { id: "misty_dawn", title: "Aube brumeuse", description: "Brouillard de vallée, soleil bas et pâle.", timeOfDay: 6.4, weather: "fog", turbidity: 9, fogDensity: 0.0065, exposureCompensationEv: 0.5, tint: [1, 0.95, 0.92] },
  { id: "moonlit_night", title: "Nuit de pleine lune", description: "Nuit claire bleutée, lanternes allumées.", timeOfDay: 23.5, weather: "clear", turbidity: 2.5, fogDensity: 0.00016, exposureCompensationEv: 1, tint: [0.7, 0.8, 1] },
];
