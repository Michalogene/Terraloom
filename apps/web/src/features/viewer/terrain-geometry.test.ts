import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { sampleTerrainHeight, type MaterialDef } from "@terraloom/contracts";
import { createMockDataSource } from "@/lib/data";
import {
  buildSplatTextureBuffers,
  createTerrainSplatMaterial,
  disposeTerrainSplatMaterial,
  evaluateSplatSample,
  MAX_SPLAT_LAYERS,
  readNormalizedSplatWeights,
  resolveTerrainLayers,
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

  it("mélange jusqu'à 4 couches par la carte splat avec les couleurs fallback des matériaux", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const { terrain, palette } = world;

    const layers = resolveTerrainLayers(terrain, palette.materials);
    expect(layers).toHaveLength(4);
    expect(layers.length).toBeLessThanOrEqual(MAX_SPLAT_LAYERS);

    const material = createTerrainSplatMaterial(terrain, palette.materials);
    expect(material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(material.map).toBeInstanceOf(THREE.DataTexture);
    expect(material.map?.colorSpace).toBe(THREE.LinearSRGBColorSpace);

    const buffers = buildSplatTextureBuffers(terrain, palette.materials);
    expect(buffers.colorRgba.length).toBe(
      terrain.splatResolution * terrain.splatResolution * 4,
    );

    // Vérifie la cohérence entre evaluateSplatSample et le tampon colorRgba en plusieurs points
    const sampleCoords: Array<[number, number]> = [
      [0, 0],
      [64, 64],
      [20, 95],
      [127, 127],
    ];
    for (const [row, col] of sampleCoords) {
      const sample = evaluateSplatSample(terrain, palette.materials, row, col);
      const offset = (row * terrain.splatResolution + col) * 4;

      const weightSum =
        sample.weights[0] +
        sample.weights[1] +
        sample.weights[2] +
        sample.weights[3];
      expect(weightSum).toBeCloseTo(1, 5);

      expect(buffers.colorRgba[offset]).toBe(
        Math.round(sample.baseColor[0] * 255),
      );
      expect(buffers.colorRgba[offset + 1]).toBe(
        Math.round(sample.baseColor[1] * 255),
      );
      expect(buffers.colorRgba[offset + 2]).toBe(
        Math.round(sample.baseColor[2] * 255),
      );
      expect(buffers.colorRgba[offset + 3]).toBe(255);
    }

    disposeTerrainSplatMaterial(material);
  });

  it("borne le mélange à 4 couches et gère le repli sur la couche 0 lorsque les poids sont nuls", () => {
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
      fallback: { baseColor: color, roughness, metallic: 0 },
      resolutionPx: 1024,
      source: { provider: "procedural", url: null, license: "CC0-1.0" },
    });

    const materials: Record<string, MaterialDef> = {
      "mat.red": makeMat("mat.red", [1, 0, 0], 0.8),
      "mat.green": makeMat("mat.green", [0, 1, 0], 0.6),
      "mat.blue": makeMat("mat.blue", [0, 0, 1], 0.4),
      "mat.white": makeMat("mat.white", [1, 1, 1], 0.2),
      "mat.ignored": makeMat("mat.ignored", [0.5, 0.5, 0.5], 1.0),
    };

    // 5 couches déclarées, splat 2x2 : seules les 4 premières couches doivent être prises en compte
    const syntheticSplat = new Uint8Array([
      // (0,0) : 50% rouge, 50% vert
      100, 100, 0, 0, 255,
      // (0,1) : 100% bleu
      0, 0, 255, 0, 0,
      // (1,0) : tous les 4 premiers poids à 0 -> repli sur la couche 0 (rouge)
      0, 0, 0, 0, 200,
      // (1,1) : 25% de chacune des 4 couches
      64, 64, 64, 64, 0,
    ]);

    const syntheticTerrain = {
      layers: [
        { materialId: "mat.red", tilingM: 4 },
        { materialId: "mat.green", tilingM: 4 },
        { materialId: "mat.blue", tilingM: 4 },
        { materialId: "mat.white", tilingM: 4 },
        { materialId: "mat.ignored", tilingM: 4 },
      ],
      splatResolution: 2,
      splat: syntheticSplat,
    };

    const s00 = evaluateSplatSample(syntheticTerrain, materials, 0, 0);
    expect(s00.baseColor[0]).toBeCloseTo(0.5, 5);
    expect(s00.baseColor[1]).toBeCloseTo(0.5, 5);
    expect(s00.baseColor[2]).toBeCloseTo(0, 5);
    expect(s00.roughness).toBeCloseTo(0.7, 5);

    const s01 = evaluateSplatSample(syntheticTerrain, materials, 0, 1);
    expect(s01.baseColor).toEqual([0, 0, 1]);

    const weights10 = readNormalizedSplatWeights(syntheticTerrain, 1, 0);
    expect(weights10).toEqual([1, 0, 0, 0]);
    const s10 = evaluateSplatSample(syntheticTerrain, materials, 1, 0);
    expect(s10.baseColor).toEqual([1, 0, 0]);

    const s11 = evaluateSplatSample(syntheticTerrain, materials, 1, 1);
    expect(s11.baseColor[0]).toBeCloseTo(0.5, 5);
    expect(s11.baseColor[1]).toBeCloseTo(0.5, 5);
    expect(s11.baseColor[2]).toBeCloseTo(0.5, 5);
  });
});
