import * as THREE from "three";
import { INSTANCE_STRIDE, type InstanceBatch } from "@terraloom/contracts";

/**
 * Écrit directement la matrice 4×4 colonne-majeure correspondant à l'instance `instanceIndex`
 * du tampon `transforms` (`TRS_F32_10` : position(3) + quaternion xyzw(4) + échelle(3))
 * sans allouer d'objet intermédiaire.
 */
export function writeTrsToMatrixArray(
  transforms: Float32Array,
  instanceIndex: number,
  targetMatrixArray: Float32Array,
  matrixOffset = instanceIndex * 16,
): void {
  const tOffset = instanceIndex * INSTANCE_STRIDE;

  const px = transforms[tOffset]!;
  const py = transforms[tOffset + 1]!;
  const pz = transforms[tOffset + 2]!;

  const qx = transforms[tOffset + 3]!;
  const qy = transforms[tOffset + 4]!;
  const qz = transforms[tOffset + 5]!;
  const qw = transforms[tOffset + 6]!;

  const sx = transforms[tOffset + 7]!;
  const sy = transforms[tOffset + 8]!;
  const sz = transforms[tOffset + 9]!;

  const x2 = qx + qx;
  const y2 = qy + qy;
  const z2 = qz + qz;

  const xx = qx * x2;
  const xy = qx * y2;
  const xz = qx * z2;
  const yy = qy * y2;
  const yz = qy * z2;
  const zz = qz * z2;
  const wx = qw * x2;
  const wy = qw * y2;
  const wz = qw * z2;

  targetMatrixArray[matrixOffset] = (1 - (yy + zz)) * sx;
  targetMatrixArray[matrixOffset + 1] = (xy + wz) * sx;
  targetMatrixArray[matrixOffset + 2] = (xz - wy) * sx;
  targetMatrixArray[matrixOffset + 3] = 0;

  targetMatrixArray[matrixOffset + 4] = (xy - wz) * sy;
  targetMatrixArray[matrixOffset + 5] = (1 - (xx + zz)) * sy;
  targetMatrixArray[matrixOffset + 6] = (yz + wx) * sy;
  targetMatrixArray[matrixOffset + 7] = 0;

  targetMatrixArray[matrixOffset + 8] = (xz + wy) * sz;
  targetMatrixArray[matrixOffset + 9] = (yz - wx) * sz;
  targetMatrixArray[matrixOffset + 10] = (1 - (xx + yy)) * sz;
  targetMatrixArray[matrixOffset + 11] = 0;

  targetMatrixArray[matrixOffset + 12] = px;
  targetMatrixArray[matrixOffset + 13] = py;
  targetMatrixArray[matrixOffset + 14] = pz;
  targetMatrixArray[matrixOffset + 15] = 1;
}

/**
 * Compose l'ensemble des matrices 4×4 d'un `InstanceBatch` depuis son tampon `transforms`
 * (`TRS_F32_10`) directement dans un `Float32Array`.
 */
export function composeBatchMatrices(
  batch: Pick<InstanceBatch, "count" | "transforms">,
  target?: Float32Array,
): Float32Array {
  const expectedTransformsLength = batch.count * INSTANCE_STRIDE;
  if (batch.transforms.length !== expectedTransformsLength) {
    throw new Error(
      `transforms.length (${batch.transforms.length}) doit valoir count × ${INSTANCE_STRIDE} (${expectedTransformsLength})`,
    );
  }

  const requiredMatrixLength = batch.count * 16;
  const out = target ?? new Float32Array(requiredMatrixLength);
  if (out.length < requiredMatrixLength) {
    throw new Error(
      `Le tampon cible (${out.length}) est trop petit pour ${batch.count} matrices (${requiredMatrixLength})`,
    );
  }

  for (let i = 0; i < batch.count; i++) {
    writeTrsToMatrixArray(batch.transforms, i, out, i * 16);
  }

  return out;
}

/**
 * Convertit les teintes RGBA `0..255` d'un `InstanceBatch` en tampon RGB `0..1`
 * directement utilisable par `InstancedMesh.instanceColor`, ou renvoie `null`.
 */
export function composeBatchColors(
  batch: Pick<InstanceBatch, "count" | "tints">,
  target?: Float32Array,
): Float32Array | null {
  if (batch.tints === null) {
    return null;
  }

  const expectedTintsLength = batch.count * 4;
  if (batch.tints.length !== expectedTintsLength) {
    throw new Error(
      `tints.length (${batch.tints.length}) doit valoir count × 4 (${expectedTintsLength})`,
    );
  }

  const requiredColorLength = batch.count * 3;
  const out = target ?? new Float32Array(requiredColorLength);
  if (out.length < requiredColorLength) {
    throw new Error(
      `Le tampon cible (${out.length}) est trop petit pour ${batch.count} couleurs (${requiredColorLength})`,
    );
  }

  const inv255 = 1 / 255;
  const tints = batch.tints;
  for (let i = 0; i < batch.count; i++) {
    const src = i * 4;
    const dst = i * 3;
    out[dst] = tints[src]! * inv255;
    out[dst + 1] = tints[src + 1]! * inv255;
    out[dst + 2] = tints[src + 2]! * inv255;
  }

  return out;
}

/**
 * Applique les matrices, les teintes et les métadonnées d'ombres d'un `InstanceBatch`
 * sur un `THREE.InstancedMesh` existant.
 */
export function applyInstanceBatchToMesh(
  mesh: THREE.InstancedMesh,
  batch: InstanceBatch,
  receiveShadow = true,
): void {
  mesh.count = batch.count;

  const matrixArray = mesh.instanceMatrix.array as Float32Array;
  composeBatchMatrices(batch, matrixArray);
  mesh.instanceMatrix.needsUpdate = true;

  if (batch.tints !== null) {
    if (
      mesh.instanceColor &&
      mesh.instanceColor.array.length >= batch.count * 3
    ) {
      composeBatchColors(batch, mesh.instanceColor.array as Float32Array);
      mesh.instanceColor.needsUpdate = true;
    } else {
      const colorArray = composeBatchColors(batch)!;
      const colorAttr = new THREE.InstancedBufferAttribute(colorArray, 3);
      colorAttr.needsUpdate = true;
      mesh.instanceColor = colorAttr;
    }
  } else {
    mesh.instanceColor = null;
  }

  mesh.castShadow = batch.castShadows;
  mesh.receiveShadow = receiveShadow;
  mesh.userData = {
    assetId: batch.assetId,
    chunk: batch.chunk,
    layer: batch.layer,
    count: batch.count,
    collision: batch.collision,
  };

  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
}

/**
 * Crée un `THREE.InstancedMesh` configuré pour un `InstanceBatch` (1 draw call par lot).
 */
export function createInstancedBatchMesh(
  batch: InstanceBatch,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  receiveShadow = true,
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, batch.count);
  mesh.name = `batch:${batch.assetId}:${batch.chunk[0]}_${batch.chunk[1]}`;
  applyInstanceBatchToMesh(mesh, batch, receiveShadow);
  return mesh;
}
