// Terrain Terraloom : mélange de 1 à 8 couches de sol pilotées par les cartes de mélange du
// World Package (terrain/splat_N.png, poids 0..255 par couche, données LINÉAIRES).
//
// UV du maillage = (x + sizeM/2, z + sizeM/2) / sizeM : texel (col, row) de la carte de mélange
// au même endroit que dans les contrats (ligne 0 = bord Nord). Chaque couche se répète tous les
// `tilingM` mètres en coordonnées monde (x, z) ; sans texture, sa couleur de secours linéaire.
shader_type spatial;
render_mode blend_mix, depth_draw_opaque, cull_back, diffuse_burley, specular_schlick_ggx;

uniform sampler2D splat_0 : hint_default_black, filter_linear, repeat_disable;
uniform sampler2D splat_1 : hint_default_black, filter_linear, repeat_disable;
uniform int layer_count = 1;
// Répétition (m) de chaque couche.
uniform float layer_tiling[8];
// Couleur de secours LINÉAIRE (rgb) et rugosité (a).
uniform vec4 layer_fallback[8];
uniform float layer_metallic[8];
// Cartes présentes : x = couleur, y = normale, z = ORM (1.0 ou 0.0).
uniform vec4 layer_maps[8];
uniform bool has_albedo_array = false;
uniform bool has_normal_array = false;
uniform bool has_orm_array = false;
uniform sampler2DArray layer_albedo : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2DArray layer_normal : hint_normal, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2DArray layer_orm : hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;

varying vec3 world_position;

void vertex() {
	world_position = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

void fragment() {
	vec4 w0 = texture(splat_0, UV);
	vec4 w1 = texture(splat_1, UV);
	float w[8] = float[8](w0.r, w0.g, w0.b, w0.a, w1.r, w1.g, w1.b, w1.a);
	float total = 0.0;
	for (int k = 0; k < 8; k++) {
		if (k >= layer_count) {
			w[k] = 0.0;
		}
		total += w[k];
	}
	vec3 albedo = vec3(0.0);
	vec3 normal_ts = vec3(0.0);
	float ao = 0.0;
	float roughness = 0.0;
	float metallic = 0.0;
	if (total <= 0.0001) {
		// Texel sans aucun poids (ne devrait pas arriver : somme 255 par texel) : couche 0.
		w[0] = 1.0;
		total = 1.0;
	}
	for (int k = 0; k < 8; k++) {
		float weight = w[k] / total;
		if (weight <= 0.0) {
			continue;
		}
		vec2 uv = world_position.xz / layer_tiling[k];
		vec3 a = layer_fallback[k].rgb;
		vec3 n = vec3(0.0, 0.0, 1.0);
		vec3 orm = vec3(1.0, layer_fallback[k].a, layer_metallic[k]);
		if (has_albedo_array && layer_maps[k].x > 0.5) {
			a = texture(layer_albedo, vec3(uv, float(k))).rgb;
		}
		if (has_normal_array && layer_maps[k].y > 0.5) {
			vec2 xy = texture(layer_normal, vec3(uv, float(k))).rg * 2.0 - 1.0;
			n = vec3(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
		}
		if (has_orm_array && layer_maps[k].z > 0.5) {
			orm = texture(layer_orm, vec3(uv, float(k))).rgb;
		}
		albedo += a * weight;
		normal_ts += n * weight;
		ao += orm.r * weight;
		roughness += orm.g * weight;
		metallic += orm.b * weight;
	}
	ALBEDO = albedo;
	ROUGHNESS = roughness;
	METALLIC = metallic;
	AO = ao;
	NORMAL_MAP = normalize(normal_ts) * 0.5 + 0.5;
}
