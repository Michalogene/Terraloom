"""``LightingRig`` (unités physiques) -> réglages d'Unreal, calculés sans le module ``unreal``.

Unreal 5 éclaire en unités physiques : rien n'est « cuit » dans les intensités, contrairement au
mode classique de l'importeur Unity.

  - Soleil : ``DirectionalLight`` en lux (unité native de sa propriété ``Intensity``),
    température de couleur en kelvins (ou couleur linéaire équivalente si l'option
    ``eclairage/temperature_couleur`` est fausse), diamètre apparent = ``LightSourceAngle``,
    lumière de l'atmosphère. Son axe +X suit les RAYONS : −direction (du sol vers le soleil)
    convertie dans l'espace d'Unreal.
  - Lumières locales : intensité lumineuse en candelas, I = Φ / 4π (ponctuelle) ou
    Φ / (2π (1 − cos(θ/2))) (projecteur : flux concentré dans le cône, comme Godot et Unity) ;
    ``OuterConeAngle`` est un DEMI-angle ; rayon d'atténuation = portée (cm).
  - Exposition : mode manuel, caméra physique f/4, ISO 100, temps de pose t = 16 / 2^EV100
    (EV100 = log2(N² / t)) ; vitesse d'obturation d'Unreal = 1 / t.
  - Brouillard (``ExponentialHeightFog``) : Unreal divise ``FogDensity`` et ``FogHeightFalloff``
    par 1000 et compte en centimètres (``FExponentialHeightFogSceneInfo``) : densité par cm =
    FogDensity / 1000 = densité par m / 100, d'où FogDensity = 10 × densité (1/m) ; de même pour la
    décroissance. Hauteur de référence : niveau de la mer, sinon point le plus bas du terrain
    (comme le brouillard volumétrique de Godot). Luminance diffusée = couleur × k, avec le même
    facteur k que le ciel en dégradé (la couleur du brouillard du solveur est un mélange des
    couleurs du ciel) : le brouillard lointain a la luminance de l'horizon.
  - Ciel physique : ``SkyAtmosphere`` + ``SkyLight`` à capture temps réel (l'ambiance suit le
    soleil). Turbidité de Preetham T = (τ_Mie + τ_Rayleigh) / τ_Rayleigh, avec les épaisseurs
    optiques à 550 nm de l'atmosphère par défaut d'Unreal : β_Mie = (T − 1) · τ_R / H_Mie.
  - Ciel en dégradé : dôme au matériau « ciel » (émissif, luminances en cd/m²) d'éclairement
    exactement ``sky.illuminanceLux`` au sol (intégrale fermée ci-dessous).
"""

from __future__ import annotations

import math

from . import space

# Atmosphère par défaut d'Unreal (USkyAtmosphereComponent) : diffusion de Rayleigh (vert) en
# 1/km, échelle de hauteur en km ; diffusion et absorption de Mie en 1/km, échelle de hauteur.
UE_RAYLEIGH_GREEN_PER_KM = 0.409607 * 0.0331
UE_RAYLEIGH_HEIGHT_KM = 8.0
UE_MIE_SCATTERING_PER_KM = 0.003996
UE_MIE_ABSORPTION_PER_KM = 0.000444
UE_MIE_HEIGHT_KM = 1.2
# Diaphragme de référence de l'exposition manuelle.
APERTURE_F = 4.0
ISO = 100.0
# Plancher de la décroissance du brouillard d'Unreal (0 = uniforme serait une division par zéro
# évitée par le moteur ; 0,001 correspond à 0,0001 / m, négligeable sur une carte).
MIN_FOG_FALLOFF_UE = 0.001


def exposure_norm(ev100: float) -> float:
    """N = 1 / (1,2 · 2^EV100) (valeur de pixel par nit)."""
    return 1.0 / (1.2 * math.pow(2.0, ev100))


def shutter_speed(ev100: float) -> float:
    """Vitesse d'obturation d'Unreal (1/s) qui donne EV100 à f/4, ISO 100."""
    return math.pow(2.0, ev100) / (APERTURE_F * APERTURE_F)


def candela(lumens: float, kind: str, spot_angle_deg) -> float:
    if kind == "spot" and spot_angle_deg is not None:
        half = math.radians(spot_angle_deg) / 2
        return lumens / (2 * math.pi * (1 - math.cos(half)))
    return lumens / (4 * math.pi)


def luminance(c) -> float:
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]


def linear_to_srgb(c: float) -> float:
    if c <= 0:
        return 0.0
    return c * 12.92 if c < 0.0031308 else 1.055 * math.pow(c, 1 / 2.4) - 0.055


def srgb8(linear) -> list:
    """Couleur linéaire -> octets sRGB (``FColor``, comme ``FLinearColor::ToFColor(true)``)."""
    return [int(math.floor(min(1.0, max(0.0, linear_to_srgb(c))) * 255.999)) for c in linear]


def gradient_scale(zenith, horizon, illuminance_lux: float) -> float:
    """Facteur k (cd/m² par unité de couleur) du ciel en dégradé L(μ) = k (h (1 − μ) + z μ),
    μ = sinus de l'élévation : E = ∫ L μ dω = 2π k (Y_h / 6 + Y_z / 3) = ``illuminance_lux``."""
    denom = 2 * math.pi * (luminance(horizon) / 6 + luminance(zenith) / 3)
    return illuminance_lux / denom if denom > 1e-12 else 0.0


def mie_from_turbidity(turbidity: float) -> tuple:
    """(diffusion, absorption) de Mie d'Unreal (1/km) pour une turbidité de Preetham."""
    tau_r = UE_RAYLEIGH_GREEN_PER_KM * UE_RAYLEIGH_HEIGHT_KM
    scattering = max(UE_MIE_SCATTERING_PER_KM, (turbidity - 1.0) * tau_r / UE_MIE_HEIGHT_KM)
    return scattering, scattering * UE_MIE_ABSORPTION_PER_KM / UE_MIE_SCATTERING_PER_KM


def fog_reference_height_m(manifest: dict) -> float:
    sea = manifest["water"].get("seaLevelM")
    if sea is None:
        sea = manifest["terrain"].get("seaLevelM")
    return float(sea) if sea is not None else float(manifest["terrain"]["minHeightM"])


def plan(manifest: dict, ctx) -> dict:
    """Réglages d'Unreal de l'éclairage du paquet (positions en cm, angles en degrés)."""
    rig = manifest["lighting"]
    ev100 = float(rig["exposure"]["ev100"])
    n = exposure_norm(ev100)
    sun = rig["sun"]
    d = sun["direction"]
    rays = space.vector((-d[0], -d[1], -d[2]))
    pitch, yaw, roll = space.rotator_from_direction(rays)
    use_kelvin = bool(ctx.opt("eclairage/temperature_couleur"))
    sky = rig["sky"]
    sky_mode = ctx.opt("ciel/mode")
    if sky_mode == "auto":
        sky_mode = "atmosphere" if sky["model"] == "physical" else "degrade"
    mie_scattering, mie_absorption = mie_from_turbidity(float(sky["turbidity"]))
    k = gradient_scale(sky["zenithColor"], sky["horizonColor"], float(sky["illuminanceLux"]))
    el = math.radians(float(sun["elevationDeg"]))
    ground_lux = float(sun["illuminanceLux"]) * max(0.0, math.sin(el)) + float(sky["illuminanceLux"])
    ground_radiance = [c * ground_lux / math.pi for c in sky["groundAlbedo"]]
    fog = rig["fog"]
    fog_mode = ctx.opt("brouillard/mode")
    fog_enabled = bool(fog["enabled"]) and float(fog["density"]) > 0 and fog_mode != "aucun"
    lights = []
    for i, ll in enumerate(rig["localLights"]):
        kind = ll["type"]
        entry = {
            "index": i,
            "type": kind,
            "location": list(space.point(ll["position"])),
            "candela": candela(float(ll["lumens"]), kind, ll.get("spotAngleDeg")),
            "lumens": float(ll["lumens"]),
            "attenuationRadius": float(ll["rangeM"]) * space.CM,
            "color": [float(c) for c in ll["color"]],
            "castShadows": bool(ll["castShadows"]),
            "rotation": [0.0, 0.0, 0.0],
            "outerConeAngle": 0.0,
            "innerConeAngle": 0.0,
        }
        if kind == "spot":
            entry["rotation"] = list(space.rotator_from_direction(space.vector(ll["direction"])))
            half = float(ll["spotAngleDeg"]) / 2
            entry["outerConeAngle"] = half
            entry["innerConeAngle"] = half * 0.9
        lights.append(entry)
    tonemapper = rig["postprocess"]["tonemapper"]
    return {
        "ev100": ev100,
        "exposureNorm": n,
        "camera": {"aperture": APERTURE_F, "iso": ISO, "shutterSpeed": shutter_speed(ev100)},
        "sun": {
            "rotation": [pitch, yaw, roll],
            "forward": list(space.rotator_forward(pitch, yaw)),
            "lux": float(sun["illuminanceLux"]),
            "useTemperature": use_kelvin,
            "kelvin": float(sun["colorTemperatureK"]),
            "color": [1.0, 1.0, 1.0] if use_kelvin else [float(c) for c in sun["color"]],
            "sourceAngleDeg": float(sun["angularDiameterDeg"]),
            "castShadows": bool(sun["castShadows"]),
            "shadowDistance": float(rig["shadows"]["maxDistanceM"]) * space.CM,
            "cascades": int(rig["shadows"]["cascades"]),
        },
        "sky": {
            "mode": sky_mode,
            "model": sky["model"],
            "groundAlbedoSrgb8": srgb8(sky["groundAlbedo"]),
            "mieScatteringScale": mie_scattering,
            "mieAbsorptionScale": mie_absorption,
            "illuminanceLux": float(sky["illuminanceLux"]),
            "gradientScale": k,
            "zenithRadiance": [c * k for c in sky["zenithColor"]],
            "horizonRadiance": [c * k for c in sky["horizonColor"]],
            "groundRadiance": ground_radiance,
        },
        "fog": {
            "enabled": fog_enabled,
            "volumetric": fog_enabled and fog_mode == "volumetrique",
            "density": float(fog["density"]) * 10.0,
            "heightFalloff": max(MIN_FOG_FALLOFF_UE, float(fog["heightFalloff"]) * 10.0),
            "heightCm": fog_reference_height_m(manifest) * space.CM,
            "inscatteringLuminance": [float(c) * k for c in fog["color"]],
            "albedoSrgb8": srgb8(fog["color"]),
        },
        "post": {
            "bloomIntensity": float(rig["postprocess"]["bloomIntensity"]),
            "tonemapper": tonemapper,
            "tonemapperNative": tonemapper == "aces",
        },
        "localLights": lights,
    }
