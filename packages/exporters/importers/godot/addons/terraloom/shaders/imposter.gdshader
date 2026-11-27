// Imposteur Terraloom (AssetImposterSchema) : quadrilatère tourné vers la caméra autour de +Y,
// qui affiche la vue précalculée la plus proche de l'azimut de la caméra.
//
// Convention de l'atlas (contrats) : vue k prise depuis l'azimut k × 360° / views, 0° = caméra
// côté −Z (face avant), 90° = caméra côté +X ; caméra orthographique horizontale. Vue k en colonne
// k % columns, ligne k / columns, ligne 0 en haut. baseColor RGBA sRGB (alpha = couverture) ;
// normales dans le repère de la vue (X droite de l'image, Y haut, Z vers la caméra), OpenGL.
//
// Le maillage est un quadrilatère du plan XY (largeur sizeM[0] centrée, de Y = 0 à sizeM[1],
// UV (0, 0) en haut à gauche). Tout est calculé dans le repère de l'INSTANCE (lacet aléatoire et
// échelle du MultiMesh compris) : la vue choisie est celle de l'asset tel qu'il est posé.
shader_type spatial;
render_mode blend_mix, depth_draw_opaque, cull_disabled, diffuse_burley, specular_schlick_ggx;

uniform sampler2D atlas_albedo : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform sampler2D atlas_normal : hint_normal, filter_linear_mipmap, repeat_disable;
uniform bool has_normal = false;
uniform int views = 8;
uniform int columns = 4;
uniform int rows = 2;
uniform float alpha_cutoff = 0.5;
uniform float roughness_value = 0.85;
// Lumière transmise par l'arrière (feuillage) : rétroéclairage multiplié par l'albédo.
uniform float translucency = 0.25;

varying flat int view_index;
// Axes de la vue choisie, en espace vue (pour reconstruire la normale).
varying vec3 v_right;
varying vec3 v_up;
varying vec3 v_toward;

const float TWO_PI = 6.28318530718;

void vertex() {
	mat3 basis = mat3(MODEL_MATRIX);
	vec3 origin = MODEL_MATRIX[3].xyz;
	// Caméra dans le repère local de l'instance.
	vec3 local_cam = inverse(basis) * (CAMERA_POSITION_WORLD - origin);
	vec2 d = local_cam.xz;
	if (dot(d, d) < 1e-10) {
		d = vec2(0.0, -1.0);
	}
	d = normalize(d);
	// Azimut : 0 = caméra côté −Z, π/2 = caméra côté +X.
	float az = atan(d.x, -d.y);
	float step_rad = TWO_PI / float(views);
	int k = int(floor(az / step_rad + 0.5));
	if (k < 0) {
		k += views;
	}
	if (k >= views) {
		k -= views;
	}
	view_index = k;
	vec3 up = vec3(0.0, 1.0, 0.0);
	// Le quadrilatère suit la caméra en continu ; « droite » = visée × haut (comme les vues de l'atlas).
	vec3 toward = vec3(d.x, 0.0, d.y);
	vec3 right = cross(-toward, up);
	VERTEX = right * VERTEX.x + up * VERTEX.y;
	NORMAL = toward;
	TANGENT = right;
	BINORMAL = up;
	// Axes de la vue k (ceux de son image) : la normale lue y est exprimée.
	float ak = float(k) * step_rad;
	vec3 toward_k = vec3(sin(ak), 0.0, -cos(ak));
	vec3 right_k = cross(-toward_k, up);
	mat3 mv = mat3(MODELVIEW_MATRIX);
	v_right = normalize(mv * right_k);
	v_up = normalize(mv * up);
	v_toward = normalize(mv * toward_k);
}

void fragment() {
	int col = view_index % columns;
	int row = view_index / columns;
	// Marge d'un demi-texel environ : pas de fuite d'une vue voisine au filtrage.
	vec2 local_uv = clamp(UV, vec2(0.002), vec2(0.998));
	vec2 uv = (vec2(float(col), float(row)) + local_uv) / vec2(float(columns), float(rows));
	vec4 c = texture(atlas_albedo, uv);
	ALBEDO = c.rgb * COLOR.rgb;
	ALPHA = c.a;
	ALPHA_SCISSOR_THRESHOLD = alpha_cutoff;
	ROUGHNESS = roughness_value;
	SPECULAR = 0.3;
	vec3 n = vec3(0.0, 0.0, 1.0);
	if (has_normal) {
		// Carte normale éventuellement compressée en RG : Z reconstruit (vers la caméra).
		vec2 xy = texture(atlas_normal, uv).rg * 2.0 - 1.0;
		n = vec3(xy, sqrt(max(0.0, 1.0 - dot(xy, xy))));
	}
	NORMAL = normalize(v_right * n.x + v_up * n.y + v_toward * n.z);
	BACKLIGHT = vec3(translucency);
}
