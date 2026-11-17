import * as THREE from "three";
import type { AssetManifest, Color, ProxyShape } from "@terraloom/contracts";

const CYLINDER_SEGMENTS = 12;
const SPHERE_WIDTH_SEGMENTS = 12;
const SPHERE_HEIGHT_SEGMENTS = 8;

/**
 * Construit un prisme triangulaire centré à l'origine :
 *  - base rectangulaire `sx × sz` posée à `y = -sy / 2`
 *  - faîtage parallèle à l'axe `Z` à `x = 0, y = +sy / 2, z ∈ [-sz / 2, +sz / 2]`
 *  - cinq faces à sommets dédiés et normales plates orientées vers l'extérieur.
 */
export function buildPrismGeometry(
  sx: number,
  sy: number,
  sz: number,
): THREE.BufferGeometry {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;

  // 5 faces (2 pignons triangulaires + 2 pans rectangulaires + 1 base rectangulaire) = 18 sommets
  const positions = new Float32Array([
    // Pignon Nord (z = -hz, normale 0, 0, -1)
    -hx, -hy, -hz,
    0, hy, -hz,
    hx, -hy, -hz,

    // Pignon Sud (z = +hz, normale 0, 0, +1)
    -hx, -hy, hz,
    hx, -hy, hz,
    0, hy, hz,

    // Pan Ouest (x <= 0) : FL, BL, TB, TF
    -hx, -hy, -hz,
    -hx, -hy, hz,
    0, hy, hz,
    0, hy, -hz,

    // Pan Est (x >= 0) : FR, TF, TB, BR
    hx, -hy, -hz,
    0, hy, -hz,
    0, hy, hz,
    hx, -hy, hz,

    // Base (y = -hy, normale 0, -1, 0) : FL, FR, BR, BL
    -hx, -hy, -hz,
    hx, -hy, -hz,
    hx, -hy, hz,
    -hx, -hy, hz,
  ]);

  const indices = new Uint32Array([
    // Pignon Nord
    0, 1, 2,
    // Pignon Sud
    3, 4, 5,
    // Pan Ouest
    6, 7, 8,
    6, 8, 9,
    // Pan Est
    10, 11, 12,
    10, 12, 13,
    // Base
    14, 15, 16,
    14, 16, 17,
  ]);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  return geometry;
}

function createColorAttribute(vertexCount: number, color: Color): THREE.BufferAttribute {
  const colors = new Float32Array(vertexCount * 3);
  const [r, g, b] = color;
  for (let i = 0; i < vertexCount; i++) {
    const offset = i * 3;
    colors[offset] = r;
    colors[offset + 1] = g;
    colors[offset + 2] = b;
  }
  return new THREE.BufferAttribute(colors, 3);
}

/**
 * Construit la `BufferGeometry` indexée d'une primitive `ProxyShape`
 * avec ses normales orientées vers l'extérieur et ses couleurs par sommet (RGB linéaire).
 */
export function buildProxyShapeGeometry(shape: ProxyShape): THREE.BufferGeometry {
  const [sx, sy, sz] = shape.size;
  const [ox, oy, oz] = shape.offset;

  let geometry: THREE.BufferGeometry;
  switch (shape.primitive) {
    case "box":
      geometry = new THREE.BoxGeometry(sx, sy, sz);
      break;
    case "cylinder":
      geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, CYLINDER_SEGMENTS);
      geometry.scale(sx, sy, sz);
      break;
    case "cone":
      geometry = new THREE.ConeGeometry(0.5, 1, CYLINDER_SEGMENTS);
      geometry.scale(sx, sy, sz);
      break;
    case "sphere":
      geometry = new THREE.SphereGeometry(
        0.5,
        SPHERE_WIDTH_SEGMENTS,
        SPHERE_HEIGHT_SEGMENTS,
      );
      geometry.scale(sx, sy, sz);
      break;
    case "prism":
      geometry = buildPrismGeometry(sx, sy, sz);
      break;
  }

  geometry.translate(ox, oy, oz);

  const positionAttr = geometry.getAttribute("position");
  geometry.setAttribute("color", createColorAttribute(positionAttr.count, shape.color));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  return geometry;
}

/**
 * Fusionne un tableau de `ProxyShape` en une seule `BufferGeometry` indexée
 * portant les attributs `position`, `normal` et `color` (RGB linéaire).
 */
export function buildMergedProxyGeometry(
  shapes: readonly ProxyShape[],
): THREE.BufferGeometry {
  if (shapes.length === 0) {
    throw new Error("ProxyShape[] doit contenir au moins une forme primitive.");
  }

  const parts = shapes.map((shape) => buildProxyShapeGeometry(shape));

  try {
    let totalVertices = 0;
    let totalIndices = 0;

    for (const part of parts) {
      const pos = part.getAttribute("position");
      const index = part.getIndex();
      totalVertices += pos.count;
      totalIndices += index ? index.count : pos.count;
    }

    const positions = new Float32Array(totalVertices * 3);
    const normals = new Float32Array(totalVertices * 3);
    const colors = new Float32Array(totalVertices * 3);
    const indices = new Uint32Array(totalIndices);

    let vertexOffset = 0;
    let indexOffset = 0;

    for (const part of parts) {
      const pos = part.getAttribute("position") as THREE.BufferAttribute;
      const norm = part.getAttribute("normal") as THREE.BufferAttribute;
      const col = part.getAttribute("color") as THREE.BufferAttribute;
      const count = pos.count;
      const floatOffset = vertexOffset * 3;

      for (let i = 0; i < count; i++) {
        const dst = floatOffset + i * 3;
        positions[dst] = pos.getX(i);
        positions[dst + 1] = pos.getY(i);
        positions[dst + 2] = pos.getZ(i);

        normals[dst] = norm.getX(i);
        normals[dst + 1] = norm.getY(i);
        normals[dst + 2] = norm.getZ(i);

        colors[dst] = col.getX(i);
        colors[dst + 1] = col.getY(i);
        colors[dst + 2] = col.getZ(i);
      }

      const partIndex = part.getIndex();
      if (partIndex) {
        for (let i = 0; i < partIndex.count; i++) {
          indices[indexOffset + i] = partIndex.getX(i) + vertexOffset;
        }
        indexOffset += partIndex.count;
      } else {
        for (let i = 0; i < count; i++) {
          indices[indexOffset + i] = vertexOffset + i;
        }
        indexOffset += count;
      }

      vertexOffset += count;
    }

    const merged = new THREE.BufferGeometry();
    merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    merged.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    merged.setIndex(new THREE.BufferAttribute(indices, 1));
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    return merged;
  } finally {
    for (const part of parts) {
      part.dispose();
    }
  }
}

/**
 * Construit la géométrie proxy fusionnée d'un `AssetManifest`.
 */
export function buildAssetProxyGeometry(
  asset: Pick<AssetManifest, "id" | "proxy">,
): THREE.BufferGeometry {
  const geometry = buildMergedProxyGeometry(asset.proxy);
  geometry.name = `proxy:${asset.id}`;
  return geometry;
}
