// Terrain Terraloom (lot R2) : mélange de 1 à 8 couches de sol pilotées par les cartes de mélange du
// World Package (terrain/splat_N.png, poids 0..255 par couche, données LINÉAIRES), toutes texturées.
//
// UV du maillage = (x + sizeM/2, z + sizeM/2) / sizeM : texel (col, row) de la carte de mélange
// au même endroit que dans les contrats (ligne 0 = bord Nord). Chaque couche se répète tous les
// `tilingM` mètres en coordonnées monde (x, z).
//
// Textures : quatre tableaux de textures (Texture2DArray), un calque par couche : couleur (sRGB),
// normale OpenGL, ORM et hauteur. Un Texture2DArray ne s'enregistre pas en import sans affichage :
// le nœud `TerrainLayers` (core/terrain_layers.gd) les construit au chargement de la scène depuis ses
// images et les pose sur ce matériau. Une couche sans texture a des calques unis (couleur de secours,
// normale plate, ORM de secours, hauteur 0,5). Échantillonneurs : 2 cartes de mélange + 4 tableaux
// + 2 images de masques = 8.
//
// Par fragment (D-023) :
//  1. les TROIS couches les plus lourdes de la carte de mélange sont retenues ;
//  2. ANTI-RÉPÉTITION STOCHASTIQUE : pavage hexagonal (à la Heitz-Neyret, Mikkelsen 2022) dans l'espace
//     UV de chaque couche, une cellule tous les 0,5 répétition ; chaque sommet du pavage lit la texture
//     tournée d'un angle aléatoire et décalée, sans perte de netteté (pas de moyenne : voir 3) ; au loin
//     (empreinte du pixel de 4 à 12 cm), un seul sommet par couche et plus de lecture de hauteur ;
//  3. MÉLANGE PAR HAUTEUR : chaque lecture candidate (couche × sommet) a un poids a = poids de la couche
//     × coordonnée barycentrique du sommet, et une hauteur h (carte de hauteur du scan) ; le score
//     a + h × `height_blend` départage : seules les lectures à moins de `blend_depth` du meilleur score
//     comptent. Les pierres d'un éboulis dépassent de la terre, les galets du lit sortent de la boue,
//     et les coutures du pavage suivent les reliefs de la texture au lieu d'un fondu flou ;
//  4. MACRO-VARIATION : un bruit de valeur à deux octaves (≈ 23 et 97 m) module la luminance et la
//     saturation de ±8 %, et la courbure du relief (masque `curvature`) assombrit les creux ;
//  5. HUMIDITÉ (masques `wetness` et `bank`) : sol mouillé plus sombre (selon la porosité de la couche),
//     moins rugueux, et flaques là où il est saturé, plat et bas (creux de la carte de hauteur).
// Le coût suit le nombre de lectures retenues : une couche seule et loin d'une couture n'en fait qu'une.
//
// Projection plane monde : U = +X, V = +Z ; le vert d'une normale OpenGL pointe vers le HAUT de
// l'image, soit V décroissant, donc −Z. Base (T, B, N) = (+X, −Z, normale du terrain), directe.
// Une lecture tournée de θ a sa normale tournée en retour de −θ.
//
// Pentes raides (lot 3A) : projection TRIPLANAIRE. Là où la normale du terrain s'écarte de la
// verticale (n.y < 0,9, fondu complet à 0,7, soit ~26° à ~46°), chaque couche retenue est aussi lue
// en projection latérale sur les plans YZ et XY (pondérées par |n.x|⁴ et |n.z|⁴), sans quoi une falaise
// étire la texture en bandes verticales. Normales latérales combinées par la méthode UDN.
shader_type spatial;
render_mode blend_mix, depth_draw_opaque, cull_back, diffuse_burley, specular_schlick_ggx;

uniform sampler2D splat_0 : hint_default_black, filter_linear, repeat_disable;
uniform sampler2D splat_1 : hint_default_black, filter_linear, repeat_disable;
uniform int layer_count = 1;
// Répétition (m) de chaque couche.
uniform float layer_tiling[8];
uniform float layer_metallic[8];
// Porosité 0..1 : assombrissement d'un sol mouillé (terre 0,9, roche 0,35).
uniform float layer_porosity[8];
uniform sampler2DArray albedo_array : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2DArray normal_array : hint_normal, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2DArray orm_array : hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2DArray height_array : hint_default_white, filter_linear_mipmap, repeat_enable;
// 1 : pavage hexagonal stochastique ; 0 : une seule lecture par couche (rendu bas).
uniform float anti_tiling = 1.0;
// Poids de la hauteur dans le score, et largeur de la zone de mélange (en unités de score).
uniform float height_blend = 0.45;
uniform float blend_depth = 0.12;
uniform float macro_variation = 1.0;
// 1 : projection triplanaire sur les pentes raides ; 0 : projection plane partout.
uniform float triplanar = 1.0;
// Masques du relief (format 2.2), grille des sommets du terrain : les huit canaux de
// TERRAIN_MASK_CHANNELS, 0..3 dans mask_0 et 4..7 dans mask_1 ; −1 : canal absent.
uniform sampler2D mask_0 : hint_default_black, filter_linear, repeat_disable;
uniform sampler2D mask_1 : hint_default_black, filter_linear, repeat_disable;
uniform float mask_resolution = 2.0;
uniform int wetness_channel = -1;
uniform int bank_channel = -1;
uniform int curvature_channel = -1;
// Intensité de l'humidité (0 : coupée).
uniform float wetness = 1.0;

varying vec3 world_position;

const float HEX_PER_TILE = 2.0;
const int CANDIDATES = 9;

void vertex() {
	world_position = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

float hash12(vec2 p) {
	vec3 p3 = fract(vec3(p.xyx) * 0.1031);
	p3 += dot(p3, p3.yzx + 33.33);
	return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
	vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
	p3 += dot(p3, p3.yzx + 33.33);
	return fract((p3.xx + p3.yz) * p3.zy);
}

float value_noise(vec2 p) {
	vec2 i = floor(p);
	vec2 f = fract(p);
	vec2 u = f * f * (3.0 - 2.0 * f);
	return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}

vec3 unpack_normal(vec4 t) {
	// Normale éventuellement compressée en RG : Z reconstruit.
	vec2 xy = t.rg * 2.0 - 1.0;
	return vec3(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
}

float mask_value(int ch, vec2 muv) {
	if (ch < 0) {
		return 0.0;
	}
	if (ch < 4) {
		return texture(mask_0, muv)[ch];
	}
	return texture(mask_1, muv)[ch - 4];
}

// Pavage triangulaire (dual du pavage hexagonal) : sommets et coordonnées barycentriques du point `st`
// (une maille = un pas du réseau). Réseau oblique : s = (st.x − st.y/√3, 2·st.y/√3).
void hex_grid(vec2 st, out vec2 v1, out vec2 v2, out vec2 v3, out vec3 bary) {
	vec2 skew = vec2(st.x - 0.57735027 * st.y, 1.15470054 * st.y);
	vec2 base = floor(skew);
	vec2 f = fract(skew);
	float z = 1.0 - f.x - f.y;
	float s = z < 0.0 ? 1.0 : 0.0;
	float s2 = 2.0 * s - 1.0;
	bary = vec3(-z * s2, s - f.y * s2, s - f.x * s2);
	v1 = base + vec2(s, s);
	v2 = base + vec2(s, 1.0 - s);
	v3 = base + vec2(1.0 - s, s);
}

// Centre d'un sommet du réseau oblique, dans l'espace `st`.
vec2 hex_center(vec2 id) {
	return vec2(id.x + 0.5 * id.y, 0.8660254 * id.y);
}

void fragment() {
	vec4 w0 = texture(splat_0, UV);
	vec4 w1 = texture(splat_1, UV);
	float w[8] = float[8](w0.r, w0.g, w0.b, w0.a, w1.r, w1.g, w1.b, w1.a);
	// ---- 1. les trois couches les plus lourdes
	int top[3] = int[3](0, -1, -1);
	float topw[3] = float[3](-1.0, 0.0, 0.0);
	float total = 0.0;
	for (int k = 0; k < 8; k++) {
		if (k >= layer_count) {
			break;
		}
		float v = w[k];
		total += v;
		if (v > topw[0]) {
			top[2] = top[1]; topw[2] = topw[1];
			top[1] = top[0]; topw[1] = topw[0];
			top[0] = k; topw[0] = v;
		} else if (v > topw[1]) {
			top[2] = top[1]; topw[2] = topw[1];
			top[1] = k; topw[1] = v;
		} else if (v > topw[2]) {
			top[2] = k; topw[2] = v;
		}
	}
	float kept = 0.0;
	for (int i = 0; i < 3; i++) {
		if (top[i] < 0 || topw[i] < 0.004) {
			top[i] = i == 0 ? 0 : -1;
			topw[i] = i == 0 ? 1.0 : 0.0;
		}
		kept += topw[i];
	}
	for (int i = 0; i < 3; i++) {
		topw[i] /= max(kept, 1e-5);
	}

	vec2 xz = world_position.xz;
	vec2 dxz_x = dFdx(xz);
	vec2 dxz_y = dFdy(xz);
	// Au loin (empreinte du pixel au sol de 4 à 12 cm), le pavage se resserre sur le sommet dominant et le
	// mélange par hauteur s'efface : une lecture par couche, sans lecture de hauteur. Les rotations et
	// décalages aléatoires des cellules restent : la répétition ne revient pas (D-023).
	float footprint = max(length(dxz_x), length(dxz_y));
	float far = smoothstep(0.04, 0.12, footprint);
	float hb = height_blend * (1.0 - far);

	// ---- 2. lectures candidates : (couche, sommet du pavage)
	vec3 c_uv[CANDIDATES];      // uv (xy) et calque (z)
	vec4 c_grad[CANDIDATES];    // dérivées (dx.xy, dy.xy)
	vec2 c_rot[CANDIDATES];     // (cos θ, sin θ)
	float c_a[CANDIDATES];      // poids
	float c_s[CANDIDATES];      // score
	float c_h[CANDIDATES];      // hauteur lue (0,5 si non lue)
	int count = 0;
	float best_a = 0.0;
	for (int i = 0; i < 3; i++) {
		if (top[i] < 0) {
			continue;
		}
		int k = top[i];
		float tiling = layer_tiling[k];
		vec2 uv = xz / tiling;
		vec2 dx = dxz_x / tiling;
		vec2 dy = dxz_y / tiling;
		if (anti_tiling < 0.5) {
			c_uv[count] = vec3(uv, float(k));
			c_grad[count] = vec4(dx, dy);
			c_rot[count] = vec2(1.0, 0.0);
			c_a[count] = topw[i];
			best_a = max(best_a, topw[i]);
			count++;
			continue;
		}
		vec2 v0;
		vec2 v1;
		vec2 v2;
		vec3 bary;
		hex_grid(uv * HEX_PER_TILE, v0, v1, v2, bary);
		if (far > 0.0) {
			// barycentriques aiguisées (puissance 1 -> 8) : un seul sommet hors d'une couture étroite
			vec3 p = pow(bary, vec3(1.0 + 7.0 * far));
			bary = p / max(p.x + p.y + p.z, 1e-6);
		}
		vec2 v[3] = vec2[3](v0, v1, v2);
		for (int j = 0; j < 3; j++) {
			float a = topw[i] * bary[j];
			if (a < 0.02) {
				continue;
			}
			// identifiant du sommet décorrélé entre couches
			vec2 id = v[j] + vec2(float(k) * 17.0, float(k) * 5.0);
			vec2 rnd = hash22(id);
			float ang = rnd.x * TAU;
			vec2 cs = vec2(cos(ang), sin(ang));
			vec2 center = hex_center(v[j]) / HEX_PER_TILE;
			vec2 d = uv - center;
			vec2 ruv = vec2(cs.x * d.x - cs.y * d.y, cs.y * d.x + cs.x * d.y) + center + hash22(id + 41.7);
			c_uv[count] = vec3(ruv, float(k));
			c_grad[count] = vec4(cs.x * dx.x - cs.y * dx.y, cs.y * dx.x + cs.x * dx.y, cs.x * dy.x - cs.y * dy.y, cs.y * dy.x + cs.x * dy.y);
			c_rot[count] = cs;
			c_a[count] = a;
			best_a = max(best_a, a);
			count++;
		}
	}

	// ---- 3. mélange par hauteur : seules les lectures qui peuvent l'emporter lisent leur hauteur
	float best_s = -1.0;
	for (int c = 0; c < CANDIDATES; c++) {
		if (c >= count) {
			break;
		}
		c_s[c] = -1.0;
		c_h[c] = 0.5;
		if (c_a[c] + hb < best_a - blend_depth) {
			continue;
		}
		if (hb <= 0.001) {
			c_s[c] = c_a[c];
			best_s = max(best_s, c_s[c]);
			continue;
		}
		float h = textureGrad(height_array, c_uv[c], c_grad[c].xy, c_grad[c].zw).r;
		c_h[c] = h;
		c_s[c] = c_a[c] + h * hb;
		best_s = max(best_s, c_s[c]);
	}
	float floor_s = best_s - blend_depth;
	float bsum = 0.0;
	for (int c = 0; c < CANDIDATES; c++) {
		if (c >= count) {
			break;
		}
		float b = max(0.0, c_s[c] - floor_s);
		c_s[c] = b;
		bsum += b;
	}

	vec3 albedo = vec3(0.0);
	vec3 normal_ts = vec3(0.0);
	vec3 orm = vec3(0.0);
	float metallic = 0.0;
	float porosity = 0.0;
	float height = 0.0;
	float layer_w[3] = float[3](0.0, 0.0, 0.0);
	for (int c = 0; c < CANDIDATES; c++) {
		if (c >= count) {
			break;
		}
		float b = c_s[c] / max(bsum, 1e-5);
		if (b < 0.02) {
			continue;
		}
		int k = int(c_uv[c].z + 0.5);
		vec2 gx = c_grad[c].xy;
		vec2 gy = c_grad[c].zw;
		vec3 n = unpack_normal(textureGrad(normal_array, c_uv[c], gx, gy));
		// retour de la rotation de la lecture : (cos −θ, sin −θ)
		vec2 cs = c_rot[c];
		n.xy = vec2(cs.x * n.x + cs.y * n.y, -cs.y * n.x + cs.x * n.y);
		albedo += textureGrad(albedo_array, c_uv[c], gx, gy).rgb * b;
		orm += textureGrad(orm_array, c_uv[c], gx, gy).rgb * b;
		normal_ts += n * b;
		metallic += layer_metallic[k] * b;
		porosity += layer_porosity[k] * b;
		height += c_h[c] * b;
		for (int i = 0; i < 3; i++) {
			if (top[i] == k) {
				layer_w[i] += b;
			}
		}
	}
	float bw = max(layer_w[0] + layer_w[1] + layer_w[2], 1e-5);

	// ---- pentes raides : projections latérales des couches retenues
	vec3 geo = normalize((INV_VIEW_MATRIX * vec4(NORMAL, 0.0)).xyz);
	float steep = smoothstep(0.9, 0.7, geo.y) * triplanar;
	vec3 side_normal = geo;
	if (steep > 0.001) {
		vec3 sgn = vec3(geo.x >= 0.0 ? 1.0 : -1.0, 1.0, geo.z >= 0.0 ? 1.0 : -1.0);
		vec2 side_w = pow(abs(geo.xz), vec2(4.0));
		side_w /= max(side_w.x + side_w.y, 1e-5);
		vec2 px = vec2(-world_position.z * sgn.x, -world_position.y);
		vec2 pz = vec2(world_position.x * sgn.z, -world_position.y);
		vec2 dpx_x = dFdx(px);
		vec2 dpx_y = dFdy(px);
		vec2 dpz_x = dFdx(pz);
		vec2 dpz_y = dFdy(pz);
		vec3 side_a = vec3(0.0);
		vec3 side_orm = vec3(0.0);
		vec3 sn = vec3(0.0);
		for (int i = 0; i < 3; i++) {
			float lw = layer_w[i] / bw;
			if (top[i] < 0 || lw < 0.02) {
				continue;
			}
			int k = top[i];
			float tiling = layer_tiling[k];
			vec3 ux = vec3(px / tiling, float(k));
			vec3 uz = vec3(pz / tiling, float(k));
			vec2 gx_x = dpx_x / tiling;
			vec2 gx_y = dpx_y / tiling;
			vec2 gz_x = dpz_x / tiling;
			vec2 gz_y = dpz_y / tiling;
			side_a += (textureGrad(albedo_array, ux, gx_x, gx_y).rgb * side_w.x + textureGrad(albedo_array, uz, gz_x, gz_y).rgb * side_w.y) * lw;
			side_orm += (textureGrad(orm_array, ux, gx_x, gx_y).rgb * side_w.x + textureGrad(orm_array, uz, gz_x, gz_y).rgb * side_w.y) * lw;
			vec3 tx = unpack_normal(textureGrad(normal_array, ux, gx_x, gx_y));
			vec3 tz = unpack_normal(textureGrad(normal_array, uz, gz_x, gz_y));
			// UDN : composantes tangentes ajoutées à la normale du terrain, dans le repère de la face.
			vec3 nx_world = vec3(geo.x, geo.y + tx.y, geo.z - sgn.x * tx.x);
			vec3 nz_world = vec3(geo.x + sgn.z * tz.x, geo.y + tz.y, geo.z);
			sn += normalize(nx_world * side_w.x + nz_world * side_w.y) * lw;
		}
		albedo = mix(albedo, side_a, steep);
		orm = mix(orm, side_orm, steep);
		side_normal = normalize(sn + geo * 1e-4);
	}

	// ---- 4. macro-variation
	vec2 muv = (UV * (mask_resolution - 1.0) + 0.5) / mask_resolution;
	if (macro_variation > 0.0) {
		float m = (value_noise(xz / 23.0) - 0.5) + 0.6 * (value_noise(xz / 97.0 + 13.7) - 0.5);
		float lum = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
		vec3 grey = vec3(lum);
		albedo = mix(grey, albedo, 1.0 + 0.16 * m * macro_variation) * (1.0 + 0.16 * m * macro_variation);
		if (curvature_channel >= 0) {
			// courbure codée autour de 127,5 : un creux (> 0,5) s'assombrit un peu, une crête s'éclaircit
			float k = mask_value(curvature_channel, muv) - 0.5;
			albedo *= 1.0 - 0.18 * clamp(k, -0.5, 0.5) * macro_variation;
		}
	}

	// ---- 5. humidité
	float roughness = orm.g;
	vec3 nt = normalize(normal_ts);
	if (wetness > 0.0) {
		float wet = 0.0;
		if (bank_channel >= 0) {
			wet = max(wet, smoothstep(0.5, 0.92, mask_value(bank_channel, muv)));
		}
		if (wetness_channel >= 0) {
			// TWI codé de 5 (0) à 15 (1) : sol frais au-delà de 11, détrempé vers 14
			wet = max(wet, 0.65 * smoothstep(0.6, 0.9, mask_value(wetness_channel, muv)));
		}
		wet *= wetness;
		albedo *= mix(1.0, 0.5, wet * porosity);
		roughness = mix(roughness, roughness * 0.45, wet);
		// flaques : saturé, plat, et au fond des creux de la carte de hauteur
		float puddle = smoothstep(0.8, 0.98, wet) * smoothstep(0.97, 0.995, geo.y) * (1.0 - smoothstep(0.25, 0.45, height));
		albedo *= mix(1.0, 0.8, puddle);
		roughness = mix(roughness, 0.04, puddle);
		nt = normalize(mix(nt, vec3(0.0, 0.0, 1.0), puddle));
	}

	ALBEDO = albedo;
	ROUGHNESS = roughness;
	METALLIC = metallic;
	AO = orm.r;
	AO_LIGHT_AFFECT = 0.25;
	// Normale du terrain en espace monde, base (+X, −Z, N), puis retour en espace vue.
	vec3 t = normalize(vec3(1.0, 0.0, 0.0) - geo * geo.x);
	vec3 b = cross(geo, t);
	vec3 world_n = normalize(t * nt.x + b * nt.y + geo * nt.z);
	if (steep > 0.001) {
		world_n = normalize(mix(world_n, side_normal, steep));
	}
	NORMAL = normalize((VIEW_MATRIX * vec4(world_n, 0.0)).xyz);
}
