/** État de chargement des routes : squelette sobre, annoncé aux lecteurs d'écran. */
export default function Loading() {
  return (
    <div className="tl-topo-grid">
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8"
        data-testid="route-loading"
      >
        <span className="sr-only">Chargement de la page…</span>
        <div aria-hidden="true" className="animate-pulse space-y-4 motion-reduce:animate-none">
          <div className="h-6 w-40 rounded-full bg-[#151f2b]" />
          <div className="h-9 w-2/3 max-w-xl rounded-lg bg-[#151f2b]" />
          <div className="h-4 w-full max-w-2xl rounded bg-[#101720]" />
          <div className="grid grid-cols-1 gap-4 pt-4 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((index) => (
              <div key={index} className="h-40 rounded-xl border border-[#223042] bg-[#101720]" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
