/** Signale qu'une partie de la page n'a pas pu être lue dans la base. */
export function DataUnavailableNotice({ children }: { children: string }) {
  return (
    <p
      role="status"
      data-testid="data-unavailable-notice"
      className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100"
    >
      {children}
    </p>
  );
}
