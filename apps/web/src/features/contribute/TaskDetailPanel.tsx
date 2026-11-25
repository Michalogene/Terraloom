import Link from "next/link";
import type {
  AssetBrief,
  ReviewVerdict,
  SubmissionStatus,
  TaskStatus,
} from "@terraloom/contracts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  type BadgeVariant,
} from "@/components/ui";
import {
  CAPABILITY_SHORT_LABELS,
  REVIEW_VERDICT_LABELS,
  SUBMISSION_STATUS_LABELS,
  TASK_KIND_LABELS,
  TASK_ORIGIN_LABELS,
  TASK_STATUS_LABELS,
  buildCliCommand,
  formatBytes,
  getTrustLevelSpec,
  isZeroAiTask,
  type EnrichedTaskDetail,
  type ParsedTaskPayload,
} from "./contribute-utils";

export interface TaskDetailPanelProps {
  detail: EnrichedTaskDetail;
  onSelectTaskId?: (taskId: string) => void;
}

export function taskStatusBadgeVariant(status: TaskStatus): BadgeVariant {
  switch (status) {
    case "queued":
      return "emerald";
    case "leased":
      return "sky";
    case "submitted":
      return "amber";
    case "accepted":
      return "emerald";
    case "rejected":
      return "rose";
    case "dead":
      return "rose";
  }
}

export function submissionStatusBadgeVariant(
  status: SubmissionStatus,
): BadgeVariant {
  switch (status) {
    case "in_review":
      return "amber";
    case "accepted":
      return "emerald";
    case "rejected":
      return "rose";
  }
}

export function reviewVerdictBadgeVariant(
  verdict: ReviewVerdict,
): BadgeVariant {
  return verdict === "accept" ? "emerald" : "rose";
}

function AssetBriefCard({ brief }: { brief: AssetBrief }) {
  return (
    <div
      data-testid="task-payload-asset-brief"
      className="space-y-3 rounded-xl border border-[#223042] bg-[#0b0f14]/90 p-4 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="emerald">Brief Asset 3D</Badge>
          <Badge variant="sky" className="font-mono">
            {brief.category}
          </Badge>
        </div>
        <span className="font-mono text-amber-300">
          Budget ≤ {brief.triangleBudget.toLocaleString("fr-FR")} triangles
        </span>
      </div>

      <div>
        <h4 className="text-sm font-semibold text-slate-100">{brief.title}</h4>
        <p className="mt-1 leading-relaxed text-slate-300">
          {brief.description}
        </p>
      </div>

      <dl className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-lg border border-[#1e293b] bg-[#101720] p-2.5">
          <dt className="text-[11px] text-slate-400">
            Dimensions cibles (X × Y × Z)
          </dt>
          <dd className="mt-0.5 font-mono text-xs font-semibold text-slate-100">
            {brief.targetDimensionsM
              ? `${brief.targetDimensionsM.join(" × ")} m`
              : "Libres (selon catégorie)"}
          </dd>
        </div>

        <div className="rounded-lg border border-[#1e293b] bg-[#101720] p-2.5">
          <dt className="text-[11px] text-slate-400">
            Classes matériaux PBR ({brief.materialClasses.length})
          </dt>
          <dd className="mt-0.5 font-mono text-xs text-sky-300">
            {brief.materialClasses.length > 0
              ? brief.materialClasses.join(", ")
              : "Aucune imposée"}
          </dd>
        </div>

        <div className="rounded-lg border border-[#1e293b] bg-[#101720] p-2.5">
          <dt className="text-[11px] text-slate-400">
            Sockets requis ({brief.requiredSockets.length})
          </dt>
          <dd className="mt-0.5 font-mono text-xs text-amber-300">
            {brief.requiredSockets.length > 0
              ? brief.requiredSockets
                  .map((s) => `${s.type} (×${s.count})`)
                  .join(", ")
              : "Aucun connecteur imposé"}
          </dd>
        </div>
      </dl>

      <div className="flex flex-wrap gap-1.5 pt-1">
        {brief.biomes.map((b) => (
          <Badge key={b} variant="emerald" className="font-mono">
            biome:{b}
          </Badge>
        ))}
        {brief.styleIds.map((st) => (
          <Badge key={st} variant="amber" className="font-mono">
            style:{st}
          </Badge>
        ))}
        {brief.tags.map((tag) => (
          <Badge key={tag} variant="outline" className="font-mono">
            #{tag}
          </Badge>
        ))}
      </div>
    </div>
  );
}

function StructuredPayloadSection({
  parsedPayload,
  rawPayload,
}: {
  parsedPayload: ParsedTaskPayload | null;
  rawPayload: Record<string, unknown>;
}) {
  if (!parsedPayload) {
    return (
      <pre className="overflow-x-auto rounded-xl border border-[#223042] bg-[#070a0e] p-3 font-mono text-xs text-slate-200">
        {JSON.stringify(rawPayload, null, 2)}
      </pre>
    );
  }

  switch (parsedPayload.typeId) {
    case "asset.create":
      return (
        <div className="space-y-3">
          <AssetBriefCard brief={parsedPayload.data.brief} />
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 text-xs">
              <div className="text-slate-400">
                Générateurs Blender autorisés
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {parsedPayload.data.generatorIds.map((genId) => (
                  <Link
                    key={genId}
                    href={`/catalog/generator/${genId}`}
                    className="rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 font-mono text-xs text-sky-300 hover:underline"
                  >
                    {genId}
                  </Link>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 text-xs">
              <div className="text-slate-400">Assets de référence</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {parsedPayload.data.referenceAssetIds.length > 0 ? (
                  parsedPayload.data.referenceAssetIds.map((refId) => (
                    <Link
                      key={refId}
                      href={`/catalog/asset/${refId}`}
                      className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-xs text-emerald-300 hover:underline"
                    >
                      {refId}
                    </Link>
                  ))
                ) : (
                  <span className="font-mono text-slate-500">Aucun</span>
                )}
              </div>
            </div>
          </div>
        </div>
      );

    case "asset.review.visual":
      return (
        <div
          data-testid="task-payload-visual-review"
          className="space-y-3 text-xs"
        >
          <AssetBriefCard brief={parsedPayload.data.brief} />
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
              <div className="font-medium text-slate-300">
                Grille d&apos;évaluation visuelle ({parsedPayload.data.rubric.length} critères)
              </div>
              <ul className="mt-1.5 space-y-1 text-slate-300">
                {parsedPayload.data.rubric.map((criterion) => (
                  <li key={criterion} className="flex items-center gap-1.5">
                    <span className="text-amber-300">★</span>
                    <span>{criterion} (note 0..5)</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
              <div className="font-medium text-slate-300">
                Vignettes normalisées à inspecter (bucket staging)
              </div>
              <ul className="mt-1.5 space-y-1 font-mono text-[11px] text-sky-300">
                {parsedPayload.data.thumbnailPaths.map((p) => (
                  <li key={p} className="truncate">
                    {p}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      );

    case "asset.verify.replay":
      return (
        <div
          data-testid="task-payload-verify-replay"
          className="space-y-3 rounded-xl border border-amber-500/35 bg-[#0b0f14]/90 p-4 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge variant="amber">
              Porte G2 — Rejeu déterministe (0 crédit IA)
            </Badge>
            <span className="font-mono text-slate-300">
              seed {parsedPayload.data.recipe.seed}
            </span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-[#1e293b] bg-[#101720] p-2.5 font-mono">
              <div className="text-[10px] text-slate-400">Générateur cible</div>
              <div className="mt-0.5 text-sky-300">
                {parsedPayload.data.recipe.generatorId} v
                {parsedPayload.data.recipe.generatorVersion}
              </div>
            </div>
            <div className="rounded-lg border border-[#1e293b] bg-[#101720] p-2.5 font-mono">
              <div className="text-[10px] text-slate-400">
                Empreinte attendue (expectedMetricsHash)
              </div>
              <div className="mt-0.5 truncate text-emerald-300">
                {parsedPayload.data.expectedMetricsHash}
              </div>
            </div>
          </div>
          <div>
            <div className="mb-1 text-[11px] text-slate-400">
              Paramètres de la recette (AssetRecipe.params) :
            </div>
            <pre className="overflow-x-auto rounded-lg border border-[#1e293b] bg-[#070a0e] p-2.5 font-mono text-[11px] text-slate-200">
              {JSON.stringify(parsedPayload.data.recipe.params, null, 2)}
            </pre>
          </div>
        </div>
      );

    case "material.define":
      return (
        <div className="rounded-xl border border-[#223042] bg-[#0b0f14]/90 p-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <Badge variant="sky" className="font-mono">
              {parsedPayload.data.pbrClass}
            </Badge>
            <span className="font-mono text-slate-400">
              Fournisseurs CC0 : {parsedPayload.data.providers.join(", ")}
            </span>
          </div>
          <p className="mt-2 text-slate-200">
            {parsedPayload.data.description}
          </p>
        </div>
      );

    case "biome.author":
      return (
        <div className="space-y-2 rounded-xl border border-[#223042] bg-[#0b0f14]/90 p-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <Badge variant="emerald" className="font-mono">
              biome : {parsedPayload.data.biomeId}
            </Badge>
            <span className="font-mono text-slate-400">
              {parsedPayload.data.availableMaterialIds.length} matériaux sol disponibles
            </span>
          </div>
          <p className="text-slate-200">{parsedPayload.data.description}</p>
          <div className="font-mono text-[11px] text-slate-400">
            Tags d&apos;assets disponibles :{" "}
            {parsedPayload.data.availableAssetTags.join(", ")}
          </div>
        </div>
      );

    case "stylekit.author":
      return (
        <div className="space-y-2 rounded-xl border border-[#223042] bg-[#0b0f14]/90 p-4 text-xs">
          <Badge variant="amber" className="font-mono">
            style : {parsedPayload.data.styleId}
          </Badge>
          <p className="text-slate-200">{parsedPayload.data.description}</p>
        </div>
      );

    case "lighting.author":
      return (
        <div className="space-y-2 rounded-xl border border-[#223042] bg-[#0b0f14]/90 p-4 text-xs">
          <Badge variant="amber" className="font-mono">
            preset : {parsedPayload.data.presetId}
          </Badge>
          <p className="text-slate-200">{parsedPayload.data.description}</p>
        </div>
      );

    case "logic.review":
      return (
        <div className="space-y-2 rounded-xl border border-[#223042] bg-[#0b0f14]/90 p-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <Badge variant="sky">Revue logique ({parsedPayload.data.kind})</Badge>
            <span className="font-mono text-slate-400">
              Soumission {parsedPayload.data.submissionId.slice(-8)}
            </span>
          </div>
          <div className="text-slate-300">
            Critères : {parsedPayload.data.rubric.join(" · ")}
          </div>
        </div>
      );

    case "meta.gap_analysis":
    case "meta.taxonomy_expand":
    case "generator.author":
      return (
        <pre className="overflow-x-auto rounded-xl border border-[#223042] bg-[#070a0e] p-3 font-mono text-xs text-slate-200">
          {JSON.stringify(parsedPayload.data, null, 2)}
        </pre>
      );
  }
}

/**
 * Panneau de détail complet d'une micro-tâche : métadonnées, consignes du type,
 * charge utile typée, soumissions des contributeurs, artefacts et revues par les pairs.
 */
export function TaskDetailPanel({
  detail,
  onSelectTaskId,
}: TaskDetailPanelProps) {
  const {
    task,
    taskType,
    parsedPayload,
    leaseOwnerProfile,
    parentTask,
    spawnedTasks,
    submissions,
    reviews,
  } = detail;

  const zeroAi = isZeroAiTask(task);
  const cliSpec = buildCliCommand({
    capabilities: task.required_capabilities,
    taskTypeId: task.type_id,
    single: true,
  });

  return (
    <div
      className="space-y-6"
      data-testid="task-detail-panel"
      data-task-id={task.id}
      data-task-status={task.status}
    >
      {/* En-tête de la tâche */}
      <Card>
        <CardHeader className="space-y-3 border-b border-[#223042] pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant={taskStatusBadgeVariant(task.status)}>
                {TASK_STATUS_LABELS[task.status]}
              </Badge>
              <Badge variant="outline" className="font-mono">
                {task.type_id}
              </Badge>
              {taskType ? (
                <Badge variant="sky">{TASK_KIND_LABELS[taskType.kind]}</Badge>
              ) : null}
              {zeroAi ? (
                <Badge variant="amber">0 crédit IA (Blender seul)</Badge>
              ) : null}
            </div>

            <div className="flex items-center gap-2 font-mono text-xs">
              <span className="rounded border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-300">
                +{taskType?.reward_points ?? 5} pts
              </span>
              <span className="text-slate-400">priorité {task.priority}</span>
            </div>
          </div>

          <div>
            <CardTitle className="text-xl">{task.title}</CardTitle>
            <CardDescription className="mt-1 font-mono text-xs text-slate-400">
              ID : {task.id}
              {task.dedupe_key ? ` · dedupe_key : ${task.dedupe_key}` : ""}
            </CardDescription>
          </div>
        </CardHeader>

        <CardContent className="space-y-4 pt-4 text-xs">
          {/* Grille de métadonnées d'exécution */}
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
              <dt className="text-[11px] text-slate-400">
                Capacités requises
              </dt>
              <dd className="mt-1 flex flex-wrap gap-1">
                {task.required_capabilities.map((cap) => (
                  <Badge key={cap} variant="emerald" className="font-mono">
                    {CAPABILITY_SHORT_LABELS[cap]}
                  </Badge>
                ))}
              </dd>
            </div>

            <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
              <dt className="text-[11px] text-slate-400">
                Origine &amp; profondeur
              </dt>
              <dd className="mt-1 font-mono text-slate-200">
                {TASK_ORIGIN_LABELS[task.origin]} (depth {task.depth})
              </dd>
            </div>

            <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
              <dt className="text-[11px] text-slate-400">
                Essais &amp; quorum
              </dt>
              <dd className="mt-1 font-mono text-slate-200">
                {task.attempts}/{task.max_attempts} essais · quorum{" "}
                {taskType?.review_quorum ?? 0}
              </dd>
            </div>

            <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
              <dt className="text-[11px] text-slate-400">
                Confiance min. &amp; bail
              </dt>
              <dd className="mt-1 font-mono text-slate-200">
                {getTrustLevelSpec(taskType?.min_trust_level ?? 0).shortLabel} ·{" "}
                {Math.round((taskType?.lease_seconds ?? 900) / 60)} min
              </dd>
            </div>
          </dl>

          {/* Informations de bail actif si louée */}
          {task.lease_owner ? (
            <div
              data-testid="task-detail-active-lease"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/35 bg-sky-500/10 p-3"
            >
              <div>
                <span className="font-semibold text-sky-200">
                  Bail actif détenu par{" "}
                </span>
                {leaseOwnerProfile ? (
                  <Link
                    href={`/leaderboard?handle=${leaseOwnerProfile.handle}`}
                    className="font-mono font-semibold text-emerald-300 hover:underline"
                  >
                    @{leaseOwnerProfile.handle}
                  </Link>
                ) : (
                  <span className="font-mono text-slate-200">
                    {task.lease_owner}
                  </span>
                )}
              </div>
              {task.lease_expires_at ? (
                <span className="font-mono text-[11px] text-sky-300">
                  Expire : {task.lease_expires_at.slice(0, 16).replace("T", " ")} UTC
                </span>
              ) : null}
            </div>
          ) : null}

          {/* Tâche parente / tâches engendrées (méta-tâche) */}
          {parentTask || spawnedTasks.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3">
              {parentTask ? (
                <div className="flex items-center gap-2">
                  <span className="text-slate-400">Créée par :</span>
                  {onSelectTaskId ? (
                    <button
                      type="button"
                      onClick={() => onSelectTaskId(parentTask.id)}
                      className="font-mono text-emerald-300 hover:underline"
                    >
                      {parentTask.title} ({parentTask.type_id})
                    </button>
                  ) : (
                    <Link
                      href={`/contribute/tasks?task=${parentTask.id}`}
                      className="font-mono text-emerald-300 hover:underline"
                    >
                      {parentTask.title} ({parentTask.type_id})
                    </Link>
                  )}
                </div>
              ) : null}

              {spawnedTasks.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-400">
                    Tâches matérialisées ({spawnedTasks.length}) :
                  </span>
                  {spawnedTasks.map((child) =>
                    onSelectTaskId ? (
                      <button
                        key={child.id}
                        type="button"
                        onClick={() => onSelectTaskId(child.id)}
                        className="font-mono text-sky-300 hover:underline"
                      >
                        {child.title}
                      </button>
                    ) : (
                      <Link
                        key={child.id}
                        href={`/contribute/tasks?task=${child.id}`}
                        className="font-mono text-sky-300 hover:underline"
                      >
                        {child.title}
                      </Link>
                    ),
                  )}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Description du type de tâche */}
          {taskType ? (
            <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-200">
                  Protocole {taskType.title} ({taskType.id})
                </span>
                <div className="flex flex-wrap gap-1.5 font-mono text-[11px] text-slate-400">
                  {taskType.produces_kind ? (
                    <span>produit : {taskType.produces_kind}</span>
                  ) : null}
                  {taskType.review_type_id ? (
                    <span>· revue : {taskType.review_type_id}</span>
                  ) : null}
                  {taskType.verify_type_id ? (
                    <span>· rejeu : {taskType.verify_type_id}</span>
                  ) : null}
                </div>
              </div>
              <p className="mt-1 text-slate-300">{taskType.description}</p>
            </div>
          ) : null}

          {/* Charge utile typée */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
              Charge utile de la tâche (payload)
            </h3>
            <StructuredPayloadSection
              parsedPayload={parsedPayload}
              rawPayload={task.payload}
            />
          </div>

          {/* Commande CLI rapide */}
          <div className="rounded-lg border border-[#223042] bg-[#070a0e] p-3">
            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>
                Commande pour traiter une tâche de ce type (la file choisit laquelle, par priorité) :
              </span>
              <span className="font-mono text-emerald-300">clés locales</span>
            </div>
            <code
              data-testid="task-detail-cli-command"
              className="mt-1.5 block overflow-x-auto font-mono text-xs text-slate-200"
            >
              {cliSpec.runCommand}
            </code>
          </div>
        </CardContent>
      </Card>

      {/* Section Soumissions */}
      <Card data-testid="task-detail-submissions">
        <CardHeader className="border-b border-[#223042] pb-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <Badge variant="sky">
                Soumissions ({submissions.length})
              </Badge>
              <CardTitle className="mt-2 text-lg">
                Résultats soumis, rapport G1 et artefacts de staging
              </CardTitle>
            </div>
            <Badge variant="outline" className="font-mono">
              quorum requis : {taskType?.review_quorum ?? 1}
            </Badge>
          </div>
        </CardHeader>

        <CardContent className="space-y-4 pt-4 text-xs">
          {submissions.length === 0 ? (
            <div
              data-testid="task-detail-no-submissions"
              className="rounded-xl border border-[#223042] bg-[#0b0f14]/70 p-5 text-center text-slate-400"
            >
              Aucune soumission enregistrée pour le moment. Cette tâche peut être réclamée via{" "}
              <code className="font-mono text-emerald-300">claim_task</code>.
            </div>
          ) : (
            submissions.map(({ submission, contributor }) => {
              const handle = contributor?.handle ?? submission.contributor_id.slice(-8);

              return (
                <div
                  key={submission.id}
                  data-testid={`submission-card-${submission.id}`}
                  className="space-y-3 rounded-xl border border-[#223042] bg-[#0b0f14]/90 p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={submissionStatusBadgeVariant(
                          submission.status,
                        )}
                      >
                        {SUBMISSION_STATUS_LABELS[submission.status]}
                      </Badge>
                      <span className="font-mono text-slate-400">
                        #{submission.id.slice(-6)}
                      </span>
                      <span>
                        par{" "}
                        <Link
                          href={`/leaderboard?handle=${handle}`}
                          className="font-mono font-semibold text-emerald-300 hover:underline"
                        >
                          @{handle}
                        </Link>
                      </span>
                    </div>

                    <div className="flex items-center gap-2 font-mono">
                      <Badge variant="emerald">
                        ✓ {submission.accept_votes} accept.
                      </Badge>
                      <Badge variant="rose">
                        ✕ {submission.reject_votes} rejet
                        {submission.reject_votes > 1 ? "s" : ""}
                      </Badge>
                      <span className="text-slate-400">
                        / quorum {submission.quorum}
                      </span>
                    </div>
                  </div>

                  {/* Modèle utilisé (informatif, zéro clé API) + Rapport client G1 */}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-lg border border-[#1e293b] bg-[#101720] p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-slate-400">
                          Modèle local déclaré (model_info)
                        </span>
                        <Badge variant="outline" className="text-[10px]">
                          0 clé stockée
                        </Badge>
                      </div>
                      {submission.model_info ? (
                        <div className="mt-1 font-mono text-slate-200">
                          <div>
                            {submission.model_info.provider} /{" "}
                            <strong className="text-sky-300">
                              {submission.model_info.model}
                            </strong>
                          </div>
                          <div className="text-[11px] text-slate-400">
                            in: {submission.model_info.inputTokens ?? 0} tok · out:{" "}
                            {submission.model_info.outputTokens ?? 0} tok
                          </div>
                        </div>
                      ) : (
                        <div className="mt-1 font-mono text-slate-400">
                          Aucun modèle déclaré (soumission manuelle ou déterministe)
                        </div>
                      )}
                    </div>

                    <div className="rounded-lg border border-[#1e293b] bg-[#101720] p-3">
                      <div className="text-[11px] text-slate-400">
                        Rapport géométrique local G1 (client_report)
                      </div>
                      {submission.client_report ? (
                        <div className="mt-1 font-mono text-slate-200">
                          <div className="text-emerald-300">
                            passed: {String(submission.client_report.passed ?? true)}
                            {typeof submission.client_report.triangles ===
                            "number"
                              ? ` · ${submission.client_report.triangles} triangles`
                              : ""}
                          </div>
                          {typeof submission.client_report.metricsHash ===
                          "string" ? (
                            <div className="truncate text-[11px] text-slate-400">
                              metricsHash: {submission.client_report.metricsHash}
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <div className="mt-1 font-mono text-slate-400">
                          Tâche non géométrique (validation G0 directe)
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Artefacts du bucket de staging */}
                  {submission.artifacts.length > 0 ? (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-slate-400">
                        Artefacts vérifiés ({submission.artifacts.length}) :
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {submission.artifacts.map((art) => (
                          <div
                            key={art.path}
                            data-testid={`artifact-item-${art.role}`}
                            className="flex items-center justify-between gap-2 rounded-lg border border-[#1e293b] bg-[#070a0e] px-3 py-2 font-mono text-[11px]"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <Badge variant="sky">{art.role}</Badge>
                                <span className="truncate text-slate-200">
                                  {art.path}
                                </span>
                              </div>
                              <div className="mt-0.5 truncate text-[10px] text-slate-500">
                                sha256: {art.sha256.slice(0, 20)}…
                              </div>
                            </div>
                            <span className="shrink-0 text-slate-300">
                              {formatBytes(art.bytes)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {/* Résultat JSON */}
                  <div>
                    <div className="mb-1 text-[11px] font-medium text-slate-400">
                      Résultat soumis (result) :
                    </div>
                    <pre className="overflow-x-auto rounded-lg border border-[#1e293b] bg-[#070a0e] p-2.5 font-mono text-[11px] text-slate-200">
                      {JSON.stringify(submission.result, null, 2)}
                    </pre>
                  </div>
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      {/* Section Revues par les pairs */}
      <Card data-testid="task-detail-reviews">
        <CardHeader className="border-b border-[#223042] pb-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <Badge variant="amber">
                Revues par les pairs ({reviews.length})
              </Badge>
              <CardTitle className="mt-2 text-lg">
                Évaluations G2 / G3 et grille de notation
              </CardTitle>
              <CardDescription>
                Chaque soumission est évaluée à l&apos;aveugle par des pairs distincts de l&apos;auteur.
              </CardDescription>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4 pt-4 text-xs">
          {reviews.length === 0 ? (
            <div
              data-testid="task-detail-no-reviews"
              className="rounded-xl border border-[#223042] bg-[#0b0f14]/70 p-5 text-center text-slate-400"
            >
              Aucune revue finalisée pour cette tâche. Les tâches de revue en file apparaissent dans l&apos;onglet{" "}
              <strong className="text-slate-200">Revue &amp; Vérification</strong>.
            </div>
          ) : (
            reviews.map(({ review, reviewer, averageScore }) => {
              const reviewerHandle =
                reviewer?.handle ?? review.reviewer_id.slice(-8);
              const scoreEntries = Object.entries(review.scores);

              return (
                <div
                  key={review.id}
                  data-testid={`review-card-${review.id}`}
                  className="space-y-3 rounded-xl border border-[#223042] bg-[#0b0f14]/90 p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={reviewVerdictBadgeVariant(review.verdict)}
                      >
                        {REVIEW_VERDICT_LABELS[review.verdict]}
                      </Badge>
                      <span>
                        par{" "}
                        <Link
                          href={`/leaderboard?handle=${reviewerHandle}`}
                          className="font-mono font-semibold text-emerald-300 hover:underline"
                        >
                          @{reviewerHandle}
                        </Link>
                      </span>
                      {reviewer ? (
                        <Badge variant="outline" className="font-mono">
                          {getTrustLevelSpec(reviewer.trust_level).shortLabel}
                        </Badge>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2 font-mono">
                      {averageScore !== null ? (
                        <span className="rounded border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-300">
                          ★ {averageScore.toFixed(1)} / 5
                        </span>
                      ) : null}
                      <span className="text-slate-400">
                        {review.created_at.slice(0, 10)}
                      </span>
                    </div>
                  </div>

                  {/* Grille de notes par critère */}
                  {scoreEntries.length > 0 ? (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {scoreEntries.map(([criterion, val]) => {
                        const numVal = typeof val === "number" ? val : 0;
                        const pct = Math.min(
                          100,
                          Math.max(0, (numVal / 5) * 100),
                        );
                        return (
                          <div
                            key={criterion}
                            className="rounded-lg border border-[#1e293b] bg-[#101720] p-2.5"
                          >
                            <div className="flex items-center justify-between font-mono text-[11px]">
                              <span className="text-slate-300">
                                {criterion}
                              </span>
                              <span className="font-semibold text-amber-300">
                                {numVal} / 5
                              </span>
                            </div>
                            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                              <div
                                className={`h-full rounded-full ${
                                  numVal >= 3.5
                                    ? "bg-emerald-400"
                                    : numVal >= 2.5
                                      ? "bg-amber-400"
                                      : "bg-rose-400"
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

                  {review.notes ? (
                    <blockquote className="rounded-lg border-l-2 border-emerald-500/50 bg-[#101720] px-3 py-2 text-xs italic text-slate-200">
                      « {review.notes} »
                    </blockquote>
                  ) : null}
                </div>
              );
            })
          )}
        </CardContent>
      </Card>
    </div>
  );
}
