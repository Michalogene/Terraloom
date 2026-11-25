import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  countInstances,
  readInstance,
  sampleTerrainHeight,
  type ProxyShape,
} from "@terraloom/contracts";
import { createMockDataSource } from "@/lib/data";
import {
  buildInstancedAssetsGroup,
  disposeInstancedAssetsGroup,
} from "./InstancedAssets";
import {
  applyInstanceBatchToMesh,
  composeBatchColors,
  composeBatchMatrices,
  createInstancedBatchMesh,
} from "./instance-matrices";
import {
  buildAssetProxyGeometry,
  buildMergedProxyGeometry,
  buildProxyShapeGeometry,
} from "./proxy-geometry";

describe("viewer 3D — G4 Instances (géométries proxy et lots InstancedMesh)", () => {
  it("construit les 5 primitives proxy avec index, boîte englobante, couleurs et normales sortantes", () => {
    const shapes: ProxyShape[] = [
      {
        primitive: "box",
        size: [2.4, 3.2, 4.6],
        offset: [1.5, 2.0, -0.5],
        color: [0.8, 0.3, 0.2],
      },
      {
        primitive: "cylinder",
        size: [1.8, 4.0, 1.8],
        offset: [-2.0, 2.0, 1.0],
        color: [0.3, 0.5, 0.2],
      },
      {
        primitive: "cone",
        size: [3.0, 5.2, 3.0],
        offset: [0.0, 4.6, 2.5],
        color: [0.1, 0.4, 0.15],
      },
      {
        primitive: "sphere",
        size: [4.2, 2.8, 3.6],
        offset: [0.5, 5.0, -1.5],
        color: [0.2, 0.6, 0.3],
      },
      {
        primitive: "prism",
        size: [6.0, 2.6, 8.0],
        offset: [-1.0, 3.5, 0.5],
        color: [0.55, 0.43, 0.2],
      },
    ];

    for (const shape of shapes) {
      const geometry = buildProxyShapeGeometry(shape);
      const index = geometry.getIndex();
      const pos = geometry.getAttribute("position") as THREE.BufferAttribute;
      const norm = geometry.getAttribute("normal") as THREE.BufferAttribute;
      const col = geometry.getAttribute("color") as THREE.BufferAttribute;

      expect(index).not.toBeNull();
      expect(index!.count).toBeGreaterThan(0);
      expect(pos.count).toBeGreaterThan(0);
      expect(norm.count).toBe(pos.count);
      expect(col.count).toBe(pos.count);

      geometry.computeBoundingBox();
      const box = geometry.boundingBox!;
      expect(box.min.x).toBeCloseTo(shape.offset[0] - shape.size[0] * 0.5, 4);
      expect(box.min.y).toBeCloseTo(shape.offset[1] - shape.size[1] * 0.5, 4);
      expect(box.min.z).toBeCloseTo(shape.offset[2] - shape.size[2] * 0.5, 4);
      expect(box.max.x).toBeCloseTo(shape.offset[0] + shape.size[0] * 0.5, 4);
      expect(box.max.y).toBeCloseTo(shape.offset[1] + shape.size[1] * 0.5, 4);
      expect(box.max.z).toBeCloseTo(shape.offset[2] + shape.size[2] * 0.5, 4);

      for (let i = 0; i < pos.count; i++) {
        expect(col.getX(i)).toBeCloseTo(shape.color[0], 5);
        expect(col.getY(i)).toBeCloseTo(shape.color[1], 5);
        expect(col.getZ(i)).toBeCloseTo(shape.color[2], 5);

        const nx = norm.getX(i);
        const ny = norm.getY(i);
        const nz = norm.getZ(i);
        const len = Math.hypot(nx, ny, nz);
        expect(len).toBeCloseTo(1, 3);

        const dx = pos.getX(i) - shape.offset[0];
        const dy = pos.getY(i) - shape.offset[1];
        const dz = pos.getZ(i) - shape.offset[2];
        const dot = dx * nx + dy * ny + dz * nz;
        expect(dot).toBeGreaterThan(0);
      }

      geometry.dispose();
    }
  });

  it("fusionne ProxyShape[] en une seule BufferGeometry pour chaque asset du catalogue", async () => {
    const dataSource = createMockDataSource();
    const [{ world }, catalog] = await Promise.all([
      dataSource.getDemoWorld(),
      dataSource.getCatalogSnapshot(),
    ]);

    expect(catalog.assets.length).toBeGreaterThan(0);
    expect(Object.keys(world.palette.assets).length).toBeGreaterThan(0);
    expect(() => buildMergedProxyGeometry([])).toThrow();

    for (const asset of catalog.assets) {
      let expectedVertices = 0;
      let expectedIndices = 0;

      for (const shape of asset.proxy) {
        const part = buildProxyShapeGeometry(shape);
        expectedVertices += part.getAttribute("position").count;
        expectedIndices += part.getIndex()!.count;
        part.dispose();
      }

      const merged = buildAssetProxyGeometry(asset);
      expect(merged.name).toBe(`proxy:${asset.id}`);
      expect(merged.getAttribute("position").count).toBe(expectedVertices);
      expect(merged.getAttribute("normal").count).toBe(expectedVertices);
      expect(merged.getAttribute("color").count).toBe(expectedVertices);
      expect(merged.getIndex()!.count).toBe(expectedIndices);
      merged.dispose();
    }
  });

  it("compose les matrices 4×4 depuis les TRS et les couleurs depuis tints sans divergence", async () => {
    const { world } = await createMockDataSource().getDemoWorld();

    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const expectedMatrix = new THREE.Matrix4();

    let sawTintedBatch = false;
    let sawUntintedBatch = false;

    for (const batch of world.instances) {
      const matrices = composeBatchMatrices(batch);
      expect(matrices.length).toBe(batch.count * 16);

      for (let i = 0; i < batch.count; i++) {
        const tr = readInstance(batch, i);
        pos.set(tr.position[0], tr.position[1], tr.position[2]);
        quat.set(tr.rotation[0], tr.rotation[1], tr.rotation[2], tr.rotation[3]);
        scale.set(tr.scale[0], tr.scale[1], tr.scale[2]);
        expectedMatrix.compose(pos, quat, scale);

        const base = i * 16;
        for (let k = 0; k < 16; k++) {
          expect(matrices[base + k]).toBeCloseTo(expectedMatrix.elements[k]!, 5);
        }
      }

      const colors = composeBatchColors(batch);
      if (batch.tints === null) {
        sawUntintedBatch = true;
        expect(colors).toBeNull();
      } else {
        sawTintedBatch = true;
        expect(colors).not.toBeNull();
        expect(colors!.length).toBe(batch.count * 3);
        for (let i = 0; i < batch.count; i++) {
          expect(colors![i * 3]).toBeCloseTo(batch.tints[i * 4]! / 255, 5);
          expect(colors![i * 3 + 1]).toBeCloseTo(batch.tints[i * 4 + 1]! / 255, 5);
          expect(colors![i * 3 + 2]).toBeCloseTo(batch.tints[i * 4 + 2]! / 255, 5);
        }
      }
    }

    expect(sawTintedBatch).toBe(true);
    expect(sawUntintedBatch).toBe(true);

    // Vérifie la réapplication sur un InstancedMesh existant (teinté -> non teinté)
    const tintedBatch = world.instances.find((b) => b.tints !== null)!;
    const untintedBatch = world.instances.find((b) => b.tints === null)!;
    const maxCount = Math.max(tintedBatch.count, untintedBatch.count);
    const dummyGeo = new THREE.BoxGeometry(1, 1, 1);
    const dummyMat = new THREE.MeshStandardMaterial({ vertexColors: true });
    const reusableMesh = new THREE.InstancedMesh(dummyGeo, dummyMat, maxCount);

    applyInstanceBatchToMesh(reusableMesh, tintedBatch);
    expect(reusableMesh.count).toBe(tintedBatch.count);
    expect(reusableMesh.instanceColor).not.toBeNull();
    expect(reusableMesh.castShadow).toBe(tintedBatch.castShadows);

    applyInstanceBatchToMesh(reusableMesh, untintedBatch);
    expect(reusableMesh.count).toBe(untintedBatch.count);
    expect(reusableMesh.instanceColor).toBeNull();

    const dedicatedMesh = createInstancedBatchMesh(tintedBatch, dummyGeo, dummyMat);
    expect(dedicatedMesh.count).toBe(tintedBatch.count);
    expect(dedicatedMesh.instanceColor).not.toBeNull();

    dedicatedMesh.dispose();
    reusableMesh.dispose();
    dummyGeo.dispose();
    dummyMat.dispose();
  });

  it("affiche les 500 instances posées sur le sol en un nombre de draw calls égal au nombre de lots", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const bundle = buildInstancedAssetsGroup(
      world.instances,
      world.palette.assets,
    );

    expect(countInstances(world)).toBe(500);
    expect(bundle.totalInstanceCount).toBe(500);
    expect(bundle.drawCallCount).toBe(world.instances.length);
    expect(bundle.meshes.length).toBe(world.report.totalBatches);
    expect(bundle.group.children.length).toBe(world.instances.length);

    let verifiedInstances = 0;
    for (let b = 0; b < world.instances.length; b++) {
      const batch = world.instances[b]!;
      const mesh = bundle.meshes[b]!;
      const asset = world.palette.assets[batch.assetId]!;

      expect(mesh).toBeInstanceOf(THREE.InstancedMesh);
      expect(mesh.count).toBe(batch.count);
      expect(mesh.castShadow).toBe(batch.castShadows);

      const matrixArray = mesh.instanceMatrix.array as Float32Array;
      for (let i = 0; i < batch.count; i++) {
        const base = i * 16;
        const x = matrixArray[base + 12]!;
        const y = matrixArray[base + 13]!;
        const z = matrixArray[base + 14]!;
        const scaleY = Math.hypot(
          matrixArray[base + 4]!,
          matrixArray[base + 5]!,
          matrixArray[base + 6]!,
        );

        const groundY = sampleTerrainHeight(world.terrain, x, z);
        const expectedY = groundY - asset.placement.sinkDepthM * scaleY;
        expect(Math.abs(y - expectedY)).toBeLessThan(1e-3);
        verifiedInstances++;
      }
    }

    expect(verifiedInstances).toBe(500);
    disposeInstancedAssetsGroup(bundle);
  });
});
