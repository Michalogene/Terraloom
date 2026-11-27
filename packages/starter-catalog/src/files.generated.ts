/**
 * GÉNÉRÉ par `npm --prefix packages run starter:files` (starter-catalog/scripts/build-files.ts).
 * Ne pas modifier à la main : relancer le script.
 */
import type { AssetManifest } from "@terraloom/contracts";

/** Chemin relatif à `files/` -> taille et SHA-256. */
export const STARTER_FILE_INDEX: Readonly<Record<string, { bytes: number; sha256: string }>> = {
  "assets/starter.tree.oak/imposter_baseColor.png": {
    "bytes": 471762,
    "sha256": "c33b36d1765e2b03ba3cf7443fff2e4d3ebf729b9860e928b680ca4a1116f478"
  },
  "assets/starter.tree.oak/imposter_normal.png": {
    "bytes": 508600,
    "sha256": "50e8de5632f1a821179e53234aab824b828a4dc73b20913c3acd00e683f6f716"
  },
  "assets/starter.tree.oak/lod0.glb": {
    "bytes": 584592,
    "sha256": "f22845f51466dc00792486a99c3094a5078fc0789f91a388fe012ded82ba5249"
  },
  "assets/starter.tree.oak/lod1.glb": {
    "bytes": 337384,
    "sha256": "206cf8c1b9eeba31366dc3de088903f95b71c39fbc53a4a5021a39630cc922cf"
  },
  "assets/starter.tree.oak/lod2.glb": {
    "bytes": 161792,
    "sha256": "6b0a72b7d5240eb9bccf298ab5a2e541f67fd86d195f2a825585b8f6374f7f83"
  },
  "materials/bark.oak.rough/baseColor.png": {
    "bytes": 122397,
    "sha256": "7fd2f0e8d8ad2538ad6701d66927f34f6a96caf2634095def63d048f72932777"
  },
  "materials/bark.oak.rough/normal.png": {
    "bytes": 510729,
    "sha256": "4966e0bc496120430fb2f5786d1a1db9320c4a0f60dbe1763e5a2795776913d8"
  },
  "materials/foliage.broadleaf.green/baseColor.png": {
    "bytes": 90598,
    "sha256": "916d63c708de346f82a0f04709933f6072149448be4e145ceba8a4d948c2cecf"
  },
  "materials/ground.dirt.packed/baseColor.png": {
    "bytes": 1951391,
    "sha256": "cc4d323f673e39fda06839f507778368c28b4599546090f73f3746567c00cd84"
  },
  "materials/ground.dirt.packed/normal.png": {
    "bytes": 2465127,
    "sha256": "39b5293ef8957466241c1bca0afa0adb3beaca7f71e95811a4bdc87cbb5f2086"
  },
  "materials/ground.dirt.packed/orm.png": {
    "bytes": 1383360,
    "sha256": "cbc2f4207202d625847c09926b7e37ff5955369896a907d0d302f5221f4004c4"
  },
  "materials/ground.forest.litter/baseColor.png": {
    "bytes": 2495296,
    "sha256": "78aba3d74c3429ad0429d4671de36106442273e7fb3f2d81842a2127e3d42999"
  },
  "materials/ground.forest.litter/normal.png": {
    "bytes": 2722570,
    "sha256": "bc91cd8c76ae0915e43aa223d8c461589296f5dc62665c0c6ff18209629f22a1"
  },
  "materials/ground.forest.litter/orm.png": {
    "bytes": 1912064,
    "sha256": "c279c7a1ee7b24f3f384caad8c28fc92de8bd981716c6e31da10e506975de3ea"
  },
  "materials/ground.grass.meadow/baseColor.png": {
    "bytes": 2423575,
    "sha256": "59c6e0722c35ae45ccdd3ec4c5b4c2a68a0967f75e92266cb69e18c3f54dc7f7"
  },
  "materials/ground.grass.meadow/normal.png": {
    "bytes": 2735185,
    "sha256": "7f2b9b43632027614d3eeb14bb755fedf3bfc69b87f561ea07699e1d34c71ac4"
  },
  "materials/ground.grass.meadow/orm.png": {
    "bytes": 1830617,
    "sha256": "d1a64ab694952cac37c3085388a3a66d2cdb7552331ad47b59214a7f9053d94b"
  },
  "materials/ground.rock.granite/baseColor.png": {
    "bytes": 1642151,
    "sha256": "76d0f79967c159c4bb8b0eb9fea21b0a0f52c3940e1ecafd7d28219c4fae4c05"
  },
  "materials/ground.rock.granite/normal.png": {
    "bytes": 2344272,
    "sha256": "fa709416d7e57e85719609a0bf6f09162212528ce931ca99caf787b536835aa8"
  },
  "materials/ground.rock.granite/orm.png": {
    "bytes": 953386,
    "sha256": "3004248c4aacd9c815bd59d26a40ff0b2c67cc211a75424c1599ca935697ce5f"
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
        "sha256": "f22845f51466dc00792486a99c3094a5078fc0789f91a388fe012ded82ba5249"
      },
      {
        "level": 1,
        "uri": "terraloom-starter:assets/starter.tree.oak/lod1.glb",
        "triangles": 5142,
        "minScreenHeight": 0.15,
        "bytes": 337384,
        "sha256": "206cf8c1b9eeba31366dc3de088903f95b71c39fbc53a4a5021a39630cc922cf"
      },
      {
        "level": 2,
        "uri": "terraloom-starter:assets/starter.tree.oak/lod2.glb",
        "triangles": 2056,
        "minScreenHeight": 0.05,
        "bytes": 161792,
        "sha256": "6b0a72b7d5240eb9bccf298ab5a2e541f67fd86d195f2a825585b8f6374f7f83"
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
        "bytes": 471762,
        "sha256": "c33b36d1765e2b03ba3cf7443fff2e4d3ebf729b9860e928b680ca4a1116f478"
      },
      "normal": {
        "uri": "terraloom-starter:assets/starter.tree.oak/imposter_normal.png",
        "bytes": 508600,
        "sha256": "50e8de5632f1a821179e53234aab824b828a4dc73b20913c3acd00e683f6f716"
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
