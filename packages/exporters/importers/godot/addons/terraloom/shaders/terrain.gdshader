// Terrain Terraloom : mélange de 1 à 8 couches de sol pilotées par les cartes de mélange du
// World Package (terrain/splat_N.png, poids 0..255 par couche, données LINÉAIRES).
//
// UV du maillage = (x + sizeM/2, z + sizeM/2) / sizeM : texel (col, row) de la carte de mélange
// au même endroit que dans les contrats (ligne 0 = bord Nord). Chaque couche se répète tous les
// `tilingM` mètres en coordonnées monde (x, z) ; sans texture, sa couleur de secours linéaire.
//
// Textures : les QUATRE premières couches peuvent être texturées (baseColor sRGB, normale OpenGL,
// ORM), en textures 2D séparées : 2 cartes de mélange + 12 textures + 1 image de masques = 15
// échantillonneurs, sous la limite de 16 des petits GPU, et des textures 2D s'enregistrent même en
// import sans affichage (un Texture2DArray non). Les couches 4 à 7 gardent leur couleur de secours.
//
// Masques du relief (format 2.2, lot R1) : seule la rive est lue ici (sol mouillé près de l'eau) ;
// les huit canaux sont exposés sur le nœud Terrain pour le mélange des sols du lot R2.
//
// Projection plane monde : U = +X, V = +Z ; le vert d'une normale OpenGL pointe vers le HAUT de
// l'image, soit V décroissant, donc −Z. Base (T, B, N) = (+X, −Z, normale du terrain), directe.
// Anti-répétition sans flou : chaque texture est lue deux fois À LA MÊME ÉCHELLE, la seconde fois
// tournée de ~41° et décalée (sa normale tournée en retour), et un bruit de valeur de période
// ~17 m choisit l'une ou l'autre avec une transition étroite : presque partout une seule lecture,
// donc tout le détail de la texture (un mélange 50/50 de deux lectures décorrélées en efface ~30 %).
// L'albédo varie en plus de ±10 % à grande échelle (~70 m).
//
// Au loin (lot 3A) : une même texture répétée tous les 2 à 3 m dessine, en perspective, des bandes
// régulières (moiré de la répétition). Au-delà de ~20 m, fondu complet à 70 m, la couleur et l'ORM
// sont mêlés à parts égales à une seconde lecture 4,73 fois plus grande, tournée d'une autre façon :
// la période apparente disparaît, et le détail de près reste intact.
//
// Pentes raides (lot 3A) : projection TRIPLANAIRE. Là où la normale du terrain s'écarte de la
// verticale (n.y < 0,9, fondu complet à 0,7, soit ~26° à ~46°), les couches texturées sont aussi
// lues en projection latérale sur les plans YZ et XY (pondérées par |n.x|⁴ et |n.z|⁴), sans quoi
// une falaise étire la texture en bandes verticales. Normales latérales combinées à la normale du
// terrain par la méthode UDN, en espace monde, signe de chaque face compris.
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
uniform float anti_tiling = 1.0;
// 1 : projection triplanaire sur les pentes raides ; 0 : projection plane partout.
uniform float triplanar = 1.0;
// Masques du relief (format 2.2) : rive (canal `bank_channel` de `bank_mask`, grille des sommets du terrain).
// Le sol mouillé d'une rive est plus sombre et moins rugueux (film d'eau) ; 0 : effet coupé.
uniform sampler2D bank_mask : hint_default_black, filter_linear, repeat_disable;
uniform int bank_channel = 3;
uniform float mask_resolution = 2.0;
uniform float wet_banks = 0.0;
uniform sampler2D albedo_0 : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D albedo_1 : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D albedo_2 : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D albedo_3 : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D normal_0 : hint_normal, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D normal_1 : hint_normal, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D normal_2 : hint_normal, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D normal_3 : hint_normal, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D orm_0 : hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D orm_1 : hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D orm_2 : hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D orm_3 : hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;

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

// Lectures avec gradients explicites : correctes même dans un branchement non uniforme.
vec4 read_albedo(int k, vec2 uv, vec2 dx, vec2 dy) {
	if (k == 0) {
		return textureGrad(albedo_0, uv, dx, dy);
	} else if (k == 1) {
		return textureGrad(albedo_1, uv, dx, dy);
	} else if (k == 2) {
		return textureGrad(albedo_2, uv, dx, dy);
	}
	return textureGrad(albedo_3, uv, dx, dy);
}

vec4 read_normal(int k, vec2 uv, vec2 dx, vec2 dy) {
	if (k == 0) {
		return textureGrad(normal_0, uv, dx, dy);
	} else if (k == 1) {
		return textureGrad(normal_1, uv, dx, dy);
	} else if (k == 2) {
		return textureGrad(normal_2, uv, dx, dy);
	}
	return textureGrad(normal_3, uv, dx, dy);
}

vec4 read_orm(int k, vec2 uv, vec2 dx, vec2 dy) {
	if (k == 0) {
		return textureGrad(orm_0, uv, dx, dy);
	} else if (k == 1) {
		return textureGrad(orm_1, uv, dx, dy);
	} else if (k == 2) {
		return textureGrad(orm_2, uv, dx, dy);
	}
	return textureGrad(orm_3, uv, dx, dy);
}

vec3 unpack_normal(vec4 t) {
	// Normale éventuellement compressée en RG : Z reconstruit.
	vec2 xy = t.rg * 2.0 - 1.0;
	return vec3(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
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
	if (total <= 0.0001) {
		// Texel sans aucun poids (ne devrait pas arriver : somme 255 par texel) : couche 0.
		w[0] = 1.0;
		total = 1.0;
	}
	vec2 xz = world_position.xz;
	vec2 dxz_x = dFdx(xz);
	vec2 dxz_y = dFdy(xz);
	// Normale géométrique en espace monde et part des projections latérales.
	vec3 geo = normalize((INV_VIEW_MATRIX * vec4(NORMAL, 0.0)).xyz);
	float steep = smoothstep(0.9, 0.7, geo.y) * triplanar;
	vec3 sgn = vec3(geo.x >= 0.0 ? 1.0 : -1.0, 1.0, geo.z >= 0.0 ? 1.0 : -1.0);
	vec2 side_w = pow(abs(geo.xz), vec2(4.0));
	side_w /= max(side_w.x + side_w.y, 1e-5);
	// Plan YZ (face ±X : droite = ∓Z) et plan XY (face ±Z : droite = ±X) ; V vers le bas du monde.
	vec2 px = vec2(-world_position.z * sgn.x, -world_position.y);
	vec2 pz = vec2(world_position.x * sgn.z, -world_position.y);
	vec2 dpx_x = dFdx(px);
	vec2 dpx_y = dFdy(px);
	vec2 dpz_x = dFdx(pz);
	vec2 dpz_y = dFdy(pz);
	vec3 side_normal = vec3(0.0);
	// Choix de la lecture tournée et variation lente de l'albédo (mêmes pour toutes les couches).
	float blend = smoothstep(0.44, 0.56, value_noise(xz / 17.0)) * anti_tiling;
	float macro = mix(1.0, mix(0.9, 1.1, value_noise(xz / 71.0 + 17.0)), anti_tiling);
	float far = smoothstep(20.0, 70.0, length(world_position - CAMERA_POSITION_WORLD)) * anti_tiling;
	const float FAR_SCALE = 4.73;
	const float FAR_C = -0.4161;
	const float FAR_S = 0.9093;
	mat2 far_rot = mat2(vec2(FAR_C, FAR_S), vec2(-FAR_S, FAR_C));
	const float ROT_C = 0.7547;
	const float ROT_S = 0.6561;
	mat2 rot = mat2(vec2(ROT_C, ROT_S), vec2(-ROT_S, ROT_C));
	mat2 unrot = mat2(vec2(ROT_C, -ROT_S), vec2(ROT_S, ROT_C));
	vec3 albedo = vec3(0.0);
	vec3 normal_ts = vec3(0.0);
	float ao = 0.0;
	float roughness = 0.0;
	float metallic = 0.0;
	for (int k = 0; k < 8; k++) {
		float weight = w[k] / total;
		if (weight <= 0.0) {
			continue;
		}
		float tiling = layer_tiling[k];
		vec2 uv = xz / tiling;
		vec2 dx = dxz_x / tiling;
		vec2 dy = dxz_y / tiling;
		vec2 uv2 = rot * uv + vec2(0.37, 0.11);
		vec2 dx2 = rot * dx;
		vec2 dy2 = rot * dy;
		vec3 a = layer_fallback[k].rgb;
		vec3 n = vec3(0.0, 0.0, 1.0);
		vec3 orm = vec3(1.0, layer_fallback[k].a, layer_metallic[k]);
		bool textured = k < 4;
		if (textured && layer_maps[k].x > 0.5) {
			a = mix(read_albedo(k, uv, dx, dy).rgb, read_albedo(k, uv2, dx2, dy2).rgb, blend) * macro;
		}
		if (textured && layer_maps[k].y > 0.5) {
			vec3 n2 = unpack_normal(read_normal(k, uv2, dx2, dy2));
			n2.xy = unrot * n2.xy;
			n = normalize(mix(unpack_normal(read_normal(k, uv, dx, dy)), n2, blend));
		}
		if (textured && layer_maps[k].z > 0.5) {
			orm = mix(read_orm(k, uv, dx, dy).rgb, read_orm(k, uv2, dx2, dy2).rgb, blend);
		}
		if (textured && far > 0.001) {
			vec2 uv3 = far_rot * (uv / FAR_SCALE) + vec2(0.71, 0.29);
			vec2 dx3 = far_rot * (dx / FAR_SCALE);
			vec2 dy3 = far_rot * (dy / FAR_SCALE);
			if (layer_maps[k].x > 0.5) {
				a = mix(a, 0.5 * (a + read_albedo(k, uv3, dx3, dy3).rgb * macro), far);
			}
			if (layer_maps[k].z > 0.5) {
				orm = mix(orm, 0.5 * (orm + read_orm(k, uv3, dx3, dy3).rgb), far);
			}
		}
		if (textured && steep > 0.001) {
			vec2 ux = px / tiling;
			vec2 uz = pz / tiling;
			vec2 gx_x = dpx_x / tiling;
			vec2 gx_y = dpx_y / tiling;
			vec2 gz_x = dpz_x / tiling;
			vec2 gz_y = dpz_y / tiling;
			if (layer_maps[k].x > 0.5) {
				vec3 side_a = read_albedo(k, ux, gx_x, gx_y).rgb * side_w.x + read_albedo(k, uz, gz_x, gz_y).rgb * side_w.y;
				a = mix(a, side_a * macro, steep);
			}
			if (layer_maps[k].z > 0.5) {
				vec3 side_orm = read_orm(k, ux, gx_x, gx_y).rgb * side_w.x + read_orm(k, uz, gz_x, gz_y).rgb * side_w.y;
				orm = mix(orm, side_orm, steep);
			}
			vec3 nx_world = vec3(geo.x, geo.y, geo.z);
			vec3 nz_world = vec3(geo.x, geo.y, geo.z);
			if (layer_maps[k].y > 0.5) {
				vec3 tx = unpack_normal(read_normal(k, ux, gx_x, gx_y));
				vec3 tz = unpack_normal(read_normal(k, uz, gz_x, gz_y));
				// UDN : composantes tangentes ajoutées à la normale du terrain, dans le repère de la face.
				nx_world = vec3(geo.x, geo.y + tx.y, geo.z - sgn.x * tx.x);
				nz_world = vec3(geo.x + sgn.z * tz.x, geo.y + tz.y, geo.z);
			}
			side_normal += normalize(nx_world * side_w.x + nz_world * side_w.y) * weight;
		} else {
			side_normal += geo * weight;
		}
		albedo += a * weight;
		normal_ts += n * weight;
		ao += orm.r * weight;
		roughness += orm.g * weight;
		metallic += orm.b * weight;
	}
	if (wet_banks > 0.0) {
		// texel (col, row) des masques centré sur le sommet (col, row) du terrain
		vec2 muv = (UV * (mask_resolution - 1.0) + 0.5) / mask_resolution;
		float bank = texture(bank_mask, muv)[bank_channel];
		float wet = smoothstep(0.3, 0.9, bank) * wet_banks;
		albedo *= mix(1.0, 0.62, wet);
		roughness = mix(roughness, roughness * 0.55, wet);
	}
	ALBEDO = albedo;
	ROUGHNESS = roughness;
	METALLIC = metallic;
	AO = ao;
	AO_LIGHT_AFFECT = 0.25;
	// Normale du terrain en espace monde, base (+X, −Z, N), puis retour en espace vue.
	vec3 t = normalize(vec3(1.0, 0.0, 0.0) - geo * geo.x);
	vec3 b = cross(geo, t);
	vec3 nt = normalize(normal_ts);
	vec3 world_n = normalize(t * nt.x + b * nt.y + geo * nt.z);
	if (steep > 0.001) {
		world_n = normalize(mix(world_n, normalize(side_normal), steep));
	}
	NORMAL = normalize((VIEW_MATRIX * vec4(world_n, 0.0)).xyz);
}
