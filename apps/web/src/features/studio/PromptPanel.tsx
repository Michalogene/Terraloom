"use client";

import { useState } from "react";
import { SOLVER_STAGES, type SolverStage } from "@terraloom/contracts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui";
import {
  STUDIO_SIZE_PRESETS_M,
  formatPromptForClipboard,
  useStudioStore,
  type StudioAiMode,
  type StudioLlmProvider,
} from "./store";
import { SOLVER_STAGE_LABELS, type SolverTransportFactory, useSolver } from "./use-solver";

export interface PromptPanelProps {
  transportFactory?: SolverTransportFactory;
  aiModeOverride?: StudioAiMode;
}

function resolveStageState(
  stage: SolverStage,
  stageIndex: number,
  solverStatus: string,
  currentProgressIndex: number | null,
): "completed" | "active" | "pending" {
  if (solverStatus === "done") return "completed";
  if (currentProgressIndex === null) return "pending";
  if (stageIndex < currentProgressIndex) return "completed";
  if (stageIndex === currentProgressIndex && solverStatus === "solving") {
    return "active";
  }
  if (stage === "validate" && currentProgressIndex >= SOLVER_STAGES.length - 1 && solverStatus !== "solving") {
    return "completed";
  }
  return "pending";
}

export function PromptPanel({
  transportFactory,
  aiModeOverride,
}: PromptPanelProps) {
  const prompt = useStudioStore((s) => s.prompt);
  const sizeM = useStudioStore((s) => s.sizeM);
  const seed = useStudioStore((s) => s.seed);
  const storeAiMode = useStudioStore((s) => s.aiMode);
  const aiMode = aiModeOverride ?? storeAiMode;
  const llmProvider = useStudioStore((s) => s.llmProvider);
  const llmModel = useStudioStore((s) => s.llmModel);
  const apiKey = useStudioStore((s) => s.apiKey);
  const llmStatus = useStudioStore((s) => s.llmStatus);
  const llmError = useStudioStore((s) => s.llmError);
  const builtPrompt = useStudioStore((s) => s.builtPrompt);
  const rawResponseText = useStudioStore((s) => s.rawResponseText);
  const parseIssues = useStudioStore((s) => s.parseIssues);
  const blueprint = useStudioStore((s) => s.blueprint);

  const setPrompt = useStudioStore((s) => s.setPrompt);
  const setSizeM = useStudioStore((s) => s.setSizeM);
  const setSeed = useStudioStore((s) => s.setSeed);
  const randomizeSeed = useStudioStore((s) => s.randomizeSeed);
  const setAiMode = useStudioStore((s) => s.setAiMode);
  const setLlmProvider = useStudioStore((s) => s.setLlmProvider);
  const setLlmModel = useStudioStore((s) => s.setLlmModel);
  const setApiKey = useStudioStore((s) => s.setApiKey);
  const clearApiKey = useStudioStore((s) => s.clearApiKey);
  const buildAuthoringPrompt = useStudioStore((s) => s.buildAuthoringPrompt);
  const setRawResponseText = useStudioStore((s) => s.setRawResponseText);
  const parseAuthoringResponse = useStudioStore((s) => s.parseAuthoringResponse);
  const simulateAiResponse = useStudioStore((s) => s.simulateAiResponse);

  const {
    solverStatus,
    solverProgress,
    solverError,
    isSolving,
    solveBlueprint,
    runPromptToWorldPipeline,
    cancelSolve,
  } = useSolver(transportFactory);

  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [showBuiltPromptPreview, setShowBuiltPromptPreview] = useState(false);

  const handleCopyPrompt = async () => {
    const built = await buildAuthoringPrompt();
    const formatted = formatPromptForClipboard(built);
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(formatted);
      } catch {
        // Presse-papiers restreint par le navigateur
      }
    }
    setCopiedPrompt(true);
    setShowBuiltPromptPreview(true);
  };

  const handleSimulateOnly = async () => {
    await simulateAiResponse();
  };

  const handleParseAndSolve = async () => {
    const parsed = await parseAuthoringResponse();
    if (parsed.ok && parsed.blueprint) {
      await solveBlueprint(parsed.blueprint);
    }
  };

  const handleGenerateSimulatedPipeline = async () => {
    await runPromptToWorldPipeline({ useSimulatedResponse: true });
  };

  const handleCallBrowserKeyAndSolve = async () => {
    await runPromptToWorldPipeline({ useSimulatedResponse: false });
  };

  const progressPercent = solverProgress
    ? Math.min(100, Math.max(0, Math.round(solverProgress.fraction * 100)))
    : solverStatus === "done"
      ? 100
      : 0;

  return (
    <div className="space-y-4" data-testid="studio-prompt-panel">
      {/* Étape 1 : Saisie de l'intention, taille et graine */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2">
            <Badge variant="amber">1. Intention spatiale</Badge>
            <span className="font-mono text-xs text-slate-400">
              Zéro coordonnée
            </span>
          </div>
          <CardTitle className="mt-1.5 text-base">
            Décrivez le monde à assembler
          </CardTitle>
          <CardDescription>
            Votre prompt décrit le relief, les biomes, les lieux et l&apos;ambiance. Le solveur calcule toute la géométrie.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          <div>
            <label
              htmlFor="studio-prompt"
              className="block text-xs font-medium text-slate-300"
            >
              Description de la map (prompt)
            </label>
            <textarea
              id="studio-prompt"
              data-testid="studio-prompt-input"
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Ex. : Une vallée alpine entourée de crêtes rocheuses, un hameau en bois au centre et un lac glaciaire au sud-est…"
              className="mt-1.5 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* Taille du monde */}
            <div>
              <label
                htmlFor="studio-size"
                className="block text-xs font-medium text-slate-300"
              >
                Taille du monde (mètres)
              </label>
              <select
                id="studio-size"
                data-testid="studio-size-select"
                value={sizeM}
                onChange={(e) => setSizeM(Number(e.target.value))}
                className="mt-1.5 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 font-mono text-sm text-slate-100 focus:border-emerald-400 focus:outline-none"
              >
                {STUDIO_SIZE_PRESETS_M.map((preset) => (
                  <option key={preset} value={preset}>
                    {preset} m × {preset} m
                  </option>
                ))}
              </select>
            </div>

            {/* Graine déterministe */}
            <div>
              <label
                htmlFor="studio-seed"
                className="block text-xs font-medium text-slate-300"
              >
                Graine déterministe (seed)
              </label>
              <div className="mt-1.5 flex gap-1.5">
                <input
                  id="studio-seed"
                  data-testid="studio-seed-input"
                  type="number"
                  min={0}
                  max={4294967295}
                  value={seed}
                  onChange={(e) => setSeed(Number(e.target.value))}
                  className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 font-mono text-sm text-slate-100 focus:border-emerald-400 focus:outline-none"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="studio-reroll-seed"
                  onClick={() => randomizeSeed()}
                  title="Tirer une nouvelle graine déterministe"
                >
                  Aléa
                </Button>
              </div>
            </div>
          </div>

          <div className="pt-1">
            <Button
              type="button"
              variant="primary"
              className="w-full"
              data-testid="studio-generate-simulated"
              disabled={isSolving || llmStatus === "calling"}
              onClick={handleGenerateSimulatedPipeline}
            >
              {isSolving
                ? "Résolution en cours dans le Worker…"
                : "Générer le monde (simulation dev)"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Étape 2 : Rédaction du MapBlueprint par l'IA (2 modes : copier-coller ou clé personnelle) */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2">
            <Badge variant="sky">2. Rédaction IA (MapBlueprint)</Badge>
            <span className="font-mono text-xs text-slate-400">
              100 % côté client
            </span>
          </div>
          <CardTitle className="mt-1.5 text-base">
            Mode d&apos;obtention du Blueprint
          </CardTitle>
          <CardDescription>
            Aucune clé ne passe par nos serveurs : copiez-collez le prompt dans votre assistant ou utilisez votre clé en local.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          {/* Commutateur des deux modes IA */}
          <div
            className="grid grid-cols-2 gap-1.5 rounded-lg border border-[#223042] bg-[#0b0f14] p-1"
            role="tablist"
            aria-label="Mode IA"
          >
            {(
              [
                ["copy_paste", "Copier / Coller (sans clé)"],
                ["api_key", "Clé personnelle (navigateur)"],
              ] as Array<[StudioAiMode, string]>
            ).map(([mode, label]) => {
              const active = aiMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`studio-ai-mode-${mode}`}
                  onClick={() => setAiMode(mode)}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                      : "text-slate-400 hover:text-slate-200 border border-transparent"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {aiMode === "copy_paste" ? (
            <div className="space-y-3" data-testid="studio-mode-copy-paste-panel">
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="studio-build-prompt"
                  onClick={async () => {
                    await buildAuthoringPrompt();
                    setShowBuiltPromptPreview(true);
                  }}
                >
                  1. Construire le prompt
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="studio-copy-prompt"
                  onClick={handleCopyPrompt}
                >
                  {copiedPrompt ? "Prompt copié ✓" : "Copier le prompt complet"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="studio-simulate-response"
                  onClick={handleSimulateOnly}
                >
                  Simuler réponse (dev)
                </Button>
              </div>

              {builtPrompt && showBuiltPromptPreview ? (
                <div
                  className="rounded-lg border border-[#223042] bg-[#0b0f14]/90 p-3 text-xs"
                  data-testid="studio-built-prompt-preview"
                >
                  <div className="flex items-center justify-between text-slate-400">
                    <span className="font-semibold text-emerald-300">
                      Prompt prêt (`authoring.buildPrompt`)
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowBuiltPromptPreview(false)}
                      className="text-slate-400 hover:text-slate-200"
                    >
                      Masquer
                    </button>
                  </div>
                  <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-slate-300">
                    {builtPrompt.system}
                    {"\n\n"}
                    {builtPrompt.user}
                  </pre>
                </div>
              ) : null}

              <div>
                <label
                  htmlFor="studio-raw-response"
                  className="block text-xs font-medium text-slate-300"
                >
                  2. Coller la réponse JSON de l&apos;IA (`MapBlueprint`)
                </label>
                <textarea
                  id="studio-raw-response"
                  data-testid="studio-response-textarea"
                  rows={5}
                  value={rawResponseText}
                  onChange={(e) => setRawResponseText(e.target.value)}
                  placeholder='Collez ici le JSON renvoyé par votre assistant IA (ou cliquez sur "Simuler réponse (dev)")…'
                  className="mt-1.5 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="studio-parse-response"
                  onClick={() => void parseAuthoringResponse()}
                >
                  3. Valider la réponse (`parseResponse`)
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  data-testid="studio-parse-and-solve"
                  disabled={isSolving}
                  onClick={() => void handleParseAndSolve()}
                >
                  Valider &amp; Résoudre dans le Worker
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3" data-testid="studio-mode-api-key-panel">
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-200">
                Votre clé API est stockée exclusivement dans le{" "}
                <code className="font-mono">localStorage</code> de votre
                navigateur et l&apos;appel part directement vers le fournisseur.
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="studio-provider"
                    className="block text-xs font-medium text-slate-300"
                  >
                    Fournisseur
                  </label>
                  <select
                    id="studio-provider"
                    data-testid="studio-provider-select"
                    value={llmProvider}
                    onChange={(e) =>
                      setLlmProvider(e.target.value as StudioLlmProvider)
                    }
                    className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                  >
                    <option value="openai">OpenAI</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="gemini">Google Gemini</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="studio-model"
                    className="block text-xs font-medium text-slate-300"
                  >
                    Modèle
                  </label>
                  <input
                    id="studio-model"
                    data-testid="studio-model-input"
                    type="text"
                    value={llmModel}
                    onChange={(e) => setLlmModel(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="studio-api-key"
                  className="block text-xs font-medium text-slate-300"
                >
                  Clé API personnelle (stockée en local uniquement)
                </label>
                <div className="mt-1 flex gap-1.5">
                  <input
                    id="studio-api-key"
                    data-testid="studio-api-key-input"
                    type="password"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="sk-..."
                    autoComplete="off"
                    className="w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-1.5 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
                  />
                  {apiKey ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="studio-clear-api-key"
                      onClick={clearApiKey}
                    >
                      Effacer
                    </Button>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  data-testid="studio-call-llm-and-solve"
                  disabled={isSolving || llmStatus === "calling"}
                  onClick={() => void handleCallBrowserKeyAndSolve()}
                >
                  {llmStatus === "calling"
                    ? "Appel direct au fournisseur…"
                    : "Appeler mon IA & Résoudre"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="studio-simulate-in-key-mode"
                  disabled={isSolving}
                  onClick={() => void handleGenerateSimulatedPipeline()}
                >
                  Simuler sans clé (`mockLlmBlueprintResponse`)
                </Button>
              </div>
            </div>
          )}

          {/* Erreur d'appel IA ou erreurs de contrat */}
          {llmError ? (
            <div
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200"
              data-testid="studio-llm-error"
              role="alert"
            >
              {llmError}
            </div>
          ) : null}

          {parseIssues.length > 0 ? (
            <div
              className="space-y-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200"
              data-testid="studio-parse-issues"
              role="alert"
            >
              <p className="font-semibold">
                Erreurs de validation du contrat ({parseIssues.length}) :
              </p>
              <ul className="list-disc space-y-1 pl-4">
                {parseIssues.map((issue, idx) => (
                  <li key={`${issue.path}-${issue.code}-${idx}`}>
                    <span className="font-mono text-rose-300">
                      {issue.path || "racine"} [{issue.code}]
                    </span>{" "}
                    — {issue.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {/* Résumé du Blueprint validé */}
          {blueprint && parseIssues.length === 0 ? (
            <div
              className="rounded-lg border border-[#223042] bg-[#0b0f14]/80 p-3 text-xs"
              data-testid="studio-blueprint-summary"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-emerald-300">
                  Blueprint valide : {blueprint.title}
                </span>
                <span className="font-mono text-slate-400">
                  {blueprint.world.sizeM} m · seed {blueprint.seed}
                </span>
              </div>
              <p className="mt-1 text-slate-300">
                Archétype{" "}
                <code className="font-mono text-slate-200">
                  {blueprint.terrain.archetype}
                </code>{" "}
                · {blueprint.climate.biomes.length} biome(s) ·{" "}
                {blueprint.settlements.length} lieu(x) · {blueprint.pois.length}{" "}
                POI · {blueprint.relations.length} relation(s)
              </p>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Étape 3 : Exécution du WorldSolver dans un Web Worker */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2">
            <Badge variant="emerald">3. Solveur (Web Worker)</Badge>
            <span
              className="font-mono text-xs text-slate-400"
              data-testid="studio-solver-status"
            >
              statut : {solverStatus}
            </span>
          </div>
          <CardTitle className="mt-1.5 text-base">
            Calcul géométrique en 9 étapes
          </CardTitle>
          <CardDescription>
            Exécuté hors du fil principal avec suivi d&apos;étape et annulation immédiate.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              className="flex-1"
              data-testid="studio-solve-button"
              disabled={isSolving || !blueprint}
              onClick={() => void solveBlueprint()}
            >
              {isSolving ? "Calcul en cours…" : "Résoudre le Blueprint"}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="studio-cancel-solve"
              disabled={!isSolving}
              onClick={cancelSolve}
            >
              Annuler
            </Button>
          </div>

          {/* Barre de progression globale */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span
                className="font-medium text-slate-200"
                data-testid="studio-solver-message"
              >
                {solverProgress?.message ??
                  (solverStatus === "done"
                    ? "Terminé"
                    : solverStatus === "cancelled"
                      ? "Calcul annulé"
                      : "Prêt à résoudre")}
              </span>
              <span
                className="font-mono text-emerald-300"
                data-testid="studio-solver-percent"
              >
                {progressPercent} %
              </span>
            </div>

            <div
              className="h-2 w-full overflow-hidden rounded-full bg-slate-800"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent}
              data-testid="studio-solver-progress-bar"
            >
              <div
                className="h-full bg-emerald-400 transition-all duration-150"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>

          {solverError ? (
            <div
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-200"
              data-testid="studio-solver-error"
              role="alert"
            >
              {solverError}
            </div>
          ) : null}

          {/* Grille des 9 étapes du solveur */}
          <ul
            className="grid grid-cols-1 gap-1 text-xs"
            data-testid="studio-solver-stages"
          >
            {SOLVER_STAGES.map((stage, idx) => {
              const stageState = resolveStageState(
                stage,
                idx,
                solverStatus,
                solverProgress ? solverProgress.stageIndex : null,
              );
              return (
                <li
                  key={stage}
                  data-testid={`studio-stage-${stage}`}
                  data-stage-state={stageState}
                  className={`flex items-center justify-between rounded-md border px-2.5 py-1.5 font-mono text-[11px] ${
                    stageState === "active"
                      ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
                      : stageState === "completed"
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                        : "border-[#223042] bg-[#0b0f14]/60 text-slate-400"
                  }`}
                >
                  <span>{SOLVER_STAGE_LABELS[stage]}</span>
                  <span>
                    {stageState === "completed"
                      ? "✓"
                      : stageState === "active"
                        ? "⏳"
                        : "○"}
                  </span>
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
