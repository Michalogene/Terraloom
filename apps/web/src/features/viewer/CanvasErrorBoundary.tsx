"use client";

import {
  Component,
  useCallback,
  useEffect,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { ErrorState } from "@/components/ui";
import {
  attachContextLossListeners,
  describeCanvasError,
  useWebGLSupport,
  type ContextLossTarget,
} from "./webgl-support";

/** Raison pour laquelle la scène 3D est remplacée par un repli. */
export type CanvasFallbackReason = "error" | "unsupported" | "context-lost";

export const CANVAS_FALLBACK_MESSAGES: Record<
  CanvasFallbackReason,
  { title: string; description: string; retryLabel: string }
> = {
  error: {
    title: "Le rendu 3D a rencontré une erreur",
    description:
      "Le reste de la page reste utilisable : rapport, blueprint et export ne dépendent pas du viewer. Vous pouvez relancer la scène.",
    retryLabel: "Relancer le viewer",
  },
  unsupported: {
    title: "WebGL n'est pas disponible",
    description:
      "Votre navigateur ou votre appareil n'autorise pas l'affichage 3D (WebGL désactivé ou accélération matérielle coupée). Les données du monde, le rapport et l'export restent disponibles.",
    retryLabel: "Réessayer",
  },
  "context-lost": {
    title: "Le contexte graphique a été perdu",
    description:
      "Le GPU a réinitialisé l'affichage (mise en veille, pilote graphique, trop d'onglets 3D ouverts). Relancez la scène pour la reconstruire.",
    retryLabel: "Reconstruire la scène",
  },
};

const DEFAULT_FALLBACK_CLASS =
  "absolute inset-0 z-20 flex items-center justify-center overflow-auto bg-[#0b0f14]/95 p-4";

export interface CanvasFallbackProps {
  reason: CanvasFallbackReason;
  /** Ce que la scène affichait, pour les lecteurs d'écran et le contexte. */
  label: string;
  /** Résumé textuel alternatif de la scène (nombre d'instances, lieux…). */
  summary?: ReactNode;
  details?: string;
  onRetry?: () => void;
  className?: string;
}

/** Repli affiché à la place du canvas : message clair, résumé textuel et relance. */
export function CanvasFallback({
  reason,
  label,
  summary,
  details,
  onRetry,
  className = DEFAULT_FALLBACK_CLASS,
}: CanvasFallbackProps) {
  const messages = CANVAS_FALLBACK_MESSAGES[reason];
  return (
    <div className={className} data-testid="canvas-fallback" data-reason={reason}>
      <div className="w-full max-w-lg space-y-3">
        <ErrorState
          compact
          headingLevel="h3"
          title={messages.title}
          description={messages.description}
          details={details}
          onRetry={reason === "unsupported" ? undefined : onRetry}
          retryLabel={messages.retryLabel}
        />
        <div className="rounded-lg border border-[#223042] bg-[#101720] px-3 py-2 text-left text-xs text-slate-300">
          <p className="font-medium text-slate-200">{label}</p>
          {summary ? <div className="mt-1 text-slate-400">{summary}</div> : null}
        </div>
      </div>
    </div>
  );
}

export interface CanvasErrorBoundaryProps {
  children: ReactNode;
  label: string;
  summary?: ReactNode;
  /** Quand une de ces valeurs change (ex. identifiant du monde), l'erreur est oubliée. */
  resetKeys?: readonly unknown[];
  onRetry?: () => void;
  onError?: (error: Error, info: ErrorInfo) => void;
  fallbackClassName?: string;
}

interface CanvasErrorBoundaryState {
  error: Error | null;
}

function haveResetKeysChanged(
  previous: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  const a = previous ?? [];
  const b = next ?? [];
  if (a.length !== b.length) return true;
  return a.some((value, index) => !Object.is(value, b[index]));
}

/**
 * Limite d'erreur autour du canvas WebGL : une exception dans la scène
 * (shader, géométrie, chargement GLB…) n'emporte jamais la page entière.
 */
export class CanvasErrorBoundary extends Component<
  CanvasErrorBoundaryProps,
  CanvasErrorBoundaryState
> {
  override state: CanvasErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): CanvasErrorBoundaryState {
    return {
      error: error instanceof Error ? error : new Error(describeCanvasError(error)),
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info);
  }

  override componentDidUpdate(previousProps: CanvasErrorBoundaryProps): void {
    if (
      this.state.error !== null &&
      haveResetKeysChanged(previousProps.resetKeys, this.props.resetKeys)
    ) {
      this.reset();
    }
  }

  reset = (): void => {
    this.setState({ error: null });
  };

  handleRetry = (): void => {
    this.reset();
    this.props.onRetry?.();
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (error) {
      return (
        <CanvasFallback
          reason="error"
          label={this.props.label}
          summary={this.props.summary}
          details={describeCanvasError(error)}
          onRetry={this.handleRetry}
          className={this.props.fallbackClassName}
        />
      );
    }
    return this.props.children;
  }
}

/** Propriétés à transmettre au `<Canvas>` de @react-three/fiber. */
export interface CanvasGuardRenderProps {
  onCreated: (state: { gl: { domElement: ContextLossTarget } }) => void;
}

/** Abonnement unique et remplaçable aux événements de perte de contexte d'un canvas. */
export interface ContextLossSubscription {
  attach(target: ContextLossTarget, onLost: () => void): void;
  detach(): void;
}

export function createContextLossSubscription(): ContextLossSubscription {
  let detachCurrent: (() => void) | null = null;
  return {
    attach(target, onLost) {
      detachCurrent?.();
      detachCurrent = attachContextLossListeners(target, { onLost });
    },
    detach() {
      detachCurrent?.();
      detachCurrent = null;
    },
  };
}

export interface CanvasGuardProps {
  /** Description courte de la scène (sert aussi d'alternative textuelle). */
  label: string;
  summary?: ReactNode;
  resetKeys?: readonly unknown[];
  fallbackClassName?: string;
  onError?: (error: Error, info: ErrorInfo) => void;
  children: (props: CanvasGuardRenderProps) => ReactNode;
}

/**
 * Garde complète d'un canvas 3D :
 * 1. WebGL indisponible → repli immédiat, sans tenter de créer le renderer ;
 * 2. exception de rendu → limite d'erreur avec relance ;
 * 3. perte du contexte GPU → repli puis reconstruction complète du canvas.
 */
export function CanvasGuard({
  label,
  summary,
  resetKeys,
  fallbackClassName,
  onError,
  children,
}: CanvasGuardProps) {
  const support = useWebGLSupport();
  const [attempt, setAttempt] = useState(0);
  const [contextLost, setContextLost] = useState(false);
  // Abonnement à la perte de contexte, conservé hors du rendu (fermeture privée).
  const [subscription] = useState(createContextLossSubscription);

  useEffect(() => () => subscription.detach(), [subscription]);

  const handleCreated = useCallback<CanvasGuardRenderProps["onCreated"]>(
    (state) => {
      subscription.attach(state.gl.domElement, () => setContextLost(true));
    },
    [subscription],
  );

  const retry = useCallback(() => {
    subscription.detach();
    setContextLost(false);
    setAttempt((value) => value + 1);
  }, [subscription]);

  if (support === "unsupported") {
    return (
      <CanvasFallback
        reason="unsupported"
        label={label}
        summary={summary}
        className={fallbackClassName}
      />
    );
  }

  if (contextLost) {
    return (
      <CanvasFallback
        reason="context-lost"
        label={label}
        summary={summary}
        onRetry={retry}
        className={fallbackClassName}
      />
    );
  }

  return (
    <CanvasErrorBoundary
      key={attempt}
      label={label}
      summary={summary}
      resetKeys={resetKeys}
      onRetry={retry}
      onError={onError}
      fallbackClassName={fallbackClassName}
    >
      {children({ onCreated: handleCreated })}
    </CanvasErrorBoundary>
  );
}
