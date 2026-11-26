import * as THREE from "three";
import { splitSplat } from "@terraloom/exporters";
import { loadCatalog } from "@/lib/catalog/loader";
import { getDemoBlueprint } from "@/lib/demo-blueprint";
import { getEngine } from "@/lib/engine";
import { describe, expect, it } from "vitest";
import { sampleTerrainHeight, type MaterialDef } from "@terraloom/contracts";
import { createMockDataSource } from "@/lib/data";
import {
  buildSplatColorBuffer,
  buildSplatWeightBuffers,
  createTerrainSplatMaterial,
  disposeTerrainSplatMaterial,
  evaluateSplatSample,
  MAX_SPLAT_LAYERS,
  patchTerrainSplatShader,
  readNormalizedSplatWeights,
  resolveTerrainLayers,
  type TerrainSplatMaterialUserData,
} from "./splat-material";
import {
  buildTerrainGeometry,
  getTerrainVertexPoint,
} from "./terrain-geometry";

describe("viewer 3D — G3 Terrain (géométrie et matériau splat)", () => {
  it("place chaque sommet (x, h, z) à index = row * resolution + col avec h === sampleTerrainHeight(terrain, x, z)", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const { terrain } = world;
    const geometry = buildTerrainGeometry(terrain);

    const position = geometry.getAttribute("position") as THREE.BufferAttribute;
    const uv = geometry.getAttribute("uv") as THREE.BufferAttribute;

    expect(position.count).toBe(terrain.resolution * terrain.resolution);
    expect(uv.count).toBe(terrain.resolution * terrain.resolution);

    for (let row = 0; row < terrain.resolution; row++) {
      for (let col = 0; col < terrain.resolution; col++) {
        const expected = getTerrainVertexPoint(terrain, row, col);
        const index = row * terrain.resolution + col;

        expect(expected.index).toBe(index);

        const x = position.getX(index);
        const h = position.getY(index);
        const z = position.getZ(index);

        expect(x).toBeCloseTo(expected.x, 4);
        expect(z).toBeCloseTo(expected.z, 4);

        const sampledH = sampleTerrainHeight(terrain, x, z);
        expect(h).toBeCloseTo(sampledH, 4);
        expect(h).toBeCloseTo(terrain.heights[index]!, 5);
      }
    }

    geometry.dispose();
  });

  it("oriente tous les triangles et toutes les normales de sommets vers +Y", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const { terrain } = world;
    const geometry = buildTerrainGeometry(terrain);

    const position = geometry.getAttribute("position") as THREE.BufferAttribute;
    const normal = geometry.getAttribute("normal") as THREE.BufferAttribute;
    const indexAttr = geometry.getIndex();

    expect(normal).toBeDefined();
    expect(indexAttr).not.toBeNull();

    const cellsPerSide = terrain.resolution - 1;
    expect(indexAttr!.count).toBe(cellsPerSide * cellsPerSide * 6);

    // Vérifie que chaque normale de sommet est unitaire et orientée vers +Y
    for (let i = 0; i < normal.count; i++) {
      const nx = normal.getX(i);
      const ny = normal.getY(i);
      const nz = normal.getZ(i);
      const len = Math.hypot(nx, ny, nz);

      expect(len).toBeCloseTo(1, 3);
      expect(ny).toBeGreaterThan(0);
    }

    // Vérifie que le produit vectoriel (B - A) × (C - A) de chaque triangle a une composante Y > 0
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();
    const ab = new THREE.Vector3();
    const ac = new THREE.Vector3();
    const cross = new THREE.Vector3();

    const indices = indexAttr!.array;
    for (let t = 0; t < indices.length; t += 3) {
      const ia = indices[t]!;
      const ib = indices[t + 1]!;
      const ic = indices[t + 2]!;

      vA.fromBufferAttribute(position, ia);
      vB.fromBufferAttribute(position, ib);
      vC.fromBufferAttribute(position, ic);

      ab.subVectors(vB, vA);
      ac.subVectors(vC, vA);
      cross.crossVectors(ab, ac);

      expect(cross.y).toBeGreaterThan(0);
    }

    geometry.dispose();
  });

  it("confie au GPU le mélange des couches, avec la couleur, la rugosité et le métal de chacune", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const { terrain, palette } = world;

    const layers = resolveTerrainLayers(terrain, palette.materials);
    expect(layers).toHaveLength(4);

    const material = createTerrainSplatMaterial(terrain, palette.materials);
    const data = material.userData as TerrainSplatMaterialUserData;
    expect(material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(material.map).toBeNull();
    expect(data.colorTexture).toBeNull();
    // 4 couches : la seconde texture existe toujours, vide.
    expect(data.weightTextures).toHaveLength(2);
    expect(data.weightTextures[0]!.colorSpace).toBe(THREE.NoColorSpace);
    expect(data.weightTextures[1]!.image.width).toBe(1);
    const uniforms = data.uniforms!;
    expect(uniforms.terrainLayerCount.value).toBe(4);
    layers.forEach((layer, k) => {
      expect(uniforms.terrainLayerSurface.value[k]!.toArray()).toEqual([
        ...layer.baseColor,
        layer.roughness,
      ]);
      expect(uniforms.terrainLayerMetallic.value[k]).toBe(layer.metallic);
    });

    // Cohérence entre la référence CPU et le tampon de couleur des calques de diagnostic.
    const colorRgba = buildSplatColorBuffer(terrain, palette.materials);
    for (const [row, col] of [[0, 0], [64, 64], [20, 95], [127, 127]] as const) {
      const sample = evaluateSplatSample(terrain, palette.materials, row, col);
      expect(sample.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
      const offset = (row * terrain.splatResolution + col) * 4;
      expect([...colorRgba.subarray(offset, offset + 4)]).toEqual([
        ...sample.baseColor.map((c) => Math.round(c * 255)),
        255,
      ]);
    }

    disposeTerrainSplatMaterial(material);
  });

  it("branche le shader de sol dans le shader standard de la version installée de Three.js", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const material = createTerrainSplatMaterial(world.terrain, world.palette.materials);
    const { uniforms } = material.userData as TerrainSplatMaterialUserData;
    const standard = THREE.ShaderLib.standard;
    const shader = {
      uniforms: { ...standard.uniforms } as Record<string, THREE.IUniform>,
      vertexShader: standard.vertexShader,
      fragmentShader: standard.fragmentShader,
    };
    patchTerrainSplatShader(shader, uniforms!);

    expect(shader.uniforms.terrainSplat1).toBe(uniforms!.terrainSplat1);
    expect(shader.vertexShader).toContain("vTerrainUv = uv;");
    expect(shader.fragmentShader).toContain(`uniform vec4 terrainLayerSurface[ ${MAX_SPLAT_LAYERS} ];`);
    expect(shader.fragmentShader).toContain("float roughnessFactor = terrainSurface.a;");
    expect(shader.fragmentShader).toContain("float metalnessFactor = terrainMetallic;");
    // Le mélange est calculé avant d'être utilisé.
    expect(shader.fragmentShader.indexOf("vec4 terrainSurface")).toBeLessThan(
      shader.fragmentShader.indexOf("= terrainSurface.a"),
    );
    // Les calques de diagnostic gardent une simple texture de couleur.
    const biomes = createTerrainSplatMaterial(world.terrain, world.palette.materials, { displayLayer: "biomes" });
    expect(biomes.map).toBeInstanceOf(THREE.DataTexture);
    expect(biomes.map!.colorSpace).toBe(THREE.LinearSRGBColorSpace);
    expect(() => patchTerrainSplatShader({ ...shader, fragmentShader: "" }, uniforms!)).toThrow(/introuvable/);

    disposeTerrainSplatMaterial(material);
    disposeTerrainSplatMaterial(biomes);
  });

  it("affiche les 8 couches et replie un texel sans poids sur la couche 0", () => {
    const makeMat = (
      id: string,
      color: [number, number, number],
      roughness: number,
    ): MaterialDef => ({
      id,
      title: id,
      pbrClass: "ground.test",
      maps: {
        baseColor: null,
        normal: null,
        orm: null,
        height: null,
        emissive: null,
      },
      tilingM: 4,
      alphaMode: "opaque",
      alphaCutoff: 0.5,
      doubleSided: false,
      translucency: 0,
      fallback: { baseColor: color, roughness, metallic: 0 },
      resolutionPx: 1024,
      source: { provider: "procedural", url: null, license: "CC0-1.0" },
    });

    const colors: Array<[number, number, number]> = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 1, 1],
      [1, 1, 0],
      [0, 1, 1],
      [1, 0, 1],
      [0.5, 0.5, 0.5],
    ];
    const materials = Object.fromEntries(
      colors.map((c, k) => [`mat.l${k}`, makeMat(`mat.l${k}`, c, (k + 1) / 8)]),
    );
    const terrain = {
      layers: colors.map((_, k) => ({ materialId: `mat.l${k}`, tilingM: 4 })),
      splatResolution: 2,
      splat: new Uint8Array([
        // (0,0) : couche 0 et couche 4 à parts égales
        100, 0, 0, 0, 100, 0, 0, 0,
        // (0,1) : couche 7 seule
        0, 0, 0, 0, 0, 0, 0, 255,
        // (1,0) : aucun poids -> couche 0
        0, 0, 0, 0, 0, 0, 0, 0,
        // (1,1) : couches 5 et 6
        0, 0, 0, 0, 0, 51, 204, 0,
      ]),
    };

    expect(resolveTerrainLayers(terrain, materials)).toHaveLength(MAX_SPLAT_LAYERS);
    expect(evaluateSplatSample(terrain, materials, 0, 0).baseColor).toEqual([1, 0.5, 0]);
    expect(evaluateSplatSample(terrain, materials, 0, 0).roughness).toBeCloseTo(0.375, 5);
    expect(evaluateSplatSample(terrain, materials, 0, 1).baseColor).toEqual([0.5, 0.5, 0.5]);
    expect(readNormalizedSplatWeights(terrain, 1, 0)).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    expect(evaluateSplatSample(terrain, materials, 1, 1).baseColor[0]).toBeCloseTo(0.8, 5);

    const [first, second] = buildSplatWeightBuffers(terrain);
    expect([...first!]).toEqual([100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect([...second!]).toEqual([100, 0, 0, 0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 51, 204, 0]);
  });

  it("affiche exactement les couches produites par world-solver (mêmes octets que le World Package)", async () => {
    const { solver } = getEngine();
    const { catalog } = await loadCatalog({ env: {} });
    const blueprint = getDemoBlueprint();
    blueprint.climate.biomes = catalog.biomes
      .slice(0, 6)
      .map((b) => ({ biomeId: b.id, weight: 1, anchor: null }));
    const { terrain, palette } = await solver.solve(blueprint, catalog, { terrainResolution: 129 });
    // Le cas que l'ancien affichage tronquait.
    expect(terrain.layers.length).toBeGreaterThan(4);
    expect(terrain.layers.length).toBeLessThanOrEqual(MAX_SPLAT_LAYERS);

    const groups = splitSplat(terrain.splat, terrain.splatResolution, terrain.layers.length);
    const buffers = buildSplatWeightBuffers(terrain);
    expect(buffers).toHaveLength(groups.length);
    groups.forEach((group, i) => {
      expect(Buffer.compare(Buffer.from(buffers[i]!), Buffer.from(group.rgba))).toBe(0);
    });
    expect(resolveTerrainLayers(terrain, palette.materials).map((l) => l.materialId)).toEqual(
      terrain.layers.map((l) => l.materialId),
    );
    // Tout matériau de sol est dans la palette : aucune couleur de repli du viewer.
    for (const layer of terrain.layers) expect(palette.materials[layer.materialId]).toBeDefined();
  }, 60_000);
});
