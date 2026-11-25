import Link from "next/link";
import { SOLVER_STAGES } from "@terraloom/contracts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  SectionHeading,
  StatCard,
  buttonStyles,
} from "@/components/ui";
import { DataUnavailableNotice } from "@/components/site/DataUnavailableNotice";
import { getDataSource } from "@/lib/data";
import { loadOrFallback } from "@/lib/data/resilient";
import { getDemoBlueprint } from "@/lib/demo-blueprint";
import { SOLVER_INFO } from "@/lib/engine-client";

/** Données vivantes : rendue à chaque visite, jamais figée (ni lue) à la compilation. */
export const dynamic = "force-dynamic";

/** Invariants que le solveur prouve à chaque calcul (ARCHITECTURE.md §3.3). */
const PROVEN_INVARIANTS = [
  "no_overlap",
  "instances_on_ground",
  "roads_connected",
  "road_grade",
  "spawn_reachable",
  "budget",
] as const;

const CONTRIBUTION_STEPS = [
  {
    step: "1. Réclamation atomique",
    detail: "Le contributor-cli appelle claim_task (SKIP LOCKED) selon ses capacités locales : llm, vision ou blender.",
  },
  {
    step: "2. Recette paramétrique locale",
    detail: "L'IA du contributeur (sa propre clé en variable d'environnement) remplit une AssetRecipe typée — jamais de script bpy libre.",
  },
  {
    step: "3. Normalisation blender-sdk (G1)",
    detail: "Blender headless génère les 4 LOD, UV 512 px/m, sockets, collision et vignettes, puis vérifie la géométrie hors ligne.",
  },
  {
    step: "4. Revues par les pairs (G2/G3) & CDN (G4)",
    detail: "Rejeu déterministe sans crédit IA (metricsHash) et revue visuelle par quorum avant publication statique sur CDN.",
  },
] as const;

const GENERATION_STEPS = [
  {
    step: "1. Intention sans coordonnées",
    detail: "Votre IA (clé en localStorage) ou le mode copier-coller traduit votre prompt en MapBlueprint : archétypes, ancres et relations.",
  },
  {
    step: "2. Solveur en Web Worker (9 étapes)",
    detail: "WorldSolver calcule terrain, hydrologie, biomes, sites, routes, urbanisme, dispersion, éclairage physique et validation.",
  },
  {
    step: "3. Aperçu Three.js instancié",
    detail: "WorldSolution s'affiche en temps réel avec un InstancedMesh par lot, lumière physique et caméras d'exploration.",
  },
  {
    step: "4. World Package universel (.tlw)",
    detail: "Export binaire (height.r16, splat RGBA, lots float32) prêt pour les importeurs Godot 4, Unity 6 et Unreal 5.",
  },
] as const;

const GUARANTEES = [
  {
    title: "0 € de serveur de calcul",
    badge: "Architecture statique",
    variant: "emerald" as const,
    body: "Le catalogue est servi comme un instantané statique. Le solveur tourne dans un Web Worker sur votre appareil et Blender tourne chez les contributeurs.",
  },
  {
    title: "Aucune clé API transmise",
    badge: "Confidentialité",
    variant: "amber" as const,
    body: "Votre clé d'IA reste dans votre navigateur (ou n'est même pas requise grâce au mode copier-coller). Elle ne traverse jamais nos routes ni la base.",
  },
  {
    title: "Déterminisme et invariants prouvés",
    badge: "Mathématiques pures",
    variant: "sky" as const,
    body: "Une graine et un MapBlueprint produisent octet pour octet le même monde, avec preuve automatique de zéro chevauchement et d'accessibilité.",
  },
] as const;

export default async function HomePage() {
  const dataSource = getDataSource();
  const blueprint = getDemoBlueprint();
  const [catalog, { data: queueStats, unavailable }] = await Promise.all([
    dataSource.getCatalogSnapshot(),
    loadOrFallback("accueil", () => dataSource.getQueueStats(), null),
  ]);

  const statItems = [
    {
      label: "Tâches en file",
      value: queueStats?.queued ?? "—",
      detail: "Prêtes à être réclamées via claim_task",
      accent: "emerald" as const,
    },
    {
      label: "Baux actifs",
      value: queueStats?.leased ?? "—",
      detail: "Machines de contributeurs au travail",
      accent: "sky" as const,
    },
    {
      label: "En revue par les pairs",
      value: queueStats?.in_review ?? "—",
      detail: "Rejeu G2 et revue visuelle G3 en cours",
      accent: "amber" as const,
    },
    {
      label: "Acceptées (24 h)",
      value: queueStats?.accepted_24h ?? "—",
      detail: "Contributions validées par quorum",
      accent: "emerald" as const,
    },
    {
      label: "Contributeurs actifs (24 h)",
      value: queueStats?.active_contributors_24h ?? "—",
      detail: "Clés locales et Blender headless",
      accent: "sky" as const,
    },
    {
      label: "Entrées au catalogue",
      value: queueStats?.catalog_published ?? "—",
      detail: `${catalog.assets.length} assets, ${catalog.materials.length} matériaux (instantané)`,
      accent: "default" as const,
    },
  ];

  return (
    <div className="tl-topo-grid">
      {/* Section Héro */}
      <section className="border-b border-[#223042]">
        <div className="mx-auto grid max-w-7xl gap-10 px-4 py-14 sm:px-6 lg:grid-cols-12 lg:items-center lg:px-8 lg:py-20">
          <div className="space-y-6 lg:col-span-7">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="emerald">Boucle ouverte de contribution</Badge>
              <Badge variant="amber">Solveur déterministe dans le navigateur</Badge>
            </div>

            <h1 className="text-4xl font-semibold tracking-tight text-slate-50 sm:text-5xl">
              Des mondes 3D jouables, assemblés par la géométrie à partir d&apos;un catalogue communautaire.
            </h1>

            <p className="max-w-2xl text-base leading-relaxed text-slate-300 sm:text-lg">
              Terraloom sépare strictement la créativité de l&apos;IA et le calcul spatial : les contributeurs
              enrichissent une bibliothèque d&apos;assets standardisés sous Blender, et votre navigateur résout une map
              complète sans chevauchement à partir d&apos;une simple intention.
            </p>

            <div className="flex flex-wrap gap-3">
              <Link href="/studio" className={buttonStyles({ variant: "primary", size: "lg" })}>
                Générer dans le Studio
              </Link>
              <Link href="/catalog" className={buttonStyles({ variant: "outline", size: "lg" })}>
                Explorer le catalogue
              </Link>
              <Link href="/contribute" className={buttonStyles({ variant: "ghost", size: "lg" })}>
                Contribuer au catalogue
              </Link>
              <Link href="/maps" className={buttonStyles({ variant: "ghost", size: "lg" })}>
                Voir les maps
              </Link>
            </div>
          </div>

          <div className="lg:col-span-5">
            <Card elevated className="overflow-hidden">
              <CardHeader className="border-b border-[#223042] pb-4">
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="amber">Monde de démonstration</Badge>
                  <span className="font-mono text-xs text-slate-400">seed {blueprint.seed}</span>
                </div>
                <CardTitle className="mt-2 text-lg">{blueprint.title}</CardTitle>
                <CardDescription className="line-clamp-3">{blueprint.prompt}</CardDescription>
              </CardHeader>

              <CardContent className="space-y-4">
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                    <dt className="text-xs text-slate-400">Taille du monde</dt>
                    <dd className="mt-1 font-mono text-xl font-semibold text-emerald-300">{blueprint.world.sizeM} m</dd>
                  </div>
                  <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                    <dt className="text-xs text-slate-400">Budget d&apos;instances</dt>
                    <dd className="mt-1 font-mono text-xl font-semibold text-sky-300">{blueprint.world.maxInstances.toLocaleString("fr-FR")}</dd>
                  </div>
                  <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                    <dt className="text-xs text-slate-400">Biomes</dt>
                    <dd className="mt-1 font-mono text-base font-medium text-slate-100">
                      {blueprint.climate.biomes.map((b) => b.biomeId).join(" · ")}
                    </dd>
                  </div>
                  <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
                    <dt className="text-xs text-slate-400">Lieux &amp; relations</dt>
                    <dd className="mt-1 font-mono text-base font-medium text-slate-100">
                      {blueprint.settlements.length + blueprint.pois.length} lieux · {blueprint.relations.length} relations
                    </dd>
                  </div>
                </dl>

                <div className="space-y-2">
                  <p className="text-xs font-medium uppercase tracking-wider text-slate-400">
                    Invariants prouvés à chaque calcul ({PROVEN_INVARIANTS.length})
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {PROVEN_INVARIANTS.map((id) => (
                      <Badge key={id} variant="emerald">
                        {id}
                      </Badge>
                    ))}
                  </div>
                </div>
              </CardContent>

              <CardFooter>
                <span>Calculé dans votre navigateur</span>
                <span className="font-mono text-slate-300">{SOLVER_INFO.name} v{SOLVER_INFO.version}</span>
              </CardFooter>
            </Card>
          </div>
        </div>
      </section>

      {/* Section Chiffres en direct de la file */}
      <section className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <SectionHeading
            eyebrow="État de la file communautaire"
            badgeVariant="emerald"
            title="Activité du réseau de contributeurs"
            description="Indicateurs issus de la vue SQL queue_stats (données simulées des contrats tant que Supabase réel n'est pas branché)."
          />
          <Link href="/contribute/tasks" className={buttonStyles({ variant: "outline", size: "sm" })}>
            Voir la file des tâches
          </Link>
        </div>

        {unavailable ? (
          <div className="mt-6">
            <DataUnavailableNotice>
              La base de contributions ne répond pas pour le moment. Le Studio et le catalogue restent utilisables.
            </DataUnavailableNotice>
          </div>
        ) : null}

        <dl className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {statItems.map((item) => (
            <StatCard
              key={item.label}
              label={item.label}
              value={item.value}
              detail={item.detail}
              accent={item.accent}
            />
          ))}
        </dl>
      </section>

      {/* Section Les deux boucles */}
      <section className="border-y border-[#223042] bg-[#0d131b]/80">
        <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
          <SectionHeading
            eyebrow="Architecture biphasée"
            badgeVariant="sky"
            title="Deux boucles indépendantes, reliées par le catalogue statique"
            description="L'IA n'écrit jamais de géométrie ni de coordonnées : elle renseigne des recettes paramétriques côté assets et des intentions spatiales côté maps."
          />

          <div className="mt-10 grid gap-6 lg:grid-cols-2">
            {/* Boucle de contribution */}
            <Card className="border-emerald-500/30">
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="emerald">Boucle de contribution</Badge>
                  <span className="font-mono text-xs text-slate-400">PC du contributeur</span>
                </div>
                <CardTitle className="mt-2 text-xl">Enrichir le catalogue 3D et les règles</CardTitle>
                <CardDescription>
                  Transforme une micro-tâche en asset GLB normalisé (LOD, sockets, UV) validé par les pairs avant
                  mise en ligne sur CDN.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {CONTRIBUTION_STEPS.map((item) => (
                  <div key={item.step} className="rounded-lg border border-[#223042] bg-[#0b0f14]/70 p-3.5">
                    <h4 className="text-sm font-semibold text-emerald-300">{item.step}</h4>
                    <p className="mt-1 text-xs leading-relaxed text-slate-300">{item.detail}</p>
                  </div>
                ))}
              </CardContent>
              <CardFooter>
                <span>G0 Structure · G1 Blender · G2 Rejeu · G3 Vision</span>
                <Link href="/contribute" className="font-medium text-emerald-300 hover:underline">
                  Rejoindre la file →
                </Link>
              </CardFooter>
            </Card>

            {/* Boucle de génération */}
            <Card className="border-amber-500/30">
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="amber">Boucle de génération</Badge>
                  <span className="font-mono text-xs text-slate-400">Navigateur de l&apos;utilisateur</span>
                </div>
                <CardTitle className="mt-2 text-xl">Assembler une map unique depuis une intention</CardTitle>
                <CardDescription>
                  Consomme uniquement l&apos;instantané statique du catalogue : aucune requête à la base pendant le
                  calcul ni la navigation 3D.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {GENERATION_STEPS.map((item) => (
                  <div key={item.step} className="rounded-lg border border-[#223042] bg-[#0b0f14]/70 p-3.5">
                    <h4 className="text-sm font-semibold text-amber-300">{item.step}</h4>
                    <p className="mt-1 text-xs leading-relaxed text-slate-300">{item.detail}</p>
                  </div>
                ))}
                <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/70 p-3">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                    Chaîne déterministe ({SOLVER_STAGES.length} étapes)
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {SOLVER_STAGES.map((stage, idx) => (
                      <Badge key={stage} variant="outline" className="font-mono text-[11px]">
                        {idx + 1}. {stage}
                      </Badge>
                    ))}
                  </div>
                </div>
              </CardContent>
              <CardFooter>
                <span>Export .tlw vers Godot 4 · Unity 6 · Unreal 5</span>
                <Link href="/studio" className="font-medium text-amber-300 hover:underline">
                  Lancer le Studio →
                </Link>
              </CardFooter>
            </Card>
          </div>
        </div>
      </section>

      {/* Section Garanties */}
      <section className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="Contraintes non négociables"
          badgeVariant="sky"
          title="Pensé pour tourner sans serveur de calcul ni risque sur vos clés"
        />

        <div className="mt-8 grid gap-5 md:grid-cols-3">
          {GUARANTEES.map((g) => (
            <Card key={g.title}>
              <CardHeader>
                <Badge variant={g.variant} className="w-fit">
                  {g.badge}
                </Badge>
                <CardTitle className="mt-2">{g.title}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm leading-relaxed text-slate-300">{g.body}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>
    </div>
  );
}
