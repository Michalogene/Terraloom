import { readFile } from "node:fs/promises";
import path from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type {
  AssetManifest,
  LodLevel,
  MaterialDef,
} from "@terraloom/contracts";
import { createMockDataSource } from "@/lib/data";
import {
  buildInstancedAssetsGroup,
  disposeInstancedAssetsGroup,
} from "./InstancedAssets";
import {
  loadAssetLodGlb,
  type BinaryFetcherFn,
} from "./asset-loader";
import {
  computeBatchMaxScreenHeight,
  computeProjectedScreenHeight,
  getStandardMinScreenHeight,
  resolveAvailableLod,
  selectLodForScreenHeight,
} from "./lod";
import {
  ORM_CHANNELS,
  buildAssetSlotMaterials,
  createPbrMaterial,
  disposePbrMaterial,
  packOrmDataTexture,
  resolveCatalogUri,
  resolveSlotMaterialDef,
  unpackOrmChannels,
} from "./pbr-materials";

describe("viewer 3D — G6 Vrais assets GLB, LOD et matériaux PBR", () => {
  it("conserve le comportement proxy intact lorsque asset.lods est vide", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    let fetchCalls = 0;

    const bundle = buildInstancedAssetsGroup(
      world.instances,
      world.palette.assets,
      {
        baseUrl: world.palette.baseUrl,
        materials: world.palette.materials,
        binaryFetcher: async () => {
          fetchCalls++;
          throw new Error("Aucun GLB ne doit être téléchargé quand lods est vide");
        },
      },
    );

    await bundle.lodController.preloadInitialLods();
    await bundle.lodController.updateForScreenHeight(0.5);
    await bundle.lodController.updateForCamera([0, 40, 0], 50);

    expect(fetchCalls).toBe(0);
    expect(bundle.meshes.length).toBe(world.instances.length);
    for (const mesh of bundle.meshes) {
      expect(mesh.userData.isProxy).toBe(true);
      expect(mesh.userData.activeLodLevel).toBeNull();
      expect(mesh.geometry.name.startsWith("proxy:")).toBe(true);
    }

    disposeInstancedAssetsGroup(bundle);
  });

  it("sélectionne le niveau de LOD selon minScreenHeight et retombe sur le proxy en dernier recours", () => {
    const lods: LodLevel[] = [
      {
        level: 0,
        uri: "assets/tree/lod0.glb",
        triangles: 4000,
        minScreenHeight: getStandardMinScreenHeight(0), // 0.35
        bytes: 48000,
        sha256: null,
      },
      {
        level: 1,
        uri: "assets/tree/lod1.glb",
        triangles: 2000,
        minScreenHeight: getStandardMinScreenHeight(1), // 0.15
        bytes: 24000,
        sha256: null,
      },
      {
        level: 2,
        uri: "assets/tree/lod2.glb",
        triangles: 800,
        minScreenHeight: getStandardMinScreenHeight(2), // 0.05
        bytes: 9600,
        sha256: null,
      },
      {
        level: 3,
        uri: "assets/tree/lod3.glb",
        triangles: 240,
        minScreenHeight: getStandardMinScreenHeight(3), // 0.015
        bytes: 3200,
        sha256: null,
      },
    ];

    expect(selectLodForScreenHeight([], 0.8)).toEqual({
      kind: "proxy",
      level: null,
      lod: null,
    });

    expect(selectLodForScreenHeight(lods, 0.5).level).toBe(0);
    expect(selectLodForScreenHeight(lods, 0.35).level).toBe(0);
    expect(selectLodForScreenHeight(lods, 0.22).level).toBe(1);
    expect(selectLodForScreenHeight(lods, 0.08).level).toBe(2);
    expect(selectLodForScreenHeight(lods, 0.02).level).toBe(3);

    // Sous le minScreenHeight du dernier LOD -> proxy par défaut
    expect(selectLodForScreenHeight(lods, 0.005)).toEqual({
      kind: "proxy",
      level: null,
      lod: null,
    });

    // Ou maintien du LOD le plus grossier si fallbackToProxy === false
    expect(
      selectLodForScreenHeight(lods, 0.005, { fallbackToProxy: false }).level,
    ).toBe(3);

    // Résolution selon les niveaux déjà chargés en mémoire
    expect(resolveAvailableLod(lods, 0.5, new Set())).toEqual({
      kind: "proxy",
      level: null,
      lod: null,
    });
    expect(resolveAvailableLod(lods, 0.5, new Set([2])).level).toBe(2);
    expect(resolveAvailableLod(lods, 0.2, new Set([0, 2])).level).toBe(0);

    // Vérifie la décroissance monotone de la hauteur projetée avec la distance
    const nearSh = computeProjectedScreenHeight(8, 15, 50);
    const farSh = computeProjectedScreenHeight(8, 150, 50);
    expect(nearSh).toBeGreaterThan(farSh);
    expect(nearSh).toBeGreaterThan(0.35);
    expect(farSh).toBeLessThan(0.15);
  });

  it("lie les textures PBR par emplacement (materialSlots -> MaterialDef.maps) avec ORM = R occlusion, G rugosité, B métal", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const houseAsset = world.palette.assets["bld.house.timber_a"]!;

    // Vérifie la résolution des emplacements matériaux
    const wallsSlot = houseAsset.materialSlots.find((s) => s.slot === "walls")!;
    const resolvedDef = resolveSlotMaterialDef(
      wallsSlot,
      world.palette.materials,
    );
    expect(resolvedDef).not.toBeNull();
    expect(resolvedDef!.id).toBe("plaster.lime.white");

    // Vérifie l'encodage et le décodage des canaux ORM (R = occlusion, G = rugosité, B = métal)
    const occ = new Uint8Array([250, 200, 150, 100]);
    const rough = new Uint8Array([180, 140, 90, 45]);
    const metal = new Uint8Array([0, 32, 128, 255]);
    const ormDataTex = packOrmDataTexture(occ, rough, metal, 2, 2);
    const unpacked = unpackOrmChannels(
      ormDataTex.image.data as Uint8Array,
    );
    expect(Array.from(unpacked.occlusion)).toEqual(Array.from(occ));
    expect(Array.from(unpacked.roughness)).toEqual(Array.from(rough));
    expect(Array.from(unpacked.metallic)).toEqual(Array.from(metal));

    // Crée un MaterialDef avec toutes les textures PBR renseignées
    const texturedDef: MaterialDef = {
      ...resolvedDef!,
      tilingM: 2.5,
      maps: {
        baseColor: "materials/plaster/basecolor.png",
        normal: "materials/plaster/normal.png",
        orm: "materials/plaster/orm.png",
        height: "materials/plaster/height.png",
        emissive: "materials/plaster/emissive.png",
      },
    };

    const requestedUrls: string[] = [];
    const customTextureLoader = (url: string): THREE.Texture => {
      requestedUrls.push(url);
      if (url.endsWith("orm.png")) {
        return ormDataTex;
      }
      const tex = new THREE.DataTexture(
        new Uint8Array([255, 255, 255, 255]),
        1,
        1,
        THREE.RGBAFormat,
      );
      tex.needsUpdate = true;
      return tex;
    };

    const pbrMat = await createPbrMaterial(texturedDef, {
      baseUrl: "https://cdn.terraloom.example/catalog",
      slotName: "walls",
      tintable: true,
      textureLoader: customTextureLoader,
    });

    expect(requestedUrls).toEqual([
      "https://cdn.terraloom.example/catalog/materials/plaster/basecolor.png",
      "https://cdn.terraloom.example/catalog/materials/plaster/normal.png",
      "https://cdn.terraloom.example/catalog/materials/plaster/orm.png",
      "https://cdn.terraloom.example/catalog/materials/plaster/height.png",
      "https://cdn.terraloom.example/catalog/materials/plaster/emissive.png",
    ]);

    // Vérifie la liaison ORM : aoMap (R), roughnessMap (G), metalnessMap (B) partagent la texture ORM
    expect(pbrMat.userData.ormChannels).toEqual(ORM_CHANNELS);
    expect(pbrMat.map).not.toBeNull();
    expect(pbrMat.map!.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(pbrMat.normalMap).not.toBeNull();
    expect(pbrMat.normalMap!.colorSpace).toBe(THREE.NoColorSpace);
    expect(pbrMat.aoMap).toBe(ormDataTex);
    expect(pbrMat.roughnessMap).toBe(ormDataTex);
    expect(pbrMat.metalnessMap).toBe(ormDataTex);
    expect(pbrMat.roughness).toBe(1.0);
    expect(pbrMat.metalness).toBe(1.0);
    expect(pbrMat.bumpMap).not.toBeNull();
    expect(pbrMat.emissiveMap).not.toBeNull();
    expect(pbrMat.emissiveMap!.colorSpace).toBe(THREE.SRGBColorSpace);

    // Répétition monde = 1 / tilingM = 1 / 2.5 = 0.4
    expect(pbrMat.aoMap!.repeat.x).toBeCloseTo(1 / 2.5, 5);
    expect(pbrMat.aoMap!.repeat.y).toBeCloseTo(1 / 2.5, 5);

    const slotMap = await buildAssetSlotMaterials(
      houseAsset,
      {
        ...world.palette.materials,
        "plaster.lime.white": texturedDef,
      },
      {
        baseUrl: "https://cdn.terraloom.example/catalog",
        textureLoader: customTextureLoader,
      },
    );
    expect(slotMap.size).toBe(houseAsset.materialSlots.length);
    expect(slotMap.get("walls")!.aoMap).not.toBeNull();

    for (const mat of slotMap.values()) {
      disposePbrMaterial(mat);
    }
    disposePbrMaterial(pbrMat);
  });

  it("charge un vrai GLB local sous apps/web/public/, remplace le proxy à l'arrivée et commute de LOD selon minScreenHeight", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const publicDir = path.resolve(process.cwd(), "public");

    // Chargeur binaire lisant directement depuis apps/web/public/
    const fetchedUrls: string[] = [];
    const localPublicFetcher: BinaryFetcherFn = async (resolvedUrl: string) => {
      fetchedUrls.push(resolvedUrl);
      const cleanRel = resolvedUrl.replace(/^\/+/, "");
      const filePath = path.join(publicDir, cleanRel);
      const buf = await readFile(filePath);
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    };

    const baseAsset = world.palette.assets["bld.house.timber_a"]!;
    const assetWithLods: AssetManifest = {
      ...baseAsset,
      lods: [
        {
          level: 0,
          uri: "assets/test-lod0.glb",
          triangles: 12,
          minScreenHeight: 0.15,
          bytes: 1352,
          sha256: null,
        },
        {
          level: 1,
          uri: "assets/test-lod1.glb",
          triangles: 4,
          minScreenHeight: 0.04,
          bytes: 1172,
          sha256: null,
        },
      ],
    };

    // 1. Test direct de loadAssetLodGlb sur le fichier apps/web/public/assets/test-lod0.glb
    const loadedLod0 = await loadAssetLodGlb(
      assetWithLods,
      assetWithLods.lods[0]!,
      {
        baseUrl: "",
        materials: world.palette.materials,
        binaryFetcher: localPublicFetcher,
      },
    );
    expect(loadedLod0.resolvedUrl).toBe(
      resolveCatalogUri("", "assets/test-lod0.glb"),
    );
    expect(loadedLod0.triangleCount).toBe(12);
    expect(loadedLod0.geometry.getAttribute("uv1")).toBeDefined();
    expect(loadedLod0.slotMaterials.has("walls")).toBe(true);
    loadedLod0.geometry.dispose();
    for (const m of loadedLod0.slotMaterials.values()) {
      disposePbrMaterial(m);
    }

    // 2. Test complet du remplacement de proxy et du changement de LOD sur un lot InstancedMesh
    const houseBatch = world.instances.find(
      (b) => b.assetId === "bld.house.timber_a",
    )!;
    const assetsMap: Record<string, AssetManifest> = {
      ...world.palette.assets,
      "bld.house.timber_a": assetWithLods,
    };

    const bundle = buildInstancedAssetsGroup([houseBatch], assetsMap, {
      baseUrl: "",
      materials: world.palette.materials,
      binaryFetcher: localPublicFetcher,
    });

    const instancedMesh = bundle.meshes[0]!;
    // Au départ (avant chargement asynchrone), le proxy est en place
    expect(instancedMesh.userData.isProxy).toBe(true);
    expect(instancedMesh.userData.activeLodLevel).toBeNull();
    expect(instancedMesh.geometry.name).toBe("proxy:bld.house.timber_a");

    // À l'arrivée du GLB initial (LOD0), le proxy est remplacé par le maillage GLB + matériau PBR
    await bundle.lodController.preloadInitialLods();
    expect(instancedMesh.userData.isProxy).toBe(false);
    expect(instancedMesh.userData.activeLodLevel).toBe(0);
    expect(instancedMesh.geometry.name).toBe("glb:bld.house.timber_a:lod0");
    expect(instancedMesh.geometry.getIndex()!.count / 3).toBe(12);

    const activeMat0 = instancedMesh.material as THREE.MeshStandardMaterial;
    expect(activeMat0.userData.materialId).toBe("plaster.lime.white");
    expect(activeMat0.userData.slot).toBe("walls");

    // Quand minScreenHeight descend entre 0.04 et 0.15 -> bascule sur LOD1 (test-lod1.glb, 4 triangles)
    await bundle.lodController.updateForScreenHeight(0.08);
    expect(instancedMesh.userData.isProxy).toBe(false);
    expect(instancedMesh.userData.activeLodLevel).toBe(1);
    expect(instancedMesh.geometry.name).toBe("glb:bld.house.timber_a:lod1");
    expect(instancedMesh.geometry.getIndex()!.count / 3).toBe(4);

    // Quand minScreenHeight passe sous 0.04 -> retour au proxy en dernier recours
    await bundle.lodController.updateForScreenHeight(0.01);
    expect(instancedMesh.userData.isProxy).toBe(true);
    expect(instancedMesh.userData.activeLodLevel).toBeNull();
    expect(instancedMesh.geometry.name).toBe("proxy:bld.house.timber_a");

    // Quand la caméra se rapproche de la première instance du lot -> repasse en LOD0 depuis le cache
    const countBeforeCacheHit = fetchedUrls.length;
    const x0 = houseBatch.transforms[0]!;
    const y0 = houseBatch.transforms[1]!;
    const z0 = houseBatch.transforms[2]!;
    const nearSh = computeBatchMaxScreenHeight(
      houseBatch,
      assetWithLods,
      [x0, y0 + 2, z0 + 6],
      50,
    );
    expect(nearSh).toBeGreaterThan(0.15);

    await bundle.lodController.updateForCamera([x0, y0 + 2, z0 + 6], 50);
    expect(instancedMesh.userData.isProxy).toBe(false);
    expect(instancedMesh.userData.activeLodLevel).toBe(0);
    expect(fetchedUrls.length).toBe(countBeforeCacheHit);

    disposeInstancedAssetsGroup(bundle);
  });
});
