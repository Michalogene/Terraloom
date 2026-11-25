import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { sampleTerrainHeight } from "@terraloom/contracts";
import { createMockDataSource } from "@/lib/data";
import {
  applyCameraRigStateToCamera,
  CAMERA_MODES,
  createInitialCameraRigState,
  DEFAULT_FLY_MIN_CLEARANCE_M,
  DEFAULT_WALK_EYE_HEIGHT_M,
  stepCameraRigState,
} from "./CameraRig";
import {
  applyLightingToSceneAndRenderer,
  buildLightingRigGroup,
  computeLocalLightCandela,
  computePhysicalExposure,
  computeShadowCascades,
  disposeLightingRigGroup,
  resolveToneMapping,
} from "./Lighting";
import {
  buildRoadsGroup,
  disposeRoadsGroup,
} from "./Roads";
import {
  buildRoadRibbonGeometry,
  computeRoadCrossSections,
  DEFAULT_ROAD_ELEVATION_OFFSET_M,
} from "./road-ribbon";
import {
  buildLakeGeometry,
  buildWaterGroup,
  disposeWaterGroup,
} from "./Water";

describe("viewer 3D — G5 Routes, eau, éclairage, caméra", () => {
  it("plaque les rubans de route sur le terrain avec la bonne largeur et les triangles orientés vers +Y", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const { roads, terrain, palette } = world;

    expect(roads.segments.length).toBeGreaterThan(0);

    for (const segment of roads.segments) {
      const sections = computeRoadCrossSections(segment, { terrain });
      expect(sections.length).toBeGreaterThanOrEqual(segment.points.length);

      for (const sec of sections) {
        // Largeur transversale gauche-droite = widthM
        const widthXZ = Math.hypot(
          sec.right[0] - sec.left[0],
          sec.right[2] - sec.left[2],
        );
        expect(widthXZ).toBeCloseTo(segment.widthM, 4);

        // Chaque sommet (gauche, centre, droite) est plaqué sur le terrain + offset
        for (const vertex of [sec.left, sec.center, sec.right]) {
          const expectedY =
            sampleTerrainHeight(terrain, vertex[0], vertex[2]) +
            DEFAULT_ROAD_ELEVATION_OFFSET_M;
          expect(vertex[1]).toBeCloseTo(expectedY, 4);
        }
      }

      const geometry = buildRoadRibbonGeometry(segment, { terrain });
      const pos = geometry.getAttribute("position") as THREE.BufferAttribute;
      const normal = geometry.getAttribute("normal") as THREE.BufferAttribute;
      const indexAttr = geometry.getIndex();

      expect(indexAttr).not.toBeNull();
      expect(pos.count).toBe(sections.length * 3);
      expect(indexAttr!.count).toBe((sections.length - 1) * 12);

      // Tous les sommets du maillage sont plaqués sur le terrain et ont une normale +Y
      for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        const vy = pos.getY(i);
        const vz = pos.getZ(i);
        const expectedY =
          sampleTerrainHeight(terrain, vx, vz) + DEFAULT_ROAD_ELEVATION_OFFSET_M;
        expect(vy).toBeCloseTo(expectedY, 4);
        expect(normal.getY(i)).toBeGreaterThan(0);
      }

      // Tous les triangles ont leur normale géométrique orientée vers +Y
      const vA = new THREE.Vector3();
      const vB = new THREE.Vector3();
      const vC = new THREE.Vector3();
      const ab = new THREE.Vector3();
      const ac = new THREE.Vector3();
      const cross = new THREE.Vector3();
      const indices = indexAttr!.array;

      for (let t = 0; t < indices.length; t += 3) {
        vA.fromBufferAttribute(pos, indices[t]!);
        vB.fromBufferAttribute(pos, indices[t + 1]!);
        vC.fromBufferAttribute(pos, indices[t + 2]!);
        ab.subVectors(vB, vA);
        ac.subVectors(vC, vA);
        cross.crossVectors(ab, ac);
        expect(cross.y).toBeGreaterThan(0);
      }

      geometry.dispose();
    }

    const bundle = buildRoadsGroup(roads, terrain, palette.materials);
    expect(bundle.meshes.length).toBe(roads.segments.length);
    expect(bundle.group.children.length).toBe(roads.segments.length);
    disposeRoadsGroup(bundle);
  });

  it("construit les plans d'eau des lacs à la cote surfaceLevelM avec normales orientées vers +Y", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const { water, bounds } = world;

    expect(water.lakes.length).toBeGreaterThan(0);

    for (const lake of water.lakes) {
      const geometry = buildLakeGeometry(lake);
      const pos = geometry.getAttribute("position") as THREE.BufferAttribute;
      const normal = geometry.getAttribute("normal") as THREE.BufferAttribute;
      const indexAttr = geometry.getIndex();

      expect(pos.count).toBe(lake.polygon.length);
      expect(indexAttr).not.toBeNull();
      expect(indexAttr!.count).toBe((lake.polygon.length - 2) * 3);

      for (let i = 0; i < pos.count; i++) {
        expect(pos.getX(i)).toBeCloseTo(lake.polygon[i]![0], 4);
        expect(pos.getY(i)).toBeCloseTo(lake.surfaceLevelM, 4);
        expect(pos.getZ(i)).toBeCloseTo(lake.polygon[i]![1], 4);
        expect(normal.getX(i)).toBeCloseTo(0, 5);
        expect(normal.getY(i)).toBeCloseTo(1, 5);
        expect(normal.getZ(i)).toBeCloseTo(0, 5);
      }

      const vA = new THREE.Vector3();
      const vB = new THREE.Vector3();
      const vC = new THREE.Vector3();
      const ab = new THREE.Vector3();
      const ac = new THREE.Vector3();
      const cross = new THREE.Vector3();
      const indices = indexAttr!.array;

      for (let t = 0; t < indices.length; t += 3) {
        vA.fromBufferAttribute(pos, indices[t]!);
        vB.fromBufferAttribute(pos, indices[t + 1]!);
        vC.fromBufferAttribute(pos, indices[t + 2]!);
        ab.subVectors(vB, vA);
        ac.subVectors(vC, vA);
        cross.crossVectors(ab, ac);
        expect(cross.y).toBeGreaterThan(0);
      }

      geometry.dispose();
    }

    const bundle = buildWaterGroup(water, { sizeM: bounds.sizeM });
    expect(bundle.lakeMeshes.length).toBe(water.lakes.length);
    expect(bundle.seaMesh).toBeNull();
    disposeWaterGroup(bundle);
  });

  it("configure LightingRig : direction vers le soleil, lux, exposition 1/(1.2*2^ev100), ACES, brouillard, lanternes et cascades", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const { lighting, bounds } = world;

    const bundle = buildLightingRigGroup(lighting, { worldSizeM: bounds.sizeM });

    // 1. Exposition physique : toneMappingExposure = 1 / (1.2 * 2^ev100)
    const expectedExposure = 1 / (1.2 * Math.pow(2, lighting.exposure.ev100));
    expect(computePhysicalExposure(lighting.exposure.ev100)).toBeCloseTo(
      expectedExposure,
      10,
    );
    expect(bundle.toneMappingExposure).toBeCloseTo(expectedExposure, 10);

    // 2. Tone mapping ACES
    expect(resolveToneMapping("aces")).toBe(THREE.ACESFilmicToneMapping);
    expect(bundle.toneMapping).toBe(THREE.ACESFilmicToneMapping);

    // 3. Soleil : sun.direction pointe du sol VERS le soleil, intensité en lux
    const sunDir = bundle.sunLight.position.clone().normalize();
    expect(sunDir.x).toBeCloseTo(lighting.sun.direction[0], 5);
    expect(sunDir.y).toBeCloseTo(lighting.sun.direction[1], 5);
    expect(sunDir.z).toBeCloseTo(lighting.sun.direction[2], 5);
    expect(bundle.sunLight.intensity).toBeCloseTo(lighting.sun.illuminanceLux, 5);
    expect(bundle.sunLight.castShadow).toBe(lighting.sun.castShadows);

    // L'éclairement solaire normalisé par l'exposition tombe dans une plage HDR plausible (~2.8)
    const exposedSun = bundle.sunLight.intensity * bundle.toneMappingExposure;
    expect(exposedSun).toBeGreaterThan(0.5);
    expect(exposedSun).toBeLessThan(10);

    // 4. Ciel : hémisphère en lux + dôme de ciel
    expect(bundle.hemisphereLight.intensity).toBeCloseTo(
      lighting.sky.illuminanceLux,
      5,
    );
    expect(bundle.skyMesh.material.side).toBe(THREE.BackSide);
    expect(bundle.skyMesh.geometry.getAttribute("color")).toBeDefined();

    // 5. Brouillard exponentiel
    expect(bundle.fog).toBeInstanceOf(THREE.FogExp2);
    expect(bundle.fog!.density).toBeCloseTo(lighting.fog.density, 6);

    // 6. Ombres en cascade
    const cascades = computeShadowCascades(lighting.shadows);
    expect(cascades).toHaveLength(lighting.shadows.cascades);
    expect(bundle.cascades).toHaveLength(lighting.shadows.cascades);
    expect(cascades[cascades.length - 1]!.farM).toBeCloseTo(
      lighting.shadows.maxDistanceM,
      5,
    );
    for (let i = 0; i < cascades.length; i++) {
      expect(cascades[i]!.farM).toBeGreaterThan(cascades[i]!.nearM);
      if (i > 0) {
        expect(cascades[i]!.nearM).toBeCloseTo(cascades[i - 1]!.farM, 5);
      }
    }

    // 7. Lumières ponctuelles locales (12 lanternes dans le monde simulé)
    expect(bundle.localLights).toHaveLength(lighting.localLights.length);
    for (let i = 0; i < lighting.localLights.length; i++) {
      const spec = lighting.localLights[i]!;
      const light = bundle.localLights[i]!;
      expect(light.position.x).toBeCloseTo(spec.position[0], 4);
      expect(light.position.y).toBeCloseTo(spec.position[1], 4);
      expect(light.position.z).toBeCloseTo(spec.position[2], 4);
      expect(light.distance).toBeCloseTo(spec.rangeM, 4);
      expect(light.intensity).toBeCloseTo(computeLocalLightCandela(spec), 5);
    }

    // 8. Application à une scène et un renderer simulé
    const scene = new THREE.Scene();
    const mockRenderer = {
      toneMapping: THREE.NoToneMapping as THREE.ToneMapping,
      toneMappingExposure: 1,
    };
    applyLightingToSceneAndRenderer(bundle, scene, mockRenderer);
    expect(scene.fog).toBe(bundle.fog);
    expect(mockRenderer.toneMapping).toBe(THREE.ACESFilmicToneMapping);
    expect(mockRenderer.toneMappingExposure).toBeCloseTo(expectedExposure, 10);

    disposeLightingRigGroup(bundle);
  });

  it("gère les 3 modes de caméra (orbite, survol, marche au sol collée au terrain depuis spawnPoints[0])", async () => {
    const { world } = await createMockDataSource().getDemoWorld();
    const spawn = world.gameplay.spawnPoints[0]!;

    expect(CAMERA_MODES).toEqual(["orbit", "fly", "walk"]);

    // 1. Mode marche au sol : part de gameplay.spawnPoints[0] et colle au terrain
    let walkState = createInitialCameraRigState(world, "walk");
    const spawnGroundY = sampleTerrainHeight(
      world.terrain,
      spawn.position[0],
      spawn.position[2],
    );
    expect(walkState.mode).toBe("walk");
    expect(walkState.groundPosition[0]).toBeCloseTo(spawn.position[0], 4);
    expect(walkState.groundPosition[1]).toBeCloseTo(spawnGroundY, 4);
    expect(walkState.groundPosition[2]).toBeCloseTo(spawn.position[2], 4);
    expect(walkState.position[1]).toBeCloseTo(
      spawnGroundY + DEFAULT_WALK_EYE_HEIGHT_M,
      4,
    );
    expect(walkState.yawDeg).toBeCloseTo(spawn.yawDeg, 4);

    // Avance sur 10 pas dans différentes directions : reste collée au terrain à chaque pas
    for (let step = 0; step < 10; step++) {
      walkState = stepCameraRigState(
        walkState,
        {
          forward: 1,
          right: step % 2 === 0 ? 0.4 : -0.4,
          yawDeltaDeg: 15,
          dt: 0.5,
        },
        world,
      );

      const expectedGroundY = sampleTerrainHeight(
        world.terrain,
        walkState.position[0],
        walkState.position[2],
      );
      expect(walkState.groundPosition[1]).toBeCloseTo(expectedGroundY, 4);
      expect(walkState.position[1]).toBeCloseTo(
        expectedGroundY + DEFAULT_WALK_EYE_HEIGHT_M,
        4,
      );
    }

    // 2. Mode survol : se déplace en 3D et respecte la garde au sol minimale
    let flyState = createInitialCameraRigState(world, "fly");
    expect(flyState.mode).toBe("fly");
    flyState = stepCameraRigState(
      flyState,
      {
        forward: 1,
        up: -50, // tente de plonger sous le terrain
        dt: 2,
      },
      world,
    );
    const flyGroundY = sampleTerrainHeight(
      world.terrain,
      flyState.position[0],
      flyState.position[2],
    );
    expect(flyState.position[1]).toBeGreaterThanOrEqual(
      flyGroundY + DEFAULT_FLY_MIN_CLEARANCE_M - 1e-4,
    );

    // 3. Mode orbite : tourne autour de la cible et s'applique à une PerspectiveCamera
    let orbitState = createInitialCameraRigState(world, "orbit");
    expect(orbitState.mode).toBe("orbit");
    orbitState = stepCameraRigState(
      orbitState,
      {
        forward: 0.5,
        yawDeltaDeg: 30,
        dt: 0.5,
      },
      world,
    );
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.5, 4000);
    applyCameraRigStateToCamera(orbitState, camera);
    expect(camera.position.x).toBeCloseTo(orbitState.position[0], 4);
    expect(camera.position.y).toBeCloseTo(orbitState.position[1], 4);
    expect(camera.position.z).toBeCloseTo(orbitState.position[2], 4);
  });
});
