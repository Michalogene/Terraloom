"use client";

import Link from "next/link";
import { useState } from "react";
import {
  MapBlueprintSchema,
  type MapBlueprint,
  type MapRow,
} from "@terraloom/contracts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  buttonStyles,
} from "@/components/ui";
import { useStudioStore } from "@/features/studio/store";
import { loadDataSource } from "@/lib/data/browser";
import type { DataSource } from "@/lib/data/types";
import {
  ARCHETYPE_LABELS,
  buildMapShareUrl,
  computeBlueprintByteSize,
  computeMapReproducibilityKey,
  formatByteSize,
  type MapsCatalogSummary,
} from "./maps-utils";

export interface SaveMapPanelProps {
  initialBlueprint: MapBlueprint;
  catalog: MapsCatalogSummary;
  dataSource?: DataSource;
  onMapSaved?: (savedRow: MapRow) => void;
}

/**
 * Panneau d'enregistrement et de publication d'une map (blueprint seul, < 256 Ko).
 * Le monde 3D n'est jamais stocké : il est recalculé à l'identique par tout visiteur
 * qui ouvre le lien de partage `/maps/[id]`.
 */
export function SaveMapPanel({
  initialBlueprint,
  catalog,
  dataSource,
  onMapSaved,
}: SaveMapPanelProps) {
  const studioBlueprint = useStudioStore((s) => s.blueprint);
  const baseBlueprint = studioBlueprint ?? initialBlueprint;

  const [title, setTitle] = useState(baseBlueprint.title);
  const [description, setDescription] = useState(
    `Monde ${ARCHETYPE_LABELS[baseBlueprint.terrain.archetype] ?? baseBlueprint.terrain.archetype} (${baseBlueprint.world.sizeM} m) — ${baseBlueprint.settlements.length} lieu(x), ${baseBlueprint.pois.length} point(s) d'intérêt.`,
  );
  const [seed, setSeed] = useState<number>(baseBlueprint.seed);
  const [isPublic, setIsPublic] = useState<boolean>(true);
  const [showRawBlueprint, setShowRawBlueprint] = useState<boolean>(false);
  const [blueprintJson, setBlueprintJson] = useState<string>(() =>
    JSON.stringify(baseBlueprint, null, 2),
  );

  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [savedMap, setSavedMap] = useState<MapRow | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const effectiveBlueprint: MapBlueprint = {
    ...baseBlueprint,
    title: title.trim() || baseBlueprint.title,
    seed: seed >>> 0,
  };
  const byteSize = computeBlueprintByteSize(effectiveBlueprint);
  const reproducibilityKey = computeMapReproducibilityKey(
    effectiveBlueprint,
    seed,
    catalog.version,
  );

  async function handleSaveMap() {
    setErrorMessage(null);
    setCopiedLink(false);

    const cleanTitle = title.trim();
    if (!cleanTitle || cleanTitle.length > 120) {
      setErrorMessage(
        "Le titre de la map doit contenir entre 1 et 120 caractères.",
      );
      return;
    }

    let candidateBlueprint: MapBlueprint = effectiveBlueprint;
    if (showRawBlueprint) {
      try {
        const parsedJson = JSON.parse(blueprintJson);
        const validated = MapBlueprintSchema.safeParse(parsedJson);
        if (!validated.success) {
          setErrorMessage(
            `Blueprint JSON invalide : ${validated.error.issues[0]?.message ?? "erreur de schéma"}`,
          );
          return;
        }
        candidateBlueprint = {
          ...validated.data,
          title: cleanTitle,
          seed: seed >>> 0,
        };
      } catch {
        setErrorMessage("Le JSON du blueprint n'est pas syntaxiquement valide.");
        return;
      }
    }

    const bytes = computeBlueprintByteSize(candidateBlueprint);
    if (bytes >= 262144) {
      setErrorMessage(
        "Le blueprint dépasse la limite SQL de 256 Ko imposée par public.maps.",
      );
      return;
    }

    setSaving(true);
    try {
      const ds = dataSource ?? (await loadDataSource());
      const row = await ds.saveMap({
        title: cleanTitle,
        description: description.trim(),
        blueprint: candidateBlueprint,
        seed: seed >>> 0,
        catalogVersion: catalog.version,
        isPublic,
      });
      setSavedMap(row);
      onMapSaved?.(row);
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Échec lors de l'enregistrement de la map.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleCopyShareLink(mapId: string, mapSeed: number) {
    const origin =
      typeof window !== "undefined" ? window.location.origin : "https://terraloom.app";
    const fullUrl = buildMapShareUrl(mapId, { origin, seed: mapSeed });
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(fullUrl);
      }
      setCopiedLink(true);
    } catch {
      setCopiedLink(true);
    }
  }

  return (
    <Card
      className="border-emerald-500/30 bg-[#101822]"
      data-testid="save-map-panel"
    >
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="emerald">Stockage 0 géométrie</Badge>
            <Badge variant="sky" data-testid="save-map-byte-size">
              Blueprint : {formatByteSize(byteSize)} / 256 Ko max
            </Badge>
            <Badge variant={isPublic ? "emerald" : "amber"}>
              {isPublic ? "Publique (galerie)" : "Privée (lien personnel)"}
            </Badge>
          </div>
          <span
            className="font-mono text-[11px] text-slate-400"
            data-testid="save-map-repro-key"
          >
            {reproducibilityKey}
          </span>
        </div>
        <CardTitle className="mt-2 text-lg">
          Enregistrer &amp; publier une map dans la galerie
        </CardTitle>
        <CardDescription>
          Seul le{" "}
          <code className="font-mono text-xs text-emerald-300">
            MapBlueprint
          </code>{" "}
          déclaratif (zéro coordonnée) et sa graine sont enregistrés dans{" "}
          <code className="font-mono text-xs text-slate-200">public.maps</code>.
          Ouvrir le lien de partage recalcule exactement le même monde 3D dans
          le navigateur.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
          <div className="md:col-span-5">
            <label
              htmlFor="save-map-title-input"
              className="block text-xs font-medium text-slate-300"
            >
              Titre de la map
            </label>
            <input
              id="save-map-title-input"
              type="text"
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-sm text-slate-100 focus:border-emerald-400 focus:outline-none"
              placeholder="Ex. Val de Brume"
              data-testid="save-map-title-input"
            />
          </div>

          <div className="md:col-span-3">
            <label
              htmlFor="save-map-seed-input"
              className="block text-xs font-medium text-slate-300"
            >
              Graine déterministe (`seed`)
            </label>
            <input
              id="save-map-seed-input"
              type="number"
              min={0}
              value={seed}
              onChange={(e) =>
                setSeed(Math.max(0, Math.trunc(Number(e.target.value) || 0)))
              }
              className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 font-mono text-sm text-slate-100 focus:border-emerald-400 focus:outline-none"
              data-testid="save-map-seed-input"
            />
          </div>

          <div className="flex flex-col justify-end md:col-span-4">
            <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-xs text-slate-200">
              <input
                type="checkbox"
                checked={isPublic}
                onChange={(e) => setIsPublic(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 text-emerald-500"
                data-testid="save-map-public-checkbox"
              />
              <span>
                Rendre publique dans la galerie{" "}
                <span className="text-slate-400">(`is_public = true`)</span>
              </span>
            </label>
          </div>
        </div>

        <div>
          <label
            htmlFor="save-map-description-input"
            className="block text-xs font-medium text-slate-300"
          >
            Description publique
          </label>
          <input
            id="save-map-description-input"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] px-3 py-2 text-sm text-slate-100 focus:border-emerald-400 focus:outline-none"
            placeholder="Décrivez l'ambiance, la topographie et les lieux remarquables..."
            data-testid="save-map-description-input"
          />
        </div>

        {showRawBlueprint ? (
          <div>
            <label
              htmlFor="save-map-blueprint-json"
              className="block text-xs font-medium text-slate-300"
            >
              Intention `MapBlueprint` JSON (zéro coordonnée)
            </label>
            <textarea
              id="save-map-blueprint-json"
              rows={8}
              value={blueprintJson}
              onChange={(e) => setBlueprintJson(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[#223042] bg-[#0b0f14] p-3 font-mono text-xs text-slate-200 focus:border-emerald-400 focus:outline-none"
              data-testid="save-map-blueprint-textarea"
            />
          </div>
        ) : null}

        {errorMessage ? (
          <div
            role="alert"
            className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
            data-testid="save-map-error"
          >
            {errorMessage}
          </div>
        ) : null}

        {savedMap ? (
          <div
            className="flex flex-col justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5 sm:flex-row sm:items-center"
            data-testid="save-map-success-banner"
          >
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="emerald">Map enregistrée</Badge>
                <span className="font-semibold text-slate-100">
                  {savedMap.title}
                </span>
                <span className="font-mono text-xs text-emerald-300">
                  seed {savedMap.seed}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-300">
                Lien de partage déterministe :{" "}
                <code
                  className="font-mono text-emerald-300"
                  data-testid="save-map-share-path"
                >
                  {buildMapShareUrl(savedMap.id, { seed: savedMap.seed })}
                </code>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  void handleCopyShareLink(savedMap.id, savedMap.seed)
                }
                data-testid="save-map-copy-link-btn"
              >
                {copiedLink ? "Lien copié ✓" : "Copier le lien"}
              </Button>
              <Link
                href={buildMapShareUrl(savedMap.id)}
                className={buttonStyles({ variant: "primary", size: "sm" })}
                data-testid="save-map-open-link"
              >
                Ouvrir &amp; recalculer
              </Link>
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#223042] pt-3">
          <button
            type="button"
            onClick={() => setShowRawBlueprint((v) => !v)}
            className="font-mono text-xs text-sky-300 hover:text-sky-200"
            data-testid="save-map-toggle-json-btn"
          >
            {showRawBlueprint
              ? "Masquer le JSON du MapBlueprint"
              : "Inspecter / éditer le JSON du MapBlueprint"}
          </button>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={saving}
              onClick={() => void handleSaveMap()}
              data-testid="save-map-submit-btn"
            >
              {saving
                ? "Enregistrement…"
                : isPublic
                  ? "Enregistrer et rendre publique"
                  : "Enregistrer en privé"}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
