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
  },
  "starter.rock.mossy_01": {
    "slug": "rock_moss_set_01",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/rock_moss_set_01_1k.gltf",
        "sha256": "c36675aca9c6b2be7785c2534cf413b03ec82a5a2a5407a2b1c0cdb0346c9727",
        "bytes": 9987
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/rock_moss_set_01.bin",
        "sha256": "de8360e6175879aaf02c171911069cf5f1852547f9ca7f10e440085dbcc3315e",
        "bytes": 1466380
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_moss_set_01/rock_moss_set_01_nor_gl_1k.jpg",
        "sha256": "eb4aad3f207f1dc5b624d74ae240372171626a66912bd71adf7bd3e518181d6e",
        "bytes": 209975
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_moss_set_01/rock_moss_set_01_diff_1k.jpg",
        "sha256": "40cea65d8aa4ee73a93b04af19963834d061eee9779c3fc2c1cba76eef812ccc",
        "bytes": 168099
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_moss_set_01/rock_moss_set_01_rough_1k.jpg",
        "sha256": "4d6ec46623abd8e2cdb855f59c7ce31873ad61b36b60e4de579e9e776a497c6b",
        "bytes": 82624
      }
    ]
  },
  "starter.rock.mossy_02": {
    "slug": "rock_moss_set_01",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/rock_moss_set_01_1k.gltf",
        "sha256": "c36675aca9c6b2be7785c2534cf413b03ec82a5a2a5407a2b1c0cdb0346c9727",
        "bytes": 9987
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/rock_moss_set_01.bin",
        "sha256": "de8360e6175879aaf02c171911069cf5f1852547f9ca7f10e440085dbcc3315e",
        "bytes": 1466380
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_nor_gl_1k.jpg",
        "sha256": "eb4aad3f207f1dc5b624d74ae240372171626a66912bd71adf7bd3e518181d6e",
        "bytes": 209975
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_diff_1k.jpg",
        "sha256": "40cea65d8aa4ee73a93b04af19963834d061eee9779c3fc2c1cba76eef812ccc",
        "bytes": 168099
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_rough_1k.jpg",
        "sha256": "4d6ec46623abd8e2cdb855f59c7ce31873ad61b36b60e4de579e9e776a497c6b",
        "bytes": 82624
      }
    ]
  },
  "starter.rock.mossy_03": {
    "slug": "rock_moss_set_01",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/rock_moss_set_01_1k.gltf",
        "sha256": "c36675aca9c6b2be7785c2534cf413b03ec82a5a2a5407a2b1c0cdb0346c9727",
        "bytes": 9987
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/rock_moss_set_01.bin",
        "sha256": "de8360e6175879aaf02c171911069cf5f1852547f9ca7f10e440085dbcc3315e",
        "bytes": 1466380
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_nor_gl_1k.jpg",
        "sha256": "eb4aad3f207f1dc5b624d74ae240372171626a66912bd71adf7bd3e518181d6e",
        "bytes": 209975
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_diff_1k.jpg",
        "sha256": "40cea65d8aa4ee73a93b04af19963834d061eee9779c3fc2c1cba76eef812ccc",
        "bytes": 168099
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_rough_1k.jpg",
        "sha256": "4d6ec46623abd8e2cdb855f59c7ce31873ad61b36b60e4de579e9e776a497c6b",
        "bytes": 82624
      }
    ]
  },
  "starter.rock.mossy_04": {
    "slug": "rock_moss_set_01",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/rock_moss_set_01_1k.gltf",
        "sha256": "c36675aca9c6b2be7785c2534cf413b03ec82a5a2a5407a2b1c0cdb0346c9727",
        "bytes": 9987
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/rock_moss_set_01.bin",
        "sha256": "de8360e6175879aaf02c171911069cf5f1852547f9ca7f10e440085dbcc3315e",
        "bytes": 1466380
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_nor_gl_1k.jpg",
        "sha256": "eb4aad3f207f1dc5b624d74ae240372171626a66912bd71adf7bd3e518181d6e",
        "bytes": 209975
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_diff_1k.jpg",
        "sha256": "40cea65d8aa4ee73a93b04af19963834d061eee9779c3fc2c1cba76eef812ccc",
        "bytes": 168099
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_rough_1k.jpg",
        "sha256": "4d6ec46623abd8e2cdb855f59c7ce31873ad61b36b60e4de579e9e776a497c6b",
        "bytes": 82624
      }
    ]
  },
  "starter.rock.mossy_05": {
    "slug": "rock_moss_set_01",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/rock_moss_set_01_1k.gltf",
        "sha256": "c36675aca9c6b2be7785c2534cf413b03ec82a5a2a5407a2b1c0cdb0346c9727",
        "bytes": 9987
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/rock_moss_set_01.bin",
        "sha256": "de8360e6175879aaf02c171911069cf5f1852547f9ca7f10e440085dbcc3315e",
        "bytes": 1466380
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_nor_gl_1k.jpg",
        "sha256": "eb4aad3f207f1dc5b624d74ae240372171626a66912bd71adf7bd3e518181d6e",
        "bytes": 209975
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_diff_1k.jpg",
        "sha256": "40cea65d8aa4ee73a93b04af19963834d061eee9779c3fc2c1cba76eef812ccc",
        "bytes": 168099
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_rough_1k.jpg",
        "sha256": "4d6ec46623abd8e2cdb855f59c7ce31873ad61b36b60e4de579e9e776a497c6b",
        "bytes": 82624
      }
    ]
  },
  "starter.rock.mossy_06": {
    "slug": "rock_moss_set_01",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/rock_moss_set_01_1k.gltf",
        "sha256": "c36675aca9c6b2be7785c2534cf413b03ec82a5a2a5407a2b1c0cdb0346c9727",
        "bytes": 9987
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/rock_moss_set_01.bin",
        "sha256": "de8360e6175879aaf02c171911069cf5f1852547f9ca7f10e440085dbcc3315e",
        "bytes": 1466380
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_nor_gl_1k.jpg",
        "sha256": "eb4aad3f207f1dc5b624d74ae240372171626a66912bd71adf7bd3e518181d6e",
        "bytes": 209975
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_diff_1k.jpg",
        "sha256": "40cea65d8aa4ee73a93b04af19963834d061eee9779c3fc2c1cba76eef812ccc",
        "bytes": 168099
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_01/textures/rock_moss_set_01_rough_1k.jpg",
        "sha256": "4d6ec46623abd8e2cdb855f59c7ce31873ad61b36b60e4de579e9e776a497c6b",
        "bytes": 82624
      }
    ]
  },
  "starter.rock.mossy_07": {
    "slug": "rock_moss_set_02",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02_1k.gltf",
        "sha256": "c3b992a7622e94f7d8da97a47277a2a5177a513af0312a127ec908d4056c97db",
        "bytes": 11608
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02.bin",
        "sha256": "2df9d8eaaca4207529b0f613d4886d3962d0b9ffc0cdfd2bc4bf35dbcd391cb5",
        "bytes": 1316572
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_moss_set_02/rock_moss_set_02_nor_gl_1k.jpg",
        "sha256": "dd2503789089fb72ef469efd14364d393e769c0de8781a251475cac7e0b6f51d",
        "bytes": 273527
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_moss_set_02/rock_moss_set_02_diff_1k.jpg",
        "sha256": "91dd2cc77d5198b067d77e5bdb3fa8ee7b8950aeff5aec2c1ccaddb76dcca481",
        "bytes": 194307
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_moss_set_02/rock_moss_set_02_rough_1k.jpg",
        "sha256": "12252219a98a560940359973e83af831abdcfab0ead3f0a2a7b135a0143105f1",
        "bytes": 146226
      }
    ]
  },
  "starter.rock.mossy_08": {
    "slug": "rock_moss_set_02",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02_1k.gltf",
        "sha256": "c3b992a7622e94f7d8da97a47277a2a5177a513af0312a127ec908d4056c97db",
        "bytes": 11608
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02.bin",
        "sha256": "2df9d8eaaca4207529b0f613d4886d3962d0b9ffc0cdfd2bc4bf35dbcd391cb5",
        "bytes": 1316572
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_nor_gl_1k.jpg",
        "sha256": "dd2503789089fb72ef469efd14364d393e769c0de8781a251475cac7e0b6f51d",
        "bytes": 273527
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_diff_1k.jpg",
        "sha256": "91dd2cc77d5198b067d77e5bdb3fa8ee7b8950aeff5aec2c1ccaddb76dcca481",
        "bytes": 194307
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_rough_1k.jpg",
        "sha256": "12252219a98a560940359973e83af831abdcfab0ead3f0a2a7b135a0143105f1",
        "bytes": 146226
      }
    ]
  },
  "starter.rock.mossy_09": {
    "slug": "rock_moss_set_02",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02_1k.gltf",
        "sha256": "c3b992a7622e94f7d8da97a47277a2a5177a513af0312a127ec908d4056c97db",
        "bytes": 11608
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02.bin",
        "sha256": "2df9d8eaaca4207529b0f613d4886d3962d0b9ffc0cdfd2bc4bf35dbcd391cb5",
        "bytes": 1316572
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_nor_gl_1k.jpg",
        "sha256": "dd2503789089fb72ef469efd14364d393e769c0de8781a251475cac7e0b6f51d",
        "bytes": 273527
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_diff_1k.jpg",
        "sha256": "91dd2cc77d5198b067d77e5bdb3fa8ee7b8950aeff5aec2c1ccaddb76dcca481",
        "bytes": 194307
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_rough_1k.jpg",
        "sha256": "12252219a98a560940359973e83af831abdcfab0ead3f0a2a7b135a0143105f1",
        "bytes": 146226
      }
    ]
  },
  "starter.rock.mossy_10": {
    "slug": "rock_moss_set_02",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02_1k.gltf",
        "sha256": "c3b992a7622e94f7d8da97a47277a2a5177a513af0312a127ec908d4056c97db",
        "bytes": 11608
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02.bin",
        "sha256": "2df9d8eaaca4207529b0f613d4886d3962d0b9ffc0cdfd2bc4bf35dbcd391cb5",
        "bytes": 1316572
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_nor_gl_1k.jpg",
        "sha256": "dd2503789089fb72ef469efd14364d393e769c0de8781a251475cac7e0b6f51d",
        "bytes": 273527
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_diff_1k.jpg",
        "sha256": "91dd2cc77d5198b067d77e5bdb3fa8ee7b8950aeff5aec2c1ccaddb76dcca481",
        "bytes": 194307
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_rough_1k.jpg",
        "sha256": "12252219a98a560940359973e83af831abdcfab0ead3f0a2a7b135a0143105f1",
        "bytes": 146226
      }
    ]
  },
  "starter.rock.mossy_11": {
    "slug": "rock_moss_set_02",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02_1k.gltf",
        "sha256": "c3b992a7622e94f7d8da97a47277a2a5177a513af0312a127ec908d4056c97db",
        "bytes": 11608
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02.bin",
        "sha256": "2df9d8eaaca4207529b0f613d4886d3962d0b9ffc0cdfd2bc4bf35dbcd391cb5",
        "bytes": 1316572
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_nor_gl_1k.jpg",
        "sha256": "dd2503789089fb72ef469efd14364d393e769c0de8781a251475cac7e0b6f51d",
        "bytes": 273527
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_diff_1k.jpg",
        "sha256": "91dd2cc77d5198b067d77e5bdb3fa8ee7b8950aeff5aec2c1ccaddb76dcca481",
        "bytes": 194307
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_rough_1k.jpg",
        "sha256": "12252219a98a560940359973e83af831abdcfab0ead3f0a2a7b135a0143105f1",
        "bytes": 146226
      }
    ]
  },
  "starter.rock.mossy_12": {
    "slug": "rock_moss_set_02",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02_1k.gltf",
        "sha256": "c3b992a7622e94f7d8da97a47277a2a5177a513af0312a127ec908d4056c97db",
        "bytes": 11608
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02.bin",
        "sha256": "2df9d8eaaca4207529b0f613d4886d3962d0b9ffc0cdfd2bc4bf35dbcd391cb5",
        "bytes": 1316572
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_nor_gl_1k.jpg",
        "sha256": "dd2503789089fb72ef469efd14364d393e769c0de8781a251475cac7e0b6f51d",
        "bytes": 273527
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_diff_1k.jpg",
        "sha256": "91dd2cc77d5198b067d77e5bdb3fa8ee7b8950aeff5aec2c1ccaddb76dcca481",
        "bytes": 194307
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_rough_1k.jpg",
        "sha256": "12252219a98a560940359973e83af831abdcfab0ead3f0a2a7b135a0143105f1",
        "bytes": 146226
      }
    ]
  },
  "starter.rock.mossy_13": {
    "slug": "rock_moss_set_02",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02_1k.gltf",
        "sha256": "c3b992a7622e94f7d8da97a47277a2a5177a513af0312a127ec908d4056c97db",
        "bytes": 11608
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/rock_moss_set_02.bin",
        "sha256": "2df9d8eaaca4207529b0f613d4886d3962d0b9ffc0cdfd2bc4bf35dbcd391cb5",
        "bytes": 1316572
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_nor_gl_1k.jpg",
        "sha256": "dd2503789089fb72ef469efd14364d393e769c0de8781a251475cac7e0b6f51d",
        "bytes": 273527
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_diff_1k.jpg",
        "sha256": "91dd2cc77d5198b067d77e5bdb3fa8ee7b8950aeff5aec2c1ccaddb76dcca481",
        "bytes": 194307
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_moss_set_02/textures/rock_moss_set_02_rough_1k.jpg",
        "sha256": "12252219a98a560940359973e83af831abdcfab0ead3f0a2a7b135a0143105f1",
        "bytes": 146226
      }
    ]
  },
  "starter.rock.stone_07": {
    "slug": "rock_07",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_07/rock_07_1k.gltf",
        "sha256": "efcc2dcaa133ff8ad5c865dc2135772e8f5dbc83fa38db2ee2cf25382436b6e6",
        "bytes": 2979
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_07/rock_07.bin",
        "sha256": "e4a532a6d6cf4a08c288f501b790f32cba0528136a29959ce774c3cd39369e7e",
        "bytes": 468936
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_07/rock_07_nor_gl_1k.jpg",
        "sha256": "57cb2210951aeb376164fce5f7c65f03e5599def04873b56cad0f173c275d78d",
        "bytes": 766986
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_07/rock_07_diff_1k.jpg",
        "sha256": "8ff1965aa1664cc4abcc0131c44ee2b97ab14d6e131d7a51429ff261eeb101c8",
        "bytes": 635452
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_07/rock_07_arm_1k.jpg",
        "sha256": "1ed76e9a8542c76bdc6b7b018720ae1f52cd75d9f5ae719f613de3f5032cf4da",
        "bytes": 309735
      }
    ]
  },
  "starter.rock.stone_09": {
    "slug": "rock_09",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_09/rock_09_1k.gltf",
        "sha256": "636e57eb0090889627da18edaec202ff9f65f83101b94f91b7da4d21dc080ab9",
        "bytes": 2745
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_09/rock_09.bin",
        "sha256": "780c37d6fc11ca3a01c3763535ef883908b6007271a46bd446d2289ded820751",
        "bytes": 286592
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_09/rock_09_nor_gl_1k.jpg",
        "sha256": "2195b5c7da3a23af2a5f93dbb20f38bc069028509b106397bc8d2aee0bc55729",
        "bytes": 757031
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_09/rock_09_diff_1k.jpg",
        "sha256": "afb7ae5ae82238d304aba589391ac6bc87f7cf1dbfe50980c21f762cfdd87efd",
        "bytes": 595103
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_09/rock_09_arm_1k.jpg",
        "sha256": "594e2cec49e6bb40bd9bab2649e37dcc261079456cf4d6f680f56770c19db5ea",
        "bytes": 322950
      }
    ]
  },
  "starter.rock.face_01": {
    "slug": "rock_face_01",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_face_01/rock_face_01_1k.gltf",
        "sha256": "96c332c01d173a2431115f3bac29be101fba341e5500e2a08e384f4edd17299e",
        "bytes": 2793
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_face_01/rock_face_01.bin",
        "sha256": "873eac0319333e92bc96ddeedf8ebf69dc3c68ff1dfe32d8c14ddc165cdb20ac",
        "bytes": 476436
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_face_01/rock_face_01_nor_gl_1k.jpg",
        "sha256": "9a9d85b9a01f4e24fc9ceec8baf96c019f552bca69591ff544c7a725e28b1d97",
        "bytes": 1023400
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_face_01/rock_face_01_diff_1k.jpg",
        "sha256": "41bd26ed2db1332b1ebb4b1326fd8af4d21f0f0eb57b8ea385033115c722cfdb",
        "bytes": 853749
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_face_01/rock_face_01_arm_1k.jpg",
        "sha256": "59128c79d207a50a69a38002986135ade3b19642d26158cec141eca41578c9ca",
        "bytes": 693610
      }
    ]
  },
  "starter.rock.face_02": {
    "slug": "rock_face_02",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_face_02/rock_face_02_1k.gltf",
        "sha256": "ebeab82d463c89eb5f894b85807da111280a73b552d694257118f3f2d47bf760",
        "bytes": 2794
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/rock_face_02/rock_face_02.bin",
        "sha256": "cfa3dea8f0f91525b5dfe93d889acacf961d20f7174aae100eae2c6e101edf31",
        "bytes": 702068
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_face_02/rock_face_02_nor_gl_1k.jpg",
        "sha256": "a9dc200810f5488395fdc928b5a9441c007c33047d0375d946f33dcd2ff1c853",
        "bytes": 1082942
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_face_02/rock_face_02_diff_1k.jpg",
        "sha256": "d777f2c9b598773c2143751c34913cf5eef0ae392af31fb73c28b98afab6fb7b",
        "bytes": 920193
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_face_02/rock_face_02_arm_1k.jpg",
        "sha256": "0f3f64b9f56e3c5cecbb99e45d8fa0d4cbf025d4455439d1c5f6672a408365ee",
        "bytes": 820389
      }
    ]
  },
  "starter.deadwood.stump_02": {
    "slug": "tree_stump_02",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/tree_stump_02/tree_stump_02_1k.gltf",
        "sha256": "a79189160d1c7cfd6d875ab4470e4d2ff9cee08d58943be69d6028034a08c7ec",
        "bytes": 2802
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/tree_stump_02/tree_stump_02.bin",
        "sha256": "db5e85d08beb889f0cc5be3b9bdfbcb1ae6df47e8e242af3c355766422f49d1d",
        "bytes": 1433880
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/tree_stump_02/tree_stump_02_nor_gl_1k.jpg",
        "sha256": "24c07761bbdfd43b5342690b4f8dd7fc0773f9e4b966dd310bb77fa5c5ede77a",
        "bytes": 1334839
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/tree_stump_02/tree_stump_02_diff_1k.jpg",
        "sha256": "318dbe92494887d137607144ef20bc170cbda1796dad15364ecf40683a79b8a2",
        "bytes": 901605
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/tree_stump_02/tree_stump_02_arm_1k.jpg",
        "sha256": "d009168a1e043b9b980dd23a1699805d8888b8fe9cc79455f809a4e58d18b96b",
        "bytes": 796214
      }
    ]
  },
  "starter.deadwood.trunk_02": {
    "slug": "dead_tree_trunk_02",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dead_tree_trunk_02/dead_tree_trunk_02_1k.gltf",
        "sha256": "b486ab1f0c7f4972e0eec97b19de53b26a34d09f07da5f9c2a70f8621f9e574c",
        "bytes": 2849
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dead_tree_trunk_02/dead_tree_trunk_02.bin",
        "sha256": "2b1b7ca07d98396ddc1987e367dcff9734df16b62e997c14837512d134687ded",
        "bytes": 1974352
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dead_tree_trunk_02/dead_tree_trunk_02_nor_gl_1k.jpg",
        "sha256": "9b26c29b89afced0ddb91dbe6f917e59038bed5ba6076dfceb8d1b4b00ca04f7",
        "bytes": 1192056
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dead_tree_trunk_02/dead_tree_trunk_02_diff_1k.jpg",
        "sha256": "fac23e81ab5639dcde93db605e5dd94c65e0aa2b1fb4a303f37de9afbb9af5b4",
        "bytes": 932059
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dead_tree_trunk_02/dead_tree_trunk_02_arm_1k.jpg",
        "sha256": "ea15561ce36572ebd0db3c997f70d68a76d4bcbfef7efb4f91c8fd3b5f766e62",
        "bytes": 805609
      }
    ]
  },
  "starter.deadwood.branch_a": {
    "slug": "dry_branches_medium_01",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dry_branches_medium_01/dry_branches_medium_01_1k.gltf",
        "sha256": "23f328ded9be1e151ccd7994b303c70221551544c4857a71474c1c01a14b8a22",
        "bytes": 5844
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dry_branches_medium_01/dry_branches_medium_01.bin",
        "sha256": "969da1e8cbb2d8201e7fa0fc0dac5b19ef354b32c3d8c62dd9faa7cb3833d8ca",
        "bytes": 465172
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dry_branches_medium_01/dry_branches_medium_01_nor_gl_1k.jpg",
        "sha256": "62f5205bfec599000bb7a430e003bbada939bc8d7976a7d3ab7709fd5893413c",
        "bytes": 1170647
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dry_branches_medium_01/dry_branches_medium_01_diff_1k.jpg",
        "sha256": "1fbaf810a9ca29d2faf0a179834e8dce10cf4854bafe13f63af111030b3ec660",
        "bytes": 778799
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dry_branches_medium_01/dry_branches_medium_01_arm_1k.jpg",
        "sha256": "6d1ba6f4763d2815301a15bf62eaf68c345cecafb107e2681d12f26fbc657f5a",
        "bytes": 831180
      }
    ]
  },
  "starter.deadwood.branch_b": {
    "slug": "dry_branches_medium_01",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dry_branches_medium_01/dry_branches_medium_01_1k.gltf",
        "sha256": "23f328ded9be1e151ccd7994b303c70221551544c4857a71474c1c01a14b8a22",
        "bytes": 5844
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dry_branches_medium_01/dry_branches_medium_01.bin",
        "sha256": "969da1e8cbb2d8201e7fa0fc0dac5b19ef354b32c3d8c62dd9faa7cb3833d8ca",
        "bytes": 465172
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dry_branches_medium_01/textures/dry_branches_medium_01_nor_gl_1k.jpg",
        "sha256": "62f5205bfec599000bb7a430e003bbada939bc8d7976a7d3ab7709fd5893413c",
        "bytes": 1170647
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dry_branches_medium_01/textures/dry_branches_medium_01_diff_1k.jpg",
        "sha256": "1fbaf810a9ca29d2faf0a179834e8dce10cf4854bafe13f63af111030b3ec660",
        "bytes": 778799
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dry_branches_medium_01/textures/dry_branches_medium_01_arm_1k.jpg",
        "sha256": "6d1ba6f4763d2815301a15bf62eaf68c345cecafb107e2681d12f26fbc657f5a",
        "bytes": 831180
      }
    ]
  },
  "starter.deadwood.branch_c": {
    "slug": "dry_branches_medium_01",
    "files": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dry_branches_medium_01/dry_branches_medium_01_1k.gltf",
        "sha256": "23f328ded9be1e151ccd7994b303c70221551544c4857a71474c1c01a14b8a22",
        "bytes": 5844
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dry_branches_medium_01/dry_branches_medium_01.bin",
        "sha256": "969da1e8cbb2d8201e7fa0fc0dac5b19ef354b32c3d8c62dd9faa7cb3833d8ca",
        "bytes": 465172
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dry_branches_medium_01/textures/dry_branches_medium_01_nor_gl_1k.jpg",
        "sha256": "62f5205bfec599000bb7a430e003bbada939bc8d7976a7d3ab7709fd5893413c",
        "bytes": 1170647
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dry_branches_medium_01/textures/dry_branches_medium_01_diff_1k.jpg",
        "sha256": "1fbaf810a9ca29d2faf0a179834e8dce10cf4854bafe13f63af111030b3ec660",
        "bytes": 778799
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/dry_branches_medium_01/textures/dry_branches_medium_01_arm_1k.jpg",
        "sha256": "6d1ba6f4763d2815301a15bf62eaf68c345cecafb107e2681d12f26fbc657f5a",
        "bytes": 831180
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
  },
  "rock.scan.rock_moss_set_01": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_moss_set_01/rock_moss_set_01_diff_1k.jpg",
        "sha256": "40cea65d8aa4ee73a93b04af19963834d061eee9779c3fc2c1cba76eef812ccc",
        "bytes": 168099,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_moss_set_01/rock_moss_set_01_diff_2k.jpg",
        "sha256": "bdee6da8baba67bd7e85e414e669cd46aab9afaf755114fb5163f0e68775c3d6",
        "bytes": 649415,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_moss_set_01/rock_moss_set_01_nor_gl_1k.jpg",
        "sha256": "eb4aad3f207f1dc5b624d74ae240372171626a66912bd71adf7bd3e518181d6e",
        "bytes": 209975,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_moss_set_01/rock_moss_set_01_nor_gl_2k.jpg",
        "sha256": "f11c238a203eebd5e82da3a50468040a78d25fd2e46783c4ad79b1022b144c0d",
        "bytes": 840957,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_moss_set_01/rock_moss_set_01_arm_1k.jpg",
        "sha256": "d4d78febf5c27ab3df6f573b5881badd89ac584f09e89e0f6039c2ed6be8dc3b",
        "bytes": 128981,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_moss_set_01/rock_moss_set_01_arm_2k.jpg",
        "sha256": "6950db6ff777260ac42158103c9f00a0cfe30b86b78d8747804549601d309860",
        "bytes": 380871,
        "resolutionPx": 2048
      }
    ]
  },
  "rock.scan.rock_moss_set_02": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_moss_set_02/rock_moss_set_02_diff_1k.jpg",
        "sha256": "91dd2cc77d5198b067d77e5bdb3fa8ee7b8950aeff5aec2c1ccaddb76dcca481",
        "bytes": 194307,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_moss_set_02/rock_moss_set_02_diff_2k.jpg",
        "sha256": "796cbab6ee2708f443f5a57e9081ac8747c703ab035e9cf3a438147bcde187f0",
        "bytes": 750955,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_moss_set_02/rock_moss_set_02_nor_gl_1k.jpg",
        "sha256": "dd2503789089fb72ef469efd14364d393e769c0de8781a251475cac7e0b6f51d",
        "bytes": 273527,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_moss_set_02/rock_moss_set_02_nor_gl_2k.jpg",
        "sha256": "5d2d7095a4ad459b40d3da2c5d9083e0735484a7df6033ac696e4379fb2e86f3",
        "bytes": 1000512,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_moss_set_02/rock_moss_set_02_arm_1k.jpg",
        "sha256": "ec9a95c3174ad8f9efcafc965d441c8ac649bbae38d0f4958435e237d8f0d78d",
        "bytes": 171860,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_moss_set_02/rock_moss_set_02_arm_2k.jpg",
        "sha256": "675583a5714ae600a01741d63c31f77a212317cbae2ab94c9d2893781557bc70",
        "bytes": 546361,
        "resolutionPx": 2048
      }
    ]
  },
  "rock.scan.rock_07": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_07/rock_07_diff_1k.jpg",
        "sha256": "8ff1965aa1664cc4abcc0131c44ee2b97ab14d6e131d7a51429ff261eeb101c8",
        "bytes": 635452,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_07/rock_07_diff_2k.jpg",
        "sha256": "f83d8439faccbda1c74a37421ef9bada9719eff790db000d87ba34c21bce6f72",
        "bytes": 2227207,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_07/rock_07_nor_gl_1k.jpg",
        "sha256": "57cb2210951aeb376164fce5f7c65f03e5599def04873b56cad0f173c275d78d",
        "bytes": 766986,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_07/rock_07_nor_gl_2k.jpg",
        "sha256": "9d5c4dc97891ceb04861ae1194caad64b99b0b486e59572d84537e4e0df4183f",
        "bytes": 2781907,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_07/rock_07_arm_1k.jpg",
        "sha256": "1ed76e9a8542c76bdc6b7b018720ae1f52cd75d9f5ae719f613de3f5032cf4da",
        "bytes": 309735,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_07/rock_07_arm_2k.jpg",
        "sha256": "d083f995ad460c53f436b335493e66d08d911df67a3106293a62521f49131fa6",
        "bytes": 829879,
        "resolutionPx": 2048
      }
    ]
  },
  "rock.scan.rock_09": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_09/rock_09_diff_1k.jpg",
        "sha256": "afb7ae5ae82238d304aba589391ac6bc87f7cf1dbfe50980c21f762cfdd87efd",
        "bytes": 595103,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_09/rock_09_diff_2k.jpg",
        "sha256": "657406a77530db692061b475681f98cbf1c67be81a5c422830dbe6eb36df813a",
        "bytes": 2102702,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_09/rock_09_nor_gl_1k.jpg",
        "sha256": "2195b5c7da3a23af2a5f93dbb20f38bc069028509b106397bc8d2aee0bc55729",
        "bytes": 757031,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_09/rock_09_nor_gl_2k.jpg",
        "sha256": "944b7763b6431671e07b4e7ebe082cf747e791513e27c830a3bb2dbee0246614",
        "bytes": 2565303,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_09/rock_09_arm_1k.jpg",
        "sha256": "594e2cec49e6bb40bd9bab2649e37dcc261079456cf4d6f680f56770c19db5ea",
        "bytes": 322950,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_09/rock_09_arm_2k.jpg",
        "sha256": "eaedeb8428079a27bc5e290a61375454035b5fcfb1e9c7d16ce4bc85313789da",
        "bytes": 863180,
        "resolutionPx": 2048
      }
    ]
  },
  "rock.scan.rock_face_01": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_face_01/rock_face_01_diff_1k.jpg",
        "sha256": "41bd26ed2db1332b1ebb4b1326fd8af4d21f0f0eb57b8ea385033115c722cfdb",
        "bytes": 853749,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_face_01/rock_face_01_diff_2k.jpg",
        "sha256": "447525a84e88138bdaecd90d6a3dd957bd81031a8652fa1809c7a3af0033f465",
        "bytes": 3167302,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_face_01/rock_face_01_nor_gl_1k.jpg",
        "sha256": "9a9d85b9a01f4e24fc9ceec8baf96c019f552bca69591ff544c7a725e28b1d97",
        "bytes": 1023400,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_face_01/rock_face_01_nor_gl_2k.jpg",
        "sha256": "751749444a78cedbb0e1fcde38eb5cbb8ac30095fafec823c64f67fb7a04d8c6",
        "bytes": 3970196,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_face_01/rock_face_01_arm_1k.jpg",
        "sha256": "59128c79d207a50a69a38002986135ade3b19642d26158cec141eca41578c9ca",
        "bytes": 693610,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_face_01/rock_face_01_arm_2k.jpg",
        "sha256": "4738d73c0cd757971dcb32e52ba644b9e520173127108a342a3478a8586a805d",
        "bytes": 2592972,
        "resolutionPx": 2048
      }
    ]
  },
  "rock.scan.rock_face_02": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_face_02/rock_face_02_diff_1k.jpg",
        "sha256": "d777f2c9b598773c2143751c34913cf5eef0ae392af31fb73c28b98afab6fb7b",
        "bytes": 920193,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_face_02/rock_face_02_diff_2k.jpg",
        "sha256": "928fe2b96672ed5104abbeb5eaa7611ac65218d6b4e392f523549426284e2379",
        "bytes": 3399918,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_face_02/rock_face_02_nor_gl_1k.jpg",
        "sha256": "a9dc200810f5488395fdc928b5a9441c007c33047d0375d946f33dcd2ff1c853",
        "bytes": 1082942,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_face_02/rock_face_02_nor_gl_2k.jpg",
        "sha256": "bb1a4cd13b02346f90efc95e71f9e019a7bc4169bd5f5d2b38825694b3c81253",
        "bytes": 4023813,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/rock_face_02/rock_face_02_arm_1k.jpg",
        "sha256": "0f3f64b9f56e3c5cecbb99e45d8fa0d4cbf025d4455439d1c5f6672a408365ee",
        "bytes": 820389,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/rock_face_02/rock_face_02_arm_2k.jpg",
        "sha256": "06e106bf0d1c885cb245b5a85fb283d00e5871116c5bc8cc39bea150799dd4b8",
        "bytes": 2973304,
        "resolutionPx": 2048
      }
    ]
  },
  "bark.scan.tree_stump_02": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/tree_stump_02/tree_stump_02_diff_1k.jpg",
        "sha256": "318dbe92494887d137607144ef20bc170cbda1796dad15364ecf40683a79b8a2",
        "bytes": 901605,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/tree_stump_02/tree_stump_02_diff_2k.jpg",
        "sha256": "8078862e35578a8f7ea1e82072cb7e6f5d7f137290c2d0da6c783b3080a782b0",
        "bytes": 3435356,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/tree_stump_02/tree_stump_02_nor_gl_1k.jpg",
        "sha256": "24c07761bbdfd43b5342690b4f8dd7fc0773f9e4b966dd310bb77fa5c5ede77a",
        "bytes": 1334839,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/tree_stump_02/tree_stump_02_nor_gl_2k.jpg",
        "sha256": "e59283307ef698f9a43e95db5493d98b2b03b5b90682d9bb6158c4187f6154ab",
        "bytes": 5232690,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/tree_stump_02/tree_stump_02_arm_1k.jpg",
        "sha256": "d009168a1e043b9b980dd23a1699805d8888b8fe9cc79455f809a4e58d18b96b",
        "bytes": 796214,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/tree_stump_02/tree_stump_02_arm_2k.jpg",
        "sha256": "d34610d4d6133c28688eb68208c9be223580f6c7b43e98c5d35dea48266512d3",
        "bytes": 2924552,
        "resolutionPx": 2048
      }
    ]
  },
  "bark.scan.dead_tree_trunk_02": {
    "baseColor": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dead_tree_trunk_02/dead_tree_trunk_02_diff_1k.jpg",
        "sha256": "fac23e81ab5639dcde93db605e5dd94c65e0aa2b1fb4a303f37de9afbb9af5b4",
        "bytes": 932059,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/dead_tree_trunk_02/dead_tree_trunk_02_diff_2k.jpg",
        "sha256": "d5b928c12885249e5a5fbe13619ac9693a67f6196137cc9eadedd5a6b90a87de",
        "bytes": 3484654,
        "resolutionPx": 2048
      }
    ],
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dead_tree_trunk_02/dead_tree_trunk_02_nor_gl_1k.jpg",
        "sha256": "9b26c29b89afced0ddb91dbe6f917e59038bed5ba6076dfceb8d1b4b00ca04f7",
        "bytes": 1192056,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/dead_tree_trunk_02/dead_tree_trunk_02_nor_gl_2k.jpg",
        "sha256": "c01134451c6610e3c9225f16d8da2080b0eaba4df137e2bf1a7980d7ce417f35",
        "bytes": 4920531,
        "resolutionPx": 2048
      }
    ],
    "orm": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dead_tree_trunk_02/dead_tree_trunk_02_arm_1k.jpg",
        "sha256": "ea15561ce36572ebd0db3c997f70d68a76d4bcbfef7efb4f91c8fd3b5f766e62",
        "bytes": 805609,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/dead_tree_trunk_02/dead_tree_trunk_02_arm_2k.jpg",
        "sha256": "0be2e1a7c945090c385c7ae2636e6e6c341d4da14d741164b5cfe3080655331d",
        "bytes": 2968937,
        "resolutionPx": 2048
      }
    ]
  },
  "bark.scan.dry_branches_medium_01": {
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
    "normal": [
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/dry_branches_medium_01/dry_branches_medium_01_nor_gl_1k.jpg",
        "sha256": "62f5205bfec599000bb7a430e003bbada939bc8d7976a7d3ab7709fd5893413c",
        "bytes": 1170647,
        "resolutionPx": 1024
      },
      {
        "uri": "https://dl.polyhaven.org/file/ph-assets/Models/jpg/2k/dry_branches_medium_01/dry_branches_medium_01_nor_gl_2k.jpg",
        "sha256": "62c2352a8b194889cb6a9430e74fff044a6fa0b34c579d8d5be1b3fd539b7f14",
        "bytes": 4559165,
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
  ],
  "rock.scan.rock_moss_set_01": [
    0.08,
    0.051,
    0.024
  ],
  "rock.scan.rock_moss_set_02": [
    0.092,
    0.08,
    0.051
  ],
  "rock.scan.rock_07": [
    0.187,
    0.121,
    0.074
  ],
  "rock.scan.rock_09": [
    0.085,
    0.05,
    0.024
  ],
  "rock.scan.rock_face_01": [
    0.17,
    0.128,
    0.077
  ],
  "rock.scan.rock_face_02": [
    0.19,
    0.141,
    0.071
  ],
  "bark.scan.tree_stump_02": [
    0.123,
    0.081,
    0.044
  ],
  "bark.scan.dead_tree_trunk_02": [
    0.148,
    0.094,
    0.05
  ],
  "bark.scan.dry_branches_medium_01": [
    0.085,
    0.069,
    0.055
  ]
};
