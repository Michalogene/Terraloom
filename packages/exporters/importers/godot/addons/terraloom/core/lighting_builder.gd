@tool
extends RefCounted
## `LightingRig` (unités physiques) -> soleil, ciel, brouillard, exposition et lumières locales.
##
## Deux modes, selon `rendering/lights_and_shadows/use_physical_light_units` (option
## eclairage/unites_physiques : auto, oui, non) :
##  - physique : lux, lumens et kelvins recopiés ; exposition par `CameraAttributesPhysical`
##    (ouverture f/4, ISO 100, vitesse telle que log2(N² / t) = EV100) ;
##  - classique (défaut de Godot) : l'exposition est « cuite » dans les énergies. Avec la
##    normalisation standard N = 1 / (1,2 · 2^EV100), un éclairement E (lux) sur une surface
##    lambertienne donne une valeur de pixel N · E / π : c'est l'énergie Godot du soleil (le
##    rendu de Godot compense le 1/π de Lambert). Les lumières locales suivent la même règle
##    avec leur intensité I (cd) : énergie = N · I / π.
## Les couleurs du contrat sont LINÉAIRES ; `light_color` et les couleurs de ciel de Godot sont
## sRGB (linéarisées par le moteur) : conversion explicite.
##
## Qualité (option rendu/qualite) : « bas » sans effet d'écran ; « moyen » occlusion ambiante (SSAO) ;
## « eleve » SSAO et illumination indirecte d'écran (SSIL). Ces effets n'existent qu'en Forward+.
## Brouillard (option brouillard/mode, « auto » par défaut) : brume exponentielle à perspective
## aérienne (le lointain prend la couleur du ciel) ; une nappe au ras du sol (hauteur d'échelle de
## moins de 300 m) est rendue en plus par un FogVolume à décroissance d'altitude, la brume exponentielle
## étant alors bornée à celle de l'air au-dessus de la nappe (visibilité de 20 km au moins).
## Rebond du sol (option eclairage/rebond_sol) : le ciel physique de Godot ne fait rayonner sa
## demi-sphère basse qu'à hauteur de l'horizon × couleur du sol, bien moins qu'un sol ensoleillé
## (ρ · E / π). Une lumière directionnelle sans ombre, dirigée vers le haut, rend cet éclairement
## ρ · E aux surfaces tournées vers le bas (dessous des houppiers, des branches) ; E = éclairement
## horizontal total (soleil + ciel), ρ = albédo du sol du paquet.

const Materials = preload("materials.gd")

var ctx
var physical := false
## Normalisation d'exposition N (valeur de pixel par nit).
var exposure_norm := 1.0
var ev100 := 0.0

## Hauteur d'échelle (m) en deçà de laquelle le brouillard est une nappe au ras du sol.
const GROUND_FOG_MAX_SCALE_M := 300.0
## Extinction de l'air au-dessus d'une nappe (1/m) : visibilité de 20 km (Koschmieder).
const HAZE_ABOVE_LAYER := 3.912 / 20000.0
const AERIAL_PERSPECTIVE := 0.8
const RAYLEIGH_COLOR := Color(0.22, 0.38, 0.66)
const FOG_SUN_SCATTER := 0.15


## Rendu Forward+ (seul à proposer SSAO, SSIL et le brouillard volumétrique).
static func forward_plus() -> bool:
	return String(ProjectSettings.get_setting("rendering/renderer/rendering_method", "forward_plus")) == "forward_plus"


func quality() -> String:
	return String(ctx.opt("rendu/qualite"))


## Mode de brouillard effectif : « auto » choisit selon la nappe et le rendu.
func fog_mode() -> String:
	var mode := String(ctx.opt("brouillard/mode"))
	if mode != "auto":
		return mode
	return "exponentiel"


## Nappe au ras du sol rendue en volume (mode auto, qualité moyenne ou élevée, Forward+).
func ground_fog_layer(rig: Dictionary) -> bool:
	var fog: Dictionary = rig.fog
	if String(ctx.opt("brouillard/mode")) != "auto" or quality() == "bas" or not forward_plus():
		return false
	var falloff := float(fog.heightFalloff)
	return bool(fog.enabled) and float(fog.density) > 0.0 and falloff > 0.0 and 1.0 / falloff < GROUND_FOG_MAX_SCALE_M


func _init(p_ctx) -> void:
	ctx = p_ctx
	var mode := String(ctx.opt("eclairage/unites_physiques"))
	physical = mode == "oui" or (mode == "auto" and bool(ProjectSettings.get_setting("rendering/lights_and_shadows/use_physical_light_units", false)))


static func luminance(c: Array) -> float:
	return 0.2126 * float(c[0]) + 0.7152 * float(c[1]) + 0.0722 * float(c[2])


static func vec3(a: Array) -> Vector3:
	return Vector3(float(a[0]), float(a[1]), float(a[2]))


## Base dont l'axe −Z (avant des lumières Godot) pointe vers `forward`.
static func basis_facing(forward: Vector3) -> Basis:
	var f := forward.normalized()
	var up := Vector3.UP if absf(f.y) < 0.999 else Vector3.FORWARD
	return Basis.looking_at(f, up)


func build(manifest: Dictionary) -> Node3D:
	var rig: Dictionary = manifest.lighting
	ev100 = float(rig.exposure.ev100)
	exposure_norm = 1.0 / (1.2 * pow(2.0, ev100))
	var root := Node3D.new()
	root.name = "Lighting"
	root.add_child(_sun(rig, manifest))
	if bool(ctx.opt("eclairage/rebond_sol")):
		var bounce := _ground_bounce(rig)
		if bounce != null:
			root.add_child(bounce)
	var env_node := WorldEnvironment.new()
	env_node.name = "Environment"
	env_node.environment = _environment(rig, manifest)
	if physical:
		env_node.camera_attributes = _camera_attributes()
	root.add_child(env_node)
	var fog_volume := _fog_volume(rig, manifest)
	if fog_volume != null:
		root.add_child(fog_volume)
	var locals := Node3D.new()
	locals.name = "LocalLights"
	root.add_child(locals)
	for i in rig.localLights.size():
		locals.add_child(_local_light(rig.localLights[i], i))
	root.set_meta("terraloom_lighting", {
		"physical_light_units": physical,
		"ev100": ev100,
		"exposure_normalization": exposure_norm,
		"time": rig.time,
	})
	return root


func _sun(rig: Dictionary, manifest: Dictionary) -> DirectionalLight3D:
	var s: Dictionary = rig.sun
	var sun := DirectionalLight3D.new()
	sun.name = "Sun"
	var to_sun := vec3(s.direction).normalized()
	# Les rayons voyagent du soleil vers le sol : l'avant (−Z) de la lumière vaut −direction.
	sun.transform = Transform3D(basis_facing(-to_sun), Vector3(0.0, float(manifest.world.maxY) + 10.0, 0.0))
	var lux := float(s.illuminanceLux)
	if physical:
		sun.light_intensity_lux = lux
		sun.light_temperature = float(s.colorTemperatureK)
		sun.light_color = Color.WHITE
		sun.light_energy = 1.0
	else:
		sun.light_color = Materials.srgb_color(s.color)
		sun.light_energy = exposure_norm * lux / PI
	if bool(ctx.opt("eclairage/ombres_douces")):
		sun.light_angular_distance = float(s.angularDiameterDeg)
	sun.shadow_enabled = bool(s.castShadows) and lux > 0.0
	sun.directional_shadow_max_distance = float(rig.shadows.maxDistanceM)
	match int(rig.shadows.cascades):
		1:
			sun.directional_shadow_mode = DirectionalLight3D.SHADOW_ORTHOGONAL
		2:
			sun.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_2_SPLITS
		_:
			sun.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_4_SPLITS
	sun.set_meta("terraloom_sun", {"azimuthDeg": s.get("azimuthDeg"), "elevationDeg": s.get("elevationDeg"), "illuminanceLux": lux, "colorTemperatureK": s.colorTemperatureK})
	return sun


## Éclairement horizontal total (lux) : soleil projeté sur l'horizontale, plus le ciel.
static func horizontal_illuminance(rig: Dictionary) -> float:
	var up := maxf(0.0, vec3(rig.sun.direction).normalized().y)
	return float(rig.sun.illuminanceLux) * up + float(rig.sky.illuminanceLux)


func _ground_bounce(rig: Dictionary) -> DirectionalLight3D:
	var e := horizontal_illuminance(rig)
	if e <= 0.0:
		return null
	var light := DirectionalLight3D.new()
	light.name = "GroundBounce"
	# L'avant (−Z) de la lumière pointe vers le haut : elle éclaire les faces tournées vers le bas.
	light.transform = Transform3D(basis_facing(Vector3.UP), Vector3.ZERO)
	var albedo: Array = rig.sky.groundAlbedo
	light.light_color = Materials.srgb_color(albedo)
	if physical:
		light.light_intensity_lux = e
		light.light_temperature = 6500.0
		light.light_energy = 1.0
	else:
		light.light_energy = exposure_norm * e / PI
	light.shadow_enabled = false
	light.light_specular = 0.0
	light.sky_mode = DirectionalLight3D.SKY_MODE_LIGHT_ONLY
	light.set_meta("terraloom_bounce", {"illuminanceLux": e, "albedo": albedo})
	return light


func _environment(rig: Dictionary, manifest: Dictionary) -> Environment:
	var env := Environment.new()
	env.resource_name = "terraloom.environment"
	env.background_mode = Environment.BG_SKY
	var sky_def: Dictionary = rig.sky
	var sky := Sky.new()
	# Étalonnage : l'éclairement que le ciel rendu apporte à un sol horizontal, ∫ L cos θ dω,
	# doit valoir `sky.illuminanceLux` (en valeur de pixel : N × lux). Les deux ciels de Godot
	# sont intégrés numériquement d'après leur shader (le disque solaire est exclu : le soleil
	# est compté à part, par la DirectionalLight3D).
	var sky_lux := float(sky_def.illuminanceLux)
	var to_sun := vec3(rig.sun.direction).normalized()
	var sun_energy_seen := _sky_light_energy(rig)
	var use_physical := String(sky_def.model) == "physical"
	var physical_mat: PhysicalSkyMaterial = null
	var flux := 0.0
	if use_physical:
		physical_mat = PhysicalSkyMaterial.new()
		# Couleur de Rayleigh d'un ciel clair, plus saturée que le défaut de Godot (0,3 ; 0,405 ; 0,6),
		# qui rend un ciel gris-ardoise sous AgX. L'étalonnage ci-dessous intègre cette couleur.
		physical_mat.rayleigh_color = RAYLEIGH_COLOR
		physical_mat.turbidity = float(sky_def.turbidity)
		physical_mat.ground_color = Materials.srgb_color(sky_def.groundAlbedo)
		flux = physical_sky_flux(physical_mat, to_sun, sun_energy_seen)
		if flux < 1e-9:
			# Soleil sous l'horizon : le ciel physique de Godot serait noir ; dégradé du contrat.
			ctx.warn("lighting.sky_fallback", "ciel physique sans soleil au-dessus de l'horizon : dégradé de repli utilisé")
			use_physical = false
	if use_physical:
		_apply_sky_scale(env, physical_mat, _sky_scale(sky_lux, flux))
		sky.sky_material = physical_mat
	else:
		var mat := ProceduralSkyMaterial.new()
		mat.sky_top_color = Materials.srgb_color(sky_def.zenithColor)
		mat.sky_horizon_color = Materials.srgb_color(sky_def.horizonColor)
		mat.ground_horizon_color = Materials.srgb_color(sky_def.horizonColor)
		var ga: Array = sky_def.groundAlbedo
		var hz: Array = sky_def.horizonColor
		mat.ground_bottom_color = Materials.srgb_color([float(ga[0]) * float(hz[0]), float(ga[1]) * float(hz[1]), float(ga[2]) * float(hz[2])])
		_apply_sky_scale(env, mat, _sky_scale(sky_lux, gradient_sky_flux(mat)))
		sky.sky_material = mat
	env.sky = sky
	env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY
	env.reflected_light_source = Environment.REFLECTION_SOURCE_SKY
	match String(rig.postprocess.tonemapper):
		"aces":
			env.tonemap_mode = Environment.TONE_MAPPER_ACES
		"agx":
			env.tonemap_mode = Environment.TONE_MAPPER_AGX
		_:
			# « neutral » (Khronos PBR Neutral) n'existe pas dans Godot : Filmic, le plus proche.
			env.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	var bloom := float(rig.postprocess.bloomIntensity)
	env.glow_enabled = bloom > 0.0
	env.glow_intensity = bloom
	env.glow_bloom = 0.0
	env.glow_hdr_threshold = 1.0
	_screen_effects(env)
	var fog: Dictionary = rig.fog
	var mode := fog_mode()
	var density := float(fog.density)
	var layer := ground_fog_layer(rig)
	if bool(fog.enabled) and density > 0.0:
		if mode == "exponentiel":
			if layer:
				density = minf(density, HAZE_ABOVE_LAYER)
			env.fog_enabled = true
			env.fog_mode = Environment.FOG_MODE_EXPONENTIAL
			env.fog_light_color = Materials.srgb_color(fog.color)
			# Couleur de brouillard non éclairée, en valeur d'affichage dans les deux modes : Godot
			# ne lui applique pas la normalisation d'exposition de la caméra.
			env.fog_light_energy = 1.0
			env.fog_density = density
			env.fog_sky_affect = clampf(1.0 - exp(-density * float(manifest.world.sizeM)), 0.0, 1.0)
			# Brume réaliste : le lointain prend la couleur du ciel et s'éclaircit vers le soleil.
			var realistic := String(ctx.opt("brouillard/mode")) == "auto" and quality() != "bas"
			env.fog_sun_scatter = FOG_SUN_SCATTER if realistic else 0.0
			env.fog_aerial_perspective = AERIAL_PERSPECTIVE if realistic else 0.0
			env.fog_height_density = 0.0
			if layer:
				env.volumetric_fog_enabled = true
				env.volumetric_fog_density = 0.0
				env.volumetric_fog_albedo = Materials.srgb_color(fog.color)
				env.volumetric_fog_length = maxf(float(ctx.opt("brouillard/longueur_volumetrique_m")), 1.0)
		elif mode == "volumetrique":
			env.volumetric_fog_enabled = true
			env.volumetric_fog_density = 0.0 if float(fog.heightFalloff) > 0.0 else density
			env.volumetric_fog_albedo = Materials.srgb_color(fog.color)
			env.volumetric_fog_length = maxf(float(ctx.opt("brouillard/longueur_volumetrique_m")), 1.0)
	return env


## Énergie du soleil vue par le shader de ciel (LIGHT0_ENERGY). Godot (servers/rendering/
## renderer_rd/environment/sky.cpp) y met l'énergie de la lumière, multipliée en mode physique
## par son intensité (lux) et par la normalisation d'exposition de la caméra : N × lux.
func _sky_light_energy(rig: Dictionary) -> float:
	var lux := float(rig.sun.illuminanceLux)
	return exposure_norm * lux if physical else exposure_norm * lux / PI


## Facteur du ciel pour qu'il apporte `sky_lux` au sol : valeur de pixel (N × lux) en mode
## classique ; luminance en nits en mode physique, où Godot multiplie le ciel par
## background_intensity puis par la normalisation d'exposition.
func _sky_scale(sky_lux: float, flux: float) -> float:
	if flux <= 1e-12:
		return 0.0
	return (sky_lux if physical else exposure_norm * sky_lux) / flux


## Mode physique : le facteur passe par background_intensity (nits), matériau à 1 ; mode
## classique : multiplicateur d'énergie du matériau de ciel.
func _apply_sky_scale(env: Environment, mat: Material, scale: float) -> void:
	var material_scale := 1.0 if physical else scale
	if physical:
		env.background_intensity = scale
	if mat is PhysicalSkyMaterial:
		(mat as PhysicalSkyMaterial).energy_multiplier = material_scale
	elif mat is ProceduralSkyMaterial:
		(mat as ProceduralSkyMaterial).sky_energy_multiplier = material_scale
		(mat as ProceduralSkyMaterial).ground_energy_multiplier = material_scale


static func _rec709(c: Vector3) -> float:
	return 0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z


static func _pow3(v: Vector3, e: float) -> Vector3:
	return Vector3(pow(maxf(v.x, 0.0), e), pow(maxf(v.y, 0.0), e), pow(maxf(v.z, 0.0), e))


static func _lin(c: Color) -> Vector3:
	var l := c.srgb_to_linear()
	return Vector3(l.r, l.g, l.b)


## ∫ Y(ω) cos θ dω sur l'hémisphère supérieur du ciel physique de Godot (shader de
## PhysicalSkyMaterial, Godot 4.x, sans disque solaire), pour `energy_multiplier` = 1.
static func physical_sky_flux(mat: PhysicalSkyMaterial, to_sun: Vector3, light_energy: float) -> float:
	var up := Vector3.UP
	var zenith_angle := clampf(up.dot(to_sun), -1.0, 1.0)
	var sun_energy := maxf(0.0, 0.757 * zenith_angle) * light_energy
	if sun_energy <= 0.0:
		return 0.0
	var sun_fade := 1.0 - clampf(1.0 - exp(to_sun.y), 0.0, 1.0)
	var rayleigh_coefficient := mat.rayleigh_coefficient - (1.0 - sun_fade)
	var rayleigh_beta := _lin(mat.rayleigh_color) * (rayleigh_coefficient * 0.0001)
	var mie_beta := _lin(mat.mie_color) * (mat.turbidity * mat.mie_coefficient * 0.000434)
	var g := mat.mie_eccentricity
	var gamma := 1.0 / (1.2 + 1.2 * sun_fade)
	var horizon_mix := clampf(pow(1.0 - zenith_angle, 5.0), 0.0, 1.0)
	const NT := 48
	const NP := 96
	var dt := (PI * 0.5) / NT
	var dp := TAU / NP
	var total := 0.0
	for it in NT:
		var theta := (it + 0.5) * dt
		var ct := cos(theta)
		var st := sin(theta)
		var optical_mass := 1.0 / (ct + 0.15 * pow(3.885 + 54.5 * ct, -1.253))
		var extinction := Vector3(
			exp(-(rayleigh_beta.x * 8.4e3 + mie_beta.x * 1.25e3) * optical_mass),
			exp(-(rayleigh_beta.y * 8.4e3 + mie_beta.y * 1.25e3) * optical_mass),
			exp(-(rayleigh_beta.z * 8.4e3 + mie_beta.z * 1.25e3) * optical_mass))
		var ground := smoothstep(-0.1, 0.1, ct)
		var ring := 0.0
		for ip in NP:
			var phi := (ip + 0.5) * dp
			var eye := Vector3(st * cos(phi), ct, st * sin(phi))
			var cos_theta := eye.dot(to_sun)
			var rayleigh_phase := (3.0 / (16.0 * PI)) * (1.0 + pow(cos_theta * 0.5 + 0.5, 2.0))
			var mie_phase := 0.0795774715459 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * cos_theta, 1.5)
			var ratio := (rayleigh_beta * rayleigh_phase + mie_beta * mie_phase) / (rayleigh_beta + mie_beta)
			var lin := _pow3(ratio * sun_energy * (Vector3.ONE - extinction), 1.5)
			lin *= Vector3.ONE.lerp(_pow3(ratio * sun_energy * extinction, 0.5), horizon_mix)
			lin *= _lin(mat.ground_color).lerp(Vector3.ONE, ground)
			ring += _rec709(_pow3(lin, gamma))
		total += ring * dp * ct * st * dt
	return total


## ∫ Y(ω) cos θ dω sur l'hémisphère supérieur du dégradé de ProceduralSkyMaterial (multiplicateur 1).
static func gradient_sky_flux(mat: ProceduralSkyMaterial) -> float:
	var top := _lin(mat.sky_top_color)
	var horizon := _lin(mat.sky_horizon_color)
	var inv_curve := 1.0 / maxf(mat.sky_curve, 1e-4)
	const NT := 256
	var dt := (PI * 0.5) / NT
	var total := 0.0
	for it in NT:
		var theta := (it + 0.5) * dt
		var v := cos(theta)
		var c := top.lerp(horizon, clampf(pow(1.0 - v, inv_curve), 0.0, 1.0))
		total += _rec709(c) * v * sin(theta) * dt
	return total * TAU


## Brouillard volumétrique à décroissance d'altitude : FogVolume couvrant la carte, base à
## l'altitude de référence (niveau de la mer, sinon le point le plus bas du terrain).
func _fog_volume(rig: Dictionary, manifest: Dictionary) -> FogVolume:
	var fog: Dictionary = rig.fog
	var wanted := fog_mode() == "volumetrique" or ground_fog_layer(rig)
	if not wanted or not bool(fog.enabled) or float(fog.density) <= 0.0 or float(fog.heightFalloff) <= 0.0:
		return null
	var base_y := float(manifest.terrain.minHeightM)
	if manifest.terrain.seaLevelM != null:
		base_y = float(manifest.terrain.seaLevelM)
	var height := maxf(float(manifest.world.maxY) - base_y, 1.0) + 5.0 / float(fog.heightFalloff)
	var vol := FogVolume.new()
	vol.name = "HeightFog"
	vol.shape = RenderingServer.FOG_VOLUME_SHAPE_BOX
	vol.size = Vector3(float(manifest.world.sizeM), height, float(manifest.world.sizeM))
	vol.position = Vector3(0.0, base_y + height * 0.5, 0.0)
	var mat := FogMaterial.new()
	mat.density = float(fog.density)
	mat.albedo = Materials.srgb_color(fog.color)
	mat.height_falloff = float(fog.heightFalloff)
	vol.material = mat
	return vol


## Effets d'écran selon la qualité : occlusion ambiante (SSAO) et illumination indirecte (SSIL),
## réglés pour l'extérieur (rayon de l'ordre du mètre, contact des troncs et des touffes avec le sol).
func _screen_effects(env: Environment) -> void:
	var q := quality()
	env.ssao_enabled = q != "bas"
	env.ssao_radius = 1.5
	env.ssao_intensity = 1.6
	env.ssao_power = 1.5
	env.ssao_detail = 0.5
	env.ssao_light_affect = 0.1
	env.ssil_enabled = q == "eleve"
	env.ssil_radius = 4.0
	env.ssil_intensity = 0.8
	env.sdfgi_enabled = false


func _camera_attributes() -> CameraAttributesPhysical:
	var attrs := CameraAttributesPhysical.new()
	attrs.resource_name = "terraloom.exposure"
	attrs.exposure_aperture = 4.0
	attrs.exposure_sensitivity = 100.0
	# EV100 = log2(N² / t) avec t = 1 / vitesse.
	attrs.exposure_shutter_speed = pow(2.0, ev100) / 16.0
	attrs.auto_exposure_enabled = false
	return attrs


func _local_light(l: Dictionary, index: int) -> Light3D:
	var lumens := float(l.lumens)
	var intensity := lumens / (4.0 * PI)
	var light: Light3D
	if String(l.type) == "spot":
		var spot := SpotLight3D.new()
		var half := clampf(float(l.spotAngleDeg) * 0.5, 0.5, 89.5)
		spot.spot_angle = half
		spot.spot_range = float(l.rangeM)
		# Flux concentré dans le cône : I = Φ / (2π (1 − cos θ/2)).
		intensity = lumens / (2.0 * PI * (1.0 - cos(deg_to_rad(half))))
		spot.transform = Transform3D(basis_facing(vec3(l.direction)), vec3(l.position))
		light = spot
	else:
		var omni := OmniLight3D.new()
		omni.omni_range = float(l.rangeM)
		omni.position = vec3(l.position)
		light = omni
	light.name = "%s_%d" % [String(l.type), index]
	light.light_color = Materials.srgb_color(l.color)
	if physical:
		# Godot convertit les lumens comme une source isotrope (I = Φ / 4π) : on lui donne le
		# flux isotrope équivalent à l'intensité voulue.
		light.light_intensity_lumens = intensity * 4.0 * PI
		light.light_temperature = 6500.0
	else:
		light.light_energy = exposure_norm * intensity / PI
	light.shadow_enabled = bool(l.castShadows)
	light.set_meta("terraloom_light", {"lumens": lumens, "intensity_cd": intensity})
	return light
