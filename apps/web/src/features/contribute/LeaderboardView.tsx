"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type {
  CatalogItemRow,
  LeaderboardRow,
  ProfileRow,
  ReviewRow,
  SubmissionRow,
  TaskRow,
} from "@terraloom/contracts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  SectionHeading,
  buttonStyles,
} from "@/components/ui";
import {
  REVIEW_VERDICT_LABELS,
  SUBMISSION_STATUS_LABELS,
  TRUST_LEVEL_SPECS,
  buildContributorProfileSummary,
  getTrustLevelSpec,
  trustLevelBadgeVariant,
  type ContributorProfileSummary,
} from "./contribute-utils";
import {
  reviewVerdictBadgeVariant,
  submissionStatusBadgeVariant,
} from "./TaskDetailPanel";

export interface LeaderboardViewProps {
  leaderboard: readonly LeaderboardRow[];
  profiles: readonly ProfileRow[];
  tasks: readonly TaskRow[];
  submissions: readonly SubmissionRow[];
  reviews: readonly ReviewRow[];
  catalogItems: readonly CatalogItemRow[];
  initialSelectedHandle?: string;
  initialSelectedContributorId?: string;
}

/**
 * Fiche détaillée du profil d'un contributeur : réputation, taux d'acceptation,
 * privilèges de niveau de confiance, soumissions, revues par les pairs et entrées du catalogue.
 */
export function ContributorProfileCard({
  summary,
}: {
  summary: ContributorProfileSummary;
}) {
  const {
    profile,
    leaderboardEntry,
    trustSpec,
    acceptanceRatePercent,
    leasedTasks,
    submissions,
    authoredReviews,
    catalogItems,
  } = summary;

  return (
    <Card
      className="border-emerald-500/35"
      data-testid="contributor-profile-card"
      data-profile-handle={profile.handle}
    >
      <CardHeader className="space-y-3 border-b border-[#223042] pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="emerald">Profil contributeur</Badge>
            <Badge variant={trustLevelBadgeVariant(profile.trust_level)}>
              {trustSpec.label}
            </Badge>
          </div>
          {leaderboardEntry ? (
            <span className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 font-mono text-xs font-semibold text-amber-300">
              Rang #{leaderboardEntry.rank} · +{leaderboardEntry.points_30d} pts (30 j)
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-3.5">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-emerald-500/45 bg-emerald-500/15 font-mono text-base font-bold text-emerald-300 uppercase">
            {profile.handle.slice(0, 2)}
          </span>
          <div>
            <CardTitle className="font-mono text-xl">
              @{profile.handle}
            </CardTitle>
            <CardDescription className="font-mono text-xs text-slate-400">
              ID : {profile.id} · Membre depuis{" "}
              {profile.created_at.slice(0, 10)}
            </CardDescription>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-5 pt-4 text-xs">
        {/* Métriques du profil */}
        <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/90 p-3">
            <dt className="text-[11px] text-slate-400">Réputation</dt>
            <dd
              data-testid="profile-reputation"
              className="mt-1 font-mono text-lg font-semibold text-emerald-300"
            >
              {profile.reputation}
            </dd>
          </div>

          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/90 p-3">
            <dt className="text-[11px] text-slate-400">Acceptées</dt>
            <dd className="mt-1 font-mono text-lg font-semibold text-sky-300">
              {profile.accepted_count}
            </dd>
          </div>

          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/90 p-3">
            <dt className="text-[11px] text-slate-400">Rejetées</dt>
            <dd className="mt-1 font-mono text-lg font-semibold text-rose-300">
              {profile.rejected_count}
            </dd>
          </div>

          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/90 p-3">
            <dt className="text-[11px] text-slate-400">Taux d&apos;accept.</dt>
            <dd
              data-testid="profile-acceptance-rate"
              className="mt-1 font-mono text-lg font-semibold text-emerald-300"
            >
              {acceptanceRatePercent} %
            </dd>
          </div>

          <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/90 p-3">
            <dt className="text-[11px] text-slate-400">Revues pairs</dt>
            <dd className="mt-1 font-mono text-lg font-semibold text-amber-300">
              {profile.review_count}
            </dd>
          </div>
        </dl>

        {/* Quotas & privilèges liés au niveau de confiance */}
        <div className="rounded-xl border border-[#223042] bg-[#0b0f14]/80 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-200">
              Privilèges &amp; garde-fous anti-abus ({trustSpec.shortLabel})
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              max {trustSpec.maxConcurrentLeases} baux simultanés ·{" "}
              {trustSpec.maxDailySubmissions} soum./jour
            </span>
          </div>
          <ul className="mt-2 space-y-1 text-slate-300">
            {trustSpec.privileges.map((priv) => (
              <li key={priv} className="flex items-start gap-1.5">
                <span className="text-emerald-400">✓</span>
                <span>{priv}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Baux actifs */}
        {leasedTasks.length > 0 ? (
          <div
            data-testid="profile-leased-tasks"
            className="space-y-2 rounded-xl border border-sky-500/35 bg-sky-500/10 p-3.5"
          >
            <div className="font-semibold text-sky-200">
              Tâches actuellement en bail ({leasedTasks.length})
            </div>
            <div className="flex flex-wrap gap-2">
              {leasedTasks.map((t) => (
                <Link
                  key={t.id}
                  href={`/contribute/tasks?task=${t.id}`}
                  className="rounded-lg border border-sky-500/40 bg-[#0b0f14] px-3 py-1.5 font-mono text-xs text-sky-300 hover:underline"
                >
                  {t.title} ({t.type_id})
                </Link>
              ))}
            </div>
          </div>
        ) : null}

        {/* Soumissions et Revues rédigées */}
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2" data-testid="profile-submissions-list">
            <h4 className="font-semibold tracking-wider text-slate-400 uppercase">
              Soumissions récentes ({submissions.length})
            </h4>
            {submissions.length === 0 ? (
              <p className="rounded-lg border border-[#223042] bg-[#0b0f14]/70 p-3 text-slate-400">
                Aucune soumission dans l&apos;historique actif.
              </p>
            ) : (
              submissions.map(({ submission, task }) => (
                <div
                  key={submission.id}
                  className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge
                      variant={submissionStatusBadgeVariant(submission.status)}
                    >
                      {SUBMISSION_STATUS_LABELS[submission.status]}
                    </Badge>
                    <span className="font-mono text-[11px] text-slate-400">
                      ✓ {submission.accept_votes} / ✕ {submission.reject_votes}{" "}
                      (quorum {submission.quorum})
                    </span>
                  </div>
                  <div className="mt-1.5">
                    {task ? (
                      <Link
                        href={`/contribute/tasks?task=${task.id}`}
                        className="font-semibold text-slate-100 hover:text-emerald-300 hover:underline"
                      >
                        {task.title}
                      </Link>
                    ) : (
                      <span className="font-mono text-slate-200">
                        Tâche {submission.task_id.slice(-8)}
                      </span>
                    )}
                  </div>
                  {submission.model_info ? (
                    <div className="mt-1 font-mono text-[11px] text-slate-400">
                      Modèle : {submission.model_info.provider}/
                      {submission.model_info.model}
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </div>

          <div className="space-y-2" data-testid="profile-reviews-list">
            <h4 className="font-semibold tracking-wider text-slate-400 uppercase">
              Revues de pairs rédigées ({authoredReviews.length})
            </h4>
            {authoredReviews.length === 0 ? (
              <p className="rounded-lg border border-[#223042] bg-[#0b0f14]/70 p-3 text-slate-400">
                Aucune revue enregistrée dans l&apos;échantillon récent.
              </p>
            ) : (
              authoredReviews.map(({ review, task, averageScore }) => (
                <div
                  key={review.id}
                  className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant={reviewVerdictBadgeVariant(review.verdict)}>
                      {REVIEW_VERDICT_LABELS[review.verdict]}
                    </Badge>
                    {averageScore !== null ? (
                      <span className="font-mono text-amber-300">
                        ★ {averageScore.toFixed(1)} / 5
                      </span>
                    ) : null}
                  </div>
                  {task ? (
                    <div className="mt-1.5">
                      <Link
                        href={`/contribute/tasks?task=${task.id}`}
                        className="font-semibold text-slate-100 hover:text-emerald-300 hover:underline"
                      >
                        {task.title}
                      </Link>
                    </div>
                  ) : null}
                  {review.notes ? (
                    <p className="mt-1 text-slate-300 italic">
                      « {review.notes} »
                    </p>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </div>

        {/* Entrées du catalogue créées par ce contributeur */}
        <div className="space-y-2" data-testid="profile-catalog-items">
          <h4 className="font-semibold tracking-wider text-slate-400 uppercase">
            Créations au catalogue ({catalogItems.length})
          </h4>
          {catalogItems.length === 0 ? (
            <p className="rounded-lg border border-[#223042] bg-[#0b0f14]/70 p-3 text-slate-400">
              Aucune entrée publiée sous cet identifiant.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {catalogItems.map((item) => (
                <Link
                  key={`${item.kind}:${item.slug}`}
                  href={`/catalog/${item.kind}/${item.slug}`}
                  data-testid={`profile-catalog-link-${item.slug}`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#223042] bg-[#101720] px-3 py-1.5 text-xs text-slate-200 hover:border-emerald-500/40 hover:text-emerald-300"
                >
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {item.kind}
                  </Badge>
                  <span className="font-medium">{item.title}</span>
                  <span className="font-mono text-[11px] text-amber-300">
                    ★ {item.quality_score.toFixed(1)}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Vue complète du classement des contributeurs (`/leaderboard`) et explorateur de profils.
 */
export function LeaderboardView({
  leaderboard,
  profiles,
  tasks,
  submissions,
  reviews,
  catalogItems,
  initialSelectedHandle,
  initialSelectedContributorId,
}: LeaderboardViewProps) {
  const [trustFilter, setTrustFilter] = useState<number | undefined>(undefined);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedProfileId, setSelectedProfileId] = useState<
    string | undefined
  >(() => {
    if (initialSelectedContributorId) {
      return initialSelectedContributorId;
    }
    if (initialSelectedHandle) {
      const normalized = initialSelectedHandle.trim().toLowerCase();
      const found = profiles.find(
        (p) => p.handle.toLowerCase() === normalized,
      );
      if (found) return found.id;
    }
    return leaderboard[0]?.contributor_id ?? profiles[0]?.id;
  });

  const profileById = useMemo(
    () => new Map(profiles.map((p) => [p.id, p])),
    [profiles],
  );

  const filteredLeaderboard = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return leaderboard.filter((row) => {
      if (trustFilter !== undefined && row.trust_level !== trustFilter) {
        return false;
      }
      if (q.length > 0 && !row.handle.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [leaderboard, trustFilter, searchQuery]);

  const activeProfile = useMemo(() => {
    if (selectedProfileId && profileById.has(selectedProfileId)) {
      return profileById.get(selectedProfileId)!;
    }
    const firstRow = filteredLeaderboard[0] ?? leaderboard[0];
    if (firstRow && profileById.has(firstRow.contributor_id)) {
      return profileById.get(firstRow.contributor_id)!;
    }
    return profiles[0] ?? null;
  }, [selectedProfileId, profileById, filteredLeaderboard, leaderboard, profiles]);

  const activeProfileSummary = useMemo(() => {
    if (!activeProfile) return null;
    return buildContributorProfileSummary(
      activeProfile,
      leaderboard,
      tasks,
      submissions,
      reviews,
      catalogItems,
    );
  }, [
    activeProfile,
    leaderboard,
    tasks,
    submissions,
    reviews,
    catalogItems,
  ]);

  const podium = leaderboard.slice(0, 3);

  return (
    <div className="space-y-10" data-testid="leaderboard-view">
      {/* En-tête */}
      <div className="flex flex-col justify-between gap-4 border-b border-[#223042] pb-6 lg:flex-row lg:items-end">
        <SectionHeading
          eyebrow="Réputation & Niveaux de confiance N0 → N3"
          badgeVariant="emerald"
          title="Classement communautaire & Profils des contributeurs"
          description="La réputation récompense les soumissions acceptées au quorum et les revues par les pairs alignées sur la décision finale."
        />

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/contribute"
            className={buttonStyles({ variant: "outline", size: "sm" })}
          >
            Guide CLI &amp; Fonctionnement
          </Link>
          <Link
            href="/contribute/tasks"
            className={buttonStyles({ variant: "primary", size: "sm" })}
          >
            File de tâches en direct
          </Link>
        </div>
      </div>

      {/* Podium Top 3 */}
      <div
        className="grid gap-4 md:grid-cols-3"
        data-testid="leaderboard-podium"
      >
        {podium.map((entry) => {
          const isSelected = activeProfile?.id === entry.contributor_id;
          const trustSpec = getTrustLevelSpec(entry.trust_level);

          return (
            <Card
              key={entry.contributor_id}
              data-testid={`podium-card-${entry.handle}`}
              className={`transition-colors ${
                isSelected
                  ? "border-emerald-400 ring-1 ring-emerald-500/40"
                  : "hover:border-[#31445c]"
              }`}
            >
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <Badge
                    variant={
                      entry.rank === 1
                        ? "amber"
                        : entry.rank === 2
                          ? "sky"
                          : "emerald"
                    }
                    className="font-mono"
                  >
                    #{entry.rank} du classement
                  </Badge>
                  <Badge variant={trustLevelBadgeVariant(entry.trust_level)}>
                    {trustSpec.shortLabel}
                  </Badge>
                </div>
                <CardTitle className="mt-2 font-mono text-lg">
                  <button
                    type="button"
                    onClick={() => setSelectedProfileId(entry.contributor_id)}
                    className="hover:text-emerald-300 hover:underline"
                  >
                    @{entry.handle}
                  </button>
                </CardTitle>
              </CardHeader>

              <CardContent className="space-y-3 text-xs">
                <dl className="grid grid-cols-3 gap-2 text-center font-mono">
                  <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-2">
                    <dt className="text-[10px] text-slate-400">Réputation</dt>
                    <dd className="mt-0.5 text-sm font-semibold text-emerald-300">
                      {entry.reputation}
                    </dd>
                  </div>
                  <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-2">
                    <dt className="text-[10px] text-slate-400">30 jours</dt>
                    <dd className="mt-0.5 text-sm font-semibold text-amber-300">
                      +{entry.points_30d}
                    </dd>
                  </div>
                  <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-2">
                    <dt className="text-[10px] text-slate-400">Acceptées</dt>
                    <dd className="mt-0.5 text-sm font-semibold text-sky-300">
                      {entry.accepted_count}
                    </dd>
                  </div>
                </dl>

                <button
                  type="button"
                  onClick={() => setSelectedProfileId(entry.contributor_id)}
                  data-testid={`inspect-profile-btn-${entry.handle}`}
                  className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] py-1.5 font-medium text-emerald-300 transition-colors hover:border-emerald-500/40"
                >
                  Inspecter le profil complet →
                </button>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Tableau du classement + Fiche profil détaillée */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Colonne gauche : Tableau filtrable */}
        <Card className="lg:col-span-6" data-testid="leaderboard-table-card">
          <CardHeader className="space-y-3 border-b border-[#223042] pb-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">
                Classement général ({filteredLeaderboard.length})
              </CardTitle>
              <Badge variant="outline" className="font-mono">
                vue SQL : leaderboard
              </Badge>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="search"
                aria-label="Rechercher un contributeur par pseudo"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Rechercher un pseudo (@handle)…"
                data-testid="leaderboard-search-input"
                className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
              />

              <select
                aria-label="Filtrer par niveau de confiance"
                value={trustFilter ?? ""}
                onChange={(e) =>
                  setTrustFilter(
                    e.target.value === "" ? undefined : Number(e.target.value),
                  )
                }
                data-testid="leaderboard-trust-select"
                className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-1.5 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
              >
                <option value="">Tous les niveaux de confiance</option>
                {TRUST_LEVEL_SPECS.map((spec) => (
                  <option key={spec.level} value={spec.level}>
                    {spec.label}
                  </option>
                ))}
              </select>
            </div>
          </CardHeader>

          <CardContent className="pt-4">
            {filteredLeaderboard.length === 0 ? (
              <EmptyState
                compact
                data-testid="leaderboard-empty-state"
                badge={leaderboard.length === 0 ? "Classement vide" : "Aucun contributeur correspondant"}
                badgeVariant={leaderboard.length === 0 ? "sky" : "amber"}
                title={
                  leaderboard.length === 0
                    ? "Aucun contributeur n'est encore classé"
                    : "Aucun contributeur ne correspond à ces filtres"
                }
                description={
                  leaderboard.length === 0
                    ? "Le classement se remplit dès que les premières soumissions sont acceptées au quorum."
                    : "Essayez un autre pseudo ou réinitialisez le niveau de confiance."
                }
                action={
                  leaderboard.length === 0 ? undefined : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSearchQuery("");
                        setTrustFilter(undefined);
                      }}
                    >
                      Afficher tout le classement
                    </Button>
                  )
                }
              />
            ) : (
            <div className="overflow-x-auto">
              <table
                className="w-full text-left text-xs"
                data-testid="leaderboard-table"
              >
                <thead>
                  <tr className="border-b border-[#223042] text-[11px] uppercase tracking-wider text-slate-400">
                    <th className="pb-2.5 pr-2">Rang</th>
                    <th className="pb-2.5 px-2">Contributeur</th>
                    <th className="pb-2.5 px-2">Confiance</th>
                    <th className="pb-2.5 px-2 text-right">Réputation</th>
                    <th className="pb-2.5 px-2 text-right">30 j</th>
                    <th className="pb-2.5 pl-2 text-right">Accept. / Rev.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1b2636]">
                  {filteredLeaderboard.map((row) => {
                    const isSelected =
                      activeProfile?.id === row.contributor_id;
                    const trustSpec = getTrustLevelSpec(row.trust_level);

                    return (
                      <tr
                        key={row.contributor_id}
                        data-testid={`leaderboard-row-${row.handle}`}
                        onClick={() =>
                          setSelectedProfileId(row.contributor_id)
                        }
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? "bg-emerald-500/15"
                            : "hover:bg-slate-800/40"
                        }`}
                      >
                        <td className="py-3 pr-2 font-mono font-semibold text-amber-300">
                          #{row.rank}
                        </td>
                        <td className="py-3 px-2 font-mono font-semibold text-slate-100">
                          <button
                            type="button"
                            aria-pressed={isSelected}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedProfileId(row.contributor_id);
                            }}
                            className="text-left hover:text-emerald-300 hover:underline"
                          >
                            @{row.handle}
                          </button>
                        </td>
                        <td className="py-3 px-2">
                          <Badge
                            variant={trustLevelBadgeVariant(row.trust_level)}
                          >
                            {trustSpec.shortLabel}
                          </Badge>
                        </td>
                        <td className="py-3 px-2 text-right font-mono font-semibold text-emerald-300">
                          {row.reputation}
                        </td>
                        <td className="py-3 px-2 text-right font-mono text-sky-300">
                          +{row.points_30d}
                        </td>
                        <td className="py-3 pl-2 text-right font-mono text-slate-300">
                          {row.accepted_count} / {row.review_count}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            )}
          </CardContent>
        </Card>

        {/* Colonne droite : Fiche Profil détaillée */}
        <div className="lg:col-span-6">
          {activeProfileSummary ? (
            <ContributorProfileCard summary={activeProfileSummary} />
          ) : null}
        </div>
      </div>

      {/* Barème des niveaux de confiance N0 → N3 */}
      <div className="space-y-4" data-testid="trust-levels-section">
        <SectionHeading
          eyebrow="Gouvernance par le mérite"
          badgeVariant="sky"
          title="Échelle de confiance automatique et règles de quorum"
          description="Aucun administrateur manuel n'est requis au quotidien : la base ajuste automatiquement le niveau de confiance selon la réputation et l'alignement des revues."
        />

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {TRUST_LEVEL_SPECS.map((spec) => (
            <Card
              key={spec.level}
              data-testid={`trust-level-card-${spec.level}`}
            >
              <CardHeader className="border-b border-[#223042] pb-3">
                <div className="flex items-center justify-between gap-2">
                  <Badge variant={trustLevelBadgeVariant(spec.level)}>
                    {spec.shortLabel}
                  </Badge>
                  <span className="font-mono text-xs text-slate-400">
                    ≥ {spec.minReputation} pts
                  </span>
                </div>
                <CardTitle className="mt-2 text-sm">{spec.label}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 pt-3 text-xs">
                <div className="rounded border border-[#1e293b] bg-[#0b0f14] p-2 font-mono text-[11px] text-slate-300">
                  <div>Baux simultanés : {spec.maxConcurrentLeases}</div>
                  <div>Plafond quotidien : {spec.maxDailySubmissions}/j</div>
                </div>
                <ul className="space-y-1 text-[11px] text-slate-400">
                  {spec.privileges.map((p) => (
                    <li key={p} className="flex items-start gap-1">
                      <span className="text-emerald-400">·</span>
                      <span>{p}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
