"use client";

import type {
  CatalogSnapshot,
  Compass,
  MapBlueprint,
  Qualitative,
  Season,
  SettlementKind,
  TerrainArchetype,
  Weather,
  WorldSolution,
} from "@terraloom/contracts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui";
import { IssueList } from "./IssueList";
import {
  STUDIO_SIZE_PRESETS_M,
  useStudioStore,
  type BlueprintEditorMode,
} from "./store";
import { type SolverTransportFactory, useSolver } from "./use-solver";

const TERRAIN_ARCHETYPES: readonly TerrainArchetype[] = [
  "plains",
  "hills",
  "valley",
  "plateau",
  "mountains",
  "canyon",
  "coastal",
  "island",
  "archipelago",
];

const SEASONS: readonly Season[] = ["spring", "summer", "autumn", "winter"];

const QUALITATIVE_LEVELS: readonly Qualitative[] = [
  "very_low",
  "low",
  "medium",
  "high",
  "very_high",
];

const WEATHERS: readonly Weather[] = [
  "clear",
  "partly_cloudy",
  "overcast",
  "fog",
  "rain",
  "snow",
  "storm",
];

const SETTLEMENT_KINDS: readonly SettlementKind[] = [
  "camp",
  "farmstead",
  "hamlet",
  "village",
  "town",
  "outpost",
  "castle",
  "harbor",
  "ruins",
];

const COMPASS_ANCHORS: readonly Compass[] = [
  "center",
  "north",
  "north_east",
  "east",
  "south_east",
  "south",
  "south_west",
  "west",
  "north_west",
];

export interface BlueprintEditorProps {
  transportFactory?: SolverTransportFactory;
  modeOverride?: BlueprintEditorMode;
  initialBlueprint?: MapBlueprint;
  initialWorld?: WorldSolution;
  initialCatalog?: CatalogSnapshot;
}

export function BlueprintEditor({
  transportFactory,
  modeOverride,
  initialBlueprint,
  initialWorld,
  initialCatalog,
}: BlueprintEditorProps) {
  const liveState = useStudioStore.getState();
  const subBlueprint = useStudioStore((s) => s.blueprint);
  const subWorld = useStudioStore((s) => s.world);
  const subCatalog = useStudioStore((s) => s.catalog);
  const subEditorMode = useStudioStore((s) => s.editorMode);
  const subBlueprintJsonText = useStudioStore((s) => s.blueprintJsonText);
  const subBlueprintIssues = useStudioStore((s) => s.blueprintIssues);

  const blueprint = subBlueprint ?? liveState.blueprint ?? initialBlueprint ?? null;
  const world = subWorld ?? liveState.world ?? initialWorld ?? null;
  const catalog = subCatalog ?? liveState.catalog ?? initialCatalog ?? null;
  const editorMode =
    modeOverride ??
    (subEditorMode !== "form" ? subEditorMode : liveState.editorMode);
  const blueprintJsonText =
    subBlueprintJsonText ||
    liveState.blueprintJsonText ||
    (blueprint ? JSON.stringify(blueprint, null, 2) : "");
  const blueprintIssues =
    subBlueprintIssues.length > 0 ? subBlueprintIssues : liveState.blueprintIssues;

  const setEditorMode = useStudioStore((s) => s.setEditorMode);
  const setBlueprintJsonText = useStudioStore((s) => s.setBlueprintJsonText);
  const applyBlueprintJson = useStudioStore((s) => s.applyBlueprintJson);
  const updateBlueprintFromForm = useStudioStore(
    (s) => s.updateBlueprintFromForm,
  );
  const rerollBlueprintSeed = useStudioStore((s) => s.rerollBlueprintSeed);

  const { isSolving, solveBlueprint } = useSolver(transportFactory);

  const handleRerollAndSolve = async () => {
    const nextBp = rerollBlueprintSeed();
    if (nextBp) {
      await solveBlueprint(nextBp);
    }
  };

  const handleSolveCurrent = async () => {
    if (editorMode === "json") {
      const parsed = await applyBlueprintJson();
      if (parsed.ok && parsed.blueprint) {
        await solveBlueprint(parsed.blueprint);
      }
      return;
    }

    if (blueprint && blueprintIssues.length === 0) {
      await solveBlueprint(blueprint);
    }
  };

  const handleApplyJsonAndSolve = async () => {
    const parsed = await applyBlueprintJson();
    if (parsed.ok && parsed.blueprint) {
      await solveBlueprint(parsed.blueprint);
    }
  };

  const handleResetJsonFromBlueprint = () => {
    if (!blueprint) return;
    setBlueprintJsonText(JSON.stringify(blueprint, null, 2));
  };

  const updateField = (updater: (current: MapBlueprint) => MapBlueprint) => {
    void updateBlueprintFromForm(updater);
  };

  return (
    <Card data-testid="studio-blueprint-editor">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Badge variant="sky">Éditeur de Blueprint</Badge>
            {blueprint ? (
              <span
                className="font-mono text-xs text-slate-400"
                data-testid="blueprint-editor-id"
              >
                {blueprint.id} · seed {blueprint.seed}
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="blueprint-reroll-and-solve"
              disabled={isSolving || !blueprint}
              onClick={() => void handleRerollAndSolve()}
              title="Dériver une nouvelle graine déterministe et relancer le solveur"
            >
              Nouvelle graine &amp; Recalculer
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              data-testid="blueprint-solve-button"
              disabled={
                isSolving ||
                !blueprint ||
                (editorMode === "form" && blueprintIssues.length > 0)
              }
              onClick={() => void handleSolveCurrent()}
            >
              {isSolving ? "Calcul…" : "Recalculer le monde"}
            </Button>
          </div>
        </div>

        <CardTitle className="mt-1.5 text-base">
          Intention déclarative (`MapBlueprint`) &amp; Rapport de preuve
        </CardTitle>
        <CardDescription>
          Modifiez les paramètres par formulaire ou en JSON brut. Toute
          modification est vérifiée contre le schéma Zod et les références du
          catalogue avant résolution.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Sélecteur d'onglet Formulaire / JSON */}
        <div
          className="grid grid-cols-2 gap-1.5 rounded-lg border border-[#223042] bg-[#0b0f14] p-1"
          role="tablist"
          aria-label="Mode d'édition du Blueprint"
        >
          {(
            [
              ["form", "Formulaire structuré"],
              ["json", "Éditeur JSON brut"],
            ] as Array<[BlueprintEditorMode, string]>
          ).map(([mode, label]) => {
            const active = editorMode === mode;
            return (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`blueprint-editor-mode-${mode}`}
                onClick={() => setEditorMode(mode)}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? "border border-sky-500/40 bg-sky-500/20 text-sky-200"
                    : "border border-transparent text-slate-400 hover:text-slate-200"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Mode Formulaire */}
        {editorMode === "form" && blueprint ? (
          <div className="space-y-4" data-testid="blueprint-form-panel">
            {/* Identité, graine et budget du monde */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="bp-title"
                  className="block text-xs font-medium text-slate-300"
                >
                  Titre de la map
                </label>
                <input
                  id="bp-title"
                  data-testid="blueprint-title-input"
                  type="text"
                  value={blueprint.title}
                  onChange={(e) =>
                    updateField((bp) => ({ ...bp, title: e.target.value }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="bp-seed"
                  className="block text-xs font-medium text-slate-300"
                >
                  Graine (uint32)
                </label>
                <input
                  id="bp-seed"
                  data-testid="blueprint-seed-input"
                  type="number"
                  min={0}
                  max={4294967295}
                  value={blueprint.seed}
                  onChange={(e) =>
                    updateField((bp) => ({
                      ...bp,
                      seed: Number(e.target.value) >>> 0,
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="bp-size"
                  className="block text-xs font-medium text-slate-300"
                >
                  Taille (`world.sizeM`)
                </label>
                <select
                  id="bp-size"
                  data-testid="blueprint-size-select"
                  value={blueprint.world.sizeM}
                  onChange={(e) =>
                    updateField((bp) => ({
                      ...bp,
                      world: { ...bp.world, sizeM: Number(e.target.value) },
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                >
                  {STUDIO_SIZE_PRESETS_M.map((preset) => (
                    <option key={preset} value={preset}>
                      {preset} m
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Terrain et relief */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div>
                <label
                  htmlFor="bp-archetype"
                  className="block text-xs font-medium text-slate-300"
                >
                  Archétype terrain
                </label>
                <select
                  id="bp-archetype"
                  data-testid="blueprint-archetype-select"
                  value={blueprint.terrain.archetype}
                  onChange={(e) =>
                    updateField((bp) => ({
                      ...bp,
                      terrain: {
                        ...bp.terrain,
                        archetype: e.target.value as TerrainArchetype,
                      },
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                >
                  {TERRAIN_ARCHETYPES.map((arch) => (
                    <option key={arch} value={arch}>
                      {arch}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="bp-roughness"
                  className="block text-xs font-medium text-slate-300"
                >
                  Rugosité (0..1)
                </label>
                <input
                  id="bp-roughness"
                  data-testid="blueprint-roughness-input"
                  type="number"
                  step={0.05}
                  min={0}
                  max={1}
                  value={blueprint.terrain.roughness}
                  onChange={(e) =>
                    updateField((bp) => ({
                      ...bp,
                      terrain: {
                        ...bp.terrain,
                        roughness: Number(e.target.value),
                      },
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="bp-elev-min"
                  className="block text-xs font-medium text-slate-300"
                >
                  Altitude min (m)
                </label>
                <input
                  id="bp-elev-min"
                  data-testid="blueprint-elevation-min-input"
                  type="number"
                  value={blueprint.terrain.elevationRangeM[0]}
                  onChange={(e) =>
                    updateField((bp) => ({
                      ...bp,
                      terrain: {
                        ...bp.terrain,
                        elevationRangeM: [
                          Number(e.target.value),
                          bp.terrain.elevationRangeM[1],
                        ],
                      },
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="bp-elev-max"
                  className="block text-xs font-medium text-slate-300"
                >
                  Altitude max (m)
                </label>
                <input
                  id="bp-elev-max"
                  data-testid="blueprint-elevation-max-input"
                  type="number"
                  value={blueprint.terrain.elevationRangeM[1]}
                  onChange={(e) =>
                    updateField((bp) => ({
                      ...bp,
                      terrain: {
                        ...bp.terrain,
                        elevationRangeM: [
                          bp.terrain.elevationRangeM[0],
                          Number(e.target.value),
                        ],
                      },
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                />
              </div>
            </div>

            {/* Climat, éclairage et routes */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div>
                <label
                  htmlFor="bp-season"
                  className="block text-xs font-medium text-slate-300"
                >
                  Saison
                </label>
                <select
                  id="bp-season"
                  data-testid="blueprint-season-select"
                  value={blueprint.climate.season}
                  onChange={(e) =>
                    updateField((bp) => ({
                      ...bp,
                      climate: {
                        ...bp.climate,
                        season: e.target.value as Season,
                      },
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                >
                  {SEASONS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="bp-humidity"
                  className="block text-xs font-medium text-slate-300"
                >
                  Humidité
                </label>
                <select
                  id="bp-humidity"
                  data-testid="blueprint-humidity-select"
                  value={blueprint.climate.humidity}
                  onChange={(e) =>
                    updateField((bp) => ({
                      ...bp,
                      climate: {
                        ...bp.climate,
                        humidity: e.target.value as Qualitative,
                      },
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                >
                  {QUALITATIVE_LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="bp-weather"
                  className="block text-xs font-medium text-slate-300"
                >
                  Météo (`lighting.weather`)
                </label>
                <select
                  id="bp-weather"
                  data-testid="blueprint-weather-select"
                  value={blueprint.lighting.weather}
                  onChange={(e) =>
                    updateField((bp) => ({
                      ...bp,
                      lighting: {
                        ...bp.lighting,
                        weather: e.target.value as Weather,
                      },
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                >
                  {WEATHERS.map((w) => (
                    <option key={w} value={w}>
                      {w}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="bp-time"
                  className="block text-xs font-medium text-slate-300"
                >
                  Heure solaire (0..24 h)
                </label>
                <input
                  id="bp-time"
                  data-testid="blueprint-timeofday-input"
                  type="number"
                  step={0.2}
                  min={0}
                  max={24}
                  value={blueprint.lighting.timeOfDay}
                  onChange={(e) =>
                    updateField((bp) => ({
                      ...bp,
                      lighting: {
                        ...bp.lighting,
                        timeOfDay: Number(e.target.value),
                      },
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                />
              </div>
            </div>

            {/* Éclairage preset, pente routière et budget d'instances */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="bp-lighting-preset"
                  className="block text-xs font-medium text-slate-300"
                >
                  Preset d&apos;éclairage
                </label>
                <select
                  id="bp-lighting-preset"
                  data-testid="blueprint-lighting-preset-select"
                  value={blueprint.lighting.presetId ?? ""}
                  onChange={(e) =>
                    updateField((bp) => ({
                      ...bp,
                      lighting: {
                        ...bp.lighting,
                        presetId: e.target.value || null,
                      },
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                >
                  <option value="">(Personnalisé)</option>
                  {(catalog?.lightingPresets ?? []).map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.title} ({preset.id})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="bp-road-grade"
                  className="block text-xs font-medium text-slate-300"
                >
                  Pente max routes (%)
                </label>
                <input
                  id="bp-road-grade"
                  data-testid="blueprint-road-grade-input"
                  type="number"
                  min={1}
                  max={40}
                  value={blueprint.roads.maxGradePercent}
                  onChange={(e) =>
                    updateField((bp) => ({
                      ...bp,
                      roads: {
                        ...bp.roads,
                        maxGradePercent: Number(e.target.value),
                      },
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="bp-max-instances"
                  className="block text-xs font-medium text-slate-300"
                >
                  Plafond d&apos;instances (`maxInstances`)
                </label>
                <input
                  id="bp-max-instances"
                  data-testid="blueprint-maxinstances-input"
                  type="number"
                  min={100}
                  max={2000000}
                  step={500}
                  value={blueprint.world.maxInstances}
                  onChange={(e) =>
                    updateField((bp) => ({
                      ...bp,
                      world: {
                        ...bp.world,
                        maxInstances: Number(e.target.value),
                      },
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-400 focus:outline-none"
                />
              </div>
            </div>

            {/* Édition des lieux (settlements) */}
            <div className="space-y-2 rounded-lg border border-[#223042] bg-[#0b0f14]/60 p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">
                  Lieux habités (`settlements` : {blueprint.settlements.length})
                </span>
                <span className="font-mono text-[11px] text-slate-400">
                  Ancres cardinales &amp; kits
                </span>
              </div>

              {blueprint.settlements.map((settlement, idx) => (
                <div
                  key={settlement.id}
                  data-testid={`blueprint-settlement-${settlement.id}`}
                  className="grid grid-cols-1 gap-2 rounded-md border border-[#223042] bg-[#111720]/70 p-2.5 sm:grid-cols-4"
                >
                  <div>
                    <label className="block text-[11px] text-slate-400">
                      Nom ({settlement.id})
                    </label>
                    <input
                      type="text"
                      data-testid={`blueprint-settlement-title-${idx}`}
                      value={settlement.title}
                      onChange={(e) =>
                        updateField((bp) => ({
                          ...bp,
                          settlements: bp.settlements.map((s, i) =>
                            i === idx ? { ...s, title: e.target.value } : s,
                          ),
                        }))
                      }
                      className="mt-1 w-full rounded border border-[#223042] bg-[#0b0f14] px-2 py-1 text-xs text-slate-100"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-400">
                      Type
                    </label>
                    <select
                      data-testid={`blueprint-settlement-kind-${idx}`}
                      value={settlement.kind}
                      onChange={(e) =>
                        updateField((bp) => ({
                          ...bp,
                          settlements: bp.settlements.map((s, i) =>
                            i === idx
                              ? { ...s, kind: e.target.value as SettlementKind }
                              : s,
                          ),
                        }))
                      }
                      className="mt-1 w-full rounded border border-[#223042] bg-[#0b0f14] px-2 py-1 font-mono text-xs text-slate-100"
                    >
                      {SETTLEMENT_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-400">
                      Ancre cardinale
                    </label>
                    <select
                      data-testid={`blueprint-settlement-anchor-${idx}`}
                      value={settlement.anchor ?? ""}
                      onChange={(e) =>
                        updateField((bp) => ({
                          ...bp,
                          settlements: bp.settlements.map((s, i) =>
                            i === idx
                              ? {
                                  ...s,
                                  anchor: (e.target.value ||
                                    null) as Compass | null,
                                }
                              : s,
                          ),
                        }))
                      }
                      className="mt-1 w-full rounded border border-[#223042] bg-[#0b0f14] px-2 py-1 font-mono text-xs text-slate-100"
                    >
                      <option value="">(Auto)</option>
                      {COMPASS_ANCHORS.map((anc) => (
                        <option key={anc} value={anc}>
                          {anc}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-400">
                      Kit architectural (`styleKitId`)
                    </label>
                    <input
                      type="text"
                      data-testid={`blueprint-settlement-kit-${idx}`}
                      value={settlement.styleKitId}
                      onChange={(e) =>
                        updateField((bp) => ({
                          ...bp,
                          settlements: bp.settlements.map((s, i) =>
                            i === idx
                              ? { ...s, styleKitId: e.target.value }
                              : s,
                          ),
                        }))
                      }
                      className="mt-1 w-full rounded border border-[#223042] bg-[#0b0f14] px-2 py-1 font-mono text-xs text-slate-100"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          /* Mode JSON brut */
          <div className="space-y-3" data-testid="blueprint-json-panel">
            <div>
              <label
                htmlFor="blueprint-json-textarea"
                className="block text-xs font-medium text-slate-300"
              >
                Document JSON `MapBlueprint` (zéro coordonnée)
              </label>
              <textarea
                id="blueprint-json-textarea"
                data-testid="blueprint-json-textarea"
                rows={14}
                value={blueprintJsonText}
                onChange={(e) => setBlueprintJsonText(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-[#223042] bg-[#0b0f14] p-3 font-mono text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="blueprint-apply-json"
                onClick={() => void applyBlueprintJson()}
              >
                Valider &amp; Appliquer le JSON
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="blueprint-apply-json-and-solve"
                disabled={isSolving}
                onClick={() => void handleApplyJsonAndSolve()}
              >
                Appliquer &amp; Recalculer le monde
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="blueprint-reset-json"
                onClick={handleResetJsonFromBlueprint}
              >
                Réinitialiser le JSON
              </Button>
            </div>
          </div>
        )}

        {/* Affichage des ContractIssue et du rapport complet du solveur (invariants + avertissements) */}
        <IssueList
          issues={blueprintIssues}
          report={world?.report ?? null}
          showValidState
        />
      </CardContent>
    </Card>
  );
}
