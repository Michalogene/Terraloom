/**
 * GÉNÉRÉ par `npm --prefix packages run starter:files` (starter-catalog/scripts/build-files.ts).
 * Ne pas modifier à la main : relancer le script.
 */
import type { AssetManifest, TextureFile } from "@terraloom/contracts";

/** Chemin relatif à `files/` -> taille et SHA-256. */
export const STARTER_FILE_INDEX: Readonly<Record<string, { bytes: number; sha256: string }>> = {
  "assets/starter.bush.shrub_02/lod3.glb": {
    "bytes": 8768,
    "sha256": "20b8d3a85fcb22da5c20e48b93fffb70fb1d40e82e74e132b7512b381d22d1f2"
  },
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
  "assets/starter.deadwood.stump/lod3.glb": {
    "bytes": 16504,
    "sha256": "b4af11352014fdd4d16a19b0f7a06a3693eeb3985a65cf71988c3bc1dc660224"
  },
  "assets/starter.deadwood.trunk/lod3.glb": {
    "bytes": 13732,
    "sha256": "5d90000184ae0c5e0d69f13d42496e0d5ef2398924e83ce237c0628b31d1fe56"
  },
  "assets/starter.rock.boulder/lod3.glb": {
    "bytes": 15752,
    "sha256": "ff5fabdb143fa21d7e815a3564d01b87ba9f0bc8bd014f558caadc22d7465a60"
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
  "materials/bark.scan.dead_tree_trunk/baseColor.jpg": {
    "bytes": 17100,
    "sha256": "0d7e78e045e4b1933202ac9ca73bb51fea25e8520904aa4fe0705a675e8cd939"
  },
  "materials/bark.scan.dead_tree_trunk/normal.jpg": {
    "bytes": 7774,
    "sha256": "8b4a84475c6eecd0d72f584bf72837c021360c683af431618885dfd4c6c03cb8"
  },
  "materials/bark.scan.dead_tree_trunk/orm.jpg": {
    "bytes": 6478,
    "sha256": "bec4a59d78f080e49bffda30e0ab48e5d004385ce4cedc4ab48d2c001db84691"
  },
  "materials/bark.scan.tree_stump_01/baseColor.jpg": {
    "bytes": 23582,
    "sha256": "bebf27e880d2974d28dec23fa09677d737773eae3e7748abc701da50746a97c2"
  },
  "materials/bark.scan.tree_stump_01/normal.jpg": {
    "bytes": 11272,
    "sha256": "ca565c059fa6d143074de70a8d4fd35f4d4199b1d566adfc07030ad4b204ade5"
  },
  "materials/bark.scan.tree_stump_01/orm.jpg": {
    "bytes": 9814,
    "sha256": "117de9b5eaa90526c33a7d83e280d23bf7650c276719522a80dc71cb9a1a0cd3"
  },
  "materials/foliage.broadleaf.green/baseColor.png": {
    "bytes": 236483,
    "sha256": "9cb41cfc69b280fce3d759df34cc97097602e3a066a1a0d73786ace9ea9b79a5"
  },
  "materials/foliage.broadleaf.green/normal.jpg": {
    "bytes": 63012,
    "sha256": "d717349e4e60e31a752f030a1bc2e0b6eab264167b2961bc256e4a81bc15a341"
  },
  "materials/foliage.broadleaf.green/orm.jpg": {
    "bytes": 16999,
    "sha256": "4c0eb3eb07e122dd631eae8a7bd2b1792b28d3e6a0e4813ab83082d955ea3986"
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
  "materials/foliage.scan.shrub_02/baseColor.jpg": {
    "bytes": 13981,
    "sha256": "2803a97efc5a2502b28dd40fa48c3d45c5dbf702cc9307e942188e14e9b18b38"
  },
  "materials/foliage.scan.shrub_02/normal.jpg": {
    "bytes": 6611,
    "sha256": "86356dcb1e35cc3433781733b1d1884a533b81c68633e23c759491e663c34aab"
  },
  "materials/foliage.scan.shrub_02/opacity.png": {
    "bytes": 9597,
    "sha256": "32ee4bb26c92373f4121d9028da90e7e180e4e7216eafb3a73d76881db725bed"
  },
  "materials/foliage.scan.shrub_02/orm.jpg": {
    "bytes": 4029,
    "sha256": "a09323a79d6566a7969c5bea29909ff8341761484226ab388c4c3e821f029d97"
  },
  "materials/ground.dirt.packed/baseColor.jpg": {
    "bytes": 91447,
    "sha256": "36b96c18126c2f95ee7910fae443ca74b0f11e064bc71f556fd8e5e2560da6e6"
  },
  "materials/ground.dirt.packed/height.jpg": {
    "bytes": 4990,
    "sha256": "313db3dae63a5a513f74db75c08f8d89181e84c1760468d0ca2bc1d950715861"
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
  "materials/ground.forest.litter/height.jpg": {
    "bytes": 5236,
    "sha256": "1d8c741671c0c3364875c7949e5cca217dae7e7358ccbd6d8b40682f8025c9c5"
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
  "materials/ground.grass.meadow/height.jpg": {
    "bytes": 5475,
    "sha256": "20e7fbfd81b2e6bcfd1cdc44e1e06acf76957abbd9b6357bba14bce430d93f05"
  },
  "materials/ground.grass.meadow/normal.jpg": {
    "bytes": 302864,
    "sha256": "7682526224126233e23afa76eed5146c2932d4cdff6702f489cdbaeac438ed6c"
  },
  "materials/ground.grass.meadow/orm.jpg": {
    "bytes": 194521,
    "sha256": "590e288f8446919be0858bfdd0537cdd0597c6c0b852c10f7dd8ca136228ee78"
  },
  "materials/ground.mud.bank/baseColor.jpg": {
    "bytes": 33115,
    "sha256": "1263cdfa964afe33d0bbadefa243dd8429d565bea15ff3aa689840afcd831135"
  },
  "materials/ground.mud.bank/height.jpg": {
    "bytes": 6029,
    "sha256": "598624af9f2f167896605e43d271b32de3b4a9239b909ca88b21b80d65112e58"
  },
  "materials/ground.mud.bank/normal.jpg": {
    "bytes": 12123,
    "sha256": "b9676fa7554cdf2fad727b0af93489dc67454725979877befd1a217b1ab3c1eb"
  },
  "materials/ground.mud.bank/orm.jpg": {
    "bytes": 13297,
    "sha256": "af76179a72b5c9237b2dffba5a3ad50880033c1fe15f2605cf02dbff1c0a311a"
  },
  "materials/ground.river.pebbles/baseColor.jpg": {
    "bytes": 22693,
    "sha256": "feb5497e811ba9e69143febb927e62032db7f9d925962a86078126b5de1dafda"
  },
  "materials/ground.river.pebbles/height.jpg": {
    "bytes": 3456,
    "sha256": "b9496f015783ef3ad8218aeefc51522ce0cee7bc189aaece17202b85756b3e2b"
  },
  "materials/ground.river.pebbles/normal.jpg": {
    "bytes": 13102,
    "sha256": "eeb40a544282ed3be6f02dfb3308af3c850d9ab58a101afe2d85fe076c753213"
  },
  "materials/ground.river.pebbles/orm.jpg": {
    "bytes": 8515,
    "sha256": "9ea168e5bcaffa5d09bf92ab3dfd9cf5267f1f17319377078edf16f73768607e"
  },
  "materials/ground.rock.granite/baseColor.jpg": {
    "bytes": 152831,
    "sha256": "ad081573bc2988f398de236e7f9ef9e0072e653f5533a12dffee2155e80bad0a"
  },
  "materials/ground.rock.granite/height.jpg": {
    "bytes": 4038,
    "sha256": "e6f40f26129d554d1d763a7585d73861caf9a30780c0b5b51eabf8f3dcf09a00"
  },
  "materials/ground.rock.granite/normal.jpg": {
    "bytes": 146426,
    "sha256": "0d85bacec39f2f25b4c1264c212a2ebc4baeda39d3a6a06a7f68b2b1c9b17382"
  },
  "materials/ground.rock.granite/orm.jpg": {
    "bytes": 117620,
    "sha256": "eea75f6709efbbd2bcc45dea2013d6e505eb03684b6576d4bac440c7403a449b"
  },
  "materials/ground.rock.scree/baseColor.jpg": {
    "bytes": 29791,
    "sha256": "a2cee6bf7aaaef8838544e485be3f9c84385c7d1be960ae0639ac32c4fccbd81"
  },
  "materials/ground.rock.scree/height.jpg": {
    "bytes": 6002,
    "sha256": "6d9361b23753de9c878fcfe06f19ac4acf53263caf3564c1f7c8f5a34a46427f"
  },
  "materials/ground.rock.scree/normal.jpg": {
    "bytes": 7631,
    "sha256": "517908d93a9b7fb2c8b950e1485e521ba6635f6f1dd8cf8a6bf406e67834a064"
  },
  "materials/ground.rock.scree/orm.jpg": {
    "bytes": 7488,
    "sha256": "b77c6193d4401310c9973eff612ef2ff89e0a9a1e175ac933f757b8173b7afd0"
  },
  "materials/rock.scan.boulder_01/baseColor.jpg": {
    "bytes": 26806,
    "sha256": "226269afa29a5dd8e85433266c3356fb5380b58f28b1c024e7142accc6df9068"
  },
  "materials/rock.scan.boulder_01/normal.jpg": {
    "bytes": 9043,
    "sha256": "c8e9f43ad6c8cf6e8364c736c3623f98192c40538e143af1ac166226cd4d4922"
  },
  "materials/rock.scan.boulder_01/orm.jpg": {
    "bytes": 7532,
    "sha256": "eca5943b085127340e9a438f4873616b879cb68b002534ba1a27e18e89be5164"
  }
};

/** Fichiers N2 (`n2/`, release `starter-6`) : nom -> taille et SHA-256. */
export const STARTER_N2_INDEX: Readonly<Record<string, { bytes: number; sha256: string }>> = {
  "foliage.broadleaf.green.baseColor.png": {
    "bytes": 875672,
    "sha256": "fb0373a9d63e0abb5de009838e77b8edacc5417e5bc871a78f22c9454971e925"
  },
  "foliage.broadleaf.green.normal.jpg": {
    "bytes": 210860,
    "sha256": "e5086cb0553e25d95e94cf3cdfc2877ac8415d875ca49a9270b1ae15c9bb3cb5"
  },
  "foliage.broadleaf.green.orm.jpg": {
    "bytes": 61410,
    "sha256": "ccfebe199107cec1466988eca2cf4aca29ad034b88df6e2f44066be1cc8727c2"
  },
  "starter.bush.shrub_02.lod0.glb": {
    "bytes": 104020,
    "sha256": "4ccc23100806fbac76b026dd455f87f48db99940a61d82454a6d99c9575fbecb"
  },
  "starter.bush.shrub_02.lod1.glb": {
    "bytes": 61088,
    "sha256": "8b5f7427eaa6f4f50167e0aa4384cd8868f0235330f2f3d0612602f53cad9bbd"
  },
  "starter.bush.shrub_02.lod2.glb": {
    "bytes": 30336,
    "sha256": "d2f64d63f9f7b450f3d1dcb690ffc0a4d5337bab15b2f8085de6ea160031568e"
  },
  "starter.deadwood.stump.lod0.glb": {
    "bytes": 163332,
    "sha256": "583645ebc2f45c7150b9713d071aa2569ca867040f65b8a26cfeb04905acbf34"
  },
  "starter.deadwood.stump.lod1.glb": {
    "bytes": 89444,
    "sha256": "055dae94b7bb4ccfe0a661f8a679597dc7c8dc567e93813da0750371c0d627c0"
  },
  "starter.deadwood.stump.lod2.glb": {
    "bytes": 41488,
    "sha256": "ce9af3c837e6ac5f64dd954d7cad9a3a1417e93b05b87cf2ec93f749aea91594"
  },
  "starter.deadwood.trunk.lod0.glb": {
    "bytes": 151920,
    "sha256": "898d2193278f82a53cfe36ebd7fdc6131d820cd821db37509a928486b29ffd11"
  },
  "starter.deadwood.trunk.lod1.glb": {
    "bytes": 80912,
    "sha256": "9c69d342b22e5c6406a66696e3966aaca7ab5d49911d0e07eab5940016a32808"
  },
  "starter.deadwood.trunk.lod2.glb": {
    "bytes": 36508,
    "sha256": "5de25415cbf8d711464fce6180c21441f1ddcd2373f8f4ab991a75cc567272e9"
  },
  "starter.rock.boulder.lod0.glb": {
    "bytes": 126692,
    "sha256": "b9e7e9b331f1ea943605311e7822f577d1ed0c6895f360cd91c8e92a6e955b75"
  },
  "starter.rock.boulder.lod1.glb": {
    "bytes": 72116,
    "sha256": "ac8131107c5fdf9c5213e16947ecbb5e94aeb3b39eea41c9267a7985a00fd19e"
  },
  "starter.rock.boulder.lod2.glb": {
    "bytes": 36364,
    "sha256": "34dac89723c0429e41e0d0b1a67dcd46735996f563aa929ee27d8f6a11f59c2a"
  },
  "starter.tree.oak.imposter_baseColor.png": {
    "bytes": 569362,
    "sha256": "1fb13c24eb35fb0393407b2b27bad297d77a9cca4d27e838d308893c5f63a42b"
  },
  "starter.tree.oak.imposter_normal.png": {
    "bytes": 546224,
    "sha256": "ab2282b2a30deedd06a808e8e5bbadcf0706b18475e1c909da5b01683e74b7ea"
  },
  "starter.tree.oak.lod0.glb": {
    "bytes": 584592,
    "sha256": "04f14b9712756fa7d0ca365df2e19a3413166b5a65a33f60ecbf953f9d4e67a5"
  },
  "starter.tree.oak.lod1.glb": {
    "bytes": 337384,
    "sha256": "a7af67ff00d189851921a36eaaf624e64033c0437d546cb7aee0ace18a294a88"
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
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.tree.oak.lod0.glb",
        "triangles": 10286,
        "minScreenHeight": 0.35,
        "bytes": 584592,
        "sha256": "04f14b9712756fa7d0ca365df2e19a3413166b5a65a33f60ecbf953f9d4e67a5"
      },
      {
        "level": 1,
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.tree.oak.lod1.glb",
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
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.tree.oak.imposter_baseColor.png",
        "bytes": 569362,
        "sha256": "1fb13c24eb35fb0393407b2b27bad297d77a9cca4d27e838d308893c5f63a42b"
      },
      "normal": {
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.tree.oak.imposter_normal.png",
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
  "starter.rock.boulder": {
    "bounds": {
      "max": [
        0.641767,
        0.995889,
        0.916035
      ],
      "min": [
        -0.641767,
        0,
        -0.916035
      ]
    },
    "lods": [
      {
        "level": 0,
        "triangles": 4000,
        "minScreenHeight": 0.35,
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.rock.boulder.lod0.glb",
        "bytes": 126692,
        "sha256": "b9e7e9b331f1ea943605311e7822f577d1ed0c6895f360cd91c8e92a6e955b75"
      },
      {
        "level": 1,
        "triangles": 2000,
        "minScreenHeight": 0.15,
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.rock.boulder.lod1.glb",
        "bytes": 72116,
        "sha256": "ac8131107c5fdf9c5213e16947ecbb5e94aeb3b39eea41c9267a7985a00fd19e"
      },
      {
        "level": 2,
        "triangles": 800,
        "minScreenHeight": 0.05,
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.rock.boulder.lod2.glb",
        "bytes": 36364,
        "sha256": "34dac89723c0429e41e0d0b1a67dcd46735996f563aa929ee27d8f6a11f59c2a"
      },
      {
        "level": 3,
        "triangles": 240,
        "minScreenHeight": 0.015,
        "uri": "terraloom-starter:assets/starter.rock.boulder/lod3.glb",
        "bytes": 15752,
        "sha256": "ff5fabdb143fa21d7e815a3564d01b87ba9f0bc8bd014f558caadc22d7465a60"
      }
    ],
    "imposter": null,
    "recipe": null
  },
  "starter.deadwood.stump": {
    "bounds": {
      "max": [
        0.711913,
        0.572153,
        0.795199
      ],
      "min": [
        -0.711913,
        0,
        -0.795199
      ]
    },
    "lods": [
      {
        "level": 0,
        "triangles": 6000,
        "minScreenHeight": 0.35,
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.deadwood.stump.lod0.glb",
        "bytes": 163332,
        "sha256": "583645ebc2f45c7150b9713d071aa2569ca867040f65b8a26cfeb04905acbf34"
      },
      {
        "level": 1,
        "triangles": 3000,
        "minScreenHeight": 0.15,
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.deadwood.stump.lod1.glb",
        "bytes": 89444,
        "sha256": "055dae94b7bb4ccfe0a661f8a679597dc7c8dc567e93813da0750371c0d627c0"
      },
      {
        "level": 2,
        "triangles": 1200,
        "minScreenHeight": 0.05,
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.deadwood.stump.lod2.glb",
        "bytes": 41488,
        "sha256": "ce9af3c837e6ac5f64dd954d7cad9a3a1417e93b05b87cf2ec93f749aea91594"
      },
      {
        "level": 3,
        "triangles": 359,
        "minScreenHeight": 0.015,
        "uri": "terraloom-starter:assets/starter.deadwood.stump/lod3.glb",
        "bytes": 16504,
        "sha256": "b4af11352014fdd4d16a19b0f7a06a3693eeb3985a65cf71988c3bc1dc660224"
      }
    ],
    "imposter": null,
    "recipe": null
  },
  "starter.deadwood.trunk": {
    "bounds": {
      "max": [
        1.523561,
        0.288769,
        0.138326
      ],
      "min": [
        -1.523561,
        0,
        -0.138326
      ]
    },
    "lods": [
      {
        "level": 0,
        "triangles": 6000,
        "minScreenHeight": 0.35,
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.deadwood.trunk.lod0.glb",
        "bytes": 151920,
        "sha256": "898d2193278f82a53cfe36ebd7fdc6131d820cd821db37509a928486b29ffd11"
      },
      {
        "level": 1,
        "triangles": 3000,
        "minScreenHeight": 0.15,
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.deadwood.trunk.lod1.glb",
        "bytes": 80912,
        "sha256": "9c69d342b22e5c6406a66696e3966aaca7ab5d49911d0e07eab5940016a32808"
      },
      {
        "level": 2,
        "triangles": 1200,
        "minScreenHeight": 0.05,
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.deadwood.trunk.lod2.glb",
        "bytes": 36508,
        "sha256": "5de25415cbf8d711464fce6180c21441f1ddcd2373f8f4ab991a75cc567272e9"
      },
      {
        "level": 3,
        "triangles": 360,
        "minScreenHeight": 0.015,
        "uri": "terraloom-starter:assets/starter.deadwood.trunk/lod3.glb",
        "bytes": 13732,
        "sha256": "5d90000184ae0c5e0d69f13d42496e0d5ef2398924e83ce237c0628b31d1fe56"
      }
    ],
    "imposter": null,
    "recipe": null
  },
  "starter.bush.shrub_02": {
    "bounds": {
      "max": [
        0.656003,
        1.688792,
        0.818551
      ],
      "min": [
        -0.656003,
        0,
        -0.818551
      ]
    },
    "lods": [
      {
        "level": 0,
        "triangles": 2999,
        "minScreenHeight": 0.35,
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.bush.shrub_02.lod0.glb",
        "bytes": 104020,
        "sha256": "4ccc23100806fbac76b026dd455f87f48db99940a61d82454a6d99c9575fbecb"
      },
      {
        "level": 1,
        "triangles": 1500,
        "minScreenHeight": 0.15,
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.bush.shrub_02.lod1.glb",
        "bytes": 61088,
        "sha256": "8b5f7427eaa6f4f50167e0aa4384cd8868f0235330f2f3d0612602f53cad9bbd"
      },
      {
        "level": 2,
        "triangles": 600,
        "minScreenHeight": 0.05,
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/starter.bush.shrub_02.lod2.glb",
        "bytes": 30336,
        "sha256": "d2f64d63f9f7b450f3d1dcb690ffc0a4d5337bab15b2f8085de6ea160031568e"
      },
      {
        "level": 3,
        "triangles": 179,
        "minScreenHeight": 0.015,
        "uri": "terraloom-starter:assets/starter.bush.shrub_02/lod3.glb",
        "bytes": 8768,
        "sha256": "20b8d3a85fcb22da5c20e48b93fffb70fb1d40e82e74e132b7512b381d22d1f2"
      }
    ],
    "imposter": null,
    "recipe": null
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

/** Versions complètes (N2) de textures composées par Terraloom : matériau -> carte -> versions. */
export const STARTER_N2_TEXTURES: Readonly<Record<string, Readonly<Partial<Record<"baseColor" | "normal" | "orm", readonly TextureFile[]>>>>> = {
  "foliage.broadleaf.green": {
    "baseColor": [
      {
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/foliage.broadleaf.green.baseColor.png",
        "sha256": "fb0373a9d63e0abb5de009838e77b8edacc5417e5bc871a78f22c9454971e925",
        "bytes": 875672,
        "resolutionPx": 1024
      }
    ],
    "normal": [
      {
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/foliage.broadleaf.green.normal.jpg",
        "sha256": "e5086cb0553e25d95e94cf3cdfc2877ac8415d875ca49a9270b1ae15c9bb3cb5",
        "bytes": 210860,
        "resolutionPx": 1024
      }
    ],
    "orm": [
      {
        "uri": "https://github.com/Michalogene/Terraloom/releases/download/starter-6/foliage.broadleaf.green.orm.jpg",
        "sha256": "ccfebe199107cec1466988eca2cf4aca29ad034b88df6e2f44066be1cc8727c2",
        "bytes": 61410,
        "resolutionPx": 1024
      }
    ]
  }
};
