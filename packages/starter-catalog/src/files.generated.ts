/**
 * GÉNÉRÉ par `npm --prefix packages run starter:files` (starter-catalog/scripts/build-files.ts).
 * Ne pas modifier à la main : relancer le script.
 */
import type { AssetManifest } from "@terraloom/contracts";

/** Chemin relatif à `files/` -> taille et SHA-256. */
export const STARTER_FILE_INDEX: Readonly<Record<string, { bytes: number; sha256: string }>> = {
  "assets/starter.cover.fern/lod0.glb": {
    "bytes": 4816,
    "sha256": "0c5110a1bb707cde22cf504fd38eb8c61b16e9f7e86c0bd10a5f535cf394257a"
  },
  "assets/starter.cover.grass_clump/lod0.glb": {
    "bytes": 2320,
    "sha256": "f577d391abc8732190cc00b2a60d0f8d7c0cd37fb021a8bc4518e0a3723a1da2"
  },
  "assets/starter.cover.grass_tuft/lod0.glb": {
    "bytes": 1732,
    "sha256": "ee7a341aea949b13255894b7e56a7be8f5e6deb459776d62e56b27d3f2468082"
  },
  "assets/starter.cover.moss/lod0.glb": {
    "bytes": 7324,
    "sha256": "f72d0d295b28cd59fcca3fa78c889e1ae26c1548bd73b56571a170d28d854a29"
  },
  "assets/starter.cover.twigs/lod0.glb": {
    "bytes": 6080,
    "sha256": "9f47c39a46d8d27282464131df472680c8887912c75aedaa90afedee0e1f906c"
  },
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
  "materials/bark.branch.dry/baseColor.jpg": {
    "bytes": 98911,
    "sha256": "38407b549925fad82fff4958c6f56b4c5e08616a8c15a79c44a0a64dca04db73"
  },
  "materials/bark.branch.dry/orm.jpg": {
    "bytes": 131863,
    "sha256": "8d845ae8da94e5715067959fe6970cad0d0b774eb4280d754a801db3bf092cff"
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
  "materials/foliage.fern.green/baseColor.jpg": {
    "bytes": 49555,
    "sha256": "eb48dcaeaacc4178cf2aa57f2a1c3af40e9e40b40a20cc1bbc99f15e8ef65681"
  },
  "materials/foliage.fern.green/opacity.png": {
    "bytes": 30933,
    "sha256": "4c9afdf4abb40350970af63081c640b391535d152ee652db12b4f9489ddd54f7"
  },
  "materials/foliage.fern.green/orm.jpg": {
    "bytes": 59352,
    "sha256": "e3bd3588e9b95240514afd51e512fae370c8a86dab718be5dda5be9e8f404342"
  },
  "materials/foliage.grass.meadow/baseColor.jpg": {
    "bytes": 76398,
    "sha256": "00a2d74123c10bd6b60f96ecbccdf616d5d151a17be7769ba295c453d27c9654"
  },
  "materials/foliage.grass.meadow/opacity.png": {
    "bytes": 103009,
    "sha256": "977367d4e06cfb6ce938b7fb4a1485d12f5696f7160ace38cd95593b122e2eb6"
  },
  "materials/foliage.grass.meadow/orm.jpg": {
    "bytes": 122501,
    "sha256": "82b42a1f133a01efef855606c24bece559f502b969afc5105381c91814a39bf1"
  },
  "materials/foliage.moss.green/baseColor.jpg": {
    "bytes": 35964,
    "sha256": "dc2cd9d4afa1204660331d8b6421f5ac83f1a9ffc2e8c498fadcfaee6385b5af"
  },
  "materials/foliage.moss.green/opacity.png": {
    "bytes": 22795,
    "sha256": "1dee1dad6250c950c4e6d0a0c437dd6756994bd470b2cb4e25f536e906f4652c"
  },
  "materials/foliage.moss.green/orm.jpg": {
    "bytes": 52442,
    "sha256": "e6143de78341f3f458ef17d8e85715a47931d103cbba7520ce84db5e9fc63739"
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
  },
  "starter.cover.grass_clump": {
    "bounds": {
      "min": [
        -0.3927,
        0,
        -0.5712
      ],
      "max": [
        0.4505,
        0.4531,
        0.5971
      ]
    },
    "lods": [
      {
        "level": 0,
        "uri": "terraloom-starter:assets/starter.cover.grass_clump/lod0.glb",
        "bytes": 2320,
        "sha256": "f577d391abc8732190cc00b2a60d0f8d7c0cd37fb021a8bc4518e0a3723a1da2",
        "triangles": 24,
        "minScreenHeight": 0.35
      }
    ],
    "imposter": null,
    "recipe": null
  },
  "starter.cover.grass_tuft": {
    "bounds": {
      "min": [
        -0.1744,
        0,
        -0.2999
      ],
      "max": [
        0.2092,
        0.2902,
        0.2642
      ]
    },
    "lods": [
      {
        "level": 0,
        "uri": "terraloom-starter:assets/starter.cover.grass_tuft/lod0.glb",
        "bytes": 1732,
        "sha256": "ee7a341aea949b13255894b7e56a7be8f5e6deb459776d62e56b27d3f2468082",
        "triangles": 12,
        "minScreenHeight": 0.35
      }
    ],
    "imposter": null,
    "recipe": null
  },
  "starter.cover.fern": {
    "bounds": {
      "min": [
        -0.5985,
        0,
        -0.6438
      ],
      "max": [
        0.6082,
        0.5034,
        0.5656
      ]
    },
    "lods": [
      {
        "level": 0,
        "uri": "terraloom-starter:assets/starter.cover.fern/lod0.glb",
        "bytes": 4816,
        "sha256": "0c5110a1bb707cde22cf504fd38eb8c61b16e9f7e86c0bd10a5f535cf394257a",
        "triangles": 84,
        "minScreenHeight": 0.35
      }
    ],
    "imposter": null,
    "recipe": null
  },
  "starter.cover.twigs": {
    "bounds": {
      "min": [
        -0.2705,
        0,
        -0.4275
      ],
      "max": [
        0.135,
        0.0296,
        0.2787
      ]
    },
    "lods": [
      {
        "level": 0,
        "uri": "terraloom-starter:assets/starter.cover.twigs/lod0.glb",
        "bytes": 6080,
        "sha256": "9f47c39a46d8d27282464131df472680c8887912c75aedaa90afedee0e1f906c",
        "triangles": 150,
        "minScreenHeight": 0.35
      }
    ],
    "imposter": null,
    "recipe": null
  },
  "starter.cover.moss": {
    "bounds": {
      "min": [
        -0.2318,
        0,
        -0.2138
      ],
      "max": [
        0.2478,
        0.0664,
        0.239
      ]
    },
    "lods": [
      {
        "level": 0,
        "uri": "terraloom-starter:assets/starter.cover.moss/lod0.glb",
        "bytes": 7324,
        "sha256": "f72d0d295b28cd59fcca3fa78c889e1ae26c1548bd73b56571a170d28d854a29",
        "triangles": 88,
        "minScreenHeight": 0.35
      }
    ],
    "imposter": null,
    "recipe": null
  }
};
