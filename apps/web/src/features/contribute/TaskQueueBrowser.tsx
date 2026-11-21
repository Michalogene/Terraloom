"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type {
  Capability,
  ProfileRow,
  QueueStatsRow,
  ReviewRow,
  SubmissionRow,
  TaskKind,
  TaskRow,
  TaskStatus,
  TaskTypeId,
  TaskTypeRow,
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
  StatCard,
  buttonStyles,
} from "@/components/ui";
import {
  TaskDetailPanel,
  taskStatusBadgeVariant,
} from "./TaskDetailPanel";
import {
  ALL_CAPABILITIES,
  ALL_TASK_KINDS,
  ALL_TASK_ORIGINS,
  ALL_TASK_STATUSES,
  CAPABILITY_LABELS,
  CAPABILITY_SHORT_LABELS,
  TASK_KIND_LABELS,
  TASK_ORIGIN_LABELS,
  TASK_STATUS_LABELS,
  buildEnrichedTaskDetail,
  extractTaskQueueFacets,
  filterTasks,
  isZeroAiTask,
  type ExtendedTaskFilter,
} from "./contribute-utils";

export interface TaskQueueBrowserProps {
  queueStats: QueueStatsRow;
  tasks: readonly TaskRow[];
  taskTypes: readonly TaskTypeRow[];
  submissions: readonly SubmissionRow[];
  reviews: readonly ReviewRow[];
  profiles: readonly ProfileRow[];
  initialFilter?: ExtendedTaskFilter;
  initialSelectedTaskId?: string;
}

/**
 * Explorateur en direct de la file de micro-tâches (`/contribute/tasks`)
 * avec filtrage multicritère et inspection détaillée de la tâche et de ses revues.
 */
export function TaskQueueBrowser({
  queueStats,
  tasks,
  taskTypes,
  submissions,
  reviews,
  profiles,
  initialFilter,
  initialSelectedTaskId,
}: TaskQueueBrowserProps) {
  const [statusFilter, setStatusFilter] = useState<TaskStatus | undefined>(
    initialFilter?.status,
  );
  const [kindFilter, setKindFilter] = useState<TaskKind | undefined>(
    initialFilter?.kind,
  );
  const [typeFilter, setTypeFilter] = useState<TaskTypeId | undefined>(
    initialFilter?.typeId,
  );
  const [capabilityFilter, setCapabilityFilter] = useState<
    Capability | undefined
  >(initialFilter?.capability);
  const [originFilter, setOriginFilter] = useState<
    TaskRow["origin"] | undefined
  >(initialFilter?.origin);
  const [zeroAiOnly, setZeroAiOnly] = useState<boolean>(
    initialFilter?.zeroAiOnly ?? false,
  );
  const [searchQuery, setSearchQuery] = useState<string>(
    initialFilter?.search ?? "",
  );
  const [selectedTaskId, setSelectedTaskId] = useState<string | undefined>(
    initialSelectedTaskId,
  );

  const taskTypeById = useMemo(
    () => new Map(taskTypes.map((tt) => [tt.id, tt])),
    [taskTypes],
  );

  const profileById = useMemo(
    () => new Map(profiles.map((p) => [p.id, p])),
    [profiles],
  );

  const facets = useMemo(
    () => extractTaskQueueFacets(tasks, taskTypes),
    [tasks, taskTypes],
  );

  const activeFilter = useMemo<ExtendedTaskFilter>(
    () => ({
      status: statusFilter,
      kind: kindFilter,
      typeId: typeFilter,
      capability: capabilityFilter,
      origin: originFilter,
      zeroAiOnly,
      search: searchQuery,
    }),
    [
      statusFilter,
      kindFilter,
      typeFilter,
      capabilityFilter,
      originFilter,
      zeroAiOnly,
      searchQuery,
    ],
  );

  const filteredTasks = useMemo(
    () => filterTasks(tasks, taskTypes, activeFilter),
    [tasks, taskTypes, activeFilter],
  );

  const hasActiveFilters = Boolean(
    statusFilter ||
      kindFilter ||
      typeFilter ||
      capabilityFilter ||
      originFilter ||
      zeroAiOnly ||
      searchQuery.trim().length > 0,
  );

  const resetAllFilters = () => {
    setStatusFilter(undefined);
    setKindFilter(undefined);
    setTypeFilter(undefined);
    setCapabilityFilter(undefined);
    setOriginFilter(undefined);
    setZeroAiOnly(false);
    setSearchQuery("");
  };

  // Tâche active dans le panneau de détail : celle explicitement sélectionnée si présente, sinon la 1re filtrée
  const effectiveTaskId = useMemo(() => {
    if (selectedTaskId && tasks.some((t) => t.id === selectedTaskId)) {
      return selectedTaskId;
    }
    return filteredTasks[0]?.id ?? tasks[0]?.id;
  }, [selectedTaskId, filteredTasks, tasks]);

  const activeTaskDetail = useMemo(() => {
    if (!effectiveTaskId) return null;
    return buildEnrichedTaskDetail(
      effectiveTaskId,
      tasks,
      taskTypes,
      submissions,
      reviews,
      profiles,
    );
  }, [effectiveTaskId, tasks, taskTypes, submissions, reviews, profiles]);

  return (
    <div className="space-y-8" data-testid="task-queue-browser">
      {/* En-tête et navigation */}
      <div className="flex flex-col justify-between gap-4 border-b border-[#223042] pb-6 lg:flex-row lg:items-end">
        <SectionHeading
          eyebrow="Protocole claim_task (SKIP LOCKED)"
          badgeVariant="emerald"
          title="File de micro-tâches en direct & revues par les pairs"
          description="Inspectez les tâches en attente, les baux actifs, les soumissions des contributeurs et les grilles de notation G2/G3."
        />

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/contribute"
            className={buttonStyles({ variant: "outline", size: "sm" })}
          >
            ← Guide CLI &amp; Fonctionnement
          </Link>
          <Link
            href="/leaderboard"
            className={buttonStyles({ variant: "primary", size: "sm" })}
          >
            Classement &amp; Profils
          </Link>
        </div>
      </div>

      {/* Statistiques en direct de la file */}
      <dl
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6"
        data-testid="task-queue-stats"
      >
        <StatCard
          label="En file (queued)"
          value={queueStats.queued}
          detail="Prêtes pour claim_task"
          accent="emerald"
        />
        <StatCard
          label="En bail (leased)"
          value={queueStats.leased}
          detail="Agents locaux actifs"
          accent="sky"
        />
        <StatCard
          label="En revue"
          value={queueStats.in_review}
          detail="Quorum G2 / G3"
          accent="amber"
        />
        <StatCard
          label="Acceptées (24 h)"
          value={queueStats.accepted_24h}
          detail="Validées au quorum"
          accent="emerald"
        />
        <StatCard
          label="Contributeurs (24 h)"
          value={queueStats.active_contributors_24h}
          detail="Machines connectées"
          accent="sky"
        />
        <StatCard
          label="Catalogue publié"
          value={queueStats.catalog_published}
          detail="Sur le CDN statique"
          accent="default"
        />
      </dl>

      {/* Barre de filtrage multicritère */}
      <Card data-testid="task-queue-filter-bar">
        <CardHeader className="border-b border-[#223042] pb-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base">
                Filtrer la file de tâches ({tasks.length} tâches chargées)
              </CardTitle>
              <CardDescription>
                Filtrez par statut, famille, type de tâche, capacité matérielle ou origine.
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setZeroAiOnly((v) => !v)}
                aria-pressed={zeroAiOnly}
                data-testid="filter-zero-ai-toggle"
                className={`rounded-lg border px-3 py-1.5 font-mono text-xs font-medium transition-colors ${
                  zeroAiOnly
                    ? "border-amber-400 bg-amber-500/20 text-amber-200"
                    : "border-[#223042] bg-[#0b0f14] text-slate-300 hover:border-slate-600"
                }`}
              >
                0 crédit IA / Blender seul ({facets.zeroAiCount})
              </button>

              <Badge variant="emerald" data-testid="task-queue-results-count">
                {filteredTasks.length} tâche
                {filteredTasks.length > 1 ? "s" : ""}
              </Badge>

              {hasActiveFilters ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={resetAllFilters}
                  data-testid="task-queue-reset-filters"
                >
                  Réinitialiser
                </Button>
              ) : null}
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4 pt-4">
          {/* Onglets de statut */}
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label="Filtrer par statut de tâche"
          >
            <button
              type="button"
              onClick={() => setStatusFilter(undefined)}
              aria-pressed={!statusFilter}
              data-testid="filter-task-status-all"
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                !statusFilter
                  ? "border-emerald-500/45 bg-emerald-500/20 text-emerald-200"
                  : "border-[#223042] bg-[#0b0f14] text-slate-300 hover:border-slate-600"
              }`}
            >
              Tous les statuts ({tasks.length})
            </button>

            {ALL_TASK_STATUSES.map((status) => {
              const active = statusFilter === status;
              const count = facets.statusCounts[status] ?? 0;
              return (
                <button
                  key={status}
                  type="button"
                  onClick={() =>
                    setStatusFilter(active ? undefined : status)
                  }
                  aria-pressed={active}
                  data-testid={`filter-task-status-${status}`}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? "border-emerald-500/45 bg-emerald-500/20 text-emerald-200"
                      : "border-[#223042] bg-[#0b0f14] text-slate-300 hover:border-slate-600"
                  }`}
                >
                  {TASK_STATUS_LABELS[status]} ({count})
                </button>
              );
            })}
          </div>

          {/* Sélecteurs déroulants + recherche */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-300">Recherche</span>
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Titre, type_id, dedupe_key…"
                data-testid="filter-task-search-input"
                className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-300">Famille</span>
              <select
                value={kindFilter ?? ""}
                onChange={(e) =>
                  setKindFilter((e.target.value as TaskKind) || undefined)
                }
                data-testid="filter-task-kind-select"
                className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
              >
                <option value="">Toutes les familles</option>
                {ALL_TASK_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {TASK_KIND_LABELS[kind]} ({facets.kindCounts[kind] ?? 0})
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-300">Type de tâche</span>
              <select
                value={typeFilter ?? ""}
                onChange={(e) =>
                  setTypeFilter((e.target.value as TaskTypeId) || undefined)
                }
                data-testid="filter-task-type-select"
                className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
              >
                <option value="">Tous les types ({taskTypes.length})</option>
                {taskTypes.map((tt) => (
                  <option key={tt.id} value={tt.id}>
                    {tt.id} — {tt.title} ({facets.typeCounts[tt.id] ?? 0})
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-300">
                Capacité requise
              </span>
              <select
                value={capabilityFilter ?? ""}
                onChange={(e) =>
                  setCapabilityFilter(
                    (e.target.value as Capability) || undefined,
                  )
                }
                data-testid="filter-task-capability-select"
                className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
              >
                <option value="">Toutes les capacités</option>
                {ALL_CAPABILITIES.map((cap) => (
                  <option key={cap} value={cap}>
                    {CAPABILITY_LABELS[cap]} ({facets.capabilityCounts[cap] ?? 0})
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium text-slate-300">Origine</span>
              <select
                value={originFilter ?? ""}
                onChange={(e) =>
                  setOriginFilter(
                    (e.target.value as TaskRow["origin"]) || undefined,
                  )
                }
                data-testid="filter-task-origin-select"
                className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
              >
                <option value="">Toutes les origines</option>
                {ALL_TASK_ORIGINS.map((origin) => (
                  <option key={origin} value={origin}>
                    {TASK_ORIGIN_LABELS[origin]} (
                    {facets.originCounts[origin] ?? 0})
                  </option>
                ))}
              </select>
            </label>
          </div>
        </CardContent>
      </Card>

      {/* Vue maître-détail : liste des tâches à gauche, panneau de détail à droite */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Colonne gauche : file des micro-tâches */}
        <div
          className="space-y-3 lg:col-span-5"
          data-testid="task-queue-list"
        >
          {filteredTasks.length === 0 ? (
            <EmptyState
              compact
              data-testid="task-queue-empty"
              badge={tasks.length === 0 ? "File vide" : "Aucune tâche correspondante"}
              badgeVariant={tasks.length === 0 ? "sky" : "amber"}
              title={
                tasks.length === 0
                  ? "La file de micro-tâches est vide"
                  : "Aucune micro-tâche ne correspond aux filtres sélectionnés."
              }
              description={
                tasks.length === 0
                  ? "Sous le seuil queue_low_watermark, la base crée elle-même une méta-tâche d'analyse des manques : de nouvelles tâches arriveront."
                  : undefined
              }
              action={
                tasks.length === 0 ? undefined : (
                  <Button type="button" variant="outline" size="sm" onClick={resetAllFilters}>
                    Afficher toute la file
                  </Button>
                )
              }
            />
          ) : (
            filteredTasks.map((task) => {
              const tt = taskTypeById.get(task.type_id);
              const isSelected = task.id === effectiveTaskId;
              const leaseHolder = task.lease_owner
                ? profileById.get(task.lease_owner) ?? null
                : null;
              const subCount = submissions.filter(
                (s) =>
                  s.task_id === task.id ||
                  (task.target_submission_id !== null &&
                    s.id === task.target_submission_id),
              ).length;
              const revCount = reviews.filter(
                (r) => r.task_id === task.id,
              ).length;
              const zeroAi = isZeroAiTask(task);

              return (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => setSelectedTaskId(task.id)}
                  data-testid={`task-row-card-${task.id}`}
                  data-task-status={task.status}
                  data-task-type={task.type_id}
                  className={`w-full rounded-xl border p-4 text-left transition-colors ${
                    isSelected
                      ? "border-emerald-400 bg-[#131e2b] ring-1 ring-emerald-500/40"
                      : "border-[#223042] bg-[#101720]/90 hover:border-[#31445c]"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={taskStatusBadgeVariant(task.status)}>
                        {TASK_STATUS_LABELS[task.status]}
                      </Badge>
                      <span className="font-mono text-xs text-slate-300">
                        {task.type_id}
                      </span>
                      {zeroAi ? (
                        <Badge variant="amber">0 IA</Badge>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2 font-mono text-xs">
                      <span className="text-emerald-300">
                        +{tt?.reward_points ?? 5} pts
                      </span>
                      <span className="text-slate-400">P{task.priority}</span>
                    </div>
                  </div>

                  <h3 className="mt-2 text-sm font-semibold text-slate-100">
                    {task.title}
                  </h3>

                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                    <div className="flex flex-wrap items-center gap-1">
                      {task.required_capabilities.map((cap) => (
                        <span
                          key={cap}
                          className="rounded border border-[#223042] bg-[#0b0f14] px-1.5 py-0.5 font-mono text-[10px] text-slate-300"
                        >
                          {CAPABILITY_SHORT_LABELS[cap]}
                        </span>
                      ))}
                      <span>·</span>
                      <span className="font-mono">
                        {task.attempts}/{task.max_attempts} essais
                      </span>
                    </div>

                    <div className="flex items-center gap-2 font-mono">
                      {leaseHolder ? (
                        <span className="text-sky-300">
                          bail @{leaseHolder.handle}
                        </span>
                      ) : null}
                      {subCount > 0 ? (
                        <span className="text-amber-300">
                          {subCount} soum.
                        </span>
                      ) : null}
                      {revCount > 0 ? (
                        <span className="text-emerald-300">
                          {revCount} rev.
                        </span>
                      ) : null}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Colonne droite : détail complet de la tâche sélectionnée */}
        <div className="lg:col-span-7">
          {activeTaskDetail ? (
            <TaskDetailPanel
              detail={activeTaskDetail}
              onSelectTaskId={(nextId) => setSelectedTaskId(nextId)}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
