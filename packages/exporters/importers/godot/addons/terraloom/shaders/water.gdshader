// Eau Terraloom (mer, lacs, rivières) : eau naturelle, sombre et calme.
//
// Couleur d'eau profonde vert-brun foncé (absorption d'une eau douce chargée), berges d'un ruban
// plus claires et plus transparentes (eau peu profonde qui laisse voir le lit), UV.x en travers,
// en mètres, de 0 à `ribbon_width_m`. Rides fines et lentes, normale perturbée en espace monde puis
// rendue en espace vue.
//
// Reflets maîtrisés : sous un ciel de couchant, une surface quasi miroir renvoie le ciel en blanc
// brûlé dès que la vue est rasante, surtout face au soleil. Le Fresnel de Godot vaut F0 = 0,16 × SPECULAR²
// et sa part rasante (reflets du ciel ET soleil direct) est bornée par min(50 × F0, 1) : SPECULAR = 0,12
// (F0 ≈ 0,0023) la ramène à ~0,12, et une rugosité de 0,15 étale le reflet du soleil au lieu d'en faire
// une traînée saturée. L'eau garde ainsi sa couleur jusqu'à l'horizon.
shader_type spatial;
render_mode blend_mix, depth_draw_always, cull_back, diffuse_burley, specular_schlick_ggx;

uniform vec3 water_color : source_color = vec3(0.075, 0.095, 0.06);
uniform vec3 shallow_color : source_color = vec3(0.17, 0.16, 0.1);
uniform float base_alpha = 0.88;
uniform float ripple_strength = 0.18;
uniform float water_roughness = 0.15;
uniform float water_specular = 0.12;
// Largeur du ruban (m) pour ses berges peu profondes ; 0 : pas de berge (lacs, mer).
uniform float ribbon_width_m = 0.0;
uniform float bank_m = 0.6;

varying vec3 world_position;

void vertex() {
	world_position = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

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

float ripples(vec2 p, float t) {
	return value_noise(p * 0.9 + vec2(t * 0.25, t * 0.15)) * 0.6 + value_noise(p * 2.3 - vec2(t * 0.35, -t * 0.28)) * 0.4;
}

void fragment() {
	vec2 p = world_position.xz;
	float t = TIME;
	float e = 0.08;
	float h0 = ripples(p, t);
	float hx = ripples(p + vec2(e, 0.0), t);
	float hz = ripples(p + vec2(0.0, e), t);
	vec3 n_world = normalize(vec3(-(hx - h0) / e * ripple_strength, 1.0, -(hz - h0) / e * ripple_strength));
	NORMAL = normalize((VIEW_MATRIX * vec4(n_world, 0.0)).xyz);
	float facing = clamp(dot(NORMAL, VIEW), 0.0, 1.0);
	// Plus opaque vers l'horizon (le fond ne se voit plus), sans jamais éclaircir la couleur.
	float grazing = pow(1.0 - facing, 3.0);
	vec3 albedo = water_color;
	float alpha = mix(base_alpha, 0.96, grazing);
	if (ribbon_width_m > 0.0) {
		float edge = min(UV.x, ribbon_width_m - UV.x);
		float shallow = 1.0 - smoothstep(0.0, bank_m, edge);
		albedo = mix(albedo, shallow_color, shallow * 0.7);
		alpha = mix(alpha, 0.7, shallow * (1.0 - grazing));
	}
	ALBEDO = albedo;
	ALPHA = alpha;
	ROUGHNESS = water_roughness;
	METALLIC = 0.0;
	SPECULAR = water_specular;
}
