/**
 * GÉNÉRÉ par `npm --prefix packages run starter:files` (starter-catalog/scripts/build-files.ts).
 * Ne pas modifier à la main : relancer le script.
 */
import type { AssetManifest } from "@terraloom/contracts";

/** Chemin relatif à `files/` -> taille et SHA-256. */
export const STARTER_FILE_INDEX: Readonly<Record<string, { bytes: number; sha256: string }>> = {
  "assets/starter.tree.oak/imposter_baseColor.png": {
    "bytes": 569362,
    "sha256": "1fb13c24eb35fb0393407b2b27bad297d77a9cca4d27e838d308893c5f63a42b"
  },
  "assets/starter.tree.oak/imposter_normal.png": {
    "bytes": 546224,
    "sha256": "ab2282b2a30deedd06a808e8e5bbadcf0706b18475e1c909da5b01683e74b7ea"
  },
  "assets/starter.tree.oak/lod0.glb": {
    "bytes": 584592,
    "sha256": "04f14b9712756fa7d0ca365df2e19a3413166b5a65a33f60ecbf953f9d4e67a5"
  },
  "assets/starter.tree.oak/lod1.glb": {
    "bytes": 337384,
    "sha256": "a7af67ff00d189851921a36eaaf624e64033c0437d546cb7aee0ace18a294a88"
  },
  "assets/starter.tree.oak/lod2.glb": {
    "bytes": 161792,
    "sha256": "75d7403d78f0dfa8ba8b4522f3c91acfe24687ae07f02f79381e9f1638e7b47b"
  },
  "materials/bark.oak.rough/baseColor.jpg": {
    "bytes": 135689,
    "sha256": "c5ace4c26062a668406f8ad4c791c5850896a8e0210c84c1e7add8fc6a055104"
  },
  "materials/bark.oak.rough/normal.jpg": {
    "bytes": 238381,
    "sha256": "d3b68401ed038d61683bc3ee2c511eab1c5b710c6fa792f170fcb8d25ec11f52"
  },
  "materials/bark.oak.rough/orm.jpg": {
    "bytes": 155483,
    "sha256": "641128d7c3d51e2bdca3b3aac574655770533472edfdd1d0af0a8b7e1f23586c"
  },
  "materials/foliage.broadleaf.green/baseColor.png": {
    "bytes": 875672,
    "sha256": "fb0373a9d63e0abb5de009838e77b8edacc5417e5bc871a78f22c9454971e925"
  },
  "materials/foliage.broadleaf.green/normal.jpg": {
    "bytes": 210860,
    "sha256": "e5086cb0553e25d95e94cf3cdfc2877ac8415d875ca49a9270b1ae15c9bb3cb5"
  },
  "materials/foliage.broadleaf.green/orm.jpg": {
    "bytes": 61410,
    "sha256": "ccfebe199107cec1466988eca2cf4aca29ad034b88df6e2f44066be1cc8727c2"
  },
  "materials/ground.dirt.packed/baseColor.jpg": {
    "bytes": 91447,
    "sha256": "36b96c18126c2f95ee7910fae443ca74b0f11e064bc71f556fd8e5e2560da6e6"
  },
  "materials/ground.dirt.packed/normal.jpg": {
    "bytes": 182584,
    "sha256": "543ff30600512f4234230e566a86118e820b3869f914c6c313f75393045e7411"
  },
  "materials/ground.dirt.packed/orm.jpg": {
    "bytes": 66032,
    "sha256": "4e458b536d5c1199b3de9829e102afbcb4a47731abbbddb34be517e02e0dab2b"
  },
  "materials/ground.forest.litter/baseColor.jpg": {
    "bytes": 177204,
    "sha256": "24450fdea02a1f25dd3d37f8ad28d4b7a74f65a8224400713fa3f98b17f9bc17"
  },
  "materials/ground.forest.litter/normal.jpg": {
    "bytes": 338568,
    "sha256": "1af7f4690811b1686489e90dc53717f25ed1d568de7086952faf03bb82efd33d"
  },
  "materials/ground.forest.litter/orm.jpg": {
    "bytes": 201331,
    "sha256": "148346c32f25fa65359dc38c2f1651e859a9904cb00a60729f0c6cebdcb1d6b5"
  },
  "materials/ground.grass.meadow/baseColor.jpg": {
    "bytes": 159855,
    "sha256": "6228d78a74428cdcbd26558d84382fa39c4395673cdcfe351256e91c5c542b94"
  },
  "materials/ground.grass.meadow/normal.jpg": {
    "bytes": 302864,
    "sha256": "7682526224126233e23afa76eed5146c2932d4cdff6702f489cdbaeac438ed6c"
  },
  "materials/ground.grass.meadow/orm.jpg": {
    "bytes": 194521,
    "sha256": "590e288f8446919be0858bfdd0537cdd0597c6c0b852c10f7dd8ca136228ee78"
  },
  "materials/ground.rock.granite/baseColor.jpg": {
    "bytes": 152831,
    "sha256": "ad081573bc2988f398de236e7f9ef9e0072e653f5533a12dffee2155e80bad0a"
  },
  "materials/ground.rock.granite/normal.jpg": {
    "bytes": 146426,
    "sha256": "0d85bacec39f2f25b4c1264c212a2ebc4baeda39d3a6a06a7f68b2b1c9b17382"
  },
  "materials/ground.rock.granite/orm.jpg": {
    "bytes": 117620,
    "sha256": "eea75f6709efbbd2bcc45dea2013d6e505eb03684b6576d4bac440c7403a449b"
  }
};

/** Parties d'un manifeste d'asset produites par le pipeline du blender-sdk, par identifiant d'asset. */
export const STARTER_BUILT_ASSETS: Readonly<Record<string, Pick<AssetManifest, "bounds" | "lods" | "imposter" | "recipe">>> = {
  "starter.tree.oak": {
    "bounds": {
      "min": [
        -4.881845,
        0,
        -4.335339
      ],
      "max": [
        4.881845,
        12,
        4.335339
      ]
    },
    "lods": [
      {
        "level": 0,
        "uri": "terraloom-starter:assets/starter.tree.oak/lod0.glb",
        "triangles": 10286,
        "minScreenHeight": 0.35,
        "bytes": 584592,
        "sha256": "04f14b9712756fa7d0ca365df2e19a3413166b5a65a33f60ecbf953f9d4e67a5"
      },
      {
        "level": 1,
        "uri": "terraloom-starter:assets/starter.tree.oak/lod1.glb",
        "triangles": 5142,
        "minScreenHeight": 0.15,
        "bytes": 337384,
        "sha256": "a7af67ff00d189851921a36eaaf624e64033c0437d546cb7aee0ace18a294a88"
      },
      {
        "level": 2,
        "uri": "terraloom-starter:assets/starter.tree.oak/lod2.glb",
        "triangles": 2056,
        "minScreenHeight": 0.05,
        "bytes": 161792,
        "sha256": "75d7403d78f0dfa8ba8b4522f3c91acfe24687ae07f02f79381e9f1638e7b47b"
      }
    ],
    "imposter": {
      "kind": "billboard",
      "views": 8,
      "columns": 4,
      "framePx": 256,
      "sizeM": [
        9.8484,
        12
      ],
      "baseColor": {
        "uri": "terraloom-starter:assets/starter.tree.oak/imposter_baseColor.png",
        "bytes": 569362,
        "sha256": "1fb13c24eb35fb0393407b2b27bad297d77a9cca4d27e838d308893c5f63a42b"
      },
      "normal": {
        "uri": "terraloom-starter:assets/starter.tree.oak/imposter_normal.png",
        "bytes": 546224,
        "sha256": "ab2282b2a30deedd06a808e8e5bbadcf0706b18475e1c909da5b01683e74b7ea"
      },
      "minScreenHeight": 0
    },
    "recipe": {
      "recipeVersion": 1,
      "generatorId": "veg.tree_broadleaf",
      "generatorVersion": 1,
      "seed": 7,
      "params": {
        "branchLevels": 3,
        "crownRadiusM": 4.5,
        "heightM": 12,
        "leafDensity": 1,
        "trunkRadiusM": 0.35
      }
    }
  }
};
