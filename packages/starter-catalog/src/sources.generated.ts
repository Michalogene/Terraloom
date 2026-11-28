/**
 * GÉNÉRÉ par `npm --prefix packages run starter:files -- --sources <dossier>` (starter-catalog/scripts/build-files.ts).
 * Ne pas modifier à la main : relancer le script.
 */
import type { TextureFile } from "@terraloom/contracts";

/** Versions complètes (niveau N1) des cartes des scans : identifiant du matériau -> carte -> versions. */
export const STARTER_SCAN_FILES: Readonly<Record<string, Readonly<Partial<Record<"baseColor" | "normal" | "orm", readonly TextureFile[]>>>>> = {
  "ground.grass.meadow": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/forrest_ground_01/forrest_ground_01_diff_1k.jpg",
        "sha256": "3dd6875cb3908e022a3c45ebbffa5e84c670ff2691fbbb6dc9ea4bff88523800",
        "bytes": 833711,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/forrest_ground_01/forrest_ground_01_diff_2k.jpg",
        "sha256": "e4d557ff61a0b42712a58e8a2e91c6010738977d4e172b7af47abd7d406ae735",
        "bytes": 3077552,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/forrest_ground_01/forrest_ground_01_nor_gl_1k.jpg",
        "sha256": "32528a7cdee962cc0b248ee4023a74d0df175737ea90e1eb425122351e0bdab4",
        "bytes": 1428763,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/forrest_ground_01/forrest_ground_01_nor_gl_2k.jpg",
        "sha256": "aa23fa930c6303490f842f7c016c19d838263e8e4538d42508a9332e3fd76b69",
        "bytes": 5551101,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/forrest_ground_01/forrest_ground_01_arm_1k.jpg",
        "sha256": "22eb09a2ed951377f339c08be9f1665f0db7391ed9ba0b0e91e55aea2dbef315",
        "bytes": 296969,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/forrest_ground_01/forrest_ground_01_arm_2k.jpg",
        "sha256": "abc91717bc60c831f2cd86ad06a5c575ac0e5bd11870b1e7b6dcefc122fc64db",
        "bytes": 1160819,
        "resolutionPx": 2048
      }
    ]
  },
  "ground.forest.litter": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/forest_leaves_02/forest_leaves_02_diffuse_1k.jpg",
        "sha256": "2bac85cdc76927fa7dc311037bbbc4dfa2633ea56eb0a24c9cabe163a68c9aa5",
        "bytes": 437891,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/forest_leaves_02/forest_leaves_02_diffuse_2k.jpg",
        "sha256": "9c38b2b151a0415457a6914966422cfca5a546c94674442e5395e0b1e908a196",
        "bytes": 1668009,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/forest_leaves_02/forest_leaves_02_nor_gl_1k.jpg",
        "sha256": "cf6a40ab24f44d3e891a92a1c252416ed1192af54ac92a5704bdfbda0805e290",
        "bytes": 577163,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/forest_leaves_02/forest_leaves_02_nor_gl_2k.jpg",
        "sha256": "af0346114834c347a8d6a138f6ea16a97b0bec8d6e4db32c24f1c7e482163235",
        "bytes": 2323898,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/forest_leaves_02/forest_leaves_02_arm_1k.jpg",
        "sha256": "af70dcaa5f6c8770504132b5a3c25e9b9b5b431148c8796226492c8fff2bd6eb",
        "bytes": 313980,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/forest_leaves_02/forest_leaves_02_arm_2k.jpg",
        "sha256": "d8423b522d86285e26036d27fc51f4db7b8c6716b1558deb4575b288e14c28b7",
        "bytes": 1066850,
        "resolutionPx": 2048
      }
    ]
  },
  "ground.rock.granite": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/mossy_rock/mossy_rock_diff_1k.jpg",
        "sha256": "4dbf37f1b0465c9c8914213163923be159716f5b97fb6946437b6c5e143ef540",
        "bytes": 1124438,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/mossy_rock/mossy_rock_diff_2k.jpg",
        "sha256": "98ecbd1d19953433f5909b79958992b1da2b45addbee772d1d4c27287f368499",
        "bytes": 4535360,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/mossy_rock/mossy_rock_nor_gl_1k.jpg",
        "sha256": "232cdd6a9fdfd01bb8bb1f8f604c53dbca79fa0d3d7995edf85c9945757aa8df",
        "bytes": 995727,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/mossy_rock/mossy_rock_nor_gl_2k.jpg",
        "sha256": "78c05b52eb78617fcce4fde7a9ac4872a9725fb2d13aff33248cbdb9c6330563",
        "bytes": 4033031,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/mossy_rock/mossy_rock_arm_1k.jpg",
        "sha256": "1c1b8da603c93e863ccb68a8f4fcc6ff02774b83d9a6e9422c7d4aa77397b6a3",
        "bytes": 926941,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/mossy_rock/mossy_rock_arm_2k.jpg",
        "sha256": "fa508677559b4848a514a91428917a1545ef16d303fba2931e0c0abbbb32309d",
        "bytes": 3799947,
        "resolutionPx": 2048
      }
    ]
  },
  "ground.dirt.packed": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/dirt_floor/dirt_floor_diff_1k.jpg",
        "sha256": "6c2e7f1c5eab8239fec561f255c607d0e3a86046925ba3a8b9340805efc1ab62",
        "bytes": 903417,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/dirt_floor/dirt_floor_diff_2k.jpg",
        "sha256": "1afaf974bc016e5019f48f6590a53e3e3730f48ae2eb5a1717519ad89038f661",
        "bytes": 3944426,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/dirt_floor/dirt_floor_nor_gl_1k.jpg",
        "sha256": "9481dc2cee97b240ca10dc1cd60fec834a85e455aaa7d2a584396ea10210c2c0",
        "bytes": 1167485,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/dirt_floor/dirt_floor_nor_gl_2k.jpg",
        "sha256": "da70ddc5c7d53d905d842ec189afbf7e2a7da84f281e94041346829b65f29786",
        "bytes": 4977831,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/dirt_floor/dirt_floor_arm_1k.jpg",
        "sha256": "2ebe4b443a6679aab1efea2247da1d16b79dfc488d50f31f4763bb7b8d5d7d7e",
        "bytes": 652716,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/dirt_floor/dirt_floor_arm_2k.jpg",
        "sha256": "e21fa527b3dc8d4ec3492b0f0b37b38bedd3ec4149aa91e406a93c545bfa0164",
        "bytes": 2716388,
        "resolutionPx": 2048
      }
    ]
  },
  "bark.oak.rough": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/bark_brown_02/bark_brown_02_diff_1k.jpg",
        "sha256": "920fa0bed0c9d78c1d530e99795113afd532d7db746de440f4a85d7c83ed0f1a",
        "bytes": 659592,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/bark_brown_02/bark_brown_02_diff_2k.jpg",
        "sha256": "285051e34826ace29f4ab438ad35cc1201b2aae0a6157a5f3c0bf6667bbc539e",
        "bytes": 2356592,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/bark_brown_02/bark_brown_02_nor_gl_1k.jpg",
        "sha256": "0d5e691e8ad8bcd093a3587887fda2a6b4a948b5708a4f256f7919584c6eb857",
        "bytes": 1015623,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/bark_brown_02/bark_brown_02_nor_gl_2k.jpg",
        "sha256": "aaba4529c3167a7811b4dbf5b4327d054a166c2fc8ea08ebd249a2692adace41",
        "bytes": 3707907,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/bark_brown_02/bark_brown_02_arm_1k.jpg",
        "sha256": "6bd86d37b3b9b40cc30a4b661e382ec41fa7463a8b1144ff44708b19fa675af1",
        "bytes": 232742,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/bark_brown_02/bark_brown_02_arm_2k.jpg",
        "sha256": "d04abcb75755426cb9ae4f3190d5149f631ac35d100b921caeb565e44cd7365a",
        "bytes": 849538,
        "resolutionPx": 2048
      }
    ]
  }
};

/** Couleur moyenne linéaire de chaque aperçu de couleur (couleur de secours du matériau). */
export const STARTER_SCAN_MEANS: Readonly<Record<string, readonly [number, number, number]>> = {
  "ground.grass.meadow": [
    0.294,
    0.249,
    0.122
  ],
  "ground.forest.litter": [
    0.298,
    0.18,
    0.059
  ],
  "ground.rock.granite": [
    0.167,
    0.159,
    0.104
  ],
  "ground.dirt.packed": [
    0.474,
    0.264,
    0.13
  ],
  "bark.oak.rough": [
    0.129,
    0.106,
    0.064
  ],
  "foliage.broadleaf.green": [
    0.066,
    0.126,
    0.019
  ]
};
