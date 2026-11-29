/**
 * GÉNÉRÉ par `npm --prefix packages run starter:files -- --models <dossier>` (starter-catalog/scripts/build-files.ts).
 * Ne pas modifier à la main : relancer le script.
 */
import type { TextureFile } from "@terraloom/contracts";

/** Sources épinglées des scans de modèles (glTF 1K et ses annexes, tels que l'éditeur les publie). */
export const STARTER_MODEL_SOURCES: Readonly<Record<string, { slug: string; files: ReadonlyArray<{ uri: string; sha256: string; bytes: number }> }>> = {
  "starter.rock.boulder": {
    "slug": "boulder_01",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/boulder_01/boulder_01_1k.gltf",
        "sha256": "51487934db898b4c24072780a451e34eca5c02e3ada24a62bbc600bbc4019e92",
        "bytes": 2773
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/boulder_01/boulder_01.bin",
        "sha256": "7f5b06503d62bd95bfe9c6b8a354a5cc8ff04a4d271a8cf87a3e3125db4232d7",
        "bytes": 2938808
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/boulder_01/textures/boulder_01_nor_gl_1k.jpg",
        "sha256": "0810cf6e89d89bb6eb065b4d2e2855288f5dcbd2c15c6e40ab90d462021b50aa",
        "bytes": 1183552
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/boulder_01/textures/boulder_01_diff_1k.jpg",
        "sha256": "c38f0e918f6dc16b8d386ba3cdd89805c78320c119a1ceec85856f82b09a65b8",
        "bytes": 987467
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/boulder_01/textures/boulder_01_arm_1k.jpg",
        "sha256": "c57187c5746b6be913fa53846cb44ff78743e7ca5000f131c9627b99563c2b87",
        "bytes": 659386
      }
    ]
  },
  "starter.deadwood.stump": {
    "slug": "tree_stump_01",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/tree_stump_01/tree_stump_01_1k.gltf",
        "sha256": "9c66ba87d693f35eb404acaa96e0eeff831c295b61a0a903795584cbcc3527c9",
        "bytes": 2793
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/tree_stump_01/tree_stump_01.bin",
        "sha256": "b4d9ca70b3c908c4a638fbd6a23ed96c84055bbbf14cf44b89e31ad59fa21e0a",
        "bytes": 965380
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/tree_stump_01/textures/tree_stump_01_nor_gl_1k.jpg",
        "sha256": "425117514b0386bb6df41cb64a61a624d2596472e05777483d4021b3285e3ceb",
        "bytes": 1238404
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/tree_stump_01/textures/tree_stump_01_diff_1k.jpg",
        "sha256": "781ebe420ac4d84f2e44b9e9937a596e3d5d90711d978a1392f8bf3771b5bf31",
        "bytes": 907451
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/tree_stump_01/textures/tree_stump_01_arm_1k.jpg",
        "sha256": "d845cd6ab45288c546267d059ebe1f8a737e174330fe9375e5f99e753f2f95d8",
        "bytes": 825646
      }
    ]
  },
  "starter.deadwood.trunk": {
    "slug": "dead_tree_trunk",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dead_tree_trunk/dead_tree_trunk_1k.gltf",
        "sha256": "8baaf1ff66ba1f79acdceed0dc3797a882990a3abb10b18abe56762f34c26e39",
        "bytes": 2812
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dead_tree_trunk/dead_tree_trunk.bin",
        "sha256": "c1ac6b3195246e8647a28eee2fbfdd4712a045c7cf2dcb4f5abcc2d40a446ca6",
        "bytes": 2293788
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dead_tree_trunk/textures/dead_tree_trunk_nor_gl_1k.jpg",
        "sha256": "b7c393204c93f0c67535ff3b5d723b26598f9dbb2b5110b74249ab88189f026f",
        "bytes": 1053075
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dead_tree_trunk/textures/dead_tree_trunk_diff_1k.jpg",
        "sha256": "bc31d7d23db90d90cfb568c583914eeec11b29716b79096818b706a9e3e0216c",
        "bytes": 713480
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dead_tree_trunk/textures/dead_tree_trunk_arm_1k.jpg",
        "sha256": "0e0f7d64ac4ee3a7e7861a48f4bbd1ec2c026facd8f48b756f6b5d4557af3fd3",
        "bytes": 724384
      }
    ]
  },
  "starter.bush.shrub_02": {
    "slug": "shrub_02",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/shrub_02/shrub_02_1k.gltf",
        "sha256": "99de0a70fe88ad414615cc8d8e020617c8512e2abfe08b911b153a6fcc40d93e",
        "bytes": 8083
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/shrub_02/shrub_02.bin",
        "sha256": "5c1b79da1cfdbac90599542ccd1f75ba433a3a4d356b1ea03655adb39b0e2c96",
        "bytes": 758692
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/shrub_02/textures/shrub_02_nor_gl_1k.jpg",
        "sha256": "54c24e433365d5410223b7ebd2b33042b80831f80976e10768114db5ef6911d7",
        "bytes": 490815
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/shrub_02/textures/shrub_02_diff_1k.jpg",
        "sha256": "9956eff294034d70516d867e9668428a23d782feb3d4c34061dce5e44bacd5a8",
        "bytes": 395120
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/shrub_02/textures/shrub_02_arm_1k.jpg",
        "sha256": "7186bf604d5c02f873aef6de2346cc06b6fa48f47d054edbef36d2c3772c0890",
        "bytes": 313715
      }
    ]
  }
};

/** Versions complètes (N1) des textures des scans de modèles : matériau -> carte -> versions. */
export const STARTER_MODEL_SCAN_FILES: Readonly<Record<string, Readonly<Partial<Record<"baseColor" | "normal" | "orm" | "opacity", readonly TextureFile[]>>>>> = {
  "rock.scan.boulder_01": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/boulder_01/boulder_01_diff_1k.jpg",
        "sha256": "c38f0e918f6dc16b8d386ba3cdd89805c78320c119a1ceec85856f82b09a65b8",
        "bytes": 987467,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/boulder_01/boulder_01_diff_2k.jpg",
        "sha256": "90bbaa17c1fe0254d2b0b6e5148264fa834953a72724d566f14af029eebe3ca3",
        "bytes": 3672483,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/boulder_01/boulder_01_nor_gl_1k.jpg",
        "sha256": "0810cf6e89d89bb6eb065b4d2e2855288f5dcbd2c15c6e40ab90d462021b50aa",
        "bytes": 1183552,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/boulder_01/boulder_01_nor_gl_2k.jpg",
        "sha256": "5174b318712ac7725cbcb55d422607f9c66d7f8d035c5412ab897b5939e2db6b",
        "bytes": 4649207,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/boulder_01/boulder_01_arm_1k.jpg",
        "sha256": "c57187c5746b6be913fa53846cb44ff78743e7ca5000f131c9627b99563c2b87",
        "bytes": 659386,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/boulder_01/boulder_01_arm_2k.jpg",
        "sha256": "ab52859dde519b4822111aa60916b6d21f8a6966c67b6cec44d1cd0775b8a86a",
        "bytes": 2273068,
        "resolutionPx": 2048
      }
    ]
  },
  "bark.scan.tree_stump_01": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/tree_stump_01/tree_stump_01_diff_1k.jpg",
        "sha256": "781ebe420ac4d84f2e44b9e9937a596e3d5d90711d978a1392f8bf3771b5bf31",
        "bytes": 907451,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/tree_stump_01/tree_stump_01_diff_2k.jpg",
        "sha256": "77d5238bc40168bcff0833dcf6510aecea4a2b6746968fed7879c5ca7864e6f5",
        "bytes": 3189746,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/tree_stump_01/tree_stump_01_nor_gl_1k.jpg",
        "sha256": "425117514b0386bb6df41cb64a61a624d2596472e05777483d4021b3285e3ceb",
        "bytes": 1238404,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/tree_stump_01/tree_stump_01_nor_gl_2k.jpg",
        "sha256": "2cf395f2779c9e3dfab96088af1384573ecc3f36edbd5ccae8dfe26577c969b0",
        "bytes": 4415649,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/tree_stump_01/tree_stump_01_arm_1k.jpg",
        "sha256": "d845cd6ab45288c546267d059ebe1f8a737e174330fe9375e5f99e753f2f95d8",
        "bytes": 825646,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/tree_stump_01/tree_stump_01_arm_2k.jpg",
        "sha256": "b025cf566d4ce1da452353f3d98c6ddee2fa63b2b440cfa94d9405de347f846f",
        "bytes": 2801595,
        "resolutionPx": 2048
      }
    ]
  },
  "bark.scan.dead_tree_trunk": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dead_tree_trunk/dead_tree_trunk_diff_1k.jpg",
        "sha256": "bc31d7d23db90d90cfb568c583914eeec11b29716b79096818b706a9e3e0216c",
        "bytes": 713480,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/dead_tree_trunk/dead_tree_trunk_diff_2k.jpg",
        "sha256": "57b3f04a2b9b1017abfefbbca1b5d4f5421960fefd964a0b9dd4036be4d58d0c",
        "bytes": 2580084,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dead_tree_trunk/dead_tree_trunk_nor_gl_1k.jpg",
        "sha256": "b7c393204c93f0c67535ff3b5d723b26598f9dbb2b5110b74249ab88189f026f",
        "bytes": 1053075,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/dead_tree_trunk/dead_tree_trunk_nor_gl_2k.jpg",
        "sha256": "9447959386aa3ee0e3552bd095c3dbbcb13c58cc6a87cb4b51cc4517b695040c",
        "bytes": 3804907,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dead_tree_trunk/dead_tree_trunk_arm_1k.jpg",
        "sha256": "0e0f7d64ac4ee3a7e7861a48f4bbd1ec2c026facd8f48b756f6b5d4557af3fd3",
        "bytes": 724384,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/dead_tree_trunk/dead_tree_trunk_arm_2k.jpg",
        "sha256": "f244cfbfab760d877980065593710f74947bb70eac9d47d9a189537d23ba1f6b",
        "bytes": 2608763,
        "resolutionPx": 2048
      }
    ]
  },
  "foliage.scan.shrub_02": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/shrub_02/shrub_02_diff_1k.jpg",
        "sha256": "9956eff294034d70516d867e9668428a23d782feb3d4c34061dce5e44bacd5a8",
        "bytes": 395120,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/shrub_02/shrub_02_diff_2k.jpg",
        "sha256": "ac1f0a16eef67a6e4884f3a5e913d7562f310c7a7a73d1f6039fbcd120445ca5",
        "bytes": 1319985,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/shrub_02/shrub_02_nor_gl_1k.jpg",
        "sha256": "54c24e433365d5410223b7ebd2b33042b80831f80976e10768114db5ef6911d7",
        "bytes": 490815,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/shrub_02/shrub_02_nor_gl_2k.jpg",
        "sha256": "015833e2454cb3140730e1b89c12981de26023144df678eb2c88763d572e6250",
        "bytes": 1667532,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/shrub_02/shrub_02_arm_1k.jpg",
        "sha256": "7186bf604d5c02f873aef6de2346cc06b6fa48f47d054edbef36d2c3772c0890",
        "bytes": 313715,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/shrub_02/shrub_02_arm_2k.jpg",
        "sha256": "52c769baab5a4d33e8967cea904bf57e34f45767ac8de302103d13f726dd0415",
        "bytes": 1039322,
        "resolutionPx": 2048
      }
    ],
    "opacity": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/shrub_02/shrub_02_alpha_1k.jpg",
        "sha256": "b506f2e34bd9ed974050c30308e77ec5b5d391b110fad394e806d9889e0450f1",
        "bytes": 116592,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/shrub_02/shrub_02_alpha_2k.jpg",
        "sha256": "8e050211a0f5a16c2cfa6e3a02f7c19be8f1f42d83fb378a58779751f7689429",
        "bytes": 271469,
        "resolutionPx": 2048
      }
    ]
  }
};

/** Couleur moyenne linéaire de chaque aperçu de couleur (couleur de secours du matériau). */
export const STARTER_MODEL_SCAN_MEANS: Readonly<Record<string, readonly [number, number, number]>> = {
  "rock.scan.boulder_01": [
    0.176,
    0.116,
    0.076
  ],
  "bark.scan.tree_stump_01": [
    0.124,
    0.085,
    0.046
  ],
  "bark.scan.dead_tree_trunk": [
    0.046,
    0.033,
    0.016
  ],
  "foliage.scan.shrub_02": [
    0.152,
    0.103,
    0.053
  ]
};
