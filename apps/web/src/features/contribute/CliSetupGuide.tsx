"use client";

import { useMemo, useState } from "react";
import {
  ASSET_STANDARD,
  RPC,
  type Capability,
  type TaskTypeId,
  type TaskTypeRow,
} from "@terraloom/contracts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  SectionHeading,
} from "@/components/ui";
import {
  ALL_CAPABILITIES,
  BLENDER_FREEDOM_LEVELS,
  CAPABILITY_LABELS,
  VALIDATION_GATES,
  buildCliCommand,
  type CliProviderOption,
  type CliShell,
} from "./contribute-utils";
import { readPublicEnv } from "@/lib/public-env";

export interface CliSetupGuideProps {
  taskTypes: readonly TaskTypeRow[];
  initialCapabilities?: readonly Capability[];
  initialProvider?: CliProviderOption;
  initialTaskTypeId?: TaskTypeId;
}

/** Options de `run` qui complètent les commandes générées (miroir de `terraloom run --help`). */
const RUN_OPTIONS: ReadonlyArray<{ flag: string; role: string }> = [
  { flag: "--save", role: "mémoriser les capacités et les types de cette machine" },
  { flag: "--types a,b", role: "types de tâche à réclamer, ou « all »" },
  { flag: "--max-tasks n", role: "s'arrêter après n tâches" },
  { flag: "--once", role: "s'arrêter dès que la file est vide" },
  { flag: "--model nom", role: "modèle d'IA (obligatoire avec Ollama)" },
  { flag: "--max-usd 0.5", role: "plafond de dépense d'IA de la session, 1 $ par défaut" },
];

/** Variables d'environnement lues par le CLI (en plus des clés des fournisseurs). */
const CLI_ENV_VARS: ReadonlyArray<{ name: string; role: string }> = [
  { name: "TERRALOOM_SUPABASE_URL", role: "remplace --url" },
  { name: "TERRALOOM_SUPABASE_ANON_KEY", role: "remplace --anon-key" },
  { name: "TERRALOOM_CAPABILITIES", role: "remplace --capabilities" },
  { name: "TERRALOOM_TASK_TYPES", role: "remplace --types" },
  { name: "TERRALOOM_AI_PROVIDER", role: "remplace --ai-provider" },
  { name: "TERRALOOM_AI_MODEL", role: "remplace --model" },
  { name: "TERRALOOM_AI_MAX_USD", role: "remplace --max-usd" },
  { name: "TERRALOOM_BLENDER", role: "chemin de l'exécutable de Blender" },
  { name: "OLLAMA_HOST", role: "adresse d'Ollama, 127.0.0.1:11434 par défaut" },
];

const PROVIDER_LABELS: Record<CliProviderOption, string> = {
  anthropic: "Anthropic (ANTHROPIC_API_KEY locale)",
  google: "Google Gemini (GEMINI_API_KEY locale)",
  openai: "OpenAI (OPENAI_API_KEY locale)",
  ollama: "Ollama local (0 €, sans clé ; modèle à préciser)",
  none: "Aucune IA (Blender seul — Rejeu G2)",
};

/**
 * Guide d'installation du `@terraloom/contributor-cli`, garanties de confidentialité
 * des clés locales, 3 niveaux d'abstraction Blender et portes de validation G0–G4.
 */
export function CliSetupGuide({
  taskTypes,
  initialCapabilities = ["llm", "blender"],
  initialProvider = "anthropic",
  initialTaskTypeId,
}: CliSetupGuideProps) {
  const [capabilities, setCapabilities] = useState<Capability[]>([
    ...initialCapabilities,
  ]);
  const [provider, setProvider] =
    useState<CliProviderOption>(initialProvider);
  const [selectedTaskType, setSelectedTaskType] = useState<
    TaskTypeId | undefined
  >(initialTaskTypeId);
  const [singleMode, setSingleMode] = useState(false);
  const [shell, setShell] = useState<CliShell>("bash");
  const [copied, setCopied] = useState(false);

  const toggleCapability = (cap: Capability) => {
    setCapabilities((prev) => {
      if (prev.includes(cap)) {
        const next = prev.filter((c) => c !== cap);
        return next.length > 0 ? next : [cap];
      }
      return [...prev, cap];
    });
  };

  const applyPreset = (
    nextCaps: Capability[],
    nextProvider: CliProviderOption,
    nextType?: TaskTypeId,
  ) => {
    setCapabilities(nextCaps);
    setProvider(nextProvider);
    setSelectedTaskType(nextType);
  };

  const commandSpec = useMemo(() => {
    const env = readPublicEnv();
    return buildCliCommand({
      capabilities,
      provider,
      taskTypeId: selectedTaskType,
      single: singleMode,
      shell,
      project: {
        url: env.NEXT_PUBLIC_SUPABASE_URL,
        anonKey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      },
    });
  }, [capabilities, provider, selectedTaskType, singleMode, shell]);

  const compatibleTaskTypes = useMemo(
    () =>
      taskTypes.filter((tt) =>
        tt.capabilities.every((req) => capabilities.includes(req)),
      ),
    [taskTypes, capabilities],
  );

  const handleCopy = async () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(commandSpec.fullScript);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } catch {
        setCopied(false);
      }
    }
  };

  return (
    <div className="space-y-10" data-testid="cli-setup-guide">
      {/* Garantie : les clés ne quittent jamais la machine */}
      <Card
        className="border-emerald-500/35"
        data-testid="cli-privacy-guarantee"
      >
        <CardHeader className="border-b border-[#223042] pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="emerald">Confidentialité absolue</Badge>
              <Badge variant="amber">0 colonne de clé API en base</Badge>
              <Badge variant="sky">Exécution 100 % locale</Badge>
            </div>
            <span className="font-mono text-xs text-slate-400">
              Blender {ASSET_STANDARD.blenderVersion} · RLS + RPC security definer
            </span>
          </div>
          <CardTitle className="mt-2 text-xl">
            Comment ça marche : vos clés d&apos;IA ne quittent jamais votre machine
          </CardTitle>
          <CardDescription>
            Terraloom ne possède aucun serveur d&apos;IA ni de rendu. Votre machine réclame une micro-tâche, interroge directement votre modèle (ou exécute Blender seul sans IA), valide la géométrie hors ligne et ne soumet que le résultat normalisé.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-6 pt-5">
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="rounded-xl border border-emerald-500/30 bg-[#0b0f14]/90 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-emerald-300">
                  1. PC DU CONTRIBUTEUR
                </span>
                <Badge variant="emerald">Zone privée</Badge>
              </div>
              <h4 className="mt-2 text-sm font-semibold text-slate-100">
                Clé en variable d&apos;environnement + Blender headless
              </h4>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                Le <code className="font-mono text-emerald-300">contributor-cli</code> lit votre clé dans l&apos;environnement du terminal (<code className="font-mono">ANTHROPIC_API_KEY</code>, <code className="font-mono">GEMINI_API_KEY</code>, <code className="font-mono">OPENAI_API_KEY</code>) et appelle directement l&apos;API du fournisseur ou votre instance Ollama locale.
              </p>
            </div>

            <div className="rounded-xl border border-sky-500/30 bg-[#0b0f14]/90 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-sky-300">
                  2. PROTOCOLE RPC SUPABASE
                </span>
                <Badge variant="sky">4 RPC atomiques</Badge>
              </div>
              <h4 className="mt-2 text-sm font-semibold text-slate-100">
                {RPC.claimTask} → {RPC.heartbeatTask} → {RPC.submitTask} (ou {RPC.releaseTask})
              </h4>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                La sélection utilise <code className="font-mono text-sky-300">SELECT … FOR UPDATE SKIP LOCKED</code> : zéro collision entre contributeurs. La colonne <code className="font-mono">model_info</code> n&apos;enregistre que le nom du modèle et le nombre de jetons, jamais de secret.
              </p>
            </div>

            <div className="rounded-xl border border-amber-500/30 bg-[#0b0f14]/90 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-amber-300">
                  3. MODE 0 € SANS CRÉDIT IA
                </span>
                <Badge variant="amber">Rejeu G2</Badge>
              </div>
              <h4 className="mt-2 text-sm font-semibold text-slate-100">
                Contribuez avec Blender seul (asset.verify.replay)
              </h4>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                Pas d&apos;abonnement IA ? Déclarez uniquement la capacité <code className="font-mono text-amber-300">blender</code> : votre machine rejoue les recettes <code className="font-mono">AssetRecipe</code> des pairs, vérifie <code className="font-mono">metricsHash</code> et gagne de la réputation.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Installation et configurateur interactif du CLI */}
      <Card data-testid="cli-command-builder">
        <CardHeader className="border-b border-[#223042] pb-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <Badge variant="sky">@terraloom/contributor-cli</Badge>
              <CardTitle className="mt-2 text-lg">
                Installation et configuration de votre agent local
              </CardTitle>
              <CardDescription>
                Il vous faut Node.js ≥ 22.12, git, une copie du dépôt et, pour les tâches d&apos;assets, Blender {ASSET_STANDARD.blenderVersion}. Sélectionnez les capacités de votre machine pour générer les commandes à exécuter à la racine du dépôt.
              </CardDescription>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="cli-preset-full"
                onClick={() =>
                  applyPreset(["llm", "vision", "blender"], "anthropic")
                }
              >
                Profil complet (LLM + Vision + Blender)
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="cli-preset-zero-ai"
                onClick={() =>
                  applyPreset(["blender"], "none", "asset.verify.replay")
                }
              >
                Profil 0 € sans clé IA (Rejeu Blender G2)
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="grid gap-6 pt-5 lg:grid-cols-12">
          {/* Options à gauche */}
          <div className="space-y-4 lg:col-span-5">
            <div className="space-y-2">
              <span className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
                1. Capacités déclarées à claim_task
              </span>
              <div className="grid gap-2">
                {ALL_CAPABILITIES.map((cap) => {
                  const active = capabilities.includes(cap);
                  return (
                    <button
                      key={cap}
                      type="button"
                      onClick={() => toggleCapability(cap)}
                      aria-pressed={active}
                      data-testid={`cli-cap-toggle-${cap}`}
                      className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                        active
                          ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-200"
                          : "border-[#223042] bg-[#0b0f14] text-slate-400 hover:border-slate-600"
                      }`}
                    >
                      <span>
                        <strong className="font-mono uppercase">{cap}</strong> —{" "}
                        {CAPABILITY_LABELS[cap]}
                      </span>
                      <Badge variant={active ? "emerald" : "outline"}>
                        {active ? "Activé" : "Inactif"}
                      </Badge>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-300">
                  2. Fournisseur d&apos;IA local
                </span>
                <select
                  value={provider}
                  onChange={(e) =>
                    setProvider(e.target.value as CliProviderOption)
                  }
                  data-testid="cli-provider-select"
                  className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                >
                  {(Object.keys(PROVIDER_LABELS) as CliProviderOption[]).map(
                    (opt) => (
                      <option key={opt} value={opt}>
                        {PROVIDER_LABELS[opt]}
                      </option>
                    ),
                  )}
                </select>
              </label>

              <label className="space-y-1 text-xs">
                <span className="font-medium text-slate-300">
                  3. Restreindre à un type de tâche (optionnel)
                </span>
                <select
                  value={selectedTaskType ?? ""}
                  onChange={(e) =>
                    setSelectedTaskType(
                      (e.target.value as TaskTypeId) || undefined,
                    )
                  }
                  data-testid="cli-task-type-select"
                  className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                >
                  <option value="">
                    Tous les types compatibles ({compatibleTaskTypes.length})
                  </option>
                  {taskTypes.map((tt) => (
                    <option key={tt.id} value={tt.id}>
                      {tt.title} ({tt.id} · +{tt.reward_points} pts)
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={singleMode}
                onChange={(e) => setSingleMode(e.target.checked)}
                data-testid="cli-single-checkbox"
                className="h-4 w-4 rounded border-[#223042] bg-[#0b0f14] text-emerald-500"
              />
              <span>
                Traiter une seule tâche puis quitter (<code className="font-mono">--max-tasks 1</code>)
              </span>
            </label>
          </div>

          {/* Terminal généré à droite */}
          <div className="flex flex-col justify-between space-y-4 lg:col-span-7">
            <div className="rounded-xl border border-[#223042] bg-[#070a0e] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1b2636] pb-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-emerald-300">
                    terminal — contributor-cli
                  </span>
                  <Badge
                    variant={commandSpec.requiresAiKey ? "sky" : "emerald"}
                  >
                    {commandSpec.requiresAiKey
                      ? "Clé locale dans le shell"
                      : "0 clé API externe requise"}
                  </Badge>
                </div>
                <select
                  value={shell}
                  onChange={(e) => setShell(e.target.value as CliShell)}
                  aria-label="Terminal utilisé"
                  data-testid="cli-shell-select"
                  className="rounded-lg border border-[#223042] bg-[#0b0f14] px-2 py-1 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                >
                  <option value="bash">macOS / Linux (bash, zsh)</option>
                  <option value="powershell">Windows (PowerShell)</option>
                </select>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCopy}
                  data-testid="cli-copy-script"
                >
                  {copied ? "Copié !" : "Copier les commandes"}
                </Button>
              </div>

              <pre
                data-testid="cli-generated-script"
                className="mt-3 overflow-x-auto font-mono text-xs leading-relaxed text-slate-200"
              >
                {commandSpec.fullScript}
              </pre>
            </div>

            <div
              className="grid gap-3 rounded-xl border border-[#223042] bg-[#0b0f14]/80 p-3.5 text-xs sm:grid-cols-2"
              data-testid="cli-reference"
            >
              <div>
                <span className="font-semibold text-slate-200">
                  Autres options de <code className="font-mono">run</code>
                </span>
                <dl className="mt-2 space-y-1.5">
                  {RUN_OPTIONS.map((o) => (
                    <div key={o.flag}>
                      <dt className="font-mono text-emerald-300">{o.flag}</dt>
                      <dd className="text-slate-400">{o.role}</dd>
                    </div>
                  ))}
                </dl>
              </div>
              <div>
                <span className="font-semibold text-slate-200">
                  Variables d&apos;environnement
                </span>
                <dl className="mt-2 space-y-1.5">
                  {CLI_ENV_VARS.map((v) => (
                    <div key={v.name}>
                      <dt className="font-mono break-all text-sky-300">{v.name}</dt>
                      <dd className="text-slate-400">{v.role}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>

            <div className="rounded-xl border border-[#223042] bg-[#0b0f14]/80 p-3.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-200">
                  Types de tâches éligibles avec vos capacités ({compatibleTaskTypes.length}/
                  {taskTypes.length})
                </span>
                <span className="font-mono text-[11px] text-slate-400">
                  capacités : [{capabilities.join(", ")}]
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {compatibleTaskTypes.map((tt) => (
                  <Badge
                    key={tt.id}
                    variant="emerald"
                    className="font-mono text-[11px]"
                  >
                    {tt.id} (+{tt.reward_points} pts)
                  </Badge>
                ))}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Les 3 niveaux de liberté Blender */}
      <div className="space-y-4" data-testid="blender-freedom-levels">
        <SectionHeading
          eyebrow="Défi 1 — Abstraction Blender"
          badgeVariant="amber"
          title="Trois niveaux de liberté : le LLM n'écrit jamais de script bpy libre"
          description="Remplacer l'écriture de code arbitraire par le remplissage d'une recette paramétrique garantit la sécurité de la machine et un taux de succès proche de 99 %."
        />

        <div className="grid gap-4 lg:grid-cols-3">
          {BLENDER_FREEDOM_LEVELS.map((lvl) => (
            <Card key={lvl.level} data-testid={`freedom-level-${lvl.level}`}>
              <CardHeader className="border-b border-[#223042] pb-3">
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="amber">Niveau {lvl.level}</Badge>
                  <Badge variant="emerald">Succès {lvl.targetSuccessRate}</Badge>
                </div>
                <CardTitle className="mt-2 text-base">{lvl.title}</CardTitle>
                <CardDescription className="font-mono text-xs text-sky-300">
                  {lvl.whatLlmWrites}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2.5 pt-3 text-xs">
                <p className="leading-relaxed text-slate-300">
                  {lvl.description}
                </p>
                <div className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-2.5 font-mono text-[11px] text-slate-400">
                  <div>Exécuteur : {lvl.executor}</div>
                  <div>Confiance min. : N{lvl.minTrustLevel}</div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      {/* Les 5 portes de validation G0 à G4 */}
      <div className="space-y-4" data-testid="validation-gates-section">
        <SectionHeading
          eyebrow="Pipeline de normalisation G0 → G4"
          badgeVariant="emerald"
          title="Cinq portes de validation automatique avant le CDN"
          description="La recette JSON (quelques Ko) est la source de vérité. Le GLB est un artefact reconstructible vérifié par rejeu déterministe."
        />

        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
          {VALIDATION_GATES.map((gate) => (
            <Card
              key={gate.gate}
              data-testid={`validation-gate-${gate.gate}`}
              className="flex flex-col justify-between"
            >
              <CardHeader className="border-b border-[#223042] pb-3">
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="emerald" className="font-mono">
                    Porte {gate.gate}
                  </Badge>
                  <span className="font-mono text-[11px] text-amber-300">
                    {gate.aiCost}
                  </span>
                </div>
                <CardTitle className="mt-2 text-sm">{gate.title}</CardTitle>
                <CardDescription className="text-[11px]">
                  {gate.where}
                </CardDescription>
              </CardHeader>

              <CardContent className="space-y-2.5 pt-3 text-xs">
                <p className="leading-relaxed text-slate-300">{gate.summary}</p>
                <ul className="space-y-1 border-t border-[#1e293b] pt-2 text-[11px] text-slate-400">
                  {gate.checks.map((check) => (
                    <li key={check} className="flex items-start gap-1.5">
                      <span className="text-emerald-400">✓</span>
                      <span>{check}</span>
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
