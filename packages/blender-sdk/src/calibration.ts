/**
 * Asset de CALIBRATION des importeurs moteur (jalon C10, ARCHITECTURE.md §5 et §11).
 *
 * Une flèche en L posée au sol, plus un mât, asymétrique selon les TROIS axes : toute erreur de
 * conversion d'axes (signe, permutation, main droite ou gauche) ou d'échelle se voit à l'œil.
 *
 *            Nord (−Z)
 *               ▲   pointe de flèche (cône) à 4 m du coin
 *               │   bras nord : rouge (classe « brick.* »)
 *               │
 *               │
 *     mât ┃ ────┼────────▶ Est (+X) : bras de 2 m, vert (classe « plant.* »)
 *   3 m (+Y),  coin
 *   bleu (« water.* »)
 *
 * Espace canonique des contrats (`WORLD_SPACE` : main droite, +Y en haut, mètres, Nord = −Z).
 * Un importeur est validé quand, dans le moteur : la pointe rouge est au Nord, le bras vert à
 * l'Est, le mât bleu monte, et les longueurs valent 4 m, 2 m et 3 m. Un miroir inverse le bras
 * vert, un demi-tour inverse les deux bras, un axe vertical mal converti couche le mât.
 *
 * La géométrie est choisie pour que sa boîte englobante soit centrée sur l'origine en X et Z :
 * la normalisation (pivot au centre de la base) ne déplace rien, et les positions ci-dessous sont
 * celles du GLB exporté, au flottant près. Les trois sockets (`calibration.axis`) donnent en plus
 * l'orientation attendue des repères de sockets (+Z = normale sortante, +Y = haut).
 */
import type { AssetRecipe, Quat, Vec3 } from "@terraloom/contracts";
import type { AssetDescriptor } from "./run";

/** Longueurs des trois bras, mesurées depuis le coin (m). */
export const CALIBRATION_ARMS_M = { north: 4, east: 2, up: 3 } as const;

/** Coin du L (pied du mât), dans le repère de l'asset. */
export const CALIBRATION_CORNER: Vec3 = [-0.825, 0, 1.925];

const [CX, , CZ] = CALIBRATION_CORNER;
const SHAFT_START_Z = CZ + 0.15; // le bras nord recouvre le coin
const HEAD_BASE_Z = CZ - 3.2; // base du cône ; pointe à CZ − 4

/** Classes PBR des trois bras (couleurs de famille distinctes dans le GLB : rouge, vert, bleu). */
export const CALIBRATION_MATERIALS = {
  north: "brick.calibration_north",
  east: "plant.calibration_east",
  up: "water.calibration_up",
} as const;

/** Recette `core.shape_program` de la flèche (source de vérité de l'asset). */
export const CALIBRATION_RECIPE: AssetRecipe = {
  recipeVersion: 1,
  generatorId: "core.shape_program",
  generatorVersion: 1,
  seed: 0,
  params: {
    ops: [
      {
        op: "box",
        id: "north_shaft",
        size: [0.3, 0.2, SHAFT_START_Z - HEAD_BASE_Z],
        at: [CX, 0.1, (SHAFT_START_Z + HEAD_BASE_Z) / 2],
        material: CALIBRATION_MATERIALS.north,
      },
      {
        op: "cone",
        id: "north_head",
        radiusBottom: 0.35,
        height: 0.8,
        segments: 24,
        // axe +Y du cône tourné vers −Z (Nord) : rotation de −90° autour de X
        rotateDeg: [-90, 0, 0],
        at: [CX, 0.35, HEAD_BASE_Z - 0.4],
        material: CALIBRATION_MATERIALS.north,
      },
      { op: "box", id: "east_arm", size: [2, 0.2, 0.3], at: [CX + 1, 0.1, CZ], material: CALIBRATION_MATERIALS.east },
      { op: "box", id: "mast", size: [0.2, 3, 0.2], at: [CX, 1.5, CZ], material: CALIBRATION_MATERIALS.up },
      { op: "socket", id: "north_tip", type: "calibration.axis", role: "neutral", at: [CX, 0.35, CZ - 4], normal: [0, 0, -1] },
      { op: "socket", id: "east_tip", type: "calibration.axis", role: "neutral", at: [CX + 2, 0.1, CZ], normal: [1, 0, 0] },
      { op: "socket", id: "up_tip", type: "calibration.axis", role: "neutral", at: [CX, 3, CZ], normal: [0, 1, 0] },
    ],
  },
};

/** Descripteur : lacet jamais aléatoire, aucune mise à l'échelle, aucune teinte par instance. */
export const CALIBRATION_DESCRIPTOR: AssetDescriptor = {
  id: "calibration.arrow_l",
  title: "Flèche de calibration en L",
  description:
    "Asset de validation des importeurs : bras rouge de 4 m vers le Nord (−Z), bras vert de 2 m vers l'Est (+X), mât bleu de 3 m vers le haut (+Y).",
  category: "prop",
  tags: ["calibration"],
  biomes: [],
  styleIds: [],
  license: "CC0-1.0",
  author: "terraloom",
  castShadows: true,
  placement: {
    footprint: { shape: "rect", halfExtentsM: [1.175, 2.075] },
    alignToSlope: 0,
    maxSlopeDeg: 90,
    sinkDepthM: 0,
    scaleRange: [1, 1],
    randomYaw: false,
    yawSnapDeg: null,
    flattenTerrain: false,
  },
  materials: {
    [CALIBRATION_MATERIALS.north]: { defaultMaterialId: null, tintable: false },
    [CALIBRATION_MATERIALS.east]: { defaultMaterialId: null, tintable: false },
    [CALIBRATION_MATERIALS.up]: { defaultMaterialId: null, tintable: false },
  },
};

const S = Math.SQRT1_2;

/** Ce que tout importeur doit retrouver (espace canonique, mètres ; GLB au flottant 32 bits près). */
export const CALIBRATION_EXPECTED = {
  bounds: { min: [-1.175, 0, -2.075] as Vec3, max: [1.175, 3, 2.075] as Vec3 },
  /** Pointe du cône : point le plus au Nord. */
  northTip: [CX, 0.35, CZ - 4] as Vec3,
  /** Bout du bras est : point le plus à l'Est. */
  eastTip: [CX + 2, 0.1, CZ] as Vec3,
  /** Sommet du mât : point le plus haut. */
  mastTop: [CX, 3, CZ] as Vec3,
  /** Rotations des sockets [x, y, z, w] : +Z = normale sortante, +Y = haut (−Z, le Nord, pour le mât). */
  sockets: {
    north_tip: { position: [CX, 0.35, CZ - 4] as Vec3, rotation: [0, 1, 0, 0] as Quat },
    east_tip: { position: [CX + 2, 0.1, CZ] as Vec3, rotation: [0, S, 0, S] as Quat },
    up_tip: { position: [CX, 3, CZ] as Vec3, rotation: [-S, 0, 0, S] as Quat },
  },
  materials: [CALIBRATION_MATERIALS.north, CALIBRATION_MATERIALS.east, CALIBRATION_MATERIALS.up],
} as const;
