// Débris Terraloom (lot S1) : rochers et bois mort scannés, avec l'état de surface que le solveur a calculé pour
// chaque instance (contrats 2.6.0, INSTANCE_SURFACE_LAYOUT « MOSS_DECAY_WET_U8x4 », lu dans INSTANCE_CUSTOM) :
//   R mousse    : part des faces tournées vers le haut qui porte un tapis de mousse ;
//   G altération : âge (bois : écorce qui grisaille et se délave ; roche : patine plus sombre et plus mate) ;
//   B humidité  : humidité du milieu (teinte un peu plus sombre, surface un peu moins rugueuse).
// Le rendu des textures du scan suit ORMMaterial3D (couleur sRGB, normale OpenGL, ORM : occlusion, rugosité, métal),
// teinte par instance (couleur du MultiMesh). La mousse est un tapis posé sur les faces hautes : couverture =
// mousse × orientation vers le haut, bord rompu par un bruit attaché à l'objet ; sa couleur vient du scan de
// mousse du couvert (« Moss 01 », projection triplanaire en repère objet) là où il est opaque, sinon de sa
// couleur moyenne ; sous la mousse la normale s'adoucit et la rugosité monte.
shader_type spatial;
render_mode blend_mix, depth_draw_opaque, cull_back, diffuse_burley, specular_schlick_ggx;

uniform sampler2D albedo_tex : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D normal_tex : hint_normal, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D orm_tex : hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;
uniform bool has_albedo = false;
uniform bool has_normal = false;
uniform bool has_orm = false;
uniform vec3 fallback_albedo : source_color = vec3(0.5);
uniform float fallback_roughness = 0.9;
uniform vec2 uv_scale = vec2(1.0);
// Bois mort (classe PBR bark.*) : l'altération grisaille ; roche : elle patine.
uniform bool is_wood = false;
// Mousse : scan du couvert (atlas avec couverture en alpha), échelle de la projection (m), couleur moyenne.
uniform sampler2D moss_tex : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform bool has_moss_tex = false;
uniform float moss_scale_m = 0.45;
uniform vec3 moss_color : source_color = vec3(0.31, 0.35, 0.14);
// Sans état de surface (lot sans données), valeurs neutres.
uniform bool has_surface = true;

varying vec4 v_surface;
varying vec3 v_obj_pos;
varying vec3 v_obj_normal;
varying vec3 v_world_normal;

// Bruit de valeur 3D (attaché à l'objet : il ne glisse pas quand la caméra bouge).
float hash31(vec3 p) {
	p = fract(p * 0.1031);
	p += dot(p, p.zyx + 31.32);
	return fract((p.x + p.y) * p.z);
}
float vnoise(vec3 p) {
	vec3 i = floor(p);
	vec3 f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	float n000 = hash31(i);
	float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
	float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
	float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
	float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
	float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
	float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
	float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
	return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y), mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
}
float fbm(vec3 p) {
	return 0.55 * vnoise(p) + 0.3 * vnoise(p * 2.13 + 7.1) + 0.15 * vnoise(p * 4.37 + 3.7);
}

void vertex() {
	v_surface = has_surface ? INSTANCE_CUSTOM : vec4(0.0, 0.0, 0.5, 0.0);
	v_obj_pos = VERTEX;
	v_obj_normal = NORMAL;
	v_world_normal = normalize(mat3(MODEL_MATRIX) * NORMAL);
}

vec4 triplanar(sampler2D tex, vec3 p, vec3 n) {
	vec3 w = pow(abs(n), vec3(4.0));
	w /= (w.x + w.y + w.z);
	return texture(tex, p.zy) * w.x + texture(tex, p.xz) * w.y + texture(tex, p.xy) * w.z;
}

void fragment() {
	vec2 uv = UV * uv_scale;
	vec3 albedo = has_albedo ? texture(albedo_tex, uv).rgb : fallback_albedo;
	albedo *= COLOR.rgb;
	vec3 orm = has_orm ? texture(orm_tex, uv).rgb : vec3(1.0, fallback_roughness, 0.0);
	float ao = orm.r;
	float rough = orm.g;
	vec3 nmap = has_normal ? texture(normal_tex, uv).rgb : vec3(0.5, 0.5, 1.0);

	float moss = clamp(v_surface.r, 0.0, 1.0);
	float age = clamp(v_surface.g, 0.0, 1.0);
	float wet = clamp(v_surface.b, 0.0, 1.0);

	// altération : bois grisé et délavé (gris argenté des vieux troncs secs), roche patinée
	float lum = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
	if (is_wood) {
		float grey = smoothstep(0.35, 1.0, age) * (1.0 - 0.6 * wet);
		albedo = mix(albedo, vec3(lum) * vec3(1.02, 1.0, 0.95) * 1.25, 0.55 * grey);
		rough = mix(rough, 0.95, 0.4 * age);
	} else {
		albedo *= 1.0 - 0.12 * age;
		rough = mix(rough, 0.97, 0.3 * age);
	}

	// humidité du milieu : un peu plus sombre et moins rugueux
	albedo *= 1.0 - 0.18 * wet * wet;
	rough *= 1.0 - 0.15 * wet;

	// mousse sur les faces hautes, bord rompu par le bruit
	float up = v_world_normal.y;
	// bord rompu à deux échelles (≈ 40 cm et 10 cm) : plaques de mousse et écorce qui perce entre elles
	float breakup = 0.65 * fbm(v_obj_pos * 2.6) + 0.35 * fbm(v_obj_pos * 9.0 + 5.3);
	float threshold = mix(1.05, -0.05, moss);
	float cover = smoothstep(threshold - 0.06, threshold + 0.1, up + 0.9 * (breakup - 0.5));
	cover *= smoothstep(0.02, 0.15, moss);
	if (cover > 0.001) {
		// couleur : moyenne du scan de mousse, plus verte (la moyenne compte les vides sombres de la planche)
		vec3 mc = moss_color * vec3(1.1, 1.45, 1.5);
		// brins et coussinets : bruit fin à deux échelles (1 cm, 4 cm), sombre dans les creux
		float fine = vnoise(v_obj_pos * 95.0);
		float tuft = fbm(v_obj_pos * 24.0);
		// coussinets (≈ 12 cm) : clairs au sommet, sombres dans les creux entre eux
		float clump = fbm(v_obj_pos * 8.0 + 2.9);
		mc *= (0.5 + 0.85 * tuft + 0.3 * (fine - 0.5)) * (0.65 + 0.7 * clump);
		if (has_moss_tex) {
			// deux projections du scan (échelles et décalages différents) : on garde la plus couvrante
			vec4 m1 = triplanar(moss_tex, v_obj_pos / moss_scale_m, v_obj_normal);
			vec4 m2 = triplanar(moss_tex, v_obj_pos / (0.37 * moss_scale_m) + 0.31, v_obj_normal);
			vec4 m = m1.a >= m2.a ? m1 : m2;
			mc = mix(mc, m.rgb * 1.15, smoothstep(0.35, 0.85, m.a));
		}
		// vigueur : jaunissante au sec et au soleil, plus sombre et bleutée à l'humide
		float vigor = fbm(v_obj_pos * 0.7 + 11.0);
		mc *= mix(vec3(1.12, 1.06, 0.75), vec3(0.85, 0.95, 0.95), wet) * (0.82 + 0.36 * vigor);
		albedo = mix(albedo, mc, cover);
		rough = mix(rough, 0.97, cover);
		ao = mix(ao, (0.6 + 0.4 * tuft) * (0.75 + 0.25 * clump), cover);
		// normale : la mousse efface le relief fin du support et le remplace par ses coussinets
		float e = 0.004;
		vec2 grad = vec2(fbm((v_obj_pos + vec3(e, 0.0, 0.0)) * 24.0) - tuft, fbm((v_obj_pos + vec3(0.0, 0.0, e)) * 24.0) - tuft) / e;
		vec3 moss_n = normalize(vec3(-grad * 0.03, 1.0)) * 0.5 + 0.5;
		nmap = mix(nmap, moss_n, 0.8 * cover);
	}

	ALBEDO = albedo;
	ROUGHNESS = clamp(rough, 0.05, 1.0);
	METALLIC = 0.0;
	AO = ao;
	AO_LIGHT_AFFECT = 0.0;
	NORMAL_MAP = nmap;
}
