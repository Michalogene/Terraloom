import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { MaterialDef } from "@terraloom/contracts";
import { STARTER_CATALOG } from "@terraloom/starter-catalog";
import { createMockDataSource } from "@/lib/data";
import { applyMaterialDefMaps, createFallbackPbrMaterial, resolveCatalogUri } from "./pbr-materials";
import {
  MAX_SPLAT_LAYERS,
  TEXTURED_TERRAIN_LAYERS,
  createTerrainSplatMaterial,
  disposeTerrainSplatMaterial,
  loadTerrainLayerTextures,
  patchTerrainSplatShader,
  type TerrainSplatMaterialUserData,
} from "./splat-material";

const byId = (id: string): MaterialDef => STARTER_CATALOG.materials.find((m) => m.id === id)!;
const fakeLoader = (seen: string[]) => async (url: string) => {
  seen.push(url);
  return new THREE.Texture();
};

describe("textures PBR du socle dans le Studio", () => {
  it("résout les URI du socle vers la route du site, quel que soit baseUrl", () => {
    const meadow = byId("ground.grass.meadow");
    expect(resolveCatalogUri("https://cdn.example/catalog", meadow.maps.baseColor!)).toBe("/catalog-files/materials/ground.grass.meadow/baseColor.jpg");
    expect(resolveCatalogUri("", "assets/x.glb")).toBe("/assets/x.glb");
  });

  it("feuillage : deux faces, texture posée une fois (atlas), découpe alpha une fois la texture là", async () => {
    const leaves = byId("foliage.broadleaf.green");
    const material = createFallbackPbrMaterial(leaves, { uvMode: "atlas" });
    expect(material.side).toBe(THREE.DoubleSide);
    expect(material.alphaTest).toBe(0);
    await applyMaterialDefMaps(material, leaves, { uvMode: "atlas", textureLoader: fakeLoader([]) });
    expect(material.map!.repeat.toArray()).toEqual([1, 1]);
    expect(material.map!.wrapS).toBe(THREE.ClampToEdgeWrapping);
    expect(material.alphaTest).toBe(leaves.alphaCutoff);
    // Un matériau opaque en UV métriques garde sa répétition et une seule face.
    const meadow = byId("ground.grass.meadow");
    const ground = createFallbackPbrMaterial(meadow);
    await applyMaterialDefMaps(ground, meadow, { textureLoader: fakeLoader([]) });
    expect(ground.side).toBe(THREE.FrontSide);
    expect(ground.alphaTest).toBe(0);
    expect(ground.map!.repeat.x).toBeCloseTo(1 / meadow.tilingM, 9);
  });

  it("sol : les couches texturées reçoivent leurs cartes, les autres gardent la couleur de secours", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const materials = { ...world.palette.materials, "ground.grass.meadow": byId("ground.grass.meadow") };
    const terrain = { ...world.terrain, layers: [{ materialId: "ground.grass.meadow", tilingM: 2 }, ...world.terrain.layers.slice(1)] };
    const material = createTerrainSplatMaterial(terrain, materials);
    const data = material.userData as TerrainSplatMaterialUserData;
    const uniforms = data.uniforms!;
    expect(uniforms.terrainAlbedo.value).toHaveLength(TEXTURED_TERRAIN_LAYERS);
    expect(uniforms.terrainLayerMaps.value.every((v) => v.toArray().every((x) => x === 0))).toBe(true);
    expect(uniforms.terrainLayerTiling.value[0]).toBe(2);
    const seen: string[] = [];
    const bound = await loadTerrainLayerTextures(material, materials, { baseUrl: "", resolveUri: resolveCatalogUri, textureLoader: fakeLoader(seen) });
    expect(bound).toBe(3);
    // Le Studio n'affiche que les aperçus livrés avec le socle (N0), jamais les versions complètes.
    expect(seen.sort()).toEqual(["baseColor", "normal", "orm"].map((m) => `/catalog-files/materials/ground.grass.meadow/${m}.jpg`));
    expect(uniforms.terrainLayerMaps.value[0]!.toArray()).toEqual([1, 1, 1, 0]);
    expect(uniforms.terrainLayerMaps.value.slice(1).every((v) => v.toArray().every((x) => x === 0))).toBe(true);
    expect(uniforms.terrainAlbedo.value[0]!.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(uniforms.terrainNormal.value[0]!.colorSpace).toBe(THREE.NoColorSpace);
    expect(uniforms.terrainAlbedo.value[0]!.flipY).toBe(false);
    expect(data.layerTextures).toHaveLength(3);
    // Une texture en échec n'interrompt rien : couleur de secours.
    const failing = createTerrainSplatMaterial(terrain, materials);
    expect(await loadTerrainLayerTextures(failing, materials, { resolveUri: resolveCatalogUri, textureLoader: async () => Promise.reject(new Error("404")) })).toBe(0);
    disposeTerrainSplatMaterial(material);
    disposeTerrainSplatMaterial(failing);
  });

  it("le shader patché lit les textures des couches, perturbe la normale et applique l'occlusion", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const material = createTerrainSplatMaterial(world.terrain, world.palette.materials);
    const { uniforms } = material.userData as TerrainSplatMaterialUserData;
    const standard = THREE.ShaderLib.standard;
    const shader = { uniforms: { ...standard.uniforms } as Record<string, THREE.IUniform>, vertexShader: standard.vertexShader, fragmentShader: standard.fragmentShader };
    patchTerrainSplatShader(shader, uniforms!);
    expect(shader.vertexShader).toContain("vTerrainWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xz;");
    expect(shader.fragmentShader).toContain(`uniform sampler2D terrainAlbedo[ ${TEXTURED_TERRAIN_LAYERS} ];`);
    expect(shader.fragmentShader).toContain(`uniform vec4 terrainLayerMaps[ ${MAX_SPLAT_LAYERS} ];`);
    for (let k = 0; k < TEXTURED_TERRAIN_LAYERS; k++) expect(shader.fragmentShader).toContain(`texture2D( terrainNormal[ ${k} ], uvA )`);
    expect(shader.fragmentShader).toContain("reflectedLight.indirectDiffuse *= terrainAo;");
    // La normale est calculée après celle de Three.js, l'occlusion après la sienne.
    expect(shader.fragmentShader.indexOf("terrainWorldN")).toBeGreaterThan(shader.fragmentShader.indexOf("vec3 terrainNormalTs"));
    disposeTerrainSplatMaterial(material);
  });
});
