"use client";

import "@react-three/fiber";
import { useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { LightingRig, LocalLight } from "@terraloom/contracts";

/**
 * Normalisation photométrique physique (documentée conformément au jalon G5) :
 *
 * 1. Les éclairements directionnels et hémisphériques (`sun.illuminanceLux`, `sky.illuminanceLux`)
 *    sont exprimés directement en **lux** (lm/m²).
 * 2. Les sources ponctuelles et spots (`localLights`) sont converties de **lumens** (lm)
 *    en intensité lumineuse en **candelas** (cd = lm/sr) avec une atténuation quadratique
 *    physique (`decay = 2`), ce qui produit un éclairement $E(d) = I / d^2$ en **lux** à $d$ mètres.
 * 3. L'exposition photographique de la caméra suit la norme ISO 2720 / EV100 :
 *    $$\text{toneMappingExposure} = \frac{1}{1.2 \times 2^{\text{ev100}}}$$
 *    Exemple sur le monde simulé (`ev100 = 12.8`, heure dorée) :
 *    - $\text{toneMappingExposure} \approx 1.1685 \times 10^{-4}$
 *    - Soleil ($24\,000\text{ lx}$) $\rightarrow 24\,000 \times 1.1685 \times 10^{-4} \approx 2.80$
 *    - Ciel ($6\,500\text{ lx}$) $\rightarrow 6\,500 \times 1.1685 \times 10^{-4} \approx 0.76$
 */
export function computePhysicalExposure(ev100: number): number {
  return 1 / (1.2 * Math.pow(2, ev100));
}

/**
 * Convertit le flux lumineux (lumens) d'une `LocalLight` en intensité lumineuse (candelas, lm/sr).
 *  - Source ponctuelle isotrope (`type === "point"`) : $I = \Phi / (4\pi)$
 *  - Projecteur (`type === "spot"`) : $I = \Phi / (2\pi (1 - \cos(\theta / 2)))$
 */
export function computeLocalLightCandela(light: LocalLight): number {
  if (light.type === "spot" && light.spotAngleDeg !== null) {
    const halfAngleRad = (light.spotAngleDeg * Math.PI) / 360;
    const solidAngleSr = Math.max(1e-4, 2 * Math.PI * (1 - Math.cos(halfAngleRad)));
    return light.lumens / solidAngleSr;
  }
  return light.lumens / (4 * Math.PI);
}

/**
 * Résout l'opérateur de tone mapping Three.js à partir de `lighting.postprocess.tonemapper`.
 */
export function resolveToneMapping(
  tonemapper: LightingRig["postprocess"]["tonemapper"],
): THREE.ToneMapping {
  switch (tonemapper) {
    case "aces":
      return THREE.ACESFilmicToneMapping;
    case "agx":
      return THREE.AgXToneMapping;
    case "neutral":
      return THREE.NeutralToneMapping;
  }
}

export interface ShadowCascadeSlice {
  index: number;
  nearM: number;
  farM: number;
  orthoHalfSizeM: number;
  mapSizePx: number;
}

/**
 * Découpe la plage d'ombres `[nearM, shadows.maxDistanceM]` en `shadows.cascades` tranches
 * selon le schéma hybride logarithmique/uniforme (Practical Split Scheme, $\lambda = 0.5$).
 */
export function computeShadowCascades(
  shadows: LightingRig["shadows"],
  nearM = 0.5,
): ShadowCascadeSlice[] {
  const count = Math.max(1, Math.min(4, Math.floor(shadows.cascades)));
  const maxDist = Math.max(nearM + 1, shadows.maxDistanceM);
  const lambda = 0.5;
  const slices: ShadowCascadeSlice[] = [];

  let prevSplit = nearM;
  for (let i = 0; i < count; i++) {
    const p = (i + 1) / count;
    const logSplit = nearM * Math.pow(maxDist / nearM, p);
    const uniformSplit = nearM + (maxDist - nearM) * p;
    const farM = i === count - 1 ? maxDist : lambda * logSplit + (1 - lambda) * uniformSplit;

    slices.push({
      index: i,
      nearM: prevSplit,
      farM,
      orthoHalfSizeM: farM,
      mapSizePx: i === 0 ? 2048 : 1024,
    });
    prevSplit = farM;
  }

  return slices;
}

/**
 * Crée le brouillard exponentiel `THREE.FogExp2` si `lighting.fog.enabled` vaut `true`.
 */
export function createExponentialFog(
  fog: LightingRig["fog"],
): THREE.FogExp2 | null {
  if (!fog.enabled) {
    return null;
  }
  return new THREE.FogExp2(new THREE.Color().fromArray(fog.color), fog.density);
}

/**
 * Construit le dôme de ciel (`THREE.Mesh`) combinant le gradient `groundAlbedo` / `horizonColor` /
 * `zenithColor`, la diffusion de turbidité et le disque solaire dans la direction `sun.direction`.
 */
export function buildSkyDomeMesh(
  lighting: LightingRig,
  worldSizeM = 1024,
): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> {
  const radius = Math.max(512, worldSizeM * 2.2);
  const geometry = new THREE.SphereGeometry(radius, 32, 20);
  geometry.name = "terraloom-sky-geometry";

  const pos = geometry.getAttribute("position") as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);

  const [zr, zg, zb] = lighting.sky.zenithColor;
  const [hr, hg, hb] = lighting.sky.horizonColor;
  const [gr, gg, gb] = lighting.sky.groundAlbedo;
  const [sr, sg, sb] = lighting.sun.color;
  const [sdx, sdy, sdz] = lighting.sun.direction;
  const sunLen = Math.hypot(sdx, sdy, sdz) || 1;
  const sunDirX = sdx / sunLen;
  const sunDirY = sdy / sunLen;
  const sunDirZ = sdz / sunLen;

  // Plus la turbidité est élevée (1..12), plus la couleur d'horizon remonte vers le zénith
  const turbidityFactor = Math.min(1, Math.max(0, (lighting.sky.turbidity - 1) / 11));
  const zenithExponent = 0.55 - turbidityFactor * 0.25;

  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const vLen = Math.hypot(vx, vy, vz) || 1;
    const dx = vx / vLen;
    const dy = vy / vLen;
    const dz = vz / vLen;

    let r: number;
    let g: number;
    let b: number;

    if (dy >= 0) {
      const t = Math.pow(dy, zenithExponent);
      r = hr + (zr - hr) * t;
      g = hg + (zg - hg) * t;
      b = hb + (zb - hb) * t;
    } else {
      const t = Math.min(1, Math.pow(-dy, 0.45));
      r = hr + (gr - hr) * t;
      g = hg + (gg - hg) * t;
      b = hb + (gb - hb) * t;
    }

    // Halo circumsolaire dans la direction du soleil
    const cosTheta = Math.max(0, dx * sunDirX + dy * sunDirY + dz * sunDirZ);
    const mieGlow = Math.pow(cosTheta, 16) * (0.25 + 0.25 * turbidityFactor) + Math.pow(cosTheta, 256) * 0.6;

    const offset = i * 3;
    colors[offset] = Math.min(1, r + sr * mieGlow);
    colors[offset + 1] = Math.min(1, g + sg * mieGlow);
    colors[offset + 2] = Math.min(1, b + sb * mieGlow);
  }

  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));

  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "terraloom-sky-dome";
  mesh.frustumCulled = false;
  mesh.userData = {
    model: lighting.sky.model,
    turbidity: lighting.sky.turbidity,
  };
  return mesh;
}

export interface LightingRigOptions {
  worldSizeM?: number;
}

export interface LightingRigBundle {
  group: THREE.Group;
  sunLight: THREE.DirectionalLight;
  hemisphereLight: THREE.HemisphereLight;
  localLights: Array<THREE.PointLight | THREE.SpotLight>;
  skyMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  fog: THREE.FogExp2 | null;
  toneMapping: THREE.ToneMapping;
  toneMappingExposure: number;
  cascades: ShadowCascadeSlice[];
}

export interface LightingProps {
  lighting: LightingRig;
  worldSizeM?: number;
}

/**
 * Construit le groupe Three.js complet pour un `LightingRig` :
 *  - `sunLight` positionnée dans la direction `sun.direction` (qui pointe du sol **vers** le soleil),
 *    intensité en lux, ombres en cascade configurées sur `shadows` ;
 *  - `hemisphereLight` en lux (`sky.zenithColor`, `sky.groundAlbedo`, `sky.illuminanceLux`) ;
 *  - `localLights` (lanternes et projecteurs) en candelas avec `decay = 2` et portée `rangeM` ;
 *  - `skyMesh` (dôme de ciel), `fog` exponentiel (`THREE.FogExp2`), tone mapping ACES et exposition EV100.
 */
export function buildLightingRigGroup(
  lighting: LightingRig,
  options: LightingRigOptions = {},
): LightingRigBundle {
  const worldSizeM = options.worldSizeM ?? 1024;
  const group = new THREE.Group();
  group.name = "terraloom-lighting";

  // 1. Soleil : sun.direction est le vecteur unitaire DU SOL VERS LE SOLEIL
  const sunDistanceM = Math.max(250, worldSizeM * 0.75);
  const [sdx, sdy, sdz] = lighting.sun.direction;
  const sunColor = new THREE.Color().fromArray(lighting.sun.color);
  const sunLight = new THREE.DirectionalLight(
    sunColor,
    lighting.sun.illuminanceLux,
  );
  sunLight.name = "terraloom-sun-light";
  sunLight.position.set(
    sdx * sunDistanceM,
    sdy * sunDistanceM,
    sdz * sunDistanceM,
  );
  sunLight.target.position.set(0, 0, 0);
  sunLight.castShadow = lighting.sun.castShadows;

  const cascades = computeShadowCascades(lighting.shadows);
  const outerCascade = cascades[cascades.length - 1]!;
  const primaryCascade = cascades[0]!;
  sunLight.shadow.mapSize.set(primaryCascade.mapSizePx, primaryCascade.mapSizePx);
  sunLight.shadow.camera.near = 0.5;
  sunLight.shadow.camera.far = sunDistanceM + outerCascade.farM;
  sunLight.shadow.camera.left = -outerCascade.orthoHalfSizeM;
  sunLight.shadow.camera.right = outerCascade.orthoHalfSizeM;
  sunLight.shadow.camera.top = outerCascade.orthoHalfSizeM;
  sunLight.shadow.camera.bottom = -outerCascade.orthoHalfSizeM;
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.02;
  sunLight.shadow.camera.updateProjectionMatrix();
  sunLight.userData = {
    direction: lighting.sun.direction,
    illuminanceLux: lighting.sun.illuminanceLux,
    colorTemperatureK: lighting.sun.colorTemperatureK,
    cascades,
  };

  group.add(sunLight);
  group.add(sunLight.target);

  // 2. Éclairement ambiant hémisphérique du ciel (en lux)
  const zenithColor = new THREE.Color().fromArray(lighting.sky.zenithColor);
  const groundColor = new THREE.Color().fromArray(lighting.sky.groundAlbedo);
  const hemisphereLight = new THREE.HemisphereLight(
    zenithColor,
    groundColor,
    lighting.sky.illuminanceLux,
  );
  hemisphereLight.name = "terraloom-sky-hemisphere";
  hemisphereLight.position.set(0, worldSizeM * 0.5, 0);
  group.add(hemisphereLight);

  // 3. Lumières ponctuelles et spots locaux (lanternes, feux...)
  const localLights: Array<THREE.PointLight | THREE.SpotLight> = [];
  lighting.localLights.forEach((spec, idx) => {
    const color = new THREE.Color().fromArray(spec.color);
    const intensityCandela = computeLocalLightCandela(spec);

    if (spec.type === "spot") {
      const angleRad =
        ((spec.spotAngleDeg ?? 60) * Math.PI) / 360;
      const spot = new THREE.SpotLight(
        color,
        intensityCandela,
        spec.rangeM,
        angleRad,
        0.25,
        2,
      );
      spot.name = `terraloom-local-light:${idx}`;
      spot.position.set(spec.position[0], spec.position[1], spec.position[2]);
      if (spec.direction) {
        spot.target.position.set(
          spec.position[0] + spec.direction[0],
          spec.position[1] + spec.direction[1],
          spec.position[2] + spec.direction[2],
        );
      }
      spot.castShadow = spec.castShadows;
      spot.userData = { lumens: spec.lumens, rangeM: spec.rangeM };
      localLights.push(spot);
      group.add(spot);
      group.add(spot.target);
    } else {
      const point = new THREE.PointLight(
        color,
        intensityCandela,
        spec.rangeM,
        2,
      );
      point.name = `terraloom-local-light:${idx}`;
      point.position.set(spec.position[0], spec.position[1], spec.position[2]);
      point.castShadow = spec.castShadows;
      point.userData = { lumens: spec.lumens, rangeM: spec.rangeM };
      localLights.push(point);
      group.add(point);
    }
  });

  // 4. Dôme de ciel
  const skyMesh = buildSkyDomeMesh(lighting, worldSizeM);
  group.add(skyMesh);

  // 5. Brouillard exponentiel, tone mapping et exposition EV100
  const fog = createExponentialFog(lighting.fog);
  const toneMapping = resolveToneMapping(lighting.postprocess.tonemapper);
  const toneMappingExposure = computePhysicalExposure(lighting.exposure.ev100);

  return {
    group,
    sunLight,
    hemisphereLight,
    localLights,
    skyMesh,
    fog,
    toneMapping,
    toneMappingExposure,
    cascades,
  };
}

/**
 * Applique le brouillard, le fond de scène, le tone mapping et l'exposition physique
 * d'un `LightingRigBundle` à une scène et un renderer Three.js.
 */
export function applyLightingToSceneAndRenderer(
  bundle: LightingRigBundle,
  scene: THREE.Scene,
  renderer?: Pick<THREE.WebGLRenderer, "toneMapping" | "toneMappingExposure">,
): void {
  scene.fog = bundle.fog;
  if (renderer) {
    renderer.toneMapping = bundle.toneMapping;
    renderer.toneMappingExposure = bundle.toneMappingExposure;
  }
}

/**
 * Libère les ressources GPU d'un `LightingRigBundle`.
 */
export function disposeLightingRigGroup(bundle: LightingRigBundle): void {
  bundle.skyMesh.geometry.dispose();
  bundle.skyMesh.material.dispose();
  bundle.sunLight.dispose();
  bundle.hemisphereLight.dispose();
  for (const light of bundle.localLights) {
    light.dispose();
  }
  bundle.group.clear();
}

/**
 * Composant React Three Fiber configurant l'éclairage physique complet (`LightingRig`) :
 * soleil directionnel + ombres en cascade, ciel hémisphérique + dôme, brouillard exponentiel,
 * lumières ponctuelles locales, tone mapping ACES et exposition EV100.
 */
export function Lighting({ lighting, worldSizeM = 1024 }: LightingProps) {
  const scene = useThree((state) => state.scene);
  const gl = useThree((state) => state.gl);

  const bundle = useMemo(
    () => buildLightingRigGroup(lighting, { worldSizeM }),
    [lighting, worldSizeM],
  );

  useEffect(() => {
    const previousFog = scene.fog;
    const previousToneMapping = gl.toneMapping;
    const previousExposure = gl.toneMappingExposure;

    applyLightingToSceneAndRenderer(bundle, scene, gl);

    return () => {
      scene.fog = previousFog;
      gl.toneMapping = previousToneMapping;
      gl.toneMappingExposure = previousExposure;
      disposeLightingRigGroup(bundle);
    };
  }, [bundle, scene, gl]);

  return <primitive object={bundle.group} />;
}
