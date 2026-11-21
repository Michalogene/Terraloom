import Link from "next/link";
import type {
  LeaderboardRow,
  ProfileRow,
  QueueStatsRow,
  ReviewRow,
  SubmissionRow,
  TaskRow,
  TaskTypeRow,
} from "@terraloom/contracts";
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
import { CliSetupGuide } from "./CliSetupGuide";
import { trustLevelBadgeVariant } from "./contribute-utils";
import { taskStatusBadgeVariant } from "./TaskDetailPanel";
import {
  CAPABILITY_SHORT_LABELS,
  TASK_KIND_LABELS,
  TASK_STATUS_LABELS,
  getTrustLevelSpec,
} from "./contribute-utils";

export interface ContributeOverviewProps {
  queueStats: QueueStatsRow;
  taskTypes: readonly TaskTypeRow[];
  tasks: readonly TaskRow[];
  submissions: readonly SubmissionRow[];
  reviews: readonly ReviewRow[];
  leaderboard: readonly LeaderboardRow[];
  profiles: readonly ProfileRow[];
}

const INFINITE_GROWTH_GUARDRAILS = [
  {
    title: "1. Aucune auto-amplification",
    detail:
      "Une méta-tâche (meta.gap_analysis) ne peut matérialiser que des tâches de production autorisées (jamais de méta-tâche ni de tâche de revue).",
  },
  {
    title: "2. Dédoublonnage exact et par trigrammes",
    detail:
      "Chaque proposition est filtrée par clé unique (dedupe_key) et similarité de trigrammes SQL contre la file de tâches ET le catalogue existant.",
  },
  {
    title: "3. Plafond et priorité bornée",
    detail:
      "Le nombre de propositions par méta-tâche est plafonné (maxProposals ≤ 50) et leur priorité est bornée par materialize_proposals.",
  },
  {
    title: "4. Contre-pression automatique",
    detail:
      "Tant que la file de production reste au-dessus de queue_low_watermark, aucune méta-tâche n'est créée : zéro travail inventé inutilement.",
  },
] as const;

/**
 * Vue principale de la page Contribuer (`/contribute`) : explication du protocole
 * sans serveur d'IA, installation du CLI, catalogue des types de tâches, aperçu de
 * la file en direct et aperçu du classement.
 */
export function ContributeOverview({
  queueStats,
  taskTypes,
  tasks,
  submissions,
  reviews,
  leaderboard,
}: ContributeOverviewProps) {
  const featuredTasks = tasks.slice(0, 6);
  const topContributors = leaderboard.slice(0, 5);

  return (
    <div className="space-y-14" data-testid="contribute-overview">
      {/* En-tête Héro Contribuer */}
      <section className="border-b border-[#223042] pb-10">
        <div className="grid gap-8 lg:grid-cols-12 lg:items-center">
          <div className="space-y-5 lg:col-span-7">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="emerald">Boucle ouverte de contribution</Badge>
              <Badge variant="amber">Clés 100 % locales</Badge>
              <Badge variant="sky">Rejeu G2 sans crédit IA</Badge>
            </div>

            <h1 className="text-3xl font-semibold tracking-tight text-slate-50 sm:text-4xl">
              Enrichissez le catalogue 3D communautaire depuis votre machine, sans jamais exposer vos clés.
            </h1>

            <p className="text-sm leading-relaxed text-slate-300 sm:text-base">
              Le <code className="font-mono text-emerald-300">@terraloom/contributor-cli</code> réclame des micro-tâches atomiques sur Supabase, utilise votre propre IA en local (ou uniquement Blender en mode rejeu déterministe 0 €), normalise les maillages et soumet le résultat à la revue par les pairs.
            </p>

            <div className="flex flex-wrap gap-3">
              <Link
                href="/contribute/tasks"
                data-testid="contribute-hero-tasks-link"
                className={buttonStyles({ variant: "primary", size: "lg" })}
              >
                Explorer la file de tâches ({tasks.length})
              </Link>
              <Link
                href="/leaderboard"
                data-testid="contribute-hero-leaderboard-link"
                className={buttonStyles({ variant: "outline", size: "lg" })}
              >
                Voir le classement &amp; les profils
              </Link>
              <Link
                href="/catalog"
                className={buttonStyles({ variant: "ghost", size: "lg" })}
              >
                Inspecter le catalogue
              </Link>
            </div>
          </div>

          <div className="lg:col-span-5">
            <dl
              className="grid grid-cols-2 gap-3"
              data-testid="contribute-live-stats"
            >
              <StatCard
                label="En file (queued)"
                value={queueStats.queued}
                detail="Prêtes à réclamer"
                accent="emerald"
              />
              <StatCard
                label="Baux actifs"
                value={queueStats.leased}
                detail="En cours de calcul"
                accent="sky"
              />
              <StatCard
                label="En revue"
                value={queueStats.in_review}
                detail={`${submissions.length} soum. · ${reviews.length} revues`}
                accent="amber"
              />
              <StatCard
                label="Acceptées (24 h)"
                value={queueStats.accepted_24h}
                detail={`${queueStats.active_contributors_24h} contributeurs actifs`}
                accent="emerald"
              />
            </dl>
          </div>
        </div>
      </section>

      {/* Guide d'installation CLI + Garanties clés locales + Niveaux A/B/C + Portes G0-G4 */}
      <CliSetupGuide taskTypes={taskTypes} />

      {/* Cycle de vie SQL et Croissance infinie auto-entretenue */}
      <section
        className="grid gap-6 lg:grid-cols-2"
        data-testid="contribute-lifecycle-section"
      >
        <Card className="border-sky-500/30">
          <CardHeader className="border-b border-[#223042] pb-4">
            <Badge variant="sky" className="w-fit">
              Défi 3 — Attribution sans collision
            </Badge>
            <CardTitle className="mt-2 text-lg">
              Cycle de vie d&apos;une tâche et verrouillage SKIP LOCKED
            </CardTitle>
            <CardDescription>
              Deux contributeurs simultanés ne reçoivent jamais la même tâche et aucun n&apos;attend l&apos;autre.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-3 pt-4 text-xs">
            <div className="rounded-lg border border-[#223042] bg-[#070a0e] p-3 font-mono text-[11px] text-emerald-300">
              queued ──(claim_task SKIP LOCKED)──► leased ──(submit_task)──► submitted ──(quorum)──► accepted ──► CDN
            </div>

            <ul className="space-y-2 text-slate-300">
              <li>
                <strong className="text-slate-100">Bail minuté (lease_seconds) :</strong>{" "}
                prolongé par <code className="font-mono text-sky-300">heartbeat_task</code> ; un bail expiré retourne automatiquement en file au prochain <code className="font-mono">claim_task</code> sans tâche cron.
              </li>
              <li>
                <strong className="text-slate-100">Écriture par RPC uniquement :</strong>{" "}
                RLS activée partout, privilèges d&apos;écriture directe révoqués, 4 fonctions <code className="font-mono">security definer</code>.
              </li>
              <li>
                <strong className="text-slate-100">Quorum de pairs :</strong>{" "}
                chaque soumission engendre <code className="font-mono">review_quorum</code> tâches de revue. En cas d&apos;égalité, un relecteur de départage est ajouté automatiquement.
              </li>
            </ul>
          </CardContent>
        </Card>

        <Card className="border-amber-500/30">
          <CardHeader className="border-b border-[#223042] pb-4">
            <Badge variant="amber" className="w-fit">
              Croissance infinie à 0 € de serveur IA
            </Badge>
            <CardTitle className="mt-2 text-lg">
              Auto-expansion par méta-tâches (meta.gap_analysis &amp; taxonomy_expand)
            </CardTitle>
            <CardDescription>
              Quand la file passe sous queue_low_watermark, la base crée elle-même une méta-tâche contenant la matrice catalog_coverage.
            </CardDescription>
          </CardHeader>

          <CardContent className="grid gap-2.5 pt-4 text-xs sm:grid-cols-2">
            {INFINITE_GROWTH_GUARDRAILS.map((g) => (
              <div
                key={g.title}
                className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3"
              >
                <div className="font-semibold text-amber-300">{g.title}</div>
                <p className="mt-1 leading-relaxed text-slate-300">
                  {g.detail}
                </p>
              </div>
            ))}
          </CardContent>
        </Card>
      </section>

      {/* Répertoire des 11 types de micro-tâches */}
      <section className="space-y-4" data-testid="contribute-task-types-section">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
          <SectionHeading
            eyebrow={`${taskTypes.length} types de tâches protocolaires`}
            badgeVariant="emerald"
            title="Répertoire des micro-tâches disponibles"
            description="Chaque type déclare ses capacités matérielles requises, son quorum de revue, son bail et sa récompense en réputation."
          />
          <Link
            href="/contribute/tasks"
            className={buttonStyles({ variant: "outline", size: "sm" })}
          >
            Filtrer dans la file en direct →
          </Link>
        </div>

        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {taskTypes.map((tt) => (
            <Card
              key={tt.id}
              data-testid={`task-type-card-${tt.id}`}
              className="flex flex-col justify-between"
            >
              <CardHeader className="space-y-2 pb-3">
                <div className="flex items-center justify-between gap-2">
                  <Badge
                    variant={
                      tt.kind === "generate"
                        ? "emerald"
                        : tt.kind === "review"
                          ? "sky"
                          : "amber"
                    }
                  >
                    {TASK_KIND_LABELS[tt.kind]}
                  </Badge>
                  <span className="font-mono text-xs font-semibold text-emerald-300">
                    +{tt.reward_points} pts
                  </span>
                </div>
                <div>
                  <CardTitle className="text-base">{tt.title}</CardTitle>
                  <p className="font-mono text-xs text-slate-400">{tt.id}</p>
                </div>
                <CardDescription className="text-xs">
                  {tt.description}
                </CardDescription>
              </CardHeader>

              <CardContent className="space-y-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  {tt.capabilities.map((cap) => (
                    <Badge key={cap} variant="outline" className="font-mono">
                      {CAPABILITY_SHORT_LABELS[cap]}
                    </Badge>
                  ))}
                  <Badge variant="default" className="font-mono">
                    quorum {tt.review_quorum}
                  </Badge>
                  <Badge variant="default" className="font-mono">
                    N{tt.min_trust_level}+
                  </Badge>
                </div>
              </CardContent>

              <CardFooter className="text-xs">
                <span className="font-mono text-slate-400">
                  bail {Math.round(tt.lease_seconds / 60)} min
                </span>
                <Link
                  href={`/contribute/tasks?type=${tt.id}`}
                  className="font-medium text-emerald-300 hover:underline"
                >
                  Voir les tâches →
                </Link>
              </CardFooter>
            </Card>
          ))}
        </div>
      </section>

      {/* Aperçu de la file en direct + Aperçu du classement */}
      <section className="grid gap-6 lg:grid-cols-12">
        {/* Aperçu des tâches */}
        <Card
          className="lg:col-span-7"
          data-testid="contribute-tasks-preview"
        >
          <CardHeader className="border-b border-[#223042] pb-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <Badge variant="emerald">File en direct</Badge>
                <CardTitle className="mt-2 text-lg">
                  Tâches récentes et soumissions en cours
                </CardTitle>
              </div>
              <Link
                href="/contribute/tasks"
                className={buttonStyles({ variant: "primary", size: "sm" })}
              >
                Ouvrir toute la file ({tasks.length})
              </Link>
            </div>
          </CardHeader>

          <CardContent className="divide-y divide-[#1b2636] pt-2 text-xs">
            {featuredTasks.map((task) => (
              <div
                key={task.id}
                className="flex flex-wrap items-center justify-between gap-2 py-3"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant={taskStatusBadgeVariant(task.status)}>
                      {TASK_STATUS_LABELS[task.status]}
                    </Badge>
                    <span className="font-mono text-slate-400">
                      {task.type_id}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">
                      P{task.priority}
                    </span>
                  </div>
                  <div className="font-semibold text-slate-100">
                    {task.title}
                  </div>
                </div>

                <Link
                  href={`/contribute/tasks?task=${task.id}`}
                  data-testid={`preview-task-link-${task.id}`}
                  className="rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-1.5 font-mono text-xs text-emerald-300 hover:border-emerald-500/40"
                >
                  Inspecter →
                </Link>
              </div>
            ))}
          </CardContent>
        </Card>

        {/* Aperçu du classement */}
        <Card
          className="lg:col-span-5"
          data-testid="contribute-leaderboard-preview"
        >
          <CardHeader className="border-b border-[#223042] pb-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <Badge variant="amber">Top contributeurs</Badge>
                <CardTitle className="mt-2 text-lg">
                  Classement &amp; Profils
                </CardTitle>
              </div>
              <Link
                href="/leaderboard"
                className={buttonStyles({ variant: "outline", size: "sm" })}
              >
                Classement complet →
              </Link>
            </div>
          </CardHeader>

          <CardContent className="divide-y divide-[#1b2636] pt-2 text-xs">
            {topContributors.map((entry) => {
              const trustSpec = getTrustLevelSpec(entry.trust_level);
              return (
                <div
                  key={entry.contributor_id}
                  className="flex items-center justify-between gap-2 py-3"
                >
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono font-semibold text-amber-300">
                      #{entry.rank}
                    </span>
                    <div>
                      <Link
                        href={`/leaderboard?handle=${entry.handle}`}
                        className="font-mono font-semibold text-slate-100 hover:text-emerald-300 hover:underline"
                      >
                        @{entry.handle}
                      </Link>
                      <div className="text-[11px] text-slate-400">
                        {entry.accepted_count} acceptées · {entry.review_count} revues
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Badge variant={trustLevelBadgeVariant(entry.trust_level)}>
                      {trustSpec.shortLabel}
                    </Badge>
                    <span className="font-mono font-semibold text-emerald-300">
                      {entry.reputation} pts
                    </span>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
