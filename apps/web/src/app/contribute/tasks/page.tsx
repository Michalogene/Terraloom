import type { Metadata } from "next";
import {
  CapabilitySchema,
  TaskKindSchema,
  TaskStatusSchema,
  TaskTypeIdSchema,
  type TaskRow,
} from "@terraloom/contracts";
import {
  ALL_TASK_ORIGINS,
  TaskQueueBrowser,
  loadContributeWorkspaceData,
  type ExtendedTaskFilter,
} from "@/features/contribute";
import { getDataSource } from "@/lib/data";
import { buildPageMetadata } from "@/lib/site-metadata";

/** Données vivantes : rendue à chaque visite, jamais figée (ni lue) à la compilation. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = buildPageMetadata({
  title: "File de Micro-Tâches en Direct & Revues",
  description:
    "Explorez la file de tâches Terraloom (claim_task SKIP LOCKED), inspectez les charges utiles, les soumissions des contributeurs et les revues par les pairs.",
  path: "/contribute/tasks",
});

export interface ContributeTasksPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

function firstQueryValue(
  value: string | string[] | undefined,
): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0].trim() || undefined;
  }
  return undefined;
}

export default async function ContributeTasksPage(
  props?: ContributeTasksPageProps,
) {
  const dataSource = getDataSource();
  const [data, resolvedParams] = await Promise.all([
    loadContributeWorkspaceData(dataSource),
    props?.searchParams ? props.searchParams : Promise.resolve(undefined),
  ]);

  const rawStatus = firstQueryValue(resolvedParams?.status);
  const parsedStatus = rawStatus
    ? TaskStatusSchema.safeParse(rawStatus)
    : null;

  const rawKind = firstQueryValue(resolvedParams?.kind);
  const parsedKind = rawKind ? TaskKindSchema.safeParse(rawKind) : null;

  const rawType = firstQueryValue(resolvedParams?.type);
  const parsedType = rawType ? TaskTypeIdSchema.safeParse(rawType) : null;

  const rawCapability = firstQueryValue(resolvedParams?.capability);
  const parsedCapability = rawCapability
    ? CapabilitySchema.safeParse(rawCapability)
    : null;

  const rawOrigin = firstQueryValue(resolvedParams?.origin);
  const validOrigin =
    rawOrigin &&
    (ALL_TASK_ORIGINS as readonly string[]).includes(rawOrigin)
      ? (rawOrigin as TaskRow["origin"])
      : undefined;

  const rawZeroAi = firstQueryValue(resolvedParams?.zeroAi);

  const initialFilter: ExtendedTaskFilter = {
    status: parsedStatus?.success ? parsedStatus.data : undefined,
    kind: parsedKind?.success ? parsedKind.data : undefined,
    typeId: parsedType?.success ? parsedType.data : undefined,
    capability: parsedCapability?.success ? parsedCapability.data : undefined,
    origin: validOrigin,
    zeroAiOnly: rawZeroAi === "1" || rawZeroAi === "true",
    search: firstQueryValue(resolvedParams?.search),
  };

  const initialSelectedTaskId = firstQueryValue(resolvedParams?.task);

  return (
    <div className="tl-topo-grid">
      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <TaskQueueBrowser
          queueStats={data.queueStats}
          tasks={data.tasks}
          taskTypes={data.taskTypes}
          submissions={data.submissions}
          reviews={data.reviews}
          profiles={data.profiles}
          initialFilter={initialFilter}
          initialSelectedTaskId={initialSelectedTaskId}
        />
      </div>
    </div>
  );
}
