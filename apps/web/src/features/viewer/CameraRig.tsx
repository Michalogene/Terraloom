"use client";

import { OrbitControls } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import {
  quatFromYawDeg,
  sampleTerrainHeight,
  type Vec3,
  type WorldSolution,
} from "@terraloom/contracts";

export const CAMERA_MODES = ["orbit", "fly", "walk"] as const;
export type CameraMode = (typeof CAMERA_MODES)[number];

/** Hauteur d'œil par défaut (m) au-dessus du sol en mode marche (gabarit humain 1,8 m). */
export const DEFAULT_WALK_EYE_HEIGHT_M = 1.7;
export const DEFAULT_WALK_SPEED_MPS = 7;
export const DEFAULT_FLY_SPEED_MPS = 48;
export const DEFAULT_FLY_MIN_CLEARANCE_M = 3;

export type CameraWorldContext = Pick<
  WorldSolution,
  "bounds" | "terrain" | "gameplay"
>;

export interface CameraRigState {
  mode: CameraMode;
  /** Position de l'œil de la caméra en espace monde Three.js. */
  position: Vec3;
  /** Point visé par la caméra en espace monde Three.js. */
  target: Vec3;
  /** Point projeté au sol directement sous la caméra : `[x, sampleTerrainHeight(terrain, x, z), z]`. */
  groundPosition: Vec3;
  /** Lacet en degrés autour de +Y (0° = regarde vers le Nord -Z, convention `quatFromYawDeg`). */
  yawDeg: number;
  /** Tangage en degrés (-85°..+85°). */
  pitchDeg: number;
  /** Hauteur d'œil au-dessus du terrain en mode marche (m). */
  eyeHeightM: number;
}

export interface CameraStepInput {
  /** Déplacement avant (+1) / arrière (-1). */
  forward?: number;
  /** Déplacement latéral droite (+1) / gauche (-1). */
  right?: number;
  /** Déplacement vertical haut (+1) / bas (-1) en mode survol. */
  up?: number;
  /** Rotation de lacet en degrés. */
  yawDeltaDeg?: number;
  /** Rotation de tangage en degrés. */
  pitchDeltaDeg?: number;
  /** Pas de temps en secondes. */
  dt: number;
  /** Multiplicateur de vitesse (sprint). */
  speedMultiplier?: number;
}

export interface CameraRigProps {
  world: CameraWorldContext;
  mode?: CameraMode;
  eyeHeightM?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Calcule le vecteur unitaire de visée 3D à partir du lacet `yawDeg` (convention `quatFromYawDeg` :
 * 0° = Nord `-Z`) et du tangage `pitchDeg` en degrés.
 */
export function computeCameraForwardVector(
  yawDeg: number,
  pitchDeg = 0,
): Vec3 {
  const q = quatFromYawDeg(yawDeg);
  const forwardHoriz = new THREE.Vector3(0, 0, -1).applyQuaternion(
    new THREE.Quaternion(q[0], q[1], q[2], q[3]),
  );
  const pitchRad = (pitchDeg * Math.PI) / 180;
  const cosPitch = Math.cos(pitchRad);
  const sinPitch = Math.sin(pitchRad);

  return [
    forwardHoriz.x * cosPitch,
    sinPitch,
    forwardHoriz.z * cosPitch,
  ];
}

/**
 * Calcule le vecteur horizontal unitaire pointant vers la droite de la caméra (`forward × +Y`).
 */
export function computeCameraRightVector(yawDeg: number): Vec3 {
  const [fx, , fz] = computeCameraForwardVector(yawDeg, 0);
  // (fx, 0, fz) × (0, 1, 0) = (-fz, 0, fx)
  const len = Math.hypot(fx, fz) || 1;
  return [-fz / len, 0, fx / len];
}

/**
 * Résout le point d'apparition initial au sol à partir de `gameplay.spawnPoints[0]`
 * (ou du centre `(0, 0)` si aucun point d'apparition n'est défini), collé sur `terrain`.
 */
export function resolveWalkSpawnPoint(
  world: Pick<WorldSolution, "terrain" | "gameplay">,
): { id: string; position: Vec3; yawDeg: number } {
  const firstSpawn = world.gameplay.spawnPoints[0];
  const half = world.terrain.sizeM * 0.5;
  const x = clamp(firstSpawn ? firstSpawn.position[0] : 0, -half, half);
  const z = clamp(firstSpawn ? firstSpawn.position[2] : 0, -half, half);
  const groundY = sampleTerrainHeight(world.terrain, x, z);

  return {
    id: firstSpawn?.id ?? "fallback-spawn",
    position: [x, groundY, z],
    yawDeg: firstSpawn?.yawDeg ?? 0,
  };
}

/**
 * Construit l'état initial de la caméra pour le mode demandé (`"orbit"`, `"fly"` ou `"walk"`).
 * En mode `"walk"`, la caméra part exactement de `gameplay.spawnPoints[0]` et est collée au terrain.
 */
export function createInitialCameraRigState(
  world: CameraWorldContext,
  mode: CameraMode = "orbit",
  eyeHeightM = DEFAULT_WALK_EYE_HEIGHT_M,
): CameraRigState {
  const { bounds, terrain } = world;
  const spawn = resolveWalkSpawnPoint(world);

  if (mode === "walk") {
    const [sx, groundY, sz] = spawn.position;
    const eyeY = groundY + eyeHeightM;
    const [fx, fy, fz] = computeCameraForwardVector(spawn.yawDeg, 0);
    return {
      mode: "walk",
      position: [sx, eyeY, sz],
      target: [sx + fx * 10, eyeY + fy * 10, sz + fz * 10],
      groundPosition: [sx, groundY, sz],
      yawDeg: spawn.yawDeg,
      pitchDeg: 0,
      eyeHeightM,
    };
  }

  if (mode === "fly") {
    const [sx, groundY, sz] = spawn.position;
    const flyY = Math.max(terrain.maxHeightM + 35, groundY + 55);
    const pitchDeg = -20;
    const [fx, fy, fz] = computeCameraForwardVector(spawn.yawDeg, pitchDeg);
    return {
      mode: "fly",
      position: [sx, flyY, sz],
      target: [sx + fx * 40, flyY + fy * 40, sz + fz * 40],
      groundPosition: [sx, groundY, sz],
      yawDeg: spawn.yawDeg,
      pitchDeg,
      eyeHeightM,
    };
  }

  // Mode "orbit"
  const orbitX = 0;
  const orbitY = Math.max(terrain.maxHeightM + 120, bounds.sizeM * 0.22);
  const orbitZ = bounds.sizeM * 0.35;
  const targetY = (terrain.minHeightM + terrain.maxHeightM) * 0.5;
  const groundY = sampleTerrainHeight(terrain, orbitX, orbitZ);

  return {
    mode: "orbit",
    position: [orbitX, orbitY, orbitZ],
    target: [0, targetY, 0],
    groundPosition: [orbitX, groundY, orbitZ],
    yawDeg: 0,
    pitchDeg: -25,
    eyeHeightM,
  };
}

/**
 * Fait avancer l'état de la caméra d'un pas `input.dt` selon son mode (`"orbit"`, `"fly"`, `"walk"`).
 * En mode `"walk"`, la caméra reste en permanence collée au terrain (`sampleTerrainHeight`).
 */
export function stepCameraRigState(
  state: CameraRigState,
  input: CameraStepInput,
  world: Pick<WorldSolution, "terrain">,
): CameraRigState {
  const dt = Math.max(0, input.dt);
  const forwardInput = input.forward ?? 0;
  const rightInput = input.right ?? 0;
  const upInput = input.up ?? 0;
  const speedMult = input.speedMultiplier ?? 1;

  const yawDeg = state.yawDeg + (input.yawDeltaDeg ?? 0);
  const pitchDeg = clamp(state.pitchDeg + (input.pitchDeltaDeg ?? 0), -85, 85);
  const halfSize = world.terrain.sizeM * 0.5;

  if (state.mode === "walk") {
    const [fx, , fz] = computeCameraForwardVector(yawDeg, 0);
    const [rx, , rz] = computeCameraRightVector(yawDeg);

    let moveX = fx * forwardInput + rx * rightInput;
    let moveZ = fz * forwardInput + rz * rightInput;
    const moveLen = Math.hypot(moveX, moveZ);
    if (moveLen > 1) {
      moveX /= moveLen;
      moveZ /= moveLen;
    }

    const stepDist = DEFAULT_WALK_SPEED_MPS * speedMult * dt;
    const nextX = clamp(state.position[0] + moveX * stepDist, -halfSize, halfSize);
    const nextZ = clamp(state.position[2] + moveZ * stepDist, -halfSize, halfSize);
    const groundY = sampleTerrainHeight(world.terrain, nextX, nextZ);
    const eyeY = groundY + state.eyeHeightM;
    const [lookX, lookY, lookZ] = computeCameraForwardVector(yawDeg, pitchDeg);

    return {
      ...state,
      position: [nextX, eyeY, nextZ],
      target: [nextX + lookX * 10, eyeY + lookY * 10, nextZ + lookZ * 10],
      groundPosition: [nextX, groundY, nextZ],
      yawDeg,
      pitchDeg,
    };
  }

  if (state.mode === "fly") {
    const [fx, fy, fz] = computeCameraForwardVector(yawDeg, pitchDeg);
    const [rx, , rz] = computeCameraRightVector(yawDeg);
    const stepDist = DEFAULT_FLY_SPEED_MPS * speedMult * dt;

    const nextX = clamp(
      state.position[0] + (fx * forwardInput + rx * rightInput) * stepDist,
      -halfSize * 1.5,
      halfSize * 1.5,
    );
    const nextZ = clamp(
      state.position[2] + (fz * forwardInput + rz * rightInput) * stepDist,
      -halfSize * 1.5,
      halfSize * 1.5,
    );
    const groundY = sampleTerrainHeight(world.terrain, nextX, nextZ);
    const rawY = state.position[1] + (fy * forwardInput + upInput) * stepDist;
    const nextY = Math.max(groundY + DEFAULT_FLY_MIN_CLEARANCE_M, rawY);

    return {
      ...state,
      position: [nextX, nextY, nextZ],
      target: [nextX + fx * 40, nextY + fy * 40, nextZ + fz * 40],
      groundPosition: [nextX, groundY, nextZ],
      yawDeg,
      pitchDeg,
    };
  }

  // Mode "orbit" : rotation azimutale et zoom autour de state.target
  const dx = state.position[0] - state.target[0];
  const dy = state.position[1] - state.target[1];
  const dz = state.position[2] - state.target[2];
  const currentRadius = Math.max(8, Math.hypot(dx, dy, dz));
  const nextRadius = clamp(
    currentRadius * (1 - forwardInput * 0.5 * dt),
    8,
    world.terrain.sizeM * 1.75,
  );
  const yawRad = ((input.yawDeltaDeg ?? 0) * Math.PI) / 180;
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  const rotX = dx * cosY + dz * sinY;
  const rotZ = -dx * sinY + dz * cosY;
  const scale = nextRadius / currentRadius;
  const nextX = state.target[0] + rotX * scale;
  const nextZ = state.target[2] + rotZ * scale;
  const groundY = sampleTerrainHeight(world.terrain, nextX, nextZ);
  const nextY = Math.max(
    groundY + 2,
    state.target[1] + dy * scale,
  );

  return {
    ...state,
    position: [nextX, nextY, nextZ],
    groundPosition: [nextX, groundY, nextZ],
    yawDeg,
    pitchDeg,
  };
}

/**
 * Applique un `CameraRigState` à une caméra Three.js.
 */
export function applyCameraRigStateToCamera(
  state: CameraRigState,
  camera: THREE.Camera,
): void {
  camera.position.set(state.position[0], state.position[1], state.position[2]);
  camera.lookAt(state.target[0], state.target[1], state.target[2]);
  camera.updateMatrixWorld();
}

/**
 * Composant React Three Fiber gérant les 3 modes de caméra du viewer :
 *  - `"orbit"` : orbite autour de la map via `OrbitControls`
 *  - `"fly"` : survol libre au clavier + souris avec garde au sol minimale
 *  - `"walk"` : marche au sol collée au terrain (`sampleTerrainHeight`), partant de `gameplay.spawnPoints[0]`
 */
export function CameraRig({
  world,
  mode = "orbit",
  eyeHeightM = DEFAULT_WALK_EYE_HEIGHT_M,
}: CameraRigProps) {
  const camera = useThree((state) => state.camera);
  const gl = useThree((state) => state.gl);

  const rigStateRef = useRef<CameraRigState>(
    createInitialCameraRigState(world, mode, eyeHeightM),
  );
  const keysRef = useRef<Set<string>>(new Set());
  const pointerLookRef = useRef<{
    dragging: boolean;
    yawDeltaDeg: number;
    pitchDeltaDeg: number;
  }>({
    dragging: false,
    yawDeltaDeg: 0,
    pitchDeltaDeg: 0,
  });

  useEffect(() => {
    const initialState = createInitialCameraRigState(world, mode, eyeHeightM);
    rigStateRef.current = initialState;
    applyCameraRigStateToCamera(initialState, camera);
  }, [world, mode, eyeHeightM, camera]);

  useEffect(() => {
    if (mode === "orbit") {
      return;
    }

    const keys = keysRef.current;
    const pointerLook = pointerLookRef.current;
    const domElement = gl.domElement;

    const onKeyDown = (event: KeyboardEvent) => {
      keys.add(event.code);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      keys.delete(event.code);
    };
    const onPointerDown = () => {
      pointerLook.dragging = true;
    };
    const onPointerUp = () => {
      pointerLook.dragging = false;
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!pointerLook.dragging) return;
      pointerLook.yawDeltaDeg -= event.movementX * 0.22;
      pointerLook.pitchDeltaDeg -= event.movementY * 0.22;
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    domElement.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointermove", onPointerMove);

    return () => {
      keys.clear();
      pointerLook.dragging = false;
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      domElement.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointermove", onPointerMove);
    };
  }, [mode, gl]);

  useFrame((_, dt) => {
    if (mode === "orbit") {
      return;
    }

    const keys = keysRef.current;
    const pointerLook = pointerLookRef.current;

    const forward =
      (keys.has("KeyW") || keys.has("KeyZ") || keys.has("ArrowUp") ? 1 : 0) -
      (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0);
    const right =
      (keys.has("KeyD") || keys.has("ArrowRight") ? 1 : 0) -
      (keys.has("KeyA") || keys.has("KeyQ") || keys.has("ArrowLeft") ? 1 : 0);
    const up =
      (keys.has("Space") || keys.has("KeyE") ? 1 : 0) -
      (keys.has("KeyC") || keys.has("ControlLeft") ? 1 : 0);
    const speedMultiplier = keys.has("ShiftLeft") || keys.has("ShiftRight") ? 2 : 1;

    const nextState = stepCameraRigState(
      rigStateRef.current,
      {
        forward,
        right,
        up,
        yawDeltaDeg: pointerLook.yawDeltaDeg,
        pitchDeltaDeg: pointerLook.pitchDeltaDeg,
        dt: Math.min(dt, 0.1),
        speedMultiplier,
      },
      world,
    );

    pointerLook.yawDeltaDeg = 0;
    pointerLook.pitchDeltaDeg = 0;
    rigStateRef.current = nextState;
    applyCameraRigStateToCamera(nextState, camera);
  });

  if (mode === "orbit") {
    const targetY = (world.terrain.minHeightM + world.terrain.maxHeightM) * 0.5;
    return (
      <OrbitControls
        makeDefault
        target={[0, targetY, 0]}
        maxDistance={world.bounds.sizeM * 1.75}
        minDistance={8}
      />
    );
  }

  return null;
}
