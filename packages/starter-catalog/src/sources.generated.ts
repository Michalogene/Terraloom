/**
 * GÉNÉRÉ par `npm --prefix packages run starter:files -- --sources <dossier>` (starter-catalog/scripts/build-files.ts).
 * Ne pas modifier à la main : relancer le script.
 */
import type { TextureFile } from "@terraloom/contracts";

/** Versions complètes (niveau N1) des cartes des scans : identifiant du matériau -> carte -> versions. */
export const STARTER_SCAN_FILES: Readonly<Record<string, Readonly<Partial<Record<"baseColor" | "normal" | "orm" | "opacity" | "height", readonly TextureFile[]>>>>> = {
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
    ],
    "height": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/forrest_ground_01/forrest_ground_01_disp_1k.jpg",
        "sha256": "a1ce10a2426d20d7fec2e48efa255638055922c809ff3ea03067257c0a594953",
        "bytes": 321227,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/forrest_ground_01/forrest_ground_01_disp_2k.jpg",
        "sha256": "1d5c63d39e67af44e96cc9d5752273982bc5c82c9855695dada4abc2fc20575d",
        "bytes": 1036491,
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
    ],
    "height": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/forest_leaves_02/forest_leaves_02_disp_1k.jpg",
        "sha256": "9a350cee97dce5c3a2da7f41c1adc526c4bcb3b47008860a82c27f04f29f2b08",
        "bytes": 113938,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/forest_leaves_02/forest_leaves_02_disp_2k.jpg",
        "sha256": "0e3e244b3e3cfd4910762515e7d723b50abe1c7b72b456b3e39e9029eeb5defe",
        "bytes": 332158,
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
    ],
    "height": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/mossy_rock/mossy_rock_disp_1k.jpg",
        "sha256": "593ed7b5d842d1306e8d6094ac9f509af7616bed69af5ad26a5d46c651230149",
        "bytes": 208904,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/mossy_rock/mossy_rock_disp_2k.jpg",
        "sha256": "cc9a0ef96a0912c93fc8447f9a702a00fe3c442c36ed5999dbac5f7013ac5dde",
        "bytes": 644550,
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
    ],
    "height": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/dirt_floor/dirt_floor_disp_1k.jpg",
        "sha256": "bf20aa1eb5ee0d84b337ebd511de1bfe5297bd91748bc6d74876007b1d5f1018",
        "bytes": 464427,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/dirt_floor/dirt_floor_disp_2k.jpg",
        "sha256": "51ec6654074625a205f29e07e4c928ebfa5a892036303b6eb921c2791cc88403",
        "bytes": 1552069,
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
  },
  "foliage.grass.meadow": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/grass_medium_01/grass_medium_01_diff_1k.jpg",
        "sha256": "71495bd6a11fddcab0aaff38246fea1a7b802a705483f1c7cbca53955daa8050",
        "bytes": 395673,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/grass_medium_01/grass_medium_01_diff_2k.jpg",
        "sha256": "f768aa68daf14f37a92dd96621628a5252b169f4d94b4d1cc830d62cd3ac9e68",
        "bytes": 1166527,
        "resolutionPx": 2048
      }
    ],
    "opacity": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/grass_medium_01/grass_medium_01_alpha_1k.jpg",
        "sha256": "90ad8db2b471de6b61597c60bc218d1295c4bf68230be9083aa2001b9067b2e2",
        "bytes": 447537,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/grass_medium_01/grass_medium_01_alpha_2k.jpg",
        "sha256": "67f60bf77ca26c9b63318bd43cec9774678623f14743692f936a4d37a4231527",
        "bytes": 1283417,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/grass_medium_01/grass_medium_01_arm_1k.jpg",
        "sha256": "9a3a30f72bc02f4398967c5b08f2d20cce30bd423a2613b42a727034296fa3ae",
        "bytes": 679518,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/grass_medium_01/grass_medium_01_arm_2k.jpg",
        "sha256": "7b593b1c470c1817b937bb3ca00da7e4b27ca00120e98b06b43bb3a7d5810aa1",
        "bytes": 2256355,
        "resolutionPx": 2048
      }
    ]
  },
  "foliage.fern.green": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/fern_02/fern_02_diff_1k.jpg",
        "sha256": "a828a6e7b4c01c826911e2eac4b3afc7457dab7b3b392a31c681ed88b7d50029",
        "bytes": 315705,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/fern_02/fern_02_diff_2k.jpg",
        "sha256": "9ee18172170728050871772e2cd6d8d37b52f9138e61b49b04486623f9caf84b",
        "bytes": 993703,
        "resolutionPx": 2048
      }
    ],
    "opacity": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/fern_02/fern_02_alpha_1k.jpg",
        "sha256": "4d8c4d57373651e500f1a3b2071cd59d2d9cc031bc30ff73bc8a5d2b2c91571a",
        "bytes": 246038,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/fern_02/fern_02_alpha_2k.jpg",
        "sha256": "9882f62a38def23a8707584e413a9ef210bb5819d9c60179a003a250b3d06279",
        "bytes": 578755,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/fern_02/fern_02_arm_1k.jpg",
        "sha256": "ebfb5d76ce9cbdaec20bcd22dce9b755f0b1b8650ef29ca13555e3e6961025d7",
        "bytes": 280359,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/fern_02/fern_02_arm_2k.jpg",
        "sha256": "1eaf9bd29e2d83a77ca5d89bdddebcd9216b8b4ba244644580fe5b89bbe713f1",
        "bytes": 850856,
        "resolutionPx": 2048
      }
    ]
  },
  "foliage.moss.green": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/moss_01/moss_01_diff_1k.jpg",
        "sha256": "7c8d0794dd9db0a82f668a276896818d195c644cfed35f0fbf984a3260e70e50",
        "bytes": 170297,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/moss_01/moss_01_diff_2k.jpg",
        "sha256": "75acf965b37418e1f35401a307d759bb2f7171f231e88e0c327f94d142d2499a",
        "bytes": 511727,
        "resolutionPx": 2048
      }
    ],
    "opacity": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/moss_01/moss_01_alpha_1k.jpg",
        "sha256": "6a396a9d9723da56be6b09ee4f230eb7f80685bd1d5739434db2e2468d4353fd",
        "bytes": 175211,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/moss_01/moss_01_alpha_2k.jpg",
        "sha256": "9744ce2b4e1633248e3d95729d9667edb08926039639e64b87a344bbb6edabc3",
        "bytes": 461116,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/moss_01/moss_01_arm_1k.jpg",
        "sha256": "0cf0aabfc370a51e7d330ae01e63ca380f88a9bb0fcfa94730374476183a12cf",
        "bytes": 336140,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/moss_01/moss_01_arm_2k.jpg",
        "sha256": "91d01f1f37d3bc1ce9b699878dc42bd5ca7cf5508b8513607f900e643237b561",
        "bytes": 1095803,
        "resolutionPx": 2048
      }
    ]
  },
  "bark.branch.dry": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dry_branches_medium_01/dry_branches_medium_01_diff_1k.jpg",
        "sha256": "1fbaf810a9ca29d2faf0a179834e8dce10cf4854bafe13f63af111030b3ec660",
        "bytes": 778799,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/dry_branches_medium_01/dry_branches_medium_01_diff_2k.jpg",
        "sha256": "dcabdd1c0c4d801f5c0ce6376f42daba2a632a5433ea679d38bf4e44e5b4ead2",
        "bytes": 2815859,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dry_branches_medium_01/dry_branches_medium_01_arm_1k.jpg",
        "sha256": "6d1ba6f4763d2815301a15bf62eaf68c345cecafb107e2681d12f26fbc657f5a",
        "bytes": 831180,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/dry_branches_medium_01/dry_branches_medium_01_arm_2k.jpg",
        "sha256": "53cf4afec248f49ccea0a49975ec9ba0a91bae2124adc802fd80568e17019751",
        "bytes": 2959483,
        "resolutionPx": 2048
      }
    ]
  },
  "ground.rock.scree": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rock_ground_02/rock_ground_02_diff_1k.jpg",
        "sha256": "b3ea55a57b73f89de3ee43cc37f074b3a9fb8bca7301776139be0c5469564a11",
        "bytes": 872985,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/rock_ground_02/rock_ground_02_diff_2k.jpg",
        "sha256": "c8d35e03a2d2b2dfb39d686e44e45b9ceff3bdc5e9ed9e82393997b1d2a48880",
        "bytes": 3469687,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rock_ground_02/rock_ground_02_nor_gl_1k.jpg",
        "sha256": "2dbdc55716072d03d409dbd1f9ee9517d1210d2463e26e92bb0a12b81738e564",
        "bytes": 1380865,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/rock_ground_02/rock_ground_02_nor_gl_2k.jpg",
        "sha256": "661b107c1abcd82c7447f8c49238b504f02e8d12aa0406c029410f8073f12ba5",
        "bytes": 5566160,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rock_ground_02/rock_ground_02_arm_1k.jpg",
        "sha256": "967ef2cf461484337464b28c800d1869fcfe6f7ae617e83427a5d9ec047db54e",
        "bytes": 335500,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/rock_ground_02/rock_ground_02_arm_2k.jpg",
        "sha256": "2a43e10206f57ff45306fa0389b0e99b7e9babde7f043a0b4ad79bc07f5cc06d",
        "bytes": 1350349,
        "resolutionPx": 2048
      }
    ],
    "height": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rock_ground_02/rock_ground_02_disp_1k.jpg",
        "sha256": "e51cce83a9da1f3e7e4e2de344130d0d5500bb1f74196bd0bb71161647080906",
        "bytes": 320770,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/rock_ground_02/rock_ground_02_disp_2k.jpg",
        "sha256": "a0d4aed4559542af31ec60fff76f899e143f931d274edc5f6630c25522fb4fb4",
        "bytes": 1011460,
        "resolutionPx": 2048
      }
    ]
  },
  "ground.mud.bank": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/brown_mud_rocks_01/brown_mud_rocks_01_diff_1k.jpg",
        "sha256": "805675195f875f75b8f34410d8ead8b75c25643cdb2c0a8b0936d0f2698cce8c",
        "bytes": 887215,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/brown_mud_rocks_01/brown_mud_rocks_01_diff_2k.jpg",
        "sha256": "aa4b314c8e488c2d3d0db399e1023420ffb2198293f7ed07441bde7e70c8c57e",
        "bytes": 3144138,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/brown_mud_rocks_01/brown_mud_rocks_01_nor_gl_1k.jpg",
        "sha256": "755bb531b62b3395879d6df2aeb435d1c97104a0c61b6c0e50a428ce676af738",
        "bytes": 1400087,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/brown_mud_rocks_01/brown_mud_rocks_01_nor_gl_2k.jpg",
        "sha256": "23bdf3ea51a396379183e01e5899e62cedcda151c5eb1cd9af95330330feca82",
        "bytes": 4213708,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/brown_mud_rocks_01/brown_mud_rocks_01_arm_1k.jpg",
        "sha256": "c09dab941481c0cbc33a77901d87f8785f4b8e62aea42bb577cf0f252410cb5d",
        "bytes": 514636,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/brown_mud_rocks_01/brown_mud_rocks_01_arm_2k.jpg",
        "sha256": "602c47068ca113726f70259bd6ea12fcdfa3b9034e2cfed9012c27bde8f5ae2c",
        "bytes": 1880570,
        "resolutionPx": 2048
      }
    ],
    "height": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/brown_mud_rocks_01/brown_mud_rocks_01_disp_1k.jpg",
        "sha256": "e3f6f86649719a42c8bee4f1ed95f804cb3b20d6784c3d740d4bb50c00bff262",
        "bytes": 235490,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/brown_mud_rocks_01/brown_mud_rocks_01_disp_2k.jpg",
        "sha256": "d0fa5d1baeeb62c54eb99a05947336b9fd91e19d7ce9a58c8dcc2c6c807622d4",
        "bytes": 635930,
        "resolutionPx": 2048
      }
    ]
  },
  "ground.river.pebbles": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/river_small_rocks/river_small_rocks_diff_1k.jpg",
        "sha256": "adbcaae1f1445d5b49797c71ea2c3f43ccaf7b109f933a427f0d0993d1dbbc51",
        "bytes": 1028735,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/river_small_rocks/river_small_rocks_diff_2k.jpg",
        "sha256": "656a20860f5960cc0f442dd425bfe4607052ab1749efdde35d60c5df9639beac",
        "bytes": 3908784,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/river_small_rocks/river_small_rocks_nor_gl_1k.jpg",
        "sha256": "983f99bd61cdcdeb3d2ebe0cbba851fd58f249d38f9e76a25084a558ee56e8e6",
        "bytes": 1365737,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/river_small_rocks/river_small_rocks_nor_gl_2k.jpg",
        "sha256": "4468fc6354767fd959b74e4cb7095d061e533268189c2336e03cb0be1bddc250",
        "bytes": 4999539,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/river_small_rocks/river_small_rocks_arm_1k.jpg",
        "sha256": "af3438a86857c15bf9efcc6abbbef0648d586312271540c34dc86b64901c8f66",
        "bytes": 932251,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/river_small_rocks/river_small_rocks_arm_2k.jpg",
        "sha256": "073109b53a7b909c4eb705546c03b853c7bcaac92c8e6803ed0382f377e4184f",
        "bytes": 3371627,
        "resolutionPx": 2048
      }
    ],
    "height": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/river_small_rocks/river_small_rocks_disp_1k.jpg",
        "sha256": "6752a6beff2d59fdeb9a62aeb443f01d1c7549e8f3a7196980695b183402713c",
        "bytes": 267156,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Textures/jpg/2k/river_small_rocks/river_small_rocks_disp_2k.jpg",
        "sha256": "1291b6956b5c58ed094e094a8b9ed1ae4badd0cd7fc0fbe5ed2e64b138c6c332",
        "bytes": 788627,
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
  "foliage.grass.meadow": [
    0.081,
    0.08,
    0.021
  ],
  "foliage.fern.green": [
    0.07,
    0.103,
    0.017
  ],
  "foliage.moss.green": [
    0.096,
    0.097,
    0.014
  ],
  "bark.branch.dry": [
    0.085,
    0.069,
    0.055
  ],
  "foliage.broadleaf.green": [
    0.066,
    0.126,
    0.019
  ],
  "ground.rock.scree": [
    0.198,
    0.17,
    0.125
  ],
  "ground.mud.bank": [
    0.105,
    0.08,
    0.05
  ],
  "ground.river.pebbles": [
    0.198,
    0.156,
    0.11
  ]
};
