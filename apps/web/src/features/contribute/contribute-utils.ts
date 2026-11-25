import {
  ASSET_STANDARD,
  CapabilitySchema,
  CatalogItemRowSchema,
  LeaderboardRowSchema,
  ProfileRowSchema,
  ReviewRowSchema,
  SubmissionRowSchema,
  TASK_PAYLOAD_SCHEMAS,
  TASK_TYPE_IDS,
  TaskKindSchema,
  TaskRowSchema,
  TaskStatusSchema,
  TaskTypeRowSchema,
  z,
  type Capability,
  type CatalogItemRow,
  type LeaderboardRow,
  type ProfileRow,
  type QueueStatsRow,
  type ReviewRow,
  type ReviewVerdict,
  type SubmissionRow,
  type SubmissionStatus,
  type TaskKind,
  type TaskPayload,
  type TaskRow,
  type TaskStatus,
  type TaskTypeId,
  type TaskTypeRow,
} from "@terraloom/contracts";
import type { BadgeVariant } from "@/components/ui";
import type { DataSource, TaskFilter } from "@/lib/data";

export const ALL_TASK_STATUSES: readonly TaskStatus[] = TaskStatusSchema.options;
export const ALL_TASK_KINDS: readonly TaskKind[] = TaskKindSchema.options;
export const ALL_CAPABILITIES: readonly Capability[] = CapabilitySchema.options;
export const ALL_TASK_TYPE_IDS: readonly TaskTypeId[] = TASK_TYPE_IDS;
export const ALL_TASK_ORIGINS: readonly TaskRow["origin"][] = [
  "seed",
  "meta",
  "review",
  "system",
];

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  queued: "En file",
  leased: "En bail",
  submitted: "Soumise",
  accepted: "Acceptée",
  rejected: "Rejetée",
  dead: "Épuisée",
};

export const TASK_KIND_LABELS: Record<TaskKind, string> = {
  generate: "Production",
  review: "Revue & Vérification",
  meta: "Méta-tâche (croissance)",
};

export const CAPABILITY_LABELS: Record<Capability, string> = {
  llm: "LLM (texte / JSON)",
  vision: "IA de vision",
  blender: `Blender ${ASSET_STANDARD.blenderVersion} (headless)`,
};

export const CAPABILITY_SHORT_LABELS: Record<Capability, string> = {
  llm: "LLM",
  vision: "Vision",
  blender: "Blender",
};

export const TASK_ORIGIN_LABELS: Record<TaskRow["origin"], string> = {
  seed: "Graine initiale",
  meta: "Inventée par méta-tâche",
  review: "Revue de soumission",
  system: "Système (auto)",
};

export const SUBMISSION_STATUS_LABELS: Record<SubmissionStatus, string> = {
  in_review: "En revue par les pairs",
  accepted: "Acceptée au quorum",
  rejected: "Rejetée",
};

export const REVIEW_VERDICT_LABELS: Record<ReviewVerdict, string> = {
  accept: "Acceptation",
  reject: "Rejet",
};

export interface TrustLevelSpec {
  level: number;
  label: string;
  shortLabel: string;
  minReputation: number;
  maxConcurrentLeases: number;
  maxDailySubmissions: number;
  privileges: string[];
}

export const TRUST_LEVEL_SPECS: readonly TrustLevelSpec[] = [
  {
    level: 0,
    label: "Nouveau contributeur (N0)",
    shortLabel: "N0 · Nouveau",
    minReputation: 0,
    maxConcurrentLeases: 1,
    maxDailySubmissions: 10,
    privileges: [
      "Tâches de production standard (assets, matériaux, éclairages)",
      "Rejeu déterministe G2 sans crédit IA (blender seul)",
      "Revues visuelles G3 et revues logiques",
    ],
  },
  {
    level: 1,
    label: "Contributeur confirmé (N1)",
    shortLabel: "N1 · Confirmé",
    minReputation: 100,
    maxConcurrentLeases: 2,
    maxDailySubmissions: 25,
    privileges: [
      "Accès aux méta-tâches d'analyse de couverture (meta.gap_analysis)",
      "Plafond de baux simultanés et soumissions quotidiennes augmenté",
      "Pondération de confiance standard dans les revues par les pairs",
    ],
  },
  {
    level: 2,
    label: "Contributeur de confiance (N2)",
    shortLabel: "N2 · Confiance",
    minReputation: 500,
    maxConcurrentLeases: 4,
    maxDailySubmissions: 60,
    privileges: [
      "Conception de nouveaux générateurs (generator.author, quorum 3)",
      "Extension de la taxonomie (meta.taxonomy_expand)",
      "Quorum exigé réduit sur les soumissions courantes",
    ],
  },
  {
    level: 3,
    label: "Mainteneur (N3)",
    shortLabel: "N3 · Mainteneur",
    minReputation: 1500,
    maxConcurrentLeases: 8,
    maxDailySubmissions: 150,
    privileges: [
      "Arbitrage des égalités de quorum et supervision de la taxonomie",
      "Validation des générateurs paramétriques et kits architecturaux",
      "Priorité sur les revues critiques du catalogue",
    ],
  },
];

export function getTrustLevelSpec(level: number): TrustLevelSpec {
  const clamped = Math.min(3, Math.max(0, Math.trunc(level)));
  return (
    TRUST_LEVEL_SPECS.find((spec) => spec.level === clamped) ??
    TRUST_LEVEL_SPECS[0]!
  );
}

export interface ValidationGateSpec {
  gate: "G0" | "G1" | "G2" | "G3" | "G4";
  title: string;
  where: string;
  aiCost: string;
  summary: string;
  checks: string[];
}

export const VALIDATION_GATES: readonly ValidationGateSpec[] = [
  {
    gate: "G0",
    title: "Structure & Contrats",
    where: "CLI (Zod / JSON Schema) puis SQL (submit_task)",
    aiCost: "0 crédit IA",
    summary:
      "Vérifie que la recette paramétrique, le manifeste et les artefacts respectent les schémas scellés avant toute insertion.",
    checks: [
      "Schéma TASK_RESULT_SCHEMAS[type_id] valide",
      "Empreintes SHA-256 et tailles des artefacts présentes",
      "Aucune clé secrète dans model_info (uniquement provider, model, tokens)",
    ],
  },
  {
    gate: "G1",
    title: "Géométrie & Standard 3D",
    where: `blender-sdk en local (Blender ${ASSET_STANDARD.blenderVersion} headless)`,
    aiCost: "0 crédit IA",
    summary:
      "Normalise automatiquement le maillage et vérifie les contraintes géométriques strictes hors ligne.",
    checks: [
      `Unités en mètres (${ASSET_STANDARD.unitMeters} m), pivot ${ASSET_STANDARD.pivot} posé à Y = 0 (±${ASSET_STANDARD.pivotToleranceM} m)`,
      `Densité UV constante (${ASSET_STANDARD.texelDensityPxPerM} px/m) et ≤ ${ASSET_STANDARD.maxMaterialSlots} emplacements matériau PBR`,
      `4 niveaux de LOD décimés (${ASSET_STANDARD.lodTriangleRatios.join(" / ")}) + collision + 4 vignettes normalisées`,
    ],
  },
  {
    gate: "G2",
    title: "Rejeu déterministe",
    where: "Un pair contributeur (tâche asset.verify.replay)",
    aiCost: "0 crédit IA (Blender seul)",
    summary:
      "Un autre contributeur reconstruit l'asset depuis sa seule recette JSON (quelques Ko) et compare l'empreinte des métriques.",
    checks: [
      "Exécution de la recette avec la même graine dans Blender épinglé",
      "Comparaison exacte de metricsHash (métriques canoniques arrondies)",
      "Garantit que le GLB soumis correspond fidèlement à la recette sans confiance",
    ],
  },
  {
    gate: "G3",
    title: "Revue visuelle & logique",
    where: "Pairs contributeurs (asset.review.visual / logic.review)",
    aiCost: "Faible (vision / LLM local)",
    summary:
      "Un quorum de pairs évalue les 4 vignettes normalisées ou les règles selon une grille de critères notée de 0 à 5.",
    checks: [
      "Interdiction SQL d'auto-relire sa propre soumission ou de voter deux fois",
      "Grille de notation (fidélité au brief, lisibilité de silhouette, échelle)",
      "Alignement récompensé en réputation ; relecteur de départage en cas d'égalité",
    ],
  },
  {
    gate: "G4",
    title: "Republication statique CDN",
    where: "Publisher (GitHub Actions) → Cloudflare R2 / Hugging Face",
    aiCost: "0 crédit IA",
    summary:
      "Une fois le quorum atteint, l'entrée rejoint l'instantané statique du catalogue consommé par le Studio sans requête base.",
    checks: [
      "Reconstruction finale de confiance et publication des GLB/textures sur CDN",
      "Mise à jour de l'instantané statique CatalogSnapshot et purge du bucket staging",
      "Génération de maps 100 % découplée de Supabase",
    ],
  },
];

export interface BlenderFreedomLevel {
  level: "A" | "B" | "C";
  title: string;
  whatLlmWrites: string;
  executor: string;
  targetSuccessRate: string;
  minTrustLevel: number;
  description: string;
}

export const BLENDER_FREEDOM_LEVELS: readonly BlenderFreedomLevel[] = [
  {
    level: "A",
    title: "Paramètres d'un générateur existant",
    whatLlmWrites: "AssetRecipe.params (JSON borné par paramsSchema)",
    executor: "Générateur Python testé (ex. veg.tree_broadleaf)",
    targetSuccessRate: "≈ 99 %",
    minTrustLevel: 0,
    description:
      "Le LLM ne produit jamais de code bpy : il renseigne un formulaire typé (hauteur, rayon du houppier, niveaux de branches) validé par JSON Schema avant même de lancer Blender.",
  },
  {
    level: "B",
    title: "Programme de formes sûres",
    whatLlmWrites: "Arbre d'opérations pour core.shape_program",
    executor: "Interpréteur géométrique Python figé",
    targetSuccessRate: "≈ 95 %",
    minTrustLevel: 0,
    description:
      "Assemblage déclaratif de primitives, extrusions de profil, révolutions, biseaux, réseaux, miroirs et booléens exacts avec budget d'opérations plafonné.",
  },
  {
    level: "C",
    title: "Nouveau générateur paramétrique",
    whatLlmWrites: "Gabarit JSON (tâche generator.author), jamais de Python",
    executor: "Module Python figé, produit par le CLI + essai sur plus de 20 jeux de paramètres",
    targetSuccessRate: "Quorum 3",
    minTrustLevel: 2,
    description:
      "Réservé aux contributeurs de confiance (N2+). Le LLM décrit des paramètres bornés et un programme de formes ; les relecteurs régénèrent le module Python et le comparent à l'octet près, avec un quorum renforcé.",
  },
];

export type CliProviderOption =
  | "anthropic"
  | "google"
  | "openai"
  | "ollama"
  | "none";

/** Terminal pour lequel les commandes sont écrites (la syntaxe des variables change). */
export type CliShell = "bash" | "powershell";

/** Le CLI n'est pas publié sur npm : il se lance depuis une copie du dépôt. */
export const CLI_INVOCATION = "npm --prefix packages run cli --";

/** Réglages du CLI par fournisseur d'IA (miroir de `contributor-cli`, vérifié par les tests). */
export const CLI_PROVIDERS: Record<
  Exclude<CliProviderOption, "none">,
  { keyEnv: string | null; keyPlaceholder: string; model: string | null }
> = {
  anthropic: { keyEnv: "ANTHROPIC_API_KEY", keyPlaceholder: "sk-ant-...", model: null },
  google: { keyEnv: "GEMINI_API_KEY", keyPlaceholder: "AIza...", model: null },
  openai: { keyEnv: "OPENAI_API_KEY", keyPlaceholder: "sk-proj-...", model: null },
  // Ollama n'a pas de modèle par défaut : `--model` est obligatoire.
  ollama: { keyEnv: null, keyPlaceholder: "", model: "qwen3" },
};

export interface CliCommandOptions {
  capabilities: readonly Capability[];
  provider?: CliProviderOption;
  taskTypeId?: TaskTypeId;
  /** Traiter une seule tâche, puis quitter (`--max-tasks 1`). */
  single?: boolean;
  /** S'arrêter quand la file est vide (`--once`). */
  untilEmpty?: boolean;
  shell?: CliShell;
  /** Projet Supabase du site (valeurs publiques) ; à défaut, un texte à remplacer. */
  project?: { url?: string; anonKey?: string };
}

export interface CliCommandSpec {
  installCommand: string;
  loginCommand: string;
  /** Ligne qui pose la clé d'IA dans le terminal ; null si aucune clé n'est utile. */
  keyLine: string | null;
  runCommand: string;
  fullScript: string;
  requiresAiKey: boolean;
}

function quoteCliArg(value: string): string {
  // Entre guillemets, une liste à virgules n'est pas découpée par PowerShell.
  return /^[A-Za-z0-9_.:/@%+=-]+$/.test(value) ? value : `"${value}"`;
}

/**
 * Construit les commandes qui lancent le `contributor-cli` sur la machine du contributeur. La clé
 * d'IA reste dans une variable d'environnement du terminal et n'est jamais transmise à Terraloom.
 */
export function buildCliCommand(options: CliCommandOptions): CliCommandSpec {
  const caps: Capability[] =
    options.capabilities.length > 0 ? [...options.capabilities] : ["blender"];
  const needsAi = caps.includes("llm") || caps.includes("vision");
  const provider =
    options.provider && options.provider !== "none"
      ? options.provider
      : "anthropic";
  const providerSpec = CLI_PROVIDERS[provider];
  const shell = options.shell ?? "bash";

  const installCommand = "npm run setup:claude";
  const url = options.project?.url?.trim() || "https://votre-projet.supabase.co";
  const anonKey = options.project?.anonKey?.trim() || "sb_publishable_...";
  const loginCommand = `${CLI_INVOCATION} login --url ${quoteCliArg(url)} --anon-key ${quoteCliArg(anonKey)}`;

  const keyLine =
    needsAi && providerSpec.keyEnv
      ? shell === "powershell"
        ? `$env:${providerSpec.keyEnv} = "${providerSpec.keyPlaceholder}"`
        : `export ${providerSpec.keyEnv}="${providerSpec.keyPlaceholder}"`
      : null;

  const args: string[] = [
    CLI_INVOCATION,
    "run",
    `--capabilities ${quoteCliArg(caps.join(","))}`,
  ];
  if (needsAi) {
    args.push(`--ai-provider ${provider}`);
    if (providerSpec.model) args.push(`--model ${providerSpec.model}`);
  }
  if (options.taskTypeId) args.push(`--types ${options.taskTypeId}`);
  if (options.single) args.push("--max-tasks 1");
  if (options.untilEmpty) args.push("--once");
  const runCommand = args.join(" ");

  const script = [
    "# 1. À la racine de votre copie du dépôt : dépendances, une seule fois",
    installCommand,
    "",
    "# 2. Connexion au projet (clé PUBLIQUE), une seule fois. Ajoutez --github pour passer par GitHub",
    loginCommand,
    "",
  ];
  if (keyLine) {
    script.push(
      "# 3. Votre clé d'IA reste dans ce terminal (elle n'est JAMAIS envoyée à Terraloom)",
      keyLine,
    );
  } else if (needsAi) {
    script.push(
      `# 3. Aucune clé : Ollama tourne sur votre machine (ollama pull ${providerSpec.model ?? ""})`,
    );
  } else {
    script.push(
      "# 3. Aucun crédit ni clé d'IA requis : rejeu déterministe G2, Blender seul",
    );
  }
  script.push(
    "",
    "# 4. Vérifier l'installation, puis contribuer (Ctrl+C rend la tâche en cours)",
    `${CLI_INVOCATION} doctor`,
    runCommand,
  );

  return {
    installCommand,
    loginCommand,
    keyLine,
    runCommand,
    fullScript: script.join("\n"),
    requiresAiKey: keyLine !== null,
  };
}

// =====================================================================================
// PARSING TYPÉ DES CHARGES UTILES (TASK_PAYLOAD_SCHEMAS)
// =====================================================================================

export type ParsedTaskPayload =
  | { typeId: "asset.create"; data: TaskPayload<"asset.create"> }
  | { typeId: "material.define"; data: TaskPayload<"material.define"> }
  | { typeId: "biome.author"; data: TaskPayload<"biome.author"> }
  | { typeId: "stylekit.author"; data: TaskPayload<"stylekit.author"> }
  | { typeId: "lighting.author"; data: TaskPayload<"lighting.author"> }
  | { typeId: "generator.author"; data: TaskPayload<"generator.author"> }
  | { typeId: "asset.review.visual"; data: TaskPayload<"asset.review.visual"> }
  | { typeId: "asset.verify.replay"; data: TaskPayload<"asset.verify.replay"> }
  | { typeId: "logic.review"; data: TaskPayload<"logic.review"> }
  | { typeId: "meta.gap_analysis"; data: TaskPayload<"meta.gap_analysis"> }
  | { typeId: "meta.taxonomy_expand"; data: TaskPayload<"meta.taxonomy_expand"> };

/**
 * Valide et type `task.payload` contre `TASK_PAYLOAD_SCHEMAS[task.type_id]`.
 * Retourne `null` si la charge utile ne correspond pas au schéma attendu.
 */
export function parseTaskPayload(
  task: Pick<TaskRow, "type_id" | "payload">,
): ParsedTaskPayload | null {
  switch (task.type_id) {
    case "asset.create": {
      const res = TASK_PAYLOAD_SCHEMAS["asset.create"].safeParse(task.payload);
      return res.success ? { typeId: "asset.create", data: res.data } : null;
    }
    case "material.define": {
      const res = TASK_PAYLOAD_SCHEMAS["material.define"].safeParse(task.payload);
      return res.success ? { typeId: "material.define", data: res.data } : null;
    }
    case "biome.author": {
      const res = TASK_PAYLOAD_SCHEMAS["biome.author"].safeParse(task.payload);
      return res.success ? { typeId: "biome.author", data: res.data } : null;
    }
    case "stylekit.author": {
      const res = TASK_PAYLOAD_SCHEMAS["stylekit.author"].safeParse(task.payload);
      return res.success ? { typeId: "stylekit.author", data: res.data } : null;
    }
    case "lighting.author": {
      const res = TASK_PAYLOAD_SCHEMAS["lighting.author"].safeParse(task.payload);
      return res.success ? { typeId: "lighting.author", data: res.data } : null;
    }
    case "generator.author": {
      const res = TASK_PAYLOAD_SCHEMAS["generator.author"].safeParse(task.payload);
      return res.success ? { typeId: "generator.author", data: res.data } : null;
    }
    case "asset.review.visual": {
      const res = TASK_PAYLOAD_SCHEMAS["asset.review.visual"].safeParse(
        task.payload,
      );
      return res.success
        ? { typeId: "asset.review.visual", data: res.data }
        : null;
    }
    case "asset.verify.replay": {
      const res = TASK_PAYLOAD_SCHEMAS["asset.verify.replay"].safeParse(
        task.payload,
      );
      return res.success
        ? { typeId: "asset.verify.replay", data: res.data }
        : null;
    }
    case "logic.review": {
      const res = TASK_PAYLOAD_SCHEMAS["logic.review"].safeParse(task.payload);
      return res.success ? { typeId: "logic.review", data: res.data } : null;
    }
    case "meta.gap_analysis": {
      const res = TASK_PAYLOAD_SCHEMAS["meta.gap_analysis"].safeParse(
        task.payload,
      );
      return res.success
        ? { typeId: "meta.gap_analysis", data: res.data }
        : null;
    }
    case "meta.taxonomy_expand": {
      const res = TASK_PAYLOAD_SCHEMAS["meta.taxonomy_expand"].safeParse(
        task.payload,
      );
      return res.success
        ? { typeId: "meta.taxonomy_expand", data: res.data }
        : null;
    }
  }
}

// =====================================================================================
// FILTRAGE ET FACETTES DE LA FILE DE TÂCHES
// =====================================================================================

export interface ExtendedTaskFilter extends TaskFilter {
  kind?: TaskKind;
  /** Filtre uniquement les tâches réalisables sans crédit IA (Blender seul). */
  zeroAiOnly?: boolean;
}

/** Vérifie si une tâche s'exécute sans aucun appel LLM ni Vision (ex. rejeu G2). */
export function isZeroAiTask(
  task: Pick<TaskRow, "required_capabilities">,
): boolean {
  return (
    !task.required_capabilities.includes("llm") &&
    !task.required_capabilities.includes("vision")
  );
}

/**
 * Filtre et trie les micro-tâches par priorité décroissante puis date de création.
 */
export function filterTasks(
  tasks: readonly TaskRow[],
  taskTypes: readonly TaskTypeRow[],
  filter?: ExtendedTaskFilter,
): TaskRow[] {
  const validatedTasks = z.array(TaskRowSchema).parse(tasks);
  const typeById = new Map<TaskTypeId, TaskTypeRow>(
    taskTypes.map((t) => [t.id, t]),
  );
  const search = filter?.search?.trim().toLowerCase() ?? "";

  const filtered = validatedTasks
    .filter((task) => {
      if (filter?.status && task.status !== filter.status) return false;
      if (filter?.typeId && task.type_id !== filter.typeId) return false;
      if (filter?.kind) {
        const taskType = typeById.get(task.type_id);
        if (taskType?.kind !== filter.kind) return false;
      }
      if (
        filter?.capability &&
        !task.required_capabilities.includes(filter.capability)
      ) {
        return false;
      }
      if (filter?.zeroAiOnly && !isZeroAiTask(task)) {
        return false;
      }
      if (filter?.origin && task.origin !== filter.origin) return false;

      if (search.length > 0) {
        const inTitle = task.title.toLowerCase().includes(search);
        const inType = task.type_id.toLowerCase().includes(search);
        const inId = task.id.toLowerCase().includes(search);
        const inDedupe = (task.dedupe_key ?? "").toLowerCase().includes(search);
        if (!inTitle && !inType && !inId && !inDedupe) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.created_at.localeCompare(b.created_at);
    });

  if (typeof filter?.limit === "number" && filter.limit > 0) {
    return filtered.slice(0, filter.limit);
  }
  return filtered;
}

export interface TaskQueueFacets {
  statusCounts: Record<TaskStatus, number>;
  kindCounts: Record<TaskKind, number>;
  capabilityCounts: Record<Capability, number>;
  originCounts: Record<TaskRow["origin"], number>;
  typeCounts: Record<TaskTypeId, number>;
  zeroAiCount: number;
}

/** Calcule les compteurs par facette pour la barre de filtres de la file de tâches. */
export function extractTaskQueueFacets(
  tasks: readonly TaskRow[],
  taskTypes: readonly TaskTypeRow[],
): TaskQueueFacets {
  const typeById = new Map<TaskTypeId, TaskTypeRow>(
    taskTypes.map((t) => [t.id, t]),
  );

  const statusCounts: Record<TaskStatus, number> = {
    queued: 0,
    leased: 0,
    submitted: 0,
    accepted: 0,
    rejected: 0,
    dead: 0,
  };
  const kindCounts: Record<TaskKind, number> = {
    generate: 0,
    review: 0,
    meta: 0,
  };
  const capabilityCounts: Record<Capability, number> = {
    llm: 0,
    vision: 0,
    blender: 0,
  };
  const originCounts: Record<TaskRow["origin"], number> = {
    seed: 0,
    meta: 0,
    review: 0,
    system: 0,
  };
  const typeCounts = Object.fromEntries(
    ALL_TASK_TYPE_IDS.map((id) => [id, 0]),
  ) as Record<TaskTypeId, number>;

  let zeroAiCount = 0;

  for (const task of tasks) {
    statusCounts[task.status] = (statusCounts[task.status] ?? 0) + 1;
    originCounts[task.origin] = (originCounts[task.origin] ?? 0) + 1;
    typeCounts[task.type_id] = (typeCounts[task.type_id] ?? 0) + 1;

    const tt = typeById.get(task.type_id);
    if (tt) {
      kindCounts[tt.kind] = (kindCounts[tt.kind] ?? 0) + 1;
    }

    for (const cap of task.required_capabilities) {
      capabilityCounts[cap] = (capabilityCounts[cap] ?? 0) + 1;
    }

    if (isZeroAiTask(task)) {
      zeroAiCount++;
    }
  }

  return {
    statusCounts,
    kindCounts,
    capabilityCounts,
    originCounts,
    typeCounts,
    zeroAiCount,
  };
}

// =====================================================================================
// ASSEMBLAGE DU DÉTAIL D'UNE TÂCHE, DE SES SOUMISSIONS ET DE SES REVUES
// =====================================================================================

export interface EnrichedSubmission {
  submission: SubmissionRow;
  contributor: ProfileRow | null;
  reviews: EnrichedReview[];
}

export interface EnrichedReview {
  review: ReviewRow;
  reviewer: ProfileRow | null;
  averageScore: number | null;
}

export interface EnrichedTaskDetail {
  task: TaskRow;
  taskType: TaskTypeRow | null;
  parsedPayload: ParsedTaskPayload | null;
  leaseOwnerProfile: ProfileRow | null;
  parentTask: TaskRow | null;
  spawnedTasks: TaskRow[];
  submissions: EnrichedSubmission[];
  reviews: EnrichedReview[];
}

/** Calcule la moyenne arithmétique des notes `0..5` d'une revue par les pairs. */
export function computeReviewAverageScore(
  scores: Record<string, unknown>,
): number | null {
  const numericValues = Object.values(scores).filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v),
  );
  if (numericValues.length === 0) return null;
  const sum = numericValues.reduce((acc, v) => acc + v, 0);
  return Number((sum / numericValues.length).toFixed(2));
}

/** Formate un nombre d'octets en unité lisible (o, Ko, Mo). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

/**
 * Construit le dossier détaillé complet d'une micro-tâche avec son type, sa charge
 * utile typée, ses soumissions, les artefacts et les revues par les pairs.
 */
export function buildEnrichedTaskDetail(
  taskId: string,
  tasks: readonly TaskRow[],
  taskTypes: readonly TaskTypeRow[],
  submissions: readonly SubmissionRow[],
  reviews: readonly ReviewRow[],
  profiles: readonly ProfileRow[],
): EnrichedTaskDetail | null {
  const validatedTasks = z.array(TaskRowSchema).parse(tasks);
  const task = validatedTasks.find((t) => t.id === taskId);
  if (!task) return null;

  const validatedTypes = z.array(TaskTypeRowSchema).parse(taskTypes);
  const validatedSubmissions = z.array(SubmissionRowSchema).parse(submissions);
  const validatedReviews = z.array(ReviewRowSchema).parse(reviews);
  const validatedProfiles = z.array(ProfileRowSchema).parse(profiles);

  const profileById = new Map(validatedProfiles.map((p) => [p.id, p]));
  const taskType = validatedTypes.find((tt) => tt.id === task.type_id) ?? null;
  const parsedPayload = parseTaskPayload(task);

  const leaseOwnerProfile = task.lease_owner
    ? profileById.get(task.lease_owner) ?? null
    : null;

  const parentTask = task.parent_task_id
    ? validatedTasks.find((t) => t.id === task.parent_task_id) ?? null
    : null;

  const spawnedTasks = validatedTasks.filter(
    (t) => t.parent_task_id === task.id,
  );

  const matchingSubmissions = validatedSubmissions.filter(
    (sub) =>
      sub.task_id === task.id ||
      (task.target_submission_id !== null &&
        sub.id === task.target_submission_id),
  );
  const submissionIds = new Set(matchingSubmissions.map((s) => s.id));

  const matchingReviews = validatedReviews.filter(
    (rev) => rev.task_id === task.id || submissionIds.has(rev.submission_id),
  );

  const enrichedReviews: EnrichedReview[] = matchingReviews.map((rev) => ({
    review: rev,
    reviewer: profileById.get(rev.reviewer_id) ?? null,
    averageScore: computeReviewAverageScore(rev.scores),
  }));

  const enrichedSubmissions: EnrichedSubmission[] = matchingSubmissions.map(
    (sub) => ({
      submission: sub,
      contributor: profileById.get(sub.contributor_id) ?? null,
      reviews: enrichedReviews.filter(
        (er) => er.review.submission_id === sub.id,
      ),
    }),
  );

  return {
    task,
    taskType,
    parsedPayload,
    leaseOwnerProfile,
    parentTask,
    spawnedTasks,
    submissions: enrichedSubmissions,
    reviews: enrichedReviews,
  };
}

// =====================================================================================
// CLASSEMENT ET FICHE PROFIL DE CONTRIBUTEUR
// =====================================================================================

export interface ContributorProfileSummary {
  profile: ProfileRow;
  leaderboardEntry: LeaderboardRow | null;
  trustSpec: TrustLevelSpec;
  acceptanceRatePercent: number;
  leasedTasks: TaskRow[];
  submissions: Array<{
    submission: SubmissionRow;
    task: TaskRow | null;
    reviews: ReviewRow[];
  }>;
  authoredReviews: Array<{
    review: ReviewRow;
    submission: SubmissionRow | null;
    task: TaskRow | null;
    averageScore: number | null;
  }>;
  catalogItems: CatalogItemRow[];
}

/**
 * Assemble la fiche complète d'un contributeur (statistiques, niveau de confiance,
 * soumissions, revues rédigées, baux actifs et entrées publiées au catalogue).
 */
export function buildContributorProfileSummary(
  profile: ProfileRow,
  leaderboard: readonly LeaderboardRow[],
  tasks: readonly TaskRow[],
  submissions: readonly SubmissionRow[],
  reviews: readonly ReviewRow[],
  catalogItems: readonly CatalogItemRow[],
): ContributorProfileSummary {
  const validProfile = ProfileRowSchema.parse(profile);
  const validLeaderboard = z.array(LeaderboardRowSchema).parse(leaderboard);
  const validTasks = z.array(TaskRowSchema).parse(tasks);
  const validSubmissions = z.array(SubmissionRowSchema).parse(submissions);
  const validReviews = z.array(ReviewRowSchema).parse(reviews);
  const validCatalogItems = z.array(CatalogItemRowSchema).parse(catalogItems);

  const taskById = new Map(validTasks.map((t) => [t.id, t]));
  const submissionById = new Map(validSubmissions.map((s) => [s.id, s]));

  const leaderboardEntry =
    validLeaderboard.find((l) => l.contributor_id === validProfile.id) ?? null;

  const totalDecided =
    validProfile.accepted_count + validProfile.rejected_count;
  const acceptanceRatePercent =
    totalDecided > 0
      ? Math.round((validProfile.accepted_count / totalDecided) * 100)
      : 100;

  const leasedTasks = validTasks.filter(
    (t) => t.lease_owner === validProfile.id,
  );

  const contributorSubmissions = validSubmissions
    .filter((s) => s.contributor_id === validProfile.id)
    .map((submission) => ({
      submission,
      task: taskById.get(submission.task_id) ?? null,
      reviews: validReviews.filter((r) => r.submission_id === submission.id),
    }));

  const authoredReviews = validReviews
    .filter((r) => r.reviewer_id === validProfile.id)
    .map((review) => {
      const submission = submissionById.get(review.submission_id) ?? null;
      const task =
        taskById.get(review.task_id) ??
        (submission ? taskById.get(submission.task_id) ?? null : null);
      return {
        review,
        submission,
        task,
        averageScore: computeReviewAverageScore(review.scores),
      };
    });

  const authoredCatalogItems = validCatalogItems.filter(
    (item) => item.author_id === validProfile.id,
  );

  return {
    profile: validProfile,
    leaderboardEntry,
    trustSpec: getTrustLevelSpec(validProfile.trust_level),
    acceptanceRatePercent,
    leasedTasks,
    submissions: contributorSubmissions,
    authoredReviews,
    catalogItems: authoredCatalogItems,
  };
}

export interface ContributeWorkspaceData {
  queueStats: QueueStatsRow;
  taskTypes: TaskTypeRow[];
  tasks: TaskRow[];
  submissions: SubmissionRow[];
  reviews: ReviewRow[];
  leaderboard: LeaderboardRow[];
  profiles: ProfileRow[];
  catalogItems: CatalogItemRow[];
}

/** Données affichées quand la base ne répond pas. */
export const EMPTY_CONTRIBUTE_DATA: ContributeWorkspaceData = {
  queueStats: {
    queued: 0,
    leased: 0,
    in_review: 0,
    accepted_24h: 0,
    active_contributors_24h: 0,
    catalog_published: 0,
  },
  taskTypes: [],
  tasks: [],
  submissions: [],
  reviews: [],
  leaderboard: [],
  profiles: [],
  catalogItems: [],
};

/**
 * Charge l'ensemble des données nécessaires aux pages Contribuer, File de tâches
 * et Classement depuis `DataSource`.
 */
export async function loadContributeWorkspaceData(
  dataSource: DataSource,
): Promise<ContributeWorkspaceData> {
  const [
    queueStats,
    taskTypes,
    tasks,
    submissions,
    reviews,
    leaderboard,
    profiles,
    catalogItems,
  ] = await Promise.all([
    dataSource.getQueueStats(),
    dataSource.listTaskTypes(),
    dataSource.listTasks(),
    dataSource.listSubmissions(),
    dataSource.listReviews(),
    dataSource.getLeaderboard(),
    dataSource.listProfiles(),
    dataSource.listCatalogItems(),
  ]);

  return {
    queueStats,
    taskTypes,
    tasks,
    submissions,
    reviews,
    leaderboard,
    profiles,
    catalogItems,
  };
}

/**
 * Variante de pastille d'un niveau de confiance (N0 à N3).
 * Fonction pure hors module client : utilisable aussi depuis les composants serveur.
 */
export function trustLevelBadgeVariant(level: number): BadgeVariant {
  if (level >= 3) return "emerald";
  if (level === 2) return "sky";
  if (level === 1) return "amber";
  return "outline";
}
