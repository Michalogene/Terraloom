import Link from "next/link";
import {
  ASSET_STANDARD,
  type AssetManifest,
  type CatalogItemRow,
  type CatalogSnapshot,
  type MaterialDef,
  type ProfileRow,
} from "@terraloom/contracts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  buttonStyles,
} from "@/components/ui";
import { ProxyPreview3D } from "./ProxyPreview3D";
import {
  CATALOG_KIND_LABELS,
  CATALOG_STATUS_LABELS,
  TRUST_LEVEL_LABELS,
  computeAssetDimensionsM,
  formatCategoryLabel,
  getCategoryTriangleBudget,
  linearColorToCssRgb,
  linearColorToHex,
  parseCatalogItemData,
} from "./catalog-utils";

export interface CatalogItemDetailProps {
  item: CatalogItemRow;
  authorProfile: ProfileRow | null;
  snapshot: CatalogSnapshot;
  disableWebGLCanvas?: boolean;
}

function AssetDetailSections({
  asset,
  snapshot,
  disableWebGLCanvas,
}: {
  asset: AssetManifest;
  snapshot: CatalogSnapshot;
  disableWebGLCanvas?: boolean;
}) {
  const materialsById = new Map<string, MaterialDef>(
    snapshot.materials.map((m) => [m.id, m]),
  );
  const [dx, dy, dz] = computeAssetDimensionsM(asset);
  const triBudget = getCategoryTriangleBudget(asset.category);
  const footprint = asset.placement.footprint;

  return (
    <div className="space-y-6">
      {/* Aperçu 3D du proxy */}
      <Card data-testid="catalog-detail-proxy-preview">
        <CardHeader className="border-b border-[#223042] pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <Badge variant="emerald">Aperçu 3D du proxy</Badge>
                <Badge variant="outline" className="font-mono">
                  {asset.lods.length > 0
                    ? `${asset.lods.length} niveaux LOD GLB`
                    : "Mode proxy (0 GLB publié)"}
                </Badge>
              </div>
              <CardTitle className="mt-2 text-lg">
                Géométrie proxy et repères spatiaux
              </CardTitle>
              <CardDescription>
                Fusion des primitives ProxyShape[] dans le repère canonique Three.js (main droite, +Y haut, mètres, Nord = -Z).
              </CardDescription>
            </div>

            <div className="text-right font-mono text-xs text-slate-300">
              <div>
                Dimensions : {dx} × {dy} × {dz} m
              </div>
              <div className="text-slate-400">
                Budget catégorie LOD0 : ≤ {triBudget.toLocaleString("fr-FR")} tri.
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent className="pt-5">
          <ProxyPreview3D
            asset={asset}
            disableWebGLCanvas={disableWebGLCanvas}
          />
        </CardContent>
      </Card>

      {/* Grille Emplacements matériau + Sockets */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Emplacements matériau (materialSlots) */}
        <Card data-testid="catalog-detail-material-slots">
          <CardHeader className="border-b border-[#223042] pb-4">
            <div className="flex items-center justify-between gap-2">
              <Badge variant="sky">
                Emplacements matériau ({asset.materialSlots.length}/
                {ASSET_STANDARD.maxMaterialSlots})
              </Badge>
              <span className="font-mono text-xs text-slate-400">
                {ASSET_STANDARD.texelDensityPxPerM} px/m
              </span>
            </div>
            <CardTitle className="mt-2 text-lg">
              Liaison PBR par emplacement (materialSlots)
            </CardTitle>
            <CardDescription>
              Chaque emplacement nomme un matériau du GLB et le relie à une classe PBR externe du catalogue.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-3 pt-4">
            {asset.materialSlots.length === 0 ? (
              <p className="rounded-lg border border-[#223042] bg-[#0b0f14]/70 p-3 text-xs text-slate-400">
                Aucun emplacement matériau déclaré.
              </p>
            ) : (
              asset.materialSlots.map((slot) => {
                const defaultMat = slot.defaultMaterialId
                  ? materialsById.get(slot.defaultMaterialId) ?? null
                  : null;
                const swatchColor = defaultMat
                  ? linearColorToCssRgb(defaultMat.fallback.baseColor)
                  : "#475569";

                return (
                  <div
                    key={slot.slot}
                    data-testid={`material-slot-${slot.slot}`}
                    className="rounded-xl border border-[#223042] bg-[#0b0f14]/80 p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span
                          className="h-6 w-6 shrink-0 rounded-md border border-white/20"
                          style={{ backgroundColor: swatchColor }}
                        />
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-sm font-semibold text-slate-100">
                              {slot.slot}
                            </span>
                            <Badge variant="outline" className="font-mono">
                              {slot.pbrClass}
                            </Badge>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400">
                            Matériau par défaut :{" "}
                            {slot.defaultMaterialId ? (
                              <Link
                                href={`/catalog/material/${slot.defaultMaterialId}`}
                                className="font-mono text-sky-300 hover:underline"
                              >
                                {defaultMat
                                  ? `${defaultMat.title} (${slot.defaultMaterialId})`
                                  : slot.defaultMaterialId}
                              </Link>
                            ) : (
                              <span className="italic">aucun</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <Badge variant={slot.tintable ? "emerald" : "default"}>
                        {slot.tintable
                          ? "Teintable par instance"
                          : "Couleur fixe"}
                      </Badge>
                    </div>

                    {defaultMat ? (
                      <div className="mt-2.5 flex flex-wrap gap-3 border-t border-[#1e293b] pt-2 font-mono text-[11px] text-slate-400">
                        <span>
                          fallback {linearColorToHex(defaultMat.fallback.baseColor)}
                        </span>
                        <span>·</span>
                        <span>rugosité {defaultMat.fallback.roughness}</span>
                        <span>·</span>
                        <span>métal {defaultMat.fallback.metallic}</span>
                        <span>·</span>
                        <span>tiling {defaultMat.tilingM} m</span>
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        {/* Connecteurs logiques (sockets) */}
        <Card data-testid="catalog-detail-sockets">
          <CardHeader className="border-b border-[#223042] pb-4">
            <div className="flex items-center justify-between gap-2">
              <Badge variant="amber">
                Sockets logiques ({asset.sockets.length})
              </Badge>
              <span className="font-mono text-xs text-slate-400">
                +Z = normale sortante · +Y = haut
              </span>
            </div>
            <CardTitle className="mt-2 text-lg">
              Connecteurs d&apos;assemblage et points d&apos;ancrage
            </CardTitle>
            <CardDescription>
              Utilisés par le WorldSolver pour assembler les modules sur grille, relier les clôtures ou émettre des lumières ponctuelles.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-3 pt-4">
            {asset.sockets.length === 0 ? (
              <div
                data-testid="catalog-detail-sockets-empty"
                className="rounded-xl border border-[#223042] bg-[#0b0f14]/70 p-4 text-xs text-slate-400"
              >
                Aucun socket secondaire déclaré. Cet asset est placé de manière autonome par son pivot à la base (
                <code className="font-mono text-slate-200">
                  {ASSET_STANDARD.pivot}
                </code>
                , Y = 0 m).
              </div>
            ) : (
              asset.sockets.map((socket) => (
                <div
                  key={socket.id}
                  data-testid={`socket-item-${socket.id}`}
                  className="rounded-xl border border-[#223042] bg-[#0b0f14]/80 p-3.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-amber-300">
                        {socket.id}
                      </span>
                      <Badge variant="amber" className="font-mono">
                        {socket.type}
                      </Badge>
                    </div>
                    <Badge variant="outline" className="font-mono">
                      rôle : {socket.role}
                    </Badge>
                  </div>

                  <dl className="mt-2.5 grid grid-cols-2 gap-2 font-mono text-[11px]">
                    <div className="rounded border border-[#1e293b] bg-[#101720] p-2">
                      <dt className="text-[10px] text-slate-400">
                        Position locale (m)
                      </dt>
                      <dd className="mt-0.5 text-slate-200">
                        [{socket.position.join(", ")}]
                      </dd>
                    </div>
                    <div className="rounded border border-[#1e293b] bg-[#101720] p-2">
                      <dt className="text-[10px] text-slate-400">
                        Rotation (quat xyzw)
                      </dt>
                      <dd className="mt-0.5 text-slate-200">
                        [{socket.rotation.map((n) => Number(n.toFixed(3))).join(", ")}]
                      </dd>
                    </div>
                  </dl>

                  {socket.payload ? (
                    <div className="mt-2 rounded border border-[#1e293b] bg-[#101720] p-2 font-mono text-[11px] text-slate-300">
                      <span className="text-slate-400">payload : </span>
                      {JSON.stringify(socket.payload)}
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Profil de placement, emprise au sol et standard Blender */}
      <Card data-testid="catalog-detail-placement">
        <CardHeader className="border-b border-[#223042] pb-4">
          <div className="flex items-center justify-between gap-2">
            <Badge variant="emerald">Profil de placement &amp; Standard G1</Badge>
            <span className="font-mono text-xs text-slate-400">
              Blender {ASSET_STANDARD.blenderVersion}
            </span>
          </div>
          <CardTitle className="mt-2 text-lg">
            Contraintes d&apos;implantation sans chevauchement (OccupancyIndex)
          </CardTitle>
        </CardHeader>

        <CardContent className="grid gap-3 pt-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 text-xs">
            <div className="text-slate-400">Emprise au sol (footprint)</div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-100">
              {footprint.shape === "circle"
                ? `Disque r = ${footprint.radiusM} m`
                : `Rectangle ±${footprint.halfExtentsM[0]} × ±${footprint.halfExtentsM[1]} m`}
            </div>
          </div>

          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 text-xs">
            <div className="text-slate-400">Pente &amp; alignement terrain</div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-100">
              max {asset.placement.maxSlopeDeg}° · align {asset.placement.alignToSlope}
            </div>
          </div>

          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 text-xs">
            <div className="text-slate-400">Échelle &amp; enfoncement</div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-100">
              [{asset.placement.scaleRange.join("..")}×] · sink {asset.placement.sinkDepthM} m
            </div>
          </div>

          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 text-xs">
            <div className="text-slate-400">Collision &amp; terrassement</div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-100">
              {asset.collision.type} ·{" "}
              {asset.placement.flattenTerrain ? "aplanit le sol" : "suit le sol"}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * Fiche détaillée d'une entrée du catalogue (`/catalog/[kind]/[slug]`),
 * incluant l'aperçu 3D du proxy, les sockets, les emplacements matériau et l'auteur.
 */
export function CatalogItemDetail({
  item,
  authorProfile,
  snapshot,
  disableWebGLCanvas = false,
}: CatalogItemDetailProps) {
  const parsed = parseCatalogItemData(item);
  const manifestAuthor =
    parsed?.kind === "asset" ? parsed.data.author : null;
  const authorHandle =
    authorProfile?.handle ?? manifestAuthor ?? "terraloom-community";

  const assetsUsingMaterial =
    parsed?.kind === "material"
      ? snapshot.assets.filter((a) =>
          a.materialSlots.some(
            (s) =>
              s.defaultMaterialId === parsed.data.id ||
              s.pbrClass === parsed.data.pbrClass,
          ),
        )
      : [];

  return (
    <div
      className="space-y-8"
      data-testid="catalog-item-detail"
      data-item-kind={item.kind}
      data-item-slug={item.slug}
    >
      {/* Fil d'Ariane */}
      <nav
        aria-label="Fil d'Ariane du catalogue"
        className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/catalog" className="text-emerald-300 hover:underline">
            ← Retour au catalogue
          </Link>
          <span>/</span>
          <span className="font-mono">{CATALOG_KIND_LABELS[item.kind]}</span>
          <span>/</span>
          <span className="font-mono text-slate-200">{item.slug}</span>
        </div>

        <Link
          href="/studio"
          className={buttonStyles({ variant: "outline", size: "sm" })}
        >
          Utiliser dans le Studio
        </Link>
      </nav>

      {/* En-tête + Carte Auteur */}
      <div className="grid gap-6 lg:grid-cols-12">
        <Card className="lg:col-span-8">
          <CardHeader className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="emerald">{CATALOG_KIND_LABELS[item.kind]}</Badge>
              <Badge
                variant={
                  item.status === "published"
                    ? "emerald"
                    : item.status === "candidate"
                      ? "amber"
                      : "rose"
                }
              >
                {CATALOG_STATUS_LABELS[item.status]}
              </Badge>
              {item.category ? (
                <Badge variant="sky">
                  {formatCategoryLabel(item.category)} ({item.category})
                </Badge>
              ) : null}
              <Badge variant="outline" className="font-mono">
                v{item.version}
              </Badge>
              {parsed?.kind === "asset" ? (
                <Badge variant="outline" className="font-mono">
                  {parsed.data.license}
                </Badge>
              ) : parsed?.kind === "material" ? (
                <Badge variant="outline" className="font-mono">
                  {parsed.data.source.license}
                </Badge>
              ) : null}
            </div>

            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-slate-50 sm:text-3xl">
                {item.title}
              </h1>
              <p className="mt-1 font-mono text-sm text-slate-400">
                {item.slug}
              </p>
            </div>

            {parsed && "description" in parsed.data ? (
              <p className="text-sm leading-relaxed text-slate-300">
                {parsed.data.description}
              </p>
            ) : null}
          </CardHeader>

          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                <div className="text-xs text-slate-400">Score de qualité</div>
                <div className="mt-1 font-mono text-lg font-semibold text-amber-300">
                  ★ {item.quality_score.toFixed(1)} / 5
                </div>
              </div>
              <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                <div className="text-xs text-slate-400">Maps générées</div>
                <div className="mt-1 font-mono text-lg font-semibold text-emerald-300">
                  {item.usage_count}
                </div>
              </div>
              <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                <div className="text-xs text-slate-400">Biomes compatibles</div>
                <div className="mt-1 font-mono text-xs font-medium text-slate-200">
                  {item.biomes.length > 0
                    ? item.biomes.join(", ")
                    : "Tous biomes (universel)"}
                </div>
              </div>
              <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                <div className="text-xs text-slate-400">Tags</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {item.tags.length > 0 ? (
                    item.tags.map((t) => (
                      <span
                        key={t}
                        className="font-mono text-xs text-sky-300"
                      >
                        #{t}
                      </span>
                    ))
                  ) : (
                    <span className="text-xs text-slate-500">aucun</span>
                  )}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Carte Auteur */}
        <Card
          className="lg:col-span-4"
          data-testid="catalog-detail-author"
        >
          <CardHeader className="border-b border-[#223042] pb-4">
            <div className="flex items-center justify-between gap-2">
              <Badge variant="emerald">Auteur &amp; provenance</Badge>
              {authorProfile ? (
                <Badge variant="sky">
                  {TRUST_LEVEL_LABELS[authorProfile.trust_level] ??
                    `Niveau ${authorProfile.trust_level}`}
                </Badge>
              ) : null}
            </div>
            <CardTitle className="mt-2 flex items-center gap-2.5 text-lg">
              <span className="flex h-9 w-9 items-center justify-center rounded-full border border-emerald-500/40 bg-emerald-500/15 font-mono text-sm font-bold text-emerald-300 uppercase">
                {authorHandle.slice(0, 2)}
              </span>
              <span className="font-mono">@{authorHandle}</span>
            </CardTitle>
            <CardDescription>
              {manifestAuthor && manifestAuthor !== authorHandle
                ? `Signé dans le manifeste : ${manifestAuthor}`
                : "Contributeur vérifié par les portes de validation G0–G4."}
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-3 pt-4 text-xs">
            {authorProfile ? (
              <dl className="grid grid-cols-3 gap-2 text-center font-mono">
                <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-2.5">
                  <dt className="text-[10px] text-slate-400">Réputation</dt>
                  <dd className="mt-1 text-sm font-semibold text-emerald-300">
                    {authorProfile.reputation}
                  </dd>
                </div>
                <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-2.5">
                  <dt className="text-[10px] text-slate-400">Acceptées</dt>
                  <dd className="mt-1 text-sm font-semibold text-sky-300">
                    {authorProfile.accepted_count}
                  </dd>
                </div>
                <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-2.5">
                  <dt className="text-[10px] text-slate-400">Revues</dt>
                  <dd className="mt-1 text-sm font-semibold text-amber-300">
                    {authorProfile.review_count}
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="rounded-lg border border-[#223042] bg-[#0b0f14]/70 p-3 text-slate-400">
                Entrée fournie par l&apos;instantané de référence du catalogue.
              </p>
            )}

            <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/70 p-2.5 font-mono text-[11px] text-slate-400">
              <div>ID entrée : {item.id}</div>
              <div>
                Publié le :{" "}
                {item.published_at
                  ? item.published_at.slice(0, 10)
                  : "En attente de quorum (candidat)"}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Sections spécifiques au genre */}
      {parsed?.kind === "asset" ? (
        <AssetDetailSections
          asset={parsed.data}
          snapshot={snapshot}
          disableWebGLCanvas={disableWebGLCanvas}
        />
      ) : null}

      {parsed?.kind === "material" ? (
        <Card data-testid="catalog-detail-material">
          <CardHeader className="border-b border-[#223042] pb-4">
            <Badge variant="sky" className="w-fit">
              Spécification Matériau PBR
            </Badge>
            <CardTitle className="mt-2 text-lg">
              Paramètres de surface et textures ({parsed.data.pbrClass})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 pt-4 text-xs">
            <div className="flex flex-wrap items-center gap-4 rounded-xl border border-[#223042] bg-[#0b0f14]/80 p-4">
              <span
                className="h-14 w-14 rounded-xl border border-white/20"
                style={{
                  backgroundColor: linearColorToCssRgb(
                    parsed.data.fallback.baseColor,
                  ),
                }}
              />
              <div className="space-y-1 font-mono">
                <div className="text-sm font-semibold text-slate-100">
                  Fallback linéaire : [{parsed.data.fallback.baseColor.join(", ")}] (
                  {linearColorToHex(parsed.data.fallback.baseColor)})
                </div>
                <div className="text-slate-300">
                  Rugosité : {parsed.data.fallback.roughness} · Métallicité :{" "}
                  {parsed.data.fallback.metallic} · Répétition :{" "}
                  {parsed.data.tilingM} m · Résolution :{" "}
                  {parsed.data.resolutionPx} px
                </div>
                <div className="text-slate-400">
                  Source : {parsed.data.source.provider} ({parsed.data.source.license})
                </div>
              </div>
            </div>

            {assetsUsingMaterial.length > 0 ? (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
                  Assets liés à cette classe PBR ({assetsUsingMaterial.length})
                </h3>
                <div className="flex flex-wrap gap-2">
                  {assetsUsingMaterial.map((a) => (
                    <Link
                      key={a.id}
                      href={`/catalog/asset/${a.id}`}
                      className="rounded-lg border border-[#223042] bg-[#101720] px-3 py-1.5 font-mono text-xs text-emerald-300 hover:border-emerald-500/40"
                    >
                      {a.title} ({a.id})
                    </Link>
                  ))}
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {parsed?.kind === "biome_rule" ? (
        <Card data-testid="catalog-detail-biome">
          <CardHeader className="border-b border-[#223042] pb-4">
            <Badge variant="emerald" className="w-fit">
              Règle de biome (Whittaker)
            </Badge>
            <CardTitle className="mt-2 text-lg">
              Couches de sol ({parsed.data.terrainLayers.length}) et dispersion écologique (
              {parsed.data.scatterLayers.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 pt-4 md:grid-cols-2">
            <div className="space-y-2">
              <h3 className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
                Couches de sol (terrainLayers)
              </h3>
              {parsed.data.terrainLayers.map((layer, idx) => (
                <div
                  key={`${layer.materialId}-${idx}`}
                  className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 font-mono text-xs"
                >
                  <div className="font-semibold text-slate-100">
                    {layer.role} →{" "}
                    <Link
                      href={`/catalog/material/${layer.materialId}`}
                      className="text-sky-300 hover:underline"
                    >
                      {layer.materialId}
                    </Link>
                  </div>
                  <div className="mt-1 text-slate-400">
                    poids {layer.weight}
                    {layer.slopeDeg ? ` · pente [${layer.slopeDeg.join("..")}°]` : ""}
                    {layer.altitudeM ? ` · alt [${layer.altitudeM.join("..")} m]` : ""}
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
                Couches de dispersion (scatterLayers)
              </h3>
              {parsed.data.scatterLayers.map((scatter) => (
                <div
                  key={scatter.id}
                  className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 font-mono text-xs"
                >
                  <div className="font-semibold text-emerald-300">
                    {scatter.id} ({scatter.densityPerHa} / ha)
                  </div>
                  <div className="mt-1 text-slate-300">
                    tags : {scatter.assetTags.join(", ")} · espacement ≥{" "}
                    {scatter.minSpacingM} m
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {parsed?.kind === "style_kit" ? (
        <Card data-testid="catalog-detail-style-kit">
          <CardHeader className="border-b border-[#223042] pb-4">
            <Badge variant="amber" className="w-fit">
              Grammaire architecturale
            </Badge>
            <CardTitle className="mt-2 text-lg">
              Grille modulaire {parsed.data.moduleWidthM} m · Hauteur d&apos;étage{" "}
              {parsed.data.floorHeightM} m
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 pt-4 text-xs">
            <div className="space-y-2">
              <h3 className="font-semibold tracking-wider text-slate-400 uppercase">
                Bâtiments monoblocs (prefabs) et mobilier urbain (props)
              </h3>
              <div className="flex flex-wrap gap-2">
                {[...parsed.data.prefabs, ...parsed.data.props].map((assetId) => (
                  <Link
                    key={assetId}
                    href={`/catalog/asset/${assetId}`}
                    className="rounded-lg border border-[#223042] bg-[#101720] px-3 py-1.5 font-mono text-emerald-300 hover:border-emerald-500/40"
                  >
                    {assetId}
                  </Link>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {parsed?.kind === "lighting_preset" ? (
        <Card data-testid="catalog-detail-lighting">
          <CardHeader className="border-b border-[#223042] pb-4">
            <Badge variant="amber" className="w-fit">
              Preset d&apos;éclairage physique
            </Badge>
            <CardTitle className="mt-2 text-lg">
              Heure solaire {parsed.data.timeOfDay} h · Météo {parsed.data.weather}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 pt-4 font-mono text-xs sm:grid-cols-3">
            <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
              Turbidité : {parsed.data.turbidity}
            </div>
            <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
              Densité brouillard : {parsed.data.fogDensity}
            </div>
            <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
              Compensation EV : {parsed.data.exposureCompensationEv}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {parsed?.kind === "generator" ? (
        <Card data-testid="catalog-detail-generator">
          <CardHeader className="border-b border-[#223042] pb-4">
            <Badge variant="sky" className="w-fit">
              Générateur paramétrique Blender
            </Badge>
            <CardTitle className="mt-2 text-lg">
              Module {parsed.data.entrypoint} (déterminisme {parsed.data.determinism})
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            <pre className="overflow-x-auto rounded-xl border border-[#223042] bg-[#0b0f14] p-4 font-mono text-xs text-slate-200">
              {JSON.stringify(parsed.data.paramsSchema, null, 2)}
            </pre>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
