import { CONTRACTS_VERSION, MapBlueprintSchema, type BlueprintRequest, type MapBlueprint } from "@terraloom/contracts";

/**
 * Blueprint de démonstration (une intention, aucune géométrie) proposé à l'ouverture du Studio.
 * Le monde correspondant est calculé par le vrai solveur, dans le navigateur.
 *
 * Recopié des données simulées des contrats (un test vérifie qu'il leur reste identique) : importer
 * `@terraloom/contracts/mocks` ici embarquerait toutes ces données dans le bundle public.
 */
const DEMO_BLUEPRINT: MapBlueprint = {
  contractsVersion: CONTRACTS_VERSION,
  id: "val-de-brume",
  title: "Val de Brume",
  prompt:
    "Un village médiéval paisible au creux de collines boisées, traversé par une route marchande. Au nord, des hauteurs rocheuses avec une vieille tour de guet qui surveille la vallée. Un petit lac au sud-est. Lumière de fin de journée.",
  seed: 20261116,
  world: { sizeM: 1024, perfTier: "medium", maxInstances: 20000 },
  terrain: {
    archetype: "hills",
    elevationRangeM: [20, 130],
    seaLevelM: null,
    roughness: 0.45,
    erosion: 0.3,
    features: [
      { id: "north-heights", kind: "ridge", anchor: "north", magnitude: "high" },
      { id: "mirror-lake", kind: "lake", anchor: "south_east", magnitude: "medium" },
    ],
  },
  climate: {
    temperature: "medium",
    humidity: "high",
    season: "summer",
    biomes: [
      { biomeId: "temperate_forest", weight: 3, anchor: null },
      { biomeId: "alpine_meadow", weight: 1, anchor: "north" },
    ],
  },
  settlements: [
    {
      id: "oakvale",
      title: "Chênaie-le-Val",
      kind: "village",
      size: "small",
      styleKitId: "medieval_timber",
      layout: "linear",
      anchor: "center",
      siteHints: ["flat", "crossroads", "valley_floor"],
    },
  ],
  pois: [
    {
      id: "old-watchtower",
      title: "Vieille tour de guet",
      assetTags: ["landmark", "watchtower"],
      anchor: "north_east",
      siteHints: ["hilltop", "defensible"],
    },
  ],
  relations: [
    { type: "road", from: "oakvale", to: "old-watchtower", roadClass: "track" },
    { type: "visible", from: "old-watchtower", to: "oakvale" },
    { type: "higher_than", a: "old-watchtower", b: "oakvale" },
    { type: "near", a: "oakvale", b: "mirror-lake", distance: "medium" },
  ],
  roads: { externalConnections: ["west", "east"], maxGradePercent: 12, surfaceMaterialId: "ground.dirt.packed" },
  lighting: { presetId: "golden_hour", timeOfDay: 18.6, dayOfYear: 196, latitudeDeg: 47, weather: "clear" },
  gameplay: {
    genre: "exploration / RPG",
    traversal: "on_foot",
    spawnAt: "oakvale",
    objectives: [{ id: "reach-tower", title: "Atteindre la vieille tour de guet", at: "old-watchtower" }],
  },
};

export function getDemoBlueprint(): MapBlueprint {
  return MapBlueprintSchema.parse(DEMO_BLUEPRINT);
}

/** Réponse d'IA SIMULÉE (démonstration sans clé) : le Studio la signale comme telle. */
export function simulateLlmBlueprintResponse(request: BlueprintRequest): string {
  return JSON.stringify(
    {
      ...DEMO_BLUEPRINT,
      prompt: request.prompt,
      seed: request.seed >>> 0,
      world: { ...DEMO_BLUEPRINT.world, sizeM: request.sizeM },
    },
    null,
    2,
  );
}
