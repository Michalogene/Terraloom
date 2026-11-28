/**
 * Étape 8 — ÉCLAIRAGE : position solaire astronomique et `LightingRig` en unités physiques
 * (lux, kelvins, EV100, 1/m) — ARCHITECTURE.md §3.1 et §5. Chaque moteur traduit ces grandeurs
 * dans son propre système au lieu de recopier des valeurs arbitraires.
 *
 *   - Soleil : déclinaison et excentricité de Spencer (1971), angle horaire sur l'heure solaire
 *     locale (`timeOfDay`, sans équation du temps), réfraction atmosphérique de Bennett (1982).
 *   - Éclairement direct normal : constante solaire lumineuse 128 klx × excentricité ×
 *     exp(−a_v · T · m), a_v = 0,1 (extinction lumineuse de Navvab), T = turbidité,
 *     m = masse d'air de Kasten & Young (1989) ; transmission directe selon la météo.
 *   - Ciel : éclairement diffus horizontal de Gillette, Pierpoint & Treado (1984) — clair
 *     0,8 + 15,5·√sin h klx, couvert 0,3 + 21·sin h klx — puis crépuscule en 10^(0,36·h).
 *   - Nuit : pleine lune supposée à l'opposé du soleil (la phase n'est pas dans le blueprint),
 *     0,32 lx hors atmosphère (≈ 0,25 lx au zénith).
 *   - Température de couleur : 1 850 K à l'horizon -> 5 800 K au zénith (rougissement par la
 *     masse d'air), couleur par le lieu de Planck (Kim et al., 2002) convertie en sRGB linéaire.
 *   - Exposition : posemètre incident (C = 250, ISO 100) : EV100 = log2(E / 2,5), adaptation
 *     partielle en pénombre (sous EV 7, pente 0,6), moins la compensation du preset. En plein jour,
 *     encore 0,7 EV de moins (lot 3A) : un appareil mesure la scène pondérée, et un paysage boisé
 *     (réflectance moyenne ~0,1) est près d'un diaphragme plus sombre que le gris 18 % du posemètre
 *     incident ; sans elle, houppiers et ciel sortent éteints. Rampe de 10° à 35° de hauteur du
 *     soleil : soleil rasant et crépuscule n'en ont pas besoin.
 *   - Brouillard : coefficient d'extinction au sol tiré d'une visibilité météorologique réaliste
 *     (Koschmieder, σ = 3,912 / V : 40 km par temps clair, 500 m dans le brouillard), modulé par
 *     l'humidité et l'ambiance des biomes ; décroissance d'altitude de la brume d'aérosols (hauteur
 *     d'échelle ≈ 1,2 km par beau temps) ou d'une nappe de brouillard au ras du sol (40 à 150 m).
 *   - Post-traitement : tonemapper AgX en toutes circonstances (lot 3A) : rendu filmique, sans la
 *     saturation excessive d'ACES dans les verts et les hautes lumières.
 *   - Lumières locales : sockets `light.point` / `light.spot` des instances posées (lumens,
 *     kelvins, portée du payload), plafonnées selon `perfTier` au plus près du point d'apparition.
 *
 * DÉTERMINISTE (aucun aléa). Les fonctions trigonométriques ne sont évaluées qu'une poignée de
 * fois, hors des tampons d'instances.
 */
import {
  sunDirection,
  type CatalogSnapshot,
  type Color,
  type LightingPreset,
  type LightingRig,
  type LocalLight,
  type MapBlueprint,
  type Quat,
  type Terrain,
  type Vec2,
  type Vec3,
  type Weather,
} from "@terraloom/contracts";
import { rotateByQuat } from "../urban/building-grammar";
import type { BiomeStageResult } from "./biomes";
import type { PlacedInstance } from "./scatter";
import { clamp, lerp, smoothstep, type SolverWarning } from "./terrain";

const DEG = Math.PI / 180;

// =====================================================================================
// constantes physiques
// =====================================================================================

/** Éclairement lumineux du soleil hors atmosphère à 1 UA (lux). */
export const SOLAR_ILLUMINANCE_LUX = 128000;
/** Éclairement de la pleine lune hors atmosphère (lux). */
export const MOON_ILLUMINANCE_LUX = 0.32;
/** Coefficient d'extinction lumineuse par unité de turbidité et de masse d'air. */
export const LUMINOUS_EXTINCTION = 0.1;
/** Diamètre apparent moyen du soleil et de la lune (degrés). */
export const SUN_ANGULAR_DIAMETER_DEG = 0.5332;
export const MOON_ANGULAR_DIAMETER_DEG = 0.518;
/** Température de couleur de la lumière lunaire (K). */
export const MOON_CCT_K = 4100;
/** Compensation d'exposition de plein jour (EV), atteinte à partir de 35° de hauteur du soleil. */
export const DAYLIGHT_COMPENSATION_EV = 0.7;
/** Constante d'étalonnage d'un posemètre incident (lux·s, ISO 100). */
const INCIDENT_METER_C = 250;

/** Transmission du rayonnement direct selon la météo. */
const DIRECT_TRANSMISSION: Readonly<Record<Weather, number>> = {
  clear: 1,
  partly_cloudy: 0.7,
  overcast: 0.05,
  fog: 0.2,
  rain: 0.04,
  storm: 0.02,
  snow: 0.06,
};
/** Turbidité par défaut (sans preset). */
const DEFAULT_TURBIDITY: Readonly<Record<Weather, number>> = {
  clear: 2.5,
  partly_cloudy: 3.5,
  overcast: 6,
  fog: 9,
  rain: 7,
  storm: 9,
  snow: 5,
};
/** Visibilité météorologique au sol par défaut (m), selon la météo. */
export const DEFAULT_VISIBILITY_M: Readonly<Record<Weather, number>> = {
  clear: 40000,
  partly_cloudy: 25000,
  overcast: 12000,
  fog: 500,
  rain: 6000,
  storm: 3000,
  snow: 2000,
};
/** Coefficient d'extinction au sol (1/m) d'une visibilité (Koschmieder, seuil de contraste 2 %). */
export const extinctionFromVisibility = (visibilityM: number): number => 3.912 / visibilityM;
/** Hauteur d'échelle de la brume d'aérosols (m) par beau temps et par temps couvert. */
const HAZE_SCALE_HEIGHT_M = { clear: 1200, other: 900 } as const;
const HUMIDITY_FOG: Readonly<Record<MapBlueprint["climate"]["humidity"], number>> = { very_low: 0.6, low: 0.8, medium: 1, high: 1.2, very_high: 1.4 };
/** Plafond de lumières locales selon le niveau de performance. */
export const LOCAL_LIGHT_CAP: Readonly<Record<MapBlueprint["world"]["perfTier"], number>> = { low: 64, medium: 256, high: 1024 };
const SHADOW_DISTANCE_M: Readonly<Record<MapBlueprint["world"]["perfTier"], number>> = { low: 150, medium: 300, high: 500 };
const SHADOW_CASCADES: Readonly<Record<MapBlueprint["world"]["perfTier"], number>> = { low: 2, medium: 3, high: 4 };

// =====================================================================================
// position solaire
// =====================================================================================

export interface SolarPosition {
  declinationDeg: number;
  /** Angle horaire (°), positif l'après-midi. */
  hourAngleDeg: number;
  /** Élévation géométrique (°). */
  elevationDeg: number;
  /** Élévation apparente, réfraction comprise (°). */
  apparentElevationDeg: number;
  /** Azimut (°) : 0 = Nord, 90 = Est, sens horaire. */
  azimuthDeg: number;
  /** Facteur d'excentricité (r₀/r)² de l'orbite terrestre. */
  eccentricity: number;
}

/** Angle de jour de Spencer Γ = 2π(J − 1)/365 (radians). */
function dayAngle(dayOfYear: number): number {
  return (2 * Math.PI * (dayOfYear - 1)) / 365;
}

/** Réfraction atmosphérique (°) pour une élévation vraie h (°), formule de Bennett/Saemundsson. */
export function refractionDeg(h: number): number {
  if (h < -1.9) return 0;
  const arg = (h + 10.3 / (h + 5.11)) * DEG;
  return 1.02 / Math.tan(arg) / 60;
}

/** Normalise un angle dans [0, 360). */
function wrap360(a: number): number {
  const r = a % 360;
  return r < 0 ? r + 360 : r;
}

/**
 * Position du soleil pour le jour de l'année, l'heure solaire locale (0..24) et la latitude.
 * Vecteur en repère local Est–Nord–Haut : E = −cos δ sin H, N = sin δ cos φ − cos δ sin φ cos H,
 * U = sin δ sin φ + cos δ cos φ cos H.
 */
export function solarPosition(dayOfYear: number, timeOfDay: number, latitudeDeg: number): SolarPosition {
  const g = dayAngle(dayOfYear);
  const decl =
    0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const ecc = 1.00011 + 0.034221 * Math.cos(g) + 0.00128 * Math.sin(g) + 0.000719 * Math.cos(2 * g) + 0.000077 * Math.sin(2 * g);
  const H = (timeOfDay - 12) * 15 * DEG;
  const phi = latitudeDeg * DEG;
  const e = -Math.cos(decl) * Math.sin(H);
  const nn = Math.sin(decl) * Math.cos(phi) - Math.cos(decl) * Math.sin(phi) * Math.cos(H);
  const u = clamp(Math.sin(decl) * Math.sin(phi) + Math.cos(decl) * Math.cos(phi) * Math.cos(H), -1, 1);
  const el = Math.asin(u) / DEG;
  const az = e === 0 && nn === 0 ? 0 : wrap360(Math.atan2(e, nn) / DEG);
  return {
    declinationDeg: decl / DEG,
    hourAngleDeg: H / DEG,
    elevationDeg: el,
    apparentElevationDeg: el + refractionDeg(el),
    azimuthDeg: az,
    eccentricity: ecc,
  };
}

/** Masse d'air relative de Kasten & Young (1989) pour une élévation apparente (°), bornée à l'horizon. */
export function airMass(elevationDeg: number): number {
  const h = Math.max(0, elevationDeg);
  return 1 / (Math.sin(h * DEG) + 0.50572 * Math.pow(h + 6.07995, -1.6364));
}

// =====================================================================================
// couleur
// =====================================================================================

/** sRGB linéaire (primaires Rec. 709, blanc D65) d'un rayonnement de corps noir, composante max = 1. */
export function cctToLinearRgb(kelvin: number): Color {
  const T = clamp(kelvin, 1667, 25000);
  // lieu de Planck en xy (Kim et al., 2002)
  const t1 = 1e3 / T;
  const x =
    T <= 4000
      ? -0.2661239 * t1 * t1 * t1 - 0.234358 * t1 * t1 + 0.8776956 * t1 + 0.17991
      : -3.0258469 * t1 * t1 * t1 + 2.1070379 * t1 * t1 + 0.2226347 * t1 + 0.24039;
  const y =
    T <= 2222
      ? -1.1063814 * x * x * x - 1.3481102 * x * x + 2.18555832 * x - 0.20219683
      : T <= 4000
        ? -0.9549476 * x * x * x - 1.37418593 * x * x + 2.09137015 * x - 0.16748867
        : 3.081758 * x * x * x - 5.8733867 * x * x + 3.75112997 * x - 0.37001483;
  const X = x / y;
  const Z = (1 - x - y) / y;
  const r = 3.2404542 * X - 1.5371385 - 0.4985314 * Z;
  const gg = -0.969266 * X + 1.8760108 + 0.041556 * Z;
  const b = 0.0556434 * X - 0.2040259 + 1.0572252 * Z;
  const m = Math.max(r, gg, b);
  return [clamp(r / m, 0, 1), clamp(gg / m, 0, 1), clamp(b / m, 0, 1)];
}

/** Température de couleur du soleil direct selon son élévation (°) et la turbidité. */
export function sunCctK(elevationDeg: number, turbidity: number): number {
  const scale = 16 * (1 + 0.08 * (turbidity - 3));
  return 1850 + 3950 * (1 - Math.exp(-Math.max(0, elevationDeg) / Math.max(4, scale)));
}

function mul(a: Color, b: Color): Color {
  return [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
}

function mix(a: Color, b: Color, t: number): Color {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function scale3(a: Color, k: number): Color {
  return [a[0] * k, a[1] * k, a[2] * k];
}

function clampColor(c: Color): Color {
  return [clamp(c[0], 0, 1), clamp(c[1], 0, 1), clamp(c[2], 0, 1)];
}

/** Ramène la plus grande composante à 1 (couleur de lumière). */
function normalizeMax(c: Color): Color {
  const m = Math.max(c[0], c[1], c[2]);
  return m > 0 ? clampColor([c[0] / m, c[1] / m, c[2] / m]) : [1, 1, 1];
}

// =====================================================================================
// éclairements
// =====================================================================================

/** Éclairement diffus horizontal du ciel (lux) pour une élévation solaire apparente (°). */
export function skyIlluminanceLux(elevationDeg: number, weather: Weather, turbidity: number): number {
  const h = Math.max(0, elevationDeg);
  const sh = Math.sin(h * DEG);
  const clear = (0.8 + 15.5 * Math.sqrt(sh)) * 1000 * clamp(1 + 0.04 * (turbidity - 2.5), 0.8, 1.35);
  const overcast = (0.3 + 21 * sh) * 1000;
  let day: number;
  switch (weather) {
    case "clear":
      day = clear;
      break;
    case "partly_cloudy":
      day = 1.25 * 0.5 * (clear + overcast);
      break;
    case "overcast":
      day = overcast;
      break;
    case "fog":
      day = 0.6 * overcast;
      break;
    case "rain":
      day = 0.45 * overcast;
      break;
    case "storm":
      day = 0.25 * overcast;
      break;
    case "snow":
      day = 0.9 * overcast;
      break;
  }
  if (elevationDeg >= 0) return day;
  // crépuscule : décroissance d'environ deux décades entre 0° et −6° (crépuscule civil)
  return day * Math.pow(10, 0.36 * Math.max(elevationDeg, -30));
}

/** Éclairement direct normal (lux) d'un astre hors atmosphère `e0` à l'élévation apparente donnée. */
export function directNormalLux(e0: number, elevationDeg: number, turbidity: number, weather: Weather): number {
  if (elevationDeg <= -1) return 0;
  const m = airMass(elevationDeg);
  // disparition du disque sous l'horizon : fondu sur ± 0,5°
  const fade = smoothstep(-0.8, 0.3, elevationDeg);
  return e0 * Math.exp(-LUMINOUS_EXTINCTION * turbidity * m) * DIRECT_TRANSMISSION[weather] * fade;
}

/** EV100 d'un posemètre incident, avec adaptation partielle en pénombre. */
export function exposureEv100(horizontalLux: number, compensationEv: number): number {
  const ev = Math.log2(Math.max(1e-4, horizontalLux) / (INCIDENT_METER_C / 100));
  const adapted = ev < 7 ? 7 + (ev - 7) * 0.6 : ev;
  return adapted - compensationEv;
}

// =====================================================================================
// étape
// =====================================================================================

export interface LightingStageInput {
  blueprint: MapBlueprint;
  catalog: CatalogSnapshot;
  /** Hauteurs extrêmes du terrain final (m). */
  minHeightM: number;
  maxHeightM: number;
  sizeM: number;
  /** Couches et carte de mélange finales (albédo du sol). */
  layers: Terrain["layers"];
  splat: Uint8Array;
  biomes: Pick<BiomeStageResult, "biomes">;
  instances: readonly PlacedInstance[];
  /** Point d'apparition (x, z) : les lumières les plus proches sont gardées en priorité. */
  focus: Vec2 | null;
}

export interface LightingStageResult {
  rig: LightingRig;
  solar: SolarPosition;
  /** Astre porté par `rig.sun`. */
  key: "sun" | "moon";
  /** Éclairement horizontal total au sol (lux) ayant servi à l'exposition. */
  horizontalLux: number;
  preset: LightingPreset | null;
  /** Lumières locales trouvées avant plafonnement. */
  localLightsFound: number;
  warnings: SolverWarning[];
}

/** Lit un nombre fini du payload d'un socket, ou la valeur par défaut. */
function payloadNumber(payload: Record<string, unknown> | null, key: string, fallback: number, lo: number, hi: number): { value: number; bad: boolean } {
  const v = payload ? payload[key] : undefined;
  if (v === undefined) return { value: fallback, bad: false };
  if (typeof v !== "number" || !Number.isFinite(v)) return { value: fallback, bad: true };
  return { value: clamp(v, lo, hi), bad: v < lo || v > hi };
}

export function solveLighting(input: LightingStageInput): LightingStageResult {
  const { blueprint, catalog } = input;
  const warnings: SolverWarning[] = [];
  const spec = blueprint.lighting;
  const weather = spec.weather;

  // ---- preset
  let preset: LightingPreset | null = null;
  if (spec.presetId) {
    preset = catalog.lightingPresets.find((p) => p.id === spec.presetId) ?? null;
    if (!preset) warnings.push({ stage: "lighting", code: "unknown-preset", message: `preset d'éclairage absent du catalogue : "${spec.presetId}"` });
    else if (preset.weather !== weather)
      warnings.push({ stage: "lighting", code: "preset-weather", message: `preset "${preset.id}" prévu pour la météo "${preset.weather}", blueprint en "${weather}" : atmosphère du preset conservée` });
  }
  const tint: Color = preset?.tint ?? [1, 1, 1];
  const humidity = blueprint.climate.humidity;
  const turbidity = clamp(preset ? preset.turbidity : DEFAULT_TURBIDITY[weather] + (HUMIDITY_FOG[humidity] - 1), 1, 12);

  // ---- astres
  const solar = solarPosition(spec.dayOfYear, spec.timeOfDay, spec.latitudeDeg);
  const sunEl = solar.apparentElevationDeg;
  const sunLux = directNormalLux(SOLAR_ILLUMINANCE_LUX * solar.eccentricity, sunEl, turbidity, weather);
  // pleine lune à l'opposé du soleil
  const moonTrueEl = -solar.elevationDeg;
  const moonEl = moonTrueEl + refractionDeg(moonTrueEl);
  const moonAz = wrap360(solar.azimuthDeg + 180);
  const moonLux = directNormalLux(MOON_ILLUMINANCE_LUX, moonEl, turbidity, weather);
  const key: "sun" | "moon" = sunLux >= moonLux || moonEl <= 0 ? "sun" : "moon";
  const keyEl = key === "sun" ? sunEl : moonEl;
  const keyAz = key === "sun" ? solar.azimuthDeg : moonAz;
  const keyLux = key === "sun" ? sunLux : moonLux;
  const cct = key === "sun" ? sunCctK(sunEl, turbidity) : MOON_CCT_K;
  // ciel couvert : lumière directe désaturée vers le blanc du jour
  const overcastish = weather === "overcast" || weather === "rain" || weather === "storm" || weather === "fog" || weather === "snow";
  let keyColor = cctToLinearRgb(cct);
  if (overcastish) keyColor = mix(keyColor, cctToLinearRgb(6500), 0.6);
  keyColor = normalizeMax(mul(keyColor, tint));
  const diameter = key === "sun" ? SUN_ANGULAR_DIAMETER_DEG * Math.sqrt(solar.eccentricity) : MOON_ANGULAR_DIAMETER_DEG;

  // ---- ciel
  const night = smoothstep(-6, -12, solar.elevationDeg);
  const moonSky = moonEl > 0 ? 0.03 * (moonLux / 0.25) : 0;
  // jour et crépuscule par le modèle de ciel, puis plancher nocturne (étoiles, lumière du ciel nocturne, lune)
  const skyLux = skyIlluminanceLux(sunEl, weather, turbidity) * (1 - night) + night * (0.002 + moonSky);
  const day = smoothstep(-8, 4, sunEl);
  const high = smoothstep(0, 20, sunEl);
  const haze = clamp((turbidity - 2) / 8, 0, 1);
  const sunColor = cctToLinearRgb(sunCctK(Math.max(sunEl, 0), turbidity));
  let zenith: Color = mix([0.1, 0.24, 0.55], [0.42, 0.52, 0.64], 0.7 * haze);
  zenith = mix(scale3(zenith, 0.25), zenith, high);
  let horizon: Color = mix([0.7, 0.8, 0.92], [0.82, 0.84, 0.86], haze);
  horizon = mix(mul(sunColor, [1, 0.82, 0.62]), horizon, smoothstep(2, 24, sunEl));
  if (overcastish) {
    const grey: Color = weather === "storm" ? [0.24, 0.26, 0.29] : weather === "fog" ? [0.64, 0.66, 0.68] : weather === "snow" ? [0.72, 0.74, 0.78] : [0.52, 0.55, 0.58];
    const k = weather === "rain" ? 0.85 : 1;
    zenith = scale3(grey, k);
    horizon = scale3(mix(grey, [1, 1, 1], 0.12), k);
  }
  const nightZenith: Color = [0.004, 0.007, 0.018];
  const nightHorizon: Color = [0.012, 0.016, 0.03];
  zenith = clampColor(mul(mix(nightZenith, zenith, day), tint));
  horizon = clampColor(mul(mix(nightHorizon, horizon, day), tint));

  // albédo du sol : moyenne des couleurs de repli des couches pondérée par la carte de mélange
  const materials = new Map(catalog.materials.map((m) => [m.id, m] as const));
  const L = input.layers.length;
  const sums = new Float64Array(L);
  for (let t = 0; t < input.splat.length; t++) sums[t % L] = (sums[t % L] as number) + (input.splat[t] as number);
  let total = 0;
  let albedo: Color = [0, 0, 0];
  for (let k = 0; k < L; k++) {
    const m = materials.get((input.layers[k] as Terrain["layers"][number]).materialId);
    const c: Color = m ? m.fallback.baseColor : [0.2, 0.2, 0.2];
    albedo = [albedo[0] + c[0] * (sums[k] as number), albedo[1] + c[1] * (sums[k] as number), albedo[2] + c[2] * (sums[k] as number)];
    total += sums[k] as number;
  }
  albedo = total > 0 ? scale3(albedo, 1 / total) : [0.2, 0.2, 0.2];
  if (weather === "snow") albedo = mix(albedo, [0.8, 0.82, 0.86], 0.5);
  albedo = clampColor(albedo);

  // ---- brouillard
  let biomeFog = 0;
  let biomeTint: Color = [0, 0, 0];
  let cover = 0;
  for (const b of input.biomes.biomes) {
    const w = b.coverage;
    biomeFog += w * b.rule.ambience.fogDensityScale;
    const t = b.rule.ambience.tint ?? [1, 1, 1];
    biomeTint = [biomeTint[0] + w * t[0], biomeTint[1] + w * t[1], biomeTint[2] + w * t[2]];
    cover += w;
  }
  biomeFog = cover > 0 ? biomeFog / cover : 1;
  biomeTint = cover > 0 ? scale3(biomeTint, 1 / cover) : [1, 1, 1];
  const fogDensity = (preset ? preset.fogDensity : extinctionFromVisibility(DEFAULT_VISIBILITY_M[weather]) * HUMIDITY_FOG[humidity]) * biomeFog;
  const relief = Math.max(0, input.maxHeightM - input.minHeightM);
  // Brouillard : nappe au ras du sol, plus épaisse dans un relief marqué ; sinon brume d'aérosols.
  const scaleH = weather === "fog" ? clamp(0.25 * relief, 40, 150) : weather === "clear" || weather === "partly_cloudy" ? HAZE_SCALE_HEIGHT_M.clear : HAZE_SCALE_HEIGHT_M.other;
  const fogColor = clampColor(mul(mix(horizon, mix(zenith, horizon, 0.7), 0.25), biomeTint));

  // ---- exposition
  const horizontalLux = keyLux * Math.max(0, Math.sin(keyEl * DEG)) + skyLux;
  const daylight = key === "sun" ? DAYLIGHT_COMPENSATION_EV * smoothstep(10, 35, sunEl) : 0;
  const ev100 = exposureEv100(horizontalLux, (preset ? preset.exposureCompensationEv : 0) + daylight);

  // ---- post-traitement
  const tonemapper: LightingRig["postprocess"]["tonemapper"] = "agx";
  const bloom = key === "moon" ? 0.45 : sunEl < 0 ? 0.35 : sunEl < 15 ? 0.25 : weather === "fog" ? 0.3 : 0.12;

  // ---- lumières locales
  const perf = blueprint.world.perfTier;
  const assets = new Map(catalog.assets.map((a) => [a.id, a] as const));
  const lights: { light: LocalLight; d2: number; order: number }[] = [];
  const badAssets: string[] = [];
  input.instances.forEach((inst) => {
    const asset = assets.get(inst.assetId);
    if (!asset) return;
    for (const s of asset.sockets) {
      if (s.type !== "light.point" && s.type !== "light.spot") continue;
      const p = s.payload;
      const lumens = payloadNumber(p, "lumens", 800, 0, 1e7);
      const kelvin = payloadNumber(p, "colorTemperatureK", 2700, 1000, 20000);
      const range = payloadNumber(p, "rangeM", 10, 0.1, 1000);
      const angle = payloadNumber(p, "spotAngleDeg", 60, 1, 179);
      const shadows = p && typeof p.castShadows === "boolean" ? p.castShadows : false;
      if ((lumens.bad || kelvin.bad || range.bad || angle.bad) && !badAssets.includes(asset.id)) {
        badAssets.push(asset.id);
        warnings.push({ stage: "lighting", code: "light-payload", message: `asset "${asset.id}", socket "${s.id}" : payload de lumière invalide, valeurs par défaut utilisées` });
      }
      const local = rotateByQuat(inst.rotation, [s.position[0] * inst.scale, s.position[1] * inst.scale, s.position[2] * inst.scale]);
      const position: Vec3 = [inst.position[0] + local[0], inst.position[1] + local[1], inst.position[2] + local[2]];
      let direction: Vec3 | null = null;
      if (s.type === "light.spot") {
        const d = rotateByQuat(inst.rotation, rotateByQuat(s.rotation as Quat, [0, 0, 1]));
        const n = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]) || 1;
        direction = [d[0] / n, d[1] / n, d[2] / n];
      }
      const fx = input.focus ? position[0] - input.focus[0] : 0;
      const fz = input.focus ? position[2] - input.focus[1] : 0;
      lights.push({
        light: {
          type: s.type === "light.spot" ? "spot" : "point",
          position,
          direction,
          color: cctToLinearRgb(kelvin.value),
          lumens: lumens.value,
          rangeM: range.value * inst.scale,
          spotAngleDeg: s.type === "light.spot" ? angle.value : null,
          castShadows: shadows,
        },
        d2: fx * fx + fz * fz,
        order: lights.length,
      });
    }
  });
  const cap = LOCAL_LIGHT_CAP[perf];
  let kept = lights;
  if (lights.length > cap) {
    kept = lights.slice().sort((a, b) => a.d2 - b.d2 || a.order - b.order).slice(0, cap);
    kept.sort((a, b) => a.order - b.order);
    warnings.push({ stage: "lighting", code: "light-cap", message: `${lights.length} lumières locales, ${cap} gardées (niveau "${perf}") au plus près du point d'apparition` });
  }

  const rig: LightingRig = {
    time: { timeOfDay: spec.timeOfDay, dayOfYear: spec.dayOfYear, latitudeDeg: spec.latitudeDeg, weather },
    sun: {
      direction: sunDirection(keyAz, keyEl),
      azimuthDeg: keyAz,
      elevationDeg: keyEl,
      illuminanceLux: keyLux,
      colorTemperatureK: cct,
      color: keyColor,
      angularDiameterDeg: diameter,
      castShadows: keyLux > 0,
    },
    sky: {
      model: overcastish || key === "moon" ? "gradient" : "physical",
      turbidity,
      groundAlbedo: albedo,
      zenithColor: zenith,
      horizonColor: horizon,
      illuminanceLux: skyLux,
    },
    fog: { enabled: fogDensity > 0, color: fogColor, density: fogDensity, heightFalloff: 1 / scaleH },
    exposure: { ev100 },
    postprocess: { tonemapper, bloomIntensity: bloom },
    shadows: { maxDistanceM: Math.min(SHADOW_DISTANCE_M[perf], input.sizeM), cascades: SHADOW_CASCADES[perf] },
    localLights: kept.map((k) => k.light),
  };
  return { rig, solar, key, horizontalLux, preset, localLightsFound: lights.length, warnings };
}
