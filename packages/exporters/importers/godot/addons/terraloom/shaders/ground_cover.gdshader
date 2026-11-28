// Couvert de sol 3D (lot 3B) : herbes, fougères, mousse, brindilles posées par TerraloomGroundCover.
//
//  - normales du maillage (en dôme, tournées vers le haut) gardées sur LES DEUX faces : Godot
//    retourne la normale d'une face arrière avant le code du fragment, on l'annule ; des cartes
//    croisées s'éclairent alors comme un volume, sans cassure d'ombre entre elles ;
//  - découpe alpha à bord net quelle que soit la distance (alpha « affûté » par sa dérivée) ;
//  - rétroéclairage (BACKLIGHT) = albédo × `translucency` du MaterialDef ;
//  - vent : flexion croissante avec la hauteur (au carré), phase par individu et par position ;
//  - teinte : variation douce par zone (bruit monde) et par individu (INSTANCE_CUSTOM.g) ;
//  - distance : chaque individu a un rang r (INSTANCE_CUSTOM.r) ; au-delà de `dense_m`, seuls les
//    individus de rang inférieur à la fraction gardée restent, et ils rétrécissent avant de
//    disparaître : pas d'apparition brutale ; tout a disparu au rayon `radius_m`.
shader_type spatial;
render_mode cull_disabled, depth_draw_opaque, diffuse_burley, specular_schlick_ggx;

uniform sampler2D albedo_texture : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D orm_texture : hint_default_white, filter_linear_mipmap, repeat_enable;
uniform bool has_albedo = false;
uniform bool has_orm = false;
uniform vec3 fallback_color : source_color = vec3(0.2, 0.3, 0.1);
uniform float roughness = 0.8;
uniform bool alpha_mask = true;
uniform float alpha_cutoff = 0.5;
uniform float translucency = 0.0;
uniform float tint_strength = 1.0;

// vent (m) : amplitude au sommet du maillage, hauteur de référence du maillage (m)
uniform float wind_strength = 0.0;
uniform float bend_height = 0.4;
uniform vec2 wind_direction = vec2(0.8, 0.6);
uniform float wind_speed = 1.3;

// distance (m)
uniform float dense_m = 25.0;
uniform float radius_m = 72.0;
uniform float far_fraction = 0.25;

varying float v_rand;
varying float v_zone;

float hash12(vec2 p) {
	vec3 p3 = fract(vec3(p.xyx) * 0.1031);
	p3 += dot(p3, p3.yzx + 33.33);
	return fract((p3.x + p3.y) * p3.z);
}

float value_noise(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	vec2 u = f * f * (3.0 - 2.0 * f);
	return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}

void vertex() {
	vec3 origin = MODEL_MATRIX[3].xyz;
	float dist = length(origin - CAMERA_POSITION_WORLD);
	float rank = INSTANCE_CUSTOM.r;
	// fraction gardée : 1 jusqu'à dense_m, puis décroissance vers far_fraction au rayon
	float t = clamp((dist - dense_m) / max(radius_m - dense_m, 1.0), 0.0, 1.0);
	float keep = mix(1.0, far_fraction, t);
	float shrink = smoothstep(keep, keep - 0.08, rank) * (1.0 - smoothstep(radius_m - 8.0, radius_m, dist));
	VERTEX *= shrink;

	float h = clamp(VERTEX.y / max(bend_height, 0.01), 0.0, 1.5);
	float phase = INSTANCE_CUSTOM.b * 6.2831 + dot(origin.xz, vec2(0.21, 0.17));
	float gust = 0.6 + 0.4 * sin(TIME * 0.37 + origin.x * 0.031 + origin.z * 0.027);
	float sway = (sin(TIME * wind_speed + phase) * 0.7 + sin(TIME * wind_speed * 2.3 + phase * 1.7) * 0.3) * gust;
	vec3 dir_world = vec3(wind_direction.x, 0.0, wind_direction.y);
	// direction du vent ramenée dans l'espace de l'individu : déplacement monde = wind_strength × …
	vec3 dir_local = inverse(mat3(MODEL_MATRIX)) * dir_world;
	VERTEX += dir_local * (wind_strength * sway * h * h);

	v_rand = INSTANCE_CUSTOM.g;
	v_zone = value_noise(origin.xz * 0.045) * 0.65 + value_noise(origin.xz * 0.19) * 0.35;
}

void fragment() {
	// normale en dôme sur les deux faces (annule le retournement des faces arrière)
	NORMAL = FRONT_FACING ? NORMAL : -NORMAL;
	vec4 tex = has_albedo ? texture(albedo_texture, UV) : vec4(fallback_color, 1.0);
	vec3 albedo = tex.rgb;
	// teinte : zones un peu plus jaunes ou plus fraîches, individus plus ou moins clairs
	vec3 warm = vec3(1.07, 1.03, 0.86);
	vec3 cool = vec3(0.9, 1.0, 0.94);
	vec3 zone = mix(cool, warm, v_zone);
	albedo *= mix(vec3(1.0), zone * (0.9 + 0.2 * v_rand), tint_strength);
	ALBEDO = albedo;
	if (has_orm) {
		vec3 orm = texture(orm_texture, UV).rgb;
		AO = orm.r;
		AO_LIGHT_AFFECT = 0.5;
		// plancher de rugosité : des brins mats, sans reflet rasant blanc face au soleil bas
		ROUGHNESS = max(orm.g, 0.65);
	} else {
		ROUGHNESS = max(roughness, 0.65);
	}
	METALLIC = 0.0;
	SPECULAR = 0.12;
	BACKLIGHT = albedo * translucency;
	if (alpha_mask && has_albedo) {
		// alpha affûté : bord net et couverture stable sur toute la chaîne de mipmaps
		float a = (tex.a - alpha_cutoff) / max(fwidth(tex.a), 1e-4) + 0.5;
		ALPHA = clamp(a, 0.0, 1.0);
		ALPHA_SCISSOR_THRESHOLD = 0.5;
	}
}
