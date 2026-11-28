// Eau Terraloom (mer, lacs, rivières) : eau naturelle, sombre et calme.
//
// Couleur d'eau profonde vert-brun foncé (absorption d'une eau douce chargée), berges d'un ruban
// plus claires et plus transparentes (eau peu profonde qui laisse voir le lit), UV.x en travers,
// en mètres, de 0 à `ribbon_width_m`. Rides fines et lentes, normale perturbée en espace monde puis
// rendue en espace vue.
//
// Reflets (lot 3A) : le Fresnel de Godot vaut F0 = 0,16 × SPECULAR² et sa part rasante (reflets du ciel
// ET soleil direct) est bornée par min(50 × F0, 1). Au lot 2B, SPECULAR = 0,12 (F0 ≈ 0,0023, rasant ~0,12)
// évitait le miroir blanc du couchant mais éteignait le ciel. SPECULAR = 0,25 (F0 = 0,01, rasant ~0,5,
// l'eau réelle vaut 0,02) rend un vrai reflet de ciel en vue rasante sans jamais le recopier en entier ;
// une rugosité de 0,12 étale le reflet du soleil.
//
// Rides sans motif : quatre octaves de bruit, chacune tournée (~37°) et à une fréquence non
// commensurable avec les autres, dérivant chacune dans sa direction ; leur force varie par grandes
// plaques (~25 m, risées et zones calmes) et décroît quand un pixel couvre plus qu'une ride (sinon le
// sous-échantillonnage dessine des bandes régulières au loin).
//
// Absorption (lot 3A) : l'opacité dépend de l'épaisseur d'eau traversée par le regard, lue dans la
// profondeur de la scène (loi de Beer, profondeur de clarté `clarity_m`) : le lit ne se voit qu'au
// bord, une eau profonde est opaque. Sans profondeur lisible (rendu Compatibility), opacité fixe.
shader_type spatial;
render_mode blend_mix, depth_draw_always, cull_back, diffuse_burley, specular_schlick_ggx;

uniform vec3 water_color : source_color = vec3(0.075, 0.095, 0.06);
uniform vec3 shallow_color : source_color = vec3(0.17, 0.16, 0.1);
uniform float base_alpha = 0.88;
uniform float ripple_strength = 0.16;
uniform float water_roughness = 0.12;
uniform float water_specular = 0.25;
// Largeur du ruban (m) pour ses berges peu profondes ; 0 : pas de berge (lacs, mer).
uniform float ribbon_width_m = 0.0;
uniform float bank_m = 0.6;
// Épaisseur d'eau (m) qui laisse passer 1/e de la lumière du fond.
uniform float clarity_m = 1.2;
uniform sampler2D depth_texture : hint_depth_texture, filter_nearest;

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
	const mat2 R = mat2(vec2(0.8, 0.6), vec2(-0.6, 0.8));
	float h = 0.0;
	float amp = 0.5;
	float freq = 0.55;
	vec2 q = p;
	for (int i = 0; i < 4; i++) {
		q = R * q + vec2(7.31, -3.17);
		float fi = float(i);
		h += amp * value_noise(q * freq + vec2(t * (0.21 + 0.07 * fi), -t * (0.13 + 0.05 * fi)));
		amp *= 0.5;
		freq *= 2.137;
	}
	return h;
}

void fragment() {
	vec2 p = world_position.xz;
	float t = TIME;
	float e = 0.06;
	float h0 = ripples(p, t);
	float hx = ripples(p + vec2(e, 0.0), t);
	float hz = ripples(p + vec2(0.0, e), t);
	// Risées et zones calmes, puis atténuation selon l'empreinte du pixel (m) au sol.
	float gust = mix(0.3, 1.0, smoothstep(0.25, 0.75, value_noise(p / 25.0 + vec2(t * 0.012, -t * 0.008))));
	float footprint = length(fwidth(p));
	float strength = ripple_strength * gust * clamp(1.0 - footprint * 1.5, 0.12, 1.0);
	vec3 n_world = normalize(vec3(-(hx - h0) / e * strength, 1.0, -(hz - h0) / e * strength));
	NORMAL = normalize((VIEW_MATRIX * vec4(n_world, 0.0)).xyz);
	float facing = clamp(dot(NORMAL, VIEW), 0.0, 1.0);
	// Plus opaque vers l'horizon (le fond ne se voit plus), sans jamais éclaircir la couleur.
	float grazing = pow(1.0 - facing, 3.0);
	vec3 albedo = water_color;
	// Épaisseur d'eau le long du regard : distance du fond moins distance de la surface (espace vue).
	float scene_depth = texture(depth_texture, SCREEN_UV).r;
	vec4 bed = INV_PROJECTION_MATRIX * vec4(SCREEN_UV * 2.0 - 1.0, scene_depth, 1.0);
	float thickness = max(length(bed.xyz / bed.w) - length(VERTEX), 0.0);
	float absorbed = 1.0 - exp(-thickness / clarity_m);
	// Opacité : du bord transparent (0,45) à l'eau profonde (base_alpha → 1), plus opaque en vue rasante.
	float alpha = mix(0.45, 1.0, absorbed) * mix(1.0, base_alpha, 1.0 - absorbed);
	alpha = mix(alpha, max(alpha, 0.96), grazing);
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
